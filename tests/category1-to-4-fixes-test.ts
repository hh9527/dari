import assert from 'node:assert/strict';
import {check, resolve, proofTarget, type ModelPort} from '../packages/dari-core/src/index.ts';
import {routePoints} from '../packages/dari-model/src/point-navigation.ts';
import {infoContracts} from '../packages/dari-model/src/dari-info-contract.ts';
import {discoverConcepts, renderConcepts, unitCatalog} from '../packages/dari-model/src/concept-knowledge.ts';
import {renderInfo} from '../packages/dari-model/src/info-receipt.ts';
import type {SemanticGraph} from '../packages/dari-model/src/knowledge-graph.ts';

const evalExpr = (expr: string) =>
  resolve(check(`data x = ${expr}; answer tree! { Answer [UseValue(ref = x)] };`)).values.x;

// 1. at_time: HH:MM, HH:MM:SS, DST transition, invalid time rejection
assert.equal(
  evalExpr('to_datetime_utc(at_time(LocalDate("2026-07-01"), "06:30", TimeZone("Asia/Shanghai")))'),
  '2026-06-30T22:30:00.000Z',
);
assert.equal(
  evalExpr('to_datetime_utc(at_time(LocalDate("2026-07-01"), "06:30:15", TimeZone("Asia/Shanghai")))'),
  '2026-06-30T22:30:15.000Z',
);
// America/New_York springs forward on 2026-03-08 (UTC-5 -> UTC-4 at 02:00 local).
assert.equal(
  evalExpr('to_datetime_utc(at_time(LocalDate("2026-03-08"), "06:30", TimeZone("America/New_York")))'),
  '2026-03-08T10:30:00.000Z',
);
assert.equal(
  evalExpr('at_time(LocalDate("2026-03-08"), "14:30", TimeZone("America/New_York")) - at_time(LocalDate("2026-03-08"), "06:30", TimeZone("America/New_York"))'),
  8 * 3600 * 1000,
);
assert.throws(
  () => evalExpr('at_time(LocalDate("2026-07-01"), "25:00", TimeZone("UTC"))'),
  /Invalid local time/,
);

// 2. contains_exact / starts_with_exact / ends_with_exact runtime case sensitivity
assert.equal(evalExpr('starts_with("CE6881", "ce")'), true);
assert.equal(evalExpr('starts_with_exact("CE6881", "ce")'), false);
assert.equal(evalExpr('starts_with_exact("CE6881", "CE")'), true);
assert.equal(evalExpr('contains_exact("abcDef", "Def")'), true);
assert.equal(evalExpr('contains_exact("abcDef", "def")'), false);
assert.equal(evalExpr('ends_with_exact("Switch-A", "-A")'), true);
assert.equal(evalExpr('ends_with_exact("Switch-A", "-a")'), false);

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
        pivot: last.options,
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
data p = query_remote! {
  let s = from(Sample);
  let f = s |> filter(starts_with_exact(s.id, "SW-"));
  let g = f |> group_by({hour: f.hour, port: f.port});
  let r = g |> project({hour: g.hour, port: g.port, rate: sum(f.rate)});
  r |> pivot({index: $.hour, columns: $.port, values: $.rate, max_rows: 10, max_columns: 8})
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
const pivotRes = resolve(check(pivotSrc, model), {}, {model});
assert.match(pivotRes.answer, /\| 06:00 \| 42 \|/);
assert.match(pivotRes.answer, /\| hour \| Port-1 \|/);

assert.throws(
  () => check(`data q = query_remote! { let s = from(Sample); s |> project({id: s.id}) |> top(5) }; answer tree! { Answer [] };`, model),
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
      props: [],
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
      props: [{name: 'speed', field: 'datasets/storage_port#fields/speed', dimensions: [], measures: ['datasets/storage_port#measures/speed'], counters: [], types: []}],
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
      id: 'ic::AbstractDevice', all: 'ic::AbstractDevice::ALL', rowType: 'ic::AbstractDevice', names: [], datasets: ['server_device'],
      relations: [{symbol: 'ic::DEVICE_BELONGS_TO_TENANT', peer: 'tenant', cardinality: null as any, members: []}],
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
  inheritedRelations: [{id: 'inh', symbol: 'source_inh', inherited_from: 'ic::NETWORK_DEVICE_HAS_NETWORK_SLOT', from: 'd1', to: 'd2'}],
} as any, [
  {id: 'relations/inh', kind: 'Relation', relation: 'inh'},
  {id: 'ic::MB', kind: 'Symbol', symbol: 'ic::MB'},
  {id: 'BytesPerSecond', kind: 'Symbol', symbol: 'BytesPerSecond'},
]);
assert.equal((contracts['relations/inh'] as any).symbol, 'ic::NETWORK_DEVICE_HAS_NETWORK_SLOT');
assert.equal((contracts['ic::MB'] as any).typeContract.typeSymbol, 'MB');
assert.ok((contracts['ic::MB'] as any).typeContract.convertTargets.includes('TB'));
assert.equal((contracts['BytesPerSecond'] as any).typeContract.conversionUnit.quantity, 'byte_rate');

const mbDiscovery = discoverConcepts(g, {queries: [{entity: 'MB'}, {entity: 'Quant'}, {entity: 'bit_rate'}, {entity: 'data_rate'}]});
assert.equal(mbDiscovery.queries[0].unmatched.entity.length, 0);
assert.equal(mbDiscovery.queries[3].unmatched.entity.length, 0);
assert.match(renderConcepts({}, {data: mbDiscovery})[0].text, /`MB\(Float\)` · Quant/);
assert.match(renderConcepts({}, {data: mbDiscovery})[0].text, /`BytesPerSecond\(Float\)` · Quant/);
assert.match(renderConcepts({}, {data: mbDiscovery})[0].text, /storage_port\/measures\/speed/);
assert.match(unitCatalog('ic'), /MegabitsPerSecond/);
assert.match(renderInfo({}, {data: {items: [{id: 'ic::MB', kind: 'Type', facts: {}, dari: (contracts['ic::MB'] as any).typeContract}]}})[0].text, /convert!/);

console.log('Categories 1-4 core & model fixes passed');
