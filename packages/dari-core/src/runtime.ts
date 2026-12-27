import {presentationNode,presentationHtml,type PresentationNode,type TablePayload,type StaticWidget} from './presentation.ts';
import {csvCells} from './csv.ts';
function readProjection(row:any,path:readonly string[]):any {
 let value=row;
 for(const segment of path){const unwrap=segment.endsWith('?'),key=unwrap?segment.slice(0,-1):segment;value=value[key];if(unwrap){value=unwrapOption(value);if(value===null)return null;}}
 return value;
}
import {scheduler,type RuntimeProgram,type PageState,type PageRequest} from './scheduler.ts';
import {createPure,unwrapOption,TABLE_COUNTS,TABLE_BOUNDARY_TIE} from './pure.ts';
import {formatValue} from './format.ts';
import type {TimeFormat} from './time-display.ts';
import {sharedTypes} from './shared-types.ts';
import {present,show,projectionType,type Type} from './compiler.ts';
// Render-only descriptors. Every attribute is already a value and children
// contain only active components. No compiler syntax or expression slots.
type Component = {
 at:number; name:string; attrs:Record<string,any>; children:Component[]; viewId:string;
 sources:Record<string,string>; refPath:string[]; text?:string; resolvedType?:Type;
 checkedFields:Record<string,Type>; checkedPaths?:string[][]; checkedSpec?:any;
 checkedSortHeader?:{column:string;direction:string}; checkedValueLabels?:Record<string,unknown>;
 widgetId?:string; instanceKey?:string; zoom?:boolean;
};
import {renderDiagnostics as renderSourceDiagnostics,repairSuggestion,type Diagnostic} from './diagnostics.ts';
import type {SqlRow} from './database.ts';
import type {ModelExecutionPort} from './model.ts';
import {storage} from './model.ts';
import {presentationLimit,MAX_RESULT_ROWS} from './plan.ts';
import {randomUUID} from 'node:crypto';
function renderDiagnostics(source:string,diagnostics:Diagnostic[],status:string):string {
 if(source)return renderSourceDiagnostics(source,diagnostics,status);
 // An offset without its source cannot identify a line. Keep the binding
 // and any result-row coordinates already supplied by the decoder.
 const lines=[status,'-'.repeat(status.length),'','## diagnostics'];
 for(const d of diagnostics.slice(0,20)){
  const owner=d.asset??d.code??'runtime';
  lines.push(`- [${owner}]: ${d.message.replace(/[\r\n]+/g,' ')}`);
  if(d.expression)lines.push('  表达式：'+d.expression);
  if(d.reason)lines.push('  原因：'+d.reason);
  const suggestion=d.suggestion??repairSuggestion(d.message);
  if(suggestion)lines.push('  修复建议：'+suggestion);
 }
 if(diagnostics.length>20)lines.push(`- 另有 ${diagnostics.length-20} 条错误`);
 return lines.join('\n');
}
async function mapSeq<T,R>(items:readonly T[],fn:(item:T,index:number)=>Promise<R>):Promise<R[]>{
 const out:R[]=[];
 for(let i=0;i<items.length;i++)out.push(await fn(items[i],i));
 return out;
}
function attachTableCounts<T extends unknown[]>(rows:T,total_count:number):T{
 Object.defineProperty(rows,TABLE_COUNTS,{value:{fetched_count:rows.length,total_count},enumerable:false,configurable:true});
 return rows;
}
function attachBoundaryTie<T extends object>(target:T,tie:import('./model.ts').BoundaryTieResult|undefined):T{
 if(tie)Object.defineProperty(target,TABLE_BOUNDARY_TIE,{value:tie,enumerable:false,configurable:true});
 return target;
}
function display(v:any):string{return v&&typeof v==='object'&&typeof v.tag==='string'?(Object.hasOwn(v,'value')?v.tag+'('+String(v.value)+')':v.tag):String(v??'无数据');}
const html=(v:unknown)=>display(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const md=(v:unknown)=>display(v).replaceAll('|','\\|').replaceAll('\n',' ');
// The POC's report body is Markdown; support its own emitted headings and links.
const reportHtml=(text:string)=>text.split('\n\n').map(block=>{
 if(block.startsWith('# '))return '<h1>'+html(block.slice(2))+'</h1>';
 if(block.startsWith('## '))return '<h2>'+html(block.slice(3))+'</h2>';
 const image=/^!\[([A-Za-z_0-9]+)\]\(([A-Za-z_0-9]+\.svg)\)$/.exec(block);
 if(image)return '<img alt="'+image[1]+'" src="'+image[2]+'">';
 return '<pre style="white-space:pre-wrap">'+html(block)+'</pre>';
}).join('\n');
export function validateClientTimeZone(p:RuntimeProgram|{source:string;clientTimeZones:readonly {asset:string;at:number}[]}, context:unknown, status:unknown, phase:'check'|'submit'){
 const diagnostics:Diagnostic[]=[];
 const sites='clientTimeZones' in p?p.clientTimeZones:Object.entries(p.execution?.manifest.nodes??{}).flatMap(([asset,node])=>
  node.reads.includes('context.ClientTz')?[{asset,at:p.bindings.get(asset)?.at??0}]:[]);
 for(const {asset,at} of sites){
   const zone=(context as {timeZone?:unknown}|null)?.timeZone;
   let message:string;
   if(status==='mixed')message='Conflicting client time zones for Context::ClientTz';
   else if(status==='invalid')message='Invalid client time zone for Context::ClientTz';
   else if(zone==null)message='Missing client time zone for Context::ClientTz';
   else {
    try{sharedTypes.TimeZone.codec!.parse(zone);continue;}
    catch{message='Invalid client time zone for Context::ClientTz';}
   }
   diagnostics.push({at,asset,message,stage:phase==='check'?'type':'runtime',
    suggestion:'确认用户时区后重试，或使用已确认的 TimeZone 值，例如 TimeZone("Asia/Shanghai")'});
 }
 if(diagnostics.length)throw Error(renderDiagnostics(p.source,diagnostics,phase==='check'?'CheckFailed':'SubmitFailed'));
}

export type AnswerWidgetMeta={widgetId:string;caption:string;tablePayload?:TablePayload;viewId:string;instanceKey?:string;component:'table'|'chart';binding:string;interactive:'viewport'|'bounded';hasOverview?:boolean;title?:string;offset:number;windowSize:number;maxWindowSize:number;total:number;fetched:number;summary:string;tieNote?:string;chartPayload?:import('./host.ts').ChartClientPayload};
export type WidgetViewportSliceResult={widgetId:string;component:'table'|'chart';binding:string;hasOverview?:boolean;offset:number;windowSize:number;maxWindowSize:number;total:number;fetched:number;summary:string;tablePayload?:TablePayload;chartPayload?:import('./host.ts').ChartClientPayload};
export type TableViewportSliceResult=WidgetViewportSliceResult;
type ViewUpdate=PageState & {instanceId:string;viewId:string;instanceKey?:string;revision:number};
type Execution = {tableStatistics?:boolean;interactiveAnswer?:boolean;context?:unknown;clientTimeZoneStatus?:unknown;contextContractId?:string;model?:ModelExecutionPort};

// An interaction shares the delivery snapshot and materializations. The outer
// host owns client revisions, cancellation policy and lifetime of the executor.
export function createDelivery(p:RuntimeProgram,inputs:Record<string,unknown>={},execution:Execution={}){
 let session:ReturnType<typeof runtime>|undefined=runtime(p,inputs,{...execution,interactiveAnswer:true});
 let initial:ReturnType<NonNullable<typeof session>['renderAnswer']>|undefined;
 function active(){if(!session)throw Error('Delivery disposed');return session;}
 return {
  async renderAnswer(){
   const current=active();
   const result=await (initial??=current.renderAnswer());active();return result;
  },
  async renderWidgetViewport(widgetId:string,offset:number,windowSize:number){
   if(!initial)throw Error('Delivery has no active widgets');
   await initial;
   const result=await active().renderWidgetViewport(widgetId,offset,windowSize);active();return result;
  },
  async updateViewport(update:ViewUpdate){
   if(!initial)throw Error('Delivery has no active widgets');
   await initial;
   const result=await active().updateViewport(update);active();return result;
  },
  dispose(){session=undefined;initial=undefined;},
 };
}

export async function resolve(p:RuntimeProgram,inputs:Record<string,unknown>={},execution:Execution={}){
 return await runtime(p,inputs,execution).renderAnswer();
}

export async function resolveWidgetViewport(p:RuntimeProgram,inputs:Record<string,unknown>={},execution:Execution&{widgetId:string;offset:number;windowSize:number}):Promise<WidgetViewportSliceResult>{
 return await runtime(p,inputs,execution).renderWidgetViewport(execution.widgetId,execution.offset,execution.windowSize);
}

export async function resolveTableViewport(p:RuntimeProgram,inputs:Record<string,unknown>={},execution:Execution&{widgetId:string;offset:number;windowSize:number}):Promise<TableViewportSliceResult>{
 return await resolveWidgetViewport(p,inputs,execution);
}

export class DeferredParameter {
 readonly sources:string[];
 constructor(sources:string[]){this.sources=sources;}
}

// Offline SQL export requests the declared parameters only. No SQL capability
// is installed and unavailable dependencies remain named placeholders.
export function queryParameters(p:RuntimeProgram,inputs:Record<string,unknown>,context:unknown){
 const evaluator=runtime(p,inputs,{context,contextContractId:p.contextContractId},true);
 return evaluator.preview;
}

function runtime(p:RuntimeProgram,inputs:Record<string,unknown>,execution:Execution,offline=false){
 const model=execution.model;
 if(!offline&&p.modelContractId!==undefined&&(!model||model.contractId!==p.modelContractId||model.implementationId!==p.modelImplementationId))throw Error(renderDiagnostics(p.source,[{at:0,message:'Model contract changed; check the plan again',stage:'runtime',code:'stale-model-proof',reason:'当前模型身份或实现与检查时不同，已有查询证明不能复用',suggestion:'对同一稿件重新执行检查，再提交；不要修改业务口径或放宽类型'}],'SubmitFailed'));
 if(p.contextContractId!==execution.contextContractId)throw Error(renderDiagnostics(p.source,[{at:0,message:'Context contract changed; check the plan again',stage:'runtime',code:'stale-context-proof',reason:'当前 context 的类型契约与检查时不同',suggestion:'确认上下文契约后重新检查同一稿件，再提交'}],'SubmitFailed'));
 if(!p.execution)throw Error('Program has no validated execution module');
 const module=p.execution;
 const context=structuredClone(execution.context) as {timeZone?:unknown;epochMillis?:unknown};
 inputs=structuredClone(inputs);
 validateClientTimeZone(p,context,execution.clientTimeZoneStatus,'submit');
 let chartSerial=0;
 let dataScope='answer';
 const dataSections=new Map<string,string[]>(),includedReports=new Set<string>();
 const recordData=(key:string,text:string)=>{const parts=dataSections.get(dataScope)??[];parts.push('## '+dataScope+'/'+key+'\n\n'+text);dataSections.set(dataScope,parts);};
 const valueKeys=new Set<string>(),valueSections=new Map<string,string[]>();
 function recordValue(n:Component,text:unknown){const key=n.refPath.join('.');const full=dataScope+'/'+key+'/'+String(text);if(!valueKeys.has(full)){valueKeys.add(full);const lines=valueSections.get(dataScope)??[];lines.push('- '+key+': '+md(text));valueSections.set(dataScope,lines);}}

 const cache=new Map<string,any>();const artifacts:Record<string,string>={};let queries=0;
 const runId=randomUUID(),startedAt=new Date().toISOString();
 const acquisitions:{binding:string;kind:'remote';parameters:unknown[];startedAt:string;elapsedMillis:number;rowCount:number}[]=[];
 const tableBoundaryTies=new Map<string,import('./model.ts').BoundaryTieResult>();

 const activePages=new Map<string,{limit:number;offset:number}>();
 const candidateCounts=new Map<string,number>();
 function recordCandidateCount(name:string,result:import('./model.ts').RemoteResult){
  if(!p.bindings.get(name)?.viewPriority)return;
  const count=result.candidateCount;
  if(count===undefined&&result.total===0)return;
  if(count===undefined||!Number.isSafeInteger(count)||count<0||(!count&&result.total)){
   throw Error('Model transform contradicts published pivot candidate count: '+name);
  }
  candidateCounts.set(name,count);
 }
 type Page={rows:SqlRow[];overview?:import('./model.ts').OverviewBucket[];total:number;fetchedCount:number;viewport:import('./model.ts').ViewportSlice};
 type Source=Pick<PageRequest,'plan'|'bindings'>;
 const viewportRows=new Map<string,Promise<Page>>();
 const terminalPages=new Map<string,Page>();
 function remoteViewport(source:Source,viewport:import('./model.ts').ViewportSlice){
  const {owner,viewport:contract}=p.bindings.get(source.plan)!;
  const boundary=JSON.stringify([owner,source.bindings,viewport.offset]);
  const detail=viewport.mode!=='overview';
  const key=JSON.stringify([boundary,viewport.limit,...(detail?[]:[viewport.windowSize,viewport.buckets])]);
  let pending=viewportRows.get(key);
  if(!pending){
   // A validated terminal page proves the same half-open interval for any
   // larger limit. Pivot fetchedCount counts indices, not decoded cells.
   const tail=detail&&terminalPages.get(boundary);
   if(tail&&Number.isSafeInteger(viewport.limit)&&viewport.limit>=Math.max(1,tail.fetchedCount)&&viewport.limit<=contract!.max_limit){
    return Promise.resolve({...tail,viewport});
   }
   pending=loadViewport(source,viewport).then(page=>{
    if(detail&&page.total-viewport.offset===page.fetchedCount)terminalPages.set(boundary,page);
    return page;
   }).catch(error=>{
    viewportRows.delete(key);
    return throwBindingDiagnostic(owner,error);
   });
   viewportRows.set(key,pending);
  }
  return pending;
 }
 async function loadViewport({plan,bindings:parameters}:Source,viewport:import('./model.ts').ViewportSlice):Promise<Page>{
  const b=p.bindings.get(plan)!,name=b.owner,vp=b.viewport!;
  const isOverview=viewport.mode==='overview';
  const ovBuckets=Math.max(1,Math.min(100,viewport.buckets??80));
  const ovWindow=viewport.windowSize??0;
  if(!Number.isSafeInteger(viewport.offset)||viewport.offset<0)throw Error('Viewport offset must be non-negative: '+name);
  if(isOverview){
   if(!vp.has_overview)throw Error('Model does not support overview for viewport: '+name);
   if(!Number.isSafeInteger(ovWindow)||ovWindow<0)throw Error('Overview windowSize must be a non-negative integer: '+name);
   const startedAt=new Date().toISOString(),start=performance.now();queries++;
   const reqSlice:import('./model.ts').ViewportSlice={limit:vp.max_limit,offset:viewport.offset,mode:'overview',windowSize:ovWindow,buckets:ovBuckets};
   const result=await model!.execute(p.statement(plan),parameters,true,reqSlice);
   recordCandidateCount(name,result);
   const total=result.total;
   if(!result||!Array.isArray(result.overview)||result.overview.length>ovBuckets||total===undefined||!Number.isSafeInteger(total)||total<0)throw Error('Model transform contradicts published viewport overview contract: '+name);
   acquisitions.push({binding:name,kind:'remote',parameters,startedAt,elapsedMillis:performance.now()-start,rowCount:result.overview.length});
   return {rows:[],overview:result.overview,total,fetchedCount:result.overview.length,viewport:reqSlice};
  }
  if(!Number.isSafeInteger(viewport.limit)||viewport.limit<1||viewport.limit>vp.max_limit)throw Error('Viewport limit out of bounds: '+name);
  const startedAt=new Date().toISOString(),start=performance.now();queries++;
  const result=await model!.execute(p.statement(plan),parameters,true,viewport);
  const wire=b.result!.element;
  const expected=Object.entries(wire.fields!).map(([name,t])=>({name,...storage(t)}));
  if(!result||!Array.isArray(result.rows)||!Array.isArray(result.columns)||result.max_rows===undefined||!Number.isInteger(result.max_rows)||result.max_rows<0||result.max_rows>vp.max_limit||result.columns.length!==expected.length||result.columns.some((c,i)=>c.name!==expected[i].name||c.type!==expected[i].type||c.nullable!==expected[i].nullable))throw Error('Model transform contradicts published viewport type/bound: '+name);
  recordCandidateCount(name,result);
  const total=result.total;
  if(total===undefined||!Number.isSafeInteger(total)||total<0)throw Error('Model transform contradicts published viewport total row count: '+name);
  if(b.pivot){
   const {index,columns,values,max_columns}=b.pivot;
   const packed=result.pivot;
   if(!Array.isArray(packed)||packed.length>viewport.limit||packed.length>result.max_rows||result.rows.length||packed.length!==Math.min(viewport.limit,Math.max(0,total-viewport.offset)))throw Error('Invalid pivot viewport payload: '+name);
   const indices=new Set<unknown>(),keys=new Set<unknown>(),decoded:SqlRow[]=[];
   for(const row of packed){
    if(row.index==null||indices.has(row.index)||!Array.isArray(row.cells)||!row.cells.length||row.cells.length>max_columns)throw Error('Invalid pivot index or cells: '+name);
    indices.add(row.index);
    const seen=new Set<unknown>();
    for(const cell of row.cells){
     if(!Array.isArray(cell)||cell.length!==2||cell[0]==null||seen.has(cell[0]))throw Error('Invalid or duplicate pivot column: '+name);
     seen.add(cell[0]);keys.add(cell[0]);
     if(keys.size>max_columns)throw Error('Pivot columns exceed max_columns ('+max_columns+'), got '+keys.size);
     decoded.push(decodeRemoteRow(name,wire,{[index]:row.index,[columns]:cell[0],[values]:cell[1]},decoded.length+1));
    }
   }
   const rows=attachTableCounts(decoded,total);
   acquisitions.push({binding:name,kind:'remote',parameters,startedAt,elapsedMillis:performance.now()-start,rowCount:packed.length});
   return {rows,total,fetchedCount:packed.length,viewport};
  }
  if(result.rows.length>result.max_rows||result.rows.length>viewport.limit||result.rows.length!==Math.min(viewport.limit,Math.max(0,total-viewport.offset)))throw Error('Model transform contradicts published viewport total row count: '+name);
  const fields=wire.fields!;
  for(const row of result.rows)if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).length!==expected.length||Object.keys(row).some(key=>!Object.hasOwn(fields,key)))throw Error('Model result Schema does not match the published fields: '+name);
  const rows=attachTableCounts(result.rows.map((row,index)=>decodeRemoteRow(name,wire,row,index+1)),total);
  acquisitions.push({binding:name,kind:'remote',parameters,startedAt,elapsedMillis:performance.now()-start,rowCount:rows.length});
  return {rows,total,fetchedCount:rows.length,viewport};
 }
 async function remote(name:string,parameters:unknown[]):Promise<SqlRow[]>{
  const b=p.bindings.get(name)!,bound=b.result?.maxRows;
  if(bound===undefined||!Number.isSafeInteger(bound)||bound<0||bound>MAX_RESULT_ROWS)throw Error('Remote execution requires a proven bound <= '+MAX_RESULT_ROWS+': '+name);
  const startedAt=new Date().toISOString(),start=performance.now();queries++;
  const result=await model!.execute(p.statement(name),parameters,b.includeTotal);
  const wire=b.result!.element;
  const expected=Object.entries(wire.fields!).map(([name,t])=>({name,...storage(t)}));
  if(!result||!Array.isArray(result.rows)||!Array.isArray(result.columns)||result.max_rows===undefined||!Number.isInteger(result.max_rows)||result.max_rows<0||result.max_rows>bound||result.columns.length!==expected.length||result.columns.some((c,i)=>c.name!==expected[i].name||c.type!==expected[i].type||c.nullable!==expected[i].nullable))throw Error('Model transform contradicts published type/bound: '+name);
  if(result.rows.length>bound||result.rows.length>result.max_rows)throw Error('Model result exceeds published row bound: '+name);
  if(b.pivot){
   const {index,columns,values,max_rows,max_columns}=b.pivot;
   const packed=result.pivot;
   if(!Array.isArray(packed)||max_rows===undefined||packed.length>max_rows||packed.length>result.max_rows||result.rows.length)throw Error('Invalid pivot payload: '+name);
   const indices=new Set<unknown>(),keys=new Set<unknown>(),rows:SqlRow[]=[];
   for(const row of packed){
    if(row.index==null||indices.has(row.index)||!Array.isArray(row.cells)||!row.cells.length||row.cells.length>max_columns)throw Error('Invalid pivot index or cells: '+name);
    indices.add(row.index);
    const seen=new Set<unknown>();
    for(const cell of row.cells){
     if(!Array.isArray(cell)||cell.length!==2||cell[0]==null||seen.has(cell[0]))throw Error('Invalid or duplicate pivot column: '+name);
     seen.add(cell[0]);keys.add(cell[0]);
     if(keys.size>max_columns)throw Error('Pivot columns exceed max_columns ('+max_columns+'), got '+keys.size);
     rows.push(decodeRemoteRow(name,b.result!.element,{[index]:row.index,[columns]:cell[0],[values]:cell[1]},rows.length+1));
    }
   }
   acquisitions.push({binding:name,kind:'remote',parameters,startedAt,elapsedMillis:performance.now()-start,rowCount:packed.length});
   attachTableCounts(rows,rows.length);
   return rows;
  }
  if(result.pivot!==undefined)throw Error('Unexpected pivot payload: '+name);
  if(result.boundaryTie!==undefined){
   const bt=result.boundaryTie;
   if(!bt||typeof bt.tied!=='boolean'||!Number.isSafeInteger(bt.rank)||bt.rank<1||!Array.isArray(bt.keys))throw Error('Model transform contradicts published boundary tie contract: '+name);
   tableBoundaryTies.set(name,bt);
  }
  const fields=wire.fields!;
  for(const row of result.rows)if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).length!==expected.length||Object.keys(row).some(key=>!Object.hasOwn(fields,key)))throw Error('Model result Schema does not match the published fields: '+name);
  const rows=attachBoundaryTie(attachTableCounts(result.rows.map((row,index)=>decodeRemoteRow(name,wire,row,index+1)),result.rows.length),tableBoundaryTies.get(name));
  acquisitions.push({binding:name,kind:'remote',parameters,startedAt,elapsedMillis:performance.now()-start,rowCount:rows.length});
  return rows;
 }
 function decodeRemoteRow(name:string,element:Type,row:SqlRow,rowNumber:number):SqlRow {
  const binding=p.bindings.get(name)!;
  return Object.fromEntries(Object.entries(element.fields!).map(([column,type])=>{
   const raw=row[column];
   try{
    if(raw===null&&type.kind!=='option')throw new TypeError('Unexpected NULL');
    return [column,convert(type,raw,'decode')];
   }catch(error){
    // The marker names the source dimension, which may differ from the projected column.
    if(present(type).codec?.variants&&typeof raw==='string'&&/^!unmapped:[A-Za-z_][A-Za-z0-9_]*$/u.test(raw)){
     const diagnostic:Diagnostic={
      at:binding.at,asset:binding.owner??name,stage:'runtime',code:'remote-result-unmapped-enum',
      message:`远端结果含未映射的枚举值（远端结果第 ${rowNumber} 行，列 "${column}"）`,
      reason:`该列的源值缺少映射，模型预期 ${show(type)}`,
      suggestion:'请核对该列的源数据值与模型发布的枚举映射，修正数据或模型后再提交'
     };
     // A codec exception may contain the raw value. Keep it out of the public error chain.
     throw Object.assign(new Error(renderDiagnostics(p.source,[diagnostic],'SubmitFailed')),{diagnostics:[diagnostic]});
    }
    const actual=raw===null?'NULL':Array.isArray(raw)?'array':typeof raw;
    const location=binding.at;
    throw new Error(renderDiagnostics(p.source,[{
     at:location,asset:binding.owner??name,stage:'runtime',code:'remote-result-type-mismatch',
     message:`预期数据类型失配（远端结果第 ${rowNumber} 行，列 "${column}"）`,
     reason:`模型预期 ${show(type)}，远端返回 ${actual}`,
     suggestion:'核对模型字段的可空性和远端结果编码'
    }],'SubmitFailed'),{cause:error});
   }
  }));
 }
 function encodeValue(t:Type|undefined,v:any):any {
  if(v===null||!t)return v;
  if(t.kind==='option')return encodeValue(t.inner,unwrapOption(v));
  return t.codec?t.codec.encode(v):typeof v==='boolean'?Number(v):v;
 }
 function convert(t:Type,v:any,mode:'parse'|'decode'):any {
  if(t.kind==='option')return v===null?null:convert(t.inner!,v,mode);
  if(t.codec)return t.codec[mode](v);
  if(t.kind==='nominal')return convert(t.inner!,v,mode);
  if(t.kind==='schema'){
   if(v===null||typeof v!=='object'||Array.isArray(v))throw Error('Expected Schema row');
   if(mode==='parse'&&Object.keys(v).some(key=>!Object.hasOwn(t.fields!,key)))throw Error('Input/context Schema contains undeclared fields; check its contract again');
   return Object.fromEntries(Object.entries(t.fields!).map(([key,field])=>[key,convert(field,v[key],mode)]));
  }
  if(mode==='decode'&&t.name==='Bool'&&(v===0||v===1))v=Boolean(v);
  if(!validate(t,v))throw Error('Value violates '+(t.name??t.kind));return v;
 }
 function validate(t:Type,v:any):boolean {if(t.kind==='option')return v===null||validate(t.inner!,v);if(t.kind==='nominal')return validate(t.inner!,v);if(t.kind==='schema')return v!==null&&typeof v==='object'&&Object.entries(t.fields!).every(([k,t])=>Object.hasOwn(v,k)&&validate(t,v[k]));if(['Int','Instant','Duration','EpochMillis'].includes(t.name??''))return Number.isSafeInteger(v);if(t.name==='Float')return typeof v==='number'&&Number.isFinite(v);if(t.name==='Bool')return typeof v==='boolean';if(t.name==='Rfc3339')return typeof v==='string'&&/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(v)&&Number.isFinite(Date.parse(v));return typeof v==='string';}
 const pure=createPure(p.types,p.host?.functions);
 const schedule=scheduler(module,{
  pure,
  prepare(dependencies){
   // A total may be evaluated before its sibling page. Choose the first
   // same-source window without reading inputs, running queries or binding rows.
   for(const id of dependencies){
    const node=module.manifest.nodes[id];
    if(node.kind!=='query'||!node.view)continue;
    const owner=p.bindings.get(node.plan)?.owner??node.plan;
    if(activePages.has(owner))continue;
    const {offset,windowSize}=module.manifest.views[node.view].state;
    activePages.set(owner,{limit:windowSize.initial,offset:offset.initial});
   }
  },
  failure:throwBindingDiagnostic,
  read(id,scope,key){
   if(scope==='context'){
    if(key==='Now')return convert(sharedTypes.Instant,context?.epochMillis,'parse');
    if(key==='ClientTz')return convert(sharedTypes.TimeZone,context?.timeZone,'parse');
   }
   if(scope==='inputs'){
    if(offline&&!Object.hasOwn(inputs,key))throw new DeferredParameter([key]);
    const b=p.bindings.get(key);
    if(!b||!Object.hasOwn(inputs,key))throw Error('Missing input '+key);
    try{return convert(b.type,inputs[key],'parse');}
    catch(error){throw Error('Invalid input '+key+': '+(error as Error).message);}
   }
   throw Error('Unsupported read '+scope+'.'+key+' in '+id);
  },
  async query(id,name,parameters){
   const b=p.bindings.get(name);
   if(!b||b.kind!=='model'||b.planId!==name||!b.result)throw Error('Undeclared query plan: '+name);
   if(offline)throw new DeferredParameter([id]);
   if(b.viewport){
    const owner=b.owner??name;
    const node=module.manifest.nodes[id];
    if(node.kind!=='query'||node.demand!=='total')throw Error('Missing viewport consumer: '+id);
    const slice=activePages.get(owner)??{limit:b.viewport.default_limit,offset:0};
    return (await remoteViewport({plan:name,bindings:parameters},slice)).total;
   }
   const rows=await remote(name,parameters);
   if(!b.pivot&&rows.length<(b.result.minRows??0))throw Error('Model transform contradicts published minimum row count: '+name);
   if(b.type.kind==='option'){
    if(rows.length>1)throw Error('Model transform contradicts optional row contract: '+name);
    return pure.call('into_opt',[rows]);
   }
   if(b.type.kind==='schema'){
    if(rows.length!==1)throw Error('Model transform contradicts published exact single-row contract: '+name);
    return rows[0];
   }
   if(b.type.kind==='scalar'){
    if(rows.length!==1||!Number.isSafeInteger(rows[0].count)||Number(rows[0].count)<0)throw Error('Model transform contradicts published scalar count contract: '+name);
    return rows[0].count;
   }
   return rows;
  },
  publish(id,v){
   const b=p.bindings.get(id);
   if(b?.kind==='value'&&b.type.kind==='table'&&!b.type.evidence){
    const bound=b.result?.maxRows;
    if(!Array.isArray(v)||bound===undefined||bound>MAX_RESULT_ROWS||v.length>bound)throw Error('Invalid materialized table: '+id);
    v=attachTableCounts(v.map(row=>convert(b.type.inner!,row,'parse')),v.length);
   }
   if(b&&!b.internal&&b.kind!=='tree'&&!b.viewport)cache.set(id,v);
   return v;
  },
 });
 async function preview(id:string){
  const spec=module.manifest.plans[id];
  if(!spec)throw Error('Missing query preview: '+id);
  return mapSeq(spec.parameters,async param=>{
   const [source,...keys]=param.name.split('.');
   if(param.field)keys.push(param.field);
   try{
    let value=await schedule.demand(source);
    for(const key of keys)value=pure.field(value,key);
    return value;
   }catch(error){if(error instanceof DeferredParameter)return error;throw error;}
  });
 }
 async function binding(name:string):Promise<any>{
  if(cache.has(name))return cache.get(name);
  const result=await schedule.demand(name);
  if(p.bindings.get(name)?.kind!=='tree')return result;
  const previous=dataScope;dataScope=name===p.answer?'answer':'reports/'+name;
  try{
   const rendered=await render(await treeRoot(result));cache.set(name,rendered);return rendered;
  }finally{dataScope=previous;}
 }
 function throwBindingDiagnostic(name:string,error:unknown):never {
   if(error instanceof DeferredParameter)throw error;
   const message=(error as Error).message,b=p.bindings.get(name);
   if(!b||/^(SubmitFailed|CheckFailed)\n/.test(message))throw error;
   const contract=/Model (transform contradicts|result exceeds|result Schema does not match)|projection does not match|contract changed|no such function:|Unsupported SQL (function|expression)/i.test(message);
   const at=b.pivotAt??b.at;
   const input=module.manifest.nodes[name]?.reads.includes('inputs.'+name);
   throw Error(renderDiagnostics(p.source,[{at,message,stage:'runtime',asset:b.owner??name,code:contract?'runtime-contract':input?'runtime-input':'runtime-value',...(contract?{reason:'运行实现或结果违背检查期已证明的契约',suggestion:'核对模型及宿主版本并修复实现；不要通过放宽类型或上界掩盖此错误'}:input?{reason:'运行期输入不符合声明的类型或编码',suggestion:'核对输入字段、业务类型编码及可空性；不要修改 Schema 来掩盖错误值'}:{})}],'SubmitFailed'));
 }
 async function tableCounts(name:string):Promise<{fetched_count:number;total_count:number}>{
  const rows=await binding(name),fetched_count=rows.length;
  return {fetched_count,total_count:(rows as any)[TABLE_COUNTS]?.total_count??fetched_count};
 }
 // The generated sequence already contains only the selected branches. Join
 // evaluated attributes to presentation metadata without evaluating expressions.
 async function treeRoot(result:unknown,answer=false,initial=true):Promise<Component> {
  const figures:Component[]=[];
  if(!Array.isArray(result)||result.length!==1)throw Error('Expected a single tree root');
  function component(item:any):Component {
   if(typeof item==='string')return {text:item,at:0,name:'',attrs:{},children:[],viewId:'',sources:{},refPath:[],checkedFields:{}};
   const meta=p.presentation?.get(item.at);
   const {data,nodes,spec,...options}=item.attrs;
   const sources=new Map<string,string>();
   const keys=Object.keys(item.attrs).filter(k=>k==='data'||k==='nodes');
   keys.forEach((key,i)=>sources.set(key,item.inputs[i].source));
   const n:Component={checkedFields:{},at:meta?.at??item.at,name:item.name,attrs:item.attrs,viewId:item.viewId,
    instanceKey:item.instanceKey,refPath:item.refPath??[],resolvedType:meta?.resolvedType,sources:Object.fromEntries(sources),children:item.children.map(component)};
   if(item.name==='UseReport')n.sources.ref=item.inputs[0].source;
   if(!sources.has('data'))return n;
   const source=sources.get('data')!,binding=p.bindings.get(source);
   if(!binding?.type.inner?.fields)throw Error('Missing presentation layout: '+source);
   const row=binding.type.inner,fields={...row.fields};
   const {value_labels,...config}=spec??options;
   n.checkedSpec=config;n.checkedFields=fields;n.checkedValueLabels=value_labels;
   const paths:string[][]=[];
   for(const key of [...(config.columns??[]),config.x,config.value,config.series,config.category]){
    if(typeof key!=='string'||!key.includes('.')||Object.hasOwn(fields,key))continue;
    const path=key.split('.');fields[key]=projectionType(row,path);paths.push(path);
   }
   n.checkedPaths=paths;
   if(binding.pivot&&item.name!=='Table'){
    const {index,columns,values}=binding.pivot;
    Object.assign(config,{x:index,series:columns,value:values});
   }
   if(item.name==='Table'){
    for(const [key,{factor,unit}] of Object.entries(config.scales??{}) as [string,{factor:number;unit:string}][]){
     const field=fields[key],scaled={...present(field),presentation:{multiplier:factor,suffix:' '+unit}};
     fields[key]=field.kind==='option'?{...field,inner:scaled}:scaled;
    }
    delete config.scales;
    const sort=binding.sortHeader;
    if(sort&&(config.columns??Object.keys(fields)).includes(sort.key))n.checkedSortHeader={column:sort.key,direction:sort.direction};
   }
   if(binding.viewport){
    if(data.plan!==source)throw Error('Missing viewport declaration: '+item.viewId);
    n.zoom=item.inputs[keys.indexOf('data')].zoom===true;
    consumers.set(n,schedule.page(data,item.viewId));
   }
   figures.push(n);
   return n;
  }
  const root=component(result[0]);
  for(const n of figures){
   if(answer)registerWidget(n);
   if(initial&&consumers.has(n))pages.set(n,await materialize(n));
  }
  return root;
 }
 type FigureNumbers={charts:number;tables:number};
 const answerNumbers:FigureNumbers={charts:0,tables:0};
 const figureLabel=(kind:'chart'|'table',numbers:FigureNumbers)=>kind==='table'?'表 '+(++numbers.tables):'图 '+(++numbers.charts);
 const answerWidgets:AnswerWidgetMeta[]=[];
 const consumers=new WeakMap<Component,ReturnType<typeof schedule.page>>();
 const pages=new WeakMap<Component,Awaited<ReturnType<typeof materialize>>>();
 const widgets=new Map<string,Component>(),instances=new Map<string,Component>();
 const serial={table:0,chart:0};
 function instanceKey(view:string,key?:string){return JSON.stringify([view,key??null]);}
 function registerWidget(n:Component){
  const kind=n.name==='Table'?'table':'chart';
  n.widgetId=kind+'-'+(++serial[kind]);
  widgets.set(n.widgetId,n);
  if(instances.has(instanceKey(n.viewId,n.instanceKey)))throw Error('Duplicate widget instance: '+n.viewId);
  instances.set(instanceKey(n.viewId,n.instanceKey),n);
 }
 const tieKeyLabelFor=(n:Component,key:string):string=>{
  const rawSpec=n.checkedSpec;
  const tableLabel=rawSpec?.labels&&Object.hasOwn(rawSpec.labels,key)?rawSpec.labels[key]:undefined;
  if(typeof tableLabel==='string'&&tableLabel.trim())return tableLabel.trim();
  if(rawSpec?.value===key&&typeof rawSpec.value_label==='string'&&rawSpec.value_label.trim())return rawSpec.value_label.trim();
  if(rawSpec?.x===key&&typeof rawSpec.x_label==='string'&&rawSpec.x_label.trim())return rawSpec.x_label.trim();
  if(rawSpec?.y===key&&typeof rawSpec.y_label==='string'&&rawSpec.y_label.trim())return rawSpec.y_label.trim();
  if(Array.isArray(rawSpec?.metrics)){
   const matched=rawSpec.metrics.find((m:any)=>m?.value===key&&typeof m.label==='string'&&m.label.trim());
   if(matched)return matched.label.trim();
  }
  if(Array.isArray(rawSpec?.series)){
   const matched=rawSpec.series.find((s:any)=>s?.value===key&&typeof s.label==='string'&&s.label.trim());
   if(matched)return matched.label.trim();
  }
  return key;
 };
 function viewportSummary(fetched:number,total:number,offset:number):string{
  return offset===0
   ?(fetched<total?`共 ${total} 条，展示前 ${fetched} 条`:`共 ${total} 条`)
   :(fetched>0?`共 ${total} 条，展示第 ${offset+1}–${offset+fetched} 条`:`共 ${total} 条（第 ${offset+1} 条起无数据）`);
 }
 function isNumericFieldType(field:Type|undefined):boolean{
  const type=field?.kind==='option'?field.inner:field;
  if(type?.kind==='scalar'&&(type.name==='Int'||type.name==='Float'))return true;
  if(type?.presentation)return true;
  return false;
 }
 function tableColumn(label:string,type:Type):TablePayload['columns'][number]{
  return isNumericFieldType(type)?{label,align:'right'}:{label};
 }
 function plainTablePayload(rows:SqlRow[],spec:any,fields:Record<string,Type>):TablePayload{
  const columns:string[]=spec.columns??Object.keys(fields);
  const labels:Record<string,string>=spec.labels??{};
  const cell=(row:SqlRow,key:string)=>{
   const mapping=Object.hasOwn(spec.value_labels??{},key)?spec.value_labels[key]:undefined;
   const input=Object.hasOwn(row,key)?row[key]:readProjection(row,key.split('.'));
   const identity=input&&typeof input==='object'&&'tag' in input?display(input):input;
   const value=mapping?.entries.find(([k]:[unknown,string])=>k===identity)?.[1]
    ??mapping?.fallback??presented(fields[key],input,spec.precision,spec.formats?.[key]);
   return value==null?'':display(value);
  };
  return {columns:columns.map(key=>tableColumn(labels[key]??key,fields[key])),
   rows:rows.map(row=>columns.map(key=>cell(row,key)))};
 }
 function isInstantFieldType(field:Type|undefined):boolean{
  const type=field?.kind==='option'?field.inner:field;
  return type?.name==='Instant'||['EpochMillis','DateTimeUtc','DateTimeTz'].includes(type?.modelLogical??'');
 }
 function cleanSvgFallback(svg:string):string{
  return svg
   .replace(/<\?xml[\s\S]*?\?>/gi,'')
   .replace(/<!DOCTYPE[\s\S]*?>/gi,'')
   .replace(/<script[\s\S]*?<\/script>/gi,'')
   .replace(/\son[a-z]+\s*=\s*"[^"]*"/gi,'')
   .replace(/\son[a-z]+\s*=\s*'[^']*'/gi,'')
   .replace(/(href|xlink:href)\s*=\s*"(?!#)[^"]*"/gi,'')
   .replace(/(href|xlink:href)\s*=\s*'(?!#)[^']*'/gi,'')
   .replace(/<svg([^>]*?)\swidth="[^"]*"/i,'<svg$1')
   .replace(/<svg([^>]*?)\sheight="[^"]*"/i,'<svg$1')
   .replace('<svg','<svg class="chart" preserveAspectRatio="xMidYMid meet"');
 }
 function formatReportTimestamp(iso:string,captured:any):string{
  const tz=typeof captured?.timeZone==='string'&&captured.timeZone.trim()?captured.timeZone.trim():'UTC';
  try{
   const date=new Date(iso);
   if(!Number.isFinite(date.getTime()))return iso;
   const parts=new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).formatToParts(date);
   const get=(k:string)=>parts.find(part=>part.type===k)?.value??'';
   return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')} (${tz})`;
  }catch{return iso;}
 }
 function buildReportDocument(name:string,report:{title?:string;page?:'scroll'|'portrait'|'landscape';pages?:string[];html:string}):string{
  const json=(v:unknown)=>JSON.stringify(v).replaceAll('<','\\u003c');
  const captured=context??null;
  const archive={version:1,context:{run:runId,batch:runId,sourceHash:p.sourceDigest,startedAt,model:p.modelContractId?{hash:p.modelImplementationId,domain:p.modelContractId}:null,captures:[{binding:'context',at:{line:1,column:1},value:captured},{binding:'input',at:{line:1,column:1},value:inputs}],acquisitions}};
  const source=p.source.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const titleText=html(report.title??name);
  const tsText=html(formatReportTimestamp(startedAt,captured));
  const topbar='<div class="report-topbar"><span class="report-eyebrow">分析报告</span><span class="report-meta">'+tsText+'</span></div>';
  const mode=report.page??'scroll';
  if((mode==='portrait'||mode==='landscape')&&Array.isArray(report.pages)){
   const total=report.pages.length;
   const pageSections=report.pages.map((rawPage,i)=>{
    let body=rawPage;
    if(i===0&&!/^\s*<h[123][\s>]/i.test(body))body='<h1>'+titleText+'</h1>'+body;
    const footer='<footer class="report-page-footer"><span class="report-page-doc">'+titleText+'</span><span class="report-page-meta">'+(i===total-1?'生成时间 '+tsText+' · ':'')+'第 '+(i+1)+' / '+total+' 页</span></footer>';
    return '<section class="report-page" data-page="'+(i+1)+'">'+(i===0?topbar:'')+'<div class="report-page-body">'+body+'</div>'+footer+'</section>';
   }).join('');
   const pageMargin=mode==='landscape'?'10mm':'12mm';
   const printRule='\n@media print { @page { size: A4 '+mode+'; margin: '+pageMargin+'; } }';
   return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+titleText+'</title><style>'+(p.host?.reportStyle??'')+printRule+'</style></head><body><main class="report-deck report-page-'+mode+'">'+pageSections+'</main>\n<script type="text/plain" id="dari-source">'+source+'</script>\n<script type="application/json" id="dari-context">'+json(archive)+'</script></body></html>';
  }
  const hasLeadingH1=/^<article(?:\s[^>]*)?>\s*<h1[\s>]/i.test(report.html);
  const header=hasLeadingH1?topbar:'<header class="report-header">'+topbar+'<h1>'+titleText+'</h1></header>';
  const footer='<footer class="report-footer"><span>生成时间 '+tsText+'</span><span>内含分析源码与执行上下文归档</span></footer>';
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+titleText+'</title><style>'+(p.host?.reportStyle??'')+'</style></head><body><main class="report-sheet">'+header+report.html+footer+'</main>\n<script type="text/plain" id="dari-source">'+source+'</script>\n<script type="application/json" id="dari-context">'+json(archive)+'</script></body></html>';
 }
 async function renderPaginatedReport(n:Component,numbers:FigureNumbers):Promise<string[]>{
  const buckets:string[][]=[[]];
  const pushChild=async(c:Component):Promise<void>=>{
   if(c.text!==undefined){buckets[buckets.length-1].push(html(c.text));return;}
   if(c.name==='hr'){buckets.push([]);return;}
   buckets[buckets.length-1].push(await reportNode(c,numbers));
  };
  for(const child of n.children)await pushChild(child);
  const pages=buckets.map(parts=>parts.join(''));
  const nonEmpty=pages.length>1?pages.filter(page=>page.trim()!==''):pages;
  return nonEmpty.length?nonEmpty:[''];
 }
 function addHtmlClass(attrStr:string,cls:string):string{
  if(/\bclass="([^"]*)"/i.test(attrStr))return attrStr.replace(/\bclass="([^"]*)"/i,(_,prev)=>'class="'+prev+' '+cls+'"');
  return ' class="'+cls+'"'+attrStr;
 }
 function enhanceReportTableHtml(rawTable:string,classes:string[],isPivot:boolean):string{
  const withTableClass=rawTable.replace(/<table(?=\s|>)/i,'<table class="'+classes.join(' ')+'"');
  return withTableClass.replace(/<tbody>([\s\S]*?)<\/tbody>/i,(_,tbody:string)=>{
   const rowMatches=[...tbody.matchAll(/<tr([^>]*)>([\s\S]*?)<\/tr>/gi)];
   if(!rowMatches.length)return '<tbody>'+tbody+'</tbody>';
   const rows=rowMatches.map(m=>({
    attrs:m[1],
    cells:[...m[2].matchAll(/<td([^>]*)>([\s\S]*?)<\/td>/gi)].map(c=>({attrs:c[1],inner:c[2]})),
   }));
   const colCount=Math.max(0,...rows.map(r=>r.cells.length));
   for(let colIdx=0;colIdx<colCount;colIdx++){
    const isNumeric=classes.includes('num-col-'+(colIdx+1))||(isPivot&&colIdx>=1&&classes.includes('pivot-num'));
    if(!isNumeric)continue;
    let suffix:string|undefined;
    let maxFrac=0;
    let valid=true;
    let count=0;
    const parsed=rows.map(r=>{
     const cell=r.cells[colIdx];
     if(!cell)return null;
     const text=cell.inner.trim();
     if(!text)return null;
     const match=/^(-?\d+)(?:\.(\d+))?(.*)$/.exec(text);
     if(!match||match[3].includes('<')){valid=false;return null;}
     count++;
     if(suffix===undefined)suffix=match[3];
     else if(suffix!==match[3]){valid=false;return null;}
     const frac=match[2]??'';
     if(frac.length>maxFrac)maxFrac=frac.length;
     return {intPart:match[1],frac,sfx:match[3]};
    });
    if(valid&&count>1&&maxFrac>0&&maxFrac<=4){
     rows.forEach((r,rowIdx)=>{
      const p=parsed[rowIdx];
      if(p&&p.frac.length<maxFrac)r.cells[colIdx].inner=p.intPart+'.'+p.frac.padEnd(maxFrac,'0')+p.sfx;
     });
    }
   }
   const canGroup=!isPivot&&rows.length>=4&&!classes.includes('num-col-1')&&!classes.includes('mono-col-1');
   const hasConsecutiveRepeat=canGroup&&rows.some((r,i)=>i>0&&r.cells[0]&&rows[i-1].cells[0]&&r.cells[0].inner.trim()!==''&&r.cells[0].inner===rows[i-1].cells[0].inner);
   let prevFirst:string|null=null;
   const renderedRows=rows.map((r,rowIdx)=>{
    let rowAttrs=r.attrs;
    if(hasConsecutiveRepeat&&r.cells[0]){
     const key=r.cells[0].inner;
     if(key.trim()!==''&&key===prevFirst){
      r.cells[0].attrs=addHtmlClass(r.cells[0].attrs,'group-repeat');
     }else{
      r.cells[0].attrs=addHtmlClass(r.cells[0].attrs,'group-lead');
      if(rowIdx>0)rowAttrs=addHtmlClass(rowAttrs,'group-start');
     }
     prevFirst=key;
    }
    return '<tr'+rowAttrs+'>'+r.cells.map(c=>'<td'+c.attrs+'>'+c.inner+'</td>').join('')+'</tr>';
   }).join('');
   return '<tbody>'+renderedRows+'</tbody>';
  });
 }
 async function reportNode(n:Component,numbers:FigureNumbers):Promise<string> {
  if(n.text!==undefined)return html(n.text);
  const attrs=n.attrs;
  if(n.name==='UseValue'){
   const reference=n.refPath.join('.');
   const shown=await componentValue(n);recordValue(n,shown);
   const title=reference;
   return '<span class="dari-ref" data-dari-ref="'+html(reference)+'" title="'+html(title)+'">'+html(shown)+'</span>';
  }
  if(n.checkedSpec||n.name==='ColumnChart'){
   const figure=await renderChart(n,undefined,{suppressTitle:true});
   const label=figureLabel(figure.kind,numbers);recordData((figure.kind==='table'?'tables/':'figures/')+(figure.kind==='table'?numbers.tables:numbers.charts),figure.dataText??(figure.kind==='table'?figure.content:''));
   const titleHtml=figure.title?'<span class="card-title">'+html(figure.title)+'</span>':'';
   if(figure.kind==='table'){
    const input=p.bindings.get(n.sources.data);
    const classes=['report-table'];
    if(input?.pivot){
     classes.push('pivot-table');
     const pFields=input.result?.element?.fields??{};
     if(isInstantFieldType(pFields[input.pivot.index]))classes.push('mono-col-1');
     else if(isNumericFieldType(pFields[input.pivot.index]))classes.push('num-col-1');
     if(isNumericFieldType(pFields[input.pivot.values]))classes.push('pivot-num');
    }else{
     const spec=await presentationSpec(n);
     const fields:Record<string,Type>=n.checkedFields??{};
     const columns:string[]=spec.columns??Object.keys(fields);
     columns.slice(0,24).forEach((col,idx)=>{
      if(isNumericFieldType(fields[col]))classes.push('num-col-'+(idx+1));
      else if(isInstantFieldType(fields[col]))classes.push('mono-col-'+(idx+1));
     });
    }
    const rawTable=figure.tableHtml??figure.html??'';
    const styledTableHtml=enhanceReportTableHtml(rawTable,classes,!!input?.pivot);
    const summaryHtml=figure.summary?'<p>'+html(figure.summary)+'</p>':'';
    return '<figure class="report-card report-table-card"><figcaption class="report-card-header"><span class="card-heading"><span class="item-no">'+label+'</span>'+titleHtml+'</span>'+summaryHtml+'</figcaption><div class="table-scroll">'+styledTableHtml+'</div></figure>';
   }
   const svg=p.host?.cleanChartSvg?p.host.cleanChartSvg(figure.content):cleanSvgFallback(figure.content);
   return '<figure class="report-card report-chart-card"><figcaption class="report-card-header"><span class="card-heading"><span class="item-no">'+label+'</span>'+titleHtml+'</span></figcaption><div class="report-chart-body">'+svg+'</div></figure>';
  }
  const extraAttrs=(exclude:string[])=>Object.entries(attrs).filter(([key])=>!exclude.includes(key)).map(([key,node]:[string,any])=>' '+key+'="'+html(node)+'"').join('');
  const mergedClass=(base:string)=>attrs.class?base+' '+String(attrs.class):base;
  const children=async()=>(await mapSeq(n.children,(c:Component)=>reportNode(c,numbers))).join('');
  if(n.name==='Grid'){
   const cols=Number(attrs.cols??2);
   return '<div class="'+html(mergedClass('report-grid report-grid-'+cols))+'"'+extraAttrs(['cols','class'])+'>'+(await children())+'</div>';
  }
  if(n.name==='Kpi'){
   return '<div class="'+html(mergedClass('report-kpi'))+'"'+extraAttrs(['label','note','class'])+'><div class="report-kpi-label">'+html(attrs.label)+'</div><div class="report-kpi-value">'+(await children())+'</div>'+(attrs.note?'<div class="report-kpi-note">'+html(attrs.note)+'</div>':'')+'</div>';
  }
  if(n.name==='Note'){
   return '<aside class="'+html(mergedClass('report-note'))+'"'+extraAttrs(['title','class'])+'>'+(attrs.title?'<div class="report-note-title">'+html(attrs.title)+'</div>':'')+(await children())+'</aside>';
  }
  const tag=n.name==='Report'?'article':n.name;
  const attributes=extraAttrs(n.name==='Report'?['title','page']:[]);
  return '<'+tag+attributes+'>'+(await children())+(['br','hr'].includes(tag)?'':'</'+tag+'>');
 }
 function presented(t:Type|undefined,v:any,digits?:number,format?:TimeFormat):any {
  if(t?.kind==='option')return presented(t.inner,unwrapOption(v),digits,format);
  const labels=t?.codec?.variantLabels;
  if(labels&&v!=null&&Object.hasOwn(labels,display(v)))return labels[display(v)];
  return p.host?.formatValue?p.host.formatValue(t,v,digits,format):formatValue(t,v,digits,format);
 }
 async function presentationSpec(n:Component,page?:SqlRow[]):Promise<any> {
  const spec={...n.checkedSpec};
  const sort=n.checkedSortHeader;
  const defaults=Object.entries((n.checkedFields??{}) as Record<string,Type>).flatMap(([key,type])=>{
   const labels=(type.kind==='option'?type.inner:type)?.codec?.variantLabels;
   return labels&&Object.keys(labels).length?[[key,{entries:Object.entries(labels)}]]:[];
  });
  if(defaults.length)spec.value_labels=Object.fromEntries(defaults);
  if(n.checkedValueLabels){
   spec.value_labels={...spec.value_labels,...Object.fromEntries(await mapSeq(Object.entries(n.checkedValueLabels),async([key,config])=>{
    const {lookup,fallback}=config as any;
    const {entries,keyColumn='value',labelColumns}=lookup??config;
    const rows=Array.isArray(entries)?entries:page??[];
    const unwrapText=(cell:unknown):string|undefined=>{
     const inner=unwrapOption(cell);
     return inner==null||inner===''?undefined:String(inner);
    };
    const labels=new Map<unknown,string>();
    for(const row of rows){
     const input=row[keyColumn];
     const labelKey=input&&typeof input==='object'&&typeof input.tag==='string'?display(input):input;
     const text=labelColumns?.length
      ?labelColumns.map((column:string)=>unwrapText(row[column])).filter((s:string|undefined):s is string=>s!==undefined).join(' / ')
      :String(row.label);
     if(labels.has(labelKey)){
      if(labels.get(labelKey)!==text)throw Error('Duplicate display label key for '+key);
      continue;
     }
     labels.set(labelKey,text);
    }
    return [key,{fallback,entries:[...labels]}];
   }))};
  }
  if(sort)spec.labels={...spec.labels,[sort.column]:(spec.labels?.[sort.column]??sort.column)+(sort.direction==='asc'?' ↑':' ↓')};
  return spec;
 }
 async function componentValue(n:Component):Promise<any> {
  const attrs=n.attrs;
  const format=attrs.format;
  return presented(n.resolvedType,attrs.ref,attrs.precision,
   format?{time_zone:format.time_zone,date_style:format.date_style?.tag??format.date_style}:undefined);
 }
 function mappedLabel(mapping:{entries:[unknown,string][];fallback?:string}|undefined,rawValue:unknown):string|undefined{
  if(!mapping)return undefined;
  const identity=rawValue&&typeof rawValue==='object'&&'tag' in rawValue?display(rawValue):rawValue;
  return mapping.entries.find(([k])=>k===identity)?.[1]??mapping.fallback;
 }
 // SQL orders only the cells present in each row. Reconstruct the global
 // order from the checked column, including sparse and integer-backed enums.
 function orderedKeys<T>(values:Iterable<T>,type:Type,read:(value:T)=>unknown):T[]{
  const scalar=type.kind==='option'?type.inner!:type;
  const order=scalar.codec?.order;
  const ranks=new Map(order?.map((name,i)=>[name,i]));
  const numeric=['Int','Float','EpochMillis'].includes(storage(scalar).type);
  const entries=Array.from(values);
  if(!ranks.size&&!numeric)return entries.sort((a,b)=>Buffer.compare(Buffer.from(String(read(a))),Buffer.from(String(read(b)))));
  const rank=(value:T)=>{
   const key=read(value);
   const n=ranks.size?ranks.get(String(key)):Number(key);
   if(n===undefined||!Number.isFinite(n))throw Error('Invalid pivot series key '+String(key));
   return n;
  };
  return entries.map(value=>({value,key:rank(value)})).sort((a,b)=>a.key-b.key).map(item=>item.value);
 }
 function pivotLabels(rows:SqlRow[],column:string,index:string,type:Type,labelMapping?:{entries:[unknown,string][];fallback?:string}):Map<string,string>{
  const labels=new Map<string,string>(),used=new Set([index]);
  const distinct=new Map(rows.map(row=>[JSON.stringify(row[column]),row[column]]));
  const axis=(value:unknown)=>value&&typeof value==='object'&&'tag' in value?value.tag:encodeValue(type,value);
  for(const [key,value] of orderedKeys(distinct,type,entry=>axis(entry[1]))){
   const label=mappedLabel(labelMapping,value)??display(value);
   let unique=label;
   for(let suffix=2;used.has(unique);suffix++)unique=label+' ('+suffix+')';
   labels.set(key,unique);used.add(unique);
  }
  return labels;
 }
 function tableStatistics(n:Component,rows:SqlRow[]):string {
  if(!rows.length)return '';
  const fields:Record<string,Type>=n.checkedFields;
  const spec=n.checkedSpec;
  const lines:string[]=[];
  for(const key of spec.columns??Object.keys(fields)){
   const field=fields[key];
   const type=field?.kind==='option'?field.inner:field;
   if(type?.kind!=='scalar'||(type.name!=='Int'&&type.name!=='Float'))continue;
   if(n.checkedValueLabels?.[key]||spec.scales?.[key]||type.presentation)continue;
   const values=rows.map(row=>readProjection(row,key.split('.'))).filter(value=>value!=null);
   if(!values.every(Number.isFinite))continue;
   const zeros=values.filter(value=>value===0).length;
   const stats=[`非空 ${values.length}`,`零值 ${zeros}`,`非零 ${values.length-zeros}`];
   if(values.length){
    stats.push(`最小 ${Math.min(...values)}`,`最大 ${Math.max(...values)}`);
    if(type.name==='Int'&&values.every(Number.isSafeInteger)){
     const sum=values.reduce((total:bigint,value:number)=>total+BigInt(value),0n);
     stats.push(`合计 ${sum}`);
    }else if(type.name==='Float'){
     const sum=values.reduce((total:number,value:number)=>total+value,0);
     if(Number.isFinite(sum))stats.push(`合计约 ${Number(sum.toPrecision(12))}`);
    }
   }
   lines.push('- '+md(spec.labels?.[key]??key)+'　'+stats.join('，'));
  }
  return lines.length?'\n\n仅统计已展示的 '+rows.length+' 行，按原始数值计算\n\n'+lines.join('\n'):'';
 }
 function overviewProfileBuckets(buckets:import('./model.ts').OverviewBucket[],valueField:string,xField:string,isPivot:boolean,multiplier=1,axisFormatter?:(v:unknown)=>string|undefined):import('./host.ts').ChartOverviewProfileBucket[]{
  const scale=(v:number|null)=>v===null||!Number.isFinite(v)?null:Number((v*multiplier).toPrecision(12));
  return buckets.map(b=>{
   let min:number|null=null,avg:number|null=null,max:number|null=null,count=b.count;
   if(isPivot&&b.series){
    const stats=Object.values(b.series).filter(s=>s.count>0);
    if(stats.length){
     const mins=stats.map(s=>s.min).filter((v):v is number=>typeof v==='number');
     const maxs=stats.map(s=>s.max).filter((v):v is number=>typeof v==='number');
     const avgs=stats.map(s=>s.avg).filter((v):v is number=>typeof v==='number');
     min=mins.length?Math.min(...mins):null;
     max=maxs.length?Math.max(...maxs):null;
     avg=avgs.length?avgs.reduce((a,c)=>a+c,0)/avgs.length:null;
    }
   }else{
    const stat=b.metrics?.[valueField];
    if(stat){min=stat.min;avg=stat.avg;max=stat.max;count=stat.count||b.count;}
   }
   const rawFirst=isPivot?b.first_index:b.axis?.[xField]?.first;
   const rawLast=isPivot?b.last_index:b.axis?.[xField]?.last;
   const firstLabel=rawFirst!==undefined&&rawFirst!==null?(axisFormatter?axisFormatter(rawFirst):String(rawFirst)):undefined;
   const lastLabel=rawLast!==undefined&&rawLast!==null?(axisFormatter?axisFormatter(rawLast):String(rawLast)):undefined;
   return {firstPos:b.first_pos,lastPos:b.last_pos,min:scale(min),avg:scale(avg),max:scale(max),count,...(firstLabel!==undefined?{firstLabel}:{}),...(lastLabel!==undefined?{lastLabel}:{})};
  });
 }
 async function overviewChartSpec(n:Component,input:any){
  const spec=await presentationSpec(n);
  const fields=n.checkedFields as Record<string,Type>|undefined;
  const xField:string|undefined=input.pivot?input.pivot.index:(spec.x??spec.category);
  const valueField:string|undefined=input.pivot?input.pivot.values:spec.value;
  const seriesField:string|undefined=input.pivot?input.pivot.columns:spec.series;
  const xType=xField&&fields?.[xField]?(fields[xField].kind==='option'?fields[xField].inner:fields[xField]):undefined;
  const isTime=Boolean(xType&&(xType.name==='Instant'||xType.name==='LocalDate'||['EpochMillis','DateTimeUtc','DateTimeTz'].includes(xType.modelLogical??'')));
  const isTimeSeries=n.zoom===true;
  const isBar=n.name==='BarChart'||n.name==='GroupedBarChart';
  const valType=valueField&&fields?.[valueField]?(fields[valueField].kind==='option'?fields[valueField].inner:fields[valueField]):undefined;
  const isNumericVal=Boolean(input.pivot||(valType&&(valType.kind==='scalar'&&(valType.name==='Int'||valType.name==='Float')||valType.presentation||valType.inner?.kind==='scalar'&&(valType.inner.name==='Int'||valType.inner.name==='Float'))));
  const multiplier=valType?.presentation?.multiplier??1;
  const axisFormatter=xField&&fields?.[xField]&&isTime
   ?(v:unknown)=>{const s=presented(fields[xField],v,undefined,spec.formats?.[xField]);return s===undefined?undefined:String(s);}
   :undefined;
  return {spec,xField,valueField,seriesField,isTimeSeries,isBar,isNumericVal,multiplier,axisFormatter};
 }
 async function materialize(n:Component,state?:PageState){
  const consumer=consumers.get(n)!;
  const source=state?await consumer.refresh(state):consumer.initial;
  const input=p.bindings.get(source.plan)!;
  const requested={limit:source.state.windowSize,offset:source.state.offset};
  const ovSpec=await overviewChartSpec(n,input);
  const hasOverview=Boolean(input.viewport?.has_overview&&(ovSpec.isTimeSeries||(ovSpec.isBar&&ovSpec.valueField&&ovSpec.isNumericVal)));
  const maxLimit=input.viewport?.max_limit??100;
  let globalOv:Page|undefined;
  let activeOv:Page|undefined;
  let activeOffset=requested.offset,activeWindowSize=requested.limit;
  let overviewMode:'envelope'|'multi_mean'|null=null;
  let viewportData:Page;
  if(!input.viewport)throw Error('Missing viewport for '+source.plan);
  if(hasOverview&&ovSpec.isTimeSeries){
   globalOv=await remoteViewport(source,{limit:maxLimit,offset:0,mode:'overview',windowSize:0,buckets:80});
   const total=globalOv.total;
   const isDynamicInteractive=dataScope==='answer'&&Boolean(execution.interactiveAnswer);
   if(!state){
    if(isDynamicInteractive){
     activeWindowSize=Math.max(1,Math.min(maxLimit,total||maxLimit));
     activeOffset=Math.max(0,total-activeWindowSize);
    }else if(total>maxLimit){activeOffset=0;activeWindowSize=total;}
    else{activeOffset=0;activeWindowSize=Math.max(1,Math.min(maxLimit,total||maxLimit));}
   }else{
    activeOffset=Math.max(0,Math.min(requested.offset,Math.max(0,total-1)));
    activeWindowSize=Math.max(1,Math.min(requested.limit,Math.max(1,total-activeOffset)));
   }
   if(activeWindowSize>maxLimit&&total>maxLimit){
    overviewMode=input.pivot?'multi_mean':'envelope';
    activeOv=(activeOffset===0&&activeWindowSize>=total)
     ?globalOv
     :await remoteViewport(source,{limit:maxLimit,offset:activeOffset,mode:'overview',windowSize:activeWindowSize,buckets:80});
    viewportData=activeOv;
   }else{
    viewportData=await remoteViewport(source,{limit:Math.min(maxLimit,Math.max(1,activeWindowSize)),offset:activeOffset});
   }
  }else if(hasOverview&&ovSpec.isBar){
   const barLimit=Math.min(maxLimit,Math.max(1,activeWindowSize));
   viewportData=await remoteViewport(source,{limit:barLimit,offset:activeOffset});
   if(viewportData.total>barLimit||activeOffset>0){
    globalOv=await remoteViewport(source,{limit:maxLimit,offset:0,mode:'overview',windowSize:0,buckets:80});
   }
   activeWindowSize=barLimit;
  }else{
   const baseSlice=requested;
   viewportData=await remoteViewport(source,baseSlice);
   if(!state&&(n.name==='LineChart'||n.name==='AreaChart')&&viewportData.total>baseSlice.limit){
    viewportData=await remoteViewport(source,{limit:baseSlice.limit,offset:Math.max(0,viewportData.total-baseSlice.limit)});
   }
   activeOffset=viewportData.viewport.offset;
   activeWindowSize=viewportData.viewport.limit;
  }
  return {viewportData,activeOffset,activeWindowSize,globalOv,activeOv,overviewMode,hasOverview,ovSpec};
 }
 async function renderChart(n:Component,page=pages.get(n),renderOptions?:import('./host.ts').FigureRenderOptions):Promise<import('./host.ts').FigureOutput & {viewportOffset?:number;viewportWindowSize?:number;tablePayload?:TablePayload}> {
  const a=n.attrs;const ref=(key:string)=>n.sources[key];
  const input=p.bindings.get(ref('data'))!;
  const {viewportData,activeOffset=0,activeWindowSize=0,globalOv,activeOv,overviewMode,hasOverview}=page??{};
  const ovSpec=page?.ovSpec??await overviewChartSpec(n,input);
  const limit=presentationLimit(n.name,!!input.pivot);
  if(!viewportData){
   for(const key of ['data','nodes'])if(a[key]){const b=p.bindings.get(ref(key));if(b?.result?.maxRows===undefined||b.result.maxRows>limit||(!b.pivot&&(await binding(ref(key))).length>limit))throw Error('Presentation requires a proven and actual bound <= '+limit);}
  }else if(!overviewMode&&(viewportData.fetchedCount>viewportData.viewport.limit||viewportData.viewport.limit>input.viewport!.max_limit)){
   throw Error('Viewport presentation exceeds viewport bound');
  }
  const dataRows=async(name:string)=>viewportData&&name===ref('data')?viewportData.rows:await binding(name);
  const effectiveSummary=():string=>{
   if(!viewportData)return '';
   if(overviewMode){
    const bucketCount=activeOv?.overview?.length??0;
    const isFull=activeOffset===0&&activeWindowSize>=viewportData.total;
    const rangeText=isFull?'':`第 ${activeOffset+1}–${Math.min(viewportData.total,activeOffset+activeWindowSize)} 点，`;
    return overviewMode==='multi_mean'
     ?`共 ${viewportData.total} 个时间点，${rangeText}按 ${bucketCount} 桶聚合展示（各线均值）`
     :`共 ${viewportData.total} 点，${rangeText}按 ${bucketCount} 桶聚合展示（均值与极值包络）`;
   }
   return viewportSummary(viewportData.fetchedCount,viewportData.total,viewportData.viewport.offset);
  };
  const withTotal=async(figure:import('./host.ts').FigureOutput):Promise<import('./host.ts').FigureOutput & {viewportOffset?:number;viewportWindowSize?:number}>=>{
   const tie=!viewportData?(await dataRows(ref('data')) as any)?.[TABLE_BOUNDARY_TIE] as import('./model.ts').BoundaryTieResult|undefined:undefined;
   const tieNote=tie?.tied?`第 ${tie.rank} 位按 ${tie.keys.map(key=>tieKeyLabelFor(n,key)).join('、')} 存在榜单外并列项`:'';
   if(figure.kind!=='table'){
    if(!viewportData){
     if(!tieNote)return figure;
     return {...figure,title:figure.title?figure.title+'（'+tieNote+'）':tieNote,dataText:tieNote+'\n\n'+(figure.dataText??'')};
    }
    let summary=effectiveSummary();
    if(input.viewPriority&&input.pivot){
     const count=candidateCounts.get(ref('data'));
     const candidates=Math.min(count??0,input.businessSeriesLimit??Infinity);
     const visible=input.pivot.max_columns;
     if(candidates>visible){
      const order=input.pivot.rank_columns==='WindowMeasureDescKeyAsc'?'全窗度量':input.pivot.rank_columns==='FirstLastDeclineDescKeyAsc'?'首末下降量':'全窗合计';
      summary+=`，共 ${candidates} 条序列，按${order}降序显示前 ${visible} 条`;
     }
    }
    let chartPayload=figure.chartPayload;
    const total=viewportData.total;
    if(chartPayload&&hasOverview&&total>0&&(ovSpec.isTimeSeries||ovSpec.isBar)){
     const profile=globalOv?.overview?{total,buckets:overviewProfileBuckets(globalOv.overview,ovSpec.valueField!,ovSpec.xField??'',!!input.pivot,ovSpec.multiplier,ovSpec.axisFormatter)}:undefined;
     const mode:'envelope'|'multi_mean'|'bar_distribution'=ovSpec.isBar?'bar_distribution':(input.pivot?'multi_mean':'envelope');
     chartPayload={
      ...chartPayload,
      viewGranularity:overviewMode?'overview':'detail',
      overview:{
       mode,
       total,
       windowOffset:activeOffset,
       windowSize:activeWindowSize,
       buckets:80,
       ...(profile?{globalProfile:profile}:{}),
      },
     };
    }
    return {...figure,summary,chartPayload,viewportOffset:activeOffset,viewportWindowSize:activeWindowSize,title:figure.title?figure.title+'（'+summary+'）':summary,dataText:summary+'\n\n'+(figure.dataText??'')};
   }
   const counts=viewportData?{fetched_count:viewportData.fetchedCount,total_count:viewportData.total}:await tableCounts(ref('data'));
   const fetched_count=counts.fetched_count;
   const total_count=counts.total_count;
   const offset=viewportData?viewportData.viewport.offset:0;
   const baseSummary=viewportData
    ?viewportSummary(fetched_count,total_count,offset)
    :(fetched_count<total_count?`共 ${total_count} 条，展示 ${fetched_count} 条`:`共 ${total_count} 条`);
   const summary=tieNote?`${baseSummary}（${tieNote}）`:baseSummary;
   const statistics=execution.tableStatistics&&!input.pivot?tableStatistics(n,await dataRows(ref('data'))):'';
   return {...figure,content:summary+'\n\n'+figure.content,
    summary,tableHtml:figure.html??'',
    html:'<p>'+html(summary)+'</p>'+(figure.html??''),dataText:summary+'\n\n'+(figure.dataText??figure.content)+statistics};
  };
  const pivot=input.pivot;
  if(pivot&&n.name==='Table'){
   const {index,columns,values}=pivot;
   const rows:SqlRow[]=await binding(ref('data'));
   const spec=await presentationSpec(n);
   const fields=input.result!.element.fields!;
   const indexMapping=spec.value_labels?.[index],columnMapping=spec.value_labels?.[columns];
   const keys=pivotLabels(rows,columns,index,fields[columns],columnMapping);
   const byIndex=new Map<string,{axis:unknown;cells:Map<string,unknown>}>();
   for(const row of rows){
    const key=JSON.stringify(row[index]);
    let item=byIndex.get(key);
    if(!item){
     item={axis:row[index],cells:new Map()};
     byIndex.set(key,item);
    }
    item.cells.set(JSON.stringify(row[columns]),row[values]);
   }
   const dataKeys=[...keys.keys()];
   const headers=[index,...keys.values()];
   const indexFormat=spec.formats?.[index];
   const formatAxis=(axis:unknown)=>mappedLabel(indexMapping,axis)??presented(fields[index],axis,undefined,indexFormat);
   const displayRows=[...byIndex.values()].map(({axis,cells})=>[
    formatAxis(axis),
    ...dataKeys.map(key=>presented(fields[values],cells.get(key)))
   ]);
   const policy=(fields[values].kind==='option'?fields[values].inner:fields[values])?.presentation;
   const csvRows=[...byIndex.values()].map(({axis,cells})=>[
    formatAxis(axis),
    ...dataKeys.map(key=>{
     const v=unwrapOption(cells.get(key));
     return policy&&typeof v==='number'?Number((v*policy.multiplier).toPrecision(12)):v;
    })
   ]);
   const csvHeaders=policy?.suffix?[index,...[...keys.values()].map(label=>label+' ('+policy.suffix+')')]:headers;
   const markdownRow=(row:unknown[])=>'| '+row.map(value=>value==null?'':md(value)).join(' | ')+' |';
   const content=[markdownRow(headers),markdownRow(headers.map(()=> '---')),...displayRows.map(markdownRow)].join('\n')+(rows.length?'':'\n\n无数据');
   const tableHtml='<table><thead><tr>'+headers.map(header=>'<th>'+html(header)+'</th>').join('')+'</tr></thead><tbody>'+
    displayRows.map(row=>'<tr>'+row.map(value=>'<td>'+ (value==null?'':html(value))+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
   const csv=csvCells([csvHeaders,...csvRows]);
   const fence='`'.repeat(Math.max(3,...(csv.match(/`+/g)??[]).map(run=>run.length+1)));
   const tablePayload:TablePayload={
    columns:[tableColumn(spec.labels?.[index]??index,fields[index]),...[...keys.values()].map(label=>tableColumn(label,fields[values]))],
    rows:displayRows.map(row=>row.map(v=>v==null?'':display(v)))
   };
   return {...await withTotal({kind:'table',content,html:tableHtml+(rows.length?'':'<p>无数据</p>'),title:spec.title,dataText:fence+'csv\n'+csv+'\n'+fence}),tablePayload};
  }
  if(n.checkedSpec&&p.host){
   const rows=async(name:string)=>(await dataRows(name)).map((row:any)=>Object.fromEntries(Object.entries(row).map(([k,v]:[string,any])=>[k,v&&typeof v==='object'&&typeof v.tag==='string'?display(v):v])));
   // Resolve inputs outside the rendering catch: an upstream failure keeps its own location.
   const data=overviewMode?[]:(await rows(ref('data'))).map((row:any)=>({...row,...Object.fromEntries((n.checkedPaths??[]).map((path:string[])=>[path.join('.'),readProjection(row,path)]))})),nodes=a.nodes?await rows(ref('nodes')):undefined;
   let seriesOrder:string[]|undefined;
   let buckets=activeOv?.overview;
   if(pivot&&overviewMode&&buckets){
    const type=input.result!.element.fields![pivot.columns];
    const codec=(type.kind==='option'?type.inner!:type).codec;
    // SQL may emit published variant names even when the source uses
    // integers. Map only known wire keys and never decode a label twice.
    if(codec?.order?.length){
     const tags=new Set(codec.order);
     const names=new Map(codec.order.map(tag=>[String(codec.encode({tag})),tag]));
     buckets=buckets.map(bucket=>({...bucket,series:Object.fromEntries(
      Object.entries(bucket.series??{}).map(([key,stat])=>[tags.has(key)?key:names.get(key)??key,stat])
     )}));
    }
    seriesOrder=orderedKeys(new Set(buckets.flatMap(bucket=>Object.keys(bucket.series??{}))),type,key=>key);
   }
   if(pivot&&!overviewMode){
    const raw:SqlRow[]=await dataRows(ref('data'));
    const labels=pivotLabels(raw,pivot.columns,pivot.index,input.result!.element.fields![pivot.columns]);
    seriesOrder=[...labels.values()];
    for(const [i,row] of data.entries()){
     row[pivot.columns]=labels.get(JSON.stringify(raw[i][pivot.columns]));
     row[pivot.values]=unwrapOption(raw[i][pivot.values]);
    }
   }
   const mergedOptions:import('./host.ts').FigureRenderOptions={
    ...renderOptions,
    seriesOrder,
    ...(overviewMode&&buckets?{overview:{mode:overviewMode,total:viewportData!.total,windowOffset:activeOffset,windowSize:activeWindowSize,buckets,xField:ovSpec.xField!,valueField:ovSpec.valueField!,...(ovSpec.seriesField?{seriesField:ovSpec.seriesField}:{})}}:{}),
    ...(!overviewMode&&ovSpec.isBar&&dataScope!=='answer'&&globalOv?.overview&&viewportData&&viewportData.total>activeWindowSize?{barOverviewStrip:{total:viewportData.total,windowOffset:activeOffset,windowSize:activeWindowSize,buckets:globalOv.overview,valueField:ovSpec.valueField!}}:{}),
   };
   const resolvedSpec=await presentationSpec(n,viewportData?.rows);
   try{return await withTotal(p.host.renderFigure(n.name,resolvedSpec,data,n.checkedFields,nodes,mergedOptions));}
   catch(error){
    const asset=n.viewId.split('#')[0];
    const message=n.name+'(data = '+ref('data')+'): '+(error as Error).message;
    throw Error(renderDiagnostics(p.source,[{at:n.at,message,stage:'runtime',asset}],'SubmitFailed'));
   }
  }
  const field=(key:string)=>{
   const column=n.checkedSpec[key];
   if(!Object.hasOwn(n.checkedFields,column))throw Error('Missing presentation field: '+column);
   return column;
  };
  if(n.name==='Table'){
   const spec=await presentationSpec(n),fields=n.checkedFields,rows=await dataRows(ref('data')),columns=spec.columns??Object.keys(fields),labels=spec.labels??{};
   const cell=(row:SqlRow,key:string)=>{
    const mapping=Object.hasOwn(spec.value_labels??{},key)?spec.value_labels[key]:undefined;
    const input=Object.hasOwn(row,key)?row[key]:readProjection(row,key.split('.'));
    const identity=input&&typeof input==='object'&&'tag' in input?display(input):input;
    return mapping?.entries.find(([value]:[unknown,string])=>value===identity)?.[1]
     ??mapping?.fallback??presented(fields[key],input,spec.precision,spec.formats?.[key]);
   };
   const content='| '+columns.map((key:string)=>md(labels[key]??key)).join(' | ')+' |\n| '+columns.map(()=>'---').join(' | ')+' |\n'+rows.map((row:any)=>'| '+columns.map((key:string)=>md(cell(row,key))).join(' | ')+' |').join('\n');
   const tableHtml='<table><thead><tr>'+columns.map((key:string)=>'<th>'+html(labels[key]??key)+'</th>').join('')+'</tr></thead><tbody>'+rows.map((row:any)=>'<tr>'+columns.map((key:string)=>'<td>'+html(cell(row,key))+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
   return await withTotal({kind:'table',content,html:tableHtml+(rows.length?'':'<p>无数据</p>'),title:spec.title});
  }
  if(n.name==='ColumnChart'){
   const rows=(await dataRows(ref('data'))).map((row:any)=>({...row,...Object.fromEntries(['x','value'].map(key=>[field(key),readProjection(row,field(key).split('.'))]))})),x=field('x'),y=field('value'),width=Math.max(320,rows.length*80),height=240,max=Math.max(1,...rows.map((r:any)=>Number(r[y]??0)));
   const bars=rows.map((r:any,i:number)=>{const h=Math.max(0,Number(r[y]??0))/max*170;return `<rect x="${i*80+20}" y="${190-h}" width="45" height="${h}" fill="#3977b8"/><text x="${i*80+20}" y="210">${html(r[x])}</text>`;}).join('');
   return {kind:'chart' as const,content:`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><metadata>${html(JSON.stringify({spec:{x,y},data:rows}))}</metadata>${bars}</svg>`};
  }

  throw Error('Unknown chart component '+n.name);
 }
 async function render(n:Component,numbers:FigureNumbers=answerNumbers):Promise<any> {
  if(n.text!==undefined)return md(n.text);
  const a=n.attrs;
  const ref=(key:string)=>n.sources[key];
  if(n.name==='Report'){
   const page=(a.page as 'scroll'|'portrait'|'landscape'|undefined)??'scroll';
   if(page==='scroll')return {kind:'report',title:a.title,page,html:await reportNode(n,{charts:0,tables:0})};
   const pages=await renderPaginatedReport(n,{charts:0,tables:0});
   return {kind:'report',title:a.title,page,pages,html:pages.join('')};
  }
  if(n.checkedSpec||n.name==='ColumnChart'){
   const figure=await renderChart(n),label=figureLabel(figure.kind,numbers),caption=label+(figure.title?'：'+figure.title:'');recordData((figure.kind==='table'?'tables/':'figures/')+(figure.kind==='table'?numbers.tables:numbers.charts),figure.dataText??(figure.kind==='table'?figure.content:''));
   if(figure.kind==='table')return '**'+md(caption)+'**\n\n'+figure.content;
   const name='chart_'+(++chartSerial);artifacts[name+'.svg']=figure.content;return '!['+md(caption)+']('+name+'.svg)\n\n'+md(caption);
  }

  const children=async()=>(await mapSeq(n.children,(c:Component)=>render(c,numbers))).join(['p','span','a','code','pre','li','h1','h2','h3','strong','em'].includes(n.name)?'':'\n\n');
  if(n.name==='br')return '  \n';
  if(n.name==='hr')return '\n\n---\n\n';
  if(n.name==='ul'||n.name==='ol')return (await mapSeq(n.children,async(child:Component,index:number)=>(n.name==='ol'?String(index+1)+'. ':'- ')+(await render(child,numbers)).replaceAll('\n','\n  '))).join('\n');
  if(n.name==='blockquote')return (await children()).split('\n').map((line:string)=>'> '+line).join('\n');
  if(n.name==='pre'){const text=await children(),fence='`'.repeat(Math.max(3,...(text.match(/`+/g)??[]).map((s:string)=>s.length+1)));return fence+'\n'+text+'\n'+fence;}
  if(n.name==='code'){const text=await children(),fence='`'.repeat(Math.max(1,...(text.match(/`+/g)??[]).map((s:string)=>s.length+1)));return fence+' '+text+' '+fence;}
  if(n.name==='a')return '['+(await children())+']('+a.href.replaceAll(' ','%20').replaceAll('(','%28').replaceAll(')','%29')+')';
  if(n.name==='UseValue'){
   const shown=await componentValue(n);recordValue(n,shown);
   const text=display(shown).replace(/([\\`*_\[\]<>|])/g,'\\$1').replace(/\r?\n/g,' ');
   return text?'*'+text+'*':'';
  }
  if(n.name==='UseReport'){
   const name=ref('ref'),report=await binding(name);
   includedReports.add('reports/'+name);
   artifacts[name+'.html']=buildReportDocument(name,report);
   const label=display(report.title??name).replace(/([\\`*_\[\]<>|])/g,'\\$1').replace(/\r?\n/g,' ');
   return '['+label+']('+name+'.html)';
  }
  if(n.name==='Grid')return await children();
  if(n.name==='Kpi'){const inner=(await mapSeq(n.children,(c:Component)=>render(c,numbers))).join('');return '- **'+md(a.label)+'**：'+inner+(a.note?'（'+md(a.note)+'）':'');}
  if(n.name==='Note'){const header=a.title?'**'+md(a.title)+'**\n\n':'';return (header+(await children())).split('\n').map((line:string)=>line?'> '+line:'>').join('\n');}
  const s=await children();return /^h[123]$/.test(n.name)?'#'.repeat(Number(n.name[1]))+' '+s:n.name==='strong'?'**'+s+'**':n.name==='em'?'*'+s+'*':s;
 }
 function safeHref(raw:string):string{
  const trimmed=raw.trim();
  if(/^(https?:|mailto:|#|\/)/i.test(trimmed))return trimmed.replaceAll(' ','%20').replaceAll('(','%28').replaceAll(')','%29');
  return '#';
 }
 const staticWidgets=new Map<string,StaticWidget>();
 function widgetNode(n:Component,widget:AnswerWidgetMeta,image?:{src:string;alt:string}):PresentationNode {
  answerWidgets.push(widget);
  staticWidgets.set(widget.widgetId,{widget,alt:image?.alt,pivot:!!p.bindings.get(widget.binding)?.pivot});
  return presentationNode('Widget',n.attrs,image?{src:image.src}:{},undefined,widget.widgetId);
 }
 async function presentNode(n:Component,numbers:FigureNumbers):Promise<PresentationNode>{
  if(n.text!==undefined)return n.text;
  const a=n.attrs;
  const ref=(key:string)=>n.sources[key];
  if(n.checkedSpec||n.name==='ColumnChart'){
   const input=p.bindings.get(ref('data'))!;
   const isPlainTable=n.name==='Table'&&!input.pivot;
   const figure=await renderChart(n);
   const label=figureLabel(figure.kind,numbers),caption=label+(figure.title?'：'+figure.title:'');
   recordData((figure.kind==='table'?'tables/':'figures/')+(figure.kind==='table'?numbers.tables:numbers.charts),figure.dataText??(figure.kind==='table'?figure.content:''));
   if(isPlainTable){
    const bindingName=ref('data');
    const isViewport=!!input.viewport;
    const vpData=pages.get(n)?.viewportData,vpSlice=vpData?.viewport;
    const rows=isViewport?vpData!.rows:await binding(bindingName);
    const total=isViewport?vpData!.total:(await tableCounts(bindingName)).total_count;
    const fetched=rows.length;
    const offset=vpSlice?.offset??0;
    const windowSize=vpSlice?.limit??fetched;
    const maxWindowSize=isViewport?input.viewport!.max_limit:Math.max(fetched,1);
    const tie=!isViewport?(rows as any)?.[TABLE_BOUNDARY_TIE] as import('./model.ts').BoundaryTieResult|undefined:undefined;
    const tieNote=tie?.tied?`第 ${tie.rank} 位按 ${tie.keys.map(key=>tieKeyLabelFor(n,key)).join('、')} 存在榜单外并列项`:undefined;
    const summary=isViewport
     ?viewportSummary(fetched,total,offset)
     :(fetched<total?`共 ${total} 条，展示 ${fetched} 条`:`共 ${total} 条`);
    const spec=await presentationSpec(n,rows);
    const tablePayload=plainTablePayload(rows,spec,n.checkedFields);
    const widgetId=n.widgetId!;
    return widgetNode(n,{
     widgetId,viewId:n.viewId,instanceKey:n.instanceKey,component:'table',binding:bindingName,interactive:isViewport?'viewport':'bounded',
     caption,tablePayload,...(figure.title?{title:figure.title}:{}),offset,windowSize,maxWindowSize,total,fetched,summary,
     ...(tieNote?{tieNote}:{}),
    });
   }
   if(figure.kind==='table'){
    const tablePayload=figure.tablePayload!;
    const total=tablePayload.rows.length;
    return widgetNode(n,{
     widgetId:n.widgetId!,viewId:n.viewId,instanceKey:n.instanceKey,component:'table',binding:ref('data'),interactive:'bounded',
     caption,tablePayload,...(figure.title?{title:figure.title}:{}),offset:0,windowSize:total,
     maxWindowSize:Math.max(total,1),total,fetched:total,
     summary:total?`共 ${total} 行 · ${tablePayload.columns.length} 列`:'共 0 行',
    });
   }
   const name='chart_'+(++chartSerial);
   artifacts[name+'.svg']=figure.content;
   if(figure.chartPayload){
    const bindingName=ref('data');
    const isViewport=!!input.viewport;
    const ovMeta=figure.chartPayload.overview;
    const hasOverview=Boolean(input.viewport?.has_overview&&ovMeta);
    const total=ovMeta?ovMeta.total:(isViewport?pages.get(n)!.viewportData.total:(await tableCounts(bindingName)).total_count);
    const offset=ovMeta?ovMeta.windowOffset:(figure.viewportOffset??0);
    const windowSize=ovMeta?ovMeta.windowSize:(figure.viewportWindowSize??(await tableCounts(bindingName)).fetched_count);
    const fetched=figure.chartPayload.viewGranularity==='overview'
     ?(ovMeta?.globalProfile?.buckets.length??figure.chartPayload.dataRows.length)
     :(input.pivot&&isViewport?Math.min(windowSize,Math.max(0,total-offset)):figure.chartPayload.dataRows.length);
    const maxWindowSize=isViewport?input.viewport!.max_limit:Math.max(fetched,1);
    const tie=!isViewport?((await binding(bindingName)) as any)?.[TABLE_BOUNDARY_TIE] as import('./model.ts').BoundaryTieResult|undefined:undefined;
    const tieNote=tie?.tied?`第 ${tie.rank} 位按 ${tie.keys.map(key=>tieKeyLabelFor(n,key)).join('、')} 存在榜单外并列项`:undefined;
    const summary=figure.summary??(isViewport
     ?viewportSummary(fetched,total,offset)
     :(fetched<total?`共 ${total} 条，展示 ${fetched} 条`:`共 ${total} 条`));
    const cleanTitle=figure.chartPayload.title;
    const cleanCaption=label+(cleanTitle?'：'+cleanTitle:'');
    const widgetId=n.widgetId!;
    return widgetNode(n,{caption:cleanCaption,
     widgetId,viewId:n.viewId,instanceKey:n.instanceKey,component:'chart',binding:bindingName,interactive:isViewport?'viewport':'bounded',
     ...(hasOverview?{hasOverview:true}:{}),
     ...(cleanTitle?{title:cleanTitle}:{}),offset,windowSize,maxWindowSize,total,fetched,summary,
     ...(tieNote?{tieNote}:{}),
     chartPayload:figure.chartPayload,
    },{src:name+'.svg',alt:caption});
   }
   return presentationNode('Image',a,{src:name+'.svg',title:caption});
  }
  if(n.name==='br'||n.name==='hr')return presentationNode(n.name,a);
  if(n.name==='UseValue'){
   const shown=await componentValue(n);recordValue(n,shown);
   return presentationNode(n.name,a,{ref:attrsRef(n),text:display(shown)});
  }
  if(n.name==='UseReport'){
   const name=ref('ref'),report=await binding(name);
   includedReports.add('reports/'+name);
   artifacts[name+'.html']=buildReportDocument(name,report);
   return presentationNode(n.name,a,{href:name+'.html',text:display(report.title??name)});
  }
  const children=await mapSeq(n.children,c=>presentNode(c,numbers));
  if(n.name==='a')return presentationNode(n.name,a,{href:safeHref(String(a.href??''))},children);
  if(n.name==='Grid')return presentationNode(n.name,a,{cols:Number(a.cols??2)},children);
  if(n.name==='Kpi')return presentationNode(n.name,a,{label:display(a.label),...(typeof a.note==='string'?{note:a.note}:{})},children);
  return presentationNode(n.name,a,{},children);
 }
 function attrsRef(n:Component):string{
  return n.refPath.join('.');
 }
 async function updateViewport(update:ViewUpdate){
  const node=instances.get(instanceKey(update.viewId,update.instanceKey));
  if(!node)throw Error('Unknown viewport instance: '+update.viewId);
  return updateNode(node,update.offset,update.windowSize);
 }
 async function renderWidgetViewport(widgetId:string,offset:number,windowSize:number){
  if(!widgets.size)await treeRoot(await schedule.root(),true,false);
  const node=widgets.get(widgetId);
  if(!node)throw Error((widgetId.startsWith('table-')?'Unknown interactive table widget: ':'Unknown interactive widget: ')+widgetId);
  return updateNode(node,offset,windowSize);
 }
 async function updateNode(node:Component,offset:number,windowSize:number):Promise<WidgetViewportSliceResult>{
  const widgetId=node.widgetId!,component=node.name==='Table'?'table':'chart';
  if(!Number.isSafeInteger(offset)||offset<0)throw Error('Viewport offset must be a non-negative integer');
  if(!Number.isSafeInteger(windowSize)||windowSize<1)throw Error('Viewport windowSize must be a positive integer');
  if(!Number.isSafeInteger(offset+windowSize))throw Error('Invalid viewport range');
  const bindingName=node.sources.data;
  const input=p.bindings.get(bindingName)!;
  if(!input.viewport)throw Error((component==='table'?'Table widget is not a viewport table: ':'Chart widget is not a viewport chart: ')+widgetId);
  if(component==='table'){
   if(windowSize>input.viewport.max_limit)throw Error('Viewport windowSize exceeds max_limit ('+input.viewport.max_limit+')');
   const {viewportData:vpData}=await materialize(node,{offset,windowSize});
   const fetched=vpData.fetchedCount,total=vpData.total;
   const summary=viewportSummary(fetched,total,offset);
   const spec=await presentationSpec(node,vpData.rows);
   const tablePayload=plainTablePayload(vpData.rows,spec,node.checkedFields);
   return {widgetId,component:'table',binding:bindingName,offset,windowSize,maxWindowSize:input.viewport.max_limit,total,fetched,summary,tablePayload};
  }
  const supportsOverviewWindow=input.viewport.has_overview&&node.zoom;
  if(!supportsOverviewWindow&&windowSize>input.viewport.max_limit)throw Error('Viewport windowSize exceeds max_limit ('+input.viewport.max_limit+')');
  const page=await materialize(node,{offset,windowSize});
  const figure=await renderChart(node,page);
  if(!figure.chartPayload)throw Error('Chart widget did not produce a client payload: '+widgetId);
  const ovMeta=figure.chartPayload.overview;
  const total=ovMeta?.total??page.viewportData.total;
  const effectiveOffset=ovMeta?.windowOffset??figure.viewportOffset??offset;
  const effectiveWindowSize=ovMeta?.windowSize??figure.viewportWindowSize??Math.min(windowSize,input.viewport.max_limit);
  const fetched=figure.chartPayload.viewGranularity==='overview'
   ?figure.chartPayload.dataRows.length
   :(input.pivot?Math.min(effectiveWindowSize,Math.max(0,total-effectiveOffset)):figure.chartPayload.dataRows.length);
  const summary=figure.summary??viewportSummary(fetched,total,effectiveOffset);
  return {widgetId,component:'chart',binding:bindingName,...(figure.chartPayload.overview?{hasOverview:true}:{}),offset:effectiveOffset,windowSize:effectiveWindowSize,maxWindowSize:input.viewport.max_limit,total,fetched,summary,chartPayload:figure.chartPayload};
 }
 async function renderAnswer(){
  if(execution.interactiveAnswer){
   const previous=dataScope;dataScope='answer';
   let answerTree:PresentationNode[];
   try{
    const root=await treeRoot(await schedule.root(),true);
    answerTree=await mapSeq(root.children,c=>presentNode(c,answerNumbers));
   }finally{dataScope=previous;}
   const answerHtml=presentationHtml(answerTree,staticWidgets);
   const dataDocument=['answer',...includedReports].flatMap(scope=>{const values=valueSections.get(scope);return [...(dataSections.get(scope)??[]),...(values?.length?['## '+scope.replace(/^reports\//,'report/')+'/values\n\n'+values.join('\n')]:[])];}).join('\n\n');
   return {answer:answerHtml,answerHtml,answerTree,answerWidgets,artifacts,queries,dataDocument,deliveryId:runId,values:Object.fromEntries([...cache].filter(([name])=>!p.bindings.get(name)?.internal))};
  }
  const answer=await binding(p.answer);const dataDocument=['answer',...includedReports].flatMap(scope=>{const values=valueSections.get(scope);return [...(dataSections.get(scope)??[]),...(values?.length?['## '+scope.replace(/^reports\//,'report/')+'/values\n\n'+values.join('\n')]:[])];}).join('\n\n');return {answer,artifacts,queries,dataDocument,deliveryId:runId,values:Object.fromEntries([...cache].filter(([name])=>!p.bindings.get(name)?.internal))};
 }
 return {renderAnswer,renderWidgetViewport,updateViewport,preview};
}
