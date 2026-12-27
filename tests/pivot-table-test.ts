import {compile,resolve as render,closeTestModel,testExecutor} from './support.ts';
import {fixtureProgram} from '../packages/dari-core/src/testing/model.ts';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {openModel} from './legacy-model.ts';
import {reply,type Ast} from './surface-fixture.ts';
import {ModelCheckFailure, analyze, check, instantWireCodec, sharedTypes, type ModelPort} from '../packages/dari-core/src/index.ts';
import {dariHost} from '../packages/dari-model/src/dari-host.ts';

const type = {kind:'scalar',name:'Int'};
const key = {kind:'scalar',name:'String'};
const fields = {hour:type, device:key, rate:type};
const id = 'sample';
let payload:{index:number;cells:[string,number][]}[] = [];
let calls = 0;
const model:ModelPort = {
 contractId:id, implementationId:id,
 datasets:{Sample:{id,symbol:'Sample',kind:'dataset',members:Object.fromEntries(
  Object.entries(fields).map(([name,type])=>[name,{id:name,symbol:name,owner:id,type,kind:name==='rate'?'measure':'dimension'}])
 )}},
 compileProgram:fixtureProgram,
 compileSurface(ast){
  const step=ast.steps.at(-1);
  assert.equal(step.name,'pivot');
  const options=Object.fromEntries(step.args[0].fields.map((f:Ast)=>[f.name,f.value]));
  const axis=(name:string)=>{
   assert.equal(options[name].k,'projection');
   return options[name].path[0];
  };
  const pivot={index:axis('index'),columns:axis('columns'),values:axis('values'),max_columns:options.max_columns?.value??14,max_rows:100};
  const filter=ast.steps.find((s:Ast)=>s.name==='filter');
  const devices=new Set<string>();
  function collect(n:Ast){
   if(n.op==='||'){collect(n.left);collect(n.right);return;}
   assert.equal(n.op,'==');
   assert.deepEqual(n.left.path,['a',pivot.columns]);
   assert.equal(n.right.literal,'String');
   devices.add(n.right.value);
  }
  if(filter)collect(filter.args[0]);
  const result=reply(id,ast,{container:'table',element:{kind:'schema',fields},maxRows:pivot.max_rows,
   pivotIndexBound:100,pivotColumnBound:filter?devices.size:undefined,pivot,plan:pivot});
  return result;
 },
 execute(plan){
  calls++;
  return {rows:[],columns:Object.entries(fields).map(([name,t])=>({name,type:t.name,nullable:false})),max_rows:(plan as {max_rows:number}|undefined)?.max_rows??48,pivot:payload};
 }
};
const source=`data hourly=query! {
 from(Sample as a)
  |> filter(${Array.from({length:10},(_,i)=>'a.device == "d'+i+'"').join(' || ')})
  |> project({hour:a.hour,device:a.device,rate:a.rate})
  |> pivot({index:$.hour,columns:$.device,values:$.rate,max_columns:10})
};
report overview=tree! {Report(title="Overview") [Table(data=hourly)]};
answer tree! {Answer [UseReport(ref=overview),LineChart(data=hourly)]};`;
for (const axis of ['$.rate', '$.device + 1']) {
 const invalid = source.replace('LineChart(data=hourly)', 'LineChart(data=hourly, spec={series:'+axis+'})');
 const [diagnostic] = analyze(invalid,model,{host:dariHost}).diagnostics;
 assert.equal(diagnostic.at,invalid.lastIndexOf(axis));
 assert.equal(diagnostic.code,'pivot-line-axes');
 for (const field of ['hour','device','rate']) assert.ok(diagnostic.reason?.includes('$.'+field));
 assert.match(diagnostic.suggestion!,/LineChart\(data = hourly\)/);
}
const unbounded=source.replace(/  \|> filter\([^\n]+\n/, '');
const topLevelPivot='data result = pivot(rows, {}); answer tree! {Answer []};';
const [topLevelDiagnostic]=analyze(topLevelPivot,model,{host:dariHost}).diagnostics;
assert.equal(topLevelDiagnostic.code,'plan-operator-context');
assert.match(topLevelDiagnostic.suggestion!,/ops::pivot/);
// Validate query operators against IC. The Sample fixture only supplies rendering data.
const wasm=process.argv[2]??fileURLToPath(new URL('../../lab-ontology/dist/ontology_ic.wasm',import.meta.url));
const bridge=await openModel(wasm,'Sqlite');
try{
 const query=`data hourly=query! {from(ic::NETWORK_DEVICE_KPI as k)
  |> group_by({hour:k.ts,device:k.res_id})
  |> project({hour:$.hour,device:$.device,rate:count()})
  |> pivot({index:$.hour,columns:$.device,values:$.rate,max_columns:10})
 };answer tree! {Answer []};`;
 const ranked=query.replace('max_columns:10','max_columns:10,rank_columns:[desc(sum($.rate)),asc($.device)]');
 const windowRanked=ranked.replace('sum($.rate)','window_measure($.rate)');
 function rank(source:string){return check(source,bridge.model).bindings.get('hourly')!.pivot!.rank_columns;}
 assert.equal(rank(ranked),'SumDescKeyAsc');
 assert.equal(rank(windowRanked),'WindowMeasureDescKeyAsc');
 function reject(source:string,reason:RegExp,expression?:string){
  const diagnostics=analyze(source,bridge.model).diagnostics;
  assert.equal(diagnostics.length,1,JSON.stringify(diagnostics));
  const [d]=diagnostics;
  assert.equal(d.stage,'model');
  assert.match(d.message,reason);
  if(expression){assert.equal(d.expression,expression);assert.equal(source.slice(d.at,d.end),expression);}
 }
 reject(windowRanked.replace('|> pivot(', '|> order_by(asc($.hour)) |> top(4) |> pivot('),/window ranking requires the original observations/);
 reject(query.replace('|> pivot(', '|> order_by(asc($.hour)) |> truncate(4) |> pivot('),/unsupported surface operation truncate/,'truncate(4)');
 reject(query.replace('index:$.hour','index:hour'),/pivot requires a projected column/,'hour');
 reject(query.replace('index:$.hour','x:$.hour'),/pivot option x/,'x');
 reject(query.replace('index:$.hour,',''),/missing pivot option index/);
 reject(query.replace('device:k.res_id','device:k.cpu_usage'),/pivot requires nonnullable axes.*device/);
 reject(ranked.replace(',asc($.device)',''),/expected rank_columns/);
 reject(windowRanked.replace('window_measure($.rate)','window_measure(avg($.rate))'),/pivot requires a projected column/,'avg($.rate)');
 reject(query.replace('max_columns:10','max_columns:101'),/pivot max_columns must be in 1..100/);
 reject(query.replace('max_columns:10','max_columns:10,max_rows:48'),/pivot does not accept max_rows/,'max_rows');
}finally{await bridge.close();}
function columnFailure(source:string,checker:ModelPort,limit:number){
 const diagnostics=analyze(source,checker,{host:dariHost}).diagnostics;
 assert.ok(diagnostics.length>0);
 for(const d of diagnostics){
  assert.equal(d.code,'pivot-column-bound',d.message);
  assert.ok(d.message.includes(`max_columns (${limit})`),d.message);
 }
}
columnFailure(unbounded,model,10);
const eleven=source.replace('a.device == "d9"', 'a.device == "d9" || a.device == "d10"');
columnFailure(eleven,model,10);
function closedDeviceModel(size:number):ModelPort {
 const variants=Array.from({length:size},(_,i)=>'d'+i);
 const identity=(value:unknown)=>value;
 const device={...key,codec:{variants,parse:identity,encode:identity,decode:identity}};
 const dataset=model.datasets.Sample;
 return {
  ...model,
  datasets:{Sample:{...dataset,members:{...dataset.members,device:{...dataset.members.device,type:device}}}},
  compileProgram:fixtureProgram,
  compileSurface(...args){
   const [ast,env,origins]=args;
   const result=model.compileSurface!(ast,env,origins);
   const shape={...result.shape,pivotColumnBound:size,element:{kind:'schema' as const,fields:{...fields,device}}};
   return {...result,shape};
  }
 };
}
assert.doesNotThrow(()=>check(unbounded,closedDeviceModel(10),{host:dariHost}));
columnFailure(unbounded,closedDeviceModel(11),10);
const tableOnly=unbounded.replace(',max_columns:10','').replace(',LineChart(data=hourly)','');
assert.doesNotThrow(()=>check(tableOnly,closedDeviceModel(14),{host:dariHost}));
columnFailure(tableOnly,closedDeviceModel(15),14);
columnFailure(unbounded.replace(',max_columns:10',''),closedDeviceModel(12),10);
assert.equal(calls,0);
function compilePivot(text:string,dated=false){
 const axis=dated?'k.ts':'k.alarm_sequence_number';
 const dataset=dated?'ic::NETWORK_DEVICE_KPI':'ic::CURRENT_ALARM';
 const key=dated?'k.device_name':'k.alarm_name';
 const selected=Array.from({length:10},(_,i)=>`${key} == "d${i}"`).join(' || ');
 return compile(text.replace(/from\(Sample[\s\S]*?\|> pivot/,`from(${dataset} as k)
  |> filter(${selected})
  |> group_by({hour:${axis},device:${key}})
  |> project({hour:$.hour,device:$.device,rate:count()})
  |> order_by(asc($.hour)) |> top(100)
  |> pivot`));
}
function renderPivot(program:ReturnType<typeof compile>,fixture:ModelPort){
 return render(program,{}, {model:{...testExecutor,async execute({checked}:any){
  const result=await fixture.execute(checked.pivot,[]);
  return {...result,columns:checked.columns,max_rows:checked.pivot.max_rows};
 }}});
}
const program=compilePivot(source);
{
 const run=()=>renderPivot(program,model);
 payload=Array.from({length:48},(_,hour)=>({
  index:hour,cells:Array.from({length:10},(_,device)=>['d'+device,hour*100+device])
 }));
 const result=await run();
 assert.equal(calls,1);
 const [long,wide]=result.dataDocument.split('```csv\n').slice(1).map(block=>block.split('\n```')[0].split('\n'));
 assert.equal(wide.length,49);
 assert.equal(long.length,481);
 assert.equal(wide[0].split(',').length,11);
 assert.equal((result.artifacts['overview.html'].match(/<th>/g)??[]).length,11);
 const keys=wide[0].split(',').slice(1);
 const expected=wide.slice(1).flatMap(line=>{
  const [hour,...values]=line.split(',');
  return values.map((value,i)=>[hour,keys[i],value].join(','));
 });
 assert.deepEqual(new Set(long.slice(1)),new Set(expected));
 payload=[{index:0,cells:[['d0',0]]},{index:1,cells:[['d1',2]]}];
 const sparse=await run();
 assert.match(sparse.dataDocument,/hour,d0,d1\n0,0,\n1,,2/);
 assert.match(sparse.artifacts['overview.html'],/<td>0<\/td><td><\/td>/);
 assert.equal(calls,2);

 const day={...sharedTypes.Instant,wireStorage:'DateTimeUtc',codec:instantWireCodec('DateTimeUtc')};
 const dateModel:ModelPort={
  ...model,
  datasets:{Sample:{...model.datasets.Sample,members:{...model.datasets.Sample.members,
   hour:{...model.datasets.Sample.members.hour,type:day}}}},
  compileProgram:fixtureProgram,
  compileSurface(...args){
   const result=model.compileSurface!(...args);
   const shape={...result.shape,element:{kind:'schema' as const,fields:{...fields,hour:day}}};
   return {...result,shape};
  },
  async execute(){
   const result=await model.execute(undefined,[]);
   return {...result,columns:result.columns.map(column=>column.name==='hour'?{...column,type:'DateTimeUtc'}:column),
    pivot:[{index:'2026-12-05T16:00:00.000Z',cells:[['d0',7]]}]};
  }
 };
 const dated='data day_format = {time_zone: TimeZone("Asia/Shanghai"), date_style: DateStyle::Date};\n'+source
  .replace('UseReport(ref=overview),LineChart', 'UseReport(ref=overview),Table(data=hourly),LineChart')
  .replaceAll('data=hourly)', 'data=hourly, spec={formats:{hour:day_format}})');
 const formatted=await renderPivot(compilePivot(dated,true),dateModel);
 assert.match(formatted.artifacts['overview.html'],/<td>2026-12-06<\/td><td>7<\/td>/);
 assert.match(formatted.answer,/\| 2026-12-06 \| 7 \|/);
 assert.match(formatted.dataDocument,/hour,d0\n2026-12-06,7/);
 assert.match(formatted.dataDocument,/hour,device,rate\n2026-12-06,d0,7/);
 assert.throws(()=>check(dated.replace('formats:{hour:day_format}', 'formats:{device:day_format}'),
  dateModel,{host:dariHost}),/Pivot Table formats can only target the index field hour/);
 assert.throws(()=>check(dated.replace('formats:{hour:day_format}', 'columns:[$.hour]'),
  dateModel,{host:dariHost}),/Unknown Pivot Table option columns/);
}

{
 const long=source.replace('Table(data=hourly)','LineChart(data=hourly),Table(data=hourly)');
 payload=Array.from({length:100},(_,index)=>({index,cells:[['d0',index]]}));
 const result=await renderPivot(compilePivot(long),model);
 assert.equal(result.values.hourly.length,100);
}

payload=Array.from({length:11},(_,index)=>({index,cells:[['d'+index,index]]}));
await assert.rejects(()=>renderPivot(program,model),/Pivot columns exceed max_columns/);

await closeTestModel();
