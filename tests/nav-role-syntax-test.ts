import assert from 'node:assert/strict';
import {analyze,check,proofTarget,type IntentType,type ModelCheckPort,type UnionSet} from '../packages/dari-core/src/index.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';

const {model: baseModel} = createFixtureModel();
const strT = {kind: 'scalar' as const, name: 'String'};
const intT = {kind: 'scalar' as const, name: 'Int'};

function makeDs(id: string, symbol: string, key: string, extra: Record<string, any> = {}) {
 return {
  kind: 'dataset' as const, id, symbol, identityKeys: [key], grainKeys: [key],
  members: {
   [key]: {kind: 'dimension' as const, id: key, symbol: key, owner: id, type: strT, capabilities: {projectable: true, groupable: true, orderable: true, filters: ['Eq', 'Ne']}},
   name: {kind: 'dimension' as const, id: 'name', symbol: 'name', owner: id, type: strT, capabilities: {projectable: true, groupable: true, orderable: true, filters: ['Eq', 'Ne']}},
   ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, {...v, owner: id}])),
  },
 };
}

const dsHub = makeDs('ds/hub', 'demo::Hub', 'hub_id');
const dsPort = makeDs('ds/port', 'demo::Port', 'port_id', {
 vlan: {kind: 'dimension' as const, id: 'vlan', symbol: 'vlan', type: strT, capabilities: {projectable: true, groupable: true, orderable: true, filters: ['Eq']}},
 val: {kind: 'dimension' as const, id: 'val', symbol: 'val', type: intT, capabilities: {projectable: true, groupable: false, orderable: true, filters: ['Eq']}},
});
const dsAlarm = makeDs('ds/alarm', 'demo::Alarm', 'alarm_id', {
 severity: {kind: 'dimension' as const, id: 'severity', symbol: 'severity', type: strT, capabilities: {projectable: true, groupable: true, orderable: true, filters: ['Eq']}},
});
const dsVlan = makeDs('ds/vlan', 'demo::Vlan', 'vlan_id');
const dsSite = makeDs('ds/site', 'demo::Site', 'site_id');
const dsLink = makeDs('ds/link', 'demo::Link', 'link_id');

const abstractUnion: UnionSet = {
 id: 'demo::AbstractHub',
 rowType: 'demo::AbstractHub',
 all: 'demo::AbstractHub::ALL',
 identityKeys: ['hub_id'],
 names: ['hub_id', 'name'],
 datasets: [dsHub.id, dsSite.id],
 members: [
  {dataset: dsHub.id, fields: [['hub_id', 'hub_id'], ['name', 'name']]},
  {dataset: dsSite.id, fields: [['hub_id', 'site_id'], ['name', 'name']]},
 ],
 relations: [
  {symbol: 'demo::UNION_PORTS', fromRole: 'ports', toRole: 'hub', peer: dsPort.id, cardinality: {from: 'One', to: 'Many0'}, members: [{dataset: dsHub.id, relation: 'demo::HUB_PORTS'}]},
 ],
};

const captured: IntentType[] = [];

