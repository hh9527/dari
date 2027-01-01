import {createHash} from 'node:crypto';
import {builtinTypes,instantWireCodec,type Binding,type RuntimeProgram,type Program,type HostPort,type Type,type ValueCodec} from '@local/dari-core';
import {primaryCodecs} from '@local/dari-core/codecs';
import {makeCodec,unwrapWireDecode,wrapCodecWithWireDecode,type CodecDescriptors,type WireDecode} from './codec-descriptors.ts';
import {loadArtifact,validateArtifact} from './artifact-loader.ts';
import type {ModelDialect} from './dialect.ts';
import type {CompiledQuery} from './telora-model.ts';

type Execution=RuntimeProgram['execution'];
export type Plan=Pick<CompiledQuery,'plan'|'parameters'|'constants'|'dependencies'>;
type Manifest<P>={version:1;type_names:string[];contract_id:string;dialect:ModelDialect;root:'answer';nodes:Execution['manifest']['nodes'];
 plans:Record<string,P>;views:Record<string,{state:Record<string,{kind:'int';initial:number;min:number;max?:number}>}>};
export type EmitterArtifact={manifest:Manifest<{batch:string}>;executable:string};
export type Generated={manifest:Manifest<Plan>;executable:string};
type CodecRef = {builtin:string} | {descriptor:CodecDescriptors['codecs'][number]};
type Descriptor=Omit<Type,'fields'|'inner'|'meanResult'|'input'|'output'|'codec'>&{
 fields?:Record<string,number>;inner?:number;meanResult?:number;input?:number;output?:number;
 codec?:CodecRef;operations?:ValueCodec['operations'];wireDecode?:WireDecode;wireDecodeNullable?:boolean;
};
export type Statement<T>={checked:Plan['plan'];constants:Map<number,unknown>;parameterTypes:Map<number,T>};
type Slot<T>=Omit<Binding,'ast'|'parameters'|'result'|'type'|'modelPlan'>&{at:number;owner:string;type:T;
 result?:Omit<NonNullable<Binding['result']>,'element'>&{element:T};planId?:string;parameterTypes?:Map<number,T>};
type Presentation<T>={owner:string;at:number;name:string;resolvedType?:T};
type Slots<T>={bindings:Map<string,Slot<T>>;presentation:Map<number,Presentation<T>>;types:Map<string,T>};
type Contracts={modelContractId:string;modelImplementationId:string;contextContractId:string;answer:string;warnings:Program['warnings']};
export type Layout=Slots<Type>&Contracts&{source:string;host:HostPort};
export type CompiledProgram=Generated&Slots<number>&Contracts&{
 format:'dari-js';version:2;dialect:ModelDialect;hostContractId:string;sourceDigest:string;integrity:string;descriptors:Descriptor[];
};

function builtins(host:HostPort){
 const codecs=new Map<string,ValueCodec>();
 for(const [name,codec] of Object.entries(primaryCodecs))codecs.set('primary/'+name,codec);
 for(const [name,type] of Object.entries({...builtinTypes,...host.types}))if(type.codec)codecs.set('type/'+name,type.codec);
 codecs.set('wire/EpochMillis',instantWireCodec('EpochMillis'));
 codecs.set('wire/DateTimeUtc',instantWireCodec('DateTimeUtc'));
 return codecs;
}

const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
// Origin is restricted to the private compiler channel. The digest detects
// corruption in transit, including changes to physical bindings or contracts.
function checksum(data:Omit<CompiledProgram,'integrity'>){
 return digest(JSON.stringify(data,(_,value)=>value instanceof Map?[...value]:value));
}

function mapFields<T,U>(fields:Record<string,T>,map:(value:T)=>U){
 return Object.fromEntries(Object.entries(fields).map(([key,value])=>[key,map(value)]));
}
function mapSlots<T,U>(layout:Slots<T>,map:(value:T)=>U):Slots<U>{
 const bindings=new Map<string,Slot<U>>();
 for(const [name,{type,result,parameterTypes,...slot}] of layout.bindings){
  bindings.set(name,{...slot,type:map(type),result:result&&{...result,element:map(result.element)},
   parameterTypes:parameterTypes&&new Map([...parameterTypes].map(([i,t])=>[i,map(t)]))});
 }
 const presentation=new Map<number,Presentation<U>>();
 for(const [at,{resolvedType,...meta}] of layout.presentation){
  presentation.set(at,{...meta,resolvedType:resolvedType===undefined?undefined:map(resolvedType)});
 }
 return {bindings,presentation,types:new Map([...layout.types].map(([name,t])=>[name,map(t)]))};
}

