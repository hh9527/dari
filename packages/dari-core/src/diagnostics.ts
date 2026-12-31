import {Fault,type FaultDetails,type Node} from './syntax.ts';
import {parseModelDiagnostic} from './model.ts';

type Position = {line:number;character:number};
/** Present on compiler findings. Host diagnostics may supply only absolute offsets. */
export type Diagnostic = FaultDetails&{at:number;message:string;stage:'syntax'|'type'|'model'|'runtime';asset?:string;severity?:'error'|'warning';range?:{start:Position;end:Position}};
export type WarnReporter = (warning:Omit<Diagnostic,'stage'|'severity'>&{stage?:Diagnostic['stage']})=>void;

const publicName = (text:string|undefined) => text?.replace(/@local\/(?:\d+\/)+([A-Za-z_][A-Za-z_0-9]*)/g,'$1');

export function faultDiagnostic(error:Fault,stage:Diagnostic['stage'],asset?:string):Diagnostic {
 return {at:error.at,message:publicName(error.message)!,stage,...error.details,asset:publicName(error.details.asset??asset),expression:publicName(error.details.expression),reason:publicName(error.details.reason),suggestion:publicName(error.details.suggestion)};
}

// Same collection contract as DARI: scoped findings, checkpoints, stable deduplication.
export class DiagnosticCollector {
 private entries:Diagnostic[]=[];
 report(d:Diagnostic){this.entries.push(d);}
 checkpoint(){return this.entries.length;}
 hasErrors(since=0){return this.entries.slice(since).some(d=>d.severity!=='warning');}
 list(){
  // An inlined expression may fail once per consumer. Keep checkpoint counts
  // intact and merge only identical findings at the same source span.
  const groups=new Map<string,{entry:Diagnostic;assets:Set<string>}>();
  for(const d of this.entries){
   const {asset,severity='error',...details}=d;
   const key=JSON.stringify([severity,details]);
   let group=groups.get(key);
   if(!group){group={entry:d,assets:new Set()};groups.set(key,group);}
   if(asset)group.assets.add(asset);
  }
  return [...groups.values()].map(({entry,assets})=>assets.size>1?{...entry,asset:[...assets].join(', ')}:entry)
   .sort((a,b)=>a.at-b.at||a.message.localeCompare(b.message));
 }
}

import {UpstreamTypeUnavailable} from '../../../../lab-ontology/query/src/diagnostics.ts';
export {UpstreamTypeUnavailable};

// Pure rendering: display producer-supplied fields verbatim with zero re-interpretation.
export function renderDiagnostics(source:string,diagnostics:Diagnostic[],status='CheckFailed'):string {
 const lines=[status,'-'.repeat(status.length),'','## diagnostics'];
 const shown=diagnostics.slice(0,20);
 const omitted=diagnostics.length-shown.length;
 function location(d:Diagnostic){
  const prefix=source.slice(0,d.at),line=prefix.split('\n').length,column=d.at-prefix.lastIndexOf('\n');
  return 'L'+line+':'+column+(d.asset?' ['+d.asset+']':'');
 }
 for(const d of shown){
  lines.push('- '+location(d)+': '+d.message.replace(/[\r\n]+/g,' '));
  if(d.expression)lines.push('  表达式：'+d.expression.replace(/[\r\n]+/g,' '));
  if(d.reason)lines.push('  原因：'+d.reason.replace(/[\r\n]+/g,' '));
  if(d.suggestion)lines.push('  修复建议：'+d.suggestion);
 }
 if(omitted>0)lines.push('- 另有 '+omitted+' 条'+(status==='Warnings'?'告警':'错误')+'未列出；修复上述问题后再次检查');
 return lines.join('\n');
}

export class DiagnosticFailure extends Fault {
 diagnostics:Diagnostic[];
 constructor(source:string,diagnostics:Diagnostic[],warnings:Diagnostic[]=[]){
  const errors=diagnostics.filter(d=>d.severity!=='warning');
  const notices=new DiagnosticCollector();for(const d of [...diagnostics.filter(d=>d.severity==='warning'),...warnings])notices.report({...d,severity:'warning'});
  const found=notices.list();
  super(renderDiagnostics(source,errors)+(found.length?'\n\n'+renderDiagnostics(source,found,'Warnings'):''),errors[0]?.at??0);
  this.diagnostics=[...errors,...found];
 }
}

// Model diagnostics are data internally; only their messages belong in the public receipt.
export function modelErrorText(value:unknown):string {
 if(typeof value==='string'){try{return modelErrorText(JSON.parse(value));}catch{return parseModelDiagnostic(value).message;}}
 if(Array.isArray(value))return value.map(modelErrorText).filter(Boolean).join('; ');
 if(value&&typeof value==='object'){
  const v=value as Record<string,any>;
  if(v.diagnostics)return modelErrorText(v.diagnostics);
  if(typeof v.message==='string')return parseModelDiagnostic(v.message).message;
  if(v.error)return modelErrorText(v.error);
 }
 return 'Model query validation failed';
}

// Lexical names have already been resolved. A failed let poisons only its
// consumers, so independent siblings can still contribute diagnostics.
export function checkBindings<T>(block:Node,check:(binding:Node)=>void,report:(error:unknown)=>void,finish:()=>T):T{
 const failed=new Set<string>();
 function scan(node:Node,visit:(node:Node)=>void){
  visit(node);
  for(const value of Object.values(node)){
   for(const child of Array.isArray(value)?value:[value]){
    if(child&&typeof child==='object'&&'k' in child)scan(child as Node,visit);
   }
  }
 }
 function dependsOnFailure(value:Node){
  let unavailable=false;
  if(failed.size)scan(value,node=>{
   if(node.k==='ref'&&failed.has(node.path[0]))unavailable=true;
  });
  return unavailable;
 }
 for(const binding of block.bindings){
  if(!dependsOnFailure(binding.value)){
   try{check(binding);continue;}
   catch(error){report(error);}
  }
  failed.add(binding.name);
  scan(binding.value,node=>{if(node.k==='alias'||node.k==='bind')failed.add(node.name);});
 }
 if(!failed.size)return finish();
 if(!dependsOnFailure(block.start)&&!block.steps.some(dependsOnFailure)){
  try{finish();}catch(error){report(error);}
 }
 throw new UpstreamTypeUnavailable();
}
