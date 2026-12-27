import {compile as compileLocal,resolve as resolveLocal,closeTestModel,testExecutor} from './support.ts';
import {fixtureProgram} from '../packages/dari-core/src/testing/model.ts';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createIntegration} from './legacy-model.ts';
import {reply,type Ast} from './surface-fixture.ts';
import {check, resolve, type ModelPort} from '../packages/dari-core/src/index.ts';
import {routePoints} from '../packages/dari-model/src/point-navigation.ts';
import {infoContracts} from '../packages/dari-model/src/dari-info-contract.ts';
import {discoverConcepts, renderConcepts, unitCatalog} from '../packages/dari-model/src/concept-knowledge.ts';
import {renderInfo} from '../packages/dari-model/src/info-receipt.ts';
import type {SemanticGraph} from '../packages/dari-model/src/knowledge-graph.ts';

const evalExpr = async (expr: string) =>
  (await resolveLocal(compileLocal(`data x = ${expr}; answer tree! { Answer [UseValue(ref = x)] };`))).values.x;

// 1. at_time: HH:MM, HH:MM:SS, DST transition, invalid time rejection
assert.equal(
  await evalExpr('at_time(LocalDate("2026-07-01"), "06:30", TimeZone("Asia/Shanghai"))'),
  Date.parse('2026-06-30T22:30:00.000Z'),
);
assert.equal(
  await evalExpr('at_time(LocalDate("2026-07-01"), "06:30:15", TimeZone("Asia/Shanghai"))'),
  Date.parse('2026-06-30T22:30:15.000Z'),
);
// America/New_York springs forward on 2026-03-08 (UTC-5 -> UTC-4 at 02:00 local).
assert.equal(
  await evalExpr('at_time(LocalDate("2026-03-08"), "06:30", TimeZone("America/New_York"))'),
  Date.parse('2026-03-08T10:30:00.000Z'),
);
assert.equal(
  await evalExpr('at_time(LocalDate("2026-03-08"), "14:30", TimeZone("America/New_York")) - at_time(LocalDate("2026-03-08"), "06:30", TimeZone("America/New_York"))'),
  8 * 3600 * 1000,
);
await assert.rejects(
  () => evalExpr('at_time(LocalDate("2026-07-01"), "25:00", TimeZone("UTC"))'),
  /Invalid local time/,
);

// 2. contains_exact / starts_with_exact / ends_with_exact runtime case sensitivity
assert.equal(await evalExpr('starts_with("CE6881", "ce")'), true);
assert.equal(await evalExpr('starts_with_exact("CE6881", "ce")'), false);
assert.equal(await evalExpr('starts_with_exact("CE6881", "CE")'), true);
assert.equal(await evalExpr('contains_exact("abcDef", "Def")'), true);
assert.equal(await evalExpr('contains_exact("abcDef", "def")'), false);
assert.equal(await evalExpr('ends_with_exact("Switch-A", "-A")'), true);
assert.equal(await evalExpr('ends_with_exact("Switch-A", "-a")'), false);

