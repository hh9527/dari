import assert from 'node:assert/strict';
import {check,proofTarget,DiagnosticFailure,type IntentType,type ModelCheckPort,type UnionSet} from '../packages/dari-core/src/index.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';

const {model: baseModel} = createFixtureModel();
const strT = {kind: 'scalar' as const, name: 'String'};
const optStrT = {kind: 'option' as const, inner: strT};
const intT = {kind: 'scalar' as const, name: 'Int'};
const caps = {projectable: true, groupable: true, orderable: true, filters: ['Eq', 'Ne']};

function dim(owner: string, id: string, type: any = strT) {
 return {kind: 'dimension' as const, id, symbol: id, owner, type, capabilities: caps};
}

const dsHub = {
 kind: 'dataset' as const, id: 'ds/hub', symbol: 'demo::Hub',
 identityKeys: ['hub_id'], grainKeys: ['hub_id'],
 identityTargets: [{member: 'hub_id', role: 'record' as const, logical: 'demo::HubId'}],
 members: {
  hub_id: dim('ds/hub', 'hub_id'),
  name: dim('ds/hub', 'name'),
  category: dim('ds/hub', 'category'),
 },
};

const dsSite = {
 kind: 'dataset' as const, id: 'ds/site', symbol: 'demo::Site',
 identityKeys: ['site_id'], grainKeys: ['site_id'],
 identityTargets: [{member: 'site_id', role: 'record' as const, logical: 'demo::SiteId'}],
 members: {
  site_id: dim('ds/site', 'site_id'),
  name: dim('ds/site', 'name'),
 },
};

const dsPort = {
 kind: 'dataset' as const, id: 'ds/port', symbol: 'demo::Port',
 identityKeys: ['port_id'], grainKeys: ['port_id'],
 identityTargets: [
  {member: 'port_id', role: 'record' as const, logical: 'demo::PortId'},
  {member: 'ref_hub', role: 'reference' as const, logical: 'demo::HubId'},
  {member: 'primary_hub', role: 'subject' as const, logical: 'demo::HubId'},
  {member: 'alt_hub', role: 'reference' as const, logical: 'demo::HubId'},
 ],
 members: {
  port_id: dim('ds/port', 'port_id'),
  ref_hub: dim('ds/port', 'ref_hub', optStrT),
  primary_hub: dim('ds/port', 'primary_hub'),
  alt_hub: dim('ds/port', 'alt_hub'),
  name: dim('ds/port', 'name'),
  val: dim('ds/port', 'val', intT),
 },
};

const dsVlan = {
 kind: 'dataset' as const, id: 'ds/vlan', symbol: 'demo::Vlan',
 identityKeys: ['vlan_id'], grainKeys: ['vlan_id'],
 identityTargets: [{member: 'vlan_id', role: 'record' as const, logical: 'demo::VlanId'}],
 members: {
  vlan_id: dim('ds/vlan', 'vlan_id'),
  name: dim('ds/vlan', 'name'),
 },
};

const dsPair = {
 kind: 'dataset' as const, id: 'ds/pair', symbol: 'demo::Pair',
 identityKeys: ['a_id', 'b_id'], grainKeys: ['a_id', 'b_id'],
 members: {
  a_id: dim('ds/pair', 'a_id'),
  b_id: dim('ds/pair', 'b_id'),
  label: dim('ds/pair', 'label'),
 },
};

const dsRefRow = {
 kind: 'dataset' as const, id: 'ds/ref_row', symbol: 'demo::RefRow',
 identityKeys: ['row_id'], grainKeys: ['row_id'],
 members: {
  row_id: dim('ds/ref_row', 'row_id'),
  hub_key: dim('ds/ref_row', 'hub_key'),
 },
};

