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
   capabilities: {projectable: true, groupable: true, filters: ['Eq', 'Ne', 'Contains', 'NotContains', 'StartsWith', 'EndsWith'], orderable: true}
  },
  opt_flag: {
   kind: 'dimension' as const, id: 'opt_flag', symbol: 'opt_flag', owner: baseDataset.id,
   type: {kind: 'option' as const, inner: {kind: 'scalar' as const, name: 'Bool'}},
   capabilities: {projectable: true, groupable: true, filters: ['Eq', 'Ne'], orderable: false}
  },
  ipv4: {
   kind: 'dimension' as const, id: 'ipv4', symbol: 'ipv4', owner: baseDataset.id,
   type: {kind: 'option' as const, inner: {kind: 'scalar' as const, name: 'String'}},
   capabilities: {projectable: true, groupable: true, filters: ['Subnet'], orderable: false}
  },
  status: {
   kind: 'dimension' as const, id: 'status', symbol: 'status', owner: baseDataset.id,
   type: {kind: 'option' as const, inner: {kind: 'nominal' as const, name: 'demo::Status', displayName: 'demo::Status', inner: {kind: 'scalar' as const, name: 'String'}, codec: {variants: ['Up', 'Down']}}},
   capabilities: {projectable: true, groupable: true, filters: ['Eq', 'Ne'], orderable: false}
  }
 }
};

const capturedIntents: IntentType[] = [];

const permissiveModel: ModelCheckPort = {
 ...baseModel,
 types: {
  ...baseModel.types,
  'demo::Status': {kind: 'nominal', name: 'demo::Status', displayName: 'demo::Status', inner: {kind: 'scalar', name: 'String'}, codec: {variants: ['Up', 'Down']}}
 },
 datasets: {'demo::DeviceKpi': dataset},
 relations: {
  'demo::OptPeer': {
   kind: 'relation', id: 'opt_peer', symbol: 'demo::OptPeer', from: dataset.id, to: dataset.id,
   fromCardinality: 'Optional', toCardinality: 'Many0'
  },
  'demo::ReqPeer': {
   kind: 'relation', id: 'req_peer', symbol: 'demo::ReqPeer', from: dataset.id, to: dataset.id,
   fromCardinality: 'One', toCardinality: 'One'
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
     } else if (v.kind === 'call' && v.name === 'case_when' && v.args[1]?.kind === 'parameter') {
      out[k] = v.args[1].type;
     } else if (v.kind === 'call' && v.name === 'deny_none' && v.args[0]?.kind === 'member') {
      out[k] = v.args[0].member.type.kind === 'option' ? v.args[0].member.type.inner! : v.args[0].member.type;
     } else if (v.kind === 'member') {
      out[k] = v.member.type;
     } else if (v.kind === 'output' && node.source.kind !== 'scan') {
      const prev = extractFields(node.source.inputs[0]);
      out[k] = prev[v.name] ?? {kind: 'scalar', name: 'String'};
     } else {
      out[k] = {kind: 'scalar', name: 'String'};
     }
    }
    return out;
   }
   if (node.source.kind !== 'scan') return extractFields(node.source.inputs[0]);
   return {device_id: {kind: 'scalar', name: 'String'}};
  };
  const take = intent.steps.find(s => s.kind === 'take');
  const fields = extractFields(intent);
  return {
   container: 'table',
   element: {kind: 'schema', fields},
   maxRows: take?.kind === 'take' ? take.count : 10,
   plan: null,
   receipt: proofTarget(intent, baseModel.contractId, encoded)
  };
 }
};

function compile(body: string, decl = '') {
 capturedIntents.length = 0;
 return check(`${decl}\ndata res = query_remote! {\n${body}\n};\nanswer tree! { Answer [] };`, permissiveModel);
}

// 1. Bare positive nullable predicates emit 0 warnings.
assert.deepEqual(compile(`
 let a = from(demo::DeviceKpi);
 let b = a |> filter(a.opt_tag == "x" && a.opt_flag);
 let out = b |> project({id: a.device_id});
 out |> order_by(asc(out.id)) |> top(5)
`).warnings, []);

