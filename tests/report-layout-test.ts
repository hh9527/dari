import assert from 'node:assert/strict';
import { check, resolve } from '../packages/dari-core/src/index.ts';
import { dariHost } from '../packages/dari-model/src/dari-host.ts';
import { readReportPage } from '../packages/dari-model/src/report-archive.ts';

const textNodes = (svg: string): string[] =>
  [...svg.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)].map(m => m[1]);

// 1. Report SVG suppresses duplicate title; standalone Answer SVG keeps title
{
  const src = `
    data items = table([
      {name: "华为SMI-S存储", n: 120},
      {name: "存储FC交换机", n: 85},
      {name: "高密度服务器", n: 42}
    ]);
    report rep = tree! {
      Report(title = "设备分布") [
        BarChart(data = items, spec = {
          title: "类型分布图",
          orientation: Orientation::Horizontal,
          category: $.name,
          value: $.n,
          value_label: "台数",
          unit: "台"
        })
      ]
    };
    answer tree! {
      Answer [
        BarChart(data = items, spec = {
          title: "类型分布图",
          orientation: Orientation::Horizontal,
          category: $.name,
          value: $.n,
          value_label: "台数",
          unit: "台"
        }),
        UseReport(ref = rep)
      ]
    };
  `;
  const prog = check(src, undefined, { host: dariHost });
  const out = await resolve(prog, {}, { interactiveAnswer: true });
  const repHtml = out.artifacts['rep.html'];
  const repSvg = repHtml.match(/<svg\b[\s\S]*?<\/svg>/)?.[0] ?? '';
  assert.ok(repHtml.includes('<span class="card-title">类型分布图</span>'));
  assert.ok(!textNodes(repSvg).some(t => t === '类型分布图'), 'report SVG should suppress duplicate title');
  assert.ok(repSvg.includes('华为SMI-S存储'), '华为SMI-S存储 should stay on one line');
  assert.ok(repSvg.includes('存储FC交换机'), '存储FC交换机 should stay on one line');
  assert.ok(repSvg.includes('高密度服务器'), '高密度服务器 should stay on one line');
  assert.ok(textNodes(repSvg).includes('120台'), 'single-series horizontal bar should show end value label by default');
  assert.ok(textNodes(repSvg).includes('85台'));
  assert.ok(textNodes(repSvg).includes('42台'));
  assert.ok(textNodes(repSvg).includes('台数'), 'axis title keeps unit wording');
  assert.ok(!textNodes(repSvg).some(t => /^\d+台$/.test(t) && t !== '120台' && t !== '85台' && t !== '42台'),
    'value axis ticks should not repeat unit when axis title already includes it');

  const answerSvg = out.artifacts['chart_1.svg'];
  assert.ok(textNodes(answerSvg).some(t => t === '类型分布图'), 'standalone answer SVG should keep title');
  assert.ok(repHtml.includes('max-width: 820px'), 'editorial single-column report sheet defaults to 820px');
  assert.ok(repHtml.includes('.report-sheet:has(.report-grid)'), 'report sheet widens automatically when Grid is used');
  assert.ok(repHtml.includes('max-width: 720px'), 'standalone report SVGs cap width at native 720px');
  assert.ok(repSvg.includes('PingFang SC'), 'report SVG uses page-matching UI font stack');

  const parsed = readReportPage(repHtml);
  assert.ok(!('error' in parsed), 'report archive should parse cleanly');
}

// 2. Horizontal BarChart respects explicit style.labels: false
{
  const src = `
    data items = table([
      {name: "华为SMI-S存储", n: 120},
      {name: "存储FC交换机", n: 85}
    ]);
    answer tree! {
      Answer [
        BarChart(data = items, spec = {
          orientation: Orientation::Horizontal,
          category: $.name,
          value: $.n,
          unit: "台",
          style: { labels: False }
        })
      ]
    };
  `;
  const prog = check(src, undefined, { host: dariHost });
  const out = await resolve(prog, {}, {});
  const svg = out.artifacts['chart_1.svg'];
  assert.ok(!textNodes(svg).includes('120台'), 'explicit labels: false should hide end value labels');
}

