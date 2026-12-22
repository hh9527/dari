import * as echarts from 'echarts/core';
import {
  BarChart,
  BoxplotChart,
  GaugeChart,
  GraphChart,
  HeatmapChart,
  LineChart,
  PieChart,
  RadarChart,
  SankeyChart,
  ScatterChart,
} from 'echarts/charts';
import {
  DataZoomComponent,
  GraphicComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TitleComponent,
  TooltipComponent,
  VisualMapComponent,
} from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';

echarts.use([
  BarChart,
  BoxplotChart,
  HeatmapChart,
  LineChart,
  PieChart,
  RadarChart,
  ScatterChart,
  SankeyChart,
  GaugeChart,
  GraphChart,
  DataZoomComponent,
  GraphicComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TitleComponent,
  TooltipComponent,
  VisualMapComponent,
  SVGRenderer,
]);

export interface ChartNumericFormat {
  suffix?: string;
  precision?: number;
  isInt?: boolean;
  isDuration?: boolean;
}

export interface ChartTimeFormat {
  timeZone: string;
  dateStyle: 'Date' | 'DateTime' | 'Time';
}

export interface ChartFormatMeta {
  value?: ChartNumericFormat;
  second?: ChartNumericFormat;
  x?: ChartNumericFormat;
  stackPercent?: boolean;
  time?: ChartTimeFormat;
  categoryLabels?: Record<string, string>;
  seriesLabels?: Record<string, string>;
  horizontal?: boolean;
  xType?: string | null;
  seriesValueAxes?: number[];
}

export interface ChartOverviewProfileBucket {
  firstPos: number;
  lastPos: number;
  min: number | null;
  avg: number | null;
  max: number | null;
  count: number;
  firstLabel?: string;
  lastLabel?: string;
}

export interface ChartOverviewPayload {
  mode: 'envelope' | 'multi_mean' | 'bar_distribution';
  total: number;
  windowOffset: number;
  windowSize: number;
  buckets: number;
  globalProfile?: {
    total: number;
    buckets: ChartOverviewProfileBucket[];
  };
}

export interface ChartClientPayload {
  kind: string;
  title?: string;
  width: number;
  height: number;
  option: Record<string, unknown>;
  format: ChartFormatMeta;
  dataColumns: string[];
  dataRows: (string | number | boolean | null)[][];
  overview?: ChartOverviewPayload;
  viewGranularity?: 'detail' | 'overview';
}

const wrapSlots = (text: string, capacity: number): string =>
  text
    .split('\n')
    .flatMap((line) => {
      const chars = [...line];
      return chars.length === 0
        ? ['']
        : Array.from({ length: Math.ceil(chars.length / capacity) }, (_, i) =>
            chars.slice(i * capacity, (i + 1) * capacity).join(''),
          );
    })
    .join('\n');

const escapeHtml = (value: unknown): string =>
  String(value ?? '').replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      case "'": return '&#39;';
      default: return ch;
    }
  });

function formatDuration(ms: number): string {
  if (ms === 0) return '0ms';
  const sign = ms < 0 ? '-' : '';
  let rem = Math.abs(ms);
  const parts: string[] = [];
  for (const [unit, suffix] of [
    [86400000, 'd'],
    [3600000, 'h'],
    [60000, 'm'],
    [1000, 's'],
    [1, 'ms'],
  ] as const) {
    if (rem >= unit) {
      const q = Math.floor(rem / unit);
      rem %= unit;
      parts.push(q + suffix);
    }
  }
  return sign + parts.join(' ');
}

function autoFractionDigits(scaled: number): number {
  const abs = Math.abs(scaled);
  if (!Number.isFinite(abs) || abs === 0 || abs >= 0.01 || abs < 1e-12) return 2;
  return Math.min(12, -Math.floor(Math.log10(abs)) + 1);
}

function formatNumber(value: unknown, meta?: ChartNumericFormat): string {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'number') return String(value);
  if (meta?.isDuration) return formatDuration(value);
  if (meta?.isInt && !meta.suffix && meta.precision === undefined) return String(value);
  const digits = meta?.precision ?? autoFractionDigits(value);
  const text = new Intl.NumberFormat('en-US', {
    useGrouping: false,
    maximumFractionDigits: digits,
  }).format(value);
  return (text === '-0' ? '0' : text) + (meta?.suffix ?? '');
}