const abstractHub: UnionSet = {
 id: 'demo::AbstractHub',
 rowType: 'demo::AbstractHub',
 all: 'demo::AbstractHub::ALL',
 identityKeys: ['hub_id'],
 names: ['hub_id', 'name'],
 datasets: [dsHub.id],
 members: [{dataset: dsHub.id, fields: [['hub_id', 'hub_id'], ['name', 'name']]}],
 relations: [
  {symbol: 'demo::UNION_SITE', fromRole: 'site', toRole: 'hubs', peer: dsSite.id, cardinality: {from: 'Many0', to: 'One'}, members: [{dataset: dsHub.id, relation: 'demo::HUB_SITE'}]},
 ],
};

const refUnion: UnionSet = {
 id: 'demo::RefUnion',
 rowType: 'demo::RefUnion',
 all: 'demo::RefUnion::ALL',
 identityKeys: ['row_id'],
 referenceKeys: ['hub_key'],
 referenceTarget: 'demo::AbstractHub',
 names: ['row_id', 'hub_key'],
 datasets: [dsRefRow.id],
 members: [{dataset: dsRefRow.id, fields: [['row_id', 'row_id'], ['hub_key', 'hub_key']]}],
};

const captured: IntentType[] = [];

const model: ModelCheckPort = {
 ...baseModel,
 types: {
  ...baseModel.types,
  'demo::AbstractHub': {kind: 'schema', fields: {hub_id: strT, name: strT}},
  'demo::RefUnion': {kind: 'schema', fields: {row_id: strT, hub_key: strT}},
 },
 datasets: {
  [dsHub.symbol]: dsHub,
  [dsSite.symbol]: dsSite,
  [dsPort.symbol]: dsPort,
  [dsVlan.symbol]: dsVlan,
  [dsPair.symbol]: dsPair,
  [dsRefRow.symbol]: dsRefRow,
 },
 relations: {
  'demo::HUB_SITE': {kind: 'relation', id: 'r_hs', symbol: 'demo::HUB_SITE', from: dsHub.id, to: dsSite.id, fromCardinality: 'Many0', toCardinality: 'One', fromRole: 'site', toRole: 'hubs'},
  'demo::HUB_PORTS': {kind: 'relation', id: 'r_hp', symbol: 'demo::HUB_PORTS', from: dsHub.id, to: dsPort.id, fromCardinality: 'One', toCardinality: 'Many0', fromRole: 'ports', toRole: 'hub'},
  'demo::PORT_VLANS': {kind: 'relation', id: 'r_pv', symbol: 'demo::PORT_VLANS', from: dsPort.id, to: dsVlan.id, fromCardinality: 'One', toCardinality: 'Many0', fromRole: 'vlans', toRole: 'port'},
  'demo::PAIR_SITE': {kind: 'relation', id: 'r_ps', symbol: 'demo::PAIR_SITE', from: dsPair.id, to: dsSite.id, fromCardinality: 'Many0', toCardinality: 'One', fromRole: 'site', toRole: 'pairs'},
 },
 abstractDatasetUnions: new Map([
  [abstractHub.id, abstractHub],
  ['demo::AbstractHub::ALL', abstractHub],
  [refUnion.id, refUnion],
  ['demo::RefUnion::ALL', refUnion],
 ]),
 check_type(intent, encoded) {
  captured.push(intent);
  const proj = [...intent.steps].reverse().find(s => s.kind === 'project');
  const fields: Record<string, any> = {};
  if (proj?.kind === 'project' && proj.value.kind === 'record') {
   for (const [k, v] of Object.entries(proj.value.fields)) {
    fields[k] = v.kind === 'call' && ['count', 'count_distinct'].includes(v.name) ? intT : strT;
   }
  } else {
   fields.hub_id = strT;
  }
  const take = intent.steps.find(s => s.kind === 'take');
  return {
   container: 'table',
   element: {kind: 'schema', fields},
   maxRows: take?.kind === 'take' ? take.count : 10,
   plan: null,
   receipt: proofTarget(intent, baseModel.contractId, encoded),
  };
 },
};

const compile = (body: string, decls = '') => {
 captured.length = 0;
 return check(`${decls}\ndata r = query! {${body}};\nanswer tree! { Answer [] };`, model);
};

