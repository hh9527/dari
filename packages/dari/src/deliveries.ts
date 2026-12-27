import {createHash} from 'node:crypto';
import type {AnswerWidgetMeta,createDelivery} from '@local/dari-core';

type Session=Pick<ReturnType<typeof createDelivery>,'updateViewport'|'dispose'>;
type Limit={kind:'int';min:number;max?:number};
type State={offset:Limit;windowSize:Limit};
type Instance={widget:AnswerWidgetMeta;revision:number;state:State};
type Delivery={session:Session;instances:Map<string,Instance>;release:()=>void};
const expired='Delivery expired. Submit again to start a new delivery.';

function accepts(limit:Limit,n:number){
 return limit?.kind==='int'&&Number.isSafeInteger(n)&&n>=limit.min&&(limit.max===undefined||n<=limit.max);
}

// Only the execution owner holds sessions. HTML carries identifiers, never a plan.
export class DeliveryRegistry {
 private readonly live=new Map<string,Delivery>();
 private closed=false;
 private readonly capacity:number;
 constructor(capacity=32){
  if(!Number.isSafeInteger(capacity)||capacity<1)throw Error('Invalid delivery capacity');
  this.capacity=capacity;
 }
 open(id:string,session:Session,widgets:AnswerWidgetMeta[],views:unknown,release:()=>void=()=>{}){
  if(this.closed||!id||this.live.has(id))throw Error('Invalid delivery identity');
  const delivery:Delivery={session,instances:new Map(),release};
  const metadata=this.activate(id,delivery,widgets,views);
  if(this.live.size>=this.capacity)this.release(this.live.keys().next().value!);
  this.live.set(id,delivery);
  return metadata;
 }
 private activate(id:string,delivery:Delivery,widgets:AnswerWidgetMeta[],views:unknown){
  const next=new Map<string,Instance>();
  const metadata=widgets.map(widget=>{
   if(widget.interactive!=='viewport')return widget;
   const {viewId,instanceKey}=widget;
   if(!viewId||!views||typeof views!=='object'||!Object.hasOwn(views,viewId))throw Error('Missing viewport state declaration');
   const state=(views as Record<string,{state:State}>)[viewId].state;
   if(!state?.offset||!state.windowSize)throw Error('Invalid viewport state declaration');
   const instanceId=createHash('sha256').update(JSON.stringify([id,viewId,instanceKey??null])).digest('base64url');
   if(next.has(instanceId))throw Error('Duplicate active view');
   const instance={widget:{...widget},state,revision:0};
   next.set(instanceId,instance);
   return {...widget,instanceId,revision:instance.revision};
  });
  delivery.instances=next;
  return metadata;
 }
 async update(request:Record<string,any>){
  const {deliveryId,instanceId,revision,offset,windowSize}=request;
  if(Object.keys(request).some(k=>!['method','id','deliveryId','instanceId','revision','offset','windowSize'].includes(k)))throw Error('Unexpected viewport parameter');
  const delivery=this.live.get(deliveryId);
  if(!delivery)throw Error(expired);
  const instance=delivery.instances.get(instanceId);
  if(!instance)throw Error('Inactive or foreign component instance');
  const {widget,state}=instance;
  if(!Number.isSafeInteger(revision)||revision<=instance.revision)throw Error('Stale viewport revision');
  if(!accepts(state.offset,offset)||offset<0||!accepts(state.windowSize,windowSize)||windowSize<1||
     !Number.isSafeInteger(offset+windowSize)||(!widget.hasOverview&&windowSize>widget.maxWindowSize))throw Error('Invalid viewport range');
  instance.revision=revision;
  this.live.delete(deliveryId);this.live.set(deliveryId,delivery);
  // Only trusted activation metadata identifies the scheduler node. The HTML
  // widget number is useful for checking the response, never for dispatch.
  const {viewId,instanceKey}=widget;
  let slice;
  try{
   slice=await delivery.session.updateViewport({instanceId,viewId,instanceKey,revision,offset,windowSize});
  }finally{
   if(this.live.get(deliveryId)!==delivery||delivery.instances.get(instanceId)!==instance)throw Error(expired);
   if(instance.revision!==revision)throw Error('Stale viewport result');
  }
  if(slice.widgetId!==widget.widgetId||slice.component!==widget.component||slice.binding!==widget.binding)throw Error('Viewport result identity mismatch');
  return {...slice,deliveryId,instanceId,revision};
 }
 release(id:string){
  const delivery=this.live.get(id);
  if(!delivery)return;
  this.live.delete(id);delivery.instances.clear();
  try{delivery.session.dispose();}finally{delivery.release();}
 }
 dispose(){this.closed=true;for(const id of this.live.keys())this.release(id);}
}
