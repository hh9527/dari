import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {check,show} from '../packages/dari-core/src/compiler.ts';
import {resolve} from './support.ts';
import {sqlite} from '../packages/dari/src/adapters/sqlite.ts';
import {DiagnosticFailure} from '../packages/dari-core/src/diagnostics.ts';
const source=`data ports:Table(Schema({device:Option(String),port:String}))=source("ports");
data labeled=query! {
 let rows=from(ports);
 let output=rows |> project({
  label:concat(unwrap_or!(rows.device,"未登记设备")," / ",unwrap_or!(rows.port,"未命名端口")),
  device:unwrap_or!(rows.device,"未登记设备"),
  port:rows.port.unwrap_or!("未命名端口")
 });
 output |> order_by(asc(output.port)) |> top(10)
};answer tree! {Answer [Table(data=labeled)]};`;
try{check(source,undefined,{allowTestSources:true});assert.fail('Expected failure');}catch(e){
 assert(e instanceof DiagnosticFailure);
 assert.equal(e.diagnostics.length,2);
 for(const d of e.diagnostics){
  assert.equal(d.expression,'unwrap_or!(rows.port, "未命名端口")');
  assert.match(d.reason!,/rows.port: String/);
  assert.match(d.suggestion!,/仅将此调用替换为 rows.port/);
  assert(!d.expression.includes('device'));
 }
 assert.match(e.message,/表达式：unwrap_or!\(rows.port/);
 assert(!e.message.includes('@local/'));assert(!e.message.includes('r0.port'));
 assert.equal(source.slice(e.diagnostics[0].at,e.diagnostics[0].at+10),'unwrap_or!');
}
const fixed=source.replace('unwrap_or!(rows.port,"未命名端口")','rows.port').replace('rows.port.unwrap_or!("未命名端口")','rows.port');
const p=check(fixed,undefined,{allowTestSources:true});
assert.equal(show(p.bindings.get('labeled')!.type),'Table(Schema({label: String, device: String, port: String}))');
const db=new DatabaseSync(':memory:');
try{db.exec('CREATE TABLE ports(device TEXT,port TEXT);INSERT INTO ports VALUES(NULL,\'PON-1\')');assert.deepEqual(resolve(p,sqlite(db)).values.labeled,[{label:'未登记设备 / PON-1',device:'未登记设备',port:'PON-1'}]);}finally{db.close();}
console.log('Call diagnostics: precise prefix/postfix targets, independent findings and preserved optional defaults passed');

for(const [expression,type,direction] of [
 ['max(g.ts)','DateTimeUtc','desc'],
 ['min(g.ts)','DateTimeUtc','asc'],
 ['max(to_epoch_millis(g.ts))','EpochMillis','desc'],
] as const){
 const aggregateSource=`data rows=table([{id:1,ts:DateTimeUtc("2025-01-01T00:00:00Z")}]);
 data ranked=query! {
  let r=from(rows);
  let g=r |> group_by({id:r.id});
  let extrema=g |> project({id:g.id,ts:${expression}});
  let joined=r |> join(extrema,r.id==extrema.id);
  joined |> project({ts:r.ts})
 };
 answer tree! {Answer [Table(data=ranked)]};`;
 assert.throws(()=>check(aggregateSource),error=>{
  assert.ok(error instanceof DiagnosticFailure);
  const [diagnostic]=error.diagnostics;
  assert.equal(diagnostic.code,'aggregate-temporal');
  assert.equal(diagnostic.asset,'ranked / right input');
  assert.equal(diagnostic.expression,expression);
  assert.ok(diagnostic.message.includes(type));
  assert.match(diagnostic.reason!,/to_epoch_millis.*EpochMillis/);
  assert.ok(diagnostic.suggestion?.includes('order_by('+direction+'(rows.ts))'));
  assert.match(diagnostic.suggestion!,/top_per/);
  return true;
 });
}

const aggregateOnText='data rows=table([{label:"A"}]);data result=query! {let r=from(rows);r |> project({n:max(r.label)})};answer tree! {Answer []};';
assert.throws(()=>check(aggregateOnText),/Aggregate requires numeric column/);
