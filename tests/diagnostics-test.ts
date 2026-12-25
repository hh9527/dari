import assert from 'node:assert/strict';
import {check} from '../packages/dari-core/src/compiler.ts';
import {DiagnosticFailure,modelErrorText} from '../packages/dari-core/src/diagnostics.ts';
function failure(source:string){try{check(source);assert.fail('Expected diagnostics');}catch(error){assert(error instanceof DiagnosticFailure);return error;}}
const syntax=failure(`answer tree! { Answer [
 UseValue(value: concat("x)","y")),
 UseValue(value: 2),
 UseValue(value: 3)
]};`);
assert.equal(syntax.diagnostics.length,3);
assert.match(syntax.message,/CheckFailed\n-----------/);
assert.match(syntax.message,/L2:/);assert.match(syntax.message,/L3:/);assert.match(syntax.message,/L4:/);
assert.match(syntax.message,/修复建议：tree!/);
assert(!syntax.message.includes('Missing attribute'));
for(const [pipeline,replacement] of [['|> and(a.b == 2)','&&'],['|> not()','!(a)']]){
 const source=`data rows = query! { from(demo::Entity as a) |> filter((a.b == 1) ${pipeline}) }; answer tree! { Answer [] };`;
 const result=failure(source);
 const [diagnostic]=result.diagnostics;
 assert.equal(diagnostic.stage,'syntax');
 assert.equal(diagnostic.code,'boolean-pipeline');
 assert.equal(diagnostic.at,source.indexOf(pipeline));
 assert(diagnostic.suggestion?.includes(replacement));
 assert(result.message.includes(diagnostic.suggestion!));
}
for(const predicate of [
 'exists(d.ip_address_ipv4, in_subnet($, "10.137.0.0/16"))',
 'exists(d.site_name, starts_with($, "test"))',
 'exists(d.product_name, starts_with($, "AR65"))',
 'starts_with($, "test")',
]){
 const source=`data rows = query! { from(demo::Entity as d) |> filter(${predicate}) }; answer tree! { Answer [] };`;
 const result=failure(source);
 const [diagnostic]=result.diagnostics;
 assert.equal(diagnostic.stage,'syntax');
 assert.equal(diagnostic.code,'bare-current-value');
 assert.equal(source.slice(diagnostic.at,diagnostic.end),'$');
 assert.match(diagnostic.reason ?? '',/\$\.列名.*\$->role/);
 assert.match(diagnostic.suggestion ?? '',predicate.startsWith('exists')?/filter\(starts_with\(d\.name/:/\$\.name/);
 assert(result.message.includes(diagnostic.suggestion!));
}
const wrongOr=failure('data active = True |> or(False); answer tree! { Answer [] };');
assert.equal(wrongOr.diagnostics[0].code,'or-requires-option');
assert.equal(wrongOr.diagnostics[0].stage,'type');
assert.match(wrongOr.diagnostics[0].suggestion ?? '',/\|\|/);
assert.equal(failure('data n = 1 |> or(2); answer tree! { Answer [] };').diagnostics[0].suggestion,undefined);
check('data request: Schema({a: Option(Bool), b: Option(Bool)}) = input(); data active = request.a |> or(request.b); answer tree! { Answer [] };');
const semantic=failure(`data bad=missing;
data dependent=bad + 1;
data fields={a:firstMissing,b:secondMissing};
answer tree! { Answer [p [UseValue(ref = thirdMissing),UseValue(ref = fourthMissing)]]};`);
assert.equal(semantic.diagnostics.length,5);
assert(!semantic.message.includes('Unknown binding bad'));
assert(!semantic.message.includes('One data answer'));
const mixed=failure('data bad = ;\ndata valid = 42;\ndata other = notDefined;\nanswer tree! {Answer [UseValue(ref = valid)]};');
assert.equal(mixed.diagnostics.length,2);
assert(!mixed.message.includes('Unknown binding valid'));
const types=failure('type Bad=Schema({a:Missing,b:OtherMissing});data input:Bad=input();answer tree! { Answer []};');
assert.equal(types.diagnostics.length,2);
const capped=failure(Array.from({length:25},(_,i)=>'data x'+i+' = missing'+i+';').join('\n')+'\nanswer tree! {Answer []};');
assert.equal(capped.diagnostics.length,25);
assert.equal((capped.message.match(/^- L/gm)??[]).length,20);
assert.match(capped.message,/另有 5 条错误/);
assert.equal(modelErrorText(JSON.stringify([{message:'unsupported comparison',locs:[{x:1}]}])),'unsupported comparison');
check('answer tree! { Answer [p ["正常"]]};');
console.log('DARI-style diagnostics: sibling syntax recovery, independent errors, upstream suppression, text/suggestions and bounded receipts passed');

// Unknown attribute names are diagnosed before interpreting their values/specs.
let hostCalls=0;
const host:any={contractId:'attribute-locations',components:['StackedBarChart'],functions:{},reportStyle:'',checkFigure(){hostCalls++;throw Error('spec is incomplete');},renderFigure(){throw Error('unused');}};
const chartSource='data sev_long=table([{n:1}]);answer tree! {Answer [\nStackedBarChart(data = sev_long, spec1 = {missing_field: absent})\n]};';
const chart=(()=>{try{check(chartSource,undefined,{host});assert.fail('Expected unknown attribute');}catch(error){assert(error instanceof DiagnosticFailure);return error;}})();
assert.equal(chart.diagnostics.length,1);assert.equal(chart.diagnostics[0].at,chartSource.indexOf('spec1'));
assert.match(chart.message,/Unknown figure attribute spec1/);assert.equal(hostCalls,0);
const attributes='answer tree! {Answer [p(title1="A",lang1="zh"),UseValue(ref1=missing)]};';
const unknown=failure(attributes);assert.equal(unknown.diagnostics.length,3);
for(const name of ['title1','lang1','ref1'])assert.equal(unknown.diagnostics.find(d=>d.message.includes(name))!.at,attributes.indexOf(name));
assert(!unknown.message.includes('Missing attribute'));assert(!unknown.message.includes('Unknown binding missing'));
const invalidData='answer tree! {Answer [Table(data = 42)]};';assert.equal(failure(invalidData).diagnostics[0].at,invalidData.indexOf('42'));

const retired=`data rows=query_local! {from(input)};
data broken=missing;
answer tree! {Answer []};`;
const rejected=failure(retired);
assert.equal(rejected.diagnostics.length,2);
assert.equal(rejected.diagnostics[0].at,retired.indexOf('query_local!'));
assert.match(rejected.diagnostics[0].message,/Unknown macro query_local/);
assert.match(rejected.diagnostics[1].message,/Unknown binding missing/);

// String/number literal syntax diagnostics: never leak raw V8 JSON.parse SyntaxError.
{
 const multiline=`data ok = 1;\nanswer tree! { Answer [\n p ["第一行\n第二行"]\n]};`;
 const res=failure(multiline);
 assert.equal(res.diagnostics.length,1);
 assert.equal(res.diagnostics[0].code,'multiline-string');
 assert.equal(res.diagnostics[0].at,multiline.indexOf('第一行\n')+'第一行'.length);
 assert.match(res.message,/L3:/);
 assert.match(res.message,/String literal cannot span multiple lines/);
 assert.match(res.message,/修复建议：.*\\n/);

 const sibling=`data bad = "line1\nline2";\ndata also_bad = missing;\nanswer tree! { Answer []};`;
 const siblingRes=failure(sibling);
 assert.equal(siblingRes.diagnostics.length,2);
 assert.equal(siblingRes.diagnostics[0].code,'multiline-string');
 assert.match(siblingRes.diagnostics[1].message,/Unknown binding also_bad|Unknown binding missing/);

 const rawTab=`answer tree! { Answer [p ["a\tb"]]};`;
 const tabRes=failure(rawTab);
 assert.equal(tabRes.diagnostics[0].code,'invalid-string-control');
 assert.equal(tabRes.diagnostics[0].at,rawTab.indexOf('\t'));
 assert.match(tabRes.message,/Unescaped control character/);

 const badQuote=`answer tree! { Answer [p ["it\\'s"]]};`;
 const badQuoteRes=failure(badQuote);
 assert.equal(badQuoteRes.diagnostics[0].code,'invalid-string-escape');
 assert.equal(badQuoteRes.diagnostics[0].at,badQuote.indexOf("\\'"));
 assert.match(badQuoteRes.message,/Invalid escape sequence/);

 const badHex=`answer tree! { Answer [p ["\\x20"]]};`;
 const badHexRes=failure(badHex);
 assert.equal(badHexRes.diagnostics[0].code,'invalid-string-escape');
 assert.equal(badHexRes.diagnostics[0].at,badHex.indexOf('\\x20'));

 const unterminated=`answer tree! { Answer [p ["unclosed\n]};`;
 const unterminatedRes=failure(unterminated);
 assert.equal(unterminatedRes.diagnostics[0].code,'unterminated-string');
 assert.equal(unterminatedRes.diagnostics[0].at,unterminated.indexOf('"unclosed'));
 assert.match(unterminatedRes.message,/Unterminated string literal/);

 const backslashNl='answer tree! { Answer [p ["abc\\\ndef"]]};';
 const backslashNlRes=failure(backslashNl);
 assert.equal(backslashNlRes.diagnostics[0].code,'unterminated-string');

 // Leading-zero number literal like 01 must not throw JSON.parse SyntaxError.
 check('data n = 01; answer tree! { Answer [UseValue(ref = n)]};');
 // Valid JSON escapes continue to pass.
 check('answer tree! { Answer [p ["a\\nb\\tc\\\\d\\"\\u4e2d"]]};');
}
