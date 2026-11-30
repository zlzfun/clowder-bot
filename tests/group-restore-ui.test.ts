import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { Doc, El, text } from './fake-dom.js';

// Item 72 (docs/xbot-frontend.md): 刷新更新 on the header's #update when the
// server serves a newer page (build_id), with the open chat's unsent words
// kept across the reload; and 已删除的群聊 in 设置 → 通用 (group-restore.js),
// read only when 通用 is shown, with 找回 on each row. group-restore.js runs as
// the classic script it is, in a VM over the small DOM of tests/fake-dom.ts;
// app.js's own pieces (the request helpers, the update button, refreshStatus,
// refreshRestored, ownerSession, the sign-in form, forgetOwner, showLogin,
// selectBot, selectGroup, botCatId, openSettings, boot and the init hooks) are taken out of app.js
// and run beside it, so the wiring tested is the shipped one. What they reach
// beyond that is stubbed. The server is a fetch whose answers the test gives
// one at a time (the contract: docs/xbot-api.md, tests/version-and-groups.test.ts
// for the routes themselves).
const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)); };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const APP = read('client/public/app.js');
function piece(pattern: RegExp, what: string) {
  const m = pattern.exec(APP);
  assert.ok(m, 'app.js has ' + what);
  return m[0];
}
const fn = (name: string) => piece(new RegExp(`\\n {2}(?:async )?function ${name}\\([^\\n]*\\) \\{\\n[\\s\\S]*?\\n {2}\\}\\n`), name);
// From updateState to the end of #update's click listener: the build it notes, the reload draft, paintUpdate, the click.
const UPDATE = piece(/\n {2}const updateState = [\s\S]*?\n {2}updateBtn\.addEventListener\("click", async \(\) => \{\n[\s\S]*?\n {2}\}\);\n/, 'the update button');
const LOGIN = piece(/\n {2}\$\("login-form"\)\.addEventListener\("submit", async \(ev\) => \{\n[\s\S]*?\n {2}\}\);\n/, 'the sign-in form');
const RESTORE_INIT = piece(/\n {2}groupRestore\.init\(\{\n[\s\S]*?\n {2}\}\);\n/, 'groupRestore.init');
const KEY = 'clowder-reload-draft';

const response = (status: number, body?: unknown) => ({
  status, ok: status >= 200 && status < 300,
  text: async () => (body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)),
  json: async () => (typeof body === 'string' ? JSON.parse(body) : body ?? {}),
});
type Ask = { path: string; method: string; opt: Any; answer: (status: number, body?: unknown) => Promise<void>; respond: (res: Any) => Promise<void>; fail: () => Promise<void> };
function storage(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { m, getItem: (k: string) => (m.has(k) ? m.get(k)! : null), setItem: (k: string, v: string) => { m.set(k, String(v)); }, removeItem: (k: string) => { m.delete(k); } };
}
const GROUPS = [
  { id: 'thread-1', name: '设计组', members: ['宪宪', '砚砚'], created: '2026-11-01T08:00:00.000Z', native_thread_id: 'thread-1', deleted_at: '2026-11-29T10:00:00.000Z' },
  { id: 'thread/2', name: '  ', members: ['宪宪', '砚砚', '小鲸鱼'], created: '2026-11-02T08:00:00.000Z', native_thread_id: 'thread/2', deleted_at: '2026-11-28T10:00:00.000Z' },
  { id: 'thread-3', name: '读书会', members: ['砚砚', '小鲸鱼'], created: '2026-11-03T08:00:00.000Z', native_thread_id: 'thread-3', deleted_at: null },
];
const ok = (g: Any) => ({ status: 'ok', group: { id: g.id, name: g.name, members: g.members, created: g.created, native_thread_id: g.native_thread_id } });

// ---------------------------------------------------------------- the shell
function shell(opts: { store?: Record<string, string>; composer?: string } = {}) {
  const doc = new Doc();
  (doc as Any).documentElement = doc.root;
  const h = (tag: string, id = '', cls = '') => { const e = doc.createElement(tag); if (id) e.id = id; if (cls) e.className = cls; return e; };
  // The header's #update, as index.html has it.
  const updateBtn = h('button', 'update', 'update-btn'); updateBtn.type = 'button'; updateBtn.hidden = true;
  const label = h('span', '', 'update-label'); label.textContent = '更新';
  updateBtn.append(h('svg'), label);
  // 设置: the nav, 通用 as index.html has it (通用, then 主题's card), Agents, the close button.
  const page = h('div', 'setpage'); page.hidden = true;
  const scrim = h('div', 'setscrim'); scrim.hidden = true;
  for (const set of ['general', 'agents']) { const tab = h('button'); tab.dataset.set = set; page.append(tab); }
  const pane = h('div', '', 'setpane'); pane.setAttribute('data-spane', 'general');
  const title = h('h2'); title.textContent = '通用';
  const theme = h('div', '', 'setsec'), rows = h('div', '', 'setrows'), row = h('div', '', 'setrow'), tx = h('div', '', 'tx'), b = h('b'), select = h('select', 'settings-theme', 'setselect');
  b.textContent = '主题'; tx.append(b); row.append(tx, select); rows.append(row); theme.append(rows);
  pane.append(title, theme);
  const agents = h('div', '', 'setpane'); agents.setAttribute('data-spane', 'agents');
  const close = h('button', 'settings-close'); const back = h('button', 'settings-back');
  page.append(close, back, pane, agents);
  // The sign-in form and what showLogin hides on the way out.
  const form = h('form', 'login-form'); const token = h('input', 'token'); token.value = 'code'; const loginError = h('p', 'login-error');
  const shellEl = h('div', 'shell'); const login = h('div', 'login'); login.hidden = true;
  const panel = h('div', 'panel', 'panel'); const panelScrim = h('div', 'panel-scrim'); const chip = h('button', 'head-chip', 'on'); const notice = h('p', 'login-notice');
  doc.body.append(updateBtn, scrim, page, form, token, loginError, shellEl, login, panel, panelScrim, chip, notice);

  const asks: Ask[] = [];
  const fetch = (path: string, opt: Any = {}) => new Promise((resolve, reject) => {
    asks.push({
      path, method: opt.method || 'GET', opt,
      answer: async (status, body) => { resolve(response(status, body)); await settle(); },
      respond: async (res) => { resolve(res); await settle(); },
      fail: async () => { reject(new TypeError('Failed to fetch')); await settle(); },
    });
  });
  const log: string[] = [];
  const composer = { text: opts.composer ?? '' };
  // chat-list.js's own drafts, by chat: enter() puts one back (or empties the composer).
  const listDrafts: Record<string, string> = {};
  const session = storage(opts.store);
  const window: Any = {
    localStorage: { setItem() {}, getItem: () => null },
    XBotAccount: { show: (view: string, o: Any = {}) => log.push(['account', view, o.note].filter(Boolean).join(' ')) },
    ClowderCatTemplates: { teardown() {} }, XBotAgents: { unmount() {}, settings: async () => {} },
    open: (url: string) => log.push('open:' + url),
  };
  const context: Any = vm.createContext({
    window, document: doc, console, fetch, URLSearchParams, setTimeout, Promise,
    EMPTY_REPLY: '这次没有收到回复，请再试一次。', authenticated: true, authGen: 0, booted: false, legacyLogin: false,
    location: { search: '', hash: '', reload: () => log.push('reload') },
    sessionStorage: session,
    state: { owner: '', ownerName: '你', ownerAvatarUrl: '', sel: null, peer: null, knownNotes: null, listSig: '', version: '', tip: '', app: false, threadLoad: 0, panelLoad: 0, listLoad: 0, listFloor: 0,
      bots: [{ name: '宪宪' }, { name: '砚砚' }], groups: [{ id: 'g-1', name: '晨读', members: ['宪宪', '砚砚'] }], others: null, tab: '' },
    $: (id: string) => doc.getElementById(id),
    updateBtn, shell: shellEl, login, panel, input: { composer: true },
    notify: { reset() {}, ticket: () => 1, observe() {} }, presence: { rows() {} }, stStatus: { map: {}, groups: {} },
    chatList: {
      stale: (v: boolean) => log.push('stale:' + v), leave() {},
      enter: (sel: Any) => { composer.text = listDrafts[sel.type + ':' + sel.id] ?? ''; },
    },
    renderLists() {}, paintStatus() {}, refreshWork: async () => {},
    syncComposer: () => log.push('syncComposer'),
    composerText: () => composer.text, composerSet: (t: string) => { composer.text = t; log.push('composerSet:' + t); },
    // selectBot / selectGroup, the rest of what opening a chat does.
    leavePeer() {}, clearQuote() {}, resetConversation() {}, closeDrawer() {}, setHeader() {}, setStatus() {}, setComposerPlaceholder() {},
    niceName: (s: unknown) => String(s || '').trim(), readBotNotes: async () => {}, loadThread: async () => {}, sayHeldNotice() {}, loadPanel: async () => {},
    // What signing in and out reach beyond this item.
    ownerAvatar: { reset() {}, urlOf: () => '' }, renderMe() {},
    closeSettings: () => { page.hidden = true; }, closeModal() {}, closePops() {}, closeShots() {}, hideTip() {},
    showApp: () => { log.push('showApp'); context.authenticated = true; shellEl.hidden = false; },
    boot: async () => { log.push('boot'); }, startPoll() {}, syncDevicesSession() {}, offerClaimOnce() {},
    waitForRestart: (v: string) => log.push('waitForRestart:' + v),
    // openSettings' own state and helpers.
    settingsOpener: null, settingsSection: '', settingsRequest: 0, settingsLevel: null, paintSettingsBar() {}, settingsError() {},
    themeMode: 'system', aboutVersion: () => 'dev', settingsNarrow: { matches: false },
    // The group face the sidebar draws (app.js avatar + groupFace): here a span with one seat per member.
    groupFace: (g: Any) => ({ group: true, id: g.id, cast: g.members.slice(0, 4) }),
    avatar: (name: string, face: Any) => {
      const a = doc.createElement('span'); a.className = 'avatar group'; a.dataset.seats = String(face.cast.length); a.dataset.tipName = name;
      for (const c of face.cast) { const s = doc.createElement('span'); s.className = 'seat'; s.dataset.cat = c; a.append(s); }
      return a;
    },
    // What refreshRestored draws with, after refreshLists' own state.* (renderLists stays quiet: selectBot and selectGroup call it too).
    refreshBotFaces: () => log.push('refreshBotFaces'), syncNoChat: () => log.push('syncNoChat'), paintPanel: () => log.push('paintPanel'),
    // The poll's unguarded read: never what 找回 reads with.
    refreshLists: async () => { log.push('refreshLists'); },
  });
  vm.runInContext(read('client/public/group-restore.js'), context);
  vm.runInContext('const groupRestore = window.ClowderGroupRestore;' + UPDATE
    + ['zhError', 'visibleError', 'apiFetch', 'sessionFetch', 'api', 'sessionJson', 'refreshStatus', 'followPanelCat', 'refreshRestored', 'forgetOwner', 'showLogin', 'ownerSession', 'selectBot', 'selectGroup', 'botCatId', 'openSettings'].map(fn).join('')
    + LOGIN + RESTORE_INIT, context);
  const logins: boolean[] = [];
  const showLogin = context.showLogin;
  context.showLogin = (expired = false) => { logins.push(expired); return showLogin(expired); };
  const q = (sel: string) => doc.querySelector(sel);
  const reads = () => asks.filter(a => a.path === '/xbot-api/groups/deleted');
  // The sidebar's lists, read again after 找回 (refreshRestored).
  const lists = () => asks.filter(a => a.path === '/xbot-api/bots' || a.path === '/xbot-api/groups');
  const last = () => asks.at(-1)!;
  return {
    doc, context, asks, log, logins, composer, listDrafts, session, updateBtn, label, page, pane, theme, select, close,
    reads, lists, last,
    run: (code: string) => vm.runInContext(code, context),
    sec: () => q('.gr-sec')!, list: () => q('.gr-list')!, errRow: () => q('.gr-err-row')!, err: () => q('.gr-err')!, retry: () => q('.gr-retry')!,
    said: () => q('.gr-said')!, voice: () => q('.gr-voice')!,
    rows: () => doc.querySelectorAll('.gr-row'), btns: () => doc.querySelectorAll('.gr-btn'),
    btn: (name: string) => doc.querySelectorAll('.gr-btn').find(b => b.getAttribute('aria-label') === '找回「' + name + '」' || b.getAttribute('aria-label') === '正在找回「' + name + '」…')!,
    session_: async (data: Any) => { await context.ownerSession(data); await settle(); },
    // GET /xbot-api/bots/status, answered with this build.
    status: async (build?: unknown) => {
      const p = context.refreshStatus();
      await settle();
      await last().answer(200, { bots: [], groups: [], others: [], ...(build === undefined ? {} : { build_id: build }) });
      await p;
    },
    open: async (section = 'general', o: Any = {}) => { await context.openSettings(section, o); await settle(); },
    // 设置 → 通用 opened and its read answered.
    general: async (status: number, body?: unknown) => {
      await context.openSettings('general');
      await settle();
      await last().answer(status, body);
    },
    forget: () => context.forgetOwner(),
    request: (path: string) => context.apiFetch(path, {}),
    ready: () => vm.runInContext('webUpdateReady', context) as boolean,
    initial: () => vm.runInContext('initialBuildId', context) as string,
  };
}
const busy = (b: El) => [b.getAttribute('aria-disabled'), b.getAttribute('aria-busy')];

