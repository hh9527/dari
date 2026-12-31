import {show,builtinTypes,componentContract,DiagnosticFailure,SourceOffsets,optional,MAX_RESULT_ROWS,
 type SourceHints,type CheckOptions,type Diagnostic,type Program,type Type,type CheckedIntent} from '@local/dari-core';
import type {openModel,CompiledQuery,Outcome,WireScalar,QueryExternal} from './telora-model.ts';
import type {EmitterArtifact,Generated,Plan,Layout,Statement} from './program.ts';

export type AnalysisLayout=Layout & Pick<Program,'treeNodes'|'references'>;

// Only projected evidence and physical execution metadata survive this boundary.
function queryLayout(name:string,at:number,shape:CheckedIntent,internal:boolean){
 const {element,resultKind,viewport,container,pivot,ordering=[],boundaryTie,columns,minRows,maxRows,keyColumns,pivotIndexBound,pivotColumnBound}=shape;
 const fields=element.fields!,business=viewport?.business_pivot;
 const base:Type=pivot?{kind:'pivot',inner:element,fields:{index:fields[pivot.index],key:fields[pivot.columns],value:fields[pivot.values]}}
  :resultKind==='into_scalar'?builtinTypes.Int:resultKind==='into_one'?element:resultKind==='into_opt'?optional(element):{kind:container,inner:element};
 const {contractId,inputDigest}=shape.receipt;
 const type:Type={...base,evidence:{contractId,inputDigest,ordering,boundaryTie,columns,minRows,maxRows,keyColumns,pivot,pivotIndexBound,pivotColumnBound,viewport,resultKind}};
 return {type,kind:'model',at,owner:name,internal,planId:name,parameterTypes:(shape.plan as Statement<Type>).parameterTypes,resultKind,pivot,viewport,includeTotal:!!viewport,
  viewPriority:!!business,businessSeriesLimit:business?.rank_columns?business.max_columns:undefined,
  hasBoundaryTie:!!boundaryTie,sortHeader:ordering[0],result:{element,container:resultKind==='into_opt'?'option' as const:container,minRows,maxRows,keyColumns,ordering:[...ordering]}};
}

type Bridge=Awaited<ReturnType<typeof openModel>>;
type Query=Omit<CompiledQuery,'type'>&{evidence:CompiledQuery['type']};
type Scalar=WireScalar;
export type Column={name:string;scalar:Scalar};
type External={name:string;logical:string;nullable:boolean};
type Declared={Atom?:Scalar;Schema?:Column[];OptionalRow?:Column[];Table?:Column[];Nested?:{nullable:boolean;fields:[string,Declared][]}};
type Inference={list:{Atom:Scalar}|{Record:Column[]}|null;scalar:Scalar|null;at:number;components:{name:string;at:number;attributes?:{name:string;at:number}[];inputs:{source:string|null;scalar:Scalar|null}[]}[];name:string;role:string;logical:string;nullable:boolean;fields:External[];record:Column[]|null;
 declared:Declared|null;
 shape:{source:string;kind:string;columns:Column[];bounds:{min_rows:number;max_rows:number}}|null};
type Analysis={hints?:{stop:number;source:{at:number;dataset:string;row:string|null;columns:[string,boolean|null][]}}[];parsed:{contract_id:string;inferences:Inference[]};artifact:EmitterArtifact|null;
 issues:{model:boolean;reason:string|null;related:NonNullable<Diagnostic['related']>;code:string;message:string;start_byte:number;end_byte:number;range?:Diagnostic['range'] | null;asset:string|null;severity:string;suggestion:string|null}[];
 batch:{accepted:boolean;queries:Outcome<Query>[];variants:Outcome<Query>[]} | null};

