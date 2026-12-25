import {fixtureProgram} from '../packages/dari-core/src/testing/model.ts';
import {reply,type Ast} from './surface-fixture.ts';
import assert from 'node:assert/strict';
import {
  check, resolve, resolveWidgetViewport, resolveTableViewport,
  type ModelPort, type DatasetSymbol,
} from '../packages/dari-core/src/index.ts';
import { dariHost } from '../packages/dari-model/src/dari-host.ts';
import { readReportPage } from '../packages/dari-model/src/report-archive.ts';

const longId = 'EnterpriseNetworkLTP-EntNetworkElementView-VERY-LONG-PORT-IDENTIFIER-0123456789ABCDEF-99999';
const rows = Array.from({ length: 45 }, (_, i) => ({
  id: i === 0 ? longId : `item-${String(i + 1).padStart(3, '0')}`,
  score: i < 4 ? 100 : 100 - i,
}));

const ds: DatasetSymbol = {
  kind: 'dataset',
  id: 'items',
  symbol: 'demo::Item',
  identityKeys: ['id'],
  members: {
    id: { symbol: 'id', kind: 'dimension', id: 'id', owner: 'items', type: { kind: 'scalar', name: 'String' } },
    score: { symbol: 'score', kind: 'dimension', id: 'score', owner: 'items', type: { kind: 'scalar', name: 'Int' } },
  },
};

