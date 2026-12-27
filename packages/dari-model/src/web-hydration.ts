import {requestViewport,expired} from './delivery-channel.ts';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import type {IncomingMessage} from 'node:http';
import type {Duplex} from 'node:stream';
import {resolveSettings,type PluginConfig} from './config.ts';
import {isRecord,type AttachmentsService,type FileAttachmentRef,type LogFn,type PluginContext} from './host.ts';
import {MAX_DELIVERABLE_BYTES,validatePayload} from '../../dari-core/src/presentation-contract.ts';
import {loadOrCreateDeliveryKey,parseDeliverableHtml,type ParsedDeliverable} from './delivery-html.ts';
import {acceptWebSocketUpgrade,type WsConnection} from './ws-server.ts';

export const DARI_WS_PATH='/api/dari/ws';
export const DARI_PRESENTATION_PATH='/api/dari/presentation';
export const DARI_REPORT_PATH='/api/dari/report';
const REPORT_CSP="sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:";
const MAX_LRU_ENTRIES=32;

export interface ViewportUpdateMessage{
 type:'viewport.update';
 reqId:number|string;
 attachmentRef:FileAttachmentRef;
 deliveryId:string;
 sessionId:string;
 instanceId:string;
 revision:number;
 offset:number;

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
 if(Object.keys(raw).some(k=>!['type','reqId','attachmentRef','deliveryId','sessionId','instanceId','revision','offset','windowSize'].includes(k)))throw Error('Unexpected viewport parameter');
 if(typeof raw.instanceId!=='string'||!raw.instanceId)throw Error('Invalid instanceId');
 if(typeof raw.revision!=='number'||!Number.isSafeInteger(raw.revision)||raw.revision<1)throw Error('Invalid revision');
 if(typeof raw.offset!=='number'||!Number.isSafeInteger(raw.offset)||raw.offset<0)throw Error('offset must be a non-negative integer');
 if(typeof raw.windowSize!=='number'||!Number.isSafeInteger(raw.windowSize)||raw.windowSize<1)throw Error('windowSize must be a positive integer');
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
 const cache=new Map<string,ParsedDeliverable>();
 let closed=false;

 async function loadDeliverable(ref:FileAttachmentRef):Promise<ParsedDeliverable>{
  if(closed)throw Error(expired);
  const key=JSON.stringify([ref.attachmentId,ref.name,ref.bytes]);
  const cached=cache.get(key);
  if(cached){
   cache.delete(key);
   cache.set(key,cached);
   return cached;
  }
  const attachments=options.attachments();
  if(!attachments)throw Error('Attachments service unavailable');
  const rawHtml=await readAttachmentText(attachments,ref);
  if(closed)throw Error(expired);
  const parsed=parseDeliverableHtml(rawHtml,secretKey);
  if(cache.size>=MAX_LRU_ENTRIES)cache.delete(cache.keys().next().value!);
  cache.set(key,parsed);
  return parsed;
 }

 async function handleViewportUpdate(msg:ViewportUpdateMessage):Promise<Record<string,unknown>>{
  const parsed=await loadDeliverable(msg.attachmentRef);
  const {manifest}=parsed;
  if(manifest.deliveryId!==msg.deliveryId)throw Error('Deliverable deliveryId mismatch');
  if(manifest.sessionId!==msg.sessionId)throw Error('Deliverable sessionId mismatch');
  const widget=manifest.widgets.find(w=>w.instanceId===msg.instanceId);
  if(!widget)throw Error('Inactive or foreign component instance');
  if(widget.interactive!=='viewport')throw Error('Widget is not viewport-interactive');
  if(!(widget as {hasOverview?:boolean}).hasOverview&&msg.windowSize>widget.maxWindowSize){
   throw Error('windowSize exceeds maxWindowSize ('+widget.maxWindowSize+')');
  }
  const settings=resolveSettings(manifest.workspaceRoot,options.config);
  if(!settings.model)throw Error('Workspace has no configured DARI model');
  if(settings.requireRunApproval)throw Error('Execution requires approval');
  if(manifest.model?.modelHash&&manifest.model.modelHash!==createHash('sha256').update(readFileSync(settings.model)).digest('hex'))throw Error('Model has changed since this answer was delivered');
  const {deliveryId,instanceId,revision,offset,windowSize}=msg;
  const slice=await requestViewport(secretKey,{method:'viewport',deliveryId,instanceId,revision,offset,windowSize});
  if(closed||slice.deliveryId!==deliveryId||slice.instanceId!==instanceId||slice.revision!==revision||slice.widgetId!==widget.widgetId||slice.component!==widget.component)throw Error(expired);
  validatePayload(slice,widget);
  return {
   type:'viewport.result',
   reqId:msg.reqId,
   deliveryId:manifest.deliveryId,
   instanceId,revision,
   widgetId:widget.widgetId,component:slice.component,
   offset:slice.offset,
   windowSize:slice.windowSize,
   total:slice.total,
   fetched:slice.fetched,
   summary:slice.summary,
   ...(slice.hasOverview!==undefined?{hasOverview:slice.hasOverview}:{}),
   ...(slice.component==='table'?{tablePayload:slice.tablePayload}:{chartPayload:slice.chartPayload}),
  };
 }

