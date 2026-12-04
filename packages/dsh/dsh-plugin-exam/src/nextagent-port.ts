import type {CandidatePort, PortEvent, PortQuestion, PortSnapshot, PortTimelineEvent} from './port.ts';
import {randomUUID} from 'node:crypto';

// NextAgent 考生驱动。协议细节：<prefix>/api/v1 REST、sessions/:id/stream SSE 事件流、
// pending-inputs/:id/answer 回答待办、runs/:runId/events 分页拉取轨迹。
// 本期只支持 channel.auth.mode: none，不带凭据。

export class NextAgentPort implements CandidatePort {
  private readonly base: string;
  private readonly agentId?: string;
  /** 会话 → 最近一次请求的坐标。runId 用于拉轨迹，requestId 用于查摘要。 */
  private readonly runs = new Map<string, {requestId: string; runId: string}>();
  private readonly aborts = new Map<string, AbortController>();
  /** 待办 ID → 原始表单，回答时用它把文本映射回选项 value。 */
  private readonly forms = new Map<string, any[]>();

  constructor(options: {url: string; agentId?: string}) {
    this.base = options.url.replace(/\/+$/, '');
    this.agentId = options.agentId;
  }

  private headers(extra: Record<string, string> = {}) {
    return {'content-type': 'application/json', accept: 'application/json',
      ...(this.agentId ? {'x-agent-id': this.agentId} : {}), ...extra};
  }

