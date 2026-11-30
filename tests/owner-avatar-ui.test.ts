import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { Doc, El, text } from './fake-dom.js';

// 头像 in 设置 → 通用 and the owner's face in the sidebar (docs/xbot-frontend.md
// item 70), and 猫怎么称呼你 under it (item 77). sidebar.js, colors.js,
// chat-list-rules.js and owner-avatar.js run as the classic scripts they are, in
// a VM over the small DOM of tests/fake-dom.ts, with 设置 and its general pane as
// index.html has them; app.js's own pieces (the request helpers and
// sessionFetch, renderMe, paintGreeting, openSettings, ownerSession, the
// sign-in form, forgetOwner, showLogin and the init hooks) are taken out of
// app.js and run beside them, so the wiring tested is the shipped one (what
// showLogin closes on the way out is stubbed, and 设置's own Escape is a
// listener on the document that counts). The server is a fetch whose answers
// the test gives one at a time (the contract: docs/xbot-api.md,
// tests/owner-avatar.test.ts and tests/owner-nickname.test.ts for the routes
// themselves).
const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)); };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
// The same node (focus, a parent, a row): a reference check as a boolean, so a
// failure never has node:assert render two DOM nodes.
const same = (actual: unknown, expected: unknown, msg?: string) => assert.ok(actual === expected, msg);

const APP = read('client/public/app.js');
function piece(pattern: RegExp, what: string) {
  const m = pattern.exec(APP);
  assert.ok(m, 'app.js has ' + what);
  return m[0];
}
const fn = (name: string) => piece(new RegExp(`\\n {2}(?:async )?function ${name}\\([^\\n]*\\) \\{\\n[\\s\\S]*?\\n {2}\\}\\n`), name);
const INIT = piece(/\n {2}ownerAvatar\.init\(\{\n[\s\S]*?\n {2}\}\);\n/, 'ownerAvatar.init');
const LOGIN = piece(/\n {2}\$\("login-form"\)\.addEventListener\("submit", async \(ev\) => \{\n[\s\S]*?\n {2}\}\);\n/, 'the sign-in form');

class FakeFormData { entries: Array<[string, Any, string | undefined]> = []; append(k: string, v: Any, f?: string) { this.entries.push([k, v, f]); } }
class FakeBlob { constructor(readonly parts: Any[], readonly options: { type?: string } = {}) {} get type() { return this.options.type ?? ''; } }
const file = (name: string, type: string, size = 1024) => ({ name, type, size });
const response = (status: number, body?: unknown) => ({
  status, ok: status >= 200 && status < 300,
  text: async () => (body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)),
  json: async () => (typeof body === 'string' ? JSON.parse(body) : body ?? {}),
});
type Ask = { path: string; method: string; opt: Any; answer: (status: number, body?: unknown) => Promise<void>; fail: () => Promise<void> };

function app(opts: { url?: string; pane?: boolean; nick?: string } = {}) {
  const doc = new Doc();
  (doc as Any).documentElement = doc.root;
  const h = (tag: string, cls = '') => { const e = doc.createElement(tag); if (cls) e.className = cls; return e; };
  // The sidebar's face and the menu's name.
  const account = h('button', 'account-trigger'); account.id = 'account';
  const slot = h('span'); slot.id = 'me-avatar';
  const meName = h('span'); meName.id = 'me-name';
  const greeting = h('div'); greeting.id = 'greeting';
  account.append(slot);
  doc.body.append(account, meName, greeting);
  // 设置 → 通用, as index.html has it: 通用, then 主题's card (colors.js adds 配色 to it at load).
  const pane = h('div', 'setpane'); pane.setAttribute('data-spane', 'general');
  const title = h('h2'); title.textContent = '通用';
  const theme = h('div', 'setsec'), rows = h('div', 'setrows'), row = h('div', 'setrow'), tx = h('div', 'tx'), b = h('b'), select = h('select', 'setselect');
  b.textContent = '主题'; tx.append(b); select.id = 'settings-theme'; row.append(tx, select); rows.append(row); theme.append(rows);
  pane.append(title, theme);
  // 设置 itself (openSettings): 通用 and 关于 in the nav, their panes.
  const page = h('div', 'setpage'); page.id = 'setpage'; page.hidden = true;
  const setscrim = h('div', 'setscrim'); setscrim.id = 'setscrim'; setscrim.hidden = true;
  for (const set of ['general', 'about']) { const tab = h('button'); tab.dataset.set = set; page.append(tab); }
  const about = h('div', 'setpane'); about.setAttribute('data-spane', 'about');
  if (opts.pane !== false) page.append(pane);
  page.append(about);
  doc.body.append(setscrim, page);
  // 设置's own Escape (app.js: a keydown listener on the document closes it): counted.
  const closed: number[] = [];
  doc.addEventListener('keydown', (ev: Any) => { if (ev.key === 'Escape') closed.push(1); });
  // The sign-in form (#login-code).
  const form = h('form'); form.id = 'login-form';
  const token = h('input'); token.id = 'token'; token.value = 'code';
  const loginError = h('p'); loginError.id = 'login-error';
  doc.body.append(form, token, loginError);
  // What showLogin hides or resets on the way out (the shell, the panel, the head chip, the sign-in notice).
  const shell = h('div'); shell.id = 'shell';
  const login = h('div'); login.id = 'login'; login.hidden = true;
  const panel = h('div', 'panel open'); panel.id = 'panel';
  const scrim = h('div'); scrim.id = 'panel-scrim';
  const chip = h('button', 'on'); chip.id = 'head-chip';
  const notice = h('p'); notice.id = 'login-notice';
  doc.body.append(shell, login, panel, scrim, chip, notice);

  const asks: Ask[] = [];
  const fetch = (path: string, opt: Any = {}) => new Promise((resolve, reject) => {
    const ask: Ask = {
      path, method: opt.method || 'GET', opt,
      answer: async (status, body) => { resolve(response(status, body)); await settle(); },
      fail: async () => { reject(new TypeError('Failed to fetch')); await settle(); },
    };
    asks.push(ask);
  });
  const log: string[] = [];
  const window: Any = {
    localStorage: { setItem() {}, getItem: () => null },
    // The account's sign-in page (account.js): showLogin hands over to it.
    XBotAccount: { show: (view: string, o: Any = {}) => log.push(['account', view, o.note].filter(Boolean).join(' ')) },
  };
  const context: Any = vm.createContext({
    window, document: doc, console, fetch, FormData: FakeFormData, Blob: FakeBlob, URLSearchParams, setTimeout,
    EMPTY_REPLY: '这次没有收到回复，请再试一次。', authenticated: true, authGen: 0, booted: false, location: { search: '' },
    sessionStorage: { removeItem() {}, setItem() {}, getItem: () => null },
    state: { owner: '', ownerName: opts.nick || '你', ownerNickname: opts.nick ?? '', ownerAvatarUrl: opts.url ?? '', sel: null, knownNotes: null, listSig: '', version: '', tip: '', app: false, threadLoad: 0, panelLoad: 0 },
    $: (id: string) => doc.getElementById(id),
    shell, login, panel, legacyLogin: false,
    notify: { reset: () => {} }, closeSettings: () => {}, closeModal: () => {}, closePops: () => {}, closeDrawer: () => {}, closeShots: () => {}, setStatus: () => {},
    // showApp, as app.js's: signed in again, the shell on screen.
    showApp: () => { log.push('showApp'); context.authenticated = true; shell.hidden = false; }, boot: async () => { log.push('boot'); }, startPoll: () => log.push('startPoll'),
    syncDevicesSession: () => {}, offerClaimOnce: () => {},
    // 刷新更新 and 已删除的群聊 (item 72: tests/group-restore-ui.test.ts), which the session's start and end and 通用 also reach.
    noteBuild: () => {}, withdrawReload: () => {}, groupRestore: { reset: () => {}, open: () => {} },
    // openSettings' own state and helpers.
    settingsOpener: null, settingsSection: '', settingsRequest: 0, settingsLevel: null, paintSettingsBar: () => {}, settingsError: () => {}, hideTip: () => {},
    themeMode: 'system', aboutVersion: () => 'dev', settingsNarrow: { matches: false },
    // The greeting (paintGreeting): no cat busy.
    stStatus: { map: {} }, paintOf: () => null, avatar: () => doc.createElement('span'),
    el: (tag: string, cls?: string, t?: string) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (t != null) e.textContent = t; return e; },
  });
  vm.runInContext(read('client/public/sidebar.js'), context);
  vm.runInContext(read('client/public/colors-rules.js'), context);
  vm.runInContext(read('client/public/colors.js'), context);
  vm.runInContext(read('client/public/chat-list-rules.js'), context);
  context.listRules = context.window.ClowderListRules;
  vm.runInContext(read('client/public/owner-avatar.js'), context);
  vm.runInContext('const ownerAvatar = window.ClowderOwnerAvatar;' + ['zhError', 'visibleError', 'apiFetch', 'sessionFetch', 'api', 'renderMe', 'paintGreeting', 'openSettings', 'forgetOwner', 'showLogin', 'ownerSession'].map(fn).join('') + INIT + LOGIN, context);
  // Every call of the real showLogin (its expired argument), whoever makes it: apiFetch, the 头像 requests.
  const logins: boolean[] = [];
  const showLogin = context.showLogin;
  context.showLogin = (expired = false) => { logins.push(expired); return showLogin(expired); };
  const q = (sel: string) => doc.querySelector(sel);
  const input = () => q('.oa-row input')!;
  const picks: number[] = [];
  if (q('.oa-row input')) input().addEventListener('click', () => picks.push(1));
  const nick = () => q('.oa-nick-input')!;
  return {
    doc, context, asks, log, logins, pane, theme, slot, picks, shell, closed,
    sec: () => q('.oa-sec')!, row: () => q('.oa-row')!, face: () => q('.oa-row')!.children[0]!,
    up: () => q('.oa-up')!, reset: () => q('.oa-reset')!, said: () => q('.oa-said')!, input,
    sideFace: () => slot.children[0],
    render: () => vm.runInContext('renderMe()', context),
    // The owner picks a picture in the browser's dialog.
    choose: async (f: Any) => { input().files = [f]; input().value = 'C:\\fakepath\\' + f.name; input().dispatch('change'); await settle(); },
    session: async (data: Any) => { await vm.runInContext('ownerSession', context)(data); await settle(); },
    forget: () => vm.runInContext('forgetOwner()', context),
    // Any other request of the shell's (apiFetch: a 401 there is the session gone).
    request: (path: string) => vm.runInContext('apiFetch', context)(path, {}),
    // 猫怎么称呼你 (item 77): the row, the field, its buttons, the line under the card and its 重试.
    nrow: () => q('.oa-nick-row')!, nick, save: () => q('.oa-nick-save')!, nreset: () => q('.oa-nick-reset')!,
    nerr: () => q('.oa-nick-err')!, nsaid: () => q('.oa-nick-said')!, retry: () => q('.oa-nick-retry')!,
    // The owner types: the field's value, then its input event.
    type: (v: string) => { const f = nick(); f.value = v; f.dispatch('input'); },
    // 设置 opened (or moved) to a section, as the nav, the account menu or a link does.
    open: async (section = 'general', o: Any = {}) => { await context.openSettings(section, o); await settle(); },
    meName: () => text(meName), greeting: () => text(greeting),
  };
}
const person = (face: El | undefined) => !!face && face.className === 'avatar me owner' && face.children.length === 1 && face.children[0]!.tagName === 'SVG' && face.children[0]!.getAttribute('data-owner') === '';
const photo = (face: El | undefined) => (face && face.children.length === 1 && face.children[0]!.tagName === 'IMG' ? face.children[0]!.src as string : null);
const busy = (s: ReturnType<typeof app>) => [s.row().getAttribute('aria-busy'), s.up().getAttribute('aria-disabled'), s.reset().getAttribute('aria-disabled')];
const T5 = '/xbot-api/owner/avatar?t=5', T6 = '/xbot-api/owner/avatar?t=6';
const NICK = '/xbot-api/owner/nickname';
// 猫怎么称呼你's state: the row's aria-busy, 保存's and 恢复默认's aria-disabled, the field read-only.
const nbusy = (s: ReturnType<typeof app>) => [s.nrow().getAttribute('aria-busy'), s.save().getAttribute('aria-disabled'), s.nreset().getAttribute('aria-disabled'), !!s.nick().readOnly];
const HELLO = '(?:夜深了|上午好|下午好|晚上好)';
const greets = (name: string) => new RegExp('^' + HELLO + (name ? '，' + name : '') + '。$');

