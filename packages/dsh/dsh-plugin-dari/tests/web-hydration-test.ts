import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  buildDeliverableHtml,
  parseDeliverableHtml,
  loadOrCreateDeliveryKey,
  acceptWebSocketUpgrade,
  createViewportHandler,
  createReportHandler,
  installWebHydration,
  DARI_REPORT_PATH,
} from '@local/dari-model';

const dir = mkdtempSync(join(tmpdir(), 'dari-hydration-'));
try {
  // 1. Key persistence
  const keyFile = join(dir, '.dari-delivery.key');
  const k1 = loadOrCreateDeliveryKey(keyFile);
  const k2 = loadOrCreateDeliveryKey(keyFile);
  assert.equal(k1.length, 32);
  assert.ok(k1.equals(k2));

  // 2. Deliverable HTML round-trip + HMAC verification + tampering rejection
  const sampleSrc = 'data rows = table([{ id: "a", n: 1 }]);\nanswer tree! { Answer [Table(data = rows)] };';
  const html = buildDeliverableHtml({
    answerHtml: '<h1>标题</h1><section data-dari-widget="table" data-widget-id="table-1"></section>',
    source: sampleSrc,
    deliveryId: 'del-1',
    sessionId: 'sess-1',
    workspaceRoot: dir,
    context: { epochMillis: 1700000000000, now: '2023-11-14T22:13:20.000Z', timeZone: 'Asia/Shanghai' },
    clientTimeZoneStatus: 'resolved',
    contextContractId: 'dari-context/v2',
    widgets: [{
      widgetId: 'table-1',
      component: 'table',
      binding: 'rows',
      interactive: 'viewport',
      offset: 0,
      windowSize: 20,
      maxWindowSize: 100,
      total: 45,
      fetched: 20,
      summary: '共 45 条，展示前 20 条',
    }],
    secretKey: k1,
  });
  assert.ok(html.includes('<h1>标题</h1>'));
  const parsed = parseDeliverableHtml(html, k1);
  assert.equal(parsed.manifest.deliveryId, 'del-1');
  assert.equal(parsed.manifest.sessionId, 'sess-1');
  assert.equal(parsed.manifest.context.timeZone, 'Asia/Shanghai');
  assert.equal(parsed.source, sampleSrc);

  // Tampered manifest / wrong key / tampered source all rejected
  assert.throws(() => parseDeliverableHtml(html, randomBytes(32)), /signature verification failed/);
  assert.throws(() => parseDeliverableHtml(html.replace('"sess-1"', '"sess-evil"'), k1), /signature verification failed/);
  assert.throws(() => parseDeliverableHtml(html.replace('table([{', 'table([{/*x*/'), k1), /source hash mismatch/);
  assert.throws(() => parseDeliverableHtml('<p>plain</p>', k1), /missing data-dari-delivery/);

  // 3. Real RFC 6455 HTTP upgrade + WebSocket validation & error handling
  const attachments = new Map<string, Buffer>();
  attachments.set('att-1', Buffer.from(html, 'utf8'));
  const handler = createViewportHandler({
    secretKey: k1,
    attachments: () => ({
      async saveFile() { throw Error('read-only'); },
      fileHostPath: () => undefined,
      async *readFileStream(ref) {
        const data = attachments.get(ref.attachmentId);
        if (!data) throw Error('Attachment not found');
        yield data;
      },
    }),
  });

  const server = http.createServer();
  server.on('upgrade', (req, socket, head) => {
    if (req.url === '/api/dari/ws') {
      acceptWebSocketUpgrade(req, socket, head, { onMessage: handler.onMessage });
    } else {
      socket.destroy();
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/api/dari/ws`);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  const sendAndRecv = (payload: unknown) => new Promise<any>((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('WS timeout')), 5000);
    ws.addEventListener('message', evt => {
      clearTimeout(timer);
      resolve(JSON.parse(String(evt.data)));
    }, { once: true });
    ws.send(JSON.stringify(payload));
  });

  // Invalid sessionId rejected cleanly without dropping socket
  const badSess = await sendAndRecv({
    type: 'viewport.update',
    reqId: 1,
    attachmentRef: { attachmentId: 'att-1', name: 'del-1-answer.html', bytes: Buffer.byteLength(html) },
    deliveryId: 'del-1',
    sessionId: 'wrong-session',
    widgetId: 'table-1',
    offset: 0,
    windowSize: 20,
  });
  assert.equal(badSess.type, 'viewport.error');
  assert.equal(badSess.reqId, 1);
  assert.match(badSess.error, /sessionId mismatch/);

  // Oversized windowSize rejected cleanly
  const badSize = await sendAndRecv({
    type: 'viewport.update',
    reqId: 2,
    attachmentRef: { attachmentId: 'att-1', name: 'del-1-answer.html', bytes: Buffer.byteLength(html) },
    deliveryId: 'del-1',
    sessionId: 'sess-1',
    widgetId: 'table-1',
    offset: 0,
    windowSize: 200,
  });
  assert.equal(badSize.type, 'viewport.error');
  assert.equal(badSize.reqId, 2);
  assert.match(badSize.error, /exceeds maxWindowSize/);

  ws.close();
  handler.dispose();
  await new Promise<void>(resolve => server.close(() => resolve()));

  // 3b. Authenticated /api/dari/report route serves inline-styled HTML with safe CSP
  {
    const reportHtml = '<!doctype html><html lang="zh-CN"><head><style>body{color:#0f172a}</style></head><body>ok</body></html>';
    const reportBuf = Buffer.from(reportHtml, 'utf8');
    const store = new Map<string, Buffer>([['rep-1', reportBuf]]);
    let registeredRoute: any;
    let disposedRoute = false;
    const handle = installWebHydration({
      ctx: {
        webServer: {
          registerUpgrade: () => () => {},
          register(route: any) {
            registeredRoute = route;
            return () => { disposedRoute = true; };
          },
        },
        attachments: {
          async saveFile() { throw Error('read-only'); },
          fileHostPath: () => undefined,
          async *readFileStream(ref: { attachmentId: string }) {
            const data = store.get(ref.attachmentId);
            if (!data) throw Error('Attachment not found');
            yield data;
          },
        },
        get() { return undefined; },
        effect() {},
      } as any,
      secretKey: k1,
    });
    assert.equal(registeredRoute?.kind, 'exact');
    assert.equal(registeredRoute?.path, DARI_REPORT_PATH);
    assert.equal(registeredRoute?.auth, 'required');

    const okUrl = `http://127.0.0.1${DARI_REPORT_PATH}?id=rep-1&name=device_report.html&bytes=${reportBuf.length}`;
    const okRes = await registeredRoute.resource(new Request(okUrl));
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.get('Content-Security-Policy'), "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:");
    assert.equal(okRes.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.match(okRes.headers.get('Content-Type') ?? '', /^text\/html; charset=utf-8/i);
    assert.equal(await okRes.text(), reportHtml);

    const headRes = await registeredRoute.resource(new Request(okUrl, { method: 'HEAD' }));
    assert.equal(headRes.status, 200);
    assert.equal(await headRes.text(), '');

    const badExt = await registeredRoute.resource(new Request(`http://127.0.0.1${DARI_REPORT_PATH}?id=rep-1&name=report.svg&bytes=${reportBuf.length}`));
    assert.equal(badExt.status, 400);

    const badRef = await registeredRoute.resource(new Request(`http://127.0.0.1${DARI_REPORT_PATH}?id=rep-1&name=../evil.html&bytes=${reportBuf.length}`));
    assert.equal(badRef.status, 400);

    const missing = await registeredRoute.resource(new Request(`http://127.0.0.1${DARI_REPORT_PATH}?id=missing&name=report.html&bytes=10`));
    assert.equal(missing.status, 404);

    // Direct createReportHandler non-HTML check
    store.set('not-html', Buffer.from('<script>alert(1)</script>', 'utf8'));
    const direct = createReportHandler(() => ({
      async saveFile() { throw Error('read-only'); },
      fileHostPath: () => undefined,
      async *readFileStream(ref) {
        const data = store.get(ref.attachmentId);
        if (!data) throw Error('Attachment not found');
        yield data;
      },
    }));
    const notHtmlRes = await direct(new Request(`http://127.0.0.1${DARI_REPORT_PATH}?id=not-html&name=x.html&bytes=${Buffer.byteLength('<script>alert(1)</script>')}`));
    assert.equal(notHtmlRes.status, 400);

    handle.dispose();
    assert.equal(disposedRoute, true);
  }

  // 4. Full real IC Wasm + SQLite + built dsh-plugin-dari worker E2E cold recovery
  const bundlePath = fileURLToPath(new URL('../../../../dist/dsh-plugin-dari/lib/index.mjs', import.meta.url));
  const wasmPath = process.argv[2] ?? fileURLToPath(new URL('../../../../../lab-ontology/dist/ontology_ic.wasm', import.meta.url));
  if (existsSync(bundlePath) && existsSync(wasmPath)) {
    const dbPath = join(dir, 'ic.sqlite');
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
    `);
    const ins = db.prepare('INSERT INTO T_CURRENT_ALARM VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    for (let i = 1; i <= 35; i++) {
      ins.run(i, `Alarm-${String(i).padStart(2, '0')}`, 1, `d-${i}`, 1000 + i, 't1', 'p1', `d-${i}`);
    }
    db.close();

    writeFileSync(join(dir, 'dari.json'), JSON.stringify({ domain: 'ic', model: wasmPath, dataFile: dbPath }));
    const e2eSrc = `
      data alarms = query! {
        from(ic::CURRENT_ALARM as a)
        |> project({ csn: a.alarm_sequence_number, name: a.alarm_name })
        |> order_by(asc($.csn))
        |> fit_to_view()
      };
      answer tree! {
        Answer [
          h1 ["告警清单"],
          Table(data = alarms, spec = { title: "当前告警", labels: { csn: "序号", name: "告警名" } }),
          BarChart(data = alarms, spec = { title: "告警序号分布", category: $.name, value: $.csn, value_label: "序号" })
        ]
      };
    `;
    const e2eHtml = buildDeliverableHtml({
      answerHtml: '<h1>告警清单</h1><section data-dari-widget="table" data-widget-id="table-1"></section><section data-dari-widget="chart" data-widget-id="chart-1"></section>',
      source: e2eSrc,
      deliveryId: 'del-e2e',
      sessionId: 'sess-e2e',
      workspaceRoot: dir,
      context: { epochMillis: 1700000000000, now: '2023-11-14T22:13:20.000Z', timeZone: 'Asia/Shanghai' },
      clientTimeZoneStatus: 'resolved',
      contextContractId: 'dari-context/v2',
      widgets: [
        {
          widgetId: 'table-1',
          component: 'table',
          binding: 'alarms',
          interactive: 'viewport',
          title: '当前告警',
          offset: 0,
          windowSize: 10,
          maxWindowSize: 100,
          total: 35,
          fetched: 10,
          summary: '共 35 条，展示前 10 条',
        },
        {
          widgetId: 'chart-1',
          component: 'chart',
          binding: 'alarms',
          interactive: 'viewport',
          title: '告警序号分布',
          offset: 0,
          windowSize: 100,
          maxWindowSize: 100,
          total: 35,
          fetched: 35,
          summary: '共 35 条',
        },
      ],
      secretKey: k1,
    });
    const mod = await import(pathToFileURL(bundlePath).href);
    // Regression: strict Cordis proxy throws on un-injected property reads (e.g. !ctx.tools)
    const injectedCalls: string[][] = [];
    const makeStrictCtx = (allowed: Set<string>, impl: Record<string, unknown>) => new Proxy({} as any, {
      get(_target, prop) {
        if (typeof prop === 'string' && ['tools', 'systemPrompt', 'webServer', 'attachments'].includes(prop) && !allowed.has(prop)) {
          throw Error(`cannot get property "${prop}" without inject`);
        }
        return (impl as any)[prop];
      },
    });
    const baseDisposers: Array<() => void> = [];
    const strictAgentBase = makeStrictCtx(new Set(), {
      logger: { info() {} },
      inject(names: string[], fn: (c: any) => void) {
        injectedCalls.push(names);
        fn(makeStrictCtx(new Set(names), {
          logger: { info() {} },
          get() { return undefined; },
          on() { return () => {}; },
          effect(cb: () => unknown) { const d = cb(); if (typeof d === 'function') baseDisposers.push(d as () => void); },
          systemPrompt: { suppressRuntimeContext() {}, section() {}, getSectionOrder() { return 0; } },
          tools: { register() { return () => {}; }, restrict() {} },
        }));
      },
    });
    mod.apply(strictAgentBase, {});
    const strictHydrationBase = makeStrictCtx(new Set(), {
      logger: { info() {} },
      inject(names: string[], fn: (c: any) => void) {
        injectedCalls.push(names);
        fn(makeStrictCtx(new Set(names), {
          logger: { info() {} },
          get() { return undefined; },
          effect(cb: () => unknown) { const d = cb(); if (typeof d === 'function') baseDisposers.push(d as () => void); },
          webServer: { registerUpgrade() { return () => {}; } },
          attachments: { async saveFile() { throw Error('ro'); }, fileHostPath() { return undefined; } },
        }));
      },
    });
    mod.apply(strictHydrationBase, { webHydration: true });
    assert.deepEqual(injectedCalls, [['tools', 'systemPrompt'], ['webServer', 'attachments']]);
    for (const d of baseDisposers) d();

    const e2eStore = new Map<string, Buffer>([['att-e2e', Buffer.from(e2eHtml, 'utf8')]]);
    const e2eHandler = mod.createViewportHandler({
      secretKey: k1,
      attachments: () => ({
        async saveFile() { throw Error('read-only'); },
        fileHostPath: () => undefined,
        async *readFileStream(ref: any) { yield e2eStore.get(ref.attachmentId)!; },
      }),
    });
    const e2eServer = http.createServer();
    e2eServer.on('upgrade', (req, socket, head) => {
      mod.acceptWebSocketUpgrade(req, socket, head, { onMessage: e2eHandler.onMessage });
    });
    await new Promise<void>(resolve => e2eServer.listen(0, '127.0.0.1', () => resolve()));
    const e2eAddr = e2eServer.address() as { port: number };
    const e2eWs = new WebSocket(`ws://127.0.0.1:${e2eAddr.port}/api/dari/ws`);
    await new Promise<void>((resolve, reject) => {
      e2eWs.addEventListener('open', () => resolve(), { once: true });
      e2eWs.addEventListener('error', reject, { once: true });
    });
    const rpc = (payload: unknown) => new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('E2E WS timeout')), 15000);
      e2eWs.addEventListener('message', evt => {
        clearTimeout(timer);
        resolve(JSON.parse(String(evt.data)));
      }, { once: true });
      e2eWs.send(JSON.stringify(payload));
    });
    try {
      const r1 = await rpc({
        type: 'viewport.update',
        reqId: 10,
        attachmentRef: { attachmentId: 'att-e2e', name: 'del-e2e-answer.html', bytes: Buffer.byteLength(e2eHtml) },
        deliveryId: 'del-e2e',
        sessionId: 'sess-e2e',
        widgetId: 'table-1',
        offset: 20,
        windowSize: 10,
      });
      assert.equal(r1.type, 'viewport.result', JSON.stringify(r1));
      assert.equal(r1.offset, 20);
      assert.equal(r1.windowSize, 10);
      assert.equal(r1.total, 35);
      assert.equal(r1.fetched, 10);
      assert.equal(r1.summary, '共 35 条，展示第 21–30 条');
      assert.ok(r1.tableHtml.includes('Alarm-21'));
      assert.ok(r1.tableHtml.includes('Alarm-30'));
      assert.ok(!r1.tableHtml.includes('Alarm-31'));

      // Cold recovery after clearing LRU cache (simulates process restart)
      e2eHandler.clearCache();
      const r2 = await rpc({
        type: 'viewport.update',
        reqId: 11,
        attachmentRef: { attachmentId: 'att-e2e', name: 'del-e2e-answer.html', bytes: Buffer.byteLength(e2eHtml) },
        deliveryId: 'del-e2e',
        sessionId: 'sess-e2e',
        widgetId: 'table-1',
        offset: 30,
        windowSize: 20,
      });
      assert.equal(r2.type, 'viewport.result', JSON.stringify(r2));
      assert.equal(r2.component, 'table');
      assert.equal(r2.fetched, 5);
      assert.equal(r2.summary, '共 35 条，展示第 31–35 条');
      assert.ok(r2.tableHtml.includes('Alarm-35'));

      // Chart viewport pagination + cold recovery
      e2eHandler.clearCache();
      const r3 = await rpc({
        type: 'viewport.update',
        reqId: 12,
        attachmentRef: { attachmentId: 'att-e2e', name: 'del-e2e-answer.html', bytes: Buffer.byteLength(e2eHtml) },
        deliveryId: 'del-e2e',
        sessionId: 'sess-e2e',
        widgetId: 'chart-1',
        offset: 20,
        windowSize: 10,
      });
      assert.equal(r3.type, 'viewport.result', JSON.stringify(r3));
      assert.equal(r3.component, 'chart');
      assert.equal(r3.offset, 20);
      assert.equal(r3.windowSize, 10);
      assert.equal(r3.total, 35);
      assert.equal(r3.fetched, 10);
      assert.equal(r3.summary, '共 35 条，展示第 21–30 条');
      assert.equal(r3.tableHtml, undefined);
      assert.ok(r3.chartPayload);
      assert.equal(r3.chartPayload.dataRows.length, 10);
      assert.equal(r3.chartPayload.dataRows[0][0], 'Alarm-21');
      assert.equal(r3.chartPayload.dataRows[9][0], 'Alarm-30');
    } finally {
      e2eWs.close();
      e2eHandler.dispose();
      await new Promise<void>(resolve => e2eServer.close(() => resolve()));
    }
  }
  console.log('Web hydration: deliverable HMAC, WS upgrade, validation and cold recovery passed');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
