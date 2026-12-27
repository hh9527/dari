import {internalUnion} from './internal-union.ts';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {canonicalIntent,check} from '@local/dari-core';
import {parseQuery} from '../../lab-ontology/query/src/parser.ts';
import {openModel} from './legacy-model.ts';

const artifact=process.argv[2];
if(!artifact)throw Error('Usage: node tests/semantic-ranking.ts <ontology_ic.wasm>');
const bridge=await openModel(artifact,'Sqlite');
const db=new DatabaseSync(':memory:');
function compile(body:string){
 const source=`data rows=query! {${body}}; answer tree! {Answer []};`;
 const {intent,plan}=bridge.compileQueryAst(parseQuery(source,source.indexOf('query!')).node);
 return {...bridge.bind(plan,[]),wire:JSON.parse(canonicalIntent(intent))};
}
try{
 db.exec(`CREATE TABLE EntNetworkElementView(id INTEGER PRIMARY KEY, name TEXT);
  CREATE TABLE EnterpriseSlot(id INTEGER PRIMARY KEY, refParentNE INTEGER);
  INSERT INTO EntNetworkElementView VALUES (1,'A'),(2,'A'),(3,'B');
  INSERT INTO EnterpriseSlot VALUES (11,1),(12,1),(21,2);`);
 const base=`from(ic::NETWORK_DEVICE as d) |> top_per({key:d.name},asc(d.id),1)
  |> connect(allow_none(d->slots) as s) |> project({device:d.id,slot:s.id})
  |> order_by(asc($.device)) |> top(5)`;
 const required=base.replace('allow_none','deny_none');
 function rows(body:string,ranks=1){
  const {sql,bindings}=compile(body);
  assert.equal(sql.match(/ROW_NUMBER/gi)?.length,ranks);
  return db.prepare(sql).all(...bindings).map(r=>[r.device,r.slot]);
 }
 assert.deepEqual(rows(base),[[1,11],[1,12],[3,null]]);
 const projected=`from(ic::NETWORK_DEVICE as d) |> project({device:d.id,slot:d.name})
  |> top_per({key:$.slot},asc($.slot),1,desc($.device)) |> order_by(asc($.device)) |> top(5)`;
 assert.deepEqual(rows(projected),[[2,'A'],[3,'B']]);
 assert.deepEqual(rows(required.replace('asc(d.id),1','asc(d.name),1,desc(d.id)')),[[2,21]]);
 assert.throws(()=>compile(base.replace('{key:d.name}','{}')),/named top_per keys/);
 assert.throws(()=>compile(base.replace('asc(d.id),1','asc(d.id),0')),/positive top_per count/);
 const twice=required.replace('|> project','|> top_per(s,asc(s.id),1) |> project');
 assert.deepEqual(rows(twice,2),[[1,11],[1,12]]);
 assert.deepEqual(rows(twice.replace('top_per(s','top_per(d,asc(s.id),1) |> top_per(d,asc(s.id),1) |> top_per(s'),4),[[1,11]]);
 assert.deepEqual(rows(required.replace('project({device:d.id,slot:s.id})','group_by(d) |> project({device:d.id,slot:count()})')),[[1,2]]);
 assert.deepEqual(rows(required.replace('project({device:d','connect(deny_none(s->device) as p) |> project({device:p')),[[1,11],[1,12]]);
 assert.throws(()=>compile(base.replace('top_per','truncate_per')),/top_per/);
 const wire=compile(base.replace('allow_none(d->slots)','d->slots')).wire;
 const scan=wire.source.inputs[0].source.inputs[0];
 assert.deepEqual(scan.steps.map((s:{kind:string})=>s.kind),['rank_input','top_per','connect_default','project']);
 bridge.checkWire(JSON.stringify(wire));
 scan.steps[0].body.node='node_0';
 assert.throws(()=>bridge.checkWire(JSON.stringify(wire)),/ambiguous rank identity/);
 delete scan.steps[0].body.node;
 scan.steps.push({...scan.steps[0],id:'duplicate'});
 assert.throws(()=>bridge.checkWire(JSON.stringify(wire)),/duplicate rank_input/);
 scan.steps.pop();
 scan.source.nodes.push(scan.source.nodes[1]);
 assert.throws(()=>bridge.checkWire(JSON.stringify(wire)),/duplicate ranking node/);
 scan.source.nodes.pop();
 assert.equal(scan.steps[2].body.edge.required,undefined);
 scan.steps[2].body.edge.allow_missing=true;
 assert.throws(()=>bridge.checkWire(JSON.stringify(wire)),/conflicting implicit/);
 const ranked=`from(ic::SERVER_KPI as k) |> top_per(k,desc(k.ts),1)
  |> filter(is_some($.memory_usage)) |> project({device:$.res_id}) |> count_distinct($.device)`;
 assert.deepEqual(compile(ranked),compile(ranked.replace('as k','as anchor').replace('top_per(k,desc(k.', 'top_per(anchor,desc(anchor.')));
 compile(ranked.replace('count_distinct','distinct() |> count_distinct'));
 compile(ranked.replace('count_distinct($.device)','group_by({}) |> project({n:count()})'));
 assert.throws(()=>compile(ranked.replace('top_per','truncate_per')),/top_per/);
 for(const [source,alias,key,role,item] of [
  ['from(ic::NETWORK_DEVICE as d)','d','id','slots','id'],
  ['from_union!(ic::AbstractDevice + ic::IsManaged + ic::WithFan, ic::ALL_DEVICES as d)','d','device_id','fans','component_name'],
  ['from(ic::CURRENT_ALARM as a)','a','alarm_sequence_number','main_device','device_id']
 ])for(const policy of ['allow_none','deny_none']){
  const {sql}=compile(`${source} |> top_per(${alias},asc(${alias}.${key}),1)
   |> connect(${policy}(${alias}->${role}) as x) |> project({dev:${alias}.${key},detail:x.${item}})
   |> order_by(asc($.dev),asc($.detail)) |> top(5)`);
  assert.match(sql,/ROW_NUMBER/i);
 }
 const lower=(wire:unknown)=>bridge.bind(bridge.checkWire(JSON.stringify(wire)),[]);
 assert.match(lower(internalUnion('device')).sql,/ROW_NUMBER/i);
 // Repeated inputs contribute twice, even when each input is individually unique.
 const repeated=internalUnion('device');
 repeated.source.inputs[1]=structuredClone(repeated.source.inputs[0]);
 const bag=lower(repeated);
 assert.deepEqual(db.prepare(bag.sql).all(...bag.bindings).map(row=>row.name),['A','A','A','A','B','B']);
 for(const rank of [false,true]){
  const wire=JSON.parse(JSON.stringify(internalUnion(rank?'ranked-slot':'slot')));
  const aligned=lower(wire);
  assert.match(aligned.sql,/INNER JOIN/i);
  assert.match(aligned.sql,/UNION ALL/i);
  const branch=wire.source.inputs[0];
  const scan=rank?branch.source.inputs[0]:branch;
  assert.deepEqual(scan.steps.map((s:{kind:string})=>s.kind),[...(rank?['rank_input','top_per']:[]),'connect','cast_as','project']);
  const edge=scan.steps.at(-3).body.edge;
  delete edge.required;
  edge.allow_missing=true;
  assert.throws(()=>bridge.checkWire(JSON.stringify(wire)),/Union alignment requires a matched endpoint/);
 }
 const devices='data devices=query! {from_union!(ic::AbstractDevice + ic::IsManaged, ic::ALL_DEVICES as d) |> project({id:d.device_id})};';
 const latest='from(ic::DEVICE_MEMORY_SAMPLES as s) |> top_per({device:s.device_id},desc(s.ts),1)';
 const select='|> project({id:s.device_id,usage:s.memory_usage})';
 for(const body of [
  `|> filter(s.memory_usage > Percent(80)) |> filter(exists(s.device_id, devices.id)) ${select}`,
  `${select} |> filter($.usage > Percent(80)) |> filter(exists($.id, devices.id))`
 ]){
  const result=check(`${devices} data rows=query! {${latest} ${body} |> order_by(asc($.id)) |> top(5)}; answer tree! {Answer []};`,bridge.model);
  assert.match(bridge.bind(result.bindings.get('rows')!.modelPlan,[80]).sql,/ROW_NUMBER/i);
 }
 console.log('semantic ranking passed');
}finally{db.close();bridge.close();}
