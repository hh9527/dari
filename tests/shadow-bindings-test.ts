import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {check,show} from '../packages/dari-core/src/compiler.ts';
import {DiagnosticFailure} from '../packages/dari-core/src/diagnostics.ts';
import {resolve} from '../packages/dari-core/src/runtime.ts';
import {createIntegration} from '../packages/dari-model/src/dari-integration.ts';
import {sqlite} from '../packages/dari/src/adapters/sqlite.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';
const db=new DatabaseSync(':memory:');
const host=await createIntegration({model:process.argv[2]??new URL('../../../dist/dari_ic.wasm',import.meta.url).pathname,sqlite:{
 async read(page){return {rows:db.prepare(page.sql).all(...page.bindings as import('node:sqlite').SQLInputValue[])};},async close(){}
}});
const run=(p:ReturnType<typeof host.checkProgram>)=>resolve(p,{},{model:host.executor,contextContractId:host.options.contextContractId});
try{
 const {model}=createFixtureModel(sqlite(db));
 db.exec("CREATE TABLE NetworkDeviceKPI(resId TEXT,deviceName TEXT,tenantId TEXT,cpuUsage REAL);INSERT INTO NetworkDeviceKPI VALUES('a','Alpha','t',10),('b','Beta','t',20)");
 const remote=(body:string)=>check(`data result=query! {${body}};answer tree! {Answer [Table(data =result)]};`,model);
 assert.throws(()=>remote('let rows=from(demo::DeviceKpi as a);rows'),error=>{
  assert.ok(error instanceof DiagnosticFailure);
  assert.equal(error.diagnostics[0].code,'removed-query-let');
  return true;
 });
 assert.throws(()=>remote('from(demo::DeviceKpi).as!(a) |> top(1)'),error=>{
  assert.ok(error instanceof DiagnosticFailure);
  assert.equal(error.diagnostics[0].code,'removed-as-postfix');
  return true;
 });
 const compile=(body:string)=>host.checkProgram(`data result=query! {${body}};answer tree! {Answer [Table(data =result)]};`);
 const plain=compile(`from(ic::NETWORK_DEVICE_KPI as r) |> filter(r.device_name!="Alpha") |> project({name:r.device_name,cpu:r.cpu_usage}) |> order_by(desc($.cpu)) |> top(2)`);
 const with$ =compile(`from(ic::NETWORK_DEVICE_KPI) |> filter($.device_name!="Alpha") |> project({name:$.device_name,cpu:$.cpu_usage}) |> order_by(desc($.cpu)) |> top(2)`);
 assert.equal(show(plain.bindings.get('result')!.type),show(with$.bindings.get('result')!.type));
 assert.deepEqual((await run(plain)).values.result,(await run(with$)).values.result);
 assert.deepEqual((await run(plain)).values.result,[{name:'Beta',cpu:20}]);
 assert.throws(()=>remote('from(demo::DeviceKpi as r) |> pair(from(demo::DeviceKpi as r)) |> project({n:count()}) |> into_one()'),/Duplicate alias r/i);
 console.log('Streaming binding rules: removed let/as!, equivalent plans and duplicate alias rejection passed');
}finally{await host.close();db.close();}
