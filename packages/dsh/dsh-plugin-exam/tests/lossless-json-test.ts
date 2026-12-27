import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runDecisions} from '../src/decisions.ts';
import {apply} from '../src/index.ts';
import {assertLosslessJson, findNonLosslessJson, sanitizeLosslessJson} from '../src/lossless-json.ts';
import type {CandidatePort, PortEvent} from '../src/port.ts';
import {createExamRuntime, waitForItems} from '../src/runtime.ts';

// 1. Pure lossless-JSON unit tests.
assertLosslessJson({ok: true, nested: [1, 'two', false, null, {x: 3.5}]});
assert.deepEqual(findNonLosslessJson({a: 1, b: undefined, c: [{d: undefined}]}), [
  '$.b: undefined',
  '$.c[0].d: undefined',
]);
assert.throws(() => assertLosslessJson({reason: undefined}), /reason: undefined/);
assert.throws(() => assertLosslessJson([1, undefined]), /\$\[1\]: undefined/);
assert.throws(() => assertLosslessJson({n: Number.NaN}), /non-finite/);
assert.throws(() => assertLosslessJson({n: Number.POSITIVE_INFINITY}), /non-finite/);
assert.throws(() => assertLosslessJson({b: 1n}), /bigint/);
assert.throws(() => assertLosslessJson({d: new Date()}), /non-plain object/);
{
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  assert.throws(() => assertLosslessJson(cyclic), /circular reference/);
  assert.throws(() => sanitizeLosslessJson(cyclic), /Circular reference/);
}
{
  const sanitized = sanitizeLosslessJson({ok: true, title: undefined, nested: [{a: 1, reason: undefined}]});
  assert.deepEqual(sanitized, {ok: true, nested: [{a: 1}]});
  assert.equal('title' in sanitized, false);
  assert.equal('reason' in sanitized.nested[0]!, false);
  assert.throws(() => sanitizeLosslessJson([1, undefined]), /Cannot sanitize undefined/);
  assert.throws(() => sanitizeLosslessJson({n: Number.NaN}), /non-finite number/);
}

// 2. Runtime regressions: undefined event optional fields & non-Error throws.
{
  let sink: ((event: PortEvent) => void) | undefined;
  let throwRawPrompt = false;
  let cursor = 0;

  const port: CandidatePort = {
    async createSession() { return {sessionId: 's-mock', workspace: null}; },
    async attachSession() { return {phase: 'idle', cursor: 0, workspace: null}; },
    async snapshot() { return {running: false, cursor}; },
    async sendPrompt() {
      if (throwRawPrompt) throw 'raw failure';
      cursor += 1;
    },
    subscribe(_sessionId, nextSink) {
      sink = nextSink;
      return () => { sink = undefined; };
    },
    async settle() { return {phase: 'running'}; },
    async answerQuestion() {},
    async answerApproval() {},
    async timeline() { return []; },
    close() {},
  };

  const runtime = createExamRuntime({port});
  try {
    await runtime.dispatch('POST', '/new-session', 'c1', {});
    await runtime.dispatch('POST', '/enqueue-tasks', 'c1', {
      plan: [{task_index: 0, task_id: 'Q1', question_number: 0, question_count: 1, clarifications: [], text: 'task'}],
    });
    const adv = await runtime.dispatch('POST', '/advance', 'c1', {defer: true});
    assert.equal(adv.code, 200);
    assertLosslessJson(adv.body, 'advance accept');

    sink?.({type: 'approval-raised', pendingId: 'ap-1', toolName: 'bash', reason: undefined});
    const pendingApproval = runtime.pending();
    assertLosslessJson(pendingApproval, 'pending approval');
    assert.equal('reason' in pendingApproval.items[0]!, false);

    const waitedApproval = await waitForItems(0.05, () => ({
      active: pendingApproval.active,
      items: pendingApproval.items.map(item => ({...item, connection: 'conn'})),
    }));
    assertLosslessJson(waitedApproval, 'waitForItems approval');
    assert.equal('reason' in (waitedApproval.pending as any[])[0], false);

    await runtime.dispatch('POST', '/approve', 'c1', {decision: 'allow', itemId: 'ap-1', defer: true});

    sink?.({
      type: 'question-raised',
      pendingId: 'q-ev-1',
      questions: [{id: 'q0', text: 'pick scope', options: undefined, multiSelect: undefined}],
    });
    const pendingQuestion = runtime.pending();
    assertLosslessJson(pendingQuestion, 'pending question');
    assert.equal('options' in pendingQuestion.items[0]!.questions[0], false);
    assert.equal('multiSelect' in pendingQuestion.items[0]!.questions[0], false);

    const waitedQuestion = await waitForItems(0.05, () => ({
      active: pendingQuestion.active,
      items: pendingQuestion.items.map(item => ({...item, connection: 'conn'})),
    }));
    assertLosslessJson(waitedQuestion, 'waitForItems question');
    assert.equal('options' in (waitedQuestion.pending as any[])[0].questions[0], false);
    assert.equal('multiSelect' in (waitedQuestion.pending as any[])[0].questions[0], false);

    // Non-Error throw in runDecisions must yield string error and lossless JSON.
    const failedDecisions = await runDecisions({
      decides: {c1: {kind: 'Advance'}},
      timeout: 0,
      async request() { throw 'raw failure'; },
      async wait() { return {status: 'idle', pending: []}; },
    });
    assertLosslessJson(failedDecisions, 'runDecisions non-Error failure');
    assert.equal((failedDecisions.decisions as any[])[0].error, 'raw failure');

    // Non-Error throw from port.sendPrompt inside runtime.dispatch must yield string error.
    await runtime.dispatch('POST', '/clarify', 'c1', {items: [{item_id: 'q-ev-1', answers: {q0: []}}]});
    // Reset to idle via fresh session before triggering throwRawPrompt in sendPrompt.
    await runtime.dispatch('POST', '/new-session', 'c2', {});
    await runtime.dispatch('POST', '/enqueue-tasks', 'c2', {
      plan: [{task_index: 0, task_id: 'Q2', question_number: 0, question_count: 1, clarifications: [], text: 'task'}],
    });
    throwRawPrompt = true;
    const rawErrReply = await runtime.dispatch('POST', '/advance', 'c2', {defer: true});
    assertLosslessJson(rawErrReply.body, 'runtime dispatch non-Error throw');
    assert.equal(rawErrReply.code, 409);
    assert.equal(rawErrReply.body.error, 'raw failure');
  } finally {
    runtime.close();
  }
}

