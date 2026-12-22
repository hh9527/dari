/**
 * 出图与报告共用的两样东西：**图表 SVG 的收拾**与**报告的样式表**。
 *
 *  「自足」是硬要求：图以 `<svg>` 元素内联、样式写在页面里、没有任何外链——侧栏的静态 HTML 模式
 *  不读取关联文件，自足的文件发给别人也能直接打开。
 *
 *  安全上只有一条规矩：**页面全部由我们生成**。SVG 的清理（脚本、事件属性、外链）在这一层保证；
 *  报告正文由 DARI tree! 类型检查和受控渲染生成。
 */
/** 收拾一张图表 SVG：去掉外壳与可执行内容、尺寸交给栏宽。内联与单独成件都走这里。 */
export const cleanChartSvg = (svg: string): string => {
  const cleaned = svg
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\son[a-z]+\s*=\s*"[^"]*"/gi, '')
    .replace(/\son[a-z]+\s*=\s*'[^']*'/gi, '')
    .replace(/(href|xlink:href)\s*=\s*"(?!#)[^"]*"/gi, '')
    .replace(/(href|xlink:href)\s*=\s*'(?!#)[^']*'/gi, '')
    .replace(/<svg([^>]*?)\swidth="[^"]*"/i, '<svg$1')
    .replace(/<svg([^>]*?)\sheight="[^"]*"/i, '<svg$1')
    .replace('<svg', '<svg class="chart" preserveAspectRatio="xMidYMid meet"');
  return cleaned;
};

const COLUMN_ALIGN_RULES = Array.from({ length: 24 }, (_, i) => {
  const n = i + 1;
  return [
    `.report-table.num-col-${n} th:nth-child(${n}), .report-table.num-col-${n} td:nth-child(${n}) { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }`,
    `.report-table.mono-col-${n} td:nth-child(${n}) { font-variant-numeric: tabular-nums; white-space: nowrap; color: #475569; }`,
  ].join('\n');
}).join('\n');

/** 报告的样式：全部写在页面里，兼顾屏幕纸面感与 A4 打印排版。 */
export const REPORT_STYLE = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei", sans-serif;
  font-size: 14px;
  font-weight: 400;
  line-height: 1.7;
  color: #334155;
  background: #f6f7f9;
  padding: 28px 20px 52px;
  -webkit-font-smoothing: antialiased;
}
.report-sheet {
  max-width: 820px;
  margin: 0 auto;
  padding: 38px 42px 42px;
  background: #ffffff;
  border: 1px solid #e5e7eb;
  border-radius: 12px;
  box-shadow: 0 1px 2px rgba(15, 23, 42, .03), 0 8px 24px -12px rgba(15, 23, 42, .08);
}
.report-sheet:has(.report-grid) {
  max-width: 1080px;
}
.report-topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  padding-bottom: 14px;
  margin-bottom: 20px;
  border-bottom: 1px solid #e2e8f0;
}
.report-eyebrow {
  display: inline-flex;
  align-items: center;
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: .04em;
  color: #1d4ed8;
  background: #eff6ff;
  border: 1px solid #dbeafe;
}
.report-meta {
  font-size: 12px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}
