import assert from 'node:assert/strict';
import {check} from '../packages/dari-core/src/compiler.ts';
import {DiagnosticFailure} from '../packages/dari-core/src/diagnostics.ts';
import type {DatasetSymbol,ModelCheckPort,RelationSymbol} from '../packages/dari-core/src/model.ts';

function dataset(id:string,symbol:string):DatasetSymbol {
 return {kind:'dataset',id,symbol,members:{}};
}
function relation(symbol:string,from:string,to:string,fromRole:string,toRole:string):RelationSymbol {
 return {kind:'relation',id:symbol,symbol,from,to,fromCardinality:'One',toCardinality:'Many0',fromRole,toRole};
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
  'demo::left':relation('demo::left','hub','left','lefts','hub'),
  'demo::right':relation('demo::right','hub','right','rights','hub'),
 },
 check_type(){throw new Error('The invalid connection should fail before model checking');},
};
const legacySource=`data rows = query_remote! {
 from(demo::Hub as hub) |> connect(hub->lefts as left) |> connect(demo::right)
};`;
assert.throws(()=>check(legacySource,model),error=>{
 assert.ok(error instanceof DiagnosticFailure);
 const diagnostic=error.diagnostics.find(entry=>entry.code==='removed-relation-connect');
 assert.ok(diagnostic);
 return true;
});

const wrongRoleSource=`data rows = query_remote! {
 from(demo::Hub as hub) |> connect(hub->lefts as left) |> connect(left->rights as right)
};`;
assert.throws(()=>check(wrongRoleSource,model),error=>{
 assert.ok(error instanceof DiagnosticFailure);
 const diagnostic=error.diagnostics.find(entry=>entry.code==='unknown-nav-role');
 assert.ok(diagnostic);
 assert.equal(diagnostic.at,wrongRoleSource.indexOf('rights'));
 return true;
});

const explicitSource=`data right = query_remote! {
 from(demo::Left)
};
data rows = query_remote! {
 from(demo::Hub as hub)
  |> connect(hub->rights, right as r)
  |> project({name: r.name}) |> top(1)
};
answer tree! { Answer [] };`;
const explicitModel:ModelCheckPort={
 ...model,
 relations:{
  ...model.relations,
  'demo::reverse':relation('demo::reverse','right','left','left','right'),
  'demo::backup':relation('demo::backup','hub','left','backup_lefts','backup_hub'),
 },
};

assert.throws(()=>check(explicitSource,explicitModel),error=>{
 assert.ok(error instanceof DiagnosticFailure);
 const diagnostic=error.diagnostics.find(entry=>entry.code==='relation-endpoint-mismatch');
 assert.ok(diagnostic,error.message);
 assert.ok(error.message.includes('demo::Right'));
 return true;
});
