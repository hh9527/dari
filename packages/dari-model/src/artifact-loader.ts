// RFC 0006, compiler/worker channel only. Never export through a client or RPC API.
// program.ts authenticates the complete envelope before handing its payload here.
import {Script, createContext} from 'node:vm';
import {types} from 'node:util';
import type {HostExecution, Invocation} from '../../dari-core/src/scheduler.ts';

type Artifact = {manifest:HostExecution['manifest']; executable:string};
type Identity = {contract_id:string; dialect:string};
const methods = new Set(['call','binary','unary','field','present','unwrap','variant']);
const timeout = {timeout:100};
const dispatch = new Script('entry(snapshot)',{filename:'dari-invoke.js'});

function requireValid(ok:unknown, reason:string):asserts ok {
 if(!ok)throw new Error('Invalid Dari artifact: '+reason);
}
function record(x:any){return !!x && typeof x==='object' && !Array.isArray(x);}
function name(x:any){return typeof x==='string' && x.length>0 && x.length<=4096;}
function index(x:any){return Number.isSafeInteger(x) && x>=0;}
function list(x:any){return Array.isArray(x) && x.every(name) && new Set(x).size===x.length;}
function own(x:any,key:PropertyKey){
 requireValid(x && typeof x==='object' && !types.isProxy(x),'expected plain data');
 const d=Object.getOwnPropertyDescriptor(x,key);
 requireValid(d && 'value' in d,'missing or accessor property');
 return d.value;
}

// Bound the expanded data size, including repeated references. Preserve table
// metadata symbols, never consult toJSON, getters, iterators or inherited slots.
function copier(bytes:number,items:number,manifest=false){
 // Only outputs created here are trusted, and only during this invocation.
 // A wrapper around a cached subtree must still respect its full depth.
 const heights=manifest?undefined:new WeakMap<object,number>();
 return function copy(x:any,depth=0,expand=false):any {
  requireValid(--items>=0 && depth<=96,'data budget exceeded');
  if(typeof x==='string'){
   requireValid((bytes-=x.length*2)>=0,'string budget exceeded');return x;
  }
  if(x===null || typeof x==='boolean' || Number.isFinite(x) || (!manifest && typeof x==='bigint'))return x;
  requireValid(typeof x==='object' && !types.isProxy(x),'non-data value');
  const known=expand?undefined:heights?.get(x);
  if(known!==undefined){
   requireValid(depth+known<=96,'data budget exceeded');
   return x;
  }
  const array=Array.isArray(x),proto=Object.getPrototypeOf(x);
  requireValid(array || proto===null || proto===Object.prototype ||
   (!manifest && !types.isProxy(proto) && Object.getPrototypeOf(proto)===null),'unsupported object');
  if(array)requireValid(x.length<=items,'array budget exceeded');
  const out:any=array?[]:{};let indices=0,height=0;
  const keys=Reflect.ownKeys(x);
  requireValid(keys.length<=items+(array?1:0),'property budget exceeded');
  for(const key of keys){
   if(array && key==='length')continue;
   if(array && typeof key==='string' && String(indices)===key)indices++;
   if(manifest)requireValid(Object.prototype.propertyIsEnumerable.call(x,key),'hidden manifest property');
   if(typeof key==='string')requireValid((bytes-=key.length*2)>=0,'key budget exceeded');
   else requireValid(!manifest && key!==Symbol.iterator,'symbol capability');
   const value=copy(own(x,key),depth+1,expand);
   if(heights&&!expand)height=Math.max(height,1+(heights.get(value)??0));
   Object.defineProperty(out,key,{value,enumerable:Object.prototype.propertyIsEnumerable.call(x,key)});
  }
  requireValid(!array || indices===x.length,'sparse array');
  Object.freeze(out);
  if(!expand)heights?.set(out,height);
  return out;
 };
}

