import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {MAX_DELIVERABLE_BYTES,validatePresentation} from '../../dari-core/src/presentation-contract.ts';
import type {AnswerWidgetMeta,PresentationNode} from '@local/dari-core';

export interface DeliverableContext {
 epochMillis:number;
 now:string;
 timeZone:string|null;
}

type DeliveredWidget=AnswerWidgetMeta & {instanceId?:string;revision?:number};

export interface DeliverableManifest {
 version:2;
 deliveryId:string;
 sessionId:string;
 workspaceRoot:string;
 sourceHash:string;
 startedAt:string;
 context:DeliverableContext;
 clientTimeZoneStatus:string;
 contextContractId:string;
 model?:{contractId?:string;implementationId?:string;modelHash?:string};
 tree:PresentationNode[];
 widgets:DeliveredWidget[];
}

export interface SignedDeliverableManifest extends DeliverableManifest {
 sig:string;
}

export interface ParsedDeliverable {
 manifest:DeliverableManifest;
 source?:string;
}

function escapeScriptText(value:string):string{
 return value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
}

function unescapeScriptText(value:string):string{
 return value.replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&amp;','&');
}

function canonicalPayload(manifest:DeliverableManifest,source:string|undefined):string{
 return JSON.stringify({manifest,source});
}

function signManifest(manifest:DeliverableManifest,source:string|undefined,secretKey:Buffer):string{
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

export function buildDeliverableHtml(input:({sourceDigest:string;source?:string}|{source:string;sourceDigest?:string})&{
 answerHtml:string;
 deliveryId:string;
 sessionId:string;
 workspaceRoot:string;
 context:DeliverableContext;
 clientTimeZoneStatus:string;
 contextContractId:string;
 model?:{contractId?:string;implementationId?:string;modelHash?:string};
 tree:PresentationNode[];
 widgets:DeliveredWidget[];
 startedAt?:string;
 secretKey:Buffer;
}):string{
 if(typeof input.answerHtml!=='string'||!input.deliveryId||!input.sessionId||!input.workspaceRoot)throw Error('Invalid delivery identity or static HTML');
 const archivedHash=input.source===undefined?undefined:createHash('sha256').update(input.source).digest('hex');
 const sourceHash=input.sourceDigest??archivedHash;
 if(typeof sourceHash!=='string'||!/^[a-f0-9]{64}$/.test(sourceHash)||(archivedHash!==undefined&&archivedHash!==sourceHash))throw Error('Deliverable HTML source hash mismatch');
 const manifest:DeliverableManifest={
  version:2,
  deliveryId:input.deliveryId,
  sessionId:input.sessionId,
  workspaceRoot:input.workspaceRoot,
  sourceHash,
  startedAt:input.startedAt??new Date().toISOString(),
  context:input.context,
  clientTimeZoneStatus:input.clientTimeZoneStatus,
  contextContractId:input.contextContractId,
  ...(input.model?{model:input.model}:{}),
  tree:input.tree,
  widgets:input.widgets,
 };
 validatePresentation(manifest.tree,manifest.widgets);
 const sig=signManifest(manifest,input.source,input.secretKey);
 const signed:SignedDeliverableManifest={...manifest,sig};
 const json=JSON.stringify(signed).replaceAll('<','\\u003c');
 const archive=input.source===undefined?'':'<script type="text/plain" data-dari-source>'+escapeScriptText(input.source)+'</script>\n';
 const html=input.answerHtml
  +'\n<script type="application/json" data-dari-delivery>'+json+'</script>\n'+archive;
 if(Buffer.byteLength(html)>MAX_DELIVERABLE_BYTES)throw Error('Deliverable HTML exceeds maximum size');
 return html;
}

const DELIVERY_RE=/<script\b[^>]*\sdata-dari-delivery(?=\s|=|>)[^>]*>([\s\S]*?)<\/script\s*>/gi;
const SOURCE_RE=/<script\b[^>]*\sdata-dari-source(?=\s|=|>)[^>]*>([\s\S]*?)<\/script\s*>/gi;
function script(html:string,pattern:RegExp){
 const matches=html.matchAll(pattern),first=matches.next();
 if(first.done)return;
 if(!matches.next().done)throw Error('Ambiguous delivery script');
 return first.value;
}

export function parseDeliverableHtml(rawHtml:string,secretKey:Buffer):ParsedDeliverable{
 if(Buffer.byteLength(rawHtml)>MAX_DELIVERABLE_BYTES)throw Error('Deliverable HTML exceeds maximum size');
 const deliveryMatch=script(rawHtml,DELIVERY_RE);
 if(!deliveryMatch)throw Error('Deliverable HTML missing data-dari-delivery manifest');
 const sourceMatch=script(rawHtml,SOURCE_RE);
 let parsed:SignedDeliverableManifest;
 try{
  parsed=JSON.parse(deliveryMatch[1]) as SignedDeliverableManifest;
 }catch{
  throw Error('Deliverable HTML manifest is not valid JSON');
 }
 if(!parsed||parsed.version!==2||typeof parsed.sig!=='string'||!/^[0-9a-f]{64}$/i.test(parsed.sig)){
  throw Error('Deliverable HTML manifest signature or version is invalid');
 }
 if(typeof parsed.deliveryId!=='string'||typeof parsed.sessionId!=='string'||typeof parsed.workspaceRoot!=='string'||typeof parsed.sourceHash!=='string'){
  throw Error('Deliverable HTML manifest missing required fields');
 }
 // If the optional source archive is present it is part of the signature.
 const source=sourceMatch?unescapeScriptText(sourceMatch[1]):undefined;
 if(!/^[a-f0-9]{64}$/.test(parsed.sourceHash)||(source!==undefined&&createHash('sha256').update(source).digest('hex')!==parsed.sourceHash))throw Error('Deliverable HTML source hash mismatch');
 const {sig,...manifest}=parsed;
 const expectedSig=signManifest(manifest,source,secretKey);
 const a=Buffer.from(sig,'hex');
 const b=Buffer.from(expectedSig,'hex');
 if(a.length!==b.length||!timingSafeEqual(a,b))throw Error('Deliverable HTML signature verification failed');
 validatePresentation(manifest.tree,manifest.widgets);
 return {manifest,source};
}
