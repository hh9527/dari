import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {analyze,check,resolve} from '../packages/dari-core/src/index.ts';
import {renderInfo} from '../packages/dari-model/src/info-receipt.ts';
import {routePoints} from '../packages/dari-model/src/point-navigation.ts';
import {openModel} from './legacy-model.ts';
import type {SemanticGraph} from '../packages/dari-model/src/knowledge-graph.ts';
import {valueEntries} from '../packages/dsh/dsh-plugin-dari/src/value-entries.ts';

import {artifact,surfaceTestModel} from './surface-test-model.ts';
import {createIntegration} from '../packages/dari-model/src/dari-integration.ts';
import {closeTestModel,compile as compileLocal,resolve as resolveLocal} from './support.ts';
const {model,compile,captured,close}=await surfaceTestModel();
try {
// 1. compiler.ts forwards projected text predicates into wire Calls
{
 const src=`data res = query! {
  from(ic::NETWORK_DEVICE as d)
   |> project({id: d.name, name: d.name})
   |> filter(ends_with($.id, "0"))
   |> group_by({id: $.id})
   |> project({
    id: $.id,
    n: count_if(starts_with_exact($.id, "CE")),
    flag: count_if(contains($.id, "sw"))
   })
   |> order_by(asc($.id)) |> top(5)
 }; answer tree! { Answer [Table(data = res)] };`;
 compile(src);
 const wire=captured[0];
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

 const src=`
  data ranked = query! {
   from(ic::NETWORK_DEVICE as d)
    |> project({id: d.id}) |> order_by(asc($.id)) |> top(3)
  };
  data viewed = query! {
   from(ic::NETWORK_DEVICE as d)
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
  answer tree! { Answer [UseValue(ref = local_total), " / ", UseValue(ref = local_fetched), " / ", UseValue(ref = alias_total), " / ", UseValue(ref = viewed_total), Table(data = viewed_alias)] };
 `;
 const db=new DatabaseSync(':memory:');
 db.exec(`CREATE TABLE EntNetworkElementView(id TEXT PRIMARY KEY);
  WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<25)
  INSERT INTO EntNetworkElementView SELECT CAST(i AS TEXT) FROM ids`);
 const statements:{sql:string;bindings:unknown[]}[]=[];
 const host=await createIntegration({model:artifact,sqlite:{
  async read(page,count){
   const rows=db.prepare(page.sql).all(...page.bindings as SQLInputValue[]);
   const total=count?Number(Object.values(db.prepare(count.sql).get(...count.bindings as SQLInputValue[])!)[0]):undefined;
   statements.push(page);
   if(count)statements.push(count);
   return {rows,total};
  },async close(){db.close();}
 }});
 try {
 const checked=host.checkProgram(src);
 const out=await resolve(checked,{},{model:host.executor,contextContractId:host.options.contextContractId});
 assert.equal(out.values.local_total,3);
 assert.equal(out.values.local_fetched,3);
 assert.equal(out.values.alias_total,3);
 assert.equal(out.values.viewed_total,25);
 const widgetSql=statements.splice(0);
 assert.equal(widgetSql.length,3,'ranked query, shared viewport page and count');
 const localView=host.checkProgram(src.replace('= viewed_alias.total_count;', '= do { let t = viewed_alias; t.total_count };'));
 const withWidget=await resolve(localView,{},{model:host.executor,contextContractId:host.options.contextContractId});
 assert.equal(withWidget.values.viewed_total,25);
 assert.deepEqual(statements,widgetSql);
 const chained=host.checkProgram(src.replace('t.total_count','let u = t; let n = u.total_count; n + 1'));
 const next=await resolve(chained,{},{model:host.executor,contextContractId:host.options.contextContractId});
 assert.equal(next.values.local_total,4);
 assert.throws(()=>host.checkProgram(src.replace('t.total_count','t.id')),/cannot read id directly from table/);
 assert.throws(()=>host.checkProgram(src.replace('let t = ranked;', 'let t = 1;')),/Int has no field total_count/);
 // Isolate the viewport from ranked and any table widget. Each resolve
 // must run exactly one page and one count, even with several aliases.
 const viewport=`data viewed = query! {
  from(ic::NETWORK_DEVICE as d)
   |> project({id: d.id}) |> order_by(asc($.id)) |> fit_to_view()
 }; data viewed_alias = viewed;`;
 let directSql:typeof statements|undefined;
 for(const expr of [
  'viewed.total_count',
  'viewed_alias.total_count',
  'do { let t = viewed; t.total_count }',
  'do { let t = viewed_alias; let u = t; u.total_count }',
  'do { let t = viewed; let n = t.total_count; n + viewed.total_count - t.total_count }',
 ]){
  statements.length=0;
  const program=host.checkProgram(`${viewport} data n = ${expr}; answer tree! { Answer [UseValue(ref=n)] };`);
  const result=await resolve(program,{},{model:host.executor,contextContractId:host.options.contextContractId});
  assert.equal(result.values.n,25,expr);
  assert.equal(statements.length,2,expr);
  assert.match(statements[0].sql,/limit \? offset \?/i,expr);
  assert.match(statements[1].sql,/count\s*\(/i,expr);
  directSql??=[...statements];
  assert.deepEqual(statements,directSql,expr);
 }
 // A local table shadowing the viewport must not request its total.
 statements.length=0;
 const shadowed=host.checkProgram(`${viewport}
  data ranked = query! { from(ic::NETWORK_DEVICE as d)
   |> project({id: d.id}) |> order_by(asc($.id)) |> top(3) };
  data n = do { let viewed = ranked; viewed.total_count };
  answer tree! { Answer [UseValue(ref=n)] };`);
 const shadow=await resolve(shadowed,{},{model:host.executor,contextContractId:host.options.contextContractId});
 assert.equal(shadow.values.n,3);
 assert.equal(statements.length,1);
 } finally {await host.close();}
}

// 5. Upgraded high-frequency diagnostics + value-entries docs
{
 // 5a. truncate_per removed from docs; explicit usage still gets error suggestions
 assert.equal(valueEntries.truncate_per,undefined);
 assert.match(valueEntries.fit_to_view,/fit_to_view\(\)/);
 const truncErr=analyze(`data r = query! {
  from(ic::NETWORK_DEVICE) |> project({id: $.id})
   |> truncate_per({id: $.id}, 5)
 }; answer tree! { Answer [Table(data = r)] };`,model);
 assert.match(truncErr.diagnostics[0].suggestion??'',/\{key: rows\.col\}/);

 // 5b. legacy relation connect & union_all! peer connect diagnostics
 const uProjConnect1=analyze(`data r = query! {
  from(ic::NETWORK_DEVICE) |> project({id: $.id})
   |> connect(ic::relations::PORT_BELONGS_TO_NETWORK_DEVICE)
 }; answer tree! { Answer [Table(data = r)] };`,model);
 assert.equal(uProjConnect1.diagnostics[0].code,'removed-relation-connect');
 assert.match(uProjConnect1.diagnostics[0].suggestion??'',/node->role/);

 // A single aligned branch can retain its endpoint through a renamed key.
 const alignedPeer=`data u = query! {
  union_all!(ic::AbstractDevice, [from(ic::NETWORK_DEVICE)]) |> project({id: $.device_id})
 };
 data r = query! {
  from(ic::NETWORK_PORT as al) |> connect(al->device, u as d) |> project({id: al.id})
   |> order_by(asc($.id)) |> top(10)
 }; answer tree! { Answer [Table(data = r)] };`;
 check(alignedPeer,model);
 const missingKey=analyze(alignedPeer.replace('id: $.device_id','label: $.name'),model);
 assert.equal(missingKey.diagnostics[0].code,'relation-endpoint-mismatch',JSON.stringify(missingKey.diagnostics));

 // 5c. Membership preserves the private identity until an explicit projection drops it.
 const unionSource=`data peer = query! {
  from(ic::NETWORK_PORT) |> project({device_id: $.parent_device_id})
 };
 data r = query! {
  union_all!(ic::AbstractDevice, [
   from(ic::NETWORK_DEVICE as a) |> filter(exists(a.id, peer.device_id)) |> distinct(),
   from(ic::NETWORK_DEVICE)
  ]) |> project({id: $.id})
 }; answer tree! { Answer [Table(data = r)] };`;
 const unknown=analyze(unionSource,model).diagnostics[0];
 assert.equal(unknown.code,'unknown-projected-column');
 assert.equal(unknown.expression,'$.id');
 const aligned=unionSource.replace('$.id})','$.device_id}) |> order_by(asc($.id)) |> top(5)');
 check(aligned,model);
 check(aligned.replace(' |> distinct()', ''),model);
 check(aligned.replace('distinct()', 'project({key:a.id}) |> distinct()'),model);
 const missing=aligned.replace('distinct()', 'project({key:a.name}) |> distinct()');
 const branch='from(ic::NETWORK_DEVICE as a) |> filter(exists(a.id, peer.device_id)) |> project({key:a.name}) |> distinct()';
 const issue=analyze(missing,model).diagnostics[0];
 assert.equal(issue.code,'union-alignment');
 assert.equal(issue.at,missing.indexOf(branch));
 assert.equal(issue.expression,branch);
 assert.match(issue.reason??'',/ic::AbstractDevice.*完整身份键/);
 assert.match(issue.suggestion??'',/project.*全部身份键.*投影后调用 distinct\(\)/);
 assert.doesNotMatch(issue.suggestion??'',/into_opt|map_opt/);

 // 5e. Inlined data plan error keeps original planOwner asset
 const spanReport=analyze(`
  data base = query! {
   from(ic::NETWORK_DEVICE as a) |> project({id: a.id}) |> filter(a.id == "x")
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

 const peer=(suffix:string)=>`data peer = query! {
  from(ic::NETWORK_DEVICE as a) |> project({id: a.id}) ${suffix}
 };`;
 const query=(operation:string)=>`data r = query! {
  from(ic::NETWORK_DEVICE as a) |> project({id: a.id}) ${operation}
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
 check(scalarView+`data r = query! {from(ic::NETWORK_DEVICE as peer) |> filter(peer.name == "d1")
  |> project({id: peer.id}) |> order_by(asc($.id)) |> top(5)}; answer tree! { Answer [] };`,model);
}

// 7. End-to-end verification against the same model.
{
 const bridge=await openModel(artifact,'Sqlite');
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
  const compiledD6=compileLocal(d6PeerAvg);
  assert.ok(compiledD6);
  // An optional join still requires a bounded result.
  const unionAllowNone=analyze(`data u = query! {
   from_union!(ic::AbstractDevice, ic::ALL_DEVICES)
  };
  data r = query! {
   from(ic::CURRENT_ALARM as a)
    |> connect(allow_none(a->main_device), u as dev) |> project({id: a.alarm_sequence_number})
  }; answer tree! { Answer [Table(data = r)] };`,bridge.model);
  assert.equal(unionAllowNone.diagnostics[0].code,'remote-row-bound');
  assert.match(unionAllowNone.diagnostics[0].suggestion??'',/fit_to_view/);
 }finally{
  await bridge.close();
 }
}

// 7. Session b6ed0f97 P1: postfix field access on calls (<expr>.field) + 4 upgraded diagnostics
{
 const ctxModel=model;
 const postFieldSrc=`
  data ctx = context! { now: Context::Now, tz: Context::ClientTz };
  data s = day_range(date_of(ctx.now, ctx.tz), ctx.tz).start;
  data e = rolling_range(ctx.now, days(7)).end;
  answer tree! { Answer [UseValue(ref = s), " -> ", UseValue(ref = e)] };
 `;
 const compiledPost=compileLocal(postFieldSrc);
 const nowMs=Date.parse('2026-12-19T12:00:00Z');
 const outPost=await resolveLocal(compiledPost,{},{context:{epochMillis:nowMs,timeZone:'Asia/Shanghai'}});
 assert.equal(outPost.values.s,Date.parse('2026-12-18T16:00:00Z'));
 assert.equal(outPost.values.e,nowMs);

 // Unknown postfix macro still rejected cleanly
 const badMacro=analyze(`data x = rolling_range(Instant("2026-12-19T00:00:00Z"), days(1)).foo!(); answer tree! { Answer [UseValue(ref = x)] };`,ctxModel);
 assert.match(badMacro.diagnostics[0].message,/Unknown postfix macro foo/);

 // 7a. The local operand of exists uses ordinary alias binding.
 const existsSource=`data ids = query! {
  from(ic::NETWORK_PORT) |> project({device_id: $.parent_device_id})
 };
 data r = query! {
  from(ic::NETWORK_DEVICE as d) |> filter(exists(wrong.id, ids.device_id)) |> project({id: $.id})
 }; answer tree! { Answer [Table(data = r)] };`;
 const aliasIssue=analyze(existsSource,ctxModel).diagnostics[0];
 assert.equal(aliasIssue.code,'unknown-binding');
 assert.equal(aliasIssue.expression,'wrong.id');
 assert.match(aliasIssue.suggestion??'',/当前作用域的别名/);
 check(existsSource.replace('wrong.id','d.id').replace('$.id})','$.id}) |> order_by(asc($.id)) |> top(5)'),ctxModel);

 // 7b. unknown-binding hint
 const selfRefErr=analyze(`data r = query! {
  from(ic::NETWORK_DEVICE) |> filter(k.id == "x") |> project({id: $.id})
 }; answer tree! { Answer [Table(data = r)] };`,ctxModel);
 assert.equal(selfRefErr.diagnostics[0].code,'unknown-binding');

 // 7c. unknown-cast-target suggestion
 const badCastErr=analyze(`data r = query! {
  union_all!(ic::NETWORK_DEVICE, [from(ic::NETWORK_DEVICE), from(ic::NETWORK_DEVICE)]) |> project({id: $.device_id})
 }; answer tree! { Answer [Table(data = r)] };`,ctxModel);
 assert.equal(badCastErr.diagnostics[0].code,'unknown-cast-target');
 assert.match(badCastErr.diagnostics[0].suggestion??'',/filter\(cond1 \|\| cond2\)/);
}

console.log('Issue #240 Batch 1 + Batch 2 fixes (projected text ops, info receipt, route expansion, local total_count, diagnostics & spans) passed');

} finally {await close();}
await closeTestModel();
