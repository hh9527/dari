import {rowFixture} from './surface-fixture.ts';
import assert from 'node:assert/strict';
import {check} from '../packages/dari-core/src/compiler.ts';
import {DiagnosticFailure} from '../packages/dari-core/src/diagnostics.ts';
import {compile,resolve,closeTestModel,testExecutor} from './support.ts';
import {ModelCheckFailure,type ModelCheckPort,type ModelExecutionPort} from '../packages/dari-core/src/model.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';

import {reply,type Ast} from './surface-fixture.ts';

const {model: baseModel} = createFixtureModel();
const dataset = baseModel.datasets['demo::DeviceKpi'];

const exactModel: ModelCheckPort = {
 ...baseModel,
 compileSurface(ast,environment) {
  const steps:Ast[]=ast.steps;
  const root=ast.start.args?.[0];
  const alias=root?.name;
  const input=root?.value??root;
  const external=environment.find(e=>e.name===input?.path?.[0]);
  if(external?.logical==='viewport')throw new ModelCheckFailure([{
   code:'from-query-source',message:'Expected a relation, got Viewport(Schema)',
   suggestion:'移除 fit_to_view() 后再复用查询，见 faq::INTERMEDIATE_QUERY'
  }]);
  const fields:Record<string,typeof dataset.members[string]['type']>={};
  let minRows=0,maxRows=10,scalar=false;
  let resultKind:'into_scalar'|'into_one'|'into_opt'|undefined;
  for(const step of steps){
   const [arg]=step.args;
   if(scalar)throw Error('count and count_distinct return Int directly');
   switch(step.name){
    case 'count':case 'count_distinct':
     if(step.args.length>1)throw Error('count accepts at most one column argument');
     if(arg)assert(dataset.members[arg.path[0]]);
     scalar=true;resultKind='into_scalar';minRows=maxRows=1;
     fields.count={kind:'scalar',name:'Int'};break;
    case 'group_by':
     if(arg.k==='ref'&&arg.path[0]!==alias)throw new ModelCheckFailure([{
      code:'group-by-unbound',message:'Unknown group identity '+arg.path[0],suggestion:`使用 group_by(${alias})`
     }]);
     if(arg.k==='object'&&!arg.fields.length)minRows=maxRows=1;
     break;
    case 'project':
     for(const {name,value} of arg.fields){
      if(value.name==='count')fields[name]={kind:'scalar',name:'Int'};
      else if(value.name==='avg')fields[name]=dataset.members[value.args[0].path.at(-1)].type;
      else if(value.name==='deny_none'){
       assert.equal(value.args[0].name,'avg');minRows=0;fields[name]={kind:'scalar',name:'Float'};
      }else fields[name]=dataset.members[value.path.at(-1)].type;
     }
     break;
    case 'filter':minRows=0;break;
    case 'top':maxRows=Math.min(maxRows,arg.value);break;
    case 'nth':minRows=Number(minRows>=arg.value);maxRows=Number(maxRows>=arg.value);break;
    case 'into_one':case 'into_opt':resultKind=step.name;break;
    case 'order_by':case 'fit_to_view':break;
    default:assert.fail('Unexpected fixture step '+step.name);
   }
  }
  if(resultKind==='into_one'&&(minRows!==1||maxRows!==1))throw Error('into_one requires a proven exact bound 1..=1');
  const viewport=steps.at(-1)?.name==='fit_to_view';
  return reply(baseModel.contractId,ast,{resultKind,minRows,maxRows,container:viewport?'viewport':'table',
   ...(viewport?{hasTotal:true,viewport:{default_limit:10,max_limit:10,has_overview:false}}:{}),
   element:{kind:'schema',fields},plan:{tag:scalar?'count_distinct':'query',fields:Object.keys(fields)}});
 }
};
 exactModel.compileSurface=rowFixture(exactModel.compileSurface!);


function diagnostic(source:string,code:string,model=exactModel,host?:NonNullable<Parameters<typeof check>[2]>['host']){
 try{check(source,model,{host});}
 catch(error){
  assert(error instanceof DiagnosticFailure);
  const finding=error.diagnostics.find(item=>item.code===code);
  assert(finding,error.message);
  return finding;
 }
 assert.fail('Expected '+code);
}

