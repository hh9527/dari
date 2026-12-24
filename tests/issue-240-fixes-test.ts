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
    fromCardinality:'One',toCardinality:'Many0',fromRole:'alerts',toRole:'device',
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
   if(last?.kind==='viewport'){
    return {
     container:'viewport',
     element:{kind:'schema',fields},
     minRows:0,
     maxRows:100,
     viewport:{default_limit:10,max_limit:100},
     hasTotal:true,
     receipt:proofTarget(intent,'m240',encoded),
     plan:{intent,kind:'viewport',maxRows:100},
    };
   }
   const maxRows=last?.kind==='take'?last.count:10;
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
  execute(plan:any,_parameters,includeTotal,viewport){
   if(plan?.kind==='viewport'){
    const limit=viewport?.limit??10;
    const rows=Array.from({length:Math.min(limit,25)},(_,i)=>({id:`d${i}`}));
    return {
     rows,
     columns:[{name:'id',type:'String',nullable:false}],
     max_rows:100,
     ...(includeTotal?{total:25}:{}),
    };
   }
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
 const src=`data res = query! {
  from(demo::Device as d)
   |> project({id: d.id, name: d.name})
   |> filter(ends_with($.id, "0"))
   |> group_by({id: $.id})
   |> project({
    id: $.id,
    n: count_if(starts_with_exact($.id, "CE")),
    flag: count_if(contains($.id, "sw"))
   })
   |> order_by(asc($.id)) |> top(5)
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
   {name:'occurred_at',keys:['occur_utc'],temporal:true,nullable_keys:[],description:'告警发生时间'},
   {name:'severity',keys:['severity'],temporal:false,nullable_keys:[],description:'严重级别'},
  ]},
  facts:{kind:'Event',grain:['id']},
 }]}} as Parameters<typeof renderInfo>[1]);
 const text=datasetReceipt[0].text;
 assert.match(text,/time_dimension occur_utc \(dim: occurred_at\)/);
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
  ['ic::DEVICE_MEMORY_SAMPLES',{id:'ic::DEVICE_MEMORY_SAMPLES',names:[],datasets:['mem_a','mem_b'],relations:[]}],
  ['ic::FANS',{id:'ic::FANS',names:[],datasets:['fan_a'],relations:[]}],
 ]);
 const res=routePoints(graph,{from:'ic::DEVICE_MEMORY_SAMPLES',to:'ic::FANS'});
 assert.equal(res.status,'connected');
 assert.ok(res.paths.length>=1);
 assert.deepEqual(res.paths[0].nodes,['datasets/mem_a','datasets/dev','datasets/fan_a']);
}

// 4. Local Table alias & top-level Table alias preserve total_count and fetched_count
{
 const model=makePort();
 const src=`
  data ranked = query! {
   from(demo::Device as d)
    |> project({id: d.id}) |> order_by(asc($.id)) |> top(3)
  };
  data viewed = query! {
   from(demo::Device as d)
    |> project({id: d.id}) |> order_by(asc($.id)) |> fit_to_view()
  };
  data top_alias = ranked;
  data viewed_alias = viewed;
  data local_total = do {
   let t = ranked;
   t.total_count
  };
  data local_fetched = do {
   let t = ranked;
   t.fetched_count
  };
  data alias_total = top_alias.total_count;
  data viewed_total = viewed_alias.total_count;
  answer tree! { Answer [UseValue(ref = local_total), " / ", UseValue(ref = local_fetched), " / ", UseValue(ref = alias_total), " / ", UseValue(ref = viewed_total)] };
 `;
 const checked=check(src,model);
 const out=await resolve(checked,{},{model});
 assert.equal(out.values.local_total,3);
 assert.equal(out.values.local_fetched,3);
 assert.equal(out.values.alias_total,3);
 assert.equal(out.values.viewed_total,25);
}

// 5. Upgraded high-frequency diagnostics + value-entries docs
{
 const model=makePort({},{},new Map([
  ['demo::Device::ALL',{id:'demo::Device::ALL',rowType:'demo::AbstractDevice',datasets:['demo::Device'],members:[{dataset:'demo::Device',symbol:'demo::Device'}],relations:[{symbol:'demo::DEV_ALERT',fromRole:'alerts',toRole:'device',peer:'ds/alert',cardinality:{from:'One',to:'Many0'},members:[{dataset:'demo::Device',relation:'demo::DEV_ALERT'}]}]}],
 ]));

 // 5a. truncate_per removed from docs; explicit usage still gets error suggestions
 assert.equal(valueEntries.truncate_per,undefined);
 assert.match(valueEntries.fit_to_view,/fit_to_view\(\)/);
 const truncErr=analyze(`data r = query! {
  from(demo::Device) |> project({id: $.id})
   |> truncate_per({id: $.id}, 5)
 }; answer tree! { Answer [Table(data = r)] };`,model);
 assert.match(truncErr.diagnostics[0].suggestion??'',/\{key: rows\.col\}/);

 // 5b. legacy relation connect & union_all! peer connect diagnostics
 const uProjConnect1=analyze(`data r = query! {
  from(demo::Device) |> project({id: $.id})
   |> connect(demo::DEV_ALERT)
 }; answer tree! { Answer [Table(data = r)] };`,model);
 assert.equal(uProjConnect1.diagnostics[0].code,'removed-relation-connect');
 assert.match(uProjConnect1.diagnostics[0].suggestion??'',/node->role/);

 const uProjConnect3=analyze(`data u = query! {
  union_all!(demo::AbstractDevice, [from(demo::Device)]) |> project({id: $.id})
 };
 data r = query! {
  from(demo::Alert as al) |> connect(al->device, u as d) |> project({id: al.alert_id})
 }; answer tree! { Answer [Table(data = r)] };`,model);
 assert.ok(['projected-connect-relation','relation-endpoint-mismatch'].includes(uProjConnect3.diagnostics[0].code??''));

 // 5c. union_all! branch with cross-query exists (blocked from alignment by distinct)
 const unionExists=analyze(`data peer = query! {
  from(demo::Alert) |> project({device_id: $.device_id})
 };
 data r = query! {
  union_all!(demo::AbstractDevice, [
   from(demo::Device as a) |> filter(exists(a.id, peer.device_id)) |> distinct(),
   from(demo::Device)
  ]) |> project({id: $.id})
 }; answer tree! { Answer [Table(data = r)] };`,model);
 assert.equal(unionExists.diagnostics[0].code,'union-alignment');
 assert.match(unionExists.diagnostics[0].suggestion??'',/into_opt \+ map_opt/);

 // 5e. Inlined data plan error keeps original planOwner asset
 const spanReport=analyze(`
  data base = query! {
   from(demo::Device as a) |> project({id: a.id}) |> filter(a.id == "x")
  };
  data traffic = query! {
   from(base) |> project({id: $.id})
  };
  answer tree! { Answer [Table(data = traffic)] };
 `,model);
 assert.equal(spanReport.diagnostics[0].asset,'base');
}

// 6. Relation diagnostics distinguish known results and out-of-scope columns.
{
 const model=makePort();
 const peer=(suffix:string)=>`data peer = query! {
  from(demo::Device as a) |> project({id: a.id}) ${suffix}
 };`;
 const query=(operation:string)=>`data r = query! {
  from(demo::Device as a) |> project({id: a.id}) ${operation}
  |> order_by(asc($.id)) |> top(5)
 }; answer tree! { Answer [] };`;
 for(const operation of ['|> connect(deny_none(peer) as p)','|> filter(exists(peer))','|> filter(exists($.id, peer.id))']){
  const result=analyze(peer('|> order_by(asc($.id)) |> fit_to_view()')+query(operation),model);
  assert.equal(result.diagnostics[0].code,'materialized-top-level-data');
  assert.match(result.diagnostics[0].reason??'',/peer.*fit_to_view/);
  assert.match(result.diagnostics[0].suggestion??'',/普通关系查询/);
  check(peer('')+query(operation),model);
 }
 const comparison=analyze(peer('')+query('|> filter($.id == max(peer.id))'),model);
 assert.equal(comparison.diagnostics[0].code,'cross-query-scalar-unsupported');
 assert.match(comparison.diagnostics[0].suggestion??'',/exists\(当前列, peer\.id\)/);
 const scalarView=peer('|> order_by(asc($.id)) |> fit_to_view()');
 check(scalarView+'data total = peer.total_count; answer tree! { Answer [UseValue(ref = total)] };',model);
 check(scalarView+`data r = query! {from(demo::Device as peer) |> filter(peer.id == "d1")
  |> project({id: peer.id}) |> order_by(asc($.id)) |> top(5)}; answer tree! { Answer [] };`,model);
}

// 7. Optional end-to-end verification against rebuilt ontology_ic.wasm + SQLite when available
const wasmUrl=new URL('../../lab-ontology/dist/ontology_ic.wasm',import.meta.url);
if(existsSync(wasmUrl)){
 const bridge=await openModel(wasmUrl.pathname,'Sqlite');
 const db=new DatabaseSync(':memory:');
 try{
  const schemaCheck=`data r = query! {
   from(ic::NETWORK_DEVICE) |> project({mfg: $.manufacturer, name: $.name})
    |> group_by({mfg: $.mfg}) |> project({
     mfg: $.mfg,
     ce_count: count_if(starts_with_exact($.name, "CE")),
     sw_count: count_if(contains($.name, "sw"))
    }) |> order_by(desc($.ce_count), asc($.mfg)) |> top(5)
  }; answer tree! { Answer [Table(data = r)] };`;
  const compiled=check(schemaCheck,bridge.model);
  assert.ok(compiled);
  // Check allow_none + avg grain failure message from ontology_ic.wasm
  const grainErr=analyze(`data r = query! {
   from(ic::NETWORK_DEVICE as d)
    |> connect(allow_none(d->kpis) as k)
    |> connect(allow_none(d->ports) as p)
    |> group_by(d)
    |> project({id: d.id, avg_cpu: avg(k.cpu_usage)})
    |> order_by(asc($.id)) |> top(5)
  }; answer tree! { Answer [Table(data = r)] };`,bridge.model);
  const [grainDiagnostic]=grainErr.diagnostics;
  assert.match(grainDiagnostic.message,/关联可能展开记录，无法证明 avg 的输入粒度/);
  if(grainDiagnostic.code!=='model-capability'){
   assert.equal(grainDiagnostic.code,'aggregate-input-grain');
   assert.match(grainDiagnostic.reason??'',/ic::NETWORK_DEVICE_KPI\.cpu_usage/);
   assert.match(grainDiagnostic.suggestion??'',/filter\(exists\(right\)\)/);
   assert.match(grainDiagnostic.suggestion??'',/右侧每个关联键最多一行/);
  }

  // 6b. Verify D6-001 peer column aggregation after connect(... as smp) + group_by + avg(smp.col)
  const d6PeerAvg=`
   data ctx = context! { now: Context::Now, tz: Context::ClientTz };
   data window = rolling_range(ctx.now, days(7));
   data top5 = query! {
    from(ic::PON_OLT as olt)
     |> connect(deny_none(olt->kpis) as smp)
     |> filter(in_range(smp.ts, window))
     |> group_by({olt: olt.id, day: time_bucket(smp.ts, BucketUnit::Day, ctx.tz)})
     |> project({olt: $.olt, day: $.day, daily_rate: avg(smp.unreachable_rate)})
     |> order_by(desc($.daily_rate), asc($.olt), asc($.day)) |> top(5)
   };
   answer tree! { Answer [Table(data = top5)] };
  `;
  const compiledD6=check(d6PeerAvg,bridge.model,{host:dariHost,contextType:{kind:'schema',fields:{epochMillis:{kind:'scalar',name:'Instant'},timeZone:{kind:'option',inner:{kind:'scalar',name:'String'}}}},contextContractId:'ctx'});
  assert.ok(compiledD6);
  // Model-side UnionSet allow_none rejection (moved from mock model check)
  const unionAllowNone=analyze(`data u = query! {
   from_union!(ic::AbstractDevice, ic::ALL_DEVICES)
  };
  data r = query! {
   from(ic::CURRENT_ALARM as a)
    |> connect(allow_none(a->main_device), u as dev) |> project({id: a.alarm_sequence_number})
  }; answer tree! { Answer [Table(data = r)] };`,bridge.model);
  assert.equal(unionAllowNone.diagnostics[0].code,'abstract-union');
  assert.match(unionAllowNone.diagnostics[0].suggestion??'',/做差.*!exists/);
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
 const outPost=await resolve(compiledPost,{},{model:ctxModel,contextContractId:'c1',context:{epochMillis:nowMs,timeZone:'Asia/Shanghai'}});
 assert.equal(outPost.values.s,Date.parse('2026-12-18T16:00:00Z'));
 assert.equal(outPost.values.e,nowMs);

 // Unknown postfix macro still rejected cleanly
 const badMacro=analyze(`data x = rolling_range(Instant("2026-12-19T00:00:00Z"), days(1)).foo!(); answer tree! { Answer [UseValue(ref = x)] };`,ctxModel);
 assert.match(badMacro.diagnostics[0].message,/Unknown postfix macro foo/);

 // 7a. exists-column suggestion (out-of-scope node column inside exists)
 const existsColErr=analyze(`data ids = query! {
  from(demo::Alert) |> project({device_id: $.device_id})
 };
 data r = query! {
  from(demo::Device as d) |> filter(exists(wrong.id, ids.device_id)) |> project({id: $.id})
 }; answer tree! { Answer [Table(data = r)] };`,ctxModel);
 assert.equal(existsColErr.diagnostics[0].code,'exists-column');
 assert.match(existsColErr.diagnostics[0].suggestion??'',/\$\.列名|project/);

 // 7b. unknown-binding hint
 const selfRefErr=analyze(`data r = query! {
  from(demo::Device) |> filter(k.id == "x") |> project({id: $.id})
 }; answer tree! { Answer [Table(data = r)] };`,ctxModel);
 assert.equal(selfRefErr.diagnostics[0].code,'unknown-binding');

 // 7c. unknown-cast-target suggestion
 const badCastErr=analyze(`data r = query! {
  union_all!(demo::Device, [from(demo::Device), from(demo::Device)]) |> project({id: $.id})
 }; answer tree! { Answer [Table(data = r)] };`,ctxModel);
 assert.equal(badCastErr.diagnostics[0].code,'unknown-cast-target');
 assert.match(badCastErr.diagnostics[0].suggestion??'',/filter\(cond1 \|\| cond2\)/);
}

// A source measure keeps its meaning across identity grouping. A projected
// result column can still be aggregated by a later query at a new grain.
{
 const model=makePort();
 const reading=model.datasets['demo::Alert'];
 const owner=model.datasets['demo::Device'];
 owner.identityAttributes=['name'];
 for(const [symbol,kind] of [['reading','dimension'],['reading_mean','measure'],['reading_latest','measure']] as const){
  reading.members[symbol]={symbol,id:symbol,owner:reading.id,kind,type:floatT,observation:kind==='dimension'};
 }
 const draft=(group:string,metric:string,related=true)=>`data stats=query! {
  from(demo::Alert as k)
  ${related?'|> connect(deny_none(k->device) as d)':''}
  |> group_by(${group})
  |> project({name: ${related?'d.name':'k.alert_id'}, metric: ${metric}})
  |> order_by(desc($.metric)) |> top(5)
 }; answer tree! {Answer [Table(data = stats)]};`;
 let modelCalls=0;
 const groupingError='dimension is not authorized for grouping: node_1.name';
 const rejectingModel={...model,check_type(){
  modelCalls++;
  throw new ModelCheckFailure([{message:groupingError,code:'model-grouping'}]);
 }};
 for(const aggregate of ['max(k.reading_latest)','avg(k.reading_mean)']){
  const source=draft('d',aggregate);
  const [diagnostic]=analyze(source,rejectingModel).diagnostics;
  assert.equal(diagnostic.code,'measure-double-aggregate');
  assert.equal(source.slice(diagnostic.at,diagnostic.end),aggregate);
  assert.equal(diagnostic.asset,'stats');
 }
 assert.equal(modelCalls,0);

 const crossGrain=draft('d','k.reading_mean');
 const [grainDiagnostic]=analyze(crossGrain,rejectingModel).diagnostics;
 assert.equal(grainDiagnostic.code,'measure-grain-mismatch');
 assert.equal(crossGrain.slice(grainDiagnostic.at,grainDiagnostic.end),'k.reading_mean');
 assert.match(grainDiagnostic.suggestion??'',/avg\(k\.reading\)/);
 assert.equal(grainDiagnostic.asset,'stats');
 assert.equal(modelCalls,1);

 const rootLatest=draft('k','k.reading_latest',false);
 const latestRejectingModel={...model,check_type(){
  throw new ModelCheckFailure([{message:'plan projection contains an invalid expression'}]);
 }};
 const [latestDiagnostic]=analyze(rootLatest,latestRejectingModel).diagnostics;
 assert.equal(latestDiagnostic.code,'latest-measure-projection-unsupported');
 assert.equal(rootLatest.slice(latestDiagnostic.at,latestDiagnostic.end),'k.reading_latest');
 assert.match(latestDiagnostic.suggestion??'',/LATEST_PER_ENTITY/);
 assert.equal(latestDiagnostic.asset,'stats');
 assert.equal(analyze(draft('k','k.reading_mean',false),latestRejectingModel).diagnostics[0].code,'model-capability');
 assert.equal(analyze(draft('d','avg(k.reading)'),rejectingModel).diagnostics[0].code,'model-grouping');

 const checkFixture=model.check_type;
 model.check_type=(intent,encoded)=>{
  const checked=checkFixture(intent,encoded);
  const project=intent.steps.findLast(step=>step.kind==='project');
  assert.equal(project?.value.kind,'record');
  const fields=Object.fromEntries(Object.keys(project.value.fields).map(name=>[name,
   name==='id'?strT:name==='name'?(intent.source.kind==='regroup'?optStrT:strT):floatT
  ]));
  return {...checked,element:{kind:'schema',fields}};
 };
 for(const source of [draft('d','avg(k.reading)'),draft('{device: d}','avg(k.reading)'),crossGrain,rootLatest]){
  assert.deepEqual(analyze(source,model).diagnostics,[]);
 }
 const restated=`data samples = query! {
  from(demo::Alert as k) |> group_by(k) |> project({id: k.alert_id, metric: k.reading_mean})
 };
 data totals = query! {
  from(samples) |> group_by({}) |> project({peak: max($.metric)})
 };
 answer tree! {Answer [Table(data = totals)]};`;
 assert.deepEqual(analyze(restated,model).diagnostics,[]);
}

console.log('Issue #240 Batch 1 + Batch 2 fixes (projected text ops, info receipt, route expansion, local total_count, diagnostics & spans) passed');