function checkManifest(m:any,expected?:Identity){
 requireValid(record(m) && m.version===1 && name(m.contract_id) && ['Sqlite','Uql','Postgres'].includes(m.dialect),'version or contract');
 if(expected)requireValid(m.contract_id===expected.contract_id && m.dialect===expected.dialect,'contract mismatch');
 const {nodes,views,plans,root}=m;
 requireValid(record(nodes) && record(views) && record(plans) && root==='answer','manifest layout');
 const ids=Object.keys(nodes),usedViews=new Set<string>();
 requireValid(ids.length<=4096,'node budget');
 for(const view of Object.values<any>(views)){
  requireValid(record(view?.state) && view.state.offset?.min===0 && view.state.windowSize?.min===1,'view state');
  for(const state of Object.values<any>(view.state))requireValid(state?.kind==='int' && index(state.min) && index(state.initial) && state.initial>=state.min && (state.max==null || (index(state.max)&&state.initial<=state.max)),'state bounds');
 }
 for(const plan of Object.values<any>(plans)){
  requireValid(record(plan?.plan) && Array.isArray(plan.parameters) && Array.isArray(plan.constants) && list(plan.dependencies),'plan layout');
  for(const p of plan.parameters)requireValid(name(p?.name)&&name(p.logical)&&(p.field==null||name(p.field)),'parameter layout');
  for(const c of plan.constants)requireValid(index(c?.index)&&name(c.logical)&&Object.hasOwn(c,'value'),'constant layout');
 }
 const seen=new Map<string,Set<string>>(),active=new Set<string>(),slots=new Set<string>();
 // Cache subtree heights too. Reusing a shallow dependency from a deeper
 // branch must not bypass the longest-path budget.
 const heights=new Map<string,number>();
 const maxDepth=256;
 let work=200000;
 function visit(id:string):Set<string>{
  requireValid(name(id)&&Object.hasOwn(nodes,id)&&!active.has(id),'missing or cyclic dependency');
  const cached=seen.get(id);
  requireValid(active.size+(heights.get(id)??1)<=maxDepth,'graph depth');
  if(cached)return cached;
  active.add(id);
  let height=1;
  const n=nodes[id];
  requireValid(index(n?.at)&&list(n.depends)&&list(n.reads),'node layout');
  const free=new Set<string>();
  function edge(next:string,bind?:string){
   const child=visit(next);
   height=Math.max(height,1+heights.get(next)!);
   for(const key of child){
    requireValid(--work>=0,'scope budget');if(key!==bind)free.add(key);
   }
  }
  for(const dep of n.depends)edge(dep);
  for(const read of n.reads){
   const dot=read.indexOf('.'),scope=read.slice(0,dot),key=read.slice(dot+1);
   requireValid(dot>0 && name(key),'invalid read');
   if(scope==='local')free.add(key);
   else if(scope==='context')requireValid(['Now','ClientTz'].includes(key),'context slot');
   else if(scope==='state')requireValid(n.kind==='query'&&name(n.view)&&Object.hasOwn(views,n.view)&&Object.hasOwn(views[n.view].state,key),'state slot');
   else requireValid(scope==='inputs','read scope');
  }
  if(n.kind==='if'||n.kind==='match'){
   requireValid(!n.depends.length&&!n.reads.length,'conditional dependencies');edge(n.input);
   if(n.kind==='if'){edge(n.yes);edge(n.no);}
   else {
    const slot=n.some?.bind;requireValid(name(slot)&&!slots.has(slot),'local binding');slots.add(slot);
    edge(n.some.root,slot);edge(n.none?.root);
   }
  }else if(n.kind==='query'){
   requireValid(name(n.plan)&&Object.hasOwn(plans,n.plan),'unknown plan');
   if(n.view!=null){
    requireValid(name(n.view)&&Object.hasOwn(views,n.view),'unknown view');
    requireValid(n.reads.includes('state.offset')&&n.reads.includes('state.windowSize'),'incomplete viewport reads');
    usedViews.add(n.view);
   }
  }else requireValid(n.kind==='value'||n.kind==='tree','node kind');
  active.delete(id);heights.set(id,height);seen.set(id,free);return free;
 }
 requireValid(visit(root).size===0,'unbound local slot');
 requireValid(seen.size===ids.length,'unreachable nodes');
 requireValid(usedViews.size===Object.keys(views).length,'unreferenced view');
 return seen;
}

