import {DatabaseSync} from 'node:sqlite';
import {parseQuery} from '../../lab-ontology/query/src/parser.ts';
import assert from 'node:assert/strict';
import {check,DiagnosticFailure} from '@local/dari-core';
import {openModel} from '../packages/dari-model/src/telora-model.ts';

const bridge=await openModel(process.argv[2],'Sqlite');
const source=(expr:string,tail:string)=>`# 分区平均
data rows=query! {from(ic::NETWORK_DEVICE_KPI as k) |> project({device:k.res_id, value:k.cpu_usage})};
data means=query! {rows |> project({device:$.device, value:$.value, mean:${expr}})};
data result=query! {means |> ${tail}}; answer tree! {Answer []};`;
try {
 for(const tail of ['count()', 'order_by(desc($.mean)) |> fit_to_view()']){
  const expr='avg($.value)';
  assert.throws(()=>check(source(expr,tail),bridge.model),(e:unknown)=>{
   assert(e instanceof DiagnosticFailure);
   const [d]=e.diagnostics;
   assert.equal(d.asset,'means');
   assert.equal(d.code,'partition-avg-arguments');
   assert.equal(d.expression,expr);
   return true;
  });
  check(source('avg($.value, $.device)',tail),bridge.model);
 }
 const plan=bridge.compileQueryAst(parseQuery(`query! {from(ic::NETWORK_DEVICE_KPI as k)
  |> project({device:k.res_id, value:k.cpu_usage})
  |> project({device:$.device,value:$.value,mean:avg($.value,$.device)})
  |> order_by(asc($.device)) |> top(10)}`,0).node);
 const {sql}=bridge.bind(plan.plan,[]);
 const [,value,mean]=plan.type.columns;
 assert.equal(mean.logical,value.logical);
 assert.equal(mean.nullable,true);
 assert.deepEqual(mean.measure,value.measure);
 const db=new DatabaseSync(':memory:');
 try {
  db.exec(`CREATE TABLE NetworkDeviceKPI(resId TEXT, cpuUsage REAL);
    INSERT INTO NetworkDeviceKPI VALUES ('a',10),('b',90),('a',30),('a',NULL),('c',NULL)`);
  assert.deepEqual(db.prepare(sql).all().map(r=>[r.device,r.mean]),[
   ['a',20],['a',20],['a',20],['b',90],['c',null]
  ]);
 }finally{db.close();}
 for(const [expr,pattern] of [['avg($.device, $.device)',/Mean/],['avg($.value, $.device) + $.value',/avg/]] as const){
  assert.throws(()=>check(source(expr,'count()'),bridge.model),(e:unknown)=>{
   assert(e instanceof DiagnosticFailure);
   const [d]=e.diagnostics;
   assert.match(d.message,pattern);
   assert.equal(d.asset,'means');
   assert.equal(d.expression,expr.split(' + ')[0]);
   return true;
  });
 }
}finally{bridge.close();}