function makeModel() {
  const execCalls: { kind: string; offset?: number; limit?: number }[] = [];
  const model: ModelPort = {
    contractId: 'interactive-fixture-v1',
    implementationId: 'interactive-fixture-impl-v1',
    datasets: { 'demo::Item': ds },
    compileProgram:fixtureProgram,
    compileSurface(ast) {
      const vp = ast.steps.at(-1).name==='fit_to_view';
      const order = ast.steps.find((s:Ast)=>s.name==='order_by').args;
      const top = ast.steps.find((s:Ast)=>s.name==='top');
      const take = top && {count:top.args[0].value,checkTie:top.args.length>1};
      assert.equal(order[0].args[0].path[0],'score');
      if(take)assert.equal(top.args[1].args[0].path[0],'id');
      const fields: Record<string, any> = {
        id: { kind: 'scalar', name: 'String' },
        score: { kind: 'scalar', name: 'Int' },
      };
      if (vp) {
        return reply('interactive-fixture-v1',ast,{
          element: { kind: 'schema', fields },
          container: 'viewport',
          minRows: 0,
          maxRows: 100,
          viewport: { default_limit: 20, max_limit: 100 },
          hasTotal: true,
          plan: { kind: 'viewport', order },
        });
      }
      return reply('interactive-fixture-v1',ast,{
        element: { kind: 'schema', fields },
        container: 'table',
        minRows: 0,
        maxRows: take?.count ?? rows.length,
        ...(take?.checkTie ? { boundaryTie: { limit: take.count, keys: ['score'], displayKeys: ['score'] } } : {}),
        plan: { kind: 'bounded', take, order },
      });
    },
    execute(plan: any, _params, includeTotal, viewport) {
      const columns = [
        { name: 'id', type: 'String', nullable: false },
        { name: 'score', type: 'Int', nullable: false },
      ];
      if (plan.kind === 'viewport') {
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
      const limit = plan.take?.count ?? rows.length;
      execCalls.push({ kind: 'bounded', limit });
      const tied = !!plan.take?.checkTie && rows.length > limit && rows[limit - 1].score === rows[limit].score;
      return {
        rows: rows.slice(0, limit),
        columns,
        max_rows: limit,
        ...(plan.take?.checkTie ? { boundaryTie: { tied, rank: limit, keys: ['score'] } } : {}),
      };
    },
  };
  return { model, execCalls };
}

const src = `
  data list = query! {
    from(demo::Item as x)
    |> project({ id: x.id, score: x.score })
    |> order_by(desc($.score), asc($.id))
    |> fit_to_view()
  };
  data top2 = query! {
    from(demo::Item as x)
    |> project({ id: x.id, score: x.score })
    |> order_by(desc($.score))
    |> top(2, asc($.id))
  };
  data top15 = query! {
    from(demo::Item as x)
    |> project({ id: x.id, score: x.score })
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

// 1. Default mode remains Markdown with no answerHtml / answerWidgets
{
  const { model } = makeModel();
  const prog = check(src, model, { host: dariHost });
  const out = await resolve(prog, {}, { model });
  assert.ok(out.answer.startsWith('# 测试交付'));
  assert.equal((out as any).answerHtml, undefined);
  assert.equal((out as any).answerWidgets, undefined);
}

// 2. interactiveAnswer: true emits clean HTML fragment + widget metadata + untruncated cell titles
{
  const { model, execCalls } = makeModel();
  const prog = check(src, model, { host: dariHost });
  const out = await resolve(prog, {}, { model, interactiveAnswer: true });
  assert.ok(typeof out.answerHtml === 'string');
  assert.ok(!out.answerHtml.includes('<script'));
  assert.ok(out.answerHtml.includes('<h1>测试交付</h1>'));
  assert.ok(out.answerHtml.includes(`title="${longId}"`));
  assert.ok(out.answerHtml.includes(`>${longId}</td>`));
  assert.ok(out.answerHtml.includes('data-align="right"'));
  assert.ok(out.answerHtml.includes('第 2 位按 得分 存在榜单外并列项'));
  assert.equal(out.answerWidgets?.length, 4);
  assert.deepEqual(out.answerWidgets?.[0], {
    widgetId: 'table-1',
    component: 'table',
    binding: 'list',
    interactive: 'viewport',
    title: '完整清单',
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
  // Chart widgets (chart-1 viewport, chart-2 bounded with tie note)
  const chart1 = out.answerWidgets?.[2]!;
  assert.equal(chart1.widgetId, 'chart-1');
  assert.equal(chart1.component, 'chart');
  assert.equal(chart1.binding, 'list');
  assert.equal(chart1.interactive, 'viewport');
  assert.equal(chart1.windowSize, 100);
  assert.equal(chart1.total, 45);
  assert.equal(chart1.fetched, 45);
  assert.ok(chart1.chartPayload);
  assert.deepEqual(JSON.parse(JSON.stringify(chart1.chartPayload)), chart1.chartPayload);
  assert.equal(chart1.chartPayload.dataColumns.length, 2);
  assert.equal(chart1.chartPayload.dataRows.length, 45);
  assert.ok(out.answerHtml.includes('data-dari-widget="chart"'));
  assert.ok(out.answerHtml.includes('data-widget-id="chart-1"'));
  assert.ok(out.answerHtml.includes('<img src="chart_1.svg"'));
  assert.ok(out.answerHtml.includes('<span class="dari-table-caption">图 1：得分分布</span>'));
  const chart2 = out.answerWidgets?.[3]!;
  assert.equal(chart2.widgetId, 'chart-2');
  assert.equal(chart2.component, 'chart');
  assert.equal(chart2.interactive, 'bounded');
  assert.equal(chart2.tieNote, '第 2 位按 得分 存在榜单外并列项');
  assert.ok(chart2.chartPayload);
  assert.equal(chart2.chartPayload.dataRows.length, 2);
  assert.ok(out.answerHtml.includes('<span class="dari-table-caption">图 2：前 2 名得分</span>'));
  // Initial render executes each distinct viewport slice once (Table Answer/Report shared=10, Chart Answer=100) and each bounded table once
  assert.equal(execCalls.filter(c => c.kind === 'viewport' && c.limit === 10).length, 1);
  assert.equal(execCalls.filter(c => c.kind === 'viewport' && c.limit === 20).length, 0);
  assert.equal(execCalls.filter(c => c.kind === 'viewport' && c.limit === 100).length, 1);
  assert.equal(execCalls.filter(c => c.kind === 'bounded').length, 2);
  // Report fit_to_view() Table defaults to 10 rows; bounded top(15) Table respects TOP and shows all 15 rows
  const repHtml = out.artifacts['rep.html'];
  assert.ok(repHtml.includes('共 45 条，展示前 10 条'));
  assert.ok(repHtml.includes('共 15 条'));
  assert.ok(repHtml.includes('item-015'));
  assert.ok(!repHtml.includes('item-016'));
}

// 3. resolveTableViewport / resolveWidgetViewport evaluates ONLY the target viewport widget
{
  const { model, execCalls } = makeModel();
  const prog = check(src, model, { host: dariHost });
  const page2 = await resolveTableViewport(prog, {}, { model, widgetId: 'table-1', offset: 20, windowSize: 10 });
  assert.equal(page2.widgetId, 'table-1');
  assert.equal(page2.component, 'table');
  assert.equal(page2.offset, 20);
  assert.equal(page2.windowSize, 10);
  assert.equal(page2.total, 45);
  assert.equal(page2.fetched, 10);
  assert.equal(page2.summary, '共 45 条，展示第 21–30 条');
  assert.ok(page2.tableHtml?.includes('item-021'));
  assert.ok(page2.tableHtml?.includes('item-030'));
  assert.ok(!page2.tableHtml?.includes('item-031'));
  assert.equal(execCalls.length, 1);
  assert.equal(execCalls[0].kind, 'viewport');

  // Chart viewport slice
  const chartSlice = await resolveWidgetViewport(prog, {}, { model, widgetId: 'chart-1', offset: 20, windowSize: 10 });
  assert.equal(chartSlice.widgetId, 'chart-1');
  assert.equal(chartSlice.component, 'chart');
  assert.equal(chartSlice.tableHtml, undefined);
  assert.ok(chartSlice.chartPayload);
  assert.deepEqual(JSON.parse(JSON.stringify(chartSlice.chartPayload)), chartSlice.chartPayload);
  assert.equal(chartSlice.chartPayload.dataRows.length, 10);
  assert.equal(chartSlice.chartPayload.dataRows[0][0], 'item-021');
  assert.equal(chartSlice.chartPayload.dataRows[9][0], 'item-030');
  assert.equal(chartSlice.summary, '共 45 条，展示第 21–30 条');
  assert.equal(execCalls.length, 2);

  // Rejections
  await assert.rejects(() => resolveTableViewport(prog, {}, { model, widgetId: 'table-2', offset: 0, windowSize: 10 }), /not a viewport table/);
  await assert.rejects(() => resolveWidgetViewport(prog, {}, { model, widgetId: 'chart-2', offset: 0, windowSize: 10 }), /not a viewport chart/);
  await assert.rejects(() => resolveTableViewport(prog, {}, { model, widgetId: 'table-9', offset: 0, windowSize: 10 }), /Unknown interactive table widget/);
  await assert.rejects(() => resolveWidgetViewport(prog, {}, { model, widgetId: 'chart-9', offset: 0, windowSize: 10 }), /Unknown interactive widget/);
  await assert.rejects(() => resolveTableViewport(prog, {}, { model, widgetId: 'table-1', offset: -1, windowSize: 10 }), /non-negative/);
  await assert.rejects(() => resolveTableViewport(prog, {}, { model, widgetId: 'table-1', offset: 0, windowSize: 101 }), /exceeds max_limit/);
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

// 5. Pivot Table in interactive Answer uses unified dari-table-widget + row×col summary + right alignment + table-N indexing
{
  const pivotFields: Record<string, any> = {
    hour: { kind: 'scalar', name: 'Int' },
    dev: { kind: 'scalar', name: 'String' },
    rate: { kind: 'scalar', name: 'Float' },
  };
  const pivotModel: ModelPort = {
    contractId: 'pivot-answer-v1',
    implementationId: 'pivot-answer-impl-v1',
    datasets: {
      'demo::P': {
        kind: 'dataset',
        id: 'p',
        symbol: 'demo::P',
        identityKeys: ['hour', 'dev'],
        members: {
          hour: { symbol: 'hour', kind: 'dimension', id: 'hour', owner: 'p', type: pivotFields.hour },
          dev: { symbol: 'dev', kind: 'dimension', id: 'dev', owner: 'p', type: pivotFields.dev },
          rate: { symbol: 'rate', kind: 'measure', id: 'rate', owner: 'p', type: pivotFields.rate },
        },
      },
      'demo::Item': ds,
    },
    compileProgram:fixtureProgram,
    compileSurface(ast) {
      const last = ast.steps.at(-1);
      if (last.name === 'pivot') {
        const args=Object.fromEntries(last.args[0].fields.map((f:Ast)=>[f.name,f.value.path?.[0]??f.value.value]));
        assert.deepEqual(args,{index:'hour',columns:'dev',values:'rate',max_columns:2});
        const options={index:args.index,columns:args.columns,values:args.values,max_columns:args.max_columns,max_rows:100};
        return reply('pivot-answer-v1',ast,{
          element: { kind: 'schema', fields: pivotFields },
          container: 'table',
          maxRows: options.max_rows,
          pivotIndexBound: 24, pivotColumnBound: 2, pivot: options,
          plan: { kind: 'pivot', options: options },
        });
      }
      return reply('pivot-answer-v1',ast,{
        element: { kind: 'schema', fields: { id: { kind: 'scalar', name: 'String' }, score: { kind: 'scalar', name: 'Int' } } },
        container: 'viewport',
        minRows: 0,
        maxRows: 100,
        viewport: { default_limit: 20, max_limit: 100 },
        hasTotal: true,
        plan: { kind: 'viewport' },
      });
    },
    execute(plan: any, _params, includeTotal, viewport) {
      if (plan.kind === 'pivot') {
        const pivotPayload = Array.from({ length: 24 }, (_, h) => ({
          index: h,
          cells: [['d0', h + 0.5], ['d1', h + 1.5]] as [string, number][],
        }));
        return {
          rows: [],
          columns: [
            { name: 'hour', type: 'Int', nullable: false },
            { name: 'dev', type: 'String', nullable: false },
            { name: 'rate', type: 'Float', nullable: false },
          ],
          max_rows: plan.options.max_rows,
          pivot: pivotPayload,
        };
      }
      const limit = viewport?.limit ?? 20;
      const offset = viewport?.offset ?? 0;
      return {
        rows: rows.slice(offset, offset + limit),
        columns: [
          { name: 'id', type: 'String', nullable: false },
          { name: 'score', type: 'Int', nullable: false },
        ],
        max_rows: 100,
        ...(includeTotal ? { total: rows.length } : {}),
      };
    },
  };
  const pivotSrc = `
    data matrix = query! {
      from(demo::P as p)
      |> filter(p.dev == "d0" || p.dev == "d1")
      |> project({ hour: p.hour, dev: p.dev, rate: p.rate })
      |> pivot({ index: $.hour, columns: $.dev, values: $.rate, max_columns: 2 })
    };
    data list = query! {
      from(demo::Item as x)
      |> project({ id: x.id, score: x.score })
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
  const prog = check(pivotSrc, pivotModel, { host: dariHost });
  const out = await resolve(prog, {}, { model: pivotModel, interactiveAnswer: true });
  assert.ok(!out.answerHtml.includes('dari-pivot-table'), 'should use unified dari-table-widget');
  assert.ok(out.answerHtml.includes('data-widget-id="table-1"'));
  assert.ok(out.answerHtml.includes('共 24 行 · 3 列'));
  assert.ok(out.answerHtml.includes('title="hour"'));
  assert.ok(out.answerHtml.includes('<td data-align="right" title="0.5">0.5</td>'));
  assert.equal(out.answerWidgets?.[0].widgetId, 'table-1');
  assert.equal(out.answerWidgets?.[0].interactive, 'bounded');
  assert.equal(out.answerWidgets?.[0].summary, '共 24 行 · 3 列');
  assert.equal(out.answerWidgets?.[1].widgetId, 'table-2');
  assert.equal(out.answerWidgets?.[1].interactive, 'viewport');
  // table-1 (pivot) rejects viewport slicing; table-2 still resolves correctly
  await assert.rejects(() => resolveWidgetViewport(prog, {}, { model: pivotModel, widgetId: 'table-1', offset: 0, windowSize: 10 }), /not a viewport table/);
  const t2 = await resolveWidgetViewport(prog, {}, { model: pivotModel, widgetId: 'table-2', offset: 10, windowSize: 10 });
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
  const prog = check(reportSrc, model, { host: dariHost });
  const out = await resolve(prog, {}, { model, interactiveAnswer: true });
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

console.log('Interactive Answer HTML fragment & Table/Chart viewport slicing tests passed');
