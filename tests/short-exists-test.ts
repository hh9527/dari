import assert from 'node:assert/strict';
import {analyze,check} from '../packages/dari-core/src/compiler.ts';
import {proofTarget,type UnionSet,type IntentType,type ModelCheckPort} from '../packages/dari-core/src/model.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';

const {model: baseModel} = createFixtureModel();
const baseDataset = baseModel.datasets['demo::DeviceKpi'];

const stringType = {kind: 'scalar' as const, name: 'String'};
const intType = {kind: 'scalar' as const, name: 'Int'};
const boolType = {kind: 'scalar' as const, name: 'Bool'};
const optString = {kind: 'option' as const, inner: stringType};

const siteId = {kind: 'nominal' as const, name: 'demo::SiteId', inner: stringType};
const devId = baseModel.types['demo::DeviceId'];

function makeDataset(id: string, symbol: string, identityKey: string, extraMembers: Record<string, any> = {}) {
 return {
  kind: 'dataset' as const,
  id,
  symbol,
  identityKeys: [identityKey],
  grainKeys: [identityKey],
  members: {
   [identityKey]: {
    kind: 'dimension' as const,
    id: identityKey,
    symbol: identityKey,
    owner: id,
    type: identityKey === 'site_id' ? siteId : devId,
    capabilities: {projectable: true, groupable: true, filters: ['Eq', 'Ne'], orderable: true},
   },
   name: {
    kind: 'dimension' as const,
    id: 'name',
    symbol: 'name',
    owner: id,
    type: stringType,
    capabilities: {projectable: true, groupable: true, filters: ['Eq', 'Ne'], orderable: true},
   },
   opt_tag: {
    kind: 'dimension' as const,
    id: 'opt_tag',
    symbol: 'opt_tag',
    owner: id,
    type: optString,
    capabilities: {projectable: true, groupable: true, filters: ['Eq', 'Ne'], orderable: true},
   },
   ...Object.fromEntries(Object.entries(extraMembers).map(([k, v]) => [k, {...v, owner: id}])),
  },
 };
}

const deviceA = makeDataset('ds/device_a', 'demo::DeviceA', 'device_id', {
 tenant_id: {
  kind: 'dimension' as const,
  id: 'tenant_id',
  symbol: 'tenant_id',
  type: baseModel.types['demo::TenantId'],
  capabilities: {projectable: true, groupable: true, filters: ['Eq', 'Ne'], orderable: true},
 },
 port_count: {
  kind: 'dimension' as const,
  id: 'port_count',
  symbol: 'port_count',
  type: intType,
  capabilities: {projectable: true, groupable: true, filters: ['Eq', 'Gt'], orderable: true},
 },
});
const deviceB = makeDataset('ds/device_b', 'demo::DeviceB', 'device_id');
const slot = makeDataset('ds/slot', 'demo::Slot', 'slot_id');
const site = makeDataset('ds/site', 'demo::Site', 'site_id', {
 site_name: {
  kind: 'dimension' as const,
  id: 'site_name',
  symbol: 'site_name',
  type: stringType,
  capabilities: {projectable: true, groupable: true, filters: ['Eq', 'Ne'], orderable: true},
 },
});