// Validate the emitter grammar, then compile the original bytes unchanged.
// Account for every static branch splice before running its entry.
function checkSource(source:string,nodes:HostExecution['manifest']['nodes']){
 requireValid(typeof source==='string' && source.length<=2**20,'source budget');
 const lex=/\s+|"(?:[^"\\\x00-\x1f]|\\["\\/bfnrt]|\\u[0-9a-fA-F]{4})*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[Ee][+-]?\d+)?|[a-zA-Z_][a-zA-Z0-9_]*|=>|\.\.\.|[(){}[\]?:.,;]/y;
 const tokens:string[]=[];
 let newline=false;
 while(lex.lastIndex<source.length){
  const match=lex.exec(source);
  requireValid(match && tokens.length<120000,'token or source budget');
  if(tokens.at(-1)==='return')requireValid(!/[\r\n\u2028\u2029]/.test(match[0]),'return newline');
  if(/^\s/.test(match[0])){newline=/[\r\n\u2028\u2029]/.test(match[0]);continue;}
  requireValid(!newline||match[0]!=='=>','arrow newline');
  newline=false;tokens.push(match[0]);
 }
 let pos=0,depth=0;
 const peek=(offset=0)=>tokens[pos+offset];
 function take(want?:string){
  const t=tokens[pos++];requireValid(t && (!want||t===want),'unexpected token at '+pos);
  return t;
 }
 function eat(t:string){if(peek()!==t)return false;take(t);return true;}
 function str():string{requireValid(peek()?.startsWith('"'),'expected string');return JSON.parse(take());}
 function key(){
  if(eat('[')){const k=str();take(']');return k;}
  const k=peek()?.startsWith('"')?str():take();
  requireValid(k!=='__proto__' && (/^[a-zA-Z_]\w*$/.test(k)||tokens[pos-1].startsWith('"')),'invalid field');return k;
 }
 const locals:string[]=[],entries=new Set<string>();
 const spreads=new Map<string,string[]>();
 let allowed:Set<string>,splices:string[];
 function expr(){
  requireValid(++depth<=96,'expression depth');
  if(eat('(')){
   if(peek()==='(' && /^v\d+$/.test(peek(1)) && peek(2)===')' && peek(3)==='=>'){
    take('(');locals.push(take());take(')');take('=>');take('(');expr();take(')');locals.pop();
    take(')');take('(');expr();take(')');
   }else{expr();take(')');}
  }else if(eat('[')){
   if(peek()!==']')do{
    if(eat('...')){
     take('ix');take('.');take('values');take('[');const id=str();take(']');
     requireValid(allowed.has('values.'+id),'undeclared splice');splices.push(id);
    }else expr();
   }while(eat(','));take(']');
  }else if(eat('{')){
   const keys=new Set<string>();
   if(peek()!=='}')do{
    const k=key();requireValid(!keys.has(k),'duplicate field');keys.add(k);take(':');expr();
   }while(eat(','));take('}');
  }else if(eat('ix')){
   take('.');const group=take();
   if(group==='pure'){
    take('.');requireValid(methods.has(take()),'unknown pure operation');take('(');
    let argc=0;
    if(peek()!==')')do{requireValid(++argc<=4,'pure argument budget');expr();}while(eat(','));take(')');
   }else{
    take('[');const k=str();take(']');
    requireValid(allowed.has(group+'.'+k),'undeclared input');
   }
  }else{
   const t=take();requireValid(t.startsWith('"') || ['true','false','null'].includes(t) ||
    (/^[-0-9]/.test(t)&&Number.isFinite(Number(t))) || locals.includes(t),'unsupported expression');
  }
  if(eat('?')){expr();take(':');expr();}
  depth--;
 }
 for(const t of ['(','function','(',')','{','"use strict"',';','return','{'])take(t);
 if(peek()!=='}')do{
  const id=key();
  requireValid(Object.hasOwn(nodes,id)&&!entries.has(id),'unexpected or duplicate entry');
  const node=nodes[id];requireValid(node.kind!=='if'&&node.kind!=='match','branch entry');
  splices=[];spreads.set(id,splices);
  entries.add(id);allowed=new Set([...node.reads,...node.depends.map(x=>'values.'+x)]);
  take(':');take('(');take('ix');take(')');take('=>');take('(');expr();take(')');
 }while(eat(','));
 take('}');eat(';');take('}');take(')');take('(');take(')');eat(';');
 requireValid(pos===tokens.length,'trailing source');
 for(const [id,n] of Object.entries(nodes))if(n.kind!=='if'&&n.kind!=='match')requireValid(entries.has(id),'missing entry');
 return {code:source,entries,spreads};
}

