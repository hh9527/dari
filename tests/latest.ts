import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync, type SQLInputValue} from 'node:sqlite';
import {parseQuery} from '../../lab-ontology/query/src/parser.ts';
import {check} from '@local/dari-core';
import {infoContracts} from '../packages/dari-model/src/dari-info-contract.ts';
import {openModel} from '../packages/dari-model/src/telora-model.ts';

const artifact=process.argv[2];
if(!artifact) throw Error('Usage: node tests/latest.ts <ontology_ic.wasm>');
const model=await openModel(artifact,'Sqlite');
const compile=(pipeline:string)=>model.compileQueryAst(parseQuery(`query! {${pipeline}}`,0).node,[]);
const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE NetworkDeviceKPI(resId TEXT,tenantId TEXT,ts TEXT,cpuUsage REAL,memUsage REAL);
 INSERT INTO NetworkDeviceKPI VALUES ('a','1','2026-01-01',10,90),('a','2','2026-01-02',50,NULL),
 ('a','1','2026-01-02',NULL,20),('b','1','2026-01-01',80,10),('b','1','2026-01-02',30,60);
 CREATE TABLE ServerDeviceKPI(resId TEXT,tenantId TEXT,ts TEXT,systemPower REAL);
 CREATE TABLE PhysicalServerView(id TEXT,name TEXT);
 INSERT INTO PhysicalServerView VALUES('1','same'),('2','same');
 INSERT INTO ServerDeviceKPI VALUES('1','a','2026-01-01',901),('1','a','2026-01-02',500),('2','a','2026-01-02',850);`);
const run=(pipeline:string)=>{
 const {type,plan}=compile(pipeline);
 const {sql,bindings}=model.bind(plan,[]);
 return {type,rows:db.prepare(sql).all(...bindings as SQLInputValue[]).map(row=>({...row}))};
};
try {
 await test('latest preserves selected null, shares ties and keeps all rows for avg',()=>{
  const {type,rows}=run(`from(ic::NETWORK_DEVICE_KPI as k) |> group_by(k.res_id)
   |> project({id:$.res_id,cpu:latest(k.cpu_usage),mem:latest(k.memory_usage),mean:avg(k.cpu_usage)})
   |> order_by(asc($.id)) |> top(5)`);
  assert.deepEqual(rows,[{id:'a',cpu:null,mem:20,mean:30},{id:'b',cpu:30,mem:60,mean:55}]);
  assert.equal(type.columns.find(c=>c.name==='cpu')?.measure?.quant,'Percent');
  assert.equal(type.columns.find(c=>c.name==='cpu')?.nullable,true);
 });
 await test('device identity and attribute survive a latest aggregate and post-filter',()=>{
  const {rows}=run(`from(ic::SERVER_KPI as k) |> connect(deny_none(k->device) as d)
   |> group_by(d) |> project({id:d.id,name:d.name,power:latest(k.system_power)})
   |> filter(deny_none($.power > Watts(800))) |> order_by(asc($.id)) |> top(5)`);
  assert.deepEqual(rows,[{id:'2',name:'same',power:850}]);
 });
 await test('first restrict to valid samples, then select latest',()=>{
  const {rows}=run(`from(ic::NETWORK_DEVICE_KPI as k) |> filter(is_some(k.cpu_usage))
   |> group_by(k) |> project({id:k.res_id,cpu:latest(k.cpu_usage)}) |> order_by(asc($.id)) |> top(5)`);
  assert.deepEqual(rows,[{id:'a',cpu:50},{id:'b',cpu:30}]);
 });
 await test('published capabilities expose only eligible raw observations',()=>{
  const cards=infoContracts(model.model,['cpu_usage','device_name','cpu_usage_latest'].map(id=>({
   id,kind:'Dimension',dataset:'device_kpi',dimension:id
  })));
  assert.equal(cards.cpu_usage.latest,true);
  assert.equal(cards.device_name.latest,undefined);
  assert.equal(cards.cpu_usage_latest.available,false);
 });
 await test('semijoin by a projected group key preserves the latest choice',()=>{
  check(`data targets=query! {from(ic::NETWORK_DEVICE as d) |> project({id:d.id})};
   data rows=query! {from(ic::NETWORK_DEVICE_KPI as k)
    |> filter(exists(k.res_id,targets.id)) |> group_by(k.res_id)
    |> project({id:$.res_id,cpu:latest(k.cpu_usage)}) |> order_by(asc($.id)) |> top(3)};
   answer tree! {Answer []};`,model.model);
 });
 await test('empty grouping key chooses one global sample',()=>{
  const {rows}=run(`from(ic::NETWORK_DEVICE_KPI as k) |> group_by({})
   |> project({cpu:latest(k.cpu_usage)}) |> into_one()`);
  assert.deepEqual(rows,[{cpu:null}]);
  const empty=`from(ic::NETWORK_DEVICE_KPI as k) |> filter(k.res_id == ic::NetworkDeviceById("absent"))
   |> group_by({}) |> project({cpu:latest(k.cpu_usage)})`;
  assert.deepEqual(run(empty+' |> into_one()').rows,[{cpu:null}]);
  assert.throws(()=>compile(empty+' |> filter(is_some($.cpu)) |> into_one()'),/exact bound/);
 });
 await test('require order evidence, grouping and original names',()=>{
  const project=(v:string,g='|> group_by(k)')=>compile(`from(ic::NETWORK_DEVICE_KPI as k) ${g}
   |> project({id:k.res_id,v:${v}}) |> order_by(asc($.id)) |> top(3)`);
  assert.throws(()=>project('latest(k.device_name)'),/observation/);
  assert.throws(()=>project('latest(k.cpu_usage)',''),/group_by/);
  assert.throws(()=>project('k.cpu_usage_latest'),/Unknown model member/);
 });
} finally {db.close();model.close()}