// ---------------------------------------------------------------- the card
test('设置 → 通用: a card of its own first in the pane, over 主题 and 配色 — the owner\'s face and 上传头像, nothing else said; with a photo in use 更换头像 and 恢复默认', () => {
  const s = app();
  // Order: 通用, the 头像 card, then 主题's card with 配色 (colors.js) still right under 主题.
  assert.deepEqual(s.pane.children.map(n => n.tagName === 'H2' ? 'h2' : n.className), ['h2', 'setsec oa-sec', 'setsec']);
  same(s.pane.children[2], s.theme);
  assert.deepEqual(s.theme.querySelectorAll('.setrow').map(r => text(r.querySelector('.tx b'))), ['主题', '配色']);
  // One row in its own .setrows: the face first, the buttons at its end; a group named 头像 for a screen reader.
  const rows = s.sec().children[0]!;
  assert.equal(rows.className, 'setrows');
  assert.deepEqual(rows.children.map(r => r.className), ['setrow oa-row', 'setrow oa-nick-row'], '猫怎么称呼你 under it (item 77)');
  assert.equal(s.row().getAttribute('role'), 'group');
  assert.equal(s.row().getAttribute('aria-label'), '头像');
  assert.deepEqual(s.row().children.map(n => n.className || n.tagName), ['avatar me owner', 'oa-acts', 'INPUT']);
  assert.ok(person(s.face()), 'no photo: the drawn person, as in the sidebar');
  assert.deepEqual(s.row().querySelector('.oa-acts')!.children.map(b => [b.tagName, b.type, b.className, text(b), b.hidden]),
    [['BUTTON', 'button', 'btn oa-up', '上传头像', false], ['BUTTON', 'button', 'btn oa-reset', '恢复默认', true]]);
  // The picture chooser: the four types the server takes, never in the Tab order or on screen.
  const input = s.input();
  assert.equal(input.type, 'file');
  assert.equal(input.accept, 'image/png,image/jpeg,image/gif,image/webp');
  assert.ok(input.hidden);
  // No title, caption or helper sentence: the face and the button say it.
  assert.equal(text(s.row()).replace(/恢复默认$/, ''), '上传头像');
  assert.equal(s.row().querySelectorAll('.tx, .hint, h4, b').length, 0);
  assert.equal(s.said().className, 'error oa-said');
  assert.equal(s.said().getAttribute('role'), 'alert');
  assert.ok(s.said().hidden);
  // A photo in use: shown, 更换头像, 恢复默认.
  const c = app({ url: T5 });
  assert.equal(photo(c.face()), T5);
  assert.equal(c.face().getAttribute('data-photo'), T5);
  assert.equal(c.face().children[0]!.alt, '');
  assert.deepEqual([text(c.up()), c.reset().hidden], ['更换头像', false]);
  // No general pane (another page): nothing mounted, nothing thrown.
  const none = app({ pane: false });
  assert.equal(none.doc.querySelector('.oa-sec'), null);
  none.render();
});

test('a photo in 设置 that cannot be shown gives way to the person there, as in the sidebar; the buttons still say a photo of the owner\'s is in use', () => {
  const s = app({ url: T5 });
  s.render();
  s.face().children[0]!.dispatch('error');
  s.sideFace()!.children[0]!.dispatch('error');
  assert.ok(person(s.face()) && person(s.sideFace()));
  assert.deepEqual([text(s.up()), s.reset().hidden], ['更换头像', false]);
  // Painting again does not ask for the broken photo again.
  const shown = s.face();
  s.render();
  same(s.face(), shown);
  assert.ok(person(s.face()));
});

// ---------------------------------------------------------------- upload, replace, reset
test('上传头像: the browser\'s picker, one POST of the picture as multipart "file"; while it is on its way the buttons keep focus and do nothing and the one pressed says so; the server\'s answer is drawn in the sidebar and here at once', async () => {
  const s = app();
  s.render();
  assert.ok(person(s.sideFace()));
  s.up().focus();
  s.up().click();
  assert.equal(s.picks.length, 1, 'the picker opens');
  const png = file('me.png', 'image/png', 300 * 1024);
  await s.choose(png);
  assert.equal(s.input().value, '', 'emptied, so the same picture can be chosen again');
  assert.equal(s.asks.length, 1);
  const ask = s.asks[0]!;
  assert.deepEqual([ask.method, ask.path, ask.opt.credentials], ['POST', '/xbot-api/owner/avatar', 'same-origin']);
  assert.ok(ask.opt.body instanceof FakeFormData);
  assert.deepEqual(ask.opt.body.entries, [['file', png, 'me.png']], 'the picture itself, under the field the server reads');
  assert.equal(ask.opt.headers, undefined, 'the browser writes the multipart boundary');
  // On its way: busy, aria-disabled (still focusable: focus stays), the button says what is happening.
  assert.deepEqual(busy(s), ['true', 'true', 'true']);
  assert.equal(text(s.up()), '正在上传…');
  same(s.doc.activeElement, s.up());
  assert.equal(s.up().disabled, false, 'never disabled: a disabled focused button drops focus');
  // Not shown before the server has it: the faces stay as they were.
  assert.ok(person(s.sideFace()) && person(s.face()));
  // Another press does nothing: no second picker, no second request.
  s.up().click();
  s.reset().click();
  await s.choose(file('other.png', 'image/png'));
  assert.equal(s.picks.length, 1);
  assert.equal(s.asks.length, 1);
  await ask.answer(200, { avatar: 'custom', avatar_url: T5 });
  assert.equal(s.context.state.ownerAvatarUrl, T5);
  assert.equal(photo(s.sideFace()), T5, 'the sidebar (full and rail: the same face)');
  assert.equal(photo(s.face()), T5, '设置 → 通用');
  assert.deepEqual(busy(s), [null, null, null]);
  assert.deepEqual([text(s.up()), s.reset().hidden], ['更换头像', false]);
  same(s.doc.activeElement, s.up(), 'focus stays on the button, now 更换头像');
  assert.ok(s.said().hidden);
});

test('更换头像: a new picture replaces the photo in both places; a picture whose type the browser does not know is sent as the type its name says', async () => {
  const s = app({ url: T5 });
  s.render();
  const before = s.sideFace();
  s.up().click();
  const nameless = file('Portrait.JPEG', '', 900 * 1024);
  await s.choose(nameless);
  const [field, sent, name] = s.asks[0]!.opt.body.entries[0];
  assert.equal(field, 'file');
  assert.ok(sent instanceof FakeBlob);
  assert.deepEqual([sent.type, sent.parts[0], name], ['image/jpeg', nameless, 'Portrait.JPEG']);
  assert.equal(photo(s.sideFace()), T5, 'still the old photo while it is on its way');
  await s.asks[0]!.answer(200, { avatar: 'custom', avatar_url: T6 });
  assert.ok(s.sideFace() !== before);
  assert.equal(photo(s.sideFace()), T6);
  assert.equal(photo(s.face()), T6);
  assert.equal(text(s.up()), '更换头像');
  // A browser that knows the type sends the picture as it is; webp without an extension too.
  await s.choose(file('face', 'image/webp'));
  assert.equal(s.asks[1]!.opt.body.entries[0][1].type, 'image/webp');
  assert.ok(!(s.asks[1]!.opt.body.entries[0][1] instanceof FakeBlob));
});

test('恢复默认: one DELETE; on its way it says so and a second press does nothing; the person comes back in both places, 恢复默认 goes and focus on it moves to 上传头像', async () => {
  const s = app({ url: T5 });
  s.render();
  s.reset().focus();
  s.reset().click();
  assert.equal(s.asks.length, 1);
  assert.deepEqual([s.asks[0]!.method, s.asks[0]!.path, s.asks[0]!.opt.body], ['DELETE', '/xbot-api/owner/avatar', undefined]);
  assert.equal(text(s.reset()), '正在恢复…');
  assert.equal(text(s.up()), '更换头像');
  assert.deepEqual(busy(s), ['true', 'true', 'true']);
  same(s.doc.activeElement, s.reset());
  s.reset().click();
  s.up().click();
  assert.equal(s.asks.length, 1);
  assert.equal(s.picks.length, 0);
  assert.equal(photo(s.sideFace()), T5, 'the photo stays until the server says it is gone');
  await s.asks[0]!.answer(200, { avatar: 'generated', avatar_url: '' });
  assert.equal(s.context.state.ownerAvatarUrl, '');
  assert.ok(person(s.sideFace()) && person(s.face()));
  assert.ok(s.reset().hidden);
  assert.equal(text(s.up()), '上传头像');
  assert.equal(text(s.reset()), '恢复默认');
  same(s.doc.activeElement, s.up(), 'focus moves from the button that went to the one that stays');
  assert.deepEqual(busy(s), [null, null, null]);
  // Focus elsewhere (the owner moved on meanwhile) is left where it is.
  const t = app({ url: T5 });
  t.reset().click();
  const other = t.doc.createElement('button'); t.doc.body.append(other); other.focus();
  await t.asks[0]!.answer(200, { avatar: 'generated', avatar_url: '' });
  same(t.doc.activeElement, other);
});

// ---------------------------------------------------------------- checks and refusals
test('a picture is checked before it is sent, with the server\'s limits: over 2 MB, or not PNG, JPEG, GIF or WebP, is refused here in plain words, and nothing is sent', async () => {
  const s = app();
  const M = s.context.window.ClowderOwnerAvatar;
  assert.equal(M.MAX, 2 * 1024 * 1024);
  const BIG = '没换成：图片超过 2 MB。换一张小一点的，或者先裁一下。', KIND = '没换成：只能用 PNG、JPEG、GIF、WebP。';
  for (const [f, said] of [
    [file('big.png', 'image/png', 2 * 1024 * 1024 + 1), BIG],
    [file('big.webp', 'image/webp', 5 * 1024 * 1024), BIG],
    [file('notes.txt', 'text/plain'), KIND],
    [file('logo.svg', 'image/svg+xml'), KIND],
    [file('IMG_0001.HEIC', 'image/heic'), KIND],
    [file('scan.bmp', ''), KIND],
    [file('noname', ''), KIND],
  ] as const) {
    await s.choose(f);
    assert.equal(s.asks.length, 0, f.name + ' is not sent');
    assert.equal(text(s.said()), said, f.name);
    assert.ok(!s.said().hidden);
    assert.ok(person(s.face()));
    assert.deepEqual(busy(s), [null, null, null]);
  }
  // Exactly 2 MB, and a name that says the type when the browser does not: fine; what was said goes.
  for (const ok of [file('max.gif', 'image/gif', 2 * 1024 * 1024), file('ME.PNG', ''), file('x.jpg', 'image/jpeg')]) assert.equal(M.problem(ok), null, ok.name);
  await s.choose(file('max.gif', 'image/gif', 2 * 1024 * 1024));
  assert.equal(s.asks.length, 1);
  assert.ok(s.said().hidden);
  assert.equal(M.typeOf(file('a.Jpg', '')), 'image/jpeg');
  assert.equal(M.typeOf(file('a.png', 'IMAGE/PNG')), 'image/png');
});