{
 const summary='data summary = query! { from(demo::DeviceKpi) |> group_by({}) |> project({ n: count() }) |> into_one() };';
 const useRow=summary+'answer tree! { Answer [ UseValue(ref = summary) ] };';
 const value=diagnostic(useRow,'use-value-type');
 assert.match(value.message,/got Schema\(\{n: Int\}\)/);
 assert.match(value.suggestion!,/UseValue\(ref = summary.n\)/);
 check(useRow.replace('ref = summary','ref = summary.n'),exactModel);

 const renderRow=summary+'answer tree! { Answer [ Table(data = summary) ] };';
 const host:NonNullable<NonNullable<Parameters<typeof check>[2]>['host']>={
  contractId:'u4-test',components:['Table'],functions:{},reportStyle:'',
  checkFigure(){},renderFigure(){throw Error('unused');},
 };
 for(const figureHost of [undefined,host]){
  assert.match(diagnostic(renderRow,'figure-data-type',exactModel,figureHost).suggestion!,/去掉 summary 末尾的 into_one/);
  check(renderRow.replace(' |> into_one()',''),exactModel,{host:figureHost});
  const scalar='data n = query! { from(demo::DeviceKpi) |> count() }; answer tree! { Answer [ Table(data = n) ] };';
  const table=diagnostic(scalar,'figure-data-type',exactModel,figureHost);
  assert.match(table.message,/got Int/);
  assert.match(table.suggestion!,/UseValue\(ref = n\)/);
  check(scalar.replace('Table(data = n)','Kpi(label = "Count") [UseValue(ref = n)]'),exactModel,{host:figureHost});
 }
}

{
 const broken='data rows = table([{n: 1}]); answer tree! { Answer [ Table(data = rows, spec = {columns = [$.n]}) ] };';
 const fault=diagnostic(broken,'object-field-colon');
 assert.equal(fault.stage,'syntax');
 assert.equal(broken.slice(fault.at,fault.end),'=');
 assert.match(fault.suggestion!,/columns: \.\.\./);
 check(broken.replace('columns =','columns:'),exactModel);

 const badGroup='data rows = query! { from(demo::DeviceKpi as s) |> group_by(node) |> project({n: count()}) |> order_by(desc($.n)) |> top(5) }; answer tree! { Answer [] };';
 const identityModel={...exactModel,datasets:{...exactModel.datasets,
  'demo::DeviceKpi':{...dataset,identityKeys:['device_id']},
 }};
 assert.match(diagnostic(badGroup,'group-by-unbound',identityModel).suggestion!,/group_by\(s\)/);
 check(badGroup.replace('group_by(node)','group_by(s)'),identityModel);
}

