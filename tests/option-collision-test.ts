import assert from 'node:assert/strict';
import {storage,type Type} from '@local/dari-core';
import {makeCodec} from '../packages/dari-model/src/codec-descriptors.ts';
import {compile,resolve,closeTestModel,testExecutor} from './support.ts';

// Keep the real optional column, row proof and generated component. Give the
// decoder a closed enum whose two domain names collide with the row ABI.
const codec=makeCodec({kind:'enum',storage:'Int',order:['None','Some'],tags:[],variant_labels:[],
 cases:[{name:'None',wire:10},{name:'Some',wire:20}]},{});
const status:Type={kind:'option',inner:{kind:'nominal',name:'Status',inner:{kind:'scalar',name:'Int'},codec}};
try{
 const records=compile(`type Params=Schema({item:Option(Schema({tag:String,value:Int}))});
  data params:Params=input();
  data text=map_opt(params.item,$.tag) |> unwrap_or("absent");
  data number=map_opt(params.item,$.value) |> unwrap_or(-1);
  answer tree! {Answer [UseValue(ref=number),UseValue(ref=text)]};`);
 for(const tag of ['None','Some']){
  const result=await resolve(records,{params:{item:{tag,value:42}}});
  assert.equal(result.values.text,tag);
  assert.match(result.answer,/42/);
 }
 assert.equal((await resolve(records,{params:{item:null}})).values.text,'absent');
 for(const direct of [true,false]){
  const program=compile(`data links=query! {
    from(ic::PHYSICAL_LINK as l) |> project({status:l.status}) |> order_by(asc($.status)) |> top(1)
    ${direct?'|> into_opt()':''}
  };
  data row=${direct?'links':'links |> into_opt()'};
  data label=map_opt(row,$.status);
  answer tree! {Answer [
    if let Some(r)=row ["row"] else ["missing"],
    if let Some(s)=label ["enum"] else ["empty"],
    UseValue(ref=label)
  ]};`);
  const binding=program.bindings.get('links')!;
  binding.result!.element.fields!.status=status;
  for(const c of program.presentation.values())if(c.name==='UseValue')c.resolvedType=status;
  const run=(rows:{status:number|null}[])=>resolve(program,{}, {model:{...testExecutor,async execute(){
   return {rows,columns:[{name:'status',...storage(status)}],max_rows:1};
  }}});
  for(const [wire,tag] of [[10,'None'],[20,'Some']] as const){
   const result=await run([{status:wire}]);
   assert.deepEqual(result.values.label,{tag});
   assert.match(result.answer,/row[\s\S]*enum/);
   assert.ok(result.answer.includes(tag),result.answer);
  }
  assert.match((await run([{status:null}])).answer,/row[\s\S]*empty/);
  assert.match((await run([])).answer,/missing[\s\S]*empty/);
  await assert.rejects(run([{status:99}]),/预期数据类型失配/);
 }
}finally{await closeTestModel();}