const X_ZOOM_KINDS = new Set([
  'line',
  'area',
  'column',
  'grouped_column',
  'histogram',
  'box',
  'scatter',
  'heatmap',
]);
const Y_ZOOM_KINDS = new Set(['bar', 'grouped_bar']);
const BAR_LIKE_KINDS = new Set(['bar', 'grouped_bar', 'column', 'grouped_column', 'histogram', 'box']);
const POINT_UNIT_KINDS = new Set(['line', 'area', 'scatter']);
const INITIAL_BAR_WINDOW = 12;

export interface StaticZoomProfile {
  axis: 'x' | 'y';
  axisType: 'category' | 'time' | 'value';
  total: number;
  initialWindow: number;
  unitWord: '点' | '条';
  overview: ChartOverviewPayload;
}

function extractNumericSamples(entry: unknown, kind: string, axis: 'x' | 'y'): number[] {
  const unwrapped =
    entry && typeof entry === 'object' && !Array.isArray(entry) && 'value' in (entry as Record<string, unknown>)
      ? (entry as Record<string, unknown>).value
      : entry;
  if (typeof unwrapped === 'number') {
    return Number.isFinite(unwrapped) ? [unwrapped] : [];
  }
  if (Array.isArray(unwrapped)) {
    if (kind === 'box' && unwrapped.length >= 5) {
      return [unwrapped[0], unwrapped[2], unwrapped[4]].filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    }
    if (kind === 'heatmap' && unwrapped.length >= 3) {
      return typeof unwrapped[2] === 'number' && Number.isFinite(unwrapped[2]) ? [unwrapped[2]] : [];
    }
    if (unwrapped.length >= 2) {
      const candidate = axis === 'y' ? unwrapped[0] : unwrapped[1];
      return typeof candidate === 'number' && Number.isFinite(candidate) ? [candidate] : [];
    }
    if (unwrapped.length === 1) {
      return typeof unwrapped[0] === 'number' && Number.isFinite(unwrapped[0]) ? [unwrapped[0]] : [];
    }
    return [];
  }
  return [];
}

