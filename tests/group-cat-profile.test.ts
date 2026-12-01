import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { Doc } from './fake-dom.js';

// Item 78 (docs/xbot-frontend.md): a cat's own 资料 opened from inside a group
// chat, the group's chat staying on the left. The shell's own functions are
// taken out of app.js and run together, with the real profile-rules.js and
// profile.js, the hooks app.js hands profile.init, the face hook it hands the
// panel module and the save of 编辑资料, over the small DOM of fake-dom.ts and
// a fake /xbot-api; what the shell reaches beyond this item is faked.
// Identity is always compared with assert.ok(a === b) (never assert.equal on
// two nodes: a failure would print the whole document).
const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const app = read('client/public/app.js');
const take = (name: string) => {
  const m = new RegExp(`\\n {2}(?:async )?function ${name}\\(.*\\) \\{\\n[\\s\\S]*?\\n {2}\\}\\n`).exec(app);
  assert.ok(m, name + ' is where the shell keeps it');
  return m![0];
};
// A one-line const of the shell's (panelKind, panelTab).
const constLine = (name: string) => {
  const m = new RegExp(`\\n {2}const ${name} = [^\\n]*\\n`).exec(app);
  assert.ok(m, name);
  return m![0];
};
// A hook as an init(...) call hands it, at four spaces: `name: (…) => {…},`.
const hook = (start: string) => {
  const at = app.indexOf('\n    ' + start);
  assert.ok(at >= 0, start);
  const end = app.indexOf('\n    },\n', at);
  return app.slice(at, end + 7).trim().replace(/,$/, '');
};
const settle = async (turns = 14) => { for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r)); };
const same = (a: unknown, b: unknown, what: string) => assert.ok(a === b, what);
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));

const SHELL = ['el', 'botCatId', 'fetchBotProfile', 'forgetBotProfile', 'profileCurrent', 'headFace', 'faceBot', 'syncFaces', 'inspecting', 'panelTarget',
  'clearPanelCat', 'inspectGroupCat', 'backToGroupPanel', 'panelGroup', 'panelHead', 'renderPanelHead', 'paintPanel', 'paintInspected', 'tabBar', 'syncPanelChrome',
  'openAdvanced', 'refreshWork', 'syncTaskView', 'computerView', 'loadPanel', 'togglePin', 'controlAgent', 'followPanelCat', 'refreshLists', 'refocusPanel', 'refreshRestored',
  'confirmDelete', 'rememberPanel', 'panelOpen', 'togglePanel', 'chipPanel', 'closePanel'];

const BOTS = () => [{ name: '团子', native_id: 'c-tz' }, { name: '砚砚', native_id: 'c-yy' }, { name: '墨点', native_id: 'c-md' }];
const GROUPS = () => [{ id: 'g1', name: '读书会', members: ['团子', '砚砚', '墨点'] }];
const GROUP = { type: 'group', id: 'g1' };

