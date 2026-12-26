import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createExamRuntime, UNKNOWN_CLARIFICATION_REPLY, waitForItems} from '../src/runtime.ts';
import {DshPort} from '../src/dsh-port.ts';
import {runDecisions} from '../src/decisions.ts';

const clarification = {
  kind: 'AnswerClarificationRequest',
  items: [{item_id: 'clarify-1', answers: {bucket: ['p0']}}],
};
const decisionOptions = {
  timeout: 0,
  request: () => assert.fail('无效决定不应派发'),
  wait: () => assert.fail('无效决定不应进入等待'),
};
await assert.rejects(
  runDecisions({...decisionOptions, decides: [{R1m: clarification}]}),
  /exam_decide\.decides 须为以会话名为键的对象/,
);
await assert.rejects(
  runDecisions({...decisionOptions, decides: {R2: {kind: 'Advance'}, R1m: {items: clarification.items}}}),
  /exam_decide\.decides\["R1m"\] 须为包含 kind 的决定对象/,
);
const clarificationResult = await runDecisions({
  decides: {R1m: clarification},
  timeout: 0,
  request(method, path, session, payload) {
    assert.deepEqual([method, path, session], ['POST', '/clarify', 'R1m']);
    assert.deepEqual(payload.items, clarification.items);
  },
  wait: () => ({pending: []}),
});
assert.deepEqual(clarificationResult.decisions, [
  {session_name: 'R1m', kind: 'AnswerClarificationRequest', status: 'accepted'},
]);

// DSH 驱动的契约测试，与 nextagent-port-test.ts 覆盖同一组场景：
// 发题后提澄清再完成、审批回投、报告时间线。用内存假服务模拟 DSH Web API。

