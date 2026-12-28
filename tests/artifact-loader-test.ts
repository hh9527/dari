import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {loadArtifact,validateArtifact} from '../packages/dari-model/src/artifact-loader.ts';
import {scheduler} from '../packages/dari-core/src/scheduler.ts';
import {pure,TABLE_BOUNDARY_TIE} from '../packages/dari-core/src/pure.ts';

const identity={contract_id:'fixture',dialect:'Sqlite'};
const node=(extra={})=>({kind:'tree',at:0,reads:[],depends:[],...extra});
function artifact(expressions:Record<string,string>,nodes:any={answer:node()}):any {
 const js=Object.entries(expressions).map(([k,v])=>`[${JSON.stringify(k)}]:(ix)=>(${v})`).join(',');
 return {executable:`(function(){"use strict";return {${js}};})()`,
  manifest:{version:1,...identity,root:'answer',nodes,plans:{},views:{}}};
}
function single(expr:string,reads:string[]=[]){return artifact({answer:expr},{answer:node({reads})});}
const empty={values:{},state:{},inputs:{},context:{},local:{},pure:{}};
const run=(expr:string)=>loadArtifact(single(expr)).invoke('answer',empty);
function chain(length:number,shortcut=false){
 const expressions:Record<string,string>={},nodes:Record<string,unknown>={};
 for(let i=0;i<length;i++){
  const id=i===0?'answer':'d'+i,next='d'+(i+1);
  const depends=i===length-1?[]:shortcut&&i===0?['d2',next]:[next];
  nodes[id]=node({depends});
  expressions[id]=depends.length?`ix.values["${next}"]`:'[]';
 }
 return artifact(expressions,nodes);
}
const boundary=chain(256);
const arrow=single('[]');arrow.executable=arrow.executable.replace('=>','\n=>');
const hidden=single('[]');Object.defineProperty(hidden.manifest.nodes,'extra',{value:node()});
const repeated=single('[]');repeated.manifest.extra=Array(501).fill(Array(1000).fill(1));
const tooMany=single('['+'0,'.repeat(61000)+'0]');
for(const validate of [validateArtifact,loadArtifact]){
 assert.doesNotThrow(()=>validate(boundary,identity));
 for(const shortcut of [false,true])assert.throws(()=>validate(chain(257,shortcut)),/graph depth/);
 assert.throws(()=>validate(chain(4097)),/node budget/);
 assert.throws(()=>validate(hidden),/hidden manifest property/);
 assert.throws(()=>validate(repeated),/budget/);
 assert.throws(()=>validate(single('ix.pure.binary(1,2,3,4,5)')),/argument budget/);
 assert.throws(()=>validate(tooMany),/token or source budget/);
 assert.throws(()=>validate(arrow),/arrow newline/);
 assert.throws(()=>validate(single('[]'),{...identity,dialect:'Uql'}),/contract mismatch/);
}
function withoutExecution(test:()=>void){
 const original=Script.prototype.runInContext;
 Script.prototype.runInContext=()=>assert.fail('Static validation executed a script');
 try{test();}finally{Script.prototype.runInContext=original;}
}
withoutExecution(()=>validateArtifact(boundary));
const injection='\");globalThis.changed=true;//\n\\\u2028` ${process.exit()}';
assert.deepEqual(run(`[{name:"Answer",attrs:{["__proto__"]:${JSON.stringify(injection)}},children:[]}]`),
 [{name:'Answer',attrs:{['__proto__']:injection},children:[]}]);
assert.deepEqual(run('((v1)=>((v1?[true,null]:[])))(1)'),[true,null]);
for(const e of ['this','globalThis','process','Date.now()','Math.random()','import("node:fs")','eval("1")',
 'ix','ix.values','ix.inputs["undeclared"]','ix.values["x"]','ix.pure.constructor("return this")()',
 'ix.pure["call"]("x")','ix.pure.call.constructor','ix.pure.call("x",[],null).then',
 '(()=>{while(true){}})()','async ()=>1','{get x(){return 1}}','{__proto__:[]}',
 'v1','((v1)=>(v1))(v1)','`x`','[...process]','/x/','1/*x*/','1;process.exit()','1e999',
 '[]);globalThis.changed=true;([]'])assert.throws(()=>loadArtifact(single(e)));
