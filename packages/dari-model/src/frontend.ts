import {show,bindQueryResult,builtinTypes,componentContract,DiagnosticFailure,SourceOffsets,optional,MAX_RESULT_ROWS,
 type SourceHints,type CheckOptions,type Diagnostic,type Program,type Type,type Node} from '@local/dari-core';
import type {openModel,CompiledQuery,Outcome} from './telora-model.ts';
import {decodeOperations,type Step,type Declaration} from './frontend-operations.ts';
import {prepareFigures,type LabelPlan} from './frontend-figures.ts';

type Bridge=Awaited<ReturnType<typeof openModel>>;
type Query=Omit<CompiledQuery,'type'>&{evidence:CompiledQuery['type']};
type Scalar={logical:string;storage:string;nullable:boolean;measure?:Parameters<Bridge['withMeasure']>[1]};
export type Column={name:string;scalar:Scalar};
type External={name:string;logical:string;nullable:boolean};
type Inference={list:{Atom:Scalar}|{Record:Column[]}|null;scalar:Scalar|null;steps:Step[];components:{at:number;inputs:{source:string|null;scalar:Scalar|null;labels:LabelPlan[]}[]}[];name:string;role:string;logical:string;nullable:boolean;fields:External[];record:Column[]|null;
 declared:{Atom?:Scalar;Schema?:Column[];OptionalRow?:Column[];Table?:Column[]}|null;
 shape:{source:string;kind:string;columns:Column[];bounds:{min_rows:number;max_rows:number}}|null};
type Analysis={hints:{stop:number;source:{at:number;dataset:string;row:string|null;columns:[string,boolean|null][]}}[];parsed:{contract_id:string;bindings:Declaration[];inferences:Inference[]};operations:unknown[]|null;
 issues:{model:boolean;reason:string|null;related:NonNullable<Diagnostic['related']>;code:string;message:string;start_byte:number;end_byte:number;range?:Diagnostic['range'] | null;asset:string|null;severity:string;suggestion:string|null}[];
 batch:{accepted:boolean;queries:Outcome<Query>[];variants:Outcome<Query>[]} | null};

