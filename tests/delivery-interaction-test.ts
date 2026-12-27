import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createDelivery,type AnswerWidgetMeta,type RuntimeProgram} from '@local/dari-core';
import {createIntegration,createExecution} from '../packages/dari-model/src/dari-integration.ts';
import {openSqlite,type SqliteExecutor} from '../packages/dari-model/src/sqlite-executor.ts';
import {DeliveryRegistry} from '../packages/dari/src/deliveries.ts';

const model=process.argv[2]??new URL('../../../dist/dari_ic.wasm',import.meta.url).pathname;
const options={model,dialect:'Sqlite' as const};
const query=(device:string)=>`query! {
  from(ic::NETWORK_DEVICE_KPI as k)
  |> filter(k.res_id == ic::NetworkDeviceById("${device}"))
  |> project({ts:k.ts,cpu:k.cpu_usage})
  |> order_by(asc($.ts))
  |> fit_to_view()
}`;
const source=`
  data ctx=context! {now:Context::Now};
  data show_extra=ctx.now > instant_from_epoch_millis(1800000000000);
  data extra=${query('extra')};
  data trend=${query('trend')};
  answer tree! {Answer [
    if show_extra [Table(data=extra)] else [],
    Table(data=trend),
    Table(data=trend,spec={labels:{cpu:"CPU mirror"}}),
    LineChart(data=trend,spec={x:$.ts,value:$.cpu,title:"CPU"})
  ]};`;
