import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {check,analyze,show} from '../packages/dari-core/src/compiler.ts';
import {resolve} from '../packages/dari-core/src/runtime.ts';
import {createIntegration} from '../packages/dari-model/src/dari-integration.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';
import {sqlite} from '../packages/dari/src/adapters/sqlite.ts';
import {sharedTypes} from '../packages/dari-core/src/shared-types.ts';
const db=new DatabaseSync(':memory:');
let executions=0;
const host=await createIntegration({model:process.argv[2]??new URL('../../../dist/dari_ic.wasm',import.meta.url).pathname,sqlite:{
 async read(page,count){
  executions++;
  const rows=db.prepare(page.sql).all(...page.bindings as import('node:sqlite').SQLInputValue[]);
  const total=count?Number(Object.values(db.prepare(count.sql).get(...count.bindings as import('node:sqlite').SQLInputValue[])!)[0]):undefined;
  return {rows,total};
 },async close(){db.close();}
}});
const {checker,executor,checkProgram:compile}=host;
const {contextContractId}=host.options;
const initial=host.bridge.stats.requests;
const source='data rows=query! {from(ic::NETWORK_DEVICE_KPI as d) |> group_by({name:d.device_name}) |> project({name:$.name,cpu:count()}) |> order_by(desc($.cpu)) |> top(2)};answer tree! {Answer [Table(data=rows)]};';
const p=compile(source);assert.equal(host.bridge.stats.requests-initial,1);assert.equal(executions,0);assert(!('execute'in checker));
try{
 db.exec("CREATE TABLE NetworkDeviceKPI(resId TEXT,deviceName TEXT,cpuUsage REAL,tenantId TEXT);INSERT INTO NetworkDeviceKPI VALUES('a','A',10,'x'),('b','B',50,'x')");
 const result=await resolve(p,{},{contextContractId,model:executor});assert.equal(host.bridge.stats.requests-initial,1);assert.equal(executions,1);assert.match(result.answer,/B/);
 await assert.rejects(()=>resolve(p),/Model contract changed/);
 await assert.rejects(()=>resolve(p,{},{contextContractId,model:{...executor,implementationId:'changed'}}),/Model contract changed/);
 const local=compile('data x=Ratio(0.12);answer tree! {Answer [UseValue(ref=x)]};');
 assert.equal((await resolve(local,{},{contextContractId,model:executor})).answer,'*12%*');assert.equal(show(local.bindings.get('x')!.type),'Ratio');assert(!sharedTypes.Ratio.codec!.operations!.includes('Sum'));
 const removed='data rows=query! {from(demo::DeviceKpi as d) |> project({name:d.name,cpu:d.cpu_usage}) |> order_by(desc($.cpu)) |> truncate(1)};answer tree! {Answer [Table(data=rows)]};';
 const fixture=createFixtureModel(sqlite(db)).model;
 assert.throws(()=>check(removed,fixture),/truncate has been removed/);
 const [truncDiag]=analyze(removed,fixture).diagnostics;
 assert.equal(truncDiag.code,'truncate-removed');

 const vpSrc=source.replace('top(2)','fit_to_view()');
 const page=compile(vpSrc);
 const withTotal={...executor,async execute(plan:unknown,parameters:unknown[],includeTotal?:boolean,viewport?:{limit:number;offset:number}){
  assert.equal(includeTotal,true);
  return executor.execute(plan,parameters,includeTotal,viewport);
 }};
 const delivered=await resolve(page,{},{contextContractId,model:withTotal,tableStatistics:true});
 assert.match(delivered.answer,/共 2 条/);
 assert.match(delivered.dataDocument,/共 2 条/);
 assert.match(delivered.dataDocument,/仅统计已展示的 2 行/);

 const reportSource=source.split('answer tree!')[0].replace('top(2)','fit_to_view()')+
  'report summary=tree! {Report(title="Summary") [Table(data=rows,spec={labels:{cpu:"CPU"}})]};answer tree! {Answer [UseReport(ref=summary)]};';
 const report=await resolve(compile(reportSource),{},{contextContractId,model:withTotal});
 assert.match(report.artifacts['summary.html'],/<p>共 2 条<\/p>/);
 assert.match(report.artifacts['summary.html'],/<th>CPU ↓<\/th>/);
 assert.match(report.dataDocument,/共 2 条/);
}finally{await host.close();}
