import assert from 'node:assert/strict';
import {check,show} from '../packages/dari-core/src/compiler.ts';
import {closeTestModel,compile,resolve} from './support.ts';
import {DiagnosticFailure} from '../packages/dari-core/src/diagnostics.ts';
const source=`data rows:Schema({device:Option(String),port:String})=input();
data labeled={
 label:concat(rows.device |> unwrap_or("未登记设备")," / ",rows.port |> unwrap_or("未命名端口")),
 port:rows.port |> unwrap_or("未命名端口")
};answer tree! {Answer [UseValue(ref=labeled.label)]};`;
assert.throws(()=>check(source),error=>{
 assert(error instanceof DiagnosticFailure);
 assert.equal(error.diagnostics.length,2);
 for(const diagnostic of error.diagnostics){
  assert.equal(diagnostic.expression,'rows.port |> unwrap_or("未命名端口")');
  assert.match(diagnostic.reason!,/rows.port: String/);
  assert.match(diagnostic.suggestion!,/仅将此调用替换为 rows.port/);
  assert.equal(source.slice(diagnostic.at,diagnostic.at+9),'unwrap_or');
 }
 return true;
});
const fixed=compile(source.replaceAll('rows.port |> unwrap_or("未命名端口")','rows.port'));
assert.equal(show(fixed.bindings.get('labeled')!.type),'Schema({label: String, port: String})');
assert.equal((await resolve(fixed,{rows:{device:null,port:'PON-1'}})).values.labeled.label,'未登记设备 / PON-1');
await closeTestModel();
