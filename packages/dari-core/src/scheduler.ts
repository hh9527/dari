import {optionPresent,unwrapOption} from './pure.ts';
// RFC 0006. Only the loader can supply the invocation capability. It never sees the SQL executor.
type Fields = Readonly<Record<string,unknown>>;
type Demand = {depends:readonly string[];reads:readonly string[];at:number} & (
 | {kind:'value'|'tree'}
 | {kind:'query';plan:string;view?:string;demand?:'total'}
 | {kind:'if';input:string;yes:string;no:string}
 | {kind:'match';input:string;some:{bind:string;root:string};none:{root:string}}
);
export type DemandManifest = {
 root:string;
 views:Readonly<Record<string,{state:Record<string,{initial:number;min:number;max?:number}>}>>;
 nodes:Readonly<Record<string,Demand>>;
 plans:Readonly<Record<string,{parameters:readonly {name:string;field:string|null;logical:string}[]}>>;
};
export type Invocation = {values:Fields;local:Fields;context:Fields;inputs:Fields;state:Fields;pure:unknown};
export type HostExecution = {
 manifest:DemandManifest;
 freeSlots:ReadonlyMap<string,ReadonlySet<string>>;
 invoke(id:string,ix:Invocation):unknown;
};
export type PageState=Readonly<{offset:number;windowSize:number}>;
export type PageRequest={plan:string;bindings:unknown[];state:PageState};
type Host = {
 pure:unknown;
 prepare?(dependencies:readonly string[]):void;
 read(id:string,scope:string,key:string):unknown;
 query(id:string,plan:string,bindings:unknown[]):Promise<unknown>;
 publish(id:string,value:unknown):unknown;
 failure(id:string,error:unknown):never;
};

// Each match invocation owns its bound slot. A dependency with no free slots is
// shared across arms, even if the first consumer happens to be inside a match.
type Frame = {slot?:string;value?:unknown;parent?:Frame;memo:Map<string,Promise<unknown>>};
export function scheduler(execution:HostExecution,host:Host){
 const {nodes,root,plans}=execution.manifest;
 const free=execution.freeSlots,global:Frame={memo:new Map()};
 // Only a page reached in the active branch gets a handle. The generated
 // tree carries the index, while local bindings remain private to this frame.
 const pages:{view:string;initial:PageRequest;refresh:(state:PageState)=>Promise<PageRequest>}[]=[];
 function page(handle:{page:number;plan:string},view:string){
  const entry=pages[handle.page];
  if(!entry||entry.view!==view||entry.initial.plan!==handle.plan)throw Error('Invalid page consumer: '+view);
  return entry;
 }
 function demand(id:string,frame:Frame=global):Promise<unknown>{
  const slots=free.get(id);
  if(!slots)throw Error('Undeclared demand: '+id);
  while(frame.parent&&!slots.has(frame.slot!))frame=frame.parent;
  if(slots.size&&!frame.parent)throw Error('Missing local binding for '+id);
  let pending=frame.memo.get(id);
  if(!pending){
   pending=evaluate(id,frame).then(v=>frame.parent?v:host.publish(id,v)).catch(error=>{frame.memo.delete(id);return host.failure(id,error);});
   frame.memo.set(id,pending);
  }
  return pending;
 }
 async function evaluate(id:string,frame:Frame,state?:PageState):Promise<unknown>{
  const n=nodes[id];
  if(n.kind==='if'){
   const condition=await demand(n.input,frame);
   if(typeof condition!=='boolean')throw Error('Expected boolean condition: '+id);
   return demand(condition?n.yes:n.no,frame);
  }
  if(n.kind==='match'){
   const input=await demand(n.input,frame);
   if(input===undefined)throw Error('Missing match input: '+id);
   if(!optionPresent(input))return demand(n.none.root,frame);
   const value=unwrapOption(input);
   if(value===undefined)throw Error('Missing Some payload: '+id);
   return demand(n.some.root,{parent:frame,slot:n.some.bind,value,memo:new Map()});
  }
  // Announce only this node's strict dependencies, never unselected arms.
  if(n.depends.length)host.prepare?.(n.depends);
  const values:Record<string,unknown>=Object.create(null);
  for(const dep of n.depends)values[dep]=await demand(dep,frame);
  const reads:Record<string,Record<string,unknown>>={local:Object.create(null),context:Object.create(null),inputs:Object.create(null),state:Object.create(null)};
  for(const read of n.reads){
   const dot=read.indexOf('.'),scope=read.slice(0,dot),key=read.slice(dot+1);
   if(dot<1||!key||!Object.hasOwn(reads,scope))throw Error('Invalid execution read: '+read);
   if(scope==='local'){
    let owner:Frame|undefined=frame;
    while(owner&&owner.slot!==key)owner=owner.parent;
    if(!owner)throw Error('Missing local slot: '+key);
    reads.local[key]=owner.value;
   }else if(scope==='state'&&n.kind==='query'&&n.view){
    const slot=execution.manifest.views[n.view].state[key];
    const value=state&&Object.hasOwn(state,key)?state[key as keyof PageState]:slot.initial;
    if(!Number.isSafeInteger(value)||value<slot.min||(slot.max!==undefined&&value>slot.max))throw Error('Invalid viewport state: '+key);
    reads.state[key]=value;
   }else reads[scope][key]=host.read(id,scope,key);
  }
  const output=execution.invoke(id,Object.freeze({values:Object.freeze(values),local:Object.freeze(reads.local),
   context:Object.freeze(reads.context),inputs:Object.freeze(reads.inputs),state:Object.freeze(reads.state),pure:host.pure}));
  if(output===undefined||typeof (output as any)?.then==='function')throw Error('Expected synchronous result: '+id);
  if(n.kind!=='query')return output;
  const request=output as {plan:string;bindings:unknown[]};
  if(!request||request.plan!==n.plan||!Object.hasOwn(plans,n.plan)||!Array.isArray(request.bindings)||
    request.bindings.length!==plans[n.plan].parameters.length)throw Error('Query request violates declared plan: '+id);
  for(const item of request.bindings)if(item===undefined)throw Error('Missing SQL binding: '+id);
  if(n.view){
   const initial:PageRequest={plan:n.plan,bindings:request.bindings,state:{offset:Number(reads.state.offset),windowSize:Number(reads.state.windowSize)}};
   if(state)return initial;
   // A revision bypasses just the state reader's memo. Its immutable inputs,
   // enclosing match slot and sibling consumers keep their original memo.
   const page=pages.push({view:n.view,initial,refresh:async next=>{
    try{return await evaluate(id,frame,next) as PageRequest;}catch(error){return host.failure(id,error);}
   }})-1;
   return {plan:n.plan,page};
  }
  return host.query(id,n.plan,request.bindings);
 }
 return {root:()=>demand(root),demand,page};
}

import type {Binding,Program,Type} from './compiler.ts';
export type RuntimeProgram=Pick<Program,'source'|'answer'|'types'|'host'|'modelContractId'|'modelImplementationId'|'contextContractId'> & {
 readonly sourceDigest:string;
 execution:HostExecution;
 statement(id:string):unknown;
 bindings:ReadonlyMap<string,Omit<Binding,'ast'|'parameters'|'modelPlan'>&{at:number;owner:string;planId?:string;parameterTypes?:Map<number,Type>}>;
 presentation:ReadonlyMap<number,{at:number;name:string;resolvedType?:Type}>;
};
