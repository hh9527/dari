import assert from 'node:assert/strict';
import {analyze,check,ModelCheckFailure,type ModelPort} from '../packages/dari-core/src/index.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';
import {dariHost} from '../packages/dari-model/src/dari-host.ts';

const {model}=createFixtureModel();
const dataset=model.datasets['demo::DeviceKpi'];
const program=(steps:string,after='')=>`data rows=query! {from(demo::DeviceKpi as a) |> ${steps}}; ${after} answer tree! {Answer []};`;
type Compile=NonNullable<ModelPort['compileSurface']>;
type Ast=Parameters<Compile>[0];
const seen:Ast[]=[];
function reply(ast:Ast,shape:Omit<ReturnType<Compile>['shape'],'receipt'|'plan'>):ReturnType<Compile>{
 const checked={...shape,plan:null,
  receipt:{contractId:model.contractId,inputDigest:JSON.stringify(ast),consumedStepIds:ast.steps.map((s:Ast,i:number)=>`${i}:${s.name}`)}};
 return {dependencies:[],parameters:[],references:[],shape:checked,validateDisplay:()=>checked};
}
const rejecting:ModelPort={...model,
 relations:{peers:{kind:'relation',id:'peers',symbol:'peers',from:dataset.id,to:dataset.id,
  fromRole:'peers',toRole:'sources',fromCardinality:'Many0',toCardinality:'Many0',paths:[['a','b']]}},
 compileSurface(ast){seen.push(ast);throw Error('rejected by model');}
};
function rejected(steps:string){
 seen.length=0;
 assert.throws(()=>check(program(steps),rejecting),/rejected by model/);
 assert.equal(seen.length,1);
 return seen[0];
}
const pair=rejected('pair(from(demo::DeviceKpi as b)) |> group_by({a,b}) |> project({x:sum(a.cpu_usage),y:sum(b.cpu_usage)}) |> top(1)');
assert.equal(pair.start.name,'from');
assert.deepEqual(pair.steps.map((s:Ast)=>s.name),['pair','group_by','project','top']);
assert.equal(pair.steps[0].args[0].args[0].name,'b');
assert.deepEqual(pair.steps[1].args[0].fields.map((f:Ast)=>f.value.path),[['a'],['b']]);
const path=rejected('connect(allow_none(a->peers) as b) |> group_by({key:b.name}) |> project({n:count()})');
assert.deepEqual(path.steps.map((s:Ast)=>s.name),['connect','group_by','project']);
const edge=path.steps[0].args[0];
assert.equal(edge.name,'b');
assert.equal(edge.value.name,'allow_none');
assert.equal(edge.value.args[0].role,'peers');
const ranked=rejected('group_by({key:a.name}) |> project({key:$.key,n:count()}) |> order_by(desc($.n)) |> top(1,asc($.key)) |> into_opt()');
assert.deepEqual(ranked.steps.map((s:Ast)=>s.name),['group_by','project','order_by','top','into_opt']);
const take=ranked.steps.at(-2);
assert.equal(take.args[0].value,1);
assert.equal(take.args[1].name,'asc');
assert.deepEqual(take.args[1].args[0].path,['key']);