for(const source of [';globalThis.changed=true','\n()','/*comment*/']){
 const a=single('[]');a.executable+=source;assert.throws(()=>loadArtifact(a));
}
assert.throws(()=>loadArtifact(single('[]'),{...identity,dialect:'Uql'}),/mismatch/);
assert.throws(()=>loadArtifact(single('[]'),{...identity,contract_id:'other'}),/mismatch/);
assert.throws(()=>loadArtifact(artifact({})),/missing entry/);
assert.throws(()=>loadArtifact(artifact({answer:'[]',other:'[]'})),/entry/);
for(const changes of [{version:2},{dialect:'other'},{contract_id:''},{root:'unknown'},
 {nodes:{answer:node({depends:['answer']})}}, {nodes:{answer:node({depends:['missing']})}},
 {nodes:{answer:node({kind:'query',plan:'missing'})}},{nodes:{answer:node({reads:['state.x']})}},
 {nodes:{answer:node({reads:['context.process']})}},{nodes:{answer:node(),dead:node()}},
 {views:{t:{state:{x:{kind:'int',min:1,max:2,initial:3}}}}}]){
 const a=single('[]');Object.assign(a.manifest,changes);assert.throws(()=>loadArtifact(a));
}
const a=single('ix.inputs["value"]',['inputs.value']);
const loaded=loadArtifact(a,identity);
a.manifest.nodes.answer.reads.length=0;a.executable='invalid';
assert.ok(Object.isFrozen(loaded.manifest.nodes.answer.reads));
const pass=(value:unknown)=>loaded.invoke('answer',{...empty,inputs:{value}});
const sym=Symbol('tableCounts'),rows=[{a:1}];Object.defineProperty(rows,sym,{value:{total_count:27}});
const copied:any=pass(rows);assert.equal(copied[sym].total_count,27);assert.notEqual(copied,rows);
assert.equal(Object.isFrozen(rows[0]),false);
for(let i=0;i<50;i++)assert.equal(pass(i),i);
let touched=false;
const accessor={get x(){touched=true;return 1;}};
for(const x of [accessor,new Proxy({},{ownKeys(){touched=true;return [];}}),()=>0,NaN,new Date(),Promise.resolve(1)])assert.throws(()=>pass(x));
assert.equal(touched,false);
assert.throws(()=>loaded.invoke('constructor',empty));
assert.throws(()=>loaded.invoke('answer',empty));
assert.throws(()=>loadArtifact(single('['.repeat(150)+'0'+']'.repeat(150))),/depth/);
assert.throws(()=>loadArtifact(single(' '.repeat(2**20))),/budget/);
assert.throws(()=>pass('a'.repeat(9<<20)),/budget/);
assert.throws(()=>pass(Array(250001)),/budget/);
// Repeated pure reads share the snapshot, never the caller's frozen object.
const table=Object.freeze(Array.from({length:10000},(_,i)=>({id:i,n:i+1})));
const readTable='ix.pure.field(ix.inputs["rows"],"count")';
const many=loadArtifact(single(`[${Array(12).fill(readTable).join(',')}]`,['inputs.rows']));
let first:unknown;
const counts=many.invoke('answer',{...empty,inputs:{rows:table},pure:{field(xs:typeof table){
 assert.notEqual(xs,table);assert.notEqual(xs[0],table[0]);
 assert.ok(Object.isFrozen(xs)&&Object.isFrozen(xs[0]));
 first??=xs;assert.equal(xs,first);
 return xs.length;
}}});
assert.deepEqual(counts,Array(12).fill(table.length));
const prior=first;
many.invoke('answer',{...empty,inputs:{rows:prior},pure:{field(xs:unknown){
 assert.notEqual(xs,prior);return 0;
}}});
// Even a frozen return value from the host must pass the data boundary.
const external=loadArtifact(single('ix.pure.call("external",[],null)'));
assert.throws(()=>external.invoke('answer',{...empty,pure:{call:()=>Object.freeze(accessor)}}),/accessor/);
assert.throws(()=>pass(Object.freeze(accessor)),/accessor/);
assert.equal(touched,false);
const repeatedOutput=loadArtifact(single(`[${Array(9).fill('ix.inputs["rows"]').join(',')}]`,['inputs.rows']));
assert.throws(()=>repeatedOutput.invoke('answer',{...empty,inputs:{rows:table}}),/budget/);
const repeatedText=loadArtifact(single('[ix.inputs["row"],ix.inputs["row"]]',['inputs.row']));
assert.throws(()=>repeatedText.invoke('answer',{...empty,inputs:{row:{s:'x'.repeat(3<<20)}}}),/budget/);
const deepInput=Array.from({length:95}).reduce<unknown>(x=>[x],0);
const wrap=loadArtifact(single('[[ix.inputs["x"]]]',['inputs.x']));
assert.throws(()=>wrap.invoke('answer',{...empty,inputs:{x:deepInput}}),/budget/);
const nested=loadArtifact(single('ix.pure.present([ix.inputs["x"]])',['inputs.x']));
let called=false;
assert.throws(()=>nested.invoke('answer',{...empty,inputs:{x:deepInput},pure:{present(){called=true;return true;}}}),/budget/);
assert.equal(called,false);
const spread=loadArtifact(artifact({answer:'[...ix.values["xs"],...ix.values["xs"]]',xs:'[]'},
 {answer:node({depends:['xs']}),xs:node()}));