// ================================================================ T-36 刷新更新
test('刷新更新: the first build_id heard is the page\'s own; the same one again changes nothing, a different one offers 刷新更新 on #update and it stays offered; nothing reloads by itself', async () => {
  const s = shell();
  await s.session_({ authed: true, owner: 'local', owner_name: '你', build_id: 'aaa111aaa111' });
  assert.equal(s.initial(), 'aaa111aaa111', 'the session sets it');
  assert.equal(s.updateBtn.hidden, true);
  await s.status('aaa111aaa111');
  await s.status(undefined);
  await s.status('');
  await s.status(42);
  assert.equal(s.updateBtn.hidden, true, 'the same build, or none said, offers nothing');
  assert.equal(s.ready(), false);
  await s.status('bbb222bbb222');
  assert.equal(s.ready(), true);
  assert.equal(s.updateBtn.hidden, false);
  assert.equal(text(s.label), '刷新更新');
  assert.equal(s.updateBtn.dataset.tip, '页面有新版本，点一下刷新');
  assert.equal(s.updateBtn.getAttribute('aria-label'), '页面有新版本，点一下刷新');
  // Back to the first build (or another one): still offered until the page reloads.
  await s.status('aaa111aaa111');
  await s.status('ccc333ccc333');
  assert.equal(s.updateBtn.hidden, false);
  assert.equal(text(s.label), '刷新更新');
  assert.equal(s.initial(), 'aaa111aaa111');
  assert.ok(!s.log.includes('reload'), 'never reloads without a click');
  // A status read is the first to say it (no build on the session): it sets the page's build.
  const t = shell();
  await t.session_({ authed: true, owner_name: '你' });
  assert.equal(t.initial(), '');
  await t.status('x1');
  assert.equal(t.initial(), 'x1');
  assert.equal(t.updateBtn.hidden, true);
  await t.status('x2');
  assert.equal(t.updateBtn.hidden, false);
  // The sign-in form (#login-code) reads the session and its build before the app shows.
  const l = shell();
  l.doc.getElementById('login-form')!.dispatch('submit', { preventDefault() {} });
  await settle();
  assert.equal(l.asks[0]!.path, '/xbot-api/login');
  await l.asks[0]!.answer(200, { owner: 'local', owner_name: '你' });
  assert.equal(l.asks[1]!.path, '/xbot-api/session');
  await l.asks[1]!.answer(200, { authed: true, owner_name: '你', build_id: 'L1' });
  assert.equal(l.initial(), 'L1');
  await l.status('L2');
  assert.equal(text(l.label), '刷新更新');
  // Signed out (authed false): no build is taken from it.
  const n = shell();
  await n.session_({ authed: false, build_id: 'zzz' });
  assert.equal(n.initial(), '');
});

test('the desktop installer\'s offer comes first: 更新到 / 下载新版 while it is ready or manual, its own click; 刷新更新 again once it is not', async () => {
  const s = shell();
  await s.status('a');
  await s.status('b');
  assert.equal(text(s.label), '刷新更新');
  s.run('paintUpdate({ state: "ready", latest: "v2.1.0" })');
  assert.deepEqual([s.updateBtn.hidden, text(s.label), s.updateBtn.dataset.tip], [false, '更新到 2.1.0', '新版本已下载，点一下重启并更新']);
  // Its click installs, as before: no reload, no draft kept.
  s.context.state.sel = { type: 'bot', id: '宪宪' };
  s.composer.text = '写了一半';
  s.updateBtn.click();
  await settle();
  assert.deepEqual([s.last().method, s.last().path], ['POST', '/xbot-api/update/install']);
  await s.last().answer(200, { status: 'ok' });
  assert.ok(!s.log.includes('reload'));
  assert.equal(s.session.getItem(KEY), null);
  assert.ok(s.log.includes('waitForRestart:v2.1.0'));
  const m = shell();
  await m.status('a');
  await m.status('b');
  m.run('paintUpdate({ state: "manual", latest: "v2.1.0" })');
  assert.deepEqual([m.updateBtn.hidden, text(m.label), m.updateBtn.getAttribute('aria-label')], [false, '下载新版', '这台电脑用安装包更新，点一下下载']);
  m.run('paintUpdate({ state: "downloading", latest: "v2.1.0" })');
  assert.deepEqual([m.updateBtn.hidden, text(m.label), m.updateBtn.getAttribute('aria-label')], [false, '刷新更新', '页面有新版本，点一下刷新']);
  // No newer page and no installer offer: nothing, as before.
  const n = shell();
  n.run('paintUpdate({ state: "", latest: "" })');
  assert.equal(n.updateBtn.hidden, true);
  n.updateBtn.click();
  await settle();
  assert.equal(n.asks.length, 0);
  assert.ok(!n.log.includes('reload'));
});