// 3. Pivot Table value_labels + detailed Schema mismatch diagnostics + @local cleanup
const intT = {kind: 'scalar', name: 'Int'};
const strT = {kind: 'scalar', name: 'String'};
const devIdT = {kind: 'nominal', name: 'DevId', inner: strT, displayName: 'ic::DevId'};
const model: ModelPort = {
  contractId: 'm', implementationId: 'm',
  types: {'ic::DevId': devIdT},
  datasets: {
    Sample: {
      id: 'sample', symbol: 'Sample', kind: 'dataset', identityKeys: ['id'],
      members: {
        id: {id: 'id', symbol: 'id', owner: 'sample', type: devIdT, kind: 'dimension', capabilities: {filterable: true, groupable: true, projectable: true, orderable: true, filters: ['Eq', 'StartsWith', 'StartsWithExact']}},
        hour: {id: 'hour', symbol: 'hour', owner: 'sample', type: strT, kind: 'dimension', capabilities: {filterable: true, groupable: true, projectable: true, orderable: true, filters: ['Eq']}},
        port: {id: 'port', symbol: 'port', owner: 'sample', type: strT, kind: 'dimension', capabilities: {filterable: true, groupable: true, projectable: true, orderable: true, filters: ['Eq']}},
        rate: {id: 'rate', symbol: 'rate', owner: 'sample', type: intT, kind: 'measure'},
      },
    },
  },
  compileProgram:fixtureProgram,
  compileSurface(ast) {
    const last=ast.steps.at(-1);
    if(last.name==='pivot'){
      const options=Object.fromEntries(last.args[0].fields.map((f:Ast)=>[f.name,f.value.path?.[0]??f.value.value]));
      assert.deepEqual(options,{index:'hour',columns:'port',values:'rate',max_columns:8});
      assert.equal(ast.steps[0].args[0].name,'starts_with_exact');
      return reply('m',ast,{
        container:'table',element:{kind:'schema',fields:{hour:strT,port:strT,rate:intT}},maxRows:10,
        pivotIndexBound:1,pivotColumnBound:8,plan:'ok',
        pivot:{index:options.index,columns:options.columns,values:options.values,max_columns:options.max_columns,max_rows:10},
      });
    }
    assert.equal(last.name,'top');
    return reply('m',ast,{container:'table',element:{kind:'schema',fields:{id:strT,wrong:intT}},
      maxRows:last.args[0].value,plan:'mismatch'});
  },
  execute() {
    return {
      rows: [],
      columns: [{name: 'hour', type: 'String', nullable: false}, {name: 'port', type: 'String', nullable: false}, {name: 'rate', type: 'Int', nullable: false}],
      max_rows: 10,
      pivot: [{index: 'h1', cells: [['p1', 42]]}],
    };
  },
};

const pivotSrc = `
data lbls = table([{port: "p1", name: "Port-1"}]);
data h_lbls = table([{hour: "h1", label: "06:00"}]);
data p = query! {
  from(Sample as s)
    |> filter(starts_with_exact(s.id, "SW-"))
    |> group_by({hour: s.hour, port: s.port})
    |> project({hour: $.hour, port: $.port, rate: sum(s.rate)})
    |> pivot({index: $.hour, columns: $.port, values: $.rate, max_columns: 8})
};
answer tree! {
  Answer [
    Table(data = p, spec = {
      title: "T",
      value_labels: {
        hour: $.hour.lookup!(h_lbls, ["label"]),
        port: $.port.lookup!(lbls, ["name"])
      }
    })
  ]
};
`;
check(pivotSrc,model);
const pivotProgram=compileLocal(pivotSrc.replace('Sample as s','ic::NETWORK_DEVICE_KPI as s')
 .replace('s.id,','s.device_name,').replace('s.hour, port: s.port','s.device_name, port: s.parent_id')
 .replace('sum(s.rate)','count()').replace('|> pivot(', '|> order_by(asc($.hour)) |> top(8) |> pivot('));
const pivotRes=await resolveLocal(pivotProgram,{}, {model:{...testExecutor,execute:model.execute}});
assert.match(pivotRes.answer, /\| 06:00 \| 42 \|/);
assert.match(pivotRes.answer, /\| hour \| Port-1 \|/);

assert.throws(
  () => check(`data q: Table(Schema({id: ic::DevId})) = query! { from(Sample as s) |> project({id: s.id}) |> top(5) }; answer tree! { Answer [] };`, model),
  /Declaration annotation expects .*id: ic::DevId.*got .*id: String.*wrong: Int/,
);

assert.throws(
  () => check(`data a = 1 |> round(0); answer tree! { Answer [] };`),
  /顶层管道前须有完整的表达式/,
);

