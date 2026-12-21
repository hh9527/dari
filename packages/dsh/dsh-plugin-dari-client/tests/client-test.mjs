import fs from 'node:fs';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import assert from 'node:assert/strict';

const code = stripTypeScriptTypes(fs.readFileSync(new URL('../src/client.ts', import.meta.url), 'utf8'));
let plugin, definition, view, states, effects, fetches = 0, lastUrl, fetchBody = '# Delivered';
const sent = [];
const wsInstances = [];

function createMockEl(tag, attrs = {}, children = []) {
  return {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    attrs: { ...attrs },
    children,
    get attributes() {
      return Object.entries(this.attrs).map(([name, value]) => ({ name, value }));
    },
    getAttribute(name) { return Object.hasOwn(this.attrs, name) ? this.attrs[name] : null; },
    removeAttribute(name) { delete this.attrs[name]; },
    remove() { this.removed = true; },
    get textContent() {
      return typeof this._text === 'string' ? this._text : this.children.map(c => c.textContent || '').join('');
    },
    get innerHTML() { return this._html || ''; },
    get outerHTML() { return this._outer || `<${tag}>${this.textContent}</${tag}>`; },
    querySelector(selector) {
      if (selector === 'script[data-dari-delivery]') return this._manifest || null;
      if (selector === '.dari-table-caption') return this._caption || null;
      if (selector === '[data-dari-role="summary"]') return this._summary || null;
      if (selector === '.dari-tie-badge') return this._tie || null;
      if (selector === '[data-dari-role="body"]') return this._body || null;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === 'script') return this._scripts || [];
      if (selector === '*') return this._all || [];
      return [];
    },
  };
}

class MockDOMParser {
  parseFromString(raw) {
    const manifestMatch = /<script[^>]*data-dari-delivery[^>]*>([\s\S]*?)<\/script>/i.exec(raw);
    const hasSection = raw.includes('data-dari-widget="table"');
    const scripts = [];
    const scriptNode = manifestMatch ? Object.assign(createMockEl('script'), { _text: manifestMatch[1] }) : null;
    if (scriptNode) scripts.push(scriptNode);
    const evilLink = createMockEl('a', { href: 'javascript:alert(1)', onclick: 'bad()' });
    const h1 = Object.assign(createMockEl('h1'), { _text: '标题', _outer: '<h1>标题</h1>' });
    const section = createMockEl('section', {
      'data-dari-widget': 'table',
      'data-widget-id': 'table-1',
      'data-binding': 'rows',
      'data-interactive': 'viewport',
      'data-offset': '0',
      'data-window-size': '10',
      'data-max-window-size': '100',
      'data-total': '45',
      'data-fetched': '10',
    });
    section._caption = { textContent: '表 1：设备清单' };
    section._summary = { textContent: '共 45 条，展示前 10 条' };
    section._body = { innerHTML: '<table><tbody><tr><td title="full-id">full-id</td></tr></tbody></table>' };
    const container = createMockEl('div');
    container._manifest = scriptNode;
    container._scripts = scripts;
    container._all = [evilLink];
    container.childNodes = hasSection ? [h1, evilLink, section] : [h1];
    return { body: { firstElementChild: container } };
  }
}

class MockWebSocket {
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    wsInstances.push(this);
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.();
    }, 0);
  }
  send(data) {
    const msg = JSON.parse(data);
    sent.push(msg);
    setTimeout(() => {
      this.onmessage?.({
        data: JSON.stringify({
          type: 'viewport.result',
          reqId: msg.reqId,
          deliveryId: msg.deliveryId,
          widgetId: msg.widgetId,
          offset: msg.offset,
          windowSize: msg.windowSize,
          total: 45,
          fetched: 20,
          summary: '共 45 条，展示第 21–40 条',
          tableHtml: '<table><tbody><tr><td title="page-2">page-2</td></tr></tbody></table>',
        }),
      });
    }, 0);
  }
}

let stateCursor = 0;
const React = {
  useState(initial) {
    const i = stateCursor++;
    if (i >= states.length) states.push(initial);
    return [states[i], v => { states[i] = v; }];
  },
  useRef(initial) { return { current: initial }; },
  useEffect(f) { effects.push(f); },
  createElement: (type, props, ...children) => ({ type, props, children }),
};

vm.runInNewContext(code, {
  window: { location: { href: 'https://demo.test/chat', origin: 'https://demo.test' }, __ModuleLoader__: { load({ factory }) { plugin = factory(id => id === 'react' ? React : { MarkdownText: 'markdown' }); } } },
  URL,
  AbortController,
  DOMParser: MockDOMParser,
  WebSocket: MockWebSocket,
  setTimeout,
  clearTimeout,
  fetch: async (url) => { lastUrl = url; fetches++; return { ok: true, text: async () => fetchBody }; },
});

