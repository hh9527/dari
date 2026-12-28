import {parentPort,workerData} from 'node:worker_threads';
import {readFileSync} from 'node:fs';
import {encodeLocatedInput} from './located-input.mjs';
import {TeloraWasm} from './telora-wasm.mjs';
import {TeloraWasmGc} from './telora-wasm-gc.mjs';
const state=workerData.buffer?new Int32Array(workerData.buffer,0,2):null,bytes=workerData.buffer?new Uint8Array(workerData.buffer,8):null;
// Source workers read the generated model package. Published workers are self-contained.
const hostUrl = new URL(import.meta.url.endsWith('/dari-model/src/model-worker.mjs')
  ? '../dist/telora-host.wasm' : './telora-host.wasm', import.meta.url);
let runtime,startupError;
function finish(response,id){
 if(!state||!bytes){parentPort.postMessage({id,response});return;}
 let data=new TextEncoder().encode(JSON.stringify(response));
 if(data.length>bytes.length)data=new TextEncoder().encode(JSON.stringify({error:'Model ABI response exceeds shared buffer'}));
 bytes.set(data);Atomics.store(state,1,data.length);Atomics.store(state,0,1);Atomics.notify(state,0);
}
try{
 runtime=workerData.wasmGc
  ?new TeloraWasmGc(readFileSync(workerData.artifact),readFileSync(hostUrl))
  :new TeloraWasm(readFileSync(workerData.artifact));
}catch(error){startupError=error;}
parentPort.postMessage(startupError?{ready:false,error:startupError instanceof Error?startupError.message:String(startupError)}:{ready:true});
parentPort.on('message',message=>{
 if(message.close){parentPort.close();return;}
 try{
  if(startupError)throw startupError;
  const response=workerData.wasmGc
   ?runtime.request(message.method,message.input,message.origins??[])
   :runtime.request(encodeLocatedInput({method:message.method,input:message.input},(message.origins??[]).map(o=>({...o,path:['input',...o.path]}))));
  finish(response.error?{error:response.diagnostics??response}:{value:response.ok},message.id);
 }catch(error){finish({error:error.diagnostics??error.message??String(error)},message.id);}
});