test('clicking 刷新更新 keeps the open chat\'s unsent words for the reload, by chat ({type, id}), then reloads; nothing is kept when there is nothing to keep', async () => {
  const s = shell();
  await s.status('a');
  await s.status('b');
  s.context.state.sel = { type: 'group', id: 'g-1' };
  s.composer.text = '还没发出去的话\n第二行';
  s.updateBtn.click();
  await settle();
  assert.deepEqual(JSON.parse(s.session.getItem(KEY)!), { type: 'group', id: 'g-1', text: '还没发出去的话\n第二行' });
  assert.deepEqual(s.log.filter(l => l === 'reload'), ['reload']);
  assert.equal(s.asks.length, 2, 'no request of its own');
  const cases: Array<[string, (t: ReturnType<typeof shell>) => void]> = [
    ['an empty composer', t => { t.context.state.sel = { type: 'bot', id: '宪宪' }; t.composer.text = ''; }],
    ['only spaces', t => { t.context.state.sel = { type: 'bot', id: '宪宪' }; t.composer.text = '  \n '; }],
    ['no chat open', t => { t.context.state.sel = null; t.composer.text = '字'; }],
    ['two cats\' exchange (no composer)', t => { t.context.state.sel = { type: 'bot', id: '宪宪' }; t.context.state.peer = { bot: '砚砚' }; t.composer.text = '字'; }],
  ];
  for (const [what, set] of cases) {
    const t = shell();
    await t.status('a');
    await t.status('b');
    set(t);
    t.updateBtn.click();
    await settle();
    assert.equal(t.session.getItem(KEY), null, what);
    assert.ok(t.log.includes('reload'), what + ': still reloads');
  }
  // Storage that refuses: the reload still happens.
  const r = shell();
  await r.status('a');
  await r.status('b');
  r.context.state.sel = { type: 'bot', id: '宪宪' };
  r.composer.text = '字';
  r.context.sessionStorage = { getItem: () => null, setItem: () => { throw new Error('quota'); }, removeItem() {} };
  r.updateBtn.click();
  await settle();
  assert.ok(r.log.includes('reload'));
});

test('after the reload, opening the chat the words were kept for gives them back once, into an empty composer; another chat leaves them waiting; chat-list.js\'s own draft is never doubled', async () => {
  const g = shell({ store: { [KEY]: JSON.stringify({ type: 'group', id: 'g-1', text: '群里写了一半' }) } });
  await g.context.selectBot('宪宪');
  assert.ok(g.session.getItem(KEY), 'another chat: still waiting');
  assert.equal(g.composer.text, '');
  await g.context.selectGroup('g-1');
  assert.equal(g.composer.text, '群里写了一半');
  assert.equal(g.session.getItem(KEY), null, 'given back once');
  assert.equal(g.log.at(-1), 'syncComposer');
  await g.context.selectBot('宪宪');
  await g.context.selectGroup('g-1');
  assert.equal(g.composer.text, '', 'not again');
  // A cat, by name.
  const b = shell({ store: { [KEY]: JSON.stringify({ type: 'bot', id: '砚砚', text: '给砚砚的话' }) } });
  await b.context.selectGroup('砚砚');
  assert.ok(b.session.getItem(KEY), 'a group with the same id is not that cat');
  await b.context.selectBot('砚砚');
  assert.equal(b.composer.text, '给砚砚的话');
  assert.equal(b.session.getItem(KEY), null);
  // chat-list.js put the same words back already (its pagehide save): the composer keeps them, once.
  const d = shell({ store: { [KEY]: JSON.stringify({ type: 'bot', id: '宪宪', text: '同一段话' }) } });
  d.listDrafts['bot:宪宪'] = '同一段话';
  await d.context.selectBot('宪宪');
  assert.equal(d.composer.text, '同一段话');
  assert.ok(!d.log.some(l => l.startsWith('composerSet')));
  assert.equal(d.session.getItem(KEY), null, 'the key goes anyway');
  // The old per-chat key of a send that failed while signed out (xbot-draft:) still comes back first.
  const x = shell({ store: { 'xbot-draft:group:g-1': '旧的', [KEY]: JSON.stringify({ type: 'group', id: 'g-1', text: '新的' }) } });
  await x.context.selectGroup('g-1');
  assert.equal(x.composer.text, '旧的');
  assert.equal(x.session.getItem(KEY), null);
  // Anything unreadable is ignored, never thrown.
  for (const bad of ['not json', '{"type":"bot","id":"宪宪","text":""}', '{"type":"cat","id":"宪宪","text":"x"}', '{"type":"bot","text":"x"}', 'null']) {
    const u = shell({ store: { [KEY]: bad } });
    await u.context.selectBot('宪宪');
    assert.equal(u.composer.text, '', bad);
  }
  const t = shell();
  t.context.sessionStorage = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); }, removeItem: () => { throw new Error('denied'); } };
  await t.context.selectBot('宪宪');
  await t.context.selectGroup('g-1');
});

test('signing out (forgetOwner, showLogin) takes 刷新更新 down with the session; the page keeps the build it was loaded from, so the next sign-in offers it again when the server has moved on', async () => {
  for (const [what, end] of [
    ['forgetOwner', (s: ReturnType<typeof shell>) => s.forget()],
    ['showLogin', (s: ReturnType<typeof shell>) => s.context.showLogin(true)],
  ] as const) {
    const s = shell();
    await s.session_({ authed: true, owner_name: '你', build_id: 'a' });
    await s.status('b');
    assert.equal(s.updateBtn.hidden, false, what);
    end(s);
    assert.equal(s.ready(), false, what);
    assert.equal(s.updateBtn.hidden, true, what);
    assert.equal(s.initial(), 'a', what + ': this page is still the one built as a');
    // Signed in again on a server that serves b: offered at once.
    await s.session_({ authed: true, owner_name: '你', build_id: 'b' });
    assert.equal(s.updateBtn.hidden, false, what);
    assert.equal(text(s.label), '刷新更新', what);
    // …and not when the server is back on this page's build.
    const r = shell();
    await r.session_({ authed: true, owner_name: '你', build_id: 'a' });
    await r.status('b');
    end(r);
    await r.session_({ authed: true, owner_name: '你', build_id: 'a' });
    assert.equal(r.updateBtn.hidden, true, what);
  }
});

// app.js's own boot and the reload draft's helpers, with what boot reaches stubbed (as tests/chat-link.test.ts does).
function booting(store: Record<string, string>, more: { link?: boolean; bots?: Any[] } = {}) {
  const calls: string[] = [];
  const session = storage(store);
  const state: Any = { bots: more.bots ?? [{ name: '宪宪' }, { name: '砚砚', primary: true }], groups: [{ id: 'g-1', name: '晨读' }], sel: null };
  const ctx: Any = vm.createContext({
    state, session, sessionStorage: session, calls, Promise,
    refreshLists: async () => {}, refreshStatus: async () => {}, refreshNotes: async () => {}, refreshUpdate: async () => {}, renderMe() {},
    openLinked: () => (more.link && !calls.includes('link') ? (calls.push('link'), Promise.resolve()) : null),
    selectBot: async (name: string) => { calls.push('selectBot:' + name); state.sel = { type: 'bot', id: name }; },
    selectGroup: async (id: string) => { calls.push('selectGroup:' + id); state.sel = { type: 'group', id }; },
    showNoChat: () => calls.push('showNoChat'), syncPanelDefault: () => calls.push('syncPanelDefault'), linkReady: false,
  });
  vm.runInContext(piece(/\n {2}const RELOAD_DRAFT = [^\n]+\n/, 'RELOAD_DRAFT') + ['reloadDraft', 'dropReloadDraft', 'reloadChat', 'botCatId', 'boot'].map(fn).join(''), ctx);
  return ctx;
}

