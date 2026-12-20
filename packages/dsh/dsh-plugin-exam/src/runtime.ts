import type {Profile} from './profile.ts';
import {measureQuestions, type Dispatch, type PlannedQuestion, type UnpresetClarification} from './report.ts';
import type {CandidatePort, PortEvent, PortQuestion} from './port.ts';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';

export const UNKNOWN_CLARIFICATION_REPLY = '这个我不清楚，需求方没有给补充说明，你自行决定并在结果里写明口径就行。';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type PendingQuestionItem = {kind: 'question'; questions: PortQuestion[]; eventId: string; context: Omit<PlannedQuestion, 'text'> | null};
type PendingApprovalItem = {kind: 'approval'; toolName: string; reason?: string; eventId: string; context: Omit<PlannedQuestion, 'text'> | null};
type PendingInputItem = PendingQuestionItem | PendingApprovalItem;

// 交给调用方看的形状：只暴露「是什么、要我决定什么」，不带投递用的内部字段。
function publicItem(item: {kind: 'question'; questions: PortQuestion[]} | {kind: 'approval'; toolName: string; reason?: string}) {
  if (item.kind === 'question') {
    return {
      kind: 'question' as const,
      questions: item.questions.map((q) => ({
        id: q.id,
        text: q.text,
        ...(q.options !== undefined ? {options: q.options} : {}),
        ...(q.multiSelect !== undefined ? {multiSelect: q.multiSelect} : {}),
      })),
    };
  }
  return {
    kind: 'approval' as const,
    toolName: item.toolName,
    ...(item.reason !== undefined ? {reason: item.reason} : {}),
  };
}

// ── 服务 ───────────────────────────────────────────────────────────────────────