type Call = { path: string; method: string; body?: Any };
function shell(opts: { sel?: Any; open?: boolean; width?: number } = {}) {
  const doc = new Doc();
  // profile.js tints a cat's head through style.setProperty.
  const make = doc.createElement.bind(doc);
  (doc as Any).createElement = (tag: string) => {
    const e: Any = make(tag), st: Any = {};
    st.setProperty = (k: string, v: string) => { st[k] = v; };
    st.removeProperty = (k: string) => { delete st[k]; };
    e.style = st;
    return e;
  };
  const h = (tag: string, cls = '', id = ''): Any => { const e: Any = doc.createElement(tag); if (cls) e.className = cls; if (id) e.id = id; return e; };
  // The card as index.html has it: the header's chip, the history, the composer, the panel (head, tabs, body).
  const main = h('main', 'main'), chip = h('button', 'top-title', 'head-chip'), thread = h('div', 'thread', 'thread'), input = h('div', 'input', 'input');
  const panel = h('aside', 'panel' + (opts.open ? ' open' : ''), 'panel');
  const phead = h('div', 'panel-head', 'panel-head'), phdr = h('header', 'phdr'), ident = h('div', 'id', 'panel-ident'), acts = h('div', 'acts', 'panel-actions');
  const tabs = h('div', 'panel-tabs', 'panel-tabs'), panelBody = h('div', 'panel-body', 'panel-body'), panelX = h('button', 'ghost panel-act');
  const sidebar = h('aside', 'sidebar', 'sidebar');
  ident.hidden = true;
  acts.append(panelX); phdr.append(ident, acts); phead.append(phdr, tabs); panel.append(phead, panelBody);
  main.append(chip, thread, input, panel);
  doc.body.append(sidebar, main);

  // The fake /xbot-api: profiles, the lists, a cat's PATCH (its name and 职责) and DELETE. A request can be
  // held before the server sees it (hold), or answered by the server at once with its answer held (holdReply:
  // a read with what was there then, a change made at once); the first hold that matches a request takes it.
  const calls: Call[] = [], log: string[] = [];
  const holds: Array<{ path: string; method?: string; reply: boolean; wait: Promise<void> }> = [];
  const server: Any = { bots: BOTS(), groups: GROUPS(), fail: new Set<string>(), agents: {} as Record<string, Any[]> };
  const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
  const api = async (path: string, o: Any = {}) => {
    const method = o.method || 'GET';
    calls.push({ path, method, ...(o.body === undefined ? {} : { body: plain(o.body) }) });
    const at = holds.findIndex((x) => x.path === path && (!x.method || x.method === method));
    const held = at >= 0 ? holds.splice(at, 1)[0]! : null;
    if (held && !held.reply) await held.wait;
    if (!held || !held.reply) return answer(path, method, o);
    const out = (async () => answer(path, method, o))();
    out.catch(() => {});
    await held.wait;
    return out;
  };
  const answer = (path: string, method: string, o: Any) => {
    if (server.fail.has(path)) throw fail(502, '连不上 clowder-bot');
    if (path === '/xbot-api/bots') return { bots: plain(server.bots) };
    if (path === '/xbot-api/groups') return { folders: [], groups: plain(server.groups) };
    if (/\/context$/.test(path)) return { ceiling: 0 };
    if (/\/computer$/.test(path)) throw fail(404, 'not here');
    if (/\/agents\/[^/]+\/cancel$/.test(path)) return { ok: true };
    const pin = /^\/xbot-api\/bots\/([^/]+)\/pin$/.exec(path);
    if (pin) {
      const name = decodeURIComponent(pin[1]!);
      server.bots = server.bots.map((b: Any) => (b.name === name ? { ...b, pinned: !!o.body.pinned } : b));
      return { ok: true };
    }
    const m = /^\/xbot-api\/bots\/([^/]+)$/.exec(path);
    if (m) {
      const name = decodeURIComponent(m[1]!);
      const bot = server.bots.find((b: Any) => b.name === name);
      if (!bot) throw fail(404, '找不到这只猫猫');
      if (method === 'GET') return { name, native_id: bot.native_id, persona: bot.persona ?? name + '负责的事', agents: plain(server.agents[name] || []), thread_id: 't-' + name };
      if (method === 'PATCH') {
        const next = o.body.name || name;
        server.bots = server.bots.map((b: Any) => (b.name === name ? { ...b, name: next, ...(o.body.persona ? { persona: o.body.persona } : {}) } : b));
        server.groups = server.groups.map((g: Any) => ({ ...g, members: g.members.map((x: string) => (x === name ? next : x)) }));
        return { name: next };
      }
      if (method === 'DELETE') {
        server.bots = server.bots.filter((b: Any) => b.name !== name);
        server.groups = server.groups.map((g: Any) => ({ ...g, members: g.members.filter((x: string) => x !== name) }));
        return { status: 'ok' };
      }
    }
    throw fail(404, 'no route ' + path);
  };
  const holding = (reply: boolean) => (path: string, method?: string) => {
    let open!: () => void;
    holds.push({ path, method, reply, wait: new Promise<void>((r) => { open = r; }) });
    return () => open();
  };
  const hold = holding(false), holdReply = holding(true);

  const state: Any = {
    bots: BOTS(), groups: GROUPS(), sel: opts.sel ?? null, tab: 'profile', panelCat: '', panelCatId: '', panelData: null, ctxSnap: null,
    panelLoad: 0, threadLoad: 0, listLoad: 0, listFloor: 0, peer: null, messages: [], sig: 'drawn', panelTouched: false,
  };
  const tasksNode = h('section', 'ws-pane wst'), convNode = h('div', 'psec ws-convs');
  let modalOk: (() => Promise<void>) | null = null;
  // Timers run only when told to (移出's three seconds).
  const timers = new Map<number, () => void>();
  let timerId = 0;
  const context: Any = vm.createContext({
    setTimeout: (fn: () => void) => { timers.set(++timerId, fn); return timerId; }, clearTimeout: (id: number) => { timers.delete(id); },
    spinIcon: () => h('svg', 'st-spin'),
    window: { innerWidth: opts.width ?? 1440, addEventListener() {} }, document: doc, console, localStorage: { setItem() {}, getItem: () => null },
    state, panel, panelBody, thread, sidebar, input, $: (id: string) => doc.getElementById(id), isMac: true, encodeURIComponent,
    api, icon: (name: string) => { const s = h('svg', 'icon'); s.dataset.icon = name; s.setAttribute('aria-hidden', 'true'); return s; },
    visibleError: (e: Error) => e.message, showToast: (t: string) => log.push('toast:' + t), setStatus: (t: string) => log.push('status:' + t),
    setTip() {}, closePops: () => log.push('closePops'), closePanelMenu: () => log.push('closePanelMenu'), syncBackdrop() {},
    panelPlace: { moved: (change: () => void) => change(), beside: () => (opts.width ?? 1440) >= 768 },
    // refreshRestored's session requests (item 72): here the same fake /xbot-api, in a session that does not end.
    authGen: 0, sessionJson: (path: string) => api(path),
    // What the shell draws with beyond this item.
    niceName: (s: unknown) => String(s || '').trim(), untipped: (x: Any) => x, paintOf: (name: string) => ({ botName: name }), avatarSignature: (p: Any) => JSON.stringify(p),
    avatar: (name: string) => { const a = h('span', 'avatar'); a.dataset.cat = name; return a; },
    groupFace: (g: Any) => ({ sig: JSON.stringify(g.members) }),
    speakerFace: (who: Any) => { const a = h('span', 'avatar'); if (who.paint && who.paint.botName) a.dataset.avatarBot = who.paint.botName; return a; },
    agentPart: (data: Any) => ({ sig: data.name || '', node: () => h('button', 'agent-trigger') }),
    configPart: () => ({ sig: '', node: () => null }),
    workspace: {
      tasksView: (sel: Any) => { log.push('tasksView:' + sel.type + ':' + sel.id); return tasksNode; },
      conversationsView: (sel: Any) => { log.push('conversationsView:' + sel.type + ':' + sel.id); return sel.type === 'bot' ? convNode : null; },
      filesView: (sel: Any) => { log.push('filesView:' + sel.type + ':' + sel.id); const p = h('div', 'ws-pane'); p.dataset.tab = 'files'; return p; },
      current: () => false,
    },
    experience: { memoryView: (sel: Any) => { log.push('memoryView:' + sel.id); return h('div', 'ws-pane'); } },
    scheduleView: (name: string) => { log.push('scheduleView:' + name); return h('div', 'pf-sched'); }, scheduleSection() {},
    routineRuns: () => ({ recent: [{ id: 'routine-1', status: 'done', finished_at: '2026-11-30T08:00:00Z', type: 'routine' }] }),
    taskCard: (ag: Any, bot: string) => { const c = h('div', 'task-record'); c.dataset.agent = ag.id; c.dataset.cardBot = bot; return c; },
    updateTaskCard() {}, taskValue: (n: Any, t: string) => { n.textContent = t; },
    paintWorkStatus: () => log.push('paintWorkStatus'), updateWorkTimes() {}, paintGreeting() {},
    renderLists() {}, refreshBotFaces: () => context.syncFaces(), syncNoChat() {},
    chatList: { forget() {} }, setHeader: (id: string, label: string) => log.push('header:' + id + ':' + label),
    loadThread: async () => { log.push('loadThread:' + state.sig); }, showNoChat() {},
    selectBot: async (name: string) => { log.push('selectBot:' + name); },
    openModal: (_title: string, _fields: Any, onOk: () => Promise<void>) => { modalOk = onOk; },
    openProfile: (data: Any) => log.push('openProfile:' + (data.name || '')),
    uncover: () => log.push('uncover'),
    // selectBot as far as the panel goes: the cat's chat, its conversation reset, its panel read.
    pickBot: async (name: string) => {
      log.push('pickBot:' + name);
      state.sel = { type: 'bot', id: name }; state.panelCat = ''; state.panelCatId = ''; state.panelData = null; state.ctxSnap = null; ++state.panelLoad;
      panelBody.replaceChildren();
      if (panel.classList.contains('open')) await context.loadPanel();
    },
    tasksNode, convNode,
  });
  for (const file of ['client/public/quick-create-rules.js', 'client/public/profile-rules.js', 'client/public/profile.js']) vm.runInContext(read(file), context);
  context.profile = context.window.ClowderProfile;
  context.profileRules = context.window.ClowderProfileRules;
  vm.runInContext('var chromeBot = "";' + constLine('profileRequests') + constLine('panelKind') + constLine('panelTab') + SHELL.map(take).join('')
    + 'this.faceHook = ' + hook('face: (av) => {').replace(/^face: /, '') + ';'
    + 'this.openTab = ' + hook('openTab: async (tab) => {').replace(/^openTab: /, '') + ';'
    + 'this.rememberPanel = rememberPanel; this.paintPanel = paintPanel; this.loadPanel = loadPanel; this.syncFaces = syncFaces;', context);
  // The hooks app.js hands profile.js, as it hands them.
  const init = /\n {2}profile\.init\(\{\n[\s\S]*?\n {2}\}\);\n/.exec(app);
  assert.ok(init, 'profile.init');
  vm.runInContext(init![0], context);
  // The chip's click as app.js binds it.
  assert.match(app, /\n {2}\$\("head-chip"\)\.addEventListener\("click", chipPanel\);\n/);
  chip.addEventListener('click', () => { context.chipPanel(); });

  const q = (sel: string) => doc.querySelector(sel);
  // A cat's face beside its reply, as the history draws it (headFace), in a .msg row.
  const reply = (who: { id?: string; name: string; paint?: boolean }) => {
    const row = h('div', 'msg bot');
    const face = context.headFace({ key: 'bot:cat:' + (who.id || ''), id: who.id || '', name: who.name, paint: who.paint === false ? null : { botName: who.name } });
    row.append(face); thread.append(row);
    return face;
  };
  return {
    doc, h, main, chip, thread, input, panel, ident, tabs, panelBody, panelX, sidebar, state, context, server, calls, log, hold, holdReply, reply, q, tasksNode, convNode, timers,
    open: () => panel.classList.contains('open'),
    back: () => q('.pf-back') as Any,
    head: () => ident.firstChild as Any,
    page: () => q('.pf-page') as Any,
    title: () => (q('.pf-head b') as Any)?.textContent ?? '',
    // 新对话 (the 发消息 button shares its look, pf-new).
    fresh: () => doc.querySelectorAll('.pf-new').find((n: Any) => !n.classList.contains('pf-open-chat')) as Any,
    member: (name: string) => doc.querySelectorAll('.pf-member-who').find((n: Any) => n.dataset.member === name) as Any,
    gets: (name: string) => calls.filter((c) => c.method === 'GET' && c.path === '/xbot-api/bots/' + encodeURIComponent(name)).length,
    confirm: async () => { assert.ok(modalOk, 'the confirmation is open'); await modalOk!(); },
    // The panel's own close paths all end in panelOpen(false) (the ×, Escape, the scrim, ⌘\, a link's uncover, the remote conversation).
    close: () => context.closePanel(true),
  };
}
const shown = (n: Any) => { for (let x = n; x; x = x.parent) if (x.hidden) return false; return true; };
const textOf = (n: Any): string => (!n || n.hidden ? '' : n.kids.map((k: Any) => (k.nodeType === 3 ? k.data : textOf(k))).join(''));

