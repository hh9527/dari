import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {analyze,check,resolve} from '../packages/dari-core/src/index.ts';
import {createIntegration} from '../packages/dari-model/src/dari-integration.ts';
import type {SqliteExecutor} from '../packages/dari-model/src/sqlite-executor.ts';

const model=process.argv[2];
if(!model)throw Error('Usage: node tests/surface-host.ts <ontology_ic.wasm>');
const db=new DatabaseSync(':memory:');
const sqlite:SqliteExecutor={
 async read({sql,bindings},count){
  assert.equal(count,undefined);
  return {rows:db.prepare(sql).all(...bindings as SQLInputValue[])};
 },
 async close(){db.close();}
};
const lookup=`data target="中文📡";
data rows=query! {from(ic::NETWORK_DEVICE as d) |> filter(d.name == target)
 |> project({label:d.name}) |> order_by(asc($.label)) |> top(1)};
data row=rows |> into_opt();`;
const source=`${lookup}
data total=query! {from(ic::NETWORK_DEVICE as d) |> count()};
data groups=query! {from(ic::NETWORK_DEVICE as d) |> group_by({label:d.name})
 |> project({label:$.label,n:count()}) |> order_by(desc($.n)) |> top(3)};
answer tree! {Answer [Table(data=rows),UseValue(ref=total),Table(data=groups)]};`;

type Integration=Awaited<ReturnType<typeof createIntegration>>;
async function execute(host:Integration){
 const program=check(source,host.checker,host.options);
 assert.deepEqual(program.bindings.get('groups')!.type.evidence?.ordering,[{key:'n',direction:'desc'}]);
 const {values}=await resolve(program,{}, {model:host.executor,contextContractId:host.options.contextContractId});
 assert.deepEqual(values.rows.map((r:{label:string})=>r.label),['中文📡']);
 assert.equal(values.total,10);
 assert.deepEqual(values.groups.map((r:{label:string;n:number})=>[r.label,r.n]),[['C',4],['A',3],['B',2]]);
}

const live=await createIntegration({model,sqlite});
try{
 db.exec('CREATE TABLE EntNetworkElementView(id INTEGER PRIMARY KEY,name TEXT NOT NULL)');
 const insert=db.prepare('INSERT INTO EntNetworkElementView(name) VALUES (?)');
 for(const name of ['A','B','C','中文📡','B','C','A','C','A','C'])insert.run(name);
 live.bridge.startProofs();
 await execute(live);
 const proofs=JSON.parse(JSON.stringify(live.bridge.proofs()));
 assert.ok(!('templates' in proofs));
 const operations=proofs.resolutions.map(([key]:[string])=>{
  const [method,input]=JSON.parse(key);
  if(method==='validate_display'){assert.ok(input.evidence.receipt);return input.display.component;}
  assert.equal(method,'compile_query');
  assert.equal(input.version,1);
  return (input.display?input.display.component+':':'')+input.ast.steps.map((step:{name:string})=>step.name).join('/');
 });
 assert.deepEqual(operations.sort(),[
  'filter/project/order_by/top','filter/project/order_by/top/into_opt','count','group_by/project/order_by/top','Table','Table'
 ].sort());
 const replay=await createIntegration({proofs,sqlite});
 try{await execute(replay);}finally{await replay.close();}

 const swapped=structuredClone(proofs);
 const displays=swapped.resolutions.filter(([key]:[string])=>JSON.parse(key)[0]==='validate_display');
 displays[0][1]=displays[1][1];
 const invalid=await createIntegration({proofs:swapped,sqlite});
 try{
  assert.throws(()=>check(source,invalid.checker,invalid.options),/Inconsistent display proof receipt/);
 }finally{await invalid.close();}
 const altered=structuredClone(proofs);
 altered.resolutions[0][1].type.max_rows=42;
 const mismatched=await createIntegration({proofs:altered,sqlite});
 try{
  assert.throws(()=>check(source,mismatched.checker,mismatched.options),/Inconsistent query result type for max_rows/);
 }finally{await mismatched.close();}
 live.bridge.resetProofs();
 const simple=lookup+'\nanswer tree! {Answer [Table(data=rows)]};';
 const bad=simple.replace('d.name == target','z.name == target');
 const alias=analyze(bad,live.checker,live.options).diagnostics;
 assert.equal(alias.length,1,JSON.stringify(alias));
 assert.match(alias[0].message,/unknown alias z/i);
 assert.equal(alias[0].stage,'model');
 assert.equal(alias[0].at,bad.indexOf('z.name'));
 assert.equal(alias[0].end,bad.indexOf('z.name')+'z.name'.length);
 const wide=simple.replace('top(1)','top(3)');
 const bounds=analyze(wide,live.checker,live.options).diagnostics;
 assert.deepEqual(bounds.map(d=>d.code),['optional-row-bound']);
 assert.equal(bounds[0].at,wide.indexOf('into_opt'));
 console.log('Host compile_query: SQLite lookup, count, grouped top, JSON proof replay, alias spans and into_opt bounds passed');
}finally{
 await live.close();
 await sqlite.close();
}
