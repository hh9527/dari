import assert from 'node:assert/strict';
import {check} from '../packages/dari-core/src/compiler.ts';
import {resolve} from '../packages/dari-core/src/runtime.ts';
import {proofTarget,type IntentType,type ModelCheckPort,type ModelExecutionPort} from '../packages/dari-core/src/model.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';

const {model: baseModel} = createFixtureModel();
const dataset = baseModel.datasets['demo::DeviceKpi'];

const exactModel: ModelCheckPort = {
 ...baseModel,
 check_type(intent, encoded) {
  const isDistinctCount = intent.steps.at(-1)?.kind === 'count_distinct';
  if (isDistinctCount) {
   return {
    container: 'table',
    element: {kind: 'schema', fields: {count: {kind: 'scalar', name: 'Int'}}},
    minRows: 1,
    maxRows: 1,
    plan: {tag: 'count_distinct'},
    receipt: proofTarget(intent, baseModel.contractId, encoded),
   };
  }
  const project = [...intent.steps].reverse().find(s => s.kind === 'project');
  const fields: Record<string, any> = {};
  if (project?.kind === 'project' && project.value.kind === 'record') {
   for (const [k, v] of Object.entries(project.value.fields)) {
    if (v.kind === 'call' && ['count', 'count_if', 'count_distinct'].includes(v.name)) {
     fields[k] = {kind: 'scalar', name: 'Int'};
    } else if (v.kind === 'call' && ['avg', 'sum', 'min', 'max'].includes(v.name)) {
     fields[k] = {kind: 'option', inner: {kind: 'scalar', name: 'Float'}};
    } else if (v.kind === 'call' && v.name === 'deny_none') {
     fields[k] = {kind: 'scalar', name: 'Float'};
    } else if (v.kind === 'member') {
     fields[k] = v.member.type;
    } else {
     fields[k] = {kind: 'scalar', name: 'String'};
    }
   }
  } else {
   fields.device_id = {kind: 'scalar', name: 'String'};
  }
  const group = intent.steps.find(s => s.kind === 'group_by');
  const isEmptyGroup = group?.kind === 'group_by' && group.value.kind === 'record' && Object.keys(group.value.fields).length === 0;
  const hasFilterAfterGroup = isEmptyGroup && intent.steps.some((s, i) => i > intent.steps.indexOf(group!) && s.kind === 'filter');
  const hasDenyNoneAvg = project?.kind === 'project' && project.value.kind === 'record' &&
   Object.values(project.value.fields).some(v => v.kind === 'call' && v.name === 'deny_none');
  const nth = [...intent.steps].reverse().find(s => s.kind === 'nth');
  const take = [...intent.steps].reverse().find(s => s.kind === 'take');

  let minRows = 0;
  let maxRows = 10;
  if (isEmptyGroup) {
   minRows = hasFilterAfterGroup || hasDenyNoneAvg ? 0 : 1;
   maxRows = 1;
  }
  if (take?.kind === 'take') {
   maxRows = Math.min(maxRows, take.count);
   minRows = Math.min(minRows, maxRows);
  }
  if (nth?.kind === 'nth') {
   maxRows = Math.min(maxRows, 1);
   minRows = minRows >= nth.count ? 1 : 0;
  }

  return {
   container: 'table',
   element: {kind: 'schema', fields},
   minRows,
   maxRows,
   plan: {tag: 'query', fields: Object.keys(fields)},
   receipt: proofTarget(intent, baseModel.contractId, encoded),
  };
 }
};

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

// 1. Terminal scalar count(), count($.col), count_distinct($.col) -> Int
{
 const prog = check(`
  data n_all = query_remote! { from(demo::DeviceKpi) |> count() };
  data n_col = query_remote! { from(demo::DeviceKpi) |> count($.device_id) };
  data n_dist = query_remote! { from(demo::DeviceKpi) |> count_distinct($.device_id) };
  answer tree! { Answer [ p [ UseValue(ref = n_all), " / ", UseValue(ref = n_col), " / ", UseValue(ref = n_dist) ] ] };
 `, exactModel);
 assert.equal(prog.bindings.get('n_all')?.type.name, 'Int');
 assert.equal(prog.bindings.get('n_col')?.type.name, 'Int');
 assert.equal(prog.bindings.get('n_dist')?.type.name, 'Int');

 const res = resolve(prog, {}, {
  model: {
   ...exactModel,
   execute: () => ({rows: [{count: 42}], columns: [{name: 'count', type: 'Int', nullable: false}], max_rows: 1})
  }
 });
 assert.equal(res.values.n_all, 42);
 assert.equal(res.values.n_col, 42);
 assert.equal(res.values.n_dist, 42);
}