test('boot: a reload by 刷新更新 opens the chat its words were kept for (a group too), not the remembered cat; a link still wins; a key for a chat that is gone does not stay behind', async () => {
  const group = JSON.stringify({ type: 'group', id: 'g-1', text: '群里写了一半' });
  const g = booting({ 'xbot-selected-bot': '宪宪', [KEY]: group });
  await g.boot();
  assert.deepEqual(g.calls, ['selectGroup:g-1', 'syncPanelDefault']);
  assert.equal(g.session.getItem(KEY), group, 'left for selectGroup, which gives the words back');
  const b = booting({ 'xbot-selected-bot': '宪宪', [KEY]: JSON.stringify({ type: 'bot', id: '砚砚', text: '话' }) });
  await b.boot();
  assert.deepEqual(b.calls, ['selectBot:砚砚', 'syncPanelDefault']);
  // The group (or cat) is gone: the key goes, and boot opens the remembered cat as before.
  for (const gone of [JSON.stringify({ type: 'group', id: 'g-gone', text: '话' }), JSON.stringify({ type: 'bot', id: '没有这只猫', text: '话' }), 'not json', JSON.stringify({ type: 'bot', id: '宪宪', text: '' })]) {
    const s = booting({ 'xbot-selected-bot': '宪宪', [KEY]: gone });
    await s.boot();
    assert.deepEqual(s.calls, ['selectBot:宪宪', 'syncPanelDefault'], gone);
    assert.equal(s.session.getItem(KEY), null, gone);
  }
  // A link to a chat (/#chat=…) opens that chat; the key waits for its own chat to open.
  const l = booting({ [KEY]: group }, { link: true });
  await l.boot();
  assert.deepEqual(l.calls, ['link']);
  assert.equal(l.session.getItem(KEY), group);
  // No key: as before.
  const p = booting({});
  await p.boot();
  assert.deepEqual(p.calls, ['selectBot:砚砚', 'syncPanelDefault']);
});

// Round 2 finding 4: a cat's words are kept by its native id as well as its name.
const CATS = [{ name: '宪宪', native_id: 'cat-1' }, { name: '砚砚', native_id: 'cat-2', primary: true }];
// 刷新更新 clicked in 砚砚's chat (cat-2) with unsent words: the key the reload leaves.
async function keptFor砚砚() {
  const s = shell();
  s.context.state.bots = CATS.map(b => ({ ...b }));
  await s.status('a');
  await s.status('b');
  s.context.state.sel = { type: 'bot', id: '砚砚' };
  s.composer.text = '给砚砚的话';
  s.updateBtn.click();
  await settle();
  assert.ok(s.log.includes('reload'));
  const kept = s.session.getItem(KEY)!;
  assert.deepEqual(JSON.parse(kept), { type: 'bot', id: '砚砚', nativeId: 'cat-2', text: '给砚砚的话' });
  return kept;
}

test('砚砚 deleted and a new cat named 砚砚 made before the reload: boot does not open the new cat for the old words, and opening it never gives them; the key goes', async () => {
  const kept = await keptFor砚砚();
  // The new 砚砚 is another cat (cat-9).
  const bots = [{ name: '宪宪', native_id: 'cat-1' }, { name: '砚砚', native_id: 'cat-9', primary: true }];
  const b = booting({ 'xbot-selected-bot': '宪宪', [KEY]: kept }, { bots });
  await b.boot();
  assert.deepEqual(b.calls, ['selectBot:宪宪', 'syncPanelDefault'], 'the remembered cat, as for a chat that is gone');
  assert.equal(b.session.getItem(KEY), null, 'the key does not stay behind');
  // A link (/#chat=砚砚) opened the new cat before boot could look: it never gets the words, and the key goes with it.
  const s = shell({ store: { [KEY]: kept } });
  s.context.state.bots = bots;
  await s.context.selectBot('宪宪');
  assert.equal(s.composer.text, '');
  assert.equal(s.session.getItem(KEY), kept, 'another cat (another name): still waiting');
  await s.context.selectBot('砚砚');
  assert.equal(s.composer.text, '', 'not into the cat that took the name');
  assert.ok(!s.log.some(l => l.startsWith('composerSet')));
  assert.equal(s.session.getItem(KEY), null, 'the stale key goes, so it can never come back later');
  await s.context.selectBot('宪宪');
  await s.context.selectBot('砚砚');
  assert.equal(s.composer.text, '');
});

test('砚砚 renamed (same native id) before the reload: boot opens that cat under its new name and it gets its words back; a key from before nativeId still goes by name', async () => {
  const kept = await keptFor砚砚();
  const bots = [{ name: '宪宪', native_id: 'cat-1' }, { name: '小砚', native_id: 'cat-2', primary: true }];
  const b = booting({ 'xbot-selected-bot': '宪宪', [KEY]: kept }, { bots });
  await b.boot();
  assert.deepEqual(b.calls, ['selectBot:小砚', 'syncPanelDefault']);
  assert.equal(b.session.getItem(KEY), kept, 'left for selectBot, which gives the words back');
  const s = shell({ store: { [KEY]: kept } });
  s.context.state.bots = bots;
  await s.context.selectBot('宪宪');
  assert.equal(s.composer.text, '');
  assert.equal(s.session.getItem(KEY), kept);
  await s.context.selectBot('小砚');
  assert.equal(s.composer.text, '给砚砚的话');
  assert.equal(s.session.getItem(KEY), null, 'given back once');
  // A cat with no native id in the list: nothing is added to the key, which goes by name as before.
  const n = shell();
  await n.status('a');
  await n.status('b');
  n.context.state.sel = { type: 'bot', id: '宪宪' };
  n.composer.text = '话';
  n.updateBtn.click();
  await settle();
  assert.deepEqual(JSON.parse(n.session.getItem(KEY)!), { type: 'bot', id: '宪宪', text: '话' });
  const old = JSON.stringify({ type: 'bot', id: '砚砚', text: '旧页面留下的话' });
  const o = booting({ 'xbot-selected-bot': '宪宪', [KEY]: old }, { bots: CATS.map(c => ({ ...c })) });
  await o.boot();
  assert.deepEqual(o.calls, ['selectBot:砚砚', 'syncPanelDefault']);
  const t = shell({ store: { [KEY]: old } });
  t.context.state.bots = CATS.map(c => ({ ...c }));
  await t.context.selectBot('砚砚');
  assert.equal(t.composer.text, '旧页面留下的话');
  // A native id that is not a string is ignored: the key goes by name.
  const w = shell({ store: { [KEY]: JSON.stringify({ type: 'bot', id: '砚砚', nativeId: 7, text: '字' }) } });
  w.context.state.bots = CATS.map(c => ({ ...c }));
  await w.context.selectBot('砚砚');
  assert.equal(w.composer.text, '字');
});

// ================================================================ T-14 已删除的群聊
test('设置 → 通用: nothing is read before 通用 is shown, and nothing in the background; each time 通用 is shown the list is read once; no deleted group, no card', async () => {
  const s = shell();
  await s.session_({ authed: true, owner_name: '你', build_id: 'a' });
  await s.status('a');
  assert.equal(s.reads().length, 0, 'not on boot or with the status');
  // Mounted, hidden, last in the pane under 主题's card; its voice for a screen reader right after it.
  const order = () => s.pane.children.map(n => n.tagName === 'H2' ? 'h2' : n.className);
  assert.deepEqual(order(), ['h2', 'setsec', 'setsec gr-sec', 'visually-hidden gr-voice']);
  assert.equal(s.pane.children[1], s.theme);
  assert.equal(s.sec().hidden, true);
  // A card another module adds later (桌面通知, chat-notify.js) goes above it once 通用 is shown.
  const later = s.doc.createElement('div'); later.className = 'setsec ck-notify'; s.pane.append(later);
  assert.equal(s.voice().getAttribute('role'), 'status');
  // The phone's 设置 home (the section list) and another section read nothing.
  await s.open('general', { home: true });
  await s.open('agents');
  assert.equal(s.reads().length, 0);
  assert.deepEqual(order(), ['h2', 'setsec', 'setsec gr-sec', 'visually-hidden gr-voice', 'setsec ck-notify'], 'not moved before 通用 is shown');
  await s.open('general');
  assert.equal(s.reads().length, 1);
  assert.deepEqual([s.last().method, s.last().opt.credentials], ['GET', 'same-origin']);
  assert.deepEqual(order(), ['h2', 'setsec', 'setsec ck-notify', 'setsec gr-sec', 'visually-hidden gr-voice']);
  // Shown again while the read is on its way: no second read.
  await s.open('general');
  assert.equal(s.reads().length, 1);
  await s.last().answer(200, { groups: [] });
  assert.equal(s.sec().hidden, true, 'no deleted group: no card, nothing said');
  assert.equal(s.rows().length, 0);
  // Shown again: read again.
  await s.general(200, { groups: [] });
  assert.equal(s.reads().length, 2);
  assert.equal(s.sec().hidden, true);
});