assert.deepEqual(compile(`
 let a = from(demo::DeviceKpi);
 let b = a |> filter(contains(a.opt_tag, "x") || a.status in [demo::Status::Up]);
 let out = b |> project({id: a.device_id});
 out |> order_by(asc(out.id)) |> top(5)
`).warnings, []);

// 2. Non-nullable negation + is_some/exists negations emit 0 warnings.
assert.deepEqual(compile(`
 let a = from(demo::DeviceKpi);
 let b = from(demo::DeviceKpi);
 let hit = a |> filter(a.device_id != demo::DeviceId("self") && !is_some(a.opt_tag) && !exists(demo::ReqPeer, a, b, b.opt_tag == "ok"));
 let out = hit |> project({id: a.device_id});
 out |> order_by(asc(out.id)) |> top(5)
`).warnings, []);

// 3. Bare negated nullable predicates emit 'nullable-negation-predicate' warning across filter, exists, count_if, case_when.
for (const [label, body, expectedExpr] of [
 ['!=', `let a = from(demo::DeviceKpi); let f = a |> filter(a.opt_tag != "x"); let out = f |> project({id: a.device_id}); out |> order_by(asc(out.id)) |> top(5)`, 'a.opt_tag != "x"'],
 ['mapped Ne', `let a = from(demo::DeviceKpi); let f = a |> filter(a.status != demo::Status::Down); let out = f |> project({id: a.device_id}); out |> order_by(asc(out.id)) |> top(5)`, 'a.status != demo::Status::Down'],
 ['!', `let a = from(demo::DeviceKpi); let f = a |> filter(!(a.opt_tag == "x")); let out = f |> project({id: a.device_id}); out |> order_by(asc(out.id)) |> top(5)`, '!(a.opt_tag == "x")'],
 ['not_contains', `let a = from(demo::DeviceKpi); let f = a |> filter(not_contains(a.opt_tag, "x")); let out = f |> project({id: a.device_id}); out |> order_by(asc(out.id)) |> top(5)`, 'not_contains(a.opt_tag, "x")'],
 ['not_in_subnet', `let a = from(demo::DeviceKpi); let f = a |> filter(not_in_subnet(a.ipv4, "10.0.0.0/8")); let out = f |> project({id: a.device_id}); out |> order_by(asc(out.id)) |> top(5)`, 'not_in_subnet(a.ipv4, "10.0.0.0/8")'],
 ['not_in', `let a = from(demo::DeviceKpi); let f = a |> filter(a.status not_in [demo::Status::Down]); let out = f |> project({id: a.device_id}); out |> order_by(asc(out.id)) |> top(5)`, 'a.status not_in [demo::Status::Down]'],
 ['exists', `let a = from(demo::DeviceKpi); let b = from(demo::DeviceKpi); let f = a |> filter(exists(demo::ReqPeer, a, b, b.opt_tag != "x")); let out = f |> project({id: a.device_id}); out |> order_by(asc(out.id)) |> top(5)`, 'b.opt_tag != "x"'],
 ['count_if', `let a = from(demo::DeviceKpi); let g = a |> group_by({k: a.device_id}); let out = g |> project({k: g.k, n: count_if(a.opt_tag != "x")}); out |> order_by(asc(out.k)) |> top(5)`, 'a.opt_tag != "x"'],
 ['case_when', `let a = from(demo::DeviceKpi); let out = a |> project({id: a.device_id, c: case_when(a.opt_tag != "x", 1, 0)}); out |> order_by(asc(out.id)) |> top(5)`, 'a.opt_tag != "x"'],
] as const) {
 const prog = compile(body);
 assert.equal(prog.warnings.length, 1, `${label}: expected 1 warning, got ${JSON.stringify(prog.warnings)}`);
 assert.equal(prog.warnings[0].code, 'nullable-negation-predicate', label);
 assert.equal(prog.warnings[0].expression, expectedExpr, label);
}

