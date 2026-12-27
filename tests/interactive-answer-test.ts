import {compile,closeTestModel,testExecutor,contextContractId} from './support.ts';
import type {WireTemplate} from '../packages/dari-model/src/telora-model.ts';
import assert from 'node:assert/strict';
import {
  resolve, resolveWidgetViewport, createDelivery,
  type ModelExecutionPort,
} from '../packages/dari-core/src/index.ts';
import { dariHost } from '../packages/dari-model/src/dari-host.ts';
import {randomBytes} from 'node:crypto';
import {buildDeliverableHtml,parseDeliverableHtml} from '../packages/dari-model/src/delivery-html.ts';
import { readReportPage } from '../packages/dari-model/src/report-archive.ts';

const longId = 'EnterpriseNetworkLTP-EntNetworkElementView-VERY-LONG-PORT-IDENTIFIER-0123456789ABCDEF-99999';
const rows = Array.from({ length: 45 }, (_, i) => ({
  id: i === 0 ? longId : `item-${String(i + 1).padStart(3, '0')}`,
  score: i < 4 ? 100 : 100 - i,
}));

function makeModel() {
  const execCalls: { kind: string; offset?: number; limit?: number }[] = [];
  const model:ModelExecutionPort={...testExecutor,
    execute(statement,_params,includeTotal,viewport){
      const {checked:plan}=statement as {checked:WireTemplate};
      const columns=plan.columns;
      assert.deepEqual(plan.ordering?.[0],{key:'score',direction:'desc'});
      if (plan.viewport) {
        if(viewport?.mode==="overview")return {rows:[],columns,overview:rows.map(({id,score},i)=>({first_pos:i,last_pos:i,bucket:i,count:1,axis:{id:{first:id,last:id}},metrics:{score:{count:1,min:score,max:score,avg:score}}})),total:rows.length,max_rows:100};
        const limit = viewport?.limit ?? 20;
        const offset = viewport?.offset ?? 0;
        execCalls.push({ kind: 'viewport', limit, offset });
        return {
          rows: rows.slice(offset, offset + limit),
          columns,
          max_rows: 100,
          ...(includeTotal ? { total: rows.length } : {}),
        };
      }
      const limit = plan.max_rows ?? rows.length;
      execCalls.push({ kind: 'bounded', limit });
      const tied = !!plan.boundary_tie && rows.length > limit && rows[limit - 1].score === rows[limit].score;
      return {
        rows: rows.slice(0, limit),
        columns,
        max_rows: limit,
        ...(plan.boundary_tie ? { boundaryTie: { tied, rank: limit, keys: ['score'] } } : {}),
      };
    },
  };
  return { model, execCalls };
}

const src = `
  data list = query! {
    from(ic::NETWORK_DEVICE_KPI as x)
    |> project({ id: x.device_name, score: x.cpu_usage })
    |> order_by(desc($.score), asc($.id))
    |> fit_to_view()
  };
  data top2 = query! {
    from(ic::NETWORK_DEVICE_KPI as x)
    |> project({ id: x.device_name, score: x.cpu_usage })
    |> order_by(desc($.score))
    |> top(2, asc($.id))
  };
  data top15 = query! {
    from(ic::NETWORK_DEVICE_KPI as x)
    |> project({ id: x.device_name, score: x.cpu_usage })
    |> order_by(desc($.score))
    |> top(15, asc($.id))
  };
  report rep = tree! {
    Report [
      h1 ["明细报表"],
      Table(data = list, spec = { title: "报表清单", labels: { id: "编号", score: "得分" } }),
      Table(data = top15, spec = { title: "前 15 名", labels: { id: "编号", score: "得分" } }),
      BarChart(data = top2, spec = { title: "报表图表", category: $.id, value: $.score, value_label: "得分" })
    ]
  };
  answer tree! {
    Answer [
      h1 ["测试交付"],
      p ["完整清单与并列榜单"],
      Table(data = list, spec = { title: "完整清单", labels: { id: "编号", score: "得分" } }),
      Table(data = top2, spec = { title: "前 2 名", labels: { id: "编号", score: "得分" } }),
      BarChart(data = list, spec = { title: "得分分布", category: $.id, value: $.score, value_label: "得分" }),
      BarChart(data = top2, spec = { title: "前 2 名得分", category: $.id, value: $.score, value_label: "得分" }),
      UseReport(ref = rep)
    ]
  };
`;

