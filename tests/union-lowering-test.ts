import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { check } from '../packages/dari-core/src/index.ts';
import { openModel } from '../packages/dari-model/src/telora-model.ts';
import { dariHost } from '../packages/dari-model/src/dari-host.ts';

// End-to-end verification of model-side AbstractUnion lowering (no JS abstract-union.ts).
// Covers fit_to_view(), distinct(), pivot(), single-branch constant pruning,
// inline union_all! branch filters, reverse exists / !exists, selectUniquePeer,
// union count(), and incoming optional joins across Sqlite and Uql dialects.
const wasmUrl = new URL('../../lab-ontology/dist/ontology_ic.wasm', import.meta.url);
if (!existsSync(wasmUrl)) {
  console.log('union-lowering-test skipped (ontology_ic.wasm not built)');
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
          from(ic::CURRENT_ALARM as a)
          |> filter(in_range(a.occur_utc, window))
          |> connect(deny_none(a->main_device) as d)
          |> group_by(d)
          |> project({device_id: d.device_id, device: d.name, kind: d.resource_domain, alarms: count()})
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
          from(ic::ALL_DEVICES as d)
          |> project({id: d.device_id, name: d.name, kind: d.resource_domain})
          |> order_by(asc($.id)) |> fit_to_view()
        };
        answer tree! { Answer [Table(data = rows)] };
      `, bridge.model, contextOptions));

      // 3. Single-branch constant pruning + order_by + fit_to_view()
      assert.ok(check(`
        data rows = query! {
          from(ic::ALL_DEVICES as d)
          |> filter(d.resource_domain == ic::ResourceDomain::NetworkDevice)
          |> project({id: d.device_id, name: d.name})
          |> order_by(asc($.id)) |> fit_to_view()
        };
        answer tree! { Answer [Table(data = rows)] };
      `, bridge.model, contextOptions));

      // 4. AbstractDevice::ALL + distinct() + order_by + fit_to_view()
      assert.ok(check(`
        data rows = query! {
          from(ic::ALL_DEVICES as d)
          |> project({kind: d.resource_domain})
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
          from(ic::DEVICE_CPU_SAMPLES as s)
          |> filter(in_range(s.ts, window))
          |> group_by({device: s.name, hour: time_bucket(s.ts, BucketUnit::Hour, ctx.tz)})
          |> project({device: $.device, hour: $.hour, cpu: avg(s.cpu_usage)})
          |> pivot({index: $.hour, columns: $.device, values: $.cpu, max_columns: 10, rank_columns: [desc(window_measure($.cpu)), asc($.device)]})
          |> fit_to_view()
        };
        answer tree! { Answer [LineChart(data = series)] };
      `, bridge.model, contextOptions));

      // 6. Reverse exists, !exists, and direct union count()
      assert.ok(check(`
        data ctx = context! { now: Context::Now, tz: Context::ClientTz };
        data window = rolling_range(ctx.now, days(7));
        data n = query! {
          from(ic::CURRENT_ALARM as a)
          |> filter(in_range(a.occur_utc, window))
          |> filter(exists(a->main_device as d, d.resource_domain == ic::ResourceDomain::NetworkDevice))
          |> count()
        };
        data m = query! {
          from(ic::CURRENT_ALARM as a)
          |> filter(in_range(a.occur_utc, window))
          |> filter(!exists(a->main_device))
          |> count()
        };
        data all_dev = query! {
          from(ic::ALL_DEVICES as d) |> count()
        };
        answer tree! { Answer [UseValue(ref = n), " / ", UseValue(ref = m), " / ", UseValue(ref = all_dev)] };
      `, bridge.model, contextOptions));

      // 7. Inline union_all! with member-specific branchFilters + fit_to_view()
      assert.ok(check(`
        data rows = query! {
          union_all!(ic::AbstractDevice, [
            from(ic::NETWORK_DEVICE as n) |> filter(contains(n.name, "SW")),
            from(ic::STORAGE_DEVICE as s) |> filter(contains(s.name, "存储"))
          ] as d)
          |> project({id: d.device_id, name: d.name, kind: d.resource_domain})
          |> order_by(asc($.kind), asc($.id)) |> fit_to_view()
        };
        answer tree! { Answer [Table(data = rows)] };
      `, bridge.model, contextOptions));

      // 8. selectUniquePeer (incoming unique peer collapsed to semi-join) + fit_to_view()
      assert.ok(check(`
        data ctx = context! { now: Context::Now, tz: Context::ClientTz };
        data window = rolling_range(ctx.now, days(7));
        data rows = query! {
          from(ic::CURRENT_ALARM as a)
          |> filter(in_range(a.occur_utc, window))
          |> connect(deny_none(a->main_device) as d)
          |> filter(d.resource_domain == ic::ResourceDomain::NetworkDevice)
          |> project({csn: a.alarm_sequence_number})
          |> order_by(asc($.csn)) |> fit_to_view()
        };
        answer tree! { Answer [Table(data = rows)] };
      `, bridge.model, contextOptions));

      // Null extension must happen once, outside the union of matching rows.
      let sql = '';
      check(`
        data u = query! { from_union!(ic::AbstractDevice, ic::ALL_DEVICES) };
        data r = query! {
          from(ic::CURRENT_ALARM as a)
          |> connect(allow_none(a->main_device), u as dev)
          |> project({id: a.alarm_sequence_number, device:dev.name})
          |> order_by(asc($.id)) |> top(5)
        };
        answer tree! { Answer [Table(data = r)] };
      `, {...bridge.model, check_type(intent,input) {
        const checked=bridge.model.check_type(intent,input);
        sql=bridge.bind(checked.plan,[]).sql;
        return checked;
      }}, contextOptions);
      // Count the outer union lookup independently of member-local joins.
      assert.equal(sql.match(/LEFT JOIN __rel_\d+ AS r/g)?.length,1);
      assert.match(sql,/UNION ALL[\s\S]+LEFT JOIN/);
    } finally {
      await bridge.close();
    }
  }
  console.log('Model-side AbstractUnion lowering tests (Sqlite + Uql) passed');
}
