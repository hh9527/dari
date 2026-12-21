import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import type {AnswerWidgetMeta} from '@local/dari-core';

export interface DeliverableContext {
 epochMillis:number;
 now:string;
 timeZone:string|null;
}

export interface DeliverableManifest {
 version:1;
 deliveryId:string;
 sessionId:string;
 workspaceRoot:string;
 sourceHash:string;
 startedAt:string;
 context:DeliverableContext;
 clientTimeZoneStatus:string;
 contextContractId:string;
 model?:{contractId?:string;implementationId?:string;modelHash?:string};
 widgets:AnswerWidgetMeta[];
}

export interface SignedDeliverableManifest extends DeliverableManifest {
 sig:string;
}

export interface ParsedDeliverable {
 manifest:DeliverableManifest;
 source:string;
}

function escapeScriptText(value:string):string{
 return value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
}

function unescapeScriptText(value:string):string{
 return value.replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&amp;','&');
}

function canonicalPayload(manifest:DeliverableManifest,source:string):string{
 const {version,deliveryId,sessionId,workspaceRoot,sourceHash,startedAt,context,clientTimeZoneStatus,contextContractId,model,widgets}=manifest;
 return JSON.stringify({version,deliveryId,sessionId,workspaceRoot,sourceHash,startedAt,context,clientTimeZoneStatus,contextContractId,model:model??null,widgets,source});
}

function signManifest(manifest:DeliverableManifest,source:string,secretKey:Buffer):string{
 return createHmac('sha256',secretKey).update(canonicalPayload(manifest,source)).digest('hex');
}

export function loadOrCreateDeliveryKey(explicitPath?:string):Buffer{
 const baseDir=process.env.DSH_HOME||join(tmpdir(),'dari-delivery');
 const keyPath=explicitPath??join(baseDir,'.dari-delivery.key');
 try{
  const existing=readFileSync(keyPath,'utf8').trim();
  const decoded=Buffer.from(existing,'hex');
  if(decoded.length===32)return decoded;
 }catch(error){
  if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
 }
 mkdirSync(dirname(keyPath),{recursive:true});
 const key=randomBytes(32);
 try{
  writeFileSync(keyPath,key.toString('hex')+'\n',{mode:0o600,flag:'wx'});
  return key;
 }catch(error){
  if((error as NodeJS.ErrnoException).code==='EEXIST'){
   const existing=readFileSync(keyPath,'utf8').trim();
   const decoded=Buffer.from(existing,'hex');
   if(decoded.length===32)return decoded;
  }
  throw error;
 }
}

export function buildDeliverableHtml(input:{
 answerHtml:string;
 source:string;
 deliveryId:string;
 sessionId:string;
 workspaceRoot:string;
 context:DeliverableContext;
 clientTimeZoneStatus:string;
 contextContractId:string;
 model?:{contractId?:string;implementationId?:string;modelHash?:string};
 widgets:AnswerWidgetMeta[];
 startedAt?:string;
 secretKey:Buffer;
}):string{
 const sourceHash=createHash('sha256').update(input.source).digest('hex');
 const manifest:DeliverableManifest={
  version:1,
  deliveryId:input.deliveryId,
  sessionId:input.sessionId,
  workspaceRoot:input.workspaceRoot,
  sourceHash,
  startedAt:input.startedAt??new Date().toISOString(),
  context:input.context,
  clientTimeZoneStatus:input.clientTimeZoneStatus,
  contextContractId:input.contextContractId,
  ...(input.model?{model:input.model}:{}),
  widgets:input.widgets,
 };
 const sig=signManifest(manifest,input.source,input.secretKey);
 const signed:SignedDeliverableManifest={...manifest,sig};
 const json=JSON.stringify(signed).replaceAll('<','\\u003c');
 const escapedSource=escapeScriptText(input.source);
 return input.answerHtml
  +'\n<script type="application/json" data-dari-delivery>'+json+'</script>'
  +'\n<script type="text/plain" data-dari-source>'+escapedSource+'</script>\n';
}

const DELIVERY_RE=/<script\b[^>]*\bdata-dari-delivery\b[^>]*>([\s\S]*?)<\/script>/i;
const SOURCE_RE=/<script\b[^>]*\bdata-dari-source\b[^>]*>([\s\S]*?)<\/script>/i;

export function parseDeliverableHtml(rawHtml:string,secretKey:Buffer):ParsedDeliverable{
 const deliveryMatch=DELIVERY_RE.exec(rawHtml);
 if(!deliveryMatch)throw Error('Deliverable HTML missing data-dari-delivery manifest');
 const sourceMatch=SOURCE_RE.exec(rawHtml);
 if(!sourceMatch)throw Error('Deliverable HTML missing data-dari-source archive');
 let parsed:SignedDeliverableManifest;
 try{
  parsed=JSON.parse(deliveryMatch[1]) as SignedDeliverableManifest;
 }catch{
  throw Error('Deliverable HTML manifest is not valid JSON');
 }
 if(!parsed||parsed.version!==1||typeof parsed.sig!=='string'||!/^[0-9a-f]{64}$/i.test(parsed.sig)){
  throw Error('Deliverable HTML manifest signature or version is invalid');
 }
 if(typeof parsed.deliveryId!=='string'||typeof parsed.sessionId!=='string'||typeof parsed.workspaceRoot!=='string'||typeof parsed.sourceHash!=='string'){
  throw Error('Deliverable HTML manifest missing required fields');
 }
 const source=unescapeScriptText(sourceMatch[1]);
 const actualHash=createHash('sha256').update(source).digest('hex');
 if(actualHash!==parsed.sourceHash)throw Error('Deliverable HTML source hash mismatch');
 const {sig,...manifest}=parsed;
 const expectedSig=signManifest(manifest,source,secretKey);
 const a=Buffer.from(sig,'hex');
 const b=Buffer.from(expectedSig,'hex');
 if(a.length!==b.length||!timingSafeEqual(a,b))throw Error('Deliverable HTML signature verification failed');
 return {manifest,source};
}
