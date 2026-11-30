import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { Doc, El, text } from './fake-dom.js';

// 头像 in 设置 → 通用 and the owner's face in the sidebar (docs/xbot-frontend.md
// item 70). sidebar.js, colors.js and owner-avatar.js run as the classic scripts
// they are, in a VM over the small DOM of tests/fake-dom.ts, with the general
// pane as index.html has it; app.js's own pieces (the request helpers, renderMe,
// ownerSession, the sign-in form, forgetOwner, showLogin and the init hooks) are
// taken out of app.js and run beside them, so the wiring tested is the shipped
// one (what showLogin closes on the way out is stubbed). The
// server is a fetch whose answers the test gives one at a time (the contract:
// docs/xbot-api.md, tests/owner-avatar.test.ts for the routes themselves).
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

function app(opts: { url?: string; pane?: boolean } = {}) {
  const doc = new Doc();
  (doc as Any).documentElement = doc.root;
  const h = (tag: string, cls = '') => { const e = doc.createElement(tag); if (cls) e.className = cls; return e; };
  // The sidebar's face and the menu's name.
  const account = h('button', 'account-trigger'); account.id = 'account';
  const slot = h('span'); slot.id = 'me-avatar';
  const meName = h('span'); meName.id = 'me-name';
  account.append(slot);
  doc.body.append(account, meName);
  // 设置 → 通用, as index.html has it: 通用, then 主题's card (colors.js adds 配色 to it at load).
  const pane = h('div', 'setpane'); pane.setAttribute('data-spane', 'general');
  const title = h('h2'); title.textContent = '通用';
  const theme = h('div', 'setsec'), rows = h('div', 'setrows'), row = h('div', 'setrow'), tx = h('div', 'tx'), b = h('b'), select = h('select', 'setselect');
  b.textContent = '主题'; tx.append(b); select.id = 'settings-theme'; row.append(tx, select); rows.append(row); theme.append(rows);
  pane.append(title, theme);
  if (opts.pane !== false) doc.body.append(pane);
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
    state: { owner: '', ownerName: '你', ownerAvatarUrl: opts.url ?? '', sel: null, knownNotes: null, listSig: '', version: '', tip: '', app: false, threadLoad: 0, panelLoad: 0 },
    $: (id: string) => doc.getElementById(id),
    shell, login, panel, legacyLogin: false,
    notify: { reset: () => {} }, closeSettings: () => {}, closeModal: () => {}, closePops: () => {}, closeDrawer: () => {}, closeShots: () => {}, setStatus: () => {},
    // showApp, as app.js's: signed in again, the shell on screen.
    showApp: () => { log.push('showApp'); context.authenticated = true; shell.hidden = false; }, boot: async () => { log.push('boot'); }, startPoll: () => log.push('startPoll'),
    syncDevicesSession: () => {}, offerClaimOnce: () => {}, openSettings: () => log.push('openSettings'),
    // 刷新更新 and 已删除的群聊 (item 72: tests/group-restore-ui.test.ts), which the session's start and end also reach.
    noteBuild: () => {}, withdrawReload: () => {}, groupRestore: { reset: () => {} },
  });
  vm.runInContext(read('client/public/sidebar.js'), context);
  vm.runInContext(read('client/public/colors-rules.js'), context);
  vm.runInContext(read('client/public/colors.js'), context);
  vm.runInContext(read('client/public/owner-avatar.js'), context);
  vm.runInContext('const ownerAvatar = window.ClowderOwnerAvatar;' + ['zhError', 'visibleError', 'apiFetch', 'api', 'renderMe', 'forgetOwner', 'showLogin', 'ownerSession'].map(fn).join('') + INIT + LOGIN, context);
  // Every call of the real showLogin (its expired argument), whoever makes it: apiFetch, the 头像 requests.
  const logins: boolean[] = [];
  const showLogin = context.showLogin;
  context.showLogin = (expired = false) => { logins.push(expired); return showLogin(expired); };
  const q = (sel: string) => doc.querySelector(sel);
  const input = () => q('.oa-row input')!;
  const picks: number[] = [];
  if (q('.oa-row input')) input().addEventListener('click', () => picks.push(1));
  return {
    doc, context, asks, log, logins, pane, theme, slot, picks, shell,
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
  };
}
const person = (face: El | undefined) => !!face && face.className === 'avatar me owner' && face.children.length === 1 && face.children[0]!.tagName === 'SVG' && face.children[0]!.getAttribute('data-owner') === '';
const photo = (face: El | undefined) => (face && face.children.length === 1 && face.children[0]!.tagName === 'IMG' ? face.children[0]!.src as string : null);
const busy = (s: ReturnType<typeof app>) => [s.row().getAttribute('aria-busy'), s.up().getAttribute('aria-disabled'), s.reset().getAttribute('aria-disabled')];
const T5 = '/xbot-api/owner/avatar?t=5', T6 = '/xbot-api/owner/avatar?t=6';