// 1. Default mode remains Markdown with no answerTree / answerWidgets
{
  const { model } = makeModel();
  const prog = compile(src);
  const out = await resolve(prog, {}, { contextContractId, model });
  assert.ok(out.answer.startsWith('# 测试交付'));
  assert.equal((out as any).answerHtml, undefined);
  assert.equal(out.answerTree, undefined);
  assert.equal(out.answerWidgets, undefined);
}

// The presentation preserves author containers even if the static preview flattens them.
{
  const empty=await resolve(compile('answer tree! { Answer [] };'),{},{model:testExecutor,contextContractId,interactiveAnswer:true});
  assert.deepEqual(empty.answerTree,[]);
  assert.deepEqual(empty.answerWidgets,[]);
  const nested=compile(`
    data n = 2;
    data items = table([{v:1},{v:2}]);
    report detail = tree! { Report(title="详情") [Table(data=items)] };
    answer tree! { Answer [
      section(id="summary",class="card",lang="zh",title="概览") [
        h1 ["设备概览"],
        div [Grid(cols=2) [
          Kpi(label="设备数",note="台") [UseValue(ref=n)],
          Note(title="说明") [p ["详见",UseReport(ref=detail)]]
        ]],
        Table(data=items)
      ]
    ]};`);
  const out=await resolve(nested,{},{model:testExecutor,contextContractId,interactiveAnswer:true});
  assert.deepEqual(out.answerTree,[{
    kind:'section',props:{id:'summary',class:'card',lang:'zh',title:'概览'},children:[
      {kind:'h1',children:['设备概览']},
      {kind:'div',children:[{kind:'Grid',props:{cols:2},children:[
        {kind:'Kpi',props:{label:'设备数',note:'台'},children:[{kind:'UseValue',props:{ref:'n',text:'2'}}]},
        {kind:'Note',props:{title:'说明'},children:[{kind:'p',children:['详见',{kind:'UseReport',props:{href:'detail.html',text:'详情'}}]}]},
      ]}]},
      {kind:'Widget',widgetId:'table-1'},
    ],
  }]);
  assert.deepEqual(out.answerWidgets?.map(w=>w.widgetId),['table-1']);
  assert.deepEqual(out.answerWidgets?.[0].tablePayload?.rows,[['1'],['2']]);
  assert.ok(out.answerHtml?.includes('href="detail.html"'));
  assert.deepEqual(Object.keys(out.artifacts),['detail.html']);
}