const projection='project({name:a.name})';
for(const kind of ['into_one','into_opt'] as const){
 for(const alias of [true,false]){
  const source=alias?program(projection,`data copy=rows; data row=copy |> ${kind}();`):program(`${projection} |> ${kind}()`);
  let response:'valid'|'bad'|'empty'|'wrong'='valid';
  const checker:ModelPort={...model,compileSurface(ast){
   const converted=ast.steps.at(-1)?.name===kind;
   seen.push(ast);
   const bounds=kind==='into_one'
    ?{minRows:response==='bad'?0:1,maxRows:1}
    :{minRows:0,maxRows:response==='bad'?2:response==='empty'?0:1};
   return reply(ast,{element:{kind:'schema',fields:{name:dataset.members.name.type}},container:'table',
    resultKind:converted&&response!=='wrong'?kind:undefined,
    ...(converted?bounds:{minRows:0,maxRows:5})});
  }};
  seen.length=0;
  check(source,checker);
  assert.deepEqual(seen.map(i=>i.steps.at(-1)?.name),alias?['project',kind]:[kind]);
  if(kind==='into_opt'){response='empty';check(source,checker);}
  response='wrong';
  assert.throws(()=>check(source,checker),/conversion does not match/);
  response='bad';
  assert.throws(()=>check(source,checker),/bounds contradict/);
 }
}
const validating:ModelPort={...model,compileSurface(ast,environment,origins){
 seen.push(ast);
 return model.compileSurface!(ast,environment,origins);
}};
for(const [name,args,reason] of [
 ['top',[0],/static integer/],
 ['top',[1,2],/static integer/],
 ['into_one',[2],/no arguments/],
 ['into_opt',[2],/no arguments/],
 ['fit_to_view',[2],/no arguments/],
] as const){
 seen.length=0;
 const diagnostics=analyze(program(`${projection} |> ${name}(${args.join(',')})`),validating).diagnostics;
 assert.equal(seen.length,1);
 const terminal=seen[0].steps.at(-1);
 assert.equal(terminal.name,name);
 assert.deepEqual(terminal.args.map((arg:Ast)=>arg.value),args);
 assert.equal(diagnostics.length,1);
 assert.equal(diagnostics[0].stage,'model');
 assert.match(diagnostics[0].message,reason);
}

const pivotSource=`data rows=query! {from(demo::DeviceKpi as a) |> filter(a.name == "x")
 |> project({id:a.device_id,name:a.name,cpu:a.cpu_usage})
 |> pivot({index:$.id,columns:$.name,values:$.cpu,max_columns:2})}; answer tree! {Answer [Table(data=rows)]};`;
let bound:number|undefined=3;
let indexBound:number|undefined=1;
const pivotModel:ModelPort={...model,compileSurface(ast){
 const pivot=ast.steps.at(-1);
 assert.equal(pivot.name,'pivot');
 const options=Object.fromEntries(pivot.args[0].fields.map((f:Ast)=>[f.name,f.value.path?.[0]??f.value.value]));
 assert.deepEqual(options,{index:'id',columns:'name',values:'cpu',max_columns:2});
 const {device_id,name,cpu_usage}=dataset.members;
 const result=reply(ast,{container:'table',element:{kind:'schema',fields:{id:device_id.type,name:name.type,cpu:cpu_usage.type}},
  pivot:{index:options.index,columns:options.columns,values:options.values,max_columns:options.max_columns},
  pivotColumnBound:bound,pivotIndexBound:indexBound,maxRows:100});
 return {...result,validateDisplay(display){
  assert.deepEqual(display,{component:'Table',kind:'pivot',rows:100,columns:14});
  if(bound===undefined||bound>options.max_columns)throw new ModelCheckFailure([{code:'pivot-column-bound',message:'Fixture cannot prove columns'}]);
  if(indexBound===undefined)throw new ModelCheckFailure([{code:'pivot-index-bound',message:'Fixture cannot prove index'}]);
  return result.shape;
 }};
}};
assert.equal(analyze(pivotSource,pivotModel,{host:dariHost}).diagnostics[0]?.code,'pivot-column-bound');
bound=NaN;
assert.throws(()=>check(pivotSource,pivotModel,{host:dariHost}),/Invalid model pivot bound/);
bound=1;
check(pivotSource,pivotModel,{host:dariHost});
// A display receipt cannot change the query or substitute a different axis.
for(const mismatch of ['digest','axis']){
 const inconsistent:ModelPort={...pivotModel,compileSurface(...args){
  const result=pivotModel.compileSurface!(...args);
  return {...result,validateDisplay(display){
   const shape=result.validateDisplay(display);
   return mismatch==='digest'
   ?{...shape,receipt:{...shape.receipt,inputDigest:'different'}}
   :{...shape,pivot:{...shape.pivot!,columns:'cpu'}};
  }};
 }};
 assert.equal(analyze(pivotSource,inconsistent,{host:dariHost}).diagnostics[0]?.code,'model-protocol');
}
// A locally visible equality cannot replace the proof of the full axis.
bound=undefined;
assert.equal(analyze(pivotSource,pivotModel,{host:dariHost}).diagnostics[0]?.code,'pivot-column-bound');
bound=1;
indexBound=undefined;
assert.equal(analyze(pivotSource,pivotModel,{host:dariHost}).diagnostics[0]?.code,'pivot-index-bound');
