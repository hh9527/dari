import assert from 'node:assert/strict';
import { check, resolve } from '../packages/dari-core/src/index.ts';
import { formatValue as coreFormatValue } from '../packages/dari-core/src/format.ts';
import { formatValue as modelFormatValue } from '../packages/dari-model/src/display-values.ts';
import { dariHost } from '../packages/dari-model/src/dari-host.ts';

const gbpsType = {
  kind: 'nominal',
  name: 'GigabitsPerSecond',
  inner: { kind: 'scalar', name: 'Float' },
  presentation: { multiplier: 1, suffix: 'Gbit/s' },
};

// 1. dari-core and dari-model formatValue agree across all small/boundary/normal/explicit vectors
const vectors: Array<[number, number | undefined, string]> = [
  [0.0048, undefined, '0.0048Gbit/s'],
  [0.001234, undefined, '0.0012Gbit/s'],
  [0.0005, undefined, '0.0005Gbit/s'],
  [1e-12, undefined, '0.000000000001Gbit/s'],
  [-0.0048, undefined, '-0.0048Gbit/s'],
  [0, undefined, '0Gbit/s'],
  [-0, undefined, '0Gbit/s'],
  [1e-16, undefined, '0Gbit/s'],
  [0.6, undefined, '0.6Gbit/s'],
  [29.623, undefined, '29.62Gbit/s'],
  [0.0048, 2, '0Gbit/s'],
  [0.0048, 3, '0.005Gbit/s'],
];

for (const [val, prec, expected] of vectors) {
  assert.equal(coreFormatValue(gbpsType, val, prec), expected, `core formatValue(${val}, ${prec})`);
  assert.equal(modelFormatValue(gbpsType, val, prec), expected, `model formatValue(${val}, ${prec})`);
}

// 2. Real DARI convert! end-to-end across UseValue, Table, BarChart SVG, and dataDocument
{
  const src = `
    data gbps = convert!(BytesPerSecond(600000), GigabitsPerSecond);
    data mbps = convert!(BytesPerSecond(1234), MegabytesPerSecond);
    data rows = table([
      { name: "链路A", rate: convert!(BytesPerSecond(600000), GigabitsPerSecond) },
      { name: "链路B", rate: convert!(BytesPerSecond(250000), GigabitsPerSecond) }
    ]);
    answer tree! {
      Answer [
        p ["总速率 ", UseValue(ref = gbps), "，另 ", UseValue(ref = mbps), "，显式两位 ", UseValue(ref = gbps, precision = 2)],
        Table(data = rows, spec = { labels: { name: "链路", rate: "速率" } }),
        BarChart(data = rows, spec = {
          title: "链路速率",
          orientation: Orientation::Horizontal,
          category: $.name,
          value: $.rate,
          value_label: "速率"
        })
      ]
    };
  `;
  const prog = check(src, undefined, { host: dariHost });
  const out = await resolve(prog, {}, { interactiveAnswer: true });

  assert.ok(out.answerHtml.includes('>0.0048Gbit/s<'), 'UseValue should display 0.0048Gbit/s');
  assert.ok(out.answerHtml.includes('>0.0012MB/s<'), 'UseValue should display 0.0012MB/s');
  assert.ok(out.answerHtml.includes('>0Gbit/s<'), 'explicit precision = 2 still rounds to 0Gbit/s');
  assert.ok(out.answerHtml.includes('>0.002Gbit/s<'), 'Table should display 0.002Gbit/s');
  assert.ok(out.dataDocument.includes('gbps: 0.0048Gbit/s'), 'dataDocument keeps 0.0048Gbit/s');
  assert.ok(out.dataDocument.includes('mbps: 0.0012MB/s'), 'dataDocument keeps 0.0012MB/s');

  const svg = out.artifacts['chart_1.svg'];
  const texts = [...svg.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)].map(m => m[1]);
  assert.ok(texts.includes('0.0048Gbit/s'), `BarChart SVG should label 0.0048Gbit/s, got ${texts.join(', ')}`);
  assert.ok(texts.includes('0.002Gbit/s'), `BarChart SVG should label 0.002Gbit/s, got ${texts.join(', ')}`);
  assert.ok(texts.some(t => t === '0.001' || t === '0.002' || t === '0.004'),
    `BarChart axis ticks should not all collapse to 0, got ${texts.join(', ')}`);
}

console.log('Small quantity formatting tests passed: adaptive default digits, explicit precision, zero/noise, UseValue/Table/BarChart/dataDocument');
