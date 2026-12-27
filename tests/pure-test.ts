import assert from 'node:assert/strict';
import {pure,createPure,TABLE_COUNTS,TABLE_BOUNDARY_TIE} from '../packages/dari-core/src/pure.ts';
import {sharedTypes} from '../packages/dari-core/src/shared-types.ts';
import type {Type} from '../packages/dari-core/src/compiler.ts';
import {makeCodec} from '../packages/dari-model/src/codec-descriptors.ts';
import {createBinder} from '../packages/dari-model/src/telora-model.ts';

const {call,binary,unary,field,present,unwrap} = pure;
// Generated map_opt evaluates its input once and only reads an existing row.
const project = (row:unknown) => present(row) ? field(unwrap(row),'v') : null;
const now = call('Instant',['2026-12-26T23:59:59.987+08:00']);
assert.equal(now,Date.UTC(2026,11,26,15,59,59,987));
const rows = [{v:now}];
Object.defineProperty(rows,TABLE_COUNTS,{value:{fetched_count:1,total_count:6}});
Object.defineProperty(rows,TABLE_BOUNDARY_TIE,{value:{tied:true}});
Object.freeze(rows);
const some = call('into_opt',[rows]);
const none = call('into_opt',[[]]);
assert.deepEqual(some,{tag:'Some',value:rows[0]});
assert.deepEqual(none,{tag:'None'});
assert.equal(field(some,'has_boundary_tie'),true);
assert.equal(field(none,'has_boundary_tie'),false);
for(const tag of ['None','Some']){
  for(const record of [{tag},{tag,value:0},{tag,value:null}]){
    assert.equal(present(record),true);
    assert.equal(unwrap(record),record);
    assert.equal(call('is_none',[record]),false);
    assert.throws(()=>field(record,'has_boundary_tie'),/Missing value field/);
    const outer=call('into_opt',[[record]]);
    assert.equal(unwrap(outer),record);
    assert.equal(field(unwrap(outer),'tag'),tag);
  }
}
assert.equal(field({tag:'None',has_boundary_tie:true},'has_boundary_tie'),true);
assert.equal(present(structuredClone(none)),true); // Public data cannot forge a Host wrapper.
const codec=makeCodec({kind:'enum',storage:'Int',order:['None','Some'],tags:[],variant_labels:[],
  cases:[{name:'None',wire:10},{name:'Some',wire:20}]},{});
const state:Type={kind:'nominal',name:'State',inner:sharedTypes.Int,codec};
const statePure=createPure(new Map([['State',state]]));
for(const dialect of ['Sqlite','Uql','Postgres'] as const){
  const bind=createBinder(dialect);
  const statement={checked:{sql:'SELECT :__dari_0',columns:[]},constants:new Map(),
    parameterTypes:new Map([[0,{kind:'option',inner:state}]])};
  for(const wire of [10,20]){
    const decoded=codec.decode(wire);
    const literal=statePure.variant('State',wire===10?'None':'Some');
    for(const value of [literal,decoded]){
      assert.equal(present(value),true);
      assert.equal(unwrap(value),value);
      assert.deepEqual(bind(statement,[value]).bindings,[wire]);
    }
  }
  for(const absent of [null,none])assert.deepEqual(bind(statement,[absent]).bindings,[null]);
  assert.throws(()=>bind(statement,[{tag:'Some',value:null}]),/无法编码/);
}
assert.equal(field(rows,'total_count'),6);
assert.equal(field(rows,'fetched_count'),1);
assert.equal(field([1,2],'total_count'),2);
assert.equal(field({[TABLE_COUNTS]:{total_count:9}},'total_count'),9);
assert.equal(project(some),now);
assert.equal(project(none),null);
assert.equal(project(null),null);
for (const v of [0,false,'',null]) {
  const row = call('into_opt',[[{v}]]);
  assert.equal(present(row),true);
  assert.equal(project(row),v);
  assert.equal(call('is_none',[v]),v===null);
  assert.equal(call('is_some',[v]),v!==null);
}
assert.deepEqual(call('into_one',[rows]),rows[0]);
assert.equal(field(call('into_one',[rows]),'has_boundary_tie'),true);
assert.equal(call('into_one',[call('table',[[rows[0]]])]),rows[0]);
assert.ok(!Object.hasOwn(rows[0],TABLE_BOUNDARY_TIE));
for (const bad of [null,{},[{},{}]]) {
  assert.throws(()=>call('into_opt',[bad]),/at most one/);
  assert.throws(()=>call('into_one',[bad]),/single-row/);
}
assert.throws(()=>call('into_one',[[]]),/single-row/);
assert.equal(call('is_empty',[[]]),true);
assert.equal(call('is_empty',[rows]),false);