async function compile(){
  const compiler=await createIntegration({...options,checkOnly:true});
  try{return compiler.compile(source);}finally{await compiler.close();}
}
const artifact=await compile();
const dir=mkdtempSync(join(tmpdir(),'dari-interaction-'));
const path=join(dir,'kpi.sqlite');
const db=new DatabaseSync(path);
try{
  db.exec(`CREATE TABLE NetworkDeviceKPI(cpuUsage REAL,memUsage REAL,resId TEXT NOT NULL,
    deviceName TEXT NOT NULL,parentId TEXT NOT NULL,projectId TEXT NOT NULL,tenantId TEXT NOT NULL,ts TEXT NOT NULL) STRICT`);
  const insert=db.prepare(`INSERT INTO NetworkDeviceKPI VALUES(?,40,?,?,'p','project','t1',?)`);
  for(const id of ['trend','extra'])for(let i=0;i<240;i++){
    insert.run((id==='extra'?60:20)+i%30,id,id,new Date(Date.UTC(2026,11,1,0,i*5)).toISOString());
  }
}finally{db.close();}
const sqlite=openSqlite(path);
// Count actual business SELECTs at the SQLite boundary. Each read sends a page
// (or an overview) and a separate count. SAVEPOINT/RELEASE are not queries.
const sql:string[]=[];
let cursor=0;
function checkpoint(step:string,...expected:string[]){
  const delta=sql.slice(cursor);
  cursor=sql.length;
  console.log(`${step}  +${delta.length} SQL  total=${cursor}  ${delta.join(', ')}`.trimEnd());
  assert.deepEqual(delta.sort(),expected.sort(),step);
}
function detail(offset:number,size:number,id='trend'){
  return [`${id}/detail(${offset},${size})`,`${id}/count`];
}
const overview=['trend/overview','trend/count'];
const initial=[...detail(0,10),...overview,...detail(140,100)];
// Delay only delivery of a completed SQLite result. No timing assumptions or mocked rows.
function gate(){return {ready:Promise.withResolvers<void>(),resume:Promise.withResolvers<void>()};}
let hold:ReturnType<typeof gate>|undefined;
const counted:SqliteExecutor={close:()=>sqlite.close(),async read(page,count){
  const block=hold;hold=undefined;
  const result=await sqlite.read(page,count);
  const [id]=page.bindings;
  assert.ok(id==='trend'||id==='extra');
  assert.match(page.sql,/NetworkDeviceKPI/);
  if(/\bbucket_count\b/i.test(page.sql))sql.push(`${id}/overview`);
  else{
    assert.match(page.sql,/LIMIT \? OFFSET \?/i);
    const [size,offset]=page.bindings.slice(-2);
    sql.push(`${id}/detail(${offset},${size})`);
  }
  if(count){
    assert.match(count.sql,/\bcount\s*\(/i);
    assert.deepEqual(count.bindings,[id]);
    sql.push(`${id}/count`);
  }
  if(block){block.ready.resolve();await block.resume.promise;}
  return result;
}};
const execution=createExecution({...options,sqlite:counted},artifact,source);
// Observe the actual generated query calls. SQL alone cannot distinguish a
// scheduler state update from a separate renderer reading the same page.
const calls:{viewId:string;offset:unknown;windowSize:unknown}[]=[];
const module=execution.program.execution;
const program:RuntimeProgram={...execution.program,execution:{...module,invoke(id,ix){
  const node=module.manifest.nodes[id];
  if(node.kind==='query'&&node.view){
    calls.push({viewId:node.view,offset:ix.state.offset,windowSize:ix.state.windowSize});
  }
  return module.invoke(id,ix);
}}};
const registry=new DeliveryRegistry();
function instance(w:AnswerWidgetMeta){
  assert.ok('instanceId' in w && typeof w.instanceId==='string' && w.instanceId);
  assert.ok('revision' in w && w.revision===0);
  return w.instanceId;
}
async function deliver(epochMillis:number,host=registry){
  const context={epochMillis,timeZone:'UTC'};
  const session=createDelivery(program,{}, {model:execution.executor,contextContractId:'dari-context/v2',context});
  const answer=await session.renderAnswer();
  const widgets=host.open(answer.deliveryId,session,answer.answerWidgets!,program.execution.manifest.views);
  assert.deepEqual(answer.answerTree,widgets.map(({widgetId,component})=>({kind:'Widget',widgetId,...(component==='chart'?{props:{src:'chart_1.svg'}}:{})})));
  const [table,mirror]=widgets.filter(w=>w.binding==='trend'&&w.component==='table');
  assert.equal(table.tablePayload?.rows.length,10);
  assert.deepEqual(table.tablePayload?.rows,mirror.tablePayload?.rows);
  assert.equal(mirror.tablePayload?.columns[1].label,'CPU mirror');
  assert.notEqual(table.viewId,mirror.viewId);
  assert.notEqual(instance(table),instance(mirror));
  const chart=widgets.find(w=>w.binding==='trend'&&w.component==='chart')!;
  assert.deepEqual([table.offset,table.windowSize,table.total],[0,10,240]);
  assert.deepEqual([chart.offset,chart.windowSize,chart.total],[140,100,240]);
  assert.equal(chart.chartPayload?.overview?.mode,'envelope');
  assert.notEqual(instance(table),instance(chart));
  async function update(w:AnswerWidgetMeta,revision:number,offset:number,windowSize:number){
    const instanceId=instance(w);
    const slice=await host.update({method:'viewport',deliveryId:answer.deliveryId,instanceId,revision,offset,windowSize});
    assert.deepEqual([slice.deliveryId,slice.instanceId,slice.revision],[answer.deliveryId,instanceId,revision]);
    assert.ok(!('tableHtml' in slice));
    if(w.component==='table'){
      assert.ok(slice.tablePayload);
      assert.deepEqual(slice.tablePayload.columns,w.tablePayload?.columns);
      assert.equal(slice.tablePayload.rows.length,slice.fetched);
      assert.equal(slice.chartPayload,undefined);
    }else{
      assert.equal(slice.tablePayload,undefined);
      assert.ok(slice.chartPayload);
    }
    return slice;
  }
  return {id:answer.deliveryId,widgets,table,mirror,chart,session,update,context};
}
async function pauseNext<T>(start:()=>Promise<T>){
  const block=hold=gate();
  const pending=start();
  await Promise.race([block.ready.promise,pending.then(()=>assert.fail('expected a fresh SQLite read'))]);
  return {pending,resume:block.resume.resolve,fail:block.resume.reject};
}
try{
  checkpoint('compiler closed');
  const a=await deliver(1790000000000);
  assert.equal(a.widgets.length,3);
  checkpoint('A initial, extra hidden',...initial);
  a.context.epochMillis=1810000000000;
  assert.equal((await a.session.renderAnswer()).deliveryId,a.id);
  checkpoint('A same delivery, original context');
  const {table,mirror,chart,update}=a;
  calls.length=0;
  const page=await update(table,1,10,10);
  assert.deepEqual(calls.splice(0),[{viewId:table.viewId,offset:10,windowSize:10}]);
  assert.equal(page.offset,10);
  assert.match(page.summary,/11–20/);
  checkpoint('A table page, chart +0',...detail(10,10));
  const full=await update(chart,1,0,240);
  assert.deepEqual(calls.splice(0),[{viewId:chart.viewId,offset:0,windowSize:240}]);
  assert.equal(full.chartPayload?.viewGranularity,'overview');
  assert.equal(full.chartPayload?.dataRows.length,80);
  checkpoint('A chart full zoom uses initial overview, table +0');
  const sub=await update(chart,2,20,160);
  assert.equal(sub.chartPayload?.viewGranularity,'overview');
  assert.equal(sub.chartPayload?.dataRows.length,80);
  assert.deepEqual([sub.offset,sub.windowSize],[20,160]);
  checkpoint('A chart subrange, table +0',...overview);
  const points=await update(chart,3,40,60);
  assert.equal(points.chartPayload?.viewGranularity,'detail');
  assert.equal(points.chartPayload?.dataRows.length,60);
  assert.deepEqual([points.offset,points.windowSize],[40,60]);
  checkpoint('A chart detail, table +0',...detail(40,60));
  assert.deepEqual((await update(table,2,10,10)).tablePayload,page.tablePayload);
  checkpoint('A original table page after zoom');
  assert.equal((await update(chart,4,10,10)).chartPayload?.dataRows.length,10);
  checkpoint('A chart reuses identical table slice');
  const b=await deliver(1810000000000);
  const extra=b.widgets.find(w=>w.binding==='extra')!;
  assert.equal(b.widgets.length,4);
  assert.notEqual(a.id,b.id);
  assert.notEqual(table.widgetId,b.table.widgetId);
  assert.equal(table.widgetId,extra.widgetId);
  for(const key of ['table','mirror','chart'] as const){
    assert.ok(a[key].viewId);
    assert.equal(a[key].viewId,b[key].viewId);
    assert.notEqual(instance(a[key]),instance(b[key]));
  }
  checkpoint('B independent initial, extra visible',...initial,...detail(0,10,'extra'));
  await assert.rejects(update(extra,1,0,10),/Inactive or foreign/);
  await assert.rejects(update(b.table,1,10,10),/Inactive or foreign/);
  await assert.rejects(update(table,3,0,240),/Invalid viewport range/);
  checkpoint('A rejects foreign instances and chart-only window');
  assert.deepEqual((await b.update(b.table,1,10,10)).tablePayload,page.tablePayload);
  checkpoint('B table page, extra and chart +0',...detail(10,10));
  const previous=await pauseNext(()=>update(table,3,20,10));
  checkpoint('A table revision 3 held, chart +0',...detail(20,10));
  try{
    const next=await update(table,4,30,10);
    assert.deepEqual([next.instanceId,next.revision,next.offset],[instance(table),4,30]);
    checkpoint('A table revision 4 wins, chart +0',...detail(30,10));
  }finally{previous.resume();}
  await assert.rejects(previous.pending,/Stale viewport result/);
  await assert.rejects(update(table,3,50,10),/Stale viewport revision/);
  checkpoint('A late result and replay rejected');
  calls.length=0;
  const pair=(revision:number,offset:number)=>Promise.allSettled([
    update(table,revision,offset,10),update(mirror,revision,offset,10),
  ]);
  const shared=await pauseNext(()=>pair(5,60));
  // Both scheduler calls must already be in flight before either gets any rows.
  try{
    assert.equal(calls.length,2);
    assert.deepEqual(new Set(calls),new Set([table,mirror].map(w=>({viewId:w.viewId,offset:60,windowSize:10}))));
  }finally{shared.resume();}
  const pages=await shared.pending;
  assert.equal(calls.length,2);
  for(const [index,result] of pages.entries()){
    assert.equal(result.status,'fulfilled');
    assert.equal(result.value.offset,60);
    assert.equal(result.value.tablePayload!.columns[1].label==='CPU mirror',index===1);
  }
  checkpoint('A concurrent tables, one page and one count',...detail(60,10));
  const failed=await pauseNext(()=>pair(6,70));
  failed.fail(Error('transient SQLite response failure'));
  const errors=await failed.pending;
  for(const result of errors){
    assert.equal(result.status,'rejected');
    assert.match(result.reason.message,/transient SQLite response failure/);
  }
  checkpoint('A shared failure, no duplicate read',...detail(70,10));
  const retry=await pair(7,70);
  for(const result of retry){
    assert.equal(result.status,'fulfilled');
    assert.equal(result.value.offset,70);
  }
  checkpoint('A failed entry cleared, retry reads once',...detail(70,10));
  const slow=await pauseNext(()=>pair(8,80));
  try{
    assert.equal((await update(table,9,90,10)).offset,90);
  }finally{slow.resume();}
  const raced=await slow.pending;
  assert.equal(raced[0].status,'rejected');
  assert.match(raced[0].reason.message,/Stale viewport result/);
  assert.equal(raced[1].status,'fulfilled');
  assert.equal(raced[1].value.offset,80);
  checkpoint('A superseding one table leaves its peer live',...detail(80,10),...detail(90,10));
  const closing=await pauseNext(()=>update(chart,5,100,20));
  checkpoint('A chart in flight, table +0',...detail(100,20));
  const closingTables=await pauseNext(()=>pair(10,110));
  checkpoint('A shared page in flight',...detail(110,10));
  registry.release(a.id);
  closing.resume();
  closingTables.resume();
  const released=await closingTables.pending;
  for(const result of released){
    assert.equal(result.status,'rejected');
    assert.match(result.reason.message,/expired/i);
  }
  await assert.rejects(closing.pending,/expired|disposed/i);
  await assert.rejects(update(table,5,60,10),/expired/);
  await assert.rejects(a.session.renderAnswer(),/disposed/i);
  checkpoint('A release rejects pending and new requests');
  assert.equal((await b.update(extra,1,20,10)).offset,20);
  checkpoint('B extra still live, trend +0',...detail(20,10,'extra'));
  registry.dispose();
  await assert.rejects(b.update(b.table,2,20,10),/expired/);
  checkpoint('host disposed');
  assert.equal(sql.length,42);
  // A full page of 10 does not prove EOF. A limit of 100 at the same
  // offset reaches EOF after 88 rows, and only then can limit 88 reuse it.
  const tail=new DeliveryRegistry();
  try{
    const {table:first,mirror:second,update:read}=await deliver(b.context.epochMillis,tail);
    checkpoint('tail fixture',...initial,...detail(0,10,'extra'));
    assert.equal((await read(first,1,152,10)).fetched,10);
    const complete=await read(second,1,152,100);
    assert.equal(complete.fetched,88);
    checkpoint('nonterminal prefix cannot satisfy a larger window',...detail(152,10),...detail(152,100));
    const exact=await read(second,2,152,88);
    assert.deepEqual(exact.tablePayload,complete.tablePayload);
    assert.equal(exact.windowSize,88);
    checkpoint('same source, bindings and proven end');
    assert.equal((await read(first,2,152,87)).fetched,87);
    assert.equal((await read(first,3,153,88)).fetched,87);
    checkpoint('different end or start requires a fresh read',...detail(152,87),...detail(153,88));
    assert.equal(sql.length,58);
  }finally{tail.dispose();}
}finally{
  registry.dispose();await execution.close();await sqlite.close();rmSync(dir,{recursive:true,force:true});
}
