import { MAX_DELIVERABLE_BYTES, safeUrl, validatePayload } from "../../../dari-core/src/presentation-contract.ts";
import { checkStaticVersion, decodePresentation, type PresentationNode } from "./presentation.ts";
import { effectiveChartHeight, extractStaticZoomProfile, mountEcharts, type MountedChart } from "./echarts-hydrate";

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
.dari-grid { display:grid; gap:12px; grid-template-columns:repeat(var(--dari-cols),minmax(0,1fr)); }
.dari-grid-2 { --dari-cols:2; } .dari-grid-3 { --dari-cols:3; } .dari-grid-4 { --dari-cols:4; }
@media(max-width:600px){ .dari-grid { grid-template-columns:minmax(0,1fr); } }
.dari-kpi, .dari-note { padding:12px; margin:8px 0; border-radius:8px; background:var(--dsw-alias-bg-layer-1,#fff); }
.dari-kpi { display:flex; flex-direction:column; } .dari-kpi-value { font-size:1.4em; }
.dari-kpi-note { font-size:12px; color:var(--dsw-alias-label-secondary,#475569); }
.dari-note-title { font-weight:600; }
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

    const tags = new Set(['section','div','h1','h2','h3','p','span','ul','ol','li','blockquote','pre','code','strong','em','br','hr']);
    function renderDelivery(content: string | ReturnType<typeof decodePresentation>, source: any) {
      try {
        if (typeof content === "string") {
          checkStaticVersion(content);
          // Legacy attachments stay in an opaque, scriptless browsing context.
          const policy = `default-src 'none'; img-src ${window.location.origin}/api/file; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`;
          return React.createElement('iframe', { title: '历史静态交付', sandbox: '', referrerPolicy: 'no-referrer',
            style: {width:'100%',height:'60vh',border:0}, srcDoc: `<meta http-equiv="Content-Security-Policy" content="${policy}">${content}` });
        }
        const {deliveryId,sessionId,widgets}=content;
        const scope=`dari-${encodeURIComponent(deliveryId)}-`;
        function render(n:PresentationNode,index:number):any {
          if (typeof n==='string') return n;
          const {kind,props:p={}}=n;
          const children=(n.children??[]).map(render);
          const classes=(p.class??'').split(/\s+/).filter(Boolean).map(c=>scope+c);
          const attrs=(css?:string)=>({
            key:index, id:p.id?scope+p.id:undefined, className:[css,...classes].filter(Boolean).join(' ')||undefined,
            lang:p.lang, title:p.title, 'data-oks-shrink':p['data-oks-shrink'],
          });
          const el=React.createElement;
          if(tags.has(kind))return el(kind,attrs(),...children);
          switch(kind){
            case 'Grid': return el('div',attrs(`dari-grid dari-grid-${p.cols??2}`),...children);
            case 'Kpi': return el('div',attrs('dari-kpi'),el('span',{className:'dari-kpi-label'},p.label),
              el('span',{className:'dari-kpi-value'},...children),p.note?el('span',{className:'dari-kpi-note'},p.note):null);
            case 'Note': return el('aside',attrs('dari-note'),p.title?el('div',{className:'dari-note-title'},p.title):null,...children);
            case 'UseValue': return el('span',{...attrs('dari-value'),'data-dari-ref':p.ref},p.text);
            case 'UseReport':
            case 'a': {
              const href=safeUrl(p.href,kind),label=kind==='UseReport'?[p.text]:children;
              return href?el('a',{...attrs(kind==='UseReport'?'dari-report-link':undefined),href:href.startsWith('#')?'#'+scope+href.slice(1):href,target:'_blank',rel:'noopener noreferrer'},...label)
                :el('span',attrs(),...label);
            }
            case 'Image': {
              const src=safeUrl(p.src,'Image');
              return el('figure',attrs('dari-figure'),src?el('img',{src,alt:p.title??''}):null,p.title?el('figcaption',null,p.title):null);
            }
            case 'Widget': {
              const w=widgets.get(n.widgetId!)!;
              return el(w.component==='table'?DariTableWidget:DariChartWidget,{
                key:JSON.stringify([sessionId,deliveryId,w.instanceId??w.widgetId]),segment:w,attrs:attrs(),manifest:{deliveryId,sessionId},
                source:{wsPath:source.wsPath,attachmentRef:source.attachmentRef},src:safeUrl(p.src,'Image'),
              });
            }
            default: throw Error('Unknown presentation node');
          }
        }
        return React.createElement('div',{className:'dari-html-answer'},...content.tree.map(render));
      } catch {
        return React.createElement('div',{className:'dari-table-notice','data-error':'true'},'交付数据格式无效');
      }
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
        if (!/^https?:$/.test(base.protocol) || base.username || base.password || base.origin !== window.location.origin) {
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
            pending.set(String(reqId), { resolve: (msg: any) => {
              if (msg.type !== "viewport.result" || msg.deliveryId !== payload.deliveryId || msg.instanceId !== payload.instanceId || msg.revision !== payload.revision) {
                reject(new Error("视口响应与当前请求不匹配"));
                return;
              }
              resolve(msg);
            }, reject, timer });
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

    // Each mounted instance owns its revision and last successful snapshot.
    // Validate the entire response before changing any displayed value.
    function useViewport({ segment, manifest, source }: any, onSuccess?: () => void) {
      const [slice, setSlice] = React.useState(segment);
      const [loading, setLoading] = React.useState(false);
      const [notice, setNotice] = React.useState("");
      const [noticeError, setNoticeError] = React.useState(false);
      const revision = React.useRef(segment.revision ?? 0);
      const alive = React.useRef(true);
      React.useEffect(() => {
        alive.current = true;
        return () => { alive.current = false; };
      }, []);
      const canHydrate = segment.interactive === "viewport" && Boolean(source.attachmentRef && source.wsPath);
      const copy = (value: string) => {
        if (!value) return;
        navigator.clipboard?.writeText(value).then(() => {
          setNotice("已复制单元格内容");
          setNoticeError(false);
        }, () => {});
      };
      const requestSlice = async (nextOffset: number, nextWindowSize: number) => {
        if (!alive.current || !canHydrate) return;
        const mode = slice.chartPayload?.overview?.mode;
        const zoom = mode === "envelope" || mode === "multi_mean";
        const limit = zoom ? Math.max(segment.maxWindowSize, slice.total) : segment.maxWindowSize;
        const offset = Math.max(0, nextOffset);
        const windowSize = Math.max(1, Math.min(limit, nextWindowSize));
        if (![offset, windowSize, offset + windowSize].every(Number.isSafeInteger)) return;
        const current = ++revision.current;
        setLoading(true);
        setNotice("");
        setNoticeError(false);
        try {
          const result = await getWsClient(source.wsPath).request({
            type: "viewport.update", attachmentRef: source.attachmentRef,
            deliveryId: manifest.deliveryId, sessionId: manifest.sessionId,
            instanceId: segment.instanceId, revision: current, offset, windowSize,
          });
          if (!alive.current || current !== revision.current) return;
          validatePayload(result, segment);
          setSlice(result);
          onSuccess?.();
        } catch (error) {
          if (!alive.current || current !== revision.current) return;
          setNotice(error instanceof Error ? error.message : "刷新失败，已保留当前展示");
          setNoticeError(true);
        } finally {
          if (alive.current && current === revision.current) setLoading(false);
        }
      };
      return { slice, canHydrate, requestSlice, loading, notice, noticeError, copy };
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
      const [viewMode, setViewMode] = React.useState("chart");
      const [chartFailed, setChartFailed] = React.useState(false);
      const { slice, canHydrate, requestSlice, loading, notice, noticeError, copy } = useViewport(props, () => setChartFailed(false));
      const { offset, windowSize, total, summary, chartPayload } = slice;
      const containerRef = React.useRef ? React.useRef(null as HTMLElement | null) : { current: null as HTMLElement | null };
      const mountedRef = React.useRef ? React.useRef(null as MountedChart | null) : { current: null as MountedChart | null };
      const lockedHeightRef = React.useRef ? React.useRef(0) : { current: 0 };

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
                      { key: `d-${ri}-${ci}`, title: cellVal, "data-align": align, onClick: () => copy(cellVal) },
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
        }, props.src && chartPayload === seg.chartPayload ? React.createElement("img", { src: props.src, alt: seg.caption }) : "图表渲染失败，请切换到数据视图");
      }

      return React.createElement(
        "section",
        {
          ...props.attrs, className: ["dari-chart-widget",props.attrs?.className].filter(Boolean).join(" "),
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
      const { slice, canHydrate, requestSlice, loading, notice, noticeError, copy } = useViewport(props);
      const { offset, windowSize, total, summary, tablePayload: payload } = slice;
      const localRows: string[][] = payload.rows;
      const canLocalPaginate = !canHydrate && localRows.length > 10;
      const [localOffset, setLocalOffset] = React.useState(0);
      const [localPageSize, setLocalPageSize] = React.useState(10);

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
      const rows = canLocalPaginate ? localRows.slice(localOffset, localOffset + localPageSize) : localRows;
      const columns: {label:string;align?:'right'}[] = payload.columns;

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
          ...props.attrs, className: ["dari-table-widget",props.attrs?.className].filter(Boolean).join(" "),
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
        React.createElement("div", { className: "dari-table-body" },
          React.createElement("table", null,
            React.createElement("thead", null, React.createElement("tr", null,
              ...columns.map((col,i)=>React.createElement("th", {key:i,"data-align":col.align},col.label)))),
            React.createElement("tbody", null, ...rows.map((row,i)=>React.createElement("tr",{key:i},
              ...row.map((cell,j)=>React.createElement("td",{key:j,title:cell,"data-align":columns[j].align,onClick:()=>copy(cell)},cell))))),
          ),
          rows.length ? null : React.createElement("p",{className:"dari-empty"},"无数据"),
        ),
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
      const { href, presentationVersion, deliveryId, sessionId, attachmentRef } = source;
      const { attachmentId, name, bytes } = attachmentRef ?? {};
      const verified = isHtml && presentationVersion === 2;
      const key = JSON.stringify([isHtml, href, presentationVersion, deliveryId, sessionId, attachmentId, name, bytes]);
      const [loaded, setLoaded] = React.useState(null);
      const [problem, setProblem] = React.useState("");

      React.useEffect(() => {
        if (isHtml) ensureStyles();
        setLoaded(null);
        setProblem("");
        if (!href) return;
        const controller = new AbortController();
        let url: URL;
        try {
          if (verified) {
            if (![deliveryId,sessionId,attachmentId,name].every(v => typeof v === "string" && v.length > 0) ||
                attachmentId.length > 256 || name.length > 256 || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > MAX_DELIVERABLE_BYTES) throw Error("Missing delivery identity");
            url = new URL("/api/dari/presentation", window.location.href);
            url.searchParams.set("id", attachmentId);
            url.searchParams.set("name", name);
            url.searchParams.set("bytes", String(bytes));
            url.searchParams.set("deliveryId", deliveryId);
            url.searchParams.set("sessionId", sessionId);
          } else {
            if (isHtml && presentationVersion !== undefined && presentationVersion !== 1) throw Error("Unknown version");
            const reference = new URL(href, window.location.href);
            if (reference.protocol === "file:") {
              if (reference.hostname && reference.hostname !== "localhost") throw Error("Remote file host");
              url = new URL("api/file", window.location.href);
              url.searchParams.set("path", decodeURIComponent(reference.pathname));
            } else url = reference;
          }
        } catch {
          setProblem("无法加载交付：附件地址或交付标识无效");
          return;
        }
        if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.origin !== window.location.origin) {
          setProblem("无法加载交付：附件必须同源");
          return;
        }
        fetch(url.href, { method: "GET", credentials: "same-origin", mode: "same-origin", redirect: "error", cache: "no-store", signal: controller.signal })
          .then(async (response) => {
            if (!response.ok) throw Error("HTTP " + response.status);
            const content = verified ? decodePresentation(await response.json(), {deliveryId,sessionId}) : await response.text();
            if (!controller.signal.aborted) setLoaded({key,content});
          })
          .catch((error) => {
            if (!controller.signal.aborted) setProblem("交付加载失败：" + error.message);
          });
        return () => controller.abort();
      }, [key]);

      const label = labelOf(source);
      const labelled = label !== "" && label !== SOURCE_KIND;
      const content = href ? (loaded?.key === key ? loaded.content : null) : inline;
      let body: any;
      if (isHtml) {
        const unknown = presentationVersion !== undefined && presentationVersion !== 1 && presentationVersion !== 2;
        if (problem || unknown) {
          body = React.createElement("div", { className: "dari-table-notice", "data-error": "true" }, problem || "不支持的交付版本");
        } else if (content === null) {
          body = React.createElement("div", { className: "dari-table-notice" }, "正在加载交付…");
        } else {
          body = renderDelivery(content, source);
        }
      } else {
        body = React.createElement(MarkdownText, { text: problem || content || "正在加载交付…" });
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