// 4. Tenant V-fanout pruning (typed edges and null-cardinality union edge) + inherited relation contract + Quant discovery
const g: SemanticGraph = {
  entities: {Disk: {}, Site: {}, Device: {}},
  datasets: {
    server_disk: {
      grain: ['id'],
      subjects: [{entity: 'entities/Disk', field: 'datasets/server_disk#fields/id'}],
      fields: {id: {}}, dimensions: {}, measures: {},
      members: [],
    },
    server_device: {fields: {id: {}}, dimensions: {}, measures: {}},
    site: {subjects: [{entity: 'entities/Site', field: 'datasets/site#fields/id'}], fields: {id: {}}, dimensions: {}, measures: {}},
    tenant: {fields: {id: {}}, dimensions: {}, measures: {}},
    optical: {fields: {id: {}}, dimensions: {}, measures: {}},
    storage_port: {
      subjects: [{entity: 'entities/Device', field: 'datasets/storage_port#fields/id'}],
      fields: {id: {}, speed: {}},
      dimensions: {},
      measures: {speed: {aggregate: 'Avg', metric: 'bit_rate', quant: 'MegabitsPerSecond'}},
      members: [{name: 'speed', field: 'datasets/storage_port#fields/speed', dimensions: [], measures: ['datasets/storage_port#measures/speed'], counters: [], types: []}],
    },
  },
  relations: {
    disk_tenant: {from_dataset: 'datasets/server_disk', to_dataset: 'datasets/tenant', cardinality: {from: 'Many0', to: 'Optional'}},
    site_tenant: {from_dataset: 'datasets/site', to_dataset: 'datasets/tenant', cardinality: {from: 'Many0', to: 'Optional'}},
    optical_tenant: {from_dataset: 'datasets/optical', to_dataset: 'datasets/tenant', cardinality: {from: 'Many0', to: 'Optional'}},
    disk_device: {from_dataset: 'datasets/server_disk', to_dataset: 'datasets/server_device', cardinality: {from: 'Many0', to: 'One'}},
    device_site: {from_dataset: 'datasets/server_device', to_dataset: 'datasets/site', cardinality: {from: 'Many0', to: 'Optional'}},
  },
  abstractDatasetUnions: new Map([
    ['ic::AbstractDevice', {
      id: 'ic::AbstractDevice', all: 'ic::ALL_DEVICES', rowType: 'ic::AbstractDevice', names: [], datasets: ['server_device'],
      relations: [{symbol: 'ic::relations::DEVICE_BELONGS_TO_TENANT', peer: 'tenant', cardinality: null as any, members: []}],
    }],
  ]),
  types: {}, tools: {}, items: [],
};

const diskSite = routePoints(g, {from: 'datasets/server_disk', to: 'datasets/site'});
assert.equal(diskSite.status, 'connected');
assert.deepEqual(diskSite.paths.map(p => p.nodes), [['datasets/server_disk', 'datasets/server_device', 'datasets/site']]);

const unionOptical = routePoints(g, {from: 'ic::AbstractDevice', to: 'datasets/optical'});
assert.equal(unionOptical.status, 'not_connected');

const diskTenant = routePoints(g, {from: 'datasets/server_disk', to: 'datasets/tenant'});
assert.equal(diskTenant.status, 'connected');

const contracts = infoContracts({
  contractId: 'm', implementationId: 'm', datasets: {},
  relations: {},
  inheritedRelations: [{id: 'inh', symbol: 'source_inh', inherited_from: 'ic::relations::NETWORK_DEVICE_HAS_NETWORK_SLOT', from: 'd1', to: 'd2'}],
} as any, [
  {id: 'relations/inh', kind: 'Relation', relation: 'inh'},
  {id: 'ic::MB', kind: 'Symbol', symbol: 'ic::MB'},
  {id: 'BytesPerSecond', kind: 'Symbol', symbol: 'BytesPerSecond'},
]);
assert.equal((contracts['relations/inh'] as any).symbol, 'ic::relations::NETWORK_DEVICE_HAS_NETWORK_SLOT');
assert.equal((contracts['ic::MB'] as any).typeContract.typeSymbol, 'MB');
assert.ok((contracts['ic::MB'] as any).typeContract.convertTargets.includes('TB'));
assert.equal((contracts['BytesPerSecond'] as any).typeContract.conversionUnit.quantity, 'data_rate');
assert.ok((contracts['BytesPerSecond'] as any).typeContract.convertTargets.includes('MegabitsPerSecond'));