const relations = {
 'demo::DEV_AT_SITE_A': {
  kind: 'relation' as const,
  id: 'dev_at_site_a',
  symbol: 'demo::DEV_AT_SITE_A',
  from: deviceA.id,
  to: site.id,
  fromCardinality: 'Many0' as const,
  toCardinality: 'Optional' as const,
  fromRole: 'site',
  toRole: 'devices_a',
 },
 'demo::DEV_AT_SITE_B': {
  kind: 'relation' as const,
  id: 'dev_at_site_b',
  symbol: 'demo::DEV_AT_SITE_B',
  from: deviceB.id,
  to: site.id,
  fromCardinality: 'Many0' as const,
  toCardinality: 'Optional' as const,
  fromRole: 'site',
  toRole: 'devices_b',
 },
 'demo::SITE_HAS_SLOT': {
  kind: 'relation' as const,
  id: 'site_has_slot',
  symbol: 'demo::SITE_HAS_SLOT',
  from: site.id,
  to: slot.id,
  fromCardinality: 'One' as const,
  toCardinality: 'Many0' as const,
  fromRole: 'slots',
  toRole: 'site',
 },
 'demo::SITE_PARENT': {
  kind: 'relation' as const,
  id: 'site_parent',
  symbol: 'demo::SITE_PARENT',
  from: site.id,
  to: site.id,
  fromCardinality: 'Many0' as const,
  toCardinality: 'Optional' as const,
  fromRole: 'parent_site',
  toRole: 'child_sites',
 },
 'demo::DEV_AT_BACKUP_SITE': {
  kind: 'relation' as const,
  id: 'dev_at_backup_site',
  symbol: 'demo::DEV_AT_BACKUP_SITE',
  from: deviceA.id,
  to: site.id,
  fromCardinality: 'Many0' as const,
  toCardinality: 'Optional' as const,
  fromRole: 'backup_site',
 },
 'demo::DEV_SITE_SLOTS': {
  kind: 'relation' as const,
  id: 'dev_site_slots',
  symbol: 'demo::DEV_SITE_SLOTS',
  from: deviceA.id,
  to: slot.id,
  fromCardinality: 'Many0' as const,
  toCardinality: 'Many0' as const,
  fromRole: 'site_slots',
  toRole: 'site_devices',
  paths: [['demo::DEV_AT_SITE_A', 'demo::SITE_HAS_SLOT'], ['demo::DEV_AT_BACKUP_SITE', 'demo::SITE_HAS_SLOT']] as const,
 },
};

const abstractUnion: UnionSet = {
 id: 'demo::AbstractDevice',
 rowType: 'demo::AbstractDevice',
 all: 'demo::AbstractDevice::ALL',
 identityKeys: ['device_id'],
 names: ['device_id', 'name'],
 datasets: [deviceA.id, deviceB.id],
 members: [
  {dataset: deviceA.id, fields: [['device_id', 'device_id'], ['name', 'name']]},
  {dataset: deviceB.id, fields: [['device_id', 'device_id'], ['name', 'name']]},
 ],
 relations: [{
  symbol: 'demo::DEV_AT_SITE',
  fromRole: 'site',
  toRole: 'devices',
  peer: site.id,
  cardinality: {from: 'Many0', to: 'Optional'},
  members: [
   {dataset: deviceA.id, relation: 'demo::DEV_AT_SITE_A'},
   {dataset: deviceB.id, relation: 'demo::DEV_AT_SITE_B'},
  ],
 }],
};

const capturedIntents: IntentType[] = [];

