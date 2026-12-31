import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
const root=mkdtempSync(join(tmpdir(),'dari-distribution-')),runtime=join(root,'runtime');
const repository=fileURLToPath(new URL('..',import.meta.url));
function run(args:string[],input?:string){const result=spawnSync(process.execPath,args,{cwd:root,input,encoding:'utf8',timeout:30000});assert.ifError(result.error);assert.equal(result.status,0,result.stderr);return result.stdout;}
try{
 run([join(repository,'scripts/package-runtime.mjs'),runtime]);
 const cli=join(runtime,'lib/dari.mjs');
 const file=join(root,'sample.dari'),dbfile=join(root,'sample.sqlite');
 const model=resolve(process.argv[2]??fileURLToPath(new URL('../../../dist/dari_ic.wasm',import.meta.url)));
 const options=['--options',JSON.stringify({model})];
 writeFileSync(file,`// Dataset and member references come from the host model.
type Params = Schema({floor: Percent});
data request: Params = input();

data highest = query! {
    from(ic::NETWORK_DEVICE_KPI as a)
      |> filter(deny_none(a.cpu_usage > request.floor))
      |> project({device: a.res_id, cpu: a.cpu_usage})
      |> order_by(desc($.cpu),asc($.device))
      |> top(1) |> into_opt()
};

data highest_cpu = map_opt(highest, $.cpu);

answer tree! { Answer [
    p ["最高 CPU：", UseValue(ref = highest_cpu)]
] };
`);
 const db=new DatabaseSync(dbfile);
 db.exec("CREATE TABLE NetworkDeviceKPI(resId TEXT,cpuUsage REAL);INSERT INTO NetworkDeviceKPI VALUES('a',20),('b',50)");db.close();
 assert.match(run([cli,'check',file,...options]),/highest: Option/);
 const integration=join(root,'integration.mjs');
 writeFileSync(integration,`export function createIntegration({checkOnly}) {
   if (!checkOnly) throw Error('Expected static analysis');
   return {checkSummary(){return {declarations:new Map([['custom',{type:{kind:'scalar',name:'Int'}}]]),warnings:[]}},
           checkProgram(){throw Error('Unexpected execution loader')}};
 }`);
 assert.equal(run([cli,'check',file,'--integration',integration]),'custom: Int\n');
 const runWithFloor=(floor:number)=>run([cli,'run',file,...options,'--database',dbfile,'--inputs',JSON.stringify({request:{floor}})]);
 assert.match(runWithFloor(5),/50/);
 assert.doesNotMatch(runWithFloor(55),/50/);
 const requests=[{id:1,method:'check',source:'answer tree! {Answer []};'},{id:2,method:'resolve',contextContractId:'dari-context/v2',source:'data x=1;answer tree! {Answer [UseValue(ref=x)]};'}].map(v=>JSON.stringify(v)).join('\n')+'\n';
 const replies=run([cli,'serve',...options,'--database',dbfile],requests).trim().split('\n').map(v=>JSON.parse(v));assert(!replies[0].error);assert.equal(replies[1].result.answer,'*1*');
 const local='data input=table([{n:1}]);data output=query_local! {from(input).as!(r) |> project({n:r.n})};answer tree! {Answer []};';
 const rejected=run([cli,'serve',...options], ['check','resolve'].map((method,id)=>JSON.stringify({id,method,source:local})).join('\n')+'\n');
 const errors=rejected.trim().split('\n').map(line=>JSON.parse(line));
 assert.deepEqual(errors.map(reply=>reply.id),[0,1]);
 // The model parser rejects the block immediately after query_local!.
 for(const reply of errors)assert.ok(reply.error.includes(`L1:${local.indexOf('{',local.indexOf('query_local!'))+1}: expected ';', found '{'`),reply.error);
 const frame=(v:any)=>{const b=JSON.stringify(v);return 'Content-Length: '+Buffer.byteLength(b)+'\r\n\r\n'+b;};
 const messages=[{jsonrpc:'2.0',id:1,method:'initialize',params:{}},{jsonrpc:'2.0',id:2,method:'shutdown'},{jsonrpc:'2.0',method:'exit'}].map(frame).join('');
 assert.match(run([cli,'lsp'],messages),/completionProvider/);
 console.log('Packaged distribution: CLI, remote two-stage linkage, JSONL and LSP run outside the source workspace without installed dependencies');
}finally{rmSync(root,{recursive:true,force:true});}