// 1. filter + renamed single identity key -> $->role and exists($->role as ...)
{
 compile(`
  from(demo::Hub as h)
   |> filter(h.name == "A")
   |> project({hid: h.hub_id})
   |> connect(deny_none($->site) as st)
   |> project({hid: $.hid, sname: st.name})
   |> top(5)
 `);
 assert.equal(captured[0].source.kind, 'identity_join');
 const jStep = captured[0].steps.find(s => s.kind === 'identity_join');
 assert.equal(jStep?.kind, 'identity_join');
 assert.equal(jStep?.relation, 'demo::HUB_SITE');

 compile(`
  from(demo::Hub as h)
   |> project({hid: h.hub_id})
   |> filter(exists($->site as st, st.name == "HQ"))
   |> top(5)
 `);
 assert.equal(captured[0].source.kind, 'identity_join');
 assert.equal(captured[0].steps.some(s => s.kind === 'identity_join' && s.mode === 'exists'), true);
}

// 2. Composite identity key renamed: even incomplete keys are submitted for model validation
{
 assert.throws(() => compile(`
  from(demo::Hub as h)
   |> project({hub_key: h.hub_id})
   |> connect(deny_none($->hub_key) as st)
   |> top(5)
 `), error => {
  assert(error instanceof DiagnosticFailure);
  assert.equal(error.diagnostics[0].code,'role-is-projected-column');
  assert.match(error.diagnostics[0].suggestion ?? '',/导航角色：[^。]*site/);
  return true;
 });

 compile(`
  from(demo::Hub as h)
   |> project({site: h.hub_id})
   |> connect(deny_none($->site) as st)
   |> project({hub: $.site, sname: st.name})
   |> top(5)
 `);

 compile(`
  from(demo::Pair as p)
   |> project({ka: p.a_id, kb: p.b_id})
   |> connect(deny_none($->site) as st)
   |> project({ka: $.ka, sname: st.name})
   |> top(5)
 `);
 assert.equal(captured[0].source.kind, 'identity_join');

 compile(`
  from(demo::Pair as p)
   |> project({ka: p.a_id})
   |> connect(deny_none($->site) as st)
   |> project({ka: $.ka, sname: st.name})
   |> top(5)
 `);
 const operation=captured[0].steps[0];
 assert(operation.kind==='identity_join' && operation.relation?.endsWith('_SITE'));
 assert.deepEqual(operation.keys,[]);
}

// 3. the model validates the grain of both grouped inputs
{
 compile(`
  from(demo::Hub as h)
   |> group_by({hub_key: h.hub_id})
   |> project({hub_key: $.hub_key, n: count()})
   |> connect(deny_none($->site) as st)
   |> project({hub_key: $.hub_key, sname: st.name, n: $.n})
   |> top(5)
 `);
 assert.equal(captured[0].source.kind, 'identity_join');

 compile(`
  from(demo::Hub as h)
   |> group_by({cls: h.category})
   |> project({cls: $.cls, n: count()})
   |> connect(deny_none($->site) as st)
   |> project({cls: $.cls, sname: st.name, n: $.n})
   |> top(5)
 `);
 const operation=captured[0].steps[0];
 assert(operation.kind==='identity_join' && operation.relation?.endsWith('_SITE'));
 assert.deepEqual(operation.keys,[]);
}

