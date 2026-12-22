import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {analyze,check} from '../packages/dari-core/src/compiler.ts';
import {resolve} from './support.ts';
const scalarValue=async(expr:string)=>(await resolve(check(`data x=${expr};answer tree! {Answer [UseValue(ref=x)]};`))).values.x;
const instants=['instant_from_epoch_millis(0)','Instant("1970-01-01T00:00:00Z")','Instant("1970-01-01T01:00:00+01:00")'];
for(const left of instants){
 for(const right of instants){
  assert.equal(await scalarValue(`${left} == ${right}`),true);
  assert.equal(await scalarValue(`${left} - ${right}`),0);
 }
 assert.equal(await scalarValue(`time_bucket(${left},BucketUnit::Hour)`),0);
}
for(const [zone,input,expected] of [
 ['Asia/Kathmandu','2026-01-01T00:40:00Z','2026-01-01T00:15:00.000Z'],
 ['America/New_York','2026-11-01T05:30:00Z','2026-11-01T05:00:00.000Z'],
 ['America/New_York','2026-11-01T06:30:00Z','2026-11-01T06:00:00.000Z'],
])assert.equal(await scalarValue(`time_bucket(Instant("${input}"),BucketUnit::Hour,TimeZone("${zone}"))`),Date.parse(expected));
const db=new DatabaseSync(':memory:');
const evaluate=async(expression:string)=>{
 const p=check(`data result=${expression};answer tree! {Answer []};`);
 // Force the data node through a scalar consumer, keeping range internals private.
 const t=p.bindings.get('result')!.type;
 const suffix=t.kind==='range'?'.start':'';
 return (await resolve(check(`data result=${expression};answer tree! {Answer [UseValue(ref =result${suffix})]};`))).answer.replaceAll('*','');
};
assert.equal(await evaluate('calendar_period(LocalDate("2026-02-15"), CalendarUnit::Month)'),'2026-02-01');
assert.equal(await evaluate('calendar_floor(LocalDate("2026-02-01"), CalendarUnit::Week)'),'2026-01-26');
assert.equal(await evaluate('calendar_floor(LocalDate("2026-02-01"), CalendarUnit::Week, Weekday::Sunday)'),'2026-02-01');
assert.equal(await evaluate('calendar_ceil(LocalDate("2026-02-01"), CalendarUnit::Week)'),'2026-02-02');
assert.equal(await evaluate('calendar_ceil(LocalDate("2026-02-02"), CalendarUnit::Week)'),'2026-02-02');
assert.equal(await evaluate('shift_date(LocalDate("2024-02-29"),CalendarUnit::Year,1,DateOverflow::Clamp)'),'2025-02-28');
await assert.rejects(()=>evaluate('shift_date(LocalDate("2024-02-29"),CalendarUnit::Year,1)'),/overflows target month/);
await assert.rejects(()=>evaluate('LocalDate("2026-02-29")'),/Invalid LocalDate/);
await assert.rejects(()=>evaluate('date_range(LocalDate("2026-02-02"),LocalDate("2026-02-01"))'),/start <= end/);
assert.equal(await evaluate('is_empty(intersection(date_range(LocalDate("2026-02-01"),LocalDate("2026-02-02")),date_range(LocalDate("2026-03-01"),LocalDate("2026-03-02"))))'),'true');
assert.equal(await evaluate('contains(date_range(LocalDate("2026-02-01"),LocalDate("2026-02-02")),LocalDate("2026-02-02"))'),'false');
assert.equal(await evaluate('in_range(LocalDate("2026-02-01"),date_range(LocalDate("2026-02-01"),LocalDate("2026-02-02")))'),'true');
assert.equal(await evaluate('in_range(LocalDate("2026-02-02"),date_range(LocalDate("2026-02-01"),LocalDate("2026-02-02")))'),'false');
assert.equal(await scalarValue('in_range(Instant("2026-02-01T12:00:00Z"), rolling_range(Instant("2026-02-02T00:00:00Z"), days(1)))'),true);
assert.equal(await scalarValue('in_range(Instant("2026-02-02T00:00:00Z"), day_range(LocalDate("2026-02-01"), TimeZone("UTC")))'),false);
assert.throws(()=>check('data x=Instant(42);answer tree! {Answer []};'),/instant_from_epoch_millis/);
assert.throws(()=>check('data x=Instant("2026-01-01T00:00:00Z") - 60000;answer tree! {Answer []};'),/Instant arithmetic requires Duration/);
for(const expr of ['to_epoch_millis(LocalDate("2025-01-02"))','to_datetime_utc(LocalDate("2025-01-02"))','to_datetime_tz(LocalDate("2025-01-02"), TimeZone("UTC"))']){
 const [diagnostic]=analyze(`data result=${expr};answer tree! {Answer []};`).diagnostics;
 assert.equal(diagnostic.code,'time-semantics');
 assert.match(diagnostic.reason!,/业务时区/);
 assert.match(diagnostic.suggestion!,/day_range/);
}
const periods=check(`data february=calendar_period(LocalDate("2026-02-01"),CalendarUnit::Month);
data first=do {let week=calendar_period(february.start,CalendarUnit::Week);at_zone(intersection(week,february),TimeZone("Asia/Shanghai"))};
data second=do {let week=calendar_period(february.start,CalendarUnit::Week);at_zone(intersection(shift_dates(week,CalendarUnit::Week,1),february),TimeZone("Asia/Shanghai"))};
answer tree! {Answer [UseValue(ref =first.start),UseValue(ref =first.end),UseValue(ref =second.start),UseValue(ref =second.end)]};`);
const resolvedPeriods=(await resolve(periods)).values;
assert.deepEqual(['first','second'].flatMap(key=>{const r=resolvedPeriods[key];return [r.start,r.end];}),[Date.parse('2026-02-01T00:00:00+08:00'),Date.parse('2026-02-02T00:00:00+08:00'),Date.parse('2026-02-02T00:00:00+08:00'),Date.parse('2026-02-09T00:00:00+08:00')]);
for(const [date,hours]of [['2026-03-08',23],['2026-11-01',25]] as const){
 const p=check(`data window=day_range(LocalDate("${date}"),TimeZone("America/New_York"));answer tree! {Answer [UseValue(ref =window.start),UseValue(ref =window.end)]};`);
 const window=(await resolve(p)).values.window;assert.equal(window.end-window.start,hours*3600000);
}
assert.equal(await evaluate('day_range(LocalDate("2018-11-04"),TimeZone("America/Sao_Paulo"))'),'2018-11-04 03:00:00 +00:00 \\[UTC\\]');
await assert.rejects(()=>evaluate('day_range(LocalDate("2011-12-30"),TimeZone("Pacific/Apia"))'),/does not exist/);
for(const expr of ['date_of(42,TimeZone("UTC"))','date_of(Instant("1970-01-01T00:00:00Z"),"UTC")','calendar_period(LocalDate("2026-01-01"),"month")','at_zone({start:LocalDate("2026-01-01"),end:LocalDate("2026-01-02")},TimeZone("UTC"))'])assert.throws(()=>check(`data x=${expr};answer tree! {Answer []};`),/requires/);
// Existing text containment and table emptiness retain their separate typed contracts.
assert.equal(await evaluate('contains("abc","b")'),'true');
const example=check(readFileSync(new URL('../examples/calendar.dari',import.meta.url),'utf8'),undefined,{contextType:{kind:'schema',fields:{epochMillis:{kind:'scalar',name:'Instant'},timeZone:{kind:'option',inner:{kind:'scalar',name:'String'}}}}});
assert.match((await resolve(example,{}, {context:{epochMillis:Date.parse('2026-11-12T00:00:00Z'),timeZone:'Asia/Shanghai'}})).answer,/2026-02-01/);
db.close();
console.log('Calendar periods, February weeks, leap dates, range algebra, timezone boundaries and diagnostics passed');
