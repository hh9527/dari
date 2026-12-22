import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {check,analyze,show} from '../packages/dari-core/src/compiler.ts';
import {encodeIntent,proofTarget} from '../packages/dari-core/src/model.ts';
import {resolve} from '../packages/dari-core/src/runtime.ts';
import {sqlite} from '../packages/dari/src/adapters/sqlite.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';
import {sharedTypes} from '../packages/dari-core/src/shared-types.ts';
const db=new DatabaseSync(':memory:');
const {model,stats}=createFixtureModel(sqlite(db));
const {execute,...checker}=model;
const executor={contractId:model.contractId,implementationId:model.implementationId,execute};
const source='data rows=query! {from(demo::DeviceKpi as d) |> project({name:d.name,cpu:d.cpu_usage}) |> order_by(desc($.cpu)) |> top(2)};answer tree! {Answer [Table(data=rows)]};';
const p=check(source,checker);assert.equal(stats.checks,1);assert.equal(stats.executions,0);assert(!('execute'in checker));
try{
 db.exec("CREATE TABLE devices(id TEXT,name TEXT,cpu REAL,tenant TEXT);INSERT INTO devices VALUES('a','A',10,'x'),('b','B',50,'x')");
 const result=await resolve(p,{},{model:executor});assert.equal(stats.checks,1);assert.equal(stats.executions,1);assert.match(result.answer,/B/);
 await assert.rejects(()=>resolve(p),/Model contract changed/);
 await assert.rejects(()=>resolve(p,{},{model:{...executor,implementationId:'changed'}}),/Model contract changed/);
 const local=check('data x=Ratio(0.12);answer tree! {Answer [UseValue(ref=x)]};');
 assert.equal((await resolve(local)).answer,'*12%*');assert.equal(show(local.bindings.get('x')!.type),'Ratio');assert(!sharedTypes.Ratio.codec!.operations!.includes('Sum'));
 assert.throws(()=>check(source.replace('top(2)','truncate(1)'),checker),/truncate has been removed/);
 const [truncDiag]=analyze(source.replace('top(2)','truncate(1)'),checker).diagnostics;
 assert.equal(truncDiag.code,'truncate-removed');

 const vpChecker={...checker,check_type(...args:Parameters<typeof checker.check_type>){
  const [intent,encoded]=args;
  const hasViewport=intent.steps.some(step=>step.kind==='viewport');
  if(!hasViewport)return checker.check_type(...args);
  const inner={...intent,steps:intent.steps.filter(step=>step.kind!=='viewport')};
  const checked=checker.check_type(inner,encodeIntent(inner));
  return {...checked,container:'viewport' as const,maxRows:100,viewport:{default_limit:10,max_limit:100},hasTotal:true,receipt:proofTarget(intent,checker.contractId,encoded)};
 }};
 const vpSrc=source.replace('top(2)','fit_to_view()');
 const page=check(vpSrc,vpChecker);
 const withTotal={...executor,async execute(plan:unknown,parameters:unknown[],includeTotal?:boolean,viewport?:{limit:number;offset:number}){
  assert.equal(includeTotal,true);
  const res=await execute(plan,parameters);
  const off=viewport?.offset??0;
  const lim=viewport?.limit??res.rows.length;
  return {...res,rows:res.rows.slice(off,off+lim),max_rows:100,total:2};
 }};
 const delivered=await resolve(page,{},{model:withTotal,tableStatistics:true});
 assert.match(delivered.answer,/共 2 条/);
 assert.match(delivered.dataDocument,/共 2 条/);
 assert.match(delivered.dataDocument,/仅统计已展示的 2 行/);

 const reportSource=source.split('answer tree!')[0].replace('top(2)','fit_to_view()')+
  'report summary=tree! {Report(title="Summary") [Table(data=rows,spec={labels:{cpu:"CPU"}})]};answer tree! {Answer [UseReport(ref=summary)]};';
 const report=await resolve(check(reportSource,vpChecker),{},{model:withTotal});
 assert.match(report.artifacts['summary.html'],/<p>共 2 条<\/p>/);
 assert.match(report.artifacts['summary.html'],/<th>CPU ↓<\/th>/);
 assert.match(report.dataDocument,/共 2 条/);
}finally{db.close();}