test('deleted groups: a card headed 已删除的群聊, one row each in the server\'s order — the group\'s face as the sidebar draws it, its name, 找回 at the end; no id, time or caption', async () => {
  const s = shell();
  await s.general(200, { groups: GROUPS });
  const sec = s.sec();
  assert.equal(sec.hidden, false);
  assert.deepEqual(sec.children.map(n => n.tagName === 'H4' ? 'h4:' + text(n) : n.className), ['h4:已删除的群聊', 'setrows gr-list', 'gr-err-row', 'error gr-said']);
  assert.equal(s.list().hidden, false);
  assert.deepEqual(s.rows().map(r => r.className), ['setrow gr-row', 'setrow gr-row', 'setrow gr-row']);
  const [first, second] = s.rows();
  assert.deepEqual(first!.children.map(n => n.className), ['avatar group gr-face', 'tx', 'btn gr-btn']);
  const face = first!.children[0]!;
  assert.deepEqual(face.children.map(c => c.dataset.cat), ['宪宪', '砚砚'], 'stacked from its members');
  assert.equal(face.dataset.tipName, '', 'no tooltip: the name is beside it');
  assert.equal(second!.children[0]!.children.length, 3);
  assert.deepEqual(s.rows().map(r => text(r.querySelector('.gr-name'))), ['设计组', '群聊', '读书会'], 'a group without a name is 群聊');
  assert.equal(first!.querySelector('.tx b')!.className, 'gr-name');
  assert.deepEqual(s.btns().map(b => [b.tagName, b.type, text(b), b.getAttribute('aria-label')]),
    [['BUTTON', 'button', '找回', '找回「设计组」'], ['BUTTON', 'button', '找回', '找回「群聊」'], ['BUTTON', 'button', '找回', '找回「读书会」']]);
  // What is on screen: the heading and the rows (the failure line and what was said are hidden).
  const all = sec.children.filter(n => !n.hidden).map(text).join('');
  for (const hidden of ['thread', '2026', 'T08', 'Z']) assert.ok(!text(sec).includes(hidden), hidden + ' is not shown');
  assert.equal(all, '已删除的群聊设计组找回群聊找回读书会找回');
  assert.equal(sec.querySelectorAll('.hint').length, 0, 'no caption');
  assert.ok(sec.querySelectorAll('p').every(p => p.classList.contains('error')), 'the only lines are what failed');
  assert.equal(s.errRow().hidden, true);
  assert.equal(s.said().hidden, true);
  assert.equal(s.said().getAttribute('role'), 'alert');
  // A read that renames a group or drops one keeps the other rows (and focus on them).
  const kept = s.btn('读书会');
  kept.focus();
  await s.general(200, { groups: [{ ...GROUPS[0], name: '设计组二' }, GROUPS[2]] });
  assert.deepEqual(s.rows().map(r => text(r.querySelector('.gr-name'))), ['设计组二', '读书会']);
  assert.equal(s.btn('读书会'), kept);
  assert.equal(s.doc.activeElement, kept);
  assert.equal(s.btns()[0]!.getAttribute('aria-label'), '找回「设计组二」');
  // listOf: each group once, nothing without an id.
  const R = s.context.window.ClowderGroupRestore;
  const listed = R.listOf([GROUPS[0], GROUPS[0], { name: 'x' }, null, { id: '' }, { id: 'y', members: 'no' }]);
  assert.deepEqual(JSON.parse(JSON.stringify(listed)), [{ id: 'thread-1', name: '设计组', members: ['宪宪', '砚砚'] }, { id: 'y', name: '群聊', members: [] }]);
});

test('找回: one POST for that group; on its way the buttons keep focus and do nothing (aria-disabled), the pressed one says 正在找回…; the row goes only once the server has it back, the sidebar reads its lists again, focus moves to the row that takes its place', async () => {
  const s = shell();
  await s.general(200, { groups: GROUPS });
  const b1 = s.btn('群聊');
  b1.focus();
  b1.click();
  await settle();
  assert.deepEqual([s.last().method, s.last().path, s.last().opt.credentials], ['POST', '/xbot-api/groups/thread%2F2/restore', 'same-origin']);
  const posts = () => s.asks.filter(a => a.method === 'POST').length;
  assert.equal(text(b1), '正在找回…');
  assert.equal(b1.getAttribute('aria-label'), '正在找回「群聊」…');
  assert.deepEqual(busy(b1), ['true', 'true']);
  assert.deepEqual(busy(s.btn('设计组')), ['true', null]);
  assert.equal(b1.disabled, false, 'never disabled: a disabled focused button drops focus');
  assert.equal(s.doc.activeElement, b1);
  // Pressed again, another row pressed, 通用 shown again: nothing more is sent.
  b1.click();
  s.btn('设计组').click();
  await s.open('general');
  assert.equal(posts(), 1);
  assert.equal(s.reads().length, 1);
  assert.equal(s.rows().length, 3, 'still there until the server answers');
  assert.equal(s.lists().length, 0);
  await s.last().answer(200, ok(GROUPS[1]));
  assert.deepEqual(s.rows().map(r => text(r.querySelector('.gr-name'))), ['设计组', '读书会']);
  assert.deepEqual(s.lists().map(a => [a.method, a.path, a.opt.credentials]), [['GET', '/xbot-api/bots', 'same-origin'], ['GET', '/xbot-api/groups', 'same-origin']], 'the sidebar reads its lists again, both at once');
  assert.ok(!s.log.includes('refreshLists'), 'not with the poll\'s unguarded read');
  assert.equal(s.doc.activeElement, s.btn('读书会'), 'focus on the row that took its place');
  assert.equal(text(s.voice()), '已找回「群聊」');
  assert.deepEqual(s.btns().map(busy), [[null, null], [null, null]]);
  assert.ok(s.said().hidden);
  // The last row: focus moves to the row before.
  s.btn('读书会').click();
  await settle();
  await s.last().answer(200, ok(GROUPS[2]));
  assert.equal(s.doc.activeElement, s.btn('设计组'));
  assert.equal(text(s.voice()), '已找回「读书会」');
  // The only row: the card goes, focus to 主题.
  s.btn('设计组').click();
  await settle();
  await s.last().answer(200, ok(GROUPS[0]));
  assert.equal(s.sec().hidden, true);
  assert.equal(s.rows().length, 0);
  assert.equal(s.doc.activeElement, s.select, 'focus never drops to the page');
  assert.equal(text(s.voice()), '已找回「设计组」');
  assert.equal(s.voice().isConnected, true, 'said outside the card that went');
  // 主题 unavailable: 设置's close button.
  const c = shell();
  await c.general(200, { groups: [GROUPS[0]] });
  c.select.hidden = true;
  c.btn('设计组').focus();
  c.btn('设计组').click();
  await settle();
  await c.last().answer(200, ok(GROUPS[0]));
  assert.equal(c.doc.activeElement, c.close);
  // Focus elsewhere meanwhile (the owner moved on) stays where it is.
  const o = shell();
  await o.general(200, { groups: GROUPS });
  o.btn('设计组').click();
  o.close.focus();
  await settle();
  await o.last().answer(200, ok(GROUPS[0]));
  assert.equal(o.doc.activeElement, o.close);
  // Two groups of one name, found one after the other: said both times.
  const t = shell();
  await t.general(200, { groups: [GROUPS[0], { ...GROUPS[2], name: '设计组' }] });
  t.btns()[0]!.click();
  await settle();
  await t.last().answer(200, ok(GROUPS[0]));
  const once = t.voice().textContent;
  t.btns()[0]!.click();
  await settle();
  await t.last().answer(200, ok({ ...GROUPS[2], name: '设计组' }));
  assert.notEqual(t.voice().textContent, once);
  assert.equal(t.voice().textContent.replace(String.fromCharCode(0x200b), ''), once);
});

test('a refusal leaves the row as it was, focus on its button, and says why under the card: the server\'s own words, no connection and server trouble as the shell says them; the next 找回 clears it', async () => {
  const cases: Array<[string, (a: Ask) => Promise<void>, string]> = [
    ['404', a => a.answer(404, { error: '找不到这个已删除的群聊' }), '没找回「设计组」：找不到这个已删除的群聊。'],
    ['502 not confirmed', a => a.answer(502, { error: '没能确认群聊是否已找回，请刷新后查看' }), '没找回「设计组」：没能确认群聊是否已找回，请刷新后查看。'],
    ['500 without words', a => a.answer(500, 'Internal Server Error'), '没找回「设计组」：服务出了点问题，请稍后再试。'],
    ['400 in English', a => a.answer(400, { error: 'bad request' }), '没找回「设计组」：出错了。'],
    ['no connection', a => a.fail(), '没找回「设计组」：连不上 clowder-bot。'],
    ['200 without the group', a => a.answer(200, { status: 'ok' }), '没找回「设计组」：操作失败，稍后再试。'],
    ['200 with another group', a => a.answer(200, ok(GROUPS[2])), '没找回「设计组」：操作失败，稍后再试。'],
  ];
  for (const [what, end, said] of cases) {
    const s = shell();
    await s.general(200, { groups: GROUPS });
    const b = s.btn('设计组');
    b.focus();
    b.click();
    await settle();
    await end(s.last());
    assert.equal(s.rows().length, 3, what + ': the row stays');
    assert.equal(s.btn('设计组'), b, what);
    assert.deepEqual([text(b), b.getAttribute('aria-label')], ['找回', '找回「设计组」'], what);
    assert.deepEqual(s.btns().map(busy), [[null, null], [null, null], [null, null]], what);
    assert.equal(s.doc.activeElement, b, what + ': focus stays');
    assert.equal(text(s.said()), said, what);
    assert.equal(s.said().hidden, false, what);
    assert.equal(s.lists().length, 0, what);
    assert.equal(text(s.voice()), '', what);
    // Again: what was said goes while it is on its way.
    b.click();
    await settle();
    assert.equal(s.said().hidden, true, what);
    await s.last().answer(200, ok(GROUPS[0]));
    assert.equal(s.rows().length, 2, what);
  }
});

