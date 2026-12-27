import {relationFixture} from './surface-fixture.ts';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {analyze,check} from '../packages/dari-core/src/compiler.ts';
import {modelErrorText} from '../packages/dari-core/src/diagnostics.ts';
import {ModelCheckFailure,parseModelDiagnostic,type SurfaceCheck} from '../packages/dari-core/src/model.ts';
import {SourceOffsets} from '../packages/dari-core/src/source.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';
import {sharedTypes} from '../packages/dari-core/src/shared-types.ts';
import {openModel} from './legacy-model.ts';
import {parseQuery} from '../../lab-ontology/query/src/parser.ts';
import {compoundFixture,reply,located,type Ast} from './surface-fixture.ts';
const {model}=createFixtureModel();
const fixedText='answer tree! {Answer [h1 ["最近 7 天"],p ["超过 80%"]]};';
assert.deepEqual(check(fixedText,model).warnings,[]);
assert.throws(()=>check('answer tree! {Answer [p [Lit(value="7")]]};',model), /Unknown component Lit/);

// Protocol decoding & normalization unit tests.
{
 const meta={code:'model-grouping',reason:'分组键不足',suggestion:'加入实体主键'};
 const failure=new ModelCheckFailure([{message:`dimension is not authorized for grouping\n@model-diag ${JSON.stringify(meta)}`}]);
 assert.equal(failure.diagnostics.length,1);
 assert.equal(failure.diagnostics[0].message,'dimension is not authorized for grouping');
 assert.equal(failure.diagnostics[0].code,'model-grouping');
 assert.equal(failure.diagnostics[0].reason,'分组键不足');
 assert.equal(failure.diagnostics[0].suggestion,'加入实体主键');
 assert.ok(!failure.message.includes('@model-diag'));
 assert.equal(modelErrorText(failure.diagnostics[0]),'dimension is not authorized for grouping');
 assert.equal(modelErrorText(`raw failure\n@model-diag ${JSON.stringify(meta)}`),'raw failure');
 assert.equal(modelErrorText(JSON.stringify([{message:`nested\n@model-diag ${JSON.stringify(meta)}`}])),'nested');
 const malformed=parseModelDiagnostic('broken payload\n@model-diag {not-json');
 assert.deepEqual(malformed,{message:'broken payload'});
}

