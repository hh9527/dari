import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {localSummary} from '../packages/dari/src/integration.ts';
import {LanguageServer} from '../packages/dari/src/lsp/server.ts';
import {serveLsp} from '../packages/dari/src/lsp/transport.ts';
import {positionAt} from '../packages/dari/src/lsp/protocol.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';
import {analyze,parse,show,sourceMemberHints,type ModelCheckPort,type SourceHints} from '../packages/dari-core/src/index.ts';
// The fixture model has no Wasm compiler. Supply its analysis explicitly.
function fixtureIntegration(checker:ModelCheckPort){
 return {checker,analyzeProgram(source:string){
  const sourceHints:SourceHints=new Map();
  const repaired=source.replace(/\.(?=})/g,' ');
  for(const {value} of parse(repaired,[])){
   const alias=value?.k==='query'?value.start?.args?.at(-1):undefined;
   if(alias?.k==='bind')sourceHints.set(alias.nameAt,{stop:value.end,fields:sourceMemberHints(value,alias.nameAt,checker,show)});
  }
  const {program,diagnostics}=analyze(source,checker);
  return {summary:program&&localSummary(program),diagnostics,sourceHints};
 }};
}
const notifications:any[]=[];
const server=new LanguageServer({},(method,params)=>notifications.push({method,params}));
const uri='file:///workspace/sample.dari';
function open(text:string){server.handle('textDocument/didOpen',{textDocument:{uri,text,version:1,languageId:'dari'}});}
function ask(method:string,text:string,at:number):any{open(text);return server.handle('textDocument/'+method,{textDocument:{uri},position:positionAt(text,at)});}
assert.equal((server.handle('initialize',{}) as any).capabilities.positionEncoding,'utf-16');
open('data a=missing;data b=other;answer tree! {Answer []};');assert.equal(notifications.at(-1).params.diagnostics.length,2);
const text='data a=42;data b=a+1;answer tree! {Answer [UseValue(ref=b)]};';
assert.match(ask('hover',text,text.indexOf('a+1')).contents.value,/Int/);
assert.equal(ask('definition',text,text.indexOf('a+1')).range.start.character,5);
const selector='data rows=table([{name:"A",value:1}]);answer tree! {Answer [Table(data=rows,spec={columns:[$.]})]};';
assert(ask('completion',selector,selector.indexOf('$.')+2).items.some((i:any)=>i.label==='value'));
const emoji='data title="中文😀";data a=missing;answer tree! {Answer []};';open(emoji);assert.equal(notifications.at(-1).params.diagnostics[0].range.start.character,emoji.indexOf('missing'));
server.handle('textDocument/didChange',{textDocument:{uri,version:2},contentChanges:[{range:{start:{line:0,character:emoji.indexOf('missing')},end:{line:0,character:emoji.indexOf('missing')+7}},text:'1'}]});assert.equal(notifications.at(-1).params.diagnostics.length,0);
const remote='data rows=query! {from(demo::DeviceKpi as d) |> project({name:d.name}) |> order_by(asc($.name)) |> top(1)};answer tree! {Answer []};';open(remote);assert(notifications.at(-1).params.diagnostics.some((d:any)=>d.code==='model-unavailable'&&d.severity===2));
const {model}=createFixtureModel();const location={uri:'file:///model/catalog.txt',range:{start:{line:0,character:0},end:{line:0,character:4}}};const remoteServer=new LanguageServer({...fixtureIntegration(model),symbols:{'demo::DeviceKpi.name':location}});remoteServer.handle('textDocument/didOpen',{textDocument:{uri,text:remote,version:1}});assert.equal(model.implementationId,'dari-fixture-implementation-v2');
assert.deepEqual(remoteServer.handle('textDocument/definition',{textDocument:{uri},position:positionAt(remote,remote.indexOf('d.name')+2)}),location);
const remoteIncomplete=remote.replace('d.name','d.');remoteServer.handle('textDocument/didChange',{textDocument:{uri,version:2},contentChanges:[{text:remoteIncomplete}]});
assert((remoteServer.handle('textDocument/completion',{textDocument:{uri},position:positionAt(remoteIncomplete,remoteIncomplete.indexOf('d.')+2)}) as any).items.some((i:any)=>i.label==='cpu_usage'));
const input=new PassThrough(),output=new PassThrough();let data=Buffer.alloc(0);output.on('data',chunk=>data=Buffer.concat([data,chunk]));const running=serveLsp(input,output);
const frame=(v:any)=>{const body=JSON.stringify(v);return Buffer.from('Content-Length: '+Buffer.byteLength(body)+'\r\n\r\n'+body);};
const message=frame({jsonrpc:'2.0',id:1,method:'initialize',params:{}});input.write(message.subarray(0,8));input.write(message.subarray(8));input.end(Buffer.concat([frame({jsonrpc:'2.0',id:2,method:'shutdown'}),frame({jsonrpc:'2.0',method:'exit'})]));await running;
assert.match(data.toString(),/"id":1/);assert.match(data.toString(),/"id":2/);assert.match(data.toString(),/dari/);
console.log('LSP: shared diagnostics/types, local definitions, incomplete member completion, UTF-16 edits, offline proof status and framed transport passed');