// Deserialize the result of one complete compiler request. No lookup here may
// call back into the model, acquire a database or evaluate a runtime value.
export function frontendProgram(source:string,bridge:Bridge,settings:CheckOptions,editorTypes?:Map<string,Type>,sourceHints?:SourceHints,checkOnly=false):{program:AnalysisLayout;generated?:Generated} {
 const {model}=bridge;
 const fragment=editorTypes!==undefined;
 const {hints,parsed,artifact,issues,batch}:Analysis=bridge.frontend(source,fragment?'analyze':checkOnly?'check':'compile');
 if(parsed.contract_id!==model.contractId)throw Error('Unexpected program contract');
 const offsets=new SourceOffsets(source);
 if(sourceHints)for(const {source:hint,stop} of hints??[]){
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
 const local=new Map(Object.entries({...builtinTypes,...model.quantityTypes,...settings.host?.types}));
 const types=new Map([...local,...Object.entries(model.types??{})]);
 const scalar=(descriptor:Scalar)=>bridge.decodeScalar(descriptor,local);
 const schema=(cols:Column[]):Type=>({kind:'schema',fields:Object.fromEntries(cols.map(c=>[c.name,scalar(c.scalar)]))});
 function declaration({Atom,Schema,OptionalRow,Table,Nested}:Declared):Type {
  if(Atom)return scalar(Atom);
  if(Schema)return schema(Schema);
  if(OptionalRow)return optional(schema(OptionalRow));
  if(Table)return {kind:'table',inner:schema(Table)};
  if(!Nested)throw Error('Missing declared type');
  const row:Type={kind:'schema',fields:Object.fromEntries(Nested.fields.map(([name,t])=>[name,declaration(t)]))};
  return Nested.nullable?optional(row):row;
 }
 const recordType=(d:Inference)=>d.declared?declaration(d.declared):schema(d.record!);
 const values=new Map(parsed.inferences.map(d=>[d.name,d]));
 for(const d of values.values())if(d.role==='TypeDecl'&&d.declared){
  const {Atom}=d.declared;
  if(Atom?.logical===d.name)types.set(d.name,{kind:'nominal',name:d.name,inner:types.get(Atom.storage)});
  else types.set(d.name,declaration(d.declared));
  local.set(d.name,types.get(d.name)!);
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
   else if(d.record)editorTypes!.set(d.name,recordType(d));
   else if(d.shape){
    const row=schema(d.shape.columns),kind=d.shape.kind;
    editorTypes!.set(d.name,kind==='into_one'?row:kind==='into_opt'?optional(row):{kind,inner:row});
   }
  }
  throw new DiagnosticFailure(source,diagnostics);
 }
 if(!batch?.accepted)throw Error('Incomplete compiler response');
 if(!fragment&&!artifact)throw Error('Missing generated Dari artifact');
 const presentation:Layout['presentation']=new Map();
 const p:AnalysisLayout={host:settings.host!,contextContractId:settings.contextContractId!,types,bindings:new Map(),source,answer:'answer',treeNodes:[],references:[],warnings:diagnostics,
  presentation,modelContractId:model.contractId,modelImplementationId:model.implementationId};
 function position(at:number){
  if(at===0)return 0;
  const pos=offsets.toChars({start:at,end:at});
  if(!pos)throw Error('Invalid compiler source offset');
  return pos.start;
 }
 const environment=new Map<string,QueryExternal>();
 for(const d of values.values()){
  const fields=new Map(d.record?.map(c=>[`${d.name}.${c.name}`,c.scalar]));
  for(const f of d.fields){
   const descriptor=f.name===d.name?d.scalar:fields.get(f.name);
   const type=descriptor?scalar(descriptor):local.get(f.logical);
   environment.set(f.name,{...f,type});
  }
 }
 const plans=new Map<string,Plan>();
 function load(outcome:Outcome<Query>,internal=false){
  const {name,result:r}=outcome;
  if(!r)return; // Inlined intermediate relations have no executable plan.
  if(plans.has(name))throw Error('Duplicate query proof '+name);
  const at=position(values.get(name)?.at??artifact?.manifest.nodes[name]?.at??0);
  if(fragment)for(const use of r.references){
   const dataset=model.datasets[use.dataset];
   if(!dataset)continue;
   const at=position(use.at);
   const rootType:Type={kind:'schema',fields:Object.fromEntries(Object.entries(dataset.members).map(([name,m])=>[name,m.type]))};
   const type=use.member?rootType.fields![use.member]:rootType;
   if(type)p.references.push({at,path:use.member?[use.alias,use.member]:[use.alias],rootType,type,
    symbol:use.member?use.dataset+'.'+use.member:use.dataset});
  }
  const shape=bridge.loadQuery(r,[...environment.values()]);
  if(shape.maxRows===undefined||shape.maxRows>MAX_RESULT_ROWS)throw Error('Missing remote row bound');
  const {plan,parameters,constants,dependencies}=r;
  plans.set(name,{plan,parameters,constants,dependencies});
  p.bindings.set(name,queryLayout(name,at,shape,internal));
  for(const e of outcome.exports){
   const col=r.evidence.columns[e.column];
   const type=shape.element.fields![col.name];
   environment.set(e.name,{name:e.name,logical:col.logical,nullable:col.nullable||e.lift,type});
  }
 }
 for(const q of batch.queries)load(q);
 const needed=new Set(Object.values(artifact?.manifest.plans??{}).map(ref=>ref.batch));
 for(const q of batch.variants)if(needed.has(q.name))load(q,true);
 for(const d of values.values()){
  const {name,logical,shape}=d;
  if(d.role==='TypeDecl'||p.bindings.has(name)||!logical&&!shape&&!d.list&&!d.record&&!d.scalar)continue;
  let type:Type,kind='value',result;
  if(logical==='TreeNodes'){
   kind='tree';type={kind:d.role==='AnswerDecl'?'answer':d.role==='ReportDecl'?'report':'content'};
  }else if(logical==='Context'){
   type={kind:'schema',fields:Object.fromEntries(d.fields.map(f=>{
    const t=local.get(f.logical);
    if(!t)throw Error('Unknown context descriptor '+f.logical);
    return [f.name.slice(name.length+1),f.nullable?optional(t):t];
   }))};
  }else if(d.list)type=arrayType(d.list);
  else if(d.record)type=recordType(d);
  else if(shape){
   const {columns,bounds,kind:container}=shape;
   const element=schema(columns);
   if(container==='table'||container==='viewport'){
    const upstream=p.bindings.get(shape.source);
    if(upstream){type=upstream.type;result=upstream.result;}
    else {
     type={kind:container,inner:element};
     result={element,container:container as 'table'|'viewport',minRows:bounds.min_rows,maxRows:bounds.max_rows,ordering:[]};
    }
   }else if(container==='into_opt')type=optional(element);
   else if(container==='into_one')type=element;
   else throw Error('Unrecognized value container '+container);
  }else if(d.scalar)type=scalar(d.scalar);
  else throw Error('Missing value descriptor for '+name);
  p.bindings.set(name,{at:position(d.at),owner:name,kind,type,result,pivot:type.evidence?.pivot,
   viewport:type.evidence?.viewport,hasBoundaryTie:!!type.evidence?.boundaryTie});
 }
 for(const d of values.values())for(const c of d.components){
  const at=position(c.at);
  if(fragment)p.treeNodes.push({at,name:c.name,contract:componentContract(c.name,p.host),
   attributes:(c.attributes??[]).map(a=>({name:a.name,at:position(a.at)}))});
  const input=c.inputs.find(i=>i.scalar)?.scalar;
  presentation.set(c.at,{owner:d.name,at,name:c.name,...(input?{resolvedType:scalar(input)}:{})});
 }
 if(!artifact)return {program:p};
 const {manifest,executable}=artifact;
 if(manifest.contract_id!==model.contractId||manifest.dialect!==bridge.dialect)throw Error('Invalid generated program contract');
 const linked=Object.fromEntries(Object.entries(manifest.plans).map(([id,ref])=>{
  const plan=plans.get(ref.batch);
  if(!plan)throw Error('Missing query proof '+ref.batch);
  if(id!==ref.batch)p.bindings.set(id,{...p.bindings.get(ref.batch)!,planId:id,internal:true});
  return [id,plan];
 }));
 return {program:p,generated:{manifest:{...manifest,plans:linked},executable}};
}