const mbDiscovery = discoverConcepts(g, {queries: [{entity: 'MB'}, {entity: 'Quant'}, {entity: 'data_size'}, {entity: 'data_rate'}]});
assert.equal(mbDiscovery.queries[0].unmatched.entity.length, 0);
assert.equal(mbDiscovery.queries[3].unmatched.entity.length, 0);
assert.match(renderConcepts({}, {data: mbDiscovery})[0].text, /`MB\(Float\)` · Quant/);
assert.match(renderConcepts({}, {data: mbDiscovery})[0].text, /`BytesPerSecond\(Float\)` · Quant/);
assert.match(renderConcepts({}, {data: mbDiscovery})[0].text, /storage_port\/measures\/speed/);
assert.match(unitCatalog('ic'), /MegabitsPerSecond/);
assert.match(renderInfo({}, {data: {items: [{id: 'ic::MB', kind: 'Type', facts: {}, dari: (contracts['ic::MB'] as any).typeContract}]}})[0].text, /convert!/);

// 5. Unified Instant / Duration / TimeRange / remote in_range & auto conversion
{
  const durationExpr = await evalExpr('days(2) + hours(3) - minutes(30)');
  assert.equal(durationExpr, (2 * 86400 + 3 * 3600 - 30 * 60) * 1000);
  const durHtml = (await resolveLocal(compileLocal(`
    data d1 = days(7);
    data d2 = minutes(90);
    data d0 = milliseconds(0);
    data ts = Instant("2026-06-15T07:13:44Z");
    answer tree! { Answer [p [UseValue(ref = d1), " | ", UseValue(ref = d2), " | ", UseValue(ref = d0), " | ", UseValue(ref = ts)]] };
  `))).answer.replaceAll('*', '').replaceAll('\\', '');
  assert.match(durHtml, /7d \| 1h 30m \| 0ms \| 2026-06-15 07:13:44 \+00:00 \[UTC\]/);

  assert.throws(() => check(`data x = Instant(1781507624); answer tree! { Answer [] };`), /instant_from_epoch_millis/);
  assert.throws(() => check(`data x = instant_from_epoch_millis(0) - 60000; answer tree! { Answer [] };`), /Duration/);
  assert.throws(() => check(`data x = to_epoch_millis(Instant("2026-01-01T00:00:00Z")); answer tree! { Answer [] };`), /has been removed/);
  assert.throws(() => check(`data x: EpochMillis = 1; answer tree! { Answer [] };`), /unified into Instant/);

}

// 6. Unified DataSize / DataRate families, same-family comparison, cross-metric comparison & integer literals
{
  assert.equal(await evalExpr('TB(1) > MB(500000)'), true);
  assert.equal(await evalExpr('MB(1000000) == TB(1)'), true);
  assert.equal(await evalExpr('GiB(1).convert!(Bytes)'), 1073741824);
  assert.equal(await evalExpr('MegabytesPerSecond(1).convert!(MegabitsPerSecond)'), 8);
  assert.equal(await evalExpr('BytesPerSecond(125) == KilobitsPerSecond(1)'), true);
  assert.equal(await evalExpr('Ratio(0.8) == Percent(80)'), true);
  assert.equal(await evalExpr('Percent(98) > Ratio(0.95)'), true);
  assert.equal(await evalExpr('ratio(GB(1), MB(500))'), 2);
  await assert.rejects(() => evalExpr('Percent(80) == MB(80)'), /cannot compare Percent with MB: incompatible dimensional families/);
  await assert.rejects(() => evalExpr('Percent(50) + Ratio(0.2)'), /Percent does not support [+] in arithmetic/);
  await assert.rejects(() => evalExpr('MB(500) + GB(1)'), /unit|compatible|type/i);

}

