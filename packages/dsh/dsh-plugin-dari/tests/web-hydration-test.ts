import type {FileAttachmentRef,WebResourceRouteLike} from '../../../dari-model/src/host.ts';
import { Worker } from 'node:worker_threads';
import { serveDelivery } from '../../../dari-model/src/delivery-channel.ts';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, createHmac, randomBytes } from 'node:crypto';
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

const presentationPath='/api/dari/presentation';
function mountRoutes(store:Map<string,Buffer>,secretKey:Buffer){
  const routes=new Map<string,WebResourceRouteLike>();
  const handle=installWebHydration({
    ctx:{
      webServer:{
        registerUpgrade:()=>()=>{},
        register(route:WebResourceRouteLike){
          assert.ok(!routes.has(route.path));
          routes.set(route.path,route);
          return ()=>{routes.delete(route.path);};
        },
      },
      attachments:{
        async saveFile(){throw Error('read-only');},
        fileHostPath:()=>undefined,
        async *readFileStream(ref:FileAttachmentRef){
          const data=store.get(ref.attachmentId);
          if(!data)throw Error('Attachment not found');
          yield data;
        },
      },
      get(){return undefined;},effect(){},
    } as any,secretKey,
  });
  const route=routes.get(presentationPath);
  assert.ok(route);
  assert.equal(route.kind,'exact');
  assert.equal(route.auth,'required');
  function get(ref:FileAttachmentRef,deliveryId:string,sessionId:string,init?:RequestInit){
    const query=new URLSearchParams({id:ref.attachmentId,name:ref.name,bytes:String(ref.bytes),deliveryId,sessionId});
    return route!.resource(new Request(`http://127.0.0.1${presentationPath}?${query}`,init));
  }
  return {routes,get,dispose(){handle.dispose();assert.equal(routes.size,0);}};
}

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
    answerHtml:'<h1>静态预览</h1>',
    tree: [{kind:'h1',children:['标题']},{kind:'Widget',widgetId:'table-1'}],
    source: sampleSrc,
    deliveryId: 'del-1',
    sessionId: 'sess-1',
    workspaceRoot: dir,
    context: { epochMillis: 1700000000000, now: '2023-11-14T22:13:20.000Z', timeZone: 'Asia/Shanghai' },
    clientTimeZoneStatus: 'resolved',
    contextContractId: 'dari-context/v2',
    widgets: [{
      widgetId: 'table-1',
      viewId: 'view-table', ...{instanceId:'instance-table', revision:0},
      component: 'table',
      caption:'表 1：样本',
      tablePayload:{columns:[{label:'编号'},{label:'次数',align:'right'}],
        rows:Array.from({length:20},(_,i)=>[i===0?'</script><script>攻击</script>':`row-${i}`,String(i)])},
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
  assert.ok(html.includes('<h1>静态预览</h1>')&&!html.includes('<script>攻击</script>'));
  const parsed = parseDeliverableHtml(html, k1);
  assert.equal(parsed.manifest.version,2);
  assert.deepEqual(parsed.manifest.tree,[{kind:'h1',children:['标题']},{kind:'Widget',widgetId:'table-1'}]);
  assert.equal(parsed.manifest.widgets[0].tablePayload?.rows[0][0],'</script><script>攻击</script>');
  for(const field of ['标题','表 1：样本','编号','row-19','instance-table']){
    assert.ok(html.includes(field));
    assert.throws(()=>parseDeliverableHtml(html.replace(field,'伪造'),k1),/signature verification failed/);
  }
  assert.equal(parsed.manifest.deliveryId, 'del-1');
  assert.equal(parsed.manifest.sessionId, 'sess-1');
  assert.equal(parsed.manifest.context.timeZone, 'Asia/Shanghai');
  assert.equal(parsed.source, sampleSrc);

  assert.throws(()=>parseDeliverableHtml(html.replace('"version":2','"version":1'),k1),/version/);
  // Re-sign independently so invalid structures reach validation after HMAC verification.
  function signed(patch:Record<string,unknown>){
    const manifest={...parsed.manifest,...patch};
    const sig=createHmac('sha256',k1).update(JSON.stringify({manifest,source:sampleSrc})).digest('hex');
    const json=JSON.stringify({...manifest,sig}).replaceAll('<','\\u003c');
    return html.replace(/(<script type="application\/json" data-dari-delivery>)[\s\S]*?(<\/script>)/,(_,start,end)=>start+json+end);
  }
  assert.deepEqual(parseDeliverableHtml(signed({}),k1),parsed);
  const [sample]=parsed.manifest.widgets;
  const ref={kind:'Widget',widgetId:sample.widgetId};
  const image={kind:'Image',props:{src:'/api/file?path=%2Ftest%2Fstatic.svg',title:'静态图'}};
  const empty={...sample,widgetId:'empty',viewId:'empty-view',instanceId:'empty-instance',total:0,fetched:0,
    summary:'共 0 条',tablePayload:{columns:sample.tablePayload!.columns,rows:[]}};
  const order=[ref,image,{kind:'Widget',widgetId:'empty'}];
  const shuffled=parseDeliverableHtml(signed({tree:order,widgets:[empty,sample]}),k1).manifest;
  assert.deepEqual(shuffled.tree,order);
  assert.deepEqual(shuffled.widgets,[empty,sample]);
  const badWidget=(patch:Record<string,unknown>)=>({widgets:[{...sample,...patch}]});
  for(const patch of [
    {tree:[ref,ref]},{tree:[]},{tree:[{kind:'Widget',widgetId:'missing'}]},
    {widgets:[sample,sample]},{tree:order,widgets:[sample,{...empty,instanceId:sample.instanceId}]},
    {tree:[ref,{kind:'script'}]},{tree:[ref,{kind:'div',props:{onclick:'unsafe'}}]},
    {tree:[{...ref,children:['forged']}]},{tree:[ref,{kind:'UseReport',props:{href:'/api/dari/report?id=r&name=r.html&bytes=1'},children:['r']}]},
    ...['javascript:alert(1)','//evil.example','/a/../b'].map(href=>({tree:[ref,{kind:'a',props:{href}}]})),
    {tree:[ref,{kind:'Image',props:{title:'unsafe',src:'/api/file?path=%2Ftest%2F..%2Fother.svg'}}]},
    badWidget({revision:1}),badWidget({tableHtml:'<table></table>'}),badWidget({tablePayload:undefined}),
    badWidget({chartPayload:{}}),badWidget({component:'chart'}),
  ])assert.throws(()=>parseDeliverableHtml(signed(patch),k1),/Invalid delivery/);

  for(const row of [['short'],['raw',42]]){
    const rows=[row,...sample.tablePayload!.rows.slice(1)];
    assert.throws(()=>parseDeliverableHtml(signed(badWidget({tablePayload:{...sample.tablePayload,rows}})),k1),/row width or cell/);
  }
  let deep:unknown=ref;
  for(let i=0;i<129;i++)deep={kind:'div',children:[deep]};
  assert.throws(()=>parseDeliverableHtml(signed({tree:[deep]}),k1),/tree (?:budget exceeded \(depth\)|depth)/);
  assert.throws(()=>parseDeliverableHtml(signed({tree:[ref,...Array(100000).fill('')]}),k1),/tree budget/);

  // Tampered manifest / wrong key / tampered source all rejected
  assert.throws(() => parseDeliverableHtml(html, randomBytes(32)), /signature verification failed/);
  assert.throws(() => parseDeliverableHtml(html.replace('"sess-1"', '"sess-evil"'), k1), /signature verification failed/);
  assert.throws(() => parseDeliverableHtml(html.replace('table([{', 'table([{/*x*/'), k1), /source hash mismatch/);
  assert.throws(() => parseDeliverableHtml(html.replace(/<script type="text\/plain" data-dari-source>[\s\S]*?<\/script>/,''), k1), /signature verification failed/);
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
    instanceId: 'instance-table', revision: 1,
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
    instanceId: 'instance-table', revision: 1,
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
    const handle=mountRoutes(store,k1);
    const registeredRoute=handle.routes.get(DARI_REPORT_PATH);
    assert.ok(registeredRoute);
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

    // GET reads only the signed snapshot. There is no workspace or live execution here.
    const initial={version:2,deliveryId:'del-1',sessionId:'sess-1',tree:parsed.manifest.tree,widgets:parsed.manifest.widgets};
    function save(id:string,body:string){
      const data=Buffer.from(body);
      store.set(id,data);
      return {attachmentId:id,name:'del-1-answer.html',bytes:data.length};
    }
    const original=save('answer',html);
    const preview=await handle.get(original,'del-1','sess-1');
    assert.equal(preview.status,200);
    assert.match(preview.headers.get('content-type')??'',/^application\/json/i);
    assert.equal(preview.headers.get('cache-control'),'private, no-store');
    assert.equal(preview.headers.get('x-content-type-options'),'nosniff');
    assert.equal(preview.headers.get('cross-origin-resource-policy'),'same-origin');
    assert.deepEqual(await preview.json(),initial);
    assert.equal((await handle.get(original,'del-1','sess-1',{method:'POST'})).status,405);
    for(const headers of [new Headers({origin:'https://foreign.example'}),new Headers({'sec-fetch-site':'cross-site'})]){
      assert.equal((await handle.get(original,'del-1','sess-1',{headers})).status,403);
    }
    assert.equal((await handle.get({...original,attachmentId:'missing'},'del-1','sess-1')).status,404);
    for(const patch of [{bytes:original.bytes-1},{name:'other-answer.html'},{name:'../del-1-answer.html'}]){
      assert.equal((await handle.get({...original,...patch},'del-1','sess-1')).status,400);
    }
    const edited=save('outer',html.replace('<h1>静态预览</h1>','<h1>伪造标题</h1>'));
    assert.deepEqual(await (await handle.get(edited,'del-1','sess-1')).json(),initial);
    for(const candidate of [
      save('tree',html.replace('标题','伪造')),save('cell',html.replace('row-19','row-99')),
      save('structure',signed({tree:[ref,ref]})),save('old',signed({version:1})),
      save('static','<h1>旧版静态答案</h1>'),
    ]){
      const rejected=await handle.get(candidate,'del-1','sess-1');
      assert.equal(rejected.status,403,candidate.attachmentId);
      assert.doesNotMatch(await rejected.text(),/data-dari-source|静态答案|row-19|"widgets"/);
    }
    assert.equal((await handle.get(original,'del-1','')).status,400);
    for(const [delivery,session] of [['del-2','sess-1'],['del-1','foreign']]){
      const denied=await handle.get(original,delivery,session);
      assert.equal(denied.status,403);
    }
    handle.dispose();
  }

  // 4. Full real IC Wasm + SQLite + built dsh-plugin-dari worker E2E live delivery reuse
  const bundlePath = process.argv[3] ?? fileURLToPath(new URL('../../../../dist/dsh-plugin-dari/lib/index.mjs', import.meta.url));
  const wasmPath = process.argv[2] ?? fileURLToPath(new URL('../../../../../../dist/dari_ic.wasm', import.meta.url));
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
    function request(worker: Worker, request: unknown): Promise<any> {
      return new Promise((resolve, reject) => {
        worker.once('error', reject);
        worker.once('message', ({result, error}) => {
          worker.off('error', reject);
          if (error) reject(Error(error)); else resolve(result);
        });
        worker.postMessage({request});
      });
    }
    const compiler = new Worker(bundlePath, {execArgv: [], workerData: {dariModelWorker:true, model:wasmPath, dialect:'Sqlite'}});
    const artifact = await request(compiler, {method:'prepare', source:e2eSrc}).finally(() => compiler.terminate());
    const owner = new Worker(bundlePath, {execArgv: [], workerData: {dariExecutionWorker:true, dialect:'Sqlite'}});
    owner.unref();
    const context = { epochMillis: 1700000000000, now: '2023-11-14T22:13:20.000Z', timeZone: 'Asia/Shanghai' };
    const sourceDigest=createHash('sha256').update(e2eSrc).digest('hex');
    const run={method:'resolve', artifact, model:wasmPath, database:dbPath, sourceDigest,
      interactiveAnswer:true, context, clientTimeZoneStatus:'resolved', contextContractId:'dari-context/v2'};
    await assert.rejects(request(owner,{...run,sourceDigest:'0'.repeat(64)}),/source digest mismatch/);
    const started=performance.now();
    const result = await request(owner,run);
    const resolveMs=performance.now()-started;
    const {deliveryId, answerHtml, answerTree:tree, answerWidgets:widgets} = result;
    assert.ok(answerHtml.includes('告警清单'));
    const [table, chart] = widgets;
    assert.deepEqual(tree,[{kind:'h1',children:['告警清单']},{kind:'Widget',widgetId:table.widgetId},{kind:'Widget',widgetId:chart.widgetId,props:{src:'chart_1.svg'}}]);
    assert.deepEqual([table.caption,chart.caption],['表 1：当前告警','图 1：告警序号分布']);
    const alarmPage=(start:number,count:number)=>({
      columns:[{label:'序号 ↑',align:'right'},{label:'告警名'}],
      rows:Array.from({length:count},(_,i)=>[String(start+i),`Alarm-${String(start+i).padStart(2,'0')}`]),
    });
    assert.deepEqual(table.tablePayload,alarmPage(1,10));
    assert.equal(chart.chartPayload.dataRows[0][0],'Alarm-01');
    assert.ok(table.instanceId && chart.instanceId && table.instanceId !== chart.instanceId);
    const stop = await serveDelivery(k1, deliveryId, msg => request(owner, msg));
    const svg='/api/file?path='+encodeURIComponent(join(dir,'chart_1.svg'));
    const publishedTree=[tree[0],tree[1],{...tree[2],props:{src:svg}}];
    const delivery = {
      answerHtml:answerHtml.replaceAll('chart_1.svg',svg), tree:publishedTree, sourceDigest, deliveryId, sessionId:'sess-e2e', workspaceRoot:dir, context,
      clientTimeZoneStatus:'resolved', contextContractId:'dari-context/v2', widgets, secretKey:k1,
    };
    const e2eHtml = buildDeliverableHtml(delivery);
    assert.ok(!e2eHtml.includes('data-dari-source')&&!e2eHtml.includes('data alarms ='));
    const restored=parseDeliverableHtml(e2eHtml,k1);
    function depth(nodes:typeof restored.manifest.tree):number{
      return nodes.reduce((max,node)=>Math.max(max,1+(typeof node==='string'?0:depth(node.children??[]))),0);
    }
    console.log('Initial delivery',{
      bytes:Buffer.byteLength(e2eHtml),depth:depth(restored.manifest.tree),cells:table.tablePayload.rows.flat().length,
      chartBytes:Buffer.byteLength(JSON.stringify(chart.chartPayload)),resolveMs:Math.round(resolveMs),
    });
    assert.equal(restored.manifest.version,2);
    assert.deepEqual(restored.manifest.tree,publishedTree);
    assert.throws(()=>parseDeliverableHtml(e2eHtml.replaceAll(svg,svg+'x'),k1),/signature verification failed/);
    const chartRows=JSON.stringify(chart.chartPayload.dataRows);
    assert.ok(e2eHtml.includes(chartRows));
    assert.throws(()=>parseDeliverableHtml(e2eHtml.replace(chartRows,'[]'),k1),/signature verification failed/);
    assert.deepEqual(restored.manifest.widgets,JSON.parse(JSON.stringify(widgets)));
    assert.equal(restored.source,undefined);
    assert.equal(restored.manifest.sourceHash,sourceDigest);
    assert.throws(()=>buildDeliverableHtml({...delivery,source:e2eSrc+'\n'}),/source hash mismatch/);
    assert.throws(()=>parseDeliverableHtml(e2eHtml.replaceAll(sourceDigest,'0'.repeat(64)),k1),/signature verification failed/);
    assert.throws(()=>parseDeliverableHtml(e2eHtml+`<script data-dari-source>${e2eSrc}</script>`,k1),/signature verification failed/);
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
    const published=new Map<string,Buffer>();
    const storage={
      async saveFile({name,data}:{name:string;data:Buffer}){
        published.set(name,data);
        return {attachmentId:'att-'+name,name,bytes:data.length};
      },
      fileHostPath:({name}:{name:string})=>join(dir,name),
    };
    let submit:((args:unknown,exec:unknown)=>Promise<unknown>)|undefined;
    const strictAgentBase = makeStrictCtx(new Set(), {
      logger: { info() {} },
      inject(names: string[], fn: (c: any) => void) {
        injectedCalls.push(names);
        fn(makeStrictCtx(new Set(names), {
          logger: { info() {} },
          get(name:string) { return name==='attachments'?storage:undefined; },
          on() { return () => {}; },
          effect(cb: () => unknown) { const d = cb(); if (typeof d === 'function') baseDisposers.push(d as () => void); },
          systemPrompt: { suppressRuntimeContext() {}, section() {}, getSectionOrder() { return 0; } },
          tools: { register(tool:{name:string;execute:typeof submit}) {
            if(tool.name==='dari_submit')submit=tool.execute;
            return () => {};
          }, restrict() {} },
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
    // Exercise the real attachment publisher as well as the direct worker channel.
    const previousHome=process.env.DSH_HOME;
    try{
      process.env.DSH_HOME=dir;
      writeFileSync(join(dir,'publish.dari'),`
        data items=table([{name:"A",n:1},{name:"B",n:2}]);
        report detail=tree! {Report(title="详情") [Table(data=items)]};
        answer tree! {Answer [section [
          p ["detail.html",UseReport(ref=detail)],
          BarChart(data=items,spec={category:$.name,value:$.n,title:"数量"})
        ]]};`);
      assert.ok(submit);
      type PushSource={presentationVersion:number;deliveryId:string;sessionId:string;attachmentRef:FileAttachmentRef};
      const pushed:PushSource[]=[];
      await submit({src_path:'publish.dari'},{agent:{session:{id:'publish',header:{cwd:dir}},
        inject(message:{source:PushSource}){pushed.push(message.source);}}});
      const name=[...published.keys()].find(key=>key.endsWith('-answer.html'));
      assert.ok(name);
      const attachment=published.get(name)!.toString();
      const {manifest}=parseDeliverableHtml(attachment,k1);
      assert.equal(pushed.length,1);
      const {presentationVersion,deliveryId,sessionId,attachmentRef}=pushed[0];
      assert.deepEqual([presentationVersion,deliveryId,sessionId],[2,manifest.deliveryId,'publish']);
      assert.deepEqual(attachmentRef,{attachmentId:'att-'+name,name,bytes:Buffer.byteLength(attachment)});
      const web=mountRoutes(new Map([[attachmentRef.attachmentId,published.get(name)!]]),k1);
      try{
        const response=await web.get(attachmentRef,deliveryId,sessionId);
        assert.equal(response.status,200);
        assert.deepEqual(await response.json(),{version:2,deliveryId,sessionId,tree:manifest.tree,widgets:manifest.widgets});
      }finally{web.dispose();}
      const href=DARI_REPORT_PATH+'?id=att-detail.html&name=detail.html&bytes='+published.get('detail.html')!.length;
      assert.ok(published.has('chart_1.svg'));
      assert.deepEqual(manifest.tree,[{kind:'section',children:[
        {kind:'p',children:['detail.html',{kind:'UseReport',props:{href,text:'详情'}}]},
        {kind:'Widget',widgetId:'chart-1',props:{src:svg}},
      ]}]);
      assert.ok(attachment.includes(`href="${href.replaceAll('&','&amp;')}"`));
      assert.ok(attachment.includes(`src="${svg}"`));
      assert.equal(manifest.widgets.length,1);
      assert.equal(manifest.widgets[0].interactive,'bounded');
      assert.equal(manifest.widgets[0].instanceId,undefined);
    }finally{
      if(previousHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=previousHome;
      for(const dispose of baseDisposers)dispose();
    }

    const e2eStore = new Map<string, Buffer>([['att-e2e', Buffer.from(e2eHtml, 'utf8')]]);
    const e2eHandler = createViewportHandler({
      secretKey: k1,
      attachments: () => ({
        async saveFile() { throw Error('read-only'); },
        fileHostPath: () => undefined,
        async *readFileStream(ref: any) { yield e2eStore.get(ref.attachmentId)!; },
      }),
    });
    const e2eServer = http.createServer();
    e2eServer.on('upgrade', (req, socket, head) => {
      acceptWebSocketUpgrade(req, socket, head, { onMessage: e2eHandler.onMessage });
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
      const initial = {
        type: 'viewport.update',
        reqId: 10,
        attachmentRef: { attachmentId: 'att-e2e', name: deliveryId+'-answer.html', bytes: Buffer.byteLength(e2eHtml) },
        deliveryId,
        sessionId: 'sess-e2e',
        instanceId:table.instanceId, revision:1,
        offset: 20,
        windowSize: 10,
      };
      for(const patch of [{tree:[]},{tablePayload:alarmPage(1,10)},{tableHtml:'<table></table>'},{artifact}]){
        const forged=await rpc({...initial,...patch});
        assert.equal(forged.type,'viewport.error');
        assert.match(forged.error,/Unexpected viewport parameter/);
      }
      const foreign=await rpc({...initial,instanceId:'forged'});
      assert.equal(foreign.type,'viewport.error');
      assert.match(foreign.error,/foreign/);
      const tampered=e2eHtml.replaceAll('Alarm-01','Alarm-99');
      e2eStore.set('tampered',Buffer.from(tampered));
      const fake=await rpc({...initial,attachmentRef:{...initial.attachmentRef,attachmentId:'tampered'}});
      assert.equal(fake.type,'viewport.error');
      assert.match(fake.error,/signature verification failed/);
      const r1=await rpc(initial);
      assert.equal(r1.type, 'viewport.result', JSON.stringify(r1));
      assert.equal(r1.widgetId,table.widgetId);
      for(const key of ['tree','widgets','answerTree','answerHtml','chartPayload','artifact'])assert.ok(!(key in r1));
      assert.equal(r1.offset, 20);
      assert.equal(r1.windowSize, 10);
      assert.equal(r1.total, 35);
      assert.equal(r1.fetched, 10);
      assert.equal(r1.summary, '共 35 条，展示第 21–30 条');
      assert.ok(!('tableHtml' in r1));
      assert.deepEqual(r1.tablePayload,alarmPage(21,10));
      assert.deepEqual([r1.instanceId,r1.revision],[table.instanceId,1]);
      const replay=await rpc(initial);
      assert.equal(replay.type,'viewport.error');
      assert.match(replay.error,/Stale viewport revision/);

      // Clear only the signed HTML cache. The execution worker still owns this delivery.
      e2eHandler.clearCache();
      const r2 = await rpc({
        type: 'viewport.update',
        reqId: 11,
        attachmentRef: { attachmentId: 'att-e2e', name: deliveryId+'-answer.html', bytes: Buffer.byteLength(e2eHtml) },
        deliveryId,
        sessionId: 'sess-e2e',
        instanceId:table.instanceId, revision:2,
        offset: 30,
        windowSize: 20,
      });
      assert.equal(r2.type, 'viewport.result', JSON.stringify(r2));
      assert.equal(r2.component, 'table');
      assert.equal(r2.fetched, 5);
      assert.equal(r2.summary, '共 35 条，展示第 31–35 条');
      assert.ok(!('tableHtml' in r2));
      assert.deepEqual(r2.tablePayload,alarmPage(31,5));

      // Chart viewport pagination + live delivery reuse
      e2eHandler.clearCache();
      const r3 = await rpc({
        type: 'viewport.update',
        reqId: 12,
        attachmentRef: { attachmentId: 'att-e2e', name: deliveryId+'-answer.html', bytes: Buffer.byteLength(e2eHtml) },
        deliveryId,
        sessionId: 'sess-e2e',
        instanceId:chart.instanceId, revision:1,
        offset: 20,
        windowSize: 10,
      });
      assert.equal(r3.type, 'viewport.result', JSON.stringify(r3));
      assert.equal(r3.component, 'chart');
      assert.deepEqual([r3.widgetId,r3.instanceId,r3.revision],[chart.widgetId,chart.instanceId,1]);
      assert.equal(e2eStore.get('att-e2e')!.toString(),e2eHtml);
      assert.equal(r3.offset, 20);
      assert.equal(r3.windowSize, 10);
      assert.equal(r3.total, 35);
      assert.equal(r3.fetched, 10);
      assert.equal(r3.summary, '共 35 条，展示第 21–30 条');
      assert.ok(!('tableHtml' in r3));
      assert.equal(r3.tablePayload,undefined);
      assert.ok(r3.chartPayload);
      assert.equal(r3.chartPayload.dataRows.length, 10);
      assert.equal(r3.chartPayload.dataRows[0][0], 'Alarm-21');
      assert.equal(r3.chartPayload.dataRows[9][0], 'Alarm-30');
      await request(owner, {method:'release',deliveryId});
      const expired = await rpc({type:'viewport.update', reqId:13, deliveryId, sessionId:'sess-e2e',
        attachmentRef:{attachmentId:'att-e2e',name:deliveryId+'-answer.html',bytes:Buffer.byteLength(e2eHtml)},
        instanceId:table.instanceId,revision:3,offset:0,windowSize:10});
      assert.equal(expired.type,'viewport.error');
      assert.match(expired.error,/expired/);
      const history=mountRoutes(e2eStore,k1);
      try{
        const snapshot=await history.get(initial.attachmentRef,deliveryId,'sess-e2e');
        assert.equal(snapshot.status,200);
        assert.deepEqual(await snapshot.json(),{version:2,deliveryId,sessionId:'sess-e2e',
          tree:restored.manifest.tree,widgets:restored.manifest.widgets});
      }finally{history.dispose();}
    } finally {
      stop();
      await owner.terminate();
      e2eWs.close();
      e2eHandler.dispose();
      await new Promise<void>(resolve => e2eServer.close(() => resolve()));
    }
  }
  console.log('Web hydration: signed GET, static history, WS validation and live delivery reuse passed');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
