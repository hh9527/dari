import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {analyze,check} from '../packages/dari-core/src/compiler.ts';
import {resolve} from './support.ts';
import {sqlite} from '../packages/dari/src/adapters/sqlite.ts';
const db=new DatabaseSync(':memory:');
const evaluate=(expression:string)=>{
 const p=check(`data result=${expression};answer tree! {Answer []};`);
 // Force the data node through a scalar consumer, keeping range internals private.
 const t=p.bindings.get('result')!.type;
 const suffix=t.kind==='range'?'.start':'';
 return resolve(check(`data result=${expression};answer tree! {Answer [UseValue(ref =result${suffix})]};`),sqlite(db)).answer.replaceAll('*','');
};
assert.equal(evaluate('calendar_period(LocalDate("2026-02-15"), CalendarUnit::Month)'),'2026-02-01');
assert.equal(evaluate('calendar_floor(LocalDate("2026-02-01"), CalendarUnit::Week)'),'2026-01-26');
assert.equal(evaluate('calendar_floor(LocalDate("2026-02-01"), CalendarUnit::Week, Weekday::Sunday)'),'2026-02-01');
assert.equal(evaluate('calendar_ceil(LocalDate("2026-02-01"), CalendarUnit::Week)'),'2026-02-02');
assert.equal(evaluate('calendar_ceil(LocalDate("2026-02-02"), CalendarUnit::Week)'),'2026-02-02');
assert.equal(evaluate('shift_date(LocalDate("2024-02-29"),CalendarUnit::Year,1,DateOverflow::Clamp)'),'2025-02-28');
assert.throws(()=>evaluate('shift_date(LocalDate("2024-02-29"),CalendarUnit::Year,1)'),/overflows target month/);
assert.throws(()=>evaluate('LocalDate("2026-02-29")'),/Invalid LocalDate/);
assert.throws(()=>evaluate('date_range(LocalDate("2026-02-02"),LocalDate("2026-02-01"))'),/start <= end/);
assert.equal(evaluate('is_empty(intersection(date_range(LocalDate("2026-02-01"),LocalDate("2026-02-02")),date_range(LocalDate("2026-03-01"),LocalDate("2026-03-02"))))'),'true');
assert.equal(evaluate('contains(date_range(LocalDate("2026-02-01"),LocalDate("2026-02-02")),LocalDate("2026-02-02"))'),'false');
for(const expression of [
 'to_epoch_millis(LocalDate("2025-01-02"))',
 'to_datetime_utc(LocalDate("2025-01-02"))',
 'to_datetime_tz(LocalDate("2025-01-02"), TimeZone("UTC"))',
]){
 const [diagnostic]=analyze(`data result=${expression};answer tree! {Answer []};`).diagnostics;
 assert.equal(diagnostic.code,'time-semantics');
 assert.equal(diagnostic.expression,expression);
 assert.match(diagnostic.message,/got LocalDate/);
 assert.match(diagnostic.reason!,/业务时区/);
 assert.match(diagnostic.suggestion!,/date_range.*at_zone.*EpochMillis/);
}
const [integerDiagnostic]=analyze('data result=to_datetime_utc(42);answer tree! {Answer []};').diagnostics;
assert.match(integerDiagnostic.suggestion!,/毫秒整数/);
const periods=check(`data february=calendar_period(LocalDate("2026-02-01"),CalendarUnit::Month);
data first=do {let week=calendar_period(february.start,CalendarUnit::Week);at_zone(intersection(week,february),TimeZone("Asia/Shanghai"))};
data second=do {let week=calendar_period(february.start,CalendarUnit::Week);at_zone(intersection(shift_dates(week,CalendarUnit::Week,1),february),TimeZone("Asia/Shanghai"))};
answer tree! {Answer [UseValue(ref =first.start),UseValue(ref =first.end),UseValue(ref =second.start),UseValue(ref =second.end)]};`);
assert.deepEqual(['first','second'].flatMap(key=>{const r=resolve(periods,sqlite(db)).values[key];return [r.start,r.end];}),[Date.parse('2026-02-01T00:00:00+08:00'),Date.parse('2026-02-02T00:00:00+08:00'),Date.parse('2026-02-02T00:00:00+08:00'),Date.parse('2026-02-09T00:00:00+08:00')]);
for(const [date,hours]of [['2026-03-08',23],['2026-11-01',25]] as const){
 const p=check(`data window=at_zone(calendar_period(LocalDate("${date}"),CalendarUnit::Day),TimeZone("America/New_York"));answer tree! {Answer [UseValue(ref =window.start),UseValue(ref =window.end)]};`);
 const window=resolve(p,sqlite(db)).values.window;assert.equal(window.end-window.start,hours*3600000);
}
assert.equal(evaluate('at_zone(calendar_period(LocalDate("2018-11-04"),CalendarUnit::Day),TimeZone("America/Sao_Paulo"))'),'2018-11-04 03:00:00 +00:00 \\[UTC\\]');
assert.throws(()=>evaluate('at_zone(calendar_period(LocalDate("2011-12-30"),CalendarUnit::Day),TimeZone("Pacific/Apia"))'),/does not exist/);
for(const expr of ['date_of(42,TimeZone("UTC"))','date_of(EpochMillis(0),"UTC")','calendar_period(LocalDate("2026-01-01"),"month")','at_zone({start:LocalDate("2026-01-01"),end:LocalDate("2026-01-02")},TimeZone("UTC"))'])assert.throws(()=>check(`data x=${expr};answer tree! {Answer []};`),/requires/);
// Existing text containment and table emptiness retain their separate typed contracts.
assert.equal(evaluate('contains("abc","b")'),'true');
assert.throws(()=>check('data t=table([{x:1}]);data r=query! {let a=from(t);a |> project({x:calendar_floor(LocalDate("2026-01-01"),CalendarUnit::Month)})};answer tree! {Answer []};'),/top-level data\/do/);
const example=check(readFileSync(new URL('../examples/calendar.dari',import.meta.url),'utf8'),undefined,{contextType:{kind:'schema',fields:{epochMillis:{kind:'scalar',name:'EpochMillis'},timeZone:{kind:'scalar',name:'String'}}}});
assert.match(resolve(example,sqlite(db),{}, {context:{epochMillis:Date.parse('2026-11-12T00:00:00Z'),timeZone:'Asia/Shanghai'}}).answer,/2026-02-01/);
const bounded=check(`data w=at_zone(calendar_period(LocalDate("2026-02-01"),CalendarUnit::Month),TimeZone("UTC"));
data t=table([{ts:EpochMillis(1769904000000)},{ts:EpochMillis(1772323200000)}]);
data rows=query! {let a=from(t);let selected=a |> filter(a.ts>=w.start && a.ts<w.end) |> project({ts:a.ts});selected |> order_by(asc(selected.ts)) |> top(5)};
answer tree! {Answer [Table(data =rows)]};`);
assert.equal(resolve(bounded,sqlite(db)).values.rows.length,1);
db.close();
console.log('Calendar periods, February weeks, leap dates, range algebra, timezone boundaries and diagnostics passed');
