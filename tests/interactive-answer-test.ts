import assert from 'node:assert/strict';
import {
  check, resolve, resolveTableViewport, proofTarget,
  type ModelPort, type DatasetSymbol,
} from '../packages/dari-core/src/index.ts';
import { dariHost } from '../packages/dari-model/src/dari-host.ts';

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
    check_type(intent, encoded) {
      const vp = intent.steps.find(s => s.kind === 'viewport');
      const take = intent.steps.find((s): s is Extract<typeof s, { kind: 'take' }> => s.kind === 'take');
      const order = intent.steps.find((s): s is Extract<typeof s, { kind: 'order_by' }> => s.kind === 'order_by');
      const fields: Record<string, any> = {
        id: { kind: 'scalar', name: 'String' },
        score: { kind: 'scalar', name: 'Int' },
      };
      if (vp) {
        return {
          element: { kind: 'schema', fields },
          container: 'viewport',
          minRows: 0,
          maxRows: 100,
          viewport: { default_limit: 20, max_limit: 100 },
          hasTotal: true,
          receipt: proofTarget(intent, 'interactive-fixture-v1', encoded),
          plan: { kind: 'viewport', order },
        };
      }
      return {
        element: { kind: 'schema', fields },
        container: 'table',
        minRows: 0,
        maxRows: take?.count ?? rows.length,
        ...(take?.checkTie ? { boundaryTie: { limit: take.count, keys: ['score'], displayKeys: ['score'] } } : {}),
        receipt: proofTarget(intent, 'interactive-fixture-v1', encoded),
        plan: { kind: 'bounded', take, order },
      };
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
  report rep = tree! {
    Report [
      h1 ["明细报表"],
      Table(data = list, spec = { title: "报表清单", labels: { id: "编号", score: "得分" } })
    ]
  };
  answer tree! {
    Answer [
      h1 ["测试交付"],
      p ["完整清单与并列榜单"],
      Table(data = list, spec = { title: "完整清单", labels: { id: "编号", score: "得分" } }),
      Table(data = top2, spec = { title: "前 2 名", labels: { id: "编号", score: "得分" } }),
      UseReport(ref = rep)
    ]
  };
`;

// 1. Default mode remains Markdown with no answerHtml / answerWidgets
{
  const { model } = makeModel();
  const prog = check(src, model, { host: dariHost });
  const out = resolve(prog, {}, { model });
  assert.ok(out.answer.startsWith('# 测试交付'));
  assert.equal((out as any).answerHtml, undefined);
  assert.equal((out as any).answerWidgets, undefined);
}

// 2. interactiveAnswer: true emits clean HTML fragment + widget metadata + untruncated cell titles
{
  const { model, execCalls } = makeModel();
  const prog = check(src, model, { host: dariHost });
  const out = resolve(prog, {}, { model, interactiveAnswer: true });
  assert.ok(typeof out.answerHtml === 'string');
  assert.ok(!out.answerHtml.includes('<script'));
  assert.ok(out.answerHtml.includes('<h1>测试交付</h1>'));
  assert.ok(out.answerHtml.includes(`title="${longId}"`));
  assert.ok(out.answerHtml.includes(`>${longId}</td>`));
  assert.ok(out.answerHtml.includes('data-align="right"'));
  assert.ok(out.answerHtml.includes('第 2 位按 得分 存在榜单外并列项'));
  assert.equal(out.answerWidgets?.length, 2);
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
  // Initial render executes each distinct viewport slice once (Answer=10, Report=20)
  assert.equal(execCalls.filter(c => c.kind === 'viewport' && c.limit === 10).length, 1);
  assert.equal(execCalls.filter(c => c.kind === 'viewport' && c.limit === 20).length, 1);
  assert.equal(execCalls.filter(c => c.kind === 'bounded').length, 1);
  // Report static Table stays at 20 rows (A4 single-page friendly)
  const repHtml = out.artifacts['rep.html'];
  assert.ok(repHtml.includes('共 45 条，展示前 20 条'));
  assert.ok(repHtml.includes('item-020'));
  assert.ok(!repHtml.includes('item-021'));
}

// 3. resolveTableViewport evaluates ONLY the target viewport table
{
  const { model, execCalls } = makeModel();
  const prog = check(src, model, { host: dariHost });
  const page2 = resolveTableViewport(prog, {}, { model, widgetId: 'table-1', offset: 20, windowSize: 10 });
  assert.equal(page2.widgetId, 'table-1');
  assert.equal(page2.offset, 20);
  assert.equal(page2.windowSize, 10);
  assert.equal(page2.total, 45);
  assert.equal(page2.fetched, 10);
  assert.equal(page2.summary, '共 45 条，展示第 21–30 条');
  assert.ok(page2.tableHtml.includes('item-021'));
  assert.ok(page2.tableHtml.includes('item-030'));
  assert.ok(!page2.tableHtml.includes('item-031'));
  assert.equal(execCalls.length, 1);
  assert.equal(execCalls[0].kind, 'viewport');

  // Rejections
  assert.throws(() => resolveTableViewport(prog, {}, { model, widgetId: 'table-2', offset: 0, windowSize: 10 }), /not a viewport table/);
  assert.throws(() => resolveTableViewport(prog, {}, { model, widgetId: 'table-9', offset: 0, windowSize: 10 }), /Unknown interactive table widget/);
  assert.throws(() => resolveTableViewport(prog, {}, { model, widgetId: 'table-1', offset: -1, windowSize: 10 }), /non-negative/);
  assert.throws(() => resolveTableViewport(prog, {}, { model, widgetId: 'table-1', offset: 0, windowSize: 101 }), /exceeds max_limit/);
}

console.log('Interactive Answer HTML fragment & Table viewport slicing tests passed');
