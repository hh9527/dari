import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { hydrateChartOption, effectiveChartHeight } from '../src/echarts-hydrate.ts';

// Test the actual bundled IIFE deliverable produced by tsdown + echarts.
const code = fs.readFileSync(new URL('../../../../dist/dsh-plugin-dari-client/lib/client.js', import.meta.url), 'utf8');
let plugin, definition, view, states, effects, fetches = 0, lastUrl, fetchBody = '# Delivered';
const sent = [];
const wsInstances = [];

function createMockEl(tag, attrs = {}, children = []) {
  return {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    attrs: { ...attrs },
    children,
    get attributes() {
      return Object.entries(this.attrs).map(([name, value]) => ({ name, value }));
    },
    getAttribute(name) { return Object.hasOwn(this.attrs, name) ? this.attrs[name] : null; },
    removeAttribute(name) { delete this.attrs[name]; },
    remove() { this.removed = true; },
    get textContent() {
      return typeof this._text === 'string' ? this._text : this.children.map(c => c.textContent || '').join('');
    },
    get innerHTML() { return this._html || ''; },
    get outerHTML() { return this._outer || `<${tag}>${this.textContent}</${tag}>`; },
    querySelector(selector) {
      if (selector === 'script[data-dari-delivery]') return this._manifest || null;
      if (selector === '.dari-table-caption') return this._caption || null;
      if (selector === '[data-dari-role="summary"]') return this._summary || null;
      if (selector === '.dari-tie-badge') return this._tie || null;
      if (selector === '[data-dari-role="body"]') return this._body || null;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') return this._scripts || [];
      if (selector === '*') return this._all || [];
      return [];
    },
  };
}

class MockDOMParser {
  parseFromString(raw) {
    const manifestMatch = /<script[^>]*data-dari-delivery[^>]*>([\s\S]*?)<\/script>/i.exec(raw);
    const hasTable = raw.includes('data-dari-widget="table"');
    const hasChart = raw.includes('data-dari-widget="chart"');
    const hasBoundedPivot = raw.includes('data-widget-id="pivot-1"');
    const scripts = [];
    const scriptNode = manifestMatch ? Object.assign(createMockEl('script'), { _text: manifestMatch[1] }) : null;
    if (scriptNode) scripts.push(scriptNode);
    const evilLink = createMockEl('a', { href: 'javascript:alert(1)', onclick: 'bad()' });
    const h1 = Object.assign(createMockEl('h1'), { _text: '标题', _outer: '<h1>标题</h1>' });
    const nodes = [h1];
    if (hasBoundedPivot) {
      const trs = Array.from({ length: 24 }, (_, i) => ({
        outerHTML: `<tr><td>h-${i}</td><td data-align="right">${i}</td></tr>`,
      }));
      const pSection = createMockEl('section', {
        'data-dari-widget': 'table',
        'data-widget-id': 'pivot-1',
        'data-binding': 'matrix',
        'data-interactive': 'bounded',
        'data-offset': '0',
        'data-window-size': '24',
        'data-max-window-size': '24',
        'data-total': '24',
        'data-fetched': '24',
      });
      pSection._caption = { textContent: '表 1：小时矩阵' };
      pSection._summary = { textContent: '共 24 行 · 2 列' };
      pSection._body = {
        innerHTML: `<table><thead><tr><th>小时</th><th>d0</th></tr></thead><tbody>${trs.map(t => t.outerHTML).join('')}</tbody></table>`,
        querySelector(sel) {
          if (sel === 'thead') return { outerHTML: '<thead><tr><th>小时</th><th>d0</th></tr></thead>' };
          if (sel === 'tbody') return { querySelectorAll: () => trs };
          return null;
        },
      };
      nodes.push(pSection);
    } else if (hasTable) {
      nodes.push(evilLink);
      const section = createMockEl('section', {
        'data-dari-widget': 'table',
        'data-widget-id': 'table-1',
        'data-binding': 'rows',
        'data-interactive': 'viewport',
        'data-offset': '0',
        'data-window-size': '10',
        'data-max-window-size': '100',
        'data-total': '45',
        'data-fetched': '10',
      });
      section._caption = { textContent: '表 1：设备清单' };
      section._summary = { textContent: '共 45 条，展示前 10 条' };
      section._body = { innerHTML: '<table><tbody><tr><td title="full-id">full-id</td></tr></tbody></table>' };
      nodes.push(section);
    }
    if (hasChart) {
      const chartSection = createMockEl('section', {
        'data-dari-widget': 'chart',
        'data-widget-id': 'chart-1',
        'data-binding': 'rows',
        'data-interactive': 'viewport',
        'data-offset': '0',
        'data-window-size': '20',
        'data-max-window-size': '100',
        'data-total': '45',
        'data-fetched': '20',
      });
      chartSection._caption = { textContent: '图 1：得分分布' };
      chartSection._summary = { textContent: '共 45 条，展示前 20 条' };
      chartSection._body = { innerHTML: '<img src="chart_1.svg" alt="图 1：得分分布" />' };
      nodes.push(chartSection);
    }
    const container = createMockEl('div');
    container._manifest = scriptNode;
    container._scripts = scripts;
    container._all = hasTable ? [evilLink] : [];
    container.childNodes = nodes;
    return { body: { firstElementChild: container } };
  }
}

