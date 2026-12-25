import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {canonicalIntent,check} from '@local/dari-core';
import {parseQuery} from '../../lab-ontology/query/src/parser.ts';
import {openModel} from '../packages/dari-model/src/telora-model.ts';

const artifact=process.argv[2];
if(!artifact)throw Error('Usage: node tests/semantic-pair.ts <ontology_ic.wasm>');
const paired=`from(ic::NETWORK_DEVICE_KPI as a)
 |> pair(from(ic::NETWORK_DEVICE_KPI as b))
 |> group_by({before:a,after:b})
 |> project({before:avg(a.cpu_usage),after:avg(b.cpu_usage)})
 |> order_by(desc($.before)) |> top(1)`;
const singleton='from(ic::NETWORK_DEVICE_KPI as a) |> group_by({}) |> project({n:count()}) |> nth(1)';
const ordered='from(ic::NETWORK_DEVICE as d) |> project({id:d.id}) |> order_by(asc($.id))';
for(const dialect of ['Sqlite','Postgres','Uql'] as const){
 const bridge=await openModel(artifact,dialect);
 try{
  function compile(body:string,scalar=false){
   const view=scalar?'UseValue(ref=rows)':'Table(data=rows)';
   const result=check(`data rows=query! {${body}};answer tree! {Answer [${view}]};`,bridge.model);
   return bridge.bind(result.bindings.get('rows')!.modelPlan,[]);
  }
  assert.throws(()=>compile('from(ic::NETWORK_DEVICE as d) |> pair(from(ic::NETWORK_DEVICE as d)) |> project({n:count()})'),/Duplicate alias d|independent bound model nodes/);
  const pair=compile(paired);
  assert.deepEqual(pair,compile(paired.replace('as b','as other').replace('after:b','after:other').replace('b.cpu_usage','other.cpu_usage')));
  assert.deepEqual(pair,compile(paired.replace('a.cpu_usage','$.before.cpu_usage').replace('b.cpu_usage','$.after.cpu_usage')));
  const count=compile(`${paired} |> count_distinct($.before)`,true);
  const first=compile(singleton);
  const second=compile(`${ordered} |> nth(2)`);
  assert.throws(()=>compile(`${ordered} |> nth(0)`),/positive integer position/);
  assert.throws(()=>compile(`${ordered} |> nth(1.5)`),/positive integer position/);
  assert.throws(()=>compile(`${ordered} |> nth(1,2)`),/expected one argument/);
  assert.throws(()=>compile(ordered.replace('order_by(asc($.id))','nth(2)')),/order_by/);
  assert.throws(()=>compile(paired.replace('after:b','after:a')),/unique declared node/);
  assert.throws(()=>compile(paired.replace('after:b','after:b.res_id')),/expected a name/);
  assert.throws(()=>compile(paired.replace('after:avg','before:avg')),/duplicate pair projection/);
  assert.throws(()=>compile(paired.replace('avg(b.cpu_usage)','avg(42)')),/pair requires a model member/);
  assert.throws(()=>compile(paired.replace('after:avg(b.cpu_usage)','after:avg(a.cpu_usage)')),/each pair population/);
  if(dialect==='Sqlite'){
   const db=new DatabaseSync(':memory:');
   try{
    db.exec(`CREATE TABLE NetworkDeviceKPI(resId TEXT, cpuUsage REAL);
     INSERT INTO NetworkDeviceKPI VALUES ('a',20),('b',60),('a',100),('c',75),('c',85);
     CREATE TABLE EntNetworkElementView(id INTEGER PRIMARY KEY);
     INSERT INTO EntNetworkElementView VALUES (30),(10),(20);`);
    const rows=(stmt:typeof pair)=>db.prepare(stmt.sql).all(...stmt.bindings).map(row=>Object.values(row));
    assert.deepEqual(rows(pair),[[80,80]]);
    assert.deepEqual(rows(compile(paired.replace('avg(b.', 'max(b.'))),[[80,85]]);
    assert.deepEqual(rows(count),[[1]]);
    assert.deepEqual(rows(compile(`${paired.replace('top(1)','top(3)')} |> count_distinct($.before)`,true)),[[2]]);
    assert.deepEqual(rows(first),[[5]]);
    assert.deepEqual(rows(second),[[20]]);
    assert.deepEqual(rows(compile(`${ordered} |> nth(4)`)),[]);
    assert.deepEqual(rows(compile(`${ordered} |> top(2) |> count_distinct($.id)`,true)),[[2]]);
    assert.deepEqual(rows(compile(`${ordered} |> nth(4) |> count_distinct($.id)`,true)),[[0]]);
   }finally{db.close();}
   const source=`query! {${paired}}`;
   const {intent}=bridge.compileQueryAst(parseQuery(source,0).node);
   const wire=JSON.parse(canonicalIntent(intent));
   bridge.checkWire(JSON.stringify(wire));
   assert.deepEqual(wire.source.pair,{left:'node_0',right:'node_1'});
   wire.source.pair.right=wire.source.pair.left;
   assert.throws(()=>bridge.checkWire(JSON.stringify(wire)),/independent connected model populations/);
  }
  console.log(`${dialect} pair and nth passed`);
 }finally{bridge.close();}
}
