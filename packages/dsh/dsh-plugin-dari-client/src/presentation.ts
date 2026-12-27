import { validatePresentation } from '../../../dari-core/src/presentation-contract.ts';
import type { ChartClientPayload } from './echarts-hydrate.ts';

type TablePayload = { columns: { label: string; align?: 'right' }[]; rows: string[][] };
type Slice = {
  component: 'table' | 'chart'; offset: number; windowSize: number; total: number; fetched: number;
  summary: string; tablePayload?: TablePayload; chartPayload?: ChartClientPayload;
};
type Widget = Slice & {
  widgetId: string; caption: string; interactive: 'viewport' | 'bounded'; maxWindowSize: number;
  instanceId?: string; revision?: number; tieNote?: string; hasOverview?: boolean;
};
type Props = Partial<Record<'id'|'class'|'lang'|'title'|'data-oks-shrink'|'label'|'note'|'href'|'text'|'ref'|'src',string>> & {cols?:number};
export type PresentationNode = string | {kind:string; props?:Props; children?:PresentationNode[]; widgetId?:string};

type Identity = {deliveryId:string;sessionId:string};

// Shape checking is shared with the signer. Authentication belongs to the
// same-origin presentation endpoint, never to the archive decoder below.
export function decodePresentation(value:unknown,expected:Identity) {
  const m=value as {version:number;tree:PresentationNode[];widgets:Widget[]} & Identity;
  if (m?.version!==2 || typeof m.deliveryId!=='string' || !m.deliveryId || typeof m.sessionId!=='string' || !m.sessionId ||
      m.deliveryId!==expected.deliveryId || m.sessionId!==expected.sessionId) throw Error('Invalid delivery identity or version');
  validatePresentation(m.tree,m.widgets);
  const widgets=new Map<string,Widget>();
  for (const widget of m.widgets) widgets.set(widget.widgetId,widget);
  return {tree:m.tree,widgets,deliveryId:m.deliveryId,sessionId:m.sessionId};
}

function envelope(raw:string) {
  const scripts=raw.matchAll(/<script\b[^>]*\sdata-dari-delivery(?=\s|=|>)[^>]*>([\s\S]*?)<\/script\s*>/gi);
  const first=scripts.next();
  if (first.done) {
    if (/<script\b[^>]*\sdata-dari-delivery\b/i.test(raw)) throw Error('Incomplete manifest');
    return null;
  }
  if (!scripts.next().done) throw Error('Ambiguous manifest');
  const m=JSON.parse(first.value[1]);
  if (m?.version===1) return null;
  if (m?.version!==2) throw Error('Unknown delivery version');
  return m;
}

export function checkStaticVersion(raw:string){ envelope(raw); }

// For offline conformance checks only. The browser never mounts this data.
export function delivery(raw:string){
  const m=envelope(raw);
  return m && decodePresentation(m,m);
}