test('a refusal leaves the face as it was and says why under the card, in the owner\'s words: size and type as the check says them, the server\'s own words for a picture it could not read, no connection and server trouble as the shell says them; 401 signs in again', async () => {
  const cases: Array<[string, (a: Ask) => Promise<void>, string]> = [
    ['413', a => a.answer(413, { error: '请求内容过大' }), '没换成：图片超过 2 MB。换一张小一点的，或者先裁一下。'],
    ['415', a => a.answer(415, { error: '只支持 PNG、JPEG、GIF 和 WebP 图片' }), '没换成：只能用 PNG、JPEG、GIF、WebP。'],
    ['400', a => a.answer(400, { error: '头像必须是 2 MB 以内的有效图片' }), '没换成：头像必须是 2 MB 以内的有效图片。'],
    ['400 without a reason', a => a.answer(400, 'Bad Request'), '没换成：出错了。'],
    ['500', a => a.answer(500, { error: 'boom' }), '没换成：服务出了点问题，请稍后再试。'],
    ['no connection', a => a.fail(), '没换成：连不上 clowder-bot。'],
  ];
  for (const [what, end, said] of cases) {
    const s = app({ url: T5 });
    s.render();
    s.up().focus();
    await s.choose(file('new.png', 'image/png'));
    await end(s.asks[0]!);
    assert.equal(text(s.said()), said, what);
    assert.ok(!s.said().hidden, what);
    assert.equal(s.context.state.ownerAvatarUrl, T5, what + ': nothing changed');
    assert.equal(photo(s.sideFace()), T5, what);
    assert.equal(photo(s.face()), T5, what);
    assert.deepEqual([text(s.up()), s.reset().hidden], ['更换头像', false], what);
    assert.deepEqual(busy(s), [null, null, null], what);
    same(s.doc.activeElement, s.up(), what + ': focus stays');
    // The next try clears what was said.
    await s.choose(file('again.png', 'image/png'));
    assert.ok(s.said().hidden, what);
  }
  // 恢复默认 refused: the photo and 恢复默认 stay, focus on it too.
  const r = app({ url: T5 });
  r.reset().focus();
  r.reset().click();
  await r.asks[0]!.answer(500);
  assert.equal(text(r.said()), '没换成：服务出了点问题，请稍后再试。');
  assert.deepEqual([r.reset().hidden, text(r.reset()), r.doc.activeElement === r.reset()], [false, '恢复默认', true]);
  assert.equal(photo(r.face()), T5);
  // Signed out meanwhile (401): the shell's own way back in (apiFetch → showLogin), which signs out here too:
  // the photo goes with the session, nothing is said, nothing stays busy.
  const l = app({ url: T5 });
  l.render();
  await l.choose(file('new.png', 'image/png'));
  await l.asks[0]!.answer(401, { error: 'unauthorized' });
  assert.deepEqual(l.log, ['account login 登录已过期，请重新登录']);
  assert.equal(l.context.state.ownerAvatarUrl, '');
  assert.ok(person(l.sideFace()) && person(l.face()));
  assert.ok(l.said().hidden);
  assert.deepEqual(busy(l), [null, null, null]);
});

// ---------------------------------------------------------------- the session
test('the photo follows the session: loading it and signing in draw owner_avatar_url in the sidebar and 设置 before the app shows; signing out brings the person back and drops an answer still on its way; only a path on this server is shown', async () => {
  const s = app();
  await s.session({ authed: true, owner: 'local', owner_name: '你', owner_avatar_url: T5 });
  assert.equal(s.context.state.ownerAvatarUrl, T5);
  assert.equal(photo(s.sideFace()), T5);
  assert.equal(photo(s.face()), T5);
  assert.deepEqual([text(s.up()), s.reset().hidden], ['更换头像', false]);
  assert.deepEqual(s.log.slice(0, 1), ['showApp']);
  await s.session({ authed: true, owner_name: '你', owner_avatar_url: '' });
  assert.ok(person(s.sideFace()) && person(s.face()));
  assert.ok(s.reset().hidden);
  for (const odd of ['javascript:alert(1)', '//elsewhere.example/a.png', '/\\elsewhere.example', 'https://elsewhere.example/a.png', 42, null, undefined]) {
    await s.session({ authed: true, owner_name: '你', owner_avatar_url: odd });
    assert.equal(s.context.state.ownerAvatarUrl, '', String(odd));
    assert.ok(person(s.sideFace()), String(odd));
  }
  // The sign-in form (#login-code) reads the session, and its photo, before the app shows.
  const l = app();
  l.doc.getElementById('login-form')!.dispatch('submit', { preventDefault() {} });
  await settle();
  assert.equal(l.asks[0]!.path, '/xbot-api/login');
  await l.asks[0]!.answer(200, { owner: 'local', owner_name: '你' });
  assert.equal(l.asks[1]!.path, '/xbot-api/session');
  await l.asks[1]!.answer(200, { authed: true, owner_name: '你', owner_avatar_url: T6 });
  assert.equal(photo(l.sideFace()), T6);
  assert.equal(photo(l.face()), T6);
  assert.equal(l.log[0], 'showApp');
  // Signing out: the person in both places, 上传头像, nothing said; an upload still on its way is dropped when it answers.
  const o = app({ url: T5 });
  o.render();
  await o.choose(file('new.png', 'image/png'));
  o.forget();
  assert.equal(o.context.state.ownerAvatarUrl, '');
  assert.ok(person(o.sideFace()) && person(o.face()));
  assert.deepEqual([text(o.up()), o.reset().hidden], ['上传头像', true]);
  assert.deepEqual(busy(o), [null, null, null], 'the next owner can upload at once');
  await o.asks[0]!.answer(200, { avatar: 'custom', avatar_url: T6 });
  assert.equal(o.context.state.ownerAvatarUrl, '', 'the late answer is not drawn');
  assert.ok(person(o.sideFace()) && person(o.face()));
  // …and a refusal from before signing out is not said to the next owner.
  const p = app({ url: T5 });
  await p.choose(file('new.png', 'image/png'));
  p.forget();
  await p.asks[0]!.answer(500);
  assert.ok(p.said().hidden);
  // A new upload after signing in again works as usual.
  await p.session({ authed: true, owner_name: '你', owner_avatar_url: '' });
  await p.choose(file('mine.png', 'image/png'));
  assert.equal(p.asks.length, 2);
  await p.asks[1]!.answer(200, { avatar: 'custom', avatar_url: T6 });
  assert.equal(photo(p.sideFace()), T6);
});

test('the session expiring (a 401 from any request) signs out too: the photo goes and an answer still on its way is dropped, so it never draws over the photo of the next sign-in (Codex review)', async () => {
  const T7 = '/xbot-api/owner/avatar?t=7';
  const EXPIRED = 'account login 登录已过期，请重新登录';
  const cases: Array<[string, (s: ReturnType<typeof app>) => unknown, (a: Ask) => Promise<void>]> = [
    ['恢复默认 answered', s => s.reset().click(), a => a.answer(200, { avatar: 'generated', avatar_url: '' })],
    ['上传头像 answered', s => s.choose(file('new.png', 'image/png')), a => a.answer(200, { avatar: 'custom', avatar_url: T7 })],
    ['上传头像 refused', s => s.choose(file('new.png', 'image/png')), a => a.answer(400, { error: '头像必须是 2 MB 以内的有效图片' })],
  ];
  for (const [what, start, stale] of cases) {
    const s = app({ url: T5 });
    s.render();
    await start(s);
    assert.equal(s.asks.length, 1, what);
    const pending = s.asks[0]!;
    assert.equal(pending.path, '/xbot-api/owner/avatar', what);
    assert.deepEqual(busy(s), ['true', 'true', 'true'], what);
    // Another request finds the session gone: apiFetch → showLogin(true), the real one.
    const other = s.request('/xbot-api/status');
    await s.asks[1]!.answer(401, { error: 'unauthorized' });
    await other;
    assert.deepEqual(s.log, [EXPIRED], what);
    assert.equal(s.context.authenticated, false, what);
    assert.equal(s.context.state.ownerAvatarUrl, '', what + ': the photo goes with the session');
    assert.ok(person(s.sideFace()) && person(s.face()), what);
    assert.deepEqual([text(s.up()), s.reset().hidden], ['上传头像', true], what);
    assert.deepEqual(busy(s), [null, null, null], what + ': nothing stays busy');
    // Signed in again, with this sign-in's own photo.
    await s.session({ authed: true, owner: 'local', owner_name: '你', owner_avatar_url: T6 });
    assert.equal(s.context.authenticated, true, what);
    assert.equal(photo(s.sideFace()), T6, what);
    assert.equal(photo(s.face()), T6, what);
    // The answer from before the session expired arrives late: dropped, not drawn and not said.
    await stale(pending);
    assert.equal(s.context.state.ownerAvatarUrl, T6, what + ': the stale answer is not drawn');
    assert.equal(photo(s.sideFace()), T6, what);
    assert.equal(photo(s.face()), T6, what);
    assert.deepEqual([text(s.up()), s.reset().hidden], ['更换头像', false], what);
    assert.ok(s.said().hidden, what + ': nothing said to the next sign-in');
    assert.deepEqual(busy(s), [null, null, null], what);
  }
  // The new sign-in's own request, sent while the stale one is still on its way, is the one that counts.
  const n = app({ url: T5 });
  await n.choose(file('new.png', 'image/png'));
  const old = n.asks[0]!;
  const gone = n.request('/xbot-api/status');
  await n.asks[1]!.answer(401);
  await gone;
  await n.session({ authed: true, owner_name: '你', owner_avatar_url: T6 });
  n.reset().click();
  assert.equal(n.asks.length, 3, 'not held back by the stale upload');
  assert.equal(n.asks[2]!.method, 'DELETE');
  await old.answer(200, { avatar: 'custom', avatar_url: T7 });
  assert.equal(n.context.state.ownerAvatarUrl, T6);
  assert.equal(text(n.reset()), '正在恢复…', 'still on its way: the stale answer does not end it');
  await n.asks[2]!.answer(200, { avatar: 'generated', avatar_url: '' });
  assert.equal(n.context.state.ownerAvatarUrl, '');
  assert.ok(person(n.sideFace()) && person(n.face()));
  assert.deepEqual(busy(n), [null, null, null]);
});