// 3. Tool-boundary wrapper regression through apply(ctx) against failing HTTP server.
{
  const workdir = mkdtempSync(join(tmpdir(), 'exam-lossless-tool-'));
  writeFileSync(join(workdir, 'q1.md'), '## 任务\n\n测试任务。');
  let failRequests = false;

  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (req.method === 'GET' && req.url === '/api/v1/health') {
        res.writeHead(200, {'content-type': 'application/json'});
        res.end(JSON.stringify({ok: true}));
        return;
      }
      if (req.method === 'POST' && req.url === '/api/v1/sessions') {
        res.writeHead(200, {'content-type': 'application/json'});
        res.end(JSON.stringify({sessionId: 'na-1'}));
        return;
      }
      if (req.method === 'GET' && req.url === '/api/v1/sessions/na-1/active-run') {
        res.writeHead(200, {'content-type': 'application/json'});
        res.end(JSON.stringify({activeRun: null}));
        return;
      }
      if (req.method === 'POST' && req.url === '/api/v1/sessions/na-1/requests') {
        res.writeHead(failRequests ? 500 : 200, {'content-type': 'application/json'});
        res.end(JSON.stringify(failRequests ? {error: {message: 'candidate failure'}} : {requestId: 'req-1', runId: 'run-1'}));
        return;
      }
      if (req.method === 'GET' && req.url?.startsWith('/api/v1/sessions/na-1/stream')) {
        res.writeHead(200, {'content-type': 'text/event-stream'});
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
  });

  const base = await new Promise<string>(resolve => server.listen(0, '127.0.0.1', () => {
    resolve(`http://127.0.0.1:${(server.address() as {port: number}).port}`);
  }));

  const registered = new Map<string, any>();
  const cleanups: (() => void)[] = [];
  apply({
    systemPrompt: {section() {}},
    tools: {register: (tool: any) => { registered.set(tool.name, tool); return () => {}; }},
    effect: (fn: () => (() => void) | void) => {
      const dispose = fn();
      if (typeof dispose === 'function') cleanups.push(dispose);
    },
  });
  const exec = {agent: {session: {id: 'examiner-lossless', header: {cwd: workdir}}}};
  const call = async (name: string, args: unknown) => {
    const out = await registered.get(name)!.execute(args, exec);
    assertLosslessJson(out, `${name} output`);
    return out as Record<string, any>;
  };

  try {
    const connected = await call('exam_connect', {na: {kind: 'nextagent', url: base}, bad: {kind: 'dsh', url: 'http://127.0.0.1:1/bad'}});
    assert.equal(typeof connected.connections[1].error, 'string');

    const created = await call('exam_create_sessions', {sessions: {s1: {connection: 'na'}}});
    assert.equal(created.sessions[0].connection, 'na');

    await call('exam_enqueue_tasks', {s1: [{name: 'Q1', path: 'q1.md'}]});

    failRequests = true;
    const failedAdvance = await call('exam_decide', {decides: {s1: {kind: 'Advance'}}, timeout: 0});
    assert.equal(failedAdvance.status, 'failed');
    assert.equal(typeof failedAdvance.decisions[0].error, 'string');
  } finally {
    for (const cleanup of cleanups) cleanup();
    server.close();
    rmSync(workdir, {recursive: true, force: true});
  }
}

console.log('lossless-json-test passed');