class MockWebSocket {
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    wsInstances.push(this);
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.();
    }, 0);
  }
  send(data) {
    const msg = JSON.parse(data);
    sent.push(msg);
    setTimeout(() => {
      if (msg.widgetId === 'chart-1') {
        this.onmessage?.({
          data: JSON.stringify({
            type: 'viewport.result',
            reqId: msg.reqId,
            deliveryId: msg.deliveryId,
            widgetId: msg.widgetId,
            component: 'chart',
            offset: msg.offset,
            windowSize: msg.windowSize,
            total: 45,
            fetched: 20,
            summary: '共 45 条，展示第 21–40 条',
            chartPayload: {
              kind: 'column',
              title: '得分分布',
              width: 720,
              height: 320,
              option: { xAxis: { type: 'category', data: ['item-021'] }, yAxis: { type: 'value' }, series: [{ type: 'bar', data: [80] }] },
              format: { value: { isInt: true } },
              dataColumns: ['编号', '得分'],
              dataRows: [['item-021', 80]],
            },
          }),
        });
        return;
      }
      this.onmessage?.({
        data: JSON.stringify({
          type: 'viewport.result',
          reqId: msg.reqId,
          deliveryId: msg.deliveryId,
          widgetId: msg.widgetId,
          component: 'table',
          offset: msg.offset,
          windowSize: msg.windowSize,
          total: 45,
          fetched: 20,
          summary: '共 45 条，展示第 21–40 条',
          tableHtml: '<table><tbody><tr><td title="page-2">page-2</td></tr></tbody></table>',
        }),
      });
    }, 0);
  }
}

let stateCursor = 0;
const React = {
  useState(initial) {
    const i = stateCursor++;
    if (i >= states.length) states.push(initial);
    return [states[i], v => { states[i] = v; }];
  },
  useRef(initial) { return { current: initial }; },
  useEffect(f) { effects.push(f); },
  createElement: (type, props, ...children) => ({ type, props, children }),
};

const win = {
  location: { href: 'https://demo.test/chat', origin: 'https://demo.test' },
  __ModuleLoader__: { load({ factory }) { plugin = factory(id => id === 'react' ? React : { MarkdownText: 'markdown' }); } },
  navigator: { userAgent: 'node-test' },
  URL,
  AbortController,
  DOMParser: MockDOMParser,
  WebSocket: MockWebSocket,
  Intl,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  fetch: async (url) => { lastUrl = url; fetches++; return { ok: true, text: async () => fetchBody }; },
};
vm.runInNewContext(code, {
  ...win,
  window: win,
  self: win,
  globalThis: win,
});