test('a 401 (or any answer) to a 头像 request sent before the session ended belongs to that session: arriving after the next sign-in, it never signs that one out and leaves its photo as it is; the new sign-in\'s own 401 still signs out (Codex review, round 2)', async () => {
  const EXPIRED = 'account login 登录已过期，请重新登录';
  const shown = (s: ReturnType<typeof app>) => s.log.filter(l => l.startsWith('account'));
  const starts: Array<[string, (s: ReturnType<typeof app>) => unknown]> = [
    ['上传头像', s => s.choose(file('new.png', 'image/png'))],
    ['恢复默认', s => s.reset().click()],
  ];
  const lates: Array<[string, (a: Ask) => Promise<void>]> = [
    ['401', a => a.answer(401, { error: 'unauthorized' })],
    ['500', a => a.answer(500, { error: 'boom' })],
    ['no connection', a => a.fail()],
  ];
  for (const [action, start] of starts) for (const [late, end] of lates) {
    const what = action + ', answered late with ' + late;
    // Session 1: the request on its way.
    const s = app({ url: T5 });
    s.render();
    await start(s);
    const pending = s.asks[0]!;
    assert.equal(pending.path, '/xbot-api/owner/avatar', what);
    // Another request finds the session gone: apiFetch → the real showLogin(true).
    const other = s.request('/xbot-api/status');
    await s.asks[1]!.answer(401, { error: 'unauthorized' });
    await other;
    assert.deepEqual(s.logins, [true], what);
    assert.deepEqual(shown(s), [EXPIRED], what);
    assert.equal(s.context.authenticated, false, what);
    assert.equal(s.shell.hidden, true, what);
    // Session 2: signed in again (ownerSession), with its own photo.
    await s.session({ authed: true, owner: 'local', owner_name: '你', owner_avatar_url: T6 });
    assert.equal(s.context.authenticated, true, what);
    assert.equal(s.shell.hidden, false, what);
    assert.equal(photo(s.sideFace()), T6, what);
    // Session 1's request answers now: it says nothing to session 2 and changes nothing there.
    await end(pending);
    assert.deepEqual(s.logins, [true], what + ': showLogin is not called again');
    assert.deepEqual(shown(s), [EXPIRED], what + ': the sign-in page is not shown again');
    assert.equal(s.context.authenticated, true, what + ': still signed in');
    assert.equal(s.shell.hidden, false, what);
    assert.equal(s.context.state.ownerAvatarUrl, T6, what + ': session 2\'s photo stays');
    assert.equal(photo(s.sideFace()), T6, what);
    assert.equal(photo(s.face()), T6, what);
    assert.deepEqual([text(s.up()), s.reset().hidden], ['更换头像', false], what);
    assert.ok(s.said().hidden, what + ': nothing said');
    assert.deepEqual(busy(s), [null, null, null], what);
    // Session 2's own request is apiFetch's as before: a 401 there is this session gone.
    await s.choose(file('mine.png', 'image/png'));
    assert.equal(s.asks.length, 3, what);
    await s.asks[2]!.answer(401, { error: 'unauthorized' });
    assert.deepEqual(s.logins, [true, true], what + ': the current session\'s 401 signs out');
    assert.deepEqual(shown(s), [EXPIRED, EXPIRED], what);
    assert.equal(s.context.authenticated, false, what);
    assert.equal(s.context.state.ownerAvatarUrl, '', what);
    assert.ok(person(s.sideFace()) && person(s.face()), what);
  }
  // Signed out of the account (forgetOwner, then XBotAccount's signedOut clears authenticated) and in again:
  // the 401 from before is just as stale.
  const f = app({ url: T5 });
  await f.choose(file('new.png', 'image/png'));
  f.forget();
  f.context.authenticated = false;
  await f.session({ authed: true, owner: 'local', owner_name: '你', owner_avatar_url: T6 });
  await f.asks[0]!.answer(401, { error: 'unauthorized' });
  assert.deepEqual(f.logins, []);
  assert.deepEqual(shown(f), []);
  assert.equal(f.context.authenticated, true);
  assert.equal(f.context.state.ownerAvatarUrl, T6);
  assert.equal(photo(f.sideFace()), T6);
  assert.equal(photo(f.face()), T6);
  assert.ok(f.said().hidden);
});

// ---------------------------------------------------------------- 猫怎么称呼你 (item 77)
test('猫怎么称呼你 (item 77): the card\'s second row, under 头像 — its name, a small field (默认 while empty) and 保存; 恢复默认 only while a name of the owner\'s own is saved; nothing else said', () => {
  const s = app();
  const r = s.nrow();
  same(r.parent, s.sec().children[0], 'in 头像\'s own card, not a card of its own');
  assert.equal(r.getAttribute('role'), 'group');
  // Its name is the field's label, and the group's.
  const label = r.children[0]!;
  assert.deepEqual([label.tagName, label.className, label.getAttribute('for'), text(label)], ['LABEL', 'tx', 'oa-nick', '猫怎么称呼你']);
  const name = label.querySelector('b')!;
  assert.equal(r.getAttribute('aria-labelledby'), name.id);
  assert.ok(name.id);
  // The field and its buttons at the row's end, as 头像's (.oa-acts).
  const acts = r.children[1]!;
  assert.equal(acts.className, 'oa-acts oa-nick-acts');
  assert.deepEqual(acts.children.map(n => [n.tagName, n.className, n.type, text(n), n.hidden]),
    [['INPUT', 'oa-nick-input', 'text', '', false], ['BUTTON', 'btn oa-nick-save', 'button', '保存', false], ['BUTTON', 'btn oa-nick-reset', 'button', '恢复默认', true]]);
  const f = s.nick();
  assert.equal(f.id, 'oa-nick');
  assert.deepEqual(['maxlength', 'placeholder', 'autocomplete', 'spellcheck'].map(k => f.getAttribute(k)), ['64', '默认', 'off', 'false']);
  assert.equal(f.value, '');
  // Nothing to save yet; not busy; the field open to typing.
  assert.deepEqual(nbusy(s), [null, 'true', null, false]);
  assert.equal(f.getAttribute('aria-disabled'), null);
  // No caption or helper sentence: its name, the field and the buttons say it.
  assert.equal(r.querySelectorAll('.hint, h4').length, 0);
  assert.equal(text(r), '猫怎么称呼你保存恢复默认');
  // Under the card: 头像's line, then this row's (with 重试 for a read that failed), both quiet until needed.
  assert.deepEqual(s.sec().children.map(n => n.className), ['setrows', 'error oa-said', 'oa-nick-err']);
  assert.deepEqual(s.nerr().children.map(n => n.className), ['error oa-said oa-nick-said', 'btn oa-nick-retry']);
  assert.equal(s.nsaid().getAttribute('role'), 'alert');
  assert.equal(s.retry().type, 'button');
  assert.ok(s.nerr().hidden && s.retry().hidden);
  same(s.said(), s.doc.querySelector('.oa-said'), '头像\'s own line is still the first');
  // A name of the owner's own (the session said it): in the field, 恢复默认 beside it.
  const c = app({ nick: '阿狸' });
  assert.equal(c.nick().value, '阿狸');
  assert.equal(c.nreset().hidden, false);
  assert.deepEqual(nbusy(c), [null, 'true', null, false]);
  // No general pane: nothing mounted, and 通用 shown reads nothing.
  const none = app({ pane: false });
  none.context.window.ClowderOwnerAvatar.open();
  none.render();
  assert.equal(none.asks.length, 0);
});

test('猫怎么称呼你 is read each time 通用 is shown (openSettings), one read at a time, never for another section or the phone\'s 设置 home; the name read is the field\'s, the sidebar\'s and the greeting\'s, and never written over an edit under way', async () => {
  const s = app();
  s.render();
  await s.open('about');
  await s.open('general', { home: true });
  assert.equal(s.asks.length, 0, 'not read for 关于 or the phone\'s home');
  await s.open('general');
  assert.equal(s.asks.length, 1);
  const ask = s.asks[0]!;
  assert.deepEqual([ask.method, ask.path, ask.opt.credentials, ask.opt.body], ['GET', NICK, 'same-origin', undefined]);
  // Shown again while it is on its way: not read twice. Meanwhile nothing is held back.
  await s.open('general');
  assert.equal(s.asks.length, 1);
  assert.deepEqual(nbusy(s), [null, 'true', null, false]);
  assert.ok(s.nerr().hidden);
  await ask.answer(200, { nickname: '阿狸' });
  assert.equal(s.nick().value, '阿狸');
  assert.deepEqual([s.context.state.ownerNickname, s.context.state.ownerName], ['阿狸', '阿狸']);
  assert.equal(s.meName(), '阿狸', '我\'s menu says it');
  assert.match(s.greeting(), greets('阿狸'));
  assert.equal(s.nreset().hidden, false);
  // Read again the next time: changed elsewhere back to the cats' own way.
  await s.open('general');
  assert.equal(s.asks.length, 2);
  await s.asks[1]!.answer(200, { nickname: '' });
  assert.equal(s.nick().value, '');
  assert.ok(s.nreset().hidden);
  assert.deepEqual([s.context.state.ownerNickname, s.context.state.ownerName], ['', '你']);
  assert.equal(s.meName(), '你');
  assert.match(s.greeting(), greets(''), 'no name in the greeting');
  // An edit under way is never written over: the name in use changes under it, the edit stays, Escape puts back the new name.
  s.nick().focus();
  s.type('小林');
  await s.open('general');
  await s.asks[2]!.answer(200, { nickname: '阿狸' });
  assert.equal(s.nick().value, '小林');
  assert.equal(s.context.state.ownerNickname, '阿狸');
  assert.equal(s.meName(), '阿狸');
  assert.equal(s.save().getAttribute('aria-disabled'), null, 'still a change to save');
  s.nick().key('Escape');
  assert.equal(s.nick().value, '阿狸');
  // Not edited: it follows again.
  await s.open('general');
  await s.asks[3]!.answer(200, { nickname: '团团' });
  assert.equal(s.nick().value, '团团');
});

test('a read sent before a save never draws over the save\'s answer, and 通用 shown while a save is on its way is not read', async () => {
  const s = app({ nick: '阿狸' });
  s.render();
  await s.open();
  const read = s.asks[0]!;
  s.type('小林');
  s.save().click();
  assert.equal(s.asks.length, 2);
  assert.equal(s.asks[1]!.method, 'PUT');
  await s.open();
  assert.equal(s.asks.length, 2, 'not read while a save is on its way');
  await s.asks[1]!.answer(200, { nickname: '小林', owner_name: '小林' });
  await read.answer(200, { nickname: '阿狸' });
  assert.equal(s.nick().value, '小林');
  assert.equal(s.context.state.ownerNickname, '小林');
  assert.equal(s.meName(), '小林');
  // The next time 通用 is shown it is read again.
  await s.open();
  assert.equal(s.asks.length, 3);
  assert.equal(s.asks[2]!.method, 'GET');
  // With no read on its way either: 通用 shown while a save is on its way reads nothing.
  await s.asks[2]!.answer(200, { nickname: '小林' });
  s.type('团团');
  s.nick().key('Enter');
  assert.equal(s.asks[3]!.method, 'PUT');
  await s.open();
  assert.equal(s.asks.length, 4, 'its answer will be newer than any read');
  await s.asks[3]!.answer(200, { nickname: '团团', owner_name: '团团' });
  await s.open();
  assert.equal(s.asks.length, 5);
});