assert.throws(()=>spread.invoke('answer',{...empty,values:{xs:Array(26000).fill(1)}}),/budget/);
const call=loadArtifact(single('ix.pure.call("test",[],null)'));
for(const fn of [async()=>1,()=>Promise.resolve(1),()=>process])assert.throws(()=>call.invoke('answer',{...empty,pure:{call:fn}}));
assert.throws(()=>call.invoke('answer',{...empty,pure:{call(){while(true){}}}}),/timed out/);
assert.equal(call.invoke('answer',{...empty,pure:{call:()=>7}}),7);

const branch=artifact({answer:'[...ix.values["choice"]]',guard:'ix.inputs["row"]',yes:'[ix.local["bound"]]',no:'[]'}, {
 answer:node({depends:['choice']}),guard:node({kind:'value',reads:['inputs.row']}),
 choice:node({kind:'match',input:'guard',some:{bind:'bound',root:'yes'},none:{root:'no'}}),
 yes:node({reads:['local.bound']}),no:node()
});
const exec=loadArtifact(branch);
assert.deepEqual([...exec.freeSlots.get('yes')!],['bound']);
assert.equal(exec.freeSlots.get('answer')!.size,0);
const variant=loadArtifact(single('ix.pure.variant("DateStyle","Time")'));
assert.deepEqual(variant.invoke('answer',{...empty,pure:{variant:(owner:string,tag:string)=>({owner,tag})}}),{owner:'DateStyle',tag:'Time'});
const newline=single('[]');newline.executable=newline.executable.replace('return ','return\n');
assert.throws(()=>loadArtifact(newline),/newline/);
assert.throws(()=>pass([,1]),/sparse/);
const tiedRows=Object.defineProperty([{ts:null}],TABLE_BOUNDARY_TIE,{value:{tied:true}});
const wrapped=pure.call('into_opt',[tiedRows]);
assert.equal(pure.field(pass(wrapped),'has_boundary_tie'),true);
for(const [row,expected] of [
 [null,[]],[pure.call('into_opt',[[]]),[]],[wrapped,[{ts:null}]],
 ...['Some','None'].flatMap(tag=>[[{tag},[{tag}]],[{tag,value:7},[{tag,value:7}]]])
]){
 const result=await scheduler(exec,{read:()=>row,pure:{},async query(){assert.fail();},publish:(_,v)=>v,failure:(_,e)=>{throw e;}}).root();
 assert.deepEqual(result,expected);
}
branch.manifest.nodes.choice.none.root='yes';delete branch.manifest.nodes.no;
assert.throws(()=>loadArtifact(branch),/unbound local/);
const page=artifact({answer:'ix.values["page"]',page:'{plan:"rows",bindings:[]}'},{
 answer:node({depends:['page']}),page:node({kind:'query',plan:'rows',view:'answer#0',reads:['state.offset','state.windowSize']})
});
page.manifest.plans.rows={plan:{},parameters:[],constants:[],dependencies:[]};
page.manifest.views['answer#0']={state:{offset:{kind:'int',min:0,initial:0},windowSize:{kind:'int',min:1,initial:10,max:100}}};
const paged=loadArtifact(page);
const overview=structuredClone(page);delete overview.manifest.views["answer#0"].state.windowSize.max;
assert.deepEqual(loadArtifact(overview).invoke("page",{...empty,state:{offset:20,windowSize:240}}),{plan:"rows",bindings:[]});
const request=(offset:number,windowSize:number)=>paged.invoke('page',{...empty,state:{offset,windowSize}});
assert.deepEqual(request(0,100),{plan:'rows',bindings:[]});
for(const args of [[-1,10],[0,0],[0,101],[1.5,10],[Number.MAX_SAFE_INTEGER,1]])assert.throws(()=>request(args[0],args[1]),/state value/);
for(const alter of [(m:any)=>delete m.views['answer#0'],(m:any)=>m.nodes.page.reads.pop(),
 (m:any)=>m.views['answer#0'].state.windowSize.initial=101,(m:any)=>m.views.extra=m.views['answer#0'],
 (m:any)=>m.nodes.page.reads.push('state.unknown')]){
 const invalid=structuredClone(page);alter(invalid.manifest);assert.throws(()=>loadArtifact(invalid));
}
console.log('artifact loader security OK');

