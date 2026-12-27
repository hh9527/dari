import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {check,show} from '../packages/dari-core/src/compiler.ts';
import {closeTestModel,checkSummary,compile,resolve} from './support.ts';
const db=new DatabaseSync(':memory:');
let calls=0;
try{
 for(const expr of ['request.n |> unwrap_or(3 + 4)']){
  const program=compile(`data request:Schema({n:Option(Int)})=input();data prepared={n:${expr}};answer tree! {Answer [UseValue(ref=prepared.n)]};`);
  const execution=program.execution!;
  program.execution={...execution,invoke(id,ix){
   const pure=ix.pure as typeof import('../packages/dari-core/src/pure.ts').pure;
   return execution.invoke(id,{...ix,pure:{...pure,binary(...args:Parameters<typeof pure.binary>){calls++;return pure.binary(...args);}}});
  }};
  calls=0;assert.equal((await resolve(program,{request:{n:42}})).answer,'*42*');assert.equal(calls,0);
  assert.equal((await resolve(program,{request:{n:null}})).answer,'*7*');assert.equal(calls,1);
 }
 assert.throws(()=>check('data x=ratio(1,2) |> unwrap_or(0.0);answer tree! {Answer []};'),/Option\(T\) and T/);
 assert.throws(()=>check('data x=1 |> unwrap_or(2);answer tree! {Answer []};'),/Option\(T\) and T/);
 assert.throws(()=>check('data x=ratio(1,2) |> unwrap_or(Ratio(0.0),Ratio(1.0));answer tree! {Answer []};'),/requires one fallback/);
 assert.throws(()=>check('data x=unwrap_or(ratio(1,2),Ratio(0.0));answer tree! {Answer []};'),/Use value/);
 assert.throws(()=>check('data x=coalesce(ratio(1,2),Ratio(0.0));answer tree! {Answer []};'),/Unknown built-in/);
 for(const ref of ['42','1 + 2','ratio(1,2) |> unwrap_or(Ratio(0.0))'])assert.throws(()=>check(`answer tree! {Answer [UseValue(ref=${ref})]};`),/direct scalar reference/);
 assert.throws(()=>check('data x=42;answer tree! {Answer [Value(value=x)]};'),/Unknown component/);
 assert.throws(()=>check('data x={n:42};answer tree! {Answer [UseValue(ref=x)]};'),/logical scalar reference/);
 console.log('unwrap_or pipeline: lazy scalar fallback, nominal types, strict UseValue refs passed');
}finally{db.close();}

const logicSource = `
data request: Schema({a: Option(Bool), b: Bool}) = input();
data both = request.a && request.b;
data either = request.b || request.a;
data certain = True && False;
data negated = !request.a;
answer tree! { Answer [UseValue(ref = both), UseValue(ref = either), UseValue(ref = negated)] };
`;
const {declarations}=checkSummary(logicSource);
const logic = compile(logicSource);
assert.equal(show(declarations.get('both')!.type),'Option(Bool)');
assert.equal(show(declarations.get('certain')!.type),'Bool');
assert.equal(logic.bindings.has('certain'),false);
assert.equal(show(declarations.get('negated')!.type),'Option(Bool)');
const logicDb = new DatabaseSync(':memory:');
try {
 for (const a of [null, true, false]) {
  for (const b of [true, false]) {
   const result = await resolve(logic, {request:{a,b}});
   const both = b ? a : false;
   const either = b ? true : a;
   assert.equal(result.values.both,both);
   assert.equal(result.values.either,either);
   const negated = a === null ? null : !a;
   assert.equal(result.values.negated,negated);
  }
 }
} finally {logicDb.close();}
assert.throws(()=>check(logicSource.replace('UseValue(ref = negated)','if both ["matched"] else []')),/Predicate requires Bool; got Option\(Bool\)/);

const fallbackSource = `
data request: Schema({a: Option(String), b: Option(String)}) = input();
data selected: Option(String) = request.a |> or(request.b);
answer tree! { Answer [UseValue(ref = selected)] };
`;
const fallback = compile(fallbackSource);
for (const [a,b,selected] of [['left','right','left'],['','right',''],[null,'right','right'],[null,null,null]]) {
 assert.equal((await resolve(fallback,{request:{a,b}})).values.selected,selected);
}
assert.throws(()=>check(fallbackSource.replace('or(request.b)','or("default")')),/fallback requires Option\(String\)/);
assert.throws(()=>check(fallbackSource.replace('b: Option(String)','b: Option(Int)')),/fallback requires Option\(String\); got Option\(Int\)/);
await closeTestModel();
