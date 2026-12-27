import assert from 'node:assert/strict';
import {resolve} from '@local/dari-core';
import {createExecution,createIntegration} from '../packages/dari-model/src/dari-integration.ts';

// Compare an absent row with a present row whose only field is null. Both
// project to null, so checking the rendered scalar alone misses the bug.
const source=`
 data absent:Option(Schema({v:Option(Int)}))=None;
 data grouped:Option(Schema({v:Int}))=(None);
 data cell:Option(Int)=None;
 data rows=table([{v:cell}]);
 data present=rows |> into_opt();
 data a=map_opt(absent,$.v);
 data b=map_opt(present,$.v);
 data c=map_opt(grouped,$.v);
 answer tree! {Answer [
   if let Some(r)=absent ["unexpected"] else ["absent-row"],
   if let Some(r)=present ["present-row"] else ["unexpected"],
   UseValue(ref=a),UseValue(ref=b),UseValue(ref=c)
 ]};`;
for(const dialect of ['Sqlite','Uql'] as const){
  const options={model:process.argv[2],checkOnly:true,dialect};
  const compiler=await createIntegration(options);
  let artifact;
  try{
    // Outer annotations do not supply a type for a nested bare None.
    for(const [declaration,reason] of [
      ['data row:Option(Schema({v:Int}))=do {let n=None; n};',/cannot infer local binding n/],
      ['data row:Option(Schema({v:Int}))=do {let n=1; None};',/cannot infer the type of row/],
      ['data row:Option(Schema({v:Int}))=case_when(True,None,None);',/cannot infer the type of row/],
      ['data rows:Table(Schema({v:Option(Int)}))=table([{v:None}]);',/expected a record with scalar fields/],
    ] as const){
      assert.throws(()=>compiler.compile(declaration+' answer tree! {Answer []};'),reason);
    }
    artifact=structuredClone(compiler.compile(source));
  }finally{await compiler.close();}
  const execution=createExecution(options,artifact);
  try{
    const {program,executor}=execution;
    const {values,answer,queries}=await resolve(program,{},{model:executor,contextContractId:program.contextContractId});
    assert.equal(values.absent,null,dialect);
    assert.equal(values.grouped,null);
    assert.equal(values.cell,null);
    assert.equal(values.a,null);
    assert.equal(values.b,null);
    assert.equal(values.c,null);
    assert.match(answer,/absent-row[\s\S]*present-row/);
    assert.doesNotMatch(answer,/unexpected/);
    assert.equal(queries,0);
  }finally{await execution.close();}
}