function fakeDsh() {
  const state = {
    sessions: [] as string[],
    prompts: [] as {sessionId: string; requestId: string; text: string}[],
    results: [] as {eventId: string; value: unknown}[],
    events: new Map<string, any[]>(),
    seq: 0,
    running: new Set<string>(),
    sockets: [] as {send: (data: string) => void}[],
    waitResponse: undefined as {reason: string; state: {cursor: number; queue: unknown[]; pendingInput: unknown[]}} | undefined,
    replayFrame: undefined as string | undefined,
    answerClientId: undefined as string | undefined,
  };
  const emit = (sessionId: string, event: string, request: unknown) => {
    const eventId = `ev-${++state.seq}`;
    for (const socket of state.sockets) socket.send(JSON.stringify({value: {type: 'waterfall', agentId: sessionId, event, eventId, request}}));
  };
  // WebSocket 用最小内存实现代替，只为驱动提供 open/message/close。
  (globalThis as any).WebSocket = class {
    static OPEN = 1;
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((event: {data: string}) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    sent: string[] = [];
    url: string;
    constructor(url: string) {
      this.url = url;
      // 假服务通过这个句柄向驱动推送帧。
      state.sockets.push({send: (frame: string) => this.onmessage?.({data: frame})});
      const clientId = `c${state.sockets.length}`;
      queueMicrotask(() => {
        this.readyState = 1;
        this.onopen?.();
        this.onmessage?.({data: JSON.stringify({value: {type: 'ready', clientId}})});
        if (state.replayFrame) this.onmessage?.({data: state.replayFrame});
      });
    }
    send(data: string) { this.sent.push(data); }
    close() { this.readyState = 3; this.onclose?.(); }
    addEventListener(type: string, listener: () => void) {
      if (type === 'open') this.onopen = listener; else if (type === 'message') this.onmessage = listener;
      else if (type === 'error') this.onerror = listener; else this.onclose = listener;
    }
  };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const {method, payload} = JSON.parse(body || '{}');
      // $events/result 的参数直接放在 args 下，其余 RPC 包在 args.request 里。
      const request = method === '$events/result' ? payload?.args ?? {} : payload?.args?.request ?? {};
      const ok = (value: unknown) => { res.writeHead(200, {'content-type': 'application/json'}); res.end(JSON.stringify({result: {ok: true, value}})); };
      if (method === 'session/create') {
        const sessionId = `ds-${state.sessions.length + 1}`;
        state.sessions.push(sessionId);
        return ok({sessionId, agentPreset: 'dari'});
      }
      if (method === 'session/rename') return ok({sessionId: request.sessionId, title: request.title});
      if (method === 'session/state') return ok({sessionId: request.sessionId, cursor: 5, running: state.running.has(request.sessionId), queue: [], pendingInput: []});
      if (method === 'session/prompt') {
        state.prompts.push({sessionId: request.sessionId, requestId: request.requestId, text: request.content[0].text});
        state.running.add(request.sessionId);
        // DSH 会记录回合起点与派发消息，报告靠 rpcId 定位派发点。
        const events = state.events.get(request.sessionId) ?? (state.events.set(request.sessionId, []).get(request.sessionId)!);
        events.push({seq: 6, time: Date.now(), type: 'turn/start', data: {}});
        events.push({seq: 7, time: Date.now(), type: 'user/message', data: {source: {kind: 'user', rpcId: request.requestId}, role: 'user'}});
        return ok({accepted: true});
      }
      if (method === '$events/result') {
        state.results.push({eventId: request.eventId, value: request.outcome.value});
        state.answerClientId = request.clientId;
        // 回答后考生完成本回合，DSH 记录回合结束。
        const sessionId = state.sessions[0];
        state.running.delete(sessionId);
        (state.events.get(sessionId) ?? []).push({seq: 9, time: Date.now(), type: 'turn/end', data: {reason: {kind: 'completed'}}});
        return ok({});
      }
      if (method === 'session/wait') {
        const sessionId = request.sessionId;
        if (state.waitResponse) return ok({...state.waitResponse, output: {records: []}});
        if (state.running.has(sessionId)) return ok({reason: 'running', state: {cursor: 5, queue: [], pendingInput: []}, output: {records: []}});
        return ok({reason: 'idle', state: {cursor: 8, queue: [], pendingInput: []}, output: {records: [{event: {type: 'assistant/message', data: {message: {content: [{type: 'text', text: '已交付'}]}}}}]}});
      }
      if (method === 'session/events') {
        return ok({cursor: 8, hasMore: false, records: (state.events.get(request.address.sessionId) ?? []).map(event => ({event}))});
      }
      res.writeHead(400); res.end(JSON.stringify({result: {ok: false, error: {code: 'unknown', message: method}}}));
    });
  });
  return {state, emit, listen: () => new Promise<string>(resolve => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as {port: number}).port}`))),
    close: () => new Promise(resolve => server.close(resolve))};
}

const tick = (ms = 50) => new Promise(resolve => setTimeout(resolve, ms));

{
  const fake = fakeDsh();
  const base = await fake.listen();
  const port = new DshPort(() => ({base, cookie: ''}), '/tmp/exam_ws');
  const runtime = createExamRuntime({port, defaultCwd: '/tmp/exam_ws'});
  try {
    const created = await runtime.dispatch('POST', '/new-session', 's1', {});
    assert.equal(created.code, 200, JSON.stringify(created.body));
    const sessionId = created.body.sessionId;
    await runtime.dispatch('POST', '/enqueue-tasks', 's1', {plan: [{
      task_index: 0, task_id: 'T1-001', task_path: 'questions/T1/T1-001.md',
      question_number: 0, question_count: 1,
      clarifications: [{id: 'p0', label: '问「窗口」→ 近 3 天', answer: '近 3 天'}],
      text: '任务 T1-001：统计',
    }]});
    for (let i = 0; i < 20 && !fake.state.sockets.length; i++) await tick();
    const advanced = await runtime.dispatch('POST', '/advance', 's1', {});
    assert.equal(advanced.code, 200, JSON.stringify(advanced.body));
    await tick();
    fake.emit(sessionId, 'user-questions/request', {questions: [{id: 'window', question: '窗口？', header: '口径', options: [{label: '近 3 天'}, {label: '近 7 天'}]}]});
    await tick();
    runtime.dispatch('POST', '/follow', 's1', {});
    for (let i = 0; i < 20 && !runtime.pending().items.length; i++) await tick(50);
    const items = runtime.pending().items;
    assert.equal(items[0].kind, 'question', JSON.stringify(items));
    assert.deepEqual(items[0].questions, [{id: 'window', text: '窗口？', options: ['近 3 天', '近 7 天'], multiSelect: false}]);
    assert.deepEqual(items[0].presets, [{id: 'p0', text: '问「窗口」→ 近 3 天'}]);
    const receipt = await waitForItems(0, () => runtime.pending());
    assert.equal(receipt.pending[0].kind, 'Clarification');
    assert.equal(receipt.pending[0].context.task_path, 'questions/T1/T1-001.md');
    assert.match(receipt.pending[0].message, /题号 T1-001。题目文件 questions\/T1\/T1-001\.md。你是派单员/);

    // 回答以 DSH 的 answers 形状回投。
    const clarified = await runtime.dispatch('POST', '/clarify', 's1', {items: [{item_id: items[0].id, answers: {window: ['p0']}}]});
    assert.equal(clarified.code, 200, JSON.stringify(clarified.body));
    assert.deepEqual(fake.state.results[0].value, {answers: [{id: 'window', selected: [], custom: '近 3 天'}]});

    // 完成后产生 Completed 待办，reply 来自 session/wait。
    for (let i = 0; i < 30 && !runtime.pending().items.some(item => item.kind === 'completed'); i++) await tick(100);
    const done = runtime.pending().items.find(item => item.kind === 'completed');
    assert.ok(done, JSON.stringify(runtime.pending().items));
    assert.equal(done.reply, '已交付');

    const report = await runtime.dispatch('GET', '/report', 's1', {profile: {version: 1, stages: [{name: '作答'}]}});
    assert.equal(report.code, 200, JSON.stringify(report.body));
    assert.equal(report.body.rows.length, 1);
    assert.equal(report.body.rows[0].task_id, 'T1-001');
  } finally {
    runtime.close();
    await fake.close();
  }
}

{
  const fake = fakeDsh();
  const base = await fake.listen();
  const port = new DshPort(() => ({base, cookie: ''}));
  try {
    const {sessionId} = await port.createSession({});
    for (let i = 0; i < 20 && !fake.state.sockets.length; i++) await tick();
    await port.answerApproval(sessionId, 'ev-9', 'allow');
    assert.deepEqual(fake.state.results[0].value, 'allowed-once');
  } finally {
    port.close();
    await fake.close();
  }
}

{
  const fake = fakeDsh();
  const base = await fake.listen();
  const port = new DshPort(() => ({base}));
  const runtime = createExamRuntime({port, defaultCwd: '/tmp/exam_ws'});
  try {
    const created = await runtime.dispatch('POST', '/new-session', 's1', {});
    assert.equal(created.code, 200);
    const sessionId = created.body.sessionId;
    const first = await runtime.dispatch('POST', '/ask', 's1', {text: '第一问', defer: true});
    assert.equal(first.code, 200);

    for (const state of [
      {cursor: 5, queue: [], pendingInput: []},
      {cursor: 8, queue: [{}], pendingInput: []},
    ]) {
      fake.state.waitResponse = {reason: 'idle', state};
      const next = await runtime.dispatch('POST', '/ask', 's1', {text: '第二问', defer: true});
      assert.equal(next.code, 409, '当前轮次尚未完成时不能发出下一问');
      assert.deepEqual(runtime.pending().items, []);
    }
    assert.equal(fake.state.prompts.length, 1);

    fake.state.waitResponse = {reason: 'input-required', state: {cursor: 8, queue: [], pendingInput: [{}]}};
    fake.state.replayFrame = JSON.stringify({value: {
      type: 'waterfall', agentId: sessionId, eventId: 'missed-question', event: 'user-questions/request',
      request: {questions: [{id: 'window', question: '窗口？'}]},
    }});
    const blocked = await runtime.dispatch('POST', '/ask', 's1', {text: '第二问', defer: true});
    assert.equal(blocked.code, 409);
    for (let i = 0; i < 60 && !runtime.pending().items.length; i++) await tick();
    const [item] = runtime.pending().items;
    assert.ok(item, '重连后应重新收到漏收的澄清');
    assert.equal(item.id, 'missed-question');
    fake.state.waitResponse = undefined;
    const clarified = await runtime.dispatch('POST', '/clarify', 's1', {
      items: [{item_id: item.id, answers: {window: []}}],
    });
    assert.equal(clarified.code, 200, JSON.stringify(clarified.body));
    assert.deepEqual(fake.state.results.at(-1)?.value, {answers: [{id: 'window', selected: [], custom: UNKNOWN_CLARIFICATION_REPLY}]});
    assert.equal(fake.state.answerClientId, 'c2');
  } finally {
    runtime.close();
    await fake.close();
  }
}

console.log('dsh-port-test passed');
