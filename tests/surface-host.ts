import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {analyze,check,resolve} from '../packages/dari-core/src/index.ts';
import {createIntegration} from '../packages/dari-model/src/dari-integration.ts';
import type {SqliteExecutor} from '../packages/dari-model/src/sqlite-executor.ts';

const model=process.argv[2];
if(!model)throw Error('Usage: node tests/surface-host.ts <ontology_ic.wasm>');
const db=new DatabaseSync(':memory:');
const sqlite:SqliteExecutor={
 async read({sql,bindings},count){
  assert.equal(count,undefined);
  return {rows:db.prepare(sql).all(...bindings as SQLInputValue[])};
 },
 async close(){db.close();}
};
const lookup=`data target="中文📡";
data rows=query! {from(ic::NETWORK_DEVICE as d) |> filter(d.name == target)
 |> project({label:d.name}) |> order_by(asc($.label)) |> top(1)};
data row=rows |> into_opt();`;
const source=`${lookup}
data total=query! {from(ic::NETWORK_DEVICE as d) |> count()};
data groups=query! {from(ic::NETWORK_DEVICE as d) |> group_by({label:d.name})
 |> project({label:$.label,n:count()}) |> order_by(desc($.n)) |> top(3)};
answer tree! {Answer [Table(data=rows),UseValue(ref=total),Table(data=groups)]};`;

type Integration=Awaited<ReturnType<typeof createIntegration>>;
async function execute(host:Integration){
 const program=check(source,host.checker,host.options);
 assert.deepEqual(program.bindings.get('groups')!.type.evidence?.ordering,[{key:'n',direction:'desc'}]);
 const {values}=await resolve(program,{}, {model:host.executor,contextContractId:host.options.contextContractId});
 assert.deepEqual(values.rows.map((r:{label:string})=>r.label),['中文📡']);
 assert.equal(values.total,10);
 assert.deepEqual(values.groups.map((r:{label:string;n:number})=>[r.label,r.n]),[['C',4],['A',3],['B',2]]);
}