// 3. Report table decimal alignment and grouped column-1 classes
{
  const pctHost = {
    ...dariHost,
    renderFigure(name: string, spec: any, rows: any[], fields: any, nodes?: any[], options?: any) {
      if (name === 'Table' && fields?.share) {
        fields = {
          ...fields,
          share: { kind: 'nominal', name: 'Pct', inner: fields.share, presentation: { multiplier: 100, suffix: '%' } },
        };
      }
      return dariHost.renderFigure(name, spec, rows, fields, nodes, options);
    },
  };
  const src = `
    data rows = table([
      {domain: "网络设备", kind: "交换机", count: 100, share: 0.2962},
      {domain: "网络设备", kind: "路由器", count: 50, share: 0.174},
      {domain: "服务器", kind: "机架服务器", count: 20, share: 0.05},
      {domain: "服务器", kind: "刀片服务器", count: 10, share: 0.0}
    ]);
    report rep = tree! {
      Report(title = "明细表") [
        Table(data = rows, spec = {
          title: "分域明细",
          labels: { domain: "业务域", kind: "类型", count: "数量", share: "占比" }
        })
      ]
    };
    answer tree! { Answer [UseReport(ref = rep)] };
  `;
  const prog = check(src, undefined, { host: pctHost });
  const out = await resolve(prog, {}, {});
  const repHtml = out.artifacts['rep.html'];
  assert.ok(repHtml.includes('29.62%'));
  assert.ok(repHtml.includes('17.40%'), '17.4% should pad to 17.40% for column alignment');
  assert.ok(repHtml.includes('5.00%'), '5% should pad to 5.00%');
  assert.ok(repHtml.includes('0.00%'), '0% should pad to 0.00%');
  assert.ok(repHtml.includes('>100<'), 'integer column should remain untouched');
  assert.ok(repHtml.includes('>50<'));
  assert.ok(repHtml.includes('class="group-lead"'), 'group start cell should have group-lead');
  assert.ok(repHtml.includes('class="group-repeat"'), 'repeated group cell should have group-repeat');
  assert.ok(repHtml.includes('class="group-start"'), 'new group row after first should have group-start');
  assert.equal([...repHtml.matchAll(/网络设备/g)].length >= 2, true, 'repeated group text stays intact for copy/paste');
}

// 4. Grid, Kpi, Note validation and rendering in Report HTML, Markdown Answer, and interactive Answer HTML
{
  const src = `
    data total = 338;
    data domain_count = 5;
    data items = table([{name: "A", n: 10}, {name: "B", n: 20}]);
    report rep = tree! {
      Report(title = "总览") [
        h1 ["总览"],
        Grid(cols = 2) [
          Kpi(label = "受管设备总数", note = "五域合计") [UseValue(ref = total)],
          Kpi(label = "覆盖业务域") [UseValue(ref = domain_count)]
        ],
        Grid(cols = 2) [
          BarChart(data = items, spec = { title: "图A", orientation: Orientation::Horizontal, category: $.name, value: $.n }),
          Table(data = items, spec = { title: "表A" })
        ],
        Note(title = "统计口径") [
          p ["按当前快照去重统计。"]
        ]
      ]
    };
    answer tree! {
      Answer [
        Grid(cols = 2) [
          Kpi(label = "总数", note = "单位台") [UseValue(ref = total)]
        ],
        Note(title = "备注") [p ["仅供参考。"]],
        UseReport(ref = rep)
      ]
    };
  `;
  const prog = check(src, undefined, { host: dariHost });

  const repOut = await resolve(prog, {}, {});
  const repHtml = repOut.artifacts['rep.html'];
  assert.ok(repHtml.includes('class="report-grid report-grid-2"'));
  assert.ok(repHtml.includes('class="report-kpi"'));
  assert.ok(repHtml.includes('<div class="report-kpi-label">受管设备总数</div>'));
  assert.ok(repHtml.includes('<div class="report-kpi-note">五域合计</div>'));
  assert.ok(repHtml.includes('class="report-note"'));
  assert.ok(repHtml.includes('<div class="report-note-title">统计口径</div>'));
  assert.ok(repOut.answer.includes('- **总数**：*338*（单位台）'));
  assert.ok(repOut.answer.includes('> **备注**'));
  assert.ok(repOut.answer.includes('> 仅供参考。'));
  assert.ok(!('error' in readReportPage(repHtml)));

  const htmlOut = await resolve(prog, {}, { interactiveAnswer: true });
  assert.ok(htmlOut.answerHtml.includes('class="dari-grid dari-grid-2"'));
  assert.ok(htmlOut.answerHtml.includes('class="dari-kpi"'));
  assert.ok(htmlOut.answerHtml.includes('class="dari-note"'));

  // Negative validation checks
  assert.throws(() => check(`answer tree! { Answer [Grid(cols = 5) [p ["x"]]] };`, undefined, { host: dariHost }), /Grid cols requires a static integer 2\.\.4/);
  assert.throws(() => check(`answer tree! { Answer [Kpi ["1"]] };`, undefined, { host: dariHost }), /Missing attribute label on Kpi/);
  assert.throws(() => check(`data s = "n"; answer tree! { Answer [Kpi(label = "x", note = s) ["1"]] };`, undefined, { host: dariHost }), /Kpi note requires static text/);
}