// ---------------------------------------------------------------- the card
test('设置 → 通用: a card of its own first in the pane, over 主题 and 配色 — the owner\'s face and 上传头像, nothing else said; with a photo in use 更换头像 and 恢复默认', () => {
  const s = app();
  // Order: 通用, the 头像 card, then 主题's card with 配色 (colors.js) still right under 主题.
  assert.deepEqual(s.pane.children.map(n => n.tagName === 'H2' ? 'h2' : n.className), ['h2', 'setsec oa-sec', 'setsec']);
  assert.equal(s.pane.children[2], s.theme);
  assert.deepEqual(s.theme.querySelectorAll('.setrow').map(r => text(r.querySelector('.tx b'))), ['主题', '配色']);
  // One row in its own .setrows: the face first, the buttons at its end; a group named 头像 for a screen reader.
  const rows = s.sec().children[0]!;
  assert.equal(rows.className, 'setrows');
  assert.deepEqual(rows.children.map(r => r.className), ['setrow oa-row']);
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
  assert.equal(s.face(), shown);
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
  assert.equal(s.doc.activeElement, s.up());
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
  assert.equal(s.doc.activeElement, s.up(), 'focus stays on the button, now 更换头像');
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
  assert.notEqual(s.sideFace(), before);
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
  assert.equal(s.doc.activeElement, s.reset());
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
  assert.equal(s.doc.activeElement, s.up(), 'focus moves from the button that went to the one that stays');
  assert.deepEqual(busy(s), [null, null, null]);
  // Focus elsewhere (the owner moved on meanwhile) is left where it is.
  const t = app({ url: T5 });
  t.reset().click();
  const other = t.doc.createElement('button'); t.doc.body.append(other); other.focus();
  await t.asks[0]!.answer(200, { avatar: 'generated', avatar_url: '' });
  assert.equal(t.doc.activeElement, other);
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
    assert.equal(s.doc.activeElement, s.up(), what + ': focus stays');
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

// ---------------------------------------------------------------- the files
test('the wiring: app.js keeps the photo it last heard and draws both faces from it; owner-avatar.js loads after sidebar.js and before app.js and is reviewed in the manifest; existing tokens only, no new colour, motion or font', () => {
  // State, the session, the sign-in form, signing out and the hooks.
  assert.match(APP, /\n {4}ownerAvatarUrl: "",\n/);
  assert.match(fn('ownerSession'), /state\.ownerAvatarUrl = ownerAvatar\.urlOf\(data && data\.owner_avatar_url\);[\s\S]*renderMe\(\);\n\s+showApp\(\);/);
  assert.match(LOGIN, /const session = await api\("\/xbot-api\/session"\);\n\s+state\.ownerAvatarUrl = ownerAvatar\.urlOf\(session\.owner_avatar_url\);[\s\S]*renderMe\(\);\n\s+showApp\(\);/);
  assert.match(fn('forgetOwner'), /state\.ownerAvatarUrl = "";\n\s+ownerAvatar\.reset\(\);\n\s+renderMe\(\);/);
  assert.match(fn('showLogin'), /notify\.reset\(\);[^\n]*\n\s+authGen\+\+;\n(?:\s+\/\/[^\n]*\n)*\s+state\.ownerAvatarUrl = "";\n\s+ownerAvatar\.reset\(\);\n\s+renderMe\(\);/);
  assert.match(fn('renderMe'), /ownerAvatar\.paint\(\);/);
  assert.match(INIT, /url: \(\) => state\.ownerAvatarUrl,\n\s+changed: \(url\) => \{ state\.ownerAvatarUrl = url; renderMe\(\); \},\n\s+fetch: async \(path, opt\) => \{\n[\s\S]*?\n {4}\},\n\s+explain: \(e\) => visibleError\(e\),/);
  // The session's turn: moved on by both ways a session ends; the 头像 requests check it before anything else.
  assert.match(APP, /\n {2}let authenticated = false;\n(?: {2}\/\/[^\n]*\n)* {2}let authGen = 0;\n/);
  assert.match(fn('showLogin'), /authenticated = false;\n\s+notify\.reset\(\);[^\n]*\n\s+authGen\+\+;/);
  assert.match(fn('forgetOwner'), /authGen\+\+;\n\s+state\.ownerAvatarUrl = "";/);
  const wrapper = /fetch: async \(path, opt\) => \{\n([\s\S]*?)\n {4}\},\n/.exec(INIT)![1]!;
  assert.match(wrapper, /^\s+const gen = authGen;\n\s+let res = null;\n\s+try \{ res = await fetch\(path, opt\); \} catch \(e\) \{\}\n\s+if \(gen !== authGen\) throw new Error\("signed out meanwhile"\);\n/);
  // For the current session, apiFetch's own rules, word for word.
  const shared = fn('apiFetch');
  for (const rule of ['throw new Error("连不上 clowder-bot");', 'if (res.status === 401 && authenticated) showLogin(true);', 'const err = new Error("服务出了点问题，请稍后再试。");', 'err.status = res.status;']) {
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
