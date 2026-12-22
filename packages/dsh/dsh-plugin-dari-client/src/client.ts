import { effectiveChartHeight, extractStaticZoomProfile, mountEcharts, type ChartClientPayload, type MountedChart } from "./echarts-hydrate";

const loader = (window as any).__ModuleLoader__;

loader.load({
  id: "@local/dsh-plugin-dari-client",
  factory: (require: (id: string) => any) => {
    // 只能 require 宿主注入的模块；其他依赖必须在构建期打包。
    const React = require("react");
    const { MarkdownText } = require("@deepseek-ai/dsh-client-ui-primitives");

    // Reserved source contract: a host plugin pushes a `user/message` whose source carries
    // this kind; `label` names the producer and is shown verbatim above the content.
    const SOURCE_KIND = "push-to-user";
    const NODE_KIND = "push-to-user";
    const STYLE_ATTR = "data-dari-interactive-styles";

    const WIDGET_CSS = `
.dari-html-answer { line-height: 1.6; word-break: break-word; }
.dari-html-answer h1, .dari-html-answer h2, .dari-html-answer h3 { margin: 12px 0 8px; line-height: 1.35; }
.dari-html-answer p { margin: 6px 0; }
.dari-html-answer ul, .dari-html-answer ol { margin: 6px 0; padding-left: 20px; }
.dari-html-answer .dari-value { font-weight: 600; font-variant-numeric: tabular-nums; }
.dari-html-answer .dari-figure { margin: 10px 0; }
.dari-html-answer .dari-figure img { max-width: 100%; height: auto; display: block; border-radius: 6px; }
.dari-html-answer .dari-figure figcaption { margin-top: 4px; font-size: 12px; color: var(--dsw-alias-label-tertiary, #64748b); }
.dari-html-answer .dari-figure.dari-pivot-table { margin: 10px 0; border: 1px solid var(--dsw-alias-border-l2, #dce3ec); border-radius: 8px; background: var(--dsw-alias-bg-layer-1, #ffffff); overflow: hidden; overflow-x: auto; }
.dari-html-answer .dari-figure.dari-pivot-table figcaption { margin: 0; padding: 8px 12px; border-bottom: 1px solid var(--dsw-alias-border-l1, #e8edf3); background: var(--dsw-alias-bg-layer-2, #f7f9fc); font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-primary, #1e293b); }
.dari-html-answer .dari-figure.dari-pivot-table > p { margin: 0; padding: 4px 12px; font-size: 12px; color: var(--dsw-alias-label-secondary, #475569); border-bottom: 1px solid var(--dsw-alias-border-l1, #edf1f5); }
.dari-html-answer .dari-figure.dari-pivot-table table { width: 100%; border-collapse: collapse; font-size: 13px; }
.dari-html-answer .dari-figure.dari-pivot-table th, .dari-html-answer .dari-figure.dari-pivot-table td { padding: 6px 10px; border-bottom: 1px solid var(--dsw-alias-border-l1, #edf1f5); text-align: left; max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dari-html-answer .dari-figure.dari-pivot-table th { font-weight: 600; background: var(--dsw-alias-bg-layer-2, #f8fafc); color: var(--dsw-alias-label-primary, #334155); }
.dari-html-answer .dari-figure.dari-pivot-table tbody tr:last-child td { border-bottom: none; }
.dari-table-widget, .dari-chart-widget { margin: 10px 0; border: 1px solid var(--dsw-alias-border-l2, #dce3ec); border-radius: 8px; background: var(--dsw-alias-bg-layer-1, #ffffff); overflow: hidden; }
.dari-table-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 12px; border-bottom: 1px solid var(--dsw-alias-border-l1, #e8edf3); background: var(--dsw-alias-bg-layer-2, #f7f9fc); font-size: 12px; }
.dari-table-header-left { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
.dari-table-caption { font-weight: 600; color: var(--dsw-alias-label-primary, #1e293b); }
.dari-table-summary { color: var(--dsw-alias-label-secondary, #475569); }
.dari-tie-badge { display: inline-flex; align-items: center; padding: 1px 6px; border-radius: 999px; font-size: 11px; color: #9a3412; background: #ffedd5; border: 1px solid #fed7aa; }
.dari-table-body { overflow-x: auto; max-width: 100%; }
.dari-table-body table { width: 100%; border-collapse: collapse; font-size: 13px; }
.dari-table-body th, .dari-table-body td { padding: 6px 10px; border-bottom: 1px solid var(--dsw-alias-border-l1, #edf1f5); text-align: left; max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dari-table-body th { font-weight: 600; background: var(--dsw-alias-bg-layer-2, #f8fafc); color: var(--dsw-alias-label-primary, #334155); }
.dari-table-body td { cursor: pointer; }
.dari-table-body td:hover { background: var(--dsw-alias-bg-hover, #f1f5f9); }
.dari-table-body th[data-align="right"], .dari-table-body td[data-align="right"] { text-align: right; font-variant-numeric: tabular-nums; }
.dari-table-body tbody tr:last-child td { border-bottom: none; }
.dari-chart-body { padding: 8px 10px; max-width: 100%; overflow-x: auto; }
.dari-chart-canvas { width: 100%; min-width: 260px; }
.dari-chart-fallback img { max-width: 100%; height: auto; display: block; border-radius: 4px; }
.dari-chart-toggle { display: inline-flex; border: 1px solid var(--dsw-alias-border-l2, #cbd5e1); border-radius: 5px; overflow: hidden; }
.dari-table-controls .dari-chart-toggle button { border: none; border-radius: 0; padding: 2px 8px; background: #ffffff; color: #475569; }
.dari-table-controls .dari-chart-toggle button + button { border-left: 1px solid var(--dsw-alias-border-l2, #cbd5e1); }
.dari-table-controls .dari-chart-toggle button[data-active="true"] { background: #1e293b; color: #ffffff; font-weight: 600; }
.dari-empty { margin: 12px; font-size: 13px; color: var(--dsw-alias-label-tertiary, #64748b); }
.dari-table-footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 12px; border-top: 1px solid var(--dsw-alias-border-l1, #e8edf3); background: var(--dsw-alias-bg-layer-2, #f7f9fc); font-size: 12px; color: var(--dsw-alias-label-secondary, #475569); }
.dari-table-controls { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-left: auto; }
.dari-table-controls button, .dari-table-controls select { font-size: 12px; padding: 2px 8px; border-radius: 5px; border: 1px solid var(--dsw-alias-border-l2, #cbd5e1); background: #ffffff; color: #1e293b; cursor: pointer; }
.dari-table-controls button:disabled { opacity: 0.45; cursor: not-allowed; }
.dari-table-notice { font-size: 12px; color: var(--dsw-alias-label-tertiary, #64748b); }
.dari-table-notice[data-error="true"] { color: #b91c1c; }
.dari-overview-slider { padding: 6px 12px; border-bottom: 1px solid var(--dsw-alias-border-l1, #e8edf3); background: var(--dsw-alias-bg-layer-2, #f8fafc); user-select: none; }
.dari-overview-track { position: relative; height: 34px; width: 100%; border: 1px solid var(--dsw-alias-border-l2, #dce3ec); border-radius: 5px; background: #ffffff; overflow: hidden; cursor: pointer; touch-action: none; }
.dari-overview-track svg { display: block; width: 100%; height: 100%; }
.dari-overview-window { position: absolute; top: 0; bottom: 0; background: rgba(59, 130, 246, 0.16); border-left: 2px solid #2563eb; border-right: 2px solid #2563eb; cursor: grab; box-sizing: border-box; }
.dari-overview-window:active { cursor: grabbing; }
.dari-overview-grip { position: absolute; top: 0; bottom: 0; width: 10px; cursor: ew-resize; }
.dari-overview-grip-left { left: -6px; }
.dari-overview-grip-right { right: -6px; }
.dari-overview-meta { margin-top: 4px; font-size: 11px; line-height: 16px; height: 16px; color: var(--dsw-alias-label-secondary, #475569); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
@keyframes dari-spin { to { transform: rotate(360deg); } }
.dari-loading-spinner { display: inline-block; width: 12px; height: 12px; flex: 0 0 12px; border: 2px solid var(--dsw-alias-border-l2, #cbd5e1); border-top-color: #2563eb; border-radius: 50%; animation: dari-spin 0.7s linear infinite; opacity: 0; pointer-events: none; transition: opacity 120ms ease; }
.dari-loading-spinner[data-loading="true"] { opacity: 1; }
`;

    function ensureStyles(): void {
      if (typeof document === "undefined" || !document.head) return;
      if (document.head.querySelector(`style[${STYLE_ATTR}]`)) return;
      const style = document.createElement("style");
      style.setAttribute(STYLE_ATTR, "1");
      style.textContent = WIDGET_CSS;
      document.head.appendChild(style);
    }

    const textOf = (event: any): string => {
      const content = event && event.data && event.data.content;
      if (!Array.isArray(content)) return "";
      return content
        .filter((block) => block && block.type === "text" && typeof block.text === "string")
        .map((block) => block.text)
        .join("\n");
    };

    const sourceOf = (event: any): Record<string, any> => {
      const source = event && event.data && event.data.source;
      return source && typeof source === "object" ? source : {};
    };

    const labelOf = (source: Record<string, any>): string => {
      if (typeof source.label === "string" && source.label.trim() !== "") return source.label.trim();
      return typeof source.kind === "string" && source.kind !== "" ? source.kind : "";
    };

    function sanitizeTree(root: Element): void {
      const scripts = root.querySelectorAll ? root.querySelectorAll("script") : [];
      for (const el of Array.from(scripts)) el.remove();
      const all = root.querySelectorAll ? root.querySelectorAll("*") : [];
      for (const el of Array.from(all)) {
        for (const attr of Array.from(el.attributes || [])) {
          const name = attr.name.toLowerCase();
          if (name.startsWith("on")) {
            el.removeAttribute(attr.name);
            continue;
          }
          if ((name === "href" || name === "src") && /^\s*javascript:/i.test(attr.value)) {
            el.removeAttribute(attr.name);
          }
        }
      }
    }

    function toInt(value: string | null, fallback: number): number {
      const n = Number(value);
      return Number.isSafeInteger(n) && n >= 0 ? n : fallback;
    }

    function parseDeliverableHtml(rawHtml: string): { manifest: any; segments: any[] } {
      const ParserCtor = (globalThis as any).DOMParser;
      if (typeof ParserCtor !== "function") {
        return { manifest: null, segments: [{ kind: "html", html: rawHtml }] };
      }
      const doc = new ParserCtor().parseFromString(`<div>${rawHtml}</div>`, "text/html");
      const container = doc.body && doc.body.firstElementChild ? doc.body.firstElementChild : doc.body;
      let manifest: any = null;
      const manifestEl = container.querySelector('script[data-dari-delivery]');
      if (manifestEl && manifestEl.textContent) {
        try {
          manifest = JSON.parse(manifestEl.textContent);
        } catch {
          manifest = null;
        }
      }
      sanitizeTree(container);
      const segments: any[] = [];
      const widgetsById = new Map<string, any>();
      if (manifest && Array.isArray(manifest.widgets)) {
        for (const w of manifest.widgets) {
          if (w && typeof w.widgetId === "string") widgetsById.set(w.widgetId, w);
        }
      }
      for (const node of Array.from(container.childNodes || []) as any[]) {
        const widgetKind = node.nodeType === 1 && node.getAttribute ? node.getAttribute("data-dari-widget") : null;
        if (widgetKind === "table" || widgetKind === "chart") {
          const widgetId = node.getAttribute("data-widget-id") || "";
          const captionEl = node.querySelector(".dari-table-caption");
          const summaryEl = node.querySelector('[data-dari-role="summary"]');
          const tieEl = node.querySelector(".dari-tie-badge");
          const bodyEl = node.querySelector('[data-dari-role="body"]');
          const meta = widgetsById.get(widgetId);
          const interactive = node.getAttribute("data-interactive") === "viewport" ? "viewport" : "bounded";
          const bodyHtml = bodyEl ? bodyEl.innerHTML : "";
          let theadHtml = "";
          let bodyRowsHtml: string[] = [];
          if (widgetKind === "table" && interactive === "bounded" && bodyEl && typeof bodyEl.querySelector === "function") {
            const theadEl = bodyEl.querySelector("thead");
            if (theadEl && typeof theadEl.outerHTML === "string") theadHtml = theadEl.outerHTML;
            const tbodyEl = bodyEl.querySelector("tbody");
            if (tbodyEl && typeof tbodyEl.querySelectorAll === "function") {
              bodyRowsHtml = Array.from(tbodyEl.querySelectorAll("tr") || [])
                .map((tr: any) => (tr && typeof tr.outerHTML === "string" ? tr.outerHTML : ""))
                .filter(Boolean);
            }
          }
          segments.push({
            kind: widgetKind,
            widgetId,
            binding: node.getAttribute("data-binding") || "",
            interactive,
            hasOverview: node.getAttribute("data-has-overview") === "true" || Boolean(meta && meta.hasOverview),
            offset: toInt(node.getAttribute("data-offset"), 0),
            windowSize: Math.max(1, toInt(node.getAttribute("data-window-size"), widgetKind === "chart" ? 100 : 10)),
            maxWindowSize: Math.max(1, toInt(node.getAttribute("data-max-window-size"), 100)),
            total: toInt(node.getAttribute("data-total"), 0),
            fetched: toInt(node.getAttribute("data-fetched"), 0),
            caption: captionEl ? captionEl.textContent || "" : "",
            summary: summaryEl ? summaryEl.textContent || "" : "",
            tieNote: tieEl ? tieEl.textContent || "" : "",
            bodyHtml,
            ...(bodyRowsHtml.length > 0 ? { theadHtml, bodyRowsHtml } : {}),
            ...(widgetKind === "chart" && meta && meta.chartPayload ? { chartPayload: meta.chartPayload } : {}),
          });
        } else if (node.nodeType === 1) {
          segments.push({ kind: "html", html: node.outerHTML });
        } else if (node.nodeType === 3 && node.textContent && node.textContent.trim()) {
          segments.push({ kind: "text", text: node.textContent });
        }
      }
      return { manifest, segments };
    }

    const wsPools = new Map<string, any>();
    let nextReqId = 1;

    function getWsClient(wsPath: string): any {
      const existing = wsPools.get(wsPath);
      if (existing) return existing;
      const pending = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void; timer: any }>();
      let socket: any = null;
      let opening: Promise<any> | null = null;

      const failAll = (reason: Error) => {
        for (const [, task] of pending) {
          clearTimeout(task.timer);
          task.reject(reason);
        }
        pending.clear();
      };

      const resolveWsUrl = (): string => {
        const base = new URL(wsPath, window.location.href);
        if (base.origin !== window.location.origin) {
          throw new Error("WebSocket 地址必须同源");
        }
        base.protocol = base.protocol === "https:" ? "wss:" : "ws:";
        return base.href;
      };

      const ensureOpen = (): Promise<any> => {
        const WsCtor = (globalThis as any).WebSocket;
        if (typeof WsCtor !== "function") {
          return Promise.reject(new Error("当前浏览器不支持 WebSocket"));
        }
        if (socket && socket.readyState === 1) return Promise.resolve(socket);
        if (opening) return opening;
        let url: string;
        try {
          url = resolveWsUrl();
        } catch (err) {
          return Promise.reject(err instanceof Error ? err : new Error(String(err)));
        }
        opening = new Promise((resolve, reject) => {
          const ws = new WsCtor(url);
          socket = ws;
          let settled = false;
          ws.onopen = () => {
            settled = true;
            opening = null;
            resolve(ws);
          };
          ws.onmessage = (evt: any) => {
            let msg: any;
            try {
              msg = JSON.parse(String(evt.data));
            } catch {
              return;
            }
            const key = String(msg && msg.reqId);
            const task = pending.get(key);
            if (!task) return;
            pending.delete(key);
            clearTimeout(task.timer);
            if (msg.type === "viewport.error") {
              task.reject(new Error(msg.error || "查询失败"));
            } else {
              task.resolve(msg);
            }
          };
          ws.onerror = () => {
            if (!settled) {
              settled = true;
              opening = null;
              reject(new Error("无法连接实时查询通道"));
            }
          };
          ws.onclose = () => {
            if (socket === ws) socket = null;
            opening = null;
            if (!settled) {
              settled = true;
              reject(new Error("实时查询连接已关闭"));
            }
            failAll(new Error("实时查询连接已断开"));
          };
        });
        return opening;
      };

      const client = {
        async request(payload: Record<string, any>): Promise<any> {
          const ws = await ensureOpen();
          const reqId = nextReqId++;
          return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              pending.delete(String(reqId));
              reject(new Error("查询响应超时"));
            }, 20000);
            pending.set(String(reqId), { resolve, reject, timer });
            try {
              ws.send(JSON.stringify({ ...payload, reqId }));
            } catch (err) {
              clearTimeout(timer);
              pending.delete(String(reqId));
              reject(err instanceof Error ? err : new Error(String(err)));
            }
          });
        },
      };
      wsPools.set(wsPath, client);
      return client;
    }

    function windowOptionsFor(maxWindowSize: number, current: number, defaults: number[] = [10, 20, 50, 100]): number[] {
      const list = defaults.filter((n) => n <= maxWindowSize);
      if (!list.includes(current) && current >= 1 && current <= maxWindowSize) {
        list.push(current);
      }
      if (!list.length) list.push(Math.max(1, maxWindowSize));
      return list.sort((a, b) => a - b);
    }

    function copyCellText(evt: any, onCopied: () => void): void {
      const target = evt && evt.target;
      const td = target && typeof target.closest === "function" ? target.closest("td") : null;
      if (!td) return;
      const raw = td.getAttribute("title") || td.textContent || "";
      if (!raw) return;
      const nav = (globalThis as any).navigator;
      if (nav && nav.clipboard && typeof nav.clipboard.writeText === "function") {
        nav.clipboard.writeText(raw).then(onCopied, () => {});
      }
    }

    function DariOverviewSlider(props: any): any {
      const { total, offset, windowSize, maxWindowSize, hasOverview, overview, summary, unitWord: propUnitWord, immediate, onChange } = props;
      const trackRef = React.useRef ? React.useRef(null) : { current: null };
      const timerRef = React.useRef ? React.useRef(null) : { current: null };
      const [draft, setDraft] = React.useState(null);
      const isTimeSeries = Boolean(overview && (overview.mode === "envelope" || overview.mode === "multi_mean"));
      const minWin = Math.max(1, Math.min(total, isTimeSeries ? 10 : 5));
      const maxWin = Math.max(minWin, hasOverview && isTimeSeries ? total : Math.min(maxWindowSize, total));

      const activeOffset = draft ? draft.offset : offset;
      const activeWin = draft ? draft.windowSize : windowSize;
      const clampedWin = Math.max(minWin, Math.min(maxWin, activeWin));
      const clampedOffset = Math.max(0, Math.min(Math.max(0, total - clampedWin), activeOffset));

      React.useEffect(() => {
        setDraft(null);
      }, [offset, windowSize, total]);

      React.useEffect(() => {
        return () => {
          if (timerRef.current) clearTimeout(timerRef.current);
        };
      }, []);

      const scheduleCommit = (nextOff: number, nextWin: number) => {
        if (timerRef.current) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        if (immediate) {
          onChange(nextOff, nextWin);
          return;
        }
        timerRef.current = setTimeout(() => {
          onChange(nextOff, nextWin);
        }, 180);
      };

      const latestRef = React.useRef
        ? React.useRef(null as any)
        : { current: null as any };
      latestRef.current = { total, clampedOffset, clampedWin, minWin, maxWin, scheduleCommit };

      React.useEffect(() => {
        const track = trackRef.current;
        if (!track || typeof track.addEventListener !== "function") return;
        const onWheel = (evt: any) => {
          const cur = latestRef.current;
          if (!cur || !evt || evt.deltaY === 0 || cur.total <= 0 || cur.minWin >= cur.maxWin) return;
          evt.preventDefault();
          evt.stopPropagation();
          const curWin = cur.clampedWin;
          const curOff = cur.clampedOffset;
          const rawNextWin = evt.deltaY < 0
            ? Math.min(curWin - 1, Math.round(curWin * 0.8))
            : Math.max(curWin + 1, Math.round(curWin * 1.25));
          const nextWin = Math.max(cur.minWin, Math.min(cur.maxWin, rawNextWin));
          if (nextWin === curWin) return;
          const rect = track.getBoundingClientRect();
          const ratio = Math.max(0, Math.min(1, (evt.clientX - rect.left) / Math.max(1, rect.width)));
          const cursorPos = ratio * cur.total;
          const anchor = (cursorPos >= curOff && cursorPos <= curOff + curWin)
            ? cursorPos
            : curOff + curWin / 2;
          const rel = curWin > 0 ? (anchor - curOff) / curWin : 0.5;
          const nextOff = Math.max(0, Math.min(Math.max(0, cur.total - nextWin), Math.round(anchor - rel * nextWin)));
          setDraft({ offset: nextOff, windowSize: nextWin });
          cur.scheduleCommit(nextOff, nextWin);
        };
        track.addEventListener("wheel", onWheel, { passive: false });
        return () => {
          track.removeEventListener("wheel", onWheel);
        };
      }, []);

      const startDrag = (kind: "move" | "left" | "right", evt: any) => {
        evt.preventDefault();
        evt.stopPropagation();
        const track = trackRef.current;
        if (!track || total <= 0) return;
        const rect = track.getBoundingClientRect();
        const width = Math.max(1, rect.width);
        const startX = evt.clientX;
        const initOff = clampedOffset;
        const initWin = clampedWin;
        let lastOff = initOff;
        let lastWin = initWin;

        const onMove = (moveEvt: any) => {
          const deltaRows = Math.round(((moveEvt.clientX - startX) / width) * total);
          if (kind === "move") {
            lastWin = initWin;
            lastOff = Math.max(0, Math.min(total - lastWin, initOff + deltaRows));
          } else if (kind === "left") {
            const right = initOff + initWin;
            const candOff = Math.max(0, Math.min(right - minWin, initOff + deltaRows));
            const candWin = Math.min(maxWin, right - candOff);
            lastWin = candWin;
            lastOff = Math.max(0, right - candWin);
          } else {
            const candWin = Math.max(minWin, Math.min(maxWin, initWin + deltaRows));
            lastWin = Math.min(candWin, total - initOff);
            lastOff = initOff;
          }
          setDraft({ offset: lastOff, windowSize: lastWin });
          scheduleCommit(lastOff, lastWin);
        };
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          if (timerRef.current) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
          }
          if (lastOff !== offset || lastWin !== windowSize) {
            onChange(lastOff, lastWin);
          }
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
      };

      const onTrackClick = (evt: any) => {
        const track = trackRef.current;
        if (!track || total <= 0) return;
        const rect = track.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (evt.clientX - rect.left) / Math.max(1, rect.width)));
        const center = Math.round(ratio * total);
        const nextOff = Math.max(0, Math.min(total - clampedWin, center - Math.round(clampedWin / 2)));
        setDraft({ offset: nextOff, windowSize: clampedWin });
        onChange(nextOff, clampedWin);
      };

      const leftPct = total > 0 ? (clampedOffset / total) * 100 : 0;
      const widthPct = total > 0 ? Math.max(2, (clampedWin / total) * 100) : 100;

      const profileBuckets = overview && overview.globalProfile && Array.isArray(overview.globalProfile.buckets)
        ? overview.globalProfile.buckets
        : [];
      let silhouette: any = null;
      if (profileBuckets.length > 0) {
        const vals: number[] = [];
        for (const b of profileBuckets) {
          if (typeof b.min === "number") vals.push(b.min);
          if (typeof b.max === "number") vals.push(b.max);
          if (typeof b.avg === "number") vals.push(b.avg);
        }
        const vMin = vals.length ? Math.min(...vals, overview.mode === "bar_distribution" ? 0 : Math.min(...vals)) : 0;
        const vMax = vals.length ? Math.max(...vals) : 1;
        const span = vMax > vMin ? vMax - vMin : 1;
        const yOf = (v: number) => 30 - ((v - vMin) / span) * 26;
        if (overview.mode === "bar_distribution") {
          const bw = 1000 / profileBuckets.length;
          silhouette = React.createElement(
            "svg",
            { viewBox: "0 0 1000 34", preserveAspectRatio: "none" },
            ...profileBuckets.map((b: any, i: number) => {
              const v = typeof b.avg === "number" ? b.avg : (typeof b.max === "number" ? b.max : vMin);
              const y = yOf(v);
              return React.createElement("rect", {
                key: `b-${i}`,
                x: i * bw + 1,
                y,
                width: Math.max(1, bw - 2),
                height: Math.max(1, 32 - y),
                fill: "#cbd5e1",
              });
            }),
          );
        } else {
          const meanPts = profileBuckets
            .map((b: any, i: number) => {
              const v = typeof b.avg === "number" ? b.avg : null;
              if (v === null) return null;
              const x = profileBuckets.length === 1 ? 500 : (i / (profileBuckets.length - 1)) * 1000;
              return `${x.toFixed(1)},${yOf(v).toFixed(1)}`;
            })
            .filter(Boolean)
            .join(" ");
          const upperPts = profileBuckets.map((b: any, i: number) => {
            const v = typeof b.max === "number" ? b.max : (typeof b.avg === "number" ? b.avg : vMin);
            const x = profileBuckets.length === 1 ? 500 : (i / (profileBuckets.length - 1)) * 1000;
            return `${x.toFixed(1)},${yOf(v).toFixed(1)}`;
          });
          const lowerPts = [...profileBuckets].reverse().map((b: any, i: number) => {
            const idx = profileBuckets.length - 1 - i;
            const v = typeof b.min === "number" ? b.min : (typeof b.avg === "number" ? b.avg : vMin);
            const x = profileBuckets.length === 1 ? 500 : (idx / (profileBuckets.length - 1)) * 1000;
            return `${x.toFixed(1)},${yOf(v).toFixed(1)}`;
          });
          silhouette = React.createElement(
            "svg",
            { viewBox: "0 0 1000 34", preserveAspectRatio: "none" },
            React.createElement("polygon", {
              points: [...upperPts, ...lowerPts].join(" "),
              fill: "rgba(148, 163, 184, 0.28)",
            }),
            meanPts
              ? React.createElement("polyline", {
                  points: meanPts,
                  fill: "none",
                  stroke: "#64748b",
                  strokeWidth: 1.5,
                  vectorEffect: "non-scaling-stroke",
                })
              : null,
          );
        }
      }

      const unitWord = propUnitWord || (isTimeSeries ? "点" : "条");
      const isWindowed = clampedOffset > 0 || clampedWin < total;
      const metaText = (draft || isWindowed)
        ? `共 ${total} ${unitWord}，第 ${clampedOffset + 1}–${Math.min(total, clampedOffset + clampedWin)} ${unitWord}`
        : `共 ${total} ${unitWord}`;

      return React.createElement(
        "div",
        { className: "dari-overview-slider" },
        React.createElement(
          "div",
          { ref: trackRef, className: "dari-overview-track", title: "拖动平移，拖动手柄或在滑块上滚轮缩放", onClick: onTrackClick },
          silhouette,
          React.createElement(
            "div",
            {
              className: "dari-overview-window",
              style: { left: `${leftPct}%`, width: `${Math.min(100 - leftPct, widthPct)}%` },
              onPointerDown: (e: any) => startDrag("move", e),
              onClick: (e: any) => e.stopPropagation(),
            },
            React.createElement("div", {
              className: "dari-overview-grip dari-overview-grip-left",
              onPointerDown: (e: any) => startDrag("left", e),
            }),
            React.createElement("div", {
              className: "dari-overview-grip dari-overview-grip-right",
              onPointerDown: (e: any) => startDrag("right", e),
            }),
          ),
        ),
        React.createElement("div", { className: "dari-overview-meta", title: metaText }, metaText),
      );
    }

    function DariChartWidget(props: any): any {
      const seg = props.segment;
      const manifest = props.manifest;
      const source = props.source || {};
      const [offset, setOffset] = React.useState(seg.offset);
      const [windowSize, setWindowSize] = React.useState(seg.windowSize);
      const [total, setTotal] = React.useState(seg.total);
      const [summary, setSummary] = React.useState(seg.summary);
      const [chartPayload, setChartPayload] = React.useState(seg.chartPayload || null as ChartClientPayload | null);
      const [viewMode, setViewMode] = React.useState("chart");
      const [chartFailed, setChartFailed] = React.useState(false);
      const [loading, setLoading] = React.useState(false);
      const [notice, setNotice] = React.useState("");
      const [noticeError, setNoticeError] = React.useState(false);
      const containerRef = React.useRef ? React.useRef(null as HTMLElement | null) : { current: null as HTMLElement | null };
      const mountedRef = React.useRef ? React.useRef(null as MountedChart | null) : { current: null as MountedChart | null };
      const reqCounter = React.useRef ? React.useRef(0) : { current: 0 };
      const lockedHeightRef = React.useRef ? React.useRef(0) : { current: 0 };

      const canHydrate =
        seg.interactive === "viewport" &&
        Boolean(manifest && manifest.deliveryId && manifest.sessionId) &&
        Boolean(source.attachmentRef && source.wsPath);

      const hasOverview = Boolean(seg.hasOverview || (chartPayload && chartPayload.overview));
      const staticZoomProfile = !canHydrate && chartPayload ? extractStaticZoomProfile(chartPayload) : null;
      const [localZoom, setLocalZoom] = React.useState(() => ({
        offset: 0,
        windowSize: staticZoomProfile ? staticZoomProfile.initialWindow : 0,
      }));
      const staticProfileRef = React.useRef ? React.useRef(null as any) : { current: null as any };
      staticProfileRef.current = staticZoomProfile;

      React.useEffect(() => {
        if (staticZoomProfile) {
          setLocalZoom({ offset: 0, windowSize: staticZoomProfile.initialWindow });
        }
      }, [chartPayload]);

      const useDynamicSlider = canHydrate && total > 1;
      const useStaticSlider = !canHydrate && viewMode === "chart" && !chartFailed && Boolean(staticZoomProfile);
      const showTopSlider = useDynamicSlider || useStaticSlider;

      React.useEffect(() => {
        if (viewMode !== "chart" || !chartPayload || chartFailed) {
          if (mountedRef.current) {
            mountedRef.current.dispose();
            mountedRef.current = null;
          }
          return;
        }
        const el = containerRef.current;
        if (!el) return;
        const onZoomChange = !canHydrate
          ? (startPct: number, endPct: number) => {
              const prof = staticProfileRef.current;
              if (!prof || prof.total <= 0) return;
              const nextOff = Math.max(0, Math.min(prof.total - 1, Math.round((startPct / 100) * prof.total)));
              const rawWin = Math.round(((endPct - startPct) / 100) * prof.total);
              const nextWin = Math.max(1, Math.min(prof.total - nextOff, rawWin));
              setLocalZoom({ offset: nextOff, windowSize: nextWin });
            }
          : undefined;
        const mountOpts = { disableLocalZoom: canHydrate, lockHeight: canHydrate, onZoomChange };
        if (mountedRef.current) {
          const ok = mountedRef.current.update(chartPayload, mountOpts);
          if (!ok) {
            mountedRef.current.dispose();
            mountedRef.current = null;
            setChartFailed(true);
          }
          return;
        }
        const instance = mountEcharts(el, chartPayload, mountOpts);
        if (!instance) {
          setChartFailed(true);
          return;
        }
        mountedRef.current = instance;
      }, [viewMode, chartPayload, chartFailed, canHydrate]);

      React.useEffect(() => {
        return () => {
          if (mountedRef.current) {
            mountedRef.current.dispose();
            mountedRef.current = null;
          }
        };
      }, []);

      const requestSlice = (nextOffset: number, nextWindowSize: number) => {
        if (!canHydrate) return;
        const clampedOffset = Math.max(0, nextOffset);
        const overviewMode = chartPayload && chartPayload.overview ? chartPayload.overview.mode : null;
        const canZoomBeyondLimit = hasOverview && (overviewMode === "envelope" || overviewMode === "multi_mean");
        const maxAllowed = canZoomBeyondLimit ? Math.max(seg.maxWindowSize, total) : seg.maxWindowSize;
        const clampedSize = Math.max(1, Math.min(maxAllowed, nextWindowSize));
        const mySeq = ++reqCounter.current;
        setLoading(true);
        setNotice("");
        setNoticeError(false);
        getWsClient(source.wsPath)
          .request({
            type: "viewport.update",
            attachmentRef: source.attachmentRef,
            deliveryId: manifest.deliveryId,
            sessionId: manifest.sessionId,
            widgetId: seg.widgetId,
            offset: clampedOffset,
            cursor: null,
            windowSize: clampedSize,
          })
          .then((res: any) => {
            if (mySeq !== reqCounter.current) return;
            setOffset(res.offset);
            setWindowSize(res.windowSize);
            setTotal(res.total);
            setSummary(res.summary);
            if (res.chartPayload) {
              setChartPayload(res.chartPayload);
              setChartFailed(false);
            }
            setLoading(false);
            setNotice("");
            setNoticeError(false);
          })
          .catch((err: any) => {
            if (mySeq !== reqCounter.current) return;
            setLoading(false);
            setNotice(err && err.message ? err.message : "刷新失败，已保留当前展示");
            setNoticeError(true);
          });
      };

      const totalPages = Math.max(1, Math.ceil(total / Math.max(1, windowSize)));
      const currentPage = Math.min(totalPages, Math.floor(offset / Math.max(1, windowSize)) + 1);
      const canPrev = offset > 0 && !loading;
      const canNext = offset + windowSize < total && !loading;
      const sizes = windowOptionsFor(seg.maxWindowSize, windowSize, [20, 50, 100]);
      const hasDataTable = Boolean(chartPayload && Array.isArray(chartPayload.dataColumns) && chartPayload.dataColumns.length > 0);
      const showControls = hasDataTable || (canHydrate && !useDynamicSlider);

      let bodyContent: any;
      if (viewMode === "data" && hasDataTable) {
        const cols: string[] = chartPayload.dataColumns;
        const dataRows: any[][] = Array.isArray(chartPayload.dataRows) ? chartPayload.dataRows : [];
        bodyContent = React.createElement(
          "div",
          {
            className: "dari-table-body",
            onClick: (evt: any) => copyCellText(evt, () => {
              setNotice("已复制单元格内容");
              setNoticeError(false);
            }),
          },
          React.createElement(
            "table",
            null,
            React.createElement(
              "thead",
              null,
              React.createElement("tr", null, ...cols.map((col, i) => React.createElement("th", { key: `c-${i}` }, col))),
            ),
            React.createElement(
              "tbody",
              null,
              ...dataRows.map((row, ri) =>
                React.createElement(
                  "tr",
                  { key: `r-${ri}` },
                  ...cols.map((_, ci) => {
                    const cellVal = row && row[ci] !== null && row[ci] !== undefined ? String(row[ci]) : "";
                    const align = typeof (row && row[ci]) === "number" ? "right" : undefined;
                    return React.createElement(
                      "td",
                      { key: `d-${ri}-${ci}`, title: cellVal, "data-align": align },
                      cellVal,
                    );
                  }),
                ),
              ),
            ),
          ),
          dataRows.length ? null : React.createElement("p", { className: "dari-empty" }, "无数据"),
        );
      } else if (chartPayload && !chartFailed) {
        const rawMinHeight = effectiveChartHeight(chartPayload, { disableLocalZoom: canHydrate });
        const canvasMinHeight = canHydrate ? Math.max(lockedHeightRef.current, rawMinHeight) : rawMinHeight;
        if (canHydrate) lockedHeightRef.current = canvasMinHeight;
        bodyContent = React.createElement(
          "div",
          { className: "dari-chart-body" },
          React.createElement("div", {
            ref: containerRef,
            className: "dari-chart-canvas",
            style: { minHeight: `${canvasMinHeight}px` },
          }),
        );
      } else {
        bodyContent = React.createElement("div", {
          className: "dari-chart-body dari-chart-fallback",
          dangerouslySetInnerHTML: { __html: seg.bodyHtml },
        });
      }

      return React.createElement(
        "section",
        {
          className: "dari-chart-widget",
          "data-dari-widget": "chart",
          "data-widget-id": seg.widgetId,
          "data-interactive": seg.interactive,
          "data-has-overview": hasOverview ? "true" : "false",
        },
        React.createElement(
          "div",
          { className: "dari-table-header" },
          React.createElement(
            "div",
            { className: "dari-table-header-left" },
            seg.caption ? React.createElement("span", { className: "dari-table-caption" }, seg.caption) : null,
            !showTopSlider && summary ? React.createElement("span", { className: "dari-table-summary" }, summary) : null,
            seg.tieNote ? React.createElement("span", { className: "dari-tie-badge" }, seg.tieNote) : null,
            canHydrate
              ? React.createElement("span", {
                  className: "dari-loading-spinner",
                  "data-loading": loading ? "true" : "false",
                  "aria-label": loading ? "加载中" : undefined,
                })
              : null,
          ),
          showControls
            ? React.createElement(
                "div",
                { className: "dari-table-controls" },
                hasDataTable
                  ? React.createElement(
                      "div",
                      { className: "dari-chart-toggle" },
                      React.createElement(
                        "button",
                        {
                          type: "button",
                          "data-active": viewMode === "chart" ? "true" : "false",
                          onClick: () => setViewMode("chart"),
                        },
                        "图表",
                      ),
                      React.createElement(
                        "button",
                        {
                          type: "button",
                          "data-active": viewMode === "data" ? "true" : "false",
                          onClick: () => setViewMode("data"),
                        },
                        "数据",
                      ),
                    )
                  : null,
                canHydrate && !useDynamicSlider
                  ? React.createElement(
                      "button",
                      {
                        type: "button",
                        disabled: !canPrev,
                        onClick: () => requestSlice(Math.max(0, offset - windowSize), windowSize),
                      },
                      "上一页",
                    )
                  : null,
                canHydrate && !useDynamicSlider ? React.createElement("span", null, `第 ${currentPage} / ${totalPages} 页`) : null,
                canHydrate && !useDynamicSlider
                  ? React.createElement(
                      "button",
                      {
                        type: "button",
                        disabled: !canNext,
                        onClick: () => requestSlice(offset + windowSize, windowSize),
                      },
                      "下一页",
                    )
                  : null,
                canHydrate && !useDynamicSlider
                  ? React.createElement(
                      "label",
                      { style: { display: "inline-flex", alignItems: "center", gap: "4px", marginLeft: "6px" } },
                      "每页",
                      React.createElement(
                        "select",
                        {
                          value: String(windowSize),
                          disabled: loading,
                          onChange: (e: any) => requestSlice(0, Number(e.target.value)),
                        },
                        ...sizes.map((size) =>
                          React.createElement("option", { key: String(size), value: String(size) }, String(size)),
                        ),
                      ),
                    )
                  : null,
              )
            : null,
        ),
        useDynamicSlider
          ? React.createElement(DariOverviewSlider, {
              total,
              offset,
              windowSize,
              maxWindowSize: seg.maxWindowSize,
              hasOverview,
              overview: chartPayload ? chartPayload.overview : null,
              summary,
              onChange: (nextOff: number, nextWin: number) => requestSlice(nextOff, nextWin),
            })
          : useStaticSlider && staticZoomProfile
            ? React.createElement(DariOverviewSlider, {
                total: staticZoomProfile.total,
                offset: localZoom.offset,
                windowSize: localZoom.windowSize,
                maxWindowSize: staticZoomProfile.total,
                hasOverview: true,
                overview: staticZoomProfile.overview,
                unitWord: staticZoomProfile.unitWord,
                summary,
                immediate: true,
                onChange: (nextOff: number, nextWin: number) => {
                  setLocalZoom({ offset: nextOff, windowSize: nextWin });
                  if (mountedRef.current) {
                    mountedRef.current.setZoomRange(
                      nextOff,
                      nextWin,
                      staticZoomProfile.total,
                      staticZoomProfile.axisType,
                    );
                  }
                },
              })
            : null,
        bodyContent,
        notice
          ? React.createElement(
              "div",
              { className: "dari-table-footer" },
              React.createElement(
                "span",
                { className: "dari-table-notice", "data-error": noticeError ? "true" : "false" },
                notice,
              ),
            )
          : null,
      );
    }

    function DariTableWidget(props: any): any {
      const seg = props.segment;
      const manifest = props.manifest;
      const source = props.source || {};
      const [offset, setOffset] = React.useState(seg.offset);
      const [windowSize, setWindowSize] = React.useState(seg.windowSize);
      const [total, setTotal] = React.useState(seg.total);
      const [summary, setSummary] = React.useState(seg.summary);
      const [bodyHtml, setBodyHtml] = React.useState(seg.bodyHtml);
      const [loading, setLoading] = React.useState(false);
      const [notice, setNotice] = React.useState("");
      const [noticeError, setNoticeError] = React.useState(false);
      const reqCounter = React.useRef ? React.useRef(0) : { current: 0 };

      const canHydrate =
        seg.interactive === "viewport" &&
        Boolean(manifest && manifest.deliveryId && manifest.sessionId) &&
        Boolean(source.attachmentRef && source.wsPath);

      const localRows: string[] = Array.isArray(seg.bodyRowsHtml) ? seg.bodyRowsHtml : [];
      const canLocalPaginate = !canHydrate && localRows.length > 10;
      const [localOffset, setLocalOffset] = React.useState(0);
      const [localPageSize, setLocalPageSize] = React.useState(10);

      const requestSlice = (nextOffset: number, nextWindowSize: number) => {
        if (!canHydrate) return;
        const clampedOffset = Math.max(0, nextOffset);
        const clampedSize = Math.max(1, Math.min(seg.maxWindowSize, nextWindowSize));
        const mySeq = ++reqCounter.current;
        setLoading(true);
        setNotice("");
        setNoticeError(false);
        getWsClient(source.wsPath)
          .request({
            type: "viewport.update",
            attachmentRef: source.attachmentRef,
            deliveryId: manifest.deliveryId,
            sessionId: manifest.sessionId,
            widgetId: seg.widgetId,
            offset: clampedOffset,
            cursor: null,
            windowSize: clampedSize,
          })
          .then((res: any) => {
            if (mySeq !== reqCounter.current) return;
            setOffset(res.offset);
            setWindowSize(res.windowSize);
            setTotal(res.total);
            setSummary(res.summary);
            setBodyHtml(res.tableHtml);
            setLoading(false);
            setNotice("");
            setNoticeError(false);
          })
          .catch((err: any) => {
            if (mySeq !== reqCounter.current) return;
            setLoading(false);
            setNotice(err && err.message ? err.message : "刷新失败，已保留当前展示");
            setNoticeError(true);
          });
      };

      const onBodyClick = (evt: any) => {
        copyCellText(evt, () => {
          setNotice("已复制单元格内容");
          setNoticeError(false);
        });
      };

      const activeOffset = canLocalPaginate ? localOffset : offset;
      const activeSize = canLocalPaginate ? localPageSize : windowSize;
      const activeTotal = canLocalPaginate ? localRows.length : total;
      const totalPages = Math.max(1, Math.ceil(activeTotal / Math.max(1, activeSize)));
      const currentPage = Math.min(totalPages, Math.floor(activeOffset / Math.max(1, activeSize)) + 1);
      const canPrev = activeOffset > 0 && !loading;
      const canNext = activeOffset + activeSize < activeTotal && !loading;
      const showPagination = canHydrate || canLocalPaginate;
      const sizes = canLocalPaginate
        ? Array.from(new Set([...[10, 20, 50].filter((n) => n < activeTotal), activeTotal])).sort((a, b) => a - b)
        : windowOptionsFor(seg.maxWindowSize, windowSize);
      const renderedBodyHtml = canLocalPaginate
        ? `<table>${seg.theadHtml || ""}<tbody>${localRows.slice(localOffset, localOffset + localPageSize).join("")}</tbody></table>`
        : bodyHtml;

      const handlePrev = () => {
        if (canLocalPaginate) setLocalOffset(Math.max(0, localOffset - localPageSize));
        else requestSlice(Math.max(0, offset - windowSize), windowSize);
      };
      const handleNext = () => {
        if (canLocalPaginate) setLocalOffset(localOffset + localPageSize);
        else requestSlice(offset + windowSize, windowSize);
      };
      const handleSizeChange = (nextSize: number) => {
        if (canLocalPaginate) {
          setLocalOffset(0);
          setLocalPageSize(nextSize);
        } else {
          requestSlice(0, nextSize);
        }
      };

      return React.createElement(
        "section",
        {
          className: "dari-table-widget",
          "data-dari-widget": "table",
          "data-widget-id": seg.widgetId,
          "data-interactive": seg.interactive,
        },
        React.createElement(
          "div",
          { className: "dari-table-header" },
          React.createElement(
            "div",
            { className: "dari-table-header-left" },
            seg.caption ? React.createElement("span", { className: "dari-table-caption" }, seg.caption) : null,
            summary ? React.createElement("span", { className: "dari-table-summary" }, summary) : null,
            seg.tieNote ? React.createElement("span", { className: "dari-tie-badge" }, seg.tieNote) : null,
            canHydrate
              ? React.createElement("span", {
                  className: "dari-loading-spinner",
                  "data-loading": loading ? "true" : "false",
                  "aria-label": loading ? "加载中" : undefined,
                })
              : null,
          ),
          showPagination
            ? React.createElement(
                "div",
                { className: "dari-table-controls" },
                React.createElement(
                  "button",
                  {
                    type: "button",
                    disabled: !canPrev,
                    onClick: handlePrev,
                  },
                  "上一页",
                ),
                React.createElement("span", null, `第 ${currentPage} / ${totalPages} 页`),
                React.createElement(
                  "button",
                  {
                    type: "button",
                    disabled: !canNext,
                    onClick: handleNext,
                  },
                  "下一页",
                ),
                React.createElement(
                  "label",
                  { style: { display: "inline-flex", alignItems: "center", gap: "4px", marginLeft: "6px" } },
                  "每页",
                  React.createElement(
                    "select",
                    {
                      value: String(activeSize),
                      disabled: loading,
                      onChange: (e: any) => handleSizeChange(Number(e.target.value)),
                    },
                    ...sizes.map((size) =>
                      React.createElement(
                        "option",
                        { key: String(size), value: String(size) },
                        canLocalPaginate && size === activeTotal ? "全部" : String(size),
                      ),
                    ),
                  ),
                ),
              )
            : null,
        ),
        React.createElement("div", {
          className: "dari-table-body",
          onClick: onBodyClick,
          dangerouslySetInnerHTML: { __html: renderedBodyHtml },
        }),
        notice
          ? React.createElement(
              "div",
              { className: "dari-table-footer" },
              React.createElement(
                "span",
                { className: "dari-table-notice", "data-error": noticeError ? "true" : "false" },
                notice,
              ),
            )
          : null,
      );
    }

    function MarkdownMessageView(props: any): any {
      const data = props && props.node && props.node.data ? props.node.data : {};
      const inline = typeof data.text === "string" ? data.text : "";
      const source = data.source && typeof data.source === "object" ? data.source : {};
      const isHtml = source.format === "html";
      const [loaded, setLoaded] = React.useState(null);
      const [problem, setProblem] = React.useState("");

      React.useEffect(() => {
        if (isHtml) ensureStyles();
        if (!source.href) return;
        const controller = new AbortController();
        setLoaded(null);
        setProblem("");
        let url: URL;
        try {
          const reference = new URL(source.href, window.location.href);
          // file: names a host file; the browser reads it through DSH's authenticated endpoint.
          if (reference.protocol === "file:") {
            if (reference.hostname && reference.hostname !== "localhost") throw Error("Remote file host");
            url = new URL("api/file", window.location.href);
            url.searchParams.set("path", decodeURIComponent(reference.pathname));
          } else url = reference;
        } catch {
          setProblem("无法加载交付：附件地址无效");
          return;
        }
        if (url.origin !== window.location.origin) {
          setProblem("无法加载交付：附件必须同源");
          return;
        }
        fetch(url.href, { credentials: "same-origin", signal: controller.signal })
          .then((response) => {
            if (!response.ok) throw Error("HTTP " + response.status);
            return response.text();
          })
          .then(setLoaded)
          .catch((error) => {
            if (!controller.signal.aborted) setProblem("交付加载失败：" + error.message);
          });
        return () => controller.abort();
      }, [source.href, isHtml]);

      const label = labelOf(source);
      const labelled = label !== "" && label !== SOURCE_KIND;
      let body: any;
      if (isHtml) {
        if (problem) {
          body = React.createElement("div", { className: "dari-table-notice", "data-error": "true" }, problem);
        } else {
          const rawHtml = Boolean(source.href) ? loaded : inline;
          if (rawHtml === null) {
            body = React.createElement("div", { className: "dari-table-notice" }, "正在加载交付…");
          } else {
            const parsed = parseDeliverableHtml(rawHtml);
            body = React.createElement(
              "div",
              { className: "dari-html-answer" },
              ...parsed.segments.map((seg: any, idx: number) => {
                if (seg.kind === "table") {
                  return React.createElement(DariTableWidget, {
                    key: seg.widgetId || `table-${idx}`,
                    segment: seg,
                    manifest: parsed.manifest,
                    source,
                  });
                }
                if (seg.kind === "chart") {
                  return React.createElement(DariChartWidget, {
                    key: seg.widgetId || `chart-${idx}`,
                    segment: seg,
                    manifest: parsed.manifest,
                    source,
                  });
                }
                if (seg.kind === "text") {
                  return React.createElement("span", { key: `t-${idx}` }, seg.text);
                }
                return React.createElement("div", {
                  key: `h-${idx}`,
                  dangerouslySetInnerHTML: { __html: seg.html },
                });
              }),
            );
          }
        }
      } else {
        const text = Boolean(source.href) ? problem || loaded || "正在加载交付…" : inline;
        body = React.createElement(MarkdownText, { text });
      }

      return React.createElement(
        "div",
        { style: { maxWidth: "100%", marginBottom: "14px" } },
        React.createElement(
          "div",
          {
            style: {
              padding: "10px 14px 12px",
              margin: "2px 0 0",
              borderRadius: "10px",
              background: "var(--dsw-alias-markdown-code-block, #f2f5f9)",
            },
          },
          labelled
            ? React.createElement(
                "div",
                {
                  style: {
                    marginBottom: "6px",
                    color: "var(--dsw-alias-label-tertiary, #8494a5)",
                    fontSize: "12px",
                    letterSpacing: "0.2px",
                  },
                },
                label,
              )
            : null,
          body,
        ),
      );
    }

    const definition = {
      kind: NODE_KIND,
      target: "chat",
      match: (event: any): any => {
        if (!event || event.type !== "user/message") return null;
        const data = event.data;
        if (!data || data.role !== "user") return null;
        if (!data.source || data.source.kind !== SOURCE_KIND) return null;
        return { id: String(data.id), role: "start", exclusive: true };
      },
      start: (_context: any, match: { event: any }): any => ({
        seq: match.event.seq,
        text: textOf(match.event),
        source: sourceOf(match.event),
      }),
      publication: () => "immediate",
      buildViewNode: (context: any): any => {
        const state = context.state;
        if (!state || typeof state.text !== "string") return null;
        const event = context.start && context.start.event;
        const source = (event && event.data && event.data.source) || state.source || {};
        return {
          key: context.key,
          kind: NODE_KIND,
          id: context.id,
          target: "chat",
          anchorSeq: state.seq,
          location: context.start && context.start.location,
          visibility: "visible",
          groupTree: "turn",
          data: { seq: state.seq, text: state.text, source },
        };
      },
    };

    function apply(ctx: any): void {
      ctx.uiConversation.events.register({ ...definition, match: { "user/message": definition.match } });
      ctx.slots.inject("conversation.chat.node", () =>
        ctx.slots.register({ name: "conversation.chat.node", key: NODE_KIND }, MarkdownMessageView));
    }

    return { apply, inject: ["uiConversation", "slots"] };
  }
});
