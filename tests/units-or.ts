import assert from 'node:assert/strict';
import test from 'node:test';
import {check} from '../packages/dari-core/src/index.ts';
import {createIntegration} from '../packages/dari-model/src/dari-integration.ts';

import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {parseQuery} from '../../lab-ontology/query/src/parser.ts';
import {openModel} from '../packages/dari-model/src/telora-model.ts';

const model=process.argv[2];
if(!model)throw Error('Usage: node tests/units-or.ts <ontology_ic.wasm>');
const host=await createIntegration({model,checkOnly:true});
const compile=(expr:string,zero='BytesPerSecond(0)',filter='')=>check(`
 data zero_rate = ${zero};
 data rates = query! {
   from(ic::NETWORK_INTERFACE_KPI as k)
   |> project({port:k.res_id, incoming:k.inbound_byte_rate, outgoing:k.outbound_byte_rate})
 };
 data totals = query! {
   rates ${filter}
   |> project({port:$.port, rate:${expr}})
   |> order_by(asc($.port)) |> top(3)
 };
 answer tree! {Answer [Table(data = totals, spec = {columns: [$.port, $.rate]})]};`,host.checker,host.options);
try {
 await test('external quantity preserves measure through fallback and addition',()=>{
  compile('($.incoming |> unwrap_or(BytesPerSecond(0))) + ($.outgoing |> unwrap_or(BytesPerSecond(0)))');
  compile('($.incoming |> unwrap_or(zero_rate)) + ($.outgoing |> unwrap_or(zero_rate))');
 });
 await test('optional alternatives compose in projection and predicate',()=>{
  compile('($.incoming |> or($.outgoing)) |> unwrap_or(zero_rate)','BytesPerSecond(0)',
   '|> filter(is_some($.incoming |> or($.outgoing)))');
 });
 await test("reject incompatible fallback units and nonoptional alternatives",()=>{
  assert.throws(()=>compile("$.incoming |> unwrap_or(zero_rate)","Percent(0)"),/requires BytesPerSecond/);
  assert.throws(()=>compile("$.incoming |> or(zero_rate)"),/or fallback requires a nullable/);
 });
} finally {await host.close()}

await test('source projection or selects the first present optional name and preserves null',async t=>{
 const bridge=await openModel(model,'Sqlite');
 const db=new DatabaseSync(':memory:');
 t.after(()=>{db.close();bridge.close()});
 db.exec(`CREATE TABLE EntNetworkElementView(id INTEGER PRIMARY KEY,name TEXT NOT NULL,refParentNE INTEGER,location TEXT);
 INSERT INTO EntNetworkElementView VALUES (1,'first',NULL,NULL),(2,'second',1,NULL),(3,'third',2,'local'),(4,'fourth',NULL,'fourth')`);
 const ast=parseQuery(`query! {from(ic::NETWORK_DEVICE as d)
  |> connect(allow_none(d->parent_device) as p)
  |> project({id:d.id,label:d.location |> or(p.name)})
  |> order_by(asc($.id)) |> top(4)}`,0).node;
 const {type,plan}=bridge.compileQueryAst(ast,[]);
 assert.equal(type.columns.find(c=>c.name==='label')?.nullable,true);
 const bound=bridge.bind(plan,[]);
 assert.deepEqual(db.prepare(bound.sql).all(...bound.bindings as SQLInputValue[]).map(r=>r.label),[null,'first','local','fourth']);
});

await test('external quantity binds as a number and retains its rate unit',async t=>{
 const bridge=await openModel(model,'Sqlite');
 t.after(()=>bridge.close());
 const ast=parseQuery(`query! {from(ic::NETWORK_INTERFACE_KPI as k)
  |> project({port:k.res_id,rate:k.inbound_byte_rate |> unwrap_or(default_rate)})
  |> order_by(asc($.port)) |> top(3)}`,0).node;
 const {type,plan}=bridge.compileQueryAst(ast,[{name:'default_rate',logical:'BytesPerSecond',nullable:false}]);
 const rate=type.columns.find(c=>c.name==='rate');
 assert.equal(rate?.nullable,false);
 assert.equal(rate?.measure?.quant,'BytesPerSecond');
 const bound=bridge.bind(plan,[2.5]);
 assert.deepEqual(bound.bindings,[2.5]);
});