test('a read that failed is never taken for the name in use: it says so under the card with 重试, and until a read works the field and both buttons do nothing — no empty name is ever sent over the real one', async () => {
  const cases: Array<[string, (a: Ask) => Promise<void>, string]> = [
    ['500', a => a.answer(500, { error: '没能读到称呼设置' }), '没读到称呼：服务出了点问题，请稍后再试。'],
    ['503, the engine away', a => a.answer(503, { error: 'Clowder AI 运行时未连接，请运行 npm run runtime:start。' }), '没读到称呼：服务出了点问题，请稍后再试。'],
    ['no connection', a => a.fail(), '没读到称呼：连不上 clowder-bot。'],
    ['200 without a name', a => a.answer(200, {}), '没读到称呼：操作失败，稍后再试。'],
    ['200 with a name that is no text', a => a.answer(200, { nickname: 42 }), '没读到称呼：操作失败，稍后再试。'],
  ];
  for (const [what, end, said] of cases) {
    const s = app({ nick: '阿狸' });
    s.render();
    await s.open();
    await end(s.asks[0]!);
    assert.equal(text(s.nsaid()), said, what);
    assert.ok(!s.nerr().hidden && !s.retry().hidden, what);
    assert.equal(text(s.retry()), '重试', what);
    // The field keeps the session's name, read-only and drawn as off; both buttons do nothing.
    assert.equal(s.nick().value, '阿狸', what);
    assert.equal(s.nick().getAttribute('aria-disabled'), 'true', what);
    assert.deepEqual(nbusy(s), [null, 'true', 'true', true], what);
    // Pressed anyway (even with the field emptied): nothing is sent.
    s.nreset().click();
    s.save().click();
    s.nick().key('Enter');
    s.type('');
    s.save().click();
    s.nick().key('Enter');
    assert.equal(s.asks.length, 1, what + ': nothing sent');
    assert.equal(text(s.nsaid()), said, what + ': still said');
    assert.equal(s.context.state.ownerNickname, '阿狸', what);
    assert.equal(s.meName(), '阿狸', what);
    // 头像 is not held back.
    assert.equal(s.up().getAttribute('aria-disabled'), null, what);
  }
  // 重试: read again, saying so and keeping focus; what was said goes until it answers, so a second failure is said again.
  const s = app({ nick: '阿狸' });
  await s.open();
  await s.asks[0]!.answer(500);
  s.retry().focus();
  s.retry().click();
  assert.equal(s.asks.length, 2);
  assert.deepEqual([s.asks[1]!.method, s.asks[1]!.path], ['GET', NICK]);
  assert.deepEqual([text(s.retry()), s.retry().getAttribute('aria-busy'), s.retry().getAttribute('aria-disabled')], ['正在重试…', 'true', 'true']);
  assert.equal(text(s.nsaid()), '');
  assert.ok(!s.nerr().hidden);
  same(s.doc.activeElement, s.retry());
  assert.equal(s.retry().disabled, false, 'never disabled: focus stays');
  s.retry().click();
  await s.open();
  assert.equal(s.asks.length, 2, 'one read at a time');
  await s.asks[1]!.fail();
  assert.equal(text(s.nsaid()), '没读到称呼：连不上 clowder-bot。');
  assert.deepEqual([text(s.retry()), s.retry().getAttribute('aria-busy'), s.retry().getAttribute('aria-disabled')], ['重试', null, null]);
  same(s.doc.activeElement, s.retry());
  // A read that works: the line and 重试 go, focus on 重试 moves to the field, the row works again.
  s.retry().click();
  await s.asks[2]!.answer(200, { nickname: '小林' });
  assert.ok(s.nerr().hidden && s.retry().hidden);
  same(s.doc.activeElement, s.nick());
  assert.equal(s.nick().value, '小林');
  assert.equal(s.nick().getAttribute('aria-disabled'), null);
  assert.deepEqual(nbusy(s), [null, 'true', null, false]);
  assert.deepEqual([s.context.state.ownerNickname, s.meName()], ['小林', '小林']);
  s.type('阿狸');
  s.nick().key('Enter');
  assert.equal(s.asks[3]!.method, 'PUT');
  // A read failing after one worked holds the row back again; the next 通用 whose read works lets it go, focus left where it was.
  const t = app();
  await t.open();
  await t.asks[0]!.answer(200, { nickname: '阿狸' });
  await t.open();
  await t.asks[1]!.answer(502);
  assert.deepEqual(nbusy(t), [null, 'true', 'true', true]);
  const other = t.doc.createElement('button'); t.doc.body.append(other); other.focus();
  await t.open();
  await t.asks[2]!.answer(200, { nickname: '阿狸' });
  assert.ok(t.nerr().hidden);
  assert.deepEqual(nbusy(t), [null, 'true', null, false]);
  same(t.doc.activeElement, other);
});

test('保存 only with a change; Enter in the field saves (not while an IME composes); one PUT of the trimmed name as JSON; while it is on its way the field is read-only, the buttons keep focus and do nothing and 保存 says 正在保存…; the server\'s answer is the name in the field, 我\'s menu and the greeting at once', async () => {
  const s = app();
  s.render();
  await s.open();
  await s.asks[0]!.answer(200, { nickname: '' });
  s.save().click();
  s.nick().key('Enter');
  assert.equal(s.asks.length, 1, 'nothing to save');
  // Spaces alone are no change either.
  s.type('   ');
  assert.equal(s.save().getAttribute('aria-disabled'), 'true');
  s.nick().key('Enter');
  assert.equal(s.asks.length, 1);
  s.nick().focus();
  s.type('  阿狸 ');
  assert.equal(s.save().getAttribute('aria-disabled'), null);
  // An IME composing: its Enter is not ours.
  const composing = s.nick().key('Enter', { isComposing: true });
  s.nick().key('Enter', { keyCode: 229 });
  assert.equal(s.asks.length, 1);
  assert.equal(composing.defaultPrevented, false);
  const enter = s.nick().key('Enter');
  assert.ok(enter.defaultPrevented);
  assert.equal(s.asks.length, 2);
  const put = s.asks[1]!;
  assert.deepEqual([put.method, put.path, put.opt.credentials, { ...put.opt.headers }], ['PUT', NICK, 'same-origin', { 'Content-Type': 'application/json' }]);
  assert.deepEqual(JSON.parse(put.opt.body), { nickname: '阿狸' });
  // On its way: busy, the field read-only, focus where it was, 保存 saying so; never disabled.
  assert.deepEqual(nbusy(s), ['true', 'true', 'true', true]);
  assert.equal(text(s.save()), '正在保存…');
  assert.equal(text(s.nreset()), '恢复默认');
  same(s.doc.activeElement, s.nick());
  assert.equal(s.save().disabled || s.nick().disabled, false);
  // Not said before the server has it.
  assert.deepEqual([s.context.state.ownerNickname, s.meName()], ['', '你']);
  // Pressed again: nothing.
  s.nick().key('Enter');
  s.save().click();
  assert.equal(s.asks.length, 2);
  await put.answer(200, { nickname: '阿狸', owner_name: '阿狸' });
  assert.equal(s.nick().value, '阿狸', 'the name as the server keeps it');
  assert.deepEqual([s.context.state.ownerNickname, s.context.state.ownerName], ['阿狸', '阿狸']);
  assert.equal(s.meName(), '阿狸');
  assert.match(s.greeting(), greets('阿狸'));
  assert.equal(s.nreset().hidden, false);
  assert.deepEqual(nbusy(s), [null, 'true', null, false]);
  assert.equal(text(s.save()), '保存');
  same(s.doc.activeElement, s.nick());
  assert.ok(s.nerr().hidden);
  assert.deepEqual(busy(s), [null, null, null], '头像 was never busy');
  // 保存 pressed: focus stays on it, now with nothing to save.
  s.type('小林');
  s.save().focus();
  s.save().click();
  await s.asks[2]!.answer(200, { nickname: '小林', owner_name: '小林' });
  same(s.doc.activeElement, s.save());
  assert.equal(s.save().getAttribute('aria-disabled'), 'true');
  assert.equal(s.meName(), '小林');
  // An answer without owner_name: the name itself.
  s.type('团团');
  s.save().click();
  await s.asks[3]!.answer(200, { nickname: '团团' });
  assert.deepEqual([s.context.state.ownerName, s.meName()], ['团团', '团团']);
});

test('Escape in the field puts back an unsaved edit and goes no further, so 设置 stays open; with nothing changed, or while a save is on its way, it goes on and closes 设置; an IME\'s own Escape does neither', async () => {
  const s = app({ nick: '阿狸' });
  await s.open();
  await s.asks[0]!.answer(200, { nickname: '阿狸' });
  s.nick().focus();
  s.type('小林');
  const esc = s.nick().key('Escape');
  assert.equal(s.nick().value, '阿狸');
  assert.ok(esc.defaultPrevented);
  assert.equal(s.closed.length, 0, '设置 stays open');
  assert.equal(s.save().getAttribute('aria-disabled'), 'true');
  same(s.doc.activeElement, s.nick());
  // Nothing changed now: Escape is 设置's.
  s.nick().key('Escape');
  assert.equal(s.closed.length, 1);
  // Only spaces added: still an edit, put back.
  s.type('阿狸 ');
  s.nick().key('Escape');
  assert.equal(s.nick().value, '阿狸');
  assert.equal(s.closed.length, 1);
  // An IME composing uses Escape itself.
  s.type('小');
  s.nick().key('Escape', { isComposing: true });
  assert.equal(s.nick().value, '小');
  assert.equal(s.closed.length, 1);
  // What was said about the edit goes with it.
  s.type('a\nb');
  s.nick().key('Enter');
  assert.ok(!s.nerr().hidden);
  s.nick().key('Escape');
  assert.equal(s.nick().value, '阿狸');
  assert.ok(s.nerr().hidden);
  // While a save is on its way there is nothing to put back: 设置 closes as usual, the save goes on.
  s.type('小林');
  s.nick().key('Enter');
  s.nick().key('Escape');
  assert.equal(s.closed.length, 2);
  assert.equal(s.nick().value, '小林');
  await s.asks[1]!.answer(200, { nickname: '小林', owner_name: '小林' });
  assert.equal(s.meName(), '小林');
});

test('a name is checked before it is sent, with the server\'s rule: more than 64 characters once trimmed, a line break or a control character is refused here in plain words and nothing is sent; exactly 64 (spaces around it trimmed) is fine', async () => {
  const s = app();
  await s.open();
  await s.asks[0]!.answer(200, { nickname: '' });
  const M = s.context.window.ClowderOwnerAvatar;
  assert.equal(M.NICK_MAX, 64);
  const SAID = '没保存：称呼最多 64 个字，且不能换行。';
  for (const bad of ['猫'.repeat(65), ' ' + 'a'.repeat(65) + ' ', 'a\nb', 'ab\n', 'a\rb', 'a\tb', 'a\x00b', 'a\x7fb', '\x1f']) {
    const what = JSON.stringify(bad);
    assert.equal(M.nickProblem(bad), SAID, what);
    s.type(bad);
    s.nick().key('Enter');
    s.save().click();
    assert.equal(s.asks.length, 1, what + ' is not sent');
    assert.equal(text(s.nsaid()), SAID, what);
    assert.ok(!s.nerr().hidden && s.retry().hidden, what);
    assert.equal(s.nick().value, bad, what + ': kept to fix');
    assert.deepEqual(nbusy(s), [null, null, null, false], what);
    assert.equal(s.context.state.ownerNickname, '', what);
  }
  // Typing again: what was said goes.
  s.type('阿');
  assert.ok(s.nerr().hidden);
  for (const ok of ['猫'.repeat(64), '  ' + '猫'.repeat(64) + '  ', '你', '大当家', 'Ali 阿狸']) assert.equal(M.nickProblem(ok), null, ok);
  s.type('  ' + '猫'.repeat(64) + '  ');
  s.nick().key('Enter');
  assert.equal(s.asks.length, 2);
  assert.deepEqual(JSON.parse(s.asks[1]!.opt.body), { nickname: '猫'.repeat(64) });
});

