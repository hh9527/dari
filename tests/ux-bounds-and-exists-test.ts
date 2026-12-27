import {fixtureProgram} from '../packages/dari-core/src/testing/model.ts';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { check } from '@local/dari-core';
import {compile,resolve,closeTestModel} from './support.ts';
import {openModel} from './legacy-model.ts';
import {dariHost} from '@local/dari-model';

const wasmPath = process.argv[2] ?? fileURLToPath(new URL('../../lab-ontology/dist/ontology_ic.wasm', import.meta.url));
assert.ok(existsSync(wasmPath), 'Expected built ontology_ic.wasm');

const contextOptions = {
  host: dariHost,
  contextContractId: 'test-ctx',
  contextType: {
    kind: 'schema' as const,
    fields: {
      epochMillis: { kind: 'scalar' as const, name: 'Instant' },
      timeZone: { kind: 'option' as const, inner: { kind: 'scalar' as const, name: 'String' } },
    },
  },
};
const bridge = await openModel(wasmPath, 'Sqlite');
try {
  // 1. Bounds: unified 100 rows / 10 lines across static components and pivot defaults
  check(`
    data rows = query! {
      from(ic::NETWORK_DEVICE as d)
      |> project({ id: d.id, name: d.name })
      |> order_by(asc($.id))
      |> top(100)
    };
    answer tree! { Answer [Table(data = rows)] };
  `, bridge.model, { host: dariHost });

  assert.throws(() => check(`
    data rows = query! {
      from(ic::NETWORK_DEVICE as d)
      |> project({ id: d.id, name: d.name })
      |> order_by(asc($.id))
      |> top(101)
    };
    answer tree! { Answer [Table(data = rows)] };
  `, bridge.model, { host: dariHost }), /fit_to_view/);

  // The remote row budget and component display bounds are independently checked.
  assert.throws(() => check(`
    data rows = query! {
      from(ic::NETWORK_DEVICE as d)
      |> project({ id: d.id, name: d.name })
    };
    answer tree! { Answer [Table(data = rows)] };
  `, bridge.model, { host: dariHost }), (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    assert.match(message, /有限视界[\s\S]*fit_to_view[\s\S]*top\(n\)/);
    assert.ok(message.includes(`${bridge.contract.default_max_rows} 行以内`),message);
    assert.ok(!/\b500\b/.test(message), `Unexpected stale 500 in diagnostic: ${message}`);
    return true;
  });

  // dari-core query-bound diagnostic when model returns unbounded maxRows
  const sampleBounded = check(`
    data rows = query! {
      from(ic::NETWORK_DEVICE as d)
      |> project({ id: d.id, name: d.name })
      |> order_by(asc($.id))
      |> top(1)
    };
    answer tree! { Answer [Table(data = rows)] };
  `, bridge.model, { host: dariHost });
  const sampleShape = sampleBounded.bindings.get('rows')?.result;
  assert.ok(sampleShape);
  let unboundedRequests = 0;
  const unboundedModel = {
    ...bridge.model,
    compileProgram:fixtureProgram,
    compileSurface(...args: Parameters<import('../packages/dari-core/src/model.ts').SurfaceCheck>) {
      unboundedRequests++;
      const [ast] = args;
      assert.deepEqual(ast.steps.map((step: {name:string}) => step.name), ['project']);
      return {
        dependencies: [], parameters: [], references: [],
        shape: {element: sampleShape.element, container: 'table' as const, maxRows: undefined, plan: null,
          receipt: {contractId:bridge.model.contractId,inputDigest:JSON.stringify(ast),consumedStepIds:['project']}}
      };
    },
  };
  assert.throws(() => check(`
    data rows = query! {
      from(ic::NETWORK_DEVICE as d)
      |> project({ id: d.id, name: d.name })
    };
    answer tree! { Answer [Table(data = rows)] };
  `, unboundedModel, { host: dariHost }), /Remote execution requires a proven result bound \(unbounded\)[\s\S]*有限视界[\s\S]*n <= 100[\s\S]*线数 <= 10、点数 <= 100/);

  assert.equal(unboundedRequests,1);

  check(`
    data ctx = context! { now: Context::Now, tz: Context::ClientTz };
    data window = rolling_range(ctx.now, days(1));
    data series = query! {
      from(ic::NETWORK_DEVICE_KPI as k)
      |> filter(in_range(k.ts, window))
      |> connect(deny_none(k->device) as d)
      |> group_by({ hour: deny_none(fixed_bucket(k.ts, window.start, hours(1), 24)), dev: d })
      |> project({ hour: $.hour, dev: d.id, cpu: avg(k.cpu_usage) })
      |> pivot({ index: $.hour, columns: $.dev, values: $.cpu, max_columns: 10, rank_columns: [desc(window_measure($.cpu)), asc($.dev)] })
    };
    answer tree! { Answer [LineChart(data = series), Table(data = series)] };
  `, bridge.model, contextOptions);

  // Static pivot defaults max_rows to 100 and max_columns to 10 when omitted
  const defaultedPivot = check(`
    data ctx = context! { now: Context::Now, tz: Context::ClientTz };
    data window = rolling_range(ctx.now, days(1));
    data series = query! {
      from(ic::NETWORK_DEVICE_KPI as k)
      |> filter(in_range(k.ts, window))
      |> connect(deny_none(k->device) as d)
      |> group_by({ hour: deny_none(fixed_bucket(k.ts, window.start, hours(1), 24)), dev: d })
      |> project({ hour: $.hour, dev: d.id, cpu: avg(k.cpu_usage) })
      |> pivot({ index: $.hour, columns: $.dev, values: $.cpu, rank_columns: [desc(window_measure($.cpu)), asc($.dev)] })
    };
    answer tree! { Answer [LineChart(data = series), Table(data = series)] };
  `, bridge.model, contextOptions);
  assert.equal(defaultedPivot.bindings.get('series')?.pivot?.max_rows, 100);
  assert.equal(defaultedPivot.bindings.get('series')?.pivot?.max_columns, 10);

  assert.throws(() => check(`
    data ctx = context! { now: Context::Now, tz: Context::ClientTz };
    data window = rolling_range(ctx.now, days(1));
    data series = query! {
      from(ic::NETWORK_DEVICE_KPI as k)
      |> filter(in_range(k.ts, window))
      |> connect(deny_none(k->device) as d)
      |> group_by({ hour: time_bucket(k.ts, BucketUnit::Hour, ctx.tz), dev: d })
      |> project({ hour: $.hour, dev: d.id, cpu: avg(k.cpu_usage) })
      |> pivot({ index: $.hour, columns: $.dev, values: $.cpu, max_columns: 11, rank_columns: [desc(window_measure($.cpu)), asc($.dev)] })
    };
    answer tree! { Answer [LineChart(data = series)] };
  `, bridge.model, contextOptions), /10/);

  assert.throws(() => check(`
    data ctx = context! { now: Context::Now, tz: Context::ClientTz };
    data window = rolling_range(ctx.now, days(1));
    data series = query! {
      from(ic::NETWORK_DEVICE_KPI as k)
      |> filter(in_range(k.ts, window))
      |> connect(deny_none(k->device) as d)
      |> group_by({ hour: time_bucket(k.ts, BucketUnit::Hour, ctx.tz), dev: d })
      |> project({ hour: $.hour, dev: d.id, cpu: avg(k.cpu_usage) })
      |> pivot({ index: $.hour, columns: $.dev, values: $.cpu, max_rows: 101, max_columns: 5 })
    };
    answer tree! { Answer [LineChart(data = series)] };
  `, bridge.model, contextOptions), /does not accept max_rows/);

  // 2. Self-data value_labels with Viewport (fit_to_view), Option(String), and repeated consistent keys
  const selfLabelProg = compile(`
    data rows = query! {
      from(ic::NETWORK_DEVICE as d)
      |> project({ id: d.id, name: d.name, ip: d.ip_address })
      |> order_by(asc($.id))
      |> fit_to_view()
    };
    answer tree! {
      Answer [
        Table(data = rows, spec = {
          columns: [$.id, $.ip],
          value_labels: { id: $.id.lookup!(rows, ["name", "ip"]) }
        })
      ]
    };
  `);
  assert.ok(selfLabelProg);

  const mockSelfModel = {
    ...bridge.model,
    execute(_plan: unknown, _params: unknown[], _includeTotal?: boolean, viewport?: { limit: number; offset: number }) {
      const all = [
        { id: 'd1', name: 'Core-1', ip: '10.0.0.1' },
        { id: 'd1', name: 'Core-1', ip: '10.0.0.1' },
        { id: 'd2', name: 'Edge-1', ip: null },
      ];
      const slice = viewport ? all.slice(viewport.offset, viewport.offset + viewport.limit) : all;
      return {
        rows: slice,
        columns: [
          { name: 'id', type: 'String', nullable: false },
          { name: 'name', type: 'String', nullable: false },
          { name: 'ip', type: 'String', nullable: true },
        ],
        max_rows: viewport ? viewport.limit : all.length,
        ...(viewport ? { total: all.length } : {}),
      };
    },
  };
  const selfOut = await resolve(selfLabelProg, {}, { model: mockSelfModel });
  assert.match(selfOut.answer, /Core-1 \/ 10\.0\.0\.1/);
  assert.match(selfOut.answer, /Edge-1/);

  // 3. Actionable syntax and group_by diagnostics
  assert.throws(
    () => check('data x = unwrap_or(None, 0); answer tree! { Answer [] };', bridge.model, { host: dariHost }),
    /\|> unwrap_or\(/,
  );
  assert.throws(() => check(`
    data rows = query! {
      from(ic::NETWORK_DEVICE as d)
      |> group_by(allow_none({ a: d.name, b: d.manufacturer }))
      |> project({ a: $.a, b: $.b, n: count() })
      |> order_by(desc($.n))
      |> top(5)
    };
    answer tree! { Answer [Table(data = rows)] };
  `, bridge.model, { host: dariHost }), /平铺写出|普通分组/);

  // 4. connect(a->role) allowed AFTER filter(exists(right)) / filter(!exists(right))
  //    and right projecting site_id does NOT pollute d's identity match!
  for (const [label, expr, policy] of [
    ['exists + deny_none', 'exists(right)', 'deny_none'],
    ['!exists + deny_none', '!exists(right)', 'deny_none'],
    ['exists + allow_none', 'exists(right)', 'allow_none'],
  ] as const) {
    const prog = check(`
      data right = query! {
        from(ic::NETWORK_DEVICE as rd)
        |> connect(deny_none(rd->site) as rs)
        |> project({ id: rd.id, site_id: rs.id })
      };
      data rows = query! {
        from(ic::NETWORK_DEVICE as d)
        |> filter(${expr})
        |> connect(${policy}(d->site) as s)
        |> project({ id: d.id, name: d.name, site: s.site_name })
        |> order_by(asc($.id))
        |> top(10)
      };
      answer tree! { Answer [Table(data = rows)] };
    `, bridge.model, { host: dariHost });
    assert.ok(prog, label);
    const sqlText = bridge.bind(prog.bindings.get('rows')!.modelPlan, []).sql;
    assert.match(sqlText, expr.startsWith('!') ? /NOT (?:IN|EXISTS)\b/i : /\b(?:IN|EXISTS)\b/i, `${label}: expected semi/anti join predicate in SQL`);
    assert.match(sqlText, /l\."(?:evidence_\d+|anchor)_id".*r\."id"/i, `${label}: expected match strictly on device id`);
    assert.doesNotMatch(sqlText, /site_id/i.test(sqlText) ? /l\."[^"]*site_id[^"]*"/i : /$^/, `${label}: site_id must not be matched in identity join`);
  }

  console.log('UX bounds, self-data lookup!, diagnostics, and connect-after-exists tests passed');
} finally {
  await bridge.close();
}

await closeTestModel();
