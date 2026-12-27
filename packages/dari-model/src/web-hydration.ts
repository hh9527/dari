import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {availableParallelism} from 'node:os';
import type {IncomingMessage} from 'node:http';
import type {Duplex} from 'node:stream';
import {resolveWidgetViewport,validateClientTimeZone} from '@local/dari-core';
import {resolveSettings,type PluginConfig} from './config.ts';
import {createExecution} from './dari-integration.ts';
import {resolveDialect} from './dialect.ts';
import {isRecord,type AttachmentsService,type FileAttachmentRef,type LogFn,type PluginContext} from './host.ts';
import {openPostgres,type PostgresExecutor} from './postgres-executor.ts';
import {openSqlite,type SqliteExecutor} from './sqlite-executor.ts';
import {PluginWorker} from './plugin-worker.ts';
import type {CompiledProgram} from './program.ts';
import {modelImplementationId} from './telora-model.ts';
import {loadUqlExecutor,type UqlExecutor} from './uql-executor.ts';
import {loadOrCreateDeliveryKey,parseDeliverableHtml,type ParsedDeliverable} from './delivery-html.ts';
import {acceptWebSocketUpgrade,type WsConnection} from './ws-server.ts';

export const DARI_WS_PATH='/api/dari/ws';
export const DARI_REPORT_PATH='/api/dari/report';
const REPORT_CSP="sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:";
const MAX_DELIVERABLE_BYTES=16*1024*1024;
const MAX_LRU_ENTRIES=32;

export interface ViewportUpdateMessage{
 type:'viewport.update';
 reqId:number|string;
 attachmentRef:FileAttachmentRef;
 deliveryId:string;
 sessionId:string;
 widgetId:string;
 offset:number;
 cursor?:string|null;
 windowSize:number;
}

export interface WebHydrationHandle{
 dispose():void;
 clearCache():void;
}

function isValidAttachmentRef(value:unknown):value is FileAttachmentRef{
 return isRecord(value)
  &&typeof value.attachmentId==='string'&&value.attachmentId.length>0&&value.attachmentId.length<=256
  &&typeof value.name==='string'&&value.name.length>0&&value.name.length<=256
  &&typeof value.bytes==='number'&&Number.isSafeInteger(value.bytes)&&value.bytes>=0&&value.bytes<=MAX_DELIVERABLE_BYTES;
}

function validateUpdateMessage(raw:unknown):ViewportUpdateMessage{
 if(!isRecord(raw)||raw.type!=='viewport.update')throw Error('Unsupported message type');
 if(typeof raw.reqId!=='number'&&typeof raw.reqId!=='string')throw Error('reqId must be a number or string');
 if(!isValidAttachmentRef(raw.attachmentRef))throw Error('Invalid attachmentRef');
 if(typeof raw.deliveryId!=='string'||!raw.deliveryId)throw Error('Invalid deliveryId');
 if(typeof raw.sessionId!=='string'||!raw.sessionId)throw Error('Invalid sessionId');
 if(typeof raw.widgetId!=='string'||!raw.widgetId)throw Error('Invalid widgetId');
 if(typeof raw.offset!=='number'||!Number.isSafeInteger(raw.offset)||raw.offset<0)throw Error('offset must be a non-negative integer');
 if(typeof raw.windowSize!=='number'||!Number.isSafeInteger(raw.windowSize)||raw.windowSize<1)throw Error('windowSize must be a positive integer');
 if(raw.cursor!==undefined&&raw.cursor!==null&&typeof raw.cursor!=='string')throw Error('cursor must be a string or null');
 return raw as unknown as ViewportUpdateMessage;
}

