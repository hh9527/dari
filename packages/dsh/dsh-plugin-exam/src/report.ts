import {defaultProfile, type Boundary, type Profile} from './profile.ts';

export type ClarificationPreset = {
  id: string;
  label: string;
  answer: string;
};

export type UnpresetClarification = {
  task_index: number;
  task_id: string;
  question_number: number;
  question_id: string;
  question_text: string;
  options?: string[];
  time: number;
};

export type PlannedQuestion = {
  task_index: number;
  task_id: string;
  task_path?: string;
  question_number: number;
  question_count: number;
  question_type?: string;
  clarifications?: ClarificationPreset[];
  text: string;
};

export type Dispatch = {
  question: PlannedQuestion;
  after: number;
  requestId?: string;
  answers?: {id: string; custom: string}[];
  timedOut?: boolean;
  timedOutMs?: number;
};

type ToolCount = {calls: number; failures: number};

type Event = {seq: number; time: number; type: string; data: any};
const resultId = (event: Event) => event.data.message?.toolCallId ?? event.data.toolCallId;
const resultText = (event: Event) =>
  (event.data.message?.content ?? [])
    .filter((part: {type?: string; text?: string}) => part.type === 'text')
    .map((part: {text?: string}) => part.text ?? '')
    .join('');

function matchesAnswers(event: Event, expected: Dispatch['answers']) {
  if (!expected) return false;
  try {
    const {answers} = JSON.parse(resultText(event));
    return Array.isArray(answers) && answers.length === expected.length &&
      expected.every(item => answers.some((answer: {id?: unknown; custom?: unknown}) => answer.id === item.id && answer.custom === item.custom));
  } catch {
    return false;
  }
}

export type QuestionOutcome = 'completed' | 'timed_out' | 'error' | 'canceled' | 'incomplete';

function abnormalDetail(reason: any): {outcome: Exclude<QuestionOutcome, 'completed' | 'timed_out'>; reason: string} {
  if (reason?.kind === 'error') {
    const err = reason?.error;
    const detail = [err?.code, err?.message].filter((v): v is string => typeof v === 'string' && v.length > 0).join(': ');
    return {outcome: 'error', reason: detail ? `作答异常中止（${detail}）` : '作答异常中止'};
  }
  if (reason?.kind === 'canceled') return {outcome: 'canceled', reason: '作答被取消'};
  return {outcome: 'incomplete', reason: reason?.kind ? `作答未正常完成（${String(reason.kind)}）` : '作答未正常完成'};
}

