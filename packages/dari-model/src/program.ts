import {builtinTypes,instantWireCodec,type Program,type HostPort,type ValueCodec} from '@local/dari-core';
import {primaryCodecs} from '@local/dari-core/codecs';
import {makeCodec,type CodecDescriptors} from './codec-descriptors.ts';
import type {ModelDialect} from './dialect.ts';

type CodecRef = {builtin:string} | {descriptor:CodecDescriptors['codecs'][number]};
// This is a structured-clone graph on a private worker channel. References
// are keyed by object identity so a user record cannot impersonate a codec.
export type CompiledProgram = {
 version:1;
 dialect:ModelDialect;
 hostContractId:string;
 modelContractId:string;
 modelImplementationId:string;
 contextContractId:string;
 source:string;
 answer:string;
 warnings:Program['warnings'];
 bindings:Map<string,unknown>;
 types:Map<string,unknown>;
 codecs:Map<object,CodecRef>;
 enums:Set<object>;
 dictionaries:Set<object>;
};

function builtins(host:HostPort){
 const codecs=new Map<string,ValueCodec>();
 for(const [name,codec] of Object.entries(primaryCodecs))codecs.set('primary/'+name,codec);
 for(const [name,type] of Object.entries({...builtinTypes,...host.types}))if(type.codec)codecs.set('type/'+name,type.codec);
 codecs.set('wire/EpochMillis',instantWireCodec('EpochMillis'));
 codecs.set('wire/DateTimeUtc',instantWireCodec('DateTimeUtc'));
 return codecs;
}

export function packProgram(p:Program,dialect:ModelDialect,descriptors:CodecDescriptors,modelCodecs:Record<string,ValueCodec>):CompiledProgram {
 if(!p.host||!p.modelContractId||!p.modelImplementationId||!p.contextContractId)throw Error('Missing program contracts');
 const refs=new Map<ValueCodec,CodecRef>();
 for(const [builtin,codec] of builtins(p.host))refs.set(codec,{builtin});
 for(const {key,codec} of descriptors.types)refs.set(modelCodecs[key],{descriptor:descriptors.codecs[codec]});
 const codecs=new Map<object,CodecRef>(),enums=new Set<object>(),dictionaries=new Set<object>();
 const seen=new Map<object,unknown>(),calls=new Set<string>();
 function copy(value:any):any {
  if(typeof value==='function'||typeof value==='symbol')throw Error('Unexpected capability in compiled program');
  if(value===null||typeof value!=='object')return value;
  if(seen.has(value))return seen.get(value);
  if(value instanceof Map){
   const result=new Map();seen.set(value,result);
   for(const [k,v] of value)result.set(copy(k),copy(v));
   return result;
  }
  if(Array.isArray(value)){
   const result:unknown[]=[];seen.set(value,result);
   for(const v of value)result.push(copy(v));
   return result;
  }
  if(Object.getPrototypeOf(value)!==Object.prototype&&Object.getPrototypeOf(value)!==null)throw Error('Unsupported compiled value');
  const result=Object.create(null);seen.set(value,result);
  if(Object.getPrototypeOf(value)===null)dictionaries.add(result);
  if(value.k==='call')calls.add(value.name);
  if(value[Symbol.for('dari.enum')]===true)enums.add(result);
  // Measured types and Instant wire encodings may wrap a base codec.
  if(typeof value.parse==='function'&&typeof value.decode==='function'&&typeof value.encode==='function'){
   const ref=refs.get(value)??[...refs].find(([c])=>c.parse===value.parse&&c.decode===value.decode&&c.encode===value.encode)?.[1];
   if(!ref)throw Error('Unregistered runtime codec');
   codecs.set(result,ref);
   if(value.operations)result.operations=copy(value.operations);
   return result;
  }
  for(const [key,v] of Object.entries(value))result[key]=copy(v);
  return result;
 }
 const bindings=copy(p.bindings);
 // Only constructors called by this program need name lookup at runtime.
 const types=new Map<string,unknown>();
 for(const name of calls)if(p.types.has(name))types.set(name,copy(p.types.get(name)));
 return {version:1,dialect,hostContractId:p.host.contractId,modelContractId:p.modelContractId,
  modelImplementationId:p.modelImplementationId,contextContractId:p.contextContractId,
  source:p.source,answer:p.answer,warnings:p.warnings,bindings,types,codecs,enums,dictionaries};
}

export function loadProgram(input:CompiledProgram,source:string,dialect:ModelDialect,implementationId:string,host:HostPort,contextContractId:string):Program {
 if(input.version!==1||input.source!==source||input.dialect!==dialect||input.hostContractId!==host.contractId||
    input.contextContractId!==contextContractId||input.modelImplementationId!==implementationId||!input.modelContractId)
  throw Error('Compiled program does not match source or execution contracts');
 for(const binding of input.bindings.values()){
  const {kind,modelPlan}=binding as {kind:string;modelPlan?:{checked?:{receipt?:{contractId?:string}}}};
  if(kind==='model'&&modelPlan?.checked?.receipt?.contractId!==input.modelContractId)
   throw Error('Query receipt does not match execution contracts');
 }
 // Viewport requests can share one cached artifact. Never attach functions
 // or mutable execution state to that artifact, including on failed loads.
 const p=structuredClone(input);
 for(const dict of p.dictionaries)Object.setPrototypeOf(dict,null);
 const known=builtins(host);
 for(const [target,ref] of p.codecs){
  const codec='builtin' in ref?known.get(ref.builtin):makeCodec(ref.descriptor,primaryCodecs);
  if(!codec)throw Error('Unknown runtime codec');
  const operations=(target as ValueCodec).operations;
  Object.assign(target,codec,operations?{operations}:{});
 }
 for(const value of p.enums)Object.defineProperty(value,Symbol.for('dari.enum'),{value:true});
 if((p.bindings.get(p.answer) as {type?:{kind:string}})?.type?.kind!=='answer')throw Error('Missing checked answer');
 return {source,answer:p.answer,bindings:p.bindings as Program['bindings'],types:p.types as Program['types'],
  modelContractId:p.modelContractId,modelImplementationId:implementationId,contextContractId,host,
  references:[],treeNodes:[],warnings:p.warnings};
}
