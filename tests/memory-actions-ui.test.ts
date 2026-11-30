import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Item 76: 关于你 and 你的偏好 in a single chat's 记忆 — 修改, 采用要点, 停用 and
// 忘掉 (chat-experience-rules.js, chat-experience.js) over
// POST /xbot-api/memory/:kind/:id/actions (server/xbot/memory.ts). The scripts
// run as the classic browser scripts they are, in a VM with a small DOM (the
// model of tests/chat-experience-ui.test.ts, plus focus events, a text
// field's selection and a field's value moving its caret to the end, as a
// browser does) and fake timers, against a small fake engine that applies
// the actions, checks revisions and replays a request ID it has already
// done. app.js is not loaded: its hooks are faked the way it passes them to
// init(); the drawer's own Escape (closing it) is a document listener, as in
// app.js, and its redraw puts the same memory page back into a new body.
const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const settle = async (turns = 10) => { for (let i = 0; i < turns; i++) await new Promise(resolve => setImmediate(resolve)); };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

// ---------------------------------------------------------------- small DOM
type Listener = { fn: (ev: Ev) => unknown };
class Ev {
  defaultPrevented = false; bubbles = true; stopped = false; halted = false;
  target: El | null = null; currentTarget: El | Doc | null = null;
  [key: string]: Any;
  constructor(readonly type: string, init: Record<string, unknown> = {}) { Object.assign(this, init); }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
  stopImmediatePropagation() { this.stopped = true; this.halted = true; }
}
class Base {
  parent: El | null = null;
  constructor(readonly doc: Doc) {}
  get parentElement() { return this.parent; }
  get isConnected(): boolean { for (let n: Base | null = this; n; n = n.parent) if (n === this.doc.body) return true; return false; }
  get textContent(): string { return ''; }
  set textContent(_value: string) { /* text nodes override */ }
  get nodeType() { return 3; }
  remove() {
    const p = this.parent;
    if (!p) return;
    p.kids.splice(p.kids.indexOf(this), 1);
    this.parent = null;
    this.doc.lost(this);
  }
}
class TextNode extends Base {
  constructor(doc: Doc, public data: string) { super(doc); }
  override get textContent() { return this.data; }
  override set textContent(value: string) { this.data = String(value); }
}
type Simple = { tag: string; ids: string[]; classes: string[]; attrs: Array<[string, string | null]>; nots: Simple[][] };
function splitTop(text: string): string[] {
  const out: string[] = []; let depth = 0, cur = '';
  for (const ch of text) {
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
function compound(text: string): Simple {
  const s: Simple = { tag: '', ids: [], classes: [], attrs: [], nots: [] };
  let i = 0;
  const word = () => { const m = /^[\w-]+/.exec(text.slice(i)); assert.ok(m, 'selector ' + text); i += m[0].length; return m[0]; };
  if (/^[a-z]/i.test(text)) s.tag = word().toUpperCase();
  while (i < text.length) {
    const ch = text[i];
    if (ch === '.') { i++; s.classes.push(word()); }
    else if (ch === '#') { i++; s.ids.push(word()); }
    else if (ch === '[') {
      const end = text.indexOf(']', i), body = text.slice(i + 1, end), eq = body.indexOf('=');
      s.attrs.push(eq < 0 ? [body, null] : [body.slice(0, eq), body.slice(eq + 1).replace(/^["']|["']$/g, '')]);
      i = end + 1;
    } else if (text.startsWith(':not(', i)) {
      let depth = 0, j = i + 4;
      for (; j < text.length; j++) { if (text[j] === '(') depth++; if (text[j] === ')' && --depth === 0) break; }
      s.nots.push(splitTop(text.slice(i + 5, j)).map(compound));
      i = j + 1;
    } else throw new Error('unsupported selector ' + text);
  }
  return s;
}
function hits(el: El, s: Simple): boolean {
  if (s.tag && el.tagName !== s.tag) return false;
  if (s.ids.some(id => el.id !== id)) return false;
  if (s.classes.some(c => !el.classList.contains(c))) return false;
  if (s.attrs.some(([k, v]) => { const got = el.getAttribute(k); return v === null ? got == null : got !== v; })) return false;
  return s.nots.every(list => !list.some(n => hits(el, n)));
}
class El extends Base {
  readonly tagName: string; kids: Base[] = []; attrs = new Map<string, string>(); listeners = new Map<string, Listener[]>();
  style: Record<string, string> = {}; hidden = false; disabled = false; open = false; readOnly = false;
  selectionStart = 0; selectionEnd = 0; selectionDirection = 'none'; private val = ''; private tab: number | null = null;
  [key: string]: Any;
  constructor(doc: Doc, tag: string) { super(doc); this.tagName = tag.toUpperCase(); }
  override get nodeType() { return 1; }
  // As in a browser: setting a field's value puts the caret at its end.
  get value() { return this.val; }
  set value(v: string) { this.val = String(v); this.selectionStart = this.selectionEnd = this.val.length; }
  setSelectionRange(start: number, end: number, dir = 'none') { this.selectionStart = start; this.selectionEnd = end; this.selectionDirection = dir; }
  get id() { return this.attrs.get('id') ?? ''; }
  set id(value: string) { this.attrs.set('id', String(value)); }
  get className() { return this.attrs.get('class') ?? ''; }
  set className(value: string) { this.attrs.set('class', String(value)); }
  get classList() {
    const names = () => new Set(this.className.split(/\s+/).filter(Boolean));
    const write = (set: Set<string>) => { this.className = [...set].join(' '); };
    return {
      add: (...n: string[]) => { const set = names(); n.forEach(x => set.add(x)); write(set); },
      remove: (...n: string[]) => { const set = names(); n.forEach(x => set.delete(x)); write(set); },
      toggle: (n: string, on?: boolean) => { const set = names(); const want = on ?? !set.has(n); if (want) set.add(n); else set.delete(n); write(set); return want; },
      contains: (n: string) => names().has(n),
    };
  }
  get dataset(): Record<string, string> {
    const key = (k: string) => 'data-' + k.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
    return new Proxy({}, {
      get: (_t, k: string) => this.attrs.get(key(k)),
      set: (_t, k: string, v) => { this.attrs.set(key(k), String(v)); return true; },
      deleteProperty: (_t, k: string) => { this.attrs.delete(key(k)); return true; },
    });
  }
  get tabIndex() { return this.tab ?? (['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'A'].includes(this.tagName) ? 0 : -1); }
  set tabIndex(value: number) { this.tab = Number(value); this.attrs.set('tabindex', String(value)); }
  setAttribute(k: string, v: unknown) { this.attrs.set(k, String(v)); }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  removeAttribute(k: string) { this.attrs.delete(k); }
  hasAttribute(k: string) { return this.attrs.has(k); }
  get children(): El[] { return this.kids.filter((k): k is El => k instanceof El); }
  get childNodes() { return this.kids; }
  get firstChild() { return this.kids[0] ?? null; }
  get lastChild() { return this.kids.at(-1) ?? null; }
  override get textContent(): string { return this.kids.map(k => k.textContent).join(''); }
  override set textContent(value: string) { this.replaceChildren(); if (value !== '' && value != null) this.append(String(value)); }
  private adopt(item: Base | string): Base {
    const n = typeof item === 'string' ? new TextNode(this.doc, item) : item;
    n.remove();
    n.parent = this;
    return n;
  }
  append(...items: Array<Base | string>) { for (const item of items) this.kids.push(this.adopt(item)); }
  after(...items: Array<Base | string>) {
    const p = this.parent!;
    let at = p.kids.indexOf(this) + 1;
    for (const item of items) { const n = p.adopt(item); p.kids.splice(at++, 0, n); }
  }
  replaceChildren(...items: Array<Base | string>) { for (const k of [...this.kids]) k.remove(); this.append(...items); }
  contains(n: unknown): boolean { for (let x = n as Base | null; x; x = x.parent) if (x === this) return true; return false; }
  addEventListener(type: string, fn: (ev: Ev) => unknown) {
    const list = this.listeners.get(type) ?? [];
    list.push({ fn });
    this.listeners.set(type, list);
  }
  removeEventListener() { /* unused */ }
  dispatchEvent(ev: Ev) { return this.doc.dispatch(this, ev); }
  click() { if (!this.disabled) this.dispatchEvent(new Ev('click')); }
  // Focus moves with focusout on the element left and focusin on the one reached, as in a browser.
  focus() {
    if (!this.isConnected || this.disabled) return;
    const was = this.doc.activeElement;
    if (was === this) return;
    this.doc.focusCalls++;
    if (was !== this.doc.body) was.dispatchEvent(new Ev('focusout', { relatedTarget: this }));
    this.doc.activeElement = this;
    this.dispatchEvent(new Ev('focusin', { relatedTarget: was === this.doc.body ? null : was }));
  }
  getBoundingClientRect() { return { top: 0, bottom: 20, left: 0, right: 100, width: 100, height: 20 }; }
  get offsetWidth() { return 100; }
  scrollIntoView() { /* layout is not modelled */ }
  matches(sel: string) { return splitTop(sel).map(compound).some(s => hits(this, s)); }
  closest(sel: string): El | null { for (let n: El | null = this; n; n = n.parent) if (n.matches(sel)) return n; return null; }
  querySelectorAll(sel: string): El[] { const list = splitTop(sel).map(compound); return all(this).filter(e => list.some(s => hits(e, s))); }
  querySelector(sel: string): El | null { return this.querySelectorAll(sel)[0] ?? null; }
}
const all = (root: El): El[] => root.children.flatMap(c => [c, ...all(c)]);
class Doc {
  body: El; activeElement: El; listeners = new Map<string, Listener[]>(); visibilityState = 'visible'; focusCalls = 0;
  constructor() { this.body = new El(this, 'body'); this.activeElement = this.body; }
  createElement(tag: string) { return new El(this, tag); }
  createElementNS(_ns: string, tag: string) { return new El(this, tag); }
  createTextNode(text: string) { return new TextNode(this, text); }
  getElementById(id: string) { return all(this.body).find(e => e.id === id) ?? null; }
  querySelector(sel: string) { return this.body.querySelector(sel); }
  addEventListener(type: string, fn: (ev: Ev) => unknown) { const list = this.listeners.get(type) ?? []; list.push({ fn }); this.listeners.set(type, list); }
  // A focused element taken out of the page leaves focus nowhere in particular (no event, as Chrome long did).
  lost(n: Base) { if (n instanceof El && n.contains(this.activeElement)) this.activeElement = this.body; }
  dispatch(target: El, ev: Ev) {
    ev.target = target;
    const run = (host: El | Doc, list: Listener[] | undefined) => {
      for (const l of [...(list ?? [])]) { if (ev.halted) return; ev.currentTarget = host; l.fn(ev); }
    };
    for (let n: El | null = target; n && !ev.stopped; n = ev.bubbles ? n.parent : null) run(n, n.listeners.get(ev.type));
    if (!ev.stopped && ev.bubbles) run(this, this.listeners.get(ev.type));
    return !ev.defaultPrevented;
  }
}

// ---------------------------------------------------------------- the fake engine
const failure = (status: number, message: string, code?: string) => Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
function deferred<T = unknown>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
let revs = 0;
const rev = () => 'sha256:' + (++revs).toString(16).padStart(64, '0');
type Entry = Record<string, Any>;
// GET /xbot-api/memory/profile|taste and POST …/:id/actions, as server/xbot/memory.ts answers them.
function engine() {
  const lists: Record<string, Entry[]> = {
    profile: [
      { id: 'capsule', title: '关于你', content: '在上海工作\n喜欢简短回答', revision: rev(), status: 'active', pendingCount: 0, updatedAt: Date.now() },
      { id: 'work', title: '工作', content: '设计师', revision: rev(), status: 'active', pendingCount: 0 },
    ],
    taste: [
      { id: 'taste-1', title: '先给结论', content: '回答先给结论\n\n先说结论，再说为什么\n\n讨论方案时', revision: rev(), status: 'active', pendingCount: 2,
        takeaway: '回答先给结论', scene: '讨论方案时', quotes: ['先说结论，再说为什么'], candidate: { revision: rev(), takeaway: '先结论，后理由' } },
      { id: 'taste-3', title: '用中文', content: '用中文回答', revision: rev(), status: 'active', pendingCount: 0, takeaway: '用中文回答', scene: '', quotes: [] },
      { id: 'taste-2', title: '少用表情', content: '少用表情', revision: rev(), status: 'retired', pendingCount: 1,
        takeaway: '少用表情', scene: '', quotes: [], candidate: { revision: rev(), takeaway: '不用表情' } },
    ],
  };
  const done = new Map<string, { sig: string; res: Any }>();
  const posts: Array<{ kind: string; id: string; body: Any; opt: Any }> = [];
  const reads: string[] = [];
  const eng = {
    lists, posts, reads,
    // Set to answer a list read or an action otherwise (throw, or a promise to hold it).
    read: null as null | ((kind: string) => unknown),
    act: null as null | ((kind: string, id: string, body: Any) => unknown),
    // GET …/:id/source?revision=…: by default what the server says once the revision shown is not the one held (409), else nothing recorded.
    source: null as null | ((kind: string, id: string, revision: string | null) => unknown),
    entry: (kind: string, id: string) => lists[kind]!.find(e => e.id === id),
    list(kind: string) { return { kind, readStatus: 'ready', entries: plain(lists[kind]) }; },
    apply(kind: string, id: string, body: Any) {
      const { requestId, ...rest } = body;
      const sig = JSON.stringify(rest);
      const was = done.get(requestId);
      if (was) {
        if (was.sig !== sig) throw failure(409, '这次修改和之前的请求不一致，重新读取后再试', 'idempotency_conflict');
        return { ...was.res, outcome: 'replayed' };
      }
      const e = eng.entry(kind, id);
      if (!e) throw failure(404, '没有找到这条记忆，或当前已无法修改', 'not_available');
      if (e.revision !== body.expectedRevision) throw failure(409, '这条记忆已经更新，重新读取后再试', 'stale_revision');
      if (body.action !== 'hard_forget' && e.status !== 'active') throw failure(404, '没有找到这条记忆，或当前已无法修改', 'not_available');
      let res: Any;
      if (body.action === 'hard_forget') {
        lists[kind] = lists[kind]!.filter(x => x !== e);
        res = { action: 'hard_forget', outcome: 'applied', memoryId: id, forgetScope: { canonicalMemory: 'deleted', derivedProjections: 'invalidated', originalSource: 'preserved', immutableAudit: 'retained' } };
      } else {
        if (body.action === 'replace_content') e.content = body.content;
        if (body.action === 'correct') {
          if ('takeaway' in body.patch) e.takeaway = body.patch.takeaway;
          if ('scene' in body.patch) e.scene = body.patch.scene;
        }
        if (body.action === 'confirm_takeaway') {
          if (!e.candidate || e.candidate.revision !== body.candidateRevision) throw failure(409, '这条待确认的要点已经变化，重新读取后再试', 'candidate_unavailable');
          e.takeaway = body.takeaway;
          delete e.candidate;
          e.pendingCount = Math.max(0, e.pendingCount - 1);
        }
        if (body.action === 'retire') e.status = 'retired';
        if (kind === 'taste') e.content = [e.takeaway, ...e.quotes, e.scene].filter(Boolean).join('\n\n');
        e.revision = rev();
        res = { action: body.action, outcome: 'applied', memoryId: id, revision: e.revision, status: e.status };
      }
      done.set(requestId, { sig, res });
      return res;
    },
  };
  return eng;
}
type Engine = ReturnType<typeof engine>;

// ---------------------------------------------------------------- the page
type Call = { path: string; method: string; body?: Any; opt: Any };
function page(eng: Engine, opts: { crypto?: unknown } = {}) {
  const doc = new Doc();
  const h = (tag: string, props: Record<string, unknown> = {}, ...kids: Array<El | string>) => {
    const e = doc.createElement(tag);
    Object.assign(e, props);
    e.append(...kids);
    return e;
  };
  const thread = h('div', { id: 'thread', className: 'thread' });
  // The drawer: its body is replaced on every redraw (app.js paintPanel), the memory page put back in it.
  const drawer = h('aside', { className: 'panel open' });
  doc.body.append(h('main', { className: 'main' }, thread), drawer);
  let closed = 0;
  // app.js: Escape anywhere puts the drawer away, unless something under it took the key first.
  doc.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closed++; });
  let now = 0, seq = 0;
  const timers = new Map<number, { fn: () => void; at: number }>();
  const advance = async (ms: number) => {
    now += ms;
    for (const [id, t] of [...timers].sort((a, b) => a[1].at - b[1].at)) if (t.at <= now && timers.has(id)) { timers.delete(id); t.fn(); }
    await settle();
  };
  const window: Any = { addEventListener: () => {} };
  const context = vm.createContext({
    window, document: doc, URLSearchParams, console, Date,
    setTimeout: (fn: () => void, ms = 0) => { const id = ++seq; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout: (id: number) => { timers.delete(id); },
    ...(opts.crypto ? { crypto: opts.crypto } : {}),
  });
  for (const file of ['client/public/chat-experience-rules.js', 'client/public/chat-experience.js']) vm.runInContext(read(file), context);
  const cx = window.ClowderExperience;
  const calls: Call[] = [];
  const api = async (path: string, opt: { method?: string; body?: unknown } = {}) => {
    const method = opt.method || 'GET';
    const call: Call = { path, method, ...(opt.body === undefined ? {} : { body: plain(opt.body) }), opt: plain(opt) };
    calls.push(call);
    const bare = path.split('?')[0]!;
    if (bare.endsWith('/activity')) return { threadId: 'thread-A', readStatus: 'ready', items: [], counts: {}, unread: 0, latestMessageId: null, errors: [] };
    const list = /^\/xbot-api\/memory\/(profile|taste)$/.exec(bare);
    if (list && method === 'GET') {
      eng.reads.push(list[1]!);
      const got = eng.read ? await eng.read(list[1]!) : undefined;
      return got ?? eng.list(list[1]!);
    }
    const source = /^\/xbot-api\/memory\/(profile|taste)\/([^/]+)\/source$/.exec(bare);
    if (source && method === 'GET') {
      const kind = source[1]!, id = decodeURIComponent(source[2]!), revision = new URLSearchParams(path.split('?')[1] ?? '').get('revision');
      const got = eng.source ? await eng.source(kind, id, revision) : undefined;
      if (got !== undefined) return got;
      if (eng.entry(kind, id)?.revision !== revision) throw failure(409, '这条记忆已经更新', 'stale_revision');
      return { status: 'not_recorded', sources: [] };
    }
    const action = /^\/xbot-api\/memory\/(profile|taste)\/([^/]+)\/actions$/.exec(bare);
    if (action && method === 'POST') {
      const kind = action[1]!, id = decodeURIComponent(action[2]!);
      eng.posts.push({ kind, id, body: call.body, opt: call.opt });
      const held = eng.act ? await eng.act(kind, id, call.body) : undefined;
      return held ?? eng.apply(kind, id, call.body);
    }
    if (bare === '/xbot-api/memory/matters') return { kind: 'matters', readStatus: 'ready', entries: [{ id: 'matter_1', title: '搬家准备', content: '整理合同', revision: 3, status: 'active', entryCount: 1 }] };
    if (bare.endsWith('/memory')) return { memory: [] };
    throw failure(404, 'unexpected ' + method + ' ' + path);
  };
  cx.init({
    api, thread,
    icon: (name: string, extra?: string) => { const s = doc.createElementNS('svg', 'svg'); s.className = 'icon' + (extra ? ' ' + extra : ''); s.dataset.icon = name; return s; },
    visibleError: (e: Any, fallback?: string) => (e && /\p{Script=Han}/u.test(e.message) ? e.message : fallback || '操作失败'),
    face: (id: string, name: string) => h('span', { className: 'avatar xs', title: name || id }),
    peer: () => false,
    obscured: () => false,
  });
  const ada = { type: 'bot', id: 'Ada' };
  // Opens a cat's 记忆 as the drawer does; redraw() is the drawer drawing itself again.
  const show = (sel: Any = ada) => {
    cx.select(sel);
    const body = h('div', { className: 'tab-body' });
    body.append(cx.memoryView(sel, { memory: [] }));
    drawer.replaceChildren(body);
    return body.firstChild as El;
  };
  let root = show();
  const redraw = async (sel: Any = ada) => {
    drawer.replaceChildren();
    const body = h('div', { className: 'tab-body' });
    body.append(cx.memoryView(sel, { memory: [] }));
    drawer.append(body);
    root = body.firstChild as El;
    await settle();
  };
  const fold = (kind: string) => root.querySelectorAll('details').find(d => d.classList.contains('cx-fold') && d.dataset.kind === kind)!;
  const body = (kind: string) => fold(kind).querySelector('.cx-fold-body')!;
  const open = async (kind: string) => { const f = fold(kind); f.open = true; f.dispatchEvent(new Ev('toggle', { bubbles: false })); await settle(); };
  const shut = async (kind: string) => { const f = fold(kind); f.open = false; f.dispatchEvent(new Ev('toggle', { bubbles: false })); await settle(); };
  const card = (kind: string, title: string) => {
    const c = body(kind).querySelectorAll('.cx-entry').find(x => textOf(x.querySelector('.k')!).startsWith(title));
    assert.ok(c, 'no card ' + title);
    return c;
  };
  const posts = () => calls.filter(c => c.method !== 'GET');
  return {
    doc, cx, calls, posts, h, advance, drawer, show, redraw, fold, body, open, shut, card,
    get root() { return root; }, set root(r: El) { root = r; },
    closed: () => closed,
  };
}
const textOf = (root: El) => root.textContent;
const buttons = (root: El, text: string) => all(root).filter(e => e.tagName === 'BUTTON' && e.textContent === text);
const button = (root: El, text: string) => { const b = buttons(root, text)[0]; assert.ok(b, 'no button ' + text + ' in 「' + textOf(root) + '」'); return b; };
const controls = (root: El) => all(root).filter(e => ['BUTTON', 'TEXTAREA', 'INPUT', 'SELECT'].includes(e.tagName)).map(e => e.tagName === 'TEXTAREA' ? 'textarea' : textOf(e));
const fields = (root: El) => all(root).filter(e => e.tagName === 'TEXTAREA');
const same = (actual: unknown, expected: unknown, message = 'the same element') => assert.ok(actual === expected, message);
// What the editor of a card says could not be done (its role=alert line).
const alertIn = (card: El) => card.querySelector('.cx-edit')?.querySelector('[role=alert]') ?? null;
const key = (doc: Doc, target: El, k: string, extra: Record<string, unknown> = {}) => { const ev = new Ev('keydown', { key: k, ...extra }); target.dispatchEvent(ev); return ev; };
const type = (t: El, text: string, extra: Record<string, unknown> = {}) => { t.value = text; t.dispatchEvent(new Ev('input', extra)); };
const press = async (b: El) => { b.focus(); b.click(); await settle(); };
const REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{31,199}$/;

// ---------------------------------------------------------------- rules
function rules() {
  const window: Any = {};
  vm.runInNewContext(read('client/public/chat-experience-rules.js'), { window });
  return window.ClowderExperienceRules;
}

test('item 76 rules: a preference keeps its parts (the point, the owner\'s own words, the scene, a proposed point with its revision); an older answer without them is only its content', () => {
  const X = rules();
  const m = X.memory({ kind: 'taste', readStatus: 'ready', entries: [
    { id: 'a', title: '先给结论', content: 'x', revision: 'r1', status: 'active', takeaway: ' 回答先给结论\r\n再细说 ', scene: '讨论时', quotes: ['原话一', '  ', 7, '原话二'], candidate: { revision: 'c1', takeaway: ' 先结论 ' } },
    { id: 'b', title: '', content: 'y', revision: 'r2', status: 'active', takeaway: null, scene: '', quotes: [], candidate: { revision: '', takeaway: '没有版本' } },
    { id: 'c', title: '旧', content: '只有内容', revision: 'r3', status: 'active' },
    { id: 'd', content: 'z', revision: 'r4', status: 'active', takeaway: '', candidate: { revision: 'c2', takeaway: '  ' } },
  ] }, 'taste');
  const [a, b, c, d] = m.entries;
  assert.deepEqual(plain([a.structured, a.takeaway, a.scene, a.quotes, a.candidate]), [true, '回答先给结论\n再细说', '讨论时', ['原话一', '原话二'], { revision: 'c1', takeaway: '先结论' }]);
  assert.deepEqual(plain([b.structured, b.takeaway, b.candidate]), [true, null, null], 'a proposed point without its own revision is not one that can be taken');
  assert.deepEqual(plain([c.structured, c.takeaway, c.scene, c.quotes, c.candidate, c.content]), [false, null, '', [], null, '只有内容']);
  assert.deepEqual(plain([d.structured, d.takeaway, d.candidate]), [true, null, null], 'an empty point is none; a proposed point without words is none');
  // 关于你 has no such parts.
  const p = X.memory({ kind: 'profile', readStatus: 'ready', entries: [{ id: 'capsule', content: '在上海', revision: 'r', status: 'active', takeaway: '不该出现' }] }, 'profile');
  assert.equal(Object.hasOwn(p.entries[0], 'takeaway'), false);
  assert.equal(Object.hasOwn(p.entries[0], 'structured'), false);
});

test('item 76 rules: what an entry offers is what the engine takes — 修改 only while active, 采用要点 only with a proposed point, 停用 only for an active preference, 忘掉 always; nothing without a revision, nothing for 事项', () => {
  const X = rules();
  const can = (kind: string, e: Any) => { const c = X.memoryActions(kind, e); return ['edit', 'adopt', 'retire', 'forget'].filter(k => c[k]); };
  const base = { id: 'x', revision: 'r1', status: 'active' };
  assert.deepEqual(can('profile', base), ['edit', 'forget']);
  assert.deepEqual(can('profile', { ...base, status: 'retired' }), ['forget']);
  assert.deepEqual(can('profile', { ...base, status: 'unknown' }), ['forget']);
  assert.deepEqual(can('profile', { ...base, revision: '' }), [], 'no revision to send: nothing');
  assert.deepEqual(can('taste', { ...base, structured: true }), ['edit', 'retire', 'forget']);
  assert.deepEqual(can('taste', { ...base, structured: true, candidate: { revision: 'c', takeaway: 't' } }), ['edit', 'adopt', 'retire', 'forget']);
  assert.deepEqual(can('taste', { ...base, structured: false }), ['retire', 'forget'], 'parts not known: not edited');
  // The engine refuses everything but forgetting on a retired preference (TasteMemoryLifecycleService: not_available).
  assert.deepEqual(can('taste', { ...base, status: 'retired', structured: true, candidate: { revision: 'c', takeaway: 't' } }), ['forget']);
  assert.deepEqual(can('taste', { ...base, status: 'unknown', structured: true }), ['forget']);
  assert.deepEqual(can('matters', base), []);
  assert.deepEqual(can('profile', null), []);
});

test('item 76 rules: the bodies are built from what was typed — trimmed, checked against the engine\'s limits, nothing for no change, a preference\'s changed parts only and never its quotes', () => {
  const X = rules();
  assert.deepEqual(plain(X.LIMIT), { content: 20000, takeaway: 500, scene: 8000 });
  // 关于你: the whole text.
  assert.deepEqual(plain(X.profileEdit('在上海', '  在杭州\r\n ')), { body: { action: 'replace_content', content: '在杭州' } });
  assert.deepEqual(plain(X.profileEdit('在上海', ' 在上海 \n')), { unchanged: true });
  assert.deepEqual(plain(X.profileEdit('在上海', ' \n ')), { issue: '内容不能为空。' });
  assert.deepEqual(plain(X.profileEdit('', 'x'.repeat(20001))), { issue: '内容最多 20000 字。' });
  assert.ok(X.profileEdit('', 'x'.repeat(20000)).body);
  // 你的偏好: only what changed from what the editor opened with.
  const from = { takeaway: '回答先给结论', scene: '讨论方案时' };
  assert.deepEqual(plain(X.tasteEdit(from, { takeaway: '回答先给结论', scene: '讨论方案时' })), { unchanged: true });
  assert.deepEqual(plain(X.tasteEdit(from, { takeaway: ' 先给结论 ', scene: '讨论方案时 ' })), { body: { action: 'correct', patch: { takeaway: '先给结论' } } });
  assert.deepEqual(plain(X.tasteEdit(from, { takeaway: '回答先给结论', scene: '评审时' })), { body: { action: 'correct', patch: { scene: '评审时' } } });
  assert.deepEqual(plain(X.tasteEdit(from, { takeaway: '', scene: '讨论方案时' })), { body: { action: 'correct', patch: { takeaway: null } } }, 'a point cleared goes as null');
  assert.deepEqual(plain(X.tasteEdit(from, { takeaway: '回答先给结论', scene: '  ' })), { issue: '当时的背景不能清空。', field: 'scene' });
  assert.deepEqual(plain(X.tasteEdit({ takeaway: '要点', scene: '' }, { takeaway: '', scene: '' })), { issue: '要点和当时的背景不能都空着。', field: 'takeaway' });
  assert.deepEqual(plain(X.tasteEdit({ takeaway: '', scene: '' }, { takeaway: '', scene: '' })), { unchanged: true });
  assert.deepEqual(plain(X.tasteEdit({ takeaway: '', scene: '' }, { takeaway: '新的要点', scene: '' })), { body: { action: 'correct', patch: { takeaway: '新的要点' } } });
  assert.deepEqual(plain(X.tasteEdit(from, { takeaway: 'x'.repeat(501), scene: '' })), { issue: '要点最多 500 字。', field: 'takeaway' });
  assert.deepEqual(plain(X.tasteEdit(from, { takeaway: '', scene: 'x'.repeat(8001) })), { issue: '当时的背景最多 8000 字。', field: 'scene' });
  assert.doesNotMatch(JSON.stringify(X.tasteEdit({ ...from, quotes: ['原话'] }, { takeaway: '新', scene: '新背景', quotes: ['改过的原话'] })), /quotes|原话/, 'the owner\'s words are never sent');
  // 采用要点 with the point as the owner left it.
  assert.deepEqual(plain(X.candidateEdit(' 先结论，后理由 ')), { body: { action: 'confirm_takeaway', takeaway: '先结论，后理由' } });
  assert.deepEqual(plain(X.candidateEdit('  ')), { issue: '要点不能为空。' });
  assert.deepEqual(plain(X.candidateEdit('x'.repeat(501))), { issue: '要点最多 500 字。' });
});

test('item 76 rules: done is only the engine\'s answer for this entry and this action; a refusal keeps the server\'s words, 409 and 404 offer to read again, no answer or a 5xx says it is not known', () => {
  const X = rules();
  const ok = { action: 'replace_content', outcome: 'applied', memoryId: 'capsule', revision: 'sha256:x', status: 'active' };
  assert.equal(X.memoryReceipt(ok, 'replace_content', 'capsule'), true);
  assert.equal(X.memoryReceipt({ ...ok, outcome: 'replayed' }, 'replace_content', 'capsule'), true, 'a request already done, answered again');
  assert.equal(X.memoryReceipt({ ...ok, outcome: 'pending' }, 'replace_content', 'capsule'), false);
  assert.equal(X.memoryReceipt(ok, 'replace_content', 'other'), false);
  assert.equal(X.memoryReceipt(ok, 'correct', 'capsule'), false);
  assert.equal(X.memoryReceipt({ ...ok, revision: '' }, 'replace_content', 'capsule'), false);
  assert.equal(X.memoryReceipt({ ...ok, action: 'retire', status: 'active' }, 'retire', 'capsule'), false, 'retiring leaves it retired');
  assert.equal(X.memoryReceipt({ ...ok, action: 'retire', status: 'retired' }, 'retire', 'capsule'), true);
  const forgot = { action: 'hard_forget', outcome: 'applied', memoryId: 'capsule', forgetScope: { canonicalMemory: 'deleted' } };
  assert.equal(X.memoryReceipt(forgot, 'hard_forget', 'capsule'), true);
  assert.equal(X.memoryReceipt({ ...forgot, forgetScope: { canonicalMemory: 'kept' } }, 'hard_forget', 'capsule'), false);
  assert.equal(X.memoryReceipt({ ...forgot, forgetScope: undefined }, 'hard_forget', 'capsule'), false);
  for (const bad of [null, undefined, 'ok', [], {}]) assert.equal(X.memoryReceipt(bad, 'retire', 'capsule'), false);

  const err = (status: number | undefined, message: string) => plain(X.memoryActionError(Object.assign(new Error(message), status === undefined ? {} : { status })));
  assert.deepEqual(err(409, '这条记忆已经更新，重新读取后再试'), { kind: 'changed', text: '这条记忆已经更新，重新读取后再试', reread: true });
  assert.deepEqual(err(409, 'stale_revision'), { kind: 'changed', text: '这条已经更新，重新读取后再试', reread: true }, 'never the engine\'s code');
  assert.deepEqual(err(404, '没有找到这条记忆，或当前已无法修改。'), { kind: 'missing', text: '没有找到这条记忆，或当前已无法修改', reread: true });
  assert.deepEqual(err(400, '修改后的内容不符合要求，请精简或调整后再试'), { kind: 'refused', text: '修改后的内容不符合要求，请精简或调整后再试', reread: false });
  assert.deepEqual(err(400, 'Invalid input'), { kind: 'refused', text: '改的内容不符合要求', reread: false });
  assert.deepEqual(err(403, 'forbidden'), { kind: 'denied', text: '没有权限修改', reread: false });
  assert.deepEqual(err(503, '记忆修改暂时不可用，若已提交请重新读取后再确认'), { kind: 'unsure', text: '记忆修改暂时不可用，若已提交请重新读取后再确认', reread: true });
  assert.deepEqual(err(undefined, '连不上 clowder-bot'), { kind: 'unsure', text: '连不上 clowder-bot，没能确认有没有改好', reread: true });
  assert.deepEqual(err(0, ''), { kind: 'unsure', text: '没能确认有没有改好，可以重新读取看看', reread: true });
  assert.deepEqual(err(500, 'Internal Server Error'), { kind: 'unsure', text: '没能确认有没有改好，可以重新读取看看', reread: true });
});

// ---------------------------------------------------------------- 关于你
test('item 76 关于你 › 修改: in place of the words, with what is saved in the field; 保存 sends the change with the revision shown and a request ID, holds the entry while it is out, then reads the list again and says it once the engine has it', async () => {
  const eng = engine(), p = page(eng);
  await p.open('profile');
  const c = () => p.card('profile', '关于你');
  // Quiet links beside 来源, nothing else: no field until 修改.
  assert.deepEqual(controls(c()), ['修改', '忘掉']);
  const foot = c().querySelector('.cx-foot')!;
  assert.deepEqual(foot.children.map(x => x.className), ['task-details cx-src', 'cx-mem-acts'], '来源 and the links share the card\'s foot');
  assert.equal(button(c(), '修改').getAttribute('aria-label'), '修改：关于你');
  await press(button(c(), '修改'));
  const t = fields(c())[0]!;
  assert.equal(t.value, '在上海工作\n喜欢简短回答', 'what is saved, as it is');
  same(p.doc.activeElement, t, 'the field has focus');
  assert.deepEqual([t.selectionStart, t.selectionEnd], [t.value.length, t.value.length], 'the caret at the end');
  assert.equal(t.getAttribute('aria-label'), '关于你');
  assert.equal(t.maxLength, 20000);
  assert.equal(c().querySelector('.cx-content'), null, 'the editor stands where the words were');
  assert.deepEqual(controls(c()), ['textarea', '取消', '保存'], 'the entry\'s own links step aside while it is edited');
  assert.equal(c().querySelector('.cx-edit')!.getAttribute('role'), 'group');

  // 保存 while the answer is out: held in place, focus kept, a second press sends nothing.
  const hold = deferred<void>();
  eng.act = async () => { await hold.promise; return undefined; };
  type(t, '在杭州工作\n喜欢简短回答');
  const save = button(c(), '保存');
  await press(save);
  assert.equal(eng.posts.length, 1);
  const sent = eng.posts[0]!;
  assert.deepEqual(Object.keys(sent.body).sort(), ['action', 'content', 'expectedRevision', 'requestId']);
  assert.equal(sent.body.action, 'replace_content');
  assert.equal(sent.body.content, '在杭州工作\n喜欢简短回答');
  assert.equal(sent.body.expectedRevision, eng.entry('profile', 'capsule')!.revision);
  assert.match(sent.body.requestId, REQUEST_ID);
  assert.equal(sent.opt.serverError, true, 'a 5xx keeps the server\'s own words');
  const busy = button(c(), '正在保存…');
  same(busy, save, 'the same button, held');
  assert.equal(busy.getAttribute('aria-busy'), 'true');
  assert.equal(busy.getAttribute('aria-disabled'), 'true');
  assert.equal(button(c(), '取消').getAttribute('aria-disabled'), 'true');
  assert.equal(busy.disabled, false, 'never disabled: focus stays on it');
  same(p.doc.activeElement, busy, 'focus stays where it was');
  assert.equal(fields(c())[0]!.readOnly, true, 'the text is held while it goes');
  busy.click();
  button(c(), '取消').click();
  await settle();
  assert.equal(eng.posts.length, 1, 'one change at a time');
  assert.ok(fields(c())[0], 'still open');
  const readsBefore = eng.reads.length;
  eng.act = null;
  hold.resolve();
  await settle();
  // The list is read again; the card shows what the engine holds.
  assert.equal(eng.reads.length, readsBefore + 1, 'read again after the change');
  assert.equal(textOf(c().querySelector('.cx-content')!), '在杭州工作\n喜欢简短回答');
  assert.equal(fields(c()).length, 0);
  const said = c().querySelector('.cx-done')!;
  assert.equal(textOf(said), '已保存。');
  assert.equal(said.getAttribute('role'), 'status');
  same(p.doc.activeElement, button(c(), '修改'), 'focus back on 修改');
  // Folding 关于你 lets go of what was said.
  await p.shut('profile');
  await p.open('profile');
  assert.equal(c().querySelector('.cx-done'), null);
  assert.equal(p.closed(), 0);
});

test('item 76 关于你 › 修改: no change closes it without a request; empty is said at the field (and goes once it is typed in); Escape closes the editor, never the drawer, and waits while a change is out', async () => {
  const eng = engine(), p = page(eng);
  await p.open('profile');
  const c = () => p.card('profile', '关于你');
  await press(button(c(), '修改'));
  type(fields(c())[0]!, '  在上海工作\n喜欢简短回答 \n');
  await press(button(c(), '保存'));
  assert.equal(eng.posts.length, 0, 'nothing changed: nothing sent');
  assert.equal(fields(c()).length, 0, 'the editor closes');
  same(p.doc.activeElement, button(c(), '修改'), 'focus back on 修改');
  assert.equal(c().querySelector('.cx-done'), null, 'nothing said to have been saved');

  await press(button(c(), '修改'));
  type(fields(c())[0]!, ' \n ');
  await press(button(c(), '保存'));
  assert.equal(eng.posts.length, 0);
  const alert = alertIn(c())!;
  assert.equal(textOf(alert).trim(), '内容不能为空。');
  assert.equal(fields(c())[0]!.getAttribute('aria-invalid'), 'true');
  same(p.doc.activeElement, fields(c())[0], 'focus on the field to fix');
  const t = fields(c())[0]!;
  type(t, '新');
  assert.equal(alertIn(c()), null, 'typing takes the complaint away');
  assert.equal(t.hasAttribute('aria-invalid'), false);
  same(fields(c())[0], t, 'the same field, in place');

  // Escape: the editor closes, focus back on 修改, the drawer stays.
  const esc = key(p.doc, t, 'Escape');
  assert.equal(esc.stopped, true);
  await settle();
  assert.equal(fields(c()).length, 0);
  same(p.doc.activeElement, button(c(), '修改'), 'focus back on 修改');
  assert.equal(p.closed(), 0, 'the drawer is still open');
  // Escape while composing text is the input method's own.
  await press(button(c(), '修改'));
  key(p.doc, fields(c())[0]!, 'Escape', { isComposing: true });
  await settle();
  assert.ok(fields(c())[0], 'still open while composing');
  // While a change is out, Escape stops at the editor and does nothing.
  const hold = deferred<void>();
  eng.act = async () => { await hold.promise; return undefined; };
  type(fields(c())[0]!, '在苏州');
  await press(button(c(), '保存'));
  key(p.doc, fields(c())[0]!, 'Escape');
  await settle();
  assert.ok(fields(c())[0], 'still there while it is out');
  assert.equal(p.closed(), 0);
  eng.act = null;
  hold.resolve();
  await settle();
  assert.match(textOf(c()), /在苏州/);
});

test('item 76 关于你 › 修改: what is typed, the selection and focus survive the drawer drawing itself again, a background read of the list, and folding and opening 关于你; a change made elsewhere meanwhile shows above the editor and never replaces the typing', async () => {
  const eng = engine(), p = page(eng);
  await p.open('profile');
  const c = () => p.card('profile', '关于你');
  await press(button(c(), '修改'));
  const t = fields(c())[0]!;
  type(t, '我在杭州，做设计');
  t.setSelectionRange(2, 4, 'forward');
  // The drawer draws itself again (app.js paintPanel after a poll): the same page goes back into a new body.
  await p.redraw();
  same(fields(c())[0], t, 'the same field');
  assert.equal(t.value, '我在杭州，做设计');
  same(p.doc.activeElement, t, 'focus is back in the field');
  assert.deepEqual([t.selectionStart, t.selectionEnd, t.selectionDirection], [2, 4, 'forward'], 'and the selection');
  // Focus put somewhere else on purpose stays there across the next redraw.
  const composer = p.h('textarea');
  p.doc.body.append(composer);
  composer.focus();
  await p.redraw();
  same(p.doc.activeElement, composer, 'nothing is taken back from the composer');
  t.focus();
  t.setSelectionRange(1, 1);

  // A second editor open on another entry, then the list read again in the background with this entry
  // changed elsewhere (folding and opening 关于你 reads it): the field and its text stay.
  await press(button(p.card('profile', '工作'), '修改'));
  t.focus();
  same(p.doc.activeElement, t);
  eng.lists.profile![0]!.content = '在上海工作（猫猫改过）';
  eng.lists.profile![0]!.revision = rev();
  await p.shut('profile');
  await p.open('profile');
  same(fields(c())[0], t, 'still the same field after the list was read again');
  assert.equal(t.value, '我在杭州，做设计', 'the typing is not replaced by what was read');
  same(p.doc.activeElement, t, 'focus kept through the redraw');
  assert.deepEqual([t.selectionStart, t.selectionEnd], [1, 1]);
  // What is saved now shows above the editor, said once.
  assert.equal(textOf(c().querySelector('.cx-content')!), '在上海工作（猫猫改过）');
  assert.equal(textOf(c().querySelector('.cx-edit-info')!), '这条刚更新过，上面是现在保存的内容。');
  assert.equal(c().querySelector('.cx-edit-info')!.hidden, false);
  // 保存 now goes with the revision shown, so the engine takes it.
  const shown = eng.lists.profile![0]!.revision;
  await press(button(c(), '保存'));
  assert.equal(eng.posts.at(-1)!.body.expectedRevision, shown);
  assert.match(textOf(c()), /我在杭州，做设计/);
  assert.equal(textOf(c().querySelector('.cx-done')!), '已保存。');
  // The other entry's editor stayed open as it was.
  assert.ok(fields(p.card('profile', '工作'))[0]);
});

test('item 76 关于你 › 修改: a refusal (409) keeps the typing open with the server\'s words and 重新读取; reading again keeps the typing and the next 保存 goes with the new revision and a new request ID', async () => {
  const eng = engine(), p = page(eng);
  await p.open('profile');
  const c = () => p.card('profile', '关于你');
  await press(button(c(), '修改'));
  type(fields(c())[0]!, '在杭州');
  // Changed elsewhere, not yet read here.
  const first = eng.lists.profile![0]!.revision;
  eng.lists.profile![0]!.revision = rev();
  await press(button(c(), '保存'));
  assert.equal(eng.posts.length, 1);
  assert.equal(eng.posts[0]!.body.expectedRevision, first);
  const alert = alertIn(c())!;
  assert.match(textOf(alert), /^这条记忆已经更新，重新读取后再试。\s?重新读取$/);
  assert.equal(fields(c())[0]!.value, '在杭州', 'the typing stays');
  assert.equal(fields(c())[0]!.readOnly, false);
  same(p.doc.activeElement, button(c(), '保存'), 'focus where it was');
  assert.equal(c().querySelector('.cx-done'), null, 'nothing said to be saved');
  // 重新读取: the list again; the typing untouched; what is saved now shows above.
  const reads = eng.reads.length;
  await press(button(c(), '重新读取'));
  assert.equal(eng.reads.length, reads + 1);
  assert.equal(fields(c())[0]!.value, '在杭州');
  assert.equal(alertIn(c()), null);
  same(p.doc.activeElement, fields(c())[0], 'focus on the field once 重新读取 has gone');
  assert.equal(textOf(c().querySelector('.cx-edit-info')!), '这条刚更新过，上面是现在保存的内容。');
  const shown = eng.lists.profile![0]!.revision;
  await press(button(c(), '保存'));
  assert.equal(eng.posts.length, 2);
  assert.equal(eng.posts[1]!.body.expectedRevision, shown, 'the revision read again');
  assert.notEqual(shown, first);
  assert.notEqual(eng.posts[1]!.body.requestId, eng.posts[0]!.body.requestId, 'another change: another request ID');
  assert.equal(textOf(c().querySelector('.cx-content')!), '在杭州');
  // A refusal of the change itself (invalid_content) keeps the server's words, with no 重新读取.
  await press(button(c(), '修改'));
  eng.act = () => { throw failure(400, '修改后的内容不符合要求，请精简或调整后再试', 'invalid_content'); };
  type(fields(c())[0]!, 'x'.repeat(400));
  await press(button(c(), '保存'));
  assert.match(textOf(alertIn(c())!), /^修改后的内容不符合要求，请精简或调整后再试。\s?$/);
  assert.deepEqual(buttons(c(), '重新读取'), []);
  assert.equal(fields(c())[0]!.value, 'x'.repeat(400));
});

test('item 76: one request ID per attempt — the same change tried again after no answer reuses it (the engine answers once), anything typed makes it a new one; with the browser\'s randomUUID or without it the ID is what the server takes', async () => {
  let made = 0, filled = 0;
  const uuid = { randomUUID: () => '0f1e2d3c-4b5a-6978-8796-' + (++made).toString(16).padStart(12, '0') };
  // Not a secure context (opened by a LAN address over http): no randomUUID, getRandomValues still there.
  const bytes = { getRandomValues: (a: Uint8Array) => { filled++; for (let i = 0; i < a.length; i++) a[i] = (i * 17 + filled) & 255; return a; } };
  for (const crypto of [undefined, uuid, bytes]) {
    const eng = engine(), p = page(eng, crypto ? { crypto } : {});
    await p.open('profile');
    const c = () => p.card('profile', '关于你');
    await press(button(c(), '修改'));
    type(fields(c())[0]!, '在杭州');
    // The first try reached the engine, but its answer was lost on the way back.
    let lose = true;
    eng.act = (kind, id, body) => {
      if (!lose) return undefined;
      lose = false;
      eng.apply(kind, id, body);
      throw failure(503, '记忆修改暂时不可用，若已提交请重新读取后再确认', 'mutation_unavailable');
    };
    await press(button(c(), '保存'));
    assert.match(textOf(alertIn(c())!), /^记忆修改暂时不可用，若已提交请重新读取后再确认。\s?重新读取$/);
    assert.equal(fields(c())[0]!.value, '在杭州');
    // 保存 again, nothing changed: the same request ID, and the engine says it was already done.
    await press(button(c(), '保存'));
    const [a, b] = eng.posts;
    assert.equal(b!.body.requestId, a!.body.requestId, 'the same attempt keeps its ID');
    assert.deepEqual({ ...b!.body, requestId: '' }, { ...a!.body, requestId: '' });
    assert.match(a!.body.requestId, REQUEST_ID);
    if (crypto === uuid) assert.equal(a!.body.requestId, 'mem-0f1e2d3c4b5a69788796000000000001', 'the browser\'s randomUUID when there is one');
    if (crypto === bytes) assert.match(a!.body.requestId, /^mem-[0-9a-f]{32}$/, 'else 16 random bytes');
    assert.equal(textOf(c().querySelector('.cx-done')!), '已保存。', 'replayed is done too');
    assert.equal(textOf(c().querySelector('.cx-content')!), '在杭州');
    // Typing makes another attempt: unanswered again, then retried after a change of text.
    await press(button(c(), '修改'));
    eng.act = () => { throw failure(503, '记忆修改暂时不可用，若已提交请重新读取后再确认', 'mutation_unavailable'); };
    type(fields(c())[0]!, '在苏州');
    await press(button(c(), '保存'));
    type(fields(c())[0]!, '在苏州。');
    await press(button(c(), '保存'));
    type(fields(c())[0]!, '在苏州');
    await press(button(c(), '保存'));
    // Typed over with the very same words: still a new attempt of the owner's.
    type(fields(c())[0]!, '在苏州');
    await press(button(c(), '保存'));
    const [, , x, y, z, w] = eng.posts;
    assert.notEqual(y!.body.requestId, x!.body.requestId, 'typed: a new ID');
    assert.notEqual(z!.body.requestId, y!.body.requestId, 'typed back: a new ID again, never one that went with other words');
    assert.notEqual(w!.body.requestId, z!.body.requestId, 'typed, even the same words: a new ID');
    assert.notEqual(x!.body.requestId, a!.body.requestId);
    for (const post of eng.posts) assert.match(post.body.requestId, REQUEST_ID);
  }
});

test('item 76 关于你 › 忘掉: one question in the card with 取消 focused; Escape and 取消 put it away (never the drawer); 忘掉 forgets it, the list is read again and where it was the fold says so', async () => {
  const eng = engine(), p = page(eng);
  await p.open('profile');
  const c = () => p.card('profile', '工作');
  await press(button(c(), '忘掉'));
  const ask = c().querySelector('.cx-ask')!;
  assert.equal(ask.getAttribute('role'), 'group');
  assert.equal(ask.getAttribute('aria-label'), '忘掉：工作');
  assert.equal(textOf(ask.querySelector('.cx-ask-text')!), '忘掉这条？之后找不回来，聊天记录还在。');
  assert.deepEqual(controls(c()), ['取消', '忘掉'], 'the question\'s own two buttons; the links step aside');
  same(p.doc.activeElement, button(c(), '取消'), '取消 has focus first');
  assert.ok(button(c(), '忘掉').classList.contains('ws-danger'));
  key(p.doc, p.doc.activeElement, 'Escape');
  await settle();
  assert.equal(c().querySelector('.cx-ask'), null);
  same(p.doc.activeElement, button(c(), '忘掉'), 'focus back on 忘掉');
  assert.equal(p.closed(), 0, 'the drawer stays');
  await press(button(c(), '忘掉'));
  await press(button(c(), '取消'));
  assert.equal(c().querySelector('.cx-ask'), null);
  same(p.doc.activeElement, button(c(), '忘掉'));
  assert.equal(eng.posts.length, 0, 'asking sends nothing');
  // Forgotten.
  await press(button(c(), '忘掉'));
  const hold = deferred<void>();
  eng.act = async () => { await hold.promise; return undefined; };
  await press(button(c().querySelector('.cx-ask')!, '忘掉'));
  assert.equal(button(c(), '正在忘掉…').getAttribute('aria-busy'), 'true');
  assert.equal(button(c(), '取消').getAttribute('aria-disabled'), 'true');
  key(p.doc, p.doc.activeElement, 'Escape');
  await settle();
  assert.ok(c().querySelector('.cx-ask'), 'Escape waits while it goes');
  eng.act = null;
  hold.resolve();
  await settle();
  const sent = eng.posts[0]!;
  assert.deepEqual(Object.keys(sent.body).sort(), ['action', 'confirmed', 'expectedRevision', 'requestId']);
  assert.equal(sent.body.action, 'hard_forget');
  assert.equal(sent.body.confirmed, true);
  assert.equal(p.body('profile').querySelectorAll('.cx-entry').length, 1, 'read again: it is gone');
  const said = p.body('profile').querySelector('.cx-done')!;
  assert.equal(textOf(said), '已忘掉「工作」。');
  assert.equal(said.getAttribute('role'), 'status');
  same(p.doc.activeElement, said, 'focus where it was said');
  assert.equal(p.closed(), 0);
});

// ---------------------------------------------------------------- 你的偏好
test('item 76 你的偏好: the point, the owner\'s own words as quotes and the scene; a proposed point apart with 修改 and 采用要点 (not counted again below); 采用要点 takes it as it is and the list read again shows it saved', async () => {
  const eng = engine(), p = page(eng);
  await p.open('taste');
  const c = () => p.card('taste', '先给结论');
  assert.equal(textOf(c().querySelector('.cx-content')!), '回答先给结论');
  assert.deepEqual(c().querySelectorAll('blockquote.cx-quote').map(textOf), ['先说结论，再说为什么']);
  assert.equal(textOf(c().querySelector('.cx-scene')!), '讨论方案时');
  const bar = c().querySelector('.cx-cand')!;
  assert.equal(textOf(bar.querySelector('.cx-cand-lead')!), '待确认的要点');
  assert.equal(textOf(bar.querySelector('.cx-cand-text')!), '先结论，后理由');
  assert.deepEqual(controls(bar), ['修改', '采用要点']);
  assert.equal(textOf(c().querySelector('.cx-pending')!), '另有 1 条待确认的修改，确认前不算已保存，也不在上面的内容里。', 'the proposed point is shown, so it is not counted again');
  assert.deepEqual(controls(c().querySelector('.cx-foot')!), ['修改', '停用', '忘掉']);
  // 采用要点.
  await press(button(bar, '采用要点'));
  const sent = eng.posts[0]!;
  assert.deepEqual(Object.keys(sent.body).sort(), ['action', 'candidateRevision', 'expectedRevision', 'requestId', 'takeaway']);
  assert.equal(sent.body.action, 'confirm_takeaway');
  assert.equal(sent.body.takeaway, '先结论，后理由');
  assert.match(sent.body.candidateRevision, /^sha256:/);
  assert.equal(textOf(c().querySelector('.cx-content')!), '先结论，后理由', 'what the engine holds now');
  assert.equal(c().querySelector('.cx-cand'), null, 'no proposed point any more');
  assert.equal(textOf(c().querySelector('.cx-pending')!), '另有 1 条待确认的修改，确认前不算已保存，也不在上面的内容里。');
  assert.equal(textOf(c().querySelector('.cx-done')!), '已采用这条要点。');
  same(p.doc.activeElement, button(c(), '修改'), 'focus on the card\'s 修改');
  assert.deepEqual(eng.posts.map(x => x.kind + ' ' + x.id), ['taste taste-1']);
});

test('item 76 你的偏好 › 采用要点 after 修改: the proposed point in a field in its place; 采用要点 takes it as the owner left it; a point gone meanwhile is said and cannot be taken; Escape puts it away', async () => {
  const eng = engine(), p = page(eng);
  await p.open('taste');
  const c = () => p.card('taste', '先给结论');
  await press(button(c().querySelector('.cx-cand')!, '修改'));
  const bar = c().querySelector('.cx-cand')!;
  const t = fields(bar)[0]!;
  assert.equal(t.value, '先结论，后理由');
  assert.equal(t.getAttribute('aria-label'), '要点');
  assert.equal(t.maxLength, 500);
  same(p.doc.activeElement, t);
  assert.equal(bar.querySelector('.cx-cand-text'), null, 'the field stands in place of its words');
  assert.deepEqual(controls(c()), ['textarea', '取消', '采用要点'], 'nothing else while it is being changed');
  key(p.doc, t, 'Escape');
  await settle();
  assert.equal(fields(c()).length, 0);
  same(p.doc.activeElement, button(c().querySelector('.cx-cand')!, '修改'), 'focus back on the bar\'s 修改');
  assert.equal(p.closed(), 0);
  // Changed, then taken.
  await press(button(c().querySelector('.cx-cand')!, '修改'));
  type(fields(c())[0]!, '  先给结论，再说理由 ');
  await press(button(c(), '采用要点'));
  assert.equal(eng.posts[0]!.body.action, 'confirm_takeaway');
  assert.equal(eng.posts[0]!.body.takeaway, '先给结论，再说理由');
  assert.equal(textOf(c().querySelector('.cx-content')!), '先给结论，再说理由');
  // A proposed point that went while it was being changed.
  eng.lists.taste![0]!.candidate = { revision: rev(), takeaway: '另一个要点' };
  eng.lists.taste![0]!.revision = rev();
  await p.shut('taste');
  await p.open('taste');
  await press(button(c().querySelector('.cx-cand')!, '修改'));
  type(fields(c())[0]!, '我自己的写法');
  delete eng.lists.taste![0]!.candidate;
  eng.lists.taste![0]!.revision = rev();
  await p.shut('taste');
  await p.open('taste');
  const info = c().querySelector('.cx-edit-info')!;
  assert.equal(textOf(info), '这条待确认的要点已经不在了。');
  assert.equal(fields(c())[0]!.value, '我自己的写法', 'the typing stays');
  const take = button(c(), '采用要点');
  assert.equal(take.getAttribute('aria-disabled'), 'true');
  await press(take);
  assert.equal(eng.posts.length, 1, 'nothing to take: nothing sent');
  await press(button(c(), '取消'));
  assert.equal(c().querySelector('.cx-cand'), null);
});

test('item 76 你的偏好 › 修改: 要点 and 当时的背景 are fields, the owner\'s own words stay as they were said between them; only what changed is sent; a cleared point goes as null; a cleared scene or both empty is said before anything goes', async () => {
  const eng = engine(), p = page(eng);
  await p.open('taste');
  const c = () => p.card('taste', '先给结论');
  await press(button(c().querySelector('.cx-foot')!, '修改'));
  const edit = c().querySelector('.cx-edit')!;
  const [point, scene] = fields(edit);
  assert.deepEqual(edit.querySelectorAll('label').map(l => textOf(l.firstChild as El)), ['要点', '当时的背景']);
  assert.equal(point!.value, '回答先给结论');
  assert.equal(scene!.value, '讨论方案时');
  assert.deepEqual([point!.maxLength, scene!.maxLength], [500, 8000]);
  assert.deepEqual(edit.querySelectorAll('blockquote.cx-quote').map(textOf), ['先说结论，再说为什么'], 'the quotes, shown and not a field');
  assert.equal(fields(edit).length, 2);
  same(p.doc.activeElement, point, 'focus on 要点');
  assert.equal(c().querySelector('.cx-cand')!.querySelector('.cx-cand-acts'), null, 'the proposed point waits without its buttons');
  // Only the scene changed: only the scene goes.
  type(scene!, '评审方案时');
  await press(button(c(), '保存'));
  assert.deepEqual(plain(eng.posts[0]!.body.patch), { scene: '评审方案时' });
  assert.equal(eng.posts[0]!.body.action, 'correct');
  assert.equal(textOf(c().querySelector('.cx-scene')!), '评审方案时');
  assert.deepEqual(c().querySelectorAll('blockquote.cx-quote').map(textOf), ['先说结论，再说为什么'], 'the owner\'s words untouched');
  // The point cleared: null.
  await press(button(c().querySelector('.cx-foot')!, '修改'));
  type(fields(c())[0]!, '   ');
  await press(button(c(), '保存'));
  assert.deepEqual(plain(eng.posts[1]!.body.patch), { takeaway: null });
  assert.equal(c().querySelector('.cx-content'), null, 'no point any more');
  assert.equal(textOf(c().querySelector('.cx-scene')!), '评审方案时');
  // The scene cleared: said at its field, nothing sent.
  await press(button(c().querySelector('.cx-foot')!, '修改'));
  type(fields(c())[1]!, '');
  await press(button(c(), '保存'));
  assert.equal(eng.posts.length, 2);
  assert.match(textOf(alertIn(c())!), /^当时的背景不能清空。/);
  assert.equal(fields(c())[1]!.getAttribute('aria-invalid'), 'true');
  assert.equal(fields(c())[0]!.hasAttribute('aria-invalid'), false);
  same(p.doc.activeElement, fields(c())[1], 'focus on the field said');
  await press(button(c(), '取消'));
  // A preference with only a point: clearing it would leave nothing.
  eng.lists.taste![0]!.scene = '';
  eng.lists.taste![0]!.takeaway = '只剩要点';
  eng.lists.taste![0]!.revision = rev();
  await p.shut('taste');
  await p.open('taste');
  await press(button(c().querySelector('.cx-foot')!, '修改'));
  type(fields(c())[0]!, '');
  await press(button(c(), '保存'));
  assert.match(textOf(alertIn(c())!), /^要点和当时的背景不能都空着。/);
  assert.equal(eng.posts.length, 2);
  for (const post of eng.posts) assert.doesNotMatch(JSON.stringify(post.body), /quotes|先说结论，再说为什么/);
});

test('item 76 你的偏好 › 停用: asked once with 取消 focused; it goes, the list read again shows it 已停用 among the last, with only 忘掉 left; a retired preference never offers 修改, 停用 or 采用要点', async () => {
  const eng = engine(), p = page(eng);
  await p.open('taste');
  // The retired one, as read: only 忘掉, its proposed point counted, not offered.
  const old = p.card('taste', '少用表情');
  assert.match(textOf(old.querySelector('.k')!), /已停用$/);
  assert.deepEqual(controls(old), ['忘掉']);
  assert.equal(old.querySelector('.cx-cand'), null);
  assert.equal(textOf(old.querySelector('.cx-pending')!), '另有 1 条待确认的修改，确认前不算已保存，也不在上面的内容里。');
  // 停用.
  const c = () => p.card('taste', '先给结论');
  await press(button(c().querySelector('.cx-foot')!, '停用'));
  assert.equal(textOf(c().querySelector('.cx-ask-text')!), '停用这条？之后不能再启用。');
  same(p.doc.activeElement, button(c(), '取消'), '取消 has focus first');
  assert.equal(eng.posts.length, 0);
  await press(button(c().querySelector('.cx-ask')!, '停用'));
  const sent = eng.posts[0]!;
  assert.deepEqual(Object.keys(sent.body).sort(), ['action', 'expectedRevision', 'requestId']);
  assert.equal(sent.body.action, 'retire');
  const cards = p.body('taste').querySelectorAll('.cx-entry');
  assert.deepEqual(cards.map(x => textOf(x.querySelector('.k')!)), ['用中文', '先给结论已停用', '少用表情已停用'], 'now among the retired ones, last, in the native order');
  assert.deepEqual(controls(c()), ['忘掉']);
  assert.equal(c().querySelector('.cx-cand'), null);
  assert.equal(textOf(c().querySelector('.cx-done')!), '已停用。');
  same(p.doc.activeElement, c(), 'focus on the card where it now is');
  // Forgetting a retired one still works.
  await press(button(p.card('taste', '少用表情'), '忘掉'));
  await press(button(p.card('taste', '少用表情').querySelector('.cx-ask')!, '忘掉'));
  assert.equal(eng.posts[1]!.body.action, 'hard_forget');
  assert.deepEqual(p.body('taste').querySelectorAll('.cx-entry').map(x => textOf(x.querySelector('.k')!)), ['用中文', '先给结论已停用']);
  assert.equal(textOf(p.body('taste').querySelector('.cx-done')!), '已忘掉「少用表情」。');
});

// ---------------------------------------------------------------- truth and guards
test('item 76: done is said only with the engine\'s answer; a list that could not be read again says so and is not taken for a failed change; an answer that does not say leaves it unknown', async () => {
  const eng = engine(), p = page(eng);
  await p.open('profile');
  const c = () => p.card('profile', '关于你');
  await press(button(c(), '修改'));
  type(fields(c())[0]!, '在杭州');
  eng.read = () => { throw failure(500, '服务出了点问题，请稍后再试。'); };
  await press(button(c(), '保存'));
  assert.equal(eng.posts.length, 1);
  assert.equal(fields(c()).length, 0, 'saved: the editor closes');
  const said = c().querySelector('.cx-done')!;
  assert.equal(textOf(said), '已保存，但没能重新读取，这里显示的还是之前的内容。');
  assert.equal(said.getAttribute('role'), 'alert');
  assert.match(textOf(p.body('profile')), /刷新没有成功，显示的是上次读取的结果。\s?重试/);
  assert.match(textOf(c().querySelector('.cx-content')!), /在上海工作/, 'what was read before, as it was');
  assert.doesNotMatch(textOf(p.body('profile')), /没能保存|没能确认/);
  // Forgotten, list not read again: still shown, nothing more to do with it.
  await press(button(p.card('profile', '工作'), '忘掉'));
  await press(button(p.card('profile', '工作').querySelector('.cx-ask')!, '忘掉'));
  const gone = p.card('profile', '工作');
  assert.equal(textOf(gone.querySelector('.cx-done')!), '已忘掉，但没能重新读取，这里还显示着它。');
  assert.deepEqual(controls(gone), [], 'no 修改 or 忘掉 on what is already forgotten');
  // The next read that works: it is gone.
  eng.read = null;
  button(p.body('profile'), '重试').click();
  await settle();
  assert.equal(p.body('profile').querySelectorAll('.cx-entry').length, 1);
  assert.match(textOf(c().querySelector('.cx-content')!), /在杭州/);

  // An answer that is not the engine's word for this change: not known, kept open, 重新读取 offered.
  await press(button(c(), '修改'));
  type(fields(c())[0]!, '在苏州');
  eng.act = () => ({ action: 'replace_content', outcome: 'applied', memoryId: 'someone-else', revision: rev(), status: 'active' });
  await press(button(c(), '保存'));
  assert.match(textOf(alertIn(c())!), /^没能确认有没有改好，可以重新读取看看。\s?重新读取$/);
  assert.equal(fields(c())[0]!.value, '在苏州');
  assert.equal(c().querySelector('.cx-done'), null);
  // No answer at all.
  eng.act = () => { throw new Error('连不上 clowder-bot'); };
  await press(button(c(), '保存'));
  assert.match(textOf(alertIn(c())!), /^连不上 clowder-bot，没能确认有没有改好。\s?重新读取$/);
});

test('item 76: an answer that lands after another cat\'s 记忆 opened is dropped — nothing said or focused there, the other page\'s open list read again; an entry gone when read again says so', async () => {
  const eng = engine(), p = page(eng);
  await p.open('profile');
  await press(button(p.card('profile', '关于你'), '修改'));
  type(fields(p.card('profile', '关于你'))[0]!, '在杭州');
  const hold = deferred<void>();
  eng.act = async () => { await hold.promise; return undefined; };
  await press(button(p.card('profile', '关于你'), '保存'));
  // Another cat now.
  const bob = { type: 'bot', id: 'Bob' };
  p.root = p.show(bob);
  await settle();
  await p.open('profile');
  const reads = eng.reads.length;
  const focusCalls = p.doc.focusCalls;
  eng.act = null;
  hold.resolve();
  await settle();
  assert.equal(eng.posts.length, 1);
  assert.equal(p.root.querySelector('.cx-done'), null, 'nothing said on the other cat\'s page');
  assert.equal(fields(p.root).length, 0, 'no editor brought there');
  assert.equal(p.doc.focusCalls, focusCalls, 'focus not moved');
  assert.equal(eng.reads.length, reads + 1, 'its open list is read again: it shows what the engine holds');
  assert.match(textOf(p.card('profile', '关于你').querySelector('.cx-content')!), /在杭州/);
  assert.deepEqual(controls(p.card('profile', '关于你')), ['修改', '忘掉'], 'a fresh card, not busy');
  // Late again, with that cat's 关于你 folded: nothing is read for it (it reads when opened).
  await press(button(p.card('profile', '关于你'), '修改'));
  type(fields(p.card('profile', '关于你'))[0]!, '在宁波');
  const late = deferred<void>();
  eng.act = async () => { await late.promise; return undefined; };
  await press(button(p.card('profile', '关于你'), '保存'));
  p.root = p.show({ type: 'bot', id: 'Cleo' });
  await settle();
  const before = eng.reads.length;
  eng.act = null;
  late.resolve();
  await settle();
  assert.equal(eng.reads.length, before, 'a folded list is not read');
  assert.equal(p.root.querySelector('.cx-done'), null);
  p.root = p.show(bob);
  await settle();
  await p.open('profile');
  assert.match(textOf(p.card('profile', '关于你').querySelector('.cx-content')!), /在宁波/, 'opened: read, as the engine holds it');

  // A refusal for an entry that went meanwhile: 重新读取 finds it gone and the fold says so.
  await press(button(p.card('profile', '工作'), '修改'));
  type(fields(p.card('profile', '工作'))[0]!, '插画师');
  eng.lists.profile = eng.lists.profile!.filter(e => e.id !== 'work');
  await press(button(p.card('profile', '工作'), '保存'));
  assert.match(textOf(alertIn(p.card('profile', '工作'))!), /^没有找到这条记忆，或当前已无法修改。\s?重新读取$/);
  await press(button(p.card('profile', '工作'), '重新读取'));
  assert.equal(p.body('profile').querySelectorAll('.cx-entry').length, 1);
  const said = p.body('profile').querySelector('.cx-done')!;
  assert.equal(textOf(said), '这条已经不在了。');
  same(p.doc.activeElement, said);
});

test('item 76: one change per entry at a time while another entry can still change; 事项, the conversation\'s notes and a group offer nothing; the module\'s only new write is the actions route', async () => {
  const eng = engine(), p = page(eng);
  await p.open('profile');
  const hold = deferred<void>();
  eng.act = async (_kind, id) => { if (id === 'capsule') await hold.promise; return undefined; };
  await press(button(p.card('profile', '关于你'), '忘掉'));
  await press(button(p.card('profile', '关于你').querySelector('.cx-ask')!, '忘掉'));
  // The other entry is free.
  await press(button(p.card('profile', '工作'), '修改'));
  type(fields(p.card('profile', '工作'))[0]!, '插画师');
  await press(button(p.card('profile', '工作'), '保存'));
  assert.deepEqual(eng.posts.map(x => x.id + ' ' + x.body.action), ['capsule hard_forget', 'work replace_content']);
  assert.equal(textOf(p.card('profile', '工作').querySelector('.cx-content')!), '插画师');
  assert.ok(buttons(p.card('profile', '关于你'), '正在忘掉…')[0], 'still going');
  eng.act = null;
  hold.resolve();
  await settle();
  assert.deepEqual(p.body('profile').querySelectorAll('.cx-entry').map(x => textOf(x.querySelector('.k')!)), ['工作']);

  // 事项 stays read only.
  await p.open('matters');
  assert.deepEqual(controls(p.body('matters')), []);
  assert.doesNotMatch(textOf(p.body('matters')), /修改|忘掉|停用|采用/);
  assert.deepEqual(controls(p.root.querySelector('.cx-notes')!), []);
  // A group has no owner records at all.
  const view = p.cx.memoryView({ type: 'group', id: 'g-1' }) as El;
  assert.deepEqual(controls(view), []);
  // The module's writes: the read position and these actions, POST only, with the server's own words kept for a 5xx.
  const src = read('client/public/chat-experience.js');
  assert.deepEqual([...src.matchAll(/method: "(\w+)"/g)].map(m => m[1]), ['POST', 'POST']);
  assert.match(src, /H\.api\("\/xbot-api\/memory\/" \+ kind \+ "\/" \+ enc\(id\) \+ "\/actions", \{ method: "POST", body: payload, serverError: true \}\)/);
  assert.doesNotMatch(src, /memory\/matters[^"\n]*\/actions|bots\/" \+ enc\(page\.sel\.id\) \+ "\/memory", \{/);
});

// ---------------------------------------------------------------- review fixes (Codex round 1)
test('item 76 review: a list read in part (or not read) never takes what was typed — an entry missing from it keeps its editor until it shows again; 重新读取 finds it gone only in a list read whole; a change done whose entry the next read did not reach is said where the list begins', async () => {
  const eng = engine(), p = page(eng);
  const without = (status: string) => (kind: string) => ({ kind, readStatus: status, entries: plain(eng.lists[kind]!.filter(e => e.id !== 'work')) });
  const titles = () => p.body('profile').querySelectorAll('.cx-entry').map(x => textOf(x.querySelector('.k')!));
  await p.open('profile');
  const c = () => p.card('profile', '工作');
  await press(button(c(), '修改'));
  const t = fields(c())[0]!;
  type(t, '插画师');
  // Read in part without it, then with nothing of it readable: not taken for gone.
  for (const status of ['partial', 'unavailable']) {
    eng.read = without(status);
    await p.shut('profile');
    await p.open('profile');
    assert.deepEqual(titles(), ['关于你'], status);
    assert.doesNotMatch(textOf(p.body('profile')), /不在了/);
  }
  assert.match(textOf(p.body('profile')), /暂时读不到全部内容，下面只显示读到的部分。\s?重试/);
  eng.read = null;
  await press(button(p.body('profile'), '重试'));
  same(fields(c())[0], t, 'the same field, back with its entry');
  assert.equal(t.value, '插画师');

  // Refused (changed meanwhile); 重新读取 reads it in part, without it: kept, focus on the fold's 重试.
  eng.entry('profile', 'work')!.content = '平面设计师';
  const now = eng.entry('profile', 'work')!.revision = rev();
  await press(button(c(), '保存'));
  assert.match(textOf(alertIn(c())!), /^这条记忆已经更新，重新读取后再试。\s?重新读取$/);
  eng.read = without('partial');
  await press(button(c(), '重新读取'));
  assert.deepEqual(titles(), ['关于你']);
  assert.doesNotMatch(textOf(p.body('profile')), /不在了/);
  const retry = button(p.body('profile'), '重试');
  assert.match(textOf(retry.parentElement!), /^部分内容暂时读不到，下面只显示读到的部分。/);
  same(p.doc.activeElement, retry, 'focus on what reads it again');
  eng.read = null;
  await press(retry);
  same(fields(c())[0], t);
  assert.equal(t.value, '插画师', 'the typing kept');
  assert.equal(textOf(c().querySelector('.cx-content')!), '平面设计师', 'what is saved now, above it');
  assert.equal(textOf(c().querySelector('.cx-edit-info')!), '这条刚更新过，上面是现在保存的内容。');

  // Saved; the list read again in part, without it: said where the list begins, with focus.
  eng.read = without('partial');
  await press(button(c(), '保存'));
  assert.equal(eng.posts.length, 2);
  assert.equal(eng.posts[1]!.body.expectedRevision, now, 'with the revision read since');
  assert.equal(eng.entry('profile', 'work')!.content, '插画师');
  const said = p.body('profile').querySelector('.cx-done')!;
  assert.equal(textOf(said), '已保存「工作」。');
  same(p.doc.activeElement, said);
  // Read whole: there, as the engine holds it, nothing open on it.
  eng.read = null;
  await press(button(p.body('profile'), '重试'));
  assert.equal(textOf(c().querySelector('.cx-content')!), '插画师');
  assert.deepEqual(controls(c()), ['修改', '忘掉']);
});

test('item 76 review: an answer for one entry never takes focus from another — the owner gone on to another entry\'s editor or links keeps focus, selection and typing whether the first change went, was refused or was forgotten, and after 重新读取', async () => {
  const eng = engine(), p = page(eng);
  await p.open('profile');
  const a = () => p.card('profile', '关于你'), b = () => p.card('profile', '工作');
  let hold = deferred<void>();
  eng.act = async (_k, id) => { if (id === 'capsule') await hold.promise; return undefined; };
  // 关于你 goes out and is held; meanwhile 工作 is opened and typed in.
  await press(button(a(), '修改'));
  type(fields(a())[0]!, '在杭州');
  await press(button(a(), '保存'));
  await press(button(b(), '修改'));
  const t = fields(b())[0]!;
  type(t, '插画师和设计师');
  t.setSelectionRange(3, 5);
  same(p.doc.activeElement, t);
  hold.resolve();
  await settle();
  assert.equal(textOf(a().querySelector('.cx-done')!), '已保存。', 'the first one done');
  same(p.doc.activeElement, t, 'focus stays in the other editor');
  same(fields(b())[0], t);
  assert.deepEqual([t.value, t.selectionStart, t.selectionEnd], ['插画师和设计师', 3, 5]);

  // Refused while the owner is back in 工作.
  hold = deferred<void>();
  eng.act = async (_k, id) => { if (id === 'capsule') { await hold.promise; throw failure(409, '这条记忆已经更新，重新读取后再试', 'stale_revision'); } return undefined; };
  await press(button(a(), '修改'));
  type(fields(a())[0]!, '在苏州');
  await press(button(a(), '保存'));
  t.focus();
  hold.resolve();
  await settle();
  assert.match(textOf(alertIn(a())!), /^这条记忆已经更新，重新读取后再试。\s?重新读取$/);
  same(p.doc.activeElement, t);

  // 重新读取 for 关于你, answered while the owner is back in 工作.
  const read = deferred<void>();
  eng.read = async () => { await read.promise; return undefined; };
  await press(button(a(), '重新读取'));
  t.focus();
  eng.read = null;
  read.resolve();
  await settle();
  assert.equal(fields(a())[0]!.value, '在苏州', '关于你 still as typed');
  same(p.doc.activeElement, t);

  // Forgotten while focus is on 工作's links (drawn again around it).
  await press(button(a(), '取消'));
  await press(button(b(), '取消'));
  await press(button(a(), '忘掉'));
  hold = deferred<void>();
  eng.act = async (_k, id) => { if (id === 'capsule') await hold.promise; return undefined; };
  await press(button(a().querySelector('.cx-ask')!, '忘掉'));
  button(b(), '修改').focus();
  hold.resolve();
  await settle();
  assert.equal(textOf(p.body('profile').querySelector('.cx-done')!), '已忘掉「关于你」。');
  same(p.doc.activeElement, button(b(), '修改'), 'focus stays on 工作\'s 修改');
});

test('item 76 review: a preference stopped elsewhere while an editor or a question is open on it takes nothing but 忘掉 — the editor keeps the typing and says it can no longer be saved or taken, 停用 says it already is, nothing is sent', async () => {
  const stop = (eng: Engine, id: string) => { const e = eng.entry('taste', id)!; e.status = 'retired'; e.revision = rev(); };
  {
    const eng = engine(), p = page(eng);
    await p.open('taste');
    const c = () => p.card('taste', '先给结论');
    // 修改, stopped elsewhere, 保存: refused; 重新读取 shows it stopped.
    await press(button(c().querySelector('.cx-foot')!, '修改'));
    const t = fields(c())[0]!;
    type(t, '先给结论，再讲理由');
    stop(eng, 'taste-1');
    await press(button(c(), '保存'));
    assert.equal(eng.posts.length, 1);
    await press(button(c(), '重新读取'));
    assert.match(textOf(c().querySelector('.k')!), /已停用$/);
    const alert = alertIn(c())!;
    assert.match(textOf(alert), /^这条已经停用，不能再保存。\s?$/, 'said once, in place of the refusal');
    assert.equal(c().querySelectorAll('[role=alert]').length, 1);
    assert.equal(c().querySelector('.cx-edit-info')!.hidden, true);
    same(fields(c())[0], t);
    assert.equal(t.value, '先给结论，再讲理由', 'the typing kept, to be read or copied');
    assert.equal(t.readOnly, true);
    same(p.doc.activeElement, t);
    const save = button(c(), '保存');
    assert.equal(save.getAttribute('aria-disabled'), 'true');
    await press(save);
    assert.equal(eng.posts.length, 1, 'nothing sent');
    assert.equal(button(c(), '取消').hasAttribute('aria-disabled'), false);
    await press(button(c(), '取消'));
    assert.deepEqual(controls(c()), ['忘掉']);
    same(p.doc.activeElement, c(), 'no 修改 to go back to: the card');
    // 忘掉 asked, stopped elsewhere meanwhile: 忘掉 still goes.
    const z = () => p.card('taste', '用中文');
    await press(button(z(), '忘掉'));
    stop(eng, 'taste-3');
    await p.shut('taste');
    await p.open('taste');
    assert.equal(textOf(z().querySelector('.cx-ask-text')!), '忘掉这条？之后找不回来，聊天记录还在。');
    await press(button(z().querySelector('.cx-ask')!, '忘掉'));
    assert.deepEqual(eng.posts.map(x => x.id + ' ' + x.body.action), ['taste-1 correct', 'taste-3 hard_forget']);
    assert.equal(textOf(p.body('taste').querySelector('.cx-done')!), '已忘掉「用中文」。');
  }
  {
    const eng = engine(), p = page(eng);
    await p.open('taste');
    const c = () => p.card('taste', '先给结论'), z = () => p.card('taste', '用中文');
    // 采用要点 after 修改, stopped elsewhere (its proposed point still there): cannot be taken.
    await press(button(c().querySelector('.cx-cand')!, '修改'));
    type(fields(c())[0]!, '我自己的写法');
    // 停用 asked on another one, stopped elsewhere too, and pressed before the list was read again: refused (it changed).
    await press(button(z(), '停用'));
    stop(eng, 'taste-1');
    stop(eng, 'taste-3');
    await press(button(z().querySelector('.cx-ask')!, '停用'));
    assert.match(textOf(z().querySelector('.cx-ask')!.querySelector('[role=alert]')!), /^这条记忆已经更新，重新读取后再试。/);
    await p.shut('taste');
    await p.open('taste');
    assert.match(textOf(alertIn(c())!), /^这条已经停用，不能再采用。\s?$/);
    assert.equal(c().querySelector('.cx-edit-info')!.hidden, true, 'not also "the proposed point went"');
    assert.equal(fields(c())[0]!.value, '我自己的写法');
    const take = button(c(), '采用要点');
    assert.equal(take.getAttribute('aria-disabled'), 'true');
    await press(take);
    const ask = z().querySelector('.cx-ask')!;
    const said = ask.querySelector('.cx-ask-text')!;
    assert.equal(textOf(said), '这条已经停用了。');
    assert.equal(said.getAttribute('role'), 'status');
    assert.equal(ask.querySelector('[role=alert]'), null, 'not also the refusal');
    const yes = button(ask, '停用');
    assert.equal(yes.getAttribute('aria-disabled'), 'true');
    await press(yes);
    assert.deepEqual(eng.posts.map(x => x.id + ' ' + x.body.action), ['taste-3 retire'], 'nothing more sent');
    await press(button(ask, '取消'));
    await press(button(c(), '取消'));
    for (const x of [c(), z()]) {
      assert.deepEqual(controls(x), ['忘掉']);
      assert.equal(x.querySelector('.cx-cand'), null, 'a stopped preference offers no proposed point');
    }
  }
});

test('item 76 review: "could not read it again" goes with the next read that works — the card then shows what the engine holds, a forgotten entry still listed is offered again; a read that fails again keeps saying it', async () => {
  const eng = engine(), p = page(eng);
  await p.open('profile');
  const c = () => p.card('profile', '关于你'), w = () => p.card('profile', '工作');
  const work = plain(eng.entry('profile', 'work'));
  await press(button(c(), '修改'));
  type(fields(c())[0]!, '在杭州');
  eng.read = () => { throw failure(500, '服务出了点问题，请稍后再试。'); };
  await press(button(c(), '保存'));
  const stale = '已保存，但没能重新读取，这里显示的还是之前的内容。';
  assert.equal(textOf(c().querySelector('.cx-done')!), stale);
  await press(button(w(), '忘掉'));
  await press(button(w().querySelector('.cx-ask')!, '忘掉'));
  assert.equal(textOf(w().querySelector('.cx-done')!), '已忘掉，但没能重新读取，这里还显示着它。');
  // 重试 that fails again: still said.
  await press(button(p.body('profile'), '重试'));
  assert.equal(textOf(c().querySelector('.cx-done')!), stale);
  assert.deepEqual(controls(w()), []);
  // 重试 that works (工作 still listed, as if the engine had not let it go): nothing more said, both as read.
  eng.read = (kind) => ({ kind, readStatus: 'ready', entries: [...plain(eng.lists[kind]!), work] });
  await press(button(p.body('profile'), '重试'));
  assert.equal(c().querySelector('.cx-done'), null);
  assert.equal(textOf(c().querySelector('.cx-content')!), '在杭州');
  assert.doesNotMatch(textOf(p.body('profile')), /刷新没有成功|没能重新读取/);
  assert.equal(w().querySelector('.cx-done'), null);
  assert.deepEqual(controls(w()), ['修改', '忘掉'], 'listed: offered again');
  // Read whole without it: gone.
  eng.read = null;
  await p.shut('profile');
  await p.open('profile');
  assert.deepEqual(p.body('profile').querySelectorAll('.cx-entry').map(x => textOf(x.querySelector('.k')!)), ['关于你']);
});

// ---------------------------------------------------------------- review fixes (Codex round 2)
test('item 76 review: an answer for one entry never takes focus from another entry\'s 来源 — its 重新读取, 重试 or 在对话里查看 keeps focus through the redraw whether the first change went or was refused; focus on the fold\'s own 重试 is not taken either', async () => {
  const eng = engine(), p = page(eng);
  // The conversation open now (a source said there can be shown in place).
  p.cx.observe({ type: 'bot', id: 'Ada' }, 'thread-A', true);
  await settle();
  await p.open('profile');
  const a = () => p.card('profile', '关于你'), b = () => p.card('profile', '工作');
  const src = () => b().querySelectorAll('details').find(d => d.classList.contains('cx-src'))!;
  const toggle = async (open: boolean) => { const f = src(); f.open = open; f.dispatchEvent(new Ev('toggle', { bubbles: false })); await settle(); };
  let hold = deferred<void>();
  // 关于你 goes out and is held, then answered: done, or refused (changed meanwhile).
  const out = async (text: string, refused: boolean) => {
    hold = deferred<void>();
    eng.act = async (_k, id) => {
      if (id !== 'capsule') return undefined;
      await hold.promise;
      if (refused) throw failure(409, '这条记忆已经更新，重新读取后再试', 'stale_revision');
      return undefined;
    };
    await press(button(a(), '修改'));
    type(fields(a())[0]!, text);
    await press(button(a(), '保存'));
    assert.equal(button(a(), '正在保存…').getAttribute('aria-busy'), 'true');
  };
  const answer = async (refused: boolean) => {
    hold.resolve();
    await settle();
    if (refused) assert.match(textOf(alertIn(a())!), /^这条记忆已经更新，重新读取后再试。\s?重新读取$/);
    else assert.equal(textOf(a().querySelector('.cx-done')!), '已保存。');
  };
  // 工作's 来源, read while 关于你 is out: each way it can end with a button.
  const ways: Array<[string, (kind: string, id: string) => unknown, string]> = [
    ['重新读取', (_k, id) => { if (id === 'work') throw failure(409, '这条记忆已经更新', 'stale_revision'); return undefined; }, '这条已经更新，重新读取后再看来源。'],
    ['重试', (_k, id) => { if (id === 'work') throw failure(500, '服务出了点问题'); return undefined; }, '没能读取来源：服务出了点问题。'],
    ['在对话里查看', (_k, id) => (id === 'work' ? { status: 'ready', sources: [{ label: '聊天', occurredAt: Date.now(), canOpen: true, threadId: 'thread-A', messageId: 'msg-7' }] } : undefined), '聊天'],
  ];
  let n = 0;
  for (const [label, source, said] of ways) {
    eng.source = source;
    for (const refused of [false, true]) {
      await out('在杭州' + ++n, refused);
      await toggle(false);
      await toggle(true);
      assert.ok(textOf(src()).includes(said), label + ': ' + textOf(src()));
      const at = () => button(src(), label);
      at().focus();
      same(p.doc.activeElement, at());
      await answer(refused);
      same(p.doc.activeElement, at(), (refused ? 'refused' : 'done') + ': focus stays on 工作\'s ' + label);
      assert.ok(!a().contains(p.doc.activeElement), 'never on 关于你');
      if (refused) await press(button(a(), '取消'));
    }
  }
  await toggle(false);
  eng.source = null;

  // The fold's own 重试 (the list could not be read again): not taken for "nowhere" once a redraw replaced it.
  eng.read = () => { throw failure(500, '服务出了点问题'); };
  await p.shut('profile');
  await p.open('profile');
  assert.match(textOf(p.body('profile')), /刷新没有成功，显示的是上次读取的结果。\s?重试/);
  for (const refused of [true, false]) {
    await out('在苏州' + ++n, refused);
    const retry = button(p.body('profile'), '重试');
    retry.focus();
    same(p.doc.activeElement, retry);
    eng.read = refused ? eng.read : null;
    await answer(refused);
    assert.ok(!a().contains(p.doc.activeElement), (refused ? 'refused' : 'done') + ': focus not moved to 关于你');
    if (refused) await press(button(a(), '取消'));
  }
});

test('item 76 styles: only existing tokens — no colour literals and nothing drawn in the primary or the accent; the links share 来源\'s line; the question\'s 忘掉 is the existing quiet danger button', () => {
  const css = read('client/public/chat-experience.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  const at = css.indexOf('.cx-foot {');
  assert.ok(at > 0);
  const mine = css.slice(at);
  assert.doesNotMatch(mine, /var\(--(?:x-primary|x-primary-hover|primary|primary-hover|accent|accent-ink|accent-soft|send|ring|provider-accent)\)/);
  for (const token of mine.match(/var\(--[\w-]+\)/g) ?? []) assert.match(token, /^var\(--(?:x-[\w-]+|warn)\)$/, token);
  assert.match(mine, /\.cx-foot \{ position: relative; margin-top: var\(--x-s2\); \}/);
  assert.match(mine, /\.cx-mem-acts \{ position: absolute; top: 0; right: 0;/);
  assert.match(mine, /\.cx-cand-lead \{[^}]*color: var\(--warn\);/);
  // ws-danger is workspace.css's, loaded before this sheet.
  assert.match(read('client/public/workspace.css'), /\.secondary\.ws-danger \{ color: var\(--x-danger\); \}/);
  const html = read('client/index.html');
  assert.ok(html.indexOf('/workspace.css') < html.indexOf('/chat-experience.css'));
});
