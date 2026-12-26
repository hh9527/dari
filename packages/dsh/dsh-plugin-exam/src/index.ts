import {mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile} from 'node:fs/promises';
import {isAbsolute, join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createExamRuntime, sessionName, waitForItems} from './runtime.ts';
import {connect, DshPort} from './dsh-port.ts';
import {NextAgentPort} from './nextagent-port.ts';
import {runDecisions} from './decisions.ts';
import {defaultProfile, parseProfile, type Profile} from './profile.ts';
import {questionKey, renderReport, type Assessment, type Row, type UnpresetClarification} from './report.ts';
import {taskPlan, type TaskFile} from './questions.ts';
import {sanitizeLosslessJson} from './lossless-json.ts';

export const inject = ['tools', 'systemPrompt'];

const output = {
  schema: {type: 'object', additionalProperties: true},
  render: (_args: unknown, value: unknown) => [{type: 'text', text: JSON.stringify(value, null, 2)}],
};
const itemId = {type: 'string'};
const decision = {oneOf: [
  {type: 'object', properties: {kind: {const: 'Advance'}},
    required: ['kind'], additionalProperties: false},
  {type: 'object', properties: {
    kind: {const: 'AnswerClarificationRequest'}, advance: {type: 'boolean'},
    items: {type: 'array', minItems: 1, items: {
      type: 'object', properties: {
        item_id: itemId,
        answers: {
          type: 'object',
          additionalProperties: {type: 'array', uniqueItems: true, items: {type: 'string'}},
        },
      },
      required: ['item_id', 'answers'], additionalProperties: false,
    }},
  }, required: ['kind', 'items'], additionalProperties: false},
  {type: 'object', properties: {kind: {const: 'Approve'}, item_id: itemId, decision: {enum: ['Allow', 'Reject']}},
    required: ['kind', 'item_id', 'decision'], additionalProperties: false},
  ...['Follow', 'Unfollow'].map(kind => ({
    type: 'object', properties: {kind: {const: kind}}, required: ['kind'], additionalProperties: false,
  })),
]};

function connectionSchema(kind: string, key: string, extra: Record<string, object> = {}) {
  return {
    type: 'object',
    properties: {kind: {const: kind}, [key]: key === 'port' ? {type: 'integer', minimum: 1, maximum: 65535} : {type: 'string'}, workspace_dir: {type: 'string'}, ...extra},
    required: ['kind', key],
    additionalProperties: false,
  };
}

function sessionSchema(field: string, required: boolean, extra: Record<string, object> = {}) {
  const sessions = {
    type: 'object',
    minProperties: 1,
    additionalProperties: {
      type: 'object',
      properties: {connection: {type: 'string'}, [field]: {type: 'string'}, ...extra},
      required: required ? ['connection', field] : ['connection'],
      additionalProperties: false,
    },
  };
  return {type: 'object', properties: {sessions}, required: ['sessions'], additionalProperties: false};
}

function sessionWorkspace(root: string, path: string) {
  if (typeof path !== 'string' || !path || isAbsolute(path) || path.split(/[\\/]/).includes('..')) {
    throw Error('ws_rpath 须为 workspace_dir 下的相对路径');
  }
  return resolve(root, path);
}

function isLocal(base: string) {
  return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(base).hostname);
}

async function prepareLocalWorkspace(root: string, cwd: string) {
  await mkdir(root, {recursive: true});
  const actualRoot = await realpath(root);
  let directory = actualRoot;
  for (const part of relative(root, cwd).split('/').filter(Boolean)) {
    const next = join(directory, part);
    await mkdir(next, {recursive: true});
    directory = await realpath(next);
    const offset = relative(actualRoot, directory);
    if (isAbsolute(offset) || offset === '..' || offset.startsWith('../')) {
      throw Error('ws_rpath 指向 workspace_dir 以外');
    }
  }

}

