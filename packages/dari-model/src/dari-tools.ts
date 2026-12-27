import type {PresentationNode} from '@local/dari-core';
import {serveDelivery,expired} from './delivery-channel.ts';
import {createHash} from 'node:crypto';
import {availableParallelism} from 'node:os';
import {ExecutionPool} from './execution-pool.ts';
import {PluginWorker,logModelAbiTimeout,type ModelToolCall} from './plugin-worker.ts';
import {readDariSource} from './source-file.ts';
import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath,pathToFileURL} from 'node:url';
import type {PluginConfig} from './config.ts';
import type {Knowledge} from './knowledge.ts';
import type {AttachmentsService,FileAttachmentRef,ToolDefinition,ToolExec} from './host.ts';
import type {TimeContext} from './time-context.ts';
import {loadUqlExecutorFactory} from './uql-executor.ts';
import {resolveDialect} from './dialect.ts';
import {buildDeliverableHtml,loadOrCreateDeliveryKey} from './delivery-html.ts';
import {DARI_REPORT_PATH} from './web-hydration.ts';


// Resolve only attachment references issued by this delivery. Ordinary links
// and strings in the author's text never participate in filename mapping.
function publishTree(tree:PresentationNode[],paths:ReadonlyMap<string,string>):PresentationNode[]{
 function publish(node:PresentationNode):PresentationNode{
  if(typeof node==='string')return node;
  const {kind,props,children}=node;
  const key=kind==='UseReport'?'href':kind==='Image'||(kind==='Widget'&&props?.src!==undefined)?'src':undefined;
  if(key){
   const file=props?.[key],url=file&&paths.get(file);
   if(!url)throw Error('Unknown presentation attachment');
   return {...node,props:{...props,[key]:url}};
  }
  return children?{...node,children:children.map(publish)}:node;
 }
 return tree.map(publish);
}

