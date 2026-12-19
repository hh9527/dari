import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {analyze,check,resolve,proofTarget,ModelCheckFailure,type ModelPort} from '../packages/dari-core/src/index.ts';
import {renderInfo} from '../packages/dari-model/src/info-receipt.ts';
import {routePoints} from '../packages/dari-model/src/point-navigation.ts';
import {openModel} from '../packages/dari-model/src/telora-model.ts';
import {dariHost} from '../packages/dari-model/src/dari-host.ts';
import type {SemanticGraph} from '../packages/dari-model/src/knowledge-graph.ts';
import {valueEntries} from '../packages/dsh/dsh-plugin-dari/src/value-entries.ts';

const strT={kind:'scalar' as const,name:'String'};
const intT={kind:'scalar' as const,name:'Int'};
const floatT={kind:'scalar' as const,name:'Float'};
const optStrT={kind:'option' as const,inner:strT};

function makePort(extraDatasets:Record<string,any>={},extraRelations:Record<string,any>={},abstractDatasetUnions?:ModelPort['abstractDatasetUnions'],onCheck?:(intent:any,encoded:any)=>void):ModelPort{
 return {
  contractId:'m240',implementationId:'m240',
  datasets:{
   'demo::Device':{
    kind:'dataset',id:'ds/device',symbol:'demo::Device',identityKeys:['id'],grainKeys:['id'],
    members:{
     id:{kind:'dimension',id:'id',symbol:'id',owner:'ds/device',type:strT,capabilities:{projectable:true,groupable:true,orderable:true,filters:['Eq','Ne','StartsWith','StartsWithExact','Contains','EndsWith']}},
     name:{kind:'dimension',id:'name',symbol:'name',owner:'ds/device',type:optStrT,capabilities:{projectable:true,groupable:true,orderable:true,filters:['Eq','Ne','StartsWith','Contains','EndsWith']}},
    },
   },
   'demo::Alert':{
    kind:'dataset',id:'ds/alert',symbol:'demo::Alert',identityKeys:['alert_id'],grainKeys:['alert_id'],
    members:{
     alert_id:{kind:'dimension',id:'alert_id',symbol:'alert_id',owner:'ds/alert',type:strT,capabilities:{projectable:true,groupable:true,orderable:true,filters:['Eq']}},
     device_id:{kind:'dimension',id:'device_id',symbol:'device_id',owner:'ds/alert',type:strT,capabilities:{projectable:true,groupable:true,orderable:true,filters:['Eq']}},
    },
   },
   'demo::Sample':{
    kind:'dataset',id:'ds/sample',symbol:'demo::Sample',identityKeys:['sample_id'],grainKeys:['sample_id'],
    members:{
     sample_id:{kind:'dimension',id:'sample_id',symbol:'sample_id',owner:'ds/sample',type:strT,capabilities:{projectable:true,groupable:true,orderable:true,filters:['Eq']}},
     val:{kind:'measure',id:'val',symbol:'val',owner:'ds/sample',type:floatT},
    },
   },
   ...extraDatasets,
  },
  relations:{
   'demo::DEV_ALERT':{
    kind:'relation',id:'rel/dev_alert',symbol:'demo::DEV_ALERT',
    from:'ds/device',to:'ds/alert',cardinality:{from:'One',to:'Many0'},
    fromCardinality:'One',toCardinality:'Many0',
   },
   ...extraRelations,
  },
  castTargets:new Map([
   ['demo::AbstractDevice',{sources:['demo::Device'],dimensions:[{name:'id',type_name:'String'}],measures:[]}],
  ]),
  ...(abstractDatasetUnions?{abstractDatasetUnions}:{}),
  check_type(intent,encoded){
   onCheck?.(intent,encoded);
   const last=intent.steps.at(-1);
   const proj=intent.steps.findLast((s:any)=>s.kind==='project');
   const fields:Record<string,any>={};
   const fieldsObj=proj?.body?.fields??proj?.fields??proj?.value?.fields;
   if(Array.isArray(fieldsObj)){
    for(const f of fieldsObj)fields[f.name]=f.name==='id'||f.name==='name'?strT:intT;
   }
   if(!Object.keys(fields).length)fields.id=strT;
   const maxRows=last?.kind==='take'||last?.kind==='truncate'?last.count:10;
   const minRows=0;
   return {
    container:intent.container??'table',
    element:{kind:'schema',fields},
    minRows,
    maxRows,
    hasTotal:true,
    receipt:proofTarget(intent,'m240',encoded),
    plan:{intent,maxRows},
   };
  },
  execute(plan:any,_parameters,includeTotal){
   const maxRows=plan?.maxRows??10;
   const rows=Array.from({length:Math.min(3,maxRows)},(_,i)=>({id:`d${i}`}));
   return {
    rows,
    columns:[{name:'id',type:'String',nullable:false}],
    max_rows:maxRows,
    ...(includeTotal?{total:25}:{}),
   };
  },
 };
}