const testModel: ModelCheckPort = {
 ...baseModel,
 types: {
  ...baseModel.types,
  'demo::SiteId': siteId,
  'demo::AbstractDevice': {
   kind: 'schema',
   fields: {device_id: devId, name: stringType},
  },
 },
 datasets: {
  [deviceA.symbol]: deviceA,
  [deviceB.symbol]: deviceB,
  [slot.symbol]: slot,
  [site.symbol]: site,
 },
 relations,
 abstractDatasetUnions: new Map([[abstractUnion.id, abstractUnion]]),
 castTargets: new Map([['demo::AbstractDevice', {
  sources: [deviceA.symbol, deviceB.symbol],
  dimensions: [
   {name: 'device_id', type_name: 'demo::DeviceId'},
   {name: 'name', type_name: 'String'},
  ],
  measures: [],
 }]]),
 expandUnion(request) {
  return request.datasets.map(dataset => ({
   dataset,
   empty: false,
   retain: true,
   decisions: [],
   edges: request.edges.map(edge => {
    const rel = abstractUnion.relations!.find(r => r.symbol === edge.symbol);
    const m = rel?.members.find(x => x.dataset === dataset);
    return m ? {dataset, relation: m.relation, reversed: m.reversed, absent: m.absent} : null;
   }),
  }));
 },
 check_type(intent, encoded) {
  capturedIntents.push(intent);
  const extractFields = (node: IntentType): Record<string, any> => {
   const step = [...node.steps].reverse().find(s => s.kind === 'project');
   if (step?.kind === 'project' && step.value.kind === 'record') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(step.value.fields)) {
     if (v.kind === 'call' && ['count', 'count_if', 'count_distinct'].includes(v.name)) {
      out[k] = intType;
     } else if (v.kind === 'member') {
      out[k] = v.member.type;
     } else if (v.kind === 'output' && node.source.kind !== 'scan') {
      const prev = extractFields(node.source.inputs[0]);
      out[k] = prev[v.name] ?? stringType;
     } else {
      out[k] = stringType;
     }
    }
    return out;
   }
   if (node.source.kind !== 'scan') return extractFields(node.source.inputs[0]);
   return {device_id: devId};
  };
  const take = intent.steps.find(s => s.kind === 'take');
  const group = intent.steps.find(s => s.kind === 'group_by');
  const emptyGroup = group?.kind === 'group_by' && Object.keys(group.value.kind === 'record' ? group.value.fields : {}).length === 0;
  const maxRows = emptyGroup ? 1 : take?.kind === 'take' ? take.count : 10;
  return {
   container: 'table',
   element: {kind: 'schema', fields: extractFields(intent)},
   minRows: emptyGroup ? 1 : undefined,
   maxRows,
   plan: null,
   receipt: proofTarget(intent, baseModel.contractId, encoded),
  };
 },
};

function compile(source: string) {
 capturedIntents.length = 0;
 return check(source, testModel);
}

function unwrapScan(intent: IntentType): IntentType {
 return intent.source.kind === 'regroup' ? unwrapScan(intent.source.inputs[0]) : intent;
}

// 1. 1-arg exists(a->role) and !exists(a->role)
{
 const prog = compile(`
 data hit = query! {
  from(demo::DeviceA as d) |> filter(exists(d->site)) |> count()
 };
 data miss = query! {
  from(demo::DeviceA as d) |> filter(!exists(d->site)) |> count()
 };
 answer tree! { Answer [] };
 `);
 assert.deepEqual(prog.warnings, []);
 assert.equal(capturedIntents.length, 2);
 const scan0 = unwrapScan(capturedIntents[0]);
 assert.equal(scan0.source.kind, 'scan');
 assert.equal(scan0.source.nodes.length, 2);
 const ex0 = scan0.steps.find(s => s.kind === 'exists');
 assert(ex0 && ex0.kind === 'exists');
 assert.equal(ex0.minCount, undefined);
 assert.equal(ex0.predicate.kind, 'literal');
 assert.equal(ex0.predicate.value, true);
 const filter0 = scan0.steps.find(s => s.kind === 'filter');
 assert(filter0 && filter0.kind === 'filter');
 assert.equal(filter0.predicate.kind, 'exists_ref');

 const scan1 = unwrapScan(capturedIntents[1]);
 const filter1 = scan1.steps.find(s => s.kind === 'filter');
 assert(filter1 && filter1.kind === 'filter');
 assert.equal(filter1.predicate.kind, 'unary');
 assert.equal(filter1.predicate.op, '!');
 assert.equal(filter1.predicate.value.kind, 'exists_ref');
}

