// Run explicitly: node tests/model-located-integration.ts /path/to/ic-dari.wasm
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {analyze,check,canonicalIntent,ModelCheckFailure,SourceOffsets,MODEL_ABI_VERSION} from '@local/dari-core';
import {openModel} from '../../../../tests/legacy-model.ts';
import {TeloraWasmGc} from '../../../dari-model/src/telora-wasm-gc.mjs';
const artifact=process.argv[2];assert(artifact,'pass an IC DARI model artifact');
const host=await openModel(artifact);
try{
 assert.equal(host.contract.abi_version,MODEL_ABI_VERSION);assert.equal(host.contract.datasets.length,49);
 const source=(expr:string,comment='// 中文😀\r\n')=>comment+'data rows=query! {\r\n from(ic::NETWORK_DEVICE_KPI as device)\r\n |> project({cpu:'+expr+'})\r\n |> order_by(desc($.cpu)) |> top(2)\r\n};answer tree! {Answer []};';
 const bad=source('device.cpu_usage * 2'),issues=analyze(bad,host.model).diagnostics;
 assert.equal(issues.length,1);assert.equal(issues[0].at,bad.indexOf('device.cpu_usage * 2'));assert.equal(issues[0].end,issues[0].at+'device.cpu_usage * 2'.length);
 assert(issues[0].related?.some(l=>l.source==='ontology/surface_query'));assert(issues[0].related?.some(l=>l.source==='<input>'));assert(issues[0].suggestion);
 const good=source('device.cpu_usage');const program=check(good,host.model);assert(program.bindings.has('rows'));
 host.startProofs();
 check(good,host.model);
 const proof=host.proofs().resolutions.find(([key])=>JSON.parse(key)[0]==='compile_program');
 assert.ok(proof);
 const {intent,plan}= (proof[1] as any).queries[0].result as {intent:any,plan:{receipt:{inputDigest:string}}};
 const recorded={wire:intent,json:canonicalIntent(intent),digest:plan.receipt.inputDigest};
 host.resetProofs();
 assert.equal(host.checkWire(recorded.json).receipt.inputDigest,recorded.digest);
 assert.equal(host.checkWire(JSON.stringify(recorded.wire,null,2)).receipt.inputDigest,recorded.digest);
 const original=recorded.wire.steps.find((s:any)=>s.kind==='project').body.fields[0].value;
 const wire=structuredClone(recorded.wire),index=wire.steps.findIndex((s:any)=>s.kind==='project');wire.steps[index].body.fields[0].value.member='not_published';
 assert.throws(()=>host.checkWire(canonicalIntent(wire)),(e:unknown)=>e instanceof ModelCheckFailure&&e.diagnostics.some(d=>/unknown published model member/.test(d.message)));
 const time='// 😀\r\ndata q=query! {from(ic::NETWORK_DEVICE_KPI as a) |> filter(a.ts >= "2026-11-01T00:00:00Z") |> project({total:a.cpu_usage}) |> order_by(desc($.total)) |> top(1)};answer tree! {Answer []};';
 const d=analyze(time,host.model).diagnostics[0];assert.equal(d.at,time.indexOf('"2026-'));assert.equal(d.end,d.at+'"2026-11-01T00:00:00Z"'.length);assert.match(d.message,/Cannot compare Instant and String/);
 check(good,host.model);assert.equal(original.member,'cpu_usage');
 // Exercise the actual Guest import/codec path, independent key/value spans and recovery.
 const runtime=new TeloraWasmGc(readFileSync(artifact),readFileSync(new URL('../../../dari-model/dist/telora-host.wasm',import.meta.url))),input={method:'transform',input:{intent:recorded.wire,dialect:'Sqlite'}};
 const malformed=structuredClone(input);malformed.input.intent.steps[index].body.fields[0].value.member=42;
 const path=['input','intent','steps',index,'body','fields',0,'value','member'];
 const offsets=new SourceOffsets(good),span=offsets.toBytes(good.indexOf('device.cpu_usage'),good.indexOf('device.cpu_usage')+'device.cpu_usage'.length)!;
 const reply=runtime.request('ontology/model',malformed,[{path,span},{path,span:{start:0,end:1},key:true}]);assert(reply.error);assert(reply.diagnostics.some((d:any)=>d.locs?.some((l:any)=>l.source==='<input>'&&l.start.offset===span.start&&l.end.offset===span.end)));
 assert(runtime.request('ontology/model','bad').error);assert.equal(runtime.request('ontology/model',input).error,false);
 assert.equal(runtime.request('ontology/model',{method:'check_type',input:{op:'Unknown'}}).error,true);
 console.log('Native Wasm model: source ranges, proof digests, model codec errors, malformed requests and recovery passed');
}finally{await host.close();}