function extractAxisCoord(entry: unknown): number | null {
  const unwrapped =
    entry && typeof entry === 'object' && !Array.isArray(entry) && 'value' in (entry as Record<string, unknown>)
      ? (entry as Record<string, unknown>).value
      : entry;
  const raw = Array.isArray(unwrapped) ? unwrapped[0] : unwrapped;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string') {
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function extractStaticZoomProfile(payload: ChartClientPayload): StaticZoomProfile | null {
  const axis: 'x' | 'y' | null = X_ZOOM_KINDS.has(payload.kind)
    ? 'x'
    : Y_ZOOM_KINDS.has(payload.kind)
      ? 'y'
      : null;
  if (!axis || !payload.option || typeof payload.option !== 'object') return null;
  const opt = payload.option as Record<string, unknown>;
  const axes = asArray<any>(axis === 'x' ? (opt.xAxis as any) : (opt.yAxis as any));
  const primaryAxis = axes[0];
  if (!primaryAxis || typeof primaryAxis !== 'object') return null;
  const axisType: 'category' | 'time' | 'value' =
    primaryAxis.type === 'time' ? 'time' : primaryAxis.type === 'value' ? 'value' : 'category';
  const seriesList = asArray<any>(opt.series as any);
  const isBarLike = BAR_LIKE_KINDS.has(payload.kind);
  const unitWord: '点' | '条' = POINT_UNIT_KINDS.has(payload.kind) ? '点' : '条';

  if (axisType === 'time' || axisType === 'value') {
    const points: { x: number; yVals: number[] }[] = [];
    const xSet = new Set<number>();
    for (const s of seriesList) {
      if (!s || !Array.isArray(s.data)) continue;
      for (const entry of s.data) {
        const x = extractAxisCoord(entry);
        if (x === null) continue;
        xSet.add(x);
        points.push({ x, yVals: extractNumericSamples(entry, payload.kind, axis) });
      }
    }
    if (xSet.size > 0) {
      if (xSet.size <= 1) return null;
      const sortedXs = [...xSet].sort((a, b) => a - b);
      const total = sortedXs.length;
      const xPos = new Map<number, number>();
      for (let i = 0; i < total; i++) xPos.set(sortedXs[i], i);
      const initialWindow = isBarLike && total > INITIAL_BAR_WINDOW ? INITIAL_BAR_WINDOW : total;
      const bucketCount = Math.min(80, total);
      const acc = Array.from({ length: bucketCount }, (_, b) => {
        const firstPos = Math.floor((b * total) / bucketCount);
        const lastExclusive = Math.max(firstPos + 1, Math.floor(((b + 1) * total) / bucketCount));
        const lastPos = Math.min(total - 1, lastExclusive - 1);
        return { firstPos, lastPos, minVal: Infinity, maxVal: -Infinity, sum: 0, count: 0 };
      });
      for (const pt of points) {
        const pos = xPos.get(pt.x)!;
        const b = Math.min(bucketCount - 1, Math.floor((pos * bucketCount) / total));
        const slot = acc[b];
        for (const v of pt.yVals) {
          if (v < slot.minVal) slot.minVal = v;
          if (v > slot.maxVal) slot.maxVal = v;
          slot.sum += v;
          slot.count++;
        }
      }
      const buckets: ChartOverviewProfileBucket[] = acc.map((slot) => ({
        firstPos: slot.firstPos,
        lastPos: slot.lastPos,
        min: slot.count > 0 ? slot.minVal : null,
        avg: slot.count > 0 ? slot.sum / slot.count : null,
        max: slot.count > 0 ? slot.maxVal : null,
        count: slot.count,
      }));
      return {
        axis,
        axisType,
        total,
        initialWindow,
        unitWord,
        overview: {
          mode: isBarLike ? 'bar_distribution' : 'envelope',
          total,
          windowOffset: 0,
          windowSize: initialWindow,
          buckets: bucketCount,
          globalProfile: { total, buckets },
        },
      };
    }
  }

  const total =
    axisType === 'category' && Array.isArray(primaryAxis.data)
      ? primaryAxis.data.length
      : seriesList.reduce((max, s) => Math.max(max, Array.isArray(s?.data) ? s.data.length : 0), 0);
  if (total <= 1) return null;

  const initialWindow = isBarLike && total > INITIAL_BAR_WINDOW ? INITIAL_BAR_WINDOW : total;
  const bucketCount = Math.min(80, total);
  const buckets: ChartOverviewProfileBucket[] = [];

  for (let b = 0; b < bucketCount; b++) {
    const firstPos = Math.floor((b * total) / bucketCount);
    const lastExclusive = Math.max(firstPos + 1, Math.floor(((b + 1) * total) / bucketCount));
    const lastPos = Math.min(total - 1, lastExclusive - 1);
    let minVal = Infinity;
    let maxVal = -Infinity;
    let sum = 0;
    let count = 0;
    for (let i = firstPos; i <= lastPos; i++) {
      for (const s of seriesList) {
        if (!s || !Array.isArray(s.data) || i >= s.data.length) continue;
        const vals = extractNumericSamples(s.data[i], payload.kind, axis);
        for (const v of vals) {
          if (v < minVal) minVal = v;
          if (v > maxVal) maxVal = v;
          sum += v;
          count++;
        }
      }
    }
    buckets.push({
      firstPos,
      lastPos,
      min: count > 0 ? minVal : null,
      avg: count > 0 ? sum / count : null,
      max: count > 0 ? maxVal : null,
      count,
    });
  }

  return {
    axis,
    axisType,
    total,
    initialWindow,
    unitWord,
    overview: {
      mode: isBarLike ? 'bar_distribution' : 'envelope',
      total,
      windowOffset: 0,
      windowSize: initialWindow,
      buckets: bucketCount,
      globalProfile: { total, buckets },
    },
  };
}

export function effectiveChartHeight(
  payload: ChartClientPayload,
  _options?: { disableLocalZoom?: boolean },
): number {
  return payload.height;
}

const timeFormatCache = new Map<string, Intl.DateTimeFormat>();

function getTimeIntlFormatter(zone: string): Intl.DateTimeFormat {
  let formatter = timeFormatCache.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      calendar: 'iso8601',
      numberingSystem: 'latn',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'longOffset',
    });
    if (timeFormatCache.size >= 64) timeFormatCache.delete(timeFormatCache.keys().next().value!);
    timeFormatCache.set(zone, formatter);
  }
  return formatter;
}