function sessionHandler(state: Record<string, any>, cwd: string | null, port: CandidatePort, checkpoint?: () => void, getQuestionTimeoutMs?: () => number | undefined) {
  // 状态机：waiting_warmup / none → idle → running → pending → running → idle
  let sessionId = state.sessionId ?? null;
  let forkFrom: string | undefined = state.forkFrom;
  let phase = state.phase ?? (forkFrom ? 'waiting_warmup' : sessionId ? 'running' : 'none');
  // 所有阻塞型交互（澄清、审批）统一进这个队列，由考官逐条决定，工具不预设立场。
  const pendingInputs: PendingInputItem[] = [];
  const offered = new Map<string, string>();
  let seqAtTurnStart = state.seqAtTurnStart ?? -1;
  let lastReply = state.completed?.reply ?? '';
  let completed = state.completed;
  let question = state.question ?? null;
  let plan: PlannedQuestion[] = state.plan ?? [];
  let position = state.position ?? -1;
  const dispatches: Dispatch[] = state.dispatches ?? [];
  const unpresetClarifications: UnpresetClarification[] = state.unpresetClarifications ?? [];
  let queueFinished = state.queueFinished ?? false;
  let advancing = false;
  let context: Omit<PlannedQuestion, 'text'> | null = state.context ?? null;
  let unconfirmedPrompt: string | undefined = state.unconfirmedPrompt;
  let activeElapsedMs = state.activeElapsedMs ?? 0;
  let activeStartedAt: number | null = phase === 'running' ? performance.now() : null;
  let cancellingTimeout = false;
  function pauseTimer() {
    if (activeStartedAt !== null) {
      activeElapsedMs += Math.max(0, performance.now() - activeStartedAt);
      activeStartedAt = null;
    }
  }
  function resumeTimer() {
    if (activeStartedAt === null) activeStartedAt = performance.now();
  }
  function resetTimer(running = false) {
    activeElapsedMs = 0;
    activeStartedAt = running ? performance.now() : null;
  }
  function currentActiveMs() {
    return activeElapsedMs + (activeStartedAt !== null ? Math.max(0, performance.now() - activeStartedAt) : 0);
  }
  function currentPresets() {
    return plan[position]?.clarifications ?? [];
  }
  // 待办绑定当前订阅，重连后从驱动恢复，不能沿用旧 clientId 的待办。
  function snapshot() {
    return {sessionId, forkFrom, cwd, phase: phase === 'pending' ? 'running' : phase, seqAtTurnStart,
      question, plan, position, dispatches, unpresetClarifications, queueFinished, context, completed,
      unconfirmedPrompt, activeElapsedMs};
  }
  function questionContext(entry: PlannedQuestion): Omit<PlannedQuestion, 'text'> {
    const {task_index, task_id, task_path, question_number, question_count} = entry;
    return {task_index, task_id, question_number, question_count, ...(task_path ? {task_path} : {})};
  }
  const answering = new Set<PendingInputItem>();
  let lastReconcile = -Infinity;
  let reconciliation: Promise<void> | undefined;
  let sendingPrompt = false;
  let recovering = false;
  let inputRevision = 0;
  let generation = 0;
  // 事件流由驱动归一化后推入；断线时清空待办并转入对账。
  const onEvent = (event: PortEvent) => {
    inputRevision += 1;
    if (event.type === 'stream-broken') {
      pendingInputs.length = 0;
      if (phase === 'pending') {
        phase = 'running';
        recovering = true;
      }
      return;
    }
    if (phase === 'idle' || phase === 'waiting_warmup' || !sessionId) return;
    if (event.type === 'pending-cancelled') {
      const index = pendingInputs.findIndex(item => item.eventId === event.pendingId);
      if (index >= 0) pendingInputs.splice(index, 1);
      if (phase === 'pending' && !pendingInputs.length) {
        phase = 'running';
        resumeTimer();
      }
      return;
    }
    const existing = pendingInputs.find(item => item.eventId === event.pendingId);
    if (event.type === 'question-raised') {
      const details: PendingQuestionItem = {kind: 'question', questions: event.questions, context, eventId: event.pendingId};
      if (existing) Object.assign(existing, details);
      else pendingInputs.push(details);
    } else {
      const details: PendingApprovalItem = {kind: 'approval', toolName: event.toolName, reason: event.reason, context, eventId: event.pendingId};
      if (existing) Object.assign(existing, details);
      else pendingInputs.push(details);
    }
    recovering = false;
    pauseTimer();
    phase = 'pending';
  };
  let unsubscribe = () => {};
  function subscribe() {
    unsubscribe();
    if (sessionId) unsubscribe = port.subscribe(sessionId, onEvent);
  }
  subscribe();

  async function reconcile(timeoutMs: number) {
    if (reconciliation || cancellingTimeout || !sessionId) return reconciliation;
    const currentGeneration = generation;
    const observedInputRevision = inputRevision;
    lastReconcile = performance.now();
    reconciliation = (async () => {
      const result = await port.settle(sessionId, seqAtTurnStart, timeoutMs);
      if (currentGeneration !== generation || cancellingTimeout) return;
      if (result.phase === 'idle' && observedInputRevision === inputRevision) {
        pendingInputs.length = 0;
        recovering = false;
        pauseTimer();
        phase = 'idle';
        lastReply = result.reply ?? '';
        if (seqAtTurnStart >= 0 && state.acknowledged !== JSON.stringify([sessionId, seqAtTurnStart])) completed = {kind: 'completed', id: JSON.stringify([sessionId, seqAtTurnStart]), reply: lastReply, context};
      } else if (result.phase === 'pending' && observedInputRevision === inputRevision) {
        if (result.pending?.length) {
          for (const event of result.pending) onEvent(event);
          return;
        }
        if (pendingInputs.length) return;
        recovering = true;
        port.recoverPending?.(sessionId);
      }
    })();
    try { await reconciliation; } finally { reconciliation = undefined; }
  }

  async function triggerTimeout() {
    if (cancellingTimeout || !sessionId || phase !== 'running') return;
    const limitMs = getQuestionTimeoutMs?.();
    if (!limitMs || limitMs <= 0 || currentActiveMs() < limitMs) return;
    cancellingTimeout = true;
    pauseTimer();
    const elapsedMs = Math.round(activeElapsedMs);
    const currentGeneration = generation;
    try {
      await port.cancel?.(sessionId).catch(() => {});
      for (let i = 0; i < 4; i++) {
        if (currentGeneration !== generation) return;
        const settled = await port.settle(sessionId, seqAtTurnStart, 500).catch(() => null);
        if (settled?.phase === 'idle') {
          lastReply = settled.reply ?? lastReply;
          break;
        }
        await sleep(100);
      }
      if (currentGeneration !== generation) return;
      pendingInputs.length = 0;
      offered.clear();
      recovering = false;
      phase = 'idle';
      const currentDispatch = dispatches.at(-1);
      if (currentDispatch) {
        currentDispatch.timedOut = true;
        currentDispatch.timedOutMs = elapsedMs;
      }
      if (seqAtTurnStart >= 0 && state.acknowledged !== JSON.stringify([sessionId, seqAtTurnStart])) {
        completed = {
          kind: 'timed_out',
          id: JSON.stringify([sessionId, seqAtTurnStart]),
          reply: lastReply,
          context,
          elapsed_ms: elapsedMs,
          timeout_seconds: Math.round(limitMs) / 1000,
        };
      }
    } finally {
      cancellingTimeout = false;
    }
  }

  async function waitSettled(timeoutMs: number) {
    const deadline = performance.now() + timeoutMs;
    const currentGeneration = generation;
    for (;;) {
      if (currentGeneration !== generation) return { status: 'aborted' };
      if (pendingInputs.length) {
        for (const item of pendingInputs) {
          if (!pendingInputs.some(candidate => candidate.eventId === offered.get(item.kind))) offered.set(item.kind, item.eventId);
        }
        const items = pendingInputs.filter(item => offered.get(item.kind) === item.eventId);
        return { status: 'pending', items: items.map(publicItem) };
      }
      if (phase === 'idle') return { status: 'done', reply: lastReply };
      if (!sessionId) throw Error('还没有会话，先 new-session');
      const limitMs = getQuestionTimeoutMs?.();
      if (phase === 'running' && !sendingPrompt && limitMs && limitMs > 0 && currentActiveMs() >= limitMs) {
        await triggerTimeout();
        continue;
      }
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        if (recovering) throw Error('宿主仍在等待介入，待办详情尚未恢复，可用 wait 重试');
        return { status: 'waiting' };
      }
      const untilTimeout = limitMs && limitMs > 0 && phase === 'running'
        ? Math.max(0, limitMs - currentActiveMs())
        : remaining;
      if (!sendingPrompt && performance.now() - lastReconcile >= 10_000) {
        await reconcile(Math.ceil(Math.min(1000, remaining, untilTimeout)));
      } else {
        await sleep(Math.min(250, remaining, untilTimeout || 50));
      }
    }
  }

  const answerPending = async (item: PendingQuestionItem, byQuestion: Record<string, string[]>, next?: PlannedQuestion) => {
    if (!item) throw new Error('当前没有待澄清的问题');
    const currentGeneration = generation;
    const presets = currentPresets();
    const presetMap = new Map(presets.map(preset => [preset.id, preset]));
    const stagedUnpreset: UnpresetClarification[] = [];
    const now = Date.now();
    const answers = Object.fromEntries(item.questions.map(q => {
      const picked = byQuestion[q.id] ?? [];
      if (picked.length === 0) {
        stagedUnpreset.push({
          task_index: context?.task_index ?? Math.max(0, position),
          task_id: context?.task_id ?? (question ?? ''),
          question_number: context?.question_number ?? 0,
          question_id: q.id,
          question_text: q.text,
          ...(q.options?.length ? {options: q.options} : {}),
          time: now,
        });
        return [q.id, UNKNOWN_CLARIFICATION_REPLY];
      }
      return [q.id, picked.map(id => presetMap.get(id)!.answer).join('\n')];
    }));
    if (next) {
      const last = item.questions.at(-1)!;
      answers[last.id] = [answers[last.id], next.text].filter(Boolean).join('\n\n');
    }
    const previousContext = context;
    const nextContext = next ? questionContext(next) : null;
    if (next) context = nextContext;
    try {
      await port.answerQuestion(sessionId, item.eventId, answers);
      const index = pendingInputs.indexOf(item);
      if (currentGeneration !== generation) throw Error('会话已更换');
      if (index >= 0) pendingInputs.splice(index, 1);
      offered.delete(item.kind);
      unpresetClarifications.push(...stagedUnpreset);
      lastReconcile = -Infinity;
      phase = pendingInputs.length ? 'pending' : 'running';
      if (next) {
        dispatches.push({question: next, after: seqAtTurnStart, answers: item.questions.map(q => ({id: q.id, custom: answers[q.id]}))});
        position += 1;
        resetTimer(phase === 'running');
      } else if (phase === 'running') {
        resumeTimer();
      }
    } catch (error) {
      if (next) {
        for (const pending of pendingInputs) {
          if (pending.context === nextContext) pending.context = previousContext;
        }
        context = previousContext;
      }
      throw error;
    }
  };

  // 审批结论交给驱动按框架词表编码。
  async function answerApproval(item: PendingApprovalItem, decision: string) {
    if (decision !== 'allow' && decision !== 'reject') throw new Error('approve 需要 allow 或 reject');
    if (!item) throw new Error('当前没有待审批的请求');
    const currentGeneration = generation;
    await port.answerApproval(sessionId, item.eventId, decision);
    const index = pendingInputs.indexOf(item);
    if (currentGeneration !== generation) throw Error('会话已更换');
    if (index >= 0) pendingInputs.splice(index, 1);
    offered.delete(item.kind);
    phase = pendingInputs.length ? 'pending' : 'running';
    if (phase === 'running') resumeTimer();
    lastReconcile = -Infinity;
  }

  function nextItems() {
    const pending = pendingInputs.filter(item => !answering.has(item));
    if (pending.length) {
      const presented = new Set();
      const presets = currentPresets().map(({id, label}) => ({id, text: label}));
      return pending.map(item => {
        if (!presented.has(item.kind)) offered.set(item.kind, item.eventId);
        presented.add(item.kind);
        return {
          ...publicItem(item),
          ...(item.kind === 'question' ? {presets} : {}),
          id: String(item.eventId),
          question,
          context: item.context ?? null,
        };
      });
    }
    if (completed) return [{...completed, question}];
    if (sessionId && !unconfirmedPrompt && phase === 'running' && !sendingPrompt && !answering.size && !cancellingTimeout) {
      const limitMs = getQuestionTimeoutMs?.();
      if (limitMs && limitMs > 0 && currentActiveMs() >= limitMs) {
        void triggerTimeout().catch(() => {});
        return [];
      }
      if (performance.now() - lastReconcile >= 10_000) {
        void reconcile(1000).catch(() => {});
      }
    }
    return [];
  }

  async function answer<K extends PendingInputItem['kind']>(
    kind: K,
    itemId: string | undefined | null,
    sendAnswer: (item: Extract<PendingInputItem, {kind: K}>) => Promise<void>,
  ) {
    const item = pendingInputs.find((candidate): candidate is Extract<PendingInputItem, {kind: K}> => candidate.kind === kind &&
      (itemId === undefined ? candidate.eventId === offered.get(kind) : String(candidate.eventId) === itemId));
    if (!item) throw Error('待办已失效或尚未呈现');
    if (answering.has(item)) throw Error('正在投递这项决策');
    answering.add(item);
    try { await sendAnswer(item); } finally { answering.delete(item); }
  }

  let creating = false;
  function deliverPrompt(requestId: string, text: string) {
    return port.sendPrompt(sessionId, requestId, text);
  }

  const handle = async (method: string, path: string, payload: Record<string, any> = {}): Promise<{code: number; body: Record<string, any>}> => {
    const send = (code: number, body: Record<string, any>) => ({code, body});
    const read = <T>(callback: (payload: Record<string, any>) => T) => callback(payload);
    const finish = async (defer: boolean | undefined, timeoutSeconds: number | undefined) => send(200, defer
      ? {status: 'accepted'}
      : await waitSettled(Math.max(5, Number(timeoutSeconds ?? 180)) * 1000));

    if (method === 'POST' && path === '/defer-fork') {
      const source = typeof payload.forkFrom === 'string' ? payload.forkFrom.trim() : '';
      if (!source) return send(400, {error: 'fork_from 需要源会话名'});
      if (sessionId) return send(409, {error: '会话已创建'});
      forkFrom = source;
      phase = 'waiting_warmup';
      return send(200, {sessionId: null, cwd: null, fork_from: forkFrom, phase});
    }

    if (method === 'POST' && path === '/fork-session') {
      if (!port.forkSession) return send(400, {error: '当前考生驱动不支持 session/fork'});
      const sourceSessionId = typeof payload.sourceSessionId === 'string' ? payload.sourceSessionId : '';
      if (!sourceSessionId) return send(400, {error: '缺少预热源会话 ID'});
      if (creating) return send(409, {error: '正在创建会话'});
      creating = true;
      try {
        const created = await port.forkSession(sourceSessionId, {
          title: typeof payload.title === 'string' ? payload.title : undefined,
        });
        materializeFork({
          sessionId: created.sessionId,
          cwd: created.workspace ?? cwd ?? null,
          cursor: created.cursor,
        });
        const reply: Record<string, unknown> = {
          sessionId: created.sessionId,
          cwd,
          ...(typeof payload.forkFrom === 'string' ? {fork_from: payload.forkFrom} : {}),
        };
        if (created.title !== undefined) reply.title = created.title;
        if (created.title_error !== undefined) reply.title_error = created.title_error;
        return send(200, reply);
      } catch (error) {
        return send(409, {error: String((error as Error)?.message ?? error)});
      } finally {
        creating = false;
      }
    }

    if (method === 'POST' && path === '/enqueue-tasks') {
      const additions = payload.plan as PlannedQuestion[];
      const offset = (plan.at(-1)?.task_index ?? -1) + 1;
      plan.push(...additions.map(entry => ({...entry, task_index: offset + entry.task_index})));
      return send(200, {queued: additions.filter(entry => entry.question_number === 0).length});
    }

    if (method === 'POST' && path === '/advance') {
      if (phase === 'waiting_warmup') return send(409, {error: '等待预热会话 ' + forkFrom + ' 完成后自动 fork 并派发'});
      if (!plan.length) return send(409, {error: '会话没有任务清单'});
      if (advancing || sendingPrompt || answering.size || cancellingTimeout) return send(409, {error: '会话正在处理决策'});
      advancing = true;
      try {
        if (sessionId && (phase === 'running' || phase === 'pending') && !pendingInputs.length && !unconfirmedPrompt) {
          await reconcile(1000);
        }
        if (!unconfirmedPrompt && (pendingInputs.length || phase !== 'idle' || (position >= 0 && !completed && !queueFinished))) {
          return send(409, {error: '当前轮次尚未完成'});
        }
        const next = plan[position + 1];
        if (!next) {
          completed = undefined;
          queueFinished = true;
          return send(200, {status: 'accepted', progress: {progress: 'finished'}});
        }

        const requestId = unconfirmedPrompt ?? randomUUID();
        const reply = await handle('POST', '/ask', {
          defer: true, requestId, text: next.text,
          questionId: next.task_id, nextContext: questionContext(next),
        });
        if (reply.code >= 400) return reply;
        dispatches.push({question: next, after: seqAtTurnStart, requestId});
        position += 1;
        queueFinished = false;
        return send(200, {status: 'accepted', progress: {progress: 'dispatched', context}});
      } finally {
        advancing = false;
      }
    }

    if (method === 'POST' && path === '/clarify') {
      const {items, advance} = payload as {items?: {item_id: string; answers: Record<string, unknown>}[]; advance?: boolean};
      if (advancing || answering.size || cancellingTimeout) return send(409, {error: '会话正在处理决策'});
      const ids = Array.isArray(items) ? items.map(entry => entry.item_id) : [];
      if (!ids.length || new Set(ids).size !== ids.length ||
          ids.some(id => !pendingInputs.some(item => item.kind === 'question' && String(item.eventId) === id))) {
        return send(409, {error: '请使用不同的有效澄清待办 ID'});
      }
      const presets = currentPresets();
      const presetIds = new Set(presets.map(preset => preset.id));
      for (const entry of items!) {
        const pending = pendingInputs.find((item): item is PendingQuestionItem => item.kind === 'question' && String(item.eventId) === entry.item_id)!;
        if (!entry.answers || Object.keys(entry.answers).length !== pending.questions.length) {
          return send(400, {error: 'answers 须包含该待办下每个问题的预设 ID 数组'});
        }
        for (const q of pending.questions) {
          if (!Object.hasOwn(entry.answers, q.id)) {
            return send(400, {error: 'answers 须包含该待办下每个问题的预设 ID 数组'});
          }
          const picked = entry.answers[q.id];
          if (!Array.isArray(picked) || picked.some(id => typeof id !== 'string')) {
            return send(400, {error: `问题 ${q.id} 的 answers 须为预设 ID 字符串数组（0..N 个）`});
          }
          if (new Set(picked).size !== picked.length) {
            return send(400, {error: `问题 ${q.id} 包含重复的预设 ID`});
          }
          const unknown = picked.find(id => !presetIds.has(id));
          if (unknown !== undefined) {
            const available = presets.length ? presets.map(p => p.id).join(', ') : '无预设（请传 []）';
            return send(400, {error: `问题 ${q.id} 选择了无效的预设 ID ${unknown}；可用预设：${available}`});
          }
        }
      }
      const next = advance === true ? plan[position + 1] : undefined;
      if (advance === true && (!next || next.task_index !== plan[position]?.task_index || pendingInputs.length !== items!.length)) {
        return send(409, {error: '续问须回答当前全部待办，且任务还有下一问'});
      }
      advancing = true;
      try {
        for (const [index, entry] of items!.entries()) {
          await answer('question', entry.item_id, item =>
            answerPending(item, entry.answers as Record<string, string[]>, index === items!.length - 1 ? next : undefined));
        }
        return send(200, {status: 'accepted'});
      } catch (error) {
        return send(409, {error: error instanceof Error ? error.message : String(error)});
      } finally {
        advancing = false;
      }
    }

    if (method === 'GET' && path === '/report') {
      const snapshot = [...dispatches];
      if (!snapshot.length || !sessionId) return send(200, {rows: [], unpreset_clarifications: unpresetClarifications});
      if (!advancing && !sendingPrompt && !cancellingTimeout && (phase === 'running' || phase === 'pending')) {
        await reconcile(1000).catch(() => {});
      }
      const after = snapshot[0].after;
      const events = await port.timeline(sessionId, after);
      return send(200, {
        rows: measureQuestions(events, snapshot, payload.profile as Profile),
        unpreset_clarifications: unpresetClarifications,
      });
    }

    if (method === 'GET' && path === '/state') {
      return send(200, {sessionId: sessionId ?? null, cwd, fork_from: forkFrom ?? null, finished: queueFinished && phase === 'idle', phase, pending: pendingInputs.map(publicItem)});
    }

    if (method === 'POST' && path === '/approve') {
      return read(async ({ decision, timeoutSeconds, defer, itemId }) => {
        try {
          if (decision !== 'allow' && decision !== 'reject') return send(400, { error: 'approve 需要 allow 或 reject' });
          await answer('approval', itemId, item => answerApproval(item, decision));
          return await finish(defer, timeoutSeconds);
        } catch (error) { return send(409, { error: error instanceof Error ? error.message : String(error) }); }
      });
    }

    if (method === 'POST' && path === '/new-session') {
      return read(async ({cwd: requestedCwd, title, agentPreset}) => {
        if (creating) return send(409, {error: '正在创建会话'});
        creating = true;
        try {
          const directory = requestedCwd === undefined ? cwd : resolveWorkspace(requestedCwd);
          const created = await port.createSession({title, agentPreset, cwd: directory});
          cwd = created.workspace ?? directory;
          forkFrom = undefined;
          sessionId = created.sessionId;          // 放弃旧会话
          generation += 1;                        // 旧一轮的等待一并作废
          offered.clear();
          pendingInputs.length = 0; phase = 'idle'; seqAtTurnStart = -1; lastReply = '';
          completed = undefined; question = null; context = null;
          plan = []; position = -1; queueFinished = false; unconfirmedPrompt = undefined;
          resetTimer(false);
          recovering = false; lastReconcile = -Infinity;
          unsubscribe();
          subscribe();
          // 回执只带有值的字段：NextAgent 不支持改标题，DSH 改标题失败时不带 title。
          const reply: Record<string, unknown> = {sessionId, cwd};
          if (created.title !== undefined) reply.title = created.title;
          if (created.title_error !== undefined) reply.title_error = created.title_error;
          return send(200, reply);
        } catch (error) { return send(409, {error: error instanceof Error ? error.message : String(error)}); }
        finally { creating = false; }
      });
    }

    if (method === 'POST' && path === '/ask') {
      return read(async ({ text, timeoutSeconds, defer, questionId, requestId, nextContext }) => {
        try {
          if (!sessionId) throw new Error('还没有会话；先 new-session');
          if (unconfirmedPrompt) {
            if (requestId !== unconfirmedPrompt || sendingPrompt) throw Error('请重试上一次 Advance');
            sendingPrompt = true;
            try {
              await deliverPrompt(requestId, text);
              unconfirmedPrompt = undefined;
              return await finish(defer, timeoutSeconds);
            } finally {
              sendingPrompt = false;
            }
          }
          const previousGeneration = generation;
          if (phase === 'running' && !pendingInputs.length && !sendingPrompt) await reconcile(1000);
          if (previousGeneration !== generation) throw Error('会话或轮次已更换');
          if (phase !== 'idle' || sendingPrompt || pendingInputs.length) {
            const blocked = pendingInputs.length
              ? pendingInputs.map(i => i.kind === 'approval' ? `等待审批 ${i.toolName}` : '等待澄清').join(' / ')
              : '考生作答中';
            throw new Error(`当前不能发问（${blocked}）`);
          }
          if (!text?.trim()) throw new Error('ask 需要文本');
          if (plan.length && (position >= 0 || advancing) && !requestId) throw Error('任务清单须通过 Advance 推进');
          const previous = {completed, question, context, seqAtTurnStart, lastReply, phase};
          const currentGeneration = ++generation;
          const target = sessionId;
          sendingPrompt = true;
          try {
            const view = await port.snapshot(target);
            if (currentGeneration !== generation) throw Error('会话已更换');
            if (view.running) {
              phase = 'running';
              throw Error('当前会话仍有活动，请用 wait 查看');
            }
            completed = undefined;
            question = questionId ?? text.match(/^任务 ([A-Z0-9]+-\d+)：/)?.[1] ?? null;
            context = nextContext ?? null;
            seqAtTurnStart = view.cursor;
            phase = 'running';
            lastReply = '';
            lastReconcile = -Infinity;
            resetTimer(true);
            if (requestId) {
              unconfirmedPrompt = requestId;
              // 投递之前落盘，回执丢失时用同一 requestId 重试。
              checkpoint?.();
            }
            await deliverPrompt(requestId ?? randomUUID(), text);
            unconfirmedPrompt = undefined;
            if (currentGeneration !== generation) throw Error('会话已更换');
          } catch (error) {
            if (currentGeneration === generation && !unconfirmedPrompt) {
              ({completed, question, context, seqAtTurnStart, lastReply, phase} = previous);
              resetTimer(false);
            }
            throw error;
          } finally {
            sendingPrompt = false;
          }
          return await finish(defer, timeoutSeconds);
        } catch (error) { return send(409, { error: error instanceof Error ? error.message : String(error) }); }
      });
    }

    return send(404, { error: 'not found' });
  };
  function materializeFork(forked: {sessionId: string; cwd: string | null; cursor: number}) {
    cwd = forked.cwd;
    sessionId = forked.sessionId;
    generation += 1;
    offered.clear();
    pendingInputs.length = 0;
    phase = 'idle';
    seqAtTurnStart = forked.cursor;
    lastReply = '';
    completed = undefined;
    question = null;
    context = null;
    unconfirmedPrompt = undefined;
    resetTimer(false);
    recovering = false;
    lastReconcile = -Infinity;
    subscribe();
  }
  return {
    handle,
    nextItems,
    snapshot,
    materializeFork,
    created: () => Boolean(sessionId),
    exists: () => Boolean(sessionId || forkFrom),
    id: () => sessionId,
    waitingWarmupFor: () => (phase === 'waiting_warmup' ? forkFrom : undefined),
    forkSource: () => forkFrom,
    hasPlan: () => plan.length > 0,
    isFinished: () => queueFinished && phase === 'idle',
    close() { unsubscribe(); },
  };
}

