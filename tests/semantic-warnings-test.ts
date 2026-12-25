import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {check} from '@local/dari-core';
import {openModel,replayModel} from '../packages/dari-model/src/telora-model.ts';

const artifact=process.argv[2]??fileURLToPath(new URL('../../lab-ontology/dist/ontology_ic.wasm',import.meta.url));
const bridge=await openModel(artifact,'Sqlite');
const negative='nullable-negation-predicate';
const optional='optional-connect';
async function verify(dataset:string,steps:string,expected:[string,string][]){
 const source=`data label="站点📍"; data rows=query! {
  from(ic::${dataset} as d) |> ${steps} |> count()
 };answer tree! {Answer []};`;
 bridge.startProofs();
 const {warnings}=check(source,bridge.model);
 const proofs=bridge.proofs();
 const results=proofs.resolutions.filter(([key])=>JSON.parse(key)[0]==='compile_query');
 assert.equal(results.length,1);
 // Inspect the original wasm reply independently of the host's diagnostics.
 const wire=results[0][1] as {warnings:{code:string;at:number;end:number}[]};
 assert.deepEqual(wire.warnings.map(w=>[w.code,source.slice(w.at,w.end)]),expected,steps);
 assert.deepEqual(warnings.map(w=>[w.code,w.expression]),expected,steps);
 for(const w of warnings){
  assert.equal(w.stage,'model');
  assert.equal(w.severity,'warning');
  assert.equal(source.slice(w.at,w.end),w.expression);
  assert.match(w.suggestion!,/allow_none/);
  assert.match(w.suggestion!,/deny_none/);
 }
 if(expected.length){
  const replay=await replayModel(proofs);
  try{assert.deepEqual(check(source,replay.model).warnings,warnings);}finally{await replay.close();}
  // Even a model that omits warnings must not trigger host inference.
  const silent={...bridge.model,compileSurface(...args:Parameters<NonNullable<typeof bridge.model.compileSurface>>){
   const {warnings:omitted,...result}=bridge.model.compileSurface!(...args);
   assert.equal(omitted?.length,expected.length);
   return result;
  }};
  assert.deepEqual(check(source,silent).warnings,[]);
 }
 bridge.resetProofs();
}
try{
 for(const predicate of ['d.alias != "甲"','!(d.alias == "甲")','not_contains(d.alias,"甲")'])
  await verify('SITE',`filter(${predicate})`,[[negative,predicate]]);
 await verify('SITE','filter(d.alias != "甲" && d.alias != "乙")',[[negative,'d.alias != "甲"'],[negative,'d.alias != "乙"']]);
 await verify('SITE','project({tag:d.alias}) |> filter($.tag != "x")',[[negative,'$.tag != "x"']]);
 await verify('SITE','filter(!exists(d->parent_site as p, p.alias != "x"))',[[negative,'p.alias != "x"']]);
 for(const test of ['d.alias == "x"','!is_some(d.alias)','deny_none(d.alias != "x")','allow_none(d.alias != "x")','(d.alias != "x") |> unwrap_or(False)'])
  await verify('SITE',`filter(${test})`,[]);
 const device='NETWORK_DEVICE';
 await verify(device,'filter(d.manufacturer != ic::Manufacturer::Huawei)',[[negative,'d.manufacturer != ic::Manufacturer::Huawei']]);
 await verify(device,'filter(exists(d->site as s, s.alias != "x")) |> filter(exists(d->parent_device as s, s.name != "x"))',[[negative,'s.alias != "x"']]);
 for(const role of ['parent_device','child_devices','slots']){
  const step=`connect(d->${role} as p)`;
  await verify(device,step,[[optional,step]]);
 }
 await verify(device,'connect(deny_none(d->parent_device) as p) |> filter(p.name != "x")',[]);
 await verify(device,'connect(allow_none(d->parent_device) as p) |> filter(p.name != "x")',[[negative,'p.name != "x"']]);
 await verify(device,'connect(allow_none(d->parent_device) as p) |> connect(p->slots as s)',[[optional,'connect(p->slots as s)']]);
 await verify('SITE','filter(d.alias != "x") |> connect(d->parent_site as p)',[[negative,'d.alias != "x"'],[optional,'connect(d->parent_site as p)']]);
}finally{await bridge.close();}