function createTimeFormatter(meta: ChartTimeFormat): (value: unknown) => string {
  const zone = meta.timeZone || 'UTC';
  const style = meta.dateStyle || 'DateTime';
  const formatter = getTimeIntlFormatter(zone);
  return (value: unknown): string => {
    if (value === null || value === undefined) return '';
    const ms =
      typeof value === 'number'
        ? value
        : Date.parse(String(value).replace(/\[[^\]]+\]$/, ''));
    if (!Number.isFinite(ms)) return String(value);
    const parts = Object.fromEntries(formatter.formatToParts(ms).map((p) => [p.type, p.value]));
    const date = `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}`;
    const time = `${parts.hour}:${parts.minute}:${parts.second}`;
    if (style === 'Date') return date;
    if (style === 'Time') return time;
    const offset =
      parts.timeZoneName === 'GMT' ? '+00:00' : String(parts.timeZoneName || '').replace(/^GMT/, '');
    return `${date} ${time} ${offset} [${zone}]`;
  };
}

function getTimeParts(value: unknown, zone: string): { year: string; month: string; day: string; hour: string; minute: string; second: string; offset: string } | null {
  if (value === null || value === undefined) return null;
  const ms =
    typeof value === 'number'
      ? value
      : Date.parse(String(value).replace(/\[[^\]]+\]$/, ''));
  if (!Number.isFinite(ms)) return null;
  const formatter = getTimeIntlFormatter(zone || 'UTC');
  const f = Object.fromEntries(formatter.formatToParts(ms).map((p) => [p.type, p.value]));
  return {
    year: f.year.padStart(4, '0'),
    month: f.month,
    day: f.day,
    hour: f.hour,
    minute: f.minute,
    second: f.second,
    offset: f.timeZoneName === 'GMT' ? '+00:00' : String(f.timeZoneName || '').replace(/^GMT/, ''),
  };
}

function computeTimeSpan(seriesList: any[], zone: string): { spanMs: number; spansYear: boolean } {
  let minMs = Infinity;
  let maxMs = -Infinity;
  for (const series of seriesList) {
    if (!series || !Array.isArray(series.data)) continue;
    for (const point of series.data) {
      const raw = Array.isArray(point) ? point[0] : point && typeof point === 'object' && Array.isArray(point.value) ? point.value[0] : null;
      const ms = typeof raw === 'number' ? raw : typeof raw === 'string' ? Date.parse(raw.replace(/\[[^\]]+\]$/, '')) : NaN;
      if (Number.isFinite(ms)) {
        if (ms < minMs) minMs = ms;
        if (ms > maxMs) maxMs = ms;
      }
    }
  }
  const spanMs = Number.isFinite(minMs) && Number.isFinite(maxMs) ? Math.max(0, maxMs - minMs) : 0;
  const startYear = Number.isFinite(minMs) ? getTimeParts(minMs, zone)?.year : undefined;
  const endYear = Number.isFinite(maxMs) ? getTimeParts(maxMs, zone)?.year : undefined;
  return { spanMs, spansYear: Boolean(startYear && endYear && startYear !== endYear) };
}

function createAxisTimeFormatter(meta: ChartTimeFormat, spanMs: number, spansYear: boolean): (value: unknown, index?: number) => string {
  const zone = meta.timeZone || 'UTC';
  const style = meta.dateStyle || 'DateTime';
  return (value: unknown, index = 0): string => {
    const p = getTimeParts(value, zone);
    if (!p) return String(value ?? '');
    if (style === 'Date') {
      return spansYear && (index === 0 || (p.month === '01' && p.day === '01'))
        ? `${p.year}-${p.month}-${p.day}`
        : `${p.month}-${p.day}`;
    }
    const timeStr = p.second !== '00' ? `${p.hour}:${p.minute}:${p.second}` : `${p.hour}:${p.minute}`;
    if (style === 'Time') return timeStr;
    const isMidnight = p.hour === '00' && p.minute === '00' && p.second === '00';
    const dateStr = spansYear ? `${p.year}-${p.month}-${p.day}` : `${p.month}-${p.day}`;
    if (spanMs > 48 * 3600_000) {
      return isMidnight ? dateStr : index === 0 ? `${timeStr}\n${dateStr}` : timeStr;
    }
    return index === 0 || isMidnight ? `${timeStr}\n${dateStr}` : timeStr;
  };
}

