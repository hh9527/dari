import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {cpSync,existsSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
const repo=fileURLToPath(new URL('../../../../',import.meta.url));
const root=mkdtempSync(join(tmpdir(),'dari-pinned-runtime-'));
try{
 const plugin=join(root,'plugin');
 cpSync(process.argv[3] ?? join(repo,'dist/dsh-plugin-dari/lib'),join(plugin,'lib'),{recursive:true});
 assert(existsSync(join(plugin,'lib/index.mjs')));
 assert(existsSync(join(plugin,'lib/model-worker.mjs')));
 const model=process.argv[2] ?? join(repo,'../../dist/dari_ic.wasm');
 const database=join(root,'test.sqlite');new DatabaseSync(database).close();
 const source='data rows=table([{name:"A",n:1},{name:"B",n:2}]);answer tree! {Answer [BarChart(data=rows,spec={category:$.name,value:$.n})]};';
 const service=join(plugin,'lib/index.mjs');
 const child=spawn(process.execPath,[service,'--options',JSON.stringify({model,dialect:'Sqlite'}),'--database',database],{cwd:root,env:{...process.env,DARI_SERVICE:'1'}});
 let output='',errors='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>errors+=b);
 const timer=setTimeout(()=>child.kill('SIGKILL'),30000);
 try{
  child.stdin.end([JSON.stringify({id:1,method:'check',source}),JSON.stringify({id:2,method:'resolve',source,contextContractId:'dari-context/v2'})].join('\n')+'\n');
  const code=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});
  assert.equal(code,0,errors);assert.ok(output.trim(),errors);const results=output.trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(results.length,2,output);for(const result of results)assert(!result.error,result.error);
  assert.match(results[1].result.answer,/chart_1.svg/);assert.match(results[1].result.dataDocument,/B,2/);
 }finally{clearTimeout(timer);child.kill();}
 console.log('Self-hosted DARI service: plugin bundle in service mode, literal table, charts and data receipt passed');
}finally{rmSync(root,{recursive:true,force:true});}