test('an emptied field and 恢复默认 both go back to the cats\' own way (PUT {nickname: null}); 恢复默认 says 正在恢复…, goes once the answer is back and focus on it moves to the field; 我\'s menu says 你 again and the greeting no name', async () => {
  const s = app({ nick: '阿狸' });
  s.render();
  await s.open();
  await s.asks[0]!.answer(200, { nickname: '阿狸' });
  // Emptied, then 保存.
  s.type('');
  assert.equal(s.save().getAttribute('aria-disabled'), null);
  s.save().focus();
  s.save().click();
  assert.deepEqual(JSON.parse(s.asks[1]!.opt.body), { nickname: null });
  await s.asks[1]!.answer(200, { nickname: '', owner_name: '你' });
  assert.equal(s.nick().value, '');
  assert.ok(s.nreset().hidden);
  assert.deepEqual([s.context.state.ownerNickname, s.context.state.ownerName, s.meName()], ['', '你', '你']);
  assert.match(s.greeting(), greets(''));
  same(s.doc.activeElement, s.save(), '保存 stays');
  // 恢复默认, with an edit under way (it goes too).
  s.type('阿狸');
  s.nick().key('Enter');
  await s.asks[2]!.answer(200, { nickname: '阿狸', owner_name: '阿狸' });
  s.type('小林');
  s.nreset().focus();
  s.nreset().click();
  assert.deepEqual([s.asks[3]!.method, s.asks[3]!.path, JSON.parse(s.asks[3]!.opt.body)], ['PUT', NICK, { nickname: null }]);
  assert.equal(text(s.nreset()), '正在恢复…');
  assert.equal(text(s.save()), '保存');
  assert.deepEqual(nbusy(s), ['true', 'true', 'true', true]);
  same(s.doc.activeElement, s.nreset());
  s.nreset().click();
  s.save().click();
  assert.equal(s.asks.length, 4);
  assert.equal(s.meName(), '阿狸', 'not before the server says so');
  await s.asks[3]!.answer(200, { nickname: '', owner_name: '你' });
  assert.equal(s.nick().value, '');
  assert.ok(s.nreset().hidden);
  assert.equal(text(s.nreset()), '恢复默认');
  same(s.doc.activeElement, s.nick(), 'focus moves from the button that went to the field');
  assert.deepEqual(nbusy(s), [null, 'true', null, false]);
  assert.equal(s.meName(), '你');
  assert.match(s.greeting(), greets(''));
  // Focus elsewhere meanwhile is left where it is.
  const t = app({ nick: '阿狸' });
  await t.open();
  await t.asks[0]!.answer(200, { nickname: '阿狸' });
  t.nreset().click();
  const other = t.doc.createElement('button'); t.doc.body.append(other); other.focus();
  await t.asks[1]!.answer(200, { nickname: '', owner_name: '你' });
  same(t.doc.activeElement, other);
});

test('a save that failed keeps the name in use and the edit in the field, and says why under the card: a refusal (4xx) in the server\'s words as 没保存; a 5xx in the server\'s own words as it is (it says whether the name was saved); no answer, any other 5xx or an answer without the name as 没能确认是否已保存, with 重试 — only what is sure not to have been saved is called unsaved (Codex review); 401 signs in again', async () => {
  // The last column: 重试 beside it (the save may have happened all the same).
  const cases: Array<[string, (a: Ask) => Promise<void>, string, boolean]> = [
    ['400', a => a.answer(400, { error: '称呼最多 64 个字，且不能换行' }), '没保存：称呼最多 64 个字，且不能换行。', false],
    ['400 without a reason', a => a.answer(400, 'Bad Request'), '没保存：出错了。', false],
    ['502, not confirmed', a => a.answer(502, { error: '没能确认称呼是否已保存，请刷新后查看' }), '没能确认称呼是否已保存，请刷新后查看。', true],
    ['502, not read first', a => a.answer(502, { error: '没能读到当前设置，这次没有保存' }), '没能读到当前设置，这次没有保存。', false],
    ['500 in other words', a => a.answer(500, { error: 'boom' }), '没能确认是否已保存：服务出了点问题，请稍后再试。', true],
    ['503, the engine away', a => a.answer(503, { error: 'Clowder AI 运行时未连接，请运行 npm run runtime:start。' }), '没能确认是否已保存：服务出了点问题，请稍后再试。', true],
    ['502, not JSON', a => a.answer(502, '<html>Bad Gateway</html>'), '没能确认是否已保存：服务出了点问题，请稍后再试。', true],
    ['no connection', a => a.fail(), '没能确认是否已保存：连不上 clowder-bot。', true],
    ['200 without a name', a => a.answer(200, {}), '没能确认是否已保存：服务出了点问题，请稍后再试。', true],
  ];
  for (const [what, end, said, check] of cases) {
    const s = app({ nick: '阿狸' });
    s.render();
    await s.open();
    await s.asks[0]!.answer(200, { nickname: '阿狸' });
    s.nick().focus();
    s.type('小林');
    s.nick().key('Enter');
    await end(s.asks[1]!);
    assert.equal(text(s.nsaid()), said, what);
    assert.ok(!s.nerr().hidden, what);
    assert.equal(s.retry().hidden, !check, what + ': 重试');
    if (check) assert.deepEqual([text(s.retry()), s.retry().getAttribute('aria-disabled'), s.retry().getAttribute('aria-busy')], ['重试', null, null], what);
    assert.equal(s.nick().value, '小林', what + ': the edit stays');
    assert.deepEqual([s.context.state.ownerNickname, s.meName()], ['阿狸', '阿狸'], what + ': nothing changed');
    assert.deepEqual(nbusy(s), [null, null, null, false], what);
    assert.deepEqual([s.nreset().hidden, text(s.save())], [false, '保存'], what);
    same(s.doc.activeElement, s.nick(), what + ': focus stays');
    assert.equal(s.nick().getAttribute('aria-disabled'), null, what + ': the field still works');
    // The next try clears what was said (and 重试).
    s.nick().key('Enter');
    assert.ok(s.nerr().hidden && s.retry().hidden, what);
    assert.equal(s.asks.length, 3, what);
    assert.equal(s.asks[2]!.method, 'PUT', what);
  }
  // A save the server could not confirm, read back the next time 通用 is shown: settled, nothing left said.
  const u = app({ nick: '阿狸' });
  await u.open();
  await u.asks[0]!.answer(200, { nickname: '阿狸' });
  u.type('小林');
  u.nick().key('Enter');
  await u.asks[1]!.answer(502, { error: '没能确认称呼是否已保存，请刷新后查看' });
  await u.open();
  await u.asks[2]!.answer(200, { nickname: '小林' });
  assert.ok(u.nerr().hidden);
  assert.deepEqual([u.nick().value, u.context.state.ownerNickname, u.save().getAttribute('aria-disabled')], ['小林', '小林', 'true']);
  // 恢复默认 refused: the name and 恢复默认 stay, focus on it too; typing clears what was said.
  const r = app({ nick: '阿狸' });
  await r.open();
  await r.asks[0]!.answer(200, { nickname: '阿狸' });
  r.nreset().focus();
  r.nreset().click();
  await r.asks[1]!.answer(500);
  assert.equal(text(r.nsaid()), '没能确认是否已保存：服务出了点问题，请稍后再试。');
  assert.ok(!r.retry().hidden);
  assert.deepEqual([r.nreset().hidden, text(r.nreset()), r.doc.activeElement === r.nreset(), r.nick().value], [false, '恢复默认', true, '阿狸']);
  r.type('阿');
  assert.ok(r.nerr().hidden && r.retry().hidden);
  // Signed out meanwhile (401): the shell's own way back in, which takes the name, the edit and what was said with it.
  const l = app({ nick: '阿狸' });
  l.render();
  await l.open();
  await l.asks[0]!.answer(200, { nickname: '阿狸' });
  l.type('小林');
  l.nick().key('Enter');
  await l.asks[1]!.answer(401, { error: 'unauthorized' });
  assert.deepEqual(l.log, ['account login 登录已过期，请重新登录']);
  assert.deepEqual([l.context.state.ownerNickname, l.context.state.ownerName, l.nick().value], ['', '', '']);
  assert.ok(l.nerr().hidden && l.nreset().hidden);
  assert.deepEqual(nbusy(l), [null, 'true', null, false]);
});

test('a save that may have happened (no answer, server trouble, an answer without the name) has 重试 beside it, which reads the name back: the one sent is in use and the line goes, focus on 重试 moving to the field; else 没保存。 The field still works meanwhile, so it can be saved again, and that save\'s answer settles it; typing or signing out lets it go (Codex review)', async () => {
  // Read back and found: the field, 我's menu and the greeting have the name; nothing is left to save.
  const s = app({ nick: '阿狸' });
  s.render();
  await s.open();
  await s.asks[0]!.answer(200, { nickname: '阿狸' });
  s.type('小林');
  s.nick().key('Enter');
  await s.asks[1]!.fail();
  assert.equal(text(s.nsaid()), '没能确认是否已保存：连不上 clowder-bot。');
  assert.deepEqual([s.context.state.ownerNickname, s.meName()], ['阿狸', '阿狸'], 'not before a read says so');
  assert.deepEqual(nbusy(s), [null, null, null, false], 'nothing held back');
  s.retry().focus();
  s.retry().click();
  assert.deepEqual([s.asks.length, s.asks[2]!.method, s.asks[2]!.path], [3, 'GET', NICK]);
  assert.deepEqual([text(s.retry()), s.retry().getAttribute('aria-busy'), s.retry().getAttribute('aria-disabled')], ['正在重试…', 'true', 'true']);
  assert.equal(text(s.nsaid()), '');
  assert.ok(!s.nerr().hidden);
  same(s.doc.activeElement, s.retry());
  s.retry().click();
  assert.equal(s.asks.length, 3, 'one read at a time');
  await s.asks[2]!.answer(200, { nickname: '小林' });
  assert.ok(s.nerr().hidden && s.retry().hidden);
  same(s.doc.activeElement, s.nick(), 'focus on 重试 as it goes moves to the field');
  assert.deepEqual([s.nick().value, s.context.state.ownerNickname, s.meName(), s.save().getAttribute('aria-disabled')], ['小林', '小林', '小林', 'true']);
  assert.match(s.greeting(), greets('小林'));
  // Read back and not found: 没保存。, the edit kept and 保存 ready; saving again clears it.
  const n = app({ nick: '阿狸' });
  n.render();
  await n.open();
  await n.asks[0]!.answer(200, { nickname: '阿狸' });
  n.type('小林');
  n.nick().key('Enter');
  await n.asks[1]!.answer(500);
  n.retry().focus();
  n.retry().click();
  await n.asks[2]!.answer(200, { nickname: '阿狸' });
  assert.equal(text(n.nsaid()), '没保存。');
  assert.ok(!n.nerr().hidden && n.retry().hidden);
  same(n.doc.activeElement, n.nick());
  assert.deepEqual([n.nick().value, n.context.state.ownerNickname, n.meName()], ['小林', '阿狸', '阿狸']);
  assert.deepEqual(nbusy(n), [null, null, null, false]);
  n.nick().key('Enter');
  assert.deepEqual([n.asks[3]!.method, JSON.parse(n.asks[3]!.opt.body)], ['PUT', { nickname: '小林' }]);
  assert.ok(n.nerr().hidden);
  // Saved again straight away, without 重试: the answer settles it.
  const a = app({ nick: '阿狸' });
  await a.open();
  await a.asks[0]!.answer(200, { nickname: '阿狸' });
  a.type('小林');
  a.nick().key('Enter');
  await a.asks[1]!.answer(200, {});
  assert.ok(!a.retry().hidden);
  a.nick().key('Enter');
  assert.ok(a.nerr().hidden && a.retry().hidden);
  await a.asks[2]!.answer(200, { nickname: '小林', owner_name: '小林' });
  await a.open();
  await a.asks[3]!.answer(200, { nickname: '小林' });
  assert.ok(a.nerr().hidden);
  // 恢复默认 that may have happened: the cats' own way read back settles it (恢复默认 goes); the old name read back is 没保存。
  const r = app({ nick: '阿狸' });
  r.render();
  await r.open();
  await r.asks[0]!.answer(200, { nickname: '阿狸' });
  r.nreset().click();
  await r.asks[1]!.fail();
  assert.equal(text(r.nsaid()), '没能确认是否已保存：连不上 clowder-bot。');
  r.retry().focus();
  r.retry().click();
  await r.asks[2]!.answer(200, { nickname: '' });
  assert.ok(r.nerr().hidden && r.retry().hidden && r.nreset().hidden);
  same(r.doc.activeElement, r.nick());
  assert.deepEqual([r.nick().value, r.context.state.ownerNickname, r.meName()], ['', '', '你']);
  const k = app({ nick: '阿狸' });
  await k.open();
  await k.asks[0]!.answer(200, { nickname: '阿狸' });
  k.nreset().click();
  await k.asks[1]!.answer(502, { error: '没能确认称呼是否已恢复默认，请刷新后查看' });
  assert.equal(text(k.nsaid()), '没能确认称呼是否已恢复默认，请刷新后查看。');
  k.retry().click();
  await k.asks[2]!.answer(200, { nickname: '阿狸' });
  assert.equal(text(k.nsaid()), '没保存。', 'the field holds the name in use, but 恢复默认 did not happen');
  assert.ok(k.retry().hidden && !k.nreset().hidden);
  // A read back that fails holds the row back as any failed read does; the next one that works still settles the save.
  const f = app({ nick: '阿狸' });
  await f.open();
  await f.asks[0]!.answer(200, { nickname: '阿狸' });
  f.type('小林');
  f.nick().key('Enter');
  await f.asks[1]!.answer(500);
  f.retry().focus();
  f.retry().click();
  await f.asks[2]!.fail();
  assert.equal(text(f.nsaid()), '没读到称呼：连不上 clowder-bot。');
  assert.ok(!f.retry().hidden);
  assert.deepEqual(nbusy(f), [null, 'true', 'true', true]);
  same(f.doc.activeElement, f.retry());
  f.retry().click();
  await f.asks[3]!.answer(200, { nickname: '阿狸' });
  assert.equal(text(f.nsaid()), '没保存。');
  assert.ok(f.retry().hidden);
  same(f.doc.activeElement, f.nick());
  assert.equal(f.nick().value, '小林');
  // Typing leaves it: the line and 重试 go, and a later read says nothing about it.
  const t = app({ nick: '阿狸' });
  await t.open();
  await t.asks[0]!.answer(200, { nickname: '阿狸' });
  t.type('小林');
  t.nick().key('Enter');
  await t.asks[1]!.fail();
  t.type('小林林');
  assert.ok(t.nerr().hidden && t.retry().hidden);
  await t.open();
  await t.asks[2]!.answer(200, { nickname: '阿狸' });
  assert.ok(t.nerr().hidden);
  assert.equal(t.nick().value, '小林林');
  // Signing out takes it with the rest.
  const o = app({ nick: '阿狸' });
  await o.open();
  await o.asks[0]!.answer(200, { nickname: '阿狸' });
  o.type('小林');
  o.nick().key('Enter');
  await o.asks[1]!.fail();
  o.forget();
  assert.ok(o.nerr().hidden && o.retry().hidden);
});

