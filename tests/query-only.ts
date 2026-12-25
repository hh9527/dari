import assert from 'node:assert/strict';
import test from 'node:test';
import {check} from '../packages/dari-core/src/compiler.ts';
import {openModel} from '../packages/dari-model/src/telora-model.ts';
import {compileQuery,type ExternalData} from '../../lab-ontology/query/src/compiler.ts';

const artifact=process.argv[2];
if(!artifact)throw Error('Usage: node tests/query-only.ts <ontology_ic.wasm>');
const query=(predicate?:string)=>`query! {from(ic::NETWORK_DEVICE as d)
 ${predicate?`|> filter(${predicate})`:''}
 |> project({label:d.name}) |> order_by(asc($.label)) |> top(3)}`;
const unsupported:ExternalData={type:{kind:'array',inner:{kind:'scalar',name:'String'}},value:['Alpha']};

await test('Host and standalone queries use only the published query compiler',async t=>{
 const bridge=await openModel(artifact,'Sqlite');
 t.after(()=>bridge.close());
 for(const entry of ['host','standalone'] as const){
  for(const scenario of ['success','missing capability','unmigrated syntax','model rejection','unsupported parameter'] as const){
   await t.test(`${entry}: ${scenario}`,()=>{
    let legacyReads=0,surfaceCalls=0;
    let environment:unknown;
    // Do not install bridge.compileSurface here. The model itself must publish this capability.
    const model=new Proxy(bridge.model,{
     get(target,key,receiver){
      if(key==='check_type'){
       legacyReads++;
       throw Error('Unexpected access to check_type');
      }
      if(key==='compileSurface'){
       if(scenario==='missing capability')return undefined;
       const compile=target.compileSurface;
       if(!compile)return undefined;
       return new Proxy(compile,{apply(fn,self,args){
        surfaceCalls++;
        environment=args[1];
        return Reflect.apply(fn,self,args);
       }});
      }
      return Reflect.get(target,key,receiver);
     }
    });
    const parameter=scenario==='unsupported parameter';
    const src=query(parameter?'d.name == target':scenario==='unmigrated syntax'?'unknown_operator(d.name,"A")':
     scenario==='model rejection'?'z.name == "Alpha"':undefined);
    const compile=()=>{
     if(entry==='standalone')return compileQuery(src,0,model,parameter?new Map([['target',unsupported]]):new Map()).type;
     const prefix=parameter?'data target=["Alpha"]; ':'';
     return check(`${prefix}data rows=${src}; answer tree! {Answer [Table(data=rows)]};`,model).bindings.get('rows')!.type;
    };
    bridge.startProofs();
    const before=bridge.stats.requests;
    try{
     switch(scenario){
      case 'success':{
       assert.equal(compile().evidence?.maxRows,3);
       const proofs=bridge.proofs();
       const calls=proofs.resolutions.map(([key])=>JSON.parse(key));
       assert.deepEqual(calls.map(([method,input])=>[method,input.display?.component]),entry==='host'?
        [['compile_query',undefined],['validate_display','Table']]:[['compile_query',undefined]]);
       assert.equal(surfaceCalls,1);
       break;
      }
      case 'missing capability':
       assert.throws(compile,/requires compile_query v1/i);
       assert.equal(surfaceCalls,0);
       break;
      case 'unmigrated syntax':
       assert.throws(compile,/unsupported surface expression/i);
       assert.equal(surfaceCalls,1);
       break;
      case 'model rejection':
       assert.throws(compile,/unknown alias z/i);
       assert.equal(surfaceCalls,1);
       break;
      case 'unsupported parameter':
       assert.throws(compile,/input_type|unsupported (?:external|parameter)/i);
       assert.deepEqual(environment,[{name:'target',logical:'array',nullable:false}]);
       assert.equal(surfaceCalls,1);
       break;
     }
     assert.equal(bridge.stats.requests-before,surfaceCalls+Number(entry==='host'&&scenario==='success'),'unexpected model request or retry');
    }finally{
     bridge.resetProofs();
     assert.equal(legacyReads,0,'query compilation accessed check_type');
    }
   });
  }
 }
});
