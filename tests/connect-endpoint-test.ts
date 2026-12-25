import assert from 'node:assert/strict';
import {check} from '../packages/dari-core/src/compiler.ts';
import {DiagnosticFailure} from '../packages/dari-core/src/diagnostics.ts';
import {surfaceTestModel} from './surface-test-model.ts';

const {model,close}=await surfaceTestModel();
try {
const legacySource=`data rows = query! {
 from(ic::NETWORK_DEVICE as hub) |> connect(hub->slots as left) |> connect(ic::relations::PORT_BELONGS_TO_NETWORK_DEVICE)
};`;
assert.throws(()=>check(legacySource,model),error=>{
 assert.ok(error instanceof DiagnosticFailure);
 const diagnostic=error.diagnostics.find(entry=>entry.code==='removed-relation-connect');
 assert.ok(diagnostic);
 return true;
});

const wrongRoleSource=`data rows = query! {
 from(ic::NETWORK_DEVICE as hub) |> connect(hub->slots as left) |> connect(left->ports as right)
};`;
assert.throws(()=>check(wrongRoleSource,model),error=>{
 assert.ok(error instanceof DiagnosticFailure);
 const diagnostic=error.diagnostics.find(entry=>entry.code==='unknown-nav-role');
 assert.ok(diagnostic);
 assert.equal(diagnostic.at,wrongRoleSource.indexOf('ports'));
 return true;
});

const explicitSource=`data right = query! {
 from(ic::NETWORK_SLOT)
};
data rows = query! {
 from(ic::NETWORK_DEVICE as hub)
  |> connect(hub->ports, right as r)
  |> project({name: r.name}) |> top(1)
};
answer tree! { Answer [] };`;
assert.throws(()=>check(explicitSource,model),error=>{
 assert.ok(error instanceof DiagnosticFailure);
 const diagnostic=error.diagnostics.find(entry=>entry.code==='relation-endpoint-mismatch');
 assert.ok(diagnostic,error.message);
 assert.ok(error.message.includes('ic::NETWORK_PORT'));
 return true;
});
} finally {await close();}