test('the name follows the session: page load and the sign-in form give the field, 我\'s menu and the greeting their name before the app shows; signing out takes the name, an edit, a failed read and what was said with it, and answers still on their way are dropped', async () => {
  const s = app();
  s.render();
  await s.session({ authed: true, owner: 'local', owner_name: '阿狸', owner_nickname: '阿狸', owner_avatar_url: '' });
  assert.deepEqual([s.context.state.ownerNickname, s.context.state.ownerName, s.nick().value, s.meName()], ['阿狸', '阿狸', '阿狸', '阿狸']);
  assert.equal(s.nreset().hidden, false);
  assert.equal(s.log[0], 'showApp');
  await s.session({ authed: true, owner_name: '你', owner_nickname: '' });
  assert.deepEqual([s.nick().value, s.meName()], ['', '你']);
  assert.ok(s.nreset().hidden);
  // A server from before item 77 (no owner_nickname): the cats' own way.
  await s.session({ authed: true, owner_name: '你' });
  assert.equal(s.context.state.ownerNickname, '');
  // The sign-in form (#login-code) reads the session's, over the sign-in's own owner_name.
  const l = app();
  l.doc.getElementById('login-form')!.dispatch('submit', { preventDefault() {} });
  await settle();
  await l.asks[0]!.answer(200, { owner: 'local', owner_name: '你' });
  assert.equal(l.asks[1]!.path, '/xbot-api/session');
  await l.asks[1]!.answer(200, { authed: true, owner_name: '小林', owner_nickname: '小林' });
  assert.deepEqual([l.context.state.ownerNickname, l.context.state.ownerName, l.nick().value, l.meName()], ['小林', '小林', '小林', '小林']);
  assert.equal(l.log[0], 'showApp');
  // Signing out with an edit and a save on its way: all of it goes; the late answer is not drawn.
  const o = app({ nick: '阿狸' });
  o.render();
  await o.open();
  await o.asks[0]!.answer(200, { nickname: '阿狸' });
  o.type('小林');
  o.nick().key('Enter');
  o.forget();
  assert.deepEqual([o.context.state.ownerNickname, o.context.state.ownerName, o.nick().value, o.meName()], ['', '', '', '我']);
  assert.ok(o.nreset().hidden && o.nerr().hidden);
  assert.deepEqual(nbusy(o), [null, 'true', null, false], 'the next owner can save at once');
  await o.asks[1]!.answer(200, { nickname: '小林', owner_name: '小林' });
  assert.deepEqual([o.context.state.ownerNickname, o.nick().value], ['', ''], 'the late answer is not drawn');
  // A refusal from before signing out is not said to the next owner.
  const q = app({ nick: '阿狸' });
  await q.open();
  await q.asks[0]!.answer(200, { nickname: '阿狸' });
  q.type('小林');
  q.nick().key('Enter');
  q.forget();
  await q.asks[1]!.answer(500);
  assert.ok(q.nerr().hidden);
  // A failed read goes too, and a read still on its way does not hold back the next sign-in's.
  const p = app({ nick: '阿狸' });
  await p.open();
  await p.asks[0]!.answer(500);
  assert.ok(!p.nerr().hidden);
  await p.open();
  p.retry().click();
  p.forget();
  assert.ok(p.nerr().hidden && p.retry().hidden);
  assert.deepEqual(nbusy(p), [null, 'true', null, false]);
  await p.session({ authed: true, owner_name: '小林', owner_nickname: '小林' });
  await p.open();
  assert.equal(p.asks.length, 3, 'read at once for the new sign-in');
  await p.asks[1]!.answer(200, { nickname: '阿狸' });
  assert.equal(p.nick().value, '小林', 'the stale read is dropped');
  await p.open();
  assert.equal(p.asks.length, 3, 'nor does it end the new read: still one at a time');
  await p.asks[2]!.answer(200, { nickname: '小林' });
  assert.deepEqual([p.nick().value, p.meName()], ['小林', '小林']);
});

test('the session expiring (a 401 from any request) while 猫怎么称呼你 is read or saved: the answer that comes after the next sign-in (200, 401, 500 or no connection) is dropped — never drawn over that sign-in\'s name and never signing it out; the new sign-in\'s own 401 still signs out', async () => {
  const EXPIRED = 'account login 登录已过期，请重新登录';
  const starts: Array<[string, (s: ReturnType<typeof app>) => Promise<void>]> = [
    ['a read', async s => { await s.open(); }],
    ['a save', async s => { await s.open(); await s.asks[0]!.answer(200, { nickname: '阿狸' }); s.type('团团'); s.nick().key('Enter'); }],
    ['恢复默认', async s => { await s.open(); await s.asks[0]!.answer(200, { nickname: '阿狸' }); s.nreset().click(); }],
  ];
  const lates: Array<[string, (a: Ask) => Promise<void>]> = [
    ['200', a => a.answer(200, { nickname: '团团', owner_name: '团团' })],
    ['401', a => a.answer(401, { error: 'unauthorized' })],
    ['500', a => a.answer(500, { error: 'boom' })],
    ['no connection', a => a.fail()],
  ];
  for (const [action, start] of starts) for (const [late, end] of lates) {
    const what = action + ', answered late with ' + late;
    const s = app({ nick: '阿狸' });
    s.render();
    await start(s);
    const pending = s.asks[s.asks.length - 1]!;
    assert.equal(pending.path, NICK, what);
    // Another request finds the session gone: apiFetch → the real showLogin(true).
    const other = s.request('/xbot-api/status');
    await s.asks[s.asks.length - 1]!.answer(401, { error: 'unauthorized' });
    await other;
    assert.deepEqual(s.logins, [true], what);
    assert.deepEqual([s.context.state.ownerNickname, s.nick().value], ['', ''], what + ': the name goes with the session');
    assert.deepEqual(nbusy(s), [null, 'true', null, false], what + ': nothing stays busy');
    // Signed in again, with this sign-in's own name.
    await s.session({ authed: true, owner: 'local', owner_name: '小林', owner_nickname: '小林' });
    assert.deepEqual([s.nick().value, s.meName()], ['小林', '小林'], what);
    // The answer from before arrives now: it says nothing and changes nothing.
    await end(pending);
    assert.deepEqual(s.logins, [true], what + ': showLogin is not called again');
    assert.deepEqual(s.log.filter(x => x.startsWith('account')), [EXPIRED], what);
    assert.equal(s.context.authenticated, true, what);
    assert.deepEqual([s.context.state.ownerNickname, s.context.state.ownerName, s.nick().value, s.meName()], ['小林', '小林', '小林', '小林'], what);
    assert.ok(s.nerr().hidden, what + ': nothing said');
    assert.deepEqual(nbusy(s), [null, 'true', null, false], what);
    // The new sign-in's own read is its own: a 401 there signs out.
    await s.open();
    const mine = s.asks[s.asks.length - 1]!;
    assert.deepEqual([mine.method, mine.path], ['GET', NICK], what);
    await mine.answer(401, { error: 'unauthorized' });
    assert.deepEqual(s.logins, [true, true], what);
  }
});

