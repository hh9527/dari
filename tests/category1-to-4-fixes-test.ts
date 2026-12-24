import assert from 'node:assert/strict';
import {check, resolve, proofTarget, type ModelPort} from '../packages/dari-core/src/index.ts';
import {routePoints} from '../packages/dari-model/src/point-navigation.ts';
import {infoContracts} from '../packages/dari-model/src/dari-info-contract.ts';
import {discoverConcepts, renderConcepts, unitCatalog} from '../packages/dari-model/src/concept-knowledge.ts';
import {renderInfo} from '../packages/dari-model/src/info-receipt.ts';
import type {SemanticGraph} from '../packages/dari-model/src/knowledge-graph.ts';

const evalExpr = async (expr: string) =>
  (await resolve(check(`data x = ${expr}; answer tree! { Answer [UseValue(ref = x)] };`))).values.x;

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
  check_type(intent, encoded) {
    const last = intent.steps.at(-1);
    if (last?.kind === 'pivot') {
      return {
        container: 'table',
        element: {kind: 'schema', fields: {hour: strT, port: strT, rate: intT}},
        maxRows: last.options.max_rows,
        pivotIndexBound: 1, pivot: last.options,
        pivotColumnBound: 8,
        receipt: proofTarget(intent, 'm', encoded),
        plan: 'ok',
      };
    }
    return {
      container: 'table',
      element: {kind: 'schema', fields: {id: strT, wrong: intT}},
      maxRows: 10,
      receipt: proofTarget(intent, 'm', encoded),
      plan: 'mismatch',
    };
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
const pivotRes = await resolve(check(pivotSrc, model), {}, {model});
assert.match(pivotRes.answer, /\| 06:00 \| 42 \|/);
assert.match(pivotRes.answer, /\| hour \| Port-1 \|/);

assert.throws(
  () => check(`data q = query! { from(Sample as s) |> project({id: s.id}) |> top(5) }; answer tree! { Answer [] };`, model),
  /id: expected ic::DevId, got String; unexpected column wrong \(Int\)/,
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
  const durHtml = (await resolve(check(`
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

  // Remote query lowering: Instant in_range on EpochMillis & DateTimeUtc & Option(Instant), time_bucket conversion, fixed_bucket(Duration)
  const {instantWireCodec, sharedTypes} = await import('../packages/dari-core/src/index.ts');
  const {dariHost} = await import('../packages/dari-model/src/dari-host.ts');
  const epochT = {...sharedTypes.Instant, wireStorage: 'EpochMillis', codec: instantWireCodec('EpochMillis')};
  const utcT = {...sharedTypes.Instant, wireStorage: 'DateTimeUtc', codec: instantWireCodec('DateTimeUtc')};
  const optEpochT = {kind: 'option', inner: epochT};
  let lastIntent: any;
  const timeModel: ModelPort = {
    contractId: 'tm', implementationId: 'tm',
    types: {EpochMillis: epochT, DateTimeUtc: utcT},
    datasets: {
      'demo::Kpi': {
        id: 'kpi', symbol: 'demo::Kpi', kind: 'dataset',
        members: {
          ts_epoch: {id: 'ts_epoch', symbol: 'ts_epoch', owner: 'kpi', type: epochT, kind: 'dimension', capabilities: {filterable: true, groupable: true, projectable: true, orderable: true, filters: ['Ge', 'Lt', 'Eq']}},
          ts_utc: {id: 'ts_utc', symbol: 'ts_utc', owner: 'kpi', type: utcT, kind: 'dimension', capabilities: {filterable: true, groupable: true, projectable: true, orderable: true, filters: ['Ge', 'Lt', 'Eq']}},
          ts_opt: {id: 'ts_opt', symbol: 'ts_opt', owner: 'kpi', type: optEpochT, kind: 'dimension', capabilities: {filterable: true, groupable: false, projectable: true, orderable: false, filters: ['Ge', 'Lt']}},
          n: {id: 'n', symbol: 'n', owner: 'kpi', type: intT, kind: 'measure'},
        },
      },
    },
    check_type(intent, encoded) {
      lastIntent = encoded.wire;
      return {
        container: 'table',
        element: {kind: 'schema', fields: {hour: utcT, n: intT}},
        maxRows: 24,
        receipt: proofTarget(intent, 'tm', encoded),
        plan: 'ok',
      };
    },
    execute() {
      return {
        rows: [{hour: '2026-06-15T07:00:00.000Z', n: 3}],
        columns: [{name: 'hour', type: 'DateTimeUtc', nullable: false}, {name: 'n', type: 'Int', nullable: false}],
        max_rows: 24,
      };
    },
  };
  const remoteSrc = `
    data ctx = context! { now: Context::Now, tz: Context::ClientTz };
    data win = rolling_range(ctx.now, days(7));
    data rows = query! {
      from(demo::Kpi as k)
        |> filter(in_range(k.ts_epoch, win))
        |> filter(in_range(k.ts_utc, time_window(ctx.now, TimeZone("UTC"), {unit: TimeUnit::Hour, count: 24, mode: WindowMode::Complete})))
        |> filter(deny_none(in_range(k.ts_opt, win)))
        |> group_by({hour: time_bucket(k.ts_epoch, BucketUnit::Hour)})
        |> project({hour: $.hour, n: count()})
        |> order_by(asc($.hour)) |> top(24)
    };
    answer tree! { Answer [LineChart(data = rows, spec = {x: $.hour, value: $.n})] };
  `;
  const prog = check(remoteSrc, timeModel, {
    host: dariHost,
    contextType: {kind: 'schema', fields: {epochMillis: sharedTypes.Instant, timeZone: {kind: 'option', inner: strT}}},
  });
  const innerSteps = lastIntent.source.inputs[0].steps;
  const filterSteps = innerSteps.filter((s: any) => s.kind === 'filter');
  assert.equal(filterSteps.length, 3);
  // First two filter steps bound Instant parameters with EpochMillis and DateTimeUtc matching target column storage:
  assert.equal(filterSteps[0].body.left.right.input_type, 'EpochMillis');
  assert.equal(filterSteps[1].body.left.right.input_type, 'DateTimeUtc');
  // Regroup query lowers group_by(time_bucket(...)) to utc_bucket on projected EpochMillis column:
  const groupStep = lastIntent.steps.find((s: any) => s.kind === 'group_by');
  assert.equal(groupStep?.body?.fields?.[0]?.value?.kind, 'utc_bucket');
  assert.equal(groupStep?.body?.fields?.[0]?.value?.unit, 'Hour');
  // Projected time_bucket on EpochMillis column lowers to utc_bucket for telora instant_utc conversion:
  check(`
    data rows = query! {
      from(demo::Kpi as k)
        |> project({hour: time_bucket(k.ts_epoch, BucketUnit::Hour)}) |> top(24)
    };
    answer tree! { Answer [Table(data = rows)] };
  `, timeModel, {host: dariHost});
  const projStep = lastIntent.steps.find((s: any) => s.kind === 'project');
  assert.equal(projStep?.body?.fields?.[0]?.value?.kind, 'utc_bucket');
  assert.equal(projStep?.body?.fields?.[0]?.value?.unit, 'Hour');
  const resolved = await resolve(prog, {}, {
    model: timeModel,
    context: {epochMillis: Date.parse('2026-06-15T08:00:00Z'), timeZone: 'Asia/Shanghai'},
  });
  assert.equal(resolved.values.rows[0].hour, Date.parse('2026-06-15T07:00:00.000Z'));
  assert.match(resolved.answer, /chart_1\.svg/);
  assert.match(String(resolved.artifacts['chart_1.svg'] ?? ''), /<svg/);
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
  await assert.rejects(() => evalExpr('Percent(80) == MB(80)'), /Cannot compare/);
  await assert.rejects(() => evalExpr('Percent(50) + Ratio(0.2)'), /does not allow Add/);
  await assert.rejects(() => evalExpr('MB(500) + GB(1)'), /unit|compatible|type/i);

  const {sharedTypes} = await import('../packages/dari-core/src/index.ts');
  const {dariHost} = await import('../packages/dari-model/src/dari-host.ts');
  let capturedWire: any;
  let capturedEncoded: any;
  const mbCap = {...sharedTypes.MB, measure: {metric: 'storage_capacity', quant: 'MB'}};
  const ratioUsage = {...sharedTypes.Ratio, measure: {metric: 'storage_utilization', quant: 'Ratio'}};
  const mbitSpeed = {...sharedTypes.MegabitsPerSecond, measure: {metric: 'data_rate', quant: 'MegabitsPerSecond'}};
  const bitBw = {...sharedTypes.BitsPerSecond, measure: {metric: 'data_rate', quant: 'BitsPerSecond'}};
  const qtyModel: ModelPort = {
    contractId: 'qm', implementationId: 'qm',
    datasets: {
      'demo::Storage': {
        id: 'st', symbol: 'demo::Storage', kind: 'dataset',
        members: {
          cap: {id: 'cap', symbol: 'cap', owner: 'st', type: mbCap, kind: 'dimension', capabilities: {filterable: true, groupable: true, projectable: true, orderable: true, filters: ['Eq', 'Lt', 'Ge']}},
          usage: {id: 'usage', symbol: 'usage', owner: 'st', type: ratioUsage, kind: 'dimension', capabilities: {filterable: true, groupable: true, projectable: true, orderable: true, filters: ['Gt']}},
          speed: {id: 'speed', symbol: 'speed', owner: 'st', type: mbitSpeed, kind: 'dimension', capabilities: {filterable: true, groupable: true, projectable: true, orderable: true, filters: ['Ne']}},
          bw: {id: 'bw', symbol: 'bw', owner: 'st', type: bitBw, kind: 'dimension', capabilities: {filterable: true, groupable: true, projectable: true, orderable: true, filters: ['Ne']}},
        },
      },
    },
    check_type(intent, encoded) {
      capturedWire = encoded.wire;
      capturedEncoded = encoded;
      return {
        container: 'table',
        element: {kind: 'schema', fields: {cap: mbCap}},
        maxRows: 10,
        receipt: proofTarget(intent, 'qm', encoded),
        plan: 'ok',
      };
    },
    execute() {
      return {rows: [{cap: 500000}], columns: [{name: 'cap', type: 'Float', nullable: false}], max_rows: 10};
    },
  };
  const qSrc = `
    data rows = query! {
      from(demo::Storage as s)
        |> filter(s.cap < TB(1) && s.usage > Percent(80) && s.speed != s.bw && (s.cap in [GB(500), TB(1)]))
        |> project({cap: s.cap})
        |> top(10)
    };
    answer tree! { Answer [Table(data = rows)] };
  `;
  const prog = check(qSrc, qtyModel, {host: dariHost});
  const steps = capturedWire.source.inputs?.[0]?.steps ?? capturedWire.steps;
  const params = steps.find((s: any) => s.kind === 'filter').body;
  // Constant/parameter operands are pre-converted to the column's unit locally before binding:
  assert.equal(capturedEncoded.parameterTypes.get(0).name, 'MB');
  assert.equal(capturedEncoded.parameterTypes.get(1).name, 'Ratio');
  assert.equal(capturedEncoded.parameterTypes.get(2).name, 'MB');
  assert.equal(capturedEncoded.parameterTypes.get(3).name, 'MB');
  assert.ok(params);
  assert.equal((await resolve(prog, {}, {model: qtyModel})).values.rows[0].cap, 500000);
}

console.log('Categories 1-4 core & model fixes passed');