// Compile using the IC catalogue and execute the returned plans against SQLite.
const artifact=process.argv[2]??fileURLToPath(new URL('../../lab-ontology/dist/ontology_ic.wasm',import.meta.url));
const directory=mkdtempSync(join(tmpdir(),'dari-time-quantity-'));
const database=join(directory,'case.sqlite');
try {
  const db=new DatabaseSync(database);
  const end=Date.parse('2026-06-15T08:00:00Z'),start=end-7*86400000;
  try {
    db.exec(`CREATE TABLE T_CURRENT_ALARM(OCCURUTC INTEGER, ACKUTC INTEGER);
      CREATE TABLE NetworkDeviceKPI(ts TEXT);
      CREATE TABLE HuaweiStorageDevice(totalStoragePoolCapacity REAL,usedCapacityRate REAL);
      INSERT INTO HuaweiStorageDevice VALUES(500000,0.81),(500000,0.80),(1000000,0.95),(600000,0.9),(NULL,0.9);
      CREATE TABLE SYS_StoragePort(id TEXT, speed INTEGER, bandwidth REAL);
      INSERT INTO SYS_StoragePort VALUES('equal',2,2000000),('different',2,2),('missing',NULL,0);`);
    const alarm=db.prepare('INSERT INTO T_CURRENT_ALARM VALUES(?,?)');
    for(const [occur,ack] of [[start,start],[start-1,start],[end,end-1],[end-1,end],[end-1,null],
      [end-1,end-1],[end-2,start],[end-3,start]])alarm.run(occur,ack);
    const kpi=db.prepare('INSERT INTO NetworkDeviceKPI VALUES(?)');
    for(const ts of [end-86400000-1,end-86400000,end-1,end])kpi.run(new Date(ts).toISOString());
  } finally {db.close();}
  const integration=await createIntegration({model:artifact,database,dialect:'Sqlite'});
  try {
    function compile(source:string){
      integration.bridge.startProofs();
      try {
        check(source,integration.checker,integration.options);
        const program=integration.checkProgram(source);
        const requests=integration.bridge.proofs().resolutions;
        assert.equal(requests.length,1);
        const [key,result]=requests[0];
        assert.equal(JSON.parse(key)[0],'compile_program');
        const displays=JSON.parse(key)[1].displays;
        const proofs=(result as any).queries.flatMap((q:any)=>q.result??[]);
        return {program,proofs,displays};
      } finally {integration.bridge.resetProofs();}
    }
    const run=(program:ReturnType<typeof integration.checkProgram>)=>resolve(program,{}, {model:integration.executor,
      contextContractId:integration.options.contextContractId,context:{epochMillis:end,timeZone:'Asia/Shanghai'}});
    const timeSource=`
      data ctx=context! {now:Context::Now};
      data win=rolling_range(ctx.now,days(7));
      data complete=time_window(ctx.now,TimeZone("UTC"),{unit:TimeUnit::Hour,count:24,mode:WindowMode::Complete});
      data rows=query! {from(ic::CURRENT_ALARM as k)
        |> filter(in_range(k.occurred_at,win))
        |> filter(deny_none(in_range(k.acknowledge_utc,win)))
        |> group_by({hour:time_bucket(k.occurred_at,BucketUnit::Hour)})
        |> project({hour:$.hour,n:count()}) |> order_by(asc($.hour)) |> top(24)};
      data utc=query! {from(ic::NETWORK_DEVICE_KPI as k)
        |> filter(in_range($.ts,complete))
        |> group_by({hour:time_bucket(k.ts,BucketUnit::Hour)})
        |> project({hour:$.hour,n:count()}) |> order_by(asc($.hour)) |> top(24)};
      data projected=query! {from(ic::CURRENT_ALARM as k)
        |> project({hour:time_bucket(k.occurred_at,BucketUnit::Hour),ts:k.occurred_at})
        |> order_by(asc($.hour)) |> top(24)};
      answer tree! {Answer [LineChart(data=rows,spec={x:$.hour,value:$.n}),Table(data=utc),Table(data=projected)]};`;
    assert.throws(()=>compile(timeSource.replace('in_range($.ts,complete)','in_range($.res_id,complete)')),/requires an Instant column/);
    assert.throws(()=>compile(timeSource.replace('hour:time_bucket(k.occurred_at,BucketUnit::Hour),ts:',
      'hour:time_bucket(k.occurred_at,BucketUnit::Hour,123),ts:')),/external TimeZone/);
    assert.throws(()=>compile(`data bad=query! {from(ic::NETWORK_DEVICE_KPI as k)
      |> project({hour:time_bucket($.res_id,BucketUnit::Hour)}) |> top(1)};
      answer tree! {Answer [Table(data=bad)]};`),/requires an Instant/);
    const time=compile(timeSource);
    assert.equal(time.proofs.length,3);
    assert.deepEqual(time.displays,undefined);
    const [epoch,utc,projected]=time.proofs;
    for(const [proof,name,logical] of [[epoch,'win','EpochMillis'],[utc,'complete','DateTimeUtc']] as const){
      assert.deepEqual(proof.parameters,['start','end'].map(field=>({name,field,logical})));
      const filters=proof.intent.source.inputs[0].steps.filter((s:Ast)=>s.kind==='filter');
      assert.equal(filters.length,proof===epoch?2:1);
      const {left,right,op}=filters[0].body;
      assert.deepEqual([op,left.op,right.op],['&&','>=','<']);
      assert.deepEqual([left.right.input_type,right.right.input_type],[logical,logical]);
      const bucket=proof.intent.steps.find((s:Ast)=>s.kind==='group_by').body.fields[0].value;
      assert.equal(bucket.kind,'utc_bucket');
      assert.equal(bucket.unit,'Hour');
    }
    const raw=projected.intent.source.inputs[0].steps.find((s:Ast)=>s.kind==='project').body.fields;
    assert.equal(raw.length,1);
    assert.equal(raw[0].value.member,'occurred_at');
    const projectedHour=projected.intent.steps.find((s:Ast)=>s.kind==='project').body.fields[0].value;
    assert.equal(projectedHour.value.name,raw[0].name);
    assert.equal(projectedHour.kind,'utc_bucket');
    assert.equal(projectedHour.unit,'Hour');
    const resolved=await run(time.program);
    assert.deepEqual(resolved.values.rows,[{hour:start,n:1},{hour:end-3600000,n:3}]);
    assert.deepEqual(resolved.values.utc,[{hour:end-86400000,n:1},{hour:end-3600000,n:1}]);
    assert.equal(resolved.values.projected[0].hour,start-3600000);
    assert.equal(resolved.values.projected[0].ts,start-1);
    assert.match(resolved.answer,/chart_1\.svg/);
    assert.match(String(resolved.artifacts['chart_1.svg']??''),/<svg/);

    const quantitySource=`
      data rows=query! {from(ic::STORAGE_DEVICE as s)
        |> filter(deny_none(s.capacity < TB(1) && s.storage_usage > Percent(80) && (s.capacity in [GB(500),TB(1)])))
        |> project({cap:s.capacity}) |> order_by(asc($.cap)) |> top(10)};
      data different=query! {from(ic::STORAGE_PORT as s)
        |> filter(deny_none(s.operating_speed != s.bandwidth)) |> count()};
      answer tree! {Answer [Table(data=rows),UseValue(ref=different)]};`;
    const qty=compile(quantitySource);
    const literals=qty.proofs[0].constants.filter(c=>c.logical!=='Bool');
    assert.deepEqual(literals.map(c=>[c.logical,c.value*(c.factor??1)]),
      [['MB',1000000],['Ratio',0.8],['MB',500000],['MB',1000000]]);
    const result=await run(qty.program);
    assert.equal(result.values.different,1);
    assert.equal(result.values.rows.length,1);
    assert.equal(result.values.rows[0].cap,500000);
    for(const list of ['GB(500)','GB(10),TB(1),GB(500)']){
      const implicit=compile(quantitySource.replace('s.capacity in [GB(500),TB(1)]',`$.capacity in [${list}]`));
      assert.deepEqual((await run(implicit.program)).values.rows,result.values.rows);
    }
    assert.throws(()=>compile(quantitySource.replace('[GB(500),TB(1)]','[]')),/nonempty quantity list/);
    assert.throws(()=>compile(quantitySource.replace('GB(500)','Percent(50)')),/incompatible dimensional families/);
  } finally {await integration.close();}
} finally {rmSync(directory,{recursive:true,force:true});}

console.log('Categories 1-4 core & model fixes passed');

await closeTestModel();
