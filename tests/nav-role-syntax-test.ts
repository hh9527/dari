import assert from 'node:assert/strict';
import {analyze} from '../packages/dari-core/src/index.ts';
import {surfaceTestModel} from './surface-test-model.ts';

const {model,compile:program,captured,close}=await surfaceTestModel();
const compile=(body:string,decls='')=>program(`${decls}\ndata r = query! {${body}};\nanswer tree! { Answer [] };`);
try {
// 1. Star/3-table branching
{
 const prog = compile(`
  from(ic::NETWORK_DEVICE as h)
   |> connect(deny_none(h->ports) as p)
   |> connect(deny_none(h->slots) as al)
   |> project({h: h.name, p: p.name, al: al.name})
   |> order_by(asc($.h)) |> top(5)
 `);
 assert.deepEqual(prog.warnings, []);
 assert.equal(captured[0].source.kind, 'scan');
 assert.equal(captured[0].source.nodes.length, 3);
}

// 2. Self-relations in both directions & multi-hop same-relation traversal
{
 const prog = compile(`
  from(ic::SITE as s)
   |> connect(deny_none(s->parent_site) as p1)
   |> connect(deny_none(p1->parent_site) as p2)
   |> connect(allow_none(s->child_sites) as c)
   |> project({s: s.site_name, p1: p1.site_name, p2: p2.site_name, c: c.site_name})
   |> order_by(asc($.s)) |> top(5)
 `);
 assert.deepEqual(prog.warnings, []);
 assert.equal(captured[0].source.kind, 'scan');
 assert.equal(captured[0].source.nodes.length, 4);
}

// 3. Nested exists + sibling || alias reuse (using distinct alias inside nested, same alias on siblings)
{
 const prog = compile(`
  from(ic::NETWORK_DEVICE as h)
   |> filter(
    exists(h->ports as x, x.name == "p1" && exists(x->device as v, v.name == "v1")) ||
    exists(h->slots as x, x.name == "Critical")
   )
   |> count()
 `);
 assert.deepEqual(prog.warnings, []);
}

// 4. Member-specific filters have local aliases and preserve the union binding.
{
 const prog = compile(`
  from_union!(ic::AbstractDevice, [ic::NETWORK_DEVICE, ic::SERVER_DEVICE] as u)
   |> filter_in!(ic::NETWORK_DEVICE as h, h.name == "A")
   |> filter_in!(ic::SERVER_DEVICE as s, s.name == "B")
   |> project({id: u.device_id, name: u.name})
   |> order_by(asc($.id)) |> top(5)
 `);
 assert.deepEqual(prog.warnings, []);
}

// 5. 2-arg connect(allow_none(a->role), right as r) + $->role after project + from(UnionSet as d)
{
 const prog = compile(`
  from(ic::NETWORK_DEVICE as h)
   |> connect(allow_none(h->ports), right_ports as rp)
   |> project({id: h.id, p: rp.p})
   |> connect(deny_none($->slots) as al)
   |> project({id: $.id, p: $.p, al: al.name})
   |> order_by(asc($.id)) |> top(5)
 `, `
  data right_ports = query! {
   from(ic::NETWORK_PORT as p) |> project({port_id: p.id, p: p.name})
  };
 `);
 assert.deepEqual(prog.warnings, []);

 const unionDirect = compile(`
  from(ic::ALL_DEVICES as d)
   |> project({id: d.device_id, name: d.name})
   |> order_by(asc($.id)) |> top(5)
 `);
 assert.deepEqual(unionDirect.warnings, []);
}

// 6. from(A as a) |> pair(from(B as b)) + RelationPaths
{
 const prog = compile(`
  from(ic::NETWORK_DEVICE_KPI as a)
   |> pair(from(ic::NETWORK_DEVICE_KPI as b))
   |> group_by({a, b})
   |> project({s1: avg(a.cpu_usage), s2: avg(b.cpu_usage)})
   |> order_by(asc($.s1)) |> top(5)
 `);
 assert.deepEqual(prog.warnings, []);

 const pathProg = compile(`
  from(ic::PHYSICAL_LINK as l)
   |> filter(exists(l->endpoint_sites as s, s.site_name == "HQ"))
   |> count()
 `);
 assert.deepEqual(pathProg.warnings, []);
}

// 7. Negative diagnostic cases
for (const [label, source, code] of [
 ['nav-in-expression', 'from(ic::NETWORK_DEVICE as h) |> filter(h->ports == "x") |> count()', 'nav-in-expression'],
 ['member-is-nav-role', 'from(ic::NETWORK_DEVICE as h) |> filter(h.ports == "x") |> count()', 'member-is-nav-role'],
 ['as-inside-policy', 'from(ic::NETWORK_DEVICE as h) |> connect(deny_none(h->ports as p)) |> count()', 'as-inside-policy'],
 ['unexpected-bang-from', 'from!(ic::NETWORK_DEVICE as h) |> count()', 'unexpected-bang'],
 ['unexpected-bang-connect', 'from(ic::NETWORK_DEVICE as h) |> connect!(h->ports as p) |> count()', 'unexpected-bang'],
 ['unexpected-bang-exists', 'from(ic::NETWORK_DEVICE as h) |> filter(exists!(h->ports)) |> count()', 'unexpected-bang'],
 ['removed-query-let', 'let h = from(ic::NETWORK_DEVICE as h); h |> count()', 'removed-query-let'],
 ['removed-as-postfix', 'from(ic::NETWORK_DEVICE).as!(h) |> count()', 'removed-as-postfix'],
 ['removed-relation-connect', 'from(ic::NETWORK_DEVICE as h) |> connect(ic::relations::PORT_BELONGS_TO_NETWORK_DEVICE as p) |> count()', 'removed-relation-connect'],
 ['removed-relation-exists', 'from(ic::NETWORK_DEVICE as h) |> filter(exists(ic::relations::PORT_BELONGS_TO_NETWORK_DEVICE, h, p, True)) |> count()', 'removed-relation-exists'],
 ['duplicate-alias-pipeline', 'from(ic::NETWORK_DEVICE as h) |> connect(deny_none(h->ports) as h) |> count()', 'duplicate-alias'],
 ['duplicate-alias-nested-exists', 'from(ic::NETWORK_DEVICE as h) |> filter(exists(h->ports as x, exists(x->device as x, True))) |> count()', 'duplicate-alias'],
] as const) {
 const diag = analyze(`data r = query! {${source}}; answer tree! { Answer [] };`, model);
 assert.ok(diag.diagnostics.some(d => d.code === code), `${label}: expected ${code}, got ${JSON.stringify(diag.diagnostics)}`);
}

for (const [source, expected] of [
 ['ic::NETWORK_DEVICE', ['->slots → ic::NETWORK_SLOT', '->ports → ic::NETWORK_PORT']],
 ['ic::SITE', ['->devices → ic::ALL_DEVICES', '->network_devices → ic::NETWORK_DEVICE']],
 ['ic::ALL_DEVICES', ['->site → ic::SITE']],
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
  from(ic::SITE as s) |> project({name: s.parent_site.site_name}) |> top(5)
 }; answer tree! { Answer [] };`, model);
 const diagnosis = nestedRole.diagnostics.find(d => d.code === 'member-is-nav-role');
 assert.ok(diagnosis, JSON.stringify(nestedRole.diagnostics));
 assert.match(diagnosis.suggestion ?? '', /connect\(deny_none\(s->parent_site\) as peer\)/);

 const nestedField = analyze(`data r = query! {
  from(ic::SITE as s) |> project({name: s.site_name.extra}) |> top(5)
 }; answer tree! { Answer [] };`, model);
 assert.ok(nestedField.diagnostics.some(d => d.message.includes('Use node.member for model dimensions and measures')));
 assert.ok(!nestedField.diagnostics.some(d => d.code === 'member-is-nav-role'));
}

{
 const source = `data r = query! {
  from(ic::NETWORK_DEVICE as h)
  |> group_by({hub: h.id})
  |> project({hub: $.hub, name: h.ports.vlans.site_name, n: count()})
  |> order_by(asc($.hub)) |> top(5)
 }; answer tree! { Answer [] };`;
 const {diagnostics} = analyze(source, model);
 const diagnosis = diagnostics.find(d => d.code === 'member-is-nav-role');
 assert.ok(diagnosis, JSON.stringify(diagnostics));
 assert.equal(diagnosis.at, source.indexOf('h.ports.vlans.site_name'));
 assert.match(diagnosis.suggestion ?? '', /connect\(deny_none\(h->ports\) as peer\)/);
 assert.ok(!diagnostics.some(d => d.code === 'unknown-binding'));

 const repaired = compile(`
  from(ic::NETWORK_DEVICE as h)
  |> connect(deny_none(h->ports) as p)
  |> connect(deny_none(p->device) as v)
  |> group_by({id: v.id})
  |> project({id: $.id, name: v.name, n: count()})
  |> order_by(asc($.id)) |> top(5)
 `);
 assert.deepEqual(repaired.warnings, []);
}

console.log('Nav-role streaming syntax and diagnostics passed');
} finally {await close();}