// 1. compiler.ts forwards projected text predicates into wire Calls
{
 let capturedEncoded:any;
 const model=makePort({}, {}, undefined, (_intent,encoded)=>{capturedEncoded=encoded;});
 const src=`data res = query_remote! {
  let d = from(demo::Device);
  let p = d |> project({id: d.id, name: d.name});
  let f = p |> filter(ends_with(p.id, "0"));
  let g = f |> group_by({id: f.id}) |> project({
   id: f.id,
   n: count_if(starts_with_exact(f.id, "CE")),
   flag: count_if(contains(f.id, "sw"))
  });
  g |> order_by(asc($.id)) |> top(5)
 }; answer tree! { Answer [Table(data = res)] };`;
 check(src,model);
 const wire=JSON.parse(capturedEncoded.json);
 const projStep=wire.steps.findLast((s:any)=>s.kind==='project');
 const nCall=projStep.body.fields.find((f:any)=>f.name==='n').value;
 assert.equal(nCall.name,'count_if');
 assert.equal(nCall.args[0].name,'starts_with_exact');
}

// 2. info-receipt.ts puts field name first for time_dimension and regular dimensions
{
 const datasetReceipt=renderInfo({}, {data:{items:[{
  kind:'Dataset',id:'datasets/alarm',
  dari:{symbol:'ic::Alarm',dimensions:[
   {name:'occurred_at',keys:['alarm_occur_utc_raw'],temporal:true,nullable_keys:[],description:'告警发生时间'},
   {name:'severity',keys:['severity'],temporal:false,nullable_keys:[],description:'严重级别'},
  ]},
  facts:{kind:'Event',grain:['id']},
 }]}} as Parameters<typeof renderInfo>[1]);
 const text=datasetReceipt[0].text;
 assert.match(text,/time_dimension alarm_occur_utc_raw \(dim: occurred_at\)/);
 assert.doesNotMatch(text,/time_dimension occurred_at \[/);
 assert.match(text,/`dimension severity`/);
}

// 3. point-navigation.ts expands UnionSet endpoints to member datasets when direct union path is not_connected
{
 const graph:SemanticGraph={
  datasets:{mem_a:{},mem_b:{},fan_a:{},dev:{}},
  relations:{
   r1:{from_dataset:'datasets/mem_a',to_dataset:'datasets/dev'},
   r2:{from_dataset:'datasets/fan_a',to_dataset:'datasets/dev'},
  },
  types:{},tools:{},items:[],
 };
 graph.abstractDatasetUnions=new Map([
  ['ic::DeviceMemorySample::ALL',{id:'ic::DeviceMemorySample::ALL',names:[],datasets:['mem_a','mem_b'],relations:[]}],
  ['ic::Fan::ALL',{id:'ic::Fan::ALL',names:[],datasets:['fan_a'],relations:[]}],
 ]);
 const res=routePoints(graph,{from:'ic::DeviceMemorySample::ALL',to:'ic::Fan::ALL'});
 assert.equal(res.status,'connected');
 assert.ok(res.paths.length>=1);
 assert.deepEqual(res.paths[0].nodes,['datasets/mem_a','datasets/dev','datasets/fan_a']);
}

// 4. Local Table alias & top-level Table alias preserve total_count and fetched_count
{
 const model=makePort();
 const src=`
  data truncated = query_remote! {
   let d = from(demo::Device);
   d |> project({id: d.id}) |> order_by(asc($.id)) |> truncate(3)
  };
  data top_alias = truncated;
  data local_total = do {
   let t = truncated;
   t.total_count
  };
  data local_fetched = do {
   let t = truncated;
   t.fetched_count
  };
  data alias_total = top_alias.total_count;
  answer tree! { Answer [UseValue(ref = local_total), " / ", UseValue(ref = local_fetched), " / ", UseValue(ref = alias_total)] };
 `;
 const checked=check(src,model);
 const out=resolve(checked,{},{model});
 assert.equal(out.values.local_total,25);
 assert.equal(out.values.local_fetched,3);
 assert.equal(out.values.alias_total,25);
}

// 5. Upgraded high-frequency diagnostics + value-entries docs
{
 const model=makePort({},{},new Map([
  ['demo::Device::ALL',{id:'demo::Device::ALL',rowType:'demo::AbstractDevice',datasets:['demo::Device'],members:[{dataset:'demo::Device',symbol:'demo::Device'}],relations:[]}],
 ]));

 // 5a. truncate_per docs & error suggestions
 assert.match(valueEntries.truncate_per,/partition_total_count/);
 assert.match(valueEntries.truncate_per,/\{key: rows\.col\}/);
 const truncErr=analyze(`data r = query_remote! {
  let d = from(demo::Device) |> project({id: $.id});
  d |> truncate_per({id: d.id}, 5)
 }; answer tree! { Answer [Table(data = r)] };`,model);
 assert.match(truncErr.diagnostics[0].suggestion??'',/\{key: rows\.col\}/);

 // 5b. connect on union_all! / projected result (1-arg and 3-arg)
 const uProjConnect1=analyze(`data r = query_remote! {
  let a = from(demo::Device) |> project({id: demo::Device.id});
  a |> connect(demo::DEV_ALERT)
 }; answer tree! { Answer [Table(data = r)] };`,model);
 assert.equal(uProjConnect1.diagnostics[0].code,'projected-connect-relation');
 assert.match(uProjConnect1.diagnostics[0].suggestion??'',/filter\(exists\(/);

 const uProjConnect3=analyze(`data r = query_remote! {
  let d1 = from(demo::Device);
  let u = union_all!(demo::AbstractDevice, [d1]);
  let al = from(demo::Alert);
  al |> connect(demo::DEV_ALERT, u, al) |> project({id: al.alert_id})
 }; answer tree! { Answer [Table(data = r)] };`,model);
 assert.ok(['projected-connect-relation','relation-endpoint-mismatch'].includes(uProjConnect3.diagnostics[0].code??''));
 assert.match(uProjConnect3.diagnostics[0].suggestion??'',/filter\(exists\(/);

 // 5c. union_all! branch with cross-query exists (blocked from alignment by distinct)
 const unionExists=analyze(`data r = query_remote! {
  let a = from(demo::Device);
  let peer = from(demo::Alert) |> project({device_id: $.device_id});
  let b1 = a |> filter(exists(a.id, peer.device_id)) |> distinct();
  let b2 = from(demo::Device);
  union_all!(demo::AbstractDevice, [b1, b2]) |> project({id: $.id})
 }; answer tree! { Answer [Table(data = r)] };`,model);
 assert.equal(unionExists.diagnostics[0].code,'union-alignment');
 assert.match(unionExists.diagnostics[0].suggestion??'',/into_opt \+ map_opt/);

 // 5d. UnionSet allow_none suggestion
 const unionAllowNone=analyze(`data r = query_remote! {
  let a = from(demo::Alert);
  let u = from_union!(demo::AbstractDevice, demo::Device::ALL);
  a |> connect(allow_none(demo::DEV_ALERT), u, a) |> project({id: a.alert_id})
 }; answer tree! { Answer [Table(data = r)] };`,model);
 assert.equal(unionAllowNone.diagnostics[0].code,'abstract-union');
 assert.match(unionAllowNone.diagnostics[0].suggestion??'',/做差.*!exists/);

 // 5e. Inlined data plan error keeps original planOwner asset
 const spanReport=analyze(`
  data base = query_remote! {
   let a = from(demo::Device);
   let b = from(demo::Alert);
   a |> filter(b.device_id == "x") |> project({id: a.id})
  };
  data traffic = query_remote! {
   base |> project({id: base.id})
  };
  answer tree! { Answer [Table(data = traffic)] };
 `,model);
 assert.equal(spanReport.diagnostics[0].asset,'base');
 assert.match(spanReport.diagnostics[0].reason??'',/当前可见的关系绑定：a/);
}

// 6. Optional end-to-end verification against rebuilt ic-model.wasm + SQLite when available
const wasmUrl=new URL('../../lab-ontology/dist/ic-model.wasm',import.meta.url);
if(existsSync(wasmUrl)){
 const bridge=await openModel(wasmUrl.pathname,'Sqlite');
 const db=new DatabaseSync(':memory:');
 try{
  const schemaCheck=`data r = query_remote! {
   let s = from(ic::NetworkDevice::SOURCE) |> project({mfg: $.manufacturer, name: $.device_name});
   s |> group_by({mfg: $.mfg}) |> project({
    mfg: $.mfg,
    ce_count: count_if(starts_with_exact($.name, "CE")),
    sw_count: count_if(contains($.name, "sw"))
   }) |> order_by(desc($.ce_count), asc($.mfg)) |> truncate(5)
  }; answer tree! { Answer [Table(data = r)] };`;
  const compiled=check(schemaCheck,bridge.model);
  assert.ok(compiled);
  // Check allow_none + avg grain failure message from ic-model.wasm
  const grainErr=analyze(`data r = query_remote! {
   let d = from(ic::NetworkDevice::SOURCE);
   let k = from(ic::NetworkDeviceKpi::SOURCE);
   let p = from(ic::NetworkPort::SOURCE);
   d |> connect(allow_none(ic::NETWORK_DEVICE_KPI_BELONGS_TO_NETWORK_DEVICE), k, d)
     |> connect(allow_none(ic::PORT_BELONGS_TO_NETWORK_DEVICE), p, d)
     |> group_by(d)
     |> project({id: d.id, avg_cpu: avg(k.device_cpu_sample)})
     |> order_by(asc($.id)) |> truncate(5)
  }; answer tree! { Answer [Table(data = r)] };`,bridge.model);
  assert.match(grainErr.diagnostics.map(d=>d.message).join('\n'),/请先在明细侧按实体分组聚合，再将聚合结果左连回主表/);

  // 6b. Verify D6-001 peer column aggregation after connect(...).as!(smp) + group_by + avg(smp.col)
  const d6PeerAvg=`
   data ctx = context! { now: Context::Now, tz: Context::ClientTz };
   data window = rolling_range(ctx.now, days(7));
   data top5 = query_remote! {
    let olt = from(ic::PonDevice::OLT);
    let smp = from(ic::PonDeviceKpi::SOURCE);
    let pairs = olt |> connect(deny_none(ic::PON_DEVICE_HAS_KPI), olt, smp);
    let inwin = pairs |> filter(in_range(smp.ts, window));
    let daily = inwin |> group_by({olt: olt.id, day: time_bucket(smp.ts, BucketUnit::Day, ctx.tz)})
      |> project({olt: $.olt, day: $.day, daily_rate: avg(smp.ne_unreachable_rate)});
    daily |> order_by(desc($.daily_rate), asc($.olt), asc($.day)) |> top(5)
   };
   answer tree! { Answer [Table(data = top5)] };
  `;
  const compiledD6=check(d6PeerAvg,bridge.model,{host:dariHost,contextType:{kind:'schema',fields:{epochMillis:{kind:'scalar',name:'Instant'},timeZone:{kind:'option',inner:{kind:'scalar',name:'String'}}}},contextContractId:'ctx'});
  assert.ok(compiledD6);
 }finally{
  db.close();
  await bridge.close();
 }
}

// 7. Session b6ed0f97 P1: postfix field access on calls (<expr>.field) + 4 upgraded diagnostics
{
 const ctxModel=makePort();
 const postFieldSrc=`
  data ctx = context! { now: Context::Now, tz: Context::ClientTz };
  data s = day_range(date_of(ctx.now, ctx.tz), ctx.tz).start;
  data e = rolling_range(ctx.now, days(7)).end;
  answer tree! { Answer [UseValue(ref = s), " -> ", UseValue(ref = e)] };
 `;
 const ctxSchema={kind:'schema' as const,fields:{epochMillis:{kind:'scalar' as const,name:'Instant'},timeZone:{kind:'option' as const,inner:{kind:'scalar' as const,name:'String'}}}};
 const compiledPost=check(postFieldSrc,ctxModel,{host:dariHost,contextType:ctxSchema,contextContractId:'c1'});
 const nowMs=Date.parse('2026-12-19T12:00:00Z');
 const outPost=resolve(compiledPost,{},{model:ctxModel,contextContractId:'c1',context:{epochMillis:nowMs,timeZone:'Asia/Shanghai'}});
 assert.equal(outPost.values.s,Date.parse('2026-12-18T16:00:00Z'));
 assert.equal(outPost.values.e,nowMs);

 // Unknown postfix macro still rejected cleanly
 const badMacro=analyze(`data x = rolling_range(Instant("2026-12-19T00:00:00Z"), days(1)).foo!(); answer tree! { Answer [UseValue(ref = x)] };`,ctxModel);
 assert.match(badMacro.diagnostics[0].message,/Unknown postfix macro foo/);

 // 7a. exists-column suggestion (same-line let self-ref inside exists)
 const existsColErr=analyze(`data r = query_remote! {
  let ids = from(demo::Alert) |> project({device_id: $.device_id});
  let hit = from(demo::Device) |> filter(exists(hit.id, ids.device_id));
  hit |> project({id: $.id})
 }; answer tree! { Answer [Table(data = r)] };`,ctxModel);
 assert.equal(existsColErr.diagnostics[0].code,'exists-column');
 assert.match(existsColErr.diagnostics[0].suggestion??'',/\$\.列名|project/);

 // 7b. unknown-binding same-line self-ref hint
 const selfRefErr=analyze(`data r = query_remote! {
  let k = from(demo::Device) |> filter(k.id == "x");
  k |> project({id: $.id})
 }; answer tree! { Answer [Table(data = r)] };`,ctxModel);
 assert.equal(selfRefErr.diagnostics[0].code,'unknown-binding');
 assert.match(selfRefErr.diagnostics[0].suggestion??'',/\$\.字段/);

 // 7c. unknown-cast-target suggestion
 const badCastErr=analyze(`data r = query_remote! {
  let a = from(demo::Device);
  let b = from(demo::Device);
  union_all!(demo::Device, [a, b]) |> project({id: $.id})
 }; answer tree! { Answer [Table(data = r)] };`,ctxModel);
 assert.equal(badCastErr.diagnostics[0].code,'unknown-cast-target');
 assert.match(badCastErr.diagnostics[0].suggestion??'',/filter\(cond1 \|\| cond2\)/);
}

console.log('Issue #240 Batch 1 + Batch 2 fixes (projected text ops, info receipt, route expansion, local total_count, diagnostics & spans) passed');