const model: ModelCheckPort = {
 ...baseModel,
 types: {...baseModel.types, 'demo::AbstractHub': {kind: 'schema', fields: {hub_id: strT, name: strT}}},
 datasets: {
  [dsHub.symbol]: dsHub,
  [dsPort.symbol]: dsPort,
  [dsAlarm.symbol]: dsAlarm,
  [dsVlan.symbol]: dsVlan,
  [dsSite.symbol]: dsSite,
  [dsLink.symbol]: dsLink,
 },
 relations: {
  'demo::HUB_PORTS': {kind: 'relation', id: 'r_hp', symbol: 'demo::HUB_PORTS', from: dsHub.id, to: dsPort.id, fromCardinality: 'One', toCardinality: 'Many0', fromRole: 'ports', toRole: 'hub'},
  'demo::HUB_ALARMS': {kind: 'relation', id: 'r_ha', symbol: 'demo::HUB_ALARMS', from: dsHub.id, to: dsAlarm.id, fromCardinality: 'One', toCardinality: 'Many0', fromRole: 'alarms', toRole: 'hub'},
  'demo::PORT_VLANS': {kind: 'relation', id: 'r_pv', symbol: 'demo::PORT_VLANS', from: dsPort.id, to: dsVlan.id, fromCardinality: 'One', toCardinality: 'Many0', fromRole: 'vlans', toRole: 'port'},
  'demo::SITE_PARENT': {kind: 'relation', id: 'r_sp', symbol: 'demo::SITE_PARENT', from: dsSite.id, to: dsSite.id, fromCardinality: 'Many0', toCardinality: 'Optional', fromRole: 'parent', toRole: 'children'},
  'demo::LINK_SITES': {kind: 'relation', id: 'r_ls', symbol: 'demo::LINK_SITES', from: dsLink.id, to: dsSite.id, fromCardinality: 'Many0', toCardinality: 'Many0', fromRole: 'endpoint_sites', toRole: 'links'},
 },
 abstractDatasetUnions: new Map([
  [abstractUnion.id, abstractUnion],
  ['demo::AbstractHub::ALL', abstractUnion],
 ]),
 castTargets: new Map([['demo::AbstractHub', {
  sources: [dsHub.symbol, dsSite.symbol],
  dimensions: [{name: 'hub_id', type_name: 'String'}, {name: 'name', type_name: 'String'}],
  measures: [],
 }]]),
 check_type(intent, encoded) {
  captured.push(intent);
  const proj = [...intent.steps].reverse().find(s => s.kind === 'project');
  const fields: Record<string, any> = {};
  if (proj?.kind === 'project' && proj.value.kind === 'record') {
   for (const [k, v] of Object.entries(proj.value.fields)) {
    fields[k] = v.kind === 'call' && ['count', 'count_distinct'].includes(v.name) ? intT
     : ['c', 'p'].includes(k) && intent.source.kind === 'identity_join' ? {kind: 'option', inner: strT}
     : k === 'c' ? {kind: 'option', inner: strT}
     : strT;
   }
  } else {
   fields.hub_id = strT;
  }
  const take = intent.steps.find(s => s.kind === 'take');
  const group = intent.steps.find(s => s.kind === 'group_by');
  const emptyGroup = group?.kind === 'group_by' && Object.keys(group.value.kind === 'record' ? group.value.fields : {}).length === 0;
  return {
   container: 'table',
   element: {kind: 'schema', fields},
   minRows: emptyGroup ? 1 : undefined,
   maxRows: emptyGroup ? 1 : take?.kind === 'take' ? take.count : 10,
   plan: null,
   resultKind: intent.steps.at(-1)?.kind==='into_scalar'?'into_scalar':undefined,
   receipt: proofTarget(intent, baseModel.contractId, encoded),
  };
 },
};

const compile = (body: string, decls = '') => {
 captured.length = 0;
 return check(`${decls}\ndata r = query! {${body}};\nanswer tree! { Answer [] };`, model);
};

// 1. Star/3-table branching
{
 const prog = compile(`
  from(demo::Hub as h)
   |> connect(deny_none(h->ports) as p)
   |> connect(deny_none(h->alarms) as al)
   |> project({h: h.name, p: p.name, al: al.name})
   |> top(5)
 `);
 assert.deepEqual(prog.warnings, []);
 assert.equal(captured[0].source.kind, 'scan');
 assert.equal(captured[0].source.nodes.length, 3);
}

// 2. Self-relations in both directions & multi-hop same-relation traversal
{
 const prog = compile(`
  from(demo::Site as s)
   |> connect(deny_none(s->parent) as p1)
   |> connect(deny_none(p1->parent) as p2)
   |> connect(allow_none(s->children) as c)
   |> project({s: s.name, p1: p1.name, p2: p2.name, c: c.name})
   |> top(5)
 `);
 assert.deepEqual(prog.warnings, []);
 assert.equal(captured[0].source.kind, 'scan');
 assert.equal(captured[0].source.nodes.length, 4);
}

