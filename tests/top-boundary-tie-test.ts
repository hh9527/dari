import {fixtureProgram} from '../packages/dari-core/src/testing/model.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, resolve, analyze, type ModelPort, type DatasetSymbol } from '../packages/dari-core/src/index.ts';
import {reply,type Ast} from './surface-fixture.ts';
import { createIntegration } from '../packages/dari-model/src/dari-integration.ts';
import { openModel } from '../packages/dari-model/src/telora-model.ts';
import { dariHost } from '../packages/dari-model/src/dari-host.ts';

// 1. Fixture tests for compiler, runtime, Table/Chart annotations, Option alias, and rejections
const ds: DatasetSymbol = {
  kind: 'dataset', id: 'score', symbol: 'demo::Score',
  identityKeys: ['id'],
  members: {
    id: { symbol: 'id', kind: 'dimension', id: 'id', owner: 'score', type: { kind: 'scalar', name: 'String' } },
    grp: { symbol: 'grp', kind: 'dimension', id: 'grp', owner: 'score', type: { kind: 'scalar', name: 'String' } },
    a: { symbol: 'a', kind: 'dimension', id: 'a', owner: 'score', type: { kind: 'scalar', name: 'Int' } },
    b: { symbol: 'b', kind: 'dimension', id: 'b', owner: 'score', type: { kind: 'scalar', name: 'Int' } },
  },
};

function makeFixtureModel(rows: { id: string; grp: string; a: number; b: number }[]): ModelPort {
  const model: ModelPort = {
    contractId: 'tie-fixture-v1',
    implementationId: 'tie-fixture-impl-v1',
    datasets: { 'demo::Score': ds },
    compileProgram:fixtureProgram,
    compileSurface(ast) {
      const find=(name:string):Ast|undefined=>ast.steps.find((s:Ast)=>s.name===name);
      const projection=find('project')!.args[0];
      const fields=Object.fromEntries(projection.fields.map((field:Ast)=>{
        const name=field.value.path.at(-1);
        assert.equal(field.name,name);
        return [name,ds.members[name].type];
      }));
      const order:Ast[]=find('order_by')?.args??[];
      const orderKeys=order.map(term=>term.args[0].path[0]);
      const top=find('top');
      const limit=top?.args[0].value;
      const ties:Ast[]=top?.args.slice(1)??[];
      const checkTie=!!top&&order.length>0&&!orderKeys.includes('id');
      const viewport=!!find('fit_to_view');
      const filter=find('filter')?.args[0];
      if(filter){
        assert.equal(filter.op,'==');
        assert.deepEqual(filter.left.path,['s','id']);
      }
      return reply('tie-fixture-v1',ast,{
        element:{kind:'schema',fields},container:viewport?'viewport':'table',minRows:0,
        resultKind:ast.steps.at(-1).name==='into_opt'?'into_opt':undefined,
        maxRows:viewport?100:limit??(filter?1:rows.length),
        ...(viewport?{viewport:{default_limit:20,max_limit:100},hasTotal:true}:{}),
        ...(checkTie?{boundaryTie:{limit,keys:orderKeys,displayKeys:orderKeys}}:{}),
        plan:{fields,limit,orderKeys,checkTie,sortTerms:[...order,...ties],id:filter?.right.value},
      });
    },
    execute(plan: any) {
      const { fields, sortTerms, orderKeys, checkTie } = plan;
      const data = rows.filter(row=>plan.id===undefined||row.id===plan.id);
      if (sortTerms.length) {
        data.sort((x: any, y: any) => {
          for (const t of sortTerms) {
            const k = t.args[0].path[0];
            const cmp = x[k] < y[k] ? -1 : x[k] > y[k] ? 1 : 0;
            if (cmp !== 0) return t.name === 'desc' ? -cmp : cmp;
          }
          return x.id.localeCompare(y.id);
        });
      }
      const limit = plan.limit ?? data.length;
      const tied = checkTie && data.length > limit && orderKeys.every((k: string) => data[limit - 1][k] === data[limit][k]);
      const sliced = data.slice(0, limit).map(r => Object.fromEntries(Object.keys(fields).map(k => [k, (r as any)[k]])));
      const columns = Object.entries(fields).map(([name, t]: any) => ({ name, type: t.name, nullable: false }));
      return {
        rows: sliced, columns, max_rows: limit,
        ...(checkTie
          ? { boundaryTie: { tied, rank: limit, keys: orderKeys } }
          : {}),
      };
    },
  };
  return model;
}

const sampleRows = [
  { id: 'd1', grp: 'g1', a: 10, b: 5 },
  { id: 'd2', grp: 'g1', a: 10, b: 5 },
  { id: 'd3', grp: 'g1', a: 10, b: 3 },
  { id: 'd4', grp: 'g2', a: 7, b: 9 },
];

