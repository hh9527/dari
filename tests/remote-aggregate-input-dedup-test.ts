import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {check} from '@local/dari-core';
import {openModel} from '../packages/dari-model/src/telora-model.ts';

const wasm=process.argv[2]??fileURLToPath(new URL('../../lab-ontology/dist/ontology_ic.wasm',import.meta.url));
const bridge=await openModel(wasm,'Sqlite');
try {
 const source=`data result=query! {from(ic::NETWORK_DEVICE_KPI as a)
  |> group_by({owner:a.res_id})
  |> project({rate_avg:avg(a.cpu_usage),rate_peak:max(a.cpu_usage),samples:count()})
  |> order_by(desc($.rate_peak)) |> top(20)};answer tree! {Answer []};`;
 bridge.startProofs();
 const program=check(source,bridge.model);
 const entries=bridge.proofs().resolutions.filter(([key])=>JSON.parse(key)[0]==='compile_program');
 assert.equal(entries.length,1);
 const {intent}=JSON.parse(JSON.stringify(entries[0][1])).queries[0].result;
 assert.equal(intent.source.kind,'regroup');
 assert.equal(intent.source.inputs.length,1);
 assert.deepEqual(intent.steps.map((step:{kind:string})=>step.kind),['group_by','project','order_by','take']);
 const [input]=intent.source.inputs[0].steps;
 assert.equal(input.kind,'project');
 assert.equal(input.body.kind,'record');
 const fields:{name:string,value:{kind:string,member:string}}[]=input.body.fields;
 const cpu=fields.filter(f=>f.value.kind==='member'&&f.value.member==='cpu_usage');
 assert.equal(cpu.length,1,'same-member aggregate inputs materialize one column');
 assert(fields.some(f=>f.value.kind==='member'&&f.value.member==='res_id'));
 assert.equal(new Set(fields.map(f=>f.name)).size,fields.length);
 const projection=intent.steps[1].body;
 assert.equal(projection.kind,'record');
 const [avg,max]=projection.fields;
 for(const [field,op] of [[avg,'avg'],[max,'max']]){
  assert.deepEqual(field.value,{kind:'call',name:op,args:[{kind:'output',name:cpu[0].name}]});
 }
 const refs=program.references.filter(ref=>ref.symbol==='ic::NETWORK_DEVICE_KPI.cpu_usage');
 assert.deepEqual(refs.map(ref=>ref.at).sort((a,b)=>a-b),[
  source.indexOf('a.cpu_usage'),source.lastIndexOf('a.cpu_usage')
 ],'each aggregate argument retains its source reference');
 for(const ref of refs)assert.deepEqual(ref.type,bridge.model.datasets['ic::NETWORK_DEVICE_KPI'].members.cpu_usage.type);
}finally{bridge.close();}