export function createDariTools(options:{config:PluginConfig['dari'];interactiveAnswer?:boolean;deliveryKey?:Buffer;knowledge:Knowledge;timeContext:TimeContext;attachments?:()=>AttachmentsService|undefined}){
 const interactiveAnswer=options.interactiveAnswer===true;
 let cachedDeliveryKey=options.deliveryKey;
 const deliveryKey=()=>cachedDeliveryKey??=loadOrCreateDeliveryKey();
 const workers=new Map<string,{child:ChildProcessWithoutNullStreams;request:(value:unknown,toolCall?:ModelToolCall)=>Promise<any>}>();
 const contexts=new Map<string,{now:string;epochMillis:number}>();
 let closed=false;
 const c=options.config??{};
 const postgresEnv=c.postgresEnv;
 const dialect=resolveDialect({dialect:c.dialect,postgres:!!postgresEnv});
 const remote={postgresEnv,dialect,uqlExecutor:c.uqlExecutor};
 // UQL 与 PostgreSQL 远端不需要本地数据文件；SQLite 远端由 service 以 --database 打开。
 const needsDataFile=!postgresEnv&&dialect!=='Uql';
 function worker(database:string,model:string){
  const workerKey=JSON.stringify([database,model,options.config]);
  let w=workers.get(workerKey);if(w)return w;
  if(closed)throw Error('DARI tools disposed');
  // 默认把宿主插件自身作为 service 入口：同一个 bundle 用 DARI_SERVICE 区分角色。
  const self=fileURLToPath(new URL('./index.mjs',import.meta.url));
  const service=c.service??self;
  if(postgresEnv&&!process.env[postgresEnv])throw Error('Missing PostgreSQL connection environment variable '+postgresEnv);
  const argsDatabase=needsDataFile?['--database',database]:[];
  const settings=JSON.stringify({model,...remote});
  const args=c.service
   ?[service,'--integration',c.integration??self,'--options',settings,...argsDatabase]
   :[service,'--options',settings,...argsDatabase];
  const env=c.service?process.env:{...process.env,DARI_SERVICE:'1'};
  const child=spawn(process.execPath,args,{stdio:['pipe','pipe','pipe'],detached:true,env});
  let stderr='',sequence=0;const pending=new Map<number,{resolve:(v:any)=>void;reject:(e:Error)=>void;timer:ReturnType<typeof setTimeout>;toolCall?:ModelToolCall}>();
  const stop=()=>{if(child.pid)try{process.kill(-child.pid,'SIGTERM');}catch(e){if((e as NodeJS.ErrnoException).code!=='ESRCH')throw e;}};
  const fail=(error:Error)=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(error);}pending.clear();if(w)disconnect(w);if(workers.get(workerKey)===w)workers.delete(workerKey);};
  child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-6000);});
  child.stdin.on('error',fail);child.on('error',fail);child.on('exit',code=>fail(Error('DARI service exited '+code+': '+stderr)));
  createInterface({input:child.stdout}).on('line',line=>{
   try{
    const reply=JSON.parse(line),task=pending.get(reply.id);
    if(!task)return;
    pending.delete(reply.id);
    clearTimeout(task.timer);
    if(typeof reply.abiTimeout==='string'){
     const error=Error(reply.error);
     logModelAbiTimeout(reply.abiTimeout,task.toolCall);
     task.reject(error);
     fail(error);
     stop();
    }else if(reply.error)task.reject(Error(reply.error));
    else task.resolve(reply.result);
   }catch(error){fail(error instanceof Error?error:Error(String(error)));stop();}
  });
  w={child,request:(value:any,toolCall)=>new Promise((resolve,reject)=>{const id=++sequence;const timer=setTimeout(()=>{fail(Error('DARI request timed out'));stop();},65000);pending.set(id,{resolve,reject,timer,toolCall});child.stdin.write(JSON.stringify({...value,id})+'\n');})};
  workers.set(workerKey,w);return w;
 }
 const models=new Map<string,PluginWorker>();
 async function modelRequest(entry:ReturnType<Knowledge['ensureWorkspace']>,request:unknown,signal?:AbortSignal,toolCall?:ModelToolCall){
  if(!entry.settings.model)throw Error('DARI requires a model');
  if(dialect==='Uql'){
   if(!c.uqlExecutor)throw Error('UQL dialect requires a UQL executor');
   await loadUqlExecutorFactory(c.uqlExecutor);
  }
  if(options.config?.service)return worker(entry.settings.dataFile??'',entry.settings.model).request(request,toolCall);
  signal?.throwIfAborted();
  if(closed)throw Error('DARI tools disposed');
  const key=JSON.stringify([entry.modelHash,dialect]);
  let model=models.get(key);
  if(!model){
   if(models.size>=2){
    const idle=[...models.values()].find(candidate=>candidate.idle);
    if(!idle)throw Error('DARI model workers are busy');
    idle.close();
   }
   model=new PluginWorker(entry.settings.model,remote,()=>{
    if(models.get(key)===model)models.delete(key);
   });
  }
  models.delete(key);
  models.set(key,model);
  return model.request(request,signal,toolCall);
 }
 const maxConcurrentExecutions=options.config?.maxConcurrentExecutions??
  ((postgresEnv||dialect==='Uql')?8:Math.min(4,availableParallelism()));
 if(!Number.isSafeInteger(maxConcurrentExecutions)||maxConcurrentExecutions<1||maxConcurrentExecutions>100)
  throw Error('DARI maxConcurrentExecutions must be between 1 and 100');
 type Owner={request(value:unknown):Promise<any>};
 const routes=new Map<string,{owner:Owner;stop:()=>void}>();
 function release(id:string,owner:Owner){
  const route=routes.get(id);
  if(route?.owner===owner){routes.delete(id);route.stop();}
  void Promise.resolve().then(()=>owner.request({method:'release',deliveryId:id})).catch(()=>{});
 }
 function disconnect(owner:Owner){
  for(const [id,route] of routes)if(route.owner===owner){routes.delete(id);route.stop();}
 }
 const execution=new ExecutionPool(maxConcurrentExecutions,onClose=>{
  const owner=new PluginWorker('',remote,()=>{disconnect(owner);onClose();},true);
  return {close:()=>owner.close(),async request(request,signal){
   signal?.throwIfAborted();
   // Retain the response even on cancellation so unpublished sessions can be released.
   return {owner,result:await owner.request(request)};
  }};
 });
 const submitQueues=new Map<string,Promise<unknown>>();
 let pendingSubmits=0;
 function submit(env:ReturnType<typeof environment>,request:{source:string;sourceDigest:string;method:string;context:unknown;clientTimeZoneStatus:unknown},signal?:AbortSignal,toolCall?:ModelToolCall){
  if(options.config?.service){const owner=worker(env.entry.settings.dataFile??'',env.entry.settings.model);return owner.request(request,toolCall).then(result=>({result,owner}));}
  signal?.throwIfAborted();
  if(closed||pendingSubmits>=maxConcurrentExecutions+32)throw Error('DARI submit queue is unavailable');
  pendingSubmits++;
  const previous=submitQueues.get(env.key);
  const task=(previous?.catch(()=>{})??Promise.resolve()).then(async()=>{
   signal?.throwIfAborted();
   const {source,...run}=request;
   const artifact=await modelRequest(env.entry,{method:'prepare',source},signal,toolCall);
   if(artifact?.sourceDigest!==run.sourceDigest)throw Error('DARI source digest mismatch');
   signal?.throwIfAborted();
   if(closed)throw Error('DARI tools disposed');
   return execution.request({...run,artifact,model:env.entry.settings.model,database:needsDataFile?env.entry.settings.dataFile:undefined},signal);
  }).finally(()=>{
   pendingSubmits--;
   if(submitQueues.get(env.key)===task)submitQueues.delete(env.key);
  });
  submitQueues.set(env.key,task);
  return task;
 }
 const output={schema:{type:'object',additionalProperties:true},render:(_args:unknown,value:any)=>[{type:'text',text:value.text}]};
 const source=(root:string,raw:unknown)=>readDariSource(root,raw,'DARI').text;
 function environment(exec:ToolExec, cacheSnapshot=true){
  exec.signal?.throwIfAborted();const entry=options.knowledge.ensureWorkspace(exec);
  const session=exec.agent?.session;if(!session?.id)throw Error('DARI requires a session');
  const key=JSON.stringify([entry.root,session.id]);
  let context=contexts.get(key);
  if(!context){const epochMillis=Date.now();context={epochMillis,now:new Date(epochMillis).toISOString()};if(cacheSnapshot){if(contexts.size>=128)contexts.delete(contexts.keys().next().value!);contexts.set(key,context);}}
  const zone=options.timeContext.zones.get(session);
  return {entry,key,context:{...context,timeZone:zone?.kind==='resolved'?zone.timeZone:null},clientTimeZoneStatus:zone?.kind??'missing'};
 }
 const pathUsage='Pass the path of an existing .dari file inside the workspace in src_path. Relative and absolute paths are accepted. Example: { "src_path": "/path/of/source.dari" }.';
 const pathParameters={type:'object' as const,properties:{src_path:{type:'string' as const,description:pathUsage}},required:['src_path'],additionalProperties:false};
 const tools:ToolDefinition[]=[...(['check','resolve'] as const).map(method=>({
  name:'dari_'+(method==='resolve'?'submit':method),description:pathUsage+' '+(method==='check'?'Check the complete .dari file without reading business rows. Uses external model type proof for query! and internal proof for tree!.':'正式交付完整分析稿，执行并向用户展示 Answer。成功即完成本次交付，空结果同样有效。若无法直接展示，原样转发返回的 Answer。'),
  parameters:pathParameters,output,
  async execute(args:{src_path:string},exec:ToolExec){
   if(Object.keys(args).some(k=>k!=='src_path'))throw Error('Only src_path is accepted');
   exec.signal?.throwIfAborted();
   const toolCall={tool:method==='check'?'dari_check':'dari_submit',args,callId:exec.callId,sessionId:exec.agent?.session?.id};
   if(method==='check'){
    const env=environment(exec,false);
    const result=await modelRequest(env.entry,{method,source:source(env.entry.root,args.src_path),context:env.context,clientTimeZoneStatus:env.clientTimeZoneStatus},exec.signal,toolCall);
    exec.signal?.throwIfAborted();
    return {text:'Succeed\n-------\n'+result.types.map((t:any)=>'- '+t.name+': '+t.type+(typeof t.maxRows==='number'?'（静态上界 '+t.maxRows+' 行）':'')).join('\n')+(result.warnings?'\n\n'+result.warnings:'')};
   }
   const env=environment(exec);
   if(!env.entry.settings.dataFile&&needsDataFile)throw Error('DARI requires the workspace dataFile');
   if(env.entry.settings.requireRunApproval)throw Error('DARI execution is unavailable when requireRunApproval is enabled');
   const draft=source(env.entry.root,args.src_path);
   const sourceDigest=createHash('sha256').update(draft).digest('hex');
   const request={method,tableStatistics:true,interactiveAnswer,source:draft,sourceDigest,context:env.context,clientTimeZoneStatus:env.clientTimeZoneStatus,contextContractId:'dari-context/v2'};
   const {result,owner}=await submit(env,request,exec.signal,toolCall);
   const active=Array.isArray(result.answerWidgets)&&result.answerWidgets.some((w:any)=>w.interactive==='viewport');
   let published=false;
   try{
   exec.signal?.throwIfAborted();
   if(typeof result.dataDocument!=='string'||typeof result.deliveryId!=='string')throw Error('DARI service must provide deliveryId and dataDocument');
   const links=new Map<string,string>(),fileUrls=new Map<string,string>(),apiPaths=new Map<string,string>(),artifacts=result.artifacts as Record<string,string>;
   const publish=async(name:string,content:string):Promise<FileAttachmentRef>=>{const attachments=options.attachments?.();if(!attachments)throw Error('Attachments service unavailable');const file=await attachments.saveFile({name,data:Buffer.from(content)});const path=attachments.fileHostPath(file);if(!path)throw Error('Attachment has no displayable path');fileUrls.set(name,pathToFileURL(path).href);apiPaths.set(name,name.endsWith('.html')?DARI_REPORT_PATH+'?'+new URLSearchParams({id:file.attachmentId,name:file.name,bytes:String(file.bytes)}).toString():'/api/file?path='+encodeURIComponent(path));links.set(name,encodeURI(path).replaceAll('(','%28').replaceAll(')','%29').replaceAll('#','%23').replaceAll('?','%3F'));return file;};
   for(const [name,content]of Object.entries(artifacts))if(name.endsWith('.svg'))await publish(name,content);
   for(const [name,content]of Object.entries(artifacts))if(name.endsWith('.html')){let html=content;for(const [file,url]of links)html=html.replaceAll('src="'+file+'"','src="'+url.replaceAll('&','&amp;').replaceAll('"','&quot;')+'"');await publish(name,html);}
   const agent=exec.agent as {inject?:(message:unknown)=>void}|undefined;
   const deliveryId=result.deliveryId;
   if(interactiveAnswer){
    if(typeof result.answerHtml!=='string'||!Array.isArray(result.answerTree)||!Array.isArray(result.answerWidgets))throw Error('Missing structured answer');
    const tree=publishTree(result.answerTree,apiPaths);
    let answerHtml=result.answerHtml as string;
    for(const [file,apiPath]of apiPaths){
     const safe=apiPath.replaceAll('&','&amp;').replaceAll('"','&quot;');
     answerHtml=answerHtml.replaceAll('src="'+file+'"','src="'+safe+'"').replaceAll('href="'+file+'"','href="'+safe+'"');
    }
    if(typeof agent?.inject!=='function'){
     return {text:'Answer delivery unavailable; forward the following HTML verbatim:\n\n'+answerHtml};
    }
    const deliverableHtml=buildDeliverableHtml({
     answerHtml,
     sourceDigest,
     deliveryId,
     sessionId:exec.agent!.session!.id!,
     workspaceRoot:env.entry.root,
     context:env.context,
     clientTimeZoneStatus:env.clientTimeZoneStatus,
     contextContractId:'dari-context/v2',
     model:{modelHash:env.entry.modelHash},
     tree,widgets:result.answerWidgets,
     secretKey:deliveryKey(),
    });
    await publish(deliveryId+'-data.md',result.dataDocument);
    const savedAnswer=await publish(deliveryId+'-answer.html',deliverableHtml);
    if(active){
     const stop=await serveDelivery(deliveryKey(),deliveryId,msg=>{
      const route=routes.get(deliveryId);
      if(closed||!route||route.owner!==owner)throw Error(expired);
      routes.delete(deliveryId);routes.set(deliveryId,route);
      return owner.request(msg);
     });
     if(closed){stop();throw Error(expired);}
     if(routes.size>=32){const [id,route]=routes.entries().next().value!;release(id,route.owner);}
     routes.set(deliveryId,{owner,stop});
    }
    exec.signal?.throwIfAborted();
    const messageId=deliveryId;
    agent.inject({
     id:messageId,role:'user',
     source:{kind:'push-to-user',label:'dari',format:'html',presentationVersion:2,deliveryId,sessionId:exec.agent!.session!.id!,href:fileUrls.get(deliveryId+'-answer.html')!,attachmentRef:savedAnswer,wsPath:'/api/dari/ws'},
     content:[{type:'text',text:'Answer delivered: '+deliveryId}],
    });
    published=true;
    return {text:'Succeed\n-------\n- answer message: '+messageId+'\nAnswer 已展示，无需复述。本次交付已完成，空结果同样有效。请勿改稿或追加核查。\n\n'+result.dataDocument};
   }
   let answer=result.answer as string;for(const [file,url]of links)answer=answer.replaceAll(']('+file+')',']('+url+')');
   if(typeof agent?.inject!=='function')return {text:'Answer delivery unavailable; forward the following Markdown verbatim:\n\n'+answer};
   await publish(deliveryId+'-data.md',result.dataDocument);
   await publish(deliveryId+'-answer.md',answer);
   const messageId=deliveryId;agent.inject({id:messageId,role:'user',source:{kind:'push-to-user',label:'dari',href:fileUrls.get(deliveryId+'-answer.md')!},content:[{type:'text',text:'Answer delivered: '+deliveryId}]});
   return {text:'Succeed\n-------\n- answer message: '+messageId+'\nAnswer 已展示，无需复述。本次交付已完成，空结果同样有效。请勿改稿或追加核查。\n\n'+result.dataDocument};
  }finally{if(active&&!published)release(result.deliveryId,owner);}
  }
 })),{
  name:'dari_renew_context',description:pathUsage+' Start a fresh context time snapshot for this session. Subsequent dari_submit reads current data with the fresh snapshot.',parameters:pathParameters,output,
  async execute(args:{src_path:string},exec){const env=environment(exec);source(env.entry.root,args.src_path);contexts.delete(env.key);return {text:'Succeed\n-------\nContext renewed'};}
 }];
 return {tools,async infoContracts(points:any[],exec:ToolExec,toolCall?:ModelToolCall){
  exec.signal?.throwIfAborted();const entry=options.knowledge.ensureWorkspace(exec);
  const result=await modelRequest(entry,{method:'inspect',input:points},exec.signal,toolCall);exec.signal?.throwIfAborted();return result;
 },dispose(){closed=true;for(const route of routes.values())route.stop();routes.clear();for(const model of models.values())model.close();execution.close();for(const {child}of workers.values()){child.stdin.end();const timer=setTimeout(()=>{if(child.pid)try{process.kill(-child.pid,'SIGTERM');}catch{}},2000);timer.unref();child.once('exit',()=>clearTimeout(timer));}workers.clear();contexts.clear();}};
}