function createCompactTimeFormatter(meta: ChartTimeFormat): (value: unknown) => string {
  const zone = meta.timeZone || 'UTC';
  const style = meta.dateStyle || 'DateTime';
  const formatter = getTimeIntlFormatter(zone);
  return (value: unknown): string => {
    if (value === null || value === undefined) return '';
    const ms =
      typeof value === 'number'
        ? value
        : Date.parse(String(value).replace(/\[[^\]]+\]$/, ''));
    if (!Number.isFinite(ms)) return String(value);
    const parts = Object.fromEntries(formatter.formatToParts(ms).map((p) => [p.type, p.value]));
    if (style === 'Date') return `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}`;
    if (style === 'Time') return `${parts.hour}:${parts.minute}:${parts.second}`;
    return `${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
  };
}

function asArray<T>(value: T | T[] | undefined): T[] {
  return Array.isArray(value) ? value : value ? [value] : [];
}

function cloneOption(value: unknown): any {
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

export function hydrateChartOption(
  payload: ChartClientPayload,
  options?: { disableLocalZoom?: boolean },
): Record<string, unknown> {
  const option = cloneOption(payload.option);
  const fmt = payload.format || {};
  const catLabels = fmt.categoryLabels || {};
  const serLabels = fmt.seriesLabels || {};
  const displayCategory = (name: string) =>
    Object.prototype.hasOwnProperty.call(catLabels, name) ? catLabels[name] : name;
  const displaySeries = (name: string) =>
    Object.prototype.hasOwnProperty.call(serLabels, name) ? serLabels[name] : name;

  const horizontal = Boolean(fmt.horizontal || payload.kind === 'bar' || payload.kind === 'grouped_bar');
  const valueMeta = fmt.value;
  const secondMeta = fmt.second;
  const xMeta = fmt.x;
  const stackPercent = Boolean(fmt.stackPercent);

  const formatSeriesValue = (v: unknown, yAxisIndex: number): string => {
    const meta = yAxisIndex === 1 ? secondMeta : stackPercent ? { ...valueMeta, suffix: '%' } : valueMeta;
    if (Array.isArray(v)) {
      if ((payload.kind === 'line' || payload.kind === 'area') && fmt.xType !== 'String') {
        return formatNumber(v[1], meta);
      }
      if (payload.kind === 'heatmap') return formatNumber(v[2], meta);
      return v
        .map((item, idx) => formatNumber(item, payload.kind === 'scatter' && idx === 0 ? xMeta : meta))
        .join(', ');
    }
    return formatNumber(v, meta);
  };

  if (option.legend && typeof option.legend === 'object' && !Array.isArray(option.legend)) {
    option.legend = {
      ...option.legend,
      formatter: (name: string) => wrapSlots(displaySeries(name), 12),
    };
  }

  const xAxes = asArray<any>(option.xAxis);
  const yAxes = asArray<any>(option.yAxis);

  for (const axis of xAxes) {
    if (!axis || typeof axis !== 'object') continue;
    if (axis.type === 'category') {
      axis.axisLabel = {
        ...axis.axisLabel,
        formatter: (name: string) => wrapSlots(displayCategory(name), horizontal ? 8 : 6),
      };
    } else if (axis.type === 'value') {
      const isValueAxis = payload.kind === 'bar' || payload.kind === 'grouped_bar';
      const meta = isValueAxis ? (stackPercent ? { ...valueMeta, suffix: '%' } : valueMeta) : xMeta;
      axis.axisLabel = {
        ...axis.axisLabel,
        formatter: (v: number) => formatNumber(v, meta),
      };
    }
  }

  yAxes.forEach((axis, index) => {
    if (!axis || typeof axis !== 'object') return;
    if (axis.type === 'category') {
      const isHeatmap = payload.kind === 'heatmap';
      axis.axisLabel = {
        ...axis.axisLabel,
        formatter: (name: string) =>
          wrapSlots(isHeatmap ? displaySeries(name) : displayCategory(name), isHeatmap ? 8 : 6),
      };
    } else if (axis.type === 'value') {
      const isSecondary = index === 1;
      const meta = isSecondary ? secondMeta : stackPercent ? { ...valueMeta, suffix: '%' } : valueMeta;
      axis.axisLabel = {
        ...axis.axisLabel,
        formatter: (v: number) => formatNumber(v, meta),
      };
    }
  });

  const seriesList = asArray<any>(option.series);
  seriesList.forEach((series, idx) => {
    if (!series || typeof series !== 'object') return;
    const yAxisIndex = fmt.seriesValueAxes?.[idx] ?? Number(series.yAxisIndex ?? 0);
    if (series.type === 'sankey' || series.type === 'graph') {
      if (series.edgeLabel) {
        series.edgeLabel = {
          ...series.edgeLabel,
          formatter: (params: { data?: { label?: string } }) => params?.data?.label ?? '',
        };
      }
    }
    if (series.type === 'scatter' && series.label?.show) {
      series.label = {
        ...series.label,
        formatter: (params: { data?: { name?: string } }) => params?.data?.name ?? '',
      };
    } else if (series.type === 'pie') {
      series.label = {
        ...series.label,
        formatter: ({ name }: { name: string }) => displayCategory(name),
      };
    } else if (!series.label?.formatter) {
      series.label = {
        ...series.label,
        formatter: (params: { value?: unknown }) => formatSeriesValue(params?.value, yAxisIndex),
      };
    }
    if (series.type === 'gauge') {
      series.detail = {
        ...series.detail,
        formatter: (v: number) => formatNumber(v, stackPercent ? { ...valueMeta, suffix: '%' } : valueMeta),
      };
    }
    series.tooltip = {
      ...series.tooltip,
      valueFormatter: (v: unknown) => formatSeriesValue(v, yAxisIndex),
    };
  });

  option.tooltip = {
    ...option.tooltip,
    confine: true,
    valueFormatter: (v: unknown) =>
      Array.isArray(v) ? v.map((item) => formatNumber(item, valueMeta)).join(', ') : formatNumber(v, valueMeta),
  };

  if (fmt.time) {
    const showTime = createTimeFormatter(fmt.time);
    const { spanMs, spansYear } = computeTimeSpan(seriesList, fmt.time.timeZone || 'UTC');
    const axisTimeFormatter = createAxisTimeFormatter(fmt.time, spanMs, spansYear);
    const zone = fmt.time.timeZone || 'UTC';
    option.useUTC = true;
    for (const axis of xAxes) {
      if (axis?.type === 'time') {
        const label: Record<string, unknown> = {
          ...axis.axisLabel,
          rotate: 0,
          hideOverlap: true,
          lineHeight: 16,
          margin: 8,
          formatter: axisTimeFormatter,
        };
        delete label.interval;
        axis.axisLabel = label;
        const currentName = typeof axis.name === 'string' ? axis.name.trim() : '';
        axis.name = !currentName
          ? `时间（${zone}）`
          : currentName.includes(zone)
            ? currentName
            : `${currentName}（${zone}）`;
        axis.nameGap = 44;
        axis.axisPointer = {
          ...axis.axisPointer,
          label: { ...axis.axisPointer?.label, formatter: (p: { value?: unknown }) => showTime(p?.value) },
        };
      }
    }
    option.tooltip = {
      ...option.tooltip,
      trigger: 'axis',
      confine: true,
      formatter: (input: unknown) => {
        const points = asArray<any>(input);
        if (!points.length) return '';
        const header = showTime(points[0].axisValue ?? points[0].value?.[0]);
        return [
          escapeHtml(header),
          ...points.map((point: any) => {
            const item = seriesList[point.seriesIndex];
            const rawVal = Array.isArray(point.value) ? point.value[1] : point.value;
            const shown = item?.tooltip?.valueFormatter?.(rawVal) ?? rawVal;
            return `${escapeHtml(displaySeries(String(point.seriesName ?? '')))}: ${escapeHtml(shown)}`;
          }),
        ].join('<br/>');
      },
    };
  }

  if (payload.viewGranularity === 'overview') {
    const showTime = fmt.time ? createTimeFormatter(fmt.time) : null;
    if (showTime) option.useUTC = true;
    option.tooltip = {
      ...option.tooltip,
      trigger: 'axis',
      confine: true,
      formatter: (input: unknown) => {
        const points = asArray<any>(input).filter((p) => p?.seriesName !== '_ov_base' && p?.seriesName !== '极值包络');
        if (!points.length) return '';
        const first = points[0];
        const header = showTime && first.axisValue !== undefined
          ? showTime(first.axisValue)
          : String(first.axisValueLabel ?? first.name ?? '');
        const lines = [escapeHtml(header)];
        for (const p of points) {
          const valArr = Array.isArray(p.value) ? p.value : null;
          const metaArr = !valArr && Array.isArray(p.data?.meta) ? p.data.meta : null;
          const avg = valArr ? valArr[1] : (p.data && typeof p.data === 'object' ? p.data.value : p.value);
          const min = valArr ? valArr[2] : metaArr?.[0];
          const max = valArr ? valArr[3] : metaArr?.[1];
          const cnt = valArr ? valArr[4] : metaArr?.[2];
          const label = displaySeries(String(p.seriesName ?? ''));
          const avgText = avg !== null && avg !== undefined ? formatNumber(Number(avg), valueMeta) : '—';
          if (typeof min === 'number' && typeof max === 'number') {
            const rangeText = `${formatNumber(min, valueMeta)} ~ ${formatNumber(max, valueMeta)}`;
            const cntText = typeof cnt === 'number' && cnt > 0 ? `，n=${cnt}` : '';
            lines.push(`${escapeHtml(label)}: ${escapeHtml(avgText)}（范围 ${escapeHtml(rangeText)}${escapeHtml(cntText)}）`);
          } else {
            lines.push(`${escapeHtml(label)}: ${escapeHtml(avgText)}`);
          }
        }
        return lines.join('<br/>');
      },
    };
  }

  if (!options?.disableLocalZoom && X_ZOOM_KINDS.has(payload.kind) && xAxes.length > 0) {
    const catCount = Array.isArray(xAxes[0]?.data) ? xAxes[0].data.length : 0;
    const isCategoricalBars =
      payload.kind === 'column' ||
      payload.kind === 'grouped_column' ||
      payload.kind === 'histogram' ||
      payload.kind === 'box';
    const range =
      isCategoricalBars && catCount > INITIAL_BAR_WINDOW
        ? { startValue: 0, endValue: INITIAL_BAR_WINDOW - 1 }
        : { start: 0, end: 100 };
    const filterMode = payload.kind === 'line' || payload.kind === 'area' ? 'none' : 'filter';
    const gridObj =
      option.grid && typeof option.grid === 'object' && !Array.isArray(option.grid)
        ? option.grid
        : {};
    const baseBottom = typeof gridObj.bottom === 'number' ? gridObj.bottom : 48;
    const compactTime = fmt.time ? createCompactTimeFormatter(fmt.time) : null;
    const isTimeAxis = xAxes[0]?.type === 'time' && compactTime !== null;
    option.grid = {
      ...gridObj,
      bottom: isTimeAxis ? Math.max(baseBottom, 68) : baseBottom,
    };
    option.dataZoom = [
      {
        type: 'inside',
        xAxisIndex: 0,
        filterMode,
        zoomOnMouseWheel: 'ctrl',
        moveOnMouseMove: true,
        moveOnMouseWheel: 'shift',
        ...range,
      },
    ];
  } else if (!options?.disableLocalZoom && Y_ZOOM_KINDS.has(payload.kind) && yAxes.length > 0) {
    const catCount = Array.isArray(yAxes[0]?.data) ? yAxes[0].data.length : 0;
    if (catCount > 1) {
      const range =
        catCount > INITIAL_BAR_WINDOW
          ? { startValue: 0, endValue: INITIAL_BAR_WINDOW - 1 }
          : { start: 0, end: 100 };
      option.dataZoom = [
        {
          type: 'inside',
          yAxisIndex: 0,
          filterMode: 'filter',
          zoomOnMouseWheel: 'ctrl',
          moveOnMouseMove: true,
          moveOnMouseWheel: 'shift',
          ...range,
        },
      ];
    }
  }

  option.animation = true;
  option.animationDuration = 320;
  option.animationDurationUpdate = 280;
  return option;
}

export interface MountChartOptions {
  disableLocalZoom?: boolean;
  lockHeight?: boolean;
  onZoomChange?: (startPct: number, endPct: number) => void;
}

export interface MountedChart {
  update(payload: ChartClientPayload, options?: MountChartOptions): boolean;
  setZoomRange(offset: number, windowSize: number, total: number, axisType: 'category' | 'time' | 'value'): void;
  resize(): void;
  dispose(): void;
}

export function mountEcharts(
  el: HTMLElement,
  payload: ChartClientPayload,
  options?: MountChartOptions,
): MountedChart | null {
  let chart: echarts.ECharts | null = null;
  let observer: ResizeObserver | null = null;
  let syncingZoom = false;
  let zoomHandler: (() => void) | null = null;
  let activeZoomCallback = options?.onZoomChange;
  try {
    const width = el.clientWidth > 0 ? el.clientWidth : payload.width;
    let lockedHeight = effectiveChartHeight(payload, options);
    chart = echarts.init(el, undefined, { renderer: 'svg', width, height: lockedHeight });
    chart.setOption(hydrateChartOption(payload, options), true);
    zoomHandler = () => {
      if (syncingZoom || !chart || !activeZoomCallback) return;
      try {
        const curOption = chart.getOption() as Record<string, unknown> | undefined;
        const dzList = asArray<any>(curOption?.dataZoom as any);
        const dz = dzList[0];
        if (!dz) return;
        const startPct = typeof dz.start === 'number' && Number.isFinite(dz.start) ? dz.start : 0;
        const endPct = typeof dz.end === 'number' && Number.isFinite(dz.end) ? dz.end : 100;
        activeZoomCallback(startPct, endPct);
      } catch {
        // ignore transient option read failures
      }
    };
    chart.on('datazoom', zoomHandler);
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(() => {
        try {
          const nextWidth = el.clientWidth;
          if (chart && nextWidth > 0) chart.resize({ width: nextWidth });
        } catch {
          // ignore resize failures during teardown
        }
      });
      observer.observe(el);
    }
    return {
      update(nextPayload: ChartClientPayload, nextOptions?: MountChartOptions): boolean {
        try {
          if (!chart) return false;
          const effOpts = nextOptions ?? options;
          activeZoomCallback = effOpts?.onZoomChange;
          const rawHeight = effectiveChartHeight(nextPayload, effOpts);
          const nextHeight = effOpts?.lockHeight ? Math.max(lockedHeight, rawHeight) : rawHeight;
          lockedHeight = nextHeight;
          el.style.minHeight = `${nextHeight}px`;
          chart.setOption(hydrateChartOption(nextPayload, effOpts), true);
          const nextWidth = el.clientWidth > 0 ? el.clientWidth : nextPayload.width;
          chart.resize({ width: nextWidth, height: nextHeight });
          return true;
        } catch {
          return false;
        }
      },
      setZoomRange(offset: number, windowSize: number, total: number, axisType: 'category' | 'time' | 'value') {
        if (!chart || total <= 0) return;
        syncingZoom = true;
        try {
          if (axisType === 'category') {
            chart.dispatchAction({
              type: 'dataZoom',
              dataZoomIndex: 0,
              startValue: offset,
              endValue: Math.max(offset, offset + windowSize - 1),
            });
          } else {
            const start = Math.max(0, Math.min(100, (offset / total) * 100));
            const end = Math.max(start, Math.min(100, ((offset + windowSize) / total) * 100));
            chart.dispatchAction({
              type: 'dataZoom',
              dataZoomIndex: 0,
              start,
              end,
            });
          }
        } catch {
          // ignore dispatch failures during teardown
        } finally {
          syncingZoom = false;
        }
      },
      resize() {
        try {
          if (chart && el.clientWidth > 0) chart.resize({ width: el.clientWidth });
        } catch {
          // ignore
        }
      },
      dispose() {
        try {
          if (chart && zoomHandler) chart.off('datazoom', zoomHandler);
        } catch {
          // ignore
        }
        zoomHandler = null;
        try {
          observer?.disconnect();
        } catch {
          // ignore
        }
        observer = null;
        try {
          chart?.dispose();
        } catch {
          // ignore
        }
        chart = null;
      },
    };
  } catch {
    try {
      if (chart && zoomHandler) chart.off('datazoom', zoomHandler);
    } catch {
      // ignore
    }
    try {
      observer?.disconnect();
    } catch {
      // ignore
    }
    try {
      chart?.dispose();
    } catch {
      // ignore
    }
    return null;
  }
}