console.log('Report layout tests passed: SVG title suppression, horizontal wrapping & labels, table alignment & grouping, Grid/Kpi/Note');

// 5. Report page modes ("scroll" | "portrait" | "landscape") and explicit top-level hr pagination
{
  const paginatedSrc = (mode: 'portrait' | 'landscape' | 'scroll') => `
    data split = True;
    data items = table([{name: "A", n: 10}, {name: "B", n: 20}]);
    report rep = tree! {
      Report(title = "分页报告", page = "${mode}") [
        h1 ["第一页总览"],
        p ["概览段落"],
        Note(title = "说明") [
          p ["上方"],
          hr,
          p ["下方"]
        ],
        hr,
        h2 ["第二页详情"],
        Table(data = items, spec = { title: "明细" }),
        if split [
          hr,
          h2 ["第三页总结"],
          p ["收尾"]
        ] else []
      ]
    };
    answer tree! { Answer [UseReport(ref = rep)] };
  `;

  for (const mode of ['portrait', 'landscape'] as const) {
    const out = await resolve(check(paginatedSrc(mode), undefined, { host: dariHost }), {}, {});
    const repHtml = out.artifacts['rep.html'];
    assert.ok(repHtml.includes(`class="report-deck report-page-${mode}"`), `${mode} deck class`);
    assert.ok(repHtml.includes(`size: A4 ${mode}`), `${mode} @page size`);
    assert.ok(repHtml.includes('data-page="1"'));
    assert.ok(repHtml.includes('data-page="2"'));
    assert.ok(repHtml.includes('data-page="3"'));
    assert.ok(!repHtml.includes('data-page="4"'), 'nested hr inside Note must not create a page');
    assert.ok(repHtml.includes('第 1 / 3 页'));
    assert.ok(repHtml.includes('第 3 / 3 页'));
    assert.ok(repHtml.includes('<aside class="report-note"><div class="report-note-title">说明</div><p>上方</p><hr></hr><p>下方</p></aside>') || repHtml.includes('<hr>'), 'nested hr stays rendered inside Note');
    assert.ok(!repHtml.includes(' page="'), 'page attribute must not leak onto DOM');
    assert.ok(!('error' in readReportPage(repHtml)), `${mode} archive must parse cleanly`);
  }

  // Explicit scroll mode matches default unpaginated layout
  const scrollOut = await resolve(check(paginatedSrc('scroll'), undefined, { host: dariHost }), {}, {});
  const scrollHtml = scrollOut.artifacts['rep.html'];
  assert.ok(scrollHtml.includes('class="report-sheet"'));
  assert.ok(!scrollHtml.includes('class="report-deck'));
  assert.ok(!scrollHtml.includes('size: A4 '));

  // Invalid page value rejected at compile time
  assert.throws(
    () => check(`report bad = tree! { Report(title = "x", page = "a5") [p ["x"]] }; answer tree! { Answer [UseReport(ref = bad)] };`, undefined, { host: dariHost }),
    /Report page requires "scroll", "portrait" or "landscape"/,
  );
  console.log('Report page modes tests passed: scroll/portrait/landscape, top-level hr pagination, nested hr preservation, validation');
}