function snapshot(n:HostExecution['manifest']['nodes'][string],ix:Invocation,splices:string[],copy:ReturnType<typeof copier>){
 const frame=Object.create(null);
 for(const scope of ['values','inputs','context','state','local','pure'])frame[scope]=Object.create(null);
 for(const id of n.depends)frame.values[id]=copy(own(own(ix,'values'),id));
 for(const read of n.reads){
  const dot=read.indexOf('.'),scope=read.slice(0,dot),key=read.slice(dot+1);
  frame[scope][key]=copy(own(own(ix,scope),key));
 }
 for(const method of methods)frame.pure[method]=(...args:unknown[])=>{
  const fn=own(own(ix,'pure'),method);
  requireValid(typeof fn==='function'&&!types.isProxy(fn)&&!types.isAsyncFunction(fn),'expected synchronous pure method');
  return copy(fn(...copy(args)));
 };
 for(const group of Object.values(frame))Object.freeze(group);
 let remaining=50000;
 for(const id of splices){
  const xs=frame.values[id];
  requireValid(Array.isArray(xs)&&(remaining-=xs.length)>=0,'spread budget');
 }
 return Object.freeze(frame);
}

function inspectArtifact(artifact:Artifact,expected?:Identity){
 const manifest=copier(32<<20,500000,true)(own(artifact,'manifest'));
 const freeSlots=checkManifest(manifest,expected);
 return {manifest,freeSlots,...checkSource(own(artifact,'executable'),manifest.nodes)};
}

// Compiler and summary paths validate the exact same graph and grammar as
// loading, without creating a realm, compiling the payload or running its IIFE.
export function validateArtifact(artifact:Artifact,expected?:Identity):void {
 inspectArtifact(artifact,expected);
}

export function loadArtifact(artifact:Artifact,expected?:Identity):HostExecution {
 const {manifest,freeSlots,code,entries,spreads}=inspectArtifact(artifact,expected);
 // vm supplies a deadline, not a trust boundary. No JS is evaluated until the
 // channel checks, manifest checks and grammar checks have all succeeded.
 const env=createContext(Object.create(null),{codeGeneration:{strings:false,wasm:false}});
 const table=new Script(code,{filename:'dari-module.js'}).runInContext(env,timeout);
 const functions=new Map<string,Function>();
 for(const id of entries){
  const fn=own(table,id);requireValid(typeof fn==='function','non-callable entry');functions.set(id,fn);
 }
 function invoke(id:string,ix:Invocation){
  const fn=functions.get(id);requireValid(fn && !env.entry,'unknown or reentrant invocation');
  const node=manifest.nodes[id],copy=copier(16<<20,250000);
  if(node.kind==='query' && node.view){
   const state=manifest.views[node.view].state;
   const values=own(ix,'state');
   for(const read of node.reads)if(read.startsWith('state.')){
    const key=read.slice(6),slot=state[key],value=own(values,key);
    requireValid(index(value)&&value>=slot.min&&(slot.max==null||value<=slot.max),'state value');
   }
   requireValid(Number.isSafeInteger(own(values,'offset')+own(values,'windowSize')),'state value overflow');
  }
  env.entry=fn;
  try{
   env.snapshot=snapshot(node,ix,spreads.get(id)!,copy);
   // Charge every occurrence in the result, even repeated frozen subtrees.
   const result=copy(dispatch.runInContext(env,timeout),0,true);
   if(node.kind==='query')requireValid(result?.plan===node.plan && Array.isArray(result.bindings) &&
    result.bindings.length===manifest.plans[node.plan].parameters.length,'query contract');
   return result;
  }finally{env.entry=env.snapshot=undefined;}
 }
 return Object.freeze({manifest,invoke,freeSlots});
}