// 2. exists(a->role as peer, pred) + correlated outer ref + $.anchor preservation outside exists
{
 const prog = compile(`
 data hit = query! {
  from(demo::DeviceA as d)
   |> filter($.port_count > 1 && exists(d->site as s, s.site_name == "HQ" && s.name == d.name))
   |> project({id: $.device_id})
   |> order_by(asc($.id))
   |> top(5)
 };
 answer tree! { Answer [] };
 `);
 assert.deepEqual(prog.warnings, []);
 const filterStep = capturedIntents[0].steps.find(s => s.kind === 'filter');
 assert(filterStep && filterStep.kind === 'filter');
 assert.equal(filterStep.predicate.kind, 'binary');
 assert.equal(filterStep.predicate.left.kind, 'binary');
 assert.equal(filterStep.predicate.left.left.kind, 'member');
 assert.equal(filterStep.predicate.left.left.member.symbol, 'port_count');
 assert.equal(filterStep.predicate.left.left.node, 0);
 assert.equal(filterStep.predicate.right.kind, 'exists_ref');
 const ex = capturedIntents[0].steps.find(s => s.kind === 'exists');
 assert(ex && ex.kind === 'exists');
 assert.equal(ex.predicate.kind, 'binary');
 assert.equal(ex.predicate.left.kind, 'binary');
 assert.equal(ex.predicate.left.left.kind, 'member');
 assert.equal(ex.predicate.left.left.node, 1);
 assert.equal(ex.predicate.left.left.member.symbol, 'site_name');
 assert.equal(ex.predicate.right.kind, 'binary');
 assert.equal(ex.predicate.right.left.kind, 'member');
 assert.equal(ex.predicate.right.left.node, 1);
 assert.equal(ex.predicate.right.right.kind, 'member');
 assert.equal(ex.predicate.right.right.node, 0);
}

// 3. 2-arg min_count & 3-arg predicate + min_count
{
 const prog = compile(`
 data p2 = query! {
  from(demo::DeviceA as d) |> filter(exists(d->site, 2)) |> count()
 };
 data p3 = query! {
  from(demo::DeviceA as d) |> filter(exists(d->site as s, s.site_name == "HQ", 3)) |> count()
 };
 answer tree! { Answer [] };
 `);
 assert.deepEqual(prog.warnings, []);
 const ex2 = unwrapScan(capturedIntents[0]).steps.find(s => s.kind === 'exists');
 assert(ex2 && ex2.kind === 'exists');
 assert.equal(ex2.minCount, 2);
 const ex3 = unwrapScan(capturedIntents[1]).steps.find(s => s.kind === 'exists');
 assert(ex3 && ex3.kind === 'exists');
 assert.equal(ex3.minCount, 3);
 assert.equal(ex3.predicate.kind, 'binary');
 assert.equal(ex3.predicate.left.kind, 'member');
 assert.equal(ex3.predicate.left.member.symbol, 'site_name');
}

// 4. Nested exists(a->role as peer, peer.col == val && exists(peer->role2 as peer2, peer2.other == val2))
{
 const prog = compile(`
 data res = query! {
  from(demo::DeviceA as d)
   |> filter(exists(d->site as s, s.site_name == "HQ" && exists(s->slots as sl, sl.name == "S1")))
   |> count()
 };
 answer tree! { Answer [] };
 `);
 assert.deepEqual(prog.warnings, []);
 const scan = unwrapScan(capturedIntents[0]);
 assert.equal(scan.source.kind, 'scan');
 assert.equal(scan.source.nodes.length, 3);
 const existsSteps = scan.steps.filter((s): s is Extract<typeof s, {kind: 'exists'}> => s.kind === 'exists');
 assert.equal(existsSteps.length, 2);
 const inner = existsSteps.find(s => s.relation.symbol === 'demo::SITE_HAS_SLOT');
 assert(inner);
 assert.equal(inner.from, 1);
 assert.equal(inner.to, 2);
 assert.equal(inner.predicate.kind, 'binary');
 assert.equal(inner.predicate.left.kind, 'member');
 assert.equal(inner.predicate.left.member.symbol, 'name');
 assert.equal(inner.predicate.left.node, 2);
 const outer = existsSteps.find(s => s.relation.symbol === 'demo::DEV_AT_SITE_A');
 assert(outer);
 assert.equal(outer.predicate.kind, 'binary');
 assert.equal(outer.predicate.right.kind, 'exists_ref');
}

