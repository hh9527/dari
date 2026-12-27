import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { hydrateChartOption, effectiveChartHeight, extractStaticZoomProfile } from '../src/echarts-hydrate.ts';

// Test the actual bundled IIFE deliverable produced by tsdown + echarts.
const code = fs.readFileSync(new URL('../../../../dist/dsh-plugin-dari-client/lib/client.js', import.meta.url), 'utf8');
let fetchOK=true,lastOptions;
let plugin, definition, view, states, effects, fetches = 0, lastUrl, fetchBody = '# Delivered';
const sent = [];
const wsInstances = [];

let mutateReply = v => v;
const reply=v=>JSON.stringify(mutateReply(v));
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
      if (msg.instanceId === 'chart-instance') {
        this.onmessage?.({
          data: reply({
            type: 'viewport.result',
            reqId: msg.reqId,
            deliveryId: msg.deliveryId,
            instanceId: msg.instanceId, revision: msg.revision,
            widgetId:'chart-1',component: 'chart',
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
        data: reply({
          type: 'viewport.result',
          reqId: msg.reqId,
          deliveryId: msg.deliveryId,
          instanceId: msg.instanceId, revision: msg.revision,
          widgetId:'table-1',component: 'table',
          offset: msg.offset,
          windowSize: msg.windowSize,
          total: 45,
          fetched: 1,
          summary: '共 45 条，展示第 21–40 条',
          tablePayload: {columns:[{label:'新列',align:'right'}],rows:[['page-2']]},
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
  useRef(initial) { return this.useState({current:initial})[0]; },
  useEffect(f) { effects.push(f); },
  createElement: (type, props, ...children) => ({ type, props, children }),
};

const win = {
  location: { href: 'https://demo.test/chat', origin: 'https://demo.test' },
  __ModuleLoader__: { load({ factory }) { plugin = factory(id => id === 'react' ? React : { MarkdownText: 'markdown' }); } },
  navigator: { userAgent: 'node-test' },
  URL,
  AbortController,

  WebSocket: MockWebSocket,
  Intl,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  fetch: async (url,opts) => {
    lastUrl=url;lastOptions=opts;fetches++;
    const body=fetchBody;
    return {ok:fetchOK,status:fetchOK?200:403,text:async()=>body,json:async()=>JSON.parse(JSON.stringify(body))};
  },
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
assert.equal(states[0].content, '# Delivered');
assert.equal(new URL(lastUrl).pathname, '/api/file');
assert.equal(new URL(lastUrl).searchParams.get('path'), '/attachments/中文 a#?%.md');

n = node({ kind: 'push-to-user', href: 'https://outside.test/a' }, 'notice');
states = []; stateCursor = 0; effects = [];
view({ node: n });
effects.forEach(f => f());
assert.equal(fetches, 1);
assert.match(states[1], /同源/);

// 2. Structured tree and lazy WebSocket updates, without any HTML placeholders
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
function encode(manifest) {
  return `<script type="application/json" data-dari-delivery>${JSON.stringify(manifest).replaceAll('<','\\u003c')}</script>`;
}
const svg='/api/file?path=%2Fdemo%2Fchart.svg';
const report='/api/dari/report?id=detail&name=detail.html&bytes=123';
const common={interactive:'viewport',binding:'same',offset:0,maxWindowSize:100,total:45,summary:'摘要',revision:0};
const table={...common,widgetId:'table-1',viewId:'v1',instanceId:'table-instance',component:'table',caption:'表 1',windowSize:10,fetched:1,
  tablePayload:{columns:[{label:'数值',align:'right'}],rows:[['1.00%']]}};
const chart={...common,widgetId:'chart-1',viewId:'v2',instanceId:'chart-instance',component:'chart',caption:'图 1',windowSize:20,fetched:20,chartPayload:chartPayloadFixture};
const manifestFixture={version:2,deliveryId:'d1',sessionId:'s1',widgets:[chart,table],tree:[
  {kind:'section',props:{id:'heading',class:'card detail',lang:'zh',title:'概览','data-oks-shrink':'yes'},children:[
    {kind:'h1',children:['标题']},{kind:'div',children:[{kind:'Grid',props:{cols:2},children:[
      {kind:'Kpi',props:{label:'设备数',note:'台'},children:[{kind:'UseValue',props:{ref:'n',text:'0.00'}}]},
      {kind:'Note',props:{title:'详情'},children:[' ',{kind:'UseReport',props:{href:report,text:'检查报告'}}]},
      {kind:'Widget',widgetId:'table-1'},{kind:'Widget',widgetId:'chart-1',props:{src:svg}},
    ]}]}, {kind:'Image',props:{src:svg,title:'插图'}}
  ]}
]};
const htmlSource = {
  kind: 'push-to-user',
  label: 'dari',
  format: 'html',
  href: 'file:///attachments/d1-answer.html',presentationVersion:2,deliveryId:'d1',sessionId:'s1',
  attachmentRef: { attachmentId: 'att-1', name: 'd1-answer.html', bytes: 256 },
  wsPath: '/api/dari/ws',
};
fetchBody = manifestFixture;
n = node(htmlSource, 'Answer delivered: d1');
states = []; stateCursor = 0; effects = [];
view({ node: n });
effects.forEach(f => f());
await new Promise(r => setTimeout(r, 0));
assert.equal(fetches, 2);
assert.equal(lastUrl,'https://demo.test/api/dari/presentation?id=att-1&name=d1-answer.html&bytes=256&deliveryId=d1&sessionId=s1');
assert.equal(lastOptions.method,'GET');assert.equal(lastOptions.credentials,'same-origin');assert.equal(lastOptions.redirect,'error');
// Render loaded HTML fragment — no WebSocket opened yet on initial render!
stateCursor = 0;
const tree = view({ node: n });
assert.equal(wsInstances.length, 0);
const htmlAnswer = tree.children[0].children[1];
assert.equal(htmlAnswer.props.className, 'dari-html-answer');

// 2a. Table island
const [section]=htmlAnswer.children;
assert.equal(section.type,'section');
assert.equal(section.props.id,'dari-d1-heading');
assert.equal(section.props.className,'dari-d1-card dari-d1-detail');
assert.equal(section.props.lang,'zh');
assert.equal(section.props.title,'概览');
assert.equal(section.props['data-oks-shrink'],'yes');
const [heading,container,image]=section.children;
assert.equal(heading.type,'h1');assert.equal(container.type,'div');
assert.equal(image.children[0].props.src,svg);
const [grid]=container.children;
assert.equal(grid.props.className,'dari-grid dari-grid-2');
const [kpi,note,tableElement,chartElement]=grid.children;
assert.equal(kpi.children[0].children[0],'设备数');
const value=kpi.children[1].children[0];
assert.equal(value.props['data-dari-ref'],'n');assert.equal(value.children[0],'0.00');
assert.equal(note.type,'aside');assert.equal(note.children[1],' ');
assert.equal(note.children[2].props.href,report);assert.equal(note.children[2].children[0],'检查报告');
assert.equal(note.children[2].props.rel,'noopener noreferrer');
assert.equal(tableElement.props.segment.caption,'表 1');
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
assert.equal(sent[0].instanceId, 'table-instance');
assert.equal(sent[0].revision, 1);
assert.ok(!('widgetId' in sent[0]));
assert.equal(sent[0].offset, 10);
assert.equal(sent[0].windowSize, 10);
assert.equal(states[0].offset, 10);
assert.equal(states[0].summary, '共 45 条，展示第 21–40 条');
assert.equal(states[0].tablePayload.rows[0][0],'page-2');
stateCursor=0;
const updated=tableElement.type(tableElement.props).children[1].children[0];
assert.equal(updated.children[0].children[0].children[0].children[0],'新列');
const cell=updated.children[1].children[0].children[0];
assert.equal(cell.props['data-align'],'right');assert.equal(cell.children[0],'page-2');

// 2b. Chart island: header toggle + data view + pagination reusing same WS pool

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
const slider = chartTree.children[1];
assert.equal(slider.props.windowSize, 20);
assert.equal(slider.props.total, 45);

// Click "数据" -> switches viewMode state to 'data' and renders data table
dataBtn.props.onClick();
stateCursor = 0;
const dataTree = chartElement.type(chartElement.props);
assert.equal(dataTree.children[2].props.className, 'dari-table-body');
assert.ok(JSON.stringify(dataTree.children[2]).includes('item-001'));

// Moving the chart slider reuses same WS connection, updates chartPayload
slider.props.onChange(20, 20);
await new Promise(r => setTimeout(r, 20));
assert.equal(wsInstances.length, 1);
assert.equal(sent.length, 2);
assert.equal(sent[1].type, 'viewport.update');
assert.equal(sent[1].instanceId, 'chart-instance');
assert.equal(sent[1].revision, 1);
assert.ok(!('widgetId' in sent[1]));
assert.equal(sent[1].offset, 20);
assert.equal(sent[1].windowSize, 20);
assert.equal(states[2].offset, 20);
assert.equal(states[2].summary, '共 45 条，展示第 21–40 条');
assert.equal(states[2].chartPayload.dataRows[0][0], 'item-021');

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
  assert.equal(effectiveChartHeight(linePayload), 400);
  const opt = hydrateChartOption(linePayload);
  assert.ok(opt.grid.bottom === 72, String(opt.grid.bottom));
  assert.equal(opt.xAxis.axisLabel.rotate, 0);
  assert.equal(opt.xAxis.axisLabel.hideOverlap, true);
  assert.equal(opt.xAxis.axisLabel.interval, undefined);
  assert.ok(opt.xAxis.name.includes('UTC'), opt.xAxis.name);
  assert.equal(opt.xAxis.axisLabel.formatter(start24, 0), '08:00\n12-20');
  assert.equal(opt.xAxis.axisLabel.formatter(Date.UTC(2026, 11, 20, 12, 0, 0), 1), '12:00');
  assert.equal(opt.xAxis.axisLabel.formatter(Date.UTC(2026, 11, 21, 0, 0, 0), 4), '00:00\n12-21');
  assert.equal(Array.isArray(opt.dataZoom), true);
  assert.equal(opt.dataZoom.length, 1);
  assert.equal(opt.dataZoom[0].type, 'inside');
  assert.equal(opt.dataZoom[0].zoomOnMouseWheel, 'ctrl');
  assert.equal(opt.dataZoom[0].moveOnMouseWheel, 'shift');
  assert.equal(opt.dataZoom[0].filterMode, 'none');
  assert.equal(extractStaticZoomProfile(linePayload).total, 24);
  const ts = Date.UTC(2026, 11, 21, 8, 30, 0);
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
  assert.equal(barOpt.grid.right, 36);
  assert.equal(barOpt.dataZoom[0].yAxisIndex, 0);
  assert.equal(barOpt.dataZoom[0].endValue, 11);
  assert.equal(barOpt.dataZoom.length, 1);
  assert.equal(barOpt.dataZoom[0].type, 'inside');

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
  const pivot={widgetId:'pivot-1',component:'table',interactive:'bounded',viewId:'vp',binding:'pivot',caption:'透视表',summary:'24 行',
    offset:0,total:24,windowSize:24,fetched:24,maxWindowSize:24,
    tablePayload:{columns:[{label:'列'}],rows:Array.from({length:24},(_,i)=>['h-'+i])}};
  fetchBody={version:2,deliveryId:'p1',sessionId:'s1',tree:[{kind:'Widget',widgetId:'pivot-1'}],widgets:[pivot]};
  const pn = node({ ...htmlSource,deliveryId:'p1',href:'file:///attachments/p1-answer.html' }, 'Answer delivered: p1');
  states = []; stateCursor = 0; effects = [];
  view({ node: pn });
  effects.forEach(f => f());
  await new Promise(r => setTimeout(r, 0));
  stateCursor = 0;
  const pTree = view({ node: pn });
  const pHtml = pTree.children[0].children[1];
  const pEl = pHtml.children.find(c => c && c.props && c.props.segment && c.props.segment.widgetId === 'pivot-1');
  assert.ok(pEl);
  assert.equal(pEl.props.segment.tablePayload.rows.length, 24);
  states = []; stateCursor = 0;
  const w1 = pEl.type(pEl.props);
  const pControls = w1.children[0].children[1];
  assert.equal(pControls.props.className, 'dari-table-controls');
  assert.equal(pControls.children[1].children[0], '第 1 / 3 页');
  const pHtml1 = JSON.stringify(w1.children[1]);
  assert.ok(pHtml1.includes('h-0') && pHtml1.includes('h-9') && !pHtml1.includes('h-10'));
  // Selector includes "全部"
  const pSelect = pControls.children[3].children[1];
  assert.ok(pSelect.children.some(opt => opt.children[0] === '全部'));
  // Click "下一页" -> page 2 (h-10..h-19) with ZERO new WS connections
  pControls.children[2].props.onClick();
  stateCursor = 0;
  const w2 = pEl.type(pEl.props);
  assert.equal(w2.children[0].children[1].children[1].children[0], '第 2 / 3 页');
  const pHtml2 = JSON.stringify(w2.children[1]);
  assert.ok(pHtml2.includes('h-10') && pHtml2.includes('h-19') && !pHtml2.includes('h-20'));
  assert.equal(wsInstances.length, wsBefore);
}

// 5. No DOMParser is available. Markup outside the manifest is never hydrated.
function renderRaw(raw){
  states=[];stateCursor=0;effects=[];
  return view({node:node({...htmlSource,href:undefined},raw)}).children[0].children[1];
}
function structured(tree,widgets=[]){return {version:2,sessionId:'s1',deliveryId:'d1',tree,widgets};}
async function screen(body,source=htmlSource){
  states=[];stateCursor=0;effects=[];fetchBody=body;
  const props={node:node(source,encode(manifestFixture))};
  view(props);effects.forEach(f=>f());
  await new Promise(resolve=>setTimeout(resolve,0));
  stateCursor=0;
  return view(props).children[0].children[1];
}
async function invalid(body,source){
  const result=await screen(body,source);
  assert.equal(result.props['data-error'],'true');
  assert.ok(!JSON.stringify(result).includes('srcDoc'));
}
const before=sent.length;
const legacy=renderRaw(`<section data-dari-widget="table"><img src="${svg}"></section>`+encode({...manifestFixture,version:1}));
assert.equal(legacy.type,'iframe');
assert.equal(legacy.props.sandbox,'');
assert.match(legacy.props.srcDoc,/default-src 'none'; img-src https:\/\/demo.test\/api\/file;/);
assert.equal(legacy.children.length,0);
assert.equal(renderRaw('<div>静态</div>').type,'iframe');
assert.equal(renderRaw(encode(manifestFixture)).type,'iframe');
assert.equal(renderRaw(encode({...manifestFixture,version:3})).props['data-error'],'true');
assert.equal(renderRaw('<script data-dari-delivery>{</script>').props['data-error'],'true');
assert.equal(renderRaw(encode(manifestFixture)+encode(manifestFixture)).props['data-error'],'true');
assert.equal((await screen(encode(manifestFixture),{...htmlSource,presentationVersion:undefined})).type,'iframe');
assert.equal(new URL(lastUrl).pathname,'/api/file');
const startFetch=fetches;
fetchOK=false;
await invalid(manifestFixture);
fetchOK=true;
assert.equal(fetches,startFetch+1);
assert.equal(new URL(lastUrl).pathname,'/api/dari/presentation');
await invalid(manifestFixture,{...htmlSource,attachmentRef:undefined});
await invalid(manifestFixture,{...htmlSource,presentationVersion:3});
assert.equal(fetches,startFetch+1);
for(const patch of [{deliveryId:'other'},{sessionId:'other'},{version:3},{version:1},{version:'2'}])await invalid({...manifestFixture,...patch});
await invalid(encode(manifestFixture));
await invalid(structured([{kind:'script'}]));
await invalid(structured([{kind:'div',props:{onclick:'bad'}}]));
await invalid(structured([{kind:'Grid',props:{cols:5}}]));
await invalid(structured([{kind:'UseReport',props:{href:report,text:'title'},children:['invalid']} ]));
const tableRef={kind:'Widget',widgetId:table.widgetId};
await invalid(structured([tableRef]));
await invalid(structured([],[table]));
await invalid(structured([tableRef,tableRef],[table]));
await invalid(structured([tableRef],[table,table]));
await invalid(structured([tableRef],[{...table,tablePayload:{columns:[],rows:[['wrong width']]}}]));
await invalid(structured([tableRef],[{...table,tablePayload:{columns:[{label:'n'}],rows:[[5]]}}]));
await invalid(structured([tableRef],[{...table,chartPayload:chartPayloadFixture}]));
for(const href of ['javascript:alert(1)','data:text/html,x','//outside.test','/\\outside.test','/%2e%2e/x','/a/%2f/x','https://user:pass@example.org']){
  await invalid(structured([{kind:'a',props:{href},children:['bad']}]));
}
await invalid(structured([{kind:'Image',props:{src:'https://outside.test/a.svg',title:'bad'}}]));
await invalid(structured([{kind:'UseReport',props:{href:'/api/file?path=/secret',text:'bad'}}]));
const literal='</script><script>alert(1)</script>';
const textTree=await screen(structured([literal,'',' ',{kind:'a',props:{href:'https://example.org/a'},children:['link']},{kind:'br'}]));
assert.equal(textTree.children[0],literal);
assert.equal(textTree.children[1],'');assert.equal(textTree.children[2],' ');
assert.equal(textTree.children[3].props.rel,'noopener noreferrer');
assert.equal(textTree.children[4].type,'br');
assert.equal((await screen(structured([]))).children.length,0);
let deep=literal;
for(let i=0;i<48;i++)deep={kind:'div',children:[deep]};
let leaf=(await screen(structured([deep]))).children[0];
for(let i=0;i<48;i++)leaf=leaf.children[0];
assert.equal(leaf,literal);
const empty=(await screen(structured([tableRef],[{...table,total:0,fetched:0,tablePayload:{columns:[{label:'仍保留列名'}],rows:[]}}]))).children[0];
states=[];stateCursor=0;
const emptyBody=JSON.stringify(empty.type(empty.props).children[1]);
assert.match(emptyBody,/仍保留列名/);assert.match(emptyBody,/无数据/);
assert.equal(sent.length,before);

// 6. Failed and stale refreshes cannot replace the last successful snapshot.
states=[];stateCursor=0;effects=[];
const mount=chartElement.type(chartElement.props);
const move=mount.children[1].props.onChange;
const dispose=effects[0]();
states[1]=true;stateCursor=0;
const fallback=chartElement.type(chartElement.props).children[2].children[0];
assert.equal(fallback.type,'img');assert.equal(fallback.props.src,svg);assert.equal(fallback.props.alt,'图 1');
for(const mismatch of [{widgetId:'other'},{revision:999},{instanceId:'other'},{deliveryId:'other'},
    {component:'table'},{chartPayload:null},{offset:-1},{tableHtml:'<script>bad</script>'},{tree:[]}]){
  mutateReply=msg=>({...msg,...mismatch});
  await move(10,20);
  assert.equal(states[2].offset,0);
  assert.equal(states[2].chartPayload.dataRows[0][0],'item-001');
  assert.equal(states[5],true);
}
mutateReply=msg=>msg;
const socket=wsInstances[0],send=socket.send;
const held=[];
socket.send=body=>held.push(JSON.parse(body));
const older=move(1,20),newer=move(2,20);
await new Promise(resolve=>setTimeout(resolve,0));
assert.equal(held[1].revision,held[0].revision+1);
function release(request){
  socket.onmessage({data:JSON.stringify({...request,type:'viewport.result',component:'chart',widgetId:'chart-1',total:45,
    fetched:1,summary:'latest',chartPayload:chartPayloadFixture})});
}
release(held[1]);await newer;release(held[0]);await older;
assert.equal(states[2].offset,2);
states[1]=true;stateCursor=0;
assert.doesNotMatch(JSON.stringify(chartElement.type(chartElement.props).children[2]),/chart.svg/);
const pending=move(3,20);
await new Promise(resolve=>setTimeout(resolve,0));
dispose();release(held[2]);await pending;
assert.equal(states[2].offset,2);
socket.send=send;
mutateReply=msg=>({...msg,tablePayload:{columns:[],rows:[['invalid']]}});
states=[];stateCursor=0;
const initialTable=tableElement.type(tableElement.props);
initialTable.children[0].children[1].children[2].props.onClick();
await new Promise(resolve=>setTimeout(resolve,20));
assert.equal(states[0].offset,0);assert.equal(states[0].tablePayload.rows[0][0],'1.00%');
assert.equal(states[3],true);
console.log('Dari client passed bundled v2 rendering, links, legacy isolation, paging, chart zoom and revision checks');
