import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { check, analyze } from '../packages/dari-core/src/index.ts';
import { openModel } from '../packages/dari-model/src/telora-model.ts';
import { dariHost } from '../packages/dari-model/src/dari-host.ts';

// End-to-end verification of model-side AbstractUnion lowering (no JS abstract-union.ts).
// Covers fit_to_view(), distinct(), pivot(), single-branch constant pruning,
// inline union_all! branch filters, reverse exists / !exists, selectUniquePeer,
// union count(), and incoming allow_none rejection across Sqlite and Uql dialects.
const wasmUrl = new URL('../../lab-ontology/dist/ic-model.wasm', import.meta.url);
if (!existsSync(wasmUrl)) {
  console.log('union-lowering-test skipped (ic-model.wasm not built)');
} else {
  const contextOptions = {
    host: dariHost,
    contextContractId: 'ctx',
    contextType: {
      kind: 'schema' as const,
      fields: {
        epochMillis: { kind: 'scalar' as const, name: 'Instant' },
        timeZone: { kind: 'option' as const, inner: { kind: 'scalar' as const, name: 'String' } },
      },
    },
  };

  for (const dialect of ['Sqlite', 'Uql'] as const) {
    const bridge = await openModel(wasmUrl.pathname, dialect);
    try {
      // 1. D4-001 original pattern (session-8242fc26): connect union + group_by(d) + fit_to_view()
      const d4 = check(`
        data ctx = context! { now: Context::Now, tz: Context::ClientTz };
        data window = rolling_range(ctx.now, days(7));
        data hit = query! {
          from(ic::CurrentAlarm::SOURCE as a)
          |> filter(in_range(a.alarm_occur_utc_raw, window))
          |> connect(deny_none(a->main_device) as d)
          |> group_by(d)
          |> project({device_id: d.device_id, device: d.name, kind: d.resource_kind, alarms: count()})
        };
        data per_device = query! {
          hit |> order_by(desc($.alarms), asc($.device), asc($.device_id)) |> fit_to_view()
        };
        answer tree! { Answer [Table(data = per_device)] };
      `, bridge.model, contextOptions);
      assert.ok(d4);

      // 2. Direct AbstractDevice::ALL + order_by + fit_to_view()
      assert.ok(check(`
        data rows = query! {
          from(ic::AbstractDevice::ALL as d)
          |> project({id: d.device_id, name: d.name, kind: d.resource_kind})
          |> order_by(asc($.id)) |> fit_to_view()
        };
        answer tree! { Answer [Table(data = rows)] };
      `, bridge.model, contextOptions));

      // 3. Single-branch constant pruning + order_by + fit_to_view()
      assert.ok(check(`
        data rows = query! {
          from(ic::AbstractDevice::ALL as d)
          |> filter(d.resource_kind == ic::ResourceKind::NetworkDevice)
          |> project({id: d.device_id, name: d.name})
          |> order_by(asc($.id)) |> fit_to_view()
        };
        answer tree! { Answer [Table(data = rows)] };
      `, bridge.model, contextOptions));

      // 4. AbstractDevice::ALL + distinct() + order_by + fit_to_view()
      assert.ok(check(`
        data rows = query! {
          from(ic::AbstractDevice::ALL as d)
          |> project({kind: d.resource_kind})
          |> distinct()
          |> order_by(asc($.kind)) |> fit_to_view()
        };
        answer tree! { Answer [Table(data = rows)] };
      `, bridge.model, contextOptions));

      // 5. DeviceCpuSample::ALL + group_by + pivot()
      assert.ok(check(`
        data ctx = context! { now: Context::Now, tz: Context::ClientTz };
        data window = rolling_range(ctx.now, days(1));
        data series = query! {
          from(ic::DeviceCpuSample::ALL as s)
          |> filter(in_range(s.ts, window))
          |> group_by({device: s.name, hour: time_bucket(s.ts, BucketUnit::Hour, ctx.tz)})
          |> project({device: $.device, hour: $.hour, cpu: avg(s.cpu_usage)})
          |> pivot({index: $.hour, columns: $.device, values: $.cpu, max_rows: 48, max_columns: 12, rank_columns: [desc(window_measure($.cpu)), asc($.device)]})
        };
        answer tree! { Answer [LineChart(data = series)] };
      `, bridge.model, contextOptions));

      // 6. Reverse exists, !exists, and direct union count()
      assert.ok(check(`
        data ctx = context! { now: Context::Now, tz: Context::ClientTz };
        data window = rolling_range(ctx.now, days(7));
        data n = query! {
          from(ic::CurrentAlarm::SOURCE as a)
          |> filter(in_range(a.alarm_occur_utc_raw, window))
          |> filter(exists(a->main_device as d, d.resource_kind == ic::ResourceKind::NetworkDevice))
          |> count()
        };
        data m = query! {
          from(ic::CurrentAlarm::SOURCE as a)
          |> filter(in_range(a.alarm_occur_utc_raw, window))
          |> filter(!exists(a->main_device))
          |> count()
        };
        data all_dev = query! {
          from(ic::AbstractDevice::ALL as d) |> count()
        };
        answer tree! { Answer [UseValue(ref = n), " / ", UseValue(ref = m), " / ", UseValue(ref = all_dev)] };
      `, bridge.model, contextOptions));

      // 7. Inline union_all! with member-specific branchFilters + fit_to_view()
      assert.ok(check(`
        data rows = query! {
          union_all!(ic::AbstractDevice, [
            from(ic::NetworkDevice::SOURCE as n) |> filter(contains(n.device_name, "SW")),
            from(ic::StorageDevice::SOURCE as s) |> filter(contains(s.name, "存储"))
          ] as d)
          |> project({id: d.device_id, name: d.name, kind: d.resource_kind})
          |> order_by(asc($.kind), asc($.id)) |> fit_to_view()
        };
        answer tree! { Answer [Table(data = rows)] };
      `, bridge.model, contextOptions));

      // 8. selectUniquePeer (incoming unique peer collapsed to semi-join) + fit_to_view()
      assert.ok(check(`
        data ctx = context! { now: Context::Now, tz: Context::ClientTz };
        data window = rolling_range(ctx.now, days(7));
        data rows = query! {
          from(ic::CurrentAlarm::SOURCE as a)
          |> filter(in_range(a.alarm_occur_utc_raw, window))
          |> connect(deny_none(a->main_device) as d)
          |> filter(d.resource_kind == ic::ResourceKind::NetworkDevice)
          |> project({csn: a.alarm_csn})
          |> order_by(asc($.csn)) |> fit_to_view()
        };
        answer tree! { Answer [Table(data = rows)] };
      `, bridge.model, contextOptions));

      // 9. Incoming allow_none rejected by model with structured abstract-union diagnostic
      const denied = analyze(`
        data u = query! { from_union!(ic::AbstractDevice, ic::AbstractDevice::ALL) };
        data r = query! {
          from(ic::CurrentAlarm::SOURCE as a)
          |> connect(allow_none(a->main_device), u as dev)
          |> project({id: a.alarm_csn})
        };
        answer tree! { Answer [Table(data = r)] };
      `, bridge.model, contextOptions);
      assert.equal(denied.diagnostics[0].code, 'abstract-union');
      assert.match(denied.diagnostics[0].suggestion ?? '', /做差.*!exists/);
    } finally {
      await bridge.close();
    }
  }
  console.log('Model-side AbstractUnion lowering tests (Sqlite + Uql) passed');
}