// All edges in the flat descriptor table point backwards. No compiler objects,
// source expressions or object-identity registrations cross the worker channel.
export function sealArtifact(layout:Layout,generated:Generated,dialect:ModelDialect,descriptors:CodecDescriptors,modelCodecs:Record<string,ValueCodec>):CompiledProgram {
 const {host,source,modelContractId,modelImplementationId,contextContractId,answer,warnings}=layout;
 validateArtifact(generated,{contract_id:modelContractId,dialect});
 const refs=new Map<ValueCodec,CodecRef>();
 for(const [builtin,codec] of builtins(host))refs.set(codec,{builtin});
 for(const {key,codec} of descriptors.types)refs.set(modelCodecs[key],{descriptor:descriptors.codecs[codec]});
 const table:Descriptor[]=[],ids=new Map<Type,number>();
 function describe(t:Type):number {
  const known=ids.get(t);if(known!==undefined)return known;
  const {codec,inner,fields,meanResult,input,output,...base}=t;
  const d:Descriptor={...base,fields:fields&&mapFields(fields,describe),inner:inner&&describe(inner),
   meanResult:meanResult&&describe(meanResult),input:input&&describe(input),output:output&&describe(output)};
  if(codec){
   const wrapped=unwrapWireDecode(codec);
   const lookupCodec=wrapped?wrapped.base:codec;
   d.codec=refs.get(lookupCodec)??[...refs].find(([c])=>c.parse===lookupCodec.parse&&c.decode===lookupCodec.decode&&c.encode===lookupCodec.encode)?.[1];
   if(!d.codec)throw Error('Unregistered runtime codec '+t.name);
   d.operations=codec.operations;
   if(wrapped){
    d.wireDecode=wrapped.wireDecode;
    d.wireDecodeNullable=wrapped.nullable;
   }
  }
  const id=table.push(d)-1;ids.set(t,id);return id;
 }
 const slots=mapSlots(layout,describe);
 const data:Omit<CompiledProgram,'integrity'>={format:'dari-js',version:2,...generated,dialect,hostContractId:host.contractId,
  modelContractId,modelImplementationId,contextContractId,sourceDigest:digest(source),answer,warnings,...slots,descriptors:table};
 return {...data,integrity:checksum(data)};
}

export type ActiveProgram=Omit<RuntimeProgram,'statement'>&Pick<Layout,'warnings'>&{statement(id:string):Statement<Type>};
// Both preview and execution use the loader's immutable physical plan. Slots
// retain only the compiler's parameter codecs and a reference to that plan.
export function activate(layout:Layout,execution:Execution,sourceDigest=digest(layout.source)):ActiveProgram {
 const plans=execution.manifest.plans as Readonly<Record<string,Plan>>;
 for(const [id,{plan}] of Object.entries(plans)){
  const b=layout.bindings.get(id);
  if(b?.planId!==id||!b.parameterTypes||plan.receipt?.contractId!==layout.modelContractId||
     plan.receipt.inputDigest!==b.type.evidence?.inputDigest)throw Error('Invalid query receipt '+id);
 }
 for(const b of layout.bindings.values())if(b.kind==='model'&&(!b.planId||!Object.hasOwn(plans,b.planId)))throw Error('Missing query plan '+b.owner);
 function statement(id:string):Statement<Type>{
  const parameterTypes=layout.bindings.get(id)?.parameterTypes;
  if(!parameterTypes||!Object.hasOwn(plans,id))throw Error('Undeclared query plan '+id);
  const {plan:checked,constants:literals}=plans[id];
  const constants=new Map(literals.map(({index,value,factor})=>[index,factor==null?value:Number(value)*factor]));
  return {checked,constants,parameterTypes};
 }
 return {...layout,sourceDigest,execution,statement};
}
export function openArtifact(input:CompiledProgram,source:string|undefined,dialect:ModelDialect,implementationId:string,host:HostPort,contextContractId:string):ActiveProgram {
 if(input.format!=='dari-js'||input.version!==2||typeof input.sourceDigest!=='string'||!/^[a-f0-9]{64}$/.test(input.sourceDigest)||
    (source!==undefined&&input.sourceDigest!==digest(source))||input.dialect!==dialect||input.hostContractId!==host.contractId||
    input.contextContractId!==contextContractId||input.modelImplementationId!==implementationId||!input.modelContractId||input.modelContractId!==input.manifest.contract_id)
  throw Error('Compiled program does not match source or execution contracts');
 const {integrity,...p}=structuredClone(input);
 if(integrity!==checksum(p))throw Error('Compiled program integrity mismatch for execution contracts');
 const execution=loadArtifact(p,{contract_id:p.modelContractId,dialect});
 const known=builtins(host),table:Type[]=[];
 function type(id:number):Type {
  if(!Number.isSafeInteger(id)||id<0||id>=table.length)throw Error('Invalid runtime type descriptor');
  return table[id];
 }
 const child=(id?:number)=>id===undefined?undefined:type(id);
 for(const {codec:ref,operations,wireDecode,wireDecodeNullable,fields,inner,input,output,meanResult,...base} of p.descriptors){
  const t:Type={...base,fields:fields&&mapFields(fields,type),inner:child(inner),input:child(input),output:child(output),meanResult:child(meanResult)};
  if(ref){
   const baseCodec='builtin' in ref?known.get(ref.builtin):makeCodec(ref.descriptor,primaryCodecs);
   if(!baseCodec)throw Error('Unknown runtime codec');
   const withOps=operations?{...baseCodec,operations}:baseCodec;
   t.codec=wireDecode?wrapCodecWithWireDecode(withOps,wireDecode,Boolean(wireDecodeNullable)):withOps;
  }
  table.push(t);
 }
 const slots=mapSlots(p,type);
 if(slots.bindings.get(p.answer)?.type.kind!=='answer'||p.answer!==execution.manifest.root)throw Error('Missing checked answer');
 return activate({source:source??'',answer:p.answer,...slots,modelContractId:p.modelContractId,modelImplementationId:implementationId,contextContractId,host,warnings:p.warnings},execution,p.sourceDigest);
}
