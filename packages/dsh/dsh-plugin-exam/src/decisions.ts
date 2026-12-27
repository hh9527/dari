import {sessionName} from './runtime.ts';

const actions = new Map([
  ['Advance', 'advance'], ['AnswerClarificationRequest', 'clarify'],
  ['Approve', 'approve'], ['Follow', 'follow'], ['Unfollow', 'unfollow'],
]);

export async function runDecisions({decides, timeout, request, wait}: {
  decides: Record<string, unknown>;
  timeout: number;
  request: (method: string, path: string, session: string, payload?: Record<string, unknown>) => Promise<Record<string, any>>;
  wait: (timeout: number) => Promise<Record<string, unknown>>;
}) {
  if (decides === null || typeof decides !== 'object' || Array.isArray(decides)) {
    throw Error('exam_decide.decides 须为以会话名为键的对象，例如 {"R1m":{"kind":"Advance"}}。澄清条目数组放在对应会话的决定内。');
  }
  const requests = Object.entries(decides).map(([session, value]) => {
    sessionName(session);
    const path = 'exam_decide.decides[' + JSON.stringify(session) + ']';
    if (value === null || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'kind')) {
      throw Error(path + ' 须为包含 kind 的决定对象。');
    }
    const {kind, item_id, items: answers, advance, decision} = value as {
      kind: string; item_id?: string | null; items?: unknown; advance?: boolean; decision?: string;
    };
    const action = actions.get(kind);
    if (!action) throw Error(path + '.kind 须为 ' + [...actions.keys()].join('、') + ' 之一。');
    return {session, kind, action, payload: {defer: true, itemId: item_id, items: answers, advance, decision: decision?.toLowerCase()}};
  });
  const results = await Promise.all(requests.map(async ({session, kind, action, payload}) => {
    try {
      const body = await request('POST', '/' + action, session, payload);
      return {session_name: session, kind, status: 'accepted', ...body?.progress};
    } catch (error) {
      return {session_name: session, kind, status: 'failed', error: error instanceof Error ? error.message : String(error)};
    }
  }));
  const failed = results.some(result => result.status === 'failed');
  const next = await wait(failed ? 0 : timeout);
  if (failed) return {...next, status: 'failed', decisions: results};
  return results.length ? {...next, decisions: results} : next;
}
