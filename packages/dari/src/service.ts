import {createInterface} from 'node:readline';
import {createHash} from 'node:crypto';
import {checkSource} from './integration.ts';
import {show,type Program} from '@local/dari-core';
import {resolve,resolveWidgetViewport,validateClientTimeZone} from '@local/dari-core';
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
 }finally{await integration?.close?.();}
}

export function createServiceHandler(integration:import('./integration.ts').Integration,loaded?:Program){
 const programs=new Map<string,Program>();
 return async (request:any)=>{
   let result:unknown;
   if(request.method==='inspect'){
    if(!integration.inspect)throw Error('Integration does not provide inspect');result=await integration.inspect(request.input);
   }else if(['check','resolve','viewport'].includes(request.method)){
    if(typeof request.source!=='string'||Buffer.byteLength(request.source)>262144)throw Error('Expected source up to 256 KiB');
    const key=createHash('sha256').update(JSON.stringify([request.source,integration.checker?.contractId,integration.checker?.implementationId,integration.options?.host?.contractId,integration.options?.contextContractId])).digest('hex');
    if(loaded&&(loaded.source!==request.source||request.method==='check'))throw Error('Unexpected request for loaded program');
    let p=loaded??programs.get(key);
    if(!p){p=checkSource(integration,request.source);if(programs.size>=8)programs.delete(programs.keys().next().value!);programs.set(key,p);}
    if(request.method==='check' && Object.hasOwn(request,'context'))validateClientTimeZone(p,request.context,request.clientTimeZoneStatus,request.contextPhase==='submit'?'submit':'check');
    if(request.method==='check')result={types:[...p.bindings].filter(([,b])=>!b.internal).map(([name,b])=>({name,type:show(b.type),...(b.kind==='model'?{maxRows:b.result?.maxRows,keyColumns:b.result?.keyColumns}: {})})),warnings:p.warnings.length?renderDiagnostics(p.source,p.warnings,'Warnings'):undefined};
    else if(request.method==='viewport'){
     result=await resolveWidgetViewport(p,request.inputs??{},{widgetId:request.widgetId,offset:request.offset,windowSize:request.windowSize,tableStatistics:false,model:integration.executor,context:request.context,clientTimeZoneStatus:request.clientTimeZoneStatus,contextContractId:request.contextContractId});
    }else{
     const run=await resolve(p,request.inputs??{},{tableStatistics:request.tableStatistics===true,interactiveAnswer:request.interactiveAnswer===true,model:integration.executor,context:request.context,clientTimeZoneStatus:request.clientTimeZoneStatus,contextContractId:request.contextContractId});
     result={answer:run.answer,artifacts:run.artifacts,queries:run.queries,dataDocument:run.dataDocument,deliveryId:run.deliveryId,...(request.interactiveAnswer===true?{answerHtml:run.answerHtml,answerWidgets:run.answerWidgets}:{})};
    }
   }else throw Error('Unknown DARI service method');
   return result;
 };
}
