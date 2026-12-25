import assert from 'node:assert/strict';
import {check} from '../packages/dari-core/src/compiler.ts';
import {openModel} from '../packages/dari-model/src/telora-model.ts';

export const artifact=process.argv[2]??new URL('../../lab-ontology/dist/ontology_ic.wasm',import.meta.url).pathname;

// Keep the model's checked wire tree intact, including private scan and join columns.
export async function surfaceTestModel(){
 const bridge=await openModel(artifact,'Sqlite');
 const captured:any[]=[];
 function compile(source:string){
  captured.length=0;
  bridge.startProofs();
  try{
   const program=check(source,bridge.model);
   for(const [key,result] of bridge.proofs().resolutions){
    const method=JSON.parse(key)[0];
    assert.equal(method,'compile_program');
    for(const {result:query} of (result as any).queries)if(query){
     assert.ok(query.intent);
     captured.push(query.intent);
    }
   }
   assert.ok(captured.length>0);
   return program;
  }finally{bridge.resetProofs();}
 }
 return {model:bridge.model,captured,compile,close:()=>bridge.close()};
}