async function readAttachmentText(attachments:AttachmentsService,ref:FileAttachmentRef,signal?:AbortSignal):Promise<string>{
 if(typeof attachments.readFileStream==='function'){
  const chunks:Buffer[]=[];
  let total=0;
  for await(const chunk of attachments.readFileStream(ref,signal)){
   const buf=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
   total+=buf.length;
   if(total>MAX_DELIVERABLE_BYTES)throw Error('Deliverable HTML exceeds maximum size');
   chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
 }
 const hostPath=attachments.fileHostPath(ref);
 if(!hostPath)throw Error('Attachment store cannot read deliverable file');
 const data=readFileSync(hostPath);
 if(data.length>MAX_DELIVERABLE_BYTES)throw Error('Deliverable HTML exceeds maximum size');
 return data.toString('utf8');
}

export function createViewportHandler(options:{
 attachments:()=>AttachmentsService|undefined;
 config?:PluginConfig;
 secretKey?:Buffer;
 log?:LogFn;
}){
 const secretKey=options.secretKey??loadOrCreateDeliveryKey();
 const c=options.config?.dari??{};
 const postgresEnv=c.postgresEnv;
 const dialect=resolveDialect({dialect:c.dialect,postgres:!!postgresEnv});
 const remote={postgresEnv,dialect,uqlExecutor:c.uqlExecutor};
 const needsDataFile=!postgresEnv&&dialect!=='Uql';
 const maxConcurrentExecutions=c.maxConcurrentExecutions??((postgresEnv||dialect==='Uql')?8:Math.min(4,availableParallelism()));
 const models=new Map<string,PluginWorker>();
 const cache=new Map<string,ParsedDeliverable>();
 const artifactCache=new Map<string,CompiledProgram>();
 let sharedPostgres:PostgresExecutor|undefined;
 const sharedUql=new Map<string,Promise<UqlExecutor>>();
 const sharedSqlite=new Map<string,SqliteExecutor>();
 let closed=false;

 function getSharedPostgres():PostgresExecutor{
  if(closed)throw Error('Web hydration service disposed');
  if(!sharedPostgres){
   const conn=process.env[postgresEnv!];
   if(!conn)throw Error('Missing PostgreSQL connection environment variable '+postgresEnv);
   sharedPostgres=openPostgres(conn,maxConcurrentExecutions);
  }
  return sharedPostgres;
 }
 function getSharedUql(modelPath:string):Promise<UqlExecutor>{
  if(closed)throw Error('Web hydration service disposed');
  let entry=sharedUql.get(modelPath);
  if(!entry){
   entry=loadUqlExecutor(c.uqlExecutor,{model:modelPath}).then(exec=>{
    if(!exec)throw Error('UQL dialect requires a UQL executor');
    return exec;
   });
   sharedUql.set(modelPath,entry);
  }
  return entry;
 }
 function getSharedSqlite(dataFile:string):SqliteExecutor{
  if(closed)throw Error('Web hydration service disposed');
  let entry=sharedSqlite.get(dataFile);
  if(!entry){
   entry=openSqlite(dataFile);
   sharedSqlite.set(dataFile,entry);
  }
  return entry;
 }

 function getModelWorker(modelPath:string){
  if(closed)throw Error('Web hydration service disposed');
  const bytes=readFileSync(modelPath);
  const modelHash=createHash('sha256').update(bytes).digest('hex');
  const implementationId=modelImplementationId(bytes,dialect);
  const key=JSON.stringify([modelHash,dialect]);
  let worker=models.get(key);
  if(!worker){
   if(models.size>=2){
    const idle=[...models.values()].find(candidate=>candidate.idle);
    if(!idle)throw Error('DARI model workers are busy');
    idle.close();
   }
   worker=new PluginWorker(modelPath,remote,()=>{if(models.get(key)===worker)models.delete(key);});
  }
  models.delete(key);
  models.set(key,worker);
  return {worker,modelHash,implementationId};
 }

 async function loadDeliverable(ref:FileAttachmentRef):Promise<ParsedDeliverable>{
  const cached=cache.get(ref.attachmentId);
  if(cached){
   cache.delete(ref.attachmentId);
   cache.set(ref.attachmentId,cached);
   return cached;
  }
  const attachments=options.attachments();
  if(!attachments)throw Error('Attachments service unavailable');
  const rawHtml=await readAttachmentText(attachments,ref);
  const parsed=parseDeliverableHtml(rawHtml,secretKey);
  if(cache.size>=MAX_LRU_ENTRIES)cache.delete(cache.keys().next().value!);
  cache.set(ref.attachmentId,parsed);
  return parsed;
 }

 async function handleViewportUpdate(msg:ViewportUpdateMessage):Promise<Record<string,unknown>>{
  const parsed=await loadDeliverable(msg.attachmentRef);
  const {manifest,source}=parsed;
  if(manifest.deliveryId!==msg.deliveryId)throw Error('Deliverable deliveryId mismatch');
  if(manifest.sessionId!==msg.sessionId)throw Error('Deliverable sessionId mismatch');
  const widget=manifest.widgets.find(w=>w.widgetId===msg.widgetId);
  if(!widget)throw Error('Unknown widgetId: '+msg.widgetId);
  if(widget.interactive!=='viewport')throw Error('Widget is not viewport-interactive: '+msg.widgetId);
  if(!(widget as {hasOverview?:boolean}).hasOverview&&msg.windowSize>widget.maxWindowSize){
   throw Error('windowSize exceeds maxWindowSize ('+widget.maxWindowSize+')');
  }
  const settings=resolveSettings(manifest.workspaceRoot,options.config);
  if(!settings.model)throw Error('Workspace has no configured DARI model');
  if(needsDataFile&&!settings.dataFile)throw Error('Workspace has no configured DARI dataFile');
  let nonClosingUql:UqlExecutor|undefined;
  if(dialect==='Uql'){
   if(!c.uqlExecutor)throw Error('UQL dialect requires a UQL executor');
   const exec=await getSharedUql(settings.model);
   nonClosingUql={read:(page,count)=>exec.read(page,count),close:async()=>{}};
  }
  const {worker,modelHash,implementationId}=getModelWorker(settings.model);
  if(manifest.model?.modelHash&&manifest.model.modelHash!==modelHash){
   throw Error('Model has changed since this answer was delivered');
  }
  const artifactKey=msg.attachmentRef.attachmentId+':'+modelHash;
  let artifact=artifactCache.get(artifactKey);
  if(!artifact){
   artifact=await worker.request({
    method:'prepare',
    source,
   });
   if(artifactCache.size>=MAX_LRU_ENTRIES)artifactCache.delete(artifactCache.keys().next().value!);
   artifactCache.set(artifactKey,artifact!);
  }else{
   artifactCache.delete(artifactKey);
   artifactCache.set(artifactKey,artifact);
  }
  const nonClosingPg=postgresEnv?(()=>{const pg=getSharedPostgres();return {read:pg.read,close:async()=>{}};})():undefined;
  const nonClosingSqlite=needsDataFile?(()=>{const sq=getSharedSqlite(settings.dataFile!);return {read:sq.read,close:async()=>{}};})():undefined;
  const integration=createExecution({
   dialect,
   ...(nonClosingPg?{postgresEnv,postgresExecutor:nonClosingPg}:{}),
   ...(nonClosingUql?{uql:nonClosingUql}:{}),
   ...(nonClosingSqlite?{database:settings.dataFile,sqlite:nonClosingSqlite}:{}),
  },artifact!,source,implementationId);
  let slice;
  try{
   const program=integration.program;
   validateClientTimeZone(program,manifest.context,manifest.clientTimeZoneStatus,'submit');
   slice=await resolveWidgetViewport(program,{},{
    widgetId:msg.widgetId,
    offset:msg.offset,
    windowSize:msg.windowSize,
    tableStatistics:false,
    model:integration.executor,
    context:manifest.context,
    clientTimeZoneStatus:manifest.clientTimeZoneStatus,
    contextContractId:manifest.contextContractId,
   });
  }finally{
   await integration.close();
  }
  return {
   type:'viewport.result',
   reqId:msg.reqId,
   deliveryId:manifest.deliveryId,
   widgetId:slice.widgetId,
   component:slice.component,
   offset:slice.offset,
   windowSize:slice.windowSize,
   total:slice.total,
   fetched:slice.fetched,
   summary:slice.summary,
   ...(slice.hasOverview!==undefined?{hasOverview:slice.hasOverview}:{}),
   ...(slice.tableHtml!==undefined?{tableHtml:slice.tableHtml}:{}),
   ...(slice.chartPayload!==undefined?{chartPayload:slice.chartPayload}:{}),
  };
 }

 async function onMessage(text:string,conn:WsConnection):Promise<void>{
  let reqId:number|string|null=null;
  let deliveryId:string|undefined;
  let widgetId:string|undefined;
  try{
   const parsed=JSON.parse(text);
   if(isRecord(parsed)){
    if(typeof parsed.reqId==='number'||typeof parsed.reqId==='string')reqId=parsed.reqId;
    if(typeof parsed.deliveryId==='string')deliveryId=parsed.deliveryId;
    if(typeof parsed.widgetId==='string')widgetId=parsed.widgetId;
   }
   const msg=validateUpdateMessage(parsed);
   const result=await handleViewportUpdate(msg);
   if(!conn.closed)conn.sendJson(result);
  }catch(error){
   const message=error instanceof Error?error.message:String(error);
   options.log?.('[dari-hydration] '+message);
   if(!conn.closed){
    conn.sendJson({type:'viewport.error',reqId,deliveryId,widgetId,error:message});
   }
  }
 }

 return {
  onMessage,
  clearCache(){cache.clear();artifactCache.clear();},
  dispose(){
   closed=true;
   cache.clear();
   artifactCache.clear();
   for(const model of models.values())model.close();
   models.clear();
   if(sharedPostgres){const pg=sharedPostgres;sharedPostgres=undefined;void pg.close();}
   for(const sq of sharedSqlite.values())void sq.close();
   sharedSqlite.clear();
   for(const pending of sharedUql.values())void pending.then(exec=>exec.close(),()=>{});
   sharedUql.clear();
  },
 };
}

export function createReportHandler(attachments:()=>AttachmentsService|undefined){
 const noStore={'X-Content-Type-Options':'nosniff','Cache-Control':'private, no-store'};
 const fail=(method:string,status:number,text:string)=>new Response(method==='HEAD'?null:text,{status,headers:noStore});
 return async(request:Request):Promise<Response>=>{
  if(request.method!=='GET'&&request.method!=='HEAD')return fail(request.method,405,'method not allowed');
  const params=new URL(request.url).searchParams;
  const attachmentId=params.get('id')??'';
  const name=params.get('name')??'';
  const bytesRaw=params.get('bytes');
  const bytes=bytesRaw!==null&&/^\d+$/.test(bytesRaw)?Number(bytesRaw):NaN;
  const ref={attachmentId,name,bytes};
  if(!isValidAttachmentRef(ref)||!name.endsWith('.html')||/[\\/]/.test(name)){
   return fail(request.method,400,'invalid report reference');
  }
  const store=attachments();
  if(!store)return fail(request.method,503,'attachments service unavailable');
  let html:string;
  try{
   html=await readAttachmentText(store,ref,request.signal);
  }catch(error){
   const code=(error as NodeJS.ErrnoException|undefined)?.code;
   const message=error instanceof Error?error.message:String(error);
   if(code==='ENOENT'||/not found/i.test(message))return fail(request.method,404,'report not found');
   return fail(request.method,400,message);
  }
  if(!/^\s*<!doctype html>/i.test(html))return fail(request.method,400,'invalid html report');
  const headers={
   'Content-Type':'text/html; charset=utf-8',
   'Content-Security-Policy':REPORT_CSP,
   'X-Content-Type-Options':'nosniff',
   'Cache-Control':'private, max-age=31536000, immutable',
   'Content-Length':String(Buffer.byteLength(html,'utf8')),
  };
  return new Response(request.method==='HEAD'?null:html,{status:200,headers});
 };
}

export function installWebHydration(options:{
 ctx:PluginContext;
 config?:PluginConfig;
 secretKey?:Buffer;
 log?:LogFn;
 wsPath?:string;
 reportPath?:string;
}):WebHydrationHandle{
 const webServer=options.ctx.webServer??options.ctx.get('webServer');
 if(!webServer)throw Error('webServer service unavailable for DARI WebSocket hydration');
 const getAttachments=()=>options.ctx.attachments??options.ctx.get('attachments');
 const handler=createViewportHandler({
  attachments:getAttachments,
  config:options.config,
  secretKey:options.secretKey,
  log:options.log,
 });
 const disposeRoute=webServer.registerUpgrade({
  path:options.wsPath??DARI_WS_PATH,
  auth:'required',
  handler(req:IncomingMessage,socket:Duplex,head:Buffer){
   acceptWebSocketUpgrade(req,socket,head,{onMessage:handler.onMessage});
  },
 });
 const disposeReport=typeof webServer.register==='function'?webServer.register({
  kind:'exact',
  path:options.reportPath??DARI_REPORT_PATH,
  auth:'required',
  resource:createReportHandler(getAttachments),
 }):undefined;
 const dispose=()=>{
  try{disposeReport?.();}catch{}
  try{disposeRoute?.();}catch{}
  handler.dispose();
 };
 options.ctx.effect(()=>dispose);
 return {dispose,clearCache:handler.clearCache};
}