// 2. interactiveAnswer: true emits presentation nodes, widget metadata and untruncated cells
{
  const { model, execCalls } = makeModel();
  const prog = compile(src);
  const out = await resolve(prog, {}, { contextContractId, model, interactiveAnswer: true });
  assert.ok(out.answerHtml);
  assert.ok(!out.answerHtml.includes('<script'));
  assert.ok(out.answerHtml.includes('<h1>测试交付</h1>'));
  assert.ok(out.answerHtml.includes(`title="${longId}"`));
  assert.ok(out.answerHtml.includes(`>${longId}</td>`));
  assert.ok(out.answerHtml.includes('data-align="right"'));
  assert.ok(out.answerHtml.includes('第 2 位按 得分 存在榜单外并列项'));
  assert.ok(out.answerTree);
  const [heading,paragraph,...rest]=out.answerTree;
  assert.ok(typeof heading!=='string' && typeof paragraph!=='string');
  assert.deepEqual([heading.kind,heading.children,paragraph.kind,paragraph.children],
    ['h1',['测试交付'],'p',['完整清单与并列榜单']]);
  assert.deepEqual(rest.slice(0,4),['table-1','table-2','chart-1','chart-2'].map((widgetId,i)=>({kind:'Widget',widgetId,...(i>=2?{props:{src:'chart_'+(i-1)+'.svg'}}:{})})));
  assert.deepEqual(rest.slice(4),[{kind:'UseReport',props:{href:'rep.html',text:'rep'}}]);
  const columns=[{label:'编号'},{label:'得分 ↓',align:'right'}];
  const cells=rows.map(({id,score})=>[id,`${score}%`]);
  assert.equal(out.answerWidgets?.length, 4);
  assert.deepEqual(out.answerWidgets?.[0], {
    viewId:'answer#0#2',
    instanceKey:undefined,
    widgetId: 'table-1',
    component: 'table',
    binding: 'list',
    interactive: 'viewport',
    title: '完整清单',
    caption: '表 1：完整清单',
    tablePayload:{columns,rows:cells.slice(0,10)},
    offset: 0,
    windowSize: 10,
    maxWindowSize: 100,
    total: 45,
    fetched: 10,
    summary: '共 45 条，展示前 10 条',
  });
  assert.equal(out.answerWidgets?.[1].widgetId, 'table-2');
  assert.equal(out.answerWidgets?.[1].interactive, 'bounded');
  assert.equal(out.answerWidgets?.[1].tieNote, '第 2 位按 得分 存在榜单外并列项');
  assert.deepEqual(out.answerWidgets?.[1].tablePayload,{columns,rows:cells.slice(0,2)});
  // Chart widgets (chart-1 viewport, chart-2 bounded with tie note)
  const chart1 = out.answerWidgets?.[2]!;
  assert.equal(chart1.widgetId, 'chart-1');
  assert.equal(chart1.component, 'chart');
  assert.equal(chart1.binding, 'list');
  assert.equal(chart1.interactive, 'viewport');
  // emit_tree.viewport selects 20 for a bar with overview and keeps 100 for detail.
  assert.equal(prog.bindings.get('list')!.viewport?.has_overview,true);
  const state=prog.execution.manifest.views[chart1.viewId].state;
  assert.deepEqual([state.windowSize.initial,state.windowSize.max],[20,100]);
  assert.equal(chart1.maxWindowSize,100);
  assert.equal(chart1.windowSize, state.windowSize.initial);
  assert.equal(chart1.total, 45);
  assert.equal(chart1.fetched, 20);
  assert.ok(chart1.chartPayload);
  assert.deepEqual(JSON.parse(JSON.stringify(chart1.chartPayload)), chart1.chartPayload);
  assert.equal(chart1.chartPayload.dataColumns.length, 2);
  assert.equal(chart1.chartPayload.dataRows.length, 20);
  assert.ok(out.answerHtml.includes('<img src="chart_1.svg"'));
  assert.ok(out.answerHtml.includes('data-widget-id="chart-1"'));
  assert.equal(chart1.caption,'图 1：得分分布');
  assert.equal(chart1.tablePayload,undefined);
  const chart2 = out.answerWidgets?.[3]!;
  assert.equal(chart2.widgetId, 'chart-2');
  assert.equal(chart2.component, 'chart');
  assert.equal(chart2.interactive, 'bounded');
  assert.equal(chart2.tieNote, '第 2 位按 得分 存在榜单外并列项');
  assert.ok(chart2.chartPayload);
  assert.equal(chart2.chartPayload.dataRows.length, 2);
  assert.equal(chart2.caption,'图 2：前 2 名得分');
  // Initial render executes each distinct viewport slice once (Table Answer/Report shared=10, Chart Answer=20) and each bounded table once
  assert.equal(execCalls.filter(c => c.kind === 'viewport' && c.limit === 10).length, 1);
  assert.equal(execCalls.filter(c => c.kind === 'viewport' && c.limit === 20).length, 1);
  assert.equal(execCalls.filter(c => c.kind === 'viewport' && c.limit === 100).length, 0);
  assert.equal(execCalls.filter(c => c.kind === 'bounded').length, 2);
  // Report fit_to_view() Table defaults to 10 rows; bounded top(15) Table respects TOP and shows all 15 rows
  const repHtml = out.artifacts['rep.html'];
  assert.ok(repHtml.includes('共 45 条，展示前 10 条'));
  assert.ok(repHtml.includes('共 15 条'));
  assert.ok(repHtml.includes('item-015'));
  assert.ok(!repHtml.includes('item-016'));
}