export function measureQuestions(events: Event[], dispatches: Dispatch[], profile: Profile = defaultProfile) {
  const results = new Map(events.filter(event => event.type === 'tool/result').map(event => [resultId(event), event]));
  type WindowEntry =
    | {missing: true; dispatch: Dispatch}
    | {
      missing: false;
      question: PlannedQuestion;
      start: Event;
      startIndex: number;
      turnStartIndex: number;
      end?: Event;
      nextBoundaryIndex: number;
      includeEnd: boolean;
      timedOut: boolean;
      timedOutMs?: number;
    };
  const entries: WindowEntry[] = [];
  let previousStart = -1;
  let previousWindow: Extract<WindowEntry, {missing: false}> | undefined;
  for (const dispatch of dispatches) {
    const {question, after, requestId, answers} = dispatch;
    const start = events.findIndex((event, index) => index > previousStart && event.seq > after &&
      (requestId
        ? event.type === 'user/message' && event.data.source?.rpcId === requestId
        : event.type === 'tool/result' && matchesAnswers(event, answers)));
    if (start < 0) {
      entries.push({missing: true, dispatch});
      continue;
    }
    previousStart = start;
    const delivery = events[start];
    const turnStart = requestId
      ? (events.slice(0, start).findLast(event => event.seq > after && event.type === 'turn/start') ?? delivery)
      : delivery;
    const turnStartIndex = events.indexOf(turnStart);
    if (answers) {
      const call = events.find(event => event.type === 'tool/call' &&
        event.data.name === 'ask_user_question' && event.data.callId === resultId(delivery));
      if (call && previousWindow) {
        previousWindow.end = call;
        previousWindow.includeEnd = true;
      }
    }
    previousWindow = {
      missing: false,
      question,
      start: turnStart,
      startIndex: start,
      turnStartIndex,
      end: undefined,
      nextBoundaryIndex: events.length,
      includeEnd: false,
      timedOut: Boolean(dispatch.timedOut),
      timedOutMs: dispatch.timedOutMs,
    };
    entries.push(previousWindow);
  }

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry.missing) continue;
    let nextBoundaryIndex = events.length;
    for (let j = i + 1; j < entries.length; j += 1) {
      const next = entries[j];
      if (!next.missing) {
        nextBoundaryIndex = Math.min(next.turnStartIndex, next.startIndex);
        break;
      }
    }
    entry.nextBoundaryIndex = nextBoundaryIndex;
    if (!entry.includeEnd) {
      entry.end = events.slice(entry.startIndex + 1, nextBoundaryIndex).find(event => event.type === 'turn/end');
    }
  }

  return entries.flatMap(entry => {
    if (entry.missing) {
      const {dispatch} = entry;
      const {question} = dispatch;
      if (question.task_id === '_OPENING') return [];
      const timedOut = Boolean(dispatch.timedOut);
      return [{
        task_id: question.task_id, task_index: question.task_index,
        question_number: question.question_number, question_type: question.question_type ?? null,
        timed_out: timedOut,
        outcome: (timedOut ? 'timed_out' : 'incomplete') as QuestionOutcome,
        abnormal_reason: timedOut ? '单问超时中止（轨迹缺少派发记录）' : '轨迹缺少派发记录',
        total_ms: 0,
        phases: profile.stages.map(({name: stage}) => ({stage, ms: 0, tools: {} as Record<string, ToolCount>})),
      }];
    }
    const {question, start, startIndex, end, nextBoundaryIndex, includeEnd, timedOut, timedOutMs} = entry;
    if (question.task_id === '_OPENING') return [];
    let outcome: QuestionOutcome = 'completed';
    let abnormalReason: string | undefined;
    if (timedOut) {
      outcome = 'timed_out';
      abnormalReason = '单问超时中止';
    } else if (includeEnd) {
      outcome = 'completed';
    } else if (!end) {
      outcome = 'incomplete';
      abnormalReason = '作答未结束（缺少结束记录）';
    } else if (end.data.reason?.kind !== 'completed') {
      const detail = abnormalDetail(end.data.reason);
      outcome = detail.outcome;
      abnormalReason = detail.reason;
    }
    const lastObserved = events.slice(startIndex, nextBoundaryIndex).at(-1) ?? start;
    const effectiveEnd: Event = end ?? {
      seq: Math.max(start.seq, lastObserved.seq) + 1,
      time: timedOut && timedOutMs !== undefined ? start.time + timedOutMs : Math.max(start.time, lastObserved.time),
      type: 'turn/end',
      data: {reason: {kind: timedOut ? 'canceled' : 'incomplete'}},
    };
    const isSyntheticEnd = !end;
    const calls = events.filter(event => event.type === 'tool/call' &&
      event.seq >= start.seq && (includeEnd || isSyntheticEnd ? event.seq <= effectiveEnd.seq : event.seq < effectiveEnd.seq));
    const pathMatches = (call: Event, suffix: string) => {
      try {
        const args = typeof call.data.arguments === 'string' ? JSON.parse(call.data.arguments) : call.data.arguments;
        return [args?.file_path, args?.path].some(path => typeof path === 'string' && path.endsWith(suffix));
      } catch {
        return false;
      }
    };
    const boundary = (rule: Boundary, after: Event) => {
      let first = effectiveEnd;
      for (const call of calls) {
        if (!rule.tools.includes(call.data.name) || (rule.pathSuffix && !pathMatches(call, rule.pathSuffix))) continue;
        const event = rule.resultPrefix ? results.get(call.data.callId) : call;
        if (!event || event.seq < after.seq || event.seq >= first.seq) continue;
        if (rule.resultPrefix && (event.data.message?.isError || !resultText(event).startsWith(rule.resultPrefix))) continue;
        first = event;
      }
      return first;
    };
    const boundaries = [start];
    let latest = start;
    for (const stage of profile.stages.slice(1)) {
      const point = stage.start ? boundary(stage.start, latest) : effectiveEnd;
      boundaries.push(point);
      if (point !== effectiveEnd) latest = point;
    }
    for (let index = boundaries.length - 2; index > 0; index -= 1) {
      if (boundaries[index] === effectiveEnd) boundaries[index] = boundaries[index + 1];
    }
    const waits = calls.flatMap(event => {
      const result = results.get(event.data.callId);
      return event.data.name === 'ask_user_question' && result ? [[event.time, result.time]] : [];
    }).sort((a, b) => a[0] - b[0]);
    const phases = profile.stages.map(({name: stage}, index) => {
      const from = boundaries[index];
      const to = boundaries[index + 1] ?? effectiveEnd;
      let cursor = from.time;
      let waiting = 0;
      for (const [begin, finish] of waits) {
        const left = Math.max(cursor, begin);
        const right = Math.min(to.time, finish);
        if (right > left) {
          waiting += right - left;
          cursor = right;
        }
      }
      const tools = new Map<string, ToolCount>();
      for (const call of calls) {
        const phase = boundaries.findLastIndex(point => point !== effectiveEnd && point.seq <= call.seq);
        if (phase !== index) continue;
        const name = call.data.name;
        const count = tools.get(name) ?? {calls: 0, failures: 0};
        const result = results.get(call.data.callId);
        count.calls += 1;
        if (result && (result.data.message?.isError ||
          (profile.failurePrefixes && Object.hasOwn(profile.failurePrefixes, name) &&
            resultText(result).replace(/^Error: /, '').startsWith(profile.failurePrefixes[name])))) {
          count.failures += 1;
        }
        tools.set(name, count);
      }
      return {stage, ms: Math.max(0, to.time - from.time - waiting), tools: Object.fromEntries(tools)};
    });
    return [{
      task_id: question.task_id, task_index: question.task_index,
      question_number: question.question_number, question_type: question.question_type ?? null,
      timed_out: timedOut,
      outcome,
      ...(abnormalReason ? {abnormal_reason: abnormalReason} : {}),
      total_ms: phases.reduce((sum, phase) => sum + phase.ms, 0), phases,
    }];
  });
}