// Pass the actual compiler Wasm for an emitter/loader ABI regression.
if(process.argv[2]){
 const {readFileSync}=await import('node:fs');
 const {TeloraWasmGc}=await import('../packages/dari-model/src/telora-wasm-gc.mjs');
 const compiler=new TeloraWasmGc(readFileSync(process.argv[2]),readFileSync(new URL('../packages/dari-model/dist/telora-host.wasm',import.meta.url)));
 const source=readFileSync(new URL('../../../tests/dari-cases/D1-025/ok-consumed-time-row.dari',import.meta.url),'utf8');
 const response:any=compiler.request('ontology/model',{method:'dari.compile',input:{source,dialect:'Sqlite'}});
 const generated=response.ok?.artifact;
 assert.ok(generated,JSON.stringify(response.ok?.issues??response.diagnostics));
 assert.match(generated.executable,/ix\.pure\.variant\(/);
 const {queries,variants}=response.ok.batch;
 for(const [id,ref] of Object.entries<any>(generated.manifest.plans)){
  const {plan,parameters,constants,dependencies}=[...queries,...variants].find(q=>q.name===ref.batch).result;
  generated.manifest.plans[id]={plan,parameters,constants,dependencies};
 }
 const real=loadArtifact(generated);
 const {pure}=await import('../packages/dari-core/src/pure.ts');
 const tree:any=await scheduler(real,{pure,read:()=>({show:false}),async query(){assert.fail('inactive query');},publish:(_,v)=>v,failure:(_,e)=>{throw e;}}).root();
 assert.equal(tree[0].name,'Answer');assert.deepEqual(tree[0].children[0].children,['已隐藏']);
 let requests=0;
 const visible:any=await scheduler(real,{pure,read:()=>({show:true}),async query(_,plan,bindings){
  requests++;assert.ok(Object.hasOwn(real.manifest.plans,plan));assert.deepEqual(bindings,[]);
  return [{v:123,cpu:null}];
 },publish:(_,v)=>v,failure:(_,e)=>{throw e;}}).root();
 assert.equal(requests,1);
 assert.equal(visible[0].children.at(-1).attrs.format.date_style,"Time");
 const {createIntegration}=await import('../packages/dari-model/src/dari-integration.ts');
 const host=await createIntegration({model:process.argv[2],checkOnly:true,dialect:'Sqlite'});
 try{
  const declarations=(count:number)=>Array.from({length:count},(_,i)=>`data x${i}=${i?'x'+(i-1):'1'};`).join('\n')+
   `\nanswer tree! {Answer [UseValue(ref=x${count-1})]};`;
  const deep=declarations(258),valid=declarations(8);
  withoutExecution(()=>{
   for(const check of [host.compileWithSummary,host.checkSummary,host.compile]){
    assert.doesNotThrow(()=>check(valid));
    assert.throws(()=>check(deep),/graph depth/);
   }
  });
  assert.throws(()=>host.checkProgram(deep),/graph depth/);
  const {artifact:sealed}=host.compileWithSummary(valid);
  assert.doesNotThrow(()=>loadArtifact(sealed));
 }finally{await host.close();}
 console.log('real emitter ABI OK');
}
