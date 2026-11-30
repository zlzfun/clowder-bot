import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { Doc, El } from './fake-dom.js';

// The details panel beside the chat, or the drawer over it (docs/xbot-frontend.md
// item 50): chat-panel.js decides from the card's own width and puts one class on
// it; chat-panel.css lays out from that class; app.js asks the module what follows
// (the scrim, Escape, whether the history is covered, what a chat link puts away)
// and shares the chip's path with a cat's face beside its reply. The module runs in
// a VM over the small DOM of tests/fake-dom.ts; app.js's own functions are taken out
// of it and run with the shell faked, the way the other app.js tests do.
const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const app = read('client/public/app.js');
const take = (name: string) => {
  const m = new RegExp(`\\n {2}(?:async )?function ${name}\\(.*\\) \\{\\n[\\s\\S]*?\\n {2}\\}\\n`).exec(app);
  assert.ok(m, name + ' is where the shell keeps it');
  return m![0];
};
const css = read('client/public/chat-panel.css');
const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');

// ---------------------------------------------------------------- the module
type Opts = { card?: number; panel?: number; viewport?: number; peer?: boolean; open?: boolean; observer?: boolean; face?: boolean; back?: { on: boolean } };
function place(opts: Opts = {}) {
  const doc = new Doc();
  const h = (tag: string, cls = '', id = '') => { const e = doc.createElement(tag); if (cls) e.className = cls; if (id) e.id = id; return e; };
  const main = h('main', 'main'), chat = h('div', 'chat'), thread = h('div', 'thread', 'thread'), chip = h('button', 'top-title', 'head-chip');
  const panel = h('aside', 'panel' + (opts.open ? ' open' : ''), 'panel');
  chat.append(chip, thread);
  main.append(chat, panel);
  doc.body.append(main);
  Object.assign(main, { clientWidth: opts.card ?? 1152 });
  Object.assign(panel, { offsetWidth: opts.panel ?? 384 });
  const sized: Array<{ target: Any; cb: () => void }> = [];
  class FakeSize { constructor(private cb: () => void) {} observe(target: Any) { sized.push({ target, cb: this.cb }); } }
  const listeners: Record<string, () => void> = {};
  let selection: Any = { isCollapsed: true, toString: () => '' };
  const window: Any = {
    innerWidth: opts.viewport ?? 1440,
    addEventListener: (type: string, fn: () => void) => { listeners[type] = fn; },
    getSelection: () => selection,
    ...(opts.observer === false ? {} : { ResizeObserver: FakeSize }),
  };
  vm.runInNewContext(read('client/public/chat-panel.js'), { window });
  const P = window.ClowderPanel;
  const log: string[] = [];
  const faces: Any[] = [];
  const beside = () => main.classList.contains('pb-beside');
  P.init({
    main, panel, thread, chip,
    open: () => panel.classList.contains('open'),
    keep: () => { log.push('keep:' + (beside() ? 'beside' : 'drawer')); return () => log.push('restore:' + (beside() ? 'beside' : 'drawer')); },
    changed: (now: boolean) => log.push('changed:' + now),
    toggle: () => log.push('toggle'),
    // Item 78: the shell told which face (app.js's face hook).
    ...(opts.face ? { face: (el: Any) => { faces.push(el); log.push('face'); } } : {}),
    peer: () => !!opts.peer,
  });
  // The card changes width (the window, the sidebar's grip, the rail, the desktop shell's margins).
  const card = (width: number, viewport = window.innerWidth) => {
    main.clientWidth = width; window.innerWidth = viewport;
    for (const o of sized) if (o.target === main) o.cb();
  };
  return { doc, h, main, chat, thread, chip, panel, P, log, faces, beside, card, window, listeners, sized, select: (text: string) => { selection = { isCollapsed: !text, toString: () => text }; } };
}

test('item 50: one decision from the card itself — beside where the card holds the panel and a chat of 420px on a desktop window, else the drawer', () => {
  const { P } = place();
  assert.equal(P.CHAT, 420, 'the chat\'s reading column (100% - 64px) is then never narrower than a phone\'s (390 - 32)');
  assert.equal(P.fits(384 + 420, 384, 768), true);
  assert.equal(P.fits(384 + 419, 384, 1440), false, 'one pixel short: the drawer');
  assert.equal(P.fits(4000, 384, 767), false, 'a phone window never, however wide its card');
  // The card is what the window leaves after the sidebar (and the shell's 8px right margin).
  const card = (viewport: number, sidebar: number) => viewport - sidebar - 8;
  const cases: Array<[string, number, number, number, boolean]> = [
    ['1440, sidebar 280', 1440, 280, 384, true],
    ['1280, sidebar at its widest (360)', 1280, 360, 384, true],
    ['1100, sidebar 280', 1100, 280, 384, true],
    ['1100, sidebar 360', 1100, 360, 384, false],
    ['1024, sidebar 280', 1024, 280, 384, false],
    ['1024, rail (72)', 1024, 72, 384, true],
    ['900, rail, the 340px panel below 960', 900, 72, 340, true],
    ['800, rail', 800, 72, 340, false],
  ];
  for (const [what, viewport, sidebar, panel, want] of cases) assert.equal(P.fits(card(viewport, sidebar), panel, viewport), want, what);
});

test('the class on the card is the one source: set at once and whenever the card\'s width changes, from the room alone — never from the open state; the shell hears each change once', () => {
  const s = place({ card: 1152 });
  assert.equal(s.beside(), true);
  assert.equal(s.P.beside(), true, 'beside() reads the class');
  assert.deepEqual(s.log, ['changed:true']);
  assert.equal(s.sized.some((o) => o.target === s.main), true, 'it watches the card, not only the window');
  s.log.length = 0;
  s.card(736); // the sidebar widened: no window resize
  assert.equal(s.beside(), false);
  assert.deepEqual(s.log, ['changed:false'], 'closed: the chat keeps its width, nothing to keep');
  s.card(700);
  assert.deepEqual(s.log, ['changed:false'], 'the same mode again says nothing');
  // Opening or closing never moves the mode.
  s.panel.classList.add('open'); s.P.sync();
  assert.equal(s.beside(), false);
  s.card(944, 1024); // into the rail
  assert.equal(s.beside(), true);
  // The 340px panel below 960 is measured, not assumed.
  const narrow = place({ card: 760, panel: 340, viewport: 900 });
  assert.equal(narrow.beside(), true);
  // Without ResizeObserver the window's resize still decides.
  const old = place({ card: 1152, observer: false });
  assert.equal(old.beside(), true);
  old.main.clientWidth = 600; old.listeners.resize!();
  assert.equal(old.beside(), false);
});

test('a change of mode while the panel is open keeps the reading place across its one reflow (noted before, put back after); closed, there is nothing to keep', () => {
  const s = place({ card: 1152, open: true });
  s.log.length = 0;
  s.card(736);
  assert.deepEqual(s.log, ['keep:beside', 'restore:drawer', 'changed:false']);
  s.log.length = 0;
  s.card(1152);
  assert.deepEqual(s.log, ['keep:drawer', 'restore:beside', 'changed:true']);
});

test('opening or closing beside the chat moves its edge: moved() notes the reading place, makes the change, puts it back; as a drawer the change alone', () => {
  const s = place({ card: 1152 });
  s.log.length = 0;
  s.P.moved(() => { s.log.push('change'); s.panel.classList.add('open'); });
  assert.deepEqual(s.log, ['keep:beside', 'change', 'restore:beside']);
  const d = place({ card: 700 });
  d.log.length = 0;
  d.P.moved(() => d.log.push('change'));
  assert.deepEqual(d.log, ['change'], 'the drawer covers the chat without moving it');
});

