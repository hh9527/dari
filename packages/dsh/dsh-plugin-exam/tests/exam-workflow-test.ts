import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {apply} from '../src/index.ts';
import {parseProfile} from '../src/profile.ts';
import {assertLosslessJson} from '../src/lossless-json.ts';
import {parseClarifications, taskPlan} from '../src/questions.ts';
import {measureQuestions, questionKey, renderReport, type Assessment} from '../src/report.ts';
import {UNKNOWN_CLARIFICATION_REPLY} from '../src/runtime.ts';

const tick = (ms = 40) => new Promise(resolve => setTimeout(resolve, ms));

// 1. 解析预设澄清点 & 评分配置校验
{
  const parsed = parseClarifications([
    '- 问「含不含今天」→ 不含今天（总计守恒见 C1-015）',
    '- 物理 CPU 核数（不暴露模型名）',
    '1. 只计已激活设备',
  ].join('\n'));
  assert.deepEqual(parsed, [
    {id: 'p0', label: '问「含不含今天」→ 不含今天（总计守恒见 C1-015）', answer: '不含今天'},
    {id: 'p1', label: '物理 CPU 核数（不暴露模型名）', answer: '物理 CPU 核数（不暴露模型名）'},
    {id: 'p2', label: '只计已激活设备', answer: '只计已激活设备'},
  ]);

  assert.equal(parseProfile(JSON.stringify({version: 1, questionTimeoutSeconds: 120, stages: [{name: '作答'}]})).questionTimeoutSeconds, 120);
  assert.throws(() => parseProfile(JSON.stringify({version: 1, questionTimeoutSeconds: 0, stages: [{name: '作答'}]})), /questionTimeoutSeconds/);
  assert.throws(() => parseProfile(JSON.stringify({version: 1, questionTimeoutSeconds: -5, stages: [{name: '作答'}]})), /questionTimeoutSeconds/);
}