export function apply(ctx: any) {
  ctx.systemPrompt.section({
    name: 'exam-tools',
    order: 100,
    interpolate: false,
    text: [
      '你的角色是派单员（并非需求原始提出者），负责按队列派发任务并转达需求方预先说明的有限口径；未提前说明的内容一律不得临场补充。',
      '用 exam_connect 的对象键命名连接。kind 为 local-dsh-port 时填 port，工作区默认是部署目录下的 exam_ws。kind 为 dsh 时填 url，工作区默认是考官工作区下的 .exam-ws。kind 为 nextagent 时填 url，可选 agentId；该连接不接受 workspace_dir，也不为会话指定工作区。回执的 driver 标明考生框架。',
      '用 exam_create_sessions({sessions:{D1:{connection:"ic"}}}) 创建考生会话。每项填 connection，ws_rpath 默认是会话名；若需基于预热队列 fork，只填 fork_from（指向预热源会话名，继承源会话工作区，不可与 ws_rpath 同用）。DSH 连接支持 fork_from。',
      '预热流水线用法：可一次创建 warmup 与多个 fork_from: "warmup" 的子会话，并在开跑前向所有会话入队任务；等待 warmup 跑至 finished 时，插件会自动 fork 所有子会话并派发其首问，无需手动重连或单独推进首问。',
      '用 exam_attach_sessions({sessions:{D1:{connection:"ic",session_id:"会话 ID"}}}) 接入已有会话，每项填 connection 和 session_id。exam_list_managed_sessions 查看管理中的会话（含 fork_from 与 is_warmup_source 标记）。',
      '创建或接入会话成功后即可用 exam_enqueue_tasks 追加任务，作答时也可追加到队尾，当前问继续作答。任务按数组顺序排列，path 相对于考官工作区，name 可以重复。_OPENING 通常放首位，文件全文作为一问。',
      '首次用 exam_decide({decides:{s1:{kind:"Advance"}}}) 派发队列首项。作答中和有阻塞待办时拒绝 Advance。收到 Completed 或 TimedOut 后推进一次，未收到前勿再次推进。配置了 questionTimeoutSeconds 时，单问净作答超时会自动中止并返回 TimedOut，调用 Advance 即可进入下一问。',
      '按 pending 数组处理全部待办。Clarification 待办自带本题的 presets（[{id, text}]）选项列表。回答澄清只做选择题：每个问题（如 q0）在 answers 中提交 0 到多个匹配的预设 ID 数组（如 {"q0":["p0"],"q1":[]}），不得自写自由文本或猜测；无匹配预设时传空数组 []，系统会自动记录非预设问题并回复「不知道」。',
      '普通澄清省略 advance 或传 false，可只回复部分待办。只有当前文件还有追问时，才可回答全部澄清并附 advance: true。单问题在完成后用 Advance 进入下一文件。',
      '创建考生前可用 exam_configure({path: "profiles/exam.json"}) 加载本轮配置（含阶段规则、单问超时与评分规则）。',
      '所有考生完成后调用 exam_report({})，在配置的目录生成报告（默认排除预热源会话，包含超时标记与未预设澄清记录表）；若部分题项因异常中止、取消、缺记录或仍未结束而未完成，仍可生成报告并保留其状态与原因。可用 sessions 显式指定会话。',
      '审批用 Approve，item_id 填审批待办 ID，decision 仅接受 Allow 或 Reject，区分大小写。Unfollow 取消关注，Follow 主动关注。',
    ].join('\n'),
  });
  const repository = fileURLToPath(new URL('../../../../../', import.meta.url));
  type Connection = {runtime: ReturnType<typeof createExamRuntime>; base: string; workspaceDir: string; driver: 'dsh' | 'nextagent'};
  type Examiner = {connections: Map<string, Connection>; sessions: Map<string, string>; reportFilename?: string; configuration?: {path: string; profile: Profile}};
  const examiners = new Map<string, Examiner>();

  function questionTimeoutMs(state: Examiner): number | undefined {
    const seconds = state.configuration?.profile.questionTimeoutSeconds;
    return typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
  }

  function examiner(exec: any): Examiner {
    const id = exec?.agent?.session?.id;
    if (!id) throw Error('无法识别考官会话');
    let state = examiners.get(id);
    if (!state) {
      state = {connections: new Map(), sessions: new Map()};
      examiners.set(id, state);
    }
    return state;
  }

  ctx.effect(() => () => {
    for (const state of examiners.values()) {
      for (const {runtime} of state.connections.values()) runtime.close();
    }
    examiners.clear();
  });

  const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

  async function dispatch(connection: Connection, method: string, path: string, session: string | undefined, payload?: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, any>> {
    signal?.throwIfAborted();
    const {code, body} = await connection.runtime.dispatch(method, path, session, payload, signal);
    if (code >= 400 || body.error) throw Error(body.error ?? 'HTTP ' + code);
    return body;
  }

  async function manageSessions(args: Record<string, unknown>, exec: any, attach: boolean) {
    const tool = attach ? 'exam_attach_sessions' : 'exam_create_sessions';
    const sessions = args?.sessions;
    if (!sessions || typeof sessions !== 'object' || Array.isArray(sessions) || !Object.keys(sessions).length || Object.keys(args).length !== 1) {
      const example = attach ? {connection: 'ic', session_id: '会话 ID'} : {connection: 'ic'};
      throw Error(`${tool} 需要非空 sessions 映射，例如 ${JSON.stringify({sessions: {D1: example}})}`);
    }
    const entries = sessions as Record<string, unknown>;
    const state = examiner(exec);
    const existingStates = attach ? new Map<string, any>() : new Map<string, any>();
    const requests = Object.entries(entries).map(([name, value]) => {
      const spec = value as {connection: string; ws_rpath?: string; fork_from?: string; session_id?: string};
      sessionName(name);
      if (typeof spec?.connection !== 'string' || !spec.connection.trim()) throw Error(`${tool}.sessions[${JSON.stringify(name)}] 缺少有效的 connection`);
      if (attach && (typeof spec.session_id !== 'string' || !spec.session_id.trim())) throw Error(`${tool}.sessions[${JSON.stringify(name)}] 缺少有效的 session_id`);
      const connection = state.connections.get(spec.connection);
      if (!connection) throw Error('连接不存在：' + spec.connection);
      if (state.sessions.has(name)) throw Error('会话名已存在：' + name);
      if (attach && spec.fork_from !== undefined) throw Error('exam_attach_sessions 不支持 fork_from');
      if (!attach && spec.fork_from !== undefined) {
        if (spec.ws_rpath !== undefined) throw Error('fork_from 与 ws_rpath 不能同时指定（fork 会继承源会话工作区）');
        if (connection.driver !== 'dsh') throw Error('当前只有 DSH 考生支持 fork_from');
        if (spec.fork_from === name) throw Error('fork_from 不能指向会话自身：' + name);
        const batchSource = Object.hasOwn(entries, spec.fork_from)
          ? (entries[spec.fork_from] as {connection: string; fork_from?: string})
          : undefined;
        const sourceConnection = batchSource?.connection ?? state.sessions.get(spec.fork_from);
        if (!sourceConnection) throw Error('fork_from 源会话不存在：' + spec.fork_from);
        if (sourceConnection !== spec.connection) throw Error('fork_from 须与源会话使用同一连接');
        if (batchSource?.fork_from !== undefined) throw Error('不支持对已声明 fork_from 的会话再次 fork');
        return {name, spec, connection, cwd: undefined, forkFrom: spec.fork_from};
      }
      // NextAgent 的工作区由框架决定，不传 cwd。
      const cwd = attach || connection.driver === 'nextagent' ? undefined : sessionWorkspace(connection.workspaceDir, spec.ws_rpath ?? name);
      return {name, spec, connection, cwd, forkFrom: undefined};
    });
    if (!attach) {
      for (const req of requests) {
        if (req.forkFrom && state.sessions.has(req.forkFrom)) {
          const srcState = await dispatch(req.connection, 'GET', '/state', req.forkFrom, undefined, exec?.signal);
          if (srcState.fork_from) throw Error('不支持对已 fork 的会话再次声明 fork_from：' + req.forkFrom);
          existingStates.set(req.forkFrom, srcState);
        }
      }
    }
    for (const {name, spec} of requests) state.sessions.set(name, spec.connection);
    const runOne = async ({name, spec, connection, cwd, forkFrom}: typeof requests[number]) => {
      try {
        if (forkFrom) {
          const srcState = existingStates.get(forkFrom);
          if (srcState?.sessionId && srcState.finished === true) {
            const forked = await dispatch(connection, 'POST', '/fork-session', name, {
              sourceSessionId: srcState.sessionId,
              forkFrom,
              title: name,
            }, exec?.signal);
            return {name, connection: spec.connection, driver: connection.driver, ...forked};
          }
          const deferred = await dispatch(connection, 'POST', '/defer-fork', name, {forkFrom, title: name}, exec?.signal);
          return {name, connection: spec.connection, driver: connection.driver, ...deferred};
        }
        if (cwd && isLocal(connection.base)) await prepareLocalWorkspace(connection.workspaceDir, cwd);
        const result = await dispatch(connection, 'POST', attach ? '/attach' : '/new-session', name,
          attach ? {sessionId: spec.session_id} : {cwd, title: name, agentPreset: state.configuration?.profile.agentPreset}, exec?.signal);
        // NextAgent 的工作区由框架决定，回执不带 cwd。
        const {cwd: createdCwd, ...rest} = result;
        return {name, connection: spec.connection, driver: connection.driver, ...(connection.driver === 'nextagent' ? rest : result)};
      } catch (error) {
        state.sessions.delete(name);
        return {name, connection: spec.connection, error: errorMessage(error)};
      }
    };
    const roots = requests.filter(req => !req.forkFrom);
    const children = requests.filter(req => Boolean(req.forkFrom));
    const rootResults = await Promise.all(roots.map(runOne));
    const childResults = children.length ? await Promise.all(children.map(runOne)) : [];
    const byName = new Map([...rootResults, ...childResults].map(item => [item.name, item]));
    return {sessions: requests.map(req => byName.get(req.name)!)};
  }

  const tools = [{
    name: 'exam_connect',
    timeoutMs: 10_000,
    description: '建立具名考生连接。DSH 考生可按本机端口或登录 URL 连接，NextAgent 考生按服务地址连接。',
    parameters: {
      type: 'object',
      minProperties: 1,
      additionalProperties: {oneOf: [
        connectionSchema('dsh', 'url'),
        connectionSchema('local-dsh-port', 'port'),
        connectionSchema('nextagent', 'url', {agentId: {type: 'string', minLength: 1}}),
      ]},
    },
    output,
    async execute(entries: Record<string, unknown>, exec: any) {
      const state = examiner(exec);
      const callerWorkspace = exec?.agent?.session?.header?.cwd;
      const requests = Object.entries(entries).map(([name, value]) => {
        sessionName(name);
        if (state.connections.has(name)) throw Error('连接名已存在：' + name);
        const spec = value as {kind: string; url?: string; port?: number; workspace_dir?: string; agentId?: string};
        if (!spec?.kind) throw Error('exam_connect 请直接以连接名为键，例如 {"ic":{"kind":"local-dsh-port","port":10924}}');
        let deployment: string | undefined;
        if (spec.kind === 'local-dsh-port') {
          if (typeof spec.port !== 'number' || !Number.isInteger(spec.port) || spec.port < 1 || spec.port > 65535) throw Error('port 须为 1 至 65535 的整数');
          deployment = join(repository, '.deploy', String(spec.port));
        } else if (spec.kind !== 'dsh' && spec.kind !== 'nextagent') {
          throw Error('未知连接类型：' + spec.kind);
        }
        if (spec.kind === 'nextagent' && spec.workspace_dir !== undefined) throw Error('NextAgent 连接不接受 workspace_dir，稿件配置由考生侧部署自举');
        // NextAgent 的工作区由框架决定，这里只用占位路径满足 DSH 侧的目录约束。
        const workspaceDir = spec.kind === 'nextagent' ? callerWorkspace ?? '/'
          : spec.workspace_dir ?? (deployment ? join(deployment, 'exam_ws') : callerWorkspace && join(callerWorkspace, '.exam-ws'));
        if (typeof workspaceDir !== 'string' || !isAbsolute(workspaceDir)) throw Error('workspace_dir 需要绝对路径');
        return {name, spec, deployment, workspaceDir: resolve(workspaceDir)};
      });
      const connections = await Promise.all(requests.map(async ({name, spec, deployment, workspaceDir}) => {
        try {
          const signal = exec?.signal;
          if (spec.kind === 'nextagent') {
            if (!spec.url?.trim()) throw Error('NextAgent 连接需要 url');
            const port = new NextAgentPort({url: spec.url.trim(), agentId: spec.agentId});
            const probe = await fetch(spec.url.trim().replace(/\/+$/, '') + '/api/v1/health', {signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000)});
            await probe.body?.cancel();
            if (!probe.ok) throw Error('NextAgent 连接验证失败（HTTP ' + probe.status + '）');
            if (state.connections.has(name)) throw Error('连接名已存在：' + name);
            const runtime = createExamRuntime({port, defaultCwd: workspaceDir, questionTimeoutMs: questionTimeoutMs(state)});
            state.connections.set(name, {runtime, base: spec.url.trim(), workspaceDir, driver: 'nextagent'});
            return {name, driver: 'nextagent', base: spec.url.trim(), workspace_mode: 'agent-defined'};
          }
          const url = deployment
            ? (await readFile(join(deployment, 'dsh', 'token'), {encoding: 'utf8', signal})).trim()
            : spec.url;
          if (!url) throw Error('DSH 连接需要 url');
          if (deployment) {
            const address = URL.parse(url);
            if (!address || !isLocal(address.origin) || Number(address.port) !== spec.port || !address.searchParams.get('token')) {
              throw Error('部署登录 URL 无效或与指定端口不匹配');
            }
          }
          const credentials = await connect(url, signal);
          signal?.throwIfAborted();
          if (state.connections.has(name)) throw Error('连接名已存在：' + name);
          const runtime = createExamRuntime({
            port: new DshPort(() => credentials, workspaceDir),
            questionTimeoutMs: questionTimeoutMs(state),
          });
          state.connections.set(name, {runtime, base: credentials.base, workspaceDir, driver: 'dsh'});
          return {name, driver: 'dsh', base: credentials.base, workspace_dir: workspaceDir};
        } catch (error) {
          return {name, error: errorMessage(error)};
        }
      }));
      return {connections};
    },
  }, {
    name: 'exam_list_managed_sessions',
    description: '列出当前考官管理的具名考生会话、所属连接及关注状态。',
    parameters: {type: 'object', properties: {}, additionalProperties: false},
    output,
    async execute(_args: Record<string, unknown>, exec: any) {
      const state = examiner(exec);
      const entries = await Promise.all([...state.connections].map(async ([name, connection]) => {
        const body = await dispatch(connection, 'GET', '/sessions', undefined, undefined, exec?.signal);
        return (body.sessions as Record<string, unknown>[]).map(session => ({...session, connection: name}));
      }));
      return {sessions: entries.flat()};
    },
  }, {
    name: 'exam_decide',
    timeoutMs: 305_000,
    description: '尽可能在一次调用中提交 pending 里所有可处理的待办，再等待下一批。decides 以具名会话名为键。每个会话提交一个决定，多条澄清放入 AnswerClarificationRequest.items。省略 decides 表示等待。',
    parameters: {
      type: 'object',
      properties: {
        decides: {
          type: 'object',
          description: '以会话名为键的对象，例如 {"R1m":{"kind":"AnswerClarificationRequest","items":[{"item_id":"待办 ID","answers":{"q0":["p0"],"q1":[]}}]}}。只选预设 ID 数组（无匹配传 []）。',
          additionalProperties: decision,
        },
        timeout: {type: 'number', minimum: 0, maximum: 300},
      },
      additionalProperties: false,
    },
    output,
    execute(args: {decides?: Record<string, unknown>; timeout?: number}, exec: any) {
      if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(key => key !== 'decides' && key !== 'timeout')) {
        throw Error('exam_decide 请用 {"decides":{"D1":{"kind":"Advance"}}} 提交决定，纯等待用 {}');
      }
      const {decides = {}, timeout = 300} = args;
      if (!Number.isFinite(timeout) || timeout < 0 || timeout > 300) throw Error('timeout 须在 0 至 300 秒之间');
      const state = examiner(exec);
      return runDecisions({
        decides, timeout,
        request(method, path, session, payload) {
          const connectionName = state.sessions.get(session);
          const connection = connectionName ? state.connections.get(connectionName) : undefined;
          if (!connection) throw Error('会话未接入：' + session);
          return dispatch(connection, method, path, session, payload, exec?.signal);
        },
        wait: timeout => waitForItems(timeout, () => {
          const pending = [...state.connections].map(([connection, {runtime}]) => {
            const {active, items} = runtime.pending();
            return {active, items: items.map(item => ({...item, connection}))};
          });
          return {active: pending.some(entry => entry.active), items: pending.flatMap(entry => entry.items)};
        }, exec?.signal),
      });
    },
  }, {
    name: 'exam_attach_sessions',
    timeoutMs: 15_000,
    description: 'sessions 以会话名为键，每项填 connection 和 session_id 接入既有考生会话。',
    parameters: sessionSchema('session_id', true),
    output,
    execute: (entries: Record<string, unknown>, exec: any) => manageSessions(entries, exec, true),
  }, {
    name: 'exam_enqueue_tasks',
    description: '将任务按顺序追加到具名会话。path 相对于考官工作区，_OPENING 使用文件全文。',
    parameters: {
      type: 'object', minProperties: 1,
      additionalProperties: {
        type: 'array', minItems: 1,
        decides: {
          type: 'object',
          properties: {name: {type: 'string', minLength: 1}, path: {type: 'string', minLength: 1}},
          required: ['name', 'path'],
          additionalProperties: false,
        },
      },
    },
    output,
    async execute(entries: Record<string, TaskFile[]>, exec: any) {
      const state = examiner(exec);
      const requests = Object.entries(entries).map(([session, tasks]) => {
        const connectionName = state.sessions.get(session);
        const connection = connectionName ? state.connections.get(connectionName) : undefined;
        if (!connection) throw Error('会话未接入：' + session);
        return {session, connection, plan: taskPlan(exec?.agent?.session?.header?.cwd, tasks)};
      });
      const sessions = await Promise.all(requests.map(async ({session, connection, plan}) => ({
        session_name: session,
        ...await dispatch(connection, 'POST', '/enqueue-tasks', session, {plan}, exec?.signal),
      })));
      return {sessions};
    },
  }, {
    name: 'exam_configure',
    description: '从考官工作区读取本轮的统计及评分 JSON 配置。',
    parameters: {
      type: 'object', additionalProperties: false, required: ['path'],
      properties: {path: {type: 'string', minLength: 1}},
    },
    output,
    async execute({path}: {path: string}, exec: any) {
      const state = examiner(exec);
      const cwd = exec?.agent?.session?.header?.cwd;
      if (typeof cwd !== 'string' || !isAbsolute(cwd)) throw Error('无法识别考官工作区');
      if (isAbsolute(path)) throw Error('配置路径须相对于考官工作区');
      const root = await realpath(cwd);
      const file = await realpath(resolve(root, path));
      const offset = relative(root, file);
      if (offset === '..' || offset.startsWith('../') || isAbsolute(offset)) throw Error('配置须位于考官工作区内');
      const profile = parseProfile(await readFile(file, {encoding: 'utf8', signal: exec?.signal}));
      if (state.sessions.size) throw Error('请在创建或接入考生会话前加载配置');
      state.configuration = {path: offset, profile};
      const timeoutMs = questionTimeoutMs(state);
      for (const {runtime} of state.connections.values()) runtime.setQuestionTimeout(timeoutMs);
      return {path: offset, version: profile.version, question_timeout_seconds: profile.questionTimeoutSeconds ?? null};
    },
  }, {
    name: 'exam_report',
    timeoutMs: 120_000,
    description: '生成带时间戳的考官报告，汇总考生会话的逐问耗时及各阶段工具调用。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        sessions: {type: 'array', minItems: 1, uniqueItems: true, items: {type: 'string'}},
        assessments: {type: 'array', items: {
          type: 'object', additionalProperties: false,
          required: ['session', 'task_index', 'question_number', 'verdict'],
          properties: {session: {type: 'string'}, task_index: {type: 'integer', minimum: 0},
            question_number: {type: 'integer', minimum: 0},
            verdict: {enum: ['correct', 'incorrect', 'incomplete']}, reason: {type: 'string'}},
        }},
      },
    },
    output,
    async execute({sessions, assessments = []}: {sessions?: string[]; assessments?: (Assessment & {session: string; task_index: number; question_number: number})[]}, exec: any) {
      const state = examiner(exec);
      const workspace = exec?.agent?.session?.header?.cwd;
      if (typeof workspace !== 'string' || !isAbsolute(workspace)) throw Error('无法识别考官工作区');
      const profile = state.configuration?.profile ?? defaultProfile;
      let targetSessions = sessions;
      if (!targetSessions) {
        const listed = (await Promise.all([...state.connections.values()].map(async connection =>
          (await dispatch(connection, 'GET', '/sessions', undefined, undefined, exec?.signal)).sessions
        ))).flat() as {name: string; is_warmup_source?: boolean; phase?: string}[];
        targetSessions = listed
          .filter(item => !item.is_warmup_source && item.phase !== 'waiting_warmup')
          .map(item => item.name);
      }
      const rows: Row[] = [];
      const unpreset: (UnpresetClarification & {session: string})[] = [];
      for (const session of targetSessions) {
        const connectionName = state.sessions.get(session);
        const connection = connectionName ? state.connections.get(connectionName) : undefined;
        if (!connection) throw Error('会话未接入：' + session);
        const report = await dispatch(connection, 'GET', '/report', session, {profile}, exec?.signal);
        rows.push(...(report.rows as Omit<Row, 'session'>[]).map(row => ({...row, session})));
        for (const item of report.unpreset_clarifications ?? []) {
          unpreset.push({...item, session});
        }
      }
      const keys = new Set(rows.map(row => questionKey(row.session, row.task_index, row.question_number)));
      const verdicts = new Map<string, Assessment>();
      for (const {session, task_index, question_number, verdict, reason} of assessments) {
        const key = questionKey(session, task_index, question_number);
        if (!keys.has(key) || verdicts.has(key)) throw Error('判定题项不存在或重复：' + key);
        verdicts.set(key, {verdict, reason});
      }
      if (!state.reportFilename) {
        const now = new Date();
        const pad = (value: number) => String(value).padStart(2, '0');
        const date = [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join('');
        const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(pad).join('');
        state.reportFilename = 'exam-' + date + '-' + time + '.md';
      }
      const directory = resolve(workspace, profile.reportDir ?? '.');
      const path = join(directory, state.reportFilename);
      await mkdir(directory, {recursive: true});
      const temporary = await mkdtemp(join(directory, '.exam-report-'));
      try {
        const draft = join(temporary, state.reportFilename);
        await writeFile(draft, renderReport(rows, profile, state.configuration?.path, verdicts, unpreset),
          {encoding: 'utf8', signal: exec?.signal});
        exec?.signal?.throwIfAborted();
        await rename(draft, path);
      } finally {
        await rm(temporary, {recursive: true, force: true});
      }
      const incomplete_questions = rows.filter(row => (row.outcome ?? (row.timed_out ? 'timed_out' : 'completed')) !== 'completed').length;
      return {path, questions: rows.length, incomplete_questions};
    },
  }, {
    name: 'exam_create_sessions',
    timeoutMs: 15_000,
    description: 'sessions 以会话名为键，并行创建具名会话。每项指定 connection；常规会话可选 ws_rpath（默认是会话名），预热 fork 会话填 fork_from（指向预热源会话名，不可与 ws_rpath 同用）。',
    parameters: sessionSchema('ws_rpath', false, {fork_from: {type: 'string', minLength: 1}}),
    output,
    execute: (entries: Record<string, unknown>, exec: any) => manageSessions(entries, exec, false),
  }];
  for (const tool of tools) {
    const wrapped = {
      ...tool,
      async execute(raw: unknown, exec: unknown) {
        return sanitizeLosslessJson(await (tool.execute as (args: unknown, exec: unknown) => Promise<unknown>)(raw, exec));
      },
    };
    const dispose = ctx.tools.register(wrapped);
    if (typeof dispose === 'function') ctx.effect(() => dispose);
  }
}
