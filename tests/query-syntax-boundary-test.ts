import assert from 'node:assert/strict';
import {parse,tokenize,Fault,type Node} from '../packages/dari-core/src/syntax.ts';
import {parseQuery} from '../../lab-ontology/query/src/parser.ts';
import {Fault as QueryFault,tokenize as queryTokens} from '../../lab-ontology/query/src/syntax.ts';

assert.equal(Fault,QueryFault);
assert.equal(tokenize,queryTokens);
const prefix='data label = "设备📡";\r\ndata rows = ';
const macro=`query // } is part of the comment
 ! { from(ic::DEVICE as d)
 |> filter(exists(d->ports as p, exists(p->samples as s, s.value > 1)))
 |> project({name: d.name, text: "} # {", nested: {n: 42}});
}`;
const source=prefix+macro+'; data following = query! { rows }; answer tree! { Answer [] };';
const {node,end}=parseQuery(source,prefix.length);
const declarations:Node[]=parse(source);
assert.equal(end,prefix.length+macro.length);
assert.equal(node.end,end);
assert.equal(node.at,prefix.length);
assert.equal(node.sourceStart,prefix.length);
assert.deepEqual(declarations[1].value,node);
assert.equal(node.steps[0].args[0].args[0].value.roleAt,source.indexOf('ports'));
assert.equal(node.steps[1].args[0].fields[1].value.value,'} # {');
assert.equal(declarations[2].value.start.path[0],'rows');
assert.equal(declarations[3].value.root.name,'Answer');
// The standalone parser cannot assume that adjacent host text is lexically valid.
assert.deepEqual(parseQuery('@'+macro+'@',1),parseQuery(' '+macro,1));
const blockMacro='query /* } */ ! { from(ic::DEVICE as d) }';
assert.equal(parseQuery(blockMacro,0).node.end,blockMacro.length);
assert.equal(parseQuery(blockMacro,0).end,blockMacro.length);
for(const body of [
 'from_union!(ic::Device + ?ic::Managed, [A, B] as d) |> filter_in!(A as a, a.id == 1)',
 'pair(from(A as a) |> top(1), from(B as b))',
 'from(A as a) |> project({child: query! { from(B as b) }})',
]){
 const input=`data row = query! { ${body} } |> unwrap_or(None);`;
 const parsed=parseQuery(input,input.indexOf('query!'));
 assert.deepEqual(parse(input)[0].value.args[0],parsed.node);
 assert.equal(input.slice(parsed.end),' |> unwrap_or(None);');
}
for(const [bad,code,token] of [
 ['query! { union_all!(ic::Device, [from(A), from(B)]) }','union-all-removed','union_all!'],
 ['query! { let x = a; x }','removed-query-let','let'],
 ['query! { from!(A as a) }','unexpected-bang','from'],
 ['query! { from(A as a) |> filter(exists(deny_none(a->ports as p))) }','exists-policy-unsupported','as p'],
 ['query! { from(A as a) |> project({x: "\\z"}) }','invalid-string-escape','\\z'],
]){
 const input=prefix+bad+';\ndata ok = 7;';
 const findings:Fault[]=[];
 const recovered=parse(input,findings);
 assert.equal(findings.length,1);
 assert.equal(findings[0].details.code,code);
 assert.equal(findings[0].at,input.indexOf(token,prefix.length));
 assert.throws(()=>parseQuery(input,prefix.length),(e:unknown)=>e instanceof Fault&&e.at===findings[0].at&&e.details.code===code);
 assert.equal(recovered[1].k,'invalid');
 assert.equal(recovered[2].name,'ok');
}
assert.throws(()=>parseQuery('query! { from(A)',0),(e:unknown)=>e instanceof Fault&&e.at===16);
assert.throws(()=>parseQuery('query_remote! { x }',0),Fault);
assert.throws(()=>parse('data bad = query_remote! { x };'),(e:unknown)=>e instanceof Fault&&e.details.code==='renamed-query-macro');
console.log('Query syntax boundary, spans, shared faults and host recovery passed');