plugin.apply({
  uiConversation: { events: { register(d) { definition = d; } } },
  slots: { inject(_s, f) { f(); }, register(_s, v) { view = v; } },
});

function node(source, text) {
  const event = { type: 'user/message', seq: 1, data: { id: 'id', role: 'user', source, content: [{ type: 'text', text }] } };
  assert(definition.match['user/message'](event));
  const state = definition.start({}, { event });
  return definition.buildViewNode({ state, key: 'id', id: 'id', start: { event } });
}

// 1. Legacy markdown inline + replayable href + cross-origin rejection
let n = node({ kind: 'push-to-user', label: 'test' }, 'inline');
states = []; stateCursor = 0; effects = [];
const inline = view({ node: n });
effects.forEach(f => f());
assert.equal(fetches, 0);
assert(JSON.stringify(inline).includes('inline'));

n = node({ kind: 'push-to-user', label: 'test', href: 'file:///attachments/%E4%B8%AD%E6%96%87%20a%23%3F%25.md' }, 'notice');
states = []; stateCursor = 0; effects = [];
view({ node: n });
effects.forEach(f => f());
await new Promise(r => setTimeout(r, 0));
assert.equal(fetches, 1);
assert.equal(states[0], '# Delivered');
assert.equal(new URL(lastUrl).pathname, '/api/file');
assert.equal(new URL(lastUrl).searchParams.get('path'), '/attachments/中文 a#?%.md');

n = node({ kind: 'push-to-user', href: 'https://outside.test/a' }, 'notice');
states = []; stateCursor = 0; effects = [];
view({ node: n });
effects.forEach(f => f());
assert.equal(fetches, 1);
assert.match(states[1], /同源/);

// 2. HTML fragment + Table & Chart islands hydration + lazy WebSocket pagination
const chartPayloadFixture = {
  kind: 'column',
  title: '得分分布',
  width: 720,
  height: 320,
  option: { xAxis: { type: 'category', data: ['item-001'] }, yAxis: { type: 'value' }, series: [{ type: 'bar', data: [100] }] },
  format: { value: { isInt: true } },
  dataColumns: ['编号', '得分'],
  dataRows: [['item-001', 100]],
};
const manifestFixture = {
  deliveryId: 'd1',
  sessionId: 's1',
  widgets: [
    { widgetId: 'table-1', component: 'table' },
    { widgetId: 'chart-1', component: 'chart', chartPayload: chartPayloadFixture },
  ],
};
const htmlSource = {
  kind: 'push-to-user',
  label: 'dari',
  format: 'html',
  href: 'file:///attachments/d1-answer.html',
  attachmentRef: { attachmentId: 'att-1', name: 'd1-answer.html', bytes: 256 },
  wsPath: '/api/dari/ws',
};
fetchBody = `<h1>标题</h1><section data-dari-widget="table" data-widget-id="table-1"></section><section data-dari-widget="chart" data-widget-id="chart-1"></section><script type="application/json" data-dari-delivery>${JSON.stringify(manifestFixture)}</script>`;
n = node(htmlSource, 'Answer delivered: d1');
states = []; stateCursor = 0; effects = [];
view({ node: n });
effects.forEach(f => f());
await new Promise(r => setTimeout(r, 0));
assert.equal(fetches, 2);
// Render loaded HTML fragment — no WebSocket opened yet on initial render!
stateCursor = 0;
const tree = view({ node: n });
assert.equal(wsInstances.length, 0);
const htmlAnswer = tree.children[0].children[1];
assert.equal(htmlAnswer.props.className, 'dari-html-answer');