{
  const model = makeFixtureModel(sampleRows);
  const src = `
    data tied = query! {
      from(demo::Score as s)
      |> project({ id: s.id, a: s.a, b: s.b })
      |> order_by(desc($.a))
      |> top(2, asc($.id))
    };
    data multi_untied = query! {
      from(demo::Score as s)
      |> project({ id: s.id, a: s.a, b: s.b })
      |> order_by(desc($.a), desc($.b))
      |> top(2, asc($.id))
    };
    data best = query! {
      from(demo::Score as s)
      |> project({ id: s.id, a: s.a })
      |> order_by(desc($.a))
      |> top(1, asc($.id))
      |> into_opt()
    };
    data best_alias = best;
    answer tree! { Answer [
      if tied.has_boundary_tie [p ["TIED"]] else [p ["CLEAN"]],
      if multi_untied.has_boundary_tie [p ["MULTI_TIED"]] else [p ["MULTI_CLEAN"]],
      if best_alias.has_boundary_tie [p ["BEST_TIED"]] else [p ["BEST_CLEAN"]],
      Table(data = tied, spec = { title: "并列榜单" }),
      Table(data = tied, spec = { title: "带标签并列榜单", labels: { id: "编号", a: "得分" } }),
      BarChart(data = tied, spec = { title: "并列柱图", category: $.id, value: $.a }),
      BarChart(data = tied, spec = { title: "带标签并列柱图", category: $.id, value: $.a, value_label: "得分" }),
      Table(data = multi_untied, spec = { title: "无并列榜单" }),
      BarChart(data = multi_untied, spec = { title: "无并列柱图", category: $.id, value: $.a }),
    ] };
  `;
  const prog = check(src, model, { host: dariHost });
  const out = await resolve(prog, {}, { model });
  assert.ok(out.answer.includes('TIED'));
  assert.ok(out.answer.includes('MULTI_CLEAN'));
  assert.ok(out.answer.includes('BEST_TIED'));
  assert.ok(out.answer.includes('共 2 条（第 2 位按 a 存在榜单外并列项）'));
  assert.ok(out.answer.includes('共 2 条（第 2 位按 得分 存在榜单外并列项）'));
  assert.ok(!out.answer.includes('第 2 位按 得分 ↓ 存在榜单外并列项'));
  assert.ok(!out.answer.includes('第 2 位按 得分↓ 存在榜单外并列项'));
  assert.ok(out.answer.includes('并列柱图（第 2 位按 a 存在榜单外并列项）'));
  assert.ok(out.answer.includes('带标签并列柱图（第 2 位按 得分 存在榜单外并列项）'));
  assert.ok(out.dataDocument.includes('第 2 位按 得分 存在榜单外并列项'));
  assert.ok(out.answer.includes('无并列榜单'));
  assert.ok(!out.answer.includes('第 2 位按 a、b 存在榜单外并列项'));
  assert.ok(!out.answer.includes('无并列柱图（第'));
  assert.equal(out.values.tied.length, 2);
  assert.deepEqual(out.values.tied.map((r: any) => r.id), ['d1', 'd2']);

  assert.throws(() => check(`data r = query! { from(demo::Score as s) |> project({ id: s.id, a: s.a }) |> order_by(desc($.a)) |> fit_to_view() }; answer tree! { Answer [UseValue(ref = r.has_boundary_tie)] };`, model), /has_boundary_tie is only available on top\(N\)/);
  assert.throws(() => check(`data r = query! { from(demo::Score as s) |> filter(s.id == "d1") |> project({ id: s.id }) |> into_opt() }; answer tree! { Answer [UseValue(ref = r.has_boundary_tie)] };`, model), /has_boundary_tie is only available on Table or top\(1\)/);
}

