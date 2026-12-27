import assert from 'node:assert/strict';
import {show} from '../packages/dari-core/src/compiler.ts';
import {closeTestModel,compile,resolve} from './support.ts';

const answer='answer tree! {Answer [UseValue(ref=selected)]};';
function source(nullableNested:boolean,nullableValue:boolean,path:string){
 const leaf=`Schema({value:${nullableValue?'Option(Int)':'Int'}})`;
 const nested=nullableNested?`Option(${leaf})`:leaf;
 return `type Payload=Schema({item:Option(Schema({nested:${nested}}))});
 data request:Payload=input();data selected=map_opt(request.item,${path});${answer}`;
}
const direct='$.nested.value',guarded='$.nested?.value';
try{
 assert.throws(()=>compile(source(true,false,direct)),/Cannot project value on Option/);
 const short=compile(source(true,false,guarded));
 assert.equal(show(short.bindings.get('selected')!.type),'Option(Int)');
 for(const [item,value]of [[{nested:{value:42}},42],[{nested:null},null],[null,null]])assert.equal((await resolve(short,{request:{item}})).values.selected,value);
 assert.throws(()=>compile(source(false,true,guarded)),/requires Option/);
 const nullableLeaf=compile(source(true,true,guarded));
 assert.equal(show(nullableLeaf.bindings.get('selected')!.type),'Option(Int)');
 assert.equal((await resolve(nullableLeaf,{request:{item:{nested:{value:null}}}})).values.selected,null);
 const p=compile(source(false,true,direct));
 assert.match((await resolve(p,{request:{item:{nested:{value:null}}}})).answer,/无数据/);
 assert.match((await resolve(p,{request:{item:{nested:{value:0}}}})).answer,/0/);
 assert.equal(show(p.bindings.get('selected')!.type),'Option(Int)');
 for(const [item,value]of [[{nested:{value:42}},42],[{nested:{value:null}},null],[null,null]])assert.equal((await resolve(p,{request:{item}})).values.selected,value);
 await assert.rejects(resolve(p,{request:{item:{nested:null}}}),/Expected Schema row/);
 assert.throws(()=>compile(source(false,true,'$.nested.missing')),/Unknown field missing/);
 assert.throws(()=>compile(source(false,true,'$.nested.value.extra')),/Cannot project extra/);
 // Bind the argument so an unresolved name cannot mask the macro diagnostic.
 const macro=source(false,true,'project!(value)');
 assert.throws(()=>compile(macro),/unknown-binding: value/);
 assert.throws(()=>compile('data value=1;'+macro),/Unknown macro/);
 const nestedInput=`type Key=Schema({id:Int}); type Nested=Schema({key:Key}); data params:Nested=input();`;
 const read=compile(`${nestedInput} data v=params.key.id; answer tree! {Answer [UseValue(ref=v)]};`);
 assert.equal(show(read.bindings.get('v')!.type),'Int');
 assert.equal((await resolve(read,{params:{key:{id:42}}})).values.v,42);
 assert.throws(()=>compile(`${nestedInput} type InvalidNestedTable=Table(Nested); answer tree! {Answer []};`),/invalid type constructor Table/);
 assert.throws(()=>compile(`${nestedInput} data rows=table([params]); answer tree! {Answer [Table(data=rows)]};`),/expected a record with scalar fields/);
 const query=(key:string)=>`${nestedInput} data rows=query! {from(ic::NETWORK_DEVICE as d)
  |> project({key:${key}}) |> order_by(asc($.key)) |> top(1)}; answer tree! {Answer [Table(data=rows)]};`;
 assert.throws(()=>compile(query('params.key')),/unknown alias params/);
 assert.throws(()=>compile(query('{id:d.id}')),/unsupported surface expression/);
 assert.throws(()=>compile(`data rows=query! {from(ic::NETWORK_DEVICE as d)
  |> project({id:d.id}) |> order_by(asc($.id)) |> top(1)};
  data selected=rows |> into_opt() |> map_opt($.missing);${answer}`),error=>{
  assert.ok(error instanceof Error);
  assert.match(error.message,/unknown result column missing/);
  assert.doesNotMatch(error.message,/输入 Schema/);
  return true;
 });
 const deep=`type Leaf=Schema({value:Option(Int)});
 type Branch=Schema({child:Option(Schema({leaf:Leaf}))});
 data request:Schema({item:Option(Schema({nested:Option(Branch)}))})=input();
 data selected=map_opt(request.item,$.nested?.child?.leaf.value);${answer}`;
 const multi=compile(deep);
 assert.equal(show(multi.bindings.get('selected')!.type),'Option(Int)');
 for(const [nested,expected] of [[null,null],[{child:null},null],[{child:{leaf:{value:null}}},null],[{child:{leaf:{value:0}}},0]]){
  assert.equal((await resolve(multi,{request:{item:{nested}}})).values.selected,expected);
 }
 assert.throws(()=>compile(deep.replace('child?.','child.')),/Cannot project leaf on Option/);
 assert.throws(()=>compile(deep.replace('leaf.value','leaf?.value')),/requires Option/);
 assert.throws(()=>compile(deep.replace('leaf.value','leaf.missing')),/Unknown field missing/);
 assert.throws(()=>compile(deep.replace('Option(Branch)','Option(Option(Branch))')),/invalid type constructor Option/);
 assert.throws(()=>compile(deep.replace('Option(Branch)','Table(Branch)')),/invalid type constructor Table/);
}finally{await closeTestModel();}
console.log('Selectors: IC checked and executed nested optional paths.');