test('a list that could not be read is not taken for an empty one: one line under 已删除的群聊 with 重试, which keeps focus while it reads again; rows already shown stay', async () => {
  const s = shell();
  await s.general(500, { error: 'boom' });
  assert.equal(s.sec().hidden, false);
  assert.equal(s.list().hidden, true, 'no rows, and no empty card for them');
  assert.equal(s.errRow().hidden, false);
  assert.deepEqual(s.errRow().children.map(n => n.className), ['error gr-err', 'btn gr-retry']);
  assert.equal(s.err().getAttribute('role'), 'alert');
  assert.equal(text(s.err()), '没加载出来：服务出了点问题，请稍后再试。');
  assert.deepEqual([s.retry().type, text(s.retry())], ['button', '重试']);
  assert.equal(text(s.sec()), '已删除的群聊没加载出来：服务出了点问题，请稍后再试。重试');
  // 重试: read again; on its way it says so, keeps focus, and a second press does nothing.
  s.retry().focus();
  s.retry().click();
  await settle();
  assert.equal(s.reads().length, 2);
  assert.deepEqual([text(s.retry()), ...busy(s.retry())], ['正在重试…', 'true', 'true']);
  assert.equal(text(s.err()), '', 'cleared, so the next failure is said again');
  assert.equal(s.doc.activeElement, s.retry());
  s.retry().click();
  await settle();
  assert.equal(s.reads().length, 2);
  // Fails again (no connection): said again, focus stays.
  await s.last().fail();
  assert.equal(text(s.err()), '没加载出来：连不上 clowder-bot。');
  assert.deepEqual([text(s.retry()), ...busy(s.retry())], ['重试', null, null]);
  assert.equal(s.doc.activeElement, s.retry());
  // Read: the line goes, the rows come, focus to the first 找回.
  s.retry().click();
  await settle();
  await s.last().answer(200, { groups: GROUPS.slice(0, 2) });
  assert.equal(s.errRow().hidden, true);
  assert.equal(s.rows().length, 2);
  assert.equal(s.doc.activeElement, s.btn('设计组'));
  // A later read fails: the rows stay, the line comes under them; 找回 still works.
  await s.general(503, { error: 'down' });
  assert.equal(s.rows().length, 2);
  assert.equal(s.errRow().hidden, false);
  // An answer that is not a list is a failure too.
  const w = shell();
  await w.general(200, { nope: true });
  assert.equal(text(w.err()), '没加载出来：操作失败，稍后再试。');
  // 重试 finds nothing deleted: the card goes, focus to 主题.
  w.retry().focus();
  w.retry().click();
  await settle();
  await w.last().answer(200, { groups: [] });
  assert.equal(w.sec().hidden, true);
  assert.equal(w.doc.activeElement, w.select);
  // A 找回 on its way: 重试 does nothing (the row is about to change).
  const r = shell();
  await r.general(200, { groups: GROUPS });
  await r.general(500);
  r.btn('设计组').click();
  await settle();
  assert.equal(r.retry().getAttribute('aria-disabled'), 'true');
  r.retry().click();
  await settle();
  assert.equal(r.reads().length, 2);
  // A read on its way when a 找回 answers: the row it found back does not return with the older read.
  const o = shell();
  await o.general(200, { groups: GROUPS });
  await o.open('general');
  const reading = o.last();
  o.btn('设计组').click();
  await settle();
  await o.last().answer(200, ok(GROUPS[0]));
  await reading.answer(200, { groups: GROUPS });
  assert.deepEqual(o.rows().map(r => text(r.querySelector('.gr-name'))), ['群聊', '读书会']);
});

test('signing out (forgetOwner, showLogin) clears the card and drops an answer still on its way; a 401 from before never signs the next sign-in out; a 401 now signs out as anywhere else', async () => {
  for (const [what, end] of [
    ['forgetOwner', (s: ReturnType<typeof shell>) => { s.forget(); s.context.authenticated = false; }],
    ['showLogin', (s: ReturnType<typeof shell>) => s.context.showLogin(true)],
  ] as const) {
    const s = shell();
    await s.general(200, { groups: GROUPS });
    s.btn('设计组').click();
    await settle();
    const pending = s.last();
    end(s);
    assert.equal(s.sec().hidden, true, what);
    assert.equal(s.rows().length, 0, what);
    await s.session_({ authed: true, owner_name: '你' });
    await pending.answer(200, ok(GROUPS[0]));
    assert.equal(s.lists().length, 0, what + ': the late answer is dropped');
    assert.equal(s.sec().hidden, true, what);
    assert.equal(text(s.voice()), '', what);
    // A refusal from before is not said either, nor a stale read drawn.
    const t = shell();
    await t.general(200, { groups: GROUPS });
    await t.open('general');
    const read = t.last();
    end(t);
    await t.session_({ authed: true, owner_name: '你' });
    await read.answer(200, { groups: GROUPS });
    assert.equal(t.sec().hidden, true, what + ': a read from before is not drawn');
    // The next sign-in reads its own list when 通用 is shown.
    await t.general(200, { groups: [GROUPS[2]] });
    assert.deepEqual(t.rows().map(r => text(r.querySelector('.gr-name'))), ['读书会'], what);
  }
  // The session expired meanwhile (a 401 elsewhere), and the restore sent before answers 401 after the next sign-in: no second sign-out.
  const s = shell();
  await s.general(200, { groups: GROUPS });
  s.btn('设计组').click();
  await settle();
  const old = s.last();
  const other = s.request('/xbot-api/status');
  await s.last().answer(401, { error: 'unauthorized' });
  await other;
  assert.deepEqual(s.logins, [true]);
  await s.session_({ authed: true, owner_name: '你' });
  await old.answer(401, { error: 'unauthorized' });
  assert.deepEqual(s.logins, [true], 'the old 401 answers to no one');
  assert.equal(s.context.authenticated, true);
  // This session's own 401 signs out, and clears the card.
  await s.general(200, { groups: GROUPS });
  s.btn('设计组').click();
  await settle();
  await s.last().answer(401, { error: 'unauthorized' });
  assert.deepEqual(s.logins, [true, true]);
  assert.equal(s.sec().hidden, true);
  assert.ok(s.said().hidden, 'nothing said to the sign-in page');
});

// ================================================================ review round 1 (item 72)
// Both ways out, as app.js has them: forgetOwner (with the account's signedOut, which also clears authenticated) and showLogin.
const ENDS = [
  ['forgetOwner', (s: ReturnType<typeof shell>) => { s.forget(); s.context.authenticated = false; }],
  ['showLogin', (s: ReturnType<typeof shell>) => s.context.showLogin(true)],
] as const;
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
const names = (s: ReturnType<typeof shell>) => s.rows().map(r => text(r.querySelector('.gr-name')));
// A group restored, so that refreshRestored's two reads are on their way.
async function restoredOne(s: ReturnType<typeof shell>) {
  await s.general(200, { groups: GROUPS });
  s.btn('设计组').click();
  await settle();
  await s.last().answer(200, ok(GROUPS[0]));
  const lists = s.lists();
  assert.deepEqual(lists.map(a => a.path), ['/xbot-api/bots', '/xbot-api/groups']);
  return { bots: lists[0]!, groups: lists[1]! };
}
const OLD_BOTS = { bots: [{ name: '旧猫' }] };
const OLD_GROUPS = { folders: [{ id: 'f-old', name: '旧的' }], groups: [{ id: 'g-old', name: '旧群', members: ['旧猫'] }] };
const NEW = { bots: [{ name: '新猫' }], folders: [{ id: 'f-new', name: '新的' }], groups: [{ id: 'g-new', name: '新群', members: ['新猫'] }] };
const sidebarOf = (s: ReturnType<typeof shell>) => plain({ bots: s.context.state.bots, folders: s.context.state.folders, groups: s.context.state.groups });
const drew = (s: ReturnType<typeof shell>) => s.log.filter(l => ['refreshBotFaces', 'syncNoChat', 'paintPanel', 'refreshLists'].includes(l));

