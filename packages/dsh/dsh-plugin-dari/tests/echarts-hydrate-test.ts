import assert from 'node:assert/strict';
import {
  effectiveChartHeight,
  extractStaticZoomProfile,
  hydrateChartOption,
  type ChartClientPayload,
} from '../../dsh-plugin-dari-client/src/echarts-hydrate.ts';

const linePayload: ChartClientPayload = {
  kind: 'line',
  title: '接口速率趋势',
  width: 720,
  height: 360,
  option: {
    title: { text: '接口速率趋势', top: 10 },
    legend: { top: 12, data: ['s1', 's2'] },
    grid: { top: 48, bottom: 48, left: 60, right: 24 },
    xAxis: { type: 'time' },
    yAxis: { type: 'value' },
    series: [
      { name: 's1', type: 'line', data: [[Date.UTC(2026, 0, 1, 0), 10], [Date.UTC(2026, 0, 1, 1), 20], [Date.UTC(2026, 0, 1, 2), 15]] },
      { name: 's2', type: 'line', data: [[Date.UTC(2026, 0, 1, 0), 5], [Date.UTC(2026, 0, 1, 1), 15], [Date.UTC(2026, 0, 1, 2), 25]] },
    ],
  },
  format: {
    time: { timeZone: 'UTC', dateStyle: 'DateTime' },
  },
  dataColumns: ['hour', 's1', 's2'],
  dataRows: [],
};

// 1. Static line chart uses ONLY inside dataZoom (no ECharts built-in slider) and leaves layout untouched.
const staticOpt = hydrateChartOption(linePayload) as any;
assert.equal(Array.isArray(staticOpt.dataZoom), true);
assert.equal(staticOpt.dataZoom.length, 1);
assert.equal(staticOpt.dataZoom[0].type, 'inside');
assert.equal(staticOpt.grid.top, 48);
assert.equal(staticOpt.grid.bottom, 68);
assert.equal(staticOpt.legend.top, 12);
assert.equal(staticOpt.title.top, 10);
assert.equal(effectiveChartHeight(linePayload), 360);

const lineProfile = extractStaticZoomProfile(linePayload);
assert.ok(lineProfile);
assert.equal(lineProfile.axis, 'x');
assert.equal(lineProfile.axisType, 'time');
assert.equal(lineProfile.total, 3);
assert.equal(lineProfile.initialWindow, 3);
assert.equal(lineProfile.unitWord, '点');
assert.equal(lineProfile.overview.mode, 'envelope');
assert.equal(lineProfile.overview.globalProfile?.buckets.length, 3);
assert.equal(lineProfile.overview.globalProfile?.buckets[0].min, 5);
assert.equal(lineProfile.overview.globalProfile?.buckets[0].max, 10);

// 2. Dynamic viewport charts (disableLocalZoom: true) emit no dataZoom at all.
const dynamicOpt = hydrateChartOption(linePayload, { disableLocalZoom: true }) as any;
assert.equal(dynamicOpt.dataZoom, undefined);
assert.equal(effectiveChartHeight(linePayload, { disableLocalZoom: true }), 360);

// 3. Horizontal bar chart with >12 items uses y-axis inside dataZoom and bar_distribution top slider profile.
const barCats = Array.from({ length: 20 }, (_, i) => `item-${i + 1}`);
const barPayload: ChartClientPayload = {
  kind: 'bar',
  width: 720,
  height: 480,
  option: {
    grid: { top: 40, bottom: 40, left: 100, right: 36 },
    xAxis: { type: 'value' },
    yAxis: { type: 'category', inverse: true, data: barCats },
    series: [{ name: 'cnt', type: 'bar', data: barCats.map((_, i) => 100 - i) }],
  },
  format: {},
  dataColumns: ['name', 'cnt'],
  dataRows: [],
};
const barOpt = hydrateChartOption(barPayload) as any;
assert.equal(barOpt.dataZoom.length, 1);
assert.equal(barOpt.dataZoom[0].type, 'inside');
assert.equal(barOpt.dataZoom[0].yAxisIndex, 0);
assert.equal(barOpt.dataZoom[0].startValue, 0);
assert.equal(barOpt.dataZoom[0].endValue, 11);
assert.equal(barOpt.grid.right, 36);

const barProfile = extractStaticZoomProfile(barPayload);
assert.ok(barProfile);
assert.equal(barProfile.axis, 'y');
assert.equal(barProfile.axisType, 'category');
assert.equal(barProfile.total, 20);
assert.equal(barProfile.initialWindow, 12);
assert.equal(barProfile.unitWord, '条');
assert.equal(barProfile.overview.mode, 'bar_distribution');
assert.equal(barProfile.overview.globalProfile?.buckets.length, 20);
assert.equal(barProfile.overview.globalProfile?.buckets[0].avg, 100);

// 4. Non-zoomable chart (pie) and single-point line return null profile.
const piePayload: ChartClientPayload = {
  kind: 'pie',
  width: 600,
  height: 360,
  option: { series: [{ type: 'pie', data: [{ name: 'a', value: 1 }, { name: 'b', value: 2 }] }] },
  format: {},
  dataColumns: ['name', 'value'],
  dataRows: [],
};
assert.equal(extractStaticZoomProfile(piePayload), null);

const singlePointPayload: ChartClientPayload = {
  ...linePayload,
  option: {
    ...linePayload.option,
    series: [{ name: 's1', type: 'line', data: [[Date.UTC(2026, 0, 1, 0), 10]] }],
  },
};
assert.equal(extractStaticZoomProfile(singlePointPayload), null);

// 5. Missing values ([ts, null]) must never leak timestamps into Y stats, and mismatched series align by X coord.
const t0 = Date.UTC(2026, 11, 21, 15);
const t1 = Date.UTC(2026, 11, 21, 16);
const t2 = Date.UTC(2026, 11, 21, 17);
const t3 = Date.UTC(2026, 11, 21, 18);
const sparsePayload: ChartClientPayload = {
  ...linePayload,
  option: {
    ...linePayload.option,
    series: [
      { name: 's1', type: 'line', data: [[t0, null], [t1, 10], [t2, 20], [t3, 30]] },
      { name: 's2', type: 'line', data: [[t0, 50], [t3, 80]] },
    ],
  },
};
const sparseProfile = extractStaticZoomProfile(sparsePayload);
assert.ok(sparseProfile);
assert.equal(sparseProfile.total, 4);
assert.equal(sparseProfile.overview.globalProfile?.buckets.length, 4);
assert.equal(sparseProfile.overview.globalProfile?.buckets[0].min, 50);
assert.equal(sparseProfile.overview.globalProfile?.buckets[0].max, 50);
assert.equal(sparseProfile.overview.globalProfile?.buckets[1].max, 10);
assert.equal(sparseProfile.overview.globalProfile?.buckets[3].max, 80);

console.log('Unified top zoom slider profile and inside-only ECharts hydration passed');
