import assert from 'node:assert/strict';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mock} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {createExecution,createIntegration} from '../packages/dari-model/src/dari-integration.ts';

const original=process.argv[2];
assert.ok(original,'Pass the composition WASM as the first argument');
const dir=fs.mkdtempSync(join(tmpdir(),'dari-model-identity-'));
const model=join(dir,'model.wasm');
const source='answer tree! {Answer []};';
const options={model,checkOnly:true,dialect:'Sqlite' as const};
const timestamp=new Date('2025-01-01T00:00:00Z');
function changeByte(path:string){
  const fd=fs.openSync(path,'r+');
  try{
    const byte=Buffer.alloc(1);
    assert.equal(fs.readSync(fd,byte,0,1,0),1);
    byte[0]^=1;
    assert.equal(fs.writeSync(fd,byte,0,1,0),1);
  }finally{fs.closeSync(fd);}
  fs.utimesSync(path,timestamp,timestamp);
}

try{
  fs.copyFileSync(original,model);
  fs.utimesSync(model,timestamp,timestamp);
  const replacement=join(dir,'replacement');
  fs.copyFileSync(model,replacement);
  changeByte(replacement);
  const files=Array.from({length:17},(_,i)=>join(dir,`version-${i}`));
  for(const file of files)fs.writeFileSync(file,file);
  const ready=Date.now()+1100;
  const compiler=await createIntegration(options);
  const id=compiler.checker.implementationId;
  const artifact=await (async()=>{
    try{
      const stats=compiler.bridge.stats;
      const requests=stats.requests;
      const artifact=compiler.compile(source);
      for(let i=1;i<256;i++)compiler.checkSummary(source);
      const previous=stats.checkMs.slice();
      assert.equal(previous.length,256);
      compiler.checkSummary(source);
      assert.equal(stats.requests,requests+257);
      assert.equal(stats.checkMs.length,256);
      assert.deepEqual(stats.checkMs.slice(0,-1),previous.slice(1));
      return structuredClone(artifact);
    }finally{await compiler.close();}
  })();
  const uql=await createIntegration({...options,dialect:'Uql'});
  const other=await (async()=>{
    try{return uql.compile(source);}finally{await uql.close();}
  })();
  assert.notEqual(id,other.modelImplementationId);
  await delay(Math.max(0,ready-Date.now()));

  // Observe actual reads without exposing a production cache reset or counter.
  const read=fs.readFileSync;
  let reads=0;
  let duringRead:(()=>void)|undefined;
  mock.method(fs,'readFileSync',(...args:Parameters<typeof read>)=>{
    const bytes=read(...args);
    if(typeof args[0]==='number'){
      reads++;
      duringRead?.();
    }
    return bytes;
  });
  syncBuiltinESMExports();
  const load=()=>createExecution(options,artifact,source);
  await load().close();
  await load().close();
  assert.equal(reads,1);
  await createExecution({...options,dialect:'Uql'},other,source).close();
  assert.equal(reads,2);
  assert.throws(()=>createExecution(options,artifact,source,other.modelImplementationId),/identity mismatch/);
  assert.throws(()=>createExecution({checkOnly:true},artifact,source),/requires a model identity/);
  await createExecution({checkOnly:true},artifact,source,id).close();
  assert.throws(()=>createExecution(options,{...artifact,modelImplementationId:'forged'},source),/execution contracts/);

  // All versions occupy distinct inodes. Refresh the oldest before overflowing.
  const reject=(file:string)=>assert.throws(()=>createExecution({...options,model:file},artifact,source),/execution contracts/);
  for(const file of files.slice(0,16))reject(file);
  const filled=reads;
  reject(files[0]);
  reject(files[16]);
  reject(files[0]);
  assert.equal(reads,filled+1);
  reject(files[1]);
  assert.equal(reads,filled+2);

  await load().close();
  const before=fs.statSync(model,{bigint:true});
  changeByte(model);
  const after=fs.statSync(model,{bigint:true});
  assert.equal(after.ino,before.ino);
  assert.equal(after.size,before.size);
  assert.equal(after.mtimeNs,before.mtimeNs);
  assert.throws(load,/execution contracts/);
  assert.throws(()=>createExecution(options,artifact,source,artifact.modelImplementationId),/identity mismatch/);
  changeByte(model);
  await load().close();
  await delay(1100);
  await load().close();
  fs.renameSync(replacement,model);
  assert.equal(fs.statSync(model,{bigint:true}).mtimeNs,before.mtimeNs);
  assert.throws(load,/execution contracts/);
  fs.unlinkSync(model);
  assert.throws(load,/ENOENT/);

  // A change during the descriptor read cannot seed a later cache hit.
  fs.copyFileSync(original,model);
  duringRead=()=>fs.appendFileSync(model,'!');
  assert.throws(load,/changed while reading/);
  duringRead=undefined;
  assert.throws(load,/execution contracts/);
}finally{
  mock.restoreAll();
  syncBuiltinESMExports();
  fs.rmSync(dir,{recursive:true,force:true});
}
