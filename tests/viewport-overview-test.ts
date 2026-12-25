import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { analyze, check, resolve, resolveWidgetViewport } from '@local/dari-core';
import { createIntegration } from '@local/dari-model';

const wasmPath = process.argv[2] ?? fileURLToPath(new URL('../../lab-ontology/dist/ontology_ic.wasm', import.meta.url));
assert.ok(existsSync(wasmPath), 'Expected built ontology_ic.wasm');

const dir = mkdtempSync(join(tmpdir(), 'dari-overview-'));
const dbPath = join(dir, 'test.sqlite');

const db = new DatabaseSync(dbPath);
db.exec(`
  CREATE TABLE "NetworkDeviceKPI" (
    "cpuUsage" REAL,
    "memUsage" REAL,
    "resId" TEXT NOT NULL,
    "deviceName" TEXT NOT NULL,
    "parentId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "ts" TEXT NOT NULL
  ) STRICT;
  CREATE TABLE "PonDeviceOnuKPI" (
    "ifInBandRate" REAL,
    "resId" TEXT NOT NULL,
    "cpuUsage" REAL,
    "downBipError" INTEGER,
    "hwGponOntOpticsOltRxOntPower" REAL,
    "ifHCInOctetsSpeed" REAL,
    "ifHCOutOctetsSpeed" REAL,
    "ifOutBandRate" REAL,
    "memUsage" REAL,
    "onuHwOpticsRxPower" REAL,
    "onuHwOpticsTxPower" REAL,
    "onuhwOpticsTemperature" REAL,
    "parentId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "temperature" REAL,
    "tenantId" TEXT NOT NULL,
    "ts" TEXT NOT NULL
  ) STRICT;
`);