// 3. Nested exists + sibling || alias reuse (using distinct alias inside nested, same alias on siblings)
{
 const prog = compile(`
  from(demo::Hub as h)
   |> filter(
    exists(h->ports as x, x.name == "p1" && exists(x->vlans as v, v.name == "v1")) ||
    exists(h->alarms as x, x.severity == "Critical")
   )
   |> count()
 `);
 assert.deepEqual(prog.warnings, []);
}

// 4. Inline union_all! branches + as binding
{
 const prog = compile(`
  union_all!(demo::AbstractHub, [
   from(demo::Hub as h) |> filter(h.name == "A"),
   from(demo::Site as s) |> filter(s.name == "B")
  ] as u)
   |> project({id: u.hub_id, name: u.name})
   |> top(5)
 `);
 assert.deepEqual(prog.warnings, []);
}

// 5. 2-arg connect(allow_none(a->role), right as r) + $->role after project + from(UnionSet as d)
{
 const prog = compile(`
  from(demo::Hub as h)
   |> connect(allow_none(h->ports), right_ports as rp)
   |> project({id: h.hub_id, p: rp.p})
   |> connect(deny_none($->alarms) as al)
   |> project({id: $.id, p: $.p, al: al.name})
   |> top(5)
 `, `
  data right_ports = query! {
   from(demo::Port as p) |> project({port_id: p.port_id, p: p.name})
  };
 `);
 assert.deepEqual(prog.warnings, []);

 const unionDirect = compile(`
  from(demo::AbstractHub::ALL as d)
   |> project({id: d.hub_id, name: d.name})
   |> top(5)
 `);
 assert.deepEqual(unionDirect.warnings, []);
}

// 6. from(A as a) |> pair(from(B as b)) + RelationPaths
{
 const prog = compile(`
  from(demo::Port as a)
   |> pair(from(demo::Port as b))
   |> group_by({a, b})
   |> project({s1: sum(a.val), s2: sum(b.val)})
   |> top(5)
 `);
 assert.deepEqual(prog.warnings, []);

 const pathProg = compile(`
  from(demo::Link as l)
   |> filter(exists(l->endpoint_sites as s, s.name == "HQ"))
   |> count()
 `);
 assert.deepEqual(pathProg.warnings, []);
}

// 7. Negative diagnostic cases
for (const [label, source, code] of [
 ['nav-in-expression', 'from(demo::Hub as h) |> filter(h->ports == "x") |> count()', 'nav-in-expression'],
 ['member-is-nav-role', 'from(demo::Hub as h) |> filter(h.ports == "x") |> count()', 'member-is-nav-role'],
 ['as-inside-policy', 'from(demo::Hub as h) |> connect(deny_none(h->ports as p)) |> count()', 'as-inside-policy'],
 ['unexpected-bang-from', 'from!(demo::Hub as h) |> count()', 'unexpected-bang'],
 ['unexpected-bang-connect', 'from(demo::Hub as h) |> connect!(h->ports as p) |> count()', 'unexpected-bang'],
 ['unexpected-bang-exists', 'from(demo::Hub as h) |> filter(exists!(h->ports)) |> count()', 'unexpected-bang'],
 ['removed-query-let', 'let h = from(demo::Hub as h); h |> count()', 'removed-query-let'],
 ['removed-as-postfix', 'from(demo::Hub).as!(h) |> count()', 'removed-as-postfix'],
 ['removed-relation-connect', 'from(demo::Hub as h) |> connect(demo::HUB_PORTS as p) |> count()', 'removed-relation-connect'],
 ['removed-relation-exists', 'from(demo::Hub as h) |> filter(exists(demo::HUB_PORTS, h, p, True)) |> count()', 'removed-relation-exists'],
 ['duplicate-alias-pipeline', 'from(demo::Hub as h) |> connect(deny_none(h->ports) as h) |> count()', 'duplicate-alias'],
 ['duplicate-alias-nested-exists', 'from(demo::Hub as h) |> filter(exists(h->ports as x, exists(x->vlans as x, True))) |> count()', 'duplicate-alias'],
] as const) {
 const diag = analyze(`data r = query! {${source}}; answer tree! { Answer [] };`, model);
 assert.ok(diag.diagnostics.some(d => d.code === code), `${label}: expected ${code}, got ${JSON.stringify(diag.diagnostics)}`);
}

