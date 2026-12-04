import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createExamRuntime} from '../src/runtime.ts';
import {NextAgentPort} from '../src/nextagent-port.ts';
import type {PortEvent} from '../src/port.ts';

// 用内存假服务模拟 NextAgent Web 通道，验证 NextAgentPort 的协议翻译与状态机的完整流程。
// 场景：发题后直接完成、发题后提澄清再完成、审批待办、SSE 断线后对账。

type Held = {respond: (body: unknown) => void};
function fakeNextAgent() {
  const state = {
    sessions: [] as string[],
    requests: [] as {sessionId: string; text: string; idempotencyKey: string}[],
    answers: [] as {sessionId: string; pendingId: string; body: any}[],
    streams: new Map<string, Held[]>(),
    events: new Map<string, any[]>(),
    sequence: 0,
    status: new Map<string, string>(),
  };
  const push = (sessionId: string, eventType: string, payload: unknown) => {
    const envelope = {eventId: `e${++state.sequence}`, sessionId, sequence: state.sequence, eventType, payload, createdAt: Date.now()};
    (state.events.get(sessionId) ?? state.events.set(sessionId, []).get(sessionId)!).push(envelope);
    for (const held of state.streams.get(sessionId) ?? []) held.respond(envelope);
  };
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname.replace('/api/v1', '');
    const json = (code: number, body: unknown) => { res.writeHead(code, {'content-type': 'application/json'}); res.end(JSON.stringify(body)); };
    if (req.method === 'GET' && path === '/health') return json(200, {ok: true});
    if (req.method === 'POST' && path === '/sessions') {
      const sessionId = `ns-${state.sessions.length + 1}`;
      state.sessions.push(sessionId);
      return json(200, {sessionId, displayTitle: '', lastActivityAt: 0});
    }
    const active = /^\/sessions\/([^/]+)\/active-run$/.exec(path);
    if (req.method === 'GET' && active) {
      const running = state.status.get(active[1]) === 'running';
      return json(200, {activeRun: running ? {requestId: 'r1', runId: 'run1', status: 'EXECUTING'} : null});
    }
    const submit = /^\/sessions\/([^/]+)\/requests$/.exec(path);
    if (req.method === 'POST' && submit) {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        const input = JSON.parse(body);
        state.requests.push({sessionId: submit[1], text: input.inputText, idempotencyKey: input.idempotencyKey});
        state.status.set(submit[1], 'running');
        push(submit[1], 'REQUEST_ACCEPTED', {status: 'ACCEPTED'});
        json(200, {sessionId: submit[1], requestId: 'r1', runId: 'run1', attempt: 1});
      });
      return;
    }
    const summary = /^\/sessions\/([^/]+)\/requests\/([^/]+)$/.exec(path);
    if (req.method === 'GET' && summary) {
      const status = state.status.get(summary[1]) ?? 'idle';
      if (status === 'running') return json(200, {sessionId: summary[1], requestId: summary[2], status: 'EXECUTING', updatedAt: 0, activePendingInputs: [], hasActivePendingInputs: false, pendingReadSequence: 0});
      return json(200, {sessionId: summary[1], requestId: summary[2], status: 'COMPLETED', updatedAt: 0, activePendingInputs: [], hasActivePendingInputs: false, pendingReadSequence: 0,
        terminalResult: {content: '已交付', contentType: 'text/markdown'}});
    }
    const answer = /^\/sessions\/([^/]+)\/pending-inputs\/([^/]+)\/answer$/.exec(path);
    if (req.method === 'POST' && answer) {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => { state.answers.push({sessionId: answer[1], pendingId: answer[2], body: JSON.parse(body)}); json(200, {sessionId: answer[1], pendingInputId: answer[2], status: 'RECEIVED'}); });
      return;
    }
    const events = /^\/sessions\/([^/]+)\/runs\/([^/]+)\/events$/.exec(path);
    if (req.method === 'GET' && events) return json(200, {availability: 'AVAILABLE', events: state.events.get(events[1]) ?? []});
    const stream = /^\/sessions\/([^/]+)\/stream$/.exec(path);
    if (req.method === 'GET' && stream) {
      res.writeHead(200, {'content-type': 'text/event-stream'});
      // 先回放已有事件，再挂起等待新事件。
      for (const envelope of state.events.get(stream[1]) ?? []) res.write(`data: ${JSON.stringify(envelope)}\n\n`);
      const held = {respond: (envelope: unknown) => res.write(`data: ${JSON.stringify(envelope)}\n\n`)};
      state.streams.set(stream[1], [...(state.streams.get(stream[1]) ?? []), held]);
      req.on('close', () => state.streams.set(stream[1], (state.streams.get(stream[1]) ?? []).filter(item => item !== held)));
      return;
    }
    json(404, {error: {code: 'NOT_FOUND', message: path, retryable: false}});
  });
  return {state, push, listen: () => new Promise<string>(resolve => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as {port: number}).port}`))),
    close: () => new Promise(resolve => server.close(resolve))};
}

const tick = (ms = 50) => new Promise(resolve => setTimeout(resolve, ms));

// ── 事件归一化 ────────────────────────────────────────────────────────────────
{
  const port = new NextAgentPort({url: 'http://localhost'});
  const translate = (port as any).translate.bind(port);
  const raised = translate('s', {eventType: 'USER_INPUT_REQUIRED', payload: {pendingInputId: 'p1', kind: 'QUESTION',
    interaction: {contentType: 'application/vnd.nextagent.form+json', content: {questions: [{prompt: '窗口？', options: [{label: '近 3 天', value: 'v1'}, {label: '近 7 天', value: 'v2'}]}]}}}});
  assert.deepEqual(raised, [{type: 'question-raised', pendingId: 'p1', questions: [{id: 'q0', text: '窗口？', options: ['近 3 天', '近 7 天'], multiSelect: false}]}]);
  const approval = translate('s', {eventType: 'USER_INPUT_REQUIRED', payload: {pendingInputId: 'p2', kind: 'AUTHORIZATION',
    source: {kind: 'CAPABILITY', capabilityId: 'dari_submit'}, interaction: {content: {capabilityName: 'dari_submit', prompt: '允许提交？'}}}});
  assert.equal(approval[0].type, 'approval-raised');
  assert.equal((approval[0] as any).toolName, 'dari_submit');
  const handoff = translate('s', {eventType: 'USER_INPUT_REQUIRED', payload: {pendingInputId: 'p3', kind: 'HUMAN_HANDOFF'}});
  assert.equal((handoff[0] as any).toolName, 'HUMAN_HANDOFF');
  assert.deepEqual(translate('s', {eventType: 'USER_INPUT_CANCELED', payload: {pendingInputId: 'p1'}}), [{type: 'pending-cancelled', pendingId: 'p1'}]);
  assert.deepEqual(translate('s', {eventType: 'LLM_CONTENT_DELTA', payload: {}}), []);
}

// ── 端到端：发题 → 澄清 → 回答 → 完成 ───────────────────────────────────────
{
  const fake = fakeNextAgent();
  const base = await fake.listen();
  const port = new NextAgentPort({url: base});
  const runtime = createExamRuntime({port, defaultCwd: '/tmp'});
  try {
    const created = await runtime.dispatch('POST', '/new-session', 's1', {});
    assert.equal(created.code, 200);
    const sessionId = created.body.sessionId;

    const enqueued = await runtime.dispatch('POST', '/enqueue-tasks', 's1', {plan: [{task_index: 0, task_id: 'T1-001', question_number: 0, question_count: 1, text: '任务 T1-001：统计'}]});
    assert.equal(enqueued.body.queued, 1);

    // 等事件流建立后再派发；考生随后提出澄清。
    for (let i = 0; i < 20 && !fake.state.streams.get(sessionId)?.length; i++) await tick(50);
    assert.ok(fake.state.streams.get(sessionId)?.length, 'SSE 未建立');
    const advance = runtime.dispatch('POST', '/advance', 's1', {});
    await tick();
    fake.push(sessionId, 'CAPABILITY_STARTED', {executionId: 'c1', capabilityId: 'dari_kg_discover', args: {queries: []}});
    fake.push(sessionId, 'USER_INPUT_REQUIRED', {pendingInputId: 'p1', kind: 'QUESTION', interaction: {contentType: 'application/vnd.nextagent.form+json',
      content: {questions: [{prompt: '窗口？', options: [{label: '近 3 天', value: 'v1'}]}]}}});
    assert.equal((await advance).code, 200);

    // 上层通过 pending() 轮询待办，这里直接调用对应入口。
    runtime.dispatch('POST', '/follow', 's1', {});
    for (let i = 0; i < 20 && !runtime.pending().items.length; i++) await tick(100);
    const state = await runtime.dispatch('GET', '/state', 's1', {});
    const items = runtime.pending().items;
    assert.equal(items.length, 1, JSON.stringify(items));
    assert.equal(items[0].kind, 'question');
    assert.deepEqual(items[0].questions, [{id: 'q0', text: '窗口？', options: ['近 3 天'], multiSelect: false}]);

    // 回答澄清：文本匹配选项标签时回投选项 value。
    const clarified = await runtime.dispatch('POST', '/clarify', 's1', {items: [{item_id: 'p1', answers: {q0: '近 3 天'}}]});
    assert.equal(clarified.code, 200, JSON.stringify(clarified.body));
    assert.ok(fake.state.answers.length, 'answer 请求未发出');
    assert.deepEqual(fake.state.answers[0].body, {answers: [['v1']], answerKinds: ['OPTION_SELECTION']});

    // 考生完成作答。
    fake.push(sessionId, 'USER_INPUT_RECEIVED', {pendingInputId: 'p1', kind: 'QUESTION'});
    fake.push(sessionId, 'CAPABILITY_COMPLETED', {executionId: 'c1', capabilityId: 'dari_kg_discover', result: 'ok'});
    fake.state.status.set(sessionId, 'idle');
    fake.push(sessionId, 'REQUEST_COMPLETED', {status: 'COMPLETED'});
    // 完成后 nextItems 产生 Completed 待办。
    for (let i = 0; i < 20 && !runtime.pending().items.some(item => item.kind === 'completed'); i++) await tick(100);
    const done = runtime.pending().items.find(item => item.kind === 'completed');
    assert.ok(done, JSON.stringify(runtime.pending().items));
    assert.equal(done.reply, '已交付');

    // 报告：NextAgent 事件已映射为 tool/call 与 tool/result。
    const report = await runtime.dispatch('GET', '/report', 's1', {profile: {version: 1, stages: [{name: '作答'}]}});
    assert.equal(report.code, 200, JSON.stringify(report.body));
    assert.equal(report.body.rows.length, 1);
    assert.equal(report.body.rows[0].phases[0].tools.dari_kg_discover.calls, 1);
    assert.equal(report.body.rows[0].phases[0].tools.ask_user_question.calls, 1);
  } finally {
    runtime.close();
    await fake.close();
  }
}

// ── 审批：approve 编码为 OPTION_SELECTION ─────────────────────────────────────
{
  const fake = fakeNextAgent();
  const base = await fake.listen();
  const port = new NextAgentPort({url: base});
  try {
    await port.createSession();
    const sessionId = 'ns-1';
    fake.state.status.set(sessionId, 'running');
    const events: PortEvent[] = [];
    port.subscribe(sessionId, event => events.push(event));
    await tick();
    fake.push(sessionId, 'USER_INPUT_REQUIRED', {pendingInputId: 'p9', kind: 'AUTHORIZATION', source: {kind: 'CAPABILITY', capabilityId: 'dari_submit'}});
    await tick();
    assert.equal(events[0].type, 'approval-raised');
    await port.answerApproval(sessionId, 'p9', 'allow');
    assert.deepEqual(fake.state.answers[0].body, {answers: [['approve']], answerKinds: ['OPTION_SELECTION']});
  } finally {
    port.close();
    await fake.close();
  }
}

console.log('nextagent-port-test passed');