test('the wiring and the files for 猫怎么称呼你 (item 77): app.js keeps the name the session said and the hooks keep it, openSettings reads it with 已删除的群聊 when 通用 is shown, sign-out takes it; reviewed in the manifest; the row\'s styles use existing tokens only, no colour, motion or font of their own; everyday words', () => {
  assert.match(APP, /\n {4}ownerName: "",\n(?: {4}\/\/[^\n]*\n)* {4}ownerNickname: "",\n/);
  assert.match(fn('ownerSession'), /state\.ownerName = \(data && data\.owner_name\) \|\| "";\n\s+state\.ownerNickname = \(data && data\.owner_nickname\) \|\| "";[\s\S]*renderMe\(\);\n\s+showApp\(\);/);
  assert.match(LOGIN, /const session = await api\("\/xbot-api\/session"\);\n[\s\S]*?\n\s+state\.ownerNickname = session\.owner_nickname \|\| "";\n\s+state\.ownerName = session\.owner_name \|\| state\.ownerName;[\s\S]*renderMe\(\);\n\s+showApp\(\);/);
  assert.match(INIT, /\n\s+nickname: \(\) => state\.ownerNickname,\n\s+nicknameChanged: \(nickname, ownerName\) => \{\n\s+state\.ownerNickname = nickname;\n\s+state\.ownerName = ownerName \|\| nickname \|\| "你";\n\s+renderMe\(\);\n\s+paintGreeting\(\);\n\s+\},\n\s+fetch: sessionFetch,\n/);
  // Read only from openSettings, when 通用 is shown (not the phone's home), right after 已删除的群聊.
  assert.match(fn('openSettings'), /if \(home\) return;\n(?:\s+\/\/[^\n]*\n)*\s+if \(section === "general"\) groupRestore\.open\(\);\n(?:\s+\/\/[^\n]*\n)*\s+if \(section === "general"\) ownerAvatar\.open\?\.\(\);\n/);
  assert.equal((APP.match(/ownerAvatar\.open\b/g) || []).length, 1, 'read from nowhere else (no boot read, no poll)');
  assert.equal((APP.match(/\/xbot-api\/owner\/nickname/g) || []).length, 0, 'the requests are owner-avatar.js\'s own');
  // The greeting and 我's menu say owner_name (the name, else 你), as before.
  assert.match(fn('paintGreeting'), /const who = listRules\.greetName\(state\.ownerName\);/);
  assert.match(fn('renderMe'), /const name = state\.ownerName\.trim\(\);[\s\S]*\$\("me-name"\)\.textContent = name \|\| "我";/);
  // The page: mounted by the script, the general pane itself unchanged.
  const html = read('client/index.html');
  const general = /<div class="setpane" data-spane="general">([\s\S]*?)\n {3}<\/div>\n {3}<div class="setpane" data-spane="persona">/.exec(html)![1]!;
  assert.doesNotMatch(general, /称呼|oa-/);
  // The manifest.
  const manifest = JSON.parse(read('docs/xbot-frontend-manifest.json'));
  const sha = (path: string) => createHash('sha256').update(readFileSync(new URL('../' + path, import.meta.url))).digest('hex');
  for (const target of ['client/public/owner-avatar.js', 'client/public/sidebar.css']) {
    const entry = manifest.extensions.find((e: Any) => e.target === target);
    assert.ok(entry && entry.sha256 === sha(target) && /item 77/.test(entry.description + entry.attribution), target);
  }
  const appEntry = manifest.files.find((e: Any) => e.target === 'client/public/app.js');
  assert.ok(appEntry && appEntry.sha256 === sha('client/public/app.js'));
  // Styles: in sidebar.css after 头像's and before 已删除的群聊's; the field as tall as .setpage .btn, filled as 主题's select is.
  const css = read('client/public/sidebar.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(css.indexOf('.setpage .oa-acts .btn[aria-disabled="true"]') < css.indexOf('.oa-nick-row') && css.indexOf('.oa-nick-row') < css.indexOf('.gr-list[hidden]'));
  assert.match(read('client/public/app.css'), /\.setpage \.btn\{[^}]*height:32px;[^}]*background:var\(--x-fill-2\)/);
  assert.match(css, /\.oa-nick-input \{ flex: 0 1 168px; width: 168px; min-width: 88px; height: 32px; padding: 0 var\(--x-s4\); border: 0; border-radius: var\(--x-r-sm\); background: var\(--x-fill-2\); color: var\(--x-text\); \}/);
  assert.match(css, /\.oa-nick-input:hover \{ background: var\(--x-fill-3\); \}/);
  assert.match(css, /\.setpage \.oa-nick-input\[aria-disabled="true"\], \.setpage \.oa-nick-retry\[aria-disabled="true"\] \{ opacity: \.5; cursor: default; \}/);
  assert.match(css, /\.oa-nick-err\[hidden\] \{ display: none; \}/);
  assert.match(css, /\.oa-nick-row > \.tx \{ flex: 1 0 auto; white-space: nowrap; \}/);
  // On a phone the field and its buttons take the next line, the field as wide as it goes.
  const phone = /@media \(max-width: 600px\) \{\n([\s\S]*?)\n\}/.exec(css)![1]!;
  assert.match(phone, /\.oa-nick-acts \{ flex-basis: 100%; \}/);
  assert.match(phone, /\.oa-nick-input \{ flex: 1 1 auto; width: auto; \}/);
  const mine = css.split('\n').filter(l => /oa-nick/.test(l)).join('\n');
  assert.ok(mine.split('\n').length >= 10);
  assert.doesNotMatch(mine, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|font|transition|animation/i);
  for (const [, v] of mine.matchAll(/var\((--[\w-]+)\)/g)) assert.match(v!, /^--x-(fill-[123]|text|muted|s[0-9]|r-sm)$/, v);
  // Everyday words (tests/vocabulary.test.ts scans every script the page loads; said here once more for these).
  const words = [...read('client/public/owner-avatar.js').matchAll(/"([^"\n]*[㐀-鿿][^"\n]*)"/g)].map(m => m[1]!);
  for (const w of ['猫怎么称呼你', '默认', '保存', '正在保存…', '重试', '正在重试…', '没保存：称呼最多 64 个字，且不能换行。', '没读到称呼', '没能确认是否已保存：', '没保存。']) assert.ok(words.includes(w), w);
  for (const w of words) assert.doesNotMatch(w.replace(/clowder-bot/gi, ''), /Bot|Agent|session|thread|原生|会话|线程|模型|昵称|co-creator/i, w);
});

// ---------------------------------------------------------------- the files
test('the wiring: app.js keeps the photo it last heard and draws both faces from it; owner-avatar.js loads after sidebar.js and before app.js and is reviewed in the manifest; existing tokens only, no new colour, motion or font', () => {
  // State, the session, the sign-in form, signing out and the hooks.
  assert.match(APP, /\n {4}ownerAvatarUrl: "",\n/);
  assert.match(fn('ownerSession'), /state\.ownerAvatarUrl = ownerAvatar\.urlOf\(data && data\.owner_avatar_url\);[\s\S]*renderMe\(\);\n\s+showApp\(\);/);
  assert.match(LOGIN, /const session = await api\("\/xbot-api\/session"\);\n\s+state\.ownerAvatarUrl = ownerAvatar\.urlOf\(session\.owner_avatar_url\);[\s\S]*renderMe\(\);\n\s+showApp\(\);/);
  // (Since item 77 the name the cats call the owner goes with the photo: tests below.)
  const gone = /state\.ownerAvatarUrl = "";\n(?:\s+\/\/[^\n]*\n)*\s+state\.ownerNickname = "";\n\s+state\.ownerName = "";\n\s+ownerAvatar\.reset\(\);\n\s+renderMe\(\);/;
  assert.match(fn('forgetOwner'), gone);
  assert.match(fn('showLogin'), new RegExp(/notify\.reset\(\);[^\n]*\n\s+authGen\+\+;\n(?:\s+\/\/[^\n]*\n)*\s+/.source + gone.source));
  assert.match(fn('renderMe'), /ownerAvatar\.paint\(\);/);
  assert.match(INIT, /url: \(\) => state\.ownerAvatarUrl,\n\s+changed: \(url\) => \{ state\.ownerAvatarUrl = url; renderMe\(\); \},\n[\s\S]*?\n\s+fetch: sessionFetch,\n\s+explain: \(e\) => visibleError\(e\),/);
  // The session's turn: moved on by both ways a session ends; the 头像 requests check it before anything else.
  assert.match(APP, /\n {2}let authenticated = false;\n(?: {2}\/\/[^\n]*\n)* {2}let authGen = 0;\n/);
  assert.match(fn('showLogin'), /authenticated = false;\n\s+notify\.reset\(\);[^\n]*\n\s+authGen\+\+;/);
  assert.match(fn('forgetOwner'), /authGen\+\+;\n\s+state\.ownerAvatarUrl = "";/);
  // The requests are sessionFetch's (item 72's, since item 77 for 头像 too): the session's turn checked first,
  // then, for the current session, apiFetch's own rules, word for word (a 5xx in the shell's words unless serverError).
  const wrapper = fn('sessionFetch');
  assert.match(wrapper, /^\n {2}async function sessionFetch\(path, opt, serverError\) \{\n\s+const gen = authGen;\n\s+let res = null;\n\s+try \{ res = await fetch\(path, opt\); \} catch \(e\) \{\}\n\s+if \(gen !== authGen\) throw new Error\("signed out meanwhile"\);\n/);
  const shared = fn('apiFetch');
  for (const rule of ['throw new Error("连不上 clowder-bot");', 'if (res.status === 401 && authenticated) showLogin(true);', 'if (res.status >= 500 && !serverError) {', 'const err = new Error("服务出了点问题，请稍后再试。");', 'err.status = res.status;']) {
    assert.ok(shared.includes(rule) && wrapper.includes(rule), rule);
  }
  assert.ok(APP.indexOf('const ownerAvatar = window.ClowderOwnerAvatar;') < APP.indexOf('\n  function renderMe() {'));
  // The page.
  const html = read('client/index.html');
  const scripts = [...html.matchAll(/<script src="\/([^"]+)"/g)].map(m => m[1]!);
  assert.ok(scripts.indexOf('sidebar.js') < scripts.indexOf('owner-avatar.js') && scripts.indexOf('owner-avatar.js') < scripts.indexOf('app.js'));
  const general = /<div class="setpane" data-spane="general">([\s\S]*?)\n {3}<\/div>\n {3}<div class="setpane" data-spane="persona">/.exec(html)![1]!;
  assert.doesNotMatch(general, /头像|oa-/, 'mounted by the script, the page itself unchanged there');
  const manifest = JSON.parse(read('docs/xbot-frontend-manifest.json'));
  const sha = (path: string) => createHash('sha256').update(readFileSync(new URL('../' + path, import.meta.url))).digest('hex');
  for (const target of ['client/public/owner-avatar.js', 'client/public/sidebar.js', 'client/public/sidebar.css']) {
    const entry = manifest.extensions.find((e: Any) => e.target === target);
    assert.ok(entry && entry.sha256 === sha(target) && /item 70/.test(entry.description + entry.attribution), target);
  }
  // Styles: in sidebar.css with the owner's face; tokens only, no colour literal, no transition or animation of their own.
  const css = read('client/public/sidebar.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\.setsec\.oa-sec \{ margin-bottom: 22px; \}/);
  assert.match(css, /\.oa-row \.avatar\.owner \{ width: 40px; height: 40px; \}/);
  assert.match(css, /\.oa-acts \{ display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var\(--x-s3\); margin-left: auto; \}/);
  assert.match(css, /\.setpage \.oa-acts \.btn\[aria-disabled="true"\] \{ opacity: \.5; cursor: default; \}/);
  const mine = css.split('\n').filter(l => /oa-/.test(l)).join('\n');
  assert.doesNotMatch(mine, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|font|transition|animation/i);
  // Everyday words only (tests/vocabulary.test.ts scans every script the page loads; said here once more for this one).
  const words = [...read('client/public/owner-avatar.js').matchAll(/"([^"\n]*[㐀-鿿][^"\n]*)"/g)].map(m => m[1]!);
  assert.ok(words.length >= 7);
  for (const w of words) assert.doesNotMatch(w.replace(/clowder-bot/gi, ''), /Bot|Agent|session|thread|原生|会话|线程|模型/i, w);
});

// ---------------------------------------------------------------- the test DOM
test('a failed reference check on the mounted app is said in a few lines at once: node:assert never expands the DOM, its cycles and the VM\'s listeners (tests/fake-dom.ts)', () => {
  const s = app();
  let err: Any = null;
  const start = performance.now();
  assert.throws(() => assert.equal(s.doc.activeElement, s.nick()), (e: Any) => { err = e; return true; });
  const took = performance.now() - start;
  assert.ok(err instanceof assert.AssertionError);
  assert.ok(took < 100, `took ${took.toFixed(1)} ms`);
  // node:assert ignores [inspect.custom] here: it lists each node's own state
  // (tag, attributes, flags; about 680 characters for these two), never its
  // document, parent, children or listeners, so there is no cycle to follow.
  const said = err.message.slice(0, 4000);
  assert.doesNotMatch(said, /Circular|\b(doc|parent|kids|listeners|root|body|active): /, said);
  assert.ok(err.message.length < 2000, `${err.message.length} characters:\n${said}`);
});