test('after 找回 the sidebar reads its lists as the session\'s own requests: both at once, drawn once both are read (an open group drawer too); a 401 now signs out as anywhere else', async () => {
  const s = shell();
  const { bots, groups } = await restoredOne(s);
  s.context.state.sel = { type: 'group', id: 'thread-1' };
  s.context.panel.classList.add('open');
  await groups.answer(200, { folders: [{ id: 'f-1', name: '工作' }], groups: [{ id: 'thread-1', name: '设计组', members: ['宪宪', '砚砚'] }] });
  assert.deepEqual(drew(s), [], 'not drawn until both are read');
  await bots.answer(200, { bots: [{ name: '宪宪' }, { name: '砚砚' }] });
  assert.deepEqual(sidebarOf(s), { bots: [{ name: '宪宪' }, { name: '砚砚' }], folders: [{ id: 'f-1', name: '工作' }], groups: [{ id: 'thread-1', name: '设计组', members: ['宪宪', '砚砚'] }] });
  assert.deepEqual(drew(s), ['refreshBotFaces', 'syncNoChat', 'paintPanel'], 'drawn as refreshLists draws them, never through it');
  // A list that could not be read leaves the sidebar as it was, and nothing is said.
  const f = shell();
  const was = sidebarOf(f);
  const two = await restoredOne(f);
  await two.bots.answer(200, OLD_BOTS);
  await two.groups.answer(503, { error: 'down' });
  assert.deepEqual(sidebarOf(f), was);
  assert.deepEqual(drew(f), []);
  assert.deepEqual(f.logins, []);
  assert.equal(text(f.said()), '', 'the group is back: 找回 has nothing to take back');
  // This session's own 401 signs out, once.
  const u = shell();
  const own = await restoredOne(u);
  await own.bots.answer(401, { error: 'unauthorized' });
  assert.deepEqual(u.logins, [true]);
  await own.groups.answer(401, { error: 'unauthorized' });
  assert.deepEqual(u.logins, [true], 'the other read belongs to the session that just ended');
  assert.deepEqual(drew(u), []);
});

test('after 找回, lists read before signing out (forgetOwner, showLogin) answer to no one: a 401 never signs the next sign-in out and a 200 never draws over its lists, also when the answer is read only after signing in again', async () => {
  for (const [what, end] of ENDS) {
    for (const [how, give] of [
      ['401', (a: Ask) => a.answer(401, { error: 'unauthorized' })],
      ['200', (a: Ask) => a.answer(200, a.path === '/xbot-api/bots' ? OLD_BOTS : OLD_GROUPS)],
    ] as const) {
      const label = what + ', ' + how;
      const s = shell();
      const { bots, groups } = await restoredOne(s);
      end(s);
      const logins = [...s.logins];
      await s.session_({ authed: true, owner_name: '你' });
      assert.equal(s.context.authenticated, true, label);
      // The next sign-in's own lists, as its boot read them.
      Object.assign(s.context.state, plain(NEW));
      await give(bots);
      await give(groups);
      assert.deepEqual(s.logins, logins, label + ': the old answer signs no one out');
      assert.equal(s.context.authenticated, true, label);
      assert.equal(s.context.shell.hidden, false, label);
      assert.deepEqual(sidebarOf(s), NEW, label + ': the next sign-in\'s lists stay');
      assert.deepEqual(drew(s), [], label + ': nothing drawn');
    }
    // One read answered before signing out, the other after: still nothing.
    const h = shell();
    const half = await restoredOne(h);
    await half.bots.answer(200, OLD_BOTS);
    end(h);
    await h.session_({ authed: true, owner_name: '你' });
    Object.assign(h.context.state, plain(NEW));
    await half.groups.answer(200, OLD_GROUPS);
    assert.deepEqual(sidebarOf(h), NEW, what + ': half before');
    assert.deepEqual(drew(h), [], what + ': half before');
    // Both answered while still signed in, but the second's body read only after signing in again:
    // sessionFetch has let both through, and refreshRestored's own check drops them.
    const r = shell();
    const late = await restoredOne(r);
    await late.bots.answer(200, OLD_BOTS);
    let open!: () => void;
    const gate = new Promise<void>(resolve => { open = resolve; });
    await late.groups.respond({ status: 200, ok: true, text: async () => { await gate; return JSON.stringify(OLD_GROUPS); } });
    end(r);
    await r.session_({ authed: true, owner_name: '你' });
    Object.assign(r.context.state, plain(NEW));
    open();
    await settle();
    assert.deepEqual(sidebarOf(r), NEW, what + ': read late');
    assert.deepEqual(drew(r), [], what + ': read late');
  }
});

test('a status read from before signing out (forgetOwner, showLogin) changes nothing after it: 刷新更新 stays withdrawn whatever build it heard, the page\'s own build is never taken from it, and the lists are not said to be fresh or out of date by it', async () => {
  for (const [what, end] of ENDS) {
    const s = shell();
    await s.session_({ authed: true, owner_name: '你', build_id: 'a' });
    await s.status('b');
    assert.equal(s.ready(), true, what);
    const p = s.context.refreshStatus();
    await settle();
    const pending = s.last();
    assert.equal(pending.path, '/xbot-api/bots/status');
    end(s);
    assert.equal(s.ready(), false, what);
    // Signed in again on a server back on this page's build; then the old read answers with the newer one.
    await s.session_({ authed: true, owner_name: '你', build_id: 'a' });
    s.log.length = 0;
    await pending.answer(200, { bots: [{ bot: '宪宪', state: 'running' }], groups: [{ id: 'g-1', thread_id: 'g-1', activity: {} }], others: [{ bot: '砚砚' }], build_id: 'b' });
    await p;
    assert.equal(s.ready(), false, what + ': withdrawReload stands');
    assert.equal(s.updateBtn.hidden, true, what);
    assert.equal(s.initial(), 'a', what);
    assert.deepEqual(plain(s.context.stStatus.map), {}, what + ': its status is not drawn');
    assert.deepEqual(plain(s.context.stStatus.groups), {}, what);
    assert.deepEqual(plain(s.context.state.others), [], what);
    assert.deepEqual(s.log, [], what + ': not said to be fresh, nothing repainted');
    // A failed read from before is not said to the next sign-in either.
    const failed = s.context.refreshStatus().then(() => 'read', () => 'failed');
    await settle();
    const old = s.last();
    end(s);
    await s.session_({ authed: true, owner_name: '你', build_id: 'a' });
    s.log.length = 0;
    await old.fail();
    assert.equal(await failed, 'failed', what);
    assert.deepEqual(s.log, [], what + ': not said to be out of date');
    // The next sign-in's own read still offers a newer build.
    await s.status('c');
    assert.equal(s.ready(), true, what);
    assert.equal(text(s.label), '刷新更新', what);
  }
  // No build heard yet when it was sent: its build never becomes the page's own, whether it lands while
  // signed out or after the next sign-in, so the next sign-in's build is not mistaken for a newer page.
  for (const [when, before] of [['while signed out', true], ['after signing in again', false]] as const) {
    const n = shell();
    await n.session_({ authed: true, owner_name: '你' });
    const p = n.context.refreshStatus();
    await settle();
    const pending = n.last();
    n.context.showLogin(true);
    const answer = () => pending.answer(200, { bots: [], groups: [], others: [], build_id: 'old' });
    if (before) await answer();
    await n.session_({ authed: true, owner_name: '你', build_id: 'a' });
    if (!before) await answer();
    await p;
    assert.equal(n.initial(), 'a', when);
    assert.equal(n.ready(), false, when);
    assert.equal(n.updateBtn.hidden, true, when);
  }
});

test('a read that puts the rows in another order keeps focus on the 找回 of the group it was on, wherever its row moved; when that group is gone, focus goes to the row in its place', async () => {
  const A = GROUPS[0]!, B = { ...GROUPS[1]!, name: '产品评审' }, C = GROUPS[2]!;
  // The case found in review: [A, B, C] → [C, A, B] with focus on C's 找回 (moving its row dropped focus, and it went to B in C's old place).
  const s = shell();
  await s.general(200, { groups: [A, B, C] });
  const c = s.btn('读书会');
  c.focus();
  await s.general(200, { groups: [C, A, B] });
  assert.deepEqual(names(s), ['读书会', '设计组', '产品评审']);
  assert.equal(s.btn('读书会'), c, 'the same row and button');
  assert.equal(s.doc.activeElement, c, 'focus stays on 读书会\'s 找回');
  // Every order, from every row.
  const orders = [[A, B, C], [A, C, B], [B, A, C], [B, C, A], [C, A, B], [C, B, A]];
  for (const on of [A, B, C]) {
    for (const order of orders) {
      const t = shell();
      await t.general(200, { groups: [A, B, C] });
      const btn = t.btn(on.name);
      btn.focus();
      await t.general(200, { groups: order });
      const label = on.name + ' → ' + order.map(g => g.name).join(',');
      assert.deepEqual(names(t), order.map(g => g.name), label);
      assert.equal(t.doc.activeElement, btn, label);
    }
  }
  // Reordered and renamed at once: still its own row.
  const r = shell();
  await r.general(200, { groups: [A, B, C] });
  const kept = r.btn('读书会');
  kept.focus();
  await r.general(200, { groups: [{ ...C, name: '读书会二' }, A, B] });
  assert.equal(r.doc.activeElement, kept);
  assert.equal(kept.getAttribute('aria-label'), '找回「读书会二」');
  // The focused group gone in that read (the rest reordered): the row now in its place, else the row before.
  const g = shell();
  await g.general(200, { groups: [A, B, C] });
  g.btn('产品评审').focus();
  await g.general(200, { groups: [C, A] });
  assert.equal(g.doc.activeElement, g.btn('设计组'), 'B was second: the second row now');
  const l = shell();
  await l.general(200, { groups: [A, B, C] });
  l.btn('读书会').focus();
  await l.general(200, { groups: [B, A] });
  assert.equal(l.doc.activeElement, l.btn('设计组'), 'C was last: the last row now');
  // Focus outside the card is left alone by a reordering read.
  const o = shell();
  await o.general(200, { groups: [A, B, C] });
  o.close.focus();
  await o.general(200, { groups: [C, A, B] });
  assert.equal(o.doc.activeElement, o.close);
});