test('a cat\'s face beside its reply toggles the panel as the chip does: one delegated listener on the history (faces drawn later too); not the neutral tile, not with the chip disabled, not in the two-cat exchange, not for a click that ends a selection or a right click', () => {
  const s = place();
  const row = (marked: boolean) => {
    const r = s.h('div', 'msg bot with-face'), face = s.h('span', 'avatar' + (marked ? ' pb-face' : '')), art = s.h('svg'), body = s.h('div', 'body'), bubble = s.h('div', 'bot-bubble');
    face.append(art); body.append(bubble); r.append(face, body); s.thread.append(r);
    return { r, face, art, bubble };
  };
  const cat = row(true);
  assert.equal(cat.face.listeners.size, 0, 'nothing bound on the face itself: redrawn and repainted rows need nothing');
  cat.art.click();
  assert.deepEqual(s.log.filter((l) => l === 'toggle'), ['toggle'], 'a click on the clay art inside the face');
  cat.face.click();
  assert.equal(s.log.filter((l) => l === 'toggle').length, 2, 'the same toggle: open, then closed');
  // Drawn after init (a redraw, a new reply): the same listener answers.
  const later = row(true);
  later.face.click();
  assert.equal(s.log.filter((l) => l === 'toggle').length, 3);
  // Not targets.
  const unknown = row(false);
  unknown.face.click();
  cat.bubble.click();
  later.r.click();
  assert.equal(s.log.filter((l) => l === 'toggle').length, 3, 'the neutral tile, the bubble and the row are not the face');
  later.face.dispatch('click', { button: 2 });
  assert.equal(s.log.filter((l) => l === 'toggle').length, 3, 'not a right click');
  s.select('早。今天只有一件');
  later.face.click();
  assert.equal(s.log.filter((l) => l === 'toggle').length, 3, 'not a click that ends a text selection');
  s.select('');
  s.chip.disabled = true;
  later.face.click();
  assert.equal(s.log.filter((l) => l === 'toggle').length, 3, 'not while the chip is disabled (no chat, the two-cat exchange)');
  const peer = place({ peer: true });
  const p = peer.h('span', 'avatar pb-face'); peer.thread.append(p); p.click();
  assert.equal(peer.log.filter((l) => l === 'toggle').length, 0, 'not in the read-only exchange between two cats');
});