export type Row = ReturnType<typeof measureQuestions>[number] & {session: string};
export type Verdict = 'correct' | 'incorrect' | 'incomplete';
export type Assessment = {verdict: Verdict; reason?: string};
export const questionKey = (session: string, task: number, question: number) =>
  JSON.stringify([session, task, question]);

export function renderReport(rows: Row[], profile: Profile = defaultProfile, path = '',
  assessments = new Map<string, Assessment>(),
  unpreset: (UnpresetClarification & {session: string})[] = []) {
  const seconds = (ms: number) => (ms / 1000).toFixed(1);
  const cell = (value: string) => value.replace(/\|/g, '&#124;').replace(/[\r\n]+/g, ' ');
  const line = (values: (string | number)[]) => '| ' + values.join(' | ') + ' |';
  const stages = profile.stages.map(stage => cell(stage.name));
  const separator = (fields: number) => line(Array<string>(fields).fill('---'));
  const outcomeOf = (row: Row): QuestionOutcome => row.outcome ?? (row.timed_out ? 'timed_out' : 'completed');
  const types = new Set(rows.map(row => row.question_type ?? '未标注'));
  const summary = [null, ...types].map(kind => {
    const group = kind === null ? rows : rows.filter(row => (row.question_type ?? '未标注') === kind);
    const completedCount = group.filter(row => outcomeOf(row) === 'completed').length;
    const incompleteCount = group.length - completedCount;
    const totals = stages.map((_, index) => group.reduce((sum, row) => sum + row.phases[index].ms, 0));
    return line([cell(kind ?? '合计'), completedCount, incompleteCount, ...totals.map(seconds),
      seconds(totals.reduce((sum, ms) => sum + ms, 0))]);
  });
  const completedRows = rows.filter(row => outcomeOf(row) === 'completed');
  const baseline = completedRows.length ? completedRows : rows;
  const average = baseline.length ? baseline.reduce((sum, row) => sum + row.total_ms, 0) / baseline.length : 0;
  const scoring = profile.scoring;
  const details = rows.map(row => {
    const outcome = outcomeOf(row);
    const isAbnormal = outcome !== 'completed';
    const question = row.question_number ? row.task_id + ':' + row.question_number : row.task_id;
    const phases = row.phases.map(phase => {
      const calls = Object.values(phase.tools).reduce((sum, tool) => sum + tool.calls, 0);
      return `${seconds(phase.ms)}s (${calls} 次调用)`;
    });
    const assessment = assessments.get(questionKey(row.session, row.task_index, row.question_number));
    const position = cell(row.session) + ':' + row.task_index;
    const label = cell(question);
    const verdict = assessment
      ? {correct: '答对', incorrect: '答错', incomplete: '未完整交付'}[assessment.verdict]
      : {completed: '待评', timed_out: '超时', error: '异常中止', canceled: '已取消', incomplete: '未完成'}[outcome];
    const values = scoring?.rules.map(rule => rule.metric === 'durationRatio'
      ? (average ? row.total_ms / average : 0)
      : row.phases.reduce((sum, phase) => sum + (rule.tool && Object.hasOwn(phase.tools, rule.tool)
        ? phase.tools[rule.tool][rule.metric as 'calls' | 'failures'] : 0), 0)) ?? [];
    const points = scoring?.rules.map((rule, index) => Math.max(0, ...rule.bands
      .filter(band => band.gt !== undefined ? values[index] > band.gt : values[index] >= (band.gte ?? 0))
      .map(band => band.points))) ?? [];
    const highest = Math.max(0, ...points);
    const failedOutcome = assessment ? assessment.verdict !== 'correct' : isAbnormal;
    const score = !scoring ? 0 : failedOutcome ? scoring.incorrect
      : points.filter(point => point > 0).length >= 2 ? Math.min(scoring.cap, highest + scoring.bonus) : highest;
    const defaultReason = outcome === 'timed_out' ? '单问超时中止' : (row.abnormal_reason ?? (isAbnormal ? '作答未正常完成' : ''));
    const reason = cell(assessment?.reason || defaultReason);
    return {position, label, phases, verdict, score, values, reason, row, outcome};
  });
  const hasIncomplete = details.some(item => item.outcome !== 'completed');
  const unpresetGroups = new Map<string, {position: string; label: string; question: string; count: number}>();
  for (const item of unpreset) {
    const key = JSON.stringify([item.session, item.task_index, item.task_id, item.question_number, item.question_text]);
    const existing = unpresetGroups.get(key);
    if (existing) existing.count += 1;
    else {
      unpresetGroups.set(key, {
        position: cell(item.session) + ':' + item.task_index,
        label: cell(item.question_number ? item.task_id + ':' + item.question_number : item.task_id),
        question: cell(item.question_text),
        count: 1,
      });
    }
  }
  const unpresetSection = unpresetGroups.size === 0
    ? ['## 未预设澄清请求', '', '无', '']
    : [
      '## 未预设澄清请求', '',
      line(['队列位置', '题号', '考生原问', '次数']),
      separator(4),
      ...[...unpresetGroups.values()].map(item => line([item.position, item.label, item.question, item.count])),
      '',
    ];
  return [
    '# 考官报告', '', ...(path ? ['配置 ' + cell(path) + '，版本 ' + profile.version, ''] : []),
    '时间单位为秒，扣除派发后的调度等待和作答期间的澄清等待。首问仅显示题号。', '',
    '## 汇总', '', line(['题型', '已完成问数', '未完成问数', ...stages, '总计']), separator(stages.length + 4), ...summary, '',
    '## 逐问记录', '',
    line(['队列位置', '题号', '题型', '非等待用时', ...stages, ...(scoring ? ['判定', '重点分'] : hasIncomplete ? ['状态', '说明'] : [])]),
    separator(stages.length + 4 + (scoring || hasIncomplete ? 2 : 0)),
    ...details.map(({position, label, phases, verdict, score, reason, row, outcome}) =>
      line([position, label, cell(row.question_type ?? '未标注'), `${seconds(row.total_ms)}s`, ...phases,
        ...(scoring ? [verdict, score] : hasIncomplete ? [outcome === 'completed' ? '正常' : verdict, reason] : [])])), '',
    ...(scoring ? [
      '## 重点问题', '', line(['队列位置', '题号', '判定', '重点分', ...scoring.rules.map(rule =>
        rule.metric === 'durationRatio' ? '净耗时 / 均值' : cell(rule.tool ?? '') + (rule.metric === 'calls' ? ' 调用' : ' 失败')), '理由']),
      separator(5 + scoring.rules.length),
      ...details.filter(item => item.score > 0).sort((a, b) => b.score - a.score).map(item =>
        line([item.position, item.label, item.verdict, item.score, ...item.values.map((value, i) =>
          scoring.rules[i].metric === 'durationRatio' ? value.toFixed(2) : value), item.reason])), '',
    ] : []),
    ...unpresetSection,
  ].join('\n');
}