// ---------------------------------------------------------------- entry 1: a face beside a reply
test('item 78: in a group, a known cat\'s face beside its reply opens that cat\'s own 资料 beside the group\'s chat — the same face again closes it, another cat\'s face switches to it (the first cat\'s profile never painted under the second\'s name, its late answer dropped); a speaker nobody knows, or a face whose cat is gone (even if another cat took its name), does nothing', async () => {
  const s = shell({ sel: GROUP });
  const tz = s.reply({ id: 'c-tz', name: '团子' }), yy = s.reply({ id: 'c-yy', name: '砚砚' });
  assert.equal(tz.classList.contains('pb-face'), true);
  assert.equal(tz.dataset.catId, 'c-tz', 'the face carries the native ID');
  // Opened from closed: remembered, the head with the way back, no tabs, the page at once; then read.
  const firstRead = s.hold('/xbot-api/bots/%E5%9B%A2%E5%AD%90');
  s.context.faceHook(tz);
  assert.equal(s.open(), true);
  assert.equal(s.state.panelCat, '团子');
  assert.deepEqual(plain(s.state.sel), GROUP, 'the group\'s chat stays on the left');
  assert.equal(s.title(), '团子', 'the head is the cat\'s at once, before any answer');
  assert.ok(s.back() && shown(s.back()), 'the way back');
  assert.equal(s.tabs.hidden, true);
  assert.equal(s.tabs.childNodes.length, 0, 'no tabs: 文件, 记忆 and 定时 are the open chat\'s');
  assert.ok(s.page() && s.page().classList.contains('pf-cat'), 'its 资料');
  // Another cat's face while the first is still being read: the panel switches at once, nothing of the first is shown.
  s.context.faceHook(yy);
  assert.equal(s.state.panelCat, '砚砚');
  assert.equal(s.state.panelData, null);
  assert.equal(s.title(), '砚砚');
  await settle();
  assert.equal(s.state.panelData?.name, '砚砚');
  firstRead();
  await settle();
  assert.equal(s.state.panelData?.name, '砚砚', '团子\'s late answer is dropped');
  assert.equal(s.title(), '砚砚');
  assert.equal(textOf(s.q('.pf-duty-text')), '砚砚负责的事');
  // The same face again closes it, as a face does in a single chat; closed, nothing of the cat is kept.
  s.context.faceHook(yy);
  assert.equal(s.open(), false);
  assert.equal(s.state.panelCat, '');
  assert.equal(s.state.panelData, null);
  // A speaker nobody knows: no target; a face whose cat is gone: nothing, even after another cat took its name.
  const nobody = s.reply({ name: '系统', paint: false });
  assert.equal(nobody.classList.contains('pb-face'), false);
  const gone = s.reply({ id: 'c-old', name: '墨墨' });
  assert.equal(gone.classList.contains('pb-face'), false, 'a cat the list does not have is no target');
  s.state.bots = [...s.state.bots, { name: '墨墨', native_id: 'c-new' }];
  s.context.syncFaces();
  assert.equal(gone.classList.contains('pb-face'), false, 'a new cat given the deleted one\'s name is not that cat');
  s.context.faceHook(gone);
  assert.equal(s.open(), false, 'nothing opens');
  // A face drawn with no native ID is found by name.
  const byName = s.reply({ name: '墨点' });
  assert.equal(byName.classList.contains('pb-face'), true);
  s.context.faceHook(byName);
  assert.equal(s.state.panelCat, '墨点');
});

test('item 78: a face beside a reply loses its target as its cat leaves the list (here or in another tab), before the history is drawn again, and gets it back if the cat returns; the faces of other rows are untouched; in a single chat (and where headFace runs alone, without the shell\'s state) a known face is the chip\'s toggle as before', async () => {
  const s = shell({ sel: GROUP });
  const yy = s.reply({ id: 'c-yy', name: '砚砚' });
  const inLine = s.h('span', 'avatar'); inLine.dataset.avatarBot = '砚砚'; const line = s.h('div', 'routine-line'); line.append(inLine); s.thread.append(line);
  s.server.bots = s.server.bots.filter((b: Any) => b.name !== '砚砚');
  await s.context.refreshLists();
  assert.equal(yy.classList.contains('pb-face'), false, 'its cat gone: no target');
  s.server.bots = BOTS();
  await s.context.refreshLists();
  assert.equal(yy.classList.contains('pb-face'), true, 'back: a target again');
  assert.equal(inLine.classList.contains('pb-face'), false, 'only the faces beside a reply\'s name line are targets, never another row\'s');
  // The read-only exchange between two cats on screen (its rows are .msg too): nothing there becomes a target.
  const peerRow = s.h('div', 'msg bot peer-msg'), peerFace = s.h('span', 'avatar'); peerFace.dataset.avatarBot = '砚砚'; peerRow.append(peerFace); s.thread.append(peerRow);
  s.state.peer = { a: '砚砚', b: '团子' };
  await s.context.refreshLists();
  assert.equal(peerFace.classList.contains('pb-face'), false, 'the exchange has no targets (item 50)');
  s.state.peer = null;
  assert.match(take('refreshBotFaces'), /\n\s+syncFaces\(\);\n\s+\}\n$/, 'every list read that redraws the faces in place (refreshLists, refreshRestored) brings it');
  // A single chat: every known face is the chip's toggle.
  const one = shell({ sel: { type: 'bot', id: '团子' } });
  const other = one.reply({ id: 'c-old', name: '墨墨' });
  assert.equal(other.classList.contains('pb-face'), true, 'a single chat\'s faces as before (item 50)');
  one.context.faceHook(other);
  await settle();
  assert.equal(one.open(), true, 'togglePanel: the open chat\'s own details');
  assert.equal(one.state.panelCat, '');
  assert.equal(one.title(), '团子');
  one.context.faceHook(other);
  assert.equal(one.open(), false);
  // headFace taken out alone, with no state of the shell's: it does not throw and marks a known face.
  const doc = new Doc();
  const ctx: Any = { speakerFace: () => doc.createElement('span'), setTip() {} };
  vm.runInNewContext(take('headFace') + 'this.headFace = headFace;', ctx);
  assert.equal(ctx.headFace({ id: 'c1', name: '宪宪', paint: { botName: '宪宪' } }).classList.contains('pb-face'), true);
});

// ---------------------------------------------------------------- entry 2: 成员, the way back, the chip
test('item 78: in 成员 a known cat is a keyboard button named by its name (face and name), 移出 its sibling; 已不在的猫猫 is no control; the button opens the cat\'s 资料 with focus on the way back, which brings 成员 again with focus on that cat\'s row', async () => {
  const s = shell({ sel: GROUP });
  s.server.groups = s.state.groups = [{ id: 'g1', name: '读书会', members: ['团子', '砚砚', '墨点', 'c-gone'] }];
  await s.context.togglePanel();
  assert.equal(s.open(), true);
  assert.ok(s.q('.pf-group'), 'the group\'s 成员');
  const who = s.member('砚砚');
  assert.equal(who.tagName, 'BUTTON');
  assert.equal(who.type, 'button');
  assert.equal(who.getAttribute('aria-label'), null, 'named by the name it shows');
  assert.equal(textOf(who), '砚砚');
  assert.ok(who.querySelector('.pf-member-face') && who.querySelector('.pf-member-name'));
  const li = who.parent;
  assert.ok(li.classList.contains('pf-member'));
  const out = li.querySelector('.pf-out');
  assert.ok(out && out.parent === li && !who.contains(out), '移出 beside it, never inside');
  const goneRow = s.doc.querySelectorAll('.pf-member').find((n: Any) => n.classList.contains('gone')) as Any;
  const goneWho = goneRow.querySelector('.pf-member-who');
  assert.equal(goneWho.tagName, 'SPAN', '已不在的猫猫 is only shown');
  assert.equal(goneWho.listeners.size, 0);
  goneWho.click();
  assert.equal(s.state.panelCat, '');
  // 移出, armed or not, never opens the cat.
  out.click();
  assert.equal(s.state.panelCat, '');
  assert.match(out.getAttribute('aria-label'), /再点一次/);
  // The cat's row: its 资料, focus on the way back inside the panel (the row it was on has left).
  who.focus();
  who.click();
  assert.equal(s.state.panelCat, '砚砚');
  assert.equal(s.title(), '砚砚');
  same(s.doc.activeElement, s.back(), 'focus on 「‹ 读书会」');
  assert.equal(s.back().getAttribute('aria-label'), '返回「读书会」');
  assert.equal(textOf(s.back()), '读书会');
  same(s.head().firstChild.firstChild, s.back(), 'first in the head, so first in the panel\'s Tab order');
  await settle();
  // Back: 成员, focus on the cat's row; the 移出 that was armed was let go.
  s.back().click();
  assert.equal(s.state.panelCat, '');
  assert.equal(s.state.tab, 'members');
  assert.ok(s.q('.pf-group'));
  same(s.doc.activeElement, s.member('砚砚'), 'focus back on 砚砚\'s row');
  assert.doesNotMatch(s.member('砚砚').parent.querySelector('.pf-out').getAttribute('aria-label'), /再点一次/, 'the armed 移出 was let go');
  // Its row gone meanwhile (it left the group): 添加猫猫, else the head's name, else the chip.
  s.member('墨点').click();
  s.state.groups = [{ id: 'g1', name: '读书会', members: ['团子', '砚砚'] }];
  s.back().click();
  same(s.doc.activeElement, s.q('.pf-add'), '添加猫猫');
});