.report-header h1 { margin-top: 0; }
article { color: #334155; }
h1 {
  margin: 0 0 14px;
  font-size: 24px;
  font-weight: 700;
  line-height: 1.3;
  letter-spacing: -.02em;
  color: #0f172a;
}
h2 {
  margin: 32px 0 12px;
  padding-bottom: 8px;
  border-bottom: 1px solid #e5e7eb;
  font-size: 16.5px;
  font-weight: 650;
  line-height: 1.4;
  letter-spacing: -.01em;
  color: #0f172a;
}
h3 {
  margin: 22px 0 8px;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.45;
  color: #334155;
}
h3 + .report-card { margin-top: 8px; }
p { margin: 0 0 12px; }
ul, ol { margin: 0 0 14px; padding-left: 20px; }
li { margin: 3px 0; color: #475569; }
blockquote {
  margin: 0 0 16px;
  padding: 10px 16px;
  border-left: 3px solid #93c5fd;
  border-radius: 0 8px 8px 0;
  background: #f8fafc;
  color: #475569;
}
blockquote p:last-child { margin-bottom: 0; }
hr { border: none; border-top: 1px solid #e2e8f0; margin: 28px 0; }
a { color: #2563eb; text-decoration: none; }
a:hover { text-decoration: underline; }
code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12.5px;
  padding: 1px 5px;
  border-radius: 4px;
  background: #f1f5f9;
  border: 1px solid #e2e8f0;
  color: #0f172a;
}
pre {
  margin: 0 0 16px;
  padding: 12px 14px;
  overflow-x: auto;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
}
pre code { background: none; border: none; padding: 0; font-size: 12.5px; line-height: 1.65; }
.dari-ref, span[data-dari-ref], span[dari-ref] {
  display: inline-block;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  line-height: 1.45;
  color: #0f172a;
  background: #f1f5f9;
  border: none;
  border-bottom: 1.5px solid #cbd5e1;
  border-radius: 3px;
  padding: 0 5px;
  margin: 0 1px;
}
.dari-ref:hover, span[data-dari-ref]:hover, span[dari-ref]:hover {
  background: #e2e8f0;
  border-bottom-color: #94a3b8;
}
figure { margin: 20px 0 22px; }
.report-grid {
  display: grid;
  gap: 16px;
  margin: 16px 0 22px;
  align-items: stretch;
}
.report-grid-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.report-grid-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.report-grid-4 { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.report-grid > * { min-width: 0; }
.report-grid > .report-card {
  margin: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
}
.report-grid > .report-card .report-chart-body,
.report-grid > .report-card .table-scroll { flex: 1; }
.report-kpi {
  padding: 14px 16px;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  background: linear-gradient(180deg, #ffffff 0%, #f8fafc 100%);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.report-kpi-label {
  font-size: 12px;
  font-weight: 500;
  color: #64748b;
  line-height: 1.4;
}
.report-kpi-value {
  font-size: 26px;
  font-weight: 700;
  line-height: 1.25;
  letter-spacing: -.015em;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
}
.report-kpi-value .dari-ref,
.report-kpi-value span[data-dari-ref],
.report-kpi-value span[dari-ref] {
  background: none;
  border: none;
  padding: 0;
  margin: 0;
  color: inherit;
  font-weight: inherit;
  line-height: inherit;
}
.report-kpi-note {
  font-size: 11.5px;
  color: #64748b;
  line-height: 1.4;
}
.report-note {
  margin: 14px 0 18px;
  padding: 10px 14px;
  border: 1px solid #e2e8f0;
  border-left: 3px solid #94a3b8;
  border-radius: 8px;
  background: #f8fafc;
  font-size: 12.5px;
  line-height: 1.65;
  color: #475569;
}
.report-note-title {
  font-size: 12px;
  font-weight: 600;
  color: #334155;
  margin-bottom: 4px;
}
.report-note p { margin: 0 0 6px; }
.report-note ul, .report-note ol { margin: 0; padding-left: 18px; }
.report-note li { margin: 2px 0; }
.report-note > :last-child { margin-bottom: 0; }
.report-card {
  margin: 14px 0 20px;
  border: 1px solid #e5e7eb;
  border-radius: 10px;
  background: #ffffff;
  overflow: hidden;
}
.report-card-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  padding: 12px 16px 10px;
  background: #ffffff;
  border-bottom: 1px solid #f1f5f9;
  font-size: 13px;
  color: #0f172a;
}
.card-heading {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}
.item-no {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 5px;
  background: #f1f5f9;
  border: none;
  color: #475569;
  font-weight: 600;
  font-size: 11px;
  line-height: 1.4;
  letter-spacing: .02em;
  white-space: nowrap;
}
.card-title { font-size: 13.5px; font-weight: 600; color: #0f172a; }
.report-card-header > p {
  margin: 0;
  font-size: 12px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.report-chart-body { padding: 8px 14px 12px; background: #ffffff; }
figure svg.chart {
  display: block;
  width: 100%;
  max-width: 720px;
  height: auto;
  margin: 0 auto;
}
.report-grid figure svg.chart { max-width: 100%; }
.table-scroll { overflow-x: auto; width: 100%; }
table {
  border-collapse: collapse;
  width: 100%;
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: #1e293b;
}
th, td {
  padding: 8px 14px;
  border-bottom: 1px solid #f1f5f9;
  text-align: left;
  vertical-align: middle;
}
th {
  background: #f8fafc;
  border-bottom: 1px solid #e2e8f0;
  font-size: 12px;
  font-weight: 600;
  color: #475569;
  white-space: nowrap;
}
tbody tr:hover td { background: #f8fafc; }
tbody tr:last-child td { border-bottom: none; }
table.report-table tr.group-start td { border-top: 1px solid #cbd5e1; }
table.report-table td.group-lead { font-weight: 600; color: #0f172a; }
table.report-table td.group-repeat { color: transparent; user-select: text; }
table.report-table tbody tr:hover td.group-repeat { color: #94a3b8; }
.report-table.pivot-num th:not(:first-child),
.report-table.pivot-num td:not(:first-child) {
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
${COLUMN_ALIGN_RULES}
.report-table-card .table-scroll > p,
.dari-empty {
  margin: 0;
  padding: 16px;
  text-align: center;
  font-size: 13px;
  color: #64748b;
}
figcaption { color: #64748b; font-size: 12.5px; }
.figure-error {
  border: 1px dashed #e2b4b4;
  background: #fef2f2;
  color: #991b1b;
  border-radius: 8px;
  padding: 10px 14px;
  font-size: 13px;
  margin: 16px 0;
}
.report-footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px 16px;
  margin-top: 36px;
  padding-top: 16px;
  border-top: 1px solid #e2e8f0;
  font-size: 12px;
  color: #94a3b8;
}
body:has(.report-deck) {
  background: #e8edf3;
  padding: 28px 20px 56px;
}
.report-deck {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 24px;
}
.report-page {
  background: #ffffff;
  border: 1px solid #d8e0ea;
  border-radius: 10px;
  box-shadow: 0 2px 6px rgba(15, 23, 42, .05), 0 14px 36px -14px rgba(15, 23, 42, .12);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.report-page-portrait .report-page {
  width: 210mm;
  max-width: calc(100vw - 32px);
  min-height: 297mm;
  padding: 16mm 18mm 12mm;
}
.report-page-landscape .report-page {
  width: 297mm;
  max-width: calc(100vw - 32px);
  min-height: 210mm;
  padding: 12mm 16mm 10mm;
}
.report-page-body {
  flex: 1;
  min-width: 0;
}
.report-page[data-page="1"] .report-topbar {
  margin-bottom: 14px;
  padding-bottom: 10px;
}
.report-page-body > :is(h1, h2, h3):first-child {
  margin: 0 0 16px;
  padding-bottom: 10px;
  border-bottom: 1px solid #e5e7eb;
  font-size: 20px;
  font-weight: 700;
  line-height: 1.3;
  letter-spacing: -.015em;
  color: #0f172a;
}
.report-page[data-page="1"] .report-page-body > h1:first-child {
  font-size: 24px;
  border-bottom: none;
  padding-bottom: 0;
  margin-bottom: 14px;
}
.report-page-footer {
  margin-top: 20px;
  padding-top: 10px;
  border-top: 1px solid #f1f5f9;
  font-size: 11.5px;
  color: #94a3b8;
  font-variant-numeric: tabular-nums;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
.report-page-doc {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.report-page-meta { white-space: nowrap; }
@media (max-width: 780px) {
  .report-grid-2, .report-grid-3, .report-grid-4 { grid-template-columns: minmax(0, 1fr); }
  body:has(.report-deck) { background: #ffffff; padding: 0; }
  .report-deck { gap: 16px; }
  .report-page-portrait .report-page,
  .report-page-landscape .report-page {
    width: 100%;
    max-width: 100%;
    min-height: auto;
    padding: 20px 16px 16px;
    border: none;
    border-radius: 0;
    box-shadow: none;
  }
}
@media (max-width: 720px) {
  body { background: #ffffff; padding: 0; }
  .report-sheet { border: none; border-radius: 0; box-shadow: none; padding: 24px 18px 36px; }
  th, td { padding: 7px 10px; }
}
@media print {
  @page { margin: 14mm 14mm 16mm; }
  body {
    background: #ffffff;
    padding: 0;
    color: #0f172a;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  body:has(.report-deck) { padding: 0; background: #ffffff; }
  .report-deck { display: block; }
  .report-page-portrait .report-page,
  .report-page-landscape .report-page {
    width: auto;
    max-width: none;
    min-height: auto;
    padding: 0;
    border: none;
    border-radius: 0;
    box-shadow: none;
    break-after: page;
    page-break-after: always;
  }
  .report-page:last-child {
    break-after: auto;
    page-break-after: auto;
  }
  .report-sheet {
    max-width: none;
    margin: 0;
    padding: 0;
    border: none;
    border-radius: 0;
    box-shadow: none;
  }
  h2, h3 { break-after: avoid; }
  .report-card, .report-kpi, .report-note, figure, table, pre, blockquote { break-inside: avoid; }
  .report-grid-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .report-grid-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .report-grid-4 { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  tr { break-inside: avoid; }
  a { color: inherit; text-decoration: none; }
  .report-card { border-color: #cbd5e1; }
  .item-no { border-color: #93c5fd; }
  .dari-ref, span[data-dari-ref], span[dari-ref] {
    background: none;
    border: none;
    border-bottom: 1px solid #64748b;
    border-radius: 0;
    padding: 0 2px;
  }
}
`.trim();