const live=await createIntegration({model,sqlite});
try{
 db.exec('CREATE TABLE EntNetworkElementView(id TEXT PRIMARY KEY,name TEXT NOT NULL)');
 const insert=db.prepare('INSERT INTO EntNetworkElementView(id,name) VALUES (?,?)');
 for(const [index,name] of ['A','B','C','中文📡','B','C','A','C','A','C'].entries())insert.run('dev-'+index,name);
 live.bridge.startProofs();
 await execute(live);
 const proofs=JSON.parse(JSON.stringify(live.bridge.proofs()));
 assert.ok(!('templates' in proofs));
 assert.equal(proofs.resolutions.length,1);
 const [method,input]=JSON.parse(proofs.resolutions[0][0]);
 assert.equal(method,'compile_program');
 assert.equal(input.displays,undefined);
 assert.deepEqual(input.queries.map((q:any)=>q.name),['rows','total','groups']);
 assert.deepEqual(input.conversions,[{name:'rows',kind:'into_opt'}]);
 const replay=await createIntegration({proofs,sqlite});
 try{await execute(replay);}finally{await replay.close();}

 const swapped=structuredClone(proofs);
 swapped.resolutions[0][1].variants[0].result=swapped.resolutions[0][1].queries[1].result;
 const invalid=await createIntegration({proofs:swapped,sqlite});
 try{
  assert.throws(()=>check(source,invalid.checker,invalid.options),/Inconsistent query variant/);
 }finally{await invalid.close();}
 const altered=structuredClone(proofs);
 altered.resolutions[0][1].queries[0].result.type.max_rows=42;
 const mismatched=await createIntegration({proofs:altered,sqlite});
 try{
  assert.throws(()=>check(source,mismatched.checker,mismatched.options),/Inconsistent query result type for max_rows/);
 }finally{await mismatched.close();}
 live.bridge.resetProofs();
 const mixed=`data first=query! {from(ic::NETWORK_DEVICE as d) |> count()};
 data target="B";
 data rows=query! {from(ic::NETWORK_DEVICE as d) |> filter(d.name==target) |> count()};
 answer tree! {Answer [UseValue(ref=rows)]};`;
 const start=live.bridge.stats.requests;
 const mixedPlan=check(mixed,live.checker,live.options);
 assert.equal(live.bridge.stats.requests-start,1);
 const resolved=await resolve(mixedPlan,{}, {model:live.executor,contextContractId:live.options.contextContractId});
 assert.equal(resolved.values.rows,2);
 assert.throws(()=>check(mixed.replace('data target="B";','').replace('answer tree!', 'data target="B"; answer tree!'),live.checker,live.options),/unknown external name target/);
 const shared=`data stats=query! {from(ic::NETWORK_DEVICE as d) |> group_by({}) |> project({n:count()}) |> into_one()};
 data rows=query! {from(ic::SERVER_FAN as d) |> filter(deny_none(d.slot_number < stats.n)) |> count()};
 answer tree! {Answer [UseValue(ref=rows)]};`;
 const dependent=check(shared,live.checker,live.options);
 assert.deepEqual(dependent.bindings.get('rows')!.parameters![0].path,['stats','n']);
 assert.deepEqual(live.bridge.bind(dependent.bindings.get('rows')!.modelPlan,[10]).bindings,[1,10]);
 const average=`data stats=query! {from(ic::STORAGE_DEVICE as s)
  |> group_by({}) |> project({mean:avg(s.capacity)}) |> into_one()};
 data rows=query! {from(ic::STORAGE_DEVICE as s) |> filter(deny_none(s.capacity < stats.mean)) |> count()};
 answer tree! {Answer [UseValue(ref=rows)]};`;
 const capacity=check(average,live.checker,live.options);
 assert.deepEqual(capacity.bindings.get('rows')!.parameters![0].path,['stats','mean']);
 assert.throws(()=>check(average.replace('from(ic::STORAGE_DEVICE as s) |> filter(deny_none(s.capacity',
  'from(ic::NETWORK_DEVICE_KPI as s) |> filter(deny_none(s.cpu_usage'),live.checker,live.options),/incompatible dimensional families/);
 const renamed=average.replace('data rows=', 'data first=stats; data second=first; data rows=').replace('stats.mean','second.mean');
 const projected=renamed.replace('data rows=', 'data value=second.mean; data threshold=value; data rows=').replace('< second.mean','< threshold');
 for(const [src,path] of [[renamed,['second','mean']],[projected,['threshold']]] as const){
  const before=live.bridge.stats.requests;
  const plan=check(src,live.checker,live.options);
  assert.equal(live.bridge.stats.requests-before,1);
  assert.deepEqual(plan.bindings.get('rows')!.parameters![0].path,path);
  assert.throws(()=>check(src.replace('from(ic::STORAGE_DEVICE as s) |> filter(deny_none(s.capacity',
   'from(ic::NETWORK_DEVICE_KPI as s) |> filter(deny_none(s.cpu_usage'),live.checker,live.options),/incompatible dimensional families/);
 }
 const optionalRow=`data first=query! {from(ic::NETWORK_DEVICE as d) |> filter(d.name=="B")
  |> project({label:d.name}) |> order_by(asc($.label)) |> top(1) |> into_opt()};
 data copy=first; data picked=map_opt(copy,$.label); data needle=picked;
 data matches=query! {from(ic::NETWORK_DEVICE as d) |> filter(deny_none(d.name==needle)) |> count()};
 answer tree! {Answer [UseValue(ref=matches)]};`;
 for(const [label,expected] of [['B',2],['missing',0]] as const){
  const before=live.bridge.stats.requests;
  const plan=check(optionalRow.replace('"B"',JSON.stringify(label)),live.checker,live.options);
  assert.equal(live.bridge.stats.requests-before,1);
  const result=await resolve(plan,{}, {model:live.executor,contextContractId:live.options.contextContractId});
  assert.equal(result.values.matches,expected);
 }
 const common=`data base=query! {from(ic::NETWORK_DEVICE as d) |> project({id:d.id,label:d.name})};
 data selected=query! {from(base as b) |> filter(b.label=="B") |> project({key:b.id})};`;
 const finish=`answer tree! {Answer [UseValue(ref=total)]};`;
 const countRows=(body:string)=>`${common}\n data total=query! {${body} |> count()}; ${finish}`;
 const byName=`from(ic::NETWORK_DEVICE as d) |> filter(exists(d.id, selected.key))
  |> group_by(d) |> project({label:d.name, n:count()})`;
 const byId=`from(base as b) |> filter(exists(b.id, selected.key))
  |> group_by({key:b.id}) |> project({id:$.key, n:count_distinct(b.id)})`;
 const optionalId=`${common}
 data first=query! {selected |> order_by(asc($.key)) |> top(1) |> into_opt()};
 data picked=map_opt(first,$.key);
 data total=query! {from(base as b) |> filter(deny_none(b.id == picked)) |> count()}; ${finish}`;
 for(const [src,want] of [
  [countRows(byName),2], [countRows(byName.replace('exists(', '!exists(')),8],
  [countRows(byId),2], [countRows(byId.replace('from(base as b)','base').replaceAll('b.id','$.id')),2],
  [countRows(byName.replace('group_by(d)','filter(exists(d.id, selected.key)) |> group_by(d)')),2],
  [optionalId,1],[optionalId.replace('"B"','"absent"'),0]
 ] as const){
  const before=live.bridge.stats.requests;
  const plan=check(src,live.checker,live.options);
  assert.equal(live.bridge.stats.requests-before,1);
  const result=await resolve(plan,{}, {model:live.executor,contextContractId:live.options.contextContractId});
  assert.equal(result.values.total,want,src);
 }
 const repeated=countRows('base |> filter(exists($.id, selected.key)) |> group_by({key:$.id,key:$.label}) |> project({id:$.key})');
 const duplicate=analyze(repeated,live.checker,live.options).diagnostics;
 assert.equal(duplicate.length,1,JSON.stringify(duplicate));
 assert.match(duplicate[0].message,/duplicate group key/i);
 assert.equal(duplicate[0].at,repeated.indexOf('key:$.label'));
 assert.throws(()=>check(countRows(byId.replace('b.id, selected','b.label, selected')),live.checker,live.options));
 const grouped=`data rows=query! {from(ic::CURRENT_ALARM as a)
  |> connect(deny_none(a->main_device) as d)
  |> connect(allow_none(d->site) as s)
  |> project({key:s.id,label:s.site_name,alarm:a.alarm_sequence_number})};
 data total=query! {rows |> group_by({id:deny_none($.key)})
  |> project({name:$.label,n:count_distinct($.alarm)}) |> count()}; ${finish}`;
 check(grouped,live.checker,live.options);
 for(const invalid of [grouped.replace('deny_none($.key)','$.key'),
  grouped.replace('name:$.label','name:$.alarm')]){
  assert.ok(analyze(invalid,live.checker,live.options).diagnostics.some(d=>d.code==='model-grouping'));
 }
 assert.throws(()=>check(countRows(byName.replace('group_by(d)','group_by(selected)')),live.checker,live.options));
 const fans=`data rows=query! {
  from_union!(ic::AbstractDevice + ic::WithFan, ic::ALL_DEVICES as d)
  |> connect(deny_none(d->fans) as f)
  |> project({device:d.device_id,fan:f.component_name,health:f.unified_health_status})
  |> order_by(asc($.device),asc($.fan)) |> fit_to_view()};
 answer tree! {Answer [Table(data=rows)]};`;
 check(fans,live.checker,live.options);
 const converted=`data rows=query! {from(ic::NETWORK_INTERFACE_KPI as k)
  |> group_by({}) |> project({rate:convert!(avg(k.inbound_byte_rate), MegabytesPerSecond)}) |> into_one()};
 answer tree! {Answer [UseValue(ref=rows.rate)]};`;
 check(converted,live.checker,live.options);
 assert.throws(()=>check(converted.replace('MegabytesPerSecond','Percent'),live.checker,live.options),/incompatible/);
 const enums=`data rows=query! {from(ic::CURRENT_ALARM as a)
  |> group_by(deny_none(a.severity))
  |> project({severity:$.severity,n:count_if(a.cleared == ic::AlarmCleared::Uncleared)})
  |> include_empty() |> order_by(desc($.n))};
 answer tree! {Answer [Table(data=rows)]};`;
 check(enums,live.checker,live.options);
 assert.throws(()=>check(enums.replace('count_if(a.cleared == ic::AlarmCleared::Uncleared)','max(a.occur_utc)'),live.checker,live.options),/include_empty/);
 const forged=structuredClone(proofs);
 forged.resolutions[0][1].queries[1].exports[0].name='target';
 const forgedHost=await createIntegration({proofs:forged,sqlite});
 try{assert.throws(()=>check(source,forgedHost.checker,forgedHost.options),/Invalid query export/);}
 finally{await forgedHost.close();}
 const time=`data ctx=context! {now:Context::Now};
 data rows=query! {from(ic::CURRENT_ALARM as a) |> filter(a.occur_utc < ctx.now) |> count()};
 answer tree! {Answer [UseValue(ref=rows)]};`;
 const timestamp=check(time,live.checker,live.options).bindings.get('rows')!;
 assert.deepEqual(timestamp.parameters![0].path,['ctx','now']);
 assert.ok(live.bridge.bind(timestamp.modelPlan,[1798185600000]).bindings.length>=1);
 const simple=lookup+'\nanswer tree! {Answer [Table(data=rows)]};';
 const bad=simple.replace('d.name == target','z.name == target');
 const alias=analyze(bad,live.checker,live.options).diagnostics;
 assert.equal(alias.length,1,JSON.stringify(alias));
 assert.match(alias[0].message,/unknown alias z/i);
 assert.equal(alias[0].stage,'model');
 assert.equal(alias[0].at,bad.indexOf('z.name'));
 assert.equal(alias[0].end,bad.indexOf('z.name')+'z.name'.length);
 const wide=simple.replace('top(1)','top(3)');
 const bounds=analyze(wide,live.checker,live.options).diagnostics;
 assert.deepEqual(bounds.map(d=>d.code),['optional-row-bound']);
 assert.equal(bounds[0].at,wide.indexOf('into_opt'));
 console.log('Host compile_program: SQLite lookup, count, grouped top, JSON proof replay, alias spans and into_opt bounds passed');
}finally{
 await live.close();
 await sqlite.close();
}