// 3. An active delivery only acquires missing slices of the requested widget.
{
  const { model, execCalls } = makeModel();
  const prog = compile(src);
  const delivery=createDelivery(prog,{},{model,contextContractId});
  await assert.rejects(()=>delivery.renderWidgetViewport('table-1',20,10),/no active widgets/);
  await delivery.renderAnswer();
  execCalls.length=0;
  const page2 = await delivery.renderWidgetViewport('table-1',20,10);
  assert.equal(page2.widgetId, 'table-1');
  assert.equal(page2.component, 'table');
  assert.equal(page2.offset, 20);
  assert.equal(page2.windowSize, 10);
  assert.equal(page2.total, 45);
  assert.equal(page2.fetched, 10);
  assert.equal(page2.summary, '共 45 条，展示第 21–30 条');
  assert.ok(!('tableHtml' in page2));
  assert.deepEqual(page2.tablePayload,{
    columns:[{label:'编号'},{label:'得分 ↓',align:'right'}],
    rows:rows.slice(20,30).map(({id,score})=>[id,`${score}%`]),
  });
  assert.equal(execCalls.length, 1);
  assert.equal(execCalls[0].kind, 'viewport');

  // Chart viewport slice
  const chartSlice = await delivery.renderWidgetViewport('chart-1',20,10);
  assert.equal(chartSlice.widgetId, 'chart-1');
  assert.equal(chartSlice.component, 'chart');
  assert.equal(chartSlice.tablePayload, undefined);
  assert.ok(chartSlice.chartPayload);
  assert.deepEqual(JSON.parse(JSON.stringify(chartSlice.chartPayload)), chartSlice.chartPayload);
  assert.equal(chartSlice.chartPayload.dataRows.length, 10);
  assert.equal(chartSlice.chartPayload.dataRows[0][0], 'item-021');
  assert.equal(chartSlice.chartPayload.dataRows[9][0], 'item-030');
  assert.equal(chartSlice.summary, '共 45 条，展示第 21–30 条');
  // Same plan and slice as the table. The delivery shares the materialization.
  assert.equal(execCalls.length,1);
  const full=await delivery.renderWidgetViewport('chart-1',0,100);
  assert.equal(full.fetched,45);
  assert.equal(full.chartPayload?.dataRows.length,45);
  assert.equal(execCalls.length,2);
  assert.deepEqual(execCalls[1],{kind:'viewport',limit:100,offset:0});

  // Rejections
  await assert.rejects(() => delivery.renderWidgetViewport('table-2',0,10), /not a viewport table/);
  await assert.rejects(() => delivery.renderWidgetViewport('chart-2',0,10), /not a viewport chart/);
  await assert.rejects(() => delivery.renderWidgetViewport('table-9',0,10), /Unknown interactive table widget/);
  await assert.rejects(() => delivery.renderWidgetViewport('chart-9',0,10), /Unknown interactive widget/);
  await assert.rejects(() => delivery.renderWidgetViewport('table-1',-1,10), /non-negative/);
  await assert.rejects(() => delivery.renderWidgetViewport('table-1',0,101), /exceeds max_limit/);
  await assert.rejects(()=>delivery.renderWidgetViewport('chart-1',0,101),/exceeds max_limit/);
  assert.equal(execCalls.length,2);
  delivery.dispose();
  await assert.rejects(()=>delivery.renderWidgetViewport('chart-1',0,10),/active widgets|disposed/);
}