plugin.apply({
  uiConversation: { events: { register(d) { definition = d; } } },
  slots: { inject(_s, f) { f(); }, register(_s, v) { view = v; } },
});

function node(source, text) {
  const event = { type: 'user/message', seq: 1, data: { id: 'id', role: 'user', source, content: [{ type: 'text', text }] } };
  assert(definition.match['user/message'](event));
  const state = definition.start({}, { event });
  return definition.buildViewNode({ state, key: 'id', id: 'id', start: { event } });
}

// Legacy markdown inline + replayable href + cross-origin rejection
let n = node({ kind: 'push-to-user', label: 'test' }, 'inline');
states = []; stateCursor = 0; effects = [];
const inline = view({ node: n });
effects.forEach(f => f());
assert.equal(fetches, 0);
assert(JSON.stringify(inline).includes('inline'));

n = node({ kind: 'push-to-user', label: 'test', href: 'file:///attachments/%E4%B8%AD%E6%96%87%20a%23%3F%25.md' }, 'notice');
states = []; stateCursor = 0; effects = [];
view({ node: n });
effects.forEach(f => f());
await new Promise(r => setTimeout(r, 0));
assert.equal(fetches, 1);
assert.equal(states[0], '# Delivered');
assert.equal(new URL(lastUrl).pathname, '/api/file');
assert.equal(new URL(lastUrl).searchParams.get('path'), '/attachments/中文 a#?%.md');

n = node({ kind: 'push-to-user', href: 'https://outside.test/a' }, 'notice');
states = []; stateCursor = 0; effects = [];
view({ node: n });
effects.forEach(f => f());
assert.equal(fetches, 1);
assert.match(states[1], /同源/);

// New HTML fragment + Table island hydration + lazy WebSocket pagination
const htmlSource = {
  kind: 'push-to-user',
  label: 'dari',
  format: 'html',
  href: 'file:///attachments/d1-answer.html',
  attachmentRef: { attachmentId: 'att-1', name: 'd1-answer.html', bytes: 128 },
  wsPath: '/api/dari/ws',
};
fetchBody = '<h1>标题</h1><section data-dari-widget="table" data-widget-id="table-1"></section><script type="application/json" data-dari-delivery>{"deliveryId":"d1","sessionId":"s1","widgets":[]}</script>';
n = node(htmlSource, 'Answer delivered: d1');
states = []; stateCursor = 0; effects = [];
view({ node: n });
effects.forEach(f => f());
await new Promise(r => setTimeout(r, 0));
assert.equal(fetches, 2);
// Render loaded HTML fragment — no WebSocket opened yet on initial render!
stateCursor = 0;
const tree = view({ node: n });
assert.equal(wsInstances.length, 0);
const htmlAnswer = tree.children[0].children[1];
assert.equal(htmlAnswer.props.className, 'dari-html-answer');
// Invoke DariTableWidget and click "下一页"
const tableElement = htmlAnswer.children.find(c => c && c.props && c.props.segment && c.props.segment.kind === 'table');
assert.ok(tableElement);
// Verify sanitizer stripped onclick & javascript: href from sibling elements
const serialized = JSON.stringify(htmlAnswer.children);
assert.ok(!serialized.includes('javascript:alert'));
assert.ok(!serialized.includes('onclick'));
states = []; stateCursor = 0;
const widgetTree = tableElement.type(tableElement.props);
const header = widgetTree.children[0];
assert.equal(header.props.className, 'dari-table-header');
const controls = header.children[1];
assert.equal(controls.props.className, 'dari-table-controls');
assert.equal(widgetTree.children[2], null);
const nextBtn = controls.children[2];
assert.equal(nextBtn.children[0], '下一页');
assert.equal(nextBtn.props.disabled, false);
const sizeSelect = controls.children[3].children[1];
assert.equal(sizeSelect.props.value, '10');
assert.ok(sizeSelect.children.some(opt => opt.props.value === '10'));
nextBtn.props.onClick();
await new Promise(r => setTimeout(r, 20));
assert.equal(wsInstances.length, 1);
assert.equal(wsInstances[0].url, 'wss://demo.test/api/dari/ws');
assert.equal(sent.length, 1);
assert.equal(sent[0].type, 'viewport.update');
assert.equal(sent[0].offset, 10);
assert.equal(sent[0].windowSize, 10);
assert.equal(sent[0].deliveryId, 'd1');
assert.equal(sent[0].sessionId, 's1');
assert.equal(states[0], 10);
assert.equal(states[3], '共 45 条，展示第 21–40 条');
assert.ok(states[4].includes('page-2'));

console.log('Push client: markdown, HTML fragment, sanitizer, Table island & lazy WS pagination passed');