export function resolveWorkspace(cwd: string) {
  if (typeof cwd !== 'string' || !cwd.trim()) throw Error('--cwd 需要工作区路径');
  return resolve(cwd);
}

export function sessionName(name: string) {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(name)) {
    throw Error('会话名须为 1–64 个字母、数字、下划线或连字符，且以字母或数字开头');
  }
  return name;
}

type SavedSession = ReturnType<ReturnType<typeof sessionHandler>['snapshot']>;
export type ExamState = {sessions: [string, SavedSession][]; followed: string[]};

export function createExamRuntime({port, defaultCwd, initial, checkpoint, questionTimeoutMs: initialTimeoutMs}: {
  port: CandidatePort; defaultCwd?: string; initial?: ExamState; checkpoint?: () => void; questionTimeoutMs?: number;
}) {
  let closed = false;
  let questionTimeoutMs = initialTimeoutMs;
  const sessions = new Map<string, ReturnType<typeof sessionHandler>>();
  const followed = new Set<string>();

  function getSession(name: string, create = false, initialState?: {cwd?: string | null; sessionId?: string; phase?: string; seqAtTurnStart?: number}) {
    sessionName(name);
    let session = sessions.get(name);
    if (!create && !session?.exists()) throw Error('会话不存在：' + name);
    if (!session) {
      session = sessionHandler(initialState ?? {}, initialState?.cwd ?? defaultCwd ?? null, port, checkpoint, () => questionTimeoutMs);
      sessions.set(name, session);
    }
    return session;
  }

  if (initial) {
    for (const [name, state] of initial.sessions) getSession(name, true, state);
    for (const name of initial.followed) {
      getSession(name);
      followed.add(name);
    }
  }

  async function dispatch(method: string, request: string, name: string | undefined, payload: {sessionId?: string; defer?: boolean; [key: string]: unknown} = {}, signal?: AbortSignal) {
    const url = new URL(request, 'http://localhost');
    const send = (body: Record<string, any>) => ({code: 200, body});
    try {
      if (method === 'POST' && ['/follow', '/unfollow'].includes(url.pathname)) {
        if (typeof name !== 'string') throw Error('需要具名会话');
        sessionName(name);
        const enabled = url.pathname === '/follow';
        if (enabled) getSession(name);
        if (enabled) followed.add(name);
        else followed.delete(name);
        return send({status: 'accepted'});
      }
      if (method === 'POST' && url.pathname === '/attach') {
        if (typeof name !== 'string') throw Error('需要具名会话');
        sessionName(name);
        const {sessionId} = payload;
        if (typeof sessionId !== 'string' || !sessionId.trim()) throw Error('需要考生会话 ID');
        if (closed) throw Error('考官连接已关闭');
        if (sessions.has(name)) throw Error('会话名已存在：' + name);
        if ([...sessions.values()].some(session => session.id() === sessionId)) throw Error('该考生会话已接入');
        const view = await port.attachSession(sessionId);
        getSession(name, true, {sessionId, cwd: view.workspace ?? null, phase: view.phase, seqAtTurnStart: view.phase === 'running' ? view.cursor : -1});
        return send({name, sessionId, cwd: view.workspace ?? null, phase: view.phase});
      }
      if (method === 'GET' && url.pathname === '/sessions') {
        const warmupSources = new Set([...sessions.values()].map(session => session.forkSource()).filter(Boolean));
        const entries = await Promise.all([...sessions].filter(([, session]) => session.exists()).map(async ([name, session]) => {
          const {body} = await session.handle('GET', '/state', {});
          return {
            name,
            sessionId: body.sessionId,
            cwd: body.cwd,
            phase: body.phase,
            fork_from: body.fork_from ?? null,
            is_warmup_source: warmupSources.has(name),
            followed: followed.has(name),
          };
        }));
        return send({sessions: entries});
      }
      if (typeof name !== 'string') throw Error('需要具名会话');
      const session = getSession(name, method === 'POST' && ['/new-session', '/defer-fork', '/fork-session'].includes(url.pathname));
      const reply = await session.handle(method, url.pathname, payload);
      if (method === 'POST' && payload.defer === true && reply.body.status === 'accepted') {
        if (reply.body.progress?.progress === 'finished') followed.delete(name);
        else followed.add(name);
      }
      if (method === 'POST' && url.pathname === '/advance' && reply.code === 200 && reply.body.progress?.progress === 'finished') {
        const dependents = [...sessions.entries()].filter(([, candidate]) => candidate.waitingWarmupFor() === name);
        if (dependents.length) {
          if (!port.forkSession) throw Error('当前考生驱动不支持 session/fork');
          const parentId = session.id();
          const forked_sessions = await Promise.all(dependents.map(async ([childName, child]) => {
            try {
              const forked = await port.forkSession!(parentId, {title: childName}, signal);
              child.materializeFork({
                sessionId: forked.sessionId,
                cwd: forked.workspace ?? defaultCwd ?? null,
                cursor: forked.cursor,
              });
              if (child.hasPlan()) {
                const adv = await child.handle('POST', '/advance', {defer: true});
                if (adv.code < 400 && adv.body.status === 'accepted') {
                  if (adv.body.progress?.progress === 'finished') followed.delete(childName);
                  else followed.add(childName);
                  return {
                    session_name: childName,
                    sessionId: forked.sessionId,
                    ...adv.body.progress,
                    ...(forked.title_error ? {title_error: forked.title_error} : {}),
                  };
                }
                return {session_name: childName, sessionId: forked.sessionId, status: 'failed', error: adv.body.error ?? 'Advance failed'};
              }
              return {
                session_name: childName,
                sessionId: forked.sessionId,
                progress: 'forked',
                ...(forked.title_error ? {title_error: forked.title_error} : {}),
              };
            } catch (error) {
              return {session_name: childName, status: 'failed', error: String((error as Error)?.message ?? error)};
            }
          }));
          return {
            ...reply,
            body: {
              ...reply.body,
              progress: {
                ...reply.body.progress,
                forked_sessions,
              },
            },
          };
        }
      }
      return reply;
    } catch (error) {
      return {code: 400, body: {error: error instanceof Error ? error.message : String(error)}};
    }
  }

  return {
    dispatch,
    port,
    setQuestionTimeout(ms: number | undefined) {
      questionTimeoutMs = ms;
    },
    snapshot(): ExamState {
      return {
        sessions: [...sessions].filter(([, session]) => session.exists()).map(([name, session]) => [name, session.snapshot()]),
        followed: [...followed],
      };
    },
    pending() {
      return {
        active: !closed && followed.size > 0,
        items: closed ? [] : [...followed].flatMap(session =>
          getSession(session).nextItems().map(item => ({...item, session}))),
      };
    },
    close() {
      closed = true;
      for (const session of sessions.values()) session.close();
      port.close();
    },
  };
}