// 4. Server-side continuous time-axis LineChart uses compact horizontal ticks & keeps full timestamp in dataRows
{
  const start = Date.UTC(2026, 11, 20, 8, 0, 0);
  const timeRows = Array.from({ length: 24 }, (_, i) => ({
    ts: start + i * 3600_000,
    val: 10 + i,
  }));
  const fig = dariHost.renderFigure(
    'LineChart',
    { title: '时序趋势', x: 'ts', value: 'val', x_label: '时间', value_label: '速率', formats: { ts: { time_zone: 'UTC', date_style: 'DateTime' } } },
    timeRows,
    {
      ts: { kind: 'scalar', name: 'EpochMillis', semantic: 'Instant' } as any,
      val: { kind: 'scalar', name: 'Float' },
    },
  );
  assert.equal(fig.kind, 'chart');
  assert.ok(fig.chartPayload);
  const xAxis = fig.chartPayload.option.xAxis as any;
  assert.equal(xAxis.axisLabel.rotate, 0);
  assert.equal(xAxis.axisLabel.hideOverlap, true);
  assert.equal(xAxis.axisLabel.interval, undefined);
  assert.ok(String(xAxis.name).includes('UTC'), String(xAxis.name));
  assert.ok(fig.chartPayload.height <= 460, `expected compact height <= 460, got ${fig.chartPayload.height}`);
  assert.ok(!fig.content.includes('[UTC]</text>'), 'SVG ticks should not repeat [UTC] on every tick');
  assert.ok(String(fig.chartPayload.dataRows[0][0]).includes('2026-12-20 08:00:00 +00:00 [UTC]'));
}

// 5. Pivot Table in interactive Answer uses structured table payload + row×col summary + right alignment + table-N indexing
{
  const pivotModel:ModelExecutionPort={...testExecutor,
    execute(statement,_params,includeTotal,viewport){
      const {checked:plan}=statement as {checked:WireTemplate};
      if(plan.pivot){
        const pivotPayload = Array.from({ length: 24 }, (_, h) => ({
          index: new Date(h*3600000).toISOString(),
          cells: [['d0', h + 0.5], ['d1', h + 1.5]] as [string, number][],
        }));
        return {
          rows: [],
          columns:plan.columns,
          max_rows:plan.pivot.max_rows,
          pivot: pivotPayload,
        };
      }
      const limit = viewport?.limit ?? 20;
      const offset = viewport?.offset ?? 0;
      return {
        rows: rows.slice(offset, offset + limit),
        columns:plan.columns,
        max_rows: 100,
        ...(includeTotal ? { total: rows.length } : {}),
      };
    },
  };
  const pivotSrc = `
    data matrix = query! {
      from(ic::NETWORK_DEVICE_KPI as p)
      |> filter(p.device_name == "d0" || p.device_name == "d1")
      |> group_by({hour:p.ts,dev:p.device_name})
      |> project({hour:$.hour,dev:$.dev,rate:avg(p.cpu_usage)})
      |> order_by(asc($.hour)) |> top(48)
      |> pivot({ index: $.hour, columns: $.dev, values: $.rate, max_columns: 2 })
    };
    data list = query! {
      from(ic::NETWORK_DEVICE_KPI as x)
      |> project({ id: x.device_name, score: x.cpu_usage })
      |> order_by(asc($.id))
      |> fit_to_view()
    };
    answer tree! {
      Answer [
        Table(data = matrix, spec = { title: "小时矩阵" }),
        Table(data = list, spec = { title: "明细列表", labels: { id: "编号", score: "得分" } })
      ]
    };
  `;
  const prog = compile(pivotSrc);
  const out = await resolve(prog, {}, { contextContractId, model: pivotModel, interactiveAnswer: true });
  assert.deepEqual(out.answerTree,[{kind:'Widget',widgetId:'table-1'},{kind:'Widget',widgetId:'table-2'}]);
  assert.ok(out.answerHtml);
  assert.ok(out.answerHtml.includes('<td data-align="right" title="0.5%">0.5%</td>'));
  const pivot=out.answerWidgets?.[0].tablePayload;
  assert.ok(pivot);
  assert.deepEqual(pivot.columns,[{label:'hour'},{label:'d0',align:'right'},{label:'d1',align:'right'}]);
  assert.deepEqual(pivot.rows.map(row=>row.slice(1)),Array.from({length:24},(_,i)=>[`${i+0.5}%`,`${i+1.5}%`]));
  assert.equal(out.answerWidgets?.[0].widgetId, 'table-1');
  assert.equal(out.answerWidgets?.[0].interactive, 'bounded');
  assert.equal(out.answerWidgets?.[0].summary, '共 24 行 · 3 列');
  assert.equal(out.answerWidgets?.[1].widgetId, 'table-2');
  assert.equal(out.answerWidgets?.[1].interactive, 'viewport');
  // Preserve pivot width, formatted values and row count across the signed wire format.
  const secretKey=randomBytes(32);
  const archive=buildDeliverableHtml({
    answerHtml:out.answerHtml,tree:out.answerTree,widgets:[out.answerWidgets![0],{...out.answerWidgets![1],instanceId:'list',revision:0}],
    sourceDigest:prog.sourceDigest,deliveryId:out.deliveryId,sessionId:'pivot',workspaceRoot:process.cwd(),
    context:{epochMillis:0,now:new Date(0).toISOString(),timeZone:'UTC'},clientTimeZoneStatus:'resolved',contextContractId,secretKey,
  });
  assert.deepEqual(parseDeliverableHtml(archive,secretKey).manifest.widgets[0].tablePayload,pivot);
  // table-1 (pivot) rejects viewport slicing; table-2 still resolves correctly
  await assert.rejects(() => resolveWidgetViewport(prog, {}, { contextContractId, model: pivotModel, widgetId: 'table-1', offset: 0, windowSize: 10 }), /not a viewport table/);
  const t2 = await resolveWidgetViewport(prog, {}, { contextContractId, model: pivotModel, widgetId: 'table-2', offset: 10, windowSize: 10 });
  assert.equal(t2.widgetId, 'table-2');
  assert.equal(t2.fetched, 10);
  assert.equal(t2.summary, '共 45 条，展示第 11–20 条');
}