// ---------------------------------------------------------------- app.js
test('app.js marks only a known cat\'s face, with no tooltip and no tab stop or button of its own, and the chip and the face share one path: the same toggle, remembering, loading and phone handling', async () => {
  // headFace: the face beside a reply.
  const doc = new Doc();
  const ctx: Any = {
    speakerFace: (who: Any) => { const a = doc.createElement('span'); a.className = 'avatar' + (who.paint ? '' : ' glyph'); return a; },
    setTip: (n: El, t: string) => { n.dataset.tip = t; },
  };
  vm.runInNewContext(take('headFace') + 'this.headFace = headFace;', ctx);
  const cat = ctx.headFace({ key: 'bot:cat:c1', name: '宪宪', paint: { seed: '宪宪' } });
  const tile = ctx.headFace({ key: 'bot:name:', name: '系统', paint: null });
  assert.equal(cat.classList.contains('pb-face'), true);
  assert.equal(tile.classList.contains('pb-face'), false, 'a speaker nobody knows: not a cat, not a target');
  assert.equal(cat.dataset.tip, '', 'no tooltip (item 46)');
  assert.doesNotMatch(take('headFace'), /tabIndex|setAttribute\("(role|tabindex|aria-)/, 'the chip and ⌘/Ctrl+\\ are the keyboard\'s way; no tab stop or button on every message');

  // togglePanel: the chip's click, and the face's; closing goes through closePanel (item 51: the × and Escape too).
  const calls: string[] = [];
  const side = doc.createElement('aside'); side.className = 'sidebar open';
  const panel = doc.createElement('aside');
  const shell: Any = {
    panel, sidebar: side, window: { innerWidth: 390 },
    document: { get activeElement() { return doc.activeElement; } }, $: (id: string) => doc.getElementById(id),
    rememberPanel: (open: boolean) => calls.push('remember:' + open),
    closePops: () => calls.push('closePops'),
    panelOpen: (open: boolean) => { calls.push('panelOpen:' + open); panel.classList.toggle('open', open); },
    loadPanel: async () => { calls.push('load'); },
    setStatus: (t: string) => calls.push('status:' + t), visibleError: (e: Error) => e.message,
  };
  vm.runInNewContext(take('togglePanel') + take('closePanel') + 'this.togglePanel = togglePanel;', shell);
  await shell.togglePanel();
  assert.deepEqual(calls, ['remember:true', 'panelOpen:true', 'load']);
  assert.equal(side.classList.contains('open'), false, 'on a phone the list\'s drawer gives way');
  calls.length = 0;
  await shell.togglePanel();
  assert.deepEqual(calls, ['remember:false', 'closePops', 'panelOpen:false'], 'closing loads nothing');
  shell.loadPanel = async () => { throw new Error('读不到'); };
  calls.length = 0;
  await shell.togglePanel();
  assert.deepEqual(calls, ['remember:true', 'panelOpen:true', 'status:读不到']);
  // Item 78: the chip's click is chipPanel, which is togglePanel unless a cat of the group is shown (then: back to the group's details).
  assert.match(app, /\$\("head-chip"\)\.addEventListener\("click", chipPanel\);/);
  assert.match(take('chipPanel'), /\{\n\s+if \(panel\.classList\.contains\("open"\) && inspecting\(\)\) \{ backToGroupPanel\(\); return; \}\n\s+return togglePanel\(\);\n\s+\}/);
  assert.match(app, /panelPlace\.init\(\{[\s\S]*?\n\s+toggle: togglePanel,\n/, 'the face goes through the chip\'s own function');
});

test('panelOpen goes through the module only when the open state changes, so the chat\'s edge moves once and the reading place is kept', () => {
  const doc = new Doc();
  const panel = doc.createElement('aside'), chip = doc.createElement('button');
  const calls: string[] = [];
  const ctx: Any = {
    panel, isMac: true, window: {},
    $: () => chip,
    setTip: () => {}, syncBackdrop: () => calls.push('syncBackdrop'),
    panelPlace: { moved: (change: () => void) => { calls.push('moved'); change(); } },
    // Item 78: closed, the panel holds no cat of a group.
    clearPanelCat: () => calls.push('clearPanelCat'),
  };
  vm.runInNewContext(take('panelOpen') + 'this.panelOpen = panelOpen;', ctx);
  ctx.panelOpen(true);
  assert.equal(panel.classList.contains('open'), true);
  assert.equal(chip.getAttribute('aria-expanded'), 'true');
  ctx.panelOpen(true);
  assert.deepEqual(calls, ['moved', 'syncBackdrop', 'syncBackdrop'], 'already open: nothing moves');
  ctx.panelOpen(false);
  assert.equal(panel.classList.contains('open'), false);
  assert.equal(calls.filter((c) => c === 'moved').length, 2);
  assert.deepEqual(calls.filter((c) => c === 'clearPanelCat'), ['clearPanelCat'], 'only closing puts a cat of the group away (item 78)');
  assert.ok(calls.indexOf('clearPanelCat') < calls.lastIndexOf('moved'), 'before the panel goes');
});

test('the scrim is only the drawer\'s: beside the chat nothing dims, whatever the window; the phone\'s list drawer keeps its backdrop', () => {
  const doc = new Doc();
  const scrim = doc.createElement('div'); scrim.id = 'panel-scrim'; scrim.hidden = true; doc.body.append(scrim);
  const sidebar = doc.createElement('aside'), backdrop = doc.createElement('div'), panel = doc.createElement('aside');
  const ctx: Any = { window: { innerWidth: 1440 }, sidebar, backdrop, panel, $: (id: string) => doc.getElementById(id), beside: false };
  ctx.panelPlace = { beside: () => ctx.beside };
  vm.runInNewContext(take('syncBackdrop') + 'this.syncBackdrop = syncBackdrop;', ctx);
  panel.classList.add('open');
  ctx.syncBackdrop();
  assert.equal(scrim.hidden, false, 'the drawer over the card: the exposed conversation closes it');
  ctx.beside = true; ctx.syncBackdrop();
  assert.equal(scrim.hidden, true, 'beside the chat: no scrim');
  panel.classList.remove('open'); ctx.beside = false; ctx.syncBackdrop();
  assert.equal(scrim.hidden, true);
  panel.classList.add('open'); ctx.window.innerWidth = 390; sidebar.classList.add('open'); ctx.syncBackdrop();
  assert.equal(backdrop.hidden, false);
  assert.equal(scrim.hidden, true, 'the list\'s drawer on top: its backdrop, not the scrim');
});

// The Escape listener, as app.js registers it.
function escape(opts: { beside: boolean; focus: 'composer' | 'panel'; quote?: boolean }) {
  const m = /\n {2}document\.addEventListener\("keydown", \(ev\) => \{\n {4}if \(ev\.key !== "Escape"\) return;\n[\s\S]*?\n {2}\}\);\n/.exec(app);
  assert.ok(m, 'the Escape listener is where the shell keeps it');
  const doc = new Doc();
  const h = (tag: string, id = '') => { const e = doc.createElement(tag); if (id) e.id = id; return e; };
  const setpage = h('div', 'setpage'); setpage.hidden = true;
  const account = h('div', 'account-menu'); account.hidden = true;
  const chip = h('button', 'head-chip'), input = h('div', 'input'), panel = h('aside', 'panel'), tab = h('button'), sidebar = h('aside');
  panel.append(tab); panel.classList.add('open');
  doc.body.append(setpage, account, chip, input, panel, sidebar);
  (opts.focus === 'panel' ? tab : input).focus();
  const calls: string[] = [];
  const state: Any = { replyTo: opts.quote ? { seq: 3 } : null };
  let listener: (ev: Any) => void = () => {};
  const ctx: Any = {
    document: { addEventListener: (_t: string, fn: (ev: Any) => void) => { listener = fn; }, get activeElement() { return doc.activeElement; } },
    $: (id: string) => doc.getElementById(id), deviceLayerOpen: () => false, hideTip: () => {},
    panelSub: null, panelMore: null, lightbox: { hidden: true }, modal: { hidden: true }, state,
    closePanelSub: () => {}, closePanelMore: () => {}, closeShots: () => {}, closeModal: () => {},
    clearQuote: () => { calls.push('clearQuote'); state.replyTo = null; },
    closePops: () => calls.push('closePops'), panel, sidebar,
    rememberPanel: (open: boolean) => calls.push('remember:' + open),
    panelOpen: (open: boolean) => { calls.push('panelOpen:' + open); panel.classList.toggle('open', open); },
    panelPlace: { beside: () => opts.beside }, syncBackdrop: () => {},
  };
  vm.runInNewContext(m![0] + take('closePanel'), ctx);
  return { press: () => listener({ key: 'Escape' }), calls, panel, chip, doc };
}

test('Escape: the drawer is the layer on top and goes from anywhere (as before); beside the chat the panel is a column — it closes only from inside it, and focus goes to the chip; Escape in the composer keeps its own meanings', () => {
  const drawer = escape({ beside: false, focus: 'composer' });
  drawer.press();
  assert.deepEqual(drawer.calls, ['remember:false', 'closePops', 'panelOpen:false']);
  assert.notEqual(drawer.doc.activeElement, drawer.chip, 'the drawer\'s path is unchanged: focus stays in the composer');
  // Item 51: Escape closes through the same closePanel as the ×, so focus inside the drawer goes to the chip too.
  const drawerInside = escape({ beside: false, focus: 'panel' });
  drawerInside.press();
  assert.deepEqual(drawerInside.calls, ['remember:false', 'closePops', 'panelOpen:false']);
  assert.equal(drawerInside.doc.activeElement, drawerInside.chip);
  const composer = escape({ beside: true, focus: 'composer' });
  composer.press();
  assert.deepEqual(composer.calls, [], 'from the composer the panel beside the chat stays');
  assert.equal(composer.panel.classList.contains('open'), true);
  const inside = escape({ beside: true, focus: 'panel' });
  inside.press();
  assert.deepEqual(inside.calls, ['remember:false', 'closePops', 'panelOpen:false']);
  assert.equal(inside.doc.activeElement, inside.chip, 'focus to the chip that opens it again, not lost to the page');
  const quote = escape({ beside: true, focus: 'composer', quote: true });
  quote.press();
  assert.deepEqual(quote.calls, ['clearQuote'], 'a quote in the composer goes first, as before');
});

test('the history is covered (read receipts wait) under the drawer at any width, never by the panel beside the chat; settings, the picture viewer and the phone\'s list drawer as before', () => {
  const m = /\n\s+obscured: (\(\) => [\s\S]*?),\n\s+focusTask:/.exec(app);
  assert.ok(m, 'experience.init gets obscured');
  const doc = new Doc();
  const setpage = doc.createElement('div'); setpage.id = 'setpage'; setpage.hidden = true; doc.body.append(setpage);
  const panel = doc.createElement('aside'), sidebar = doc.createElement('aside');
  const ctx: Any = { window: { innerWidth: 1440 }, panel, sidebar, lightbox: { hidden: true }, $: (id: string) => doc.getElementById(id), beside: false };
  ctx.panelPlace = { beside: () => ctx.beside };
  const obscured = vm.runInNewContext('(' + m![1] + ')', ctx);
  assert.equal(obscured(), false);
  panel.classList.add('open');
  assert.equal(obscured(), true, 'the drawer and its scrim over the history, at a desktop width too');
  ctx.window.innerWidth = 900;
  assert.equal(obscured(), true, '768–959: the drawer below the header, the scrim over all of it');
  ctx.beside = true;
  assert.equal(obscured(), false, 'beside the chat: the history is in plain view, reading goes on');
  setpage.hidden = false;
  assert.equal(obscured(), true);
  setpage.hidden = true; panel.classList.remove('open'); ctx.window.innerWidth = 390; sidebar.classList.add('open');
  assert.equal(obscured(), true, 'the list\'s drawer on a phone');
  ctx.window.innerWidth = 1440;
  assert.equal(obscured(), false);
});

test('the shell hands the module the card, the panel, the history and the chip; keeps the reading place with the redraws\' own anchor; the scrim follows a change of mode; the remote conversation still closes the panel in both modes', () => {
  const init = /\n {2}panelPlace\.init\(\{\n([\s\S]*?)\n {2}\}\);\n/.exec(app);
  assert.ok(init, 'panelPlace.init next to panelOpen');
  const body = init![1]!;
  assert.match(body, /main: document\.querySelector\("\.main"\), panel, thread, chip: \$\("head-chip"\),/);
  assert.match(body, /keep: \(\) => \{\n\s+const near = live\.following\(\), anchor = near \? null : readingAnchor\(\);\n\s+return \(\) => \{ if \(near\) thread\.scrollTop = thread\.scrollHeight; else keepReading\(anchor\); \};/);
  assert.match(body, /changed: \(\) => syncBackdrop\(\),/);
  assert.match(body, /peer: \(\) => !!state\.peer,/);
  assert.match(app, /const panelPlace = window\.ClowderPanel;/);
  const remote = /\n {2}window\.addEventListener\("xbot:remote-open", \(\) => \{\n([\s\S]*?)\n {2}\}\);\n/.exec(app)![1]!;
  assert.doesNotMatch(remote, /beside/, 'the remote conversation covers the whole card: the panel closes either way');
  assert.match(remote, /panelOpen\(false\);/);
});

// ---------------------------------------------------------------- chat-panel.css and the page
test('chat-panel.css: every rule of the beside layout sits in the 768px query the script keeps too; the panel keeps app.css\'s width; part of the card (no shadow, no corners of its own, from the card\'s top); open, in the row; nothing animates the chat\'s width frame by frame', () => {
  const desk = /@media \(min-width: 768px\) \{([\s\S]*?)\n\}/.exec(bare);
  assert.ok(desk);
  const outside = bare.replace(desk![0], '');
  assert.doesNotMatch(outside, /pb-beside/, 'nothing beside the chat outside the desktop query');
  assert.match(desk![1]!, /\.main\.pb-beside \{ flex-direction: row; \}/);
  assert.match(desk![1]!, /\.main\.pb-beside > \.panel \{ top: 0; border-radius: 0; box-shadow: none; \}/);
  assert.match(desk![1]!, /\.main\.pb-beside > \.panel\.open \{ position: relative; flex: none; \}/);
  assert.doesNotMatch(bare, /(^|[;{\s])(width|max-width|min-width)\s*:/m, 'the panel\'s width stays app.css\'s (340px, 384px from 960px)');
  assert.doesNotMatch(bare, /transition[^;]*\b(width|margin|flex|inset|left|right)\b/, 'the chat changes width once, never frame by frame');
  assert.doesNotMatch(bare, /!important/);
  assert.doesNotMatch(bare, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, 'colours only from the tokens');
  // Every token it uses exists.
  const defined = new Set([...read('client/public/tokens.css').matchAll(/(--[\w-]+)\s*:/g), ...read('client/public/app.css').matchAll(/(--[\w-]+)\s*:/g), ...read('client/public/cafe-theme.css').matchAll(/(--[\w-]+)\s*:/g)].map((x) => x[1]));
  for (const [, name] of bare.matchAll(/var\((--[\w-]+)/g)) assert.ok(defined.has(name!), name + ' is an existing token');
});

test('the open chip beside the chat: no standing fill (the line of what the cat is doing runs past it), the hover fill of a toggle with nothing over it, group seams on that fill; item 26\'s drawer rule stays for the drawer', () => {
  assert.doesNotMatch(bare, /\.pb-beside \.top-title\.on \{/, 'open and not hovered it keeps no fill');
  assert.match(bare, /\.main\.pb-beside \.top-title\.on:hover:not\(:disabled\) \{ background: var\(--hover\); \}/);
  assert.match(bare, /\.main\.pb-beside \.top-title\.on:hover:not\(:disabled\) \.avatar\.group \{ --seat-seam: var\(--hover\); \}/);
  assert.match(read('client/public/cafe-theme.css'), /\.top-title\.on,\n\.top-title\.on:hover:not\(:disabled\) \{ background: transparent; z-index: 27; \}/, 'the drawer\'s chip under the scrim, unchanged');
});

test('the face is a pointer target with a restrained cue from existing tokens: a pointer, the rail\'s round fill under a hovering pointer only, a small give when pressed', () => {
  assert.match(bare, /#thread \.pb-face \{\n\s+cursor: pointer;\n\s+transition: background-color 160ms ease-out, box-shadow 160ms ease-out, transform var\(--dur-press\) ease-out;\n\}/);
  assert.match(bare, /@media \(hover: hover\) \{\n\s+#thread \.pb-face:hover \{ background-color: var\(--hover\); box-shadow: 0 0 0 3px var\(--hover\); \}\n\}/);
  assert.match(bare, /#thread \.pb-face:active \{ transform: scale\(var\(--press-scale\)\); \}/);
});

test('the page loads chat-panel.js before app.js (after sidebar.js) and chat-panel.css after sidebar.css, before chat-live.css; both are recorded in the manifest', () => {
  const html = read('client/index.html');
  const scripts = [...html.matchAll(/<script src="\/([^"]+)"/g)].map((x) => x[1]);
  assert.equal(scripts.indexOf('chat-panel.js'), scripts.indexOf('sidebar.js') + 1);
  assert.ok(scripts.indexOf('chat-panel.js') < scripts.indexOf('app.js'));
  const styles = [...html.matchAll(/<link rel="stylesheet" href="\/([^"]+)"/g)].map((x) => x[1]);
  assert.deepEqual(styles.slice(-4), ['sidebar.css', 'chat-panel.css', 'apps-dialog.css', 'chat-live.css']);
  const manifest = JSON.parse(read('docs/xbot-frontend-manifest.json'));
  for (const f of ['client/public/chat-panel.js', 'client/public/chat-panel.css']) assert.ok(manifest.extensions.some((e: Any) => e.target === f), f + ' is registered');
});

// ---------------------------------------------------------------- item 51: the head's corner and its portrait
// closePanel, as app.js keeps it, with a small DOM: the chip, 返回 and the panel.
function closer(opts: { focus: 'panel' | 'composer' | 'body'; chipDisabled?: boolean; back?: boolean }) {
  const doc = new Doc();
  const h = (tag: string, id = '') => { const e = doc.createElement(tag); if (id) e.id = id; return e; };
  const chip = h('button', 'head-chip'), back = h('button', 'back'), input = h('div', 'input'), panel = h('aside', 'panel'), x = h('button');
  chip.disabled = !!opts.chipDisabled;
  back.hidden = !opts.back;
  panel.append(x); panel.classList.add('open');
  doc.body.append(chip, back, input, panel);
  if (opts.focus === 'panel') x.focus(); else if (opts.focus === 'composer') input.focus();
  // A disabled button takes no focus, as in a browser.
  for (const b of [chip, back]) { const own = b.focus.bind(b); b.focus = () => { if (!b.disabled) own(); }; }
  const calls: string[] = [];
  const ctx: Any = {
    panel, document: { get activeElement() { return doc.activeElement; } }, $: (id: string) => doc.getElementById(id),
    rememberPanel: (open: boolean) => calls.push('remember:' + open), closePops: () => calls.push('closePops'),
    panelOpen: (open: boolean) => { calls.push('panelOpen:' + open); panel.classList.toggle('open', open); },
  };
  vm.runInNewContext(take('closePanel') + 'this.closePanel = closePanel;', ctx);
  return { ...ctx, calls, chip, back, input, x, doc };
}

test('item 51: the panel\'s own × closes it as the chip does (remembered, menus put away), in both forms; focus goes to the chip, to 返回 in the two-cat exchange where the chip is disabled, never to the page', () => {
  const c = closer({ focus: 'panel' });
  c.closePanel(true);
  assert.deepEqual(c.calls, ['remember:false', 'closePops', 'panelOpen:false']);
  assert.equal(c.panel.classList.contains('open'), false);
  assert.equal(c.doc.activeElement, c.chip);
  // A browser that does not focus a clicked button (Safari): the × still hands focus to the chip.
  const safari = closer({ focus: 'body' });
  safari.closePanel(true);
  assert.equal(safari.doc.activeElement, safari.chip);
  // The read-only exchange between two cats: the chip is disabled, so 返回 in the same header.
  const peer = closer({ focus: 'panel', chipDisabled: true, back: true });
  peer.closePanel(true);
  assert.equal(peer.panel.classList.contains('open'), false, 'it closes where the chip cannot');
  assert.equal(peer.doc.activeElement, peer.back);
  // Nothing to take it (no chat open): it closes, and nothing is forced.
  const none = closer({ focus: 'panel', chipDisabled: true });
  none.closePanel(true);
  assert.equal(none.panel.classList.contains('open'), false);
  // Closed from outside the panel (the chip, a face): focus stays where the owner is.
  const outside = closer({ focus: 'composer' });
  outside.closePanel();
  assert.equal(outside.doc.activeElement, outside.input);
});

test('item 51: the corner holds only the ×, built once for every chat (a chat change or a poll never rebuilds it); syncPanelChrome only puts away a sidebar menu acting for the old chat; the corner\'s pencil is gone', () => {
  assert.equal((app.match(/\$\("panel-actions"\)\.replaceChildren\(/g) || []).length, 1, 'the corner is filled once');
  assert.match(app, /const panelX = panelAct\("x", "收起信息"\);\n\s+setTip\(panelX, "收起信息" \+ \(isMac \? " {2}⌘\\\\" : " {2}Ctrl\+\\\\"\)\);\n\s+panelX\.addEventListener\("click", \(\) => closePanel\(true\)\);\n\s+\$\("panel-actions"\)\.replaceChildren\(panelX\);\n\s+\$\("panel-actions"\)\.hidden = false;/);
  assert.doesNotMatch(app, /panelAct\("pencil"/, 'no pencil in the corner');
  assert.doesNotMatch(app, /renameHere/);
  const sync = take('syncPanelChrome');
  assert.doesNotMatch(sync, /panel-actions/, 'the corner is not touched on a repaint');
  let closed = 0;
  const ctx: Any = { state: { sel: null, panelCat: '' }, profileRules: { key: (sel: Any) => (sel ? sel.type + ':' + sel.id : '') }, closePanelMenu: () => { closed++; } };
  vm.runInNewContext('var chromeBot = "";' + take('inspecting') + sync + 'this.sync = syncPanelChrome;', ctx);
  ctx.state.sel = { type: 'bot', id: '团子' }; ctx.sync();
  assert.equal(closed, 1);
  ctx.sync(); ctx.sync();
  assert.equal(closed, 1, 'a poll for the same chat keeps an open menu');
  ctx.state.sel = { type: 'group', id: 'g1' }; ctx.sync();
  assert.equal(closed, 2, 'another chat: the old one\'s menu goes');
  // Item 78: a cat shown inside the group is a chat of its own here — to it, to another and back, the menu goes; a poll keeps it.
  ctx.state.panelCat = '团子'; ctx.sync(); ctx.sync();
  assert.equal(closed, 3);
  ctx.state.panelCat = '砚砚'; ctx.sync();
  assert.equal(closed, 4);
  ctx.state.panelCat = ''; ctx.sync();
  assert.equal(closed, 5);
});

test('item 51: 编辑资料 from the head\'s portrait opens the same dialog with the chat\'s loaded 资料, and closing it (saved, cancelled, Escape) gives focus back to that portrait; gone, to this chat\'s portrait, else the chip', () => {
  assert.match(app, /editProfile: \(data, opener\) => openProfile\(data && data\.name \? data : state\.panelData \|\| \{\}, opener\),/);
  assert.match(take('openProfile'), /profileReturnFocus = opener \|\| document\.activeElement;/);
  const doc = new Doc();
  const h = (tag: string, id = '', cls = '') => { const e = doc.createElement(tag); if (id) e.id = id; if (cls) e.className = cls; return e; };
  const ident = h('div', 'panel-ident'), chip = h('button', 'head-chip'), setpage = h('div', 'setpage'), ok = h('button', 'modal-ok'), cancel = h('button', 'modal-cancel');
  setpage.hidden = true;
  doc.body.append(ident, chip, setpage, ok, cancel);
  const portrait = (cls = 'pf-edit') => { const b = h('button', '', cls); ident.replaceChildren(b); return b; };
  const ctx: Any = {
    modal: h('div'), modalForm: h('form'), modalError: h('p'), settingsSection: 'general',
    $: (id: string) => doc.getElementById(id),
  };
  vm.runInNewContext('var profileReturnFocus = null;' + take('closeModal') + 'this.closeModal = closeModal;', ctx);
  // The portrait it was opened from, still there (the same node for the chat, a new face drawn inside).
  const mine = portrait();
  ctx.profileReturnFocus = mine;
  ctx.closeModal();
  assert.equal(doc.activeElement, mine);
  assert.equal(ctx.profileReturnFocus, null);
  // Gone (another chat's head now): this chat's portrait.
  const old = mine;
  const now = portrait();
  ctx.profileReturnFocus = old;
  ctx.closeModal();
  assert.equal(doc.activeElement, now);
  // A group's head has no portrait button: the chip.
  ident.replaceChildren(h('span', '', 'pf-portrait'));
  ctx.profileReturnFocus = old;
  ctx.closeModal();
  assert.equal(doc.activeElement, chip);
});

test('item 51, review: the drawer form starts below the chat\'s header at every desktop width, so the chip stays in view under the scrim and the head\'s portrait (编辑资料) never lands under the pointer that opened it; the beside form and phones are untouched', () => {
  const desk = /@media \(min-width: 768px\) \{([\s\S]*?)\n\}/.exec(bare)![1]!;
  assert.match(desk, /\n\s+\.main:not\(\.pb-beside\) > \.panel \{ top: var\(--top-h\); \}/, 'in the desktop query: not on phones (app.css\'s fixed sheet there)');
  assert.match(desk, /\n\s+\.in-app:is\(\.os-win, \.os-linux\) \.main:not\(\.pb-beside\) > \.panel \.phdr \{ padding-top: 14px; \}/, 'below the header the window\'s controls are not over the head');
  assert.match(desk, /\.main\.pb-beside > \.panel \{ top: 0;/, 'beside the chat it still reaches the card\'s top');
  // What it overrides: app.css starts the drawer at the card's top from 960px (below the header only at 768–959).
  const appCss = read('client/public/app.css');
  assert.match(appCss, /\.panel \{\n {2}position: absolute; top: 0; bottom: 0; right: 0;/);
  assert.match(appCss, /@media \(max-width: 959px\) and \(min-width: 768px\) \{[\s\S]*?\.panel \{ top: var\(--top-h\);/);
  // Nothing loaded after chat-panel.css moves the panel's top again.
  const html = read('client/index.html');
  const styles = [...html.matchAll(/<link rel="stylesheet" href="\/([^"]+)"/g)].map((x) => x[1]!);
  for (const later of styles.slice(styles.indexOf('chat-panel.css') + 1)) {
    assert.doesNotMatch(read('client/public/' + later).replace(/\/\*[\s\S]*?\*\//g, ''), /\.panel\b[^{]*\{[^}]*\btop\s*:/, later + ' leaves the panel\'s top alone');
  }
  // The chip under the scrim, as item 26 has it for the drawer: a click there lands on the scrim, which closes.
  assert.match(read('client/public/cafe-theme.css'), /\.top-title\.on,\n\.top-title\.on:hover:not\(:disabled\) \{ background: transparent; z-index: 27; \}/);
  assert.match(appCss, /\.panel-scrim \{\n {2}position: absolute; inset: 0; z-index: 28;/);
});

// ---------------------------------------------------------------- item 69
// The chat's header as index.html has it (the chip, 更新 and ⋯ in .top-inner),
// the drawer's scrim beside the panel, the panel's head (.panel-head > .phdr
// with the portrait's 编辑资料 in .id and the × in .acts, profile.js and
// app.js), and the shell's part as app.js has it:
// the chip's own click (togglePanel, bound before init), the same function as
// the module's toggle(), and changed() showing or hiding the scrim (syncBackdrop).
// fake-dom.ts dispatches with bubbling only; here listeners added with capture
// are kept apart and an event runs the capture phase first, from the document
// down to the target, then bubbles back up, as a browser does.
type Heard = { el: Any; type: string; fn: (ev: Any) => void; capture: boolean };
function header(opts: Opts & { mo?: boolean } = {}) {
  const doc = new Doc();
  const heard: Heard[] = [];
  const phased = (target: Any) => {
    target.addEventListener = (type: string, fn: (ev: Any) => void, o?: Any) => { heard.push({ el: target, type, fn, capture: o === true || !!(o && o.capture) }); };
    return target;
  };
  phased(doc);
  const h = (tag: string, cls = '', id = '') => { const e = phased(doc.createElement(tag)); if (cls) e.className = cls; if (id) e.id = id; return e; };
  const main = h('main', 'main'), chat = h('div', 'chat'), top = h('header', 'top'), inner = h('div', 'top-inner');
  const chip = h('button', 'top-title', 'head-chip'), update = h('button', 'update-btn', 'update'), more = h('button', 'icon-btn ch-more');
  const thread = h('div', 'thread', 'thread'), scrim = h('div', 'panel-scrim', 'panel-scrim');
  const panel = h('aside', 'panel' + (opts.open ? ' open' : ''), 'panel');
  const phead = h('div', 'panel-head', 'panel-head'), phdr = h('header', 'phdr'), ident = h('div', 'id', 'panel-ident');
  const edit = h('button', 'pf-edit'), acts = h('div', 'acts', 'panel-actions'), shut = h('button', 'icon-btn');
  const body = h('div', 'panel-body', 'panel-body');
  scrim.hidden = !opts.open;
  inner.append(chip, update, more); top.append(inner); chat.append(top, thread);
  ident.append(edit); acts.append(shut); phdr.append(ident, acts); phead.append(phdr); panel.append(phead, body);
  main.append(chat, scrim, panel);
  doc.body.append(main);
  Object.assign(main, { clientWidth: opts.card ?? 1152 });
  Object.assign(panel, { offsetWidth: opts.panel ?? 384 });
  const sized: Array<{ target: Any; cb: () => void }> = [];
  class FakeSize { constructor(private cb: () => void) {} observe(target: Any) { sized.push({ target, cb: this.cb }); } }
  const watched: Array<{ target: Any; cb: () => void; filter: string[] }> = [];
  class FakeMutations { constructor(private cb: () => void) {} observe(target: Any, o: Any) { watched.push({ target, cb: this.cb, filter: o.attributeFilter }); } }
  const listeners: Record<string, () => void> = {};
  const window: Any = {
    innerWidth: opts.viewport ?? 1440,
    addEventListener: (type: string, fn: () => void) => { listeners[type] = fn; },
    getSelection: () => ({ isCollapsed: true, toString: () => '' }),
    ResizeObserver: FakeSize,
    ...(opts.mo === false ? {} : { MutationObserver: FakeMutations }),
  };
  vm.runInNewContext(read('client/public/chat-panel.js'), { window, document: doc });
  const P = window.ClowderPanel;
  const log: string[] = [];
  // The scrim's hidden attribute, as the browser tells a MutationObserver of it.
  const setHidden = (v: boolean) => {
    if (scrim.hidden === v) return;
    scrim.hidden = v;
    for (const w of watched) if (w.target === scrim && w.filter.includes('hidden')) w.cb();
  };
  const syncBackdrop = () => setHidden(!(panel.classList.contains('open') && !P.beside()));
  // app.js's togglePanel through panelOpen: the open state through moved(), then the scrim.
  const toggle = () => {
    log.push('toggle');
    const open = !panel.classList.contains('open');
    P.moved(() => panel.classList.toggle('open', open));
    syncBackdrop();
  };
  // app.js's chipPanel (item 78): with a cat of the group shown (back.on) the open panel goes back to the group's details, open.
  chip.addEventListener('click', () => { if (opts.back && opts.back.on && panel.classList.contains('open')) { opts.back.on = false; log.push('back'); return; } toggle(); });
  more.addEventListener('click', (ev: Any) => { ev.stopPropagation(); log.push('more'); });
  update.addEventListener('click', () => log.push('update'));
  edit.addEventListener('click', () => log.push('edit'));
  shut.addEventListener('click', () => { log.push('×'); P.moved(() => panel.classList.remove('open')); syncBackdrop(); });
  P.init({
    main, panel, thread, chip,
    open: () => panel.classList.contains('open'),
    keep: () => () => {},
    changed: (now: boolean) => { log.push('changed:' + now + (scrim.classList.contains('pb-instant') ? ':instant' : '')); syncBackdrop(); },
    toggle,
    peer: () => !!opts.peer,
  });
  log.length = 0;
  const fire = (target: Any, type: string, init: Record<string, unknown> = {}) => {
    const path: Any[] = [];
    for (let n = target; n; n = n.parent) path.unshift(n);
    const nodes = [doc, ...path];
    let stopped = false, now = false, prevented = false;
    const ev: Any = {
      type, target, ...init,
      stopPropagation() { stopped = true; }, stopImmediatePropagation() { stopped = now = true; },
      preventDefault() { prevented = true; }, get defaultPrevented() { return prevented; },
    };
    const run = (n: Any, capture: boolean) => {
      for (const l of heard.filter((x) => x.el === n && x.type === type && x.capture === capture)) { if (now) return; ev.currentTarget = n; l.fn(ev); }
    };
    for (const n of nodes) { if (stopped) break; run(n, true); }
    for (const n of [...nodes].reverse()) { if (stopped) break; run(n, false); }
    return ev;
  };
  // A click of the mouse at a spot (its detail counts the clicks there).
  const click = (target: Any, x: number, y: number, detail = 1) => fire(target, 'click', { detail, clientX: x, clientY: y, button: 0 });
  const card = (width: number, viewport = window.innerWidth) => {
    main.clientWidth = width; window.innerWidth = viewport;
    for (const o of sized) if (o.target === main) o.cb();
  };
  const open = () => panel.classList.contains('open');
  const armed = () => main.classList.contains('pb-reclick');
  return { doc, main, chat, top, inner, chip, update, more, thread, scrim, panel, phead, phdr, ident, edit, acts, shut, body, P, log, fire, click, card, open, armed, listeners, setHidden, toggle, watched };
}

test('item 69: beside the chat, a second click where the chip was closes the panel the chip opened — the header has re-centred and the chip moved from under the pointer, so whatever is there now (the header\'s blank, 更新, ⋯) gets nothing; where the chip is still there its own click closes it, once', () => {
  const s = header({ card: 1152 });
  assert.equal(s.P.beside(), true);
  for (const [what, spot] of [['⋯', s.more], ['the header\'s blank row', s.inner], ['the header itself', s.top], ['更新', s.update]] as Array<[string, Any]>) {
    s.log.length = 0;
    s.click(s.chip, 600, 28);
    assert.equal(s.open(), true, 'the chip opened it');
    assert.equal(s.armed(), true, 'the header and the panel\'s head are no window drag area meanwhile (pb-reclick on the card)');
    const ev = s.click(spot, 602, 30);
    assert.equal(s.open(), false, what + ': closed again');
    assert.deepEqual(s.log, ['toggle', 'toggle'], what + ': its own click never runs');
    assert.equal(ev.defaultPrevented, true);
    assert.equal(s.armed(), false);
    // Closed now, the same spot is itself again.
    s.click(s.more, 602, 30);
    assert.equal(s.open(), false);
    assert.equal(s.log.at(-1), 'more', 'nothing is waiting for a second click any more');
  }
  // The chip still under the pointer (a short name, the header barely moved): its own click closes, and only it.
  s.log.length = 0;
  s.click(s.chip, 600, 28);
  const own = s.click(s.chip, 600, 28, 1);
  assert.deepEqual(s.log, ['toggle', 'toggle'], 'toggled once each: opened, then closed — never twice for one click');
  assert.equal(own.defaultPrevented, false, 'the chip\'s own click, as ever');
  assert.equal(s.open(), false);
  assert.equal(s.armed(), false, 'closing sets nothing');
  // A double click whose second half lands where the chip was: opened, then closed.
  s.log.length = 0;
  s.click(s.chip, 600, 28, 1);
  s.click(s.more, 600, 28, 2);
  assert.deepEqual(s.log, ['toggle', 'toggle']);
  assert.equal(s.open(), false);
});

test('item 69: the second click is only the same spot, right after — the pointer moving more than 6px (even back again), a press or click outside the header and the panel, a key, the panel opening or closing, the mode or the window changing end it; a jitter of a few px keeps it; the keyboard\'s and a script\'s click (no position) never set it, nor the drawer, a disabled chip or the two-cat exchange', () => {
  const s = header({ card: 1152 });
  const reset = () => { if (s.open()) s.toggle(); s.log.length = 0; };
  // A jitter keeps it; the pointer moving away ends it, even when it comes back to the spot.
  s.click(s.chip, 600, 28);
  s.fire(s.inner, 'pointermove', { clientX: 604, clientY: 32 });
  s.fire(s.inner, 'mousemove', { clientX: 596, clientY: 25 });
  assert.equal(s.armed(), true, 'within 6px: still the same spot');
  s.fire(s.more, 'pointermove', { clientX: 607, clientY: 28 });
  assert.equal(s.armed(), false, 'moved 7px: an intention, not a jitter');
  s.fire(s.more, 'pointermove', { clientX: 600, clientY: 28 });
  s.click(s.more, 600, 28);
  assert.deepEqual(s.log, ['toggle', 'more'], 'back on ⋯ after moving away: ⋯ opens its menu, the panel stays');
  assert.equal(s.open(), true);
  // A click elsewhere with no move heard before it (a tap): not the same spot.
  reset();
  s.click(s.chip, 600, 28);
  s.click(s.more, 640, 28);
  assert.deepEqual(s.log, ['toggle', 'more'], 'a click 40px away is ⋯\'s');
  assert.equal(s.armed(), false);
  for (const [what, end] of [
    ['mousemove away', () => s.fire(s.thread, 'mousemove', { clientX: 600, clientY: 300 })],
    ['a press outside the header and the panel', () => s.fire(s.thread, 'pointerdown', { clientX: 600, clientY: 28 })],
    ['a click outside the header and the panel', () => s.click(s.thread, 600, 28)],
    ['a press in the header elsewhere', () => s.fire(s.inner, 'pointerdown', { clientX: 700, clientY: 28 })],
    ['a press in the panel elsewhere', () => s.fire(s.body, 'pointerdown', { clientX: 900, clientY: 300 })],
    ['a key', () => s.fire(s.doc.body, 'keydown', { key: 'Tab' })],
    ['the window resized', () => s.listeners.resize!()],
    ['the panel closed and opened by the ×, Escape or ⌘\\', () => { s.P.moved(() => s.panel.classList.remove('open')); s.P.moved(() => s.panel.classList.add('open')); }],
  ] as Array<[string, () => void]>) {
    reset();
    s.click(s.chip, 600, 28);
    assert.equal(s.armed(), true, what);
    end();
    assert.equal(s.armed(), false, what + ' ends it');
    assert.equal(s.open(), true, what);
    s.log.length = 0;
    s.click(s.more, 600, 28);
    assert.deepEqual(s.log, ['more'], what + ': ⋯ is ⋯ again');
  }
  // The room going while it is set: the drawer now, and back beside, the spot means nothing.
  reset();
  s.click(s.chip, 600, 28);
  s.card(736);
  assert.equal(s.armed(), false, 'the mode changed');
  s.card(1152);
  s.log.length = 0;
  s.click(s.more, 600, 28);
  assert.deepEqual(s.log, ['more']);
  // Enter or Space on the chip, or a script's click: no position, nothing set (focus stays on the chip, which did not move for it).
  reset();
  s.click(s.chip, 0, 0, 0);
  assert.equal(s.open(), true);
  assert.equal(s.armed(), false, 'a click with no position');
  s.click(s.more, 0, 0, 0);
  assert.deepEqual(s.log, ['toggle', 'more']);
  // Not set while the panel is the drawer: the chip stays in view under the scrim (item 51, review), whose click closes.
  const d = header({ card: 700 });
  d.click(d.chip, 400, 28);
  assert.equal(d.open(), true);
  assert.equal(d.armed(), false, 'the drawer does not move the chip');
  // The chip disabled meanwhile (the chat gone, the two-cat exchange): the second click is not the chip's.
  reset();
  s.click(s.chip, 600, 28);
  s.chip.disabled = true;
  s.click(s.more, 600, 28);
  assert.deepEqual(s.log, ['toggle', 'more']);
  assert.equal(s.open(), true);
  s.chip.disabled = false;
  const peer = header({ card: 1152, peer: true });
  peer.click(peer.chip, 600, 28);
  peer.click(peer.more, 600, 28);
  assert.deepEqual(peer.log, ['toggle', 'more'], 'not in the read-only exchange between two cats');
  // Nothing set when the click on the chip closed it.
  reset();
  s.toggle();
  s.log.length = 0;
  s.click(s.chip, 600, 28);
  assert.equal(s.open(), false);
  assert.equal(s.armed(), false);
});

test('item 69 review: where the card is only a little wider than the line (1100×720 with the 280px sidebar: 812px), the chip\'s right side is over the panel\'s head once it opens beside the chat — a second click there (编辑资料, the head\'s blank, its ×, the panel itself) closes the panel and what is there gets nothing; moved away, or a tap elsewhere, 编辑资料 is itself; at the spot elsewhere in the card, nothing is taken', () => {
  const s = header({ card: 812 });
  assert.equal(s.P.beside(), true, '812 - 384 = 428: beside');
  for (const [what, spot] of [['编辑资料', s.edit], ['the panel head\'s blank', s.phdr], ['its row', s.ident], ['the panel\'s ×', s.shut], ['the panel itself', s.panel]] as Array<[string, Any]>) {
    s.log.length = 0;
    s.click(s.chip, 780, 28);
    assert.equal(s.open(), true, what + ': the chip opened it');
    assert.equal(s.armed(), true);
    // The press first, as a mouse gives it: at the spot, in the panel, it keeps it.
    s.fire(spot, 'pointerdown', { clientX: 781, clientY: 29 });
    assert.equal(s.armed(), true, what + ': the press at the spot');
    const ev = s.click(spot, 781, 29);
    assert.equal(s.open(), false, what + ': closed again');
    assert.deepEqual(s.log, ['toggle', 'toggle'], what + ': its own click never runs (编辑资料 does not open)');
    assert.equal(ev.defaultPrevented, true);
    assert.equal(s.armed(), false);
  }
  // Moved away more than 6px first: 编辑资料 is 编辑资料, and the panel stays open.
  s.log.length = 0;
  s.click(s.chip, 780, 28);
  s.fire(s.edit, 'pointermove', { clientX: 788, clientY: 28 });
  assert.equal(s.armed(), false, 'moved 8px');
  s.fire(s.edit, 'pointerdown', { clientX: 788, clientY: 28 });
  s.click(s.edit, 788, 28);
  assert.deepEqual(s.log, ['toggle', 'edit']);
  assert.equal(s.open(), true);
  // A tap elsewhere in the panel's head (no move heard before it): its own.
  s.toggle();
  s.log.length = 0;
  s.click(s.chip, 780, 28);
  s.click(s.edit, 820, 40);
  assert.deepEqual(s.log, ['toggle', 'edit'], 'a click 42px away is 编辑资料\'s');
  // At the spot, but in the card outside the header and the panel: it ends there, and the click is not taken.
  s.toggle();
  s.log.length = 0;
  s.click(s.chip, 780, 28);
  const t = s.click(s.thread, 780, 28);
  assert.equal(t.defaultPrevented, false);
  assert.equal(s.open(), true);
  assert.equal(s.armed(), false);
});

test('item 78: the chip taking an open panel from a cat of the group back to the group\'s details leaves it open beside the chat — the chat did not narrow and the chip did not move, so no second click is awaited (what is under the pointer stays itself); closed, the chip opening it still waits for one', () => {
  const back = { on: true };
  const s = header({ card: 1152, open: true, back });
  assert.equal(s.P.beside(), true);
  s.log.length = 0;
  s.click(s.chip, 600, 28);
  assert.deepEqual(s.log, ['back']);
  assert.equal(s.open(), true, 'still open');
  assert.equal(s.armed(), false, 'nothing moved: no second click awaited');
  s.click(s.more, 602, 30);
  assert.deepEqual(s.log, ['back', 'more'], '⋯ is ⋯');
  // The group's details shown: the chip closes, and opening again beside the chat waits for the second click (item 69).
  s.click(s.chip, 600, 28);
  assert.equal(s.open(), false);
  assert.equal(s.armed(), false);
  s.click(s.chip, 600, 28);
  assert.equal(s.open(), true);
  assert.equal(s.armed(), true);
  s.log.length = 0;
  s.click(s.more, 602, 30);
  assert.deepEqual(s.log, ['toggle'], 'closed again; ⋯ got nothing');
  // The chip's own capture comes first: before app.js's click, whatever was bound before init.
  assert.match(read('client/public/chat-panel.js'), /H\.chip\.addEventListener\("click", beforeChip, true\);\n\s+H\.chip\.addEventListener\("click", onChip\);/);
});

test('item 78: a face beside a reply is handed to the shell as the face itself (face(el): in a group it opens that cat\'s own 资料, and the same face closes it), under the same rules as before — not the neutral tile, a right click, a click ending a selection, a disabled chip or the two-cat exchange; without the hook it is the chip\'s toggle', () => {
  const s = place({ face: true });
  const face = s.h('span', 'avatar pb-face'), art = s.h('svg'), tile = s.h('span', 'avatar');
  face.append(art); s.thread.append(face, tile);
  art.click();
  assert.deepEqual(s.log.filter((l) => l === 'face' || l === 'toggle'), ['face']);
  assert.ok(s.faces[0] === face, 'the face itself, not what was clicked inside it');
  tile.click();
  face.dispatch('click', { button: 2 });
  s.select('一段字');
  face.click();
  s.select('');
  s.chip.disabled = true;
  face.click();
  assert.equal(s.faces.length, 1);
  assert.equal(s.log.includes('toggle'), false);
  const peer = place({ face: true, peer: true });
  const f = peer.h('span', 'avatar pb-face'); peer.thread.append(f); f.click();
  assert.equal(peer.faces.length, 0);
  // app.js hands it: a group's face opens its cat (inspectGroupCat with toggle), a single chat's toggles the panel.
  assert.match(app, /panelPlace\.init\(\{[\s\S]*?\n\s+face: \(av\) => \{\n\s+if \(!state\.sel \|\| state\.sel\.type !== "group"\) \{ togglePanel\(\); return; \}\n\s+const bot = faceBot\(av\);\n\s+if \(bot\) inspectGroupCat\(bot\.name, \{ toggle: true \}\);\n\s+\},/);
});

test('item 69: an open panel that becomes the drawer because the room went shows its scrim at once (pb-instant, set before the shell shows it), at any width; the class goes before the scrim does when the room comes back, when the owner opens or closes the panel (the drawer fades in and out as ever) and when the scrim is hidden any other way; closed, narrowing sets nothing', () => {
  const s = header({ card: 1152, open: true });
  assert.equal(s.scrim.hidden, true, 'beside the chat: no scrim');
  assert.ok(s.watched.some((w) => w.target === s.scrim), 'it watches the scrim\'s hidden attribute');
  s.card(736);
  assert.deepEqual(s.log, ['changed:false:instant'], 'set before the shell shows the scrim');
  assert.equal(s.scrim.hidden, false);
  assert.equal(s.scrim.classList.contains('pb-instant'), true, 'there at once: no fade in on the way across the line');
  s.card(700);
  assert.equal(s.scrim.classList.contains('pb-instant'), true, 'kept while the scrim is there (taking it away would start the fade)');
  // The room comes back: gone before the scrim hides (its fade out is chat-presence.js\'s copy, item 33).
  s.log.length = 0;
  s.card(1152);
  assert.deepEqual(s.log, ['changed:true']);
  assert.equal(s.scrim.hidden, true);
  assert.equal(s.scrim.classList.contains('pb-instant'), false);
  // Narrowed again, then the owner closes the drawer and opens it: it fades in, as a drawer opened does.
  s.card(736);
  assert.equal(s.scrim.classList.contains('pb-instant'), true);
  s.toggle();
  assert.equal(s.open(), false);
  assert.equal(s.scrim.classList.contains('pb-instant'), false, 'closing takes it away');
  s.toggle();
  assert.equal(s.scrim.hidden, false);
  assert.equal(s.scrim.classList.contains('pb-instant'), false, 'opened as the drawer: the fade in');
  // Straight below the phone line from beside (the window snapped narrow): the same.
  const phone = header({ card: 1152, open: true });
  phone.card(700, 760);
  assert.equal(phone.P.beside(), false);
  assert.equal(phone.scrim.classList.contains('pb-instant'), true, 'at any width: no pb-beside in its rule');
  // Hidden another way (the phone's list button closes the panel without the module; signing out): the next showing fades in.
  phone.panel.classList.remove('open');
  phone.setHidden(true);
  assert.equal(phone.scrim.classList.contains('pb-instant'), false);
  phone.toggle();
  assert.equal(phone.scrim.hidden, false);
  assert.equal(phone.scrim.classList.contains('pb-instant'), false);
  // Closed, the chat keeps its width and nothing is shown: nothing set; opened afterwards it fades in.
  const closed = header({ card: 1152 });
  closed.card(736);
  assert.equal(closed.scrim.classList.contains('pb-instant'), false);
  closed.toggle();
  assert.equal(closed.scrim.hidden, false);
  assert.equal(closed.scrim.classList.contains('pb-instant'), false, 'the drawer opened: its fade in');
  // Without a MutationObserver, opening or closing still takes it away.
  const old = header({ card: 1152, open: true, mo: false });
  old.card(736);
  assert.equal(old.scrim.classList.contains('pb-instant'), true);
  old.toggle();
  old.toggle();
  assert.equal(old.scrim.classList.contains('pb-instant'), false);
});

test('item 69, chat-panel.css: the header and the panel\'s head are no window drag area only while the second click is awaited beside the chat (in the 768px query); the scrim\'s fade in is off only while pb-instant is on it, outside every query and after chat-presence.css\'s fade, with nothing later giving it back', () => {
  const desk = /@media \(min-width: 768px\) \{([\s\S]*?)\n\}/.exec(bare)![1]!;
  assert.match(desk, /\n\s+\.main\.pb-beside\.pb-reclick :is\(\.top, \.phdr\) \{ --app-region: no-drag; -webkit-app-region: no-drag; \}/, 'the header and the panel\'s head');
  // What it overrides: app.css makes the desktop app's header a drag area (its buttons are not).
  const appCss = read('client/public/app.css');
  assert.match(appCss, /\.in-app \.top, \.in-app \.phdr \{ --app-region: drag; -webkit-app-region: drag; \}/);
  const outside = bare.replace(/@media \(min-width: 768px\) \{[\s\S]*?\n\}/, '');
  assert.match(outside, /\n\.panel-scrim\.pb-instant:not\(\[hidden\]\) \{ animation: none; \}/, 'outside the queries: also where the window went below 768px');
  assert.doesNotMatch(outside, /pb-reclick/);
  assert.match(read('client/public/chat-presence.css'), /\.panel-scrim:not\(\[hidden\]\) \{ animation: fade 180ms ease-out; \}/, 'the fade it holds back');
  const page = read('client/index.html');
  const styles = [...page.matchAll(/<link rel="stylesheet" href="\/([\w./-]+\.css)"/g)].map((m) => m[1]!);
  assert.ok(styles.indexOf('chat-presence.css') < styles.indexOf('chat-panel.css'), 'after chat-presence.css');
  for (const later of styles.slice(styles.indexOf('chat-panel.css') + 1)) {
    assert.doesNotMatch(read('client/public/' + later).replace(/\/\*[\s\S]*?\*\//g, ''), /\.panel-scrim[^{]*\{[^}]*animation/, later + ' gives the scrim no animation');
  }
  assert.doesNotMatch(bare, /@keyframes|!important/);
});