// 4. Reference/subject priority, ambiguity, and union referenceTarget
{
 // Reference key lowers to Hub -> site
 compile(`
  from(demo::Port as p)
   |> project({hub: deny_none(p.ref_hub)})
   |> connect(deny_none($->site) as st)
   |> project({hub: $.hub, sname: st.name})
   |> top(5)
 `);
 assert.equal(captured[0].source.kind, 'identity_join');

 // Primary Port (rank 0) beats reference Hub (rank 2) when navigating ->vlans (Port only)
 // and subject (rank 1) beats reference (rank 2) for Hub->site
 compile(`
  from(demo::Port as p)
   |> project({pid: p.port_id, h: p.ref_hub})
   |> connect(deny_none($->vlans) as v)
   |> project({pid: $.pid, vname: v.name})
   |> top(5)
 `);
 assert.equal(captured[0].source.kind, 'identity_join');

 compile(`
  from(demo::Port as p)
   |> project({s: p.primary_hub, r: p.alt_hub})
   |> connect(deny_none($->site) as st)
   |> project({s: $.s, sname: st.name})
   |> top(5)
 `);
 assert.equal(captured[0].source.kind, 'identity_join');

 // Multiple references bind the same role. The model diagnoses ambiguity.
 compile(`
  from(demo::Port as p)
   |> project({r1: p.ref_hub, r2: p.alt_hub})
   |> connect(deny_none($->site) as st)
   |> project({r1: $.r1, sname: st.name})
   |> top(5)
 `);
 const operation=captured[0].steps[0];
 assert(operation.kind==='identity_join' && operation.relation?.endsWith('_SITE'));
 assert.deepEqual(operation.keys,[]);

 // Union referenceTarget lowers
 compile(`
  from(demo::RefUnion::ALL as u)
   |> project({hk: u.hub_key})
   |> connect(deny_none($->site) as st)
   |> project({hk: $.hk, sname: st.name})
   |> top(5)
 `);
 assert.equal(captured[0].source.kind, 'identity_join');
}

// 5. Chained derived navigation peer->role
{
 compile(`
  from(demo::Hub as h)
   |> project({hid: h.hub_id})
   |> connect(deny_none($->ports) as p)
   |> connect(deny_none(p->vlans) as v)
   |> project({hid: $.hid, pname: p.name, vname: v.name})
   |> top(5)
 `);
 assert.equal(captured[0].source.kind, 'identity_join');
}

// 6. Pre-projection single-node $->role uniformity
{
 compile(`
  from(demo::Hub as h)
   |> connect(deny_none($->site) as st)
   |> project({hname: h.name, sname: st.name})
   |> top(5)
 `);
 assert.equal(captured[0].source.kind, 'scan');
}

// 7. wide_per forwards partition columns for identity validation
{
 compile(`
  from(demo::Hub as h)
   |> project({hid: h.hub_id, cat: h.category})
   |> wide_per({hid: $.hid}, asc($.hid), 1)
   |> connect(deny_none($->site) as st)
   |> project({hid: $.hid, sname: st.name})
   |> top(5)
 `);
 assert.equal(captured[0].source.kind, 'identity_join');

 compile(`
  from(demo::Hub as h)
   |> project({hid: h.hub_id, cat: h.category})
   |> wide_per({cat: $.cat}, asc($.cat), 1)
   |> connect(deny_none($->site) as st)
   |> project({cat: $.cat, sname: st.name})
   |> top(5)
 `);
 const operation=captured[0].steps[0];
 assert(operation.kind==='identity_join' && operation.relation?.endsWith('_SITE'));
 assert.deepEqual(operation.keys,[]);
}

// 8. Boundary test: dari-core does NOT reject nullable outer-joined peer or nullable FK itself.
// It lowers them to identity_join so lab-ontology owns ALL nullability proof and validation.
{
 compile(`
  from(demo::Hub as h)
   |> project({hid: h.hub_id})
   |> connect(allow_none($->ports) as p)
   |> connect(deny_none(p->vlans) as v)
   |> project({hid: $.hid, vname: v.name})
   |> top(5)
 `);
 assert.equal(captured.length, 1);
 assert.equal(captured[0].source.kind, 'identity_join');

 compile(`
  from(demo::Port as p)
   |> project({hub: p.ref_hub})
   |> connect(deny_none($->site) as st)
   |> project({hub: $.hub, sname: st.name})
   |> top(5)
 `);
 assert.equal(captured.length, 1);
 assert.equal(captured[0].source.kind, 'identity_join');
}

console.log('Row-evidence navigation thin-bridge tests passed');