// 2. 完整插件集成测试：预热 + fork_from + 纯选择题澄清 + 非预设记录 + 单问净超时
function fakeDsh() {
  const state = {
    seq: 10,
    sessions: [] as string[],
    forks: [] as {source: string; child: string; atCursor: number}[],
    cancels: [] as string[],
    prompts: [] as {sessionId: string; requestId: string; text: string}[],
    results: [] as {eventId: string; value: unknown}[],
    events: new Map<string, any[]>(),
    running: new Set<string>(),
    cursors: new Map<string, number>(),
    sockets: [] as {send: (frame: string) => void}[],
  };

  (globalThis as any).WebSocket = class {
    static OPEN = 1;
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((event: {data: string}) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    constructor() {
      state.sockets.push({send: (frame: string) => this.onmessage?.({data: frame})});
      const clientId = `ws-${state.sockets.length}`;
      queueMicrotask(() => {
        this.readyState = 1;
        this.onopen?.();
        this.onmessage?.({data: JSON.stringify({value: {type: 'ready', clientId}})});
      });
    }
    send() {}
    close() { this.readyState = 3; this.onclose?.(); }
    addEventListener(type: string, listener: () => void) {
      if (type === 'open') this.onopen = listener;
      else if (type === 'message') this.onmessage = listener;
      else if (type === 'error') this.onerror = listener;
      else this.onclose = listener;
    }
  };

  const emit = (sessionId: string, event: string, request: unknown) => {
    const eventId = `ev-${++state.seq}`;
    for (const socket of state.sockets) {
      socket.send(JSON.stringify({value: {type: 'waterfall', agentId: sessionId, event, eventId, request}}));
    }
    return eventId;
  };

  const pushEvent = (sessionId: string, type: string, data: unknown) => {
    const seq = (state.cursors.get(sessionId) ?? 0) + 1;
    state.cursors.set(sessionId, seq);
    const list = state.events.get(sessionId) ?? [];
    list.push({seq, time: Date.now(), type, data});
    state.events.set(sessionId, list);
    return seq;
  };

  const completeTurn = (sessionId: string, kind: 'completed' | 'canceled' = 'completed') => {
    state.running.delete(sessionId);
    pushEvent(sessionId, 'turn/end', {reason: {kind}});
  };

  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      if (req.method === 'GET' && req.url === '/') {
        res.writeHead(200);
        res.end('ok');
        return;
      }
      const {method, payload} = JSON.parse(body || '{}');
      const request = method === '$events/result' ? payload?.args ?? {} : payload?.args?.request ?? {};
      const ok = (value: unknown) => {
        res.writeHead(200, {'content-type': 'application/json'});
        res.end(JSON.stringify({result: {ok: true, value}}));
      };
      if (method === 'session/create') {
        const sessionId = `ds-${state.sessions.length + 1}`;
        state.sessions.push(sessionId);
        state.cursors.set(sessionId, 0);
        state.events.set(sessionId, []);
        return ok({sessionId, cwd: request.cwd});
      }
      if (method === 'session/fork') {
        const sessionId = `ds-${state.sessions.length + 1}`;
        state.sessions.push(sessionId);
        const parentCursor = state.cursors.get(request.sessionId) ?? 0;
        state.cursors.set(sessionId, parentCursor);
        // 子会话继承父会话预热事件前缀（带各自独立数组）
        const inherited = structuredClone(state.events.get(request.sessionId) ?? []);
        state.events.set(sessionId, inherited);
        state.forks.push({source: request.sessionId, child: sessionId, atCursor: parentCursor});
        return ok({sessionId});
      }
      if (method === 'session/rename') return ok({sessionId: request.sessionId, title: request.title});
      if (method === 'session/state') {
        return ok({
          sessionId: request.sessionId,
          cursor: state.cursors.get(request.sessionId) ?? 0,
          running: state.running.has(request.sessionId),
          queue: [],
          pendingInput: [],
        });
      }
      if (method === 'session/prompt') {
        state.prompts.push({sessionId: request.sessionId, requestId: request.requestId, text: request.content[0].text});
        state.running.add(request.sessionId);
        pushEvent(request.sessionId, 'turn/start', {});
        pushEvent(request.sessionId, 'user/message', {source: {kind: 'user', rpcId: request.requestId}, role: 'user'});
        return ok({accepted: true});
      }
      if (method === 'session/cancel') {
        state.cancels.push(request.sessionId);
        if (state.running.has(request.sessionId)) completeTurn(request.sessionId, 'canceled');
        return ok({accepted: true});
      }
      if (method === '$events/result') {
        state.results.push({eventId: request.eventId, value: request.outcome.value});
        return ok({});
      }
      if (method === 'session/wait') {
        const sessionId = request.sessionId;
        const cursor = state.cursors.get(sessionId) ?? 0;
        if (state.running.has(sessionId)) {
          return ok({reason: 'running', state: {cursor, queue: [], pendingInput: []}, output: {records: []}});
        }
        return ok({
          reason: 'idle',
          state: {cursor, queue: [], pendingInput: []},
          output: {records: [{event: {type: 'assistant/message', data: {message: {content: [{type: 'text', text: '已处理'}]}}}}]},
        });
      }
      if (method === 'session/events') {
        return ok({
          cursor: state.cursors.get(request.address.sessionId) ?? 0,
          hasMore: false,
          records: (state.events.get(request.address.sessionId) ?? []).map(event => ({event})),
        });
      }
      res.writeHead(400);
      res.end(JSON.stringify({result: {ok: false, error: {code: 'unknown', message: method}}}));
    });
  });

  return {
    state,
    emit,
    completeTurn,
    listen: () => new Promise<string>(resolve => server.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${(server.address() as {port: number}).port}`);
    })),
    close: () => new Promise(resolve => server.close(resolve)),
  };
}

const workdir = mkdtempSync(join(tmpdir(), 'exam-workflow-'));
const fake = fakeDsh();
const base = await fake.listen();
const registered = new Map<string, any>();
const promptSections: any[] = [];
const cleanups: (() => void)[] = [];
const ctx = {
  systemPrompt: {section: (s: any) => promptSections.push(s)},
  tools: {register: (t: any) => { registered.set(t.name, t); return () => {}; }},
  effect: (fn: () => (() => void) | void) => {
    const d = fn();
    if (typeof d === 'function') cleanups.push(d);
  },
};
apply(ctx);
const exec = {agent: {session: {id: 'examiner-1', header: {cwd: workdir}}}};
const call = async (name: string, args: unknown) => {
  const out = await registered.get(name)!.execute(args, exec);
  assertLosslessJson(out, `${name} output`);
  return out;
};

try {
  assert.match(promptSections[0].text, /派单员/);
  assert.match(promptSections[0].text, /fork_from/);
  assert.match(promptSections[0].text, /TimedOut/);

  writeFileSync(join(workdir, 'profile.json'), JSON.stringify({
    version: 1,
    questionTimeoutSeconds: 0.25,
    reportDir: 'reports',
    stages: [{name: '作答'}],
    scoring: {
      incorrect: 5,
      bonus: 1,
      cap: 4.5,
      rules: [{metric: 'calls', tool: 'dari_submit', bands: [{gte: 2, points: 3}]}],
    },
  }));
  writeFileSync(join(workdir, 'opening.md'), '我是派单员，请先记住口径。');
  writeFileSync(join(workdir, 'q1.md'), [
    '---', 'title: 示例题 1', 'type: 问数', '---', '',
    '## 任务', '', '统计最近 3 天的告警。', '',
    '## 可澄清点', '',
    '- 问「含不含今天」→ 不含今天（详见 T1-002）',
    '- 问「四档都要给吗」→ 都要', '',
    '## 考核要点', '', '保密评分点：不得透传给考官或考生。',
  ].join('\n'));
  writeFileSync(join(workdir, 'q2.md'), ['---', 'title: 超时题', 'type: 报表', '---', '', '## 任务', '', '做一份复杂报表。'].join('\n'));
  writeFileSync(join(workdir, 'q3.md'), ['---', 'title: 正常收尾题', 'type: 问数', '---', '', '## 任务', '', '统计总台数。'].join('\n'));

  // taskPlan 不泄露考核要点，正确抽出可澄清点 presets
  const q1Plan = taskPlan(workdir, [{name: 'Q1', path: 'q1.md'}]);
  assert.equal(q1Plan[0].clarifications?.length, 2);
  assert.equal(q1Plan[0].clarifications![0].answer, '不含今天');
  assert.ok(!q1Plan[0].text.includes('保密评分点'));

  const cfg = await call('exam_configure', {path: 'profile.json'});
  assert.equal(cfg.question_timeout_seconds, 0.25);

  const conn = await call('exam_connect', {
    ic: {kind: 'dsh', url: base, workspace_dir: join(workdir, 'cand-ws')},
    na: {kind: 'nextagent', url: base}, // 仅用于测试参数校验拒绝 nextagent fork_from
  });
  // nextagent 连接在无 /api/v1/health 下可能失败，这里仅验证 ic 成功即可
  assert.equal(conn.connections[0].driver, 'dsh');
  const icConn = conn.connections[0];
  assert.ok(!icConn.error, icConn.error);

  for (const tool of ['exam_create_sessions', 'exam_attach_sessions']) {
    assert.deepEqual(registered.get(tool).parameters.required, ['sessions']);
    await assert.rejects(() => call(tool, {items: {D1: {connection: 'ic'}}}), /需要非空 sessions/);
    await assert.rejects(() => call(tool, {D1: {connection: 'ic'}}), /需要非空 sessions/);
    await assert.rejects(() => call(tool, {sessions: {D1: {}}}), /缺少有效的 connection/);
  }
  await assert.rejects(() => call('exam_attach_sessions', {sessions: {D1: {connection: 'ic'}}}), /session_id/);
  assert.deepEqual(Object.keys(registered.get('exam_decide').parameters.properties), ['decides', 'timeout']);
  await assert.rejects(() => call('exam_decide', {items: {D1: {kind: 'Advance'}}, timeout: 0}), /decides/);
  await assert.rejects(() => call('exam_connect', {items: {ic: {kind: 'dsh'}}}), /直接以连接名/);

  // fork_from 约束校验
  await assert.rejects(() => call('exam_create_sessions', {sessions: {bad: {connection: 'ic', fork_from: 'warmup', ws_rpath: 'x'}}}), /不能同时指定/);
  await assert.rejects(() => call('exam_create_sessions', {sessions: {bad: {connection: 'ic', fork_from: 'missing'}}}), /源会话不存在/);
  await assert.rejects(() => call('exam_create_sessions', {sessions: {bad: {connection: 'ic', fork_from: 'bad'}}}), /自身/);

  // 声明式创建 warmup 与 fork_from 子会话 + 提前批量入队
  const created = await call('exam_create_sessions', {sessions: {
    warmup: {connection: 'ic'},
    s1: {connection: 'ic', fork_from: 'warmup'},
    s2: {connection: 'ic', fork_from: 'warmup'},
  }});
  assert.equal(created.sessions.find((s: any) => s.name === 's1').phase, 'waiting_warmup');
  assert.equal(created.sessions.find((s: any) => s.name === 's1').sessionId, null);

  const enqueued = await call('exam_enqueue_tasks', {
    warmup: [{name: '_OPENING', path: 'opening.md'}],
    s1: [{name: 'Q1', path: 'q1.md'}, {name: 'Q2', path: 'q2.md'}, {name: 'Q3', path: 'q3.md'}],
    s2: [{name: 'Q1', path: 'q1.md'}],
  });
  assert.deepEqual(enqueued.sessions.map((s: any) => [s.session_name, s.queued]), [['warmup', 1], ['s1', 3], ['s2', 1]]);

  const listedBefore = await call('exam_list_managed_sessions', {});
  const warmupEntry = listedBefore.sessions.find((s: any) => s.name === 'warmup');
  assert.equal(warmupEntry.is_warmup_source, true);

  // 预热未结束前禁止手动推进子会话
  const premature = await call('exam_decide', {decides: {s1: {kind: 'Advance'}}, timeout: 0});
  assert.equal(premature.status, 'failed');
  assert.match(premature.decisions[0].error, /等待预热会话 warmup/);

  // 派发预热队列并完成 -> 自动 fork s1/s2 并派发各自首问
  await call('exam_decide', {decides: {warmup: {kind: 'Advance'}}, timeout: 0});
  const warmupId = warmupEntry.sessionId;
  fake.completeTurn(warmupId);
  await tick(60);
  const wFinish = await call('exam_decide', {decides: {warmup: {kind: 'Advance'}}, timeout: 0});
  assert.equal(wFinish.decisions[0].progress, 'finished');
  assert.equal(wFinish.decisions[0].forked_sessions.length, 2);
  assert.deepEqual(wFinish.decisions[0].forked_sessions.map((f: any) => [f.session_name, f.progress, f.context.task_id]), [
    ['s1', 'dispatched', 'Q1'],
    ['s2', 'dispatched', 'Q1'],
  ]);
  assert.equal(fake.state.forks.length, 2);

  // 预热完成后新建 fork_from 会话应立即 fork
  const lateFork = await call('exam_create_sessions', {sessions: {s3: {connection: 'ic', fork_from: 'warmup'}}});
  assert.equal(lateFork.sessions[0].fork_from, 'warmup');
  assert.ok(lateFork.sessions[0].sessionId);

  const s1Id = wFinish.decisions[0].forked_sessions.find((f: any) => f.session_name === 's1').sessionId;
  const s2Id = wFinish.decisions[0].forked_sessions.find((f: any) => f.session_name === 's2').sessionId;

  // s2 先完成其 Q1 并收卷，避免在后续等待 s1 澄清的 320ms 窗口内抢先超时
  fake.completeTurn(s2Id);
  const s2Done = await call('exam_decide', {decides: {s2: {kind: 'Advance'}}, timeout: 0});
  assert.equal(s2Done.decisions[0].progress, 'finished');

  // s1 Q1 澄清：等待期间不计入单问超时；预设纯选 + 非预设 [] 自动记为不知道
  await tick(80);
  fake.emit(s1Id, 'user-questions/request', {
    questions: [
      {id: 'q0', question: '统计范围和四档都要给吗？', options: []},
      {id: 'q1', question: '未知告警是否另起一页？', options: []},
    ],
  });
  await tick(320); // 超过 250ms，但在 pending 阶段应暂停计时，不应触发 cancel
  assert.equal(fake.state.cancels.length, 0, '等待澄清期间不应计入超时时间');

  const clarWait = await call('exam_decide', {timeout: 0});
  const clarItem = clarWait.pending.find((p: any) => p.session_name === 's1' && p.kind === 'Clarification');
  assert.ok(clarItem);
  assert.equal(clarItem.presets.length, 2);
  assert.ok(!JSON.stringify(clarItem).includes('保密评分点'));

  // 拒绝无效或非纯选择题的澄清回答
  const badStr = await call('exam_decide', {
    decides: {s1: {kind: 'AnswerClarificationRequest', items: [{item_id: clarItem.item_id, answers: {q0: ['p99'], q1: []}}]}},
    timeout: 0,
  });
  assert.equal(badStr.status, 'failed');
  assert.match(badStr.decisions[0].error, /无效的预设 ID/);

  const clarOk = await call('exam_decide', {
    decides: {s1: {kind: 'AnswerClarificationRequest', items: [{item_id: clarItem.item_id, answers: {q0: ['p0', 'p1'], q1: []}}]}},
    timeout: 0,
  });
  assert.equal(clarOk.decisions[0].status, 'accepted');
  const delivered = fake.state.results.at(-1)!.value as {answers: {id: string; custom: string}[]};
  assert.equal(delivered.answers[0].custom, '不含今天\n都要');
  assert.equal(delivered.answers[1].custom, UNKNOWN_CLARIFICATION_REPLY);

  // s1 Q1 正常完成
  fake.completeTurn(s1Id);

  // s1 推进到 Q2 并触发 250ms 单问超时 -> 自动 cancel -> 返回 TimedOut -> Advance 进入 Q3
  const adv2 = await call('exam_decide', {decides: {s1: {kind: 'Advance'}}, timeout: 0});
  assert.equal(adv2.decisions[0].status, 'accepted', JSON.stringify(adv2));
  const s1AfterTimeout = await call('exam_decide', {timeout: 2});
  assert.ok(fake.state.cancels.includes(s1Id), `超时后应自动调用 session/cancel: cancels=${JSON.stringify(fake.state.cancels)} adv2=${JSON.stringify(adv2)} s1AfterTimeout=${JSON.stringify(s1AfterTimeout)}`);
  const timedOutItem = s1AfterTimeout.pending.find((p: any) => p.session_name === 's1' && p.kind === 'TimedOut');
  assert.ok(timedOutItem, JSON.stringify(s1AfterTimeout));
  assert.ok(timedOutItem.timeout_seconds > 0);

  // 推进 s1 到 Q3 并完成
  const advQ3 = await call('exam_decide', {decides: {s1: {kind: 'Advance'}}, timeout: 0});
  assert.equal(advQ3.decisions[0].context.task_id, 'Q3');
  fake.completeTurn(s1Id);
  const waitQ3Done = await call('exam_decide', {timeout: 1});
  assert.ok(waitQ3Done.pending.some((p: any) => p.session_name === 's1' && p.kind === 'Completed'));
  await call('exam_decide', {decides: {s1: {kind: 'Advance'}}, timeout: 0});

  // 报告默认跳过预热源 warmup（含 Q1, Q2 超时, Q3, s2:Q1 共 4 问，s3 无题为 0 行），包含未预设澄清表
  const reportRes = await call('exam_report', {});
  assert.equal(reportRes.questions, 4, JSON.stringify(reportRes));
  assert.equal(reportRes.incomplete_questions, 1, JSON.stringify(reportRes));
  const reportMd = readFileSync(reportRes.path, 'utf8');
  assert.ok(!reportMd.includes('warmup:'), '报告应默认排除预热源会话');
  assert.match(reportMd, /\| s1:1 \| Q2 \| 报表 \| .* \| 超时 \| 5 \|/);
  assert.match(reportMd, /## 未预设澄清请求/);
  assert.match(reportMd, /\| s1:0 \| Q1 \| 未知告警是否另起一页？ \| 1 \|/);

  // 3. 会话仍在作答中（未结束）时也能生成报告
  const runningSess = await call('exam_create_sessions', {sessions: {s4: {connection: 'ic'}}});
  assert.ok(!runningSess.sessions[0].error);
  await call('exam_enqueue_tasks', {s4: [{name: 'Q1', path: 'q1.md'}, {name: 'Q3', path: 'q3.md'}]});
  const s4Id = runningSess.sessions[0].sessionId;
  await call('exam_decide', {decides: {s4: {kind: 'Advance'}}, timeout: 0});
  fake.completeTurn(s4Id);
  await tick(60);
  await call('exam_decide', {decides: {s4: {kind: 'Advance'}}, timeout: 0});
  // Q3 仍处于 running，直接出报告不应报错
  const midReport = await call('exam_report', {sessions: ['s4']});
  assert.equal(midReport.questions, 2, JSON.stringify(midReport));
  assert.equal(midReport.incomplete_questions, 1, JSON.stringify(midReport));
  const midMd = readFileSync(midReport.path, 'utf8');
  assert.match(midMd, /\| 合计 \| 1 \| 1 \|/);
  assert.match(midMd, /\| s4:1 \| Q3 \| 问数 \| .* \| 未完成 \| 5 \|/);
  assert.match(midMd, /作答未结束（缺少结束记录）/);

  // 4. 直接验证异常中止、被取消、缺结束记录不串位、缺派发记录、基准剔除未完成问、显式判定覆盖、无 scoring 状态列
  {
    const scoringProfile = {
      version: 1,
      stages: [{name: '作答'}],
      scoring: {
        incorrect: 5,
        bonus: 1,
        cap: 4.5,
        rules: [{metric: 'durationRatio' as const, bands: [{gt: 2, points: 2.5}]}],
      },
    };
    const mkQ = (index: number, id: string, type = '问数') => ({
      task_index: index, task_id: id, question_number: 0, question_count: 1, question_type: type, text: id,
    });
    const events = [
      // Q_OK: 10s
      {seq: 1, time: 0, type: 'turn/start', data: {}},
      {seq: 2, time: 0, type: 'user/message', data: {source: {rpcId: 'r-ok'}}},
      {seq: 3, time: 10_000, type: 'turn/end', data: {reason: {kind: 'completed'}}},
      // Q_ERR: 100s error（若混入均值会把 10s 基线拉高，使 10s 看起来远低于均值）
      {seq: 4, time: 11_000, type: 'turn/start', data: {}},
      {seq: 5, time: 11_000, type: 'user/message', data: {source: {rpcId: 'r-err'}}},
      {seq: 6, time: 111_000, type: 'turn/end', data: {reason: {kind: 'error', error: {code: 'TRANSPORT', message: 'DeepSeek Messages transport failed'}}}},
      // Q_CANCEL: 2s canceled
      {seq: 7, time: 112_000, type: 'turn/start', data: {}},
      {seq: 8, time: 112_000, type: 'user/message', data: {source: {rpcId: 'r-cancel'}}},
      {seq: 9, time: 114_000, type: 'turn/end', data: {reason: {kind: 'canceled'}}},
      // Q_NO_END: 缺少 turn/end，后面紧跟 Q_AFTER，不得偷取 Q_AFTER 的 turn/end
      {seq: 10, time: 115_000, type: 'turn/start', data: {}},
      {seq: 11, time: 115_000, type: 'user/message', data: {source: {rpcId: 'r-no-end'}}},
      {seq: 12, time: 118_000, type: 'tool/call', data: {callId: 'c-no-end', name: 'read', arguments: '{}'}},
      // Q_AFTER: 10s completed
      {seq: 13, time: 120_000, type: 'turn/start', data: {}},
      {seq: 14, time: 120_000, type: 'user/message', data: {source: {rpcId: 'r-after'}}},
      {seq: 15, time: 130_000, type: 'turn/end', data: {reason: {kind: 'completed'}}},
    ];
    const dispatches = [
      {question: mkQ(0, 'Q_OK'), after: 0, requestId: 'r-ok'},
      {question: mkQ(1, 'Q_MISSING'), after: 3, requestId: 'r-missing'},
      {question: mkQ(2, 'Q_ERR'), after: 3, requestId: 'r-err'},
      {question: mkQ(3, 'Q_CANCEL'), after: 6, requestId: 'r-cancel'},
      {question: mkQ(4, 'Q_NO_END'), after: 9, requestId: 'r-no-end'},
      {question: mkQ(5, 'Q_AFTER'), after: 11, requestId: 'r-after'},
    ];
    const rows = measureQuestions(events, dispatches, scoringProfile).map(r => ({...r, session: 's'}));
    assert.equal(rows.length, 6);
    assert.deepEqual(rows.map(r => [r.task_id, r.outcome, r.total_ms]), [
      ['Q_OK', 'completed', 10_000],
      ['Q_MISSING', 'incomplete', 0],
      ['Q_ERR', 'error', 100_000],
      ['Q_CANCEL', 'canceled', 2_000],
      ['Q_NO_END', 'incomplete', 3_000],
      ['Q_AFTER', 'completed', 10_000],
    ]);
    assert.equal(rows[1].abnormal_reason, '轨迹缺少派发记录');
    assert.equal(rows[2].abnormal_reason, '作答异常中止（TRANSPORT: DeepSeek Messages transport failed）');
    assert.equal(rows[3].abnormal_reason, '作答被取消');
    assert.equal(rows[4].abnormal_reason, '作答未结束（缺少结束记录）');

    const md = renderReport(rows, scoringProfile, 'profile.json');
    assert.match(md, /\| 合计 \| 2 \| 4 \|/);
    assert.match(md, /\| s:1 \| Q_MISSING \| 问数 \| 0\.0s \| .* \| 未完成 \| 5 \|/);
    assert.match(md, /\| s:2 \| Q_ERR \| 问数 \| 100\.0s \| .* \| 异常中止 \| 5 \|/);
    assert.match(md, /\| s:3 \| Q_CANCEL \| 问数 \| 2\.0s \| .* \| 已取消 \| 5 \|/);
    assert.match(md, /\| s:4 \| Q_NO_END \| 问数 \| 3\.0s \| .* \| 未完成 \| 5 \|/);
    // 基准均值仅统计已完成的 Q_OK(10s) 和 Q_AFTER(10s) => 10s，因此 Q_ERR(100s) 的比值应为 10.00
    assert.match(md, /\| s:2 \| Q_ERR \| 异常中止 \| 5 \| 10\.00 \| 作答异常中止（TRANSPORT: DeepSeek Messages transport failed） \|/);

    // 显式 assessments 可覆盖异常问判定与理由
    const override = new Map<string, Assessment>([
      [questionKey('s', 2, 0), {verdict: 'incomplete', reason: '人工复核：网关瞬时断连'}],
    ]);
    const overrideMd = renderReport(rows, scoringProfile, 'profile.json', override);
    assert.match(overrideMd, /\| s:2 \| Q_ERR \| 未完整交付 \| 5 \| 10\.00 \| 人工复核：网关瞬时断连 \|/);

    // 无 scoring 配置时，有未完成问则追加「状态」与「说明」列
    const plainMd = renderReport(rows, {version: 1, stages: [{name: '作答'}]});
    assert.match(plainMd, /\| 队列位置 \| 题号 \| 题型 \| 非等待用时 \| 作答 \| 状态 \| 说明 \|/);
    assert.match(plainMd, /\| s:0 \| Q_OK \| 问数 \| 10\.0s \| 10\.0s \(0 次调用\) \| 正常 \|  \|/);
    assert.match(plainMd, /\| s:2 \| Q_ERR \| 问数 \| 100\.0s \| .* \| 异常中止 \| 作答异常中止（TRANSPORT: DeepSeek Messages transport failed） \|/);
  }

  console.log('exam-workflow-test passed');
} finally {
  for (const fn of cleanups) fn();
  await fake.close();
  rmSync(workdir, {recursive: true, force: true});
}