for (const [source, expected] of [
 ['demo::Hub', ['->alarms → demo::Alarm', '->ports → demo::Port']],
 ['demo::Port', ['->hub → demo::AbstractHub / demo::Hub', '->vlans → demo::Vlan']],
 ['demo::AbstractHub::ALL', ['->ports → demo::Port']],
] as const) {
 const {diagnostics} = analyze(`data r = query! {
  from(${source} as x) |> connect(x->missing as p) |> count()
 }; answer tree! { Answer [] };`, model);
 const diagnosis = diagnostics.find(d => d.code === 'unknown-nav-role');
 assert.ok(diagnosis, JSON.stringify(diagnostics));
 for (const entry of expected) {
  assert.ok(diagnosis.suggestion?.includes(entry), diagnosis.suggestion);
 }
}

// A dotted relationship traversal should identify the role before rejecting the path.
{
 const nestedRole = analyze(`data r = query! {
  from(demo::Site as s) |> project({name: s.parent.name}) |> top(5)
 }; answer tree! { Answer [] };`, model);
 const diagnosis = nestedRole.diagnostics.find(d => d.code === 'member-is-nav-role');
 assert.ok(diagnosis, JSON.stringify(nestedRole.diagnostics));
 assert.match(diagnosis.suggestion ?? '', /connect\(deny_none\(s->parent\) as peer\)/);

 const nestedField = analyze(`data r = query! {
  from(demo::Site as s) |> project({name: s.name.extra}) |> top(5)
 }; answer tree! { Answer [] };`, {
  ...model,
  relations: {...model.relations, 'demo::SITE_PARENT': {...model.relations['demo::SITE_PARENT'], fromRole: 'name'}},
 });
 assert.ok(nestedField.diagnostics.some(d => d.message.includes('Use node.member for model dimensions and measures')));
 assert.ok(!nestedField.diagnostics.some(d => d.code === 'member-is-nav-role'));
}

{
 const source = `data r = query! {
  from(demo::Hub as h)
  |> group_by({hub: h.hub_id})
  |> project({hub: $.hub, name: h.ports.vlans.name, n: count()})
  |> order_by(asc($.hub)) |> top(5)
 }; answer tree! { Answer [] };`;
 const {diagnostics} = analyze(source, model);
 const diagnosis = diagnostics.find(d => d.code === 'member-is-nav-role');
 assert.ok(diagnosis, JSON.stringify(diagnostics));
 assert.equal(diagnosis.at, source.indexOf('h.ports.vlans.name'));
 assert.match(diagnosis.suggestion ?? '', /connect\(deny_none\(h->ports\) as peer\)/);
 assert.ok(!diagnostics.some(d => d.code === 'unknown-binding'));

 const repaired = compile(`
  from(demo::Hub as h)
  |> connect(deny_none(h->ports) as p)
  |> connect(deny_none(p->vlans) as v)
  |> group_by({id: v.vlan_id})
  |> project({id: $.id, name: v.name, n: count()})
  |> order_by(asc($.id)) |> top(5)
 `);
 assert.deepEqual(repaired.warnings, []);
}

console.log('Nav-role streaming syntax and diagnostics passed');