 async function onMessage(text:string,conn:WsConnection):Promise<void>{
  let reqId:number|string|null=null;
  let deliveryId:string|undefined;
  let instanceId:string|undefined;
  try{
   const parsed=JSON.parse(text);
   if(isRecord(parsed)){
    if(typeof parsed.reqId==='number'||typeof parsed.reqId==='string')reqId=parsed.reqId;
    if(typeof parsed.deliveryId==='string')deliveryId=parsed.deliveryId;
    if(typeof parsed.instanceId==='string')instanceId=parsed.instanceId;
   }
   const msg=validateUpdateMessage(parsed);
   const result=await handleViewportUpdate(msg);
   if(!conn.closed)conn.sendJson(result);
  }catch(error){
   const message=error instanceof Error?error.message:String(error);
   options.log?.('[dari-hydration] '+message);
   if(!conn.closed){
    conn.sendJson({type:'viewport.error',reqId,deliveryId,instanceId,error:message});
   }
  }
 }

 return {
  onMessage,
  clearCache(){cache.clear();},
  dispose(){closed=true;cache.clear();},
 };
}

// Historical snapshots authenticate against the attachment and the persistent
// signing key alone. A live execution owner is needed only for viewport updates.
export function createPresentationHandler(attachments:()=>AttachmentsService|undefined,secretKey:Buffer){
 const headers={
  'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
  'Cross-Origin-Resource-Policy':'same-origin','Content-Type':'application/json; charset=utf-8',
 };
 const fail=(status:number,error:string)=>Response.json({error},{status,headers});
 return async(request:Request):Promise<Response>=>{
  if(request.method!=='GET')return fail(405,'GET required');
  const url=new URL(request.url),params=url.searchParams;
  const origin=request.headers.get('origin'),site=request.headers.get('sec-fetch-site');
  if((origin!==null&&origin!==url.origin)||(site!==null&&site!=='same-origin'&&site!=='none'))return fail(403,'Cross-origin request');
  const deliveryId=params.get('deliveryId'),sessionId=params.get('sessionId'),size=params.get('bytes');
  const ref={attachmentId:params.get('id')??'',name:params.get('name')??'',bytes:Number(size)};
  if(params.size!==5||!deliveryId||!sessionId||!size||!/^\d+$/.test(size)||!isValidAttachmentRef(ref)||
     !ref.name.endsWith('-answer.html')||/[\\/\x00-\x1f]/.test(ref.name))return fail(400,'Invalid attachment reference');
  const store=attachments();
  if(!store)return fail(503,'Attachments service unavailable');
  let html:string;
  try{html=await readAttachmentText(store,ref,request.signal);}
  catch(error){
   if((error as NodeJS.ErrnoException)?.code==='ENOENT'||/not found/i.test(String(error)))return fail(404,'Attachment not found');
   return fail(400,'Cannot read attachment');
  }
  if(Buffer.byteLength(html)!==ref.bytes)return fail(400,'Attachment length mismatch');
  try{
   const {manifest}=parseDeliverableHtml(html,secretKey);
   if(manifest.deliveryId!==deliveryId||manifest.sessionId!==sessionId)return fail(403,'Delivery identity mismatch');
   if(ref.name!==manifest.deliveryId+'-answer.html')return fail(400,'Attachment name mismatch');
   const {version,tree,widgets}=manifest;
   return Response.json({version,deliveryId,sessionId,tree,widgets},{headers});
  }catch{return fail(403,'Invalid signed presentation');}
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
 const secretKey=options.secretKey??loadOrCreateDeliveryKey();
 const handler=createViewportHandler({
  attachments:getAttachments,
  config:options.config,
  secretKey,
  log:options.log,
 });
 const disposeRoute=webServer.registerUpgrade({
  path:options.wsPath??DARI_WS_PATH,
  auth:'required',
  handler(req:IncomingMessage,socket:Duplex,head:Buffer){
   acceptWebSocketUpgrade(req,socket,head,{onMessage:handler.onMessage});
  },
 });
 const disposePresentation=webServer.register?.({
  kind:'exact',path:DARI_PRESENTATION_PATH,auth:'required',
  resource:createPresentationHandler(getAttachments,secretKey),
 });
 const disposeReport=typeof webServer.register==='function'?webServer.register({
  kind:'exact',
  path:options.reportPath??DARI_REPORT_PATH,
  auth:'required',
  resource:createReportHandler(getAttachments),
 }):undefined;
 const dispose=()=>{
  try{disposePresentation?.();}catch{}
  try{disposeReport?.();}catch{}
  try{disposeRoute?.();}catch{}
  handler.dispose();
 };
 options.ctx.effect(()=>dispose);
 return {dispose,clearCache:handler.clearCache};
}