  private async call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const timeout = AbortSignal.timeout(10_000);
    const res = await fetch(this.base + '/api/v1' + path, {
      method, signal: signal ? AbortSignal.any([signal, timeout]) : timeout, headers: this.headers(),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 401) throw new Error('NextAgent 考生要求认证，本期只支持 auth.mode: none');
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = undefined; }
    if (!res.ok) throw new Error(`NextAgent ${method} ${path} 失败（HTTP ${res.status}）：${json?.error?.message ?? text.slice(0, 200)}`);
    return json as T;
  }

  async createSession() {
    const created = await this.call<{sessionId: string}>('POST', '/sessions', {});
    this.runs.delete(created.sessionId);
    return {sessionId: created.sessionId, workspace: null};
  }

  async attachSession(sessionId: string) {
    const {activeRun} = await this.call<{activeRun: {requestId: string; runId: string} | null}>('GET', `/sessions/${sessionId}/active-run`);
    if (activeRun) this.runs.set(sessionId, activeRun);
    return {phase: activeRun ? 'running' as const : 'idle' as const, cursor: 0, workspace: null};
  }

  async snapshot(sessionId: string): Promise<PortSnapshot> {
    const {activeRun} = await this.call<{activeRun: {runId: string} | null}>('GET', `/sessions/${sessionId}/active-run`);
    return {running: Boolean(activeRun), cursor: 0};
  }

  async sendPrompt(sessionId: string, requestId: string, text: string) {
    // NextAgent 的幂等键由调用方给定；重试同一问时沿用同一 requestId。
    const accepted = await this.call<{runId: string}>('POST', `/sessions/${sessionId}/requests`, {inputText: text, idempotencyKey: requestId});
    this.runs.set(sessionId, {requestId, runId: accepted.runId});
  }

  subscribe(sessionId: string, sink: (event: PortEvent) => void) {
    const controller = new AbortController();
    this.aborts.set(sessionId, controller);
    let lastSeen: string | undefined;
    let stopped = false;
    const open = async () => {
      while (!stopped) {
        try {
          const query = lastSeen ? `?lastSeenSequence=${encodeURIComponent(lastSeen)}` : '';
          const timeout = AbortSignal.timeout(24 * 60 * 60 * 1000);
          const res = await fetch(`${this.base}/api/v1/sessions/${sessionId}/stream${query}`, {
            headers: this.headers({accept: 'text/event-stream'}), signal: AbortSignal.any([controller.signal, timeout]),
          });
          if (!res.ok || !res.body) throw new Error(`SSE HTTP ${res.status}`);
          // 手工解析 SSE：按空行分帧，取 data 行。
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          for (;;) {
            const {value, done} = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, {stream: true});
            let boundary;
            while ((boundary = buffer.indexOf('\n\n')) >= 0) {
              const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
              const data = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n');
              if (!data) continue;
              let envelope;
              try { envelope = JSON.parse(data); } catch { continue; }
              if (envelope.sequence !== undefined) lastSeen = String(envelope.sequence);
              for (const event of this.translate(sessionId, envelope)) sink(event);
            }
          }
        } catch (error) {
          if (stopped || controller.signal.aborted) return;
        }
        if (stopped) return;
        sink({type: 'stream-broken'});
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    };
    void open();
    return () => { stopped = true; controller.abort(); this.aborts.delete(sessionId); };
  }

  /** 把 NextAgent 时间线信封翻译为归一化事件。 */
  private translate(sessionId: string, envelope: any): PortEvent[] {
    const type = envelope.eventType;
    const payload = envelope.payload ?? {};
    if (type === 'USER_INPUT_REQUIRED') {
      if (payload.kind === 'AUTHORIZATION' || payload.kind === 'CONFIRMATION') {
        const source = payload.source ?? {};
        const interaction = payload.interaction?.content ?? {};
        return [{type: 'approval-raised', pendingId: String(payload.pendingInputId),
          toolName: String(source.capabilityId ?? interaction.capabilityName ?? 'unknown'),
          reason: String(interaction.prompt ?? '')}];
      }
      if (payload.kind === 'HUMAN_HANDOFF') {
        // 无法自动应答，按审批呈现并注明原因，交由考官人工处理。
        return [{type: 'approval-raised', pendingId: String(payload.pendingInputId), toolName: 'HUMAN_HANDOFF', reason: '考生请求转交人工处理，无法自动应答'}];
      }
      const raw = payload.interaction?.content?.questions ?? [];
      this.forms.set(String(payload.pendingInputId), raw);
      const questions: PortQuestion[] = raw.map((q: any, index: number) => ({
        id: `q${index}`, text: String(q.prompt ?? ''), options: (q.options ?? []).map((o: any) => String(o.label ?? o.value)), multiSelect: Boolean(q.multiple),
      }));
      return questions.length ? [{type: 'question-raised', pendingId: String(payload.pendingInputId), questions}] : [];
    }
    if (type === 'USER_INPUT_RECEIVED' || type === 'USER_INPUT_TIMEOUT' || type === 'USER_INPUT_CANCELED') {
      this.forms.delete(String(payload.pendingInputId));
      return [{type: 'pending-cancelled', pendingId: String(payload.pendingInputId)}];
    }
    return [];
  }

  async settle(sessionId: string, _cursor: number, _timeoutMs: number) {
    const run = this.runs.get(sessionId);
    if (!run) return {phase: 'idle' as const};
    const detail = await this.call<{status: string; activePendingInputs: {id: string}[]; terminalResult?: {content?: string}}>(
      'GET', `/sessions/${sessionId}/requests/${encodeURIComponent(run.requestId)}`);
    if (detail.activePendingInputs?.length) return {phase: 'pending' as const};
    if (detail.status === 'COMPLETED' || detail.status === 'FAILED' || detail.status === 'CANCELED' || detail.status === 'SUPERSEDED') {
      return {phase: 'idle' as const, reply: detail.terminalResult?.content ?? ''};
    }
    return {phase: 'running' as const};
  }

  async answerQuestion(sessionId: string, pendingId: string, answers: Record<string, string>) {
    // 回答时需要原始表单把文本映射回选项 value。
    const questions = this.forms.get(pendingId) ?? [];
    const values: string[][] = [];
    const kinds: string[] = [];
    for (const [index, question] of questions.entries()) {
      const text = answers[`q${index}`] ?? '';
      const option = (question.options ?? []).find((o: any) => o.label === text || o.value === text);
      if (option && question.options.length) { values.push([String(option.value)]); kinds.push('OPTION_SELECTION'); }
      else { values.push([text]); kinds.push('TEXT'); }
    }
    const body = values.length ? {answers: values, answerKinds: kinds} : {answers: Object.values(answers).map(text => [text])};
    await this.call('POST', `/sessions/${sessionId}/pending-inputs/${encodeURIComponent(pendingId)}/answer`, body);
  }

  async answerApproval(sessionId: string, pendingId: string, decision: 'allow' | 'reject') {
    await this.call('POST', `/sessions/${sessionId}/pending-inputs/${encodeURIComponent(pendingId)}/answer`,
      {answers: [[decision === 'allow' ? 'approve' : 'deny']], answerKinds: ['OPTION_SELECTION']});
  }

  async timeline(sessionId: string, after: number): Promise<PortTimelineEvent[]> {
    const run = this.runs.get(sessionId);
    if (!run) return [];
    const runId = run.runId;
    const events: PortTimelineEvent[] = [];
    let afterSequence = Math.max(0, after);
    for (;;) {
      const page = await this.call<{events: any[]; nextAfterSequence?: number}>(
        'GET', `/sessions/${sessionId}/runs/${encodeURIComponent(runId)}/events?afterSequence=${afterSequence}&limit=1000`);
      for (const envelope of page.events ?? []) {
        events.push(...this.toTimeline(sessionId, envelope));
      }
      if (page.nextAfterSequence === undefined) break;
      afterSequence = page.nextAfterSequence;
    }
    return events;
  }

  /** 把 NextAgent 信封映射为报告统计所需的 DSH 事件形状。 */
  /** 一个信封可以映射为零到多条 DSH 事件。 */
  private toTimeline(sessionId: string, envelope: any): PortTimelineEvent[] {
    const seq = Number(envelope.sequence ?? 0);
    const time = Number(envelope.createdAt ?? 0);
    const type = envelope.eventType;
    const payload = envelope.payload ?? {};
    if (type === 'REQUEST_ACCEPTED') {
      // 报告按 rpcId 定位派发点，并回看它之前的 turn/start 作为作答起点。
      // NextAgent 不公开幂等键，由驱动按会话记录的请求坐标补上。
      const requestId = this.runs.get(sessionId)?.requestId;
      return [
        {seq: seq - 0.5, time, type: 'turn/start', data: {turn: 1}},
        {seq, time, type: 'user/message', data: {source: {kind: 'user', rpcId: requestId}, role: 'user'}},
      ];
    }
    return [this.toTimelineOne(sessionId, envelope)];
  }

  private toTimelineOne(sessionId: string, envelope: any): PortTimelineEvent {
    const seq = Number(envelope.sequence ?? 0);
    const time = Number(envelope.createdAt ?? 0);
    const type = envelope.eventType;
    const payload = envelope.payload ?? {};
    if (type === 'REQUEST_ACCEPTED') {
      // 报告按 rpcId 定位派发点；NextAgent 不公开幂等键，由驱动按会话记录的请求坐标补上。
      const requestId = this.runs.get(sessionId)?.requestId;
      return {seq, time, type: 'user/message', data: {source: {kind: 'user', rpcId: requestId}, role: 'user'}};
    }
    if (type === 'CAPABILITY_STARTED') {
      const callId = String(payload.executionId ?? seq);
      return {seq, time, type: 'tool/call', data: {callId, name: String(payload.capabilityId ?? ''), arguments: JSON.stringify(payload.args ?? {})}};
    }
    if (type === 'CAPABILITY_COMPLETED') {
      const callId = String(payload.executionId ?? seq);
      return {seq, time, type: 'tool/result', data: {callId, message: {toolCallId: callId, isError: payload.error !== undefined,
        content: [{type: 'text', text: typeof payload.result === 'string' ? payload.result : JSON.stringify(payload.result ?? payload.error ?? '')}]}}};
    }
    if (type === 'USER_INPUT_REQUIRED') {
      return {seq, time, type: 'tool/call', data: {callId: String(payload.pendingInputId), name: 'ask_user_question', arguments: JSON.stringify({questions: payload.interaction?.content?.questions ?? []})}};
    }
    if (type === 'USER_INPUT_RECEIVED' || type === 'USER_INPUT_TIMEOUT' || type === 'USER_INPUT_CANCELED') {
      return {seq, time, type: 'tool/result', data: {callId: String(payload.pendingInputId), message: {toolCallId: String(payload.pendingInputId), content: [{type: 'text', text: ''}]}}};
    }
    if (type === 'REQUEST_COMPLETED' || type === 'REQUEST_CANCELED' || type === 'REQUEST_SUPERSEDED') {
      return {seq, time, type: 'turn/end', data: {reason: {kind: type === 'REQUEST_COMPLETED' ? 'completed' : 'canceled'}}};
    }
    return {seq, time, type: 'event', data: payload};
  }

  close() {
    for (const controller of this.aborts.values()) controller.abort();
    this.aborts.clear();
  }
}
