import assert from 'node:assert/strict';
import {parseQuery} from '../../lab-ontology/query/src/parser.ts';
import {openModel} from '../packages/dari-model/src/telora-model.ts';

const artifact = process.argv[2];
if (!artifact) throw Error('Usage: node tests/surface-kpi.ts <ontology_ic.wasm>');

// D2-036: hourly UTC samples and the number of distinct buckets over the same scope.
const scope = `from(ic::NETWORK_INTERFACE_KPI as k)
    |> filter(in_range(k.ts, window))
    |> connect(deny_none(k->port) as p)
    |> connect(deny_none(p->device) as d)
    |> filter(d.device_class == ic::DeviceClass::Lsw)
    |> connect(deny_none(d->site) as s)
    |> filter(s.site_name == "D2-AP接入测试站点")
    |> filter(exists(d->links as l, exists(l->attached_network_devices as ap, ap.device_class == ic::DeviceClass::Ap)))`;
const hourly = `query! {${scope}
    |> group_by({hour: time_bucket(k.ts, BucketUnit::Hour)})
    |> project({hour: $.hour, avg_util: avg(k.inbound_bandwidth_utilization), samples: count()})
    |> order_by(asc($.hour)) |> fit_to_view()}`;
const totals = `query! {${scope}
    |> group_by({})
    |> project({hours: count_distinct(time_bucket(k.ts, BucketUnit::Hour))})
    |> into_one()}`;

// D1-049: both thresholds apply to the same sample before optional identity grouping.
const onu = `query! {from(ic::PON_ONU_KPI as k)
    |> filter(in_range(k.ts, window)
        && (k.optical_module_temperature > DegreesCelsius(40))
        && (k.transmit_optical_power < Dbm(-1.77)))
    |> connect(allow_none(k->device) as dev)
    |> group_by(allow_none(dev))
    |> project({device_name: dev.name, device_id: dev.id, samples: count(),
        max_temp: max(k.optical_module_temperature), min_tx: min(k.transmit_optical_power)})
    |> order_by(asc($.device_name)) |> fit_to_view()}`;

const start = '2026-01-31T23:15:00.123Z';
const end = '2026-02-01T23:15:00.123Z';
const window = {name: 'window', logical: 'TimeRange', nullable: false,
    value: {start: Date.parse(start), end: Date.parse(end)}};
const ast = (source: string) => parseQuery(source, 0).node;
for (const dialect of ['Sqlite', 'Postgres', 'Uql'] as const) {
    const bridge = await openModel(artifact, dialect);
    try {
        const compile = (source: string) => bridge.compileQueryAst(ast(source), [window]);
        const hits = compile(onu);
        assert.deepEqual(hits.dependencies, ['window']);
        assert.deepEqual(hits.parameters, ['start', 'end'].map(field => ({name: 'window', field, logical: 'DateTimeUtc'})));
        assert.deepEqual(hits.type.columns.map(c => [c.name, c.logical, c.nullable]), [
            ['device_name', 'String', true], ['device_id', 'PonElementById', true],
            ['samples', 'Int', false], ['max_temp', 'Float', true], ['min_tx', 'Float', true],
        ]);
        const {sql, bindings} = bridge.bind(hits.plan, []);
        assert.deepEqual(bindings.slice(0, 4), [start, end, 40, -1.77]);
        assert.doesNotMatch(sql, /:__dari_|2026-01-31|-1\.77/);
        const slots = bindings.map((_, i) => dialect === 'Postgres' ? `$${i + 1}` : '?');
        assert.deepEqual(sql.match(/\$\d+|\?/g), slots);
        const comparisons = [...sql.matchAll(/(>=|<=|>|<)\s*(\$\d+|\?)/g)];
        assert.deepEqual(comparisons.map(m => [m[1], m[2]]),
            [['>=', slots[0]], ['<', slots[1]], ['>', slots[2]], ['<', slots[3]]]);

        const trend = compile(hourly);
        assert.deepEqual(trend.type.columns.map(c => [c.name, c.logical]),
            [['hour', 'DateTimeUtc'], ['avg_util', 'Float'], ['samples', 'Int']]);
        const bound = bridge.bind(trend.plan, []);
        assert.deepEqual(bound.bindings.slice(0, 2), [start, end]);
        for (const literal of ['LSW', 'AP', 'D2-AP接入测试站点']) {
            assert.ok(bound.bindings.includes(literal));
            assert.ok(!bound.sql.includes(literal));
        }
        const summary = compile(totals);
        assert.equal(summary.type.max_rows, 1);
        assert.deepEqual(summary.type.columns.map(c => [c.name, c.logical]), [['hours', 'Int']]);

        if (dialect !== 'Sqlite') continue;
        function reject(source: string, reason: RegExp, external = window) {
            const node = ast(source);
            assert.throws(() => bridge.compileQueryAst(node, [external]), reason);
        }
        reject(hourly, /requires a TimeRange/, {...window, logical: 'String'});
        reject(hourly, /requires a TimeRange/, {...window, nullable: true});
        reject(hourly.replace('in_range(k.ts', 'in_range(k.res_id'), /requires an Instant column/);
        reject(hourly.replace('::Lsw', '::Bogus'), /unknown canonical value Bogus.*device_class/);
        reject(hourly.replace('::Hour', '::Bogus'), /expected a declared enum variant/);
        reject(hourly.replace('time_bucket(k.ts', 'time_bucket(k.res_id'), /time operation requires an Instant/);
        reject(onu.replace('allow_none(dev)', 'dev'), /Optional identity requires allow_none or deny_none/);
        reject(onu.replace('device_name: dev.name', 'device_name: k.res_id'), /Grouped projection requires/);
        reject(onu.replace('DegreesCelsius(40)', '40'), /requires unit DegreesCelsius/);
        reject(onu.replace('DegreesCelsius(40)', 'Dbm(40)'), /cannot compare DegreesCelsius with Dbm/);
        reject(onu.replace('Dbm(-1.77)', 'DegreesCelsius(-1.77)'), /cannot compare Dbm with DegreesCelsius/);
    } finally {
        await bridge.close();
    }
}
