import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { z } from 'zod';

// 资料页与群 (profile-rules.js, profile.js) and the group composer's @ list
// (mention-rules.js, mention.js). The page scripts run here as the classic
// browser scripts they are, in a VM with a small DOM (tree, siblings, events
// with a capture, target and bubble phase and stopPropagation as browsers do,
// focus that is lost when its element leaves the page, controllable timers),
// against a fake /xbot-api whose answers are new objects (as from the
// network), never the ones the page holds. app.js is not loaded: its hooks
// are faked the way it passes them to init(), and static checks cover its
// wiring; the 新对话 path runs with the real chat-history.js.
const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const settle = async (turns = 10) => { for (let i = 0; i < turns; i++) await new Promise(resolve => setImmediate(resolve)); };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

// ---------------------------------------------------------------- small DOM
class Ev {
  defaultPrevented = false; stopped = false; target: El | null = null; currentTarget: El | null = null;
  [key: string]: Any;
  constructor(readonly type: string, init: Record<string, unknown> = {}) { Object.assign(this, init); }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
}
class Txt {
  parent: El | null = null;
  constructor(public data: string) {}
  get textContent() { return this.data; }
  get nextSibling(): El | Txt | null { return sibling(this, 1); }
}
const sibling = (n: El | Txt, step: number): El | Txt | null => { const p = n.parent; if (!p) return null; return p.kids[p.kids.indexOf(n) + step] ?? null; };
type Listener = { fn: (ev: Ev) => unknown; capture: boolean };
class El {
  kids: Array<El | Txt> = []; parent: El | null = null; attrs = new Map<string, string>(); listeners = new Map<string, Listener[]>();
  style: Record<string, Any> = { setProperty(k: string, v: string) { this[k] = v; }, removeProperty(k: string) { delete this[k]; } };
  hidden = false; disabled = false; readOnly = false; checked = false; value = ''; type = ''; open = false;
  placeholder = ''; maxLength = 0; autocomplete = ''; htmlFor = ''; selected = 0; private tab: number | null = null;
  [key: string]: Any;
  constructor(readonly doc: Doc, readonly tagName: string) {}
  get id() { return this.attrs.get('id') ?? ''; }
  set id(value: string) { this.attrs.set('id', String(value)); }
  get className() { return this.attrs.get('class') ?? ''; }
  set className(value: string) { this.attrs.set('class', String(value)); }
  get classList() {
    const names = () => new Set(this.className.split(/\s+/).filter(Boolean));
    const write = (set: Set<string>) => { this.className = [...set].join(' '); };
    return {
      add: (...n: string[]) => { const s = names(); n.forEach(x => s.add(x)); write(s); },
      remove: (...n: string[]) => { const s = names(); n.forEach(x => s.delete(x)); write(s); },
      toggle: (n: string, on?: boolean) => { const s = names(); const want = on ?? !s.has(n); if (want) s.add(n); else s.delete(n); write(s); return want; },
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
  get tabIndex() { return this.tab ?? (['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA'].includes(this.tagName) ? 0 : -1); }
  set tabIndex(value: number) { this.tab = Number(value); }
  setAttribute(k: string, v: unknown) { this.attrs.set(k, String(v)); }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  removeAttribute(k: string) { this.attrs.delete(k); }
  get children(): El[] { return this.kids.filter((k): k is El => k instanceof El); }
  get childNodes() { return this.kids; }
  get firstChild(): Any { return this.kids[0] ?? null; }
  get lastChild(): Any { return this.kids[this.kids.length - 1] ?? null; }
  get nextSibling(): El | Txt | null { return sibling(this, 1); }
  get textContent(): string { return this.kids.map(k => k.textContent).join(''); }
  set textContent(value: string) { this.replaceChildren(); if (value !== '' && value != null) this.append(String(value)); }
  private adopt(item: El | Txt | string) {
    const n = typeof item === 'string' ? new Txt(item) : item;
    if (n.parent) n.parent.kids.splice(n.parent.kids.indexOf(n), 1);
    n.parent = this;
    return n;
  }
  append(...items: Array<El | Txt | string>) { for (const item of items) this.kids.push(this.adopt(item)); }
  insertBefore(item: El | Txt, before: El | Txt | null) {
    const n = this.adopt(item);
    const at = before ? this.kids.indexOf(before) : -1;
    if (at < 0) this.kids.push(n); else this.kids.splice(at, 0, n);
    return n;
  }
  replaceChildren(...items: Array<El | Txt | string>) { for (const k of this.kids) k.parent = null; this.kids = []; this.append(...items); }
  remove() { if (this.parent) { this.parent.kids.splice(this.parent.kids.indexOf(this), 1); this.parent = null; } }
  contains(n: unknown): boolean { for (let x = n as El | null; x; x = x.parent) if (x === this) return true; return false; }
  get isConnected(): boolean { for (let n: El | null = this; n; n = n.parent) if (n === this.doc.body) return true; return false; }
  addEventListener(type: string, fn: (ev: Ev) => unknown, opts?: boolean | { capture?: boolean }) {
    const capture = opts === true || (typeof opts === 'object' && !!opts && !!opts.capture);
    const list = this.listeners.get(type) ?? []; list.push({ fn, capture }); this.listeners.set(type, list);
  }
  // Capture from the outermost ancestor down, then the target, then bubble
  // up; stopPropagation ends the walk after the current element.
  dispatch(type: string, init: Record<string, unknown> = {}) {
    const ev = new Ev(type, init);
    ev.target = this;
    const path: El[] = [];
    for (let n: El | null = this; n; n = n.parent) path.push(n);
    const run = (n: El, pick: (l: Listener) => boolean) => { ev.currentTarget = n; for (const l of [...(n.listeners.get(type) ?? [])]) if (pick(l)) l.fn(ev); };
    for (const n of [...path].reverse().slice(0, -1)) { if (ev.stopped) return ev; run(n, l => l.capture); }
    if (ev.stopped) return ev;
    run(this, () => true);
    for (const n of path.slice(1)) { if (ev.stopped) return ev; run(n, l => !l.capture); }
    return ev;
  }
  click() {
    if (this.disabled) return;
    const ev = this.dispatch('click');
    if (!ev.defaultPrevented && this.tagName === 'BUTTON' && this.type === 'submit') this.closest('FORM')?.dispatch('submit');
  }
  key(key: string, more: Record<string, unknown> = {}) { return this.dispatch('keydown', { key, ...more }); }
  closest(tag: string): El | null { for (let n: El | null = this; n; n = n.parent) if (n.tagName === tag) return n; return null; }
  focus() { if (this.isConnected && !this.disabled) this.doc.focused = this; }
  blur() { if (this.doc.focused === this) { this.doc.focused = null; this.dispatch('blur'); } }
  select() { this.selected++; }
  // Tag names, or [attribute="value"] (what the modules ask for).
  querySelectorAll(sel: string) {
    const parts = sel.split(',').map(s => s.trim());
    return all(this).filter(e => parts.some(p => { const a = /^\[([\w-]+)="([^"]*)"\]$/.exec(p); return a ? e.getAttribute(a[1]!) === a[2] : e.tagName === p.toUpperCase(); }));
  }
  getClientRects() { for (let n: El | null = this; n; n = n.parent) if (n.hidden) return []; return [{}]; }
}
class Doc {
  body: El; focused: El | null = null;
  // document.hidden: the window minimised, or another tab in front (item 69).
  hidden = false;
  constructor() { this.body = new El(this, 'BODY'); }
  createElement(tag: string) { return new El(this, tag.toUpperCase()); }
  createElementNS(_ns: string, tag: string) { return new El(this, tag.toUpperCase()); }
  get activeElement(): El { return this.focused && this.focused.isConnected ? this.focused : this.body; }
  // Listeners on the document itself are kept but never reached (no event here bubbles past the body).
  docListeners: Array<[string, unknown]> = [];
  addEventListener(type: string, fn: unknown) { this.docListeners.push([type, fn]); }
  getElementById(id: string): El | null { return all(this.body).find(e => e.id === id) ?? null; }
  querySelectorAll(sel: string): El[] { return this.body.querySelectorAll(sel); }
  // '#id' or '.class' only (what the modules ask the document for).
  querySelector(sel: string): El | null {
    const m = /^([.#])([\w-]+)$/.exec(sel.trim());
    return m ? all(this.body).find(e => (m[1] === '#' ? e.id === m[2] : has(e, m[2]))) ?? null : null;
  }
}
const all = (root: El): El[] => root.children.flatMap(c => [c, ...all(c)]);
const has = (n: El, cls: string) => n.classList.contains(cls);
const named = (root: El, cls: string) => all(root).filter(n => has(n, cls));
const one = (root: El, cls: string) => { const n = named(root, cls)[0]; assert.ok(n, 'no .' + cls); return n!; };
const shown = (n: El) => n.getClientRects().length > 0;
const visibleText = (root: El): string => root.hidden ? '' : root.kids.map(k => (k instanceof El ? visibleText(k) : k.textContent)).join('');
// What is on screen: the same, without what is there for a screen reader only (.visually-hidden; item 46).
const seenText = (root: El): string => root.hidden || has(root, 'visually-hidden') ? '' : root.kids.map(k => (k instanceof El ? seenText(k) : k.textContent)).join('');
const button = (root: El, text: string) => {
  const b = all(root).find(n => n.tagName === 'BUTTON' && visibleText(n).trim() === text && shown(n));
  assert.ok(b, 'no button ' + text);
  return b!;
};
const fail = (status: number | undefined, message = 'request failed') => Object.assign(new Error(message), status ? { status } : {});

// The scripts in a VM with this DOM; timers run only when told to.
function load(files: string[]) {
  const doc = new Doc();
  // The window's own listeners are kept (focus: the owner back to the window, item 69).
  const window: Any = { heard: [] as Array<[string, () => void]> };
  window.addEventListener = (type: string, fn: () => void) => { window.heard.push([type, fn]); };
  let clock = 0, next = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const context = vm.createContext({
    window, document: doc, console,
    setTimeout: (fn: () => void, ms = 0) => { const id = ++next; timers.set(id, { at: clock + ms, fn }); return id; },
    clearTimeout: (id: number) => { timers.delete(id); },
  });
  for (const file of files) vm.runInContext(read(file), context);
  const advance = (ms: number) => {
    clock += ms;
    for (const [id, t] of [...timers].sort((a, b) => a[1].at - b[1].at)) if (t.at <= clock) { timers.delete(id); t.fn(); }
  };
  return { doc, window, advance };
}
const RULES = ['client/public/quick-create-rules.js', 'client/public/profile-rules.js'];

// ---------------------------------------------------------------- rules: tabs and words
test('the drawer\'s tabs: a cat has 资料 / 文件 / 记忆 / 定时, a group 成员 / 文件; the retired tabs land where their content now is', () => {
  const R = load(RULES).window.ClowderProfileRules;
  assert.deepEqual(plain(R.tabs('bot')), [['profile', '资料'], ['files', '文件'], ['memory', '记忆'], ['schedule', '定时']]);
  assert.deepEqual(plain(R.tabs('group')), [['members', '成员'], ['files', '文件']]);
  // 详情 → 资料, the old 记忆 id → 记忆, 任务 → 资料 (its 高级), 轨迹 and 上下文 are gone → 资料.
  assert.deepEqual(['details', 'library', 'computer', 'trace', 'context', 'files', 'schedule', 'nonsense', undefined].map(t => R.tabFor('bot', t)),
    ['profile', 'memory', 'profile', 'profile', 'profile', 'files', 'schedule', 'profile', 'profile']);
  // A group has no 记忆, 定时 or 资料: each lands on 成员; 文件 stays.
  assert.deepEqual(['profile', 'memory', 'schedule', 'computer', 'files', 'members'].map(t => R.tabFor('group', t)),
    ['members', 'members', 'members', 'members', 'files', 'members']);
  assert.equal(R.tabFor('bot', 'members'), 'profile');
  assert.equal(R.opensAdvanced('computer'), true, 'asking for the old 任务 opens 高级');
  assert.equal(R.opensAdvanced('files'), false);
  assert.equal(R.home('group'), 'members');
  // The tab names carry none of the engine's words.
  for (const [, label] of [...R.tabs('bot'), ...R.tabs('group')]) assert.doesNotMatch(label, /轨迹|上下文|任务|详情|Agent/);
});

test('a cat\'s own colour is used only as the server gives it, and a cat made from a name alone shows no breed row', () => {
  const R = load(RULES).window.ClowderProfileRules;
  assert.deepEqual(plain(R.accent({ accent: { primary: '#D4A373', secondary: '#FAEDCD' } })), { primary: '#D4A373', secondary: '#FAEDCD' });
  for (const accent of [undefined, null, { primary: '#888', secondary: '#eeeeee' }, { primary: 'red', secondary: '#ffffff' }, { primary: '#123456' }, { primary: 'url(x)', secondary: '#000000' }])
    assert.equal(R.accent({ accent }), null, JSON.stringify(accent));
  const bot = { id: 'bot-1', native_id: 'bot-1' };
  assert.equal(R.ownBreed({ breed: { mode: 'explicit', breedId: 'bot-1' } }, bot), true, 'its own ID is no breed');
  assert.equal(R.ownBreed({ breed: { mode: 'explicit', breedId: 'ragdoll' } }, bot), false);
  assert.equal(R.ownBreed({ breed: { mode: 'auto' } }, bot), false);
  assert.equal(R.ownBreed(null, bot), false);
});

test('item 46: no note under 新对话 in 资料 — what happens to this conversation is said once, in the 新对话 dialog, where the owner decides', () => {
  const R = load(RULES).window.ClowderProfileRules;
  assert.equal(R.NEW_CHAT_NOTE, undefined);
  assert.equal(R.newChatError, undefined, 'refusals are said by the shared dialog (chat-history.js)');
  assert.match(read('client/public/chat-history.js'), /node\("p", "ch-note", "[^"]*「历史对话」/, 'the dialog says where the conversation goes');
});

// ---------------------------------------------------------------- rules: groups
const CATS = [
  { name: '快手', native_id: 'cat-k', pinned: false },
  { name: '墨点', native_id: 'cat-m', pinned: false },
  { name: '年糕', native_id: 'cat-n', pinned: true },
  { name: '宪宪 2', native_id: 'cat-x', pinned: false },
];

test('a group\'s members: known cats by name, a cat the server could not name is marked, one may leave while two stay, and an edit says only who to add or take out', () => {
  const R = load(RULES).window.ClowderProfileRules;
  const g = { id: 'g1', name: '读书会', members: ['快手', '墨点', 'cat-gone', '快手', 'cat-n'] };
  assert.deepEqual(plain(R.members(g, CATS)), [{ name: '快手', known: true }, { name: '墨点', known: true }, { name: 'cat-gone', known: false }, { name: '年糕', known: true }],
    'a native ID becomes its name when the cat is loaded; duplicates once');
  assert.deepEqual(plain(R.addable(g, CATS)), ['宪宪 2']);
  assert.equal(R.room(g, CATS), 7);
  assert.equal(R.canRemove(g, CATS, '墨点'), true);
  assert.equal(R.canRemove(g, CATS, 'cat-gone'), false, 'an unknown member is not offered');
  // Intent, never a list: the server applies it to the roster as it is now (review 2026-11-11, item 1).
  assert.deepEqual(plain(R.removeBody(' 墨点 ')), { remove: ['墨点'] });
  assert.deepEqual(plain(R.addBody(['宪宪 2', '年糕', '宪宪 2', ''])), { add: ['宪宪 2', '年糕'] });
  assert.equal(R.membersBody, undefined, 'no whole-list body is built any more');
  // The answer is what the page shows: a group record, or nothing usable.
  assert.deepEqual(plain(R.groupFrom({ id: 'g1', name: '读书会', members: ['快手', '宪宪 2'] }, 'g1')), { id: 'g1', name: '读书会', members: ['快手', '宪宪 2'] });
  assert.equal(R.groupFrom({ id: 'g9', members: [] }, 'g1'), null, 'another group\'s answer');
  assert.equal(R.groupFrom({ status: 'ok' }, 'g1'), null);
  const two = { id: 'g2', name: '', members: ['快手', '墨点'] };
  assert.equal(R.canRemove(two, CATS, '快手'), false, 'two is the least a group has');
  const many = { id: 'g3', name: '', members: Array.from({ length: 10 }, (_, i) => 'c' + i) };
  const big = Array.from({ length: 10 }, (_, i) => ({ name: 'c' + i, native_id: 'n' + i }));
  assert.equal(R.room(many, big), 0);
  assert.equal(R.countText(3), '3 只猫猫');
});

test('a group\'s name follows the server\'s own title rule; cleared, it becomes the members\' names as an unnamed group\'s would', () => {
  const R = load(RULES).window.ClowderProfileRules;
  const core = read('server/xbot/core.ts');
  const m = /const groupTitle = (z\.string\(\)[^;]+);/.exec(core);
  assert.ok(m, 'groupTitle is where the adapter keeps it');
  const groupTitle = new Function('z', 'return ' + m![1])(z);
  for (const name of ['周末读书会', '  晨会 ', 'a'.repeat(64), 'a'.repeat(65), '团子<1>', 'new\nline', 'emoji😺'])
    assert.equal(R.nameProblem(name) === '', groupTitle.safeParse(name).success, JSON.stringify(name));
  const g = { id: 'g1', name: '旧名', members: ['快手', '墨点'] };
  assert.deepEqual(plain(R.renameBody('  新名 ', g, CATS)), { name: '新名' });
  assert.deepEqual(plain(R.renameBody('   ', g, CATS)), { name: '快手、墨点' });
  assert.equal(groupTitle.safeParse(R.renameBody('', g, CATS).name).success, true, 'what is sent for an empty name is a valid title');
});

test('a refused group change: a 409 is the server\'s own sentence (nothing is stopped), a missing cat or group says so, an unsure answer says to look', () => {
  const R = load(RULES).window.ClowderProfileRules;
  const busy = '有猫猫还在这个群里处理事情，等它做完或先停止，再把它移出';
  assert.deepEqual(plain(R.groupError(fail(409, busy), 'members')), { kind: 'busy', text: busy });
  assert.equal(R.groupError(fail(409, 'Conflict'), 'members').text, '有猫猫还在这个群里处理事情，等它做完或先停止，再把它移出。');
  assert.equal(R.groupError(fail(404, '找不到这只猫猫'), 'members').text, '有只猫猫找不到了，刷新列表后再试。');
  assert.equal(R.groupError(fail(404, '找不到这个群聊'), 'rename').text, '找不到这个群聊了，刷新列表看看。');
  assert.equal(R.groupError(fail(undefined, '连不上 clowder-bot'), 'rename').kind, 'unsure');
  assert.equal(R.groupError(fail(503), 'delete').text, '没能确认群聊删掉没有。刷新列表看看。');
  assert.equal(R.groupError(fail(400, '名字包含不支持的字符'), 'rename').text, '名字包含不支持的字符');
  assert.equal(R.groupError(fail(400, 'Bad thread id'), 'delete').text, '没能删掉群聊，请稍后再试。');
  // Agent alone hides nothing since 2026-11-12 (docs/xbot-frontend.md item 42); the engine's words still do.
  assert.equal(R.groupError(fail(400, '这只猫猫的 Agent 还没有登录'), 'members').text, '这只猫猫的 Agent 还没有登录');
  for (const said of ['这个 Bot 不在群里', '原生会话已变化', '这个 thread 已删除', '模型不可用']) assert.equal(R.groupError(fail(400, said), 'members').text, '没能改好，请稍后再试。', said);
});

test('item 46: no sentence on 成员 about how to talk in a group (the @ list shows it where the owner writes); a group name that may be left empty is said to a screen reader in 新建\'s words', () => {
  const R = load(RULES).window.ClowderProfileRules;
  assert.equal(R.HOW_TO_TALK, undefined);
  assert.equal(R.nameSaid(), '可不填，不填就用成员的名字');
});

// ---------------------------------------------------------------- rules: @
const M = () => load(['client/public/mention-rules.js']).window.ClowderMentionRules;

test('@ rules: the mention at the caret starts at an @ after a space, a line start or punctuation, never inside an address, and not across lines', () => {
  const R = M();
  assert.deepEqual(plain(R.active('@', 1)), { start: 0, end: 1, query: '' });
  assert.deepEqual(plain(R.active('请 @快', 4)), { start: 2, end: 4, query: '快' });
  assert.deepEqual(plain(R.active('好的，@墨', 5)), { start: 3, end: 5, query: '墨' });
  assert.deepEqual(plain(R.active('请 ＠快', 4)), { start: 2, end: 4, query: '快' }, 'a full-width @ from a Chinese keyboard');
  assert.deepEqual(plain(R.active('@宪宪 2', 5)), { start: 0, end: 5, query: '宪宪 2' }, 'a name may hold a space');
  assert.equal(R.active('mail me@x.com', 13), null, 'an address');
  assert.equal(R.active('文字@快', 4), null, 'glued to a word');
  assert.equal(R.active('@快\n手', 4), null, 'not across a line');
  assert.equal(R.active('没有艾特', 4), null);
  assert.equal(R.active('@' + 'a'.repeat(33), 34), null, 'too long to be a name');
  assert.deepEqual(plain(R.active('@快 后面', 2)), { start: 0, end: 2, query: '快' }, 'only up to the caret');
  assert.equal(R.active('@快', null), null, 'no caret, no list');
});

test('@ rules: members that start with what is typed come first, then those containing it, then 全体 (only with two or more); nothing fitting gives nothing', () => {
  const R = M();
  const names = ['快手', '墨点', '小快', 'Mochi'];
  const show = (q: string, n = names) => plain(R.suggest(q, n).map((it: Any) => it.kind === 'all' ? '全体' : it.name));
  assert.deepEqual(show(''), ['快手', '墨点', '小快', 'Mochi', '全体']);
  assert.deepEqual(show('快'), ['快手', '小快']);
  assert.deepEqual(show('mo'), ['Mochi'], 'case does not matter');
  assert.deepEqual(show('全'), ['全体']);
  assert.deepEqual(show('al'), ['全体']);
  assert.deepEqual(show('大家'), ['全体']);
  assert.deepEqual(show('', ['快手']), ['快手'], 'one member: no 全体');
  assert.deepEqual(show('明天下午三点'), [], 'a sentence after @ closes the list');
  assert.equal(R.ALL.label, '全体');
  assert.equal(R.ALL.hint, '@ 群里每一只');
});

test('@ rules: picking writes @名字 and one space at the caret; 全体 writes one mention per member, never @全体 or @all, skipping those already mentioned', () => {
  const R = M();
  const at = (text: string, caret: number) => R.active(text, caret);
  const cat = { kind: 'cat', name: '墨点' }, every = R.ALL, names = ['快手', '墨点'];
  assert.deepEqual(plain(R.insert('请 @墨', at('请 @墨', 4), cat, names)), { text: '请 @墨点 ', caret: 6 });
  assert.deepEqual(plain(R.insert('@墨 看看', at('@墨 看看', 2), cat, names)), { text: '@墨点 看看', caret: 4 }, 'no second space');
  assert.deepEqual(plain(R.insert('@\n下一行', at('@\n下一行', 1), cat, names)), { text: '@墨点 \n下一行', caret: 4 });
  const all = R.insert('请 @', at('请 @', 3), every, names);
  assert.deepEqual(plain(all), { text: '请 @快手 @墨点 ', caret: 10 });
  assert.doesNotMatch(all.text, /@全体|@all/);
  assert.deepEqual(plain(R.insert('@快手 和 @全', at('@快手 和 @全', 8), every, names)), { text: '@快手 和 @墨点 ', caret: 10 }, 'already mentioned once is enough');
  assert.equal(R.mentioned('@快手好', '快手'), false, 'a longer word is not the mention');
  assert.equal(R.mentioned('找 @快手。', '快手'), true);
  // Overlapping names with a space: at each @ the longest name counts, as the engine reads it (review item 5).
  const near = ['团', '团 子'];
  assert.deepEqual(plain(R.insert('@团 子 和 @全', at('@团 子 和 @全', 9), every, near)), { text: '@团 子 和 @团 ', caret: 10 }, '「团」 is still added');
  assert.deepEqual([...R.mentions('@团 子 和 @团 好', near)].sort(), ['团', '团 子']);
  assert.deepEqual([...R.mentions('@团 子', near)], ['团 子']);
  assert.equal(R.mentioned('@团 子', '团', near), false);
  assert.deepEqual(plain(R.insert('@团 和 @全', at('@团 和 @全', 7), every, near)), { text: '@团 和 @团 子 ', caret: 10 });
});

// ---------------------------------------------------------------- the drawer (profile.js)
type Call = { path: string; method: string; body?: Any };
function drawer(opts: { cats?: Any[]; groups?: Any[]; route?: (path: string, method: string, body: Any) => unknown } = {}) {
  const env = load([...RULES, 'client/public/profile.js']);
  const { doc, window } = env;
  const start = plain(opts.groups ?? [{ id: 'g1', name: '读书会', members: ['快手', '墨点', '年糕'] }]);
  // server: what the adapter holds; groups: the shell's list (state.groups), replaced by every poll.
  const s: Any = { cats: plain(opts.cats ?? CATS), server: plain(start), groups: plain(start), sel: null, rows: {} };
  const calls: Call[] = [], log: string[] = [];
  const api = async (path: string, opt: { method?: string; body?: unknown } = {}) => {
    const call: Call = { path, method: opt.method || 'GET', ...(opt.body === undefined ? {} : { body: plain(opt.body) }) };
    calls.push(call);
    const custom = opts.route ? await opts.route(path, call.method, call.body) : undefined;
    if (custom !== undefined) return plain(custom);
    const g = /^\/xbot-api\/groups\/([^/]+)$/.exec(path);
    if (g && call.method === 'PATCH') {
      // As the adapter does: intent applied to the roster as it is now; the answer is a new object.
      const group = s.server.find((x: Any) => x.id === decodeURIComponent(g[1]));
      if (call.body.members) group.members = [...call.body.members];
      if (call.body.add || call.body.remove) {
        const next = group.members.filter((m: string) => !(call.body.remove || []).includes(m));
        for (const m of call.body.add || []) if (!next.includes(m)) next.push(m);
        if (next.length < 2) throw fail(400, '群聊里至少要有两只猫猫');
        group.members = next;
      }
      if (call.body.name) group.name = call.body.name;
      return plain(group);
    }
    if (g && call.method === 'DELETE') { s.server = s.server.filter((x: Any) => x.id !== decodeURIComponent(g[1])); return { status: 'ok' }; }
    throw fail(404);
  };
  const made = (tag: string, cls: string, data: Record<string, string> = {}) => { const n = doc.createElement(tag); n.className = cls; for (const k of Object.keys(data)) n.dataset[k] = data[k]; return n; };
  const parts = { agent: 0, config: 0, exec: 0 };
  const tasksNode = made('section', 'ws-pane wst');
  const convNode = made('div', 'psec ws-convs');
  const P = window.ClowderProfile;
  // The hooks app.js passes (see profile.init in client/public/app.js).
  P.init({
    api,
    icon: (name: string) => made('svg', 'icon', { icon: name }),
    visibleError: (e: Error) => e.message || '操作失败',
    toast: (text: string) => log.push('toast:' + text),
    cats: () => s.cats,
    catFace: (name: string) => made('span', 'avatar', { cat: name }),
    catFaceSig: (name: string) => 'face:' + name + (s.faceRev || ''),
    groupFace: (g: Any) => made('span', 'avatar group', { group: g.id }),
    groupFaceSig: (g: Any) => JSON.stringify(g.members),
    unknownFace: () => made('span', 'avatar glyph'),
    agent: (data: Any) => ({ sig: JSON.stringify(data.agent || null), node: () => { parts.agent++; return made('button', 'agent-trigger', { agent: data.agent ? data.agent.label : '' }); } }),
    config: (data: Any) => ({ sig: JSON.stringify(data.cat_config || null), node: () => { parts.config++; return data.cat_config ? made('div', 'psec cat-config') : null; } }),
    tasks: () => { s.tasksAsked = (s.tasksAsked || 0) + 1; return tasksNode; },
    exec: (data: Any) => { parts.exec++; return made('div', 'task-view', { bot: data.name }); },
    syncExec: (root: El) => log.push('sync:' + root.dataset.bot),
    conversations: () => { s.convsAsked = (s.convsAsked || 0) + 1; return convNode; },
    runtimeHref: (data: Any) => data.thread_id ? '/runtime.html?thread=' + data.thread_id : '/runtime.html',
    newConversation: (sel: Any, opener: El) => { log.push('new:' + sel.type + ':' + sel.id); s.opener = opener; },
    editProfile: (data: Any, opener: El) => { log.push('edit:' + (data ? data.name : '(loaded)')); s.editOpener = opener; },
    pin: async (name: string, on: boolean) => {
      log.push('pin:' + name + ':' + on);
      if (s.pinGate) await s.pinGate;
      if (s.pinFails) throw fail(500, '服务出了点问题，请稍后再试。');
      s.cats.find((c: Any) => c.name === name).pinned = on;
    },
    exportChat: (name: string) => log.push('export:' + name),
    copyId: (name: string) => log.push('copy:' + name),
    deleteCat: (name: string) => log.push('delete:' + name),
    // Item 78: a cat's row in 成员, the head's way back, 发消息.
    inspectCat: (name: string) => log.push('inspect:' + name),
    backToGroup: () => log.push('back'),
    openChat: (name: string) => log.push('openChat:' + name),
    // As app.js: the answered record replaces the list's entry at once (a new object).
    groupChanged: async (id: string, record: Any) => {
      log.push('changed:' + id);
      if (record) s.groups = s.groups.map((x: Any) => (x.id === id ? plain(record) : x));
    },
    groupDeleted: async (id: string) => { log.push('deleted:' + id); },
    closePops: () => { log.push('closePops'); for (const m of named(doc.body, 'pf-group-menu')) m.remove(); },
    selected: () => s.sel,
    groups: () => s.groups,
    groupRow: (id: string) => s.rows[id] || null,
    fallbackFocus: () => null,
    // 这台电脑 (item 52): the install command's 复制, and whether the drawer is open.
    copy: async (text: string) => { log.push('copied:' + text); return !s.copyFails; },
    open: () => s.open !== false,
    spin: () => made('svg', 'st-spin'),
    replying: (name: string) => !!(s.replying && s.replying[name]),
  });
  const panel = doc.createElement('div');
  doc.body.append(panel);
  const show = (node: El) => { panel.replaceChildren(node); return node; };
  return {
    ...env, P, R: window.ClowderProfileRules, s, calls, log, parts, panel, show, tasksNode, convNode,
    group: (id = 'g1') => s.groups.find((x: Any) => x.id === id),
    // A poll: the shell's list replaced by what the server holds now (new objects).
    poll: () => { s.groups = plain(s.server); },
    // Someone else edits the group (another tab, the runtime panel).
    elsewhere: (fn: (g: Any) => void, id = 'g1') => fn(s.server.find((x: Any) => x.id === id)),
    layer: () => named(doc.body, 'pf-modal')[0] ?? null,
    writes: () => calls.filter(c => c.method !== 'GET'),
  };
}
const TUANZI = { type: 'bot', id: '快手' };
const PROFILE = { name: '快手', persona: '帮你查资料、写东西。', agent: { id: 'claude', label: 'Claude Code' }, cat_config: { model: { mode: 'inherit' } }, thread_id: 'thread-1' };

test('资料: 职责 (or the way to write one), 置顶 as a switch, 新对话 with what happens to this conversation, 历史对话, and 删除猫猫 last; nothing technical outside 高级', async () => {
  const d = drawer();
  // Before the profile is read, 职责 waits instead of saying there is none.
  const page = d.show(d.P.catPage(TUANZI, { name: '快手' }));
  assert.equal(shown(one(page, 'pf-duty')), false);
  d.P.catPage(TUANZI, PROFILE);
  assert.equal(visibleText(one(page, 'pf-duty')), '职责帮你查资料、写东西。');
  // Item 46: on screen it is the cat's own words, first under the tabs; 职责 names the section for a screen reader.
  assert.equal(seenText(one(page, 'pf-duty')), '帮你查资料、写东西。');
  d.P.catPage(TUANZI, { ...PROFILE, persona: '' });
  assert.match(visibleText(one(page, 'pf-duty')), /还没写它负责什么。编辑资料/);
  button(page, '编辑资料').click();
  assert.deepEqual(d.log, ['edit:快手']);
  d.P.catPage(TUANZI, PROFILE);
  // The order a messenger's profile reads in (item 52: 可以用这台电脑, its note and its failure line under 置顶).
  const order = page.children.map(n => n.className);
  assert.deepEqual(order, ['psec pf-duty', 'pf-row pf-pin', 'pf-line', 'pf-row pf-computer', 'pf-cnote', 'pf-line', 'psec pf-convs', 'pf-rule', 'task-details pf-adv', 'pf-foot']);
  // This server cannot say what the computer is (the read failed): nothing about it is shown.
  assert.equal(shown(one(page, 'pf-computer')), false);
  // Item 46: 新对话 and 历史对话 name themselves (对话 is for a screen reader); what 新对话 does is said in its dialog.
  assert.equal(seenText(one(page, 'pf-convs')), '新对话');
  assert.equal(named(page, 'pf-note').length, 0);
  // The pin row says nothing while idle.
  assert.equal(seenText(one(page, 'pf-pin')), '置顶');
  assert.equal(one(page, 'pf-row-hint').hidden, true);
  assert.ok(one(page, 'pf-convs-slot').firstChild === d.convNode, '历史对话 is the conversations module\'s node');
  assert.equal(one(page, 'pf-remove').textContent, '删除猫猫');
  assert.equal(one(page, 'pf-remove').getAttribute('aria-label'), '删除猫猫「快手」');
  one(page, 'pf-remove').click();
  assert.equal(d.log.at(-1), 'delete:快手');
  // 高级 is closed and not even drawn: no Agent row, no task or run cards yet.
  const fold = one(page, 'pf-adv');
  assert.equal(fold.open, false);
  assert.deepEqual(d.parts, { agent: 0, config: 0, exec: 0 });
  assert.doesNotMatch(visibleText(page), /Agent|模型|推理|轨迹|上下文|原生|Bot/);
});

test('高级 holds what is technical: drawn the first time it opens, kept open across repaints and tab changes, and its parts redrawn only when they change', async () => {
  const d = drawer();
  const page = d.show(d.P.catPage(TUANZI, PROFILE));
  const fold = one(page, 'pf-adv');
  fold.open = true;
  fold.dispatch('toggle');
  assert.deepEqual(d.parts, { agent: 1, config: 1, exec: 1 });
  const body = one(page, 'pf-adv-body');
  assert.match(visibleText(body), /^它用什么思考/);
  assert.ok(all(body).includes(d.tasksNode), 'the task cards (workspace.js)');
  assert.ok(named(body, 'task-view').length === 1, 'the run cards');
  assert.deepEqual(named(body, 'pf-act').map(n => visibleText(n)), ['导出对话', '复制名字', '在运行面板查看']);
  assert.equal(one(body, 'pf-act').tagName, 'BUTTON');
  const runtime = named(body, 'pf-act')[2];
  assert.equal(runtime.getAttribute('href'), '/runtime.html?thread=thread-1');
  assert.equal(runtime.target, '_blank');
  named(body, 'pf-act')[0].click();
  named(body, 'pf-act')[1].click();
  assert.deepEqual(d.log.slice(-2), ['export:快手', 'copy:快手']);
  assert.doesNotMatch(visibleText(body), /引导/, 'the steer control had no route and is gone');
  // A repaint of the same cat: the same page, the same Agent row, run cards synced in place.
  const agentRow = one(body, 'agent-trigger');
  assert.equal(d.P.catPage(TUANZI, PROFILE), page);
  assert.equal(one(page, 'agent-trigger'), agentRow, 'unchanged: not rebuilt, focus stays');
  assert.deepEqual(d.parts, { agent: 1, config: 1, exec: 1 });
  assert.equal(d.log.at(-1), 'sync:快手');
  // A changed Agent is drawn again.
  d.P.catPage(TUANZI, { ...PROFILE, agent: { id: 'codex', label: 'Codex' } });
  assert.notEqual(one(page, 'agent-trigger'), agentRow);
  assert.equal(one(page, 'agent-trigger').dataset.agent, 'Codex');
  // Another tab and back: still open (the page is the same element for the same cat).
  d.panel.replaceChildren();
  assert.equal(d.show(d.P.catPage(TUANZI, PROFILE)), page);
  assert.equal(one(page, 'pf-adv').open, true);
  // Another cat gets its own page, closed; coming back draws this cat's again with 高级 still open.
  const other = d.P.catPage({ type: 'bot', id: '墨点' }, { name: '墨点', persona: 'x' });
  assert.notEqual(other, page);
  assert.equal(one(other, 'pf-adv').open, false);
  const again = d.P.catPage(TUANZI, PROFILE);
  assert.equal(one(again, 'pf-adv').open, true);
  // A configuration that gives nothing hides its section.
  d.P.catPage(TUANZI, { ...PROFILE, cat_config: null });
  assert.equal(shown(one(again, 'pf-config')), false);
});

test('reveal() opens 高级 where 任务 now is, before or after the page is drawn', () => {
  const d = drawer();
  d.P.reveal(TUANZI);
  const page = d.show(d.P.catPage(TUANZI, PROFILE));
  assert.equal(one(page, 'pf-adv').open, true, 'asked before drawing');
  assert.ok(all(page).includes(d.tasksNode));
  const g = d.show(d.P.groupPage({ type: 'group', id: 'g1' }, d.group()));
  assert.equal(one(g, 'pf-adv').open, false);
  d.P.reveal({ type: 'group', id: 'g1' });
  assert.equal(one(g, 'pf-adv').open, true, 'asked while shown');
  assert.ok(all(g).includes(d.tasksNode), 'a group\'s 高级 has its task cards');
});

test('置顶: the switch says only what the list confirms — while saving it keeps that state, is busy and inert (focus kept) with the line saying what is saved — and says why when it did not stick', async () => {
  const d = drawer();
  const page = d.show(d.P.catPage(TUANZI, PROFILE));
  const sw = one(page, 'pf-switch');
  assert.equal(sw.getAttribute('role'), 'switch');
  assert.equal(sw.getAttribute('aria-checked'), 'false');
  let open!: () => void;
  d.s.pinGate = new Promise<void>((r) => { open = r; });
  sw.focus();
  sw.click();
  // Not pinned until the server says so (review item 9): the asked-for state is the line's, not the switch's.
  assert.equal(sw.getAttribute('aria-checked'), 'false');
  assert.equal(sw.getAttribute('aria-busy'), 'true');
  assert.equal(sw.getAttribute('aria-disabled'), 'true');
  assert.equal(one(page, 'pf-row-hint').textContent, '正在置顶…');
  assert.equal(one(page, 'pf-row-hint').hidden, false, 'what is being saved is said');
  sw.click();
  assert.deepEqual(d.log, ['pin:快手:true'], 'one request at a time');
  open();
  await settle();
  assert.equal(sw.getAttribute('aria-checked'), 'true');
  assert.equal(sw.getAttribute('aria-busy'), null);
  assert.equal(sw.getAttribute('aria-disabled'), null);
  // Item 46: idle again, the line is empty and hidden (no 「放在列表最上面」).
  assert.equal(one(page, 'pf-row-hint').textContent, '');
  assert.equal(one(page, 'pf-row-hint').hidden, true);
  assert.equal(d.doc.activeElement, sw);
  d.s.pinGate = null;
  // The whole row is the label.
  one(page, 'pf-row-title').click();
  await settle();
  assert.equal(d.log.at(-1), 'pin:快手:false');
  // A failure keeps what the list says, with the reason under it.
  d.s.pinFails = true;
  sw.click();
  assert.equal(sw.getAttribute('aria-checked'), 'false');
  await settle();
  assert.equal(sw.getAttribute('aria-checked'), 'false');
  assert.equal(visibleText(one(page, 'pf-line')), '没能置顶：服务出了点问题，请稍后再试。');
});

test('a save of 置顶 belongs to its cat, not to the page: open another cat and come back while it is on its way, and the page shown then is busy, sends nothing more, and says how it ended (review item 4)', async () => {
  const OTHER = { type: 'bot', id: '墨点' };
  const d = drawer();
  d.s.sel = TUANZI;
  let page = d.show(d.P.catPage(TUANZI, PROFILE));
  let pinOpen!: () => void;
  d.s.pinGate = new Promise<void>((r) => { pinOpen = r; });
  d.s.pinFails = true;
  named(page, 'pf-switch')[0]!.click();
  // Another cat, then back: a new page for 快手, still saving.
  const other = d.show(d.P.catPage(OTHER, { name: '墨点', persona: 'x' }));
  assert.equal(named(other, 'pf-switch')[0]!.getAttribute('aria-busy'), null, 'the other cat is not the one saving');
  page = d.show(d.P.catPage(TUANZI, PROFILE));
  const pin = named(page, 'pf-switch')[0]!;
  assert.equal(pin.getAttribute('aria-busy'), 'true');
  assert.equal(named(page, 'pf-row-hint')[0]!.textContent, '正在置顶…');
  pin.click();
  assert.deepEqual(d.log.filter((x: string) => x.startsWith('pin:')), ['pin:快手:true'], 'one request at a time');
  pinOpen();
  await settle();
  assert.equal(pin.getAttribute('aria-busy'), null);
  assert.equal(visibleText(named(page, 'pf-line')[0]!), '没能置顶：服务出了点问题，请稍后再试。');
  // An answer that lands while another cat is shown is the cat's: shown when 快手 is shown again.
  d.s.pinFails = false;
  d.s.pinGate = new Promise<void>((r) => { pinOpen = r; });
  pin.click();
  d.show(d.P.catPage(OTHER, { name: '墨点', persona: 'x' }));
  pinOpen();
  await settle();
  d.s.pinGate = null;
  page = d.show(d.P.catPage(TUANZI, PROFILE));
  const again = named(page, 'pf-switch')[0]!;
  assert.equal(again.getAttribute('aria-checked'), 'true', 'what the list says now');
  assert.equal(again.getAttribute('aria-busy'), null);
  assert.equal(named(page, 'pf-row-hint')[0]!.hidden, true, 'nothing being saved: nothing said');
  assert.equal(shown(named(page, 'pf-line')[0]!), false, 'the earlier failure was cleared by the new request');
  assert.deepEqual(d.log.filter((x: string) => x.startsWith('pin:')), ['pin:快手:true', 'pin:快手:true']);
});

// Item 39: talking briefly is how every cat talks here (an engine default the
// owner's own words override; docs/xbot-api.md 「说话简短（默认，没有开关）」),
// so 资料 has nothing for it: no switch, no line, no hint.
test('说话简短 is a default, not a setting: 资料 has no control, line or hint for it whatever the profile says (an older server may still send `concise`), and neither does a group', () => {
  const d = drawer();
  d.s.sel = TUANZI;
  assert.equal(d.R.BRIEF, undefined, 'no words kept for a switch');
  assert.equal(d.R.briefShown, undefined, 'no rule kept for a switch');
  const page = d.show(d.P.catPage(TUANZI, { name: '快手' }));
  for (const data of [PROFILE, { ...PROFILE, concise: true }, { ...PROFILE, concise: false }, { ...PROFILE, concise: 'yes' }, { ...PROFILE, concise: null }] as Any[]) {
    assert.equal(d.P.catPage(TUANZI, data), page, 'the same page, drawn again');
    // The page as it was before item 38: nothing added for it, and nothing left behind
    // (item 52's 可以用这台电脑 is the only row added since, with its own lines).
    assert.deepEqual(page.children.map(n => n.className), ['psec pf-duty', 'pf-row pf-pin', 'pf-line', 'pf-row pf-computer', 'pf-cnote', 'pf-line', 'psec pf-convs', 'pf-rule', 'task-details pf-adv', 'pf-foot'], JSON.stringify(data.concise));
    const switches = all(page).filter(n => n.getAttribute('role') === 'switch');
    assert.deepEqual(switches, named(page, 'pf-switch'), 'the rows\' switches only');
    assert.deepEqual(switches.map(n => d.doc.getElementById(n.getAttribute('aria-labelledby')!)?.textContent), ['置顶', '可以用这台电脑'], 'and they are 置顶 and 可以用这台电脑');
    assert.deepEqual(named(page, 'pf-row').map(n => n.className), ['pf-row pf-pin', 'pf-row pf-computer']);
    assert.equal(named(page, 'pf-line').length, 3, '置顶\'s status line, 这台电脑\'s note and its failure line');
    assert.equal(named(page, 'pf-line').some(shown), false);
    // Not shown and not even hidden in the tree; every aria reference points at something there.
    assert.doesNotMatch(page.textContent, /说话简短|简短|先说结论|几句话说完|在新对话里生效|没能保存/);
    for (const n of all(page)) {
      assert.doesNotMatch(n.className + ' ' + n.id, /brief/i);
      for (const attr of ['aria-labelledby', 'aria-describedby', 'aria-controls']) {
        const ref = n.getAttribute(attr);
        if (ref) assert.ok(d.doc.getElementById(ref), attr + ' ' + ref);
      }
    }
  }
  const g = d.show(d.P.groupPage({ type: 'group', id: 'g1' }, d.group()));
  assert.equal(all(g).filter(n => n.getAttribute('role') === 'switch').length, 0);
  assert.doesNotMatch(g.textContent, /说话简短|简短/);
});

test('using 资料 never asks to change how a cat talks: whatever is pressed on it, nothing carries `concise` and nothing is sent to the cat\'s profile at all', async () => {
  const d = drawer();
  d.s.sel = TUANZI;
  // An older server that still says `concise`, with and without a 职责.
  const page = d.show(d.P.catPage(TUANZI, { ...PROFILE, concise: false }));
  const fold = one(page, 'pf-adv');
  fold.open = true;
  fold.dispatch('toggle');
  const press = () => {
    for (const n of all(page)) if (n.tagName === 'BUTTON' && shown(n)) n.click();
    for (const n of named(page, 'pf-row')) n.click();
    for (const n of named(page, 'pf-row-title')) n.click();
  };
  press();
  await settle();
  d.P.catPage(TUANZI, { ...PROFILE, persona: '', concise: true });
  press();
  await settle();
  // Everything did what it does, through the shell's own hooks…
  for (const done of ['pin:快手:true', 'new:bot:快手', 'edit:快手', 'export:快手', 'copy:快手', 'delete:快手']) assert.ok(d.log.includes(done), done);
  // …and the page itself sent nothing: no PATCH {concise}, no request to the cat's profile of any kind.
  // (Item 52: what it does ask is whether the cat may use this computer, a read, each time the profile was read.)
  assert.deepEqual(d.calls.filter((c: Call) => c.body && typeof c.body === 'object' && 'concise' in c.body), []);
  assert.deepEqual(d.calls.filter((c: Call) => !(c.method === 'GET' && c.path === '/xbot-api/bots/' + encodeURIComponent('快手') + '/computer')), []);
});

test('新对话 on 资料 opens the shared dialog (the header ⋯ menu\'s own) for this cat, with focus to come back to the button; the page itself sends nothing', async () => {
  const d = drawer();
  const page = d.show(d.P.catPage(TUANZI, PROFILE));
  const fresh = one(page, 'pf-new');
  assert.equal(visibleText(fresh), '新对话');
  assert.equal(fresh.getAttribute('aria-haspopup'), 'dialog');
  fresh.click();
  await settle();
  assert.deepEqual(d.log, ['new:bot:快手']);
  assert.equal(d.s.opener, fresh, 'the dialog returns focus here');
  assert.equal(d.calls.filter((c: Call) => !c.path.endsWith('/computer')).length, 0, 'the request, its idle check and its refusals belong to chat-history.js');
});

// The drawer with the real chat-history.js behind its 新对话, wired the way
// app.js wires both; reopen() does what selectBot does: a new selection
// object for the same cat, the chat on a new conversation, the drawer drawn again.
function drawerWithHistory() {
  const env = load([...RULES, 'client/public/profile.js', 'client/public/chat-history-rules.js', 'client/public/chat-history.js']);
  const { doc, window } = env;
  const top = doc.createElement('div'); top.className = 'top-inner';
  const thread = doc.createElement('div'); thread.id = 'thread';
  const form = doc.createElement('form'); form.id = 'composer';
  const input = doc.createElement('div'); input.id = 'input';
  form.append(input);
  const panel = doc.createElement('aside');
  doc.body.append(top, thread, form, panel);
  const shell: Any = { sel: { type: 'bot', id: '快手' }, thread: 'T1', posts: [] as Any[], passed: [] as boolean[], n: 1 };
  const api = async (path: string, opt: Any = {}) => {
    if (/\/new$/.test(path)) { shell.posts.push(plain(opt.body ?? null)); return { status: 'ok', conversation_id: 'T' + (shell.n + 1) }; }
    throw fail(404);
  };
  const made = (tag: string, cls: string) => { const n = doc.createElement(tag); n.className = cls; return n; };
  const P = window.ClowderProfile, Hy = window.ClowderHistory;
  const draw = () => { panel.replaceChildren(P.catPage(shell.sel, PROFILE)); };
  P.init({
    api, icon: (name: string) => made('svg', 'icon ' + name), visibleError: (e: Error) => e.message, toast: () => {},
    cats: () => CATS, catFace: () => made('span', 'avatar'), catFaceSig: () => 'f', groupFace: () => made('span', 'avatar'), groupFaceSig: () => 'g', unknownFace: () => made('span', 'avatar'),
    agent: () => ({ sig: 'a', node: () => made('div', 'agent') }), config: () => ({ sig: 'c', node: () => null }),
    tasks: () => made('section', 'wst'), exec: () => made('div', 'task-view'), syncExec: () => {}, conversations: () => null, runtimeHref: () => '',
    newConversation: (sel: Any, opener: El) => { shell.passed.push(sel === shell.sel); return Hy.newConversation(sel, opener); },
    editProfile: () => {}, pin: async () => {}, exportChat: () => {}, copyId: () => {}, deleteCat: () => {},
    groupChanged: async () => {}, groupDeleted: async () => {}, closePops: () => {},
    selected: () => shell.sel, groups: () => [], groupRow: () => null, fallbackFocus: () => input,
  });
  Hy.init({
    api, visibleError: (e: Error) => e.message, thread,
    selected: () => shell.sel, name: (sel: Any) => sel.id,
    reload: async () => {},
    reopen: async (sel: Any) => { shell.n++; shell.thread = 'T' + shell.n; shell.sel = { type: 'bot', id: sel.id }; draw(); },
    send: () => {}, sendBusy: () => false, working: () => false, pendingFiles: () => 0,
    threadId: () => shell.thread, conversations: async () => 1, openDetails: async () => {},
    place: (_a: El, menu: El) => doc.body.append(menu), toast: () => {}, status: () => {},
  });
  Hy.select(shell.sel);
  draw();
  return { ...env, shell, panel, start: () => { one(panel, 'pf-new').click(); one(named(doc.body, 'ch-modal')[0]!, 'modal-card').dispatch('submit'); } };
}

test('新对话 twice in a row from the drawer, with the real dialog behind it: the page acts for the selection the shell has now, so the second one is sent too (review item 2)', async () => {
  const w = drawerWithHistory();
  w.start();
  await settle();
  assert.deepEqual(w.shell.posts, [{ expectedThreadId: 'T1' }]);
  assert.equal(w.shell.thread, 'T2', 'reopened on the new conversation, as a new selection object');
  w.start();
  await settle();
  assert.deepEqual(w.shell.posts, [{ expectedThreadId: 'T1' }, { expectedThreadId: 'T2' }], 'the second 新对话 was sent, naming the conversation on screen');
  assert.deepEqual(w.shell.passed, [true, true], 'each time for the selection the shell has now, not the one the page was built with');
  assert.equal(named(w.doc.body, 'ch-modal').length, 0);
});

const GROUP = { type: 'group', id: 'g1' };

test('成员: faces and names, 移出 only while two would stay, a second click within three seconds confirms, and the PATCH says only who leaves', async () => {
  const d = drawer();
  const page = d.show(d.P.groupPage(GROUP, d.group()));
  // Item 46: the tab is 成员 and the list shows who: the heading and its count are for a screen reader; 添加猫猫 stays.
  assert.equal(one(page, 'pf-sec-head').firstChild!.textContent, '成员 · 3');
  assert.ok(one(page, 'pf-sec-head').firstChild!.classList.contains('visually-hidden'));
  assert.equal(seenText(one(page, 'pf-sec-head')), '添加猫猫');
  assert.deepEqual(named(page, 'pf-member-name').map(n => n.textContent), ['快手', '墨点', '年糕']);
  // Review r15: each printed name keeps its full name, shown on hover only while it is cut short.
  assert.deepEqual(named(page, 'pf-member-name').map(n => [n.dataset.tip, n.dataset.tipOnly]), [['快手', 'clipped'], ['墨点', 'clipped'], ['年糕', 'clipped']]);
  assert.deepEqual(named(page, 'pf-member-face').map(n => n.firstChild!.dataset.cat), ['快手', '墨点', '年糕']);
  assert.equal(named(page, 'pf-hint').length, 0, 'no sentence on how to talk in a group');
  const out = named(page, 'pf-out')[1];
  assert.equal(out.getAttribute('aria-label'), '把「墨点」移出群聊');
  out.focus();
  out.click();
  assert.equal(d.writes().length, 0, 'the first click only asks');
  assert.equal(visibleText(out), '移出');
  assert.equal(out.getAttribute('aria-label'), '再点一次，把「墨点」移出群聊');
  // Left alone, it calms down after three seconds.
  d.advance(3000);
  assert.equal(visibleText(out), '');
  out.click();
  out.click();
  await settle();
  assert.deepEqual(d.writes(), [{ path: '/xbot-api/groups/g1', method: 'PATCH', body: { remove: ['墨点'] } }]);
  assert.ok(d.log.includes('changed:g1'));
  // The page shows the group the server answered with, before any repaint from the shell.
  assert.deepEqual(named(page, 'pf-member-name').map(n => n.textContent), ['快手', '年糕']);
  d.P.groupPage(GROUP, d.group());
  assert.deepEqual(named(page, 'pf-member-name').map(n => n.textContent), ['快手', '年糕']);
  assert.equal(visibleText(one(one(page, 'pf-members-sec'), 'pf-line')), '已把「墨点」移出群聊。');
  // Two left: neither can go.
  assert.deepEqual(named(page, 'pf-out').map(shown), [false, false]);
});

test('a drawer that has not caught up cannot undo an edit made elsewhere: 移出 sends only who leaves, and the page shows the roster the server answered with (review item 1)', async () => {
  const d = drawer();
  const page = d.show(d.P.groupPage(GROUP, d.group()));
  // Another tab adds 宪宪 2; this drawer has not polled since.
  d.elsewhere((g) => g.members.push('宪宪 2'));
  assert.deepEqual(named(page, 'pf-member-name').map(n => n.textContent), ['快手', '墨点', '年糕']);
  const out = named(page, 'pf-out')[1];
  out.click();
  out.click();
  await settle();
  assert.deepEqual(d.writes().map(c => c.body), [{ remove: ['墨点'] }]);
  assert.deepEqual(plain(d.s.server[0].members), ['快手', '年糕', '宪宪 2'], 'the other edit stands');
  assert.deepEqual(named(page, 'pf-member-name').map(n => n.textContent), ['快手', '年糕', '宪宪 2'], 'the answer, not the stale record');
  assert.deepEqual(plain(d.group().members), ['快手', '年糕', '宪宪 2'], 'the shell\'s list took the answer too');
  // The 添加猫猫 dialog reads the freshest record the shell has (a poll replaced the list meanwhile).
  d.elsewhere((g) => g.members.splice(g.members.indexOf('宪宪 2'), 1));
  d.poll();
  one(page, 'pf-add').click();
  assert.deepEqual(named(d.layer()!, 'qc-chip-name').map(n => n.textContent), ['墨点', '宪宪 2']);
});

test('移出 refused because the cat still has work there: the server\'s words, the members as they were, and nothing is stopped', async () => {
  const busy = '有猫猫还在这个群里处理事情，等它做完或先停止，再把它移出';
  const d = drawer({ route: (path, method) => { if (method === 'PATCH') throw fail(409, busy); return undefined; } });
  const page = d.show(d.P.groupPage(GROUP, d.group()));
  const out = named(page, 'pf-out')[2];
  out.click();
  out.click();
  await settle();
  assert.deepEqual(d.calls.map(c => c.method + ' ' + c.path), ['PATCH /xbot-api/groups/g1'], 'no stop, no other request');
  assert.equal(visibleText(one(one(page, 'pf-members-sec'), 'pf-line')), busy);
  assert.equal(one(one(page, 'pf-members-sec'), 'pf-line').getAttribute('role'), 'alert');
  assert.deepEqual(named(page, 'pf-member-name').map(n => n.textContent), ['快手', '墨点', '年糕']);
  assert.equal(d.log.includes('changed:g1'), false);
});

test('添加猫猫: the cats not yet in the group as face chips; the PATCH says only who joins, in the order picked; with every cat in already it says so', async () => {
  const d = drawer({ groups: [{ id: 'g1', name: '读书会', members: ['快手', '墨点'] }] });
  const page = d.show(d.P.groupPage(GROUP, d.group()));
  const add = one(page, 'pf-add');
  add.click();
  const layer = d.layer()!;
  assert.deepEqual(named(layer, 'qc-chip-name').map(n => n.textContent), ['年糕', '宪宪 2']);
  const go = button(layer, '添加');
  assert.equal(go.disabled, true, 'nothing picked yet');
  // Item 46: the title and the chips say what to do (the legend is for a screen reader); the hint says nothing while choosing.
  assert.ok(one(layer, 'qc-members-set').firstChild!.classList.contains('visually-hidden'));
  assert.equal(one(layer, 'qc-hint').textContent, '');
  const boxes = all(layer).filter(n => n.type === 'checkbox');
  for (const b of [boxes[1], boxes[0]]) { b.checked = true; b.dispatch('change'); }
  assert.equal(one(layer, 'qc-hint').textContent, '', 'a chip shows it is picked');
  one(layer, 'pf-card').dispatch('submit');
  await settle();
  assert.deepEqual(d.writes(), [{ path: '/xbot-api/groups/g1', method: 'PATCH', body: { add: ['宪宪 2', '年糕'] } }], 'in the order picked');
  assert.deepEqual(named(page, 'pf-member-name').map(n => n.textContent), ['快手', '墨点', '宪宪 2', '年糕'], 'shown from the answer');
  assert.equal(d.layer(), null);
  assert.equal(d.doc.activeElement, add, 'focus back on 添加猫猫');
  assert.equal(visibleText(one(one(page, 'pf-members-sec'), 'pf-line')), '已添加「宪宪 2」「年糕」。');
  // Everyone in: the button rests and the dialog only says so.
  assert.equal(add.disabled, true);
  assert.equal(add.dataset.tip, '所有猫猫都已经在群里了');
});

test('a group\'s name is edited in place: Enter saves, Esc goes back, empty takes the members\' names, a bad name or a refusal keeps the edit open', async () => {
  const d = drawer();
  const head = d.show(d.P.groupHead(GROUP, d.group()));
  assert.equal(visibleText(one(head, 'pf-head-sub')), '3 只猫猫');
  assert.equal(one(head, 'pf-name').getAttribute('aria-label'), '改群名：读书会');
  one(head, 'pf-name').click();
  const input = one(head, 'pf-name-input');
  assert.equal(input.value, '读书会');
  assert.equal(input.placeholder, '快手、墨点、年糕');
  assert.equal(d.doc.activeElement, input);
  // Item 46: Enter saves, Esc goes back — the field's description, for a screen reader; nothing printed under the name.
  const sub = one(head, 'pf-head-sub');
  assert.equal(input.getAttribute('aria-describedby'), sub.id);
  assert.equal(visibleText(sub), '回车保存，Esc 取消');
  assert.equal(seenText(sub), '');
  // A repaint while editing keeps the edit.
  assert.equal(d.P.groupHead(GROUP, d.group()), head);
  assert.equal(one(head, 'pf-name-input'), input);
  // Esc: back to the name, nothing sent, the drawer's own Esc not reached.
  const esc = input.key('Escape');
  assert.equal(esc.stopped, true);
  assert.equal(named(head, 'pf-name-input').length, 0);
  assert.equal(d.doc.activeElement, one(head, 'pf-name'));
  // A bad name: said under it, nothing sent.
  one(head, 'pf-name').click();
  one(head, 'pf-name-input').value = '读书<会>';
  one(head, 'pf-name-input').dispatch('input');
  one(head, 'pf-name-input').key('Enter');
  await settle();
  assert.equal(visibleText(one(head, 'pf-head-sub')), '群名里不能有 < > 这类符号');
  assert.equal(d.writes().length, 0);
  // Cleared: the members' names, as an unnamed group gets.
  one(head, 'pf-name-input').value = '  ';
  one(head, 'pf-name-input').key('Enter');
  await settle();
  assert.deepEqual(d.writes(), [{ path: '/xbot-api/groups/g1', method: 'PATCH', body: { name: '快手、墨点、年糕' } }]);
  assert.equal(named(head, 'pf-name-input').length, 0);
  assert.ok(d.log.includes('changed:g1'));
  // Refused: the reason, still editing with what was typed.
  const refused = drawer({ route: (_p, method) => { if (method === 'PATCH') throw fail(404, '找不到这个群聊'); return undefined; } });
  const h2 = refused.show(refused.P.groupHead(GROUP, refused.group()));
  one(h2, 'pf-name').click();
  one(h2, 'pf-name-input').value = '晨会';
  one(h2, 'pf-name-input').key('Enter');
  await settle();
  assert.equal(visibleText(one(h2, 'pf-head-sub')), '找不到这个群聊了，刷新列表看看。');
  assert.equal(one(h2, 'pf-name-input').value, '晨会');
  // The same name again is no change: nothing sent.
  const same = drawer();
  const h3 = same.show(same.P.groupHead(GROUP, same.group()));
  one(h3, 'pf-name').click();
  one(h3, 'pf-name-input').key('Enter');
  await settle();
  assert.equal(same.writes().length, 0);
});

test('a cat\'s head carries its own colour as a quiet wash only when the server gives one', () => {
  const d = drawer({ cats: [{ name: '快手', native_id: 'cat-k', accent: { primary: '#D4A373', secondary: '#FAEDCD' } }, { name: '墨点', native_id: 'cat-m' }] });
  const head = d.show(d.P.catHead(TUANZI, PROFILE));
  assert.equal(has(head, 'tinted'), true);
  assert.equal(head.style['--pf-accent'], '#D4A373');
  assert.equal(one(head, 'pf-portrait').firstChild!.dataset.cat, '快手');
  const other = d.P.catHead({ type: 'bot', id: '墨点' }, { name: '墨点' });
  assert.equal(has(other, 'tinted'), false);
  assert.equal(other.style['--pf-accent'], undefined);
});

test('item 51: a cat\'s portrait is the head\'s 编辑资料 — a real button named for a screen reader, the face as it is with a pencil for the cue, opening the chat\'s loaded 资料 with itself as the opener; one node for the chat, so a new face keeps it and its focus', () => {
  const d = drawer();
  const head = d.show(d.P.catHead(TUANZI, PROFILE));
  const edit = one(head, 'pf-edit');
  assert.equal(edit.tagName, 'BUTTON');
  assert.equal(edit.type, 'button');
  assert.equal(edit.getAttribute('aria-label'), '编辑资料');
  assert.notEqual(edit.getAttribute('tabindex'), '-1', 'reachable by keyboard');
  assert.equal(visibleText(edit), '', 'no words: the face and, for the cue, a pencil');
  assert.equal(one(edit, 'pf-portrait').firstChild!.dataset.cat, '快手', 'the face, as before');
  const mark = one(edit, 'pf-edit-mark');
  assert.equal(mark.getAttribute('aria-hidden'), 'true');
  assert.equal(mark.firstChild!.dataset.icon, 'pencil');
  edit.click();
  assert.deepEqual(d.log, ['edit:(loaded)'], 'the chat\'s loaded 资料, as the corner\'s pencil opened (never a profile with only a name)');
  assert.equal(d.s.editOpener, edit, 'focus comes back to it');
  // The face changes while the head is shown (a new picture, catFaceSig): drawn inside the same button.
  edit.focus();
  const face = one(edit, 'pf-portrait').firstChild;
  d.s.faceRev = '-2';
  assert.equal(d.P.catHead(TUANZI, PROFILE), head);
  assert.equal(one(head, 'pf-edit'), edit, 'the same button');
  assert.notEqual(one(edit, 'pf-portrait').firstChild, face, 'the new face is drawn');
  assert.equal(one(edit, 'pf-edit-mark'), mark, 'the cue stays');
  assert.equal(d.doc.activeElement, edit, 'focus stays on it');
  // Another cat: its own button.
  const other = d.show(d.P.catHead({ type: 'bot', id: '墨点' }, { name: '墨点' }));
  assert.notEqual(one(other, 'pf-edit'), edit);
});

test('item 78: a cat shown from inside a group has the way back as the head\'s first line — 「‹ 群名」, a quiet button named 返回「群名」 that asks the shell; the same head for the cat in its own chat, without it', () => {
  const d = drawer();
  const head = d.show(d.P.catHead(TUANZI, PROFILE, d.group()));
  assert.equal(has(head, 'in-group'), true);
  const row = head.firstChild!, back = one(head, 'pf-back');
  assert.equal(has(row, 'pf-back-row'), true, 'its own row, first in the head (and in the panel\'s Tab order)');
  assert.ok(back.parent === row);
  assert.equal(shown(back), true);
  assert.equal(back.tagName, 'BUTTON');
  assert.equal(back.type, 'button');
  assert.equal(back.getAttribute('aria-label'), '返回「读书会」');
  assert.equal(visibleText(back), '读书会');
  assert.equal(back.firstChild!.dataset.icon, 'chevronLeft');
  assert.equal(back.firstChild!.getAttribute('aria-hidden'), 'true');
  assert.equal(back.dataset.tip, undefined, 'no tooltip: the name is printed');
  back.click();
  assert.deepEqual(d.log, ['back']);
  assert.ok(all(head).filter((n) => n.tagName === 'BUTTON').indexOf(back) === 0, 'before 编辑资料');
  // A group with no name of its own: the name it takes from its members.
  d.P.catHead(TUANZI, PROFILE, { id: 'g2', name: ' ', members: ['快手', '墨点'] });
  assert.equal(visibleText(back), d.R.defaultName({ members: ['快手', '墨点'] }, CATS));
  assert.equal(back.getAttribute('aria-label'), '返回「快手、墨点」');
  // Its own chat: the same head, no way back.
  assert.ok(d.P.catHead(TUANZI, PROFILE) === head, 'the same node');
  assert.equal(has(head, 'in-group'), false);
  assert.equal(shown(back), false);
  assert.deepEqual(all(head).filter((n) => n.tagName === 'BUTTON' && shown(n)).map((n) => n.getAttribute('aria-label')), ['编辑资料']);
});

test('item 78: 成员 — a known cat\'s face and name are one button (its name is what it is called; it asks the shell for the cat\'s own 资料, letting go of a 移出 waiting for its second click), 移出 its sibling; a cat that leaves the list turns its row into plain text and back, focus held on the page', () => {
  const d = drawer();
  const page = d.show(d.P.groupPage(GROUP, d.group()));
  const who = (name: string) => named(page, 'pf-member-who').find((n) => n.dataset.member === name || visibleText(n) === name)!;
  const mo = who('墨点');
  assert.equal(mo.tagName, 'BUTTON');
  assert.equal(mo.type, 'button');
  assert.equal(mo.getAttribute('aria-label'), null);
  assert.equal(visibleText(mo), '墨点');
  assert.deepEqual(mo.children.map((n) => n.className), ['pf-member-face', 'pf-member-name']);
  assert.equal(mo.dataset.member, '墨点');
  const out = mo.parent!.children[1]!;
  assert.equal(has(out, 'pf-out'), true, '移出 beside it');
  out.click();
  assert.match(out.getAttribute('aria-label')!, /再点一次/);
  assert.deepEqual(d.log.filter((l) => l.startsWith('inspect')), [], '移出 never opens the cat');
  mo.click();
  assert.deepEqual(d.log.filter((l) => l.startsWith('inspect')), ['inspect:墨点']);
  d.P.groupPage(GROUP, d.group());
  assert.doesNotMatch(out.getAttribute('aria-label')!, /再点一次/, 'the armed 移出 was let go');
  d.advance(3000);
  assert.equal(d.writes().length, 0);
  // 墨点 leaves the list (deleted elsewhere): its row is drawn anew as text; focus on it is held on the page.
  mo.focus();
  d.s.cats = d.s.cats.filter((c: Any) => c.name !== '墨点');
  d.P.groupPage(GROUP, d.group());
  const gone = named(page, 'pf-member').find((n) => has(n, 'gone'))!;
  const text = gone.children[0]!;
  assert.equal(text.tagName, 'SPAN');
  assert.equal(has(text, 'pf-member-who'), true);
  assert.equal(text.listeners.size, 0, 'no control');
  assert.equal(visibleText(text), '已不在的猫猫');
  text.dispatch('click');
  assert.deepEqual(d.log.filter((l) => l.startsWith('inspect')), ['inspect:墨点']);
  assert.ok(d.doc.activeElement === page, 'focus held on the page');
  assert.deepEqual(named(page, 'pf-member-name').map((n) => n.textContent), ['快手', '已不在的猫猫', '年糕'], 'in its place');
  // Back in the list: a button again.
  d.s.cats = plain(CATS);
  d.P.groupPage(GROUP, d.group());
  assert.equal(who('墨点').tagName, 'BUTTON');
  assert.deepEqual(named(page, 'pf-member-name').map((n) => n.textContent), ['快手', '墨点', '年糕']);
});

test('item 78: 资料 while a group\'s chat is open — 发消息 stands where 新对话 and 历史对话 are (asking the shell for the cat\'s own chat), 高级 leaves out the task cards, which are the open chat\'s; the same page in the cat\'s own chat has them again', () => {
  const d = drawer();
  d.s.sel = GROUP;
  const page = d.show(d.P.catPage(TUANZI, PROFILE));
  assert.deepEqual(page.children.map((n) => n.className), ['psec pf-duty', 'pf-row pf-pin', 'pf-line', 'pf-row pf-computer', 'pf-cnote', 'pf-line', 'psec pf-convs', 'pf-rule', 'task-details pf-adv', 'pf-foot']);
  assert.equal(seenText(one(page, 'pf-convs')), '发消息');
  assert.equal(one(page, 'pf-open-chat').firstChild!.dataset.icon, 'bubble');
  assert.equal(d.s.convsAsked, undefined, '历史对话 not asked for');
  assert.equal(one(page, 'pf-convs-slot').childNodes.length, 0);
  button(page, '发消息').click();
  assert.deepEqual(d.log, ['openChat:快手']);
  const fold = one(page, 'pf-adv');
  fold.open = true;
  fold.dispatch('toggle');
  const work = one(page, 'pf-work');
  assert.equal(work.firstChild!.hidden, true);
  assert.equal(work.firstChild!.childNodes.length, 0);
  assert.equal(d.s.tasksAsked, undefined, 'the group\'s task cards are not asked for as the cat\'s');
  assert.equal(named(work, 'task-view').length, 1, 'its own runs');
  // Its own chat: the same page, with 新对话 and 历史对话, and the task cards.
  d.s.sel = TUANZI;
  assert.ok(d.P.catPage(TUANZI, PROFILE) === page);
  assert.equal(seenText(one(page, 'pf-convs')), '新对话');
  assert.ok(one(page, 'pf-convs-slot').firstChild === d.convNode);
  assert.equal(work.firstChild!.hidden, false);
  assert.ok(work.firstChild!.firstChild === d.tasksNode);
});

test('item 51: a group\'s portrait stays a picture (its members\' faces, nothing to edit); its name is the head\'s only button, 改群名 in place', () => {
  const d = drawer();
  const head = d.show(d.P.groupHead(GROUP, d.group()));
  assert.equal(named(head, 'pf-edit').length, 0);
  assert.equal(one(head, 'pf-portrait').tagName, 'SPAN');
  assert.deepEqual(all(head).filter((n) => n.tagName === 'BUTTON').map((n) => n.getAttribute('aria-label')), ['改群名：读书会']);
  assert.equal(one(head, 'pf-name').dataset.tip, '改群名');
  assert.equal(d.P.renameHere, undefined, 'the corner\'s 改群名 is gone, and its entry with it');
  one(head, 'pf-name').click();
  assert.equal(named(head, 'pf-name-input').length, 1);
});

test('item 51: the cue in profile.css — a pencil on the primary comes up at the portrait\'s corner under the pointer or keyboard focus, nothing over the face, stands quietly where there is no hover; the group name\'s pencil stands there too; existing tokens and motion only', () => {
  const css = read('client/public/profile.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\.pf-edit:focus-visible \{ outline: 2px solid var\(--accent\); outline-offset: 3px; \}/);
  assert.match(css, /\.pf-edit-mark \{[^}]*background: var\(--x-primary\); color: var\(--x-on-primary\); box-shadow: 0 0 0 2px var\(--panel\);[^}]*opacity: 0; transform: scale\(var\(--pop-scale-start\)\);[^}]*transition: opacity var\(--dur-pop-close\) ease-out, transform var\(--dur-pop\) var\(--ease-spring\);[^}]*pointer-events: none;/);
  assert.match(css, /\.pf-edit:focus-visible \.pf-edit-mark \{ opacity: 1; transform: none; \}/);
  assert.match(css, /@media \(hover: hover\) \{\n\s+\.pf-edit:hover \.pf-edit-mark \{ opacity: 1; transform: none; \}\n\}/, 'under the pointer only where there is one');
  assert.match(css, /@media \(hover: none\) \{\n\s+\.pf-edit \.pf-edit-mark \{ opacity: 1; transform: none; width: 18px; height: 18px;[^}]*background: var\(--x-fill-2\); color: var\(--x-text-2\); \}/, 'standing, smaller and quiet without hover');
  assert.match(css, /\.pf-edit:active \.pf-portrait \{ transform: scale\(var\(--press-scale\)\); \}/);
  assert.match(css, /@media \(hover: none\) \{ \.pf-name \.icon \{ opacity: 1; \} \}/, 'the group name\'s pencil stands where there is no hover');
  assert.doesNotMatch(css, /\.pf-edit[^{]*\{[^}]*(?:filter|backdrop-filter)\s*:/, 'no overlay or dimming of the face');
});

test('删除群聊 and the sidebar menu: 改名 and 删除群聊 only; deleting asks first, says the history is kept, and only then sends DELETE', async () => {
  const d = drawer();
  const menu = d.P.groupMenu(d.group());
  assert.deepEqual(named(menu, 'menu-row').map(n => visibleText(n)), ['改名', '删除群聊']);
  // 改名 from the menu: a dialog with the name, its placeholder the members' names.
  named(menu, 'menu-row')[0].click();
  assert.equal(d.log.at(-1), 'closePops');
  let layer = d.layer()!;
  const input = all(layer).find(n => n.tagName === 'INPUT')!;
  assert.equal(input.value, '读书会');
  assert.equal(input.placeholder, '快手、墨点、年糕');
  input.value = '晨读';
  one(layer, 'pf-card').dispatch('submit');
  await settle();
  assert.deepEqual(d.writes(), [{ path: '/xbot-api/groups/g1', method: 'PATCH', body: { name: '晨读' } }]);
  // 删除群聊: Esc cancels without a request.
  const page = d.show(d.P.groupPage(GROUP, d.group()));
  one(page, 'pf-remove').click();
  layer = d.layer()!;
  // The consequences once each, before anything is sent (item 46 rewrote the sentence, not what it says).
  assert.match(visibleText(layer), /删除「晨读」？它会从列表里消失。聊天记录和猫猫都还在，之后可以在设置里找回。/);
  const esc = one(layer, 'pf-card').key('Escape');
  assert.equal(esc.stopped, true, 'the drawer stays open');
  assert.equal(d.layer(), null);
  assert.equal(d.writes().length, 1);
  one(page, 'pf-remove').click();
  one(d.layer()!, 'pf-card').dispatch('submit');
  await settle();
  assert.deepEqual(d.writes().at(-1), { path: '/xbot-api/groups/g1', method: 'DELETE' });
  assert.equal(d.log.at(-1), 'deleted:g1');
  // A refused delete keeps the dialog with the reason.
  const refused = drawer({ route: (_p, method) => { if (method === 'DELETE') throw fail(500); return undefined; } });
  const p2 = refused.show(refused.P.groupPage(GROUP, refused.group()));
  one(p2, 'pf-remove').click();
  one(refused.layer()!, 'pf-card').dispatch('submit');
  await settle();
  assert.match(visibleText(refused.layer()!), /没能确认群聊删掉没有。刷新列表看看。/);
  assert.equal(refused.log.includes('deleted:g1'), false);
});

test('a group row\'s menu works from the keyboard: arrows, Home/End, Esc back to the row — found again by the group\'s id after the list redrew it — and a dialog it opened gives focus back there too (review item 6)', () => {
  const d = drawer();
  const menu = d.P.groupMenu(d.group());
  d.doc.body.append(menu);
  const items = all(menu).filter(n => n.tagName === 'BUTTON');
  assert.equal(menu.getAttribute('role'), 'menu');
  items[0].focus();
  items[0].key('ArrowDown'); assert.equal(d.doc.activeElement, items[1]);
  items[1].key('ArrowDown'); assert.equal(d.doc.activeElement, items[0], 'wraps');
  items[0].key('ArrowUp'); assert.equal(d.doc.activeElement, items[1]);
  items[1].key('Home'); assert.equal(d.doc.activeElement, items[0]);
  items[0].key('End'); assert.equal(d.doc.activeElement, items[1]);
  // The list drew the row anew meanwhile: Esc closes the menu and lands on the new row.
  const row = d.doc.createElement('button'); d.doc.body.append(row); d.s.rows.g1 = row;
  const esc = items[1].key('Escape');
  assert.equal(esc.stopped, true, 'the page\'s Esc does not also close the drawer');
  assert.ok(d.log.includes('closePops'));
  assert.equal(d.doc.activeElement, row);
  // 改名 from the menu; the row is drawn anew again while its dialog is open.
  const again = d.P.groupMenu(d.group()); d.doc.body.append(again);
  all(again).filter(n => n.tagName === 'BUTTON')[0].click();
  const row2 = d.doc.createElement('button'); d.doc.body.append(row2); d.s.rows.g1 = row2; row.remove();
  one(d.layer()!, 'pf-card').key('Escape');
  assert.equal(d.layer(), null);
  assert.equal(d.doc.activeElement, row2);
  // The shell focuses the first item when it places the menu (app.js openGroupMenu).
  assert.match(read('client/public/app.js'), /panelMore = menu;\n\s+menu\.querySelector\("\.menu-row"\)\?\.focus\(\);/);
});

test('a dialog keeps the keyboard while it works: with every button waiting Tab stays on the card, and the page behind is inert until it closes (review item 7)', async () => {
  let release!: () => void;
  const d = drawer({ route: (_p, method) => (method === 'DELETE' ? new Promise((r) => { release = () => r({ status: 'ok' }); }) : undefined) });
  const page = d.show(d.P.groupPage(GROUP, d.group()));
  one(page, 'pf-remove').click();
  const layer = d.layer()!, card = one(layer, 'pf-card');
  assert.equal(d.panel.inert, true, 'the page behind is out of reach');
  card.dispatch('submit');
  assert.ok(all(card).filter(n => n.tagName === 'BUTTON').every(b => b.disabled), 'both buttons wait');
  assert.equal(d.doc.activeElement, card);
  const tab = card.key('Tab');
  assert.equal(tab.defaultPrevented, true, 'Tab does not leave for the page');
  assert.equal(d.doc.activeElement, card);
  assert.equal(card.key('Tab', { shiftKey: true }).defaultPrevented, true);
  release();
  await settle();
  assert.equal(d.layer(), null);
  assert.equal(d.panel.inert, false, 'reachable again');
});

test('leaving the group name with Tab lets focus go on (an unchanged name, or a changed one that is saved); Enter and Esc bring it back to the name (review item 8)', async () => {
  const d = drawer();
  const head = d.show(d.P.groupHead(GROUP, d.group()));
  const next = d.doc.createElement('button'); d.doc.body.append(next);
  one(head, 'pf-name').click();
  next.focus();
  one(head, 'pf-name-input').dispatch('blur');
  await settle();
  assert.equal(named(head, 'pf-name-input').length, 0, 'the edit closed');
  assert.equal(d.doc.activeElement, next, 'focus stayed where Tab took it');
  assert.equal(d.writes().length, 0);
  one(head, 'pf-name').click();
  one(head, 'pf-name-input').value = '晨会';
  next.focus();
  one(head, 'pf-name-input').dispatch('blur');
  await settle();
  assert.deepEqual(d.writes().map(c => c.body), [{ name: '晨会' }]);
  assert.equal(d.doc.activeElement, next);
  assert.equal(one(head, 'pf-name-text').textContent, '晨会', 'shown from the answer');
  // Enter on an unchanged name: back on the name.
  one(head, 'pf-name').click();
  one(head, 'pf-name-input').key('Enter');
  await settle();
  assert.equal(d.doc.activeElement, one(head, 'pf-name'));
});

// ---------------------------------------------------------------- 这台电脑 (item 52)
// GET/PUT /xbot-api/bots/:name/computer answered the way server/native/computer.ts
// does: turning on while a macOS grant is missing switches nothing and answers
// with the grants still needed; turning on with no driver is refused; turning
// off always works. Every answer is a new object.
type View = { supported: boolean; installed: boolean; on: boolean; permissions: string; missing?: string[]; others?: unknown; lingering?: unknown };
const READY: View = { supported: true, installed: true, on: false, permissions: 'granted' };
const gate = () => { let open!: () => void; const p = new Promise<void>((r) => { open = r; }); return { p, open }; };
function computerDrawer(start: Partial<View> = {}) {
  const srv: Any = { view: { ...READY, ...start }, getGate: null, putGate: null, getFails: null, putFails: null };
  const path = (name = '快手') => '/xbot-api/bots/' + encodeURIComponent(name) + '/computer';
  const d = drawer({
    route: async (p, method, body) => {
      if (!p.endsWith('/computer')) return undefined;
      if (method === 'GET') { if (srv.getGate) await srv.getGate; if (srv.getFails) throw srv.getFails; return srv.view; }
      if (srv.putGate) await srv.putGate;
      if (srv.putFails) { const e = srv.putFails; srv.putFails = null; throw e; }
      if (srv.putAnswer) return srv.putAnswer;
      if (body.enabled) {
        if (!srv.view.installed) throw Object.assign(fail(422, '还没有装上操作电脑用的驱动。'), { code: 'computer_absent' });
        if (srv.view.permissions !== 'needed') srv.view.on = true;
      } else srv.view.on = false;
      return srv.view;
    },
  });
  const asked = (method: string, name = '快手') => d.calls.filter((c: Call) => c.path === path(name) && c.method === method);
  return { ...d, srv, page: (data: Any = PROFILE) => d.show(d.P.catPage(TUANZI, data)), gets: (name?: string) => asked('GET', name).length, puts: (name?: string) => asked('PUT', name).map((c: Call) => c.body.enabled) };
}
// The row as it reads: on screen (seenText), the switch's state, and the lines under it.
function computerRow(page: El) {
  const row = one(page, 'pf-computer'), sw = one(row, 'pf-switch'), note = one(page, 'pf-cnote'), error = note.nextSibling as El;
  return {
    shown: shown(row), row, sw, note, error, stop: one(note, 'pf-cstop'), chip: one(note, 'qc-cmd'),
    on: sw.getAttribute('aria-checked'), busy: sw.getAttribute('aria-busy'), locked: sw.getAttribute('aria-disabled'),
    hint: seenText(one(row, 'pf-row-hint')), said: seenText(note), failed: seenText(error),
  };
}

// The row kept on screen while what it said is read again (item 69): never the old on — off, busy and inert, with
// the spinner and 正在确认…, until the read answers; a read that fails then takes it away (item 56).
const checking = (r: ReturnType<typeof computerRow>) => [r.shown, r.on, r.busy, r.locked, r.hint];
const CHECKING = [true, 'false', 'true', 'true', '正在确认…'];

test('这台电脑 rules: the view only in its own shape, each state\'s words, both names macOS gives the grant, the consent in one sentence, a refusal in the server\'s words', () => {
  const R = load(RULES).window.ClowderProfileRules;
  for (const bad of [null, 'yes', {}, { supported: true, installed: true }, { supported: 'true', installed: true, on: false }]) assert.equal(R.computerView(bad), null, JSON.stringify(bad));
  assert.deepEqual(plain(R.computerView({ supported: true, installed: true, on: false, permissions: 'needed', missing: ['screen_recording', 'microphone'] })),
    { supported: true, installed: true, on: false, permissions: 'needed', missing: ['screen_recording'], others: [], lingering: [] });
  assert.deepEqual(plain(R.computerView({ ...READY, permissions: 'needed' })).missing, ['accessibility', 'screen_recording'], 'missing without names: both');
  assert.equal(R.computerView({ ...READY, permissions: 'maybe' }).permissions, 'unknown');
  assert.deepEqual(plain(R.computerView({ ...READY, missing: ['accessibility'] })).missing, [], 'nothing is missing unless the grants are needed');
  const row = (view: Partial<View> | null, flow: Any = {}) => plain(R.computerRow(view && R.computerView({ ...READY, ...view }), flow));
  assert.deepEqual(row(null), { shown: false });
  assert.deepEqual(row({ supported: false }), { shown: false });
  assert.deepEqual(row({ supported: false, on: false }), { shown: false }, 'no driver for this system and off: nothing at all');
  const quiet = { shown: true, busy: false, spin: false, can: true, hint: '', note: null, error: '' };
  assert.deepEqual(row({}), { ...quiet, on: false });
  assert.deepEqual(row({ on: true }), { ...quiet, on: true });
  assert.deepEqual(row({ on: true, permissions: 'unknown' }), { ...quiet, on: true }, 'the driver not running is normal');
  assert.deepEqual(row({ installed: false, permissions: 'unknown' }), { ...quiet, on: false, can: false, note: { text: '还没装上操作电脑用的驱动，在 clowder-bot 目录里运行：', command: 'npm run computer:install' } });
  assert.deepEqual(row({ installed: false, on: true, permissions: 'unknown' }), { ...quiet, on: true, note: { text: '现在还用不了：找不到操作电脑用的驱动，在 clowder-bot 目录里运行：', command: 'npm run computer:install' } }, 'a stale on can still be switched off');
  assert.deepEqual(row({ on: true, permissions: 'needed', missing: ['screen_recording'] }).note, { text: '现在还用不了：到系统设置 › 隐私与安全性，在「屏幕录制」里打开 CuaDriver。' });
  // Waiting for the grants: not on, busy, says where, with 不等了.
  assert.deepEqual(row({ permissions: 'needed', missing: ['accessibility', 'screen_recording'] }, { wait: { missing: ['accessibility', 'screen_recording'] } }),
    { shown: true, on: false, busy: true, spin: false, can: false, hint: '等你在系统设置里打开…', error: '',
      note: { text: '到系统设置 › 隐私与安全性，在「辅助功能」（或「设备控制与数据访问」）和「屏幕录制」里打开 CuaDriver。', stop: true } });
  assert.deepEqual(row({}, { busy: 'on' }), { ...quiet, on: false, busy: true, spin: true, can: false, hint: '正在打开…' });
  assert.deepEqual(row({ on: true }, { busy: 'off' }), { ...quiet, on: true, busy: true, spin: true, can: false, hint: '正在关掉…' });
  // Off while the cat is replying ends that reply: the busy line says so.
  assert.deepEqual(row({ on: true }, { busy: 'off', ending: true }), { ...quiet, on: true, busy: true, spin: true, can: false, hint: '正在关掉，它正在写的回复会停下…' });
  assert.equal(row({}, { busy: 'on', ending: true }).hint, '正在打开…', 'only off ends a reply');
  assert.equal(row({}, { said: { text: '没能打开，请再试一次。', code: '' } }).error, '没能打开，请再试一次。');
  assert.equal(row({ installed: false }, { said: { text: '还没有装上操作电脑用的驱动。', code: 'computer_absent' } }).error, '', 'the note already says it');
  // On where this system has no driver (data moved from a Mac): there to be switched off, saying why it cannot work.
  assert.deepEqual(row({ supported: false, installed: false, on: true, permissions: 'unknown' }), { ...quiet, on: true, note: { text: '现在还用不了：这个系统还不能让猫猫操作电脑。' } });
  assert.deepEqual(row({ supported: false, installed: false, on: true, permissions: 'unknown' }, { busy: 'off' }).hint, '正在关掉…');
  // Accessibility by both of its names, so either system's list can be found.
  assert.equal(R.grantPlace(['accessibility']), '到系统设置 › 隐私与安全性，在「辅助功能」（或「设备控制与数据访问」）里打开 CuaDriver');
  const consent = R.computerConsent('快手');
  assert.deepEqual(plain(consent), { title: '让「快手」用这台电脑？', text: '它能看到并操作这台电脑上的应用，看到的画面会发给它用的模型。', handover: '' });
  assert.equal(consent.text.match(/[。？！]/g).length, 1, 'one sentence');
  assert.equal(R.COMPUTER.TITLE, '可以用这台电脑');
  // The server's own sentence; else what did not happen; a lost connection as the app says it.
  const half = '没能把电脑接上，也没能撤回干净：请到每只猫的资料里确认「可以用这台电脑」是关着的。';
  assert.equal(R.computerError(Object.assign(fail(502, half), { code: 'computer_half_registered' }), true), half);
  assert.equal(R.computerError(fail(503, '操作电脑用的驱动没有启动起来，请再试一次。'), true), '操作电脑用的驱动没有启动起来，请再试一次。');
  const still = '已经关掉了，但它正在进行的这一轮还没有停下来，停下之前它还能用这台电脑。请在对话里点停止，或者稍后再关一次。';
  assert.equal(R.computerError(Object.assign(fail(502, still), { code: 'computer_still_running' }), false), still);
  assert.equal(R.computerError(fail(400, 'Invalid input: expected boolean'), true), '没能打开，请再试一次。');
  assert.equal(R.computerError(fail(502), false), '没能关掉，请再试一次。');
  assert.equal(R.computerError(new Error('连不上 clowder-bot'), false), '连不上 clowder-bot');
  // It is the owner's own machine.
  const rules = read('client/public/profile-rules.js') + read('client/public/profile.js');
  assert.doesNotMatch(rules, /猫的电脑|Bot 的电脑|云电脑/);
});

test('这台电脑 in 资料: nothing until the server answers, nothing where there is no driver for this system (and it is off) or the read failed; installed it says nothing more off or on; asked again only when the profile was read again', async () => {
  const c = computerDrawer();
  const first = gate();
  c.srv.getGate = first.p;
  // Before the profile is read nothing is asked; then once.
  const page = c.page({ name: '快手' });
  assert.equal(c.gets(), 0);
  c.page();
  assert.equal(c.gets(), 1);
  assert.equal(computerRow(page).shown, false, 'no state drawn while the answer is on its way');
  first.open();
  c.srv.getGate = null;
  await settle();
  let r = computerRow(page);
  assert.equal(r.shown, true);
  assert.deepEqual([r.on, r.busy, r.locked, r.hint, r.said, r.failed], ['false', null, null, '', '', '']);
  assert.equal(seenText(r.row), '可以用这台电脑', 'the row says its name and nothing else');
  assert.equal(r.sw.getAttribute('role'), 'switch');
  assert.equal(c.doc.getElementById(r.sw.getAttribute('aria-labelledby')!)?.textContent, '可以用这台电脑');
  assert.equal(r.sw.getAttribute('aria-describedby'), null);
  // The drawer's routine repaints ask nothing; a profile read again asks again.
  c.page(); c.page();
  assert.equal(c.gets(), 1);
  c.srv.view.on = true;
  c.page({ ...PROFILE });
  await settle();
  assert.equal(c.gets(), 2);
  r = computerRow(page);
  assert.deepEqual([r.on, r.said, r.failed], ['true', '', '']);
  // A group has none.
  const g = c.show(c.P.groupPage(GROUP, c.group()));
  assert.equal(named(g, 'pf-computer').length, 0);
  assert.equal(c.gets(), 2);
  // No driver for this system, whatever the registry says; a read that fails; an answer that is not a view.
  for (const [what, setup] of [['unsupported', (x: Any) => { x.srv.view = { supported: false, installed: false, on: false, permissions: 'unknown' }; }],
    ['read failed', (x: Any) => { x.srv.getFails = fail(500, '服务出了点问题，请稍后再试。'); }],
    ['not a view', (x: Any) => { x.srv.view = { status: 'ok' }; }]] as Array<[string, (x: Any) => void]>) {
    const x = computerDrawer();
    setup(x);
    const p = x.page();
    await settle();
    assert.equal(x.gets(), 1, what);
    assert.equal(shown(one(p, 'pf-computer')), false, what);
    assert.equal(shown(one(p, 'pf-cnote')), false, what);
    assert.doesNotMatch(seenText(p), /电脑|驱动|CuaDriver/, what);
  }
});

test('这台电脑 without its driver: off, it cannot be switched on and says how to install it (the command copyable); on, the switch stays on with what is wrong, and turning it off still works', async () => {
  const c = computerDrawer({ installed: false, permissions: 'unknown' });
  const page = c.page();
  await settle();
  let r = computerRow(page);
  assert.deepEqual([r.shown, r.on, r.locked, r.busy], [true, 'false', 'true', null]);
  assert.ok(has(r.row, 'pf-locked'), 'the row is no target');
  assert.equal(r.said, '还没装上操作电脑用的驱动，在 clowder-bot 目录里运行：npm run computer:install复制');
  assert.equal(shown(r.stop), false);
  assert.equal(all(r.chip).find(n => n.tagName === 'CODE')?.textContent, 'npm run computer:install');
  assert.equal(r.sw.getAttribute('aria-describedby'), r.note.id, 'the switch is described by why');
  // Nothing turns it on: no dialog, no request.
  r.sw.click(); r.row.click();
  assert.equal(c.layer(), null);
  assert.deepEqual(c.puts(), []);
  // 复制 copies the command, and says whether it did.
  const copy = button(r.chip, '复制');
  assert.equal(copy.getAttribute('aria-label'), '复制 npm run computer:install');
  copy.click();
  await settle();
  assert.ok(c.log.includes('copied:npm run computer:install'));
  assert.equal(copy.textContent, '已复制');
  c.advance(1600);
  assert.equal(copy.textContent, '复制');
  c.s.copyFails = true;
  copy.click();
  await settle();
  assert.equal(copy.textContent, '没复制上');
  // A stale on (the driver was removed): on, with what is wrong; off works, without asking.
  const o = computerDrawer({ installed: false, on: true, permissions: 'unknown' });
  const p2 = o.page();
  await settle();
  r = computerRow(p2);
  assert.deepEqual([r.on, r.locked], ['true', null]);
  assert.equal(has(r.row, 'pf-locked'), false);
  assert.match(r.said, /^现在还用不了：找不到操作电脑用的驱动，在 clowder-bot 目录里运行：npm run computer:install/);
  r.sw.click();
  assert.equal(o.layer(), null, 'turning off asks nothing');
  await settle();
  assert.deepEqual(o.puts(), [false]);
  r = computerRow(p2);
  assert.deepEqual([r.on, r.locked], ['false', 'true']);
  assert.match(r.said, /^还没装上操作电脑用的驱动/);
  // On with a grant taken away: on, naming the grant and where it is; nothing is read again on its own.
  const g = computerDrawer({ on: true, permissions: 'needed', missing: ['screen_recording'] });
  const p3 = g.page();
  await settle();
  r = computerRow(p3);
  assert.deepEqual([r.on, r.locked, r.busy], ['true', null, null]);
  assert.equal(r.said, '现在还用不了：到系统设置 › 隐私与安全性，在「屏幕录制」里打开 CuaDriver。');
  assert.equal(shown(r.chip), false);
  g.advance(10_000);
  await settle();
  assert.equal(g.gets(), 1, 'no polling outside the wait');
});

test('这台电脑: turning on asks first, every time, in one sentence; nothing is sent until the owner agrees; the switch is on only once the server says so; off asks nothing', async () => {
  const c = computerDrawer();
  c.s.sel = TUANZI;
  const page = c.page();
  await settle();
  let r = computerRow(page);
  r.sw.focus();
  r.sw.click();
  let layer = c.layer()!;
  assert.ok(layer, 'a dialog');
  assert.equal(visibleText(one(layer, 'pf-card')), '让「快手」用这台电脑？它能看到并操作这台电脑上的应用，看到的画面会发给它用的模型。取消打开');
  assert.equal(c.doc.activeElement, button(layer, '取消'));
  assert.deepEqual(c.puts(), [], 'nothing sent while it asks');
  // 取消 (and Esc): nothing sent, focus back on the switch.
  button(layer, '取消').click();
  assert.equal(c.layer(), null);
  assert.equal(c.doc.activeElement, r.sw);
  r.row.click();
  one(c.layer()!, 'pf-card').key('Escape');
  assert.equal(c.layer(), null);
  assert.deepEqual(c.puts(), []);
  // 打开: the PUT goes; while it is on its way the switch is still off, busy and inert.
  const put = gate();
  c.srv.putGate = put.p;
  r.sw.click();
  layer = c.layer()!;
  button(layer, '打开').click();
  assert.equal(c.layer(), null, 'the row says what happens next');
  assert.deepEqual(c.puts(), [true]);
  r = computerRow(page);
  assert.deepEqual([r.on, r.busy, r.locked, r.hint], ['false', 'true', 'true', '正在打开…']);
  assert.equal(c.doc.activeElement, r.sw, 'focus stays on the switch');
  r.sw.click();
  assert.equal(c.layer(), null, 'nothing more while it is on its way');
  assert.deepEqual(c.puts(), [true]);
  put.open();
  c.srv.putGate = null;
  await settle();
  r = computerRow(page);
  assert.deepEqual([r.on, r.busy, r.locked, r.hint, r.said, r.failed], ['true', null, null, '', '', '']);
  // Off: no dialog.
  r.sw.click();
  assert.equal(c.layer(), null);
  await settle();
  assert.deepEqual(c.puts(), [true, false]);
  assert.equal(computerRow(page).on, 'false');
  // On again: it asks again (nothing remembers that it was seen).
  r.sw.click();
  assert.ok(c.layer(), 'asked every time');
  button(c.layer()!, '打开').click();
  await settle();
  assert.deepEqual(c.puts(), [true, false, true]);
  assert.equal(computerRow(page).on, 'true');
  // What the server answers is what shows, also when it is not what was asked for:
  // off with nothing to wait for stays off, with no wait and nothing invented.
  const late = computerDrawer();
  const lp = late.page();
  await settle();
  late.srv.putAnswer = { ...READY, on: false };
  computerRow(lp).sw.click();
  button(late.layer()!, '打开').click();
  await settle();
  r = computerRow(lp);
  assert.deepEqual([r.on, r.busy, r.hint, r.said], ['false', null, '', '']);
  late.advance(10_000); await settle();
  assert.equal(late.gets(), 1, 'no wait began');
});

test('这台电脑 while a macOS grant is missing: nothing is switched, the row names the grants for CuaDriver and where, reads again every 2 s while 资料 shows, sends the same request once they are granted and goes on by itself; 不等了 stops it at once and tells the server, whose failure is not the owner\'s', async () => {
  const c = computerDrawer({ permissions: 'needed', missing: ['accessibility', 'screen_recording'] });
  c.s.sel = TUANZI;
  const page = c.page();
  await settle();
  let r = computerRow(page);
  assert.deepEqual([r.on, r.said], ['false', ''], 'off, and the grants are not its business until it is turned on');
  r.sw.click();
  button(c.layer()!, '打开').click();
  await settle();
  assert.deepEqual(c.puts(), [true]);
  r = computerRow(page);
  assert.deepEqual([r.on, r.busy, r.locked, r.hint], ['false', 'true', 'true', '等你在系统设置里打开…'], 'not on while it waits');
  assert.equal(shown(one(r.row, 'st-spin')), false, 'no spinner: the wait is the owner\'s, not a request');
  assert.equal(r.said, '到系统设置 › 隐私与安全性，在「辅助功能」（或「设备控制与数据访问」）和「屏幕录制」里打开 CuaDriver。不等了');
  assert.equal(shown(r.stop), true);
  assert.equal(shown(r.chip), false);
  const reads = c.gets();
  // Every 2 s a read; still missing: nothing sent.
  c.advance(1999); await settle();
  assert.equal(c.gets(), reads);
  c.advance(1); await settle();
  assert.equal(c.gets(), reads + 1);
  assert.deepEqual(c.puts(), [true]);
  // One granted, one to go: the line follows.
  c.srv.view.missing = ['screen_recording'];
  c.advance(2000); await settle();
  assert.equal(computerRow(page).said, '到系统设置 › 隐私与安全性，在「屏幕录制」里打开 CuaDriver。不等了');
  // Not showing (the drawer closed): no reads; shown again, it picks the wait up.
  c.s.open = false;
  c.advance(10_000); await settle();
  const closed = c.gets();
  c.advance(10_000); await settle();
  assert.equal(c.gets(), closed, 'no reads while 资料 is not on screen');
  c.s.open = true;
  c.page();
  c.advance(2000); await settle();
  assert.equal(c.gets(), closed + 1);
  // Both granted: the same PUT once more, and it is on.
  c.srv.view.permissions = 'granted';
  delete c.srv.view.missing;
  assert.equal(computerRow(page).on, 'false', 'not before the server says so');
  c.advance(2000); await settle();
  assert.deepEqual(c.puts(), [true, true]);
  r = computerRow(page);
  assert.deepEqual([r.on, r.busy, r.locked, r.hint, r.said], ['true', null, null, '', '']);
  const done = c.gets();
  c.advance(10_000); await settle();
  assert.equal(c.gets(), done, 'the wait is over: no more reads');

  // 不等了: the wait ends at once, the switch stays off and takes the focus, and the server is told
  // (PUT off, so it ends the driver it started for this) without the row turning busy.
  const s = computerDrawer({ permissions: 'needed', missing: ['screen_recording'] });
  const p2 = s.page();
  await settle();
  computerRow(p2).sw.click();
  button(s.layer()!, '打开').click();
  await settle();
  r = computerRow(p2);
  const told = gate();
  s.srv.putGate = told.p;
  r.stop.focus();
  r.stop.click();
  r = computerRow(p2);
  assert.deepEqual([r.on, r.busy, r.locked, r.hint, r.said], ['false', null, null, '', ''], 'off at once, not busy while the server is told');
  assert.equal(s.doc.activeElement, r.sw);
  assert.deepEqual(s.puts(), [true, false]);
  told.open();
  s.srv.putGate = null;
  await settle();
  r = computerRow(p2);
  assert.deepEqual([r.on, r.busy, r.said, r.failed], ['false', null, '', '']);
  const after = s.gets();
  s.srv.view.permissions = 'granted';
  s.advance(10_000); await settle();
  assert.equal(s.gets(), after, 'no more reads');
  assert.deepEqual(s.puts(), [true, false], 'and nothing more sent');
  // 不等了 pressed while the request sent for a grant is on its way: an answer that still waits starts no new wait.
  const t = computerDrawer({ permissions: 'needed', missing: ['screen_recording'] });
  const p3 = t.page();
  await settle();
  computerRow(p3).sw.click();
  button(t.layer()!, '打开').click();
  await settle();
  const put = gate();
  t.srv.putGate = put.p;
  t.srv.view.permissions = 'granted';
  t.advance(2000); await settle();
  assert.deepEqual(t.puts(), [true, true]);
  assert.equal(computerRow(p3).hint, '正在打开…');
  assert.ok(shown(one(computerRow(p3).row, 'st-spin')), 'with the spinner: a request is on its way');
  t.srv.view.permissions = 'needed';
  computerRow(p3).stop.click();
  put.open();
  await settle();
  r = computerRow(p3);
  assert.deepEqual([r.on, r.busy, r.said], ['false', null, '']);
  t.advance(10_000); await settle();
  assert.deepEqual(t.puts(), [true, true, false], 'the off that ends the driver, and no new wait');
  // 不等了 whose request fails: nothing is said (nothing the owner asked for failed); the row is read again and shows what is true.
  const f = computerDrawer({ permissions: 'needed', missing: ['screen_recording'] });
  const p4 = f.page();
  await settle();
  computerRow(p4).sw.click();
  button(f.layer()!, '打开').click();
  await settle();
  f.srv.putFails = fail(502, '没能关掉，请再试一次。');
  const before = f.gets();
  computerRow(p4).stop.click();
  await settle();
  r = computerRow(p4);
  assert.deepEqual([r.shown, r.on, r.busy, r.said, r.failed], [true, 'false', null, '', '']);
  assert.equal(f.gets(), before + 1, 'read again instead');
  assert.deepEqual(f.puts(), [true, false]);
});

test('这台电脑: switching off while the cat is replying ends that reply — the busy line says so, with the spinner, for the seconds it takes, nothing more is sent meanwhile; a turn not seen to end is said, and the row shows the switch off', async () => {
  const c = computerDrawer({ on: true });
  c.s.sel = TUANZI;
  const page = c.page();
  await settle();
  // Idle: the plain busy line, with the spinner; no question asked.
  let put = gate();
  c.srv.putGate = put.p;
  let r = computerRow(page);
  r.sw.click();
  assert.equal(c.layer(), null, 'off asks nothing');
  r = computerRow(page);
  assert.deepEqual([r.on, r.busy, r.locked, r.hint], ['true', 'true', 'true', '正在关掉…']);
  assert.ok(shown(one(r.row, 'st-spin')));
  put.open();
  c.srv.putGate = null;
  await settle();
  assert.equal(computerRow(page).on, 'false');
  // On again; switched off while it replies (the shell says so): the line says the reply will stop.
  c.srv.view.on = true;
  c.page({ ...PROFILE });
  await settle();
  c.s.replying = { '快手': true };
  put = gate();
  c.srv.putGate = put.p;
  computerRow(page).sw.click();
  r = computerRow(page);
  assert.deepEqual([r.on, r.busy, r.locked, r.hint], ['true', 'true', 'true', '正在关掉，它正在写的回复会停下…']);
  assert.ok(shown(one(r.row, 'st-spin')));
  // Seconds pass (the server waits for that turn to leave the queue): the line holds, nothing else is asked, the switch keeps what the server last said.
  const asked = c.calls.length;
  for (let i = 0; i < 6; i++) {
    c.advance(1000);
    await settle();
    r = computerRow(page);
    assert.deepEqual([r.on, r.busy, r.hint], ['true', 'true', '正在关掉，它正在写的回复会停下…'], 'second ' + (i + 1));
  }
  // The reply ending meanwhile, and the drawer's repaints, change nothing until the answer.
  c.s.replying = {};
  c.page();
  c.page({ ...PROFILE });
  assert.equal(computerRow(page).hint, '正在关掉，它正在写的回复会停下…');
  assert.equal(c.calls.length, asked, 'no request while it waits');
  put.open();
  c.srv.putGate = null;
  await settle();
  r = computerRow(page);
  assert.deepEqual([r.on, r.busy, r.hint, r.failed], ['false', null, '', '']);
  assert.equal(shown(one(r.row, 'st-spin')), false);
  // The turn was not seen to end: the server's sentence (it says the switch is off), and a fresh read shows it off.
  c.srv.view.on = true;
  c.page({ ...PROFILE });
  await settle();
  c.s.replying = { '快手': true };
  const still = '已经关掉了，但它正在进行的这一轮还没有停下来，停下之前它还能用这台电脑。请在对话里点停止，或者稍后再关一次。';
  c.srv.putFails = Object.assign(fail(502, still), { code: 'computer_still_running' });
  c.srv.view.on = false; // the block was written before the turn was given up on
  const reads = c.gets();
  computerRow(page).sw.click();
  await settle();
  r = computerRow(page);
  assert.equal(c.gets(), reads + 1, 'read again');
  assert.deepEqual([r.on, r.busy, r.hint, r.failed], ['false', null, '', still]);
  // The shell's hooks: the status poll's running turns, or the reply the open chat draws for this cat; the sidebar's spinner.
  const app = read('client/public/app.js');
  assert.match(app, /replying: \(name\) => \{\n\s+const st = stStatus\.map\[name\];\n\s+if \(st && Array\.isArray\(st\.active\) && st\.active\.length > 0\) return true;\n\s+const id = botCatId\(name\), now = live\.presence\(\);\n\s+return !!id && !!now && Array\.isArray\(now\.replies\) && now\.replies\.some\(\(r\) => r\.catId === id\);/);
  assert.match(app, /spin: \(\) => spinIcon\(11\),/);
  assert.match(read('client/public/profile.css'), /\.pf-computer \.pf-row-hint:not\(\[hidden\]\) \{ display: flex;/);
});

test('这台电脑 on where this system has no driver (the data came from a Mac): the row is there, on, saying it cannot work here, with no install command; switching it off works and asks nothing, and then the row goes with focus on 置顶', async () => {
  const c = computerDrawer({ supported: false, installed: false, on: true, permissions: 'unknown' });
  const page = c.page();
  await settle();
  let r = computerRow(page);
  assert.deepEqual([r.shown, r.on, r.locked, r.busy], [true, 'true', null, null]);
  assert.equal(r.said, '现在还用不了：这个系统还不能让猫猫操作电脑。');
  assert.equal(shown(r.chip), false, 'no driver to install here');
  assert.equal(r.sw.getAttribute('aria-describedby'), r.note.id);
  r.sw.focus();
  r.sw.click();
  assert.equal(c.layer(), null, 'off asks nothing');
  assert.equal(computerRow(page).hint, '正在关掉…');
  await settle();
  assert.deepEqual(c.puts(), [false]);
  r = computerRow(page);
  assert.equal(r.shown, false, 'off, and no driver for this system: nothing about the computer');
  assert.equal(shown(r.note), false);
  assert.equal(c.doc.activeElement, one(one(page, 'pf-pin'), 'pf-switch'), 'focus to the row beside it, not to the page');
});

test('这台电脑: a change that fails shows the server\'s sentence in full, and the row shows what a fresh read says is true', async () => {
  const half = '没能把电脑接上，也没能撤回干净：请到每只猫的资料里确认「可以用这台电脑」是关着的。';
  const c = computerDrawer();
  const page = c.page();
  await settle();
  c.srv.putFails = Object.assign(fail(502, half), { code: 'computer_half_registered' });
  computerRow(page).sw.click();
  button(c.layer()!, '打开').click();
  await settle();
  let r = computerRow(page);
  assert.equal(c.gets(), 2, 'read again after the failure');
  assert.deepEqual([r.on, r.busy, r.locked], ['false', null, null]);
  assert.equal(r.failed, half);
  assert.equal(r.error.getAttribute('role'), 'alert');
  assert.equal(r.sw.getAttribute('aria-describedby'), r.error.id);
  // The read says it is on after all: that is what shows, with the sentence.
  c.srv.putFails = fail(503, '操作电脑用的驱动没有启动起来，请再试一次。');
  r.sw.click();
  button(c.layer()!, '打开').click();
  c.srv.view.on = true;
  await settle();
  r = computerRow(page);
  assert.deepEqual([r.on, r.failed], ['true', '操作电脑用的驱动没有启动起来，请再试一次。']);
  // The next change clears it; turning off can fail too.
  c.srv.putFails = fail(502, '没能关掉，请再试一次。');
  r.sw.click();
  assert.equal(computerRow(page).failed, '', 'cleared by the new request');
  await settle();
  r = computerRow(page);
  assert.deepEqual([r.on, r.failed], ['true', '没能关掉，请再试一次。']);
  // The driver went away since the page read it: the note says so with the command, not the sentence a second time.
  const a = computerDrawer();
  const p2 = a.page();
  await settle();
  a.srv.view = { supported: true, installed: false, on: false, permissions: 'unknown' };
  computerRow(p2).sw.click();
  button(a.layer()!, '打开').click();
  await settle();
  r = computerRow(p2);
  assert.deepEqual([r.on, r.locked, r.failed], ['false', 'true', '']);
  assert.match(r.said, /^还没装上操作电脑用的驱动/);
  // The read after a failure fails too: the last answer stays, with the failure.
  const n = computerDrawer();
  const p3 = n.page();
  await settle();
  n.srv.putFails = new Error('连不上 clowder-bot');
  n.srv.getFails = new Error('连不上 clowder-bot');
  computerRow(p3).sw.click();
  button(n.layer()!, '打开').click();
  await settle();
  r = computerRow(p3);
  assert.deepEqual([r.shown, r.on, r.failed], [true, 'false', '连不上 clowder-bot']);
  // The request carries the server's own words for a 5xx (app.js keeps them only when asked); a turn on
  // carries the cats the owner confirmed (item 58), a turn off nothing more.
  const profileJs = read('client/public/profile.js');
  assert.match(profileJs, /const body = enabled \? \{ enabled: true, confirmOff: Array\.isArray\(told\) \? told : \[\] \} : \{ enabled: false \};\n\s+try \{ view = R\.computerView\(await H\.api\(computerPath\(name\), \{ method: "PUT", body, serverError: true \}\)\); \}/);
  assert.match(profileJs, /H\.api\(computerPath\(name\), \{ method: "PUT", body: \{ enabled: false \}, serverError: true \}\)/, '不等了 asks only for off');
});

test('这台电脑 belongs to its cat, not to the page: a change on its way or a wait goes on while another cat is shown, the page shown for the cat then draws it, and an earlier read never overwrites a later answer', async () => {
  const OTHER = { type: 'bot', id: '墨点' };
  const c = computerDrawer();
  let page = c.page();
  await settle();
  const put = gate();
  c.srv.putGate = put.p;
  computerRow(page).sw.click();
  button(c.layer()!, '打开').click();
  // Another cat, then back: a new page for 快手, still opening, sends nothing more.
  const other = c.show(c.P.catPage(OTHER, { name: '墨点', persona: 'x' }));
  await settle();
  assert.equal(computerRow(other).hint, '', 'the other cat is not the one opening');
  assert.equal(c.gets('墨点'), 1);
  page = c.page({ ...PROFILE });
  let r = computerRow(page);
  assert.deepEqual([r.shown, r.on, r.busy, r.hint], [true, 'false', 'true', '正在打开…']);
  assert.equal(c.gets(), 1, 'no read while the change is on its way');
  put.open();
  c.srv.putGate = null;
  await settle();
  assert.equal(computerRow(page).on, 'true');
  // A read asked before a change answered is not drawn over the change's answer.
  const slow = gate();
  c.srv.getGate = slow.p;
  c.page({ ...PROFILE });
  const reading = c.gets();
  c.srv.getGate = null;
  computerRow(page).sw.click();
  await settle();
  assert.equal(computerRow(page).on, 'false');
  c.srv.view.on = true; // what the slow read will say (it was asked before the change)
  slow.open();
  await settle();
  assert.equal(c.gets(), reading);
  assert.equal(computerRow(page).on, 'false', 'the change\'s answer stays');
  // A new page for an idle cat starts without the old answer and asks again.
  c.show(c.P.catPage(OTHER, { name: '墨点', persona: 'x' }));
  const getGate = gate();
  c.srv.getGate = getGate.p;
  page = c.page({ ...PROFILE });
  assert.equal(computerRow(page).shown, false, 'nothing drawn from before');
  getGate.open();
  await settle();
  assert.equal(computerRow(page).shown, true);
});

// ---------------------------------------------------------------- one cat at a time (item 55)
// Several cats on one fake server kept as server/native/computer.ts keeps them:
// GET names the other cats that have it on (`others`), and those already off
// whose turn is still going (`running`; `lingering`), each absent when none,
// and answers what was true when it was asked, then waits for its gate; PUT on
// refuses, changing nothing, one whose `confirmOff` does not cover every cat it
// would touch now (409 computer_confirm_changed with the view as it is, item
// 58), else switches every other cat off first and sees their turns end, then
// this one on. putGate holds a PUT before the server gets to it; putHold (taken
// when the PUT is sent) holds its answer after the change is made, so a later
// request can overtake it; getHold does the same for a GET. grants 'needed': a
// turn on switches nothing (and is not checked: nothing would be touched).
// Who is not covered is worked out here as the server does (unconfirmedCats),
// not with the page's own rule.
function unconfirmed(confirmed: unknown, current: string[]) {
  const said = (Array.isArray(confirmed) ? confirmed : []).map((n: string) => n.trim()), out: string[] = [];
  for (const raw of current) {
    const n = raw.trim(), at = said.indexOf(n);
    if (at < 0) out.push(n);
    else if (!n) said.splice(at, 1);
  }
  return out;
}
const CONFIRM_AGAIN = (others: string[], lingering: string[]) => {
  const who = (list: string[]) => { const names = [...new Set(list.filter(Boolean))].map(n => '「' + n + '」'), unnamed = list.filter(n => !n).length, rest = unnamed > 1 ? '另外几只猫' : unnamed ? '另一只猫' : ''; return names.join('') + (names.length && rest ? '和' : '') + rest; };
  if (others.length && lingering.length) return '现在' + who(others) + '正用着这台电脑，' + who(lingering) + '的已经关掉且还没确认停下，请再确认一次。';
  return others.length ? '现在' + who(others) + '正用着这台电脑，请再确认一次。' : who(lingering) + '的已经关掉，但还没确认已经停下；打开后会先停下，请再确认一次。';
};
function computerHouse(on: Record<string, boolean>) {
  const srv: Any = { on: { ...on }, running: {}, grants: 'granted', getGate: null, getHold: null, putGate: null, putHold: null, getFails: null, putFails: null };
  const view = (name: string) => {
    const others = Object.keys(srv.on).filter(n => n !== name && srv.on[n]);
    const lingering = Object.keys(srv.running).filter(n => n !== name && !srv.on[n] && srv.running[n]);
    const grants = srv.grants === 'needed' ? { permissions: 'needed', missing: ['screen_recording'] } : {};
    return { ...READY, ...grants, on: !!srv.on[name], ...(others.length ? { others } : {}), ...(lingering.length ? { lingering } : {}) };
  };
  const path = (name: string) => '/xbot-api/bots/' + encodeURIComponent(name) + '/computer';
  const d = drawer({
    route: async (p, method, body) => {
      const m = /^\/xbot-api\/bots\/([^/]+)\/computer$/.exec(p);
      if (!m) return undefined;
      const name = decodeURIComponent(m[1]!);
      if (method === 'GET') {
        const v = view(name), held = srv.getHold;
        if (srv.getGate) await srv.getGate;
        if (held) await held;
        if (srv.getFails) throw srv.getFails;
        return v;
      }
      const hold = srv.putHold;
      if (srv.putGate) await srv.putGate;
      if (srv.putFails) { const e = srv.putFails; srv.putFails = null; throw e; }
      if (body.enabled && srv.grants === 'needed') { const v = view(name); if (hold) await hold; return v; }
      if (body.enabled) {
        const now: Any = view(name), others: string[] = now.others ?? [], lingering: string[] = now.lingering ?? [];
        if (unconfirmed(body.confirmOff, [...others, ...lingering]).length) {
          srv.refused = (srv.refused ?? 0) + 1;
          const e = Object.assign(fail(409, CONFIRM_AGAIN(others, lingering)), { code: 'computer_confirm_changed', details: plain(now) });
          if (hold) await hold;
          throw e;
        }
        for (const n of Object.keys(srv.on)) srv.on[n] = false;
        srv.running = {};
      }
      srv.on[name] = !!body.enabled;
      const v = view(name);
      if (hold) await hold;
      return v;
    },
  });
  const asked = (name: string, method: string) => d.calls.filter((c: Call) => c.path === path(name) && c.method === method);
  return {
    ...d, srv,
    // A cat's 资料 as the shell draws it once its profile is read (a new profile object each time).
    cat: (name: string) => d.show(d.P.catPage({ type: 'bot', id: name }, { name, persona: 'x' })),
    gets: (name: string) => asked(name, 'GET').length, puts: (name: string) => asked(name, 'PUT').map((c: Call) => c.body.enabled),
    bodies: (name: string) => asked(name, 'PUT').map((c: Call) => c.body),
  };
}
const leads = (layer: El) => named(layer, 'pf-lead').map(n => n.textContent);
const CONSENT_TEXT = '它能看到并操作这台电脑上的应用，看到的画面会发给它用的模型。';
// A cat already off not yet seen to stop (`lingering`, item 58): never said to be on, nor to be writing a reply for certain.
const STOPS = (name: string) => '同一时间只有一只猫能用这台电脑：「' + name + '」的已经关掉，但还没确认它停下；打开后它要是还在回复，那条回复会停下。';

test('这台电脑, one cat at a time, rules: `others` only as a non-empty list of names; who gives it up in one sentence (one cat, several, unnamed, none); the two refusals in the server\'s words, a cat\'s name never hiding them', () => {
  const R = load(RULES).window.ClowderProfileRules;
  const others = (value: unknown) => plain(R.computerView({ ...READY, others: value })).others;
  assert.deepEqual(others(['墨点']), ['墨点']);
  assert.deepEqual(others(['墨点', '']), ['墨点', ''], 'a cat the server could not name stays, as unnamed');
  assert.deepEqual(others([' 墨点 ']), ['墨点']);
  for (const bad of [undefined, null, [], '墨点', { 0: '墨点' }, [1], ['墨点', 2], [null]]) assert.deepEqual(others(bad), [], JSON.stringify(bad));
  assert.equal(R.computerView({ on: false, others: ['墨点'] }), null, 'a malformed answer is still no view');
  assert.equal(R.computerView({ ...READY, on: 'false', others: ['墨点'] }), null);
  // The words: what the dialog adds, only with others.
  const said = (list: unknown) => R.computerConsent('快手', list).handover;
  const lead = '同一时间只有一只猫能用这台电脑：打开后，';
  assert.equal(said(['墨点']), lead + '「墨点」的会关掉；它要是正在回复，那条回复会停下。');
  assert.equal(said(['墨点', '年糕']), lead + '「墨点」「年糕」的会关掉；它们要是正在回复，那些回复会停下。');
  assert.equal(said(['']), lead + '另一只猫的会关掉；它要是正在回复，那条回复会停下。');
  assert.equal(said(['', '']), lead + '另外几只猫的会关掉；它们要是正在回复，那些回复会停下。');
  assert.equal(said(['墨点', '']), lead + '「墨点」和另一只猫的会关掉；它们要是正在回复，那些回复会停下。');
  assert.equal(said(['墨点', '墨点']), lead + '「墨点」的会关掉；它要是正在回复，那条回复会停下。', 'a name once');
  for (const none of [undefined, null, []]) assert.equal(said(none), '', JSON.stringify(none));
  assert.deepEqual(plain(R.computerConsent('快手')), { title: '让「快手」用这台电脑？', text: CONSENT_TEXT, handover: '' }, 'without others: as before');
  assert.equal(R.computerConsent('快手', ['墨点']).text, CONSENT_TEXT, 'the first sentence is unchanged');
  for (const list of [['墨点'], ['墨点', '年糕'], ['']]) assert.equal(said(list).match(/[。？！]/g).length, 1, 'one sentence');
  // The two refusals, as the server says them (with the cat's name, or 另一只猫).
  const refusals = [
    ['computer_other_on', '没能先把「墨点」的关掉，所以这只猫的没有打开。请再试一次。'],
    ['computer_other_on', '没能先把另一只猫的关掉，所以这只猫的没有打开。请再试一次。'],
    ['computer_other_running', '「墨点」的已经关掉，但它正在进行的这一轮还没有停下来，停下之前它还能用这台电脑，所以这只猫的先没有打开。请在「墨点」的对话里点停止，然后再开一次。'],
    ['computer_other_running', '另一只猫的已经关掉，但它正在进行的这一轮还没有停下来，停下之前它还能用这台电脑，所以这只猫的先没有打开。请在另一只猫的对话里点停止，然后再开一次。'],
    // A name is the owner's own word, whatever it holds.
    ['computer_other_running', '「Bot 一号」的已经关掉，但它正在进行的这一轮还没有停下来，停下之前它还能用这台电脑，所以这只猫的先没有打开。请在「Bot 一号」的对话里点停止，然后再开一次。'],
    ['computer_other_on', '没能先把「会话猫」的关掉，所以这只猫的没有打开。请再试一次。'],
    // Since the server's 55cf3fd4: cats said as the dialog says them, and computer_other_on names those that did come off.
    ['computer_other_on', '没能先把「年糕」的关掉，所以这只猫的没有打开。「墨点」的已经关掉了。请再试一次。'],
    ['computer_other_on', '没能先把「年糕」和另一只猫的关掉，所以这只猫的没有打开。「墨点」「宪宪 2」的已经关掉了。请再试一次。'],
    ['computer_other_running', '「墨点」「年糕」的已经关掉，但它正在进行的这一轮还没有停下来，停下之前它还能用这台电脑，所以这只猫的先没有打开。请在「墨点」「年糕」的对话里点停止，然后再开一次。'],
    ['computer_other_running', '另外几只猫的已经关掉，但它正在进行的这一轮还没有停下来，停下之前它还能用这台电脑，所以这只猫的先没有打开。请在另外几只猫的对话里点停止，然后再开一次。'],
  ];
  for (const [code, text] of refusals) assert.equal(R.computerError(Object.assign(fail(502, text), { code }), true), text, text);
  // Outside a name an engine word still hides the sentence.
  assert.equal(R.computerError(fail(502, '没能打开「墨点」的 session'), true), '没能打开，请再试一次。');
  assert.equal(R.computerError(fail(502, '「没能打开」'), true), '没能打开，请再试一次。', 'nothing everyday outside the quotes');
});

test('这台电脑, one cat at a time: with another cat on, turning on says whose goes off before anything is sent; once on, the other cat\'s 资料 shows it off — also when it was opened, or its read was on its way, while the switch was', async () => {
  const c = computerHouse({ 墨点: true });
  let page = c.cat('快手');
  await settle();
  let r = computerRow(page);
  assert.deepEqual([r.shown, r.on, r.said, r.failed], [true, 'false', '', '']);
  assert.equal(seenText(r.row), '可以用这台电脑', 'the row says nothing about the other cat');
  r.sw.click();
  let layer = c.layer()!;
  assert.deepEqual(leads(layer), [CONSENT_TEXT, '同一时间只有一只猫能用这台电脑：打开后，「墨点」的会关掉；它要是正在回复，那条回复会停下。']);
  assert.equal(visibleText(one(layer, 'pf-card')), '让「快手」用这台电脑？' + leads(layer).join('') + '取消打开');
  assert.equal(c.doc.activeElement, button(layer, '取消'));
  assert.ok(named(layer, 'pf-lead').every(n => has(n, 'pf-cwhy')), 'both paragraphs wrap as the row\'s note does');
  assert.match(read('client/public/profile.css'), /\n\.pf-cnote \+ p\.pf-line, \.pf-lead\.pf-cwhy \{ text-wrap: pretty; \}/, 'and so does the failure line');
  assert.deepEqual(c.puts('快手'), [], 'nothing sent while it asks');
  // 打开: on its way, the owner goes to 墨点's 资料, which reads it on (the server has not got that far).
  const put = gate();
  c.srv.putGate = put.p;
  button(layer, '打开').click();
  assert.deepEqual(c.puts('快手'), [true]);
  const other = c.cat('墨点');
  await settle();
  assert.deepEqual([computerRow(other).on, computerRow(other).busy], ['true', null]);
  // It went through: 墨点 is off, and its 资料, on screen, reads it again and says so.
  put.open();
  c.srv.putGate = null;
  await settle();
  assert.equal(c.gets('墨点'), 2, 'read again');
  r = computerRow(other);
  assert.deepEqual([r.on, r.busy, r.failed], ['false', null, '']);
  assert.deepEqual(c.srv.on, { 墨点: false, 快手: true });
  // 墨点's own turn on now names 快手.
  r.sw.click();
  assert.equal(leads(c.layer()!)[1], '同一时间只有一只猫能用这台电脑：打开后，「快手」的会关掉；它要是正在回复，那条回复会停下。');
  // Switched on from 墨点 while 快手's 资料 is opened and its read is on its way: that read answers what
  // was before (on), and is not drawn; it is asked once more, and 快手 shows off.
  const put2 = gate(), slow = gate();
  c.srv.putGate = put2.p;
  button(c.layer()!, '打开').click();
  c.srv.getGate = slow.p;
  page = c.cat('快手');
  await settle();
  assert.equal(computerRow(page).shown, false, 'nothing drawn from before while it reads');
  const reads = c.gets('快手');
  put2.open();
  c.srv.putGate = null;
  await settle();
  c.srv.getGate = null;
  slow.open();
  await settle();
  assert.equal(c.gets('快手'), reads + 1, 'asked once more');
  r = computerRow(page);
  assert.deepEqual([r.shown, r.on, r.busy], [true, 'false', null]);
  assert.deepEqual(c.srv.on, { 墨点: true, 快手: false });
  // Back to 墨点: on, as the server says; nothing remembered draws it off or on before the read.
  const back = gate();
  c.srv.getGate = back.p;
  const p3 = c.cat('墨点');
  assert.equal(computerRow(p3).shown, false);
  back.open();
  c.srv.getGate = null;
  await settle();
  assert.equal(computerRow(p3).on, 'true');
  // Switched off, no cat has it: the dialog is as it always was.
  computerRow(p3).sw.click();
  await settle();
  assert.equal(computerRow(p3).on, 'false');
  computerRow(p3).sw.click();
  layer = c.layer()!;
  assert.deepEqual(leads(layer), [CONSENT_TEXT]);
  assert.equal(visibleText(one(layer, 'pf-card')), '让「墨点」用这台电脑？' + CONSENT_TEXT + '取消打开');
  button(layer, '取消').click();
  // Several others, one the server could not name: the dialog says them as the rules do.
  for (const [list, words] of [
    [['墨点', '年糕'], '同一时间只有一只猫能用这台电脑：打开后，「墨点」「年糕」的会关掉；它们要是正在回复，那些回复会停下。'],
    [[''], '同一时间只有一只猫能用这台电脑：打开后，另一只猫的会关掉；它要是正在回复，那条回复会停下。'],
  ] as Array<[string[], string]>) {
    const x = computerDrawer({ others: list });
    const p = x.page();
    await settle();
    computerRow(p).sw.click();
    assert.deepEqual(leads(x.layer()!), [CONSENT_TEXT, words], JSON.stringify(list));
  }
});

test('这台电脑, one cat at a time: turning on while another cat has it can take seconds (its reply is ended first) — 正在打开… with the spinner all along, the switch cannot be turned twice, nothing more is asked; then on', async () => {
  const c = computerHouse({ 墨点: true });
  c.s.replying = { 墨点: true };
  const page = c.cat('快手');
  await settle();
  const put = gate();
  c.srv.putGate = put.p;
  computerRow(page).sw.click();
  button(c.layer()!, '打开').click();
  const asked = c.calls.length;
  for (let i = 0; i < 7; i++) {
    c.advance(1000);
    await settle();
    const r = computerRow(page);
    assert.deepEqual([r.on, r.busy, r.locked, r.hint], ['false', 'true', 'true', '正在打开…'], 'second ' + (i + 1));
    assert.ok(shown(one(r.row, 'st-spin')));
    r.sw.click(); r.row.click();
    assert.equal(c.layer(), null, 'no second dialog');
  }
  // The profile read again meanwhile asks nothing either.
  c.cat('快手');
  await settle();
  assert.equal(c.calls.length, asked, 'nothing more sent while it waits');
  put.open();
  c.srv.putGate = null;
  await settle();
  const r = computerRow(page);
  assert.deepEqual([r.on, r.busy, r.locked, r.hint, r.failed], ['true', null, null, '', '']);
  assert.equal(shown(one(r.row, 'st-spin')), false);
});

test('这台电脑, one cat at a time: the two refusals of turning on are said in the server\'s words; after either the switch is off and usable; after computer_other_running the next turn on still names the other cat for as long as the server does (its turn goes on, and turning on ends it), also when the read fails (item 56)', async () => {
  const c = computerHouse({ 墨点: true });
  const page = c.cat('快手');
  await settle();
  // computer_other_on: nothing changed; 墨点 still has it.
  const other = '没能先把「墨点」的关掉，所以这只猫的没有打开。请再试一次。';
  c.srv.putFails = Object.assign(fail(502, other), { code: 'computer_other_on' });
  computerRow(page).sw.click();
  button(c.layer()!, '打开').click();
  await settle();
  let r = computerRow(page);
  assert.equal(c.gets('快手'), 2, 'read again');
  assert.deepEqual([r.on, r.busy, r.locked, r.hint, r.failed], ['false', null, null, '', other]);
  assert.equal(r.error.getAttribute('role'), 'alert');
  assert.equal(r.sw.getAttribute('aria-describedby'), r.error.id);
  r.sw.click();
  assert.equal(leads(c.layer()!)[1], '同一时间只有一只猫能用这台电脑：打开后，「墨点」的会关掉；它要是正在回复，那条回复会停下。', 'still 墨点\'s');
  // computer_other_running: 墨点 is off now, its turn not yet stopped; nobody has it, but switching on ends that turn.
  const running = '「墨点」的已经关掉，但它正在进行的这一轮还没有停下来，停下之前它还能用这台电脑，所以这只猫的先没有打开。请在「墨点」的对话里点停止，然后再开一次。';
  const handover = '同一时间只有一只猫能用这台电脑：打开后，「墨点」的会关掉；它要是正在回复，那条回复会停下。';
  // Since item 58 a cat already off is not said to be switched off again: it is not yet seen to stop, and a reply still going is what stops.
  const stops = STOPS('墨点');
  c.srv.putFails = Object.assign(fail(502, running), { code: 'computer_other_running' });
  c.srv.on.墨点 = false; // the block was written before its turn was given up on
  c.srv.running.墨点 = true;
  button(c.layer()!, '打开').click();
  assert.equal(computerRow(page).failed, '', 'cleared by the new request');
  await settle();
  r = computerRow(page);
  assert.equal(c.gets('快手'), 3, 'read again');
  assert.deepEqual([r.on, r.busy, r.locked, r.hint, r.failed], ['false', null, null, '', running]);
  r.sw.click();
  assert.deepEqual(leads(c.layer()!), [CONSENT_TEXT, stops], 'the server still names 墨点: its turn goes on');
  // Turning on again goes through (its turn is ended this time), and the sentence goes with the new request.
  button(c.layer()!, '打开').click();
  await settle();
  r = computerRow(page);
  assert.deepEqual([r.on, r.failed], ['true', '']);
  assert.deepEqual([c.srv.on, c.srv.running], [{ 墨点: false, 快手: true }, {}]);
  // Once its turn has stopped by itself, the server names nobody, and so does the next dialog.
  const z = computerHouse({ 墨点: true });
  const pz = z.cat('快手');
  await settle();
  z.srv.putFails = Object.assign(fail(502, running), { code: 'computer_other_running' });
  z.srv.on.墨点 = false;
  z.srv.running.墨点 = true;
  computerRow(pz).sw.click();
  button(z.layer()!, '打开').click();
  await settle();
  computerRow(pz).sw.click();
  assert.deepEqual(leads(z.layer()!), [CONSENT_TEXT, stops]);
  button(z.layer()!, '取消').click();
  z.srv.running = {};
  z.cat('快手'); // its profile read again
  await settle();
  r = computerRow(pz);
  assert.deepEqual([r.on, r.failed], ['false', running], 'the sentence stays until the next change');
  r.sw.click();
  assert.deepEqual(leads(z.layer()!), [CONSENT_TEXT], 'its turn has stopped: nobody to name');
  // The read after computer_other_running fails too: the view kept still names 墨点 — exactly who would be stopped.
  const x = computerHouse({ 墨点: true });
  const p2 = x.cat('快手');
  await settle();
  x.srv.putFails = Object.assign(fail(502, running), { code: 'computer_other_running' });
  x.srv.on.墨点 = false;
  x.srv.running.墨点 = true;
  x.srv.getFails = new Error('连不上 clowder-bot');
  computerRow(p2).sw.click();
  button(x.layer()!, '打开').click();
  await settle();
  r = computerRow(p2);
  assert.equal(x.gets('快手'), 2, 'read again (and failed)');
  assert.deepEqual([r.shown, r.on, r.locked, r.failed], [true, 'false', null, running]);
  r.sw.click();
  assert.deepEqual(leads(x.layer()!), [CONSENT_TEXT, handover], 'the view kept is from when 墨点 was on');
  // A refusal also reads again the other cat's 资料 if it is the one drawn by then.
  const y = computerHouse({ 墨点: true });
  y.cat('快手');
  await settle();
  const put = gate();
  y.srv.putGate = put.p;
  y.srv.putFails = Object.assign(fail(502, running), { code: 'computer_other_running' });
  computerRow(y.panel.firstChild).sw.click();
  button(y.layer()!, '打开').click();
  const mo = y.cat('墨点');
  await settle();
  assert.equal(computerRow(mo).on, 'true');
  y.srv.on.墨点 = false;
  put.open();
  y.srv.putGate = null;
  await settle();
  assert.equal(y.gets('墨点'), 2);
  assert.equal(computerRow(mo).on, 'false');
});

test('这台电脑, one cat at a time: a turn not seen to end refuses the next turn on even though no cat has it (the server\'s 55cf3fd4) — after the plain dialog the refusal is said and the switch is off and usable, as after one naming a cat; the read after it names that cat while its turn goes on (the server\'s 2a705a82); the longer computer_other_on is shown whole', async () => {
  // 墨点 was switched off earlier and was not in a turn when this view was read (or the view is older than its turn): the view names nobody.
  const c = computerHouse({ 墨点: false });
  const page = c.cat('快手');
  await settle();
  let r = computerRow(page);
  r.sw.click();
  assert.deepEqual(leads(c.layer()!), [CONSENT_TEXT], 'the plain dialog: no cat to name');
  const running = '「墨点」的已经关掉，但它正在进行的这一轮还没有停下来，停下之前它还能用这台电脑，所以这只猫的先没有打开。请在「墨点」的对话里点停止，然后再开一次。';
  c.srv.putFails = Object.assign(fail(502, running), { code: 'computer_other_running' });
  c.srv.running.墨点 = true; // a turn the server could not see end
  button(c.layer()!, '打开').click();
  await settle();
  r = computerRow(page);
  assert.equal(c.gets('快手'), 2, 'read again');
  assert.deepEqual([r.on, r.busy, r.locked, r.hint, r.failed], ['false', null, null, '', running]);
  assert.equal(r.error.getAttribute('role'), 'alert');
  assert.equal(r.sw.getAttribute('aria-describedby'), r.error.id);
  // Still going: the read names 墨点 now (off, its reply going on), so the dialog does; refused again in the same words.
  const handover = STOPS('墨点');
  r.sw.click();
  assert.deepEqual(leads(c.layer()!), [CONSENT_TEXT, handover]);
  c.srv.putFails = Object.assign(fail(502, running), { code: 'computer_other_running' });
  button(c.layer()!, '打开').click();
  await settle();
  r = computerRow(page);
  assert.deepEqual([r.on, r.busy, r.locked, r.failed], ['false', null, null, running]);
  // This time its turn is seen to end: it goes through, and the sentence goes with the new request.
  r.sw.click();
  assert.deepEqual(leads(c.layer()!), [CONSENT_TEXT, handover], 'named as the last read said');
  button(c.layer()!, '打开').click();
  await settle();
  r = computerRow(page);
  assert.deepEqual([r.on, r.busy, r.failed], ['true', null, '']);
  // computer_other_on naming who did come off: three sentences, two cats, shown whole.
  const x = computerHouse({ 墨点: true, 年糕: true });
  const p2 = x.cat('快手');
  await settle();
  const other = '没能先把「年糕」的关掉，所以这只猫的没有打开。「墨点」的已经关掉了。请再试一次。';
  x.srv.putFails = Object.assign(fail(502, other), { code: 'computer_other_on' });
  x.srv.on.墨点 = false;
  computerRow(p2).sw.click();
  button(x.layer()!, '打开').click();
  await settle();
  r = computerRow(p2);
  assert.deepEqual([r.on, r.locked, r.failed], ['false', null, other]);
  r.sw.click();
  assert.equal(leads(x.layer()!)[1], '同一时间只有一只猫能用这台电脑：打开后，「年糕」的会关掉；它要是正在回复，那条回复会停下。', 'read again: only the cat still on is named');
});

// ---------------------------------------------------------------- what is no longer known (item 56)
const HANDS = (name: string) => '同一时间只有一只猫能用这台电脑：打开后，「' + name + '」的会关掉；它要是正在回复，那条回复会停下。';

test('这台电脑, item 56, rules: the refusals of the server\'s 024655d4 / 2a705a82 pass whole (not known whether the other came off, this cat not on, not known whether it is on, this cat already on); a failure line stands beside a switch that is on', () => {
  const R = load(RULES).window.ClowderProfileRules;
  const refusals = [
    ['computer_other_on', '没能确认「墨点」的已经关掉，所以这只猫的没有打开。请再试一次。'],
    ['computer_other_on', '没能确认「墨点」的已经关掉，这只猫的本来就开着。请再试一次。'],
    ['computer_other_on', '没能先把「墨点」的关掉，这只猫的本来就开着。请再试一次。'],
    ['computer_other_running', '「墨点」的已经关掉，但它正在进行的这一轮还没有停下来，停下之前它还能用这台电脑，这只猫的本来就开着。请在「墨点」的对话里点停止。'],
    ['computer_not_on', '「墨点」的已经关掉了，但这只猫的没能打开。请再试一次。'],
    ['computer_not_on', '「Bot 一号」的已经关掉了，但这只猫的没能打开。请再试一次。'],
    ['computer_on_unknown', '「墨点」的已经关掉了，但没能确认这只猫的有没有打开。请再试一次。'],
    ['computer_on_unknown', '没能确认这只猫的有没有打开。请再试一次。'],
  ];
  for (const [code, text] of refusals) assert.equal(R.computerError(Object.assign(fail(502, text), { code }), true), text, text);
  const already = refusals[3]![1]!;
  const row = plain(R.computerRow(R.computerView({ ...READY, on: true, others: ['墨点'] }), { said: { text: already, code: 'computer_other_running' } }));
  assert.deepEqual(row, { shown: true, on: true, busy: false, spin: false, can: true, hint: '', note: null, error: already });
});

test('这台电脑, item 56: once a turn on has ended, the other cat whose 资料 is drawn is not shown as it was heard before — the row is not there until a read answers, and a read that fails leaves it so until the profile is read again', async () => {
  const c = computerHouse({ 墨点: true });
  c.cat('快手');
  await settle();
  computerRow(c.panel.firstChild).sw.click();
  const put = gate();
  c.srv.putGate = put.p;
  button(c.layer()!, '打开').click();
  // On its way, the owner opens 墨点's 资料: it reads 墨点 on (the server has not got that far).
  const other = c.cat('墨点');
  await settle();
  let r = computerRow(other);
  assert.deepEqual([r.shown, r.on, r.busy], [true, 'true', null]);
  r.sw.focus();
  // It goes through; the read that follows is held, then fails.
  const held = gate();
  c.srv.getGate = held.p;
  c.srv.getFails = new Error('连不上 clowder-bot');
  put.open();
  c.srv.putGate = null;
  await settle();
  assert.deepEqual(c.srv.on, { 墨点: false, 快手: true });
  assert.equal(c.gets('墨点'), 2, 'read again');
  r = computerRow(other);
  assert.deepEqual(checking(r), CHECKING, 'not drawn as on while it is read: kept on screen, off, busy and inert, 正在确认… (item 69)');
  assert.equal(c.doc.activeElement, r.sw, 'focus stays on its switch');
  r.sw.click();
  r.row.click();
  assert.equal(c.layer(), null, 'it cannot be switched meanwhile: nothing asks');
  assert.deepEqual(c.puts('墨点'), [], 'nothing is sent');
  held.open();
  c.srv.getGate = null;
  await settle();
  assert.equal(computerRow(other).shown, false, 'the read failed: nothing is said about the computer, never the old on');
  assert.equal(c.doc.activeElement, named(other, 'pf-switch')[0], 'focus to 置顶\'s switch beside it, as when the row goes');
  assert.equal(c.gets('墨点'), 2, 'nothing asks by itself');
  // The profile read again asks again, and the row shows what is true.
  c.srv.getFails = null;
  c.cat('墨点');
  await settle();
  r = computerRow(other);
  assert.deepEqual([r.shown, r.on, r.busy, r.failed], [true, 'false', null, '']);
  r.sw.click();
  assert.equal(leads(c.layer()!)[1], HANDS('快手'));
});

test('这台电脑, item 56: a cat whose own turn on was on its way when another cat\'s ended does not believe its answer, which may be from before — it is read again first, and nothing is said about the computer until then', async () => {
  const c = computerHouse({});
  const page = c.cat('快手');
  await settle();
  computerRow(page).sw.click();
  assert.deepEqual(leads(c.layer()!), [CONSENT_TEXT]);
  // The server makes 快手's change at once; its answer (on) is slow.
  const slow = gate();
  c.srv.putHold = slow.p;
  button(c.layer()!, '打开').click();
  c.srv.putHold = null;
  await settle();
  assert.deepEqual(c.srv.on, { 快手: true });
  // Meanwhile 墨点 is switched on from its 资料, which takes the computer from 快手; that answer comes first.
  const other = c.cat('墨点');
  await settle();
  computerRow(other).sw.click();
  assert.equal(leads(c.layer()!)[1], HANDS('快手'));
  button(c.layer()!, '打开').click();
  await settle();
  assert.equal(computerRow(other).on, 'true');
  assert.deepEqual(c.srv.on, { 快手: false, 墨点: true });
  // Back to 快手 while its own answer is still on its way: busy, as ever.
  const p = c.cat('快手');
  let r = computerRow(p);
  assert.deepEqual([r.shown, r.on, r.busy, r.hint], [true, 'false', 'true', '正在打开…']);
  const reads = c.gets('快手');
  // Its answer (on, made before 墨点's) arrives: not drawn; read again (held, to see the row meanwhile).
  const held = gate();
  c.srv.getGate = held.p;
  slow.open();
  await settle();
  assert.equal(c.gets('快手'), reads + 1, 'read again first');
  assert.deepEqual(checking(computerRow(p)), CHECKING, 'not the old on while it is read: kept on screen, off, busy and inert, 正在确认… (item 69)');
  held.open();
  c.srv.getGate = null;
  await settle();
  r = computerRow(p);
  assert.deepEqual([r.shown, r.on, r.busy, r.hint, r.failed], [true, 'false', null, '', '']);
  r.sw.click();
  assert.equal(leads(c.layer()!)[1], HANDS('墨点'));
  button(c.layer()!, '取消').click();
  // 快手's answer is not drawn while its 资料 is elsewhere either: the page shown for it later reads first.
  const x = computerHouse({});
  x.cat('快手');
  await settle();
  computerRow(x.panel.firstChild).sw.click();
  const late = gate();
  x.srv.putHold = late.p;
  button(x.layer()!, '打开').click();
  x.srv.putHold = null;
  await settle();
  x.cat('墨点');
  await settle();
  computerRow(x.panel.firstChild).sw.click();
  button(x.layer()!, '打开').click();
  await settle();
  late.open();
  await settle();
  assert.equal(x.gets('快手'), 2, 'read again after its answer');
  r = computerRow(x.cat('快手'));
  assert.equal(r.shown, false, 'a new page asks before it says anything');
  await settle();
  assert.deepEqual([computerRow(x.panel.firstChild).on, computerRow(x.panel.firstChild).busy], ['false', null]);
});

test('这台电脑, item 56: not known whether this cat went on (computer_on_unknown) — the switch shows what the read after it says; once that says on the line goes, off or a failed read it stays. Already on (本来就开着): the sentence stands beside the switch on, which switches off as ever', async () => {
  const unknown = '「墨点」的已经关掉了，但没能确认这只猫的有没有打开。请再试一次。';
  const refuse = (h: Any, text: string, code: string) => { h.srv.putFails = Object.assign(fail(502, text), { code }); };
  // The write went through after all: the read says on, and the line that said it was not known goes.
  const c = computerHouse({ 墨点: true });
  const page = c.cat('快手');
  await settle();
  computerRow(page).sw.click();
  refuse(c, unknown, 'computer_on_unknown');
  c.srv.on = { 墨点: false, 快手: true };
  button(c.layer()!, '打开').click();
  await settle();
  let r = computerRow(page);
  assert.equal(c.gets('快手'), 2, 'read again');
  assert.deepEqual([r.on, r.busy, r.locked, r.failed], ['true', null, null, '']);
  assert.equal(r.sw.getAttribute('aria-describedby'), null);
  // Settled, not hidden: a later read that says off does not bring it back.
  c.srv.on.快手 = false;
  c.cat('快手');
  await settle();
  assert.deepEqual([computerRow(page).on, computerRow(page).failed], ['false', '']);
  // It did not go on: off, and the line stays.
  const y = computerHouse({ 墨点: true });
  const py = y.cat('快手');
  await settle();
  computerRow(py).sw.click();
  refuse(y, unknown, 'computer_on_unknown');
  y.srv.on = { 墨点: false };
  button(y.layer()!, '打开').click();
  await settle();
  r = computerRow(py);
  assert.deepEqual([r.on, r.locked, r.failed], ['false', null, unknown]);
  assert.equal(r.error.getAttribute('role'), 'alert');
  // The read fails: the last answer (off) stays, and so does the line.
  const n = computerHouse({ 墨点: true });
  const pn = n.cat('快手');
  await settle();
  computerRow(pn).sw.click();
  refuse(n, unknown, 'computer_on_unknown');
  n.srv.getFails = new Error('连不上 clowder-bot');
  button(n.layer()!, '打开').click();
  await settle();
  r = computerRow(pn);
  assert.deepEqual([r.shown, r.on, r.failed], [true, 'false', unknown]);
  // With no other cat involved, the same.
  const lone = '没能确认这只猫的有没有打开。请再试一次。';
  const d = computerDrawer();
  const pd = d.page();
  await settle();
  computerRow(pd).sw.click();
  d.srv.putFails = Object.assign(fail(502, lone), { code: 'computer_on_unknown' });
  d.srv.view.on = true;
  button(d.layer()!, '打开').click();
  await settle();
  assert.deepEqual([computerRow(pd).on, computerRow(pd).failed], ['true', '']);
  // Already on (switched on elsewhere since this page read it, beside 墨点: a state from before the rule).
  const already = '「墨点」的已经关掉，但它正在进行的这一轮还没有停下来，停下之前它还能用这台电脑，这只猫的本来就开着。请在「墨点」的对话里点停止。';
  const a = computerHouse({ 墨点: true });
  const pa = a.cat('快手');
  await settle();
  a.srv.on.快手 = true;
  computerRow(pa).sw.click();
  refuse(a, already, 'computer_other_running');
  a.srv.on.墨点 = false;
  a.srv.running.墨点 = true;
  button(a.layer()!, '打开').click();
  await settle();
  r = computerRow(pa);
  assert.deepEqual([r.shown, r.on, r.busy, r.locked, r.failed], [true, 'true', null, null, already]);
  assert.equal(r.error.getAttribute('role'), 'alert');
  assert.equal(r.sw.getAttribute('aria-describedby'), r.error.id);
  r.sw.click();
  assert.equal(a.layer(), null, 'on: off asks nothing');
  await settle();
  r = computerRow(pa);
  assert.deepEqual([r.on, r.failed], ['false', '']);
  assert.deepEqual(a.puts('快手'), [true, false]);
});

test('这台电脑, items 56–57: 删除猫猫 — deleted, nothing of its computer stays for a new cat of that name (no wait, no line), and the other cats\' views, which may name it, are no longer known; refused, nothing changed on the server and nothing is touched here (the server\'s 49f5c933); the shell shows the refusal whole', async () => {
  // 快手 has it; 墨点's 资料 is drawn, its view naming 快手.
  const c = computerHouse({ 快手: true });
  c.cat('快手');
  await settle();
  const other = c.cat('墨点');
  await settle();
  let r = computerRow(other);
  r.sw.click();
  assert.equal(leads(c.layer()!)[1], HANDS('快手'));
  button(c.layer()!, '取消').click();
  // Deleted (idle: the server deleted it as before; the engine has forgotten it).
  delete c.srv.on.快手;
  const held = gate();
  c.srv.getGate = held.p;
  c.P.afterDelete('快手');
  assert.deepEqual(checking(computerRow(other)), CHECKING, 'its view may name the deleted cat: not drawn; kept on screen, busy, while it is read (item 69)');
  assert.equal(c.gets('墨点'), 2, 'read again');
  held.open();
  c.srv.getGate = null;
  await settle();
  r = computerRow(other);
  assert.deepEqual([r.shown, r.on, r.failed], [true, 'false', '']);
  r.sw.click();
  assert.deepEqual(leads(c.layer()!), [CONSENT_TEXT], 'nobody left to switch off');
  button(c.layer()!, '取消').click();
  // A read that fails then leaves nothing said rather than the old names.
  c.srv.on.年糕 = true;
  c.cat('墨点');
  await settle();
  computerRow(other).sw.click();
  assert.equal(leads(c.layer()!)[1], HANDS('年糕'));
  button(c.layer()!, '取消').click();
  c.srv.getFails = new Error('连不上 clowder-bot');
  delete c.srv.on.年糕;
  c.P.afterDelete('年糕');
  await settle();
  assert.equal(computerRow(other).shown, false);
  // Deleted while its turn on waited for a macOS grant: the wait ends with it, and a new cat of that name is not switched on by it.
  const w = computerDrawer({ permissions: 'needed', missing: ['accessibility'] });
  const pw = w.page();
  await settle();
  computerRow(pw).sw.click();
  button(w.layer()!, '打开').click();
  await settle();
  assert.equal(computerRow(pw).hint, '等你在系统设置里打开…');
  w.P.afterDelete('快手');
  assert.equal(computerRow(pw).shown, false, 'nothing of it is drawn');
  w.srv.view.permissions = 'granted';
  delete w.srv.view.missing;
  const before = w.gets();
  w.advance(2000);
  await settle();
  assert.equal(w.gets(), before, 'the wait does not read again');
  const fresh = w.page({ ...PROFILE });
  await settle();
  r = computerRow(fresh);
  assert.deepEqual([r.shown, r.on, r.busy, r.hint, r.said, r.failed], [true, 'false', null, '', '', '']);
  w.advance(4000);
  await settle();
  assert.deepEqual(w.puts(), [true], 'nothing switched on for the new cat');
  // Deleted after a change that failed: a new cat of that name does not show that line.
  const f = computerDrawer();
  const pf = f.page();
  await settle();
  f.srv.putFails = fail(502, '没能打开，请再试一次。');
  computerRow(pf).sw.click();
  button(f.layer()!, '打开').click();
  await settle();
  assert.equal(computerRow(pf).failed, '没能打开，请再试一次。');
  f.P.afterDelete('快手');
  f.page({ ...PROFILE });
  await settle();
  r = computerRow(f.panel.firstChild);
  assert.deepEqual([r.shown, r.on, r.failed], [true, 'false', '']);
  // The shell: confirmDelete tells the page only once the deletion went through; a refusal touches nothing
  // here (the server changed nothing), and its sentence comes through whole (no engine word to hide it).
  const app = read('client/public/app.js');
  const del = app.slice(app.indexOf('function confirmDelete('), app.indexOf('function panelGroup('));
  assert.match(del, /await api\("\/xbot-api\/bots\/" \+ encodeURIComponent\(name\), \{ method: "DELETE" \}\);\n\s+chatList\.forget\(\{ type: "bot", id: name \}\);[^\n]*\n\s+profile\.afterDelete\(name\);/);
  assert.equal(del.match(/afterDelete/g)!.length, 1, 'not on a refusal');
  assert.match(del, /throw new Error\(msg \|\| "删除失败"\);/);
  const still = '它这一轮可能还在用这台电脑，所以没有删除。等它做完，或在它的对话里点停止，然后再删一次。';
  assert.doesNotMatch(still, /[A-Za-z]/, 'nothing the shell\'s own matches would take for an engine message');
});

test('这台电脑, item 57, rules: who a turn on would now take the computer from that the confirmed dialog did not name — a name said covers that cat; an unnamed one only as many times as the dialog counted one', () => {
  const R = load(RULES).window.ClowderProfileRules;
  const untold = (told: unknown, others: unknown) => plain(R.computerUntold(told, others));
  assert.deepEqual(untold([], []), []);
  assert.deepEqual(untold([], ['墨点']), ['墨点']);
  assert.deepEqual(untold(undefined, ['墨点']), ['墨点']);
  assert.deepEqual(untold(['墨点'], ['墨点']), []);
  assert.deepEqual(untold([' 墨点 '], ['墨点']), []);
  assert.deepEqual(untold(['墨点'], ['墨点', '年糕']), ['年糕']);
  assert.deepEqual(untold(['墨点', '年糕'], ['年糕']), [], 'fewer than were named: nobody new');
  assert.deepEqual(untold(['墨点'], []), []);
  assert.deepEqual(untold([''], ['']), []);
  assert.deepEqual(untold([''], ['', '']), [''], 'another unnamed one');
  assert.deepEqual(untold(['墨点'], ['']), ['']);
  assert.deepEqual(untold([''], ['墨点']), ['墨点']);
});

test('这台电脑, item 57: the grants wait never takes the computer from a cat the confirmed dialog did not name — another switched on meanwhile: when the grants are there nothing is sent, the wait ends with the switch off, and with its 资料 on screen the dialog asks again naming it; confirmed, it is sent; cancelled, nothing is', async () => {
  const c = computerHouse({});
  c.srv.grants = 'needed';
  const page = c.cat('快手');
  await settle();
  computerRow(page).sw.click();
  assert.deepEqual(leads(c.layer()!), [CONSENT_TEXT], 'nobody named');
  button(c.layer()!, '打开').click();
  await settle();
  let r = computerRow(page);
  assert.deepEqual([r.on, r.hint], ['false', '等你在系统设置里打开…']);
  // The owner grants, goes to 墨点 and switches it on there (nobody to name: 快手 is not on).
  c.srv.grants = 'granted';
  const other = c.cat('墨点');
  await settle();
  computerRow(other).sw.click();
  assert.deepEqual(leads(c.layer()!), [CONSENT_TEXT]);
  button(c.layer()!, '打开').click();
  await settle();
  assert.deepEqual(c.srv.on, { 墨点: true });
  // Back to 快手, still waiting: its read (held) finds the grants there, and 墨点 named.
  const held = gate();
  c.srv.getGate = held.p;
  const p = c.cat('快手');
  assert.equal(computerRow(p).shown, false, 'nothing drawn from before another cat was switched on');
  held.open();
  c.srv.getGate = null;
  await settle();
  assert.deepEqual(c.puts('快手'), [true], 'not sent by itself');
  r = computerRow(p);
  assert.deepEqual([r.shown, r.on, r.busy, r.locked, r.hint, r.said, r.failed], [true, 'false', null, null, '', '', '']);
  let layer = c.layer()!;
  assert.deepEqual(leads(layer), [CONSENT_TEXT, HANDS('墨点')]);
  assert.equal(c.doc.activeElement, button(layer, '取消'));
  // The wait has ended: nothing more is read or sent while the owner decides.
  const asked = c.calls.length;
  c.advance(6000);
  await settle();
  assert.equal(c.calls.length, asked);
  // Cancelled: nothing sent, the switch off and usable; asked again by the owner, the dialog names 墨点 still.
  button(layer, '取消').click();
  assert.equal(c.doc.activeElement, computerRow(p).sw, 'focus back to the switch');
  c.advance(4000);
  await settle();
  assert.deepEqual(c.puts('快手'), [true]);
  computerRow(p).sw.click();
  layer = c.layer()!;
  assert.deepEqual(leads(layer), [CONSENT_TEXT, HANDS('墨点')]);
  // Confirmed: sent; 墨点 is off now.
  button(layer, '打开').click();
  await settle();
  assert.deepEqual(c.puts('快手'), [true, true]);
  assert.deepEqual(c.srv.on, { 墨点: false, 快手: true });
  assert.equal(computerRow(p).on, 'true');
});

test('这台电脑, item 57: the wait\'s own read, answered after another cat was switched on, is not believed (it was made before) — asked once more, it names that cat, and nothing is sent; with the 资料 elsewhere the wait just ends', async () => {
  const c = computerHouse({});
  c.srv.grants = 'needed';
  const page = c.cat('快手');
  await settle();
  computerRow(page).sw.click();
  button(c.layer()!, '打开').click();
  await settle();
  assert.equal(computerRow(page).hint, '等你在系统设置里打开…');
  // The grants arrive; the wait reads (its answer, made now — nobody else on — is held).
  c.srv.grants = 'granted';
  const late = gate();
  c.srv.getHold = late.p;
  c.advance(2000);
  await settle();
  c.srv.getHold = null;
  const reads = c.gets('快手');
  // Meanwhile 墨点 is switched on from its 资料.
  const other = c.cat('墨点');
  await settle();
  computerRow(other).sw.click();
  button(c.layer()!, '打开').click();
  await settle();
  assert.deepEqual(c.srv.on, { 墨点: true });
  // The old answer (granted, nobody named) arrives: not believed; read once more, 墨点 named: nothing sent, the wait over.
  late.open();
  await settle();
  assert.equal(c.gets('快手'), reads + 1, 'asked once more');
  assert.deepEqual(c.puts('快手'), [true], 'never sent by itself');
  assert.deepEqual(c.srv.on, { 墨点: true }, '墨点 keeps it');
  assert.equal(c.layer(), null, '快手\'s 资料 is not on screen: nothing asks');
  c.advance(6000);
  await settle();
  assert.deepEqual(c.puts('快手'), [true]);
  // Back to 快手: off, not waiting; the switch asks with 墨点 named.
  const p = c.cat('快手');
  await settle();
  const r = computerRow(p);
  assert.deepEqual([r.on, r.busy, r.hint, r.said], ['false', null, '', '']);
  r.sw.click();
  assert.deepEqual(leads(c.layer()!), [CONSENT_TEXT, HANDS('墨点')]);
});

test('这台电脑, item 57: cats the confirmed dialog named need no second asking — the wait sends by itself as before; a cat it did not name, with another dialog of the app open or the drawer closed, ends the wait without asking over it', async () => {
  // Named: 墨点 was on when the owner confirmed; the grants arrive, the request goes by itself and takes it from 墨点.
  const c = computerHouse({ 墨点: true });
  c.srv.grants = 'needed';
  const page = c.cat('快手');
  await settle();
  computerRow(page).sw.click();
  assert.deepEqual(leads(c.layer()!), [CONSENT_TEXT, HANDS('墨点')]);
  button(c.layer()!, '打开').click();
  await settle();
  assert.equal(computerRow(page).hint, '等你在系统设置里打开…');
  c.srv.grants = 'granted';
  c.advance(2000);
  await settle();
  assert.deepEqual(c.puts('快手'), [true, true], 'sent again by itself');
  assert.equal(c.layer(), null, 'no second asking');
  assert.deepEqual(c.srv.on, { 墨点: false, 快手: true });
  assert.equal(computerRow(page).on, 'true');
  // Not named, while another dialog of the app is open: nothing sent, nothing asked over it; the switch off.
  const x = computerHouse({});
  x.srv.grants = 'needed';
  const px = x.cat('快手');
  await settle();
  computerRow(px).sw.click();
  button(x.layer()!, '打开').click();
  await settle();
  const form = x.doc.createElement('form');
  form.setAttribute('aria-modal', 'true');
  x.doc.body.append(form);
  x.srv.grants = 'granted';
  x.srv.on.墨点 = true; // switched on elsewhere (another tab)
  x.advance(2000);
  await settle();
  assert.deepEqual(x.puts('快手'), [true]);
  assert.equal(x.layer(), null);
  let r = computerRow(px);
  assert.deepEqual([r.on, r.busy, r.hint, r.said], ['false', null, '', '']);
  // Not named, the drawer closed (the profile read again behind it): nothing sent or asked.
  const y = computerHouse({});
  y.srv.grants = 'needed';
  const py = y.cat('快手');
  await settle();
  computerRow(py).sw.click();
  button(y.layer()!, '打开').click();
  await settle();
  y.srv.grants = 'granted';
  y.srv.on.墨点 = true;
  y.s.open = false;
  y.cat('快手');
  await settle();
  assert.deepEqual(y.puts('快手'), [true]);
  assert.equal(y.layer(), null);
  r = computerRow(py);
  assert.deepEqual([r.on, r.hint], ['false', '']);
  y.s.open = true;
  y.advance(4000);
  await settle();
  assert.deepEqual(y.puts('快手'), [true], 'the wait is over');
});

// ---------------------------------------------------------------- who the owner confirmed (item 58)
test('这台电脑, item 58, rules: `lingering` taken as `others` is; every cat a turn on touches, in the order the dialog names them; a cat already off is said to be off and not yet seen to stop, a reply it may still be writing stopping — alone, several, unnamed, beside cats that are on — in one sentence; the refusal that asks again passes whole', () => {
  const R = load(RULES).window.ClowderProfileRules;
  const lingering = (value: unknown) => plain(R.computerView({ ...READY, lingering: value })).lingering;
  assert.deepEqual(lingering(['墨点']), ['墨点']);
  assert.deepEqual(lingering(['墨点', '']), ['墨点', ''], 'a cat the server could not name stays, as unnamed');
  assert.deepEqual(lingering([' 墨点 ']), ['墨点']);
  for (const bad of [undefined, null, [], '墨点', { 0: '墨点' }, [1], ['墨点', 2], [null]]) assert.deepEqual(lingering(bad), [], JSON.stringify(bad));
  assert.deepEqual(plain(R.computerView({ ...READY, others: ['墨点'], lingering: ['年糕'] })), { ...READY, missing: [], others: ['墨点'], lingering: ['年糕'] });
  assert.deepEqual(plain(R.computerView({ ...READY, others: [1], lingering: ['年糕'] })), { ...READY, missing: [], others: [], lingering: ['年糕'] }, 'each list on its own');
  assert.deepEqual(plain(R.computerView({ ...READY, others: ['墨点'], lingering: '年糕' })), { ...READY, missing: [], others: ['墨点'], lingering: [] });
  assert.equal(R.computerView({ on: false, lingering: ['墨点'] }), null, 'a malformed answer is still no view');
  // Every cat a turn on touches: those switched off, then those whose reply stops.
  const affected = (view: unknown) => plain(R.computerAffected(view));
  assert.deepEqual(affected(R.computerView({ ...READY, others: ['墨点'], lingering: ['年糕', ''] })), ['墨点', '年糕', '']);
  assert.deepEqual(affected(R.computerView({ ...READY, lingering: ['年糕'] })), ['年糕']);
  assert.deepEqual(affected(R.computerView(READY)), []);
  for (const none of [null, undefined, {}, { others: '墨点', lingering: 3 }]) assert.deepEqual(affected(none), [], JSON.stringify(none));
  // The confirmed list covers a cat whether it was on or still replying then.
  assert.deepEqual(plain(R.computerUntold(['墨点'], R.computerAffected({ others: ['墨点'], lingering: ['年糕'] }))), ['年糕']);
  assert.deepEqual(plain(R.computerUntold(['墨点', '年糕'], R.computerAffected({ others: ['年糕'], lingering: ['墨点'] }))), []);
  // The words.
  const said = (others: unknown, lingering: unknown) => R.computerConsent('快手', others, lingering).handover;
  const lead = '同一时间只有一只猫能用这台电脑：';
  const alone: Array<[unknown, string]> = [
    [['墨点'], '「墨点」的已经关掉，但还没确认它停下；打开后它要是还在回复，那条回复会停下。'],
    [['墨点', '年糕'], '「墨点」「年糕」的已经关掉，但还没确认它们停下；打开后它们要是还在回复，那些回复会停下。'],
    [[''], '另一只猫的已经关掉，但还没确认它停下；打开后它要是还在回复，那条回复会停下。'],
    [['', ''], '另外几只猫的已经关掉，但还没确认它们停下；打开后它们要是还在回复，那些回复会停下。'],
    [['墨点', ''], '「墨点」和另一只猫的已经关掉，但还没确认它们停下；打开后它们要是还在回复，那些回复会停下。'],
    [['墨点', '墨点'], '「墨点」的已经关掉，但还没确认它停下；打开后它要是还在回复，那条回复会停下。'],
  ];
  for (const [list, words] of alone) {
    for (const others of [undefined, null, []]) assert.equal(said(others, list), lead + words, JSON.stringify([others, list]));
    assert.doesNotMatch(said([], list), /会关掉/, 'its switch is off already: never said to go off');
  }
  assert.equal(said([], ['墨点']), STOPS('墨点'));
  // Others only: word for word as before (item 55).
  assert.equal(said(['墨点'], []), lead + '打开后，「墨点」的会关掉；它要是正在回复，那条回复会停下。');
  assert.equal(said(['墨点', '年糕'], undefined), lead + '打开后，「墨点」「年糕」的会关掉；它们要是正在回复，那些回复会停下。');
  assert.equal(said(['墨点'], null), R.computerHandover(['墨点']));
  for (const none of [undefined, null, []]) assert.equal(said(none, none), '', JSON.stringify(none));
  // Both: who goes off, then who is off already and not yet seen to stop; then the replies either may still be writing (two cats at least: 它们).
  const both: Array<[unknown, unknown, string]> = [
    [['墨点'], ['年糕'], '打开后，「墨点」的会关掉，「年糕」的已经关掉但还没确认停下；它们要是还在回复，那些回复会停下。'],
    [['墨点', ''], ['年糕'], '打开后，「墨点」和另一只猫的会关掉，「年糕」的已经关掉但还没确认停下；它们要是还在回复，那些回复会停下。'],
    [['墨点'], ['年糕', ''], '打开后，「墨点」的会关掉，「年糕」和另一只猫的已经关掉但还没确认停下；它们要是还在回复，那些回复会停下。'],
    [['墨点', '宪宪'], ['年糕', '豆豆'], '打开后，「墨点」「宪宪」的会关掉，「年糕」「豆豆」的已经关掉但还没确认停下；它们要是还在回复，那些回复会停下。'],
  ];
  for (const [others, list, words] of both) assert.equal(said(others, list), lead + words, JSON.stringify([others, list]));
  // One sentence each time, in everyday words; with a cat already off, never that a reply is being written for certain
  // (the server counts one whose turn it could not read as still going).
  for (const [others, list] of [...alone.map(([l]) => [[], l]), ...both.map(([o, l]) => [o, l])]) {
    const text = said(others, list);
    assert.equal(text.match(/[。？！]/g).length, 1, text);
    assert.ok(text.endsWith('。'), text);
    assert.doesNotMatch(text, /模型|Agent|Bot|session|thread|会话|线程|原生|调用|这一轮/i, text);
    assert.doesNotMatch(text, /正在/, text);
    assert.match(text, /还没确认.*要是还在回复/, text);
  }
  // The dialog's title and first sentence stay as they were.
  assert.deepEqual(plain(R.computerConsent('快手', [], ['墨点'])), { title: '让「快手」用这台电脑？', text: CONSENT_TEXT, handover: STOPS('墨点') });
  // The refusal that asks again (409 computer_confirm_changed), as the server says it: whole, a cat's name never hiding it.
  const again = [
    '现在「墨点」正用着这台电脑，请再确认一次。',
    '现在另一只猫正用着这台电脑，请再确认一次。',
    '「墨点」的已经关掉，但还没确认已经停下；打开后会先停下，请再确认一次。',
    '现在「年糕」正用着这台电脑，「墨点」的已经关掉且还没确认停下，请再确认一次。',
    '现在「Bot 一号」正用着这台电脑，请再确认一次。',
  ];
  for (const text of again) assert.equal(R.computerError(Object.assign(fail(409, text), { code: 'computer_confirm_changed' }), true), text, text);
  assert.equal(CONFIRM_AGAIN(['墨点'], []), again[0]);
  assert.equal(CONFIRM_AGAIN([], ['墨点']), again[2]);
  assert.equal(CONFIRM_AGAIN(['年糕'], ['墨点']), again[3]);
  // The fake server's sentences are the server's own.
  const server = read('server/native/computer.ts');
  for (const part of ['正用着这台电脑，请再确认一次。', '的已经关掉且还没确认停下，请再确认一次。', '的已经关掉，但还没确认已经停下；打开后会先停下，请再确认一次。']) assert.ok(server.includes(part), part);
});

test('这台电脑, item 58: a cat already off whose reply may go on is named as off — the dialog says it is not yet seen to stop and that a reply still going stops, never that its switch goes off; beside a cat that is on, both in one sentence; the request says every cat the dialog named, and goes through', async () => {
  const c = computerHouse({ 墨点: false });
  c.srv.running.墨点 = true;
  const page = c.cat('快手');
  await settle();
  let r = computerRow(page);
  assert.deepEqual([r.shown, r.on, r.said, r.failed], [true, 'false', '', '']);
  assert.equal(seenText(r.row), '可以用这台电脑', 'the row says nothing about the other cat');
  r.sw.click();
  let layer = c.layer()!;
  assert.deepEqual(leads(layer), [CONSENT_TEXT, STOPS('墨点')]);
  assert.equal(visibleText(one(layer, 'pf-card')), '让「快手」用这台电脑？' + CONSENT_TEXT + STOPS('墨点') + '取消打开');
  assert.ok(named(layer, 'pf-lead').every(n => has(n, 'pf-cwhy')));
  assert.equal(c.doc.activeElement, button(layer, '取消'));
  assert.deepEqual(c.puts('快手'), [], 'nothing sent while it asks');
  button(layer, '打开').click();
  await settle();
  assert.deepEqual(c.bodies('快手'), [{ enabled: true, confirmOff: ['墨点'] }]);
  assert.equal(c.srv.refused ?? 0, 0);
  r = computerRow(page);
  assert.deepEqual([r.on, r.busy, r.failed], ['true', null, '']);
  assert.deepEqual([c.srv.on, c.srv.running], [{ 墨点: false, 快手: true }, {}]);
  // A cat on and a cat off with its reply going: both in one sentence, both confirmed.
  const both = '同一时间只有一只猫能用这台电脑：打开后，「年糕」的会关掉，「墨点」的已经关掉但还没确认停下；它们要是还在回复，那些回复会停下。';
  const b = computerHouse({ 年糕: true, 墨点: false });
  b.srv.running.墨点 = true;
  const pb = b.cat('快手');
  await settle();
  computerRow(pb).sw.click();
  layer = b.layer()!;
  assert.deepEqual(leads(layer), [CONSENT_TEXT, both]);
  assert.equal(visibleText(one(layer, 'pf-card')), '让「快手」用这台电脑？' + CONSENT_TEXT + both + '取消打开');
  button(layer, '打开').click();
  await settle();
  assert.deepEqual(b.bodies('快手'), [{ enabled: true, confirmOff: ['年糕', '墨点'] }]);
  assert.equal(computerRow(pb).on, 'true');
  assert.deepEqual([b.srv.on, b.srv.running], [{ 年糕: false, 墨点: false, 快手: true }, {}]);
  // Several of each, one the server could not name: said as the rules say them, and confirmed as named.
  for (const [view, words, told] of [
    [{ lingering: ['墨点', '年糕'] }, '同一时间只有一只猫能用这台电脑：「墨点」「年糕」的已经关掉，但还没确认它们停下；打开后它们要是还在回复，那些回复会停下。', ['墨点', '年糕']],
    [{ lingering: [''] }, '同一时间只有一只猫能用这台电脑：另一只猫的已经关掉，但还没确认它停下；打开后它要是还在回复，那条回复会停下。', ['']],
    [{ others: ['宪宪'], lingering: ['墨点', ''] }, '同一时间只有一只猫能用这台电脑：打开后，「宪宪」的会关掉，「墨点」和另一只猫的已经关掉但还没确认停下；它们要是还在回复，那些回复会停下。', ['宪宪', '墨点', '']],
  ] as Array<[Partial<View>, string, string[]]>) {
    const x = computerDrawer(view);
    const p = x.page();
    await settle();
    computerRow(p).sw.click();
    assert.deepEqual(leads(x.layer()!), [CONSENT_TEXT, words], JSON.stringify(view));
    button(x.layer()!, '打开').click();
    await settle();
    assert.deepEqual(x.calls.filter((call: Call) => call.method === 'PUT').map((call: Call) => call.body), [{ enabled: true, confirmOff: told }], JSON.stringify(view));
  }
});

test('这台电脑, item 58: a turn on says who the owner confirmed — `confirmOff` [] with nobody named; off, and 不等了, say only off; the grants wait sends the list the dialog named, and a cat that has started a reply since is not in it: nothing is sent, and the dialog asks again naming it', async () => {
  const c = computerHouse({});
  const page = c.cat('快手');
  await settle();
  computerRow(page).sw.click();
  assert.deepEqual(leads(c.layer()!), [CONSENT_TEXT]);
  button(c.layer()!, '打开').click();
  await settle();
  assert.equal(computerRow(page).on, 'true');
  computerRow(page).sw.click();
  await settle();
  assert.equal(computerRow(page).on, 'false');
  assert.deepEqual(c.bodies('快手'), [{ enabled: true, confirmOff: [] }, { enabled: false }]);
  // The grants wait: the list the owner confirmed (a cat on and one still replying) goes with the request it sends again.
  const w = computerHouse({ 年糕: true });
  w.srv.running.墨点 = true;
  w.srv.grants = 'needed';
  const pw = w.cat('快手');
  await settle();
  computerRow(pw).sw.click();
  assert.equal(leads(w.layer()!)[1], '同一时间只有一只猫能用这台电脑：打开后，「年糕」的会关掉，「墨点」的已经关掉但还没确认停下；它们要是还在回复，那些回复会停下。');
  button(w.layer()!, '打开').click();
  await settle();
  assert.equal(computerRow(pw).hint, '等你在系统设置里打开…');
  w.srv.grants = 'granted';
  w.advance(2000);
  await settle();
  assert.deepEqual(w.bodies('快手'), [{ enabled: true, confirmOff: ['年糕', '墨点'] }, { enabled: true, confirmOff: ['年糕', '墨点'] }]);
  assert.equal(w.layer(), null, 'both were named: no second asking');
  assert.equal(computerRow(pw).on, 'true');
  assert.deepEqual([w.srv.on, w.srv.running], [{ 年糕: false, 快手: true }, {}]);
  // 不等了: only off.
  const s = computerHouse({ 墨点: true });
  s.srv.grants = 'needed';
  const ps = s.cat('快手');
  await settle();
  computerRow(ps).sw.click();
  button(s.layer()!, '打开').click();
  await settle();
  computerRow(ps).stop.click();
  await settle();
  assert.deepEqual(s.bodies('快手'), [{ enabled: true, confirmOff: ['墨点'] }, { enabled: false }]);
  // A cat switched off elsewhere while it replies, after the owner confirmed: the wait's read names it as off with its
  // reply going (computerUntold over both lists) — nothing is sent, and with 资料 on screen the dialog asks again.
  const l = computerHouse({});
  l.srv.grants = 'needed';
  const pl = l.cat('快手');
  await settle();
  computerRow(pl).sw.click();
  assert.deepEqual(leads(l.layer()!), [CONSENT_TEXT]);
  button(l.layer()!, '打开').click();
  await settle();
  l.srv.grants = 'granted';
  l.srv.running.墨点 = true;
  l.advance(2000);
  await settle();
  assert.deepEqual(l.puts('快手'), [true], 'not sent by itself');
  let r = computerRow(pl);
  assert.deepEqual([r.on, r.busy, r.hint, r.said, r.failed], ['false', null, '', '', '']);
  assert.deepEqual(leads(l.layer()!), [CONSENT_TEXT, STOPS('墨点')]);
  button(l.layer()!, '打开').click();
  await settle();
  assert.deepEqual(l.bodies('快手'), [{ enabled: true, confirmOff: [] }, { enabled: true, confirmOff: ['墨点'] }]);
  r = computerRow(pl);
  assert.deepEqual([r.on, r.failed], ['true', '']);
  assert.deepEqual(l.srv.running, {});
});

test('这台电脑, item 58: refused because the cats a turn on would touch changed after the dialog (409 computer_confirm_changed) — nothing changed on the server; the row takes the view the refusal carries at once (nothing read), the dialog asks again naming them, and confirmed, the request says them and goes through; cancelled, nothing is sent', async () => {
  const c = computerHouse({});
  const page = c.cat('快手');
  await settle();
  computerRow(page).sw.click();
  assert.deepEqual(leads(c.layer()!), [CONSENT_TEXT]);
  // While the owner reads the dialog, 墨点 is switched on elsewhere (another tab).
  c.srv.on.墨点 = true;
  button(c.layer()!, '打开').click();
  await settle();
  assert.equal(c.srv.refused, 1);
  assert.deepEqual(c.srv.on, { 墨点: true }, 'nothing changed on the server');
  assert.equal(c.gets('快手'), 1, 'not read again: the refusal says what is true');
  let r = computerRow(page);
  assert.deepEqual([r.shown, r.on, r.busy, r.locked, r.hint, r.said, r.failed], [true, 'false', null, null, '', '', '']);
  let layer = c.layer()!;
  assert.deepEqual(leads(layer), [CONSENT_TEXT, HANDS('墨点')]);
  assert.equal(c.doc.activeElement, button(layer, '取消'));
  button(layer, '打开').click();
  await settle();
  assert.deepEqual(c.bodies('快手'), [{ enabled: true, confirmOff: [] }, { enabled: true, confirmOff: ['墨点'] }]);
  assert.deepEqual(c.srv.on, { 墨点: false, 快手: true });
  r = computerRow(page);
  assert.deepEqual([r.on, r.busy, r.failed], ['true', null, '']);
  // A cat that started replying with the computer, beside the one the owner confirmed: asked again naming both.
  const l = computerHouse({ 年糕: true });
  const pl = l.cat('快手');
  await settle();
  computerRow(pl).sw.click();
  assert.deepEqual(leads(l.layer()!), [CONSENT_TEXT, HANDS('年糕')]);
  l.srv.running.墨点 = true;
  button(l.layer()!, '打开').click();
  await settle();
  assert.deepEqual([l.srv.on, l.srv.running], [{ 年糕: true }, { 墨点: true }], 'nothing changed, no reply stopped');
  assert.equal(l.gets('快手'), 1);
  layer = l.layer()!;
  assert.deepEqual(leads(layer), [CONSENT_TEXT, '同一时间只有一只猫能用这台电脑：打开后，「年糕」的会关掉，「墨点」的已经关掉但还没确认停下；它们要是还在回复，那些回复会停下。']);
  // Cancelled: nothing sent, the switch off and usable with no line; pressed again, it names them still.
  button(layer, '取消').click();
  assert.equal(l.doc.activeElement, computerRow(pl).sw, 'focus back to the switch');
  l.advance(4000);
  await settle();
  assert.deepEqual(l.puts('快手'), [true]);
  r = computerRow(pl);
  assert.deepEqual([r.on, r.busy, r.locked, r.failed], ['false', null, null, '']);
  r.sw.click();
  button(l.layer()!, '打开').click();
  await settle();
  assert.deepEqual(l.bodies('快手').map((body: Any) => body.confirmOff), [['年糕'], ['年糕', '墨点']]);
  assert.equal(computerRow(pl).on, 'true');
  assert.deepEqual([l.srv.on, l.srv.running], [{ 年糕: false, 快手: true }, {}]);
  // The cat confirmed gave it up meanwhile and another took it: only the new one is named.
  const g = computerHouse({ 墨点: true });
  const pg = g.cat('快手');
  await settle();
  computerRow(pg).sw.click();
  assert.equal(leads(g.layer()!)[1], HANDS('墨点'));
  g.srv.on = { 墨点: false, 年糕: true };
  button(g.layer()!, '打开').click();
  await settle();
  assert.deepEqual(leads(g.layer()!), [CONSENT_TEXT, HANDS('年糕')]);
  // A cat confirmed that gave it up by itself before the request arrived is no reason to refuse.
  const q = computerHouse({ 墨点: true });
  const pq = q.cat('快手');
  await settle();
  computerRow(pq).sw.click();
  q.srv.on.墨点 = false;
  button(q.layer()!, '打开').click();
  await settle();
  assert.equal(q.srv.refused ?? 0, 0);
  assert.deepEqual([computerRow(pq).on, q.layer()], ['true', null]);
  // During the grants wait: what the wait read (nobody) changes before its request arrives — refused, asked again on screen.
  const w = computerHouse({});
  w.srv.grants = 'needed';
  const pw = w.cat('快手');
  await settle();
  computerRow(pw).sw.click();
  button(w.layer()!, '打开').click();
  await settle();
  w.srv.grants = 'granted';
  const late = gate();
  w.srv.getHold = late.p;
  w.advance(2000);
  await settle();
  w.srv.getHold = null;
  w.srv.on.墨点 = true;
  late.open();
  await settle();
  assert.deepEqual(w.bodies('快手'), [{ enabled: true, confirmOff: [] }, { enabled: true, confirmOff: [] }]);
  assert.equal(w.srv.refused, 1);
  r = computerRow(pw);
  assert.deepEqual([r.on, r.busy, r.hint, r.said, r.failed], ['false', null, '', '', '']);
  assert.deepEqual(leads(w.layer()!), [CONSENT_TEXT, HANDS('墨点')]);
  const asked = w.calls.length;
  w.advance(6000);
  await settle();
  assert.equal(w.calls.length, asked, 'the wait is over: nothing more read or sent while the owner decides');
});

test('这台电脑, item 58: the same refusal with another dialog of the app open, the drawer closed or another cat shown — nothing asks over it or out of sight; the view it carries is what the row shows (this cat not read again; another cat shown is: who has the computer changed), the server\'s sentence says why, and the switch asks again naming them', async () => {
  const again = '现在「墨点」正用着这台电脑，请再确认一次。';
  // Another dialog of the app open when the refusal comes.
  const c = computerHouse({});
  const page = c.cat('快手');
  await settle();
  const put = gate();
  c.srv.putGate = put.p;
  computerRow(page).sw.click();
  button(c.layer()!, '打开').click();
  c.srv.on.墨点 = true;
  const form = c.doc.createElement('form');
  form.setAttribute('aria-modal', 'true');
  c.doc.body.append(form);
  put.open();
  c.srv.putGate = null;
  await settle();
  assert.equal(c.srv.refused, 1);
  assert.equal(c.layer(), null, 'nothing asks over it');
  assert.equal(c.gets('快手'), 1, 'not read again');
  let r = computerRow(page);
  assert.deepEqual([r.shown, r.on, r.busy, r.locked, r.hint, r.failed], [true, 'false', null, null, '', again]);
  assert.equal(r.error.getAttribute('role'), 'alert');
  assert.equal(r.sw.getAttribute('aria-describedby'), r.error.id);
  form.remove();
  r.sw.click();
  assert.deepEqual(leads(c.layer()!), [CONSENT_TEXT, HANDS('墨点')], 'the view the refusal carried');
  button(c.layer()!, '打开').click();
  assert.equal(computerRow(page).failed, '', 'cleared by the new request');
  await settle();
  r = computerRow(page);
  assert.deepEqual([r.on, r.failed], ['true', '']);
  assert.deepEqual(c.bodies('快手').map((body: Any) => body.confirmOff), [[], ['墨点']]);
  // The drawer closed: nothing asks; open again, the row says why and the switch names the cat.
  const y = computerHouse({});
  const py = y.cat('快手');
  await settle();
  const yput = gate();
  y.srv.putGate = yput.p;
  computerRow(py).sw.click();
  button(y.layer()!, '打开').click();
  y.srv.on.墨点 = true;
  y.s.open = false;
  yput.open();
  y.srv.putGate = null;
  await settle();
  assert.equal(y.layer(), null);
  assert.equal(y.gets('快手'), 1);
  y.s.open = true;
  r = computerRow(py);
  assert.deepEqual([r.on, r.busy, r.failed], ['false', null, again]);
  r.sw.click();
  assert.deepEqual(leads(y.layer()!), [CONSENT_TEXT, HANDS('墨点')]);
  button(y.layer()!, '取消').click();
  // Another cat shown: nothing asks; that cat's row is read again (the refusal says the cats a turn on would touch
  // changed: what the page heard about them may no longer hold), and now names 墨点; back to 快手, its new page reads
  // first, then the sentence and the dialog say who.
  const z = computerHouse({});
  z.cat('快手');
  await settle();
  const zput = gate();
  z.srv.putGate = zput.p;
  computerRow(z.panel.firstChild).sw.click();
  button(z.layer()!, '打开').click();
  const other = z.cat('年糕');
  await settle();
  z.srv.on.墨点 = true;
  zput.open();
  z.srv.putGate = null;
  await settle();
  assert.equal(z.layer(), null, 'nothing asks out of sight');
  assert.equal(z.gets('快手'), 1);
  assert.equal(z.gets('年糕'), 2, 'the cat shown is read again');
  r = computerRow(other);
  assert.deepEqual([r.shown, r.on, r.failed], [true, 'false', '']);
  r.sw.click();
  assert.deepEqual(leads(z.layer()!), [CONSENT_TEXT, HANDS('墨点')], 'it names the cat switched on elsewhere');
  button(z.layer()!, '取消').click();
  const pz = z.cat('快手');
  await settle();
  r = computerRow(pz);
  assert.deepEqual([r.on, r.busy, r.failed], ['false', null, again]);
  r.sw.click();
  assert.deepEqual(leads(z.layer()!), [CONSENT_TEXT, HANDS('墨点')]);
});

test('这台电脑, item 58 review: a refusal naming a cat this page last saw off (computer_confirm_changed) does not leave that cat\'s row saying off — what the page heard about the other cats is dropped and read again, shown or not; the refused cat takes the view the refusal carries, not read again', async () => {
  // 墨点's 资料 on screen showing it off while 快手's turn on is on its way; another tab turns 墨点 on; the server
  // refuses 快手's (it would switch 墨点 off unconfirmed), naming 墨点 in the view it carries.
  const c = computerHouse({});
  c.cat('快手');
  await settle();
  const put = gate();
  c.srv.putGate = put.p;
  computerRow(c.panel.firstChild).sw.click();
  button(c.layer()!, '打开').click();
  const a = c.cat('墨点');
  await settle();
  let r = computerRow(a);
  assert.deepEqual([r.shown, r.on, r.failed], [true, 'false', '']);
  assert.equal(c.gets('墨点'), 1);
  c.srv.on.墨点 = true;
  const slow = gate();
  c.srv.getGate = slow.p;
  put.open();
  c.srv.putGate = null;
  await settle();
  assert.equal(c.srv.refused, 1);
  assert.deepEqual(c.srv.on, { 墨点: true }, 'nothing changed on the server');
  assert.equal(c.gets('墨点'), 2, 'read again');
  assert.deepEqual(checking(computerRow(a)), CHECKING, 'while it is read, the old off is not drawn as known: busy and inert, 正在确认… (item 69)');
  c.srv.getGate = null;
  slow.open();
  await settle();
  r = computerRow(a);
  assert.deepEqual([r.shown, r.on, r.busy, r.failed], [true, 'true', null, '']);
  assert.equal(c.layer(), null, 'nothing asks out of sight');
  assert.equal(c.gets('快手'), 1, 'the refused cat is not read: the refusal says what is true');
  // Back to 快手: the sentence, and the dialog names 墨点.
  const b = c.cat('快手');
  await settle();
  r = computerRow(b);
  assert.deepEqual([r.on, r.failed], ['false', CONFIRM_AGAIN(['墨点'], [])]);
  r.sw.click();
  assert.deepEqual(leads(c.layer()!), [CONSENT_TEXT, HANDS('墨点')]);
  button(c.layer()!, '取消').click();
  // The same with the drawer closed on 墨点's 资料 (what it last heard kept, not on screen): read again all the same,
  // and open again it shows on.
  const y = computerHouse({});
  y.cat('快手');
  await settle();
  const yput = gate();
  y.srv.putGate = yput.p;
  computerRow(y.panel.firstChild).sw.click();
  button(y.layer()!, '打开').click();
  const ya = y.cat('墨点');
  await settle();
  assert.equal(computerRow(ya).on, 'false');
  y.s.open = false;
  y.srv.on.墨点 = true;
  yput.open();
  y.srv.putGate = null;
  await settle();
  assert.equal(y.srv.refused, 1);
  assert.equal(y.gets('墨点'), 2, 'read again out of sight');
  y.s.open = true;
  assert.deepEqual([computerRow(ya).shown, computerRow(ya).on], [true, 'true']);
});

test('这台电脑, item 58: a refusal the page cannot take at its word — what it heard about the other cats no longer known meanwhile (stale: the cat it names deleted here), a view missing or malformed, or this cat on — asks nothing; stale or without a view it is read again, as after any failure', async () => {
  const again = '现在「年糕」正用着这台电脑，请再确认一次。';
  // Stale (forget, as when another cat is switched on from this page): 年糕, named in the refusal's view, is deleted
  // while the refusal is on its way; the view is not believed.
  const c = computerHouse({});
  const page = c.cat('快手');
  await settle();
  computerRow(page).sw.click();
  c.srv.on.年糕 = true;
  const hold = gate();
  c.srv.putHold = hold.p;
  button(c.layer()!, '打开').click();
  c.srv.putHold = null;
  await settle();
  assert.equal(c.srv.refused, 1);
  delete c.srv.on.年糕;
  c.P.afterDelete('年糕');
  hold.open();
  await settle();
  assert.equal(c.gets('快手'), 2, 'read again');
  assert.equal(c.layer(), null, 'nothing asks from a view that may be from before');
  let r = computerRow(page);
  assert.deepEqual([r.shown, r.on, r.busy, r.failed], [true, 'false', null, again]);
  r.sw.click();
  assert.deepEqual(leads(c.layer()!), [CONSENT_TEXT], 'what the read says: nobody to name');
  button(c.layer()!, '取消').click();
  // No view with it, or one not in its shape: the sentence, and a read.
  for (const details of [undefined, null, { on: 'false' }, '墨点']) {
    const x = computerDrawer();
    const p = x.page();
    await settle();
    x.srv.putFails = Object.assign(fail(409, '现在「墨点」正用着这台电脑，请再确认一次。'), { code: 'computer_confirm_changed' }, details === undefined ? {} : { details });
    x.srv.view.others = ['墨点'];
    computerRow(p).sw.click();
    button(x.layer()!, '打开').click();
    await settle();
    assert.equal(x.gets(), 2, 'read again: ' + JSON.stringify(details));
    assert.equal(x.layer(), null);
    r = computerRow(p);
    assert.deepEqual([r.on, r.failed], ['false', '现在「墨点」正用着这台电脑，请再确认一次。']);
    r.sw.click();
    assert.deepEqual(leads(x.layer()!), [CONSENT_TEXT, HANDS('墨点')], 'from the read');
  }
  // The view says this cat is on (switched on elsewhere beside another): nothing to ask; the switch on, with the sentence.
  const o = computerDrawer();
  const po = o.page();
  await settle();
  o.srv.putFails = Object.assign(fail(409, '现在「墨点」正用着这台电脑，请再确认一次。'), { code: 'computer_confirm_changed', details: { ...READY, on: true, others: ['墨点'] } });
  computerRow(po).sw.click();
  button(o.layer()!, '打开').click();
  await settle();
  assert.equal(o.gets(), 1, 'its view is drawn as it is');
  assert.equal(o.layer(), null);
  r = computerRow(po);
  assert.deepEqual([r.on, r.busy, r.locked, r.failed], ['true', null, null, '现在「墨点」正用着这台电脑，请再确认一次。']);
  // Another 409 is no such refusal: read again, as ever.
  const n = computerDrawer();
  const pn = n.page();
  await settle();
  n.srv.putFails = Object.assign(fail(409, '没能打开，请再试一次。'), { code: 'other', details: { ...READY, others: ['墨点'] } });
  computerRow(pn).sw.click();
  button(n.layer()!, '打开').click();
  await settle();
  assert.equal(n.gets(), 2);
  assert.equal(n.layer(), null);
});

test('item 58 wiring: app.js keeps what the server says is true with a refusal (`details`) next to its code, so 这台电脑 can draw it', () => {
  const app = read('client/public/app.js');
  assert.match(app, /if \(typeof data\.code === "string"\) err\.code = data\.code;\n(?:\s*\/\/[^\n]*\n)*\s*if \(data\.details !== undefined\) err\.details = data\.details;\n\s*throw err;/);
  const profileJs = read('client/public/profile.js');
  assert.match(profileJs, /failed\.status === 409 && failed\.code === "computer_confirm_changed"/);
  assert.match(profileJs, /const fresh = R\.computerView\(failed\.details\);/);
});

test('item 52 wiring: the shell passes the install command\'s 复制 and whether 资料 is on screen; the row\'s styles use existing tokens and 新建\'s own command chip', () => {
  const app = read('client/public/app.js');
  assert.match(app, /copy: \(text\) => copyText\(text\),\n\s+open: \(\) => panel\.classList\.contains\("open"\),\n/);
  const css = read('client/public/profile.css');
  assert.match(css, /\.pf-locked \.pf-switch\[aria-disabled="true"\] \{ cursor: default; opacity: \.45; \}/);
  assert.match(read('client/public/quick-create.css'), /\n\.qc-cmd \{/);
  const html = read('client/index.html');
  assert.ok(html.indexOf('/quick-create.css') < html.indexOf('/profile.css'), 'the chip\'s look loads before the row\'s');
});

// ---------------------------------------------------------------- the @ list (mention.js)
function composer(opts: { members?: string[] | null } = {}) {
  const env = load(['client/public/mention-rules.js', 'client/public/mention.js']);
  const { doc, window } = env;
  const form = doc.createElement('form'), input = doc.createElement('div');
  form.append(input);
  doc.body.append(form);
  const s: Any = { text: '', caret: 0, members: opts.members === undefined ? ['快手', '墨点'] : opts.members };
  const applied: Array<[string, number]> = [];
  // As app.js: the composer's own Enter (send, Ctrl/⌘+Enter too) sits on the
  // input and is registered before the @ list; the form's submit is the send;
  // the page's Esc (closing the drawer) listens on the document, here the body.
  const page: string[] = [];
  input.addEventListener('keydown', (ev: Ev) => {
    if (ev.key !== 'Enter' || ev.shiftKey || ev.isComposing) return;
    ev.preventDefault();
    form.dispatch('submit');
  });
  form.addEventListener('submit', () => page.push('send'));
  doc.body.addEventListener('keydown', (ev: Ev) => { if (ev.key === 'Escape' || ev.key.startsWith('Arrow')) page.push(ev.key); });
  window.ClowderMention.init({
    input, composer: form,
    icon: (name: string) => { const i = doc.createElement('svg'); i.dataset.icon = name; return i; },
    face: (name: string) => { const a = doc.createElement('span'); a.className = 'avatar'; a.dataset.cat = name; return a; },
    members: () => s.members,
    text: () => s.text,
    caret: () => s.caret,
    apply: (text: string, caret: number) => { applied.push([text, caret]); s.text = text; s.caret = caret; },
  });
  input.focus();
  const type = (text: string, caret = text.length) => { s.text = text; s.caret = caret; input.dispatch('input'); };
  const list = () => named(form, 'mx-pop')[0] ?? null;
  const options = () => (list() ? list()!.children.map(o => visibleText(o)) : []);
  const active = () => list()!.children.findIndex(o => o.getAttribute('aria-selected') === 'true');
  return { ...env, M: window.ClowderMention, input, form, s, applied, page, type, list, options, active };
}

test('@ in a group lists its members and 全体; ↑/↓ move, Enter inserts @名字 as one edit, and the keys never reach the page\'s send or Esc', () => {
  const c = composer();
  c.type('请 @');
  assert.deepEqual(c.options(), ['快手', '墨点', '全体@ 群里每一只']);
  // Item 46: on screen 全体 is its name under its people mark; what it does is told to a screen reader (the option's own text).
  assert.deepEqual(c.list()!.children.map(o => seenText(o)), ['快手', '墨点', '全体']);
  assert.ok(named(c.list()!, 'mx-hint')[0]!.classList.contains('visually-hidden'));
  // Review r15: a member's printed name keeps its full name for when it is cut short.
  assert.deepEqual(named(c.list()!, 'mx-name').map(n => [n.dataset.tip, n.dataset.tipOnly]), [['快手', 'clipped'], ['墨点', 'clipped'], [undefined, undefined]]);
  assert.match(read('client/public/app.js'), /face: \(name\) => untipped\(avatar\(name, paintOf\(name\), "xs"\)\),\n\s+members: \(\) => \{/, 'the faces beside the names carry no tooltip of the name');
  assert.equal(c.list()!.getAttribute('role'), 'listbox');
  assert.equal(c.input.getAttribute('aria-controls'), c.list()!.id);
  assert.equal(c.active(), 0);
  c.input.key('ArrowDown');
  assert.equal(c.active(), 1);
  assert.equal(c.input.getAttribute('aria-activedescendant'), c.list()!.children[1].id);
  c.input.key('ArrowUp');
  c.input.key('ArrowUp');
  assert.equal(c.active(), 2, 'wraps around');
  c.input.key('ArrowDown');
  const enter = c.input.key('Enter');
  assert.equal(enter.defaultPrevented, true);
  assert.deepEqual(c.applied, [['请 @快手 ', 6]]);
  assert.deepEqual(c.page, [], 'neither the arrows nor Enter reached the page');
  assert.equal(c.list(), null);
  assert.equal(c.input.getAttribute('aria-controls'), null);
  // With the list closed, Enter is the composer's again: it sends.
  c.input.key('Enter');
  assert.deepEqual(c.page, ['send']);
});

test('the list never acts on what it saw: after the composer\'s own undo Enter sends instead of inserting, Ctrl/⌘+Enter sends and closes it, a member who left is not inserted, a send closes it (review item 4)', () => {
  const c = composer();
  c.type('@快');
  assert.deepEqual(c.options(), ['快手']);
  // The composer's undo (composerApply) changes the draft with no input event.
  c.s.text = ''; c.s.caret = 0;
  const enter = c.input.key('Enter');
  assert.deepEqual(c.applied, [], 'nothing inserted');
  assert.equal(c.list(), null);
  assert.equal(enter.defaultPrevented, true, 'prevented by the composer\'s own send');
  assert.deepEqual(c.page, ['send'], 'the Enter was the composer\'s');
  // Ctrl/⌘+Enter with the list open: it sends, and the list goes with it.
  c.type('请 @');
  c.input.key('Enter', { metaKey: true });
  assert.equal(c.list(), null);
  assert.deepEqual(c.applied, []);
  assert.deepEqual(c.page, ['send', 'send']);
  c.type('请 @');
  c.input.key('Enter', { ctrlKey: true });
  assert.equal(c.list(), null);
  assert.deepEqual(c.page, ['send', 'send', 'send']);
  // A member who left while the list was open: the key shows the list as it is now instead of inserting the old row.
  c.type('@');
  assert.deepEqual(c.options(), ['快手', '墨点', '全体@ 群里每一只']);
  c.s.members = ['墨点', '年糕'];
  c.input.key('Enter');
  assert.deepEqual(c.applied, []);
  assert.deepEqual(c.options(), ['墨点', '年糕', '全体@ 群里每一只']);
  c.input.key('Enter');
  assert.deepEqual(c.applied, [['@墨点 ', 4]]);
  // A click on a row no longer offered inserts nothing.
  c.type('@');
  const row = c.list()!.children[0];
  c.s.members = ['年糕', '快手'];
  row.dispatch('click');
  assert.equal(c.applied.length, 1);
  // A send from anywhere (the page's submit) closes an open list.
  c.type('@');
  assert.notEqual(c.list(), null);
  c.form.dispatch('submit');
  assert.equal(c.list(), null);
});

test('「全体」 writes one @ per member, never @全体; typing narrows the list; Tab inserts; a click inserts too', () => {
  const c = composer();
  c.type('@全');
  assert.deepEqual(c.options(), ['全体@ 群里每一只']);
  c.input.key('Tab');
  assert.deepEqual(c.applied.at(-1), ['@快手 @墨点 ', 8]);
  assert.doesNotMatch(c.s.text, /@全体|@all/);
  c.type('@快手 @墨点 问 @墨');
  assert.deepEqual(c.options(), ['墨点']);
  c.list()!.children[0].dispatch('click');
  assert.deepEqual(c.applied.at(-1), ['@快手 @墨点 问 @墨点 ', 14]);
  // Something that fits nobody closes the list.
  c.type('邮件 a@b');
  assert.equal(c.list(), null);
});

test('Esc dismisses the list (and only the list) until another @; single chats never show it; a composition in progress is left alone', () => {
  const c = composer();
  c.type('@');
  const esc = c.input.key('Escape');
  assert.equal(esc.stopped, true, 'the drawer is not closed by this Esc');
  assert.equal(c.list(), null);
  c.type('@快');
  assert.equal(c.list(), null, 'the same @ stays quiet');
  c.type('@快 和 @');
  assert.notEqual(c.list(), null, 'a new @ asks again');
  // Leaving the composer closes it.
  c.input.blur();
  assert.equal(c.list(), null);
  // A single chat: no list at all.
  const single = composer({ members: null });
  single.type('@');
  assert.equal(single.list(), null);
  // An input method still composing: nothing changes until it ends.
  const ime = composer();
  ime.input.dispatch('compositionstart');
  ime.s.text = '@k'; ime.s.caret = 2;
  ime.input.dispatch('input', { isComposing: true });
  assert.equal(ime.list(), null);
  ime.s.text = '@快'; ime.s.caret = 2;
  ime.input.dispatch('compositionend');
  assert.deepEqual(ime.options(), ['快手']);
  const keyDuring = ime.input.key('Enter', { isComposing: true });
  assert.equal(keyDuring.defaultPrevented, false, 'Enter that commits a composition is the input method\'s');
  ime.M.close();
  assert.equal(ime.list(), null);
});

// ---------------------------------------------------------------- wiring
test('the shell wires 资料页与群: scripts before app.js, styles before the live reply\'s, the drawer\'s tabs from the rules, 群聊, the group row menu, the @ list, and the retired tabs\' code is gone', () => {
  const html = read('client/index.html'), app = read('client/public/app.js');
  const scripts = [...html.matchAll(/<script src="\/([^"]+)"/g)].map(m => m[1]);
  const at = (name: string) => scripts.indexOf(name);
  assert.ok(at('quick-create-rules.js') < at('profile-rules.js') && at('profile-rules.js') < at('profile.js') && at('profile.js') < at('app.js'));
  assert.ok(at('mention-rules.js') < at('mention.js') && at('mention.js') < at('app.js'));
  const styles = [...html.matchAll(/<link rel="stylesheet" href="\/([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(styles.slice(-10), ['profile.css', 'mention.css', 'polish.css', 'chat-cards.css', 'chat-presence.css', 'chat-reactions.css', 'sidebar.css', 'chat-panel.css', 'apps-dialog.css', 'chat-live.css']);
  assert.ok(scripts.indexOf('chat-history.js') < scripts.indexOf('profile-rules.js'), 'after the earlier rounds\' scripts');
  // The drawer: tabs from the rules; 资料 / 成员 kept across repaints; 定时 its own page.
  assert.match(app, /for \(const pair of profileRules\.tabs\(panelKind\(\)\)\)/);
  assert.match(app, /else body\.append\(profile\.catPage\(state\.sel, data\)\);/);
  assert.match(app, /body\.append\(tab === "files" \? workspace\.filesView\(state\.sel\) : profile\.groupPage\(state\.sel, panelGroup\(\)\)\);/);
  assert.match(app, /if \(page && profile\.current\(page, state\.sel\) && tab === profileRules\.home\(panelKind\(\)\)\)/);
  // 任务 (the work row, the status line's task links) opens 高级.
  assert.match(app, /row\.addEventListener\("click", \(\) => \{ openAdvanced\(\);/);
  assert.match(app, /if \(profileRules\.opensAdvanced\(tab\) && state\.sel\) \{ state\.tab = profileRules\.home\(panelKind\(\)\); profile\.reveal\(state\.sel\); \}/);
  // The retired 轨迹 / 上下文 tabs, the context bar and the steer control are gone.
  assert.doesNotMatch(app, /function traceView|function contextView|function paintContextBar|function ctxPicker|traceOpen|ctxMenu|"轨迹"|"上下文"|task-guide|steer-editor|追加指示|function detailsView|\bconst TABS\b/);
  assert.doesNotMatch(html, /id="ctxbar"/);
  // 删除猫猫 in everyday words; 群组 → 群聊 in the sidebar.
  assert.doesNotMatch(app, /原生成员配置/);
  assert.match(app, /openModal\("删除猫猫", \[/);
  // Item 46: no heading over the groups on screen, a gap; 群聊 stays for a screen reader.
  assert.match(app, /roster\.append\(sectionLabel\("群聊", null, true\)\)/);
  // A group row opens its own menu the way a cat row does.
  assert.match(app, /btn\.dataset\.groupMenu = "true";/);
  assert.match(app, /const sidebarBot = \(target\) => target\.closest\?\.\("\[data-bot-menu\], \[data-group-menu\]"\);/);
  assert.match(app, /const menu = profile\.groupMenu\(g\);/);
  // Review fixes: the drawer follows each poll's record, takes the answered one at once, and finds a row again by the group's id.
  assert.match(app, /if \(state\.sel && state\.sel\.type === "group" && panel\.classList\.contains\("open"\)\) paintPanel\(\);/);
  assert.match(app, /groupChanged: async \(id, record\) => \{\n\s+if \(record\) state\.groups = state\.groups\.map\(/);
  assert.match(app, /groupRow: \(id\) => \[\.\.\.document\.querySelectorAll\("#roster \.item\[data-group\]"\)\]\.find\(\(n\) => n\.dataset\.group === id\)/);
  assert.match(app, /selected: \(\) => state\.sel,\n\s+groups: \(\) => state\.groups,/);
  assert.doesNotMatch(read('client/public/profile.js'), /membersBody|body: \{ members/);
  // The @ list: members only in a group; the edit goes through the composer's own history.
  assert.match(app, /if \(!state\.sel \|\| state\.sel\.type !== "group" \|\| state\.peer\) return null;/);
  assert.match(app, /apply: composerEdit,/);
  assert.match(app, /function composerEdit\(text, caret\) \{[\s\S]*?composerRecord\(before, text, caret\);/);
  assert.match(app, /mention\.close\(\);/);
  // Requests: only the documented group and conversation routes (置顶 is the shell's own request),
  // and a cat's 这台电脑 (item 52) the only one under /xbot-api/bots/.
  const profile = read('client/public/profile.js');
  assert.deepEqual([...new Set([...profile.matchAll(/"(\/xbot-api\/[^"]*)"/g)].map(m => m[1]))].sort(), ['/xbot-api/bots/', '/xbot-api/groups/']);
  assert.deepEqual([...profile.matchAll(/"\/xbot-api\/bots\/"[^;\n]*/g)].map(m => m[0]), ['"/xbot-api/bots/" + enc(name) + "/computer"']);
  assert.match(app, /newConversation: \(sel, opener\) => chatHistory\.newConversation\(sel, opener\),/);
  assert.match(read('client/public/chat-history.js'), /init, select, merge, top, starters, load, sync: syncMenu, openMenu, closeMenu, newConversation,/);
  assert.doesNotMatch(profile + read('client/public/mention.js'), /innerHTML\s*=(?!\s*body;)|localStorage|sessionStorage|\/stop"|\/cancel"/);
  // The words shown never name a Bot, an Agent, a session or a thread.
  for (const file of ['client/public/profile.js', 'client/public/profile-rules.js', 'client/public/mention.js', 'client/public/mention-rules.js']) {
    const words = [...read(file).matchAll(/"([^"\n]*\p{Script=Han}[^"\n]*)"/gu)].map(m => m[1]);
    assert.ok(words.length > 0, file);
    // The product's own name is no engine word (item 52: the folder the install command runs in), as in tests/vocabulary.test.ts.
    for (const w of words) assert.doesNotMatch(w!.replace(/clowder-bot/gi, ''), /Bot|Agent|session|thread|原生|会话|线程/i, w);
  }
  // Only existing tokens: no new colour literal (the cat's own colour comes from the server).
  for (const file of ['client/public/profile.css', 'client/public/mention.css'])
    assert.doesNotMatch(read(file).replace(/\/\*[\s\S]*?\*\//g, ''), /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, file);
});

test('说话简短 left nothing behind in the app (item 39): no script or style it loads says `concise` or 说话简短, and the profile reads are no longer numbered for a switch', () => {
  const html = read('client/index.html'), app = read('client/public/app.js');
  const scripts = [...html.matchAll(/<script src="\/([^"]+)"/g)].map(m => m[1]!);
  const styles = [...html.matchAll(/<link rel="stylesheet" href="\/([^"]+)"/g)].map(m => m[1]!);
  assert.ok(scripts.includes('profile.js') && scripts.includes('app.js') && styles.includes('profile.css'));
  for (const file of [...scripts, ...styles]) assert.doesNotMatch(read('client/public/' + file), /concise|说话简短|pf-brief/i, file);
  for (const file of ['client/public/profile.js', 'client/public/profile-rules.js']) assert.doesNotMatch(read(file), /brief/i, file);
  // fetchBotProfile is one shared request per cat again, nothing more.
  assert.doesNotMatch(app, /profileAsks|profileAsked|profileReads/);
  assert.match(app, /const entry = \{ done: false \};\n\s+entry\.request = api\("\/xbot-api\/bots\/" \+ encodeURIComponent\(name\)\)\.finally\(\(\) => \{ entry\.done = true; \}\);/);
});

test('item 46: 设置 says each thing once — 通用 has no 外观 heading over 主题, 关于 shows the version once (the row that copies it), 运行面板 without the line describing it (its heading says technical, its icon says new tab), no footnote about where the version comes from', () => {
  const html = read('client/index.html');
  const general = /<div class="setpane" data-spane="general">([\s\S]*?)\n   <\/div>\n   <div class="setpane" data-spane="persona">/.exec(html)![1]!;
  assert.doesNotMatch(general, /<h4>/);
  assert.match(general, /<b>主题<\/b>/);
  const about = /<div class="setpane" data-spane="about">([\s\S]*?)\n   <\/div>\n   <\/div>/.exec(html)![1]!;
  assert.equal((about.match(/data-settings-version/g) || []).length, 1, 'once: the 版本 row, the button that copies it');
  assert.match(about, /<h3>clowder-bot<\/h3><\/div><\/div>/);
  assert.match(about, /<span class="tx"><b>运行面板<\/b><\/span>/);
  assert.match(about, /<h4>技术详情<\/h4>/);
  assert.doesNotMatch(about, /在新标签页打开|版本来自|setfoot/);
});

test('the app\'s own mark: the cat-eared speech bubble replaces the upstream X in the icons, 关于 and the sign-in card', () => {
  const html = read('client/index.html'), svg = read('client/public/favicon.svg');
  assert.match(html, /<div class="aboutlogo"><img class="mark" src="\/brand-mark-256\.png" alt="" width="48" height="48">/);
  assert.doesNotMatch(html, /<div class="mark">X<\/div>|M16 20 L40 50 L16 80/);
  // A small vector of the same idea: coffee-brown rounded square, cream bubble with ears and a tail, closed eyes and a nose; lighter square in a dark scheme.
  assert.match(svg, /<rect class="t" width="64" height="64" rx="15"\/>/);
  assert.match(svg, /@media \(prefers-color-scheme:dark\)/);
  assert.match(svg, /<ellipse /);
  assert.doesNotMatch(svg, /M26\.96 29\.52 L41\.36 50/, 'not the upstream X');
  const manifest = JSON.parse(read('docs/xbot-frontend-manifest.json'));
  for (const file of ['favicon.svg', 'favicon-32.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png']) {
    const entry = manifest.files.find((f: Any) => f.file === file);
    assert.ok(entry && entry.unchanged === false && entry.sha256 !== entry.sourceSha256, file + ' is recorded as replaced');
  }
  assert.ok(manifest.extensions.some((f: Any) => f.target === 'client/public/brand-mark-256.png'));
});

test('item 46: the drawer\'s dialogs and 高级 say once what the layout cannot — 改名 keeps 群名 with its placeholder (optional told to a screen reader), 编辑资料 has no 基本 heading and names its face grid for a screen reader, 复刻 has no example or 可不填, empty run sections are their count', () => {
  // 改名 from the sidebar row's menu.
  const d = drawer();
  d.P.renameGroup(d.group(), null);
  const layer = d.layer()!;
  const input = all(layer).find(n => n.tagName === 'INPUT')!;
  const said = all(layer).find(n => n.id && n.id === input.getAttribute('aria-describedby'))!;
  assert.equal(said.textContent, '可不填，不填就用成员的名字');
  assert.ok(said.classList.contains('visually-hidden'));
  assert.equal(input.placeholder, '快手、墨点、年糕', 'the name it gets when left empty');
  assert.equal(seenText(one(layer, 'pf-dialog-body')), '群名');
  assert.equal(named(layer, 'pf-dialog-hint').length, 0);
  // app.js: 编辑资料, 复刻猫猫 and the run sections under 高级.
  const app = read('client/public/app.js');
  assert.match(app, /section\("", head, labeled\("名字", name\), labeled\("简介", description\)\),/);
  assert.match(app, /if \(title\) group\.append\(el\("h3", "", title\)\);/);
  assert.doesNotMatch(app, /section\("基本"/);
  assert.match(app, /grid\.setAttribute\("role", "group"\);\n\s+grid\.setAttribute\("aria-label", "选择猫猫"\);/);
  assert.doesNotMatch(app, /el\("span", "muted", "选择猫猫"\)/);
  // Review r15: the row over the face grid takes room only when 恢复默认猫猫 is in it.
  const pcss = read('client/public/profile.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(pcss, /\.avatar-row:empty \{ display: none; \}\n\.avatar-row:empty \+ \.avatar-grid \{ margin-top: var\(--x-s6\); \}/);
  assert.match(app, /row\.replaceChildren\(\);\n[^\n]*\n\s+if \(custom \|\| [^\n]*\) row\.append\(clear\);/, 'the row holds nothing but that button');
  assert.match(app, /\{ name: "name", label: "名字" \},\n\s+\{ name: "role", label: "它负责什么", multiline: true \},\n\s+\{ name: "group", label: "分组" \},/);
  assert.doesNotMatch(app, /比如：审稿员|分组（可不填）|现在没有排队的任务。|还没有结束的任务。|现在没有在跑的任务。/);
  assert.match(app, /"现在没有在跑或排队的任务。"/, 'with both live sections hidden, the one statement of the state stays');
  assert.match(app, /catFace: \(name, size\) => untipped\(avatar\(name, paintOf\(name\), size\)\),/, 'faces beside printed names carry no tooltip of the name');
});

// ---------------------------------------------------------------- item 69
// The owner back to the window: it regains focus, or its tab is shown again (visibilitychange), as the browser tells profile.js.
const backTo = (d: Any, how: 'focus' | 'visibilitychange') => {
  for (const [type, fn] of (how === 'focus' ? d.window.heard : d.doc.docListeners) as Array<[string, () => void]>) if (type === how) fn();
};
const h2 = (layer: El) => all(layer).find(n => n.tagName === 'H2')!;
const who = (n: El) => named(n, 'pf-who').map(x => x.textContent);

test('item 69: a cat\'s name in 「」 keeps to one line in 这台电脑\'s words — the dialog\'s title, the sentence naming the cats whose turn ends, the failure line — each name its own .pf-who with the punctuation right after it, the text itself unchanged; a name of any length is kept together, broken only where it is wider than the line', async () => {
  // The title.
  const c = computerHouse({ 墨点: true, 年糕: true });
  const page = c.cat('快手');
  await settle();
  computerRow(page).sw.click();
  let layer = c.layer()!;
  assert.equal(h2(layer).textContent, '让「快手」用这台电脑？', 'the text as it was');
  assert.deepEqual(who(h2(layer)), ['「快手」']);
  assert.equal(h2(layer).kids.length, 3, 'the words before and after it are text, not wrapped');
  // The sentence naming the cats it switches off: each name on its own.
  const [why, hand] = named(layer, 'pf-cwhy');
  assert.equal(why!.textContent, CONSENT_TEXT);
  assert.deepEqual(who(why!), [], 'no name in it: nothing wrapped');
  assert.equal(hand!.textContent, '同一时间只有一只猫能用这台电脑：打开后，「墨点」「年糕」的会关掉；它们要是正在回复，那些回复会停下。');
  assert.deepEqual(who(hand!), ['「墨点」', '「年糕」']);
  assert.deepEqual(leads(layer), [CONSENT_TEXT, hand!.textContent], 'what the dialog says, word for word');
  button(layer, '取消').click();
  // The failure line: the server's sentence naming the other cat.
  const d = computerDrawer();
  const p = d.page();
  await settle();
  const said = '「墨点」的已经关掉了，但这只猫的没能打开。请再试一次。';
  d.srv.putFails = Object.assign(fail(502, said), { code: 'computer_not_on' });
  computerRow(p).sw.click();
  button(d.layer()!, '打开').click();
  await settle();
  const r = computerRow(p);
  assert.equal(r.failed, said);
  assert.deepEqual(who(r.error), ['「墨点」']);
  assert.equal(r.error.getAttribute('role'), 'alert', 'still the alert it was');
  // Any length is kept together — 16 characters, 17, 30: one wider than the line breaks where it must (profile.css), never out of the dialog.
  for (const name of ['一二三四五六七八九十甲乙丙丁戊己', '一二三四五六七八九十甲乙丙丁戊己庚', '一二三四五六七八九十'.repeat(3)]) {
    const x = computerHouse({});
    x.cat(name);
    await settle();
    computerRow(x.panel.firstChild).sw.click();
    layer = x.layer()!;
    assert.equal(h2(layer).textContent, '让「' + name + '」用这台电脑？');
    assert.deepEqual(who(h2(layer)), ['「' + name + '」'], name.length + ' characters');
  }
  // The punctuation right after a name (」、 」， 」。 」？ 」！) is in its span, so it never starts a line alone; none after it, none in it.
  const q = computerDrawer();
  const qp = q.page();
  await settle();
  const long = '一二三四五六七八九十甲乙丙丁戊己庚';
  const told = '没能打开：「墨点」、「年糕」还开着，先关掉「' + long + '」，再试一次。还是「快手」？是「团子」！就差「栗子」。';
  q.srv.putFails = Object.assign(fail(502, told), { code: 'computer_not_on' });
  computerRow(qp).sw.click();
  button(q.layer()!, '打开').click();
  await settle();
  const qr = computerRow(qp);
  assert.equal(qr.failed, told, 'the sentence itself, character for character');
  assert.equal(qr.error.textContent, told);
  assert.deepEqual(who(qr.error), ['「墨点」、', '「年糕」', '「' + long + '」，', '「快手」？', '「团子」！', '「栗子」。']);
  // profile.css: the name one word, broken only where it would run out; nothing else (no colour, no font, no box of its own,
  // no white-space: nowrap, which ran a 16-character name out of the dialog's title at 390px).
  const css = read('client/public/profile.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\n\.pf-who \{ word-break: keep-all; overflow-wrap: anywhere; \}\n/);
  assert.equal([...css.matchAll(/\.pf-who\b/g)].length, 1, 'one rule');
});

test('item 69, rules: no view while the row on screen is read again (revalidating) — the row is kept, off, busy with the spinner, inert and saying 正在确认…, never on; a failure line stays with it; without that, no view is no row, as ever; with a view the view decides', () => {
  const R = load(RULES).window.ClowderProfileRules;
  assert.equal(R.COMPUTER.CHECKING, '正在确认…');
  assert.deepEqual(plain(R.computerRow(null, { revalidating: true })), { shown: true, on: false, busy: true, spin: true, can: false, hint: '正在确认…', note: null, error: '' });
  assert.equal(R.computerRow(null, { revalidating: true, said: { text: '没能关掉，请再试一次。', code: '' } }).error, '没能关掉，请再试一次。');
  assert.deepEqual(plain(R.computerRow(null, {})), { shown: false });
  assert.deepEqual(plain(R.computerRow(null, { busy: 'on' })), { shown: false });
  for (const view of [{ ...READY, on: true }, READY, { ...READY, supported: false }]) {
    const v = R.computerView(view);
    assert.deepEqual(plain(R.computerRow(v, { revalidating: true })), plain(R.computerRow(v, {})));
  }
});

test('item 69: back to the window with a cat\'s 资料 showing (the window focused again, the tab shown again), its row is read again at once — a grant taken back in System Settings while it is on shows what is wrong, given again it clears; nothing is read with the drawer closed, the window hidden, the profile not yet read, a group shown, or a change on its way; a read on its way is asked once more when it is back', async () => {
  const c = computerDrawer({ on: true });
  c.s.sel = TUANZI;
  const page = c.page();
  await settle();
  let r = computerRow(page);
  assert.deepEqual([r.on, r.said], ['true', '']);
  assert.equal(c.window.heard.filter(([t]: [string]) => t === 'focus').length, 1, 'one listener for the window, from init');
  assert.equal(c.doc.docListeners.filter(([t]) => t === 'visibilitychange').length, 1);
  // Screen recording taken away for CuaDriver meanwhile.
  Object.assign(c.srv.view, { permissions: 'needed', missing: ['screen_recording'] });
  let reads = c.gets();
  backTo(c, 'focus');
  await settle();
  assert.equal(c.gets(), reads + 1, 'read at once');
  r = computerRow(page);
  assert.deepEqual([r.on, r.said], ['true', '现在还用不了：到系统设置 › 隐私与安全性，在「屏幕录制」里打开 CuaDriver。']);
  // Given again: the tab shown again says so.
  Object.assign(c.srv.view, { permissions: 'granted' });
  delete c.srv.view.missing;
  reads = c.gets();
  backTo(c, 'visibilitychange');
  await settle();
  assert.equal(c.gets(), reads + 1);
  r = computerRow(page);
  assert.deepEqual([r.on, r.said], ['true', '']);
  // And taken away again, the window's focus.
  Object.assign(c.srv.view, { permissions: 'needed', missing: ['accessibility'] });
  backTo(c, 'focus');
  await settle();
  assert.match(computerRow(page).said, /^现在还用不了：/);
  Object.assign(c.srv.view, { permissions: 'granted' });
  delete c.srv.view.missing;
  backTo(c, 'focus');
  await settle();
  assert.equal(computerRow(page).said, '');
  // Nothing is read where the row is not in front of the owner.
  reads = c.gets();
  c.doc.hidden = true;
  backTo(c, 'visibilitychange');
  backTo(c, 'focus');
  await settle();
  assert.equal(c.gets(), reads, 'the tab hidden');
  c.doc.hidden = false;
  c.s.open = false;
  backTo(c, 'focus');
  backTo(c, 'visibilitychange');
  await settle();
  assert.equal(c.gets(), reads, 'the drawer closed');
  c.s.open = true;
  c.show(c.P.groupPage(GROUP, c.group()));
  backTo(c, 'focus');
  await settle();
  assert.equal(c.gets(), reads, 'a group\'s page shown');
  c.page();
  // A change on its way: its answer is what is drawn.
  const put = gate();
  c.srv.putGate = put.p;
  computerRow(page).sw.click();
  assert.equal(computerRow(page).busy, 'true');
  backTo(c, 'focus');
  await settle();
  assert.equal(c.gets(), reads, 'a change on its way');
  put.open();
  c.srv.putGate = null;
  await settle();
  // A read on its way: not asked twice at once — once more when it is back (it may be from before), however often the owner came back.
  const held = gate();
  c.srv.getGate = held.p;
  c.page({ ...PROFILE });
  reads = c.gets();
  backTo(c, 'focus');
  backTo(c, 'visibilitychange');
  await settle();
  assert.equal(c.gets(), reads, 'a read on its way');
  held.open();
  c.srv.getGate = null;
  await settle();
  assert.equal(c.gets(), reads + 1, 'asked once more, once');
  // The profile not read yet (its own read comes with it): nothing.
  const n = computerDrawer({ on: true });
  n.page({ name: '快手' });
  await settle();
  backTo(n, 'focus');
  await settle();
  assert.equal(n.gets(), 0, 'not before the profile is read');
});

test('item 69: waiting for a macOS grant pauses while the window is hidden (no read every 2 s out of sight); back to it, the row is read at once, not 2 s later — granted, the same request goes and it is on; a cat switched on elsewhere meanwhile is not switched off unasked: the dialog asks again naming it', async () => {
  const c = computerDrawer({ permissions: 'needed', missing: ['screen_recording'] });
  c.s.sel = TUANZI;
  const page = c.page();
  await settle();
  computerRow(page).sw.click();
  button(c.layer()!, '打开').click();
  await settle();
  assert.equal(computerRow(page).hint, '等你在系统设置里打开…');
  let reads = c.gets();
  c.advance(2000); await settle();
  assert.equal(c.gets(), reads + 1, 'every 2 s while it shows');
  // The owner goes to System Settings: the window hidden, no reads.
  c.doc.hidden = true;
  reads = c.gets();
  c.advance(2000); await settle();
  c.advance(10_000); await settle();
  assert.equal(c.gets(), reads, 'paused while the window is hidden');
  // The grant given there, and back: read at once; granted, the same request once more, and it is on.
  Object.assign(c.srv.view, { permissions: 'granted' });
  delete c.srv.view.missing;
  c.doc.hidden = false;
  backTo(c, 'visibilitychange');
  await settle();
  assert.equal(c.gets(), reads + 1, 'at once, not after another 2 s');
  assert.deepEqual(c.puts(), [true, true]);
  let r = computerRow(page);
  assert.deepEqual([r.on, r.busy, r.hint, r.said], ['true', null, '', '']);
  const done = c.gets();
  c.advance(10_000); await settle();
  assert.equal(c.gets(), done, 'the wait is over');
  // Back by the window's focus, still waiting: read at once, and the wait goes on every 2 s from there.
  const f = computerDrawer({ permissions: 'needed', missing: ['accessibility'] });
  const fp = f.page();
  await settle();
  computerRow(fp).sw.click();
  button(f.layer()!, '打开').click();
  await settle();
  f.doc.hidden = true;
  f.advance(2000); await settle();
  reads = f.gets();
  f.doc.hidden = false;
  backTo(f, 'focus');
  await settle();
  assert.equal(f.gets(), reads + 1);
  assert.equal(computerRow(fp).hint, '等你在系统设置里打开…', 'still missing: still waiting');
  f.advance(1999); await settle();
  assert.equal(f.gets(), reads + 1);
  f.advance(1); await settle();
  assert.equal(f.gets(), reads + 2, 'the wait goes on');
  // Another cat switched on elsewhere while the window was hidden, and the grant given: back, nothing is sent,
  // the wait ends with the switch off, and the dialog asks again naming that cat.
  const h = computerHouse({});
  h.srv.grants = 'needed';
  const hp = h.cat('快手');
  await settle();
  computerRow(hp).sw.click();
  button(h.layer()!, '打开').click();
  await settle();
  assert.equal(computerRow(hp).hint, '等你在系统设置里打开…');
  h.doc.hidden = true;
  h.srv.on.墨点 = true;
  h.srv.grants = 'granted';
  h.advance(2000); await settle();
  assert.deepEqual(h.puts('快手'), [true]);
  h.doc.hidden = false;
  backTo(h, 'visibilitychange');
  await settle();
  assert.deepEqual(h.puts('快手'), [true], 'nothing sent: 墨点 was not named');
  r = computerRow(hp);
  assert.deepEqual([r.on, r.busy, r.hint], ['false', null, '']);
  assert.deepEqual(leads(h.layer()!), [CONSENT_TEXT, HANDS('墨点')]);
  button(h.layer()!, '取消').click();
  assert.deepEqual(h.srv.on, { 墨点: true });
});

test('item 69: only the row in front of the owner is kept while it is read again — a new page for that cat (another cat shown and back) starts with no row until a read answers, as every new page does', async () => {
  const c = computerHouse({ 墨点: true });
  c.cat('快手');
  await settle();
  const put = gate();
  c.srv.putGate = put.p;
  computerRow(c.panel.firstChild).sw.click();
  button(c.layer()!, '打开').click();
  const other = c.cat('墨点');
  await settle();
  assert.equal(computerRow(other).on, 'true');
  const held = gate();
  c.srv.getGate = held.p;
  put.open();
  c.srv.putGate = null;
  await settle();
  assert.deepEqual(checking(computerRow(other)), CHECKING, 'kept while it is read');
  c.cat('快手');
  const again = c.cat('墨点');
  assert.notEqual(again, other, 'a new page');
  assert.equal(computerRow(again).shown, false, 'nothing of it was on screen: no row until the read answers');
  held.open();
  c.srv.getGate = null;
  await settle();
  const r = computerRow(again);
  assert.deepEqual([r.shown, r.on, r.busy, r.hint], [true, 'false', null, '']);
});

// ---------------------------------------------------------------- item 69, review
test('item 69 review: back to the window while a read is on its way — that read was asked before the owner went to System Settings and answers what was true then; it is asked once more when it is back, so a grant taken back shows at once; a wait for a grant goes on from that read, and turns on without 2 s more', async () => {
  // On, and the profile read again: its read of the computer answers granted (asked then), held.
  const h = computerHouse({ 快手: true });
  const page = h.cat('快手');
  await settle();
  let r = computerRow(page);
  assert.deepEqual([r.on, r.said], ['true', '']);
  const held = gate();
  h.srv.getHold = held.p;
  h.cat('快手');
  h.srv.getHold = null;
  const reads = h.gets('快手');
  // Screen recording taken back meanwhile; back to the window (both ways) while that read is still on its way.
  h.srv.grants = 'needed';
  backTo(h, 'focus');
  backTo(h, 'visibilitychange');
  await settle();
  assert.equal(h.gets('快手'), reads, 'not asked twice at once');
  held.open();
  await settle();
  assert.equal(h.gets('快手'), reads + 1, 'asked once more when it is back, once');
  r = computerRow(page);
  assert.deepEqual([r.on, r.busy, r.said], ['true', null, '现在还用不了：到系统设置 › 隐私与安全性，在「屏幕录制」里打开 CuaDriver。'], 'what is true now, not the granted the older read heard');
  // Waiting for the grant: the wait's own read (needed, asked before it was given) on its way when the owner comes back.
  const w = computerHouse({});
  w.srv.grants = 'needed';
  const wp = w.cat('快手');
  await settle();
  computerRow(wp).sw.click();
  button(w.layer()!, '打开').click();
  await settle();
  assert.equal(computerRow(wp).hint, '等你在系统设置里打开…');
  const late = gate();
  w.srv.getHold = late.p;
  w.advance(2000);
  w.srv.getHold = null;
  await settle();
  const before = w.gets('快手');
  w.srv.grants = 'granted';
  backTo(w, 'focus');
  await settle();
  assert.equal(w.gets('快手'), before);
  late.open();
  await settle();
  assert.equal(w.gets('快手'), before + 1, 'read once more');
  assert.deepEqual(w.puts('快手'), [true, true], 'granted: the same request once more, at once');
  r = computerRow(wp);
  assert.deepEqual([r.on, r.busy, r.hint, r.said], ['true', null, '', '']);
  const done = w.gets('快手');
  w.advance(10_000); await settle();
  assert.equal(w.gets('快手'), done, 'the wait is over');
  // Still missing when it is back: the wait goes on every 2 s from that read.
  const s2 = computerHouse({});
  s2.srv.grants = 'needed';
  const sp = s2.cat('快手');
  await settle();
  computerRow(sp).sw.click();
  button(s2.layer()!, '打开').click();
  await settle();
  const slow = gate();
  s2.srv.getHold = slow.p;
  s2.advance(2000);
  s2.srv.getHold = null;
  await settle();
  backTo(s2, 'focus');
  slow.open();
  await settle();
  const n = s2.gets('快手');
  assert.equal(computerRow(sp).hint, '等你在系统设置里打开…');
  s2.advance(1999); await settle();
  assert.equal(s2.gets('快手'), n);
  s2.advance(1); await settle();
  assert.equal(s2.gets('快手'), n + 1, 'the wait goes on');
});

test('item 69 review: while the row is read again its switch shows off only because a switch has no "not known" — 正在确认… is what the switch is described by and is a status (said as it comes); with a failure line both describe it; once the read answers, the description is what it was, and the busy line of a change is no status', async () => {
  const hintOf = (r: ReturnType<typeof computerRow>) => one(r.row, 'pf-row-hint');
  // Another cat's turn on ends while this one's row is on screen.
  const c = computerHouse({ 墨点: true });
  c.cat('快手');
  await settle();
  const put = gate();
  c.srv.putGate = put.p;
  computerRow(c.panel.firstChild).sw.click();
  button(c.layer()!, '打开').click();
  c.srv.putGate = null;
  let r = computerRow(c.panel.firstChild);
  assert.equal(r.hint, '正在打开…');
  assert.equal(hintOf(r).getAttribute('role'), null, 'a change\'s busy line is not a status (the switch is busy, as ever)');
  assert.equal(r.sw.getAttribute('aria-describedby'), null);
  const other = c.cat('墨点');
  await settle();
  const held = gate();
  c.srv.getGate = held.p;
  put.open();
  await settle();
  r = computerRow(other);
  assert.deepEqual(checking(r), CHECKING);
  const hint = hintOf(r);
  assert.ok(hint.id, 'the line has an id');
  assert.equal(r.sw.getAttribute('aria-describedby'), hint.id, 'the switch is described by 正在确认…, not left an unexplained off');
  assert.equal(hint.textContent, '正在确认…');
  assert.equal(hint.getAttribute('role'), 'status');
  held.open();
  c.srv.getGate = null;
  await settle();
  r = computerRow(other);
  assert.deepEqual([r.shown, r.on, r.busy, r.hint], [true, 'false', null, '']);
  assert.equal(r.sw.getAttribute('aria-describedby'), null, 'read: described as before');
  assert.equal(hint.getAttribute('role'), null);
  // Its own change failed and may be from before (stale): the failure line and 正在确认… both, then the line alone.
  const x = computerHouse({});
  x.cat('快手');
  await settle();
  computerRow(x.panel.firstChild).sw.click();
  const slow = gate();
  x.srv.putGate = slow.p;
  button(x.layer()!, '打开').click();
  x.srv.putGate = null;
  await settle();
  x.cat('墨点');
  await settle();
  computerRow(x.panel.firstChild).sw.click();
  button(x.layer()!, '打开').click();
  await settle();
  assert.deepEqual(x.srv.on, { 墨点: true });
  // Back to 快手 (a new page, busy as its change is): its answer fails, made before 墨点's.
  const p = x.cat('快手');
  const said = '「墨点」的已经关掉了，但这只猫的没能打开。请再试一次。';
  x.srv.putFails = Object.assign(fail(502, said), { code: 'computer_not_on' });
  const again = gate();
  x.srv.getGate = again.p;
  slow.open();
  await settle();
  r = computerRow(p);
  assert.deepEqual(checking(r), CHECKING, 'not believed: read again first');
  assert.equal(r.failed, said, 'the failure line stays with it');
  assert.equal(r.sw.getAttribute('aria-describedby'), hintOf(r).id + ' ' + r.error.id);
  assert.equal(hintOf(r).getAttribute('role'), 'status');
  again.open();
  x.srv.getGate = null;
  await settle();
  r = computerRow(p);
  assert.deepEqual([r.shown, r.on, r.busy, r.hint, r.failed], [true, 'false', null, '', said]);
  assert.equal(r.sw.getAttribute('aria-describedby'), r.error.id, 'the failure line alone, as before item 69');
  assert.equal(hintOf(r).getAttribute('role'), null);
});