// 2. group_by({}) |> project({ total: count(), avg_cpu: avg($.cpu_usage) }) |> into_one() -> Schema
{
 const prog = check(`
  data summary = query_remote! {
   from(demo::DeviceKpi) |> group_by({}) |> project({
    total: count(),
    avg_cpu: avg($.cpu_usage)
   }) |> into_one()
  };
  data total = summary.total;
  answer tree! { Answer [ p [ UseValue(ref = summary.total), " ", UseValue(ref = total), " ", UseValue(ref = summary.avg_cpu) ] ] };
 `, exactModel);
 assert.equal(prog.bindings.get('summary')?.type.kind, 'schema');
 assert.equal(prog.bindings.get('summary')?.type.fields?.total?.name, 'Int');
 assert.equal(prog.bindings.get('summary')?.type.fields?.avg_cpu?.kind, 'option');

 const res = resolve(prog, {}, {
  model: {
   ...exactModel,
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

// 3. Standalone rows |> into_one() outside query_remote!
{
 const prog = check(`
  data tbl = query_remote! {
   from(demo::DeviceKpi) |> group_by({}) |> project({ n: count() })
  };
  data row = tbl |> into_one();
  data n = row.n;
  answer tree! { Answer [ p [ UseValue(ref = n) ] ] };
 `, exactModel);
 assert.equal(prog.bindings.get('row')?.type.kind, 'schema');
 assert.equal(prog.bindings.get('n')?.type.name, 'Int');

 const res = resolve(prog, {}, {
  model: makeExec(() => [{n: 7}])
 });
 assert.equal(res.values.n, 7);
}

// 4. Reject into_one() on 0..=1 queries (top(1), HAVING filter, deny_none(avg), nth(2)) and >1 rows
for (const bad of [
 `data x = query_remote! { from(demo::DeviceKpi) |> project({ id: $.device_id }) |> order_by(asc($.id)) |> top(1) |> into_one() }; answer tree! { Answer [] };`,
 `data x = query_remote! { from(demo::DeviceKpi) |> group_by({}) |> project({ n: count() }) |> filter($.n > 0) |> into_one() }; answer tree! { Answer [] };`,
 `data x = query_remote! { from(demo::DeviceKpi) |> group_by({}) |> project({ a: deny_none(avg($.cpu_usage)) }) |> into_one() }; answer tree! { Answer [] };`,
 `data x = query_remote! { from(demo::DeviceKpi) |> group_by({}) |> project({ n: count() }) |> nth(2) |> into_one() }; answer tree! { Answer [] };`,
 `data x = query_remote! { from(demo::DeviceKpi) |> project({ id: $.device_id }) |> order_by(asc($.id)) |> top(5) |> into_one() }; answer tree! { Answer [] };`,
]) {
 assert.throws(() => check(bad, exactModel), /into_one requires a proven exact bound 1\.\.=1/);
}

// 5. Reject count() following into_one / count() / truncate, and multi-arg count()
assert.throws(
 () => check(`data x = query_remote! { from(demo::DeviceKpi) |> count() |> count() }; answer tree! { Answer [] };`, exactModel),
 /count and count_distinct return Int directly/
);
assert.throws(
 () => check(`data x = query_remote! { from(demo::DeviceKpi) |> count($.device_id, $.name) }; answer tree! { Answer [] };`, exactModel),
 /count accepts at most one column argument/
);

// 6. Runtime contract violation: model returns 0 rows despite claiming minRows=1, maxRows=1
{
 const prog = check(`
  data summary = query_remote! { from(demo::DeviceKpi) |> group_by({}) |> project({ n: count() }) |> into_one() };
  answer tree! { Answer [ UseValue(ref = summary.n) ] };
 `, exactModel);
 assert.throws(
  () => resolve(prog, {}, {
   model: {
    ...exactModel,
    execute: () => ({rows: [], columns: [{name: 'n', type: 'Int', nullable: false}], max_rows: 1})
   }
  }),
  /contradicts published exact single-row contract/
 );
}