// Deserialize the result of one complete compiler request. No lookup here may
// call back into the model, acquire a database or evaluate a runtime value.
export function frontendProgram(source:string,bridge:Bridge,settings:CheckOptions,editorTypes?:Map<string,Type>,sourceHints?:SourceHints):Program {
 const {model}=bridge;
 const fragment=editorTypes!==undefined;
 const {hints,parsed,operations,issues,batch}:Analysis=bridge.frontend(source,fragment);
 if(parsed.contract_id!==model.contractId)throw Error('Unexpected program contract');
 const offsets=new SourceOffsets(source);
 if(sourceHints)for(const {source:hint,stop} of hints){
  const span=offsets.toChars({start:hint.at,end:stop});
  if(!span)continue;
  const store=(fields:{label:string;detail?:string}[])=>sourceHints.set(span.start,{stop:span.end,fields});
  if(!hint.row){
   const fields=model.datasets[hint.dataset]?.members??{};
   store(Object.entries(fields).map(([label,m])=>({label,detail:show(m.type)})));
  }else{
   const target=model.castTargets?.get(hint.row);
   const fields=[...target?.dimensions??[],...target?.measures??[]];
   store(hint.columns.map(([label,nullable])=>{
    const original=fields.find(f=>f.name===label)?.type_name;
    if(nullable===null)return {label,detail:original};
    const base=original?.replace(/^Option\((.*)\)$/,'$1');
    return {label,detail:base&&nullable?`Option(${base})`:base};
   }));
  }
 }
 const diagnostics:Diagnostic[]=issues.map(i=>{
  const span=offsets.toChars({start:i.start_byte,end:i.end_byte});
  if(!span&&i.start_byte!==i.end_byte)throw Error('Invalid compiler diagnostic span');
  const at=span?.start??0,end=span?.end??at;
  return {at,end,...(i.range?{range:i.range}:{}),expression:source.slice(at,end),asset:i.asset??undefined,code:i.code,message:i.message,
   stage:i.code==='syntax'?'syntax':i.model?'model':'type',
   reason:i.reason??undefined,related:i.related.length?i.related:undefined,
   suggestion:i.suggestion??undefined,severity:i.severity==='Warning'?'warning':'error'};
 });
 const failed=diagnostics.some(d=>d.severity==='error');
 if(failed&&!editorTypes)throw new DiagnosticFailure(source,diagnostics);
 const types=new Map(Object.entries({...builtinTypes,...settings.host?.types,...model.types}));
 function scalar({logical,nullable,storage,measure}:Scalar):Type {
  const base=types.get(logical)??bridge.typesByLogical.get(logical)??model.quantityTypes?.[logical];
  if(!base)throw Error('Missing compiled type '+logical+' ('+storage+')');
  const type=bridge.withMeasure(base,measure);
  return nullable?optional(type):type;
 }
 const schema=(cols:Column[]):Type=>({kind:'schema',fields:Object.fromEntries(cols.map(c=>[c.name,scalar(c.scalar)]))});
 const values=new Map(parsed.inferences.map(d=>[d.name,d]));
 for(const d of values.values())if(d.declared){
  const {Atom,Schema,OptionalRow,Table}=d.declared;
  if(Atom?.logical===d.name)types.set(d.name,{kind:'nominal',name:d.name,inner:types.get(Atom.storage)});
  else if(Atom)types.set(d.name,scalar(Atom));
  else if(Schema)types.set(d.name,schema(Schema));
  else if(OptionalRow)types.set(d.name,optional(schema(OptionalRow)));
  else if(Table)types.set(d.name,{kind:'table',inner:schema(Table)});
 }
 // A broken draft has no executable operations. Expose only completed
 // declaration types for editor lookups, never an executable partial Program.
 function arrayType(element:NonNullable<Inference['list']>):Type {
  return {kind:'array',inner:'Atom' in element?scalar(element.Atom):schema(element.Record)};
 }
 if(failed){
  const invalid=new Set(diagnostics.filter(d=>d.severity==='error').map(d=>d.asset));
  for(const d of values.values()){
   if(invalid.has(d.name))continue;
   if(d.list)editorTypes!.set(d.name,arrayType(d.list));
   else if(d.scalar)editorTypes!.set(d.name,scalar(d.scalar));
   else if(d.record)editorTypes!.set(d.name,schema(d.record));
   else if(d.shape){
    const row=schema(d.shape.columns),kind=d.shape.kind;
    editorTypes!.set(d.name,kind==='into_one'?row:kind==='into_opt'?optional(row):{kind,inner:row});
   }
  }
  throw new DiagnosticFailure(source,diagnostics);
 }
 if(!operations||!batch?.accepted)throw Error('Incomplete compiler response');
 const nodes=decodeOperations(source,operations,parsed.bindings,types,offsets,parsed.inferences.flatMap(d=>d.steps),schema);
 const p:Program={...settings,types,bindings:new Map(),source,answer:'answer',treeNodes:[],references:[],warnings:diagnostics,
  modelContractId:model.contractId,modelImplementationId:model.implementationId};
 const environment=new Map(parsed.inferences.flatMap(d=>d.fields.map(f=>[f.name,f] as const)));
 const queries=new Map(batch.queries.map(q=>[q.name,q]));
 function load(ast:Node,r:Query){
  if(fragment)for(const use of r.references){
   const dataset=model.datasets[use.dataset];
   if(!dataset)continue;
   const at=offsets.toChars({start:use.at,end:use.at})?.start;
   if(at===undefined)throw Error('Invalid query reference offset');
   const rootType:Type={kind:'schema',fields:Object.fromEntries(Object.entries(dataset.members).map(([name,m])=>[name,m.type]))};
   const type=use.member?rootType.fields![use.member]:rootType;
   if(type)p.references.push({at,path:use.member?[use.alias,use.member]:[use.alias],rootType,type,
    symbol:use.member?use.dataset+'.'+use.member:use.dataset});
  }
  const shape=bridge.loadQuery(r,[...environment.values()]);
  if(shape.maxRows===undefined||shape.maxRows>MAX_RESULT_ROWS)throw Error('Missing remote row bound');
  const parameters=r.parameters.map(({name,field})=>{
   const path=name.split('.');
   const ref:Node={k:'ref',at:ast.at,path};
   return field?{k:'field',at:ast.at,base:ref,field}:ref;
  });
  return bindQueryResult(ast,parameters,shape);
 }
 // The compiler records the selected proof variant per consumer. Only load
 // complete pivot plans actually consumed by a table in this program.
 const selected=new Map<number,string>();
 const presentationTypes=new Map<number,Type>();
 const labelPlans=new Map<number,LabelPlan[]>();
 for(const d of values.values())for(const c of d.components){
  const labels=c.inputs.flatMap(i=>i.labels);
  if(labels.length)labelPlans.set(offsets.toChars({start:c.at,end:c.at})!.start,labels);
  const input=c.inputs.find(i=>i.scalar)?.scalar;
  if(input)presentationTypes.set(offsets.toChars({start:c.at,end:c.at})!.start,scalar(input));
  const key=c.inputs.find(i=>i.source?.endsWith('#complete'))?.source;
  if(key)selected.set(offsets.toChars({start:c.at,end:c.at})!.start,key);
 }
 function hydrate(node:Node):void {
  if(!node||typeof node!=='object')return;
  for(const [key,child] of Object.entries(node)){
   if(key==='resolvedType'||key==='enumVariant')continue;
   if(Array.isArray(child))child.forEach(hydrate);
   else if(child&&typeof child==='object')hydrate(child as Node);
  }
  if(node.k==='element'&&node.name==='UseValue'){
   const type=presentationTypes.get(node.at);
   if(!type)throw Error('Missing scalar presentation type');
   node.attrs.find((a:Node)=>a.name==='ref').value.resolvedType=type;
  }
  if(fragment&&node.k==='element')p.treeNodes.push({at:node.at,name:node.name,contract:componentContract(node.name,p.host),
   attributes:node.attrs.map((a:Node)=>({at:a.at,name:a.name}))});
  if(node.k==='element'&&selected.has(node.at)){
   const key=selected.get(node.at)!;
   const ref=node.attrs.find((a:Node)=>a.name==='data').value;
   if(!p.bindings.has(key)){
    const variant=batch!.variants.find(v=>v.name===key);
    if(!variant?.result)throw Error('Missing selected display variant '+key);
    p.bindings.set(key,{...load(ref,variant.result),internal:true});
   }
   ref.path=[key];
  }
 }
 for(const [name,ast] of nodes){
  const d=values.get(name)!;
  if(ast.k==='query'){
   const q=queries.get(name);
   if(!q?.result)throw Error('Missing query proof '+name);
   p.bindings.set(name,load(ast,q.result));
   for(const e of q.exports){
    const col=q.result.evidence.columns[e.column];
    environment.set(e.name,{name:e.name,logical:col.logical,nullable:col.nullable||e.lift});
   }
   continue;
  }
  hydrate(ast);
  const alias=ast.k==='ref'&&ast.path.length===1?p.bindings.get(ast.path[0]):undefined;
  let type:Type,kind='value',result=alias?.result;
  if(ast.k==='tree'){
   kind='tree';type={kind:d.role==='AnswerDecl'?'answer':d.role==='ReportDecl'?'report':'content'};
  }else if(alias)type=alias.type;
  else if(ast.k==='context')type={kind:'schema',fields:Object.fromEntries(ast.fields.map((f:Node)=>[f.name,f.resolvedType]))};
  else if(d.list)type=arrayType(d.list);
  else if(d.record)type=schema(d.record);
  else if(d.shape){
   const {columns,bounds,kind:container}=d.shape;
   const element=schema(columns);
   if(container==='table'){
    kind='literal_table';type={kind:'table',inner:element};
    result={element,container,minRows:bounds.min_rows,maxRows:bounds.max_rows,ordering:[]};
   }else if(container==='into_opt')type=optional(element);
   else if(container==='into_one')type=element;
   else throw Error('Unrecognized value container '+container);
  }else if(d.scalar)type=scalar(d.scalar);
  else throw Error('Missing scalar type for '+name);
  if(kind==='value')ast.resolvedType=type;
  p.bindings.set(name,{ast,kind,type,result,parameters:[],pivot:type.evidence?.pivot,viewport:type.evidence?.viewport,
   hasBoundaryTie:alias?.hasBoundaryTie});
 }
 prepareFigures(p,labelPlans);
 return p;
}
