import assert from 'node:assert/strict';
import {compileQuery,builtinTypes} from '../../lab-ontology/query/src/compiler.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';
import {check} from '@local/dari-core';

const {model,stats}=createFixtureModel();
const prefix='data target = "设备";\r\ndata result = ';
const query=`query! {from(demo::DeviceKpi as d)
 |> filter(d.name == target) |> project({label:d.name}) |> order_by(asc($.label)) |> top(3)}`;
const source=prefix+query+'; answer tree! {Answer []};';
const result=compileQuery(source,prefix.length,model,new Map([['target',{type:builtinTypes.String}]]));
assert.equal(stats.checks,1);
assert.equal(result.end,prefix.length+query.length);
assert.equal(result.binding.type.kind,'table');
assert.equal(result.binding.result?.maxRows,3);
assert.equal(result.binding.parameters?.length,1);
assert.ok(result.binding.modelPlan);
assert.equal(result.binding.ast.steps,undefined);
assert.equal(result.binding.sortHeader?.key,'label');
const host=check(source,model).bindings.get('result')!;
assert.deepEqual(host.modelPlan,result.binding.modelPlan);
assert.deepEqual(host.type,result.binding.type);
assert.deepEqual(host.parameters,result.binding.parameters);
assert.throws(()=>compileQuery(source,prefix.length,model),/target/);
assert.throws(()=>compileQuery('query! {from(fake as x) |> project({label:x.name}) |> top(1)}',0,model,
 new Map([['fake',{type:host.type}]])),/from cannot use fake/);
assert.equal(stats.checks,2);
console.log('Ontology compiles a query from source and typed parameters independently of the host');