{
 const viewportModel=exactModel;
 const base='data rows = query! { from(demo::DeviceKpi as s) |> project({id: s.device_id}) };';
 const view='data page = query! { rows |> order_by(asc($.id)) |> fit_to_view() };';
 const reuse='data n = query! { from(page as p) |> count() }; answer tree! { Answer [ UseValue(ref = n), Table(data = page) ] };';
 const failure=diagnostic(base+view+reuse,'from-query-source',viewportModel);
 assert.match(failure.message,/got Viewport\(Schema/);
 assert.match(failure.suggestion!,/fit_to_view\(\).*faq::INTERMEDIATE_QUERY/);
 check(base+view+reuse.replace('from(page as p)','from(rows as p)'),viewportModel);
}

function makeExec(rowsByTag: (plan: any) => Record<string, any>[]): ModelExecutionPort {
 return {
  contractId: baseModel.contractId,
  implementationId: baseModel.implementationId,
  execute(plan: any) {
   const rows = rowsByTag(plan);
   const cols = rows.length
    ? Object.entries(rows[0]).map(([name, val]) => ({name, type: typeof val === 'number' ? (Number.isInteger(val) ? 'Int' : 'Float') : 'String', nullable: val === null}))
    : (plan.tag === 'count_distinct' ? [{name: 'count', type: 'Int', nullable: false}] : [{name: 'n', type: 'Int', nullable: false}]);
   return {rows, columns: cols, max_rows: Math.max(1, rows.length)};
  }
 };
}

// 1. Terminal scalar count(), non-null column count, count_distinct($.col) -> Int
{
 const prog = compile(`
  data n_all = query! { from(ic::NETWORK_DEVICE_KPI) |> count() };
  data n_col = query! { from(ic::NETWORK_DEVICE_KPI) |> filter(is_some($.cpu_usage)) |> count() };
  data n_dist = query! { from(ic::NETWORK_DEVICE_KPI) |> count_distinct($.res_id) };
  answer tree! { Answer [ p [ UseValue(ref = n_all), " / ", UseValue(ref = n_col), " / ", UseValue(ref = n_dist) ] ] };
 `);
 assert.equal(prog.bindings.get('n_all')?.type.name, 'Int');
 assert.equal(prog.bindings.get('n_col')?.type.name, 'Int');
 assert.equal(prog.bindings.get('n_dist')?.type.name, 'Int');

 const res = await resolve(prog, {}, {
  model: {
   ...testExecutor,
   execute: () => ({rows: [{count: 42}], columns: [{name: 'count', type: 'Int', nullable: false}], max_rows: 1})
  }
 });
 assert.equal(res.values.n_all, 42);
 assert.equal(res.values.n_col, 42);
 assert.equal(res.values.n_dist, 42);
}

// 2. group_by({}) |> project({ total: count(), avg_cpu: avg($.cpu_usage) }) |> into_one() -> Schema
{
 const prog = compile(`
  data summary = query! {
   from(ic::NETWORK_DEVICE_KPI as k) |> group_by({}) |> project({
    total: count(),
    avg_cpu: avg(k.cpu_usage)
   }) |> into_one()
  };
  data total = summary.total;
  answer tree! { Answer [ p [ UseValue(ref = summary.total), " ", UseValue(ref = total), " ", UseValue(ref = summary.avg_cpu) ] ] };
 `);
 assert.equal(prog.bindings.get('summary')?.type.kind, 'schema');
 assert.equal(prog.bindings.get('summary')?.type.fields?.total?.name, 'Int');
 assert.equal(prog.bindings.get('summary')?.type.fields?.avg_cpu?.kind, 'option');

 const res = await resolve(prog, {}, {
  model: {
   ...testExecutor,
   execute: () => ({
    rows: [{total: 5, avg_cpu: null}],
    columns: [{name: 'total', type: 'Int', nullable: false}, {name: 'avg_cpu', type: 'Float', nullable: true}],
    max_rows: 1,
   })
  }
 });
 assert.deepEqual(res.values.summary, {total: 5, avg_cpu: null});
 assert.equal(res.values.total, 5);
}

// 3. Standalone rows |> into_one() outside query!
{
 const prog = compile(`
  data tbl = query! {
   from(ic::NETWORK_DEVICE_KPI) |> group_by({}) |> project({ n: count() })
  };
  data row = tbl |> into_one();
  data n = row.n;
  answer tree! { Answer [ p [ UseValue(ref = n) ] ] };
 `);
 assert.equal(prog.bindings.get('row')?.type.kind, 'schema');
 assert.equal(prog.bindings.get('n')?.type.name, 'Int');

 let executions=0;
 const res = await resolve(prog, {}, {
  model: {...testExecutor,execute:makeExec(() => {executions++;return [{n: 7}];}).execute}
 });
 assert.equal(executions,1);
 assert.equal(res.values.n, 7);
}

// 4. Reject into_one() on 0..=1 queries (top(1), HAVING filter, deny_none(avg), nth(2)) and >1 rows
for (const bad of [
 `data x = query! { from(demo::DeviceKpi) |> project({ id: $.device_id }) |> order_by(asc($.id)) |> top(1) |> into_one() }; answer tree! { Answer [] };`,
 `data x = query! { from(demo::DeviceKpi) |> group_by({}) |> project({ n: count() }) |> filter($.n > 0) |> into_one() }; answer tree! { Answer [] };`,
 `data x = query! { from(demo::DeviceKpi) |> group_by({}) |> project({ a: deny_none(avg($.cpu_usage)) }) |> into_one() }; answer tree! { Answer [] };`,
 `data x = query! { from(demo::DeviceKpi) |> group_by({}) |> project({ n: count() }) |> nth(2) |> into_one() }; answer tree! { Answer [] };`,
 `data x = query! { from(demo::DeviceKpi) |> project({ id: $.device_id }) |> order_by(asc($.id)) |> top(5) |> into_one() }; answer tree! { Answer [] };`,
]) {
 assert.throws(() => check(bad, exactModel), /into_one requires a proven exact bound 1\.\.=1/);
}

// 5. Reject count() following into_one / count() / truncate, and multi-arg count()
assert.throws(
 () => check(`data x = query! { from(demo::DeviceKpi) |> count() |> count() }; answer tree! { Answer [] };`, exactModel),
 /count and count_distinct return Int directly/
);
assert.throws(
 () => check(`data x = query! { from(demo::DeviceKpi) |> count($.device_id, $.name) }; answer tree! { Answer [] };`, exactModel),
 /count accepts at most one column argument/
);

// 6. Runtime contract violation: model returns 0 rows despite claiming minRows=1, maxRows=1
{
 const prog = compile(`
  data summary = query! { from(ic::NETWORK_DEVICE_KPI) |> group_by({}) |> project({ n: count() }) |> into_one() };
  answer tree! { Answer [ UseValue(ref = summary.n) ] };
 `);
 assert.equal(prog.bindings.get("summary")!.result!.minRows,1);
 assert.equal(prog.bindings.get("summary")!.result!.maxRows,1);
 await assert.rejects(
  () => resolve(prog, {}, {
   model: {
    ...testExecutor,
    execute: () => ({rows: [], columns: [{name: 'n', type: 'Int', nullable: false}], max_rows: 1})
   }
  }),
  /contradicts published minimum row count: summary/
 );
}

await closeTestModel();