// 2a. Table island
const tableElement = htmlAnswer.children.find(c => c && c.props && c.props.segment && c.props.segment.kind === 'table');
assert.ok(tableElement);
const serialized = JSON.stringify(htmlAnswer.children);
assert.ok(!serialized.includes('javascript:alert'));
assert.ok(!serialized.includes('onclick'));
states = []; stateCursor = 0;
const widgetTree = tableElement.type(tableElement.props);
const header = widgetTree.children[0];
assert.equal(header.props.className, 'dari-table-header');
const controls = header.children[1];
assert.equal(controls.props.className, 'dari-table-controls');
assert.equal(widgetTree.children[2], null);
const nextBtn = controls.children[2];
assert.equal(nextBtn.children[0], '下一页');
assert.equal(nextBtn.props.disabled, false);
const sizeSelect = controls.children[3].children[1];
assert.equal(sizeSelect.props.value, '10');
assert.ok(sizeSelect.children.some(opt => opt.props.value === '10'));
nextBtn.props.onClick();
await new Promise(r => setTimeout(r, 20));
assert.equal(wsInstances.length, 1);
assert.equal(wsInstances[0].url, 'wss://demo.test/api/dari/ws');
assert.equal(sent.length, 1);
assert.equal(sent[0].type, 'viewport.update');
assert.equal(sent[0].widgetId, 'table-1');
assert.equal(sent[0].offset, 10);
assert.equal(sent[0].windowSize, 10);
assert.equal(states[0], 10);
assert.equal(states[3], '共 45 条，展示第 21–40 条');
assert.ok(states[4].includes('page-2'));

// 2b. Chart island: header toggle + data view + pagination reusing same WS pool
const chartElement = htmlAnswer.children.find(c => c && c.props && c.props.segment && c.props.segment.kind === 'chart');
assert.ok(chartElement);
assert.deepEqual(JSON.parse(JSON.stringify(chartElement.props.segment.chartPayload)), chartPayloadFixture);
states = []; stateCursor = 0;
const chartTree = chartElement.type(chartElement.props);
const chartHeader = chartTree.children[0];
assert.equal(chartHeader.props.className, 'dari-table-header');
const chartControls = chartHeader.children[1];
assert.equal(chartControls.props.className, 'dari-table-controls');
const toggleGroup = chartControls.children[0];
assert.equal(toggleGroup.props.className, 'dari-chart-toggle');
const chartBtn = toggleGroup.children[0];
const dataBtn = toggleGroup.children[1];
assert.equal(chartBtn.children[0], '图表');
assert.equal(dataBtn.children[0], '数据');
const chartNextBtn = chartControls.children[3];
assert.equal(chartNextBtn.children[0], '下一页');
const chartSizeSelect = chartControls.children[4].children[1];
assert.equal(chartSizeSelect.props.value, '20');
assert.ok(chartSizeSelect.children.some(opt => opt.props.value === '100'));

// Click "数据" -> switches viewMode state to 'data' and renders data table
dataBtn.props.onClick();
stateCursor = 0;
const dataTree = chartElement.type(chartElement.props);
assert.equal(dataTree.children[1].props.className, 'dari-table-body');
assert.ok(JSON.stringify(dataTree.children[1]).includes('item-001'));

// Click "下一页" -> reuses same WS connection, updates chartPayload
chartNextBtn.props.onClick();
await new Promise(r => setTimeout(r, 20));
assert.equal(wsInstances.length, 1);
assert.equal(sent.length, 2);
assert.equal(sent[1].type, 'viewport.update');
assert.equal(sent[1].widgetId, 'chart-1');
assert.equal(sent[1].offset, 20);
assert.equal(sent[1].windowSize, 20);
assert.equal(states[0], 20);
assert.equal(states[3], '共 45 条，展示第 21–40 条');
assert.equal(states[4].dataRows[0][0], 'item-021');