// Exercise ranking validation in the actual model.
const wasmPath = process.argv[2] ?? fileURLToPath(new URL('../../lab-ontology/dist/ontology_ic.wasm', import.meta.url));
if (existsSync(wasmPath)) {
  const dir = mkdtempSync(join(tmpdir(), 'dari-top-tie-'));
  const dbPath = join(dir, 'ic-tie.sqlite');
  try {
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE T_CURRENT_ALARM (
        CSN INTEGER,
        ALARMNAME TEXT,
        SEVERITY INTEGER,
        RESID TEXT,
        FIRSTOCCURUTC INTEGER,
        TENANTID TEXT,
        PROJECTID TEXT,
        NEIDENTIFIER TEXT
      );
      INSERT INTO T_CURRENT_ALARM VALUES
        (1, 'Alpha', 1, 'd1', 1000, 't1', 'p1', 'd1'),
        (2, 'Alpha', 1, 'd1', 1001, 't1', 'p1', 'd1'),
        (3, 'Alpha', 1, 'd1', 1002, 't1', 'p1', 'd1'),
        (4, 'Beta',  1, 'd2', 1000, 't1', 'p1', 'd2'),
        (5, 'Beta',  1, 'd2', 1001, 't1', 'p1', 'd2'),
        (6, 'Gamma', 1, 'd3', 1000, 't1', 'p1', 'd3'),
        (7, 'Gamma', 1, 'd3', 1001, 't1', 'p1', 'd3'),
        (8, 'Delta', 1, 'd4', 1000, 't1', 'p1', 'd4');
    `);
    db.close();

    const integration = await createIntegration({ model: wasmPath, database: dbPath, dialect: 'Sqlite' });
    const pgBridge = await openModel(wasmPath, 'Postgres');
    const uqlBridge = await openModel(wasmPath, 'Uql');
    try {
      const ranked=(steps:string)=>`data r=query! {from(ic::CURRENT_ALARM as s)
        |> project({id:s.alarm_sequence_number,grp:s.alarm_name,a:s.severity})
        |> ${steps}}; answer tree! {Answer [Table(data=r)]};`;
      const reject=(steps:string,expression:string,reason:RegExp)=>{
        const source=ranked(steps);
        const diagnostics=analyze(source,integration.checker,integration.options).diagnostics;
        assert.equal(diagnostics.length,1,JSON.stringify(diagnostics));
        const [d]=diagnostics;
        assert.equal(d.stage,'model');
        assert.match(d.message,reason);
        assert.equal(source.slice(d.at,d.end),expression);
        assert.equal(d.expression,expression);
      };
      reject('order_by(desc($.a)) |> top(2,$.id)','$.id',/asc\/desc/);
      reject('top_per({grp:$.grp},desc($.a),1,$.id)','$.id',/asc or desc/);
      for(const op of ['top_per','wide_per','truncate_per'])reject(`${op}($.grp,desc($.a),1,asc($.id))`,'$.grp',/named .* keys or identity/);
      check(ranked('top_per({grp:$.grp},desc($.a),1,asc($.id)) |> order_by(asc($.id)) |> top(5)'),integration.checker,integration.options);
      check(`data r=query! {from(ic::CURRENT_ALARM as s) |> top_per(s,desc(s.severity),1)
        |> project({id:s.alarm_sequence_number}) |> order_by(asc($.id)) |> top(5)}; answer tree! {Answer []};`,integration.checker,integration.options);
      const e2eSrc = `
        data top2_tied = query! {
          from(ic::CURRENT_ALARM as a)
          |> group_by({ name: a.alarm_name })
          |> project({ name: $.name, cnt: count() })
          |> order_by(desc($.cnt))
          |> top(2, asc($.name))
        };
        data top2_hidden = query! {
          from(ic::CURRENT_ALARM as a)
          |> group_by({ name: a.alarm_name })
          |> project({ name: $.name, cnt: count() })
          |> order_by(desc($.cnt))
          |> top(2, asc($.name))
          |> project({ name: $.name })
        };
        data top3_clean = query! {
          from(ic::CURRENT_ALARM as a)
          |> group_by({ name: a.alarm_name })
          |> project({ name: $.name, cnt: count() })
          |> order_by(desc($.cnt))
          |> top(3, asc($.name))
        };
        data top2_multi_clean = query! {
          from(ic::CURRENT_ALARM as a)
          |> group_by({ name: a.alarm_name })
          |> project({ name: $.name, cnt: count() })
          |> order_by(desc($.cnt), asc($.name))
          |> top(2)
        };
        data top1_opt = query! {
          from(ic::CURRENT_ALARM as a)
          |> group_by({ name: a.alarm_name })
          |> project({ name: $.name, cnt: count() })
          |> order_by(desc($.cnt))
          |> top(1, asc($.name))
          |> into_opt()
        };
        data top1_alias = top1_opt;
        data top_unique = query! {
          from(ic::CURRENT_ALARM as a)
          |> project({ csn: a.alarm_sequence_number, name: a.alarm_name })
          |> order_by(asc($.csn))
          |> top(2)
        };
        data per_grp = query! {
          from(ic::CURRENT_ALARM as a)
          |> project({ name: a.alarm_name, csn: a.alarm_sequence_number, sev: a.severity })
          |> top_per({ name: $.name }, desc($.sev), 2, asc($.csn))
          |> order_by(asc($.name), asc($.csn))
          |> top(20)
        };
        data sub_top2 = query! {
          from(ic::CURRENT_ALARM as a)
          |> group_by({ name: a.alarm_name })
          |> project({ name: $.name, cnt: count() })
          |> order_by(desc($.cnt))
          |> top(2, asc($.name))
        };
        data downstream = query! {
          sub_top2 |> project({ name: $.name }) |> order_by(asc($.name)) |> top(5)
        };
        answer tree! { Answer [
          if top2_tied.has_boundary_tie [p ["T2_TIED"]] else [p ["T2_CLEAN"]],
          if top2_hidden.has_boundary_tie [p ["TH_TIED"]] else [p ["TH_CLEAN"]],
          if top3_clean.has_boundary_tie [p ["T3_TIED"]] else [p ["T3_CLEAN"]],
          if top2_multi_clean.has_boundary_tie [p ["TM_TIED"]] else [p ["TM_CLEAN"]],
          if top1_alias.has_boundary_tie [p ["T1_TIED"]] else [p ["T1_CLEAN"]],
          if top_unique.has_boundary_tie [p ["TU_TIED"]] else [p ["TU_CLEAN"]],
          Table(data = top2_tied, spec = { title: "告警 Top 2" }),
          BarChart(data = top2_tied, spec = { title: "告警 Top 2 图", category: $.name, value: $.cnt }),
          Table(data = top2_hidden, spec = { title: "隐式键 Top 2" }),
          Table(data = top3_clean, spec = { title: "告警 Top 3" }),
          Table(data = per_grp, spec = { title: "分组 Top 2" }),
          Table(data = downstream, spec = { title: "下游引用 Top 2" }),
        ] };
      `;
      const checked = check(e2eSrc, integration.checker, integration.options);
      const out = await resolve(checked, {}, { model: integration.executor, host: integration.options.host, contextContractId: integration.options.contextContractId });
      assert.ok(out.answer.includes('T2_TIED'));
      assert.ok(out.answer.includes('TH_TIED'));
      assert.ok(out.answer.includes('T3_CLEAN'));
      assert.ok(out.answer.includes('TM_CLEAN'));
      assert.ok(out.answer.includes('T1_CLEAN'));
      assert.ok(out.answer.includes('TU_CLEAN'));
      assert.deepEqual(out.values.top2_tied.map((r: any) => r.name), ['Alpha', 'Beta']);
      assert.deepEqual(out.values.top2_hidden.map((r: any) => r.name), ['Alpha', 'Beta']);
      assert.deepEqual(Object.keys(out.values.top2_hidden[0]), ['name']);
      assert.deepEqual(out.values.downstream.map((r: any) => r.name), ['Alpha', 'Beta']);
      assert.ok(out.answer.includes('共 2 条（第 2 位按 cnt 存在榜单外并列项）'));
      assert.ok(out.answer.includes('告警 Top 2 图（第 2 位按 cnt 存在榜单外并列项）'));

      // Verify Postgres & UQL SQL generation cleanly handles boundary_tie, hidden tie cols, and top_per tie_break
      for (const [label, bridge] of [['Postgres', pgBridge], ['Uql', uqlBridge]] as const) {
        const c = check(e2eSrc, bridge.model, integration.options);
        const bTied = bridge.bind(c.bindings.get('top2_tied')!.modelPlan, []);
        assert.ok(bTied.boundary_tie, `${label} top2_tied should carry boundary_tie`);
        assert.match(bTied.sql, /LIMIT 3/i, `${label} top2_tied should probe LIMIT 3`);
        const bHidden = bridge.bind(c.bindings.get('top2_hidden')!.modelPlan, []);
        assert.ok(bHidden.boundary_tie, `${label} top2_hidden should carry boundary_tie`);
        assert.match(bHidden.sql, /__dari_tie_0/, `${label} top2_hidden should project hidden tie column`);
        const bUnique = bridge.bind(c.bindings.get('top_unique')!.modelPlan, []);
        assert.equal(bUnique.boundary_tie, undefined, `${label} top_unique should skip boundary_tie`);
        const bDown = bridge.bind(c.bindings.get('downstream')!.modelPlan, []);
        assert.match(bDown.sql, /LIMIT 2\b/i, `${label} downstream subquery must stay LIMIT 2`);
        const bPer = bridge.bind(c.bindings.get('per_grp')!.modelPlan, []);
        assert.match(bPer.sql, /ROW_NUMBER\(\)/i, `${label} per_grp uses window function`);
      }
      console.log('top(N) boundary tie detection & top_per stability tie-breakers passed (fixture + IC wasm + Sqlite/Postgres/Uql)');
    } finally {
      await integration.close();
      await pgBridge.close();
      await uqlBridge.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
} else {
  console.log('top(N) boundary tie detection fixture tests passed (ontology_ic.wasm not found)');
}
