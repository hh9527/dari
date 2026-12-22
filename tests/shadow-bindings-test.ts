import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {check,show} from '../packages/dari-core/src/compiler.ts';
import {DiagnosticFailure} from '../packages/dari-core/src/diagnostics.ts';
import {resolve} from './support.ts';
import {sqlite} from '../packages/dari/src/adapters/sqlite.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';
const db=new DatabaseSync(':memory:');
try{
 const {model}=createFixtureModel(sqlite(db));
 db.exec("CREATE TABLE devices(id TEXT,name TEXT,tenant TEXT,cpu REAL);INSERT INTO devices VALUES('a','Alpha','t',10),('b','Beta','t',20)");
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
 const plain=remote(`from(demo::DeviceKpi as r) |> filter(r.name!="Alpha") |> project({name:r.name,cpu:r.cpu_usage}) |> order_by(desc($.cpu)) |> top(2)`);
 const with$ =remote(`from(demo::DeviceKpi) |> filter($.name!="Alpha") |> project({name:$.name,cpu:$.cpu_usage}) |> order_by(desc($.cpu)) |> top(2)`);
 assert.equal(show(plain.bindings.get('result')!.type),show(with$.bindings.get('result')!.type));
 assert.deepEqual((await resolve(plain)).values.result,(await resolve(with$)).values.result);
 assert.deepEqual((await resolve(plain)).values.result,[{name:'Beta',cpu:20}]);
 assert.throws(()=>remote('from(demo::DeviceKpi as r) |> pair(from(demo::DeviceKpi as r)) |> project({n:count()}) |> into_one()'),/Duplicate alias r/i);
 console.log('Streaming binding rules: removed let/as!, equivalent plans and duplicate alias rejection passed');
}finally{db.close();}