const ic=await openModel(process.argv[2]??fileURLToPath(new URL('../../lab-ontology/dist/ontology_ic.wasm',import.meta.url)),'Postgres');
try{
function rejected(source:string,message:string,expression?:string,meta?:{code?:string;reason?:string;suggestion?:string}){
 const span=expression?new SourceOffsets(source).toBytes(source.indexOf(expression),source.indexOf(expression)+expression.length):undefined;
 const devId=model.datasets['demo::DeviceKpi'].id;
 const fullMessage=meta?`${message}\n@model-diag ${JSON.stringify({code:meta.code??'',reason:meta.reason??'',suggestion:meta.suggestion??''})}`:message;
 const checker={...model,types:{...model.types,'demo::TenantId':{...model.types['demo::TenantId'],modelLogical:'types/demo_tenant'}},relations:{...model.relations,'demo::Peer':{
  kind:'relation' as const,id:'peer',symbol:'demo::Peer',from:devId,to:devId,
  fromCardinality:'One' as const,toCardinality:'Many0' as const,fromRole:'peer',toRole:'source'
 }},compileSurface(){throw new ModelCheckFailure([{message:fullMessage,locs:span?[{source:'<input>',start:{offset:span.start},end:{offset:span.end}}]:[]}]);}};
 const result=analyze(source,checker);
 assert.equal(result.diagnostics.length,1);
 return result.diagnostics[0];
}
const ungrouped='data result=query! {from(demo::DeviceKpi as a) |> project({name:a.name,owner:a.tenant_id,cpu:a.cpu_usage}) |> order_by(desc($.cpu)) |> top(5)};answer tree! {Answer []};';
const tenantType='types/demo_tenant';
const missing=rejected(ungrouped,`dimension is not authorized for grouping: node_0_tenant_id (${tenantType})`,'a.tenant_id',{
 code:'model-grouping',
 reason:'当前未按 node_0 的主键身份分组，无法确定 @local/9/2/node_0_tenant_id',
 suggestion:'在 group_by(node_0) 中包含 node_0 的标识键（类型 '+tenantType+'）'
});
assert.equal(missing.code,'model-grouping');
assert.equal(missing.expression,'a.tenant_id');
assert.equal(missing.at,ungrouped.indexOf('a.tenant_id'));
assert.equal(missing.end,ungrouped.indexOf('a.tenant_id')+'a.tenant_id'.length);
assert.match(missing.message,/a\.tenant_id/);
assert.ok(!missing.message.includes('node_0')&&!missing.message.includes(tenantType)&&missing.message.includes('demo::TenantId'));
assert.ok(missing.reason!.includes('a')&&missing.reason!.includes('a.tenant_id')&&!missing.reason!.includes('@local/'));
assert.match(missing.suggestion!,/group_by\(a\)/);
assert.ok(missing.suggestion!.includes('demo::TenantId')&&!missing.suggestion!.includes(tenantType));
assert.ok(!missing.suggestion!.includes('@model-diag'));

// model-protocol & model-capability fallbacks without @model-diag.
for(const [wireMsg,code,reasonRe] of [
 ['$.pivot_rank: unknown field', 'model-protocol', /解码契约不一致/],
 ['$.@peer_dev: unknown field', 'model-protocol', /@peer_dev/],
 ['$.target_unit: unknown field', 'model-protocol', /target_unit/],
 ['unrecognized model constraint', 'model-capability', undefined],
] as const){
 const d=rejected(ungrouped,wireMsg);
 assert.equal(d.code,code);
 if(reasonRe)assert.match(d.reason!,reasonRe);
}

const dataset=model.datasets['demo::DeviceKpi'];
 function compilePlan(body:string,environment:Parameters<typeof ic.compileQueryAst>[1]=[]){
  const {intent}=ic.compileQueryAst(parseQuery(`query! {${body}}`,0).node,environment);
  return JSON.parse(JSON.stringify(intent));
 }
 const kpi='from(ic::NETWORK_DEVICE_KPI as a)';
 const bounded='|> order_by(asc($.bucket)) |> top(5)';
 for(const projected of [false,true])for(const unit of ['Hour','Day','Month'])for(const zone of ['TimeZone("UTC")','TimeZone("Etc/UTC")','TimeZone("Asia/Shanghai")','zone']){
  const intent=compilePlan(`${kpi} ${projected?'|> project({ts:a.ts})':''}
   |> project({bucket:time_bucket(${projected?'$.ts':'a.ts'}, BucketUnit::${unit}, ${zone})}) ${bounded}`,
   zone==='zone'?[{name:'zone',logical:'TimeZone',nullable:false}]:[]);
  const [proj]=intent.steps;
  assert.equal(proj.kind,'project');
  assert.equal(proj.body.kind,'record');
  const bucket=proj.body.fields[0].value;
  const fixed=(zone==='TimeZone("UTC")'||zone==='TimeZone("Etc/UTC")')&&unit!=='Month';
  assert.equal(bucket.kind,fixed?'utc_bucket':'calendar_bucket');
  assert.equal(bucket.unit,unit);
  assert.equal(bucket.value.kind,'output');
  const input=intent.source.inputs[0].steps.find((s:{kind:string})=>s.kind==='project');
  const [timestamp]=input.body.fields;
  assert.equal(timestamp.name,bucket.value.name);
  assert.equal(timestamp.value.kind,'member');
  assert.equal(timestamp.value.member,'ts');
  assert.equal('timeZone' in bucket,!fixed);
  if(!fixed)assert.equal(bucket.timeZone.index,0);
 }
 // The first actual parameter must still occupy slot zero after a fixed UTC bucket.
 const filtered=compilePlan(`${kpi} |> project({bucket:time_bucket(a.ts,BucketUnit::Hour,TimeZone("UTC"))})
  |> filter($.bucket >= instant) ${bounded}`,[{name:'instant',logical:'DateTimeUtc',nullable:false,value:'2026-01-01T00:00:00Z'}]);
 const [projection,filter]=filtered.steps;assert.equal(projection.kind,'project');assert.equal(filter.kind,'filter');
 assert.equal(filter.body.kind,'binary');
 assert.equal(filter.body.right.kind,'parameter');
 assert.equal(filter.body.right.index,0);
 const literal=ic.compileQueryAst(parseQuery(`query! {${kpi}
  |> project({bucket:time_bucket(a.ts,BucketUnit::Hour,TimeZone("UTC")),tenant:a.tenant_id})
  |> filter($.tenant == "demo") ${bounded}}`,0).node);
 assert.deepEqual([...literal.plan.constants],[[0,'demo']]);
 assert.equal(JSON.parse(JSON.stringify(literal.intent)).steps[1].body.right.index,0);
 const intent=compilePlan(`${kpi} |> group_by(a) |> project({n:count(),peak:max(a.cpu_usage)}) |> order_by(desc($.n)) |> top(5)`);
 assert.equal(intent.source.kind,'regroup');
 const [source]=intent.source.inputs;
 assert.deepEqual(intent.steps.map((step:Ast)=>step.kind),['group_by','project','order_by','take']);
 const keys=intent.steps[0].body;
 assert.equal(keys.kind,'record');
 assert.deepEqual(keys.fields.map((f:Ast)=>f.value),[{kind:'identity_column',name:'identity_input_1',site:'ref'}]);
 const [input]=source.steps;
 assert.equal(input.kind,'project');
 assert.equal(input.body.kind,'record');
 assert.deepEqual(input.body.fields.map((f:Ast)=>f.value),[{kind:'member',member:'cpu_usage',node:'node_0'},{kind:'member',member:'res_id',node:'node_0'}]);
 const related=compilePlan(`from(ic::NETWORK_DEVICE as np) |> connect(np->parent_device as nd)
  |> group_by(np) |> project({name:nd.name,n:count()}) |> order_by(desc($.n)) |> top(5)`);
 const relatedKey=related.steps[0].body.fields[0].value;
 assert.equal(relatedKey.kind,'identity_column');
 assert.deepEqual(related.source.inputs[0].steps[1].body.fields.find((f:Ast)=>f.name===relatedKey.name).value,{kind:'member',node:'node_0',member:'id'});
 assert.deepEqual(related.source.inputs[0].steps[1].body.fields[0].value,{kind:'member',node:'node_1',member:'name'});
 const identityProjection=`data result=query! {${kpi} |> group_by(a) |> project({id:a,n:count()})};answer tree! {Answer []};`;
 const [relatedDiagnostic]=analyze(identityProjection,ic.model).diagnostics;
 assert.equal(relatedDiagnostic.code,'identity-projection');
 assert.equal(relatedDiagnostic.expression,'a');
 assert.equal(relatedDiagnostic.at,identityProjection.indexOf('a,n:'));

const {compoundModel,groupedRows}=compoundFixture(model);
const identityAggregate='data result=query! {from(demo::DeviceKpi as np) |> group_by(np) |> project({n:count(),peak:max(np.device_id)}) |> order_by(desc($.n)) |> top(5)};answer tree! {Answer []};';
check(identityAggregate,compoundModel);
const [compoundFailure]=analyze(identityAggregate.replace('peak:max(np.device_id)','id:np'),compoundModel).diagnostics;
assert.equal(compoundFailure.code,'identity-projection');
assert.equal(compoundFailure.expression,'np');
assert.deepEqual(groupedRows,[['tenant_id','device_id'],['tenant_id','device_id']]);

// Preserve the missing ranking expression even before count().
const partitionDraft=(ranking:string,extra='',tail='|> count()')=>`data total=query! {
 from(ic::NETWORK_DEVICE_KPI as k)
 |> project({device:k.res_id, cpu:k.cpu_usage${extra}})
 |> ${ranking}
 ${tail}
}; answer tree! { Answer [] };`;
for(const [ranking,expression,field] of [
 ['top_per({device: $.device}, desc($.ts), 1)','desc($.ts)','ts'],
 ['top_per({device: $.missing}, desc($.cpu), 1)','$.missing','missing'],
 ['top_per({device: $.device}, desc($.cpu), 1, asc($.ts))','asc($.ts)','ts'],
 ['wide_per({device: $.device}, desc($.ts), 1)','desc($.ts)','ts'],
 ['truncate_per({device: $.device}, desc($.ts), 1)','desc($.ts)','ts'],
]){
 const source=partitionDraft(ranking,'',ranking.startsWith('truncate_per')?'|> order_by(asc($.device)) |> top(5)':undefined);
 const [diagnostic]=analyze(source,ic.model).diagnostics;
 assert.equal(diagnostic.asset,'total');
 assert.equal(diagnostic.code,'partition-output-column');
 assert.ok(diagnostic.message.includes('$.'+field));
 assert.equal(diagnostic.expression,expression);
 assert.equal(diagnostic.at,source.indexOf(expression));
 assert.equal(source.slice(diagnostic.at,diagnostic.end),expression);
 assert.match(diagnostic.reason??'',/project 没有输出列/);
 assert.ok(diagnostic.suggestion?.includes('在输入的 project 中补上 '+field));
 if(ranking.startsWith('top_per'))assert.match(diagnostic.suggestion??'',/count\(\)/);
}
const withSortKey=partitionDraft('top_per({device: $.device}, desc($.ts), 1)',', ts:k.cpu_usage');
check(withSortKey,ic.model);

const partitionModel={...model,compileProgram:relationFixture('ranked'),compileSurface:((ast)=>{
 assert.deepEqual(ast.relations.map((r:Ast)=>r.name),['ranked']);
 const [projection,join]=ast.steps;
 assert.deepEqual(projection.args[0].fields[0].value.path,['a','device_id']);
 assert.deepEqual(ast.relations[0].ast.steps.map((s:Ast)=>s.name),['project','order_by','top']);
 const optional=join.name==='connect';
 assert.deepEqual(ast.steps.map((s:Ast)=>s.name),['project',...(optional?['connect']:[]),'filter','truncate_per','order_by','top']);
 assert.equal(join.args[0].name,optional?'allow_none':'exists');
 assert.deepEqual(join.args[0].args[0].path,['ranked']);
 if(optional)assert.equal(ast.steps[2].args[0].name,'is_some');
 assert.equal(ast.steps.at(-3).args[2].value,4);
 const limit=ast.steps.at(-1).args[0].value;
 assert.equal(limit,20);
 const key=dataset.members.device_id.type;
 const integer={kind:'scalar',name:'Int'} as const;
 const fields={
  device:key,
  ...(optional?{ranked_device:{kind:'option' as const,inner:key}}:{}),
  partition_total_count:integer,
  partition_fetched_count:integer
 };
 return reply(model.contractId,ast,{element:{kind:'schema',fields},container:'table',maxRows:limit,plan:{}});
}) satisfies SurfaceCheck};
const joinedPartition=`data ranked=query! {
 from(demo::DeviceKpi as b)
  |> project({ranked_device:b.device_id})
  |> order_by(asc($.ranked_device)) |> top(5)
};
data rows=query! {
 from(demo::DeviceKpi as a)
  |> project({device:a.device_id})
  |> connect(allow_none(ranked))
  |> filter(is_some($.ranked_device))
  |> truncate_per({device:$.device},asc($.device),4)
  |> order_by(asc($.device)) |> top(20)
};answer tree! {Answer []};`;
check(joinedPartition,partitionModel);
check(joinedPartition.replace('connect(allow_none(ranked))','filter(exists(ranked))').replace('|> filter(is_some($.ranked_device))',''),partitionModel);
// Keep the failure on the operation across joined branches.
const partitionMessage='truncate_per requires a proven partition count bound';
const deniedPartition=rejected(joinedPartition,partitionMessage,'truncate_per');
assert.equal(deniedPartition.message,partitionMessage);
assert.equal(deniedPartition.at,joinedPartition.indexOf('truncate_per'));
const tenant=dataset.members.tenant_id;
const nullableKeyModel={...model,compileSurface:((ast,_environment,origins)=>{
 const predicate=ast.steps[0].args[0];
 const call=predicate.k==='binary'?predicate.left:predicate;
 assert(['is_some','is_none'].includes(call.name));
 assert.deepEqual(call.args[0].path,['a','tenant_id']);
 const member=nullableKeyModel.datasets[dataset.symbol].members.tenant_id;
 assert.equal(member.type.kind,'option');
 assert.deepEqual(member.capabilities.filters,[]);
 throw new ModelCheckFailure([located(ast,origins,call,'Filter operation unavailable','model-filter-operation')]);
}) satisfies SurfaceCheck,datasets:{...model.datasets,[dataset.symbol]:{
 ...dataset,members:{...dataset.members,tenant_id:{
  ...tenant,type:{kind:'option' as const,inner:tenant.type},
  capabilities:{projectable:false,groupable:true,filters:[],orderable:true}
 }}
}}};
const nullableGroup='data result=query! {from(demo::DeviceKpi as a) |> filter(is_some(a.tenant_id)) |> group_by({owner:a.tenant_id}) |> project({owner:$.owner,n:count()})};answer tree! {Answer []};';
const [nullableFinding]=analyze(nullableGroup,nullableKeyModel).diagnostics;
assert.equal(nullableFinding.code,'model-filter-operation');
assert.equal(nullableGroup.slice(nullableFinding.at,nullableFinding.end),'is_some(a.tenant_id)');
assert.equal(nullableFinding.suggestion,undefined);
for(const unrelated of [
 nullableGroup.replace('is_some','is_none'),
 nullableGroup.replace('owner:a.tenant_id','owner:a.device_id'),
 nullableGroup.replace('is_some(a.tenant_id)','is_some(a.tenant_id) || a.name == "A"'),
]){
 const [finding]=analyze(unrelated,nullableKeyModel).diagnostics;
 assert.equal(finding.code,'model-filter-operation');
 assert.equal(finding.suggestion,undefined);
}

const missingGroup='data result=query! {from(ic::NETWORK_DEVICE_KPI as a) |> project({n:count()})};answer tree! {Answer []};';
const [aggregateFinding]=analyze(missingGroup,ic.model).diagnostics;
assert.equal(aggregateFinding.code,'remote-aggregate-group-by');
assert.equal(missingGroup.slice(aggregateFinding.at,aggregateFinding.end),'count()');
assert.match(aggregateFinding.suggestion!,/group_by\(\{\}\)/);
const localNullableSource='data picked:Option(Int)=None;data bad=case_when(picked == 1, 1, 2);answer tree! {Answer []};';
const localNullable=analyze(localNullableSource,model).diagnostics[0];
assert.equal(localNullable.code,'nullable-predicate');
assert.equal(localNullable.at,localNullableSource.indexOf('picked == 1'));
assert.match(localNullable.suggestion!,/unwrap_or/);
const optional='data picked:Option(demo::TenantId)=None;data result=query! {from(demo::DeviceKpi as a) |> filter(a.name == "A") |> filter(a.tenant_id == picked) |> project({name:a.name}) |> order_by(asc($.name)) |> top(5)};answer tree! {Answer []};';
const structuredOptional=rejected(
 optional.replace('filter(a.tenant_id == picked)','filter(deny_none(a.tenant_id == picked))'),
 'Nullable filter parameter requires explicit (comparison) |> unwrap_or(False) or True',
 'a.tenant_id == picked',
 {code:'model-optional-predicate',reason:'node_0_tenant_id 比较结果为 Option(Bool)',suggestion:'使用 deny_none(a.tenant_id == picked) 或 allow_none(a.tenant_id == picked)'}
);
assert.equal(structuredOptional.code,'model-optional-predicate');
assert.match(structuredOptional.reason!,/a\.tenant_id/);
assert.match(structuredOptional.suggestion!,/deny_none\(a\.tenant_id == picked\)/);
// Context diagnoses discriminate Table from an already optional row.
const table=analyze('data rows=table([{n:1},{n:2}]);data picked=into_opt(rows);answer tree! {Answer []};').diagnostics[0];
assert.equal(table.code,'optional-row-bound');assert.match(table.suggestion!,/top\(1\)/);
const repeated=analyze('data rows=table([{n:1}]);data picked=into_opt(rows);data again=into_opt(picked);answer tree! {Answer []};').diagnostics[0];
assert.equal(repeated.code,'plan-operator-context');assert.match(repeated.suggestion!,/map_opt\(picked,/);
console.log('Model repairs: located grouping guidance, stable identity versus reference, explicit nullable comparison and plan-context suggestions passed');

const detail=rejected(
 ungrouped,
 'graph raw take cannot preserve root row grain while projecting a multiplying relation',
 undefined,
 {code:'relation-detail-grain',reason:'经由关系 peer 展开后无法保持根行粒度',suggestion:'先按两侧身份 group_by，或改用 exists(...)'}
);
assert.equal(detail.code,'relation-detail-grain');
assert.match(detail.reason!,/demo::Peer/);
assert.match(detail.suggestion!,/两侧身份/);
const aggregate=rejected(
 ungrouped,
 'graph measure source may be multiplied by a joined relation: peer',
 'a.cpu_usage',
 {code:'relation-grain',reason:'关系 peer 展开行粒度',suggestion:'使用 group_by、count_distinct 或 exists 保留粒度'}
);
assert.equal(aggregate.code,'relation-grain');
assert.equal(aggregate.expression,'a.cpu_usage');
assert.match(aggregate.message,/demo::Peer/);
assert.match(aggregate.reason!,/demo::Peer/);
assert.match(aggregate.suggestion!,/group_by.*count_distinct.*exists/);

const scopeQuery=(steps:string)=>`data result=query! {
 from(ic::NETWORK_DEVICE as a) |> ${steps}
};answer tree! {Answer []};`;
const probe='filter(exists(a->parent_device as peer, peer.name == "B"))';
function scopeFinding(steps:string,code:string,target:string){
 const source=scopeQuery(steps);
 const [finding]=analyze(source,ic.model).diagnostics;
 assert.equal(finding.code,code,JSON.stringify(finding));
 assert.equal(source.slice(finding.at,finding.end??finding.at+target.length),target);
 return finding;
}
const expired=scopeFinding(
 `${probe} |> filter(a.name == "A") |> project({name:peer.name})`,
 'exists-peer-scope','peer.name');
assert.match(expired.suggestion!,/connect/);
const nextHop='exists(a->parent_device as b, exists(b->parent_device as c, c.name == "C"))';
const aliasQuery=scopeQuery(`${probe} |> project({name:a.name})`);
assert.equal(rejected(aliasQuery,'dimension is not authorized for grouping',undefined,{code:'model-grouping',reason:'未分组',suggestion:'使用 group_by'}).code,'model-grouping');
scopeFinding(
 'filter(exists(a->parent_device as b, other.name == "B")) |> project({name:a.name})',
 'unknown-binding','other.name');
const projectedScope=scopeFinding(
 'project({name:a.name}) |> filter(a.name == "A")',
 'relation-scope','a.name');
assert.match(projectedScope.suggestion!,/project/);
const sequential=compilePlan(`from(ic::NETWORK_DEVICE as a) |> ${probe} |> filter(${nextHop})
 |> project({name:a.name}) |> order_by(asc($.name)) |> top(5)`);
const edges=sequential.steps.filter((step:Ast)=>step.kind==='exists');
assert.deepEqual(edges.map((step:Ast)=>step.body.anchor),['node_0','node_2','node_0']);
assert.equal(edges[1].body.edge.parent,'node_2');

function capturePeerPlan(source:string){
 let plan:Ast|undefined;
 const capture:SurfaceCheck=ast=>{
  plan=ast;
  throw new ModelCheckFailure([{message:'captured peer plan'}]);
 };
 assert.match(analyze(source,{...ic.model,compileProgram:relationFixture('selected'),compileSurface:capture}).diagnostics[0].message,/captured peer plan/);
 assert(plan);
 assert.deepEqual(plan.relations.map((r:Ast)=>r.name),['selected']);
 assert.deepEqual(plan.relations[0].ast.steps[0].args[0].fields[0].value.path,['c','id']);
 const [peer,predicate]=plan.steps[0].args[0].args;
 assert.equal(peer.value.role,'parent_device');
 assert.equal(peer.name,'b');
 const test=predicate.left??predicate.value??predicate;
 assert.equal(test.name,'exists');
 assert.deepEqual(test.args[0].path,['selected']);
 return predicate;
}
for(const predicate of ['exists(selected)', 'exists(selected) && True', '!exists(selected)', 'exists(selected) || b.name == "B"']){
 const selected=`data selected=query! {from(ic::NETWORK_DEVICE as c) |> project({id:c.id})};`;
 const nested=capturePeerPlan(selected+scopeQuery(`filter(exists(a->parent_device as b, ${predicate})) |> project({name:a.name})`));
 const direct=parseQuery(`query! {from(ic::NETWORK_DEVICE as b) |> filter(${predicate})}`,0).node.steps[0].args[0];
 const structure=(node:Ast)=>JSON.parse(JSON.stringify(node,(key,value)=>['at','end','sourceStart','nameAt'].includes(key)?undefined:value));
 assert.deepEqual(structure(nested),structure(direct));
}
}finally{ic.close();}

const wasmPath=fileURLToPath(new URL('../../lab-ontology/dist/ontology_ic.wasm',import.meta.url));
if(existsSync(wasmPath)){
 const bridge=await openModel(wasmPath,'Sqlite');
 try{
  const ctxOpts={contextType:{kind:'schema' as const,fields:{epochMillis:sharedTypes.Instant,timeZone:{kind:'option' as const,inner:{kind:'scalar' as const,name:'String'}}}}};
  // Both thresholds must be applied to the same observation before grouping.
  for(const [source,role,port] of [['PON_PORT_KPI','olt',true],['PON_ONU_KPI','onu',false]] as const){
   const src=`data ctx = context! { now: Context::Now };
   data window = rolling_range(ctx.now, hours(24));
   data matches = query! {
    from(ic::${source} as k)
    |> filter(in_range(k.ts, window))
    |> filter(deny_none(k.optical_module_temperature > DegreesCelsius(40.0)) && deny_none(k.transmit_optical_power < Dbm(-1.77)))
    |> connect(deny_none(k->${role}) as d)
    |> group_by({ device: d${port?', port: k.port_name':''} })
    |> project({ id: d.id, name: d.name${port?', port: k.port_name':''} })
    |> order_by(asc($.id)) |> fit_to_view()
   }; answer tree! { Answer [] };`;
   assert.deepEqual(analyze(src,bridge.model,ctxOpts).diagnostics,[],source);
  }
  const missing=analyze(`data bad = query! {
   from(ic::PON_ETHERNET_PORT_KPI as k)
   |> project({ temperature: k.optical_module_temperature }) |> top(1)
  }; answer tree! { Answer [] };`,bridge.model).diagnostics;
  assert.deepEqual(missing.map(d=>d.code),['unknown-model-member']);
  assert.match(missing[0].reason!,/optical_module_temperature/);
  const e2eCases:[string,string,RegExp?][]=[
   ['remote-row-bound','data r = query! { from(ic::NETWORK_DEVICE as d) |> project({ id: d.id, name: d.name }) }; answer tree! { Answer [] };',/fit_to_view/],
   ['business-ordering','data r = query! { from(ic::NETWORK_DEVICE as d) |> project({ id: d.id, ip: d.ip_address_ipv4 }) |> order_by(asc($.ip)) |> top(5) }; answer tree! { Answer [] };',/order_by_itag|排序/],
   ['model-filter-operation','data r = query! { from(ic::NETWORK_DEVICE as d) |> filter(in_subnet(d.name, "10.0.0.0/8")) |> project({ id: d.id }) |> order_by(asc($.id)) |> top(5) }; answer tree! { Answer [] };',/in_subnet|IPv4/],
   ['aggregate-input-grain','data r = query! { from(ic::NETWORK_DEVICE as d) |> connect(d->ap_kpis as k) |> connect(d->fans as f) |> group_by(d) |> project({ id: d.id, m: avg(k.ethernet_port_downlink_rate) }) |> order_by(desc($.m)) |> top(5) }; answer tree! { Answer [] };',/filter\(exists|所需粒度聚合/],
   ['model-grouping','data r = query! { from(ic::NETWORK_DEVICE as d) |> group_by({ manu: d.manufacturer }) |> project({ manu: d.manufacturer, name: d.name, n: count() }) |> top(5) }; answer tree! { Answer [] };',/group_by|唯一决定/],
   ['pivot-aggregate','data r = query! { from(ic::NETWORK_DEVICE as d) |> project({ manu: d.manufacturer, name: d.name, id: d.id }) |> pivot({ index: $.name, columns: $.manu, values: $.id, max_columns: 10 }) }; answer tree! { Answer [] };',/pivot|聚合/],
  ];
  for(const [expectedCode,src,pattern] of e2eCases){
   const found=analyze(src,bridge.model).diagnostics;
   assert.equal(found.length,1,`${expectedCode}: ${JSON.stringify(found)}`);
   const [diag]=found;
   assert.equal(diag.stage,'model',`${expectedCode}: ${JSON.stringify(diag)}`);
   assert.equal(diag.code,expectedCode,`${expectedCode}: ${JSON.stringify(diag)}`);
   assert.ok(diag.reason&&diag.reason.length>0,`${expectedCode} missing reason`);
   assert.ok(diag.suggestion&&diag.suggestion.length>0,`${expectedCode} missing suggestion`);
   for(const text of [diag.message,diag.reason,diag.suggestion]){
    assert.ok(!text.includes('@model-diag'),`${expectedCode} leaked @model-diag: ${text}`);
    assert.ok(!/@local\/\d+\//.test(text),`${expectedCode} leaked @local/: ${text}`);
   }
   if(pattern)assert.match(diag.suggestion,pattern,`${expectedCode}: ${diag.suggestion}`);
  }
  console.log('IC model e2e structured diagnostics (6 real model codes) passed');

  // Issue #258: computed group_by key rewritten in project (with ctx.tz) passes cleanly,
  // and genuine undetermined column diagnostics never leak group_input_* or __dari_key_*.
  const r598Src=`data ctx = context! { tz: Context::ClientTz };
data daily = query! {
 from(ic::PON_DEVICE_KPI as k)
 |> connect(deny_none(k->device) as d)
 |> group_by({ olt: d.name, day: time_bucket(k.ts, BucketUnit::Day, ctx.tz) })
 |> project({ olt: d.name, day: time_bucket(k.ts, BucketUnit::Day, ctx.tz), daily_rate: avg(k.unreachable_rate) })
 |> order_by(desc($.daily_rate))
 |> top(5)
};
answer tree! { Answer [] };`;
  const r598Res=analyze(r598Src,bridge.model,ctxOpts);
  assert.equal(r598Res.diagnostics.length,0,`R598 unexpected diagnostics: ${JSON.stringify(r598Res.diagnostics)}`);
  const r598Prog=check(r598Src,bridge.model,ctxOpts);
  const r598TzParams=((r598Prog.bindings.get('daily') as any)?.parameters??[]).filter((p:any)=>p.resolvedType?.name==='TimeZone');
  assert.equal(r598TzParams.length,1,`R598 should not duplicate ctx.tz parameter slots: ${JSON.stringify(r598TzParams)}`);

  const ys049Src=`data ctx = context! { tz: Context::ClientTz };
data base = query! {
 from(ic::PON_DEVICE_KPI as k)
 |> project({ ts: k.ts, rate: k.unreachable_rate })
};
data hourly = query! {
 from(base as b)
 |> group_by({ hour: time_bucket(b.ts, BucketUnit::Hour, ctx.tz) })
 |> project({ hour: time_bucket(b.ts, BucketUnit::Hour, ctx.tz), n: count() })
 |> order_by(asc($.hour))
 |> top(5)
};
answer tree! { Answer [] };`;
  const ys049Res=analyze(ys049Src,bridge.model,ctxOpts);
  assert.equal(ys049Res.diagnostics.length,0,`YS049 unexpected diagnostics: ${JSON.stringify(ys049Res.diagnostics)}`);

  const badRawTsSrc=`data ctx = context! { tz: Context::ClientTz };
data bad = query! {
 from(ic::PON_DEVICE_KPI as k)
 |> group_by({ day: time_bucket(k.ts, BucketUnit::Day, ctx.tz) })
 |> project({ raw_ts: k.ts, n: count() })
 |> top(5)
};
answer tree! { Answer [] };`;
  const badRawTsDiags=analyze(badRawTsSrc,bridge.model,ctxOpts).diagnostics;
  assert.equal(badRawTsDiags.length,1,`badRawTs: ${JSON.stringify(badRawTsDiags)}`);
  assert.equal(badRawTsDiags[0].code,'model-grouping');
  for(const text of [badRawTsDiags[0].message,badRawTsDiags[0].reason,badRawTsDiags[0].suggestion]){
   assert.ok(text&&!text.includes('group_input_'),`leaked group_input_: ${text}`);
   assert.ok(text&&!text.includes('__dari_key_'),`leaked __dari_key_: ${text}`);
  }
  assert.match(badRawTsDiags[0].reason!,/day/);
  assert.match(badRawTsDiags[0].reason!,/ts/);
  assert.match(badRawTsDiags[0].suggestion!,/\$\.day/);
  console.log('Issue #258 computed group_by key projection & clean diagnostic tests passed');

  // Issue #260: unknown-model-member distinguishes single-node vs multi-node plans and lists available members.
  const singleNodeUnknown=analyze(`data t_ind = query! {
 from(ic::TENANT as t)
 |> group_by({ industry: t.industry })
 |> project({ industry: $.industry, n: count() })
 |> top(5)
};
answer tree! { Answer [] };`,bridge.model).diagnostics;
  assert.equal(singleNodeUnknown.length,1,`singleNodeUnknown: ${JSON.stringify(singleNodeUnknown)}`);
  assert.equal(singleNodeUnknown[0].code,'unknown-model-member');
  assert.match(singleNodeUnknown[0].reason!,/ic::TENANT 不存在成员 industry/);
  assert.match(singleNodeUnknown[0].reason!,/id/);
  assert.match(singleNodeUnknown[0].reason!,/main_tenant_id/);
  assert.match(singleNodeUnknown[0].reason!,/name/);
  assert.ok(!singleNodeUnknown[0].reason!.includes('关系计划不会合并'));
  assert.ok(!singleNodeUnknown[0].reason!.includes('关系计划绑定不代表'));

  const multiNodeUnknown=analyze(`data dev_t = query! {
 from(ic::NETWORK_DEVICE as d)
 |> connect(deny_none(d->tenant) as t)
 |> project({ x: t.industry })
 |> top(5)
};
answer tree! { Answer [] };`,bridge.model).diagnostics;
  assert.equal(multiNodeUnknown.length,1,`multiNodeUnknown: ${JSON.stringify(multiNodeUnknown)}`);
  assert.equal(multiNodeUnknown[0].code,'unknown-model-member');
  assert.match(multiNodeUnknown[0].reason!,/关系计划不会合并/);
  assert.match(multiNodeUnknown[0].reason!,/id/);
  assert.match(multiNodeUnknown[0].reason!,/main_tenant_id/);
  assert.match(multiNodeUnknown[0].reason!,/name/);
  console.log('Issue #260 unknown-model-member diagnostic tests passed');

  // Issue #261: multi-path exists is proved & lowered natively inside lab-ontology.
  const ys021Src=`data site_links = query! {
 from(ic::PHYSICAL_LINK as l)
 |> filter(exists(l->endpoint_sites as s, s.site_name == "江州总部"))
 |> filter((l.a_device_name != l.z_device_name) |> unwrap_or(False))
 |> project({ link_id: l.id, a_ne: l.a_device_name, z_ne: l.z_device_name })
 |> order_by(asc($.link_id))
 |> top(10)
};
answer tree! { Answer [] };`;
  const ys021Res=analyze(ys021Src,bridge.model);
  assert.equal(ys021Res.diagnostics.length,0,`YS021 unexpected diagnostics: ${JSON.stringify(ys021Res.diagnostics)}`);
  const ys021Prog=check(ys021Src,bridge.model);
  const ys021SiteParams=[...((ys021Prog.bindings.get('site_links') as any)?.modelPlan?.constants?.values()??[])].filter((c:any)=>c==='江州总部');
  assert.equal(ys021SiteParams.length,1,`YS021 should not duplicate site_name constant slots: ${JSON.stringify(ys021SiteParams)}`);

  const negMultipathSrc=`data other_links = query! {
 from(ic::PHYSICAL_LINK as l)
 |> filter(!exists(l->endpoint_sites as s, s.site_name == "江州总部"))
 |> project({ link_id: l.id })
 |> order_by(asc($.link_id))
 |> top(5)
};
answer tree! { Answer [] };`;
  assert.deepEqual(analyze(negMultipathSrc,bridge.model).diagnostics,[]);

  const alarmSitesSrc=`data site_alarms = query! {
 from(ic::CURRENT_ALARM as a)
 |> filter(exists(a->main_device_sites as s, s.site_name == "江州总部"))
 |> project({ csn: a.alarm_sequence_number })
 |> order_by(asc($.csn))
 |> top(5)
};
answer tree! { Answer [] };`;
  assert.deepEqual(analyze(alarmSitesSrc,bridge.model).diagnostics,[]);

  const multipathCountDiags=analyze(`data bad = query! {
 from(ic::PHYSICAL_LINK as l)
 |> filter(exists(l->endpoint_sites as s, s.site_name == "江州总部", 2))
 |> project({ link_id: l.id })
 |> order_by(asc($.link_id))
 |> top(5)
};
answer tree! { Answer [] };`,bridge.model).diagnostics;
  assert.equal(multipathCountDiags.length,1,`multipathCountDiags: ${JSON.stringify(multipathCountDiags)}`);
  assert.equal(multipathCountDiags[0].code,'model-exists-multipath-count');

  const multipathConnectDiags=analyze(`data bad = query! {
 from(ic::PHYSICAL_LINK as l)
 |> connect(deny_none(l->endpoint_sites) as s)
 |> project({ link_id: l.id, site_id: s.id })
 |> top(5)
};
answer tree! { Answer [] };`,bridge.model).diagnostics;
  assert.equal(multipathConnectDiags.length,1,`multipathConnectDiags: ${JSON.stringify(multipathConnectDiags)}`);
  assert.equal(multipathConnectDiags[0].code,'multipath-connect-usage');
  assert.match(multipathConnectDiags[0].suggestion!,/filter\(exists\(/);

  // Issue dari#84: exists(...) never accepts deny_none/allow_none, and diagnostics never bounce to connect(...)
  for(const src of [
   `data bad = query! { from(ic::PHYSICAL_LINK as l) |> filter(exists(deny_none(l->endpoint_sites) as s, s.site_name == "江州总部")) |> project({ id: l.physical_link_id }) |> top(5) }; answer tree! { Answer [] };`,
   `data bad = query! { from(ic::PHYSICAL_LINK as l) |> filter(exists(deny_none(l->endpoint_sites as s), s.site_name == "江州总部")) |> project({ id: l.physical_link_id }) |> top(5) }; answer tree! { Answer [] };`,
  ]){
   const diags=analyze(src,bridge.model).diagnostics;
   assert.equal(diags.length,1,`exists policy diags: ${JSON.stringify(diags)}`);
   assert.equal(diags[0].code,'exists-policy-unsupported');
   assert.ok(!diags[0].message.includes('Expected a published Relation symbol'));
   assert.ok(!(diags[0].suggestion??'').includes('connect('));
  }
  const connectPolicyAs=analyze(`data bad = query! { from(ic::PHYSICAL_LINK as l) |> connect(deny_none(l->endpoint_sites as s)) |> top(5) }; answer tree! { Answer [] };`,bridge.model).diagnostics;
  assert.equal(connectPolicyAs.length,1,`connectPolicyAs: ${JSON.stringify(connectPolicyAs)}`);
  assert.equal(connectPolicyAs[0].code,'as-inside-policy');
  assert.match(connectPolicyAs[0].suggestion!,/connect\(deny_none\(/);

  console.log('Issue #261 multi-path exists (model-side proof) tests passed');
 }finally{
  await bridge.close();
 }
}