for (const a of [true,false,null]) for (const b of [true,false,null]) {
  assert.equal(binary('&&',a,b),a===false||b===false ? false : a===null||b===null ? null : true);
  assert.equal(binary('||',a,b),a===true||b===true ? true : a===null||b===null ? null : false);
}
for (const op of ['==','!=','<','<=','>','>=','+','-','*','/','%']) {
  assert.equal(binary(op,null,1),null);
  assert.equal(binary(op,1,null),null);
}
assert.equal(unary('!',null),null);
assert.equal(unary('-',3),-3);
assert.equal(binary('/',2,0),null);
assert.equal(binary('%',2,0),null);
assert.equal(binary('==',0.5,50,{ScaleRight:0.01}),true);
assert.equal(binary('>',1023,1,{ScaleRight:1024}),false);
assert.equal(call('ratio',[2048,1],{ScaleRight:1024}),2);
assert.equal(call('difference',[1025,1],{ScaleRight:1024}),1);
assert.equal(call('growth_rate',[1536,1],{ScaleRight:1024}),0.5);
assert.equal(call('growth_rate',[3,-1]),null);
assert.equal(call('ratio',[0,0]),null);
assert.equal(call('convert!',[52.25,'Ratio'],{Convert:0.01}),0.5225);
assert.equal(call('convert!',[null],{Convert:0.01}),null);
assert.throws(()=>call('convert!',[Number.MAX_VALUE],{Convert:2}),/range/);
assert.throws(()=>call('convert!',[1]),/conversion/);
assert.equal(call('round',[1.005,2]),1);
assert.equal(call('round',[-1.5]),-2);
assert.throws(()=>call('round',[1,16]),/precision/);
assert.equal(call('round',[0.123456789012345,15]),0.123456789012345);
assert.equal(call('concat',['a',null]),null);
assert.equal(call('contains',['Abc','B']),true);
assert.equal(call('contains_exact',['Abc','B']),false);
assert.equal(call('starts_with',['Äbc','ä']),false);
assert.equal(call('ends_with_exact',['Äbc','bc']),true);
assert.equal(call('in_subnet',['10.0.0.9','10.0.0.0/24']),true);
assert.equal(call('not_in_subnet',['invalid','10.0.0.0/24']),null);
assert.equal(call('lookup!',['x',[{value:'x',label:''}]],{Lookup:'labels'}),'');
assert.equal(call('lookup!',['x',[]]),null);

const context = Object.freeze({Now:now,ClientTz:call('TimeZone',['Asia/Shanghai'])});
const zone = field(context,'ClientTz');
assert.equal(call('date_of',[field(context,'Now'),zone],'Calendar'),'2026-12-26');
assert.equal(call('time_bucket',[now,'HourOfDay',zone],{ZonedBucket:'HourOfDay'}),23);
assert.equal(call('time_bucket',[now,'Day'],{Bucket:'Day'}),Date.UTC(2026,11,26));
assert.equal(call('time_bucket',[null,'Day'],{Bucket:'Day'}),null);
assert.equal(call('instant_from_epoch_millis',[now]),now);
assert.throws(()=>call('Instant',[now]),/ISO/);
assert.throws(()=>call('LocalDate',['2026-02-29']),/Invalid/);
assert.throws(()=>call('days',[Number.MAX_SAFE_INTEGER]),/safe/);
const range = call('rolling_range',[now,call('hours',[1])],'Calendar');
assert.equal(call('contains',[range,now],'Calendar'),false);
assert.equal(call('in_range',[now-3600000,range],'Calendar'),true);
assert.equal(call('is_empty',[range],'Calendar'),false);
assert.equal(call('in_range',[null,range],'Calendar'),null);