test('item 78: the header\'s chip with a cat shown takes the open panel back to the group\'s details, focus staying on the chip; again, it closes; closed, it opens the group\'s details — and every way of closing puts the cat away, so the chip and ⌘\\ never open a stale one', async () => {
  const s = shell({ sel: GROUP });
  const tz = s.reply({ id: 'c-tz', name: '团子' });
  s.context.faceHook(tz);
  await settle();
  s.chip.focus();
  s.chip.click();
  assert.equal(s.open(), true, 'still open');
  assert.equal(s.state.panelCat, '');
  assert.ok(s.q('.pf-group'), 'the group\'s 成员');
  assert.equal(s.tabs.hidden, false, 'the group\'s tabs again');
  same(s.doc.activeElement, s.chip, 'focus stays on the chip');
  s.chip.click();
  assert.equal(s.open(), false, 'the group\'s details shown: the chip closes the panel');
  s.chip.click();
  await settle();
  assert.equal(s.open(), true);
  assert.ok(s.q('.pf-group'), 'opened on the group\'s details');
  // Closed any way while a cat is shown: reopened, the group's details.
  for (const [what, shut] of [
    ['the ×, Escape, the scrim (closePanel / panelOpen(false))', () => s.close()],
    ['⌘\\ (panelOpen(false))', () => s.context.panelOpen(false)],
  ] as Array<[string, () => void]>) {
    s.context.faceHook(tz);
    await settle();
    assert.equal(s.state.panelCat, '团子', what);
    shut();
    assert.equal(s.open(), false, what);
    assert.equal(s.state.panelCat, '', what + ': put away');
    s.chip.click();
    await settle();
    assert.ok(s.q('.pf-group'), what + ': the chip opens the group\'s details');
    assert.equal(s.state.panelCat, '');
    s.chip.click();
  }
  // The phone's list and its backdrop close the panel on their own path: they put the cat away first.
  for (const start of ['$("menu").addEventListener("click", () => {', 'backdrop.addEventListener("click", () => {']) {
    const at = app.indexOf('\n  ' + start), body = app.slice(at, app.indexOf('\n  });\n', at));
    assert.ok(body.indexOf('clearPanelCat();') > 0 && body.indexOf('clearPanelCat();') < body.indexOf('panel.classList.remove("open");'), start);
  }
  assert.match(take('showLogin'), /state\.sel = null;\n(?:\s+\/\/[^\n]*\n)*\s+state\.panelCat = "";/, 'signing out (or the session expiring) too');
  assert.match(take('forgetOwner'), /state\.panelCat = "";/);
  // The remote conversation and a link's uncover close through panelOpen(false).
  assert.match(take('uncover'), /panelOpen\(false\)/);
  assert.match(take('panelOpen'), /\{\n(?:\s+\/\/[^\n]*\n)*\s+if \(!open\) clearPanelCat\(\);/);
});

// ---------------------------------------------------------------- what the cat's page holds inside a group
test('item 78: inside a group the cat\'s 资料 is that page alone — its tabs are not offered (文件, 记忆, 定时 follow the open chat: nothing of the group\'s is shown as the cat\'s), 发消息 stands for 新对话 and 历史对话, 高级 has the cat\'s own runs but not the group\'s task cards; 发消息 opens its chat, where the same page has 新对话 and 历史对话 again', async () => {
  const s = shell({ sel: GROUP });
  s.state.tab = 'files';
  s.server.agents['团子'] = [{ id: 'run-1', status: 'running', started_at: '2026-11-30T08:00:00Z' }];
  s.state.messages = [{ marker: 'the group\'s own history' }];
  await s.context.togglePanel();
  assert.ok(s.log.includes('filesView:group:g1'), 'the group\'s 文件 tab, as it was');
  s.log.length = 0;
  s.context.faceHook(s.reply({ id: 'c-tz', name: '团子' }));
  await settle();
  assert.deepEqual(s.log.filter((l) => /View/.test(l)), [], 'no 文件, 记忆, 定时, task cards or 历史对话 asked for the cat in a group');
  assert.equal(s.state.tab, 'files', 'the group\'s tab is left as it was');
  const page = s.page();
  // The ten parts of 资料, in their order.
  assert.deepEqual(page.children.map((n: Any) => n.className), ['psec pf-duty', 'pf-row pf-pin', 'pf-line', 'pf-row pf-computer', 'pf-cnote', 'pf-line', 'psec pf-convs', 'pf-rule', 'task-details pf-adv', 'pf-foot']);
  const go = s.q('.pf-open-chat') as Any;
  assert.ok(go && shown(go));
  assert.equal(textOf(go), '发消息');
  assert.equal(go.firstChild.dataset.icon, 'bubble');
  assert.equal(shown(s.fresh()), false, '新对话 waits in the cat\'s own chat');
  const slot = s.q('.pf-convs-slot');
  assert.equal(shown(slot), false);
  assert.equal(slot.childNodes.length, 0);
  // 高级: the cat's own runs (执行), no task cards of the group's.
  const fold = s.q('.pf-adv');
  fold.open = true; fold.dispatch('toggle');
  const tasks = page.querySelector('.pf-work').firstChild;
  assert.equal(tasks.hidden, true);
  assert.equal(tasks.childNodes.length, 0);
  assert.ok(!s.log.some((l) => l.startsWith('tasksView')), 'the group\'s task view is not drawn into the cat\'s page');
  const runs = page.querySelector('.task-view');
  assert.equal(runs.dataset.bot, '团子');
  assert.deepEqual(runs.querySelectorAll('.task-record').map((n: Any) => [n.dataset.agent, n.dataset.cardBot]), [['run-1', '团子']], 'its own run, its card acting for it; the group\'s scheduled runs are not merged in');
  // 发消息: its own chat (a link's way: the drawer goes, the panel beside stays), the composer ready.
  go.click();
  await settle();
  assert.deepEqual(s.log.filter((l) => /^(uncover|pickBot)/.test(l)), ['uncover', 'pickBot:团子']);
  same(s.doc.activeElement, s.input, 'focus to the composer, not to the page');
  assert.deepEqual(plain(s.state.sel), { type: 'bot', id: '团子' });
  same(s.page(), page, 'the same page for the cat');
  assert.equal(shown(go), false);
  assert.equal(shown(s.fresh()), true, '新对话');
  same(s.q('.pf-convs-slot').firstChild, s.convNode, '历史对话');
  assert.equal(s.back().parent.hidden, true, 'no way back in its own chat');
  assert.equal(s.head().classList.contains('in-group'), false);
  assert.equal(s.tabs.hidden, false, 'its own tabs');
  const work = s.page().querySelector('.pf-work').firstChild;
  assert.equal(work.hidden, false);
  same(work.firstChild, s.tasksNode, 'its chat\'s task cards');
  // In its own chat the scheduled runs of its history are merged in, as before.
  s.state.messages = [{ marker: 'its own history' }];
  s.context.syncTaskView(runs, { name: '团子', agents: [] });
  assert.ok(runs.querySelectorAll('.task-record').some((n: Any) => n.dataset.agent === 'routine-1'));
});

test('item 78: 资料 › 高级 of a cat shown inside a group stops its own runs (the card says for which cat), its runs follow the status poll without its page being drawn anew (这台电脑 is not asked again), and a read that failed says so, keeps the way back and the ×, stays through a poll\'s repaint and gives way to the next answer', async () => {
  const s = shell({ sel: GROUP });
  s.server.agents['砚砚'] = [{ id: 'run-2', status: 'running' }];
  s.context.faceHook(s.reply({ id: 'c-yy', name: '砚砚' }));
  await settle();
  // Stop / cancel: the cat's own run, whatever the open chat.
  s.calls.length = 0;
  await s.context.controlAgent('run-2', '砚砚');
  await settle();
  assert.equal(s.calls[0]!.path, '/xbot-api/bots/%E7%A0%9A%E7%A0%9A/agents/run-2/cancel');
  s.calls.length = 0;
  await s.context.controlAgent('run-3');
  assert.equal(s.calls[0]!.path, '/xbot-api/bots/%E7%A0%9A%E7%A0%9A/agents/run-3/cancel', 'no card cat given: the cat the panel is about');
  assert.match(take('taskCard'), /confirmTaskStop\(stop, \(\) => controlAgent\(ag\.id, bot\)\);\n\s+cancel\.addEventListener\("click", \(\) => controlAgent\(ag\.id, bot\)\);/);
  assert.match(take('syncTaskView'), /taskCard\(item, root\.dataset\.bot\)/);
  // The group's own details: no cat to act for.
  s.chip.click();
  s.calls.length = 0;
  await s.context.controlAgent('run-4');
  assert.equal(s.calls.length, 0, 'nothing sent');
  // The status poll (refreshWork): the cat's runs, its page kept as read.
  s.context.faceHook(s.reply({ id: 'c-yy', name: '砚砚' }));
  await settle();
  const fold = s.q('.pf-adv'); fold.open = true; fold.dispatch('toggle');
  const data = s.state.panelData, page = s.page();
  const cards = () => s.page().querySelector('.task-view').querySelectorAll('.task-record').map((n: Any) => n.dataset.agent);
  assert.deepEqual(cards(), ['run-2']);
  s.server.agents['砚砚'] = [{ id: 'run-2', status: 'running' }, { id: 'run-5', status: 'queued' }];
  s.calls.length = 0;
  s.log.length = 0;
  await s.context.refreshWork();
  assert.deepEqual(cards(), ['run-2', 'run-5'], 'its runs as the poll read them');
  // The list poll draws the group's panel again: the page in place, from the same profile, with those runs.
  await s.context.refreshLists();
  same(s.state.panelData, data, 'the profile read when it opened stays');
  same(s.page(), page, 'the same page, brought up to date in place');
  assert.deepEqual(cards(), ['run-2', 'run-5'], 'not taken back by the repaint');
  assert.equal(s.calls.filter((c) => /\/computer$/.test(c.path)).length, 0, '这台电脑 is asked only when the profile is read (item 52)');
  assert.ok(s.log.includes('paintWorkStatus'), 'the dock is the group\'s: cleared, never the cat\'s');
  // A read that fails: said, with the head (its way back and the ×) still there.
  s.chip.click();
  s.server.fail.add('/xbot-api/bots/%E5%A2%A8%E7%82%B9');
  s.context.faceHook(s.reply({ id: 'c-md', name: '墨点' }));
  await settle();
  assert.equal(textOf(s.panelBody), '连不上 clowder-bot');
  assert.ok(shown(s.back()) && s.panelX.isConnected);
  await s.context.refreshLists();
  assert.equal(textOf(s.panelBody), '连不上 clowder-bot', 'a poll\'s repaint keeps it');
  s.server.fail.clear();
  await s.context.refreshWork();
  assert.equal(s.state.panelData?.name, '墨点');
  assert.equal(textOf(s.q('.pf-duty-text')), '墨点负责的事', 'the next answer takes its place');
});

test('item 78: another way into the group\'s own panel — the work row or the Tasks strip (openAdvanced), a tab asked for by the workspace (openTab) — shows the group\'s details, not a cat shown there; a new chat puts the cat away too', async () => {
  const s = shell({ sel: GROUP });
  s.context.faceHook(s.reply({ id: 'c-tz', name: '团子' }));
  await settle();
  s.context.openAdvanced();
  assert.equal(s.state.panelCat, '');
  assert.ok(s.q('.pf-group'));
  assert.equal(s.q('.pf-group .pf-adv').open, true, 'the group\'s 成员 › 高级');
  s.context.faceHook(s.reply({ id: 'c-tz', name: '团子' }));
  await settle();
  await s.context.openTab('files');
  assert.equal(s.state.panelCat, '');
  assert.ok(s.log.includes('filesView:group:g1'), 'the group\'s 文件');
  // Switching chats (selectBot, selectGroup) resets the conversation, and the cat with it; the shell's
  // other modules are reached through a stand-in that answers every name.
  const reset = take('resetConversation');
  const noop: Any = new Proxy(() => noop, { get: () => noop });
  const known: Any = { state: { sel: GROUP, panelCat: '团子', panelData: { name: '团子' }, ctxSnap: {}, panelLoad: 0, threadLoad: 0 }, window: {} };
  const env = new Proxy(known, { has: (_t, k) => k !== Symbol.unscopables, get: (t: Any, k: string | symbol) => (k in t ? t[k] : k === Symbol.unscopables ? undefined : noop) });
  vm.runInNewContext('with (env) { (' + reset.trim().replace(/^function resetConversation\(\) /, 'function () ') + ')(); }', { env });
  assert.equal(known.state.panelCat, '');
  assert.equal(known.state.panelData, null);
  assert.equal(known.state.panelLoad, 1, 'a read still on its way for it is dropped');
});

// ---------------------------------------------------------------- 编辑资料 and 删除猫猫 inside a group
// duty: what 职责 says when saved (as read, unless given). closeModal gives focus back as app.js's does: to
// what opened the dialog, else (a new head drawn meanwhile) to the head's 编辑资料, else the chip.
function profileSubmit(s: ReturnType<typeof shell>, data: Any, next: string, duty: string = data.persona) {
  const src = /\n {4}modalForm\.onsubmit = async \(ev\) => \{\n[\s\S]*?\n {4}\};\n/.exec(app.slice(app.indexOf('\n  function profileForm(')));
  assert.ok(src, 'profileForm saves');
  const back = s.doc.activeElement;
  s.context.closeModal = () => { (back.isConnected ? back : s.ident.querySelector('.pf-edit') || s.chip).focus(); s.log.push('closeModal'); };
  const field = (value: string) => ({ value, focus() {} });
  const fn = vm.runInContext('(function (data, name, description, duty, err, showErr) { const modalForm = {};' + src![0] + 'return modalForm.onsubmit; })', s.context);
  return fn(data, field(next), field(''), field(duty), { hidden: true }, (e: Error) => s.log.push('error:' + e.message));
}

test('item 78: 编辑资料 saved from a cat shown inside a group stays in the group\'s chat — renamed, the panel follows the cat to its new name (focus on its portrait again), the header and the history follow the list; unchanged name, only its profile is read again; a single chat still opens the renamed cat\'s chat', async () => {
  const s = shell({ sel: GROUP });
  s.context.faceHook(s.reply({ id: 'c-tz', name: '团子' }));
  await settle();
  const edit = s.q('.pf-edit');
  edit.focus();
  s.log.length = 0;
  await (await profileSubmit(s, s.state.panelData, '团团'))({ preventDefault() {} });
  await settle();
  assert.deepEqual(plain(s.state.sel), GROUP, 'still the group\'s chat');
  assert.equal(s.state.panelCat, '团团');
  assert.equal(s.title(), '团团');
  assert.equal(s.state.panelData?.name, '团团');
  assert.ok(!s.log.some((l) => l.startsWith('selectBot')), 'never sent off to a single chat');
  assert.ok(s.log.includes('header:g1:读书会'));
  assert.ok(s.log.includes('loadThread:'), 'the history read afresh: its speakers\' names and faces');
  same(s.doc.activeElement, s.q('.pf-edit'), 'focus on the renamed cat\'s portrait, not the page');
  assert.ok(s.q('.pf-edit') !== edit, 'a new head for the new name');
  // The same name: its profile read again, nothing else.
  s.log.length = 0;
  const reads = s.gets('团团');
  await (await profileSubmit(s, s.state.panelData, '团团'))({ preventDefault() {} });
  await settle();
  assert.equal(s.state.panelCat, '团团');
  assert.equal(s.gets('团团'), reads + 1);
  assert.ok(!s.log.some((l) => l.startsWith('loadThread') || l.startsWith('selectBot')));
  // A single chat renamed: its chat under the new name, as before.
  const one = shell({ sel: { type: 'bot', id: '团子' } });
  await (await profileSubmit(one, { name: '团子', persona: 'x' }, '团团'))({ preventDefault() {} });
  await settle();
  assert.ok(one.log.includes('selectBot:团团'));
});

test('item 78: 删除猫猫 from a cat shown inside a group keeps the group\'s chat — the panel is the group\'s 成员 again, focus inside it, its header and history read afresh; a cat deleted elsewhere while shown gives way to the group\'s details at the next list; deleting the open single chat\'s cat still goes to the home cat', async () => {
  const s = shell({ sel: GROUP });
  s.context.faceHook(s.reply({ id: 'c-tz', name: '团子' }));
  await settle();
  s.q('.pf-remove').click();
  await s.confirm();
  await settle();
  assert.deepEqual(plain(s.state.sel), GROUP);
  assert.equal(s.state.panelCat, '');
  assert.equal(s.state.tab, 'members');
  assert.ok(s.q('.pf-group'));
  assert.equal(s.member('团子'), undefined, 'gone from 成员');
  assert.ok(!s.log.some((l) => l.startsWith('selectBot')));
  assert.ok(s.log.includes('header:g1:读书会') && s.log.includes('loadThread:'));
  // Every cat there is is in the group, so 添加猫猫 cannot be pressed: the group's name in the head.
  assert.equal(s.q('.pf-add').disabled, true);
  same(s.doc.activeElement, s.q('.pf-name'), 'focus inside the panel, not the page');
  // Deleted in another tab while shown here: the next list read gives the group's details back.
  s.context.faceHook(s.reply({ id: 'c-yy', name: '砚砚' }));
  await settle();
  s.server.bots = s.server.bots.filter((b: Any) => b.name !== '砚砚');
  await s.context.refreshLists();
  assert.equal(s.state.panelCat, '');
  assert.ok(s.q('.pf-group'), 'no ghost cat');
  assert.equal(s.open(), true);
  // The open single chat's own cat: home, as before.
  const one = shell({ sel: { type: 'bot', id: '砚砚' } });
  one.context.confirmDelete('砚砚');
  await one.confirm();
  assert.ok(one.log.includes('selectBot:团子'));
  const del = app.slice(app.indexOf('function confirmDelete('), app.indexOf('function panelGroup('));
  assert.equal((del.match(/function /g) || []).length, 1, 'panelGroup still follows confirmDelete');
});

// ---------------------------------------------------------------- list reads in turn (Codex review, round 1)
const BOTS_PATH = '/xbot-api/bots', GROUPS_PATH = '/xbot-api/groups';
// The list reads a rename can overtake: the 3 s poll's own, another action's, the one after 找回.
const READS = [
  ['the poll (refreshLists(true))', (s: ReturnType<typeof shell>) => s.context.refreshLists(true)],
  ['another action (refreshLists())', (s: ReturnType<typeof shell>) => s.context.refreshLists()],
  ['after 找回 (refreshRestored)', (s: ReturnType<typeof shell>) => s.context.refreshRestored()],
] as const;
const names = (s: ReturnType<typeof shell>) => s.state.bots.map((b: Any) => b.name);

test('item 78: a list read sent before a cat shown inside a group is renamed never draws after it — landing after the rename\'s own read has drawn, or while that read is still on its way — so the panel stays on the renamed cat and focus on its portrait', async () => {
  for (const [what, start] of READS) {
    // The review's case: the cat list read before 团子 → 团团, the groups held until the rename's own read has drawn.
    const s = shell({ sel: GROUP });
    s.context.faceHook(s.reply({ id: 'c-tz', name: '团子' }));
    await settle();
    s.q('.pf-edit').focus();
    const release = s.hold(GROUPS_PATH);
    const old = start(s);
    await settle();
    await (await profileSubmit(s, s.state.panelData, '团团'))({ preventDefault() {} });
    await settle();
    const patch = s.calls.findIndex((c) => c.method === 'PATCH');
    assert.ok(s.calls.findIndex((c) => c.path === BOTS_PATH) < patch, what + ': the old read had the cat list before the rename');
    assert.equal(s.state.panelCat, '团团', what);
    const edit = s.q('.pf-edit');
    same(s.doc.activeElement, edit, what + ': focus on the renamed cat\'s portrait');
    release();
    await old;
    await settle();
    assert.equal(s.state.panelCat, '团团', what + ': the cat stays shown');
    assert.ok(names(s).includes('团团') && !names(s).includes('团子'), what + ': the lists the rename\'s read drew stay');
    assert.equal(s.title(), '团团', what);
    assert.ok(s.page() && s.page().classList.contains('pf-cat'), what + ': its 资料');
    assert.ok(!s.q('.pf-group'), what + ': never the group\'s 成员');
    same(s.doc.activeElement, edit, what + ': focus stays on its portrait, not on the page');

    // Landing while the rename's own read is still on its way: nothing drawn until that read draws.
    const t = shell({ sel: GROUP });
    t.context.faceHook(t.reply({ id: 'c-tz', name: '团子' }));
    await settle();
    t.q('.pf-edit').focus();
    const releaseOld = t.hold(GROUPS_PATH);
    const early = start(t);
    await settle();
    const releaseOwn = t.hold(BOTS_PATH);
    const saving = (await profileSubmit(t, t.state.panelData, '团团'))({ preventDefault() {} });
    await settle();
    assert.equal(t.state.panelCat, '团团', what + ': following the cat');
    const before = t.q('.pf-edit');
    releaseOld();
    await early;
    await settle();
    assert.equal(t.state.panelCat, '团团', what + ': the old read put nothing away');
    assert.deepEqual(names(t), ['团子', '砚砚', '墨点'], what + ': the lists as they were, until the rename\'s read draws');
    assert.ok(!t.q('.pf-group'), what + ': the panel never went back to the group');
    same(t.doc.activeElement, before, what + ': focus not dropped');
    releaseOwn();
    await saving;
    await settle();
    assert.equal(t.state.panelCat, '团团', what);
    assert.ok(names(t).includes('团团'), what + ': the rename\'s read drew');
    assert.equal(t.title(), '团团', what);
    same(t.doc.activeElement, t.q('.pf-edit'), what + ': focus on the renamed cat\'s portrait');
  }
});

test('item 78: list reads draw in turn — the poll\'s reads never make one another stale (two on their way at once both draw, slower than the poll or not), an older one never draws over a newer one already drawn; a read for a change made here makes every read before it stale, and so does signing out', async () => {
  const s = shell({ sel: GROUP });
  const extra = (name: string) => [...BOTS(), { name, native_id: 'c-' + name }];
  // Two poll reads on their way, the older landing first: each draws in turn.
  s.server.bots = extra('小雪');
  const r1 = s.hold(GROUPS_PATH);
  const p1 = s.context.refreshLists(true);
  await settle();
  s.server.bots = extra('小雨');
  const r2 = s.hold(GROUPS_PATH);
  const p2 = s.context.refreshLists(true);
  await settle();
  r1(); await p1;
  assert.ok(names(s).includes('小雪'), 'the older read draws though a newer one is on its way');
  r2(); await p2;
  assert.ok(names(s).includes('小雨') && !names(s).includes('小雪'), 'then the newer one');
  // The older landing last: the newer's lists stay.
  s.server.bots = extra('小雪');
  const r3 = s.hold(GROUPS_PATH);
  const p3 = s.context.refreshLists(true);
  await settle();
  s.server.bots = extra('小风');
  await s.context.refreshLists(true);
  assert.ok(names(s).includes('小风'));
  r3(); await p3;
  assert.ok(names(s).includes('小风') && !names(s).includes('小雪'), 'never drawn over a newer read');
  // A poll read on its way when another action reads the lists: stale at once, even if that read fails.
  s.server.bots = extra('小雪');
  const r4 = s.hold(GROUPS_PATH);
  const p4 = s.context.refreshLists(true);
  await settle();
  s.server.fail.add(BOTS_PATH);
  await assert.rejects(s.context.refreshLists());
  s.server.fail.clear();
  r4(); await p4;
  assert.ok(names(s).includes('小风') && !names(s).includes('小雪'), 'the read from before the action draws nothing');
  // The only poll read is the poll's; signing out (either way) makes every read on its way stale.
  assert.equal((app.match(/refreshLists\(true\)/g) || []).length, 1);
  assert.match(take('startPoll'), /\n\s+refreshLists\(true\)\.catch\(\(\) => \{\}\);\n/);
  for (const name of ['showLogin', 'forgetOwner']) assert.match(take(name), /\n\s+state\.listFloor = state\.listLoad \+ 1;\n/, name);
});

test('item 78: a cat shown inside a group and deleted in another tab — at the next list read the panel is the group\'s 成员, and focus that was on the cat\'s page stays inside the panel (添加猫猫, else the group\'s name), never dropped to the page; focus outside the panel is left where it is', async () => {
  for (const [what, start] of [READS[0], READS[2]]) {
    // 添加猫猫 can be pressed (a cat not in the group): focus there; the group's tab was 文件, 成员 now.
    const s = shell({ sel: GROUP });
    s.server.bots = s.state.bots = [...BOTS(), { name: '小雪', native_id: 'c-xx' }];
    s.state.tab = 'files';
    s.context.faceHook(s.reply({ id: 'c-yy', name: '砚砚' }));
    await settle();
    s.q('.pf-edit').focus();
    s.server.bots = s.server.bots.filter((b: Any) => b.name !== '砚砚');
    await start(s);
    await settle();
    assert.equal(s.state.panelCat, '', what);
    assert.equal(s.state.tab, 'members', what);
    assert.ok(s.q('.pf-group'), what + ': the group\'s 成员');
    assert.equal(s.open(), true, what);
    same(s.doc.activeElement, s.q('.pf-add'), what + ': focus on 添加猫猫');
    // Every cat there is is in the group (添加猫猫 cannot be pressed): the group's name in the head.
    const t = shell({ sel: GROUP });
    t.context.faceHook(t.reply({ id: 'c-yy', name: '砚砚' }));
    await settle();
    t.q('.pf-open-chat').focus();
    t.server.bots = t.server.bots.filter((b: Any) => b.name !== '砚砚');
    await start(t);
    await settle();
    assert.equal(t.state.panelCat, '', what);
    assert.equal(t.q('.pf-add').disabled, true, what);
    same(t.doc.activeElement, t.q('.pf-name'), what + ': focus on the group\'s name');
    // Focus outside the panel (the composer): left there.
    const u = shell({ sel: GROUP });
    u.context.faceHook(u.reply({ id: 'c-yy', name: '砚砚' }));
    await settle();
    u.input.focus();
    u.server.bots = u.server.bots.filter((b: Any) => b.name !== '砚砚');
    await start(u);
    await settle();
    assert.equal(u.state.panelCat, '', what);
    assert.ok(u.q('.pf-group'), what);
    same(u.doc.activeElement, u.input, what + ': focus stays in the composer');
  }
});

// ---------------------------------------------------------------- the cat followed by its native ID (Codex review, round 2)
const TZ = '/xbot-api/bots/' + encodeURIComponent('团子');
// 团子 with the native ID the review names (cat-t), in the server's list and the shell's; its face beside a reply.
const catT = (s: ReturnType<typeof shell>) => {
  s.server.bots = s.state.bots = BOTS().map((b: Any) => (b.name === '团子' ? { ...b, native_id: 'cat-t' } : b));
  return s.reply({ id: 'cat-t', name: '团子' });
};
// Another tab renames a cat: the server's list and the group's roster say the new name.
const renameThere = (s: ReturnType<typeof shell>, from: string, to: string) => {
  s.server.bots = s.server.bots.map((b: Any) => (b.name === from ? { ...b, name: to } : b));
  s.server.groups = s.server.groups.map((g: Any) => ({ ...g, members: g.members.map((x: string) => (x === from ? to : x)) }));
};

test('item 78: the review\'s case — 编辑资料 renames the cat shown inside a group (团子 → 团团), the server has taken it but its answer is still on its way, and the poll\'s list read lands with 团团: the panel follows the cat by its native ID (never back to 成员), focus stays on its portrait, and the save\'s answer settles everything on 团团', async () => {
  const s = shell({ sel: GROUP });
  const face = catT(s);
  s.context.faceHook(face);
  await settle();
  assert.equal(s.state.panelCatId, 'cat-t', 'its native ID, from the list');
  s.q('.pf-edit').focus();
  const answer = s.holdReply(TZ, 'PATCH');
  const saving = (await profileSubmit(s, s.state.panelData, '团团'))({ preventDefault() {} });
  await settle();
  assert.ok(s.server.bots.some((b: Any) => b.name === '团团' && b.native_id === 'cat-t'), 'the server took the rename');
  assert.equal(s.state.panelCat, '团子', 'its answer not here yet');
  s.log.length = 0;
  await s.context.refreshLists(true);
  assert.equal(s.state.panelCat, '团团', 'followed by its native ID');
  assert.equal(s.state.panelCatId, 'cat-t');
  assert.equal(s.title(), '团团');
  assert.ok(s.page() && s.page().classList.contains('pf-cat'), 'its 资料');
  assert.ok(!s.q('.pf-group'), 'never the group\'s 成员');
  same(s.doc.activeElement, s.q('.pf-edit'), 'focus on the new head\'s portrait');
  assert.equal(face.classList.contains('pb-face'), true, 'its face still finds it');
  await settle();
  assert.equal(s.state.panelData?.name, '团团', 'read under its new name');
  answer();
  await saving;
  await settle();
  assert.equal(s.state.panelCat, '团团');
  assert.equal(s.title(), '团团');
  assert.equal(s.state.panelData?.name, '团团');
  assert.ok(!s.q('.pf-group'));
  assert.ok(s.log.includes('header:g1:读书会'), 'the header follows the list');
  assert.ok(s.log.includes('loadThread:'), 'the history read afresh');
  assert.ok(!s.log.some((l) => l.startsWith('selectBot')), 'still the group\'s chat');
  same(s.doc.activeElement, s.q('.pf-edit'), 'focus still on its portrait');
});

test('item 78: a cat shown inside a group renamed in another tab — the next list read (the poll\'s, or the one after 找回) follows it to 圆子 by its native ID and reads it there, focus on the way back staying on the way back; deleted there while a new cat took its old name — the cat is gone, the panel is the group\'s 成员 with focus inside it, and the new cat is never shown or read as it', async () => {
  for (const [what, start] of [READS[0], READS[2]]) {
    const s = shell({ sel: GROUP });
    const face = catT(s);
    s.context.faceHook(face);
    await settle();
    s.back().focus();
    renameThere(s, '团子', '圆子');
    await start(s);
    assert.equal(s.state.panelCat, '圆子', what);
    assert.equal(s.title(), '圆子', what);
    assert.ok(!s.q('.pf-group'), what + ': never the group\'s 成员');
    same(s.doc.activeElement, s.back(), what + ': focus on the new head\'s way back');
    await settle();
    assert.equal(s.state.panelData?.name, '圆子', what + ': read under its new name');
    assert.equal(textOf(s.q('.pf-duty-text')), '圆子负责的事', what);
    assert.equal(face.classList.contains('pb-face'), true, what + ': its old face still finds it');
    // Focus on its page (drawn anew under the new name): to the new head's way back, inside the panel.
    s.q('.pf-open-chat').focus();
    renameThere(s, '圆子', '汤圆');
    await start(s);
    assert.equal(s.state.panelCat, '汤圆', what);
    same(s.doc.activeElement, s.back(), what + ': focus from its page to the way back, never to the page');
    // Focus outside the panel (the composer): left there.
    await settle();
    s.input.focus();
    renameThere(s, '汤圆', '圆圆');
    await start(s);
    assert.equal(s.state.panelCat, '圆圆', what);
    same(s.doc.activeElement, s.input, what + ': focus stays in the composer');
    await settle();

    // Deleted in another tab, and a new cat (cat-t2) given the name it had.
    const t = shell({ sel: GROUP });
    t.server.bots = t.state.bots = [...BOTS(), { name: '小雪', native_id: 'c-xx' }].map((b: Any) => (b.name === '团子' ? { ...b, native_id: 'cat-t' } : b));
    const old = t.reply({ id: 'cat-t', name: '团子' });
    t.context.faceHook(old);
    await settle();
    t.q('.pf-edit').focus();
    t.server.bots = [...t.server.bots.filter((b: Any) => b.native_id !== 'cat-t'), { name: '团子', native_id: 'cat-t2' }];
    t.server.groups = [{ id: 'g1', name: '读书会', members: ['砚砚', '墨点'] }];
    const reads = t.gets('团子');
    await start(t);
    await settle();
    assert.equal(t.state.panelCat, '', what + ': its cat is gone');
    assert.equal(t.state.panelCatId, '', what);
    assert.equal(t.state.tab, 'members', what);
    assert.ok(t.q('.pf-group'), what + ': the group\'s 成员');
    assert.equal(t.member('团子'), undefined, what + ': the new cat is not in the group');
    assert.equal(t.gets('团子'), reads, what + ': the new cat is never read as the one shown');
    same(t.doc.activeElement, t.q('.pf-add'), what + ': focus inside the panel');
    assert.equal(old.classList.contains('pb-face'), false, what + ': its face is no target, though a cat has its name');
  }
});

test('item 78: with no native ID in the list, the cat shown inside a group takes its profile\'s once read, and is followed by it after a rename; with none anywhere, its name is all there is — deleted in another tab, the panel goes back to 成员', async () => {
  const s = shell({ sel: GROUP });
  s.state.bots = BOTS().map(({ name }) => ({ name }));
  s.context.faceHook(s.reply({ name: '团子' }));
  assert.equal(s.state.panelCatId, '', 'none in the list');
  await settle();
  assert.equal(s.state.panelCatId, 'c-tz', 'its profile\'s');
  renameThere(s, '团子', '团团');
  await s.context.refreshLists(true);
  assert.equal(s.state.panelCat, '团团', 'followed');
  // A single chat's profile gives the panel no cat of a group.
  const one = shell({ sel: { type: 'bot', id: '团子' }, open: true });
  await one.context.loadPanel();
  assert.equal(one.state.panelCatId, '');
  // No native ID anywhere: by its name.
  const t = shell({ sel: GROUP });
  t.server.bots = t.state.bots = BOTS().map(({ name }) => ({ name }));
  t.context.faceHook(t.reply({ name: '砚砚' }));
  await settle();
  assert.equal(t.state.panelCat, '砚砚');
  assert.equal(t.state.panelCatId, '');
  await t.context.refreshLists(true);
  assert.equal(t.state.panelCat, '砚砚', 'still in the list: stays');
  t.server.bots = t.server.bots.filter((b: Any) => b.name !== '砚砚');
  await t.context.refreshLists(true);
  assert.equal(t.state.panelCat, '');
  assert.ok(t.q('.pf-group'));
});

// ---------------------------------------------------------------- profile reads after a change (Codex review, round 2)
test('item 78: the review\'s case — the status poll\'s read of the cat shown inside a group, sent before 编辑资料 saves a new 职责 and answered after it, is never joined by the read after the save: a fresh read goes out after the save, the page has the new 职责, and the polls after keep it', async () => {
  const s = shell({ sel: GROUP });
  s.context.faceHook(s.reply({ id: 'c-tz', name: '团子' }));
  await settle();
  assert.equal(s.state.panelData?.persona, '团子负责的事');
  // The poll's read: answered with what was there before the save, the answer held. The read after the save: held
  // too, so the old answer comes back while the panel's read is still on its way.
  const oldRead = s.holdReply(TZ, 'GET'), newRead = s.hold(TZ, 'GET');
  const polling = s.context.refreshWork();
  await settle();
  const saving = (await profileSubmit(s, s.state.panelData, '团子', 'new duty'))({ preventDefault() {} });
  await settle();
  const patch = s.calls.findIndex((c) => c.method === 'PATCH' && c.path === TZ);
  assert.ok(patch > 0, 'saved');
  assert.ok(s.calls.findIndex((c) => c.method === 'GET' && c.path === TZ) < patch, 'the poll\'s read was sent before the save');
  assert.ok(s.calls.some((c, i) => i > patch && c.method === 'GET' && c.path === TZ), 'a read of its profile sent after the save');
  oldRead();
  await polling;
  await settle();
  newRead();
  await saving;
  await settle();
  assert.equal(s.state.panelCat, '团子');
  assert.equal(s.state.panelData?.persona, 'new duty', 'what the save made');
  assert.equal(textOf(s.q('.pf-duty-text')), 'new duty');
  // The polls after: the runs follow, 职责 stays as saved.
  await s.context.refreshWork();
  await s.context.refreshLists(true);
  await settle();
  assert.equal(s.state.panelData?.persona, 'new duty');
  assert.equal(textOf(s.q('.pf-duty-text')), 'new duty');
});

test('item 78: every change made here to a cat forgets the reads of its profile sent before it — in a single chat the status poll\'s answer from before 编辑资料, 停止, 置顶 (the list\'s menu or 资料\'s switch) no longer replaces the profile read after; the other changes (its face, its Agent, 改回默认设置) forget it too', async () => {
  const run = { id: 'run-1', status: 'running' };
  const changes: Array<[string, (s: ReturnType<typeof shell>) => Promise<unknown>, (data: Any) => boolean]> = [
    ['编辑资料', async (s) => (await profileSubmit(s, s.state.panelData, '团子', 'new duty'))({ preventDefault() {} }), (d) => d.persona === 'new duty'],
    ['停止 (controlAgent)', async (s) => { s.server.agents['团子'] = []; return s.context.controlAgent('run-1', '团子'); }, (d) => d.agents.length === 0],
    ['置顶 from the list\'s menu (togglePin)', async (s) => { s.server.agents['团子'] = []; return s.context.togglePin('团子', true); }, (d) => d.agents.length === 0],
  ];
  for (const [what, change, after] of changes) {
    const s = shell({ sel: { type: 'bot', id: '团子' }, open: true });
    s.server.agents['团子'] = [run];
    await s.context.loadPanel();
    const stale = s.holdReply(TZ, 'GET');
    const polling = s.context.refreshWork();
    await settle();
    // Not awaited before the old answer is let go: a read after the change that joined the old one would wait for it.
    const changing = change(s);
    await settle();
    assert.ok(after(s.state.panelData), what + ': the read after it');
    stale();
    await polling;
    await changing;
    await settle();
    assert.ok(after(s.state.panelData), what + ': the poll\'s answer from before it does not replace it');
    await s.context.refreshWork();
    assert.ok(after(s.state.panelData), what + ': the next poll reads it as it is');
  }
  // 资料's own 置顶 switch (profile.init's pin): the poll's read sent before it is not joined after it.
  const p = shell({ sel: { type: 'bot', id: '团子' }, open: true });
  await p.context.loadPanel();
  const stale = p.holdReply(TZ, 'GET');
  const polling = p.context.refreshWork();
  await settle();
  const reads = p.gets('团子');
  p.q('.pf-pin .pf-switch').click();
  await settle();
  assert.ok(p.server.bots.find((b: Any) => b.name === '团子').pinned, 'pinned');
  const loading = p.context.loadPanel();
  await settle();
  assert.equal(p.gets('团子'), reads + 1, 'a fresh read, not the one from before');
  stale();
  await polling;
  await loading;
  // The changes this shell does not run: each forgets the cat's reads once the server took it, before reading again.
  const after = (start: string, forget: string) => {
    const at = app.indexOf(start);
    assert.ok(at > 0, start);
    const body = app.slice(at, at + 400);
    assert.ok(body.indexOf(forget) > 0 && body.indexOf(forget) < body.indexOf('await refreshLists()'), start);
  };
  after('async function settled(fallback) {', 'forgetBotProfile(name);');
  after('onBound: async (agent, picked) => {', 'forgetBotProfile(data.name);');
  after('resetAgent: async (name) => {', 'forgetBotProfile(name);');
  // fetchBotProfile is still one shared request per cat while nothing changed.
  assert.match(take('fetchBotProfile'), /if \(live && !live\.done\) return live\.request;/);
  assert.match(take('forgetBotProfile'), /\{\n\s+profileRequests\.delete\(name\);\n\s+\}/);
});

// ---------------------------------------------------------------- the files
test('item 78: the styles use existing tokens only (no colour, font or motion of their own; reduced motion turns the fills\' transitions off); the words are everyday ones; the manifest has the changed files\' digests', () => {
  const css = read('client/public/profile.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = (sel: string) => { const m = new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{([^}]*)\\}').exec(css); assert.ok(m, sel); return m![1]!; };
  assert.match(rule('.pf-head.in-group'), /flex-wrap: wrap; row-gap: var\(--x-s2\);/);
  assert.match(css, /\.phdr:has\(\.pf-head\.in-group\) \{ align-items: flex-start; \}/, 'the × stays in the corner across from the way back');
  assert.match(rule('.pf-back-row'), /flex: 0 0 100%;/, 'the row takes the line, the button hugs its words');
  assert.match(rule('.pf-back'), /color: var\(--x-muted\);[\s\S]*border-radius: var\(--x-r-xs\);|border-radius: var\(--x-r-xs\);[\s\S]*color: var\(--x-muted\);/);
  assert.match(css, /@media \(hover: hover\) \{\n\s+\.pf-back:hover \{ color: var\(--x-text\); background: var\(--hover\); \}\n\}/);
  assert.match(css, /\.pf-back:focus-visible \{ outline: 2px solid var\(--accent\); outline-offset: 1px; \}/);
  assert.match(css, /\.pf-back-label \{ min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; \}/, 'a long group name is cut short');
  assert.match(rule('button.pf-member-who'), /border-radius: var\(--x-r-sm\);[\s\S]*cursor: pointer;/);
  assert.match(css, /@media \(hover: hover\) \{\n\s+button\.pf-member-who:hover \{ background: var\(--hover\); \}\n\}/);
  assert.match(css, /button\.pf-member-who:active \{ background: var\(--selected\); \}/);
  assert.match(css, /button\.pf-member-who:focus-visible \{ outline: 2px solid var\(--accent\); outline-offset: 0; \}/);
  assert.match(css, /\.pf-member\.gone \.pf-member-who \{ cursor: default; \}/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{[^}]*\{[^}]*\}[^}]*\{[^}]*\}\n\s+\.pf-back, button\.pf-member-who \{ transition: none; \}\n\}/);
  const added = css.slice(css.indexOf('.pf-head.in-group'), css.indexOf('.pf-name {'));
  assert.doesNotMatch(added + rule('button.pf-member-who'), /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|font-family|@keyframes|animation/i);
  // The words on screen.
  const words = ['发消息', '返回「', '读书会'];
  for (const w of words) assert.doesNotMatch(w, /Bot|Agent|session|thread|会话|线程|原生|调用|群组/i);
  assert.match(read('client/public/profile.js'), /labelled\("secondary pf-new pf-open-chat", "bubble", "发消息"/);
  assert.match(read('client/public/profile.js'), /P\.back\.setAttribute\("aria-label", "返回「" \+ label \+ "」"\);/);
  assert.match(app, /\n {4}bubble: '/, 'the 发消息 icon is one the shell has');
  assert.match(app, /\n {4}chevronLeft: '/);
});
