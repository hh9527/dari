// RFC 0007. Shared by the signing service and the browser. JSON data only.
export const MAX_DELIVERABLE_BYTES=16*1024*1024;
function isRecord(v:unknown):v is Record<string,any>{return v!==null&&typeof v==='object'&&!Array.isArray(v);}
function text(v:unknown):v is string{return typeof v==='string';}
function optionalText(v:unknown){return v===undefined||text(v);}
function count(v:unknown):v is number{return Number.isSafeInteger(v)&&Number(v)>=0;}
const containers=new Set(['section','div','h1','h2','h3','p','span','ul','ol','li','blockquote','pre','code','strong','em','a','Grid','Kpi','Note']);
const leaves=new Set(['br','hr','UseValue','UseReport','Widget','Image']);
const common=new Set(['id','class','lang','title','data-oks-shrink']);
const specific=new Map(Object.entries({a:['href'],Grid:['cols'],Kpi:['label','note'],UseValue:['ref','text'],UseReport:['href','text'],Image:['src'],Widget:['src']}));
function valid(ok:unknown,reason:string):asserts ok{
 if(!ok)throw Error('Invalid delivery '+reason);
}
function named(value:unknown):value is string{return typeof value==='string'&&value.length>0;}
function safeLink(value:unknown):value is string{
 if(!named(value)||/[\x00-\x20\\\x7f]/.test(value)||value.startsWith('//'))return false;
 if(value.startsWith('#'))return true;
 if(!/^(https?:\/\/|mailto:|\/)/i.test(value))return false;
 try{
  const url=new URL(value,'https://local.invalid');
  const encoded=value.split(/[?#]/)[0];
  if(/%(?:2f|5c|25)/i.test(encoded))return false;
  const path=decodeURIComponent(encoded);
  return !url.username&&!url.password&&!path.startsWith('//')&&!path.includes('\\')&&!path.split('/').includes('..');
 }catch{return false;}
}
function resource(value:unknown,report:boolean){
 valid(safeLink(value)&&value.startsWith(report?'/api/dari/report?':'/api/file?'),'resource URL');
 const url=new URL(value,'https://local.invalid'),params=url.searchParams;
 valid(!url.hash,'resource fragment');
 if(report){
  const file=params.get('name');
  valid(params.size===3&&params.get('id')&&file&&Number(params.get('bytes'))<=MAX_DELIVERABLE_BYTES&&/^[^/\\]+\.html$/.test(file)&&/^\d+$/.test(params.get('bytes')??''),'report resource');
 }else{
  const path=params.get('path');
  valid(params.size===1&&path?.startsWith('/')&&path.endsWith('.svg')&&!path.startsWith('//')&&!/[\x00-\x1f\\]/.test(path)&&!path.split('/').includes('..'),'image resource');
 }
}

export function safeUrl(raw:unknown,kind:'a'|'UseReport'|'Image'):string|undefined{
 if(!safeLink(raw))return;
 if(kind==='a')return raw;
 try{resource(raw,kind==='UseReport');return raw;}catch{return;}
}

function validateChart(chart:unknown,slice:Record<string,any>){
 valid(isRecord(chart)&&named(chart.kind)&&isRecord(chart.option)&&isRecord(chart.format)&&
  Number.isFinite(chart.width)&&chart.width>0&&Number.isFinite(chart.height)&&chart.height>0,'chart payload');
 valid(Array.isArray(chart.dataColumns)&&chart.dataColumns.every(text)&&Array.isArray(chart.dataRows),'chart data');
 for(const row of chart.dataRows)valid(Array.isArray(row)&&row.length===chart.dataColumns.length&&
  row.every(v=>v===null||text(v)||typeof v==='boolean'||Number.isFinite(v)),'chart row width or cell');
 valid(chart.viewGranularity===undefined||['detail','overview'].includes(chart.viewGranularity),'chart granularity');
 const o=chart.overview;
 if(o===undefined)return;
 valid(isRecord(o)&&['bar_distribution','envelope','multi_mean'].includes(o.mode)&&count(o.total)&&
  count(o.windowOffset)&&count(o.windowSize)&&count(o.windowOffset+o.windowSize)&&count(o.buckets),'chart overview');
 valid(o.total===slice.total&&o.windowOffset===slice.offset&&o.windowSize===slice.windowSize,'overview window');
 const profile=o.globalProfile;
 if(profile===undefined)return;
 valid(isRecord(profile)&&profile.total===o.total&&Array.isArray(profile.buckets),'chart profile');
 for(const b of profile.buckets)valid(isRecord(b)&&count(b.firstPos)&&count(b.lastPos)&&b.lastPos>=b.firstPos&&count(b.count)&&
  [b.min,b.avg,b.max].every(v=>v===null||Number.isFinite(v))&&[b.firstLabel,b.lastLabel].every(optionalText),'chart bucket');
}

// A refresh carries only a slice. Its limits and identity belong to the
// registered widget, which the response cannot replace.
export function validatePayload(slice:unknown,expected?:unknown):void{
 valid(isRecord(slice)&&named(slice.widgetId)&&text(slice.summary)&&count(slice.total)&&count(slice.fetched)&&
  count(slice.offset)&&count(slice.windowSize)&&count(slice.offset+slice.windowSize),'widget window');
 valid(!('tableHtml' in slice||'tree' in slice||'widgets' in slice),'widget HTML or tree');
 const w=expected===undefined?slice:expected;
 valid(isRecord(w)&&w.widgetId===slice.widgetId&&w.component===slice.component&&count(w.maxWindowSize)&&w.maxWindowSize>0,'widget identity or limit');
 if(expected!==undefined||w.interactive==='viewport')valid(slice.windowSize>0,'viewport size');
 if(slice.component!=='chart'||!w.hasOverview)valid(slice.windowSize<=w.maxWindowSize,'window limit');
 const {tablePayload:table,chartPayload:chart}=slice;
 if(slice.component==='table'){
  valid(chart===undefined&&isRecord(table)&&Array.isArray(table.columns)&&Array.isArray(table.rows),'table payload');
  valid(table.rows.length===slice.fetched&&slice.fetched<=slice.windowSize&&slice.fetched<=Math.max(0,slice.total-slice.offset),'table row count');
  for(const col of table.columns)valid(isRecord(col)&&text(col.label)&&(col.align===undefined||col.align==='right'),'table column');
  for(const row of table.rows)valid(Array.isArray(row)&&row.length===table.columns.length&&row.every(text),'table row width or cell');
 }else{
  // A pivot has multiple series per input row. Overview rows represent buckets.
  valid(slice.component==='chart'&&table===undefined,'chart component');
  validateChart(chart,slice);
 }
}

export function validatePresentation(tree:unknown,widgets:unknown){
 valid(Array.isArray(tree)&&Array.isArray(widgets),'tree or widgets');
 const pending=new Map<string,string>(),instances=new Set<string>(),views=new Set<string>();
 for(const w of widgets){
  valid(isRecord(w)&&named(w.widgetId)&&!pending.has(w.widgetId),'duplicate or missing widgetId');
  valid(typeof w.caption==='string'&&typeof w.summary==='string'&&named(w.viewId)&&named(w.binding),'widget metadata');
  valid(optionalText(w.title)&&optionalText(w.tieNote)&&optionalText(w.instanceKey)&&
   (w.hasOverview===undefined||typeof w.hasOverview==='boolean'),'widget attributes');
  if(w.interactive==='viewport'){
   const key=JSON.stringify([w.viewId,w.instanceKey??null]);
   valid(named(w.instanceId)&&!instances.has(w.instanceId)&&!views.has(key)&&w.revision===0,'viewport instance');
   instances.add(w.instanceId);views.add(key);
  }else valid(w.interactive==='bounded'&&w.instanceId===undefined&&w.revision===undefined,'bounded instance');
  validatePayload(w);pending.set(w.widgetId,w.component);
 }
 let remaining=100000;
 function visit(nodes:unknown,depth:number){
  valid(Array.isArray(nodes)&&(remaining-=nodes.length)>=0,'tree budget');
  for(const node of nodes){
   if(typeof node==='string')continue;
   valid(depth<128,'tree budget exceeded (depth)');
   valid(isRecord(node)&&Object.keys(node).every(k=>['kind','props','children','widgetId'].includes(k)),'tree node');
   const {kind,widgetId,props={},children}=node;
   valid(containers.has(kind)||leaves.has(kind),'node kind');
   valid(isRecord(props),'node props');
   for(const [key,value] of Object.entries(props)){
    valid(common.has(key)||specific.get(kind)?.includes(key),'node property '+key);
    valid(key==='cols'?Number.isInteger(value)&&Number(value)>=2&&Number(value)<=4:typeof value==='string','property value');
   }
   if(kind==='Widget'){
    valid(named(widgetId)&&pending.has(widgetId),'missing or duplicate widget reference');
    if(pending.get(widgetId)==='chart')resource(props.src,false);
    else valid(props.src===undefined,'table image');
    pending.delete(widgetId);
   }else valid(widgetId===undefined,'foreign widgetId');
   if(kind==='Kpi')valid(typeof props.label==='string','Kpi label');
   if(kind==='UseValue')valid(named(props.ref)&&typeof props.text==='string','UseValue props');
   if(kind==='a')valid(safeLink(props.href),'link');
   if(kind==='UseReport'){valid(typeof props.text==='string','report text');resource(props.href,true);}
   if(kind==='Image'){valid(typeof props.title==='string','image title');resource(props.src,false);}
   if(children!==undefined){valid(containers.has(kind),'leaf children');visit(children,depth+1);}
  }
 }
 visit(tree,0);valid(!pending.size,'orphan widget');
}