// 4. Explicit deny_none / allow_none / unwrap_or silences the warning.
assert.deepEqual(compile(`
 let a = from(demo::DeviceKpi);
 let f = a |> filter(deny_none(a.opt_tag != "x") && allow_none(!(a.status == demo::Status::Down)) && ((a.opt_flag != True) |> unwrap_or(False)));
 let out = f |> project({id: a.device_id});
 out |> order_by(asc(out.id)) |> top(5)
`).warnings, []);

// 5. Bare connect defaults to inner_join (required: true), warns only on Optional/Many0/optional-anchor/derived peers.
const optConnect = compile(`
 let a = from(demo::DeviceKpi);
 let b = from(demo::DeviceKpi);
 let c = a |> connect(demo::OptPeer, a, b);
 let f = c |> filter(b.device_id != demo::DeviceId("x"));
 let out = f |> project({id: a.device_id});
 out |> order_by(asc(out.id)) |> top(5)
`);
assert.equal(optConnect.warnings.length, 1);
assert.equal(optConnect.warnings[0].code, 'optional-connect');
const findStep = (node: IntentType, kind: string): any =>
 node.steps.find(s => s.kind === kind) ?? (node.source.kind !== 'scan' ? node.source.inputs.map(i => findStep(i, kind)).find(Boolean) : undefined);
const connectStep = findStep(capturedIntents[0], 'connect');
assert(connectStep?.kind === 'connect' && connectStep.required === true);

// Explicit deny_none / allow_none on OptPeer silences optional-connect; One/One relation emits 0 warnings.
for (const edge of ['deny_none(demo::OptPeer)', 'allow_none(demo::OptPeer)', 'demo::ReqPeer']) {
 const p = compile(`
  let a = from(demo::DeviceKpi);
  let b = from(demo::DeviceKpi);
  let c = a |> connect(${edge}, a, b);
  let out = c |> project({id: a.device_id});
  out |> order_by(asc(out.id)) |> top(5)
 `);
 assert.deepEqual(p.warnings, [], `expected 0 warnings for connect(${edge})`);
}

// After allow_none connect, a.member or b.member negation IS nullable and emits nullable-negation-predicate!
const afterAllow = compile(`
 let a = from(demo::DeviceKpi);
 let b = from(demo::DeviceKpi);
 let c = a |> connect(allow_none(demo::OptPeer), a, b);
 let f = c |> filter(b.device_id != demo::DeviceId("x"));
 let out = f |> project({id: a.device_id});
 out |> order_by(asc(out.id)) |> top(5)
`);
assert.equal(afterAllow.warnings.length, 1);
assert.equal(afterAllow.warnings[0].code, 'nullable-negation-predicate');

// Projected connect(right) defaults to inner_join and emits optional-connect warning; deny_none(right) emits 0 warnings.
const projBare = check(`
 data rhs = query_remote! {
  let b = from(demo::DeviceKpi);
  b |> project({id: b.device_id, tag: b.opt_tag})
 };
 data res = query_remote! {
  let a = from(demo::DeviceKpi);
  let c = a |> connect(rhs);
  let out = c |> project({id: a.device_id, tag: rhs.tag});
  out |> order_by(asc(out.id)) |> top(5)
 };
 answer tree! { Answer [] };
`, permissiveModel);
assert.equal(projBare.warnings.length, 1);
assert.equal(projBare.warnings[0].code, 'optional-connect');

const projExplicit = check(`
 data rhs = query_remote! {
  let b = from(demo::DeviceKpi);
  b |> project({id: b.device_id, tag: b.opt_tag})
 };
 data res = query_remote! {
  let a = from(demo::DeviceKpi);
  let c = a |> connect(deny_none(rhs));
  let out = c |> project({id: a.device_id, tag: rhs.tag});
  out |> order_by(asc(out.id)) |> top(5)
 };
 answer tree! { Answer [] };
`, permissiveModel);
assert.deepEqual(projExplicit.warnings, []);

// 6. Local tree! `if` condition still strictly rejects Option(Bool).
assert.throws(() => check(`
 data req: Schema({flag: Option(Bool)}) = input();
 answer tree! { Answer [if req.flag ["yes"] else ["no"]] };
`, permissiveModel), /Predicate requires Bool; got Option\(Bool\)/);

console.log('Nullable predicate and optional connect Clippy warning tests passed');