// Each multi-path witness has its own peer scope and leaves the scan grain intact.
{
 const source=(predicate:string)=>`data res=query! {
  from(demo::DeviceA as d) |> filter(${predicate}) |> count()
 }; answer tree! {Answer []};`;
 compile(source('!exists(deny_none(d->site_slots) as sl, sl.name == "S1")'));
 const scan=unwrapScan(capturedIntents[0]);
 const witnesses=scan.steps.filter((step):step is Extract<typeof step,{kind:'exists'}>=>step.kind==='exists');
 assert.equal(witnesses.length,4);
 assert.equal(scan.steps.some(step=>step.kind==='connect'),false);
 const outer=witnesses.filter(step=>step.parent===undefined);
 assert.deepEqual(outer.map(step=>step.relation.symbol),['demo::DEV_AT_SITE_A','demo::DEV_AT_BACKUP_SITE']);
 const inner=witnesses.filter(step=>step.parent!==undefined);
 assert.deepEqual(inner.map(step=>step.parent),outer.map(step=>step.to));
 assert.notEqual(inner[0].to,inner[1].to);
 for(const step of inner){
  assert.equal(step.predicate.kind,'binary');
  assert(step.predicate.kind==='binary'&&step.predicate.left.kind==='member');
  assert.equal(step.predicate.left.node,step.to);
 }
 const filter=scan.steps.find(step=>step.kind==='filter');
 assert(filter?.kind==='filter'&&filter.predicate.kind==='unary'&&filter.predicate.op==='!');
 assert(filter.predicate.value.kind==='binary'&&filter.predicate.value.op==='||');
 compile(source('exists(d->site_slots as sl, exists(sl->site as s, s.site_name == "S1"), 1)'));
 const nested=unwrapScan(capturedIntents[0]).steps.filter(step=>step.kind==='exists');
 assert.equal(nested.length,6);
 assert.equal(new Set(nested.map(step=>step.parent===step.to?step.from:step.to)).size,6);
 compile(`data res=query! {
  from(demo::Slot as s) |> filter(exists(s->site_devices as d, d.name == "A")) |> count()
 }; answer tree! {Answer []};`);
 const reverse=unwrapScan(capturedIntents[0]).steps.find(step=>step.kind==='exists'&&step.parent===undefined);
 assert(reverse?.kind==='exists'&&reverse.relation.symbol==='demo::SITE_HAS_SLOT');
 assert.equal(reverse.to,0);
 assert.equal(analyze(source('exists(d->site_slots as sl, sl.name == "S1", 2)'),testModel).diagnostics[0].code,
  'multi-path-exists-count');
}

// 5. Reverse concrete direction + reverse public union short exists + forward public union short exists
{
 const prog = compile(`
 data revConcrete = query! {
  from(demo::Site as s) |> filter(exists(s->devices_a as dev, dev.name == "edge-1")) |> count()
 };
 data revUnion = query! {
  from(demo::Site as s) |> filter(exists(s->devices as dev, dev.name == "edge-2")) |> count()
 };
 data fwdUnion = query! {
  from_union!(demo::AbstractDevice, demo::AbstractDevice::ALL as dev)
   |> filter(exists(dev->site as s, s.site_name == "HQ"))
   |> count()
 };
 answer tree! { Answer [] };
 `);
 assert.deepEqual(prog.warnings, []);
 // revConcrete should keep nodes in published direction (DeviceA -> Site)
 const rev0 = unwrapScan(capturedIntents[0]).steps.find(s => s.kind === 'exists');
 assert(rev0 && rev0.kind === 'exists');
 assert.equal(rev0.from, 1);
 assert.equal(rev0.to, 0);
 // revUnion expands across DeviceA and DeviceB
 const revUnionScan = unwrapScan(capturedIntents[1]);
 assert.equal(revUnionScan.steps.filter(s => s.kind === 'exists').length, 2);
 assert(revUnionScan.steps.some(s => s.kind === 'filter'));
 // fwdUnion expands across DeviceA and DeviceB via DEV_AT_SITE_A / DEV_AT_SITE_B
 assert(capturedIntents[2].source.kind === 'regroup' || capturedIntents[2].source.kind === 'union_all');
}

