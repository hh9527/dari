import assert from 'node:assert/strict';
import {analyze} from '../packages/dari-core/src/index.ts';
import {surfaceTestModel} from './surface-test-model.ts';

const {compile,captured:capturedIntents,model:testModel,close}=await surfaceTestModel();
function unwrapScan(intent:any):any {
 return intent.source.kind==='regroup'?unwrapScan(intent.source.inputs[0]):intent;
}
try {
// 1. 1-arg exists(a->role) and !exists(a->role)
{
 const prog = compile(`
 data hit = query! {
  from(ic::NETWORK_DEVICE as d) |> filter(exists(d->site)) |> count()
 };
 data miss = query! {
  from(ic::NETWORK_DEVICE as d) |> filter(!exists(d->site)) |> count()
 };
 answer tree! { Answer [] };
 `);
 assert.deepEqual(prog.warnings, []);
 assert.equal(capturedIntents.length, 2);
 const scan0 = unwrapScan(capturedIntents[0]);
 assert.equal(scan0.source.kind, 'scan');
 assert.equal(scan0.source.nodes.length, 2);
 const ex0 = scan0.steps.find((s:any) => s.kind === 'exists');
 assert(ex0 && ex0.kind === 'exists');
 assert.equal(ex0.body.edge.min_count, null);
 assert.equal(ex0.body.edge.predicate.kind, 'parameter');
 assert.equal(ex0.body.edge.predicate.literal_true, true);
 const filter0 = scan0.steps.find((s:any) => s.kind === 'filter');
 assert(filter0 && filter0.kind === 'filter');
 assert.equal(filter0.body.kind, 'exists_ref');

 const scan1 = unwrapScan(capturedIntents[1]);
 const filter1 = scan1.steps.find((s:any) => s.kind === 'filter');
 assert(filter1 && filter1.kind === 'filter');
 assert.equal(filter1.body.kind, 'unary');
 assert.equal(filter1.body.op, '!');
 assert.equal(filter1.body.value.kind, 'exists_ref');
}

// 2. exists(a->role as peer, pred) + correlated outer ref + $.anchor preservation outside exists
{
 const prog = compile(`
 data hit = query! {
  from(ic::NETWORK_DEVICE as d)
   |> filter($.name == "A" && exists(d->site as s, s.site_name == "HQ" && s.site_name == d.name))
   |> project({id: $.id})
   |> order_by(asc($.id))
   |> top(5)
 };
 answer tree! { Answer [] };
 `);
 assert.deepEqual(prog.warnings, []);
 const filterStep = capturedIntents[0].steps.find((s:any) => s.kind === 'filter');
 assert(filterStep && filterStep.kind === 'filter');
 assert.equal(filterStep.body.kind, 'binary');
 assert.equal(filterStep.body.left.kind, 'binary');
 assert.equal(filterStep.body.left.left.kind, 'member');
 assert.equal(filterStep.body.left.left.member, 'name');
 assert.equal(filterStep.body.left.left.node, 'node_0');
 assert.equal(filterStep.body.right.kind, 'exists_ref');
 const ex = capturedIntents[0].steps.find((s:any) => s.kind === 'exists');
 assert(ex && ex.kind === 'exists');
 assert.equal(ex.body.edge.predicate.kind, 'binary');
 assert.equal(ex.body.edge.predicate.left.kind, 'binary');
 assert.equal(ex.body.edge.predicate.left.left.kind, 'member');
 assert.equal(ex.body.edge.predicate.left.left.node, 'node_1');
 assert.equal(ex.body.edge.predicate.left.left.member, 'site_name');
 assert.equal(ex.body.edge.predicate.right.kind, 'binary');
 assert.equal(ex.body.edge.predicate.right.left.kind, 'member');
 assert.equal(ex.body.edge.predicate.right.left.node, 'node_1');
 assert.equal(ex.body.edge.predicate.right.right.kind, 'member');
 assert.equal(ex.body.edge.predicate.right.right.node, 'node_0');
}

// 3. 2-arg min_count & 3-arg predicate + min_count
{
 const prog = compile(`
 data p2 = query! {
  from(ic::NETWORK_DEVICE as d) |> filter(exists(d->site, 2)) |> count()
 };
 data p3 = query! {
  from(ic::NETWORK_DEVICE as d) |> filter(exists(d->site as s, s.site_name == "HQ", 3)) |> count()
 };
 answer tree! { Answer [] };
 `);
 assert.deepEqual(prog.warnings, []);
 const ex2 = unwrapScan(capturedIntents[0]).steps.find((s:any) => s.kind === 'exists');
 assert(ex2 && ex2.kind === 'exists');
 assert.equal(ex2.body.edge.min_count, 2);
 const ex3 = unwrapScan(capturedIntents[1]).steps.find((s:any) => s.kind === 'exists');
 assert(ex3 && ex3.kind === 'exists');
 assert.equal(ex3.body.edge.min_count, 3);
 assert.equal(ex3.body.edge.predicate.kind, 'binary');
 assert.equal(ex3.body.edge.predicate.left.kind, 'member');
 assert.equal(ex3.body.edge.predicate.left.member, 'site_name');
}

// 4. Nested exists(a->role as peer, peer.col == val && exists(peer->role2 as peer2, peer2.other == val2))
{
 const prog = compile(`
 data res = query! {
  from(ic::NETWORK_DEVICE as d)
   |> filter(exists(d->site as s, s.site_name == "HQ" && exists(s->network_devices as sl, sl.name == "S1")))
   |> count()
 };
 answer tree! { Answer [] };
 `);
 assert.deepEqual(prog.warnings, []);
 const scan = unwrapScan(capturedIntents[0]);
 assert.equal(scan.source.kind, 'scan');
 assert.equal(scan.source.nodes.length, 3);
 const existsSteps = scan.steps.filter((s:any) => s.kind === 'exists');
 assert.equal(existsSteps.length, 2);
 const inner = existsSteps.find((s:any) => s.body.role === 'network_devices' && s.body.edge.relation === 'ic::relations::NETWORK_DEVICE_LOCATED_AT_SITE');
 assert(inner);
 assert.equal(inner.body.edge.from, 'node_2');
 assert.equal(inner.body.edge.to, 'node_1');
 assert.equal(inner.body.edge.predicate.kind, 'binary');
 assert.equal(inner.body.edge.predicate.left.kind, 'member');
 assert.equal(inner.body.edge.predicate.left.member, 'name');
 assert.equal(inner.body.edge.predicate.left.node, 'node_2');
 const outer = existsSteps.find((s:any) => s.body.role === 'site' && s.body.edge.relation === 'ic::relations::NETWORK_DEVICE_LOCATED_AT_SITE');
 assert(outer);
 assert.equal(outer.body.edge.predicate.kind, 'binary');
 assert.equal(outer.body.edge.predicate.right.kind, 'exists_ref');
}

// 5. Reverse concrete direction + reverse public union short exists + forward public union short exists
{
 const prog = compile(`
 data revConcrete = query! {
  from(ic::SITE as s) |> filter(exists(s->network_devices as dev, dev.name == "edge-1")) |> count()
 };
 data revUnion = query! {
  from(ic::SITE as s) |> filter(exists(s->devices as dev, dev.name == "edge-2")) |> count()
 };
 data fwdUnion = query! {
  from_union!(ic::AbstractDevice, ic::ALL_DEVICES as dev)
   |> filter(exists(dev->site as s, s.site_name == "HQ"))
   |> count()
 };
 answer tree! { Answer [] };
 `);
 assert.deepEqual(prog.warnings, []);
 // revConcrete should keep nodes in published direction (DeviceA -> Site)
 const rev0 = unwrapScan(capturedIntents[0]).steps.find((s:any) => s.kind === 'exists');
 assert(rev0 && rev0.kind === 'exists');
 assert.equal(rev0.body.edge.from, 'node_1');
 assert.equal(rev0.body.edge.to, 'node_0');
 // revUnion passes the union peer node and exists step straight to the model
 const revUnionScan = unwrapScan(capturedIntents[1]);
 assert(revUnionScan.source.kind === 'scan');
 const unionNode = revUnionScan.source.nodes.find((n:any) => n.union?.id === 'ic::ALL_DEVICES');
 assert(unionNode);
 assert.equal(revUnionScan.steps.filter((s:any) => s.kind === 'exists').length, 1);
 assert(revUnionScan.steps.some((s:any) => s.kind === 'filter'));
 // fwdUnion passes the union source straight to the model
 const fwdUnionScan = unwrapScan(capturedIntents[2]);
 assert(fwdUnionScan.source.kind === 'scan' && fwdUnionScan.source.nodes.some((n:any) => n.union?.id === 'ic::ALL_DEVICES'));
}

// 6. Compound || / && and mixing exists(a->role) with bound-plan exists(derived)
{
 const prog = compile(`
 data picked = query! {
  from(ic::NETWORK_DEVICE) |> filter($.name == "hit")
 };
 data res = query! {
  from(ic::NETWORK_DEVICE as d)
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
  from(ic::NETWORK_DEVICE) |> filter($.name == "hit")
 };
 data projectedShort = query! {
  from(ic::NETWORK_DEVICE as d)
   |> project({id: $.id, name: $.name})
   |> filter(exists($->site as s, s.site_name == "HQ"))
   |> order_by(asc($.id))
   |> top(5)
 };
 data seqShort = query! {
  from(ic::NETWORK_DEVICE as d)
   |> filter(exists(picked))
   |> filter(exists(d->site as s, s.site_name == "HQ"))
   |> project({id: $.id})
   |> order_by(asc($.id))
   |> top(5)
 };
 data projUnionRev = query! {
  from(ic::SITE as s)
   |> project({id: $.id})
   |> filter(exists($->devices as dev, dev.name == "edge-1"))
   |> order_by(asc($.id))
   |> top(5)
 };
 answer tree! { Answer [] };
 `);
 assert.deepEqual(prog.warnings, []);
 const joins = capturedIntents.filter(i => i.source.kind === 'identity_join' || i.steps.some((s:any) => s.kind === 'identity_join'));
 assert(joins.length >= 3);
}

// 8. 2-arg exists(a->role, right_plan) preserved
{
 const prog = compile(`
 data site = query! {
  from(ic::SITE) |> filter($.site_name == "HQ")
 };
 data res = query! {
  from(ic::NETWORK_DEVICE as d)
   |> filter(exists(d->site, site))
   |> project({id: $.id})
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
  from(ic::SITE as s) |> filter(exists(s->parent_site)) |> count()
 };
 data child = query! {
  from(ic::SITE as s) |> filter(exists(s->child_sites)) |> count()
 };
 answer tree! { Answer [] };
 `);
 assert.deepEqual(prog.warnings, []);
 const exParent = unwrapScan(capturedIntents[0]).steps.find((s:any) => s.kind === 'exists');
 assert(exParent && exParent.kind === 'exists');
 assert.equal(exParent.body.edge.from, 'node_0');
 assert.equal(exParent.body.edge.to, 'node_1');
 const exChild = unwrapScan(capturedIntents[1]).steps.find((s:any) => s.kind === 'exists');
 assert(exChild && exChild.kind === 'exists');
 assert.equal(exChild.body.edge.from, 'node_1');
 assert.equal(exChild.body.edge.to, 'node_0');
}

// 10. Unknown role rejects with unknown-nav-role
{
 const diag = analyze(`
 data bad = query! {
  from(ic::NETWORK_SLOT as sl) |> filter(exists(sl->devices as dev, dev.name == "x")) |> count()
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
  from(ic::NETWORK_DEVICE as d) |> filter(exists(d->site as s, s.alias != "x")) |> count()
 };
 answer tree! { Answer [] };
 `);
 assert.equal(prog.warnings.length, 1);
 assert.equal(prog.warnings[0].code, 'nullable-negation-predicate');
}

console.log('Short-form relation exists tests passed');

} finally {await close();}
