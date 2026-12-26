import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {cpSync,existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
const repo=fileURLToPath(new URL('../../../../',import.meta.url));
const root=mkdtempSync(join(tmpdir(),'dari-pinned-runtime-'));
try{
 const plugin=join(root,'plugin');
 cpSync(join(repo,'dist/dsh-plugin-dari/lib'),join(plugin,'lib'),{recursive:true});
 assert(existsSync(join(plugin,'lib/index.mjs')));
 assert(existsSync(join(plugin,'lib/model-worker.mjs')));
 const integration=join(root,'integration.mjs');
 // 自定义集成显式提供检查器。插件不再内置离线 TS 编译器。
 writeFileSync(integration,`
  import {dariHost} from ${JSON.stringify(pathToFileURL(join(repo,'packages/dari-model/src/index.ts')).href)};
  import {check} from ${JSON.stringify(pathToFileURL(join(repo,'packages/dari-core/src/compiler.ts')).href)};
  export function createIntegration(){
   const options={host:dariHost};
   return {checkProgram:source=>check(source,undefined,options),options};
  }`);
 const database=join(root,'test.sqlite');new DatabaseSync(database).close();
 const source='data rows=table([{name:"A",n:1},{name:"B",n:2}]);answer tree! {Answer [BarChart(data=rows,spec={category:$.name,value:$.n})]};';
 const service=join(plugin,'lib/index.mjs');
 const child=spawn(process.execPath,[service,'--integration',integration,'--database',database],{cwd:root,env:{...process.env,DARI_SERVICE:'1'}});
 let output='',errors='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>errors+=b);
 const timer=setTimeout(()=>child.kill('SIGKILL'),30000);
 try{
  child.stdin.end([JSON.stringify({id:1,method:'check',source}),JSON.stringify({id:2,method:'resolve',source})].join('\n')+'\n');
  const code=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});
  assert.equal(code,0,errors);const results=output.trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(results.length,2,output);for(const result of results)assert(!result.error,result.error);
  assert.match(results[1].result.answer,/chart_1.svg/);assert.match(results[1].result.dataDocument,/B,2/);
 }finally{clearTimeout(timer);child.kill();}
 console.log('Self-hosted DARI service: plugin bundle in service mode, literal table, charts and data receipt passed');
}finally{rmSync(root,{recursive:true,force:true});}
