import assert from 'node:assert/strict';
import {check} from '../packages/dari-core/src/compiler.ts';
import {proofTarget,type IntentType,type ModelCheckPort} from '../packages/dari-core/src/model.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';

const {model: baseModel} = createFixtureModel();
const baseDataset = baseModel.datasets['demo::DeviceKpi'];

const dataset = {
 ...baseDataset,
 identityKeys: ['device_id'],
 grainKeys: ['device_id'],
 members: {
  ...baseDataset.members,
  opt_tag: {
   kind: 'dimension' as const, id: 'opt_tag', symbol: 'opt_tag', owner: baseDataset.id,
   type: {kind: 'option' as const, inner: {kind: 'scalar' as const, name: 'String'}},
   capabilities: {projectable: true, groupable: true, filters: ['Eq', 'Ne', 'Contains'], orderable: true}
  }
 }
};

const capturedIntents: IntentType[] = [];

const peerDataset = {
 ...dataset,
 id: 'demo::DeviceInfo',
 symbol: 'demo::DeviceInfo',
 members: Object.fromEntries(Object.entries(dataset.members).map(([k, m]) => [k, {...m, owner: 'demo::DeviceInfo'}])),
};

const cursorModel: ModelCheckPort = {
 ...baseModel,
 datasets: {'demo::DeviceKpi': dataset, 'demo::DeviceInfo': peerDataset},
 relations: {
  'demo::ReqPeer': {
   kind: 'relation', id: 'req_peer', symbol: 'demo::ReqPeer', from: dataset.id, to: peerDataset.id,
   fromCardinality: 'One', toCardinality: 'One', fromRole: 'req_peer', toRole: 'kpi_source'
  }
 },
 check_type(intent, encoded) {
  capturedIntents.push(intent);
  const extractFields = (node: IntentType): Record<string, any> => {
   const step = [...node.steps].reverse().find(s => s.kind === 'project');
   if (step?.kind === 'project' && step.value.kind === 'record') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(step.value.fields)) {
     if (v.kind === 'call' && ['count', 'count_if', 'count_distinct'].includes(v.name)) {
      out[k] = {kind: 'scalar', name: 'Int'};
     } else if (v.kind === 'member') {
      out[k] = v.member.type;
     } else if (v.kind === 'output' && node.source.kind !== 'scan') {
      const prev = extractFields(node.source.inputs[0]);
      out[k] = prev[v.name] ?? {kind: 'scalar', name: 'String'};
     } else {
      out[k] = {kind: 'scalar', name: 'Float'};
     }
    }
    return out;
   }
   if (node.source.kind !== 'scan') return extractFields(node.source.inputs[0]);
   return {device_id: {kind: 'scalar', name: 'String'}};
  };
  const take = intent.steps.find(s => s.kind === 'take');
  return {
   container: 'table',
   element: {kind: 'schema', fields: extractFields(intent)},
   maxRows: take?.kind === 'take' ? take.count : 10,
   plan: null,
   receipt: proofTarget(intent, baseModel.contractId, encoded)
  };
 }
};

function compile(source: string) {
 capturedIntents.length = 0;
 return check(source, cursorModel);
}

// 1. Single-pipeline scan -> filter($.col) -> project({.. $.col}) -> order_by(asc($.col)) -> top(5)
const scanProg = compile(`
data res = query_remote! {
 from(demo::DeviceKpi)
  |> filter($.opt_tag == "x")
  |> project({id: $.device_id, name: $.name})
  |> order_by(asc($.name), asc($.id))
  |> top(5)
};
answer tree! { Answer [Table(data = res)] };
`);
assert.deepEqual(scanProg.warnings, []);
assert.equal(capturedIntents[0].source.kind, 'scan');
assert.deepEqual(capturedIntents[0].steps.map(s => s.kind), ['filter', 'project', 'order_by', 'take']);

// 2. Shorthand group_by($.name) + project({name: $.name, n: count(), hi: count_if($.opt_tag == "x")}) + filter + order_by($.n)
const grpProg = compile(`
data res = query_remote! {
 from(demo::DeviceKpi)
  |> group_by($.name)
  |> project({name: $.name, n: count(), hi: count_if($.opt_tag == "x")})
  |> filter($.n > 0)
  |> order_by(desc($.n), asc($.name))
  |> top(5)
};
answer tree! { Answer [Table(data = res)] };
`);
assert.deepEqual(grpProg.warnings, []);
assert.equal(grpProg.bindings.get('res')?.type?.inner?.fields?.hi?.name, 'Int');

// 3. Explicit group_by({k: $.device_id}) + measure avg($.cpu_usage) inside the same pipeline
const avgProg = compile(`
data res = query_remote! {
 from(demo::DeviceKpi)
  |> group_by({k: $.device_id})
  |> project({k: $.k, peak: avg($.cpu_usage)})
  |> order_by(desc($.peak), asc($.k))
  |> top(5)
};
answer tree! { Answer [Table(data = res)] };
`);
assert.deepEqual(avgProg.warnings, []);
assert.equal(avgProg.bindings.get('res')?.type?.inner?.fields?.peak?.name, 'Float');

// 4. Row lineage survives project({id: $.device_id}) into top-level data rhs for exists($.device_id, rhs.id) and connect(rhs)
const joinProg = compile(`
data rhs = query_remote! {
 from(demo::DeviceKpi)
  |> filter($.opt_tag == "hit")
  |> project({id: $.device_id})
};
data res = query_remote! {
 from(demo::DeviceKpi)
  |> filter(exists($.device_id, rhs.id))
  |> connect(deny_none(rhs))
  |> project({id: $.id})
  |> order_by(asc($.id))
  |> top(5)
};
answer tree! { Answer [Table(data = res)] };
`);
assert.deepEqual(joinProg.warnings, []);

// 5. Connect cursor advances to peer for $.member while keeping explicit left binding usable
const peerProg = compile(`
data res = query_remote! {
 from(demo::DeviceKpi as a)
   |> connect(a->req_peer as p)
   |> filter($.opt_tag == "ok")
   |> project({id: a.device_id, pname: $.name})
   |> order_by(asc($.pname), asc($.id))
   |> top(5)
};
answer tree! { Answer [] };
`);
assert.deepEqual(peerProg.warnings, []);

// 6. Local expressions outside query_remote! still reject $.col
assert.throws(() => compile(`
data bad = $.name;
answer tree! { Answer [] };
`), /\$\.field requires an input row context/);

console.log('Cursor $.col selector across query_remote! pipelines passed');
