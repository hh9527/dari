import assert from 'node:assert/strict';
import {DeliveryRegistry} from '../../../dari/src/deliveries.ts';
import type {AnswerWidgetMeta,createDelivery} from '@local/dari-core';
type Update=Parameters<ReturnType<typeof createDelivery>['updateViewport']>[0];

const initial={binding:'shared',interactive:'viewport' as const,offset:0,windowSize:10,maxWindowSize:100,total:500,fetched:10,summary:'共 500 条，展示前 10 条'};
const rows=(offset:number,size:number)=>Array.from({length:size},(_,i)=>[String(offset+i+1)]);
const table:AnswerWidgetMeta={...initial,widgetId:'table-1',viewId:'answer/table',component:'table',caption:'表 1：明细',
  tablePayload:{columns:[{label:'序号',align:'right'}],rows:rows(0,10)}};
const chart:AnswerWidgetMeta={...initial,widgetId:'chart-1',viewId:'answer/line',component:'chart',caption:'图 1：趋势',hasOverview:true,
  chartPayload:{kind:'LineChart',width:640,height:320,option:{},format:{},dataColumns:['序号'],dataRows:rows(0,10)}};
const state={offset:{kind:'int',min:0,initial:0},windowSize:{kind:'int',min:1,initial:10}};
const views={ [table.viewId]:{state:{...state,windowSize:{...state.windowSize,max:100}}},
  [chart.viewId]:{state},hidden:{state} };
const registry=new DeliveryRegistry(2);
const calls:string[]=[];
const disposed:string[]=[];
function session(name:string,active=[table,chart]){
  return {
    async updateViewport(request:Update){
      assert.ok(!('widgetId' in request));
      const {viewId,instanceKey,offset,windowSize}=request;
      const widget=active.find(w=>w.viewId===viewId&&w.instanceKey===instanceKey);
      assert.ok(widget);
      calls.push(`${name}/${widget.widgetId}/${offset}/${windowSize}`);
      const data=rows(offset,windowSize);
      const payload=widget.component==='table'?{tablePayload:{...widget.tablePayload!,rows:data}}
        :{chartPayload:{...widget.chartPayload!,dataRows:data}};
      return {...widget,...payload,offset,windowSize,fetched:data.length};
    },
    dispose(){disposed.push(name);},
  };
}
function identity(meta:AnswerWidgetMeta){
  assert.ok('instanceId' in meta && typeof meta.instanceId==='string');
  return meta.instanceId;
}
const [first,second]=registry.open('A',session('A'),[table,chart],views);
const [other]=registry.open('B',session('B'),[table],views);
const page={deliveryId:'A',instanceId:identity(first),revision:1,offset:10,windowSize:10};
assert.notEqual(page.instanceId,identity(other));
assert.notEqual(page.instanceId,identity(second));
for(const patch of [{deliveryId:'B'},{instanceId:'hidden'},{offset:-1},{offset:0.5},{windowSize:101},
  {windowSize:0},{offset:Number.MAX_SAFE_INTEGER},{revision:0},{revision:1.5},{sql:'select 1'},
  {tree:[]},{tablePayload:table.tablePayload},{tableHtml:'<table/>'},{caption:'changed'},
  {plan:{}},{codec:{}},{source:'client'},{artifact:{}},{widgetId:'table-1'},{viewId:chart.viewId},{instanceKey:'row-2'}]){
  await assert.rejects(registry.update({...page,...patch}));
}
assert.deepEqual(calls,[]);
const late=registry.update(page);
const latest=registry.update({...page,revision:2,offset:20});
await assert.rejects(late,/Stale viewport result/);
const current=await latest;
assert.equal(current.offset,20);
assert.deepEqual(current.tablePayload?.rows,rows(20,10));
assert.deepEqual(first.tablePayload?.rows,rows(0,10));
await assert.rejects(registry.update(page),/Stale viewport revision/);
const zoom=await registry.update({...page,instanceId:identity(second),windowSize:200});
assert.equal(zoom.windowSize,200);
assert.deepEqual(zoom.chartPayload?.dataRows,rows(10,200));
assert.equal(zoom.tablePayload,undefined);
assert.deepEqual(calls,['A/table-1/10/10','A/table-1/20/10','A/chart-1/10/200']);
const [replacement]=registry.open('C',session('C'),[table],views);
assert.deepEqual(disposed,['B']);
await assert.rejects(registry.update({...page,deliveryId:'B',instanceId:identity(other)}),/expired/);
await assert.rejects(registry.update({...page,deliveryId:'C'}),/foreign/);
assert.notEqual(identity(replacement),page.instanceId);
const pending=registry.update({...page,revision:3});
registry.release('A');
await assert.rejects(pending,/expired/);
registry.dispose();
registry.dispose();
assert.deepEqual(disposed,['B','A','C']);

// Reordering the active widgets and changing the HTML numbering cannot change identity.
function identities(widgets:AnswerWidgetMeta[]){
  const host=new DeliveryRegistry();
  try{return host.open('fixed',session('fixed'),widgets,views).map(identity);}
  finally{host.dispose();}
}
const [stable]=identities([table]);
assert.equal(identities([chart,{...table,widgetId:'table-2'}])[1],stable);
assert.notEqual(identities([{...table,instanceKey:'row-1'}])[0],stable);
assert.throws(()=>identities([table,table]),/Duplicate/);

// Repeated instances of one static view have independent revision streams.
const repeated=[{...table,instanceKey:'west'},{...table,instanceKey:'east',widgetId:'table-2'}];
const host=new DeliveryRegistry();
const [west,east]=host.open('repeat',session('repeat',repeated),repeated,views).map(identity);
assert.notEqual(west,east);
const request={...page,deliveryId:'repeat'};
const [left,right]=await Promise.all([
  host.update({...request,instanceId:west,offset:30}),
  host.update({...request,instanceId:east,offset:90}),
]);
assert.deepEqual([left.widgetId,left.offset,left.instanceId],['table-1',30,west]);
assert.deepEqual([right.widgetId,right.offset,right.instanceId],['table-2',90,east]);
await assert.rejects(host.update({...request,instanceId:west}),/Stale viewport revision/);
assert.equal((await host.update({...request,instanceId:east,revision:2})).offset,10);
host.dispose();
