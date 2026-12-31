import assert from 'node:assert/strict';
import {analyze,check} from '../packages/dari-core/src/compiler.ts';
import {ModelCheckFailure,type SurfaceCheck} from '../packages/dari-core/src/model.ts';
import {SourceOffsets,canonicalIntent} from '../packages/dari-core/src/source.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';
import {LanguageServer} from '../packages/dari/src/lsp/server.ts';
const {model}=createFixtureModel();
const source='// 中文😀\r\ndata rows=query! {\r\n from(demo::DeviceKpi as device)\r\n |> project({label:device.name,cpu:device.cpu_usage})\r\n |> order_by(desc($.cpu)) |> top(2)\r\n};answer tree! {Answer []};';
function capture(text:string){
 let recorded:{ast:Parameters<SurfaceCheck>[0],origins:Parameters<SurfaceCheck>[2],digest:string}|undefined;
 check(text,{...model,compileSurface(ast,environment,origins){
  const result=model.compileSurface!(ast,environment,origins);
  recorded={ast,origins,digest:result.shape.receipt.inputDigest};
  return result;
 }});
 assert.ok(recorded);
 return recorded;
}
const recorded=capture(source);
const offsets=new SourceOffsets(source),wire:any=recorded.ast;
for(const [name,expr]of [['label','device.name'],['cpu','device.cpu_usage']]){
 const index=wire.steps.findIndex((s:any)=>s.name==='project'),field=wire.steps[index].args[0].fields.findIndex((f:any)=>f.name===name),path=['input','ast','steps',index,'args',0,'fields',field,'value'];
 const origin=recorded.origins.find(o=>!o.key&&JSON.stringify(o.path)===JSON.stringify(path));
 assert(origin,'missing member origin');assert.deepEqual(offsets.toChars(origin.span),{start:source.indexOf(expr),end:source.indexOf(expr)+expr.length});
 const key=recorded.origins.find(o=>!o.key&&JSON.stringify(o.path)===JSON.stringify(['input','ast','steps',index,'args',0,'fields',field,'name']));
 assert.deepEqual(offsets.toChars(key!.span),{start:source.indexOf(name+':'),end:source.indexOf(name+':')+name.length});
}
const located=recorded.origins.find(o=>!o.key&&o.path.at(-1)==='value'&&o.path.includes('fields'))!;
const rule={source:'ontology/check',start:{line:9,offset:2},end:{line:9,offset:8}},input={source:'<input>',start:{line:0,offset:located.span.start},end:{line:0,offset:located.span.end}};
const failure={...model,compileSurface(){throw new ModelCheckFailure([{message:'not permitted',locs:[rule,input]},{message:'another error',locs:[input]}]);}};
const result=analyze(source,failure);assert.equal(result.diagnostics.length,2);
for(const d of result.diagnostics){assert.equal(d.at,source.indexOf('device.name'));assert.equal(d.end,d.at+'device.name'.length);assert.deepEqual(d.related?.[0],d.message==='not permitted'?rule:input);}
const notes:any[]=[];const server=new LanguageServer({checker:failure,analyzeProgram:text=>analyze(text,failure)},(method,params)=>notes.push({method,params}));
server.handle('textDocument/didOpen',{textDocument:{uri:'file:///source.dari',text:source,version:1}});
const ds=notes.at(-1).params.diagnostics;assert.equal(ds.length,2);assert.equal(ds[0].range.end.character-ds[0].range.start.character,'device.name'.length);assert.deepEqual(ds[0].data.modelLocations,[input]);
const bad={...model,compileSurface(){throw new ModelCheckFailure([{message:'invalid location',locs:[{source:'<input>',start:{offset:2},end:{offset:3}}]}]);}};
assert.equal(analyze(source,bad).diagnostics[0].at,source.indexOf('query!'));
assert.equal(offsets.toChars({start:2,end:3}),undefined);assert.equal(offsets.toChars({start:0,end:0}),undefined);
assert.deepEqual(new SourceOffsets('abc').toChars({start:0,end:1}),{start:0,end:1});
assert.equal(canonicalIntent({z:1,a:{z:2,a:'中\r\n😀'}}),'\u007b"a":{"a":"中\\r\\n😀","z":2},"z":1}');
const shifted=source.replace('// 中文😀','// different');
const shiftedEncoded=capture(shifted);
assert.equal(recorded.digest,shiftedEncoded!.digest);assert.notDeepEqual(recorded.origins,shiftedEncoded!.origins);
console.log('Model source spans: UTF-8/UTF-16, CRLF, postfix bindings, projection keys, structured multi-diagnostics, LSP ranges and position-independent receipts passed');
