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
  font-size: 14.5px;
  font-weight: 400;
  line-height: 1.75;
  color: #334155;
  background: #f1f5f9;
  padding: 32px 20px 56px;
  -webkit-font-smoothing: antialiased;
}
.report-sheet {
  max-width: 940px;
  margin: 0 auto;
  padding: 44px 48px 48px;
  background: #ffffff;
  border: 1px solid #e2e8f0;
  border-radius: 14px;
  box-shadow: 0 1px 2px rgba(15, 23, 42, .04), 0 12px 32px -12px rgba(15, 23, 42, .08);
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
  margin: 0 0 16px;
  font-size: 24px;
  font-weight: 700;
  line-height: 1.35;
  letter-spacing: -.01em;
  color: #0f172a;
}
h2 {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 34px 0 14px;
  padding-bottom: 8px;
  border-bottom: 1px solid #e2e8f0;
  font-size: 17px;
  font-weight: 650;
  line-height: 1.4;
  color: #0f172a;
}
h2::before {
  content: "";
  width: 4px;
  height: 16px;
  border-radius: 2px;
  background: #2563eb;
  flex-shrink: 0;
}
h3 {
  margin: 24px 0 10px;
  font-size: 15px;
  font-weight: 600;
  line-height: 1.45;
  color: #1e293b;
}
p { margin: 0 0 12px; }
ul, ol { margin: 0 0 14px; padding-left: 22px; }
li { margin: 4px 0; }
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
  color: #0f4c5c;
  background: #edf7f6;
  border: 1px solid #cde7e5;
  border-radius: 4px;
  padding: 0 6px;
  margin: 0 1px;
}
.dari-ref:hover, span[data-dari-ref]:hover, span[dari-ref]:hover {
  background: #ddf1ef;
  border-color: #a9d6d2;
}
figure { margin: 20px 0 22px; }
.report-card {
  margin: 18px 0 24px;
  border: 1px solid #e2e8f0;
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
  padding: 10px 16px;
  background: #f8fafc;
  border-bottom: 1px solid #e2e8f0;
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
  padding: 1px 8px;
  border-radius: 999px;
  background: #eff6ff;
  border: 1px solid #dbeafe;
  color: #1d4ed8;
  font-weight: 600;
  font-size: 11.5px;
  line-height: 1.5;
  letter-spacing: .02em;
  white-space: nowrap;
}
.card-title { font-weight: 600; color: #0f172a; }
.report-card-header > p {
  margin: 0;
  font-size: 12px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.report-chart-body { padding: 14px 16px 10px; background: #ffffff; }
figure svg.chart {
  display: block;
  width: 100%;
  height: auto;
  max-width: 100%;
}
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
tbody tr:nth-child(even) td { background: #fafcff; }
tbody tr:hover td { background: #f1f5f9; }
tbody tr:last-child td { border-bottom: none; }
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
  .report-sheet {
    max-width: none;
    margin: 0;
    padding: 0;
    border: none;
    border-radius: 0;
    box-shadow: none;
  }
  h2, h3 { break-after: avoid; }
  .report-card, figure, table, pre, blockquote { break-inside: avoid; }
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