// 3. hydrateChartOption dataZoom, compact time-axis & seriesLabels in time-axis tooltip
{
  const start24 = Date.UTC(2026, 11, 20, 8, 0, 0);
  const series24 = Array.from({ length: 24 }, (_, i) => [start24 + i * 3600_000, 10 + i]);
  const linePayload = {
    kind: 'line',
    title: '接收速率趋势',
    width: 720,
    height: 400,
    option: {
      grid: { left: 72, right: 36, top: 60, bottom: 72 },
      xAxis: { type: 'time', name: '时间', nameGap: 44, axisLabel: { rotate: 0, hideOverlap: true } },
      yAxis: { type: 'value' },
      series: [{ type: 'line', name: 'EnterpriseNetworkLTP-0044', data: series24 }],
    },
    format: {
      value: { suffix: 'Mbit/s' },
      time: { timeZone: 'UTC', dateStyle: 'DateTime' },
      seriesLabels: { 'EnterpriseNetworkLTP-0044': 'Core-SW-01 / GigabitEthernet0/0/4' },
    },
    dataColumns: ['时间', '速率'],
    dataRows: [['2026-12-20 08:00:00 +00:00 [UTC]', 10]],
  };
  assert.equal(effectiveChartHeight(linePayload), 442);
  const opt = hydrateChartOption(linePayload);
  assert.ok(opt.grid.bottom >= 108, String(opt.grid.bottom));
  assert.equal(opt.xAxis.axisLabel.rotate, 0);
  assert.equal(opt.xAxis.axisLabel.hideOverlap, true);
  assert.equal(opt.xAxis.axisLabel.interval, undefined);
  assert.ok(opt.xAxis.name.includes('UTC'), opt.xAxis.name);
  assert.equal(opt.xAxis.axisLabel.formatter(start24, 0), '08:00\n12-20');
  assert.equal(opt.xAxis.axisLabel.formatter(Date.UTC(2026, 11, 20, 12, 0, 0), 1), '12:00');
  assert.equal(opt.xAxis.axisLabel.formatter(Date.UTC(2026, 11, 21, 0, 0, 0), 4), '00:00\n12-21');
  assert.equal(Array.isArray(opt.dataZoom), true);
  assert.equal(opt.dataZoom.length, 2);
  assert.equal(opt.dataZoom[0].type, 'inside');
  assert.equal(opt.dataZoom[0].zoomOnMouseWheel, 'ctrl');
  assert.equal(opt.dataZoom[0].moveOnMouseWheel, 'shift');
  assert.equal(opt.dataZoom[0].filterMode, 'none');
  assert.equal(opt.dataZoom[1].type, 'slider');
  const ts = Date.UTC(2026, 11, 21, 8, 30, 0);
  const sliderLabel = opt.dataZoom[1].labelFormatter(ts);
  assert.equal(sliderLabel, '12-21 08:30');
  assert.ok(!sliderLabel.includes(String(ts)));
  const tip = opt.tooltip.formatter([{ seriesIndex: 0, seriesName: 'EnterpriseNetworkLTP-0044', axisValue: ts, value: [ts, 12.34] }]);
  assert.ok(tip.includes('2026-12-21 08:30:00 +00:00 [UTC]'), tip);
  assert.ok(tip.includes('Core-SW-01 / GigabitEthernet0/0/4'), tip);
  assert.ok(!tip.includes('EnterpriseNetworkLTP-0044'), tip);

  // 7-day time axis uses compact MM-DD at midnight
  const start7d = Date.UTC(2026, 11, 14, 0, 0, 0);
  const opt7d = hydrateChartOption({
    ...linePayload,
    option: {
      ...linePayload.option,
      series: [{ type: 'line', name: 's1', data: [[start7d, 1], [start7d + 7 * 86400_000, 2]] }],
    },
  });
  assert.equal(opt7d.xAxis.axisLabel.formatter(start7d + 86400_000, 1), '12-15');

  const cats15 = Array.from({ length: 15 }, (_, i) => `c-${i}`);
  const colOpt = hydrateChartOption({
    kind: 'column',
    width: 720,
    height: 360,
    option: { grid: { bottom: 54 }, xAxis: { type: 'category', data: cats15 }, yAxis: { type: 'value' }, series: [{ type: 'bar', data: cats15.map((_, i) => i) }] },
    format: { value: { isInt: true } },
    dataColumns: ['类', '值'],
    dataRows: [],
  });
  assert.equal(colOpt.dataZoom[0].startValue, 0);
  assert.equal(colOpt.dataZoom[0].endValue, 11);
  assert.equal(colOpt.dataZoom[0].filterMode, 'filter');

  const barOpt = hydrateChartOption({
    kind: 'bar',
    width: 720,
    height: 360,
    option: { grid: { right: 36 }, xAxis: { type: 'value' }, yAxis: { type: 'category', data: cats15 }, series: [{ type: 'bar', data: cats15.map((_, i) => i) }] },
    format: { value: { isInt: true }, horizontal: true },
    dataColumns: ['类', '值'],
    dataRows: [],
  });
  assert.equal(barOpt.grid.right, 64);
  assert.equal(barOpt.dataZoom[0].yAxisIndex, 0);
  assert.equal(barOpt.dataZoom[0].endValue, 11);
  assert.equal(barOpt.dataZoom[1].type, 'slider');
  assert.equal(barOpt.dataZoom[1].yAxisIndex, 0);

  const piePayload = {
    kind: 'pie',
    width: 720,
    height: 320,
    option: { series: [{ type: 'pie', data: [{ name: 'A', value: 1 }] }] },
    format: {},
    dataColumns: ['类', '值'],
    dataRows: [],
  };
  assert.equal(effectiveChartHeight(piePayload), 320);
  assert.equal(hydrateChartOption(piePayload).dataZoom, undefined);
}