// 6. Compound || / && and mixing exists(a->role) with bound-plan exists(derived)
{
 const prog = compile(`
 data picked = query! {
  from(demo::DeviceB) |> filter($.opt_tag == "hit")
 };
 data res = query! {
  from(demo::DeviceA as d)
   |> filter(exists(d->site as s, s.site_name == "HQ") || exists(picked))
   |> count()
 };
 answer tree! { Answer [] };
 `);
 assert.deepEqual(prog.warnings, []);
}

// 7. Projected input chaining + sequential derived exists then nav exists
{
 const prog = compile(`
 data picked = query! {
  from(demo::DeviceB) |> filter($.opt_tag == "hit")
 };
 data projectedShort = query! {
  from(demo::DeviceA as d)
   |> project({id: $.device_id, name: $.name})
   |> filter(exists($->site as s, s.site_name == "HQ"))
   |> order_by(asc($.id))
   |> top(5)
 };
 data seqShort = query! {
  from(demo::DeviceA as d)
   |> filter(exists(picked))
   |> filter(exists(d->site as s, s.site_name == "HQ"))
   |> project({id: $.device_id})
   |> order_by(asc($.id))
   |> top(5)
 };
 data projUnionRev = query! {
  from(demo::Site as s)
   |> project({id: $.site_id})
   |> filter(exists($->devices as dev, dev.name == "edge-1"))
   |> order_by(asc($.id))
   |> top(5)
 };
 answer tree! { Answer [] };
 `);
 assert.deepEqual(prog.warnings, []);
 const joins = capturedIntents.filter(i => i.source.kind === 'identity_join' || i.steps.some(s => s.kind === 'identity_join'));
 assert(joins.length >= 3);
}

// 8. 2-arg exists(a->role, right_plan) preserved
{
 const prog = compile(`
 data site = query! {
  from(demo::Site) |> filter($.site_name == "HQ")
 };
 data res = query! {
  from(demo::DeviceA as d)
   |> filter(exists(d->site, site))
   |> project({id: $.device_id})
   |> order_by(asc($.id))
   |> top(5)
 };
 answer tree! { Answer [] };
 `);
 assert.deepEqual(prog.warnings, []);
}

// 9. Self-relation via ->parent_site and ->child_sites is unambiguous and works in both directions
{
 const prog = compile(`
 data parent = query! {
  from(demo::Site as s) |> filter(exists(s->parent_site)) |> count()
 };
 data child = query! {
  from(demo::Site as s) |> filter(exists(s->child_sites)) |> count()
 };
 answer tree! { Answer [] };
 `);
 assert.deepEqual(prog.warnings, []);
 const exParent = unwrapScan(capturedIntents[0]).steps.find(s => s.kind === 'exists');
 assert(exParent && exParent.kind === 'exists');
 assert.equal(exParent.from, 0);
 assert.equal(exParent.to, 1);
 const exChild = unwrapScan(capturedIntents[1]).steps.find(s => s.kind === 'exists');
 assert(exChild && exChild.kind === 'exists');
 assert.equal(exChild.from, 1);
 assert.equal(exChild.to, 0);
}

// 10. Unknown role rejects with unknown-nav-role
{
 const diag = analyze(`
 data bad = query! {
  from(demo::Slot as sl) |> filter(exists(sl->devices as dev, dev.name == "x")) |> count()
 };
 answer tree! { Answer [] };
 `, testModel);
 assert.equal(diag.diagnostics.length, 1);
 assert.equal(diag.diagnostics[0].code, 'unknown-nav-role');
}

// 11. Nullable negation inside exists still triggers nullable-negation Clippy warning
{
 const prog = compile(`
 data warn = query! {
  from(demo::DeviceA as d) |> filter(exists(d->site as s, s.opt_tag != "x")) |> count()
 };
 answer tree! { Answer [] };
 `);
 assert.equal(prog.warnings.length, 1);
 assert.equal(prog.warnings[0].code, 'nullable-negation-predicate');
}

console.log('Short-form relation exists tests passed');
