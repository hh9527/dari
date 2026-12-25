import assert from 'node:assert/strict';
import {analyze,check,proofTarget,type IntentType,type ModelPort} from '../packages/dari-core/src/index.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';
import {dariHost} from '../packages/dari-model/src/dari-host.ts';

const {model}=createFixtureModel();
const dataset=model.datasets['demo::DeviceKpi'];
const program=(steps:string,after='')=>`data rows=query! {from(demo::DeviceKpi as a) |> ${steps}}; ${after} answer tree! {Answer []};`;
const seen:IntentType[]=[];
const rejecting:ModelPort={...model,
 relations:{peers:{kind:'relation',id:'peers',symbol:'peers',from:dataset.id,to:dataset.id,
  fromRole:'peers',toRole:'sources',fromCardinality:'Many0',toCardinality:'Many0',paths:[['a','b']]}},
 check_type(intent){seen.push(intent);throw Error('rejected by model');}
};
function rejected(steps:string){
 seen.length=0;
 assert.throws(()=>check(program(steps),rejecting),/rejected by model/);
 assert.equal(seen.length,1);
 return seen[0];
}
const pair=rejected('pair(from(demo::DeviceKpi as b)) |> group_by({a,b}) |> project({x:sum(a.cpu_usage),y:sum(b.cpu_usage)}) |> top(1)');
assert.equal(pair.source.kind,'scan');
assert.deepEqual(pair.steps.map(s=>s.kind),['group_by_identity','group_by_identity','project','take']);
const path=rejected('connect(allow_none(a->peers) as b) |> group_by({key:b.name}) |> project({n:count()})');
assert(path.source.kind==='regroup');
const edge=path.source.inputs[0].steps[0];
assert(edge.kind==='connect'&&edge.allowMissing);
const ranked=rejected('group_by({key:a.name}) |> project({key:$.key,n:count()}) |> order_by(desc($.n)) |> top(1,asc($.key)) |> into_opt()');
assert.deepEqual(ranked.steps.map(s=>s.kind),['group_by','project','order_by','take','into_opt']);
const take=ranked.steps.at(-2);
assert(take?.kind==='take'&&take.checkTie&&take.tieBreak?.[0].direction==='Asc');

const projection='project({name:a.name})';
for(const kind of ['into_one','into_opt'] as const){
 for(const alias of [true,false]){
  const source=alias?program(projection,`data copy=rows; data row=copy |> ${kind}();`):program(`${projection} |> ${kind}()`);
  let response:'valid'|'bad'|'empty'|'wrong'='valid';
  const checker:ModelPort={...model,check_type(intent,encoded){
   const converted=intent.steps.at(-1)?.kind===kind;
   seen.push(intent);
   const bounds=kind==='into_one'
    ?{minRows:response==='bad'?0:1,maxRows:1}
    :{minRows:0,maxRows:response==='bad'?2:response==='empty'?0:1};
   return {element:{kind:'schema',fields:{name:dataset.members.name.type}},container:'table',plan:null,
    receipt:proofTarget(intent,model.contractId,encoded),resultKind:converted&&response!=='wrong'?kind:undefined,
    ...(converted?bounds:{minRows:0,maxRows:5})};
  }};
  seen.length=0;
  check(source,checker);
  assert.deepEqual(seen.map(i=>i.steps.at(-1)?.kind),alias?['project',kind]:[kind]);
  if(kind==='into_opt'){response='empty';check(source,checker);}
  response='wrong';
  assert.throws(()=>check(source,checker),/conversion does not match/);
  response='bad';
  assert.throws(()=>check(source,checker),/bounds contradict/);
 }
}
seen.length=0;
assert.throws(()=>check(program(projection+' |> top(0)'),rejecting),/static integer/);
assert.throws(()=>check(program(projection+' |> into_one(2)'),rejecting),/no arguments/);
assert.equal(seen.length,0);

const pivotSource=`data rows=query! {from(demo::DeviceKpi as a) |> filter(a.name == "x")
 |> project({id:a.device_id,name:a.name,cpu:a.cpu_usage})
 |> pivot({index:$.id,columns:$.name,values:$.cpu,max_columns:2})}; answer tree! {Answer [Table(data=rows)]};`;
let bound:number|undefined=3;
let indexBound:number|undefined=1;
const pivotModel:ModelPort={...model,check_type(intent,encoded){
 const pivot=intent.steps.at(-1);
 assert(pivot?.kind==='pivot');
 const {device_id,name,cpu_usage}=dataset.members;
 return {container:'table',element:{kind:'schema',fields:{id:device_id.type,name:name.type,cpu:cpu_usage.type}},
  pivot:pivot.options,pivotColumnBound:bound,pivotIndexBound:indexBound,maxRows:pivot.options.max_rows,
  receipt:proofTarget(intent,model.contractId,encoded),plan:null};
}};
assert.equal(analyze(pivotSource,pivotModel,{host:dariHost}).diagnostics[0]?.code,'pivot-column-bound');
bound=NaN;
assert.throws(()=>check(pivotSource,pivotModel,{host:dariHost}),/Invalid model pivot bound/);
bound=1;
check(pivotSource,pivotModel,{host:dariHost});
// A locally visible equality cannot replace the proof of the full axis.
bound=undefined;
assert.equal(analyze(pivotSource,pivotModel,{host:dariHost}).diagnostics[0]?.code,'pivot-column-bound');
bound=1;
indexBound=undefined;
assert.equal(analyze(pivotSource,pivotModel,{host:dariHost}).diagnostics[0]?.code,'pivot-index-bound');
