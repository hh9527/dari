import assert from 'node:assert/strict';
import {check} from '../packages/dari-core/src/compiler.ts';
import {DiagnosticFailure} from '../packages/dari-core/src/diagnostics.ts';
import type {DatasetSymbol,ModelCheckPort,RelationSymbol} from '../packages/dari-core/src/model.ts';

function dataset(id:string,symbol:string):DatasetSymbol {
 return {kind:'dataset',id,symbol,members:{}};
}
function relation(symbol:string,from:string,to:string):RelationSymbol {
 return {kind:'relation',id:symbol,symbol,from,to,fromCardinality:'One',toCardinality:'Many0'};
}
const model:ModelCheckPort={
 contractId:'fixture',
 implementationId:'fixture',
 datasets:{
  'demo::Hub':dataset('hub','demo::Hub'),
  'demo::Left':dataset('left','demo::Left'),
  'demo::Right':dataset('right','demo::Right'),
 },
 relations:{
  'demo::left':relation('demo::left','hub','left'),
  'demo::right':relation('demo::right','hub','right'),
 },
 check_type(){throw new Error('The invalid connection should fail before model checking');},
};
const source=`data rows = query_remote! {
 let linked = from(demo::Hub).as!(hub) |> connect(demo::left).as!(left);
 linked |> connect(demo::right).as!(right)
};`;
assert.throws(()=>check(source,model),error=>{
 assert.ok(error instanceof DiagnosticFailure);
 const diagnostic=error.diagnostics.find(entry=>entry.code==='relation-endpoint-mismatch');
 assert.ok(diagnostic);
 assert.equal(diagnostic.at,source.indexOf('connect(demo::right)'));
 assert.match(diagnostic.message,/current Dataset demo::Left/);
 assert.match(diagnostic.reason!,/demo::right.*demo::Hub → demo::Right/);
 assert.match(diagnostic.suggestion!,/connect\(Relation, from_node, to_node\)/);
 assert.ok(error.message.includes(diagnostic.suggestion!));
 return true;
});

const explicitSource=`data rows = query_remote! {
 let left = from(demo::Left);
 let right = from(demo::Right);
 let linked = left |> connect(demo::right, left, right);
 linked |> project({name: left.name}) |> top(1)
};
answer tree! { Answer [] };`;
const explicitConnect='connect(demo::right, left, right)';
const explicitModel:ModelCheckPort={
 ...model,
 relations:{
  ...model.relations,
  'demo::reverse':relation('demo::reverse','right','left'),
  'demo::backup':relation('demo::backup','left','right'),
  'demo::primary':relation('demo::primary','left','right'),
 },
};

assert.throws(()=>check(explicitSource,explicitModel),error=>{
 assert.ok(error instanceof DiagnosticFailure);
 const diagnostic=error.diagnostics.find(entry=>entry.code==='relation-endpoint-mismatch');
 assert.ok(diagnostic,error.message);
 assert.equal(diagnostic.at,explicitSource.indexOf(explicitConnect));
 assert.equal(diagnostic.expression,explicitConnect);
 assert.match(diagnostic.reason!,/实际端点为 demo::Left → demo::Right。该关系要求 demo::Hub → demo::Right。/);
 assert.match(diagnostic.suggestion!,/demo::backup、demo::primary/);
 assert.doesNotMatch(diagnostic.suggestion!,/demo::reverse|demo::right/);
 assert.ok(error.message.includes(diagnostic.suggestion!));
 return true;
});
