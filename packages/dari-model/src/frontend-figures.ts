import type {Node,Program,Type} from '@local/dari-core';

export type LabelPlan={field:string;source:string|null;key_column:string;columns:string[];same_viewport:boolean};
type Fields=Record<string,Type>;
type Format={time_zone?:Node;date_style?:string};
const durationMs:Record<string,number>={milliseconds:1,seconds:1000,minutes:60000,hours:3600000,days:86400000};

function named(nodes:Node[]):Record<string,Node>{
 return Object.fromEntries(nodes.map(({name,value})=>[name,value]));
}

// 展示单位只作用于当前组件的字段副本。
function applyScales(fields:Fields,scales:Record<string,{factor:number;unit:string}>){
 for(const [key,{factor,unit}] of Object.entries(scales)){
  const field=fields[key],optional=field.kind==='option';
  const display={...(optional?field.inner!:field),presentation:{multiplier:factor,suffix:' '+unit}};
  fields[key]=optional?{...field,inner:display}:display;
 }
}

/** 将 Telora 已解析的展示配置写回各棵运行时树。绑定和查询证据由调用方准备。 */
export function prepareFigures(program:Program,plans:ReadonlyMap<number,LabelPlan[]>):void {
 const {bindings,types,host}=program;
 function config(node:Node):Node {
  while(node.k==='ref'&&node.path.length===1){
   const binding=bindings.get(node.path[0]);
   if(!binding)break;
   node=binding.ast;
  }
  return node;
 }

 function option(node:Node,fields?:Fields):any {
  switch(node.k){
   case 'literal':return node.value;
   case 'array':return node.items.map((item:Node)=>option(item,fields));
   case 'object':return Object.fromEntries(node.fields.map((f:Node)=>[f.name,option(f.value,fields)]));
   case 'projection':{
    const path:string[]=node.path,key=path.join('.');
    if(fields&&path.length>1){
     let type:Type={kind:'schema',fields},optional=false;
     for(const part of path){
      type=type.fields![part.replace(/\?$/,'')];
      if(part.endsWith('?')){type=type.inner!;optional=true;}
     }
     fields[key]=optional&&type.kind!=='option'?{kind:'option',inner:type}:type;
    }
    return key;
   }
   case 'ref':{
    const [name,...path]=node.path;
    const split=name.lastIndexOf('::');
    if(split>=0){
     const enumName=name.slice(0,split);
     return Object.freeze({[Symbol.for('dari.enum')]:true,enum:types.get(enumName)?.name??enumName,variant:name.slice(split+2)});
    }
    const binding=bindings.get(name);
    if(!binding)break;
    let value='value' in binding?binding.value:option(binding.ast,fields);
    for(const key of path)value=value[key];
    return value;
   }
   case 'unary':if(node.op==='-')return -option(node.value,fields);break;
   case 'binary':{
    const left=option(node.left,fields),right=option(node.right,fields);
    if(node.op==='+')return left+right;
    if(node.op==='-')return left-right;
    if(node.op==='*')return left*right;
    break;
   }
   case 'call':if(Object.hasOwn(durationMs,node.name))return option(node.args[0])*durationMs[node.name];break;
  }
  throw Error('Unsupported presentation option '+node.k+' at '+node.at);
 }

 function timeFormat(node:Node):Format {
  const {time_zone,date_style}=named(config(node).fields);
  return {...(time_zone?{time_zone}:{}),...(date_style?{date_style:option(date_style).variant}:{})};
 }

 function label(field:Node,at:number){
  const expression=field.value;
  const unwrap=expression.k==='call'&&expression.name==='unwrap_or';
  const fallback=unwrap?expression.args[1]:undefined;
  const lookup=unwrap?expression.args[0]:expression;
  const entries=lookup.args[1];
  const plan=plans.get(at)?.find(p=>p.field===field.name);
  if(!plan)throw Error('Missing compiled label plan for '+field.name);
  if(plan.source===null)return {entries:config(entries),fallback};
  return {entries:{...entries,path:[plan.source]},fallback,keyColumn:plan.key_column,
   labelColumns:plan.columns,...(plan.same_viewport?{sameViewport:true}:{})};
 }

 function figure(node:Node,attrs:Record<string,Node>){
  const dataName=attrs.data.path[0],data=bindings.get(dataName)!;
  const row=data.type.inner!.fields!,fields={...row};
  const options:Node[]=attrs.spec?config(attrs.spec).fields:node.attrs.filter((a:Node)=>a.name!=='data'&&a.name!=='nodes');
  const spec:Record<string,any>=Object.create(null);
  for(const {name,value} of options){
   if(name==='formats'){
    const formats:Record<string,Format>=Object.fromEntries(config(value).fields.map((f:Node)=>[f.name,timeFormat(f.value)]));
    node.checkedTimeFormats=formats;
    // 运行时在当前上下文中求值时区，再替换 spec 中的样例。
    spec.formats=Object.fromEntries(Object.entries(formats).map(([key,format])=>[key,{
     ...format,...(format.time_zone?{time_zone:'UTC'}:{})
    }]));
   }else if(name==='value_labels'){
    const labels:Node[]=config(value).fields;
    node.checkedValueLabels=Object.fromEntries(labels.map(f=>[f.name,label(f,node.at)]));
    spec.value_labels=Object.fromEntries(labels.map(f=>[f.name,{entries:[]}]));
   }else spec[name]=option(value,fields);
  }
  const checkedSpec=node.checkedSpec={...spec};
  const table=node.name==='Table';
  if(data.pivot){
   if(table){node.checkedFields=fields;return;}
   const {index,columns,values}=data.pivot;
   Object.assign(checkedSpec,{x:index,series:columns,value:values});
  }
  if(table){
   if(checkedSpec.scales){applyScales(fields,checkedSpec.scales);delete checkedSpec.scales;}
   const sort=data.sortHeader;
   if(sort&&(checkedSpec.columns??Object.keys(fields)).includes(sort.key))
    node.checkedSortHeader={column:sort.key,direction:sort.direction};
  }
  node.checkedFields=fields;
  const paths=Object.keys(fields).filter(key=>!Object.hasOwn(row,key));
  if(paths.length)node.checkedPaths=paths.map(key=>key.split('.'));
  if(data.viewport){
   const overview=data.viewport.has_overview&&['BarChart','GroupedBarChart'].includes(node.name);
   node.checkedViewport={limit:Math.min(data.viewport.max_limit,table?10:overview?20:100),offset:0};
  }
 }

 function visit(node:Node){
  if(node.k==='sequence'){node.children.forEach(visit);return;}
  if(node.k==='if'||node.k==='iflet'){
   node.yes.forEach(visit);
   node.no.forEach(visit);
   return;
  }
  if(node.k!=='element')return;
  if(node.name==='UseValue'){
   const attrs=named(node.attrs);
   if(attrs.precision)node.checkedPrecision=option(attrs.precision);
   if(attrs.format)node.checkedTimeFormat=timeFormat(attrs.format);
  }else if(node.name==='Table'||host?.components.includes(node.name)||node.name.endsWith('Chart')){
   figure(node,named(node.attrs));
  }
  for(const child of node.children)visit(child);
 }
 for(const binding of bindings.values())if(binding.kind==='tree')visit(binding.ast.root);
}