// 4. Report HTML uses card layout, responsive cleaned SVG, column alignment, and preserves archive
{
  const { model } = makeModel();
  const reportSrc = `
    data total_count = 42;
    ${src.replace('Report [', 'Report [\n      p ["汇总 ", UseValue(ref = total_count)],')}
  `;
  const prog = compile(reportSrc);
  const out = await resolve(prog, {}, { contextContractId, model, interactiveAnswer: true });
  const repHtml = out.artifacts['rep.html'];
  assert.ok(repHtml.includes('class="report-sheet"'));
  assert.ok(repHtml.includes('class="report-card report-table-card"'));
  assert.ok(repHtml.includes('class="report-card report-chart-card"'));
  assert.ok(repHtml.includes('class="report-card-header"'));
  assert.ok(repHtml.includes('class="table-scroll"'));
  assert.ok(repHtml.includes('num-col-2'));
  assert.ok(repHtml.includes('class="dari-ref"'));
  assert.ok(repHtml.includes('<svg class="chart" preserveAspectRatio="xMidYMid meet"'));
  const svgTag = repHtml.match(/<svg[^>]*>/)?.[0] ?? '';
  assert.ok(!/\swidth="/.test(svgTag), 'report SVG should strip hardcoded width');
  assert.ok(!/\sheight="/.test(svgTag), 'report SVG should strip hardcoded height');
  assert.ok(repHtml.includes('<script type="text/plain" id="dari-source">'));
  assert.ok(repHtml.includes('<script type="application/json" id="dari-context">'));
  const parsed = readReportPage(repHtml);
  assert.ok(!('error' in parsed), 'report archive should parse cleanly');
}

console.log('Interactive Answer tree & Table/Chart viewport slicing tests passed');

await closeTestModel();