// ================================================================ the files
test('the wiring and the files: app.js notes the build where the session and status are read and resets on both ways out, opens 已删除的群聊 only from openSettings; group-restore.js loads after owner-avatar.js and before app.js, reviewed in the manifest; tokens only, everyday words', () => {
  assert.match(fn('ownerSession'), /if \(!data \|\| !data\.authed\) \{ showLogin\(\); return; \}[\s\S]*noteBuild\(data\.build_id\);/);
  assert.match(LOGIN, /const session = await api\("\/xbot-api\/session"\);[\s\S]*noteBuild\(session\.build_id\);[\s\S]*showApp\(\);/);
  assert.match(fn('refreshStatus'), /chatList\.stale\(false\);\n\s+noteBuild\(data && data\.build_id\);/);
  for (const name of ['forgetOwner', 'showLogin']) assert.match(fn(name), /renderMe\(\);\n(?:\s+\/\/[^\n]*\n)*\s+withdrawReload\(\);\n\s+groupRestore\.reset\(\);/, name);
  assert.match(fn('openSettings'), /if \(home\) return;\n(?:\s+\/\/[^\n]*\n)*\s+if \(section === "general"\) groupRestore\.open\(\);/);
  assert.equal((APP.match(/groupRestore\.open\(/g) || []).length, 1, 'read from nowhere else (no boot read, no poll)');
  assert.equal((APP.match(/\/xbot-api\/groups\/deleted/g) || []).length, 0, 'the list is group-restore.js\'s own request');
  assert.match(RESTORE_INIT, /groupFace: \(g\) => avatar\("", groupFace\(g\)\),\n\s+fetch: sessionFetch,\n\s+explain: \(e\) => visibleError\(e\),\n\s+restored: \(\) => refreshRestored\(\)\.catch\(\(\) => \{\}\),/);
  // After 找回 the lists are read with the session's own requests, both at once, and drawn only in the session
  // they were sent in, as refreshLists draws them (the poll's refreshLists itself is unchanged).
  // Since item 78 it is also a list read in turn (state.listLoad / listFloor): it makes every read before it stale, and draws only if none after it has.
  assert.match(fn('refreshRestored'), /\{\n\s+const gen = authGen;\n(?:\s+\/\/[^\n]*\n)*\s+const request = \+\+state\.listLoad;\n\s+state\.listFloor = request;\n\s+const \[data, groups\] = await Promise\.all\(\[sessionJson\("\/xbot-api\/bots"\), sessionJson\("\/xbot-api\/groups"\)\]\);\n\s+if \(gen !== authGen\) return;\n\s+if \(request < state\.listFloor\) return;\n\s+state\.listFloor = request \+ 1;\n\s+state\.bots = /);
  const drawn = (body: string) => body.slice(body.indexOf('state.bots = ')).split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('//'));
  assert.deepEqual(drawn(fn('refreshRestored')), drawn(fn('refreshLists')), 'drawn as refreshLists draws them');
  assert.match(fn('sessionJson'), /const res = await sessionFetch\(path, \{ method: "GET", credentials: "same-origin" \}\);/);
  // A status read from a session that has ended changes nothing: no build noted, no lists said to be fresh or stale.
  assert.match(fn('refreshStatus'), /\{\n\s+let data;\n(?:\s+\/\/[^\n]*\n)*\s+const gen = authGen;\n(?:\s+\/\/[^\n]*\n)*\s+const notifyTicket = notify\.ticket\(\);\n(?:\s+\/\/[^\n]*\n)*\s+try \{ data = await api\("\/xbot-api\/bots\/status"\); \} catch \(e\) \{ if \(gen === authGen\) \{ chatList\.stale\(true\); presence\.rows\(\); \} throw e; \}\n\s+if \(gen !== authGen\) return;\n\s+chatList\.stale\(false\);/);
  assert.ok(APP.indexOf('\n  ownerAvatar.init({') < APP.indexOf('\n  groupRestore.init({'));
  assert.ok(APP.indexOf('const groupRestore = window.ClowderGroupRestore;') < APP.indexOf('\n  function renderMe() {'));
  // sessionFetch is apiFetch with the session's turn checked first, rule for rule.
  const own = fn('sessionFetch'), shared = fn('apiFetch');
  assert.match(own, /const gen = authGen;\n\s+let res = null;\n\s+try \{ res = await fetch\(path, opt\); \} catch \(e\) \{\}\n\s+if \(gen !== authGen\) throw new Error\("signed out meanwhile"\);/);
  for (const rule of ['throw new Error("连不上 clowder-bot");', 'if (res.status === 401 && authenticated) showLogin(true);', 'if (res.status >= 500 && !serverError) {', 'const err = new Error("服务出了点问题，请稍后再试。");']) {
    assert.ok(own.includes(rule) && shared.includes(rule), rule);
  }
  // selectBot / selectGroup keep their old draft lines, then take the reload's.
  for (const name of ['selectBot', 'selectGroup']) assert.match(fn(name), /sessionStorage\.removeItem\("xbot-draft:[^\n]*\n[\s\S]*?\} catch \(e\) \{\}\n(?:\s+\/\/[^\n]*\n)*\s+takeReloadDraft\(state\.sel\);/, name);
  // The reload is the click's alone: noteBuild and paintUpdate only paint.
  assert.match(fn('reloadForUpdate'), /location\.reload\(\);/);
  for (const name of ['noteBuild', 'withdrawReload', 'paintUpdate']) assert.doesNotMatch(fn(name), /reload\(/, name);
  assert.match(UPDATE, /if \(webUpdateReady\) reloadForUpdate\(\);/);
  // The page.
  const html = read('client/index.html');
  const scripts = [...html.matchAll(/<script src="\/([^"]+)"/g)].map(m => m[1]!);
  assert.equal(scripts.indexOf('group-restore.js'), scripts.indexOf('owner-avatar.js') + 1);
  assert.ok(scripts.indexOf('group-restore.js') < scripts.indexOf('app.js'));
  const general = /<div class="setpane" data-spane="general">([\s\S]*?)\n {3}<\/div>\n {3}<div class="setpane" data-spane="persona">/.exec(html)![1]!;
  assert.doesNotMatch(general, /已删除|gr-/, 'mounted by the script, the page itself unchanged there');
  // The manifest.
  const manifest = JSON.parse(read('docs/xbot-frontend-manifest.json'));
  const sha = (path: string) => createHash('sha256').update(readFileSync(new URL('../' + path, import.meta.url))).digest('hex');
  for (const target of ['client/public/group-restore.js', 'client/public/sidebar.css', 'client/public/profile.js']) {
    const entry = manifest.extensions.find((e: Any) => e.target === target);
    assert.ok(entry && entry.sha256 === sha(target) && /item 72/.test(entry.description + entry.attribution), target);
  }
  for (const target of ['client/public/app.js', 'client/index.html']) {
    const entry = manifest.files.find((e: Any) => e.target === target);
    assert.ok(entry && entry.sha256 === sha(target), target);
  }
  // Styles: in sidebar.css after 头像's; tokens only, no colour literal, no transition, animation or font of their own.
  const css = read('client/public/sidebar.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const mine = css.split('\n').filter(l => /gr-/.test(l)).join('\n');
  assert.ok(mine.length > 0);
  assert.doesNotMatch(mine, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|font|transition|animation/i);
  assert.match(css, /\.setpage \.gr-btn\[aria-disabled="true"\], \.setpage \.gr-retry\[aria-disabled="true"\] \{ opacity: \.5; cursor: default; \}/);
  assert.match(css, /\.gr-list\[hidden\], \.gr-err-row\[hidden\] \{ display: none; \}/);
  assert.ok(css.indexOf('.setsec.oa-sec') < css.indexOf('.gr-list[hidden]'));
  // Everyday words only (tests/vocabulary.test.ts scans every script the page loads; said here once more for this one).
  const words = [...read('client/public/group-restore.js').matchAll(/"([^"\n]*[㐀-鿿][^"\n]*)"/g)].map(m => m[1]!);
  assert.ok(words.length >= 8);
  for (const w of words) assert.doesNotMatch(w.replace(/clowder-bot/gi, ''), /Bot|Agent|session|thread|原生|会话|线程|模型|群组/i, w);
  // 删除群聊 says it can be found again.
  assert.match(read('client/public/profile.js'), /"删除「" \+ name \+ "」？它会从列表里消失。聊天记录和猫猫都还在，之后可以在设置里找回。"/);
});