// An enum's encoded order can differ from lexical tag order.
const tags = ['Z','A'];
const parse = (v:any)=>{const tag=v?.tag??v;if (!tags.includes(tag)) throw Error('unknown tag');return {tag};};
const types = new Map<string,Type>(Object.entries(sharedTypes));
types.set('ic::State',{kind:'nominal',codec:{variants:tags,parse,encode:v=>tags.indexOf(parse(v).tag),decode:v=>parse(tags[Number(v)])}});
const model = createPure(types);
const first = model.variant('ic::State','Z');
assert.equal(model.binary('<',first,{tag:'A'}),true);
assert.equal(model.binary('==',{tag:'Z'},first),true);
assert.equal(model.call('lookup',[{tag:'Z'},[{value:first,label:'first'}]]),'first');
assert.throws(()=>model.variant('ic::State','missing'),/unknown tag/);
assert.equal(model.call('Percent',[0.25]),0.25);
assert.throws(()=>model.call('Count',[1.2]),/scalar/);
assert.equal(model.variant('CalendarUnit','Year'),'Year');
const checked = ()=>sharedTypes.Instant;
const host = createPure(types,{
  time_window:{check:checked,run:([value,tz])=>[value,tz]},
  time_windows:{check:checked,run:()=>Promise.resolve(1)},
  readFile:{check:checked,run:()=>assert.fail('unlisted host function ran')}
});
assert.deepEqual(host.call('time_window',[now,zone]),[now,zone]);
assert.throws(()=>host.call('time_windows',[]),/synchronous/);
assert.ok(Object.isFrozen(host));
for (const name of ['constructor','__proto__','toString','readFile','eval','query','map_opt']) {
  assert.throws(()=>host.call(name,[]),/Unsupported/);
  assert.throws(()=>host.call(name,[],'Calendar'),/Unsupported/);
}
assert.throws(()=>field({},'constructor'),/Missing/);
assert.throws(()=>field({get x(){assert.fail('getter ran');}},'x'),/Missing/);
assert.throws(()=>binary('bad',null,null),/Unsupported/);
assert.throws(()=>unary('bad',null),/Unsupported/);

// With an RFC 0006 composition, exercise the emitted functions after closing
// the compiler. No database is available to this execution.
if (process.argv[2]) {
  const {createIntegration,createExecution} = await import('../packages/dari-model/src/dari-integration.ts');
  const {resolve} = await import('../packages/dari-core/src/runtime.ts');
  const programs = [
    ['data x=ratio(MB(1),KB(1));',1000],
    ['data x=convert!(Percent(50),Ratio);',0.5],
    ['data rows=table([{v:1}]); data row=rows |> into_one(); data x=row.v;',1],
    ['data rows=table([{v:0}]); data row=rows |> into_opt(); data x=map_opt(row,$.v) |> unwrap_or(9);',0],
    ['data labels=[{value:"A",label:"a"}]; data x="A".lookup!(labels) |> unwrap_or("other");','a'],
    ['data ctx=context! {now:Context::Now,tz:Context::ClientTz}; data x=time_bucket(ctx.now,BucketUnit::HourOfDay,ctx.tz);',23],
    ['data ctx=context! {now:Context::Now,tz:Context::ClientTz}; data span=time_window(ctx.now,ctx.tz,{unit:TimeUnit::Hour,count:1,mode:WindowMode::Complete}); data x=span.start;',Date.UTC(2026,11,26,14)],
    ['data x=Instant("2026-12-26T23:59:59.987+08:00") - seconds(1);',now-1000],
    ['data x=ic::AlarmSeverity::Critical;',{tag:'Critical'}],
    ['data x=ic::AlarmSeverity::Critical == ic::AlarmSeverity::Major;',false],
  ] as const;
  for (const dialect of ['Sqlite','Uql'] as const) {
    const options = {model:process.argv[2],checkOnly:true,dialect};
    const compiler = await createIntegration(options);
    const compile = () => programs.map(([decl,expected])=>{
      const source = decl+' answer tree! {Answer [UseValue(ref=x)]};';
      return {source,expected,artifact:structuredClone(compiler.compile(source))};
    });
    let compiled:ReturnType<typeof compile>;
    try { compiled = compile(); } finally { await compiler.close(); }
    for (const {source,expected,artifact} of compiled) {
      if (source.includes('ic::AlarmSeverity::')) {
        assert.ok(artifact.manifest.type_names?.includes('ic::AlarmSeverity'),source);
        assert.ok(artifact.types.has('ic::AlarmSeverity'),source);
      }
      const execution = createExecution(options,artifact,source);
      try {
        const result = await resolve(execution.program,{}, {model:execution.executor,
          context:{epochMillis:now,timeZone:zone},contextContractId:execution.program.contextContractId});
        assert.deepEqual(result.values.x,expected,source);
      } finally { await execution.close(); }
    }
  }
}