const baseMs = Date.parse('2026-12-01T00:00:00.000Z');
const insKpi = db.prepare('INSERT INTO "NetworkDeviceKPI" VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
// 240 timestamps for dev-0 (single-series), plus 150 timestamps for dev-1..dev-4 (multi-series pivot)
for (let i = 0; i < 240; i++) {
  const ts = new Date(baseMs + i * 300_000).toISOString();
  const cpu = i === 180 ? 96.5 : 20 + (i % 30);
  insKpi.run(cpu, 45 + (i % 20), 'dev-0', 'Core-0', 'p-0', 'proj', 't1', ts);
}
for (let i = 0; i < 150; i++) {
  const ts = new Date(baseMs + i * 600_000).toISOString();
  for (let d = 1; d <= 4; d++) {
    insKpi.run(d * 15 + (i % 10), 50, `dev-${d}`, `Edge-${d}`, `p-${d}`, 'proj', 't1', ts);
  }
}
// 80 devices at one timestamp for ranked BarChart
const barTs = new Date(baseMs + 500 * 600_000).toISOString();
for (let i = 0; i < 80; i++) {
  insKpi.run(10 + i * 0.9, 50, `bar-${String(i).padStart(2, '0')}`, `Bar-${i}`, 'p-b', 'proj', 't1', barTs);
}
// 145 devices at one timestamp for category-axis LineChart & BarChart overflow tests
const catTs = new Date(baseMs + 600 * 600_000).toISOString();
for (let i = 0; i < 145; i++) {
  insKpi.run(5 + (i % 90), 50, `cat-${String(i).padStart(3, '0')}`, `Cat-${String(i).padStart(3, '0')}`, 'p-c', 'proj', 't1', catTs);
}
// 150 negative optical power points
const insOnu = db.prepare('INSERT INTO "PonDeviceOnuKPI" (resId, parentId, projectId, tenantId, ts, onuHwOpticsRxPower) VALUES (?, ?, ?, ?, ?, ?)');
for (let i = 0; i < 150; i++) {
  const ts = new Date(baseMs + i * 300_000).toISOString();
  insOnu.run('onu-1', 'olt-1', 'proj', 't1', ts, -12 + (i % 9));
}
db.close();

const integration = await createIntegration({ model: wasmPath, database: dbPath, dialect: 'Sqlite' });
try {
  // 1. Single-series time-series fit_to_view(): initial unzoomed right-anchored 100-pt sliding window + zoom to overview/sub-window + Report SVG
  const singleSrc = `
    data trend = query! {
      from(ic::NETWORK_DEVICE_KPI as k)
      |> filter(k.res_id == ic::NetworkDeviceById("dev-0"))
      |> project({ ts: k.ts, cpu: k.cpu_usage })
      |> order_by(asc($.ts))
      |> fit_to_view()
    };
    report rep = tree! {
      Report(title = "趋势报告") [
        LineChart(data = trend, spec = { x: $.ts, value: $.cpu, title: "Core-0 CPU" })
      ]
    };
    answer tree! {
      Answer [
        LineChart(data = trend, spec = { x: $.ts, value: $.cpu, title: "Core-0 CPU" }),
        UseReport(ref = rep)
      ]
    };
  `;
  const p1 = check(singleSrc, integration.checker, integration.options);
  const r1 = await resolve(p1, {}, { model: integration.executor, contextContractId: integration.options.contextContractId, interactiveAnswer: true });
  const w1 = r1.answerWidgets![0];
  assert.equal(w1.component, 'chart');
  assert.equal(w1.interactive, 'viewport');
  assert.equal(w1.hasOverview, true);
  assert.equal(w1.total, 240);
  assert.equal(w1.offset, 140);
  assert.equal(w1.windowSize, 100);
  assert.equal(w1.fetched, 100);
  assert.equal(w1.chartPayload?.viewGranularity, 'detail');
  assert.equal(w1.chartPayload?.overview?.mode, 'envelope');
  assert.equal(w1.chartPayload?.overview?.windowOffset, 140);
  assert.equal(w1.chartPayload?.overview?.windowSize, 100);
  assert.equal(w1.chartPayload?.dataRows.length, 100);
  assert.equal(w1.chartPayload?.overview?.globalProfile?.buckets.length, 80);
  assert.match(w1.summary, /共 240 条，展示第 141–240 条/);
  assert.ok(r1.answerHtml.includes('data-has-overview="true"'));
  // Spike 96.5% MUST survive inside globalProfile!
  assert.ok(w1.chartPayload!.overview!.globalProfile!.buckets.some((b) => (b.max ?? 0) >= 96));

  // Zoom out to full 240 points -> 80-bucket overview
  const fullOv = await resolveWidgetViewport(p1, {}, { model: integration.executor, contextContractId: integration.options.contextContractId, widgetId: 'chart-1', offset: 0, windowSize: 240 });
  assert.equal(fullOv.chartPayload?.viewGranularity, 'overview');
  assert.equal(fullOv.chartPayload?.dataRows.length, 80);
  assert.match(fullOv.summary, /共 240 点，按 80 桶聚合展示/);

  // Zoom in to 60 points -> exact detail rows
  const detailSlice = await resolveWidgetViewport(p1, {}, { model: integration.executor, contextContractId: integration.options.contextContractId, widgetId: 'chart-1', offset: 40, windowSize: 60 });
  assert.equal(detailSlice.hasOverview, true);
  assert.equal(detailSlice.chartPayload?.viewGranularity, 'detail');
  assert.equal(detailSlice.fetched, 60);
  assert.equal(detailSlice.chartPayload?.dataRows.length, 60);
  assert.match(detailSlice.summary, /共 240 条，展示第 41–100 条/);

  // Zoom out to 160 points -> sub-window 80-bucket overview
  const subOv = await resolveWidgetViewport(p1, {}, { model: integration.executor, contextContractId: integration.options.contextContractId, widgetId: 'chart-1', offset: 20, windowSize: 160 });
  assert.equal(subOv.chartPayload?.viewGranularity, 'overview');
  assert.equal(subOv.chartPayload?.dataRows.length, 80);
  assert.match(subOv.summary, /第 21–180 点，按 80 桶聚合展示/);

  // Report static SVG contains envelope sampling annotation
  assert.ok(r1.artifacts['rep.html'].includes('共 240 点，按 80 桶聚合展示'));

  // 2. Multi-series pivot({ ..., max_columns: 3, rank_columns }) |> fit_to_view()
  const pivotSrc = `
    data series = query! {
      from(ic::NETWORK_DEVICE_KPI as k)
      |> filter(k.res_id != ic::NetworkDeviceById("dev-0") && !starts_with(k.device_name, "Bar-") && !starts_with(k.device_name, "Cat-"))
      |> group_by({ ts: k.ts, dev: k.res_id })
      |> project({ ts: $.ts, dev: $.dev, cpu: avg(k.cpu_usage) })
      |> pivot({
        index: $.ts,
        columns: $.dev,
        values: $.cpu,
        max_columns: 3,
        rank_columns: [desc(window_measure($.cpu)), asc($.dev)]
      })
      |> fit_to_view()
    };
    answer tree! {
      Answer [
        LineChart(data = series, spec = { title: "Top 3 设备 CPU 趋势" })
      ]
    };
  `;
  const unranked = pivotSrc.replace(/max_columns: 3,\s+rank_columns: \[.*\]/, 'max_columns: 2');
  function columnFailure(source:string, expected:number|undefined) {
    const bounds:(number|undefined)[]=[];
    const {diagnostics}=analyze(source,{...integration.checker,compileSurface(...args){
      const result=integration.checker.compileSurface!(...args);
      bounds.push(result.shape.pivotColumnBound);
      return result;
    }},integration.options);
    assert.deepEqual(bounds,[expected]);
    assert.deepEqual(diagnostics.map(d=>d.code),['pivot-column-bound'],JSON.stringify(diagnostics));
    assert.match(diagnostics[0].message,/max_columns \(2\)/);
  }
  columnFailure(unranked,undefined);
  const bounded = unranked.replace(/filter\(.*\)/, 'filter(k.res_id == ic::NetworkDeviceById("dev-1") || k.res_id == ic::NetworkDeviceById("dev-2"))');
  const boundedPlan = check(bounded, {
    ...integration.checker,
    compileSurface(...args) {
      const result = integration.checker.compileSurface!(...args);
      const checked = result.shape;
      assert.equal(checked.pivotColumnBound, 2, `Expected proof for both filtered devices from ${wasmPath}`);
      assert.equal(checked.pivotIndexBound, undefined);
      return result;
    },
  }, integration.options);
  const boundedResult = await resolve(boundedPlan, {}, {
    model: integration.executor, contextContractId: integration.options.contextContractId, interactiveAnswer: true,
  });
  const boundedSeries = boundedResult.answerWidgets![0].chartPayload?.option?.series as {name: string}[];
  assert.deepEqual(boundedSeries.map(item => item.name).sort(), ['dev-1', 'dev-2']);
  const tooMany = bounded.replace('"dev-2"))', '"dev-2") || k.res_id == ic::NetworkDeviceById("dev-3"))');
  columnFailure(tooMany,3);
  const overflow = check(unranked, {
    ...integration.checker,
    compileSurface(...args) {
      // Simulate a faulty model certifying two columns even for the display request.
      const [ast,env,origins]=args;
      const result = integration.checker.compileSurface!(ast,env,origins);
      const shape={...result.shape,pivotColumnBound:2};
      return {...result,shape,validateDisplay:()=>shape};
    },
  }, integration.options);
  await assert.rejects(
    resolve(overflow, {}, { model: integration.executor, contextContractId: integration.options.contextContractId, interactiveAnswer: true }),
    { message: /^SubmitFailed\n[\s\S]*L2:19 \[series\]: Pivot (?:overview )?columns exceed max_columns \(2\)[\s\S]*修复建议：.*rank_columns/ }
  );
  const priority = '[desc(window_measure($.cpu)), asc($.dev)]';
  const rankedQuery = (limit?:number) => `query! {
      from(ic::NETWORK_DEVICE_KPI as k)
      |> filter(starts_with(k.device_name, "Bar-") && in_range(k.ts, window))
      |> group_by({ ts: deny_none(fixed_bucket(k.ts, window.start, days(1), 10)), dev: k.res_id })
      |> project({ ts: $.ts, dev: $.dev, cpu: avg(k.cpu_usage) })
      |> pivot({index: $.ts, columns: $.dev, values: $.cpu${limit===undefined?'':`, max_columns: ${limit}, rank_columns: ${priority}`}})
    `;
  const range = 'data window = rolling_range(Instant("2026-12-11T00:00:00Z"), days(10));';
  const plain = `${range} data series = ${rankedQuery(12)}};
    answer tree! { Answer [LineChart(data = series), Table(data = series)] };`;
  const compile = (source:string) => check(source, integration.checker, integration.options);
  const render = (program:ReturnType<typeof compile>) => resolve(program, {}, {
    model: integration.executor, contextContractId: integration.options.contextContractId, interactiveAnswer: true,
  });
  assert.throws(() => compile(plain), /Pivot requires a proven column bound within max_columns \(10\)/);
  const conflicting = 'fit_to_view({columns: [desc(first_last_decline($.cpu)), asc($.dev)]})';
  const [conflict] = analyze(plain.replace('};\n    answer', `|> ${conflicting}};\n    answer`),integration.checker,integration.options).diagnostics;
  assert.equal(conflict.stage,'model');
  assert.equal(conflict.expression,conflicting);
  assert.match(conflict.message,/same order/);
  const adaptiveSource = `${range} data series = ${rankedQuery()} |> fit_to_view({columns: ${priority}})};
    answer tree! { Answer [LineChart(data = series)] };`;
  assert.throws(()=>compile(singleSrc.replace('fit_to_view()',`fit_to_view({columns: ${priority}})`)),/columns requires pivot/);
  assert.throws(()=>compile(adaptiveSource.replace('asc($.dev)','asc($.ts)')),/ascending column key/);
  assert.throws(()=>compile(adaptiveSource.replace('window_measure($.cpu)','window_measure($.ts)')),/score the pivot value/);
  assert.throws(()=>compile(adaptiveSource.replace('window_measure','sum')),/additive numeric metric/);
  assert.throws(()=>compile(adaptiveSource.replace('LineChart(data = series)','Table(data = series)')),/proven column bound/);
  const full = await render(compile(plain.replace('LineChart(data = series), ', '')));
  assert.match(full.answerWidgets![0].summary!, /13 列/);
  const rankedView = (businessLimit?:number, tableFirst=false) => {
    const widgets=['LineChart(data = series)'];
    if(businessLimit!==undefined)widgets.push('Table(data = series)');
    if(tableFirst)widgets.reverse();
    const program=compile(`${range}
      data series = ${rankedQuery(businessLimit)} |> fit_to_view({columns: ${priority}})};
      answer tree! { Answer [${widgets.join(', ')}] };`);
    const series=program.bindings.get('series')!;
    assert.equal(series.pivot?.max_columns,Math.min(businessLimit??10,10));
    assert.equal(series.pivot?.rank_columns,'WindowMeasureDescKeyAsc');
    assert.equal(series.type.evidence?.pivotIndexBound,10);
    assert.equal(series.viewPriority,true);
    assert.equal(series.businessSeriesLimit,businessLimit);
    if(businessLimit!==undefined){
      const complete=program.bindings.get('series#table')!;
      assert.equal(complete.pivot?.max_columns,businessLimit);
      assert.equal(complete.pivot?.rank_columns,series.pivot?.rank_columns);
      assert.equal(complete.viewport,undefined);
    }
    return render(program);
  };
  for(const tableFirst of [true,false]){
    const result = await rankedView(12,tableFirst);
    const summaries = result.answerWidgets!.map(w => w.summary).join(' ');
    assert.match(summaries, /共 12 条序列，按全窗度量降序显示前 10 条/);
    assert.match(summaries, /13 列/);
  }
  const five = await rankedView(5);
  assert.match(five.answerWidgets![1].summary!, /6 列/);
  assert.doesNotMatch(five.answerWidgets![0].summary!, /显示前/);
  const adaptive = await rankedView();
  assert.match(adaptive.answerWidgets![0].summary!, /共 80 条序列，按全窗度量降序显示前 10 条/);
  assert.match(adaptive.dataDocument, /共 80 条序列/);
  const p2 = check(pivotSrc, integration.checker, integration.options);
  const r2 = await resolve(p2, {}, { model: integration.executor, contextContractId: integration.options.contextContractId, interactiveAnswer: true });
  const w2 = r2.answerWidgets![0];
  assert.equal(w2.hasOverview, true);
  assert.equal(w2.total, 150);
  assert.equal(w2.offset, 50);
  assert.equal(w2.windowSize, 100);
  assert.equal(w2.fetched, 100);
  assert.equal(w2.chartPayload?.viewGranularity, 'detail');
  assert.equal(w2.chartPayload?.overview?.mode, 'multi_mean');
  assert.equal(w2.chartPayload?.overview?.globalProfile?.buckets.length, 80);
  assert.equal(w2.chartPayload?.dataRows.length, 300);
  const initSeriesNames = ((w2.chartPayload?.option?.series as any[]) ?? []).map((s) => s.name).sort();
  assert.deepEqual(initSeriesNames, ['dev-2', 'dev-3', 'dev-4']);

  // Zoom pivot out to full 150 timestamps -> 80-bucket multi_mean overview with identical series set
  const pvOv = await resolveWidgetViewport(p2, {}, { model: integration.executor, contextContractId: integration.options.contextContractId, widgetId: 'chart-1', offset: 0, windowSize: 150 });
  assert.equal(pvOv.chartPayload?.viewGranularity, 'overview');
  assert.equal(pvOv.chartPayload?.dataRows.length, 80);
  const ovSeriesNames = ((pvOv.chartPayload?.option?.series as any[]) ?? []).map((s) => s.name).sort();
  assert.deepEqual(ovSeriesNames, ['dev-2', 'dev-3', 'dev-4']);

  // Zoom pivot to 40 timestamps -> exact 40 timestamps × 3 devices with identical series set
  const pvDetail = await resolveWidgetViewport(p2, {}, { model: integration.executor, contextContractId: integration.options.contextContractId, widgetId: 'chart-1', offset: 30, windowSize: 40 });
  assert.equal(pvDetail.chartPayload?.viewGranularity, 'detail');
  assert.equal(pvDetail.total, 150);
  assert.equal(pvDetail.fetched, 40);
  assert.equal(pvDetail.chartPayload?.dataRows.length, 120);
  const detSeriesNames = ((pvDetail.chartPayload?.option?.series as any[]) ?? []).map((s) => s.name).sort();
  assert.deepEqual(detSeriesNames, ['dev-2', 'dev-3', 'dev-4']);

  // 3. Negative values render dashed min/max envelope lines when zoomed out to overview
  const negSrc = `
    data rx = query! {
      from(ic::PON_ONU_KPI as k)
      |> filter(k.res_id == ic::PonElementById("onu-1"))
      |> project({ ts: k.ts, power: k.receive_optical_power })
      |> order_by(asc($.ts))
      |> fit_to_view()
    };
    answer tree! {
      Answer [
        LineChart(data = rx, spec = { x: $.ts, value: $.power, title: "ONU 收光功率" })
      ]
    };
  `;
  const p3 = check(negSrc, integration.checker, integration.options);
  const r3 = await resolve(p3, {}, { model: integration.executor, contextContractId: integration.options.contextContractId, interactiveAnswer: true });
  const w3 = r3.answerWidgets![0];
  assert.equal(w3.offset, 50);
  assert.equal(w3.windowSize, 100);
  assert.equal(w3.chartPayload?.viewGranularity, 'detail');
  const negOv = await resolveWidgetViewport(p3, {}, { model: integration.executor, contextContractId: integration.options.contextContractId, widgetId: 'chart-1', offset: 0, windowSize: 150 });
  assert.equal(negOv.chartPayload?.viewGranularity, 'overview');
  const negSeries = (negOv.chartPayload?.option?.series as any[]) ?? [];
  assert.deepEqual(negSeries.map((s) => s.name), ['均值', '最大值', '最小值']);

  // 4. Ranked BarChart returns Top 20 + global profile + static Report SVG distribution strip
  const barSrc = `
    data devs = query! {
      from(ic::NETWORK_DEVICE_KPI as k)
      |> filter(starts_with(k.device_name, "Bar-"))
      |> project({ id: k.res_id, cpu: k.cpu_usage })
      |> order_by(desc($.cpu), asc($.id))
      |> fit_to_view()
    };
    report brep = tree! {
      Report(title = "排行报告") [
        BarChart(data = devs, spec = { category: $.id, value: $.cpu, title: "设备 CPU 排行" })
      ]
    };
    answer tree! {
      Answer [
        BarChart(data = devs, spec = { category: $.id, value: $.cpu, title: "设备 CPU 排行" }),
        UseReport(ref = brep)
      ]
    };
  `;
  const p4 = check(barSrc, integration.checker, integration.options);
  const r4 = await resolve(p4, {}, { model: integration.executor, contextContractId: integration.options.contextContractId, interactiveAnswer: true });
  const w4 = r4.answerWidgets![0];
  assert.equal(w4.hasOverview, true);
  assert.equal(w4.total, 80);
  assert.equal(w4.windowSize, 20);
  assert.equal(w4.fetched, 20);
  assert.equal(w4.chartPayload?.viewGranularity, 'detail');
  assert.equal(w4.chartPayload?.overview?.mode, 'bar_distribution');
  assert.equal(w4.chartPayload?.overview?.globalProfile?.buckets.length, 80);
  assert.ok(r4.artifacts['brep.html'].includes('全量 80 条分布'));

  // 5. Pivot Table still rejects fit_to_view()
  assert.throws(() => check(`
    data series = query! {
      from(ic::NETWORK_DEVICE_KPI as k)
      |> filter(k.res_id != ic::NetworkDeviceById("dev-0") && !starts_with(k.device_name, "Bar-") && !starts_with(k.device_name, "Cat-"))
      |> group_by({ ts: k.ts, dev: k.res_id })
      |> project({ ts: $.ts, dev: $.dev, cpu: avg(k.cpu_usage) })
      |> pivot({ index: $.ts, columns: $.dev, values: $.cpu, max_columns: 3, rank_columns: [desc(window_measure($.cpu)), asc($.dev)] })
      |> fit_to_view()
    };
    answer tree! { Answer [Table(data = series)] };
  `, integration.checker, integration.options), /Pivot requires a proven index bound/);

  // 6. Long-table multi-series LineChart rejects fit_to_view()
  assert.throws(() => check(`
    data long_series = query! {
      from(ic::NETWORK_DEVICE_KPI as k)
      |> filter(k.res_id != ic::NetworkDeviceById("dev-0") && !starts_with(k.device_name, "Bar-") && !starts_with(k.device_name, "Cat-"))
      |> group_by({ ts: k.ts, dev: k.res_id })
      |> project({ ts: $.ts, dev: $.dev, cpu: avg(k.cpu_usage) })
      |> order_by(asc($.dev), asc($.ts))
      |> fit_to_view()
    };
    answer tree! {
      Answer [
        LineChart(data = long_series, spec = { x: $.ts, value: $.cpu, series: $.dev, title: "多设备 CPU" })
      ]
    };
  `, integration.checker, integration.options), /does not support long-table series/);

  // 7. Empty fit_to_view() result omits hasOverview and overview payload
  const emptySrc = `
    data empty_cpu = query! {
      from(ic::NETWORK_DEVICE_KPI as k)
      |> filter(k.res_id == ic::NetworkDeviceById("dev-none"))
      |> project({ ts: k.ts, cpu: k.cpu_usage })
      |> order_by(asc($.ts))
      |> fit_to_view()
    };
    answer tree! {
      Answer [
        LineChart(data = empty_cpu, spec = { x: $.ts, value: $.cpu, title: "空设备 CPU" })
      ]
    };
  `;
  const p7 = check(emptySrc, integration.checker, integration.options);
  const r7 = await resolve(p7, {}, { model: integration.executor, contextContractId: integration.options.contextContractId, interactiveAnswer: true });
  const w7 = r7.answerWidgets![0];
  assert.equal(w7.total, 0);
  assert.equal(w7.hasOverview, undefined);
  assert.equal(w7.chartPayload?.overview, undefined);
  assert.ok(!r7.answerHtml!.includes('data-has-overview="true"'));

  // 8. Category-axis LineChart (145 rows) must reject windowSize > max_limit and report actual slice metadata
  const catLineSrc = `
    data cats = query! {
      from(ic::NETWORK_DEVICE_KPI as k)
      |> filter(starts_with(k.device_name, "Cat-"))
      |> project({ name: k.device_name, cpu: k.cpu_usage })
      |> order_by(asc($.name))
      |> fit_to_view()
    };
    answer tree! {
      Answer [
        LineChart(data = cats, spec = { x: $.name, value: $.cpu, title: "分类 CPU 折线" })
      ]
    };
  `;
  const p8 = check(catLineSrc, integration.checker, integration.options);
  const r8 = await resolve(p8, {}, { model: integration.executor, contextContractId: integration.options.contextContractId, interactiveAnswer: true });
  const w8 = r8.answerWidgets![0];
  assert.equal(Boolean(w8.hasOverview), false);
  assert.equal(w8.total, 145);
  assert.equal(w8.offset, 45);
  assert.equal(w8.windowSize, 100);
  assert.equal(w8.fetched, 100);
  assert.equal(w8.chartPayload?.dataRows.length, 100);
  await assert.rejects(
    resolveWidgetViewport(p8, {}, { model: integration.executor, contextContractId: integration.options.contextContractId, widgetId: 'chart-1', offset: 0, windowSize: 145 }),
    /Viewport windowSize exceeds max_limit \(100\)/,
  );
  const catDetail = await resolveWidgetViewport(p8, {}, { model: integration.executor, contextContractId: integration.options.contextContractId, widgetId: 'chart-1', offset: 10, windowSize: 60 });
  assert.equal(catDetail.offset, 10);
  assert.equal(catDetail.windowSize, 60);
  assert.equal(catDetail.fetched, 60);
  assert.equal(catDetail.chartPayload?.dataRows.length, 60);
  assert.match(catDetail.summary, /共 145 条，展示第 11–70 条/);

  // 9. BarChart with bar_distribution overview (145 rows) must reject windowSize > max_limit
  const catBarSrc = `
    data bar_cats = query! {
      from(ic::NETWORK_DEVICE_KPI as k)
      |> filter(starts_with(k.device_name, "Cat-"))
      |> project({ id: k.res_id, cpu: k.cpu_usage })
      |> order_by(desc($.cpu), asc($.id))
      |> fit_to_view()
    };
    answer tree! {
      Answer [
        BarChart(data = bar_cats, spec = { category: $.id, value: $.cpu, title: "分类 CPU 排行" })
      ]
    };
  `;
  const p9 = check(catBarSrc, integration.checker, integration.options);
  const r9 = await resolve(p9, {}, { model: integration.executor, contextContractId: integration.options.contextContractId, interactiveAnswer: true });
  const w9 = r9.answerWidgets![0];
  assert.equal(w9.hasOverview, true);
  assert.equal(w9.total, 145);
  assert.equal(w9.chartPayload?.overview?.mode, 'bar_distribution');
  await assert.rejects(
    resolveWidgetViewport(p9, {}, { model: integration.executor, contextContractId: integration.options.contextContractId, widgetId: 'chart-1', offset: 0, windowSize: 145 }),
    /Viewport windowSize exceeds max_limit \(100\)/,
  );
  const barDetail = await resolveWidgetViewport(p9, {}, { model: integration.executor, contextContractId: integration.options.contextContractId, widgetId: 'chart-1', offset: 0, windowSize: 50 });
  assert.equal(barDetail.windowSize, 50);
  assert.equal(barDetail.fetched, 50);

  const uqlDb = new DatabaseSync(dbPath);
  uqlDb.function('UNIX_TIMESTAMP', (value) => Date.parse(String(value)) / 1000);
  const insert = uqlDb.prepare(`INSERT INTO "NetworkDeviceKPI" VALUES (?, 50, ?, 'UQL overview', 'p-uql', 'proj', 't1', ?)`);
  for (let i = 0; i < 180; i++) {
    const ts = new Date(baseMs + i * 300_000).toISOString();
    for (let series = 0; series < 10; series++) {
      if (series === 9 && (i === 22 || i === 23)) continue;
      insert.run(i + series, `s-${series}`, ts);
    }
  }
  let axisColumns: string[] = [];
  let expectPackedNullability = false;
  let uqlRowTransform: ((rows: Record<string, unknown>[]) => Record<string, unknown>[]) | undefined;
  const uql = await createIntegration({
    model: wasmPath,
    dialect: 'Uql',
    uql: {
      read(page) {
        assert.equal(Reflect.get(page, 'pivot'), undefined);
        assert.equal(page.max_rows, 80);
        const statement = uqlDb.prepare(page.sql);
        assert.deepEqual(page.columns?.map(column => column.name).sort(), statement.columns().map(column => column.name).sort());
        for (const name of axisColumns) {
          assert.equal(page.columns?.find(column => column.name === name)?.type, 'DateTimeUtc');
        }
        if (expectPackedNullability) {
          for (const name of ['bucket', 'bucket_count', 'first_pos', 'last_pos', 'first_index', 'last_index', 'series_count']) {
            assert.equal(page.columns?.find(column => column.name === name)?.nullable, true, `expected ${name} nullable on packed UQL overview`);
          }
          for (const name of ['column_count', 'null_axes', 'duplicate_coordinates']) {
            assert.equal(page.columns?.find(column => column.name === name)?.nullable, false, `expected ${name} non-nullable on packed UQL overview`);
          }
        }
        const rows = statement.all(...page.bindings as Parameters<typeof statement.all>) as Record<string, unknown>[];
        assert.ok(rows.length <= page.max_rows);
        return { rows: uqlRowTransform ? uqlRowTransform(rows) : rows };
      },
      async close() { uqlDb.close(); },
    },
  });
  try {
    const runOverview = (steps: string, offset = 20) => {
      const program = check(`
        data trend = query! {
          from(ic::NETWORK_DEVICE_KPI as k)
          |> filter(k.device_name == "UQL overview")
          ${steps}
          |> fit_to_view()
        };
        answer tree! { Answer [] };
      `, {
        ...uql.checker,
        compileSurface(...args) {
          // Simulate a remote result violating the model's proven series bound.
          const result = uql.checker.compileSurface!(...args);
          return { ...result, shape: { ...result.shape, pivotColumnBound: 10 } };
        },
      }, uql.options);
      return uql.executor.execute(program.bindings.get('trend')!.modelPlan, [], false,
        { mode: 'overview', offset, limit: 100, windowSize: 160, buckets: 80 });
    };
    axisColumns = ['first__ts', 'last__ts'];
    const ordinary = await runOverview(`
      |> group_by({ ts: k.ts })
      |> project({ ts: $.ts, cpu: avg(k.cpu_usage), samples: count() })
      |> order_by(asc($.ts))
    `);
    assert.equal(ordinary.overview?.length, 80);
    assert.equal(ordinary.overview?.[0].first_pos, 20);
    assert.equal(ordinary.overview?.[79].last_pos, 179);

    axisColumns = ['first_index', 'last_index'];
    expectPackedNullability = true;
    const pivotSteps = `
      |> group_by({ ts: k.ts, dev: k.res_id })
      |> project({ ts: $.ts, dev: $.dev, cpu: avg(k.cpu_usage) })
      |> pivot({ index: $.ts, columns: $.dev, values: $.cpu, max_columns: 10 })
    `;
    const packed = await runOverview(pivotSteps);
    assert.equal(packed.overview?.length, 80);
    assert.equal(packed.overview?.[0].first_pos, 20);
    assert.equal(packed.overview?.[79].last_pos, 179);
    assert.equal(Object.keys(packed.overview![0].series!).length, 10);
    assert.deepEqual(packed.overview?.[0].series?.['s-9'], { min: 29, avg: 29.5, max: 30, count: 2 });
    assert.equal(packed.overview?.[1].series?.['s-9'], undefined);
    assert.deepEqual((await runOverview(pivotSteps, 180)).overview, []);
    uqlRowTransform = () => [];
    await assert.rejects(runOverview(pivotSteps), /Pivot overview is missing required axes validation metadata/);
    for (const omitted of ['null_axes', 'duplicate_coordinates', 'column_count'] as const) {
      uqlRowTransform = (rows) => rows.map(row => {
        const copy = { ...row };
        delete copy[omitted];
        return copy;
      });
      await assert.rejects(runOverview(pivotSteps), new RegExp(`missing required axes validation metadata: ${omitted}`));
    }
    uqlRowTransform = undefined;
    insert.run(100, 's-overflow', new Date(baseMs + 20 * 300_000).toISOString());
    await assert.rejects(runOverview(pivotSteps), /Pivot overview columns exceed max_columns \(10\)/);
  } finally {
    await uql.close();
  }

  console.log('Viewport overview & pivot|>fit_to_view() e2e tests passed (single-series, pivot, negative dBm, ranked BarChart strip, Pivot Table rejection, long-table rejection, empty overview omitted, category LineChart & BarChart max_limit enforcement)');
} finally {
  await integration.close();
  rmSync(dir, { recursive: true, force: true });
}
