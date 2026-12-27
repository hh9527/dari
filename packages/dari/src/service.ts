import {DeliveryRegistry} from './deliveries.ts';
export {DeliveryRegistry};
import {createInterface} from 'node:readline';
import {createHash} from 'node:crypto';
import {checkSource,compileSource} from './integration.ts';
import {show,type RuntimeProgram} from '@local/dari-core';
import {resolve,createDelivery,validateClientTimeZone} from '@local/dari-core';
import {renderDiagnostics} from '@local/dari-core';
import {loadIntegration,argumentsOf} from './load-integration.ts';
export async function runService(argv:string[]=process.argv.slice(2),makeIntegration?:(flags:Record<string,string>)=>Promise<import('./integration.ts').Integration>):Promise<void>{
 const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
 const requests=lines[Symbol.asyncIterator]();
 const {flags}=argumentsOf(argv);
 for(const flag of Object.keys(flags))if(!['integration','options','database'].includes(flag))throw Error('Unknown option --'+flag);
 let integration: import('./integration.ts').Integration | undefined;
 let handle: ReturnType<typeof createServiceHandler> | undefined;
 try{
  for await(const line of requests){
   let id:unknown;
   try{
    if(Buffer.byteLength(line)>2*1024*1024)throw Error('Request exceeds 2 MiB');
    const request=JSON.parse(line);id=request.id;
    integration??=makeIntegration?await makeIntegration(flags):await loadIntegration(flags.integration,{...(flags.options?JSON.parse(flags.options):{}),...(flags.database?{database:flags.database}:{})});
    handle??=createServiceHandler(integration);
    process.stdout.write(JSON.stringify({id,result:await handle(request)})+'\n');
   }catch(error){
    const abiTimeout=integration?.modelAbiTimeout?.() ?? (error instanceof Error && 'modelAbiOperation' in error && typeof error.modelAbiOperation==='string' ? error.modelAbiOperation : undefined);
    process.stdout.write(JSON.stringify({id,error:abiTimeout?'Model ABI request timed out':error instanceof Error?error.message:String(error),abiTimeout})+'\n');
    if(abiTimeout)break;
   }
  }
 }finally{handle?.dispose();await integration?.close?.();}
}

export function createServiceHandler(integration:import('./integration.ts').Integration,loaded?:RuntimeProgram,registry?:DeliveryRegistry,release?:()=>void){
 const programs=new Map<string,RuntimeProgram>();
 const summaries=new Map<string,ReturnType<typeof checkSource>>();
 const deliveries=registry??new DeliveryRegistry();
 async function handle(request:any){
  if(request.method==='viewport')return deliveries.update(request);
  if(request.method==='release'){deliveries.release(request.deliveryId);return {released:true};}
  if(request.method==='inspect'){
   if(!integration.inspect)throw Error('Integration does not provide inspect');
   return integration.inspect(request.input);
  }
  if(request.method!=='resolve'&&request.method!=='check')throw Error('Unknown DARI service method');
  if(Object.hasOwn(request,'artifact'))throw Error('Service requests cannot supply compiled artifacts');
  if(loaded&&request.method!=='resolve')throw Error('Unexpected request for loaded program');
  const {source}=request;
  if(!loaded||source!==undefined){
   if(typeof source!=='string'||Buffer.byteLength(source)>262144)throw Error('Expected source up to 256 KiB');
  }
  let p=loaded;
  if(!p){
   const key=createHash('sha256').update(JSON.stringify([source,integration.checker?.contractId,integration.checker?.implementationId,integration.options?.host?.contractId,integration.options?.contextContractId])).digest('hex');
   if(request.method==='check'){
    // Reuse only static analysis. Time-zone policy is checked for each caller.
    const summary=summaries.get(key)??checkSource(integration,source);
    summaries.delete(key);
    if(summaries.size>=8)summaries.delete(summaries.keys().next().value!);
    summaries.set(key,summary);
    if(Object.hasOwn(request,'context'))validateClientTimeZone(summary,request.context,request.clientTimeZoneStatus,request.contextPhase==='submit'?'submit':'check');
    return {types:[...summary.declarations].filter(([,b])=>!b.internal).map(([name,b])=>({name,type:show(b.type),maxRows:b.maxRows,keyColumns:b.keyColumns})),warnings:summary.warnings.length?renderDiagnostics(summary.source,summary.warnings,'Warnings'):undefined};
   }
   p=programs.get(key);
   if(!p){p=compileSource(integration,source);if(programs.size>=8)programs.delete(programs.keys().next().value!);programs.set(key,p);}
  }
  if((request.sourceDigest!==undefined&&request.sourceDigest!==p.sourceDigest)||
     (source!==undefined&&createHash('sha256').update(source).digest('hex')!==p.sourceDigest))throw Error('DARI source digest mismatch');
  const inputs=structuredClone(request.inputs??{});
  const execution={tableStatistics:request.tableStatistics===true,model:integration.executor,context:structuredClone(request.context),clientTimeZoneStatus:request.clientTimeZoneStatus,contextContractId:request.contextContractId};
  const session=request.interactiveAnswer===true?createDelivery(p,inputs,execution):undefined;
  let retained=false;
  try{
   const run=session?await session.renderAnswer():await resolve(p,inputs,execution);
   const result={answer:run.answer,artifacts:run.artifacts,queries:run.queries,dataDocument:run.dataDocument,deliveryId:run.deliveryId};
   if(!session)return result;
   const {answerTree,answerWidgets:widgets}=run;
   if(!Array.isArray(answerTree)||!Array.isArray(widgets)||typeof run.answerHtml!=='string')throw Error('Missing structured answer');
   const active=widgets.some(w=>w.interactive==='viewport');
   const answerWidgets=active?deliveries.open(run.deliveryId,session,widgets,p.execution.manifest.views,release):widgets;
   retained=active;
   return {...result,answerHtml:run.answerHtml,answerTree,answerWidgets};
  }finally{if(!retained)session?.dispose();}
 }
 return Object.assign(handle,{dispose(){programs.clear();summaries.clear();if(!registry)deliveries.dispose();}});
}