type RuntimeItem = Record<string, any> & {session: string; id: string; kind: 'completed' | 'timed_out' | 'question' | 'approval'};

export async function waitForItems(timeout: number, snapshot: () => {active: boolean; items: RuntimeItem[]}, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const kindMap = {completed: 'Completed', timed_out: 'TimedOut', question: 'Clarification', approval: 'Approval'} as const;
  const response = (items: RuntimeItem[]) => ({
    status: 'item',
    pending: items.map(({session, id, kind, ...item}) => {
      const pending = {
        ...item, kind: kindMap[kind],
        session_name: session, item_id: id,
      };
      if (kind === 'timed_out') {
        return {
          ...pending,
          message: '本问作答已达时间上限并已自动中止，请调用 Advance 进入下一问。',
        };
      }
      if (kind !== 'question') return pending;
      const {task_id, task_path} = (item.context as {task_id?: string; task_path?: string} | null) ?? {};
      const task = task_id ? `题号 ${task_id}。` : '';
      const file = task_path ? `题目文件 ${task_path}。` : '';
      return {
        ...pending,
        message: `${task}${file}你是派单员，只对考生的每个问题从 presets 中选择 0 到多个匹配的预设 ID（字符串数组），不得自由发挥；无匹配预设时传空数组 []，系统会自动记录并回复不知道。`,
      };
    }),
  });
  const initial = snapshot();
  if (signal?.aborted) return {status: 'idle', pending: []};
  if (initial.items.length) return response(initial.items);
  const deadline = performance.now() + timeout * 1000;
  const seen = new Set<string>();
  let debounceLimit: number | undefined;
  let quietUntil: number | undefined;
  while (!signal?.aborted) {
    const {items, active} = snapshot();
    const now = performance.now();
    if (items.length) {
      debounceLimit ??= now + 1200;
      for (const item of items) {
        const key = JSON.stringify([item.connection, item.session, item.kind, item.id]);
        if (!seen.has(key)) {
          seen.add(key);
          quietUntil = now + 400;
        }
      }
      quietUntil ??= now + 400;
      const returnAt = Math.min(quietUntil, debounceLimit);
      if (now >= returnAt || now >= deadline) return response(items);
      await sleep(Math.min(100, returnAt - now));
    } else {
      if (!active || now >= deadline) return {status: 'idle', pending: []};
      debounceLimit = undefined;
      seen.clear();
      await sleep(Math.min(100, deadline - now));
    }
  }
  return {status: 'idle', pending: []};
}
