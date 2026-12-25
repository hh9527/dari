import assert from 'node:assert/strict';
import {parse} from '../packages/dari-core/src/syntax.ts';
import {openModel,replayModel} from '../packages/dari-model/src/telora-model.ts';
import {programInput} from '../../lab-ontology/query/src/surface.ts';
import {SourceOffsets} from '../../lab-ontology/query/src/source.ts';

const artifact=process.argv[2]??new URL('../../lab-ontology/dist/ontology_ic.wasm',import.meta.url).pathname;
const bridge=await openModel(artifact);
const source=`# 设备📡
data devices=query! {from(ic::NETWORK_DEVICE as d) |> filter(d.name==target) |> project({label:d.name})};
data rows=query! {from(devices as r) |> order_by(asc($.label)) |> top(3)};
data n=query! {from(devices as r) |> count()};
data independent=query! {from(ic::SITE as s) |> count()};`;
function compile(host:typeof bridge,src:string,rows=3){
 const bindings=new Map([['target',{type:{kind:'scalar' as const,name:'String'}}]]);
 const displays=[{name:'rows',display:{component:'Table',kind:'data',rows,columns:14}}];
 const {program,origins}=programInput(parse(src),bindings,new SourceOffsets(src),['rows','n','independent'],displays);
 return host.compileProgram(program,origins);
}
try{
 bridge.startProofs();
 const before=bridge.stats.requests;
 const ok=compile(bridge,source);
 assert.equal(bridge.stats.requests-before,1);
 assert.equal(ok.accepted,true);
 assert.equal(ok.queries[0].result,undefined);
 assert.equal(ok.displays[0].result,ok.queries[1].result);
 for(const item of ok.queries.slice(1,3)){
  assert.deepEqual(item.result!.dependencies,['target']);
  assert.deepEqual(bridge.bind(item.result!.plan,['A']).bindings,['A']);
 }
 const proofs=JSON.parse(JSON.stringify(bridge.proofs()));
 assert.equal(proofs.resolutions.length,1);
 const replay=await replayModel(proofs);
 assert.deepEqual(compile(replay,source),ok);
 assert.throws(()=>compile(replay,source,2),/Missing model resolution/);
 proofs.resolutions[0][1].displays[0].result=proofs.resolutions[0][1].queries[2].result.type.receipt;
 const altered=await replayModel(proofs);
 assert.throws(()=>compile(altered,source),/Inconsistent program display proof/);
 bridge.resetProofs();
 // A new external used only by another root cannot shift this plan's literals.
 const literal=source.replace('d.name==target','d.name=="A"');
 const first=compile(bridge,literal);
 const extra=compile(bridge,literal+`
data other=query! {from(ic::NETWORK_DEVICE as d) |> filter(d.name==target) |> count()};`);
 assert.equal(extra.accepted,true);
 assert.deepEqual(first.queries[1].result,extra.queries[1].result);
 assert.deepEqual(bridge.bind(extra.queries[1].result!.plan,[]).bindings,['A']);
 const counted=compile(bridge,source+`
data next=query! {from(ic::SERVER_FAN as d) |> filter(deny_none(d.slot_number == n)) |> count()};`);
 assert.equal(counted.accepted,true,JSON.stringify(counted.queries.at(-1)?.diagnostics));
 assert.deepEqual(counted.queries.at(-1)!.result!.dependencies,['n']);
 const overflow=compile(bridge,source,2);
 assert.equal(overflow.accepted,false);
 assert.match(overflow.displays[0].diagnostics[0].message,/presentation-bound/);
 assert.ok(overflow.queries[1].result);
 const bad=source.replace('d.name==target','z.name==target')+'\ndata broken=query! {from(ic::MISSING as s) |> count()};';
 const start=bridge.stats.requests;
 const rejected=compile(bridge,bad);
 assert.equal(bridge.stats.requests-start,1);
 assert.equal(rejected.accepted,false);
 assert.deepEqual(rejected.queries.map(q=>q.diagnostics.length),[1,0,0,0,1]);
 assert.deepEqual(rejected.queries.map(q=>q.blocked),[[],['devices'],['devices'],[],[]]);
 assert.deepEqual(rejected.displays[0].blocked,['rows']);
 assert.ok(rejected.queries[3].result);
 const diag=rejected.queries[0].diagnostics[0];
 assert.match(diag.message,/unknown alias z/);
 const loc=diag.locs?.find(l=>l.source==='<input>');
 assert.equal(loc?.start.offset,Buffer.byteLength(bad.slice(0,bad.indexOf('z.name'))));
 assert.match(rejected.queries[4].diagnostics[0].message,/unknown dataset/);
 assert.equal(compile(bridge,source).accepted,true);
 console.log('Single-request program, shared inputs, display bounds, UTF-8 diagnostics, isolation and replay passed');
}finally{await bridge.close();}
