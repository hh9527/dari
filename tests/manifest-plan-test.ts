import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {resolve} from '@local/dari-core';
import {createExecution,createIntegration} from '../packages/dari-model/src/dari-integration.ts';

const model=process.argv[2];
const query=`data rows = query! {from(ic::NETWORK_DEVICE as d) |> filter(d.name == "test") |> count()};`;
const unused=`${query} answer tree! { Answer [] };`;
const active=`${query} answer tree! { Answer [UseValue(ref=rows)] };`;
const report=`report rep=tree! { Report(title="摘要验证") ["正文"] };
answer tree! { Answer [UseReport(ref=rep)] };`;
const expectedDigest=createHash('sha256').update(report).digest('hex');
const input=`type Params = Schema({show:Bool});
data params:Params = input();
answer tree! { Answer [if params.show ["visible"] else []] };`;
for(const dialect of ['Sqlite','Uql'] as const){
 const compiler=await createIntegration({model,dialect,checkOnly:true});
 const {artifact,summary}=compiler.compileWithSummary(unused);
 assert.ok(summary.declarations.has('rows'));
 assert.deepEqual([...artifact.bindings.keys()],['answer']);
 assert.deepEqual(Object.keys(artifact.manifest.plans),[]);
 const compiled=structuredClone(compiler.compile(active));
 const withInput=compiler.compile(input);
 const archived=structuredClone(compiler.compile(report));
 assert.equal(archived.sourceDigest,expectedDigest);
 const direct=compiler.checkProgram(report);
 assert.equal(direct.sourceDigest,expectedDigest);
 const preview=compiler.previewProgram(active);
 assert.equal(preview.queries[0].plan.checked,Reflect.get(preview.program.execution.manifest.plans.rows,'plan'));
 await compiler.close();
 assert.equal(compiled.bindings.get('rows')?.planId,'rows');
 assert.ok([...compiled.bindings.values()].every(b=>!Object.hasOwn(b,'modelPlan')));
 const options={model,dialect,checkOnly:true};
 for(const source of [undefined,input]){
  const execution=createExecution(options,withInput,source);
  try{
   const {program}=execution;
   await assert.rejects(resolve(program,{}, {contextContractId:program.contextContractId,model:execution.executor}),error=>{
    assert.ok(error instanceof Error);
    assert.match(error.message,/\[params\]: Missing input params/);
    if(source===undefined)assert.doesNotMatch(error.message,/\bL\d+:\d+/);
    else assert.match(error.message,/L2:\d+ \[params\]/);
    return true;
   });
  }finally{await execution.close();}
 }
 assert.throws(()=>createExecution(options,archived,report+'\n'),/source/);
 for(const source of [undefined,report]){
  const execution=createExecution(options,archived,source);
  try{
   const {program}=execution;
   const result=await resolve(program,{}, {contextContractId:program.contextContractId,model:execution.executor});
   const html=result.artifacts['rep.html'];
   const context=html.match(/id="dari-context">([^<]+)<\/script>/);
   assert.ok(context);
   assert.equal(JSON.parse(context[1]).context.sourceHash,expectedDigest);
   assert.equal(program.sourceDigest,expectedDigest);
   assert.equal(program.source,source??'');
   if(source===undefined)assert.ok(!html.includes('report rep='));
  }finally{await execution.close();}
 }
 assert.throws(()=>createExecution(options,compiled,''),/source/);
 const corrupt=structuredClone(compiled);
 corrupt.manifest.plans.rows.plan.sql='SELECT 999';
 assert.throws(()=>createExecution(options,corrupt),/integrity/);
 const host=createExecution(options,compiled);
 try{
  const {program}=host;
  assert.equal(program.source,'');
  const physical=Reflect.get(program.execution.manifest.plans.rows,'plan');
  assert.ok(Object.isFrozen(physical));
  await assert.rejects(resolve(program,{}, {contextContractId:program.contextContractId,model:{...host.executor,async execute(){
   return {rows:[{count:null}],columns:physical.columns,max_rows:physical.max_rows};
  }}}),error=>{
   assert.ok(error instanceof Error);
   assert.match(error.message,/\[rows\]: 预期数据类型失配/);
   assert.match(error.message,/远端结果第 1 行，列 "count"/);
   assert.doesNotMatch(error.message,/\bL\d+:\d+/);
   return true;
  });
  let calls=0;
  await resolve(program,{}, {contextContractId:program.contextContractId,model:{...host.executor,async execute(statement){
   calls++;
   assert.ok(statement&&typeof statement==='object'&&'checked' in statement);
   assert.equal(statement.checked,physical);
   const prepared=host.prepare(statement,[]);
   assert.ok(prepared.bindings.includes('test'));
   return {rows:[{count:1}],columns:physical.columns,max_rows:physical.max_rows};
  }}});
  assert.equal(calls,1);
 }finally{await host.close();}
}