// 4. Bounded pivot table (>10 rows) paginates locally with zero WebSocket connections
{
  const wsBefore = wsInstances.length;
  fetchBody = '<section data-dari-widget="table" data-widget-id="pivot-1" data-interactive="bounded"></section>';
  const pn = node({ kind: 'push-to-user', label: 'dari', format: 'html', href: 'file:///attachments/p1-answer.html' }, 'Answer delivered: p1');
  states = []; stateCursor = 0; effects = [];
  view({ node: pn });
  effects.forEach(f => f());
  await new Promise(r => setTimeout(r, 0));
  stateCursor = 0;
  const pTree = view({ node: pn });
  const pHtml = pTree.children[0].children[1];
  const pEl = pHtml.children.find(c => c && c.props && c.props.segment && c.props.segment.widgetId === 'pivot-1');
  assert.ok(pEl);
  assert.equal(pEl.props.segment.bodyRowsHtml.length, 24);
  states = []; stateCursor = 0;
  const w1 = pEl.type(pEl.props);
  const pControls = w1.children[0].children[1];
  assert.equal(pControls.props.className, 'dari-table-controls');
  assert.equal(pControls.children[1].children[0], '第 1 / 3 页');
  const pHtml1 = w1.children[1].props.dangerouslySetInnerHTML.__html;
  assert.ok(pHtml1.includes('h-0') && pHtml1.includes('h-9') && !pHtml1.includes('h-10'));
  // Selector includes "全部"
  const pSelect = pControls.children[3].children[1];
  assert.ok(pSelect.children.some(opt => opt.children[0] === '全部'));
  // Click "下一页" -> page 2 (h-10..h-19) with ZERO new WS connections
  pControls.children[2].props.onClick();
  stateCursor = 0;
  const w2 = pEl.type(pEl.props);
  assert.equal(w2.children[0].children[1].children[1].children[0], '第 2 / 3 页');
  const pHtml2 = w2.children[1].props.dangerouslySetInnerHTML.__html;
  assert.ok(pHtml2.includes('h-10') && pHtml2.includes('h-19') && !pHtml2.includes('h-20'));
  assert.equal(wsInstances.length, wsBefore);
}

console.log('Push client: bundled IIFE, markdown, HTML fragment, sanitizer, Table & Chart islands, dataZoom, local pivot pagination passed');