// Declaration hovers use compiler-owned lexical binding types, before any use.
const block='data x=do {let n=1;let m=n+1;m};answer tree! {Answer [UseValue(ref=x)]};';
assert.match(ask('hover',block,block.indexOf('n=1')).contents.value,/data n: Int/);
remoteServer.handle('textDocument/didOpen',{textDocument:{uri,text:remote,version:3}});
for(const offset of [remote.indexOf('as d')+3,remote.indexOf('d.name')])assert((remoteServer.handle('textDocument/hover',{textDocument:{uri},position:positionAt(remote,offset)}) as any)?.contents.value);
assert.match((remoteServer.handle('textDocument/hover',{textDocument:{uri},position:positionAt(remote,remote.indexOf('as d')+3)}) as any).contents.value,/cpu_usage:/);

// Tree node and attribute names carry their component contract, not lexical names.
const tree='data rows=table([{name:"A",n:1}]);data value=42;report report=tree! {Report(title="Summary") [p [UseValue(ref=value,precision=1)],Table(data=rows)]};answer tree! {Answer [UseReport(ref=report)]};';
assert.match(ask('hover',tree,tree.indexOf('Report(title')).contents.value,/Report\(/);
assert.match(ask('hover',tree,tree.indexOf('Table(data')).contents.value,/`data`（必填）：`Table\(Schema\) \| Viewport\(Schema\) \| Pivot\(Index, Key, Value\)`/);
assert.match(ask('hover',tree,tree.indexOf('data=rows')).contents.value,/Table\.data: Table\(Schema\(\{name: String, n: Int\}\)\)/);
assert.match(ask('hover',tree,tree.indexOf('ref=value')).contents.value,/UseValue\.ref: Int/);
assert.match(ask('hover',tree,tree.indexOf('precision=')).contents.value,/可选.*小数位数/);
assert.match(ask('hover',tree,tree.indexOf('title=')).contents.value,/Report\.title: String/);
assert.match(ask('hover',tree,tree.indexOf('p [')).contents.value,/段落/);
assert.equal(ask('hover',tree,tree.indexOf('"Summary"')+2),null);
const brokenTree=tree.replace('data=rows','data=missing');
assert.match(ask('hover',brokenTree,brokenTree.indexOf('data=missing')).contents.value,/Table\.data: Table\(Schema\)/);
const chartHost:any={contractId:'lsp-test',components:['TestChart'],functions:{},reportStyle:'',checkFigure(){},renderFigure(){return {kind:'chart',content:''}}};
const chartServer=new LanguageServer({options:{host:chartHost}}),chart='data rows=table([{n:1}]);answer tree! {Answer [TestChart(data=rows,spec={value:$.n})]};';
chartServer.handle('textDocument/didOpen',{textDocument:{uri,text:chart,version:1}});
const chartHover=(offset:number)=>chartServer.handle('textDocument/hover',{textDocument:{uri},position:positionAt(chart,offset)}) as any;
assert.match(chartHover(chart.indexOf('TestChart(')).contents.value,/宿主.*TestChart/);
assert.match(chartHover(chart.indexOf('data=rows')).contents.value,/n: Int/);
assert.match(chartHover(chart.indexOf('spec=')).contents.value,/Schema/);

// Native types and host enums come from the checker catalogue, including members.
const timeHost:any={contractId:'time-hover',components:[],functions:{},reportStyle:'',types:{TimeUnit:{kind:'nominal',name:'TimeUnit',inner:{kind:'scalar',name:'String'},codec:{variants:['Day','Week']}}}};
const timeServer=new LanguageServer({options:{host:timeHost,contextType:{kind:'schema',fields:{epochMillis:{kind:'scalar',name:'Instant'},timeZone:{kind:'option',inner:{kind:'scalar',name:'String'}}}}}});
const time='data ctx=context! {now:Context::Now,tz:Context::ClientTz};data unit=TimeUnit::Day;data dates=calendar_period(LocalDate("2026-02-01"),CalendarUnit::Week);answer tree! {Answer []};';
timeServer.handle('textDocument/didOpen',{textDocument:{uri,text:time,version:1}});
const timeHover=(word:string,offset=0)=>timeServer.handle('textDocument/hover',{textDocument:{uri},position:positionAt(time,time.indexOf(word)+offset)}) as any;
assert.match(timeHover('TimeUnit::Day').contents.value,/TimeUnit::Day[\s\S]*type _ = TimeUnit/);
assert.match(timeHover('TimeUnit::Day',10).contents.value,/TimeUnit::Day[\s\S]*type _ = TimeUnit/);
assert.match(timeHover('Context::Now').contents.value,/Context::Now.*Instant/);
assert.match(timeHover('Context::ClientTz').contents.value,/TimeZone/);
assert.match(timeHover('CalendarUnit::Week').contents.value,/CalendarUnit::Week[\s\S]*type _ = CalendarUnit/);
assert.match(timeHover('LocalDate(').contents.value,/type LocalDate/);
const completions=(timeServer.handle('textDocument/completion',{textDocument:{uri},position:positionAt(time,time.indexOf('TimeUnit::Day'))}) as any).items;
for(const name of ['TimeUnit','TimeUnit::Day','Context','Context::Now','CalendarUnit::Week','DateStyle::Date','DateOverflow::Clamp'])assert(completions.some((item:any)=>item.label===name),name);
for(const [word,pattern]of [['TimeUnit',/type TimeUnit/],['Context',/Context::Now.*Instant/],['DateStyle',/type DateStyle/],['Weekday',/type Weekday/],['TimeUnit::Missing',null]] as const){
 const source='data value='+word+';answer tree! {Answer []};';timeServer.handle('textDocument/didOpen',{textDocument:{uri,text:source,version:2}});const hover=timeServer.handle('textDocument/hover',{textDocument:{uri},position:positionAt(source,source.indexOf(word))}) as any;
 if(pattern)assert.match(hover.contents.value,pattern);else assert.equal(hover,null);
}

const attributeMessages:any[]=[];
const attributeServer=new LanguageServer({options:{host:{contractId:'attribute-hover',components:['StackedBarChart'],functions:{},reportStyle:'',checkFigure(){throw Error('must not reach host');},renderFigure(){throw Error('unused');}}}},(_,p)=>attributeMessages.push(p));
const wrongAttribute='data sev_long=table([{n:1}]);answer tree! {Answer [\n StackedBarChart(data=sev_long, spec1={value:$.n})\n]};';
attributeServer.handle('textDocument/didOpen',{textDocument:{uri,text:wrongAttribute,version:1}});
const located=attributeMessages.at(-1).diagnostics;assert.equal(located.length,1);
assert.deepEqual(located[0].range.start,positionAt(wrongAttribute,wrongAttribute.indexOf('spec1')));
assert.deepEqual(located[0].range.end,positionAt(wrongAttribute,wrongAttribute.indexOf('spec1')+5));

const castType='demo::DeviceBase';
const unionSymbol=castType+'::ALL';
const concrete=model.datasets['demo::DeviceKpi'];
const second={...concrete,id:'second',symbol:'demo::SECOND'};
const unionModel={
 ...model,
 unionFields({datasets}:{datasets?:string[]}){
  const fields=new Map([['name',false]]);
  if(datasets?.[0]!==second.symbol)fields.set('vendor',!datasets);
  return {fields,groupKeys:[],attributes:[]};
 },
 datasets:{...model.datasets,[second.symbol]:second},
 castTargets:new Map([[castType,{sources:[concrete.symbol,second.symbol],
  dimensions:[{name:'name',type_name:'String'},{name:'vendor',type_name:'Option(String)'}],measures:[]}]]),
 abstractDatasetUnions:new Map([[unionSymbol,{id:unionSymbol,all:unionSymbol,rowType:castType,names:[],
  datasets:[concrete.id,second.id],
  members:[
   {dataset:concrete.id,fields:[['name','name'],['vendor','name']] as [string,string][]},
   {dataset:second.id,fields:[['name','name']] as [string,string][]}
  ]}]])
};
const unionServer=new LanguageServer(fixtureIntegration(unionModel));
function unionEditor(method:string,source:string,at:number):any{
 unionServer.handle('textDocument/didOpen',{textDocument:{uri,text:source,version:1}});
 return unionServer.handle('textDocument/'+method,{textDocument:{uri},position:positionAt(source,at)});
}
const editorItems=unionEditor('completion','',0).items.map((item:{label:string})=>item.label);
for(const label of ['pivot','include_empty','truncate_per','count','calendar_period',unionSymbol,castType])assert(editorItems.includes(label),label);
assert(!editorItems.includes('truncate'));
assert(!editorItems.includes('take'));
const unionSource=(members:string)=>'data rows=query! {from_union!('+castType+', '+(members||unionSymbol)+' as d) |> project({name:d.})};answer tree! {Answer []};';
for(const [members,expected] of [['','Option(String)'],['[demo::DeviceKpi]','String'],['[demo::SECOND]',undefined]]){
 const source=unionSource(members);
 const result=unionEditor('completion',source,source.indexOf('name:d.')+7);
 assert.equal(result.items.find((item:{label:string})=>item.label==='vendor')?.detail,expected);
 assert(result.items.some((item:{label:string})=>item.label==='name'));
}
const unionHover=unionSource('');
assert.match(unionEditor('hover',unionHover,unionHover.indexOf(unionSymbol)+4).contents.value,/from_union!/);

const unsupported=new LanguageServer({checker:model},(_,params)=>notifications.push({params}));
unsupported.handle('textDocument/didOpen',{textDocument:{uri,text,version:1}});
assert.equal(notifications.at(-1).params.diagnostics[0].code,'missing-program-analyzer');

// The LSP forwards the compiler's range, including a zero-width EOF diagnostic.
{
 const text = '// 甲🧭\r\ndata x = "中文🧭"';
 const eof = positionAt(text,text.length);
 const range = {start:eof,end:eof};
 const received:any[]=[];
 const compiler = new LanguageServer({analyzeProgram:()=>({diagnostics:[{
  at:text.length,end:text.length,range,stage:'syntax',message:'expected semicolon',
 }]})},(_,params)=>received.push(params));
 compiler.handle('textDocument/didOpen',{textDocument:{uri,text,version:1,languageId:'dari'}});
 assert.equal(received.at(-1).diagnostics[0].range,range);
}
