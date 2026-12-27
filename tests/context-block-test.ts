import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {check} from '../packages/dari-core/src/compiler.ts';
import {closeTestModel,compile,resolve} from './support.ts';
import {sharedTypes} from '../packages/dari-core/src/shared-types.ts';
const db=new DatabaseSync(':memory:');
const contextType={kind:'schema',fields:{epochMillis:sharedTypes.Instant,timeZone:{kind:'option',inner:{kind:'scalar',name:'String'}}}};
const source=`data ctx = context! { now: Context::Now, tz: Context::ClientTz };
data again = context! { instant: Context::Now };
data count = do {
 let offset = 2;
 let shifted = do { let n = offset + 3; n * 2 };
 shifted
};
data result = {first: ctx.now, second: again.instant, zone: ctx.tz, count: count};
answer tree! { Answer [UseValue(ref = result.first), UseValue(ref = result.second), UseValue(ref = result.zone), UseValue(ref = result.count)] };`;
const program=compile(source);
assert.equal(program.bindings.get('ctx')!.type.fields!.tz.name,'TimeZone');
assert.equal(program.bindings.get('result')!.type.fields!.count.name,'Int');
let captures=0;
const execution={get context(){captures++;return {epochMillis:captures*1000,timeZone:'Asia/Shanghai'};}};
assert.deepEqual((await resolve(program,{},execution)).values.result,{first:1000,second:1000,zone:'Asia/Shanghai',count:10});
assert.equal(captures,1);
assert.deepEqual((await resolve(program,{},execution)).values.result,{first:2000,second:2000,zone:'Asia/Shanghai',count:10});
assert.equal(captures,2);
const onlyNow=compile('data c=context! { t: Context::Now }; answer tree! {Answer [UseValue(ref =c.t)]};');
assert.equal((await resolve(onlyNow,{}, {context:{epochMillis:1,timeZone:null}})).values.c.t,1);
await assert.rejects(()=>resolve(program,{}, {context:{epochMillis:1,timeZone:null}}),/L1:.*Missing client time zone for Context::ClientTz/);
await assert.rejects(()=>resolve(program,{}, {context:{epochMillis:1,timeZone:'Mars/Olympus'}}),/L1:.*Invalid client time zone for Context::ClientTz/);
for(const [expression,expected] of [
 ['do { let c=context! { t:Context::Now }; c }',/pure calculations/],
 ['do { let q=query! {from(demo::x)}; q }',/pure calculations/],
 ['do { let x=1; let x=2; x }',/Duplicate local/],
 ['do { let x=y; let y=1; x }',/Unknown binding y/],
 ['context! { x: Context::Unknown }',/Context selection/],
 ['context! { x: Context::Now, x: Context::Now }',/Duplicate context/],
 ['{x: context! { t:Context::Now }}',/directly initialize/]
] as const)assert.throws(()=>check(`data result=${expression}; answer tree! {Answer []};`,undefined,{contextType}),expected);
assert.throws(()=>check('data x=do {let inner=1;inner};data y=inner;answer tree! {Answer []};'),/Unknown binding inner/);
db.close();
console.log('Context selection and pure do blocks passed');
await closeTestModel();
