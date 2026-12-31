import {referencesIn} from '../../../../lab-ontology/query/src/surface.ts';
import {createExpressions,createQuerySession,builtinTypes,scalar,show,same,present,err,bool,compatible,checkedProjection,mismatchDetails,type ExternalData,type Type,type Binding,type CheckedReference} from '../../../../lab-ontology/query/src/compiler.ts';
export {builtinTypes,show,same,present,optional,projectionType,type Type,type Binding,type CheckedReference} from '../../../../lab-ontology/query/src/compiler.ts';
import {builtinComponents,commonAttributes,componentContract,type ComponentContract} from './components.ts';
import {calendarFunctions} from './calendar.ts';
import {precision} from './format.ts';
import {validateTimeFormat,type TimeFormat} from './time-display.ts';
import {semantic} from './shared-types.ts';
import {faultDiagnostic,DiagnosticCollector,DiagnosticFailure,UpstreamTypeUnavailable,type WarnReporter} from './diagnostics.ts';
import type {ModelCheckPort as ModelPort} from './model.ts';
import {parse,Fault,type FaultDetails,type Node} from './syntax.ts';
import {presentationLimit,MAX_RESULT_ROWS,MAX_PIVOT_COLUMNS} from './plan.ts';
import type {HostPort} from './host.ts';
export const editorFunctions=[
 'from','from_union!','project','filter','filter_in!','group_by','order_by','asc','desc',
 'nth','top','into_opt','into_one','fit_to_view','connect','exists','pair',
 'distinct','top_per','wide_per','truncate_per','pivot','include_empty',
 'input','table','count','count_distinct','count_if','sum','avg','min','max','lookup!','convert!','unwrap_or','or',
 'deny_none','allow_none','is_some','is_none','is_empty','map_opt','ratio','growth_rate','difference',
 'round','concat','case_when','least','greatest','contains','not_contains','starts_with','ends_with','contains_exact','starts_with_exact','ends_with_exact','in_subnet','not_in_subnet',
 'instant_from_epoch_millis','milliseconds','seconds','minutes','hours','days',
 'time_bucket','fixed_bucket','time_window',
 ...Object.keys(calendarFunctions)
];
export type CheckedTreeNode={at:number;name:string;contract?:ComponentContract;attributes:{at:number;name:string;type?:Type}[]};
export type Program={treeNodes:CheckedTreeNode[];references:CheckedReference[];types:Map<string,Type>;bindings:Map<string,Binding>;answer:string;source:string;warnings:import('./diagnostics.ts').Diagnostic[];model?:ModelPort;modelContractId?:string;modelImplementationId?:string;contextType?:Type;contextContractId?:string;host?:HostPort};
export const contextSelectors:Readonly<Record<string,{key:string;type:Type;description:string}>>=Object.freeze({
 'Context::Now':{key:'epochMillis',type:scalar('Instant'),description:'同次执行缓存的当前时刻，返回 Instant'},
 'Context::ClientTz':{key:'timeZone',type:scalar('TimeZone'),description:'客户端地区时区，返回 TimeZone；缺失或无效时拒绝执行'}
});
export function check(source:string,model?:ModelPort,options:CheckOptions={}):Program{
 const diagnostics=new DiagnosticCollector();
 try{return checkProgram(source,model,options,diagnostics);}catch(e){if(e instanceof DiagnosticFailure)throw e;if(e instanceof Fault){diagnostics.report(faultDiagnostic(e,'syntax'));throw new DiagnosticFailure(source,diagnostics.list());}throw e;}
}
export type CheckOptions={contextType?:Type;contextContractId?:string;host?:HostPort};
export function analyze(source:string,model?:ModelPort,options:CheckOptions={}):{program?:Program;diagnostics:import('./diagnostics.ts').Diagnostic[]}{
 const diagnostics=new DiagnosticCollector();
 try{return {program:checkProgram(source,model,options,diagnostics,true),diagnostics:diagnostics.list()};}
 catch(error){if(error instanceof Fault){diagnostics.report(faultDiagnostic(error,'syntax'));return {diagnostics:diagnostics.list()};}throw error;}
}
function checkProgram(source:string,model?:ModelPort,options:CheckOptions={},diagnostics=new DiagnosticCollector(),partial=false):Program{
 const p:Program={treeNodes:[],references:[],types:new Map(Object.entries(builtinTypes)),bindings:new Map(),answer:'answer',source,warnings:[],model,modelContractId:model?.contractId,modelImplementationId:model?.implementationId,contextType:options.contextType,contextContractId:options.contextContractId,host:options.host};
 const failed=new Set<string>();let asset:string|undefined;
 const warn:WarnReporter=d=>{
  const expression=d.expression??(d.end!==undefined?source.slice(d.at,d.end):undefined);
  const entry:import('./diagnostics.ts').Diagnostic={...d,expression,stage:d.stage??'model',asset,severity:'warning'};
  if(!p.warnings.some(existing=>existing.at===entry.at&&existing.code===entry.code))p.warnings.push(entry);
 };
 function finding(error:unknown){if(error instanceof DiagnosticFailure){for(const d of error.diagnostics)diagnostics.report({...d,asset:d.asset??asset});return;}if(error instanceof UpstreamTypeUnavailable)return;if(!(error instanceof Fault))throw error;diagnostics.report(faultDiagnostic(error,'type',asset));}
 for(const [name,t]of [...Object.entries(options.host?.types??{}),...Object.entries(model?.types??{})]){if(p.types.has(name))throw new Fault('Duplicate model type '+name,0);p.types.set(name,t);}
 const external=new Map<string,ExternalData>();
 const environment={types:p.types,bindings:external,failed};
 const queries=createQuerySession(source,model,environment,finding,warn);
 p.references=queries.references;
 const {infer,assign,constant,type,variant,settle}=createExpressions(model,environment,p.references,finding,queries.checkBoundRow,configObject,p.host?.functions);
 function consume(ref:Node,component:string){
  const complete=queries.consume(ref,component);
  if(complete)p.bindings.set(ref.path[0],complete);
 }
 function configObject(n:Node):Node {
  if(n.k==='ref'&&n.path.length===1){const b=p.bindings.get(n.path[0]);if(b)return configObject(b.ast);}
  return n;
 }
 function timeFormat(n:Node,type:Type,env:Record<string,Type>):{sample:TimeFormat;checked:{date_style?:TimeFormat['date_style'];time_zone?:Node}} {
  n=configObject(n);
  if(n.k!=='object')err(n,'Time format requires {time_zone: TimeZone, date_style: DateStyle::Date}');
  const sample:TimeFormat={},checked:{date_style?:TimeFormat['date_style'];time_zone?:Node}={};
  const seen=new Set<string>();
  for(const f of n.fields){
   if(seen.has(f.name))err(f,'Duplicate time format option '+f.name);seen.add(f.name);
   if(f.name==='time_zone'){
    const zoneType=infer(f.value,env);
    if(semantic(zoneType)!=='TimeZone'||zoneType.kind==='option')err(f.value,'time_zone requires a nonnullable TimeZone; use ctx.tz from context! or a prepared TimeZone value');
    checked.time_zone=f.value;sample.time_zone='UTC';
   }else if(f.name==='date_style'){
    const v=variant(f.value);
    if(v?.type.name!=='DateStyle')err(f.value,'date_style requires DateStyle::Date, DateStyle::DateTime or DateStyle::Time');
    checked.date_style=sample.date_style=v!.name as TimeFormat['date_style'];
   }else err(f,'Unknown time format option '+f.name);
  }
  try{validateTimeFormat(type,sample);}catch(e){err(n,(e as Error).message);}
  return {sample,checked};
 }
 function figureSpec(n:Node,fields:Record<string,Type>,owner:Node,env:Record<string,Type>,pivotAxes?:{axes:Record<string,string>;details:FaultDetails}):Record<string,unknown>{
  const object=configObject(n);
  if(object.k!=='object')return constant(n,fields,owner.name+'.spec');
  const formatFields=object.fields.filter((f:Node)=>f.name==='formats');
  if(formatFields.length>1)err(formatFields[1],'Duplicate presentation option formats');
  const spec=Object.fromEntries(settle(
   object.fields.filter((field:Node)=>!['formats','value_labels'].includes(field.name)),
   (field:Node)=>{
    const axis=pivotAxes&&Object.hasOwn(pivotAxes.axes,field.name)?pivotAxes.axes[field.name]:undefined;
    let value;
    try{value=constant(field.value,fields,owner.name+'.spec.'+field.name);}
    catch(error){
     if(axis&&error instanceof Fault)
      err(field.value,'Pivot LineChart '+field.name+' requires $.'+axis,pivotAxes!.details);
     throw error;
    }
    if(axis&&value!==axis)
     err(field.value,'Pivot LineChart '+field.name+' must use $.'+axis,pivotAxes!.details);
    return [field.name,value];
   }
  ));
  if(formatFields.length){
   const formats=configObject(formatFields[0].value);if(formats.k!=='object')err(formats,'formats requires field names mapped to time formats');
   const checked:Record<string,unknown>={},samples:Record<string,TimeFormat>={};
   settle(formats.fields,(f:Node)=>{
    if(!Object.hasOwn(fields,f.name))err(f,'Unknown format field '+f.name);
    if(Object.hasOwn(checked,f.name))err(f,'Duplicate format field '+f.name);
    const value=timeFormat(f.value,fields[f.name],env);checked[f.name]=value.checked;samples[f.name]=value.sample;
   });
   owner.checkedTimeFormats=checked;spec.formats=samples;
  }
  const labelFields=object.fields.filter((field:Node)=>field.name==='value_labels');
  if(labelFields.length>1)err(labelFields[1],'Duplicate presentation option value_labels');
  if(labelFields.length){
   const labels=configObject(labelFields[0].value);
   if(labels.k!=='object')err(labels,'value_labels requires field names mapped to lookup entries');
   const checked:Record<string,{entries:Node;fallback?:Node;keyColumn?:string;labelColumns?:string[];sameViewport?:boolean}>=Object.create(null);
   const ownerDataRef=owner.attrs?.find((a:Node)=>a.name==='data')?.value;
   const ownerDataName=ownerDataRef?.k==='ref'&&ownerDataRef.path.length===1?ownerDataRef.path[0]:undefined;
   for(const field of labels.fields){
    if(Object.hasOwn(checked,field.name))err(field,'Duplicate value_labels field '+field.name);
    const expression=field.value;
    const fallback=expression.k==='call'&&expression.name==='unwrap_or'?expression.args[1]:undefined;
    const lookup=fallback?expression.args[0]:expression;
    if(lookup.k!=='call'||lookup.name!=='lookup'||![2,3].includes(lookup.args.length)||
       lookup.args[0].k!=='projection'||constant(lookup.args[0],fields)!==field.name)
     err(expression,'Use $.'+field.name+'.lookup!(labels) for this display field');
    if(fallback&&(expression.args.length!==2||typeof constant(fallback)!=='string'))
     err(expression,'Display label fallback requires static String');
    const input=lookup.args[1];
    const table=input.k==='ref'&&input.path.length===1?p.bindings.get(input.path[0]):undefined;
    if(table?.type.kind==='unknown')continue;
    const isSelfData=input.k==='ref'&&input.path.length===1&&ownerDataName!==undefined&&input.path[0]===ownerDataName;
    if(table?.type.kind==='table'||table?.type.kind==='viewport'){
     if(!isSelfData&&!queries.requireDisplay(input,{component:owner.name,kind:'labels',rows:MAX_RESULT_ROWS,columns:MAX_PIVOT_COLUMNS})){
      if(table.modelPlan!==undefined)err(input,'Missing query evidence for external labels');
      if(table.type.kind==='viewport')err(input,'External labels require a complete Table',{code:'label-table-viewport'});
      const maxRows=table.result?.maxRows;
      if(maxRows===undefined||maxRows>MAX_RESULT_ROWS)
       err(input,'Display label table '+input.path[0]+' requires a proven bound <= '+MAX_RESULT_ROWS,{code:'presentation-bound'});
     }
     const columns=table.type.inner?.fields;
     const selection=lookup.args[2];
     const labelColumns:unknown=selection?constant(selection):['label'];
     if(!Array.isArray(labelColumns)||!labelColumns.length||labelColumns.some(column=>typeof column!=='string'))
      return err(selection??input,'Display label columns require a nonempty list of column names');
     settle(labelColumns.map((column,index)=>({column,index})),({column,index})=>{
      const location=selection?.items?.[index]??selection??input;
      const actual=Object.hasOwn(columns??{},column)?columns![column]:undefined;
      if(!actual)return err(location,'Display label table '+input.path[0]+' has no column '+column);
      if(!same(present(actual),scalar('String')))err(location,'Display label column '+column+' requires String or Option(String); got '+show(actual));
     });
     const expected=present(fields[field.name]);
     const keyColumn=columns?.value?'value':field.name;
     if(!Object.hasOwn(columns??{},keyColumn))return err(input,'Display label table '+input.path[0]+' is missing key column value for '+field.name);
     if(!same(columns![keyColumn],expected))
      err(input,'Display label table '+input.path[0]+' key column '+keyColumn+' for '+field.name+' requires '+show(expected)+'; got '+show(columns![keyColumn]));
     checked[field.name]={entries:input,fallback,keyColumn,labelColumns,...(isSelfData&&table.type.kind==='viewport'?{sameViewport:true}:{})};
     continue;
    }
    if(lookup.args.length!==2)err(lookup,'Display label columns require a data table');
    const entries=configObject(input);
    const type=infer({
     ...lookup,args:[{k:'ref',path:[field.name],at:field.at},entries]
    },fields);
    if(!same(present(type),scalar('String')))err(field,'value_labels requires String labels');
    checked[field.name]={entries,fallback};
   }
   owner.checkedValueLabels=checked;
   spec.value_labels=Object.fromEntries(Object.keys(checked).map(key=>[key,{entries:[]} ]));
  }
  if(owner.name==='Table'&&spec.scales!==undefined){
   const source=configObject(object.fields.find((field:Node)=>field.name==='scales').value);
   if(source.k!=='object')err(source,'Table scales requires a record of numeric field conversions');
   for(const entry of source.fields){
    const key=entry.name,conversion=spec.scales[key],field=fields[key];
    const base=field&&present(field);
    let numeric:Type|undefined=base;
    while(numeric?.kind==='nominal')numeric=numeric.inner;
    if(!base||!['Int','Float'].includes(numeric?.name??''))
     err(entry,'Table scale requires an existing numeric field: '+key);
    if(!conversion||typeof conversion!=='object'||Array.isArray(conversion)||
     Object.keys(conversion).length!==2||typeof conversion.factor!=='number'||
     !Number.isFinite(conversion.factor)||conversion.factor<=0||
     typeof conversion.unit!=='string'||!conversion.unit.trim())
     err(entry,'Table scale requires a positive finite factor and a unit label');
    if(spec.value_labels&&typeof spec.value_labels==='object'&&Object.hasOwn(spec.value_labels,key))err(entry,'Table scale and value_labels cannot target the same field');
    const displayType={...base,presentation:{multiplier:conversion.factor,suffix:' '+conversion.unit}};
    fields[key]=field.kind==='option'?{...field,inner:displayType}:displayType;
   }
   delete spec.scales;
  }
  return spec;
 }
 function checkTableTotal(node:Node,data:Node){
    const binding=p.bindings.get(data.path[0])!;
    if(binding.ast.k!=='query')return;
    const columns:string[]=node.checkedSpec.columns??Object.keys(node.checkedFields);
    const first=binding.sortHeader;
    if(first?.key!==undefined&&columns.includes(first.key))
     node.checkedSortHeader={column:first.key,direction:first.direction};
 }
 function pivotLineDetails(pivot:import('./model.ts').PivotOptions,dataName:string):FaultDetails{
  return {
   code:'pivot-line-axes',
   reason:'当前 Pivot 的横轴为 $.'+pivot.index+'，序列键为 $.'+pivot.columns+'，数值为 $.'+pivot.values+'。',
   suggestion:'使用 LineChart(data = '+dataName+') 自动沿用这三个字段，或在 spec 中显式声明 x、series 和 value。'
  };
 }
 function tree(n:Node,env:Record<string,Type>={},container:'answer'|'report'='answer'):Type{
  const activeContainer:'answer'|'report'=n.name==='Report'?'report':n.name==='Answer'?'answer':container;
  const contract=componentContract(n.name,p.host);
  const checked:CheckedTreeNode={at:n.at,name:n.name,contract,attributes:n.attrs.map((a:Node)=>({at:a.at,name:a.name}))};p.treeNodes.push(checked);
  const attributeType=(key:string,type:Type)=>{const attr=checked.attributes.find(a=>a.name===key);if(attr)attr.type=type;};
  if(n.invalid)throw new UpstreamTypeUnavailable();
  if(p.host&&n.name==='ColumnChart')err(n,'Unknown component '+n.name+'; available figure components: '+p.host.components.join(', '));
  const attrs:Record<string,Node>=Object.create(null);for(const a of n.attrs){if(Object.hasOwn(attrs,a.name))err(a,'Duplicate attribute '+a.name);attrs[a.name]=a.value;}
  function invalidFigureData(key:string,ref:Node,binding:Binding):never{
   const t=binding.type,name=ref.path[0];
   const expected=key==='data'
    ?'Table(Schema) or Viewport(Schema)'+(n.name==='LineChart'?' or Pivot':'')
    :'Table(Schema)';
   const scalar=['scalar','nominal'].includes(present(t).kind);
   const suggestion=key==='data'&&scalar
    ?'如果要展示单值，使用 Kpi(label = "...") [UseValue(ref = '+name+')]。如果要展示表格，请输出有界行集。'
    :t.kind==='schema'&&binding.resultKind==='into_one'
     ?'如果要展示表格，去掉 '+name+' 末尾的 into_one()，保留单行表。'
     :t.kind==='schema'
      ?'如果要把这条记录显示为表格，先准备 data rows = table(['+name+']);，再将 rows 传给组件。'
      :'传入符合组件要求的有界行集。参见 figures::Table 或对应的图表文档。';
   return err(ref,n.name+' '+key+' requires '+expected+'; got '+show(t),{
    code:'figure-data-type',end:ref.end,suggestion
   });
  }
  function extractViewportSlice(spec:Record<string,any>,data:Binding,specNode:Node):{limit:number;offset:number}|undefined {
   if(Object.hasOwn(spec,'page_size')||Object.hasOwn(spec,'page'))
    err(specNode,'page_size and page are not configurable in spec; fit_to_view() automatically fits Table (10 rows by default) and charts automatically manage viewport/overview');
   if(!data.viewport)return undefined;
   const isBar=(n.name==='BarChart'||n.name==='GroupedBarChart')&&data.viewport.has_overview;
   return {limit:Math.min(data.viewport.max_limit,n.name==='Table'?10:(isBar?20:100)),offset:0};
  }
  function presentationBound(key:string,binding:Binding,series?:string):Fault|undefined {
   if(binding.pivot)return;
   const limit=presentationLimit(n.name,false);
   const ref=attrs[key];
   if(queries.requireDisplay(ref,{component:n.name,kind:key,rows:limit,columns:MAX_PIVOT_COLUMNS,series}))return;
   if(binding.modelPlan!==undefined)return new Fault('Missing query evidence for display',ref.at,{code:'model-protocol'});
   if(key==='data'&&binding.viewport)return;
   const maxRows=binding.type.evidence?.maxRows??binding.result?.maxRows;
   if(maxRows!==undefined&&maxRows<=limit)return;
   const name=ref.path[0];
   const current=maxRows===undefined?'尚未证明行数上界':'已证明至多 '+maxRows+' 行';
   return new Fault(n.name+' input '+key+' ('+name+') requires a proven bound <= '+limit,ref.at,{
    code:'presentation-bound',
    reason:name+' '+current+'，此组件最多接收 '+limit+' 行',
    suggestion:binding.modelPlan!==undefined
     ?'调整远端节点 '+name+'：按任务口径聚合，或用 order_by(...) |> fit_to_view() 交给组件按视口滑窗展示（自动报精确总数），需要业务排名时用 order_by(...) |> top(n)'
     :'调整展现输入 '+name+'，按任务口径聚合，或在最后需要本地处理的节点排序并取所需条数'
   });
  }
  const pivotTable=n.name==='Table'&&attrs.data?.k==='ref'&&attrs.data.path.length===1
   ?p.bindings.get(attrs.data.path[0]):undefined;
  if(pivotTable?.pivot){
   consume(attrs.data,n.name);
   if(n.children.length)err(n,'Table cannot have children');
   for(const key of Object.keys(attrs))if(!['data','spec',...Object.keys(commonAttributes)].includes(key))err(attrs[key],'Unknown Pivot Table attribute '+key);
   attributeType('data',pivotTable.type);
   const fields={...pivotTable.type.inner!.fields!};
   const index=pivotTable.pivot.index,columnsField=pivotTable.pivot.columns;
   const options=attrs.spec?configObject(attrs.spec).fields??[]:[];
   for(const option of options){
    if(!['title','formats','value_labels'].includes(option.name))
     err(option,'Unknown Pivot Table option '+option.name+'; supported options are title, formats and value_labels');
    if(option.name==='formats'){
     for(const field of configObject(option.value).fields??[]){
      if(field.name!==index)err(field,'Pivot Table formats can only target the index field '+index);
     }
    }
    if(option.name==='value_labels'){
     for(const field of configObject(option.value).fields??[]){
      if(field.name!==index&&field.name!==columnsField)err(field,'Pivot Table value_labels can only target '+index+' or '+columnsField);
     }
    }
   }
   n.checkedFields=fields;
   const spec=attrs.spec?figureSpec(attrs.spec,fields,n,env):{};
   for(const key of Object.keys(spec))if(!['title','formats','value_labels'].includes(key))err(attrs.spec,'Unknown Pivot Table option '+key+'; supported options are title, formats and value_labels');
   if(spec.title!==undefined&&typeof spec.title!=='string')err(attrs.spec,'Table title requires static text');
   n.checkedSpec=spec;
   return {kind:'figure'};
  }
  if(p.host?.components.includes(n.name)){
   if(n.children.length)err(n,'Figure component cannot have children');
   const binding=(key:string)=>{
    const ref=attrs[key];
    if(ref?.k!=='ref'||ref.path.length!==1)err(ref??n,key+' requires a Table declaration reference');
    const data=p.bindings.get(ref.path[0]);
    if(!data&&failed.has(ref.path[0]))throw new UpstreamTypeUnavailable();
    if(!data)return err(ref,'Unknown declaration '+ref.path[0]);
    if((data?.type.kind!=='table'&&!(key==='data'&&data?.type.kind==='viewport')&&!(key==='data'&&n.name==='LineChart'&&data?.type.kind==='pivot'))||data.type.inner?.kind!=='schema'){
     if(key==='data'&&data?.pivot)
      err(ref,n.name+' cannot use Pivot input',pivotLineDetails(data.pivot,ref.path[0]));
     invalidFigureData(key,ref,data);
    }
    attributeType(key,data!.type);return data!;
   };
   const checkpoint=diagnostics.checkpoint();
   const data=binding('data'),nodes=attrs.nodes?binding('nodes'):undefined,fields={...data.type.inner!.fields!};
   if(data.pivot)consume(attrs.data,n.name);
   const pivotAxes=data.pivot?{
    axes:{x:data.pivot.index,series:data.pivot.columns,value:data.pivot.values},
    details:pivotLineDetails(data.pivot,attrs.data.path[0])
   }:undefined;
   const allowed=['data','nodes','spec',...(attrs.spec?[]:['x','value','series','title','style','layout','value_min','unit','x_label','value_label','formats','x_axis'])];
   settle(n.attrs,(attribute:Node)=>{
    if(!allowed.includes(attribute.name))
     err(attribute,'Unknown figure attribute '+attribute.name+' on '+n.name+'; chart configuration belongs in spec = {...}',pivotAxes?.details);
   });
   if(nodes){const nodesBound=presentationBound('nodes',nodes);if(nodesBound)finding(nodesBound);}
   const specification=attrs.spec??{k:'object',at:n.at,fields:Object.entries(attrs).filter(([key])=>!['data','nodes'].includes(key)).map(([name,value])=>({k:'field',name,value,at:value.at}))};
   const spec=figureSpec(specification,fields,n,env,pivotAxes);
   const viewport=extractViewportSlice(spec,data,attrs.spec??n);
   const series=(n.name==='LineChart'||n.name==='AreaChart')&&typeof spec.series==='string'?spec.series:undefined;
   const dataBound=presentationBound('data',data,series);
   if(dataBound)finding(dataBound);
   if(data.modelPlan===undefined&&n.name==='LineChart'&&!data.viewport&&!data.pivot&&typeof spec.series==='string'){
    const domain=fields[spec.series]?.codec?.variants?.length;
    const bound=Math.min(data.type.evidence?.maxRows??data.result?.maxRows??Infinity,domain??Infinity,
     literalKeyBound(data,spec.series));
    if(bound>MAX_PIVOT_COLUMNS)err(attrs.data,'LineChart requires a proven series bound <= '+MAX_PIVOT_COLUMNS,{
     code:'line-series-bound',reason:'长表序列键 $.'+spec.series+' 缺少满足图表容量的上界证明。',
     suggestion:'显式限制序列键，或按时间和序列聚合后使用 pivot 和 fit_to_view({columns: ...})。'
    });
   }
   if(pivotAxes)Object.assign(spec,pivotAxes.axes);
   try{p.host.checkFigure(n.name,spec,fields,nodes?.type.inner!.fields);}catch(e){finding(new Fault((e as Error).message,attrs.spec?.at??n.at));}
   if(diagnostics.hasErrors(checkpoint))throw new UpstreamTypeUnavailable();
   n.checkedSpec=spec;n.checkedFields=fields;
   if(viewport)n.checkedViewport=viewport;
   if(n.name==='Table')checkTableTotal(n,attrs.data);
   n.checkedPaths=Object.keys(fields).filter(key=>!Object.hasOwn(data.type.inner!.fields!,key)).map(key=>key.split('.'));return {kind:'figure'};
  }
  const signature=Object.fromEntries(Object.entries(builtinComponents).map(([name,c])=>[name,Object.keys(c.attributes)]));
  const optionalAttrs=Object.keys(commonAttributes);
  if(!Object.hasOwn(signature,n.name))err(n,'Unknown component '+n.name);
  settle(n.attrs,(attribute:Node)=>{if(!signature[n.name].includes(attribute.name)&&!optionalAttrs.includes(attribute.name))err(attribute,'Unknown attribute '+attribute.name+' on '+n.name);});
  for(const key of optionalAttrs)if(attrs[key]){if(attrs[key].k!=='literal'||typeof attrs[key].value!=='string')err(attrs[key],key+' requires static text');}
  if(n.name==='a'){if(attrs.href?.k!=='literal'||typeof attrs.href.value!=='string'||! /^(https?:|mailto:|#|\/)/.test(attrs.href.value))err(n,'Link href requires a static http, mailto, fragment or absolute path');}
  if(n.name==='Report'&&attrs.page){if(attrs.page.k!=='literal'||typeof attrs.page.value!=='string'||!['scroll','portrait','landscape'].includes(attrs.page.value))err(attrs.page,'Report page requires "scroll", "portrait" or "landscape"');}
  if(n.name==='Grid'&&attrs.cols){if(attrs.cols.k!=='literal'||typeof attrs.cols.value!=='number'||!Number.isInteger(attrs.cols.value)||attrs.cols.value<2||attrs.cols.value>4)err(attrs.cols,'Grid cols requires a static integer 2..4');}
  if(n.name==='Kpi'){
   if(attrs.label&&(attrs.label.k!=='literal'||typeof attrs.label.value!=='string'))err(attrs.label,'Kpi label requires static text');
   if(attrs.note&&(attrs.note.k!=='literal'||typeof attrs.note.value!=='string'))err(attrs.note,'Kpi note requires static text');
  }
  if(n.name==='UseValue'){
   if(attrs.precision){try{n.checkedPrecision=precision(constant(attrs.precision));}catch(e){err(attrs.precision,(e as Error).message);}}
   if(attrs.ref){
    if(attrs.ref.k!=='ref'||attrs.ref.path.some((key:unknown)=>typeof key!=='string'))err(attrs.ref,'UseValue requires a direct scalar reference',{code:'value-reference',reason:'tree! 只引用已准备好的标量，不执行计算或默认值处理',suggestion:'先用 data prepared = ... 准备结果，再写 UseValue(ref = prepared) 或 UseValue(ref = prepared.field)'});
    const t=infer(attrs.ref,env);attributeType('ref',t);let base=t;while(base.kind==='option')base=base.inner!;
    if(!['scalar','nominal'].includes(base.kind)){
     const ref=attrs.ref,name=ref.path.join('.');
     const fields=Object.entries(base.fields??{}).filter(([field,type])=>
      /^[A-Za-z_][A-Za-z_0-9]*$/.test(field)&&['scalar','nominal'].includes(present(type).kind));
     const suggestion=t.kind==='schema'&&fields.length
      ?'选择单行中的标量字段，例如 UseValue(ref = '+name+'.'+fields[0][0]+')。'
      :t.kind==='option'&&base.kind==='schema'
       ?'先用 if let Some(row) = '+name+' 分支处理单行存在的情况，再引用 row 的标量字段。'
       :t.kind==='table'||t.kind==='viewport'
        ?'用 Table(data = '+name+') 展示行集；若要显示计数，对普通远端中间表使用 count() 得到标量，再用 UseValue 引用。'
        :'先在 data 中准备一个标量，再用 UseValue(ref = 标量名)。';
     err(ref,'UseValue requires a logical scalar reference; got '+show(t),{code:'use-value-type',end:ref.end,suggestion});
    }
    if(attrs.format)n.checkedTimeFormat=timeFormat(attrs.format,t,env).checked;
   }
  }
  for(const a of signature[n.name])if(builtinComponents[n.name].attributes[a].required&&!attrs[a])err(n,'Missing attribute '+a+' on '+n.name);
  const lookup=(a:string)=>{const v=attrs[a];if(v?.k!=='ref'||v.path.length!==1)err(v??n,a+' requires a declaration reference');const b=p.bindings.get(v.path[0]);if(!b&&failed.has(v.path[0]))throw new UpstreamTypeUnavailable();if(!b)err(v,'Unknown declaration '+v.path[0]);attributeType(a,b!.type);return b!;};
  if(['Table','ColumnChart'].includes(n.name)){const b=lookup('data');if((b.type.kind!=='table'&&b.type.kind!=='viewport')||b.type.inner?.kind!=='schema')invalidFigureData('data',attrs.data,b);const bound=presentationBound('data',b);if(bound)throw bound;if(n.name==='ColumnChart'&&b.viewport)n.checkedViewport={limit:Math.min(b.viewport.max_limit,100),offset:0};for(const a of n.name==='ColumnChart'?['x','value']:[]){if(attrs[a].k!=='projection')err(attrs[a],'Use $.field to select a row field');const t=checkedProjection(attrs[a],b.type.inner!);let numeric=present(t);while(numeric.kind==='nominal')numeric=numeric.inner!;if(a==='value'&&!['Int','Float'].includes(numeric.name??''))err(attrs[a],'Chart value must be numeric or a newtype with numeric representation');}}
  if(n.name==='Table'){
   const data=lookup('data'),rowFields=data.type.inner!.fields!,fields={...rowFields},spec=attrs.spec?figureSpec(attrs.spec,fields,n,env):{};
   const viewport=extractViewportSlice(spec,data,attrs.spec??n);
   for(const key of Object.keys(spec))if(!['columns','labels','title','precision','formats','value_labels'].includes(key))err(n,'Unknown Table option '+key);
   const columns=spec.columns??Object.keys(fields);
   if(!Array.isArray(columns)||columns.some((key:unknown)=>typeof key!=='string'||!Object.hasOwn(fields,key as string)))err(n,'Table columns must reference existing fields');
   if(spec.labels!==undefined&&(!spec.labels||typeof spec.labels!=='object'||Array.isArray(spec.labels)||Object.entries(spec.labels).some(([key,label])=>!Object.hasOwn(fields,key)||typeof label!=='string')))err(n,'Table labels require existing field names and text labels');
   if(spec.title!==undefined&&typeof spec.title!=='string')err(n,'Table title requires static text');
   if(spec.precision!==undefined)try{precision(spec.precision);}catch(e){err(n,(e as Error).message);}
   n.checkedPaths=Object.keys(fields).filter(key=>!Object.hasOwn(rowFields,key)).map(key=>key.split('.'));
   n.checkedSpec=spec;n.checkedFields=fields;
   if(viewport)n.checkedViewport=viewport;
   checkTableTotal(n,attrs.data);
  }
  if(n.name==='UseReport'&&lookup('ref').type.kind!=='report')err(n,'UseReport requires report');
  if(['UseValue','Table','ColumnChart','UseReport','br','hr'].includes(n.name)&&n.children.length)err(n,'Leaf component cannot have children');
  let invalidChild=false;
  function checkChild(c:Node,scope:Record<string,Type>){try{checkChildValue(c,scope);}catch(error){finding(error);invalidChild=true;}}
  function checkChildValue(c:Node,scope:Record<string,Type>){
   if(c.k==='literal')return;
   if(c.k==='iflet'){const t=infer(c.test,scope);if(t.kind!=='option')err(c.test,'if let Some requires Option(T)');const nested={...scope,[c.name]:t.inner!};c.yes.forEach((child:Node)=>checkChild(child,nested));c.no.forEach((child:Node)=>checkChild(child,scope));return;}
   if(c.k==='if'){bool(c.test,infer(c.test,scope));[...c.yes,...c.no].forEach((child:Node)=>checkChild(child,scope));return;}
   if(['Report','Answer'].includes(c.name))err(c,'Declare report separately and reference it with UseReport; Answer is the unique root');
   const t=tree(c,scope,activeContainer);if(!['content','figure'].includes(t.kind))err(c,'Expected inline content or a chart component');
  }
  n.children.forEach((c:Node)=>checkChild(c,env));if(invalidChild)throw new UpstreamTypeUnavailable();
  return{kind:n.name==='Answer'?'answer':n.name==='Report'?'report':n.name==='ColumnChart'?'figure':'content'};
 }
 const syntaxFindings:Fault[]=[];
 let parsedDeclarations:Node[];
 try{parsedDeclarations=parse(source,syntaxFindings);}catch(error){
  if(error instanceof Fault){
   diagnostics.report(faultDiagnostic(error,'syntax'));
   if(!partial)throw new DiagnosticFailure(source,diagnostics.list(),p.warnings);
   return p;
  }
  throw error;
 }
 const declarations=parsedDeclarations;
 for(const e of syntaxFindings)diagnostics.report(faultDiagnostic(e,'syntax'));
 // Type independent host declarations in source order, including parameters
 // between two queries. Restore the lexical environment before consuming proofs.
 const early=new Set<Node>(),dependent=new Set<string>(),seen=new Set<string>();
 for(const d of declarations){
  let defer=d.value?.k==='query'||d.value?.k==='tree'||seen.has(d.name);
  seen.add(d.name);
  if(!defer)referencesIn(d.value,n=>{if(n.k==='ref'&&dependent.has(n.path[0]))defer=true;});
  if(defer)dependent.add(d.name);
  else early.add(d);
 }
 const initialTypes=new Map(p.types);
 checkDeclarations([...early]);
 queries.prepare(declarations);
 const preparedBindings=new Map(p.bindings),preparedData=new Map(external),preparedTypes=new Map(p.types);
 p.bindings.clear();external.clear();p.types.clear();
 for(const [name,t] of initialTypes)p.types.set(name,t);
 checkDeclarations(declarations,early);
 function checkDeclarations(items:Node[],prepared?:Set<Node>){
 for(const d of items){
  if(prepared?.has(d)){
   const binding=preparedBindings.get(d.name),t=preparedTypes.get(d.name);
   if(binding){p.bindings.set(d.name,binding);external.set(d.name,preparedData.get(d.name)!);}
   if(t)p.types.set(d.name,t);
   continue;
  }
  asset=d.owner?d.owner+(d.label?' / '+d.label:''):d.name;
  if(d.k==='invalid'){failed.add(d.name);continue;}
  try{
  if(p.types.has(d.name)||p.bindings.has(d.name))err(d,'Duplicate declaration '+d.name);
  if(d.k==='type'){const t=type(d.value);if(t.kind==='nominal'&&d.value.name==='struct')t.name=d.name;p.types.set(d.name,t);continue;}
  let t:Type,kind='value',remote:Binding|undefined;
  if(d.value.k==='context'){
   if(d.declarationKind!=='data')err(d,'context! must directly initialize a top-level data declaration');
   if(p.contextType?.kind!=='schema')err(d,'context! requires a host-provided Schema contract');
   const fields:Record<string,Type>=Object.create(null);
   for(const field of d.value.fields){
    if(Object.hasOwn(fields,field.name))err(field,'Duplicate context field '+field.name);
    const selector=field.value;
    if(selector.k!=='ref'||selector.path.length!==1||!Object.hasOwn(contextSelectors,selector.path[0]))err(selector,'Context selection requires '+Object.keys(contextSelectors).join(' or '));
    const selected=contextSelectors[selector.path[0]],key=selected.key;
    if(!p.contextType!.fields![key])err(selector,'Host does not provide '+selector.path[0]);
    field.contextKey=key;field.resolvedType=selected.type;fields[field.name]=field.resolvedType;
   }
   t=d.value.resolvedType={kind:'schema',fields};
  }
  else if(d.value.k==='call'&&d.value.name==='input'){
   if(d.value.args.length!==0)err(d.value,'input() accepts no arguments; declare the input type with data request: Params = input();');
   if(!d.annotation)err(d,'input() requires an explicit Schema type annotation');
   t=type(d.annotation);if(t.kind!=='schema')err(d,'input() annotation must be Schema');
  }
  else if(d.value.k==='call'&&d.value.name==='table'){
   if(d.value.args.length!==1||d.value.args[0].k!=='array')err(d,'table requires a finite array of Schema rows');
   const rows=d.value.args[0].items;let element:Type;
   if(d.annotation){const annotated=type(d.annotation);if(annotated.kind!=='table'||annotated.inner?.kind!=='schema')err(d,'table annotation must be Table(Schema)');element=annotated.inner!;}
   else {if(!rows.length)err(d,'Empty table requires an explicit Table(Schema) annotation');element=infer(rows[0]);if(element.kind!=='schema')err(d,'table elements must be Schema rows');}
   for(const row of rows)assign(row,element);
   for(const field of Object.values(element.fields!))if(!['scalar','nominal'].includes(present(field).kind))err(d,'table fields must be logical scalars');
   t={kind:'table',inner:element};kind='literal_table';
  }
  else if(d.value.k==='query'){
   if(queries.intermediate(d.name))continue;
   const {binding,dependencies}=queries.compile(d);
   for(const [name,dependency] of dependencies)p.bindings.set(name,dependency);
   remote=binding;t=remote.type;kind=remote.kind;
  }
  else if(d.value.k==='tree'){t=tree(d.value.root);kind='tree';}
  else t=infer(d.value);
  if(!d.internal){
   const role=d.declarationKind;
   if(role==='data'&&['answer','figure','report','content'].includes(t!.kind))err(d,'data requires a data value; put charts inline in report or answer');
   if(['report','answer'].includes(role)&&(d.value.k!=='tree'||t!.kind!==role))err(d,role+' requires tree! with a '+(role==='answer'?'Answer':role==='report'?'Report':'chart or Table')+' root');
  }
  if(d.annotation){
   const wanted=type(d.annotation);
   if(!compatible(wanted,t!))err(d,'Declaration annotation expects '+show(wanted)+'; got '+show(t!),mismatchDetails(wanted,t!));
   if(wanted.kind==='option'&&t!.name==='None')t=wanted;
  }
  const alias=d.value.k==='ref'&&d.value.path.length===1?d.value.path[0]:undefined;
  const literalRows=kind==='literal_table'?d.value.args[0].items.length:undefined;
  const inherited=alias?p.bindings.get(alias):undefined;
  const binding:Binding=remote??{type:t!,kind,internal:!!d.internal,ast:d.value,parameters:[],
   hasBoundaryTie:!!alias&&!!p.bindings.get(alias)?.hasBoundaryTie,
   pivot:t!.evidence?.pivot,viewport:t!.evidence?.viewport,
   result:literalRows===undefined?inherited?.result:{element:t!.inner!,container:'table',minRows:literalRows,maxRows:literalRows,ordering:[]}};
  const data:ExternalData={type:t!,internal:binding.internal,result:binding.result,pivot:binding.pivot,hasBoundaryTie:binding.hasBoundaryTie,alias,literalRows};
  if(kind==='value'){try{data.value=constant(d.value);}catch(error){if(!(error instanceof Fault))throw error;}}
  external.set(d.name,data);
  p.bindings.set(d.name,binding);
  }catch(error){finding(error);if(!p.bindings.has(d.name)&&!p.types.has(d.name))failed.add(d.name);}
 }
 }
 if(diagnostics.hasErrors()&&!partial)throw new DiagnosticFailure(source,diagnostics.list(),p.warnings);
 if(p.bindings.get(p.answer)?.type.kind!=='answer'&&!diagnostics.hasErrors())diagnostics.report(faultDiagnostic(new Fault('One answer tree! { Answer [...] }; is required',source.length),'type'));
 if(diagnostics.hasErrors()&&!partial)throw new DiagnosticFailure(source,diagnostics.list(),p.warnings);return p;
}

function literalKeyBound(binding:Binding,column:string):number {
 if(binding.kind!=='literal_table')return Infinity;
 const keys=new Set<unknown>();
 for(const row of binding.ast.args[0].items){
  const value=row.fields?.find((field:Node)=>field.name===column)?.value;
  if(value?.k!=='literal')return Infinity;
  keys.add(value.value);
 }
 return keys.size;
}
