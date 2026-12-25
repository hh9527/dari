import {checkDisplay} from '../../lab-ontology/query/src/display.ts';
import {observeProgram} from './surface-fixture.ts';
import assert from 'node:assert/strict';
import {analyze,check,type CheckedIntent,type ModelCheckPort} from '@local/dari-core';
import {parseQuery} from '../../lab-ontology/query/src/parser.ts';
import {openModel} from '../packages/dari-model/src/telora-model.ts';

const artifact=process.argv[2];
if(!artifact)throw Error('Usage: node tests/semantic-pivot.ts <ontology_ic.wasm>');
const bridge=await openModel(artifact,'Sqlite');
try{
 let shape:CheckedIntent|undefined;
 const model:ModelCheckPort={...bridge.model,compileProgram:observeProgram(bridge.model,result=>{
  shape=result.shape;
  return result;
 })};
 const device=(id:string,column='k.res_id')=>`${column} == ic::NetworkDeviceById("${id}")`;
 const two=`${device('a')} || ${device('b')}`;
 const query=(value:string,rank:string,filter='',viewport=false,post='')=>{
  const grouping=value==='k.cpu_usage_latest'?'':'|> group_by({ts:k.ts,dev:k.res_id})';
  const axes=grouping?'ts:$.ts,dev:$.dev':'ts:k.ts,dev:k.res_id';
  const order=rank?`,rank_columns:[desc(${rank}($.metric)),asc($.dev)]`:'';
  return `data rows=query! {from(ic::NETWORK_DEVICE_KPI as k)
   ${filter?`|> filter(${filter})`:''} ${grouping}
   |> project({${axes},metric:${value}}) ${post}
   |> pivot({index:$.ts,columns:$.dev,values:$.metric,max_columns:3${order}})
   ${viewport?'|> fit_to_view()':''}};answer tree! {Answer []};`;
 };
 function accepted(source:string){
  shape=undefined;
  check(source,model);
  assert(shape);
  return shape as CheckedIntent;
 }
 function rejected(source:string,code:string){
  const diagnostics=analyze(source,model).diagnostics;
  assert.equal(diagnostics.length,1,JSON.stringify(diagnostics));
  assert.equal(diagnostics[0].stage,'model');
  assert.equal(diagnostics[0].code,code);
  assert.match(diagnostics[0].expression??'',/rank_columns/);
 }
 for(const value of ['k.cpu_usage_latest','avg(k.cpu_usage)']){
  rejected(query(value,'sum'),'pivot-rank-sum');
  const result=accepted(query(value,'first_last_decline',two));
  assert.equal(result.pivotColumnBound,2);
  assert.equal(result.pivotIndexBound,undefined);
  assert.equal(accepted(query(value,'',device('a'))).pivotColumnBound,1);
 }
 for(const viewport of [false,true]){
  rejected(query('$.dev','first_last_decline','',viewport),'pivot-rank-numeric');
  rejected(query('avg(k.cpu_usage)','sum','',viewport),'pivot-rank-sum');
  const result=accepted(query('count()','sum',two,viewport));
  assert.equal(result.pivotColumnBound,2);
  assert.equal(result.pivotIndexBound,undefined);
  assert.equal(result.container,viewport?'viewport':'table');
 }
 // Additional display columns are discarded through an ordinary projection.
 const wide=query('count()','',two).replace('metric:count()', 'metric:count(),extra:count()');
 assert.equal(accepted(wide).pivotColumnBound,2);
 const badLabels=analyze(wide.replace('max_columns:3','value_labels:{}'),model).diagnostics;
 assert.match(badLabels[0].suggestion!,/spec.*fit_to_view/);
 // The display budget cannot establish completeness of either input axis.
 const mixed=accepted(query('count()','',`${device('a')} || starts_with(k.device_name,"B")`));
 assert.equal(mixed.pivotColumnBound,undefined);
 assert.equal(mixed.pivotIndexBound,undefined);
 const post=`|> filter(${device('a','$.dev')} || ${device('b','$.dev')})`;
 assert.equal(accepted(query('count()','','',false,post)).pivotColumnBound,2);
 const four=['a','b','c','d'].map(id=>device(id)).join(' || ');
 assert.equal(accepted(query('count()','',four)).pivotColumnBound,4);
 const enums=accepted(`data rows=query! {from(ic::NETWORK_DEVICE as d)
  |> group_by({cls:deny_none(d.device_class),st:deny_none(d.unified_status)})
  |> project({cls:$.cls,st:$.st,n:count()})
  |> pivot({index:$.cls,columns:$.st,values:$.n,max_columns:5})};answer tree! {Answer []};`);
 assert.equal(enums.pivotIndexBound,enums.element.fields!.cls.codec!.variants!.length);
 assert.equal(enums.pivotColumnBound,enums.element.fields!.st.codec!.variants!.length);
 // The same authored viewport must produce distinct, independently receipted plans.
 const ast=parseQuery(`query! {from(ic::NETWORK_DEVICE as d)
  |> group_by({cls:deny_none(d.device_class),st:deny_none(d.unified_status)})
  |> project({cls:$.cls,st:$.st,n:count()})
  |> pivot({index:$.cls,columns:$.st,values:$.n,max_columns:14}) |> fit_to_view()}`,0).node;
 const before=bridge.stats.requests;
 const batch=bridge.compileProgram({queries:[{name:'rows',ast}],outputs:['rows'],environment:[],conversions:[]});
 const display=(component:string,rows:number,columns:number)=>{
  const proof=component==='Table'?batch.variants.get('rows#complete')!:batch.queries[0];
  assert.ok(proof.result);
  const type=proof.result.type;
  checkDisplay(ast,{container:type.container,pivot:type.pivot!,pivotIndexBound:type.pivot_index_bound!,pivotColumnBound:type.pivot_column_bound!},{component,rows,columns,kind:'pivot'});
  return proof.result;
 };
 const rows=enums.pivotIndexBound!,columns=enums.pivotColumnBound!;
 assert.ok(rows>1&&columns>1);
 const chart=display('LineChart',1,columns);
 const table=display('Table',rows,columns);
 assert.equal(chart.plan.container,'viewport');
 assert.equal(table.plan.container,'table');
 assert.equal(table.plan.pivot?.max_columns,14);
 assert.deepEqual(table.type.pivot,table.plan.pivot);
 assert.equal(table.type.pivot_index_bound,rows);
 assert.equal(table.type.pivot_column_bound,columns);
 assert.equal(table.plan.pivot_index_bound,rows);
 assert.equal(table.plan.pivot_column_bound,columns);
 assert.deepEqual(chart.intent.steps.slice(0,-1),table.intent.steps);
 assert.notEqual(chart.plan.receipt.inputDigest,table.plan.receipt.inputDigest);
 assert.equal(ast.steps.at(-1).name,'fit_to_view');
 assert.throws(()=>display('Table',rows-1,columns),/proven index bound/);
 assert.throws(()=>display('Table',rows,columns-1),/proven column bound/);
 assert.throws(()=>display('LineChart',1,columns-1),/proven column bound/);
 assert.equal(bridge.stats.requests-before,1);
 console.log('IC pivot ranking and full axis bounds passed');
}finally{await bridge.close();}
