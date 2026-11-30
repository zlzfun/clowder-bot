import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import vm from 'node:vm';
import { Doc, El, text } from './fake-dom.js';
import { catTemplates } from './native-fixture.js';

// The guide to what the app can do (showcase/, served at /tour/ by `npm run
// showcase`). It points at the staged chats by name, so it must never point at
// a chat the scene does not stage or play a demo the scene does not have; it
// says the staged chats run only when the scripted preview says so; a read
// that failed or came late never changes what it shows; it makes no request to
// another origin; every picture is there in both themes; and it is not part of
// the product. The page itself runs here as it is: index.html's body built
// into tests/fake-dom.ts, with tour-rules.js, tour.js and the product's own
// cat-avatars.js and chat-list-rules.js, against a fake server and clock. The
// script that retakes the pictures refuses anything but the staged showcase.
const root = resolve(import.meta.dirname, '..');
const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const html = read('showcase/index.html'), js = read('showcase/tour.js'), rulesJs = read('showcase/tour-rules.js'), css = read('showcase/tour.css');
const scene = read('scripts/showcase-scene.ts');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const settle = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((done) => setImmediate(done)); };

// What scripts/showcase-scene.ts stages: one cat per template, called what the template calls its cat (the
// sixth column, 宪宪…; the scene names its cats from it), the groups it makes, and the chats with a demo line.
const cats = catTemplates.map(template => template[5]);
const breeds = catTemplates.map(template => template[1]);
const groups = [...scene.matchAll(/\n {4}const name = '([^']+)'/g)].map(m => m[1]!);
const playLines = /for \(const \[face, line\] of Object\.entries\(\{([\s\S]*?)\}\)\) plays\.set\(cats\[face\]!\.name/.exec(scene);
const playFaces = [...(playLines?.[1] ?? '').matchAll(/(?:'([\w-]+)'|(\w+)):\s*'/g)].map(m => m[1] ?? m[2]);
const plays = [...catTemplates.filter(([id]) => playFaces.includes(id)).map(template => template[5]), ...groups.filter(() => (scene.match(/plays\.set\(name, \{ group: group\.id/g) || []).length === groups.length)];

const attrs = (name: string) => [...html.matchAll(new RegExp(`\\s${name}="([^"]*)"`, 'g'))].map(m => m[1]!);

function tourRules() {
  const window: Any = {};
  vm.runInNewContext(rulesJs, { window, setTimeout, clearTimeout, AbortController });
  return window.ClowderTourRules;
}
function listRules() {
  const window: Any = {};
  vm.runInNewContext(read('client/public/chat-list-rules.js'), { window });
  return window.ClowderListRules;
}

// ---------------------------------------------------------------- what it points at
test('every chat the guide opens, plays, lists or hosts a section in is staged by the showcase, and every staged chat is on its list', () => {
  assert.deepEqual(groups, ['产品评审', '读书会'], 'the scene\'s groups, as this test reads them');
  assert.deepEqual(cats, ['宪宪', '砚砚', '烁烁', '墨墨', '鲸鲸', '小狸花', '斑斑', '金哥'], 'the cast as the scene names it');
  assert.match(scene, /for \(const \[face, breed, roleDescription, personality, teamStrengths, name\] of catTemplates\)/, 'the scene takes each cat\'s name from the same column');
  assert.equal(playFaces.length, 8, 'the scene has a demo line for each cat');
  const opened = attrs('data-chat'), played = attrs('data-play'), listed = attrs('data-row'), hosts = attrs('data-host');
  const members = attrs('data-group').flatMap(list => list.split(/\s+/));
  assert.ok(opened.length >= 10 && played.length >= 8);
  for (const name of [...opened, ...listed, ...hosts]) assert.ok(cats.includes(name) || groups.includes(name), name + ' is staged');
  for (const name of members) assert.ok(cats.includes(name), name + ' is a staged cat');
  for (const name of played) assert.ok(plays.includes(name), name + ' has a demo line in the scene');
  assert.deepEqual([...listed].sort(), [...cats, ...groups].sort(), 'the opening list is the staged contact list');
  // A demo is an action, so it is a button; opening a chat is a link.
  assert.equal((html.match(/<button type="button" class="t-btn[^"]*" data-play="[^"]+">看它现场演示<\/button>/g) || []).length, played.length);
  assert.equal((html.match(/<a class="t-btn[^"]*" data-chat="[^"]+">/g) || []).length, opened.length);
  // The faces the guide draws are the templates the scene names its cats after.
  const faces = /const FACES = (\{[^}]*\});/.exec(js);
  assert.ok(faces, 'tour.js keeps the cats\' faces in one place');
  assert.deepEqual(plain(vm.runInNewContext('(' + faces![1] + ')')), Object.fromEntries(catTemplates.map(template => [template[5], template[0]])));
  for (const [, name, face] of html.matchAll(/data-row="([^"]+)" data-face="([^"]+)"/g)) assert.equal(face, catTemplates.find(template => template[5] === name)?.[0], name);
  assert.doesNotMatch(html, /href="\/#chat=/, 'links are built from data-chat, not written by hand');
});

test('the cats are called by their names wherever the page shows or says one; only the 新建猫猫 pictures name the faces; replies are not said to come only from Claude Code or Codex', () => {
  // What is shown matches what is opened: each row's name, each section's host, each group's members.
  for (const [, row, name] of html.matchAll(/data-row="([^"]+)"[^>]*>(?:(?!<\/a>)[\s\S])*?<span class="t-row-name">([^<]+)<\/span>/g)) assert.equal(name, row);
  for (const [, host, said] of html.matchAll(/data-host="([^"]+)">[\s\S]*?<\/span>在「([^」]+)」(?:的对话里|群里)<\/p>/g)) assert.equal(said, host);
  assert.equal([...html.matchAll(/在「[^」]+」(?:的对话里|群里)/g)].length, attrs('data-host').length, 'every section with a host names it');
  // The faces' own names (布偶猫, 小鲸鱼…) appear only where the 新建猫猫 dialog itself shows them.
  const start = /<section[^>]*id="a-start"[\s\S]*?<\/section>/.exec(html)![0];
  const rest = html.replace(start, '').replace(/<script[\s\S]*?<\/script>|<!--[\s\S]*?-->/g, '');
  for (const breed of [...breeds, '蓝灰短毛猫']) assert.doesNotMatch(rest, new RegExp(breed), breed + ' outside 打开就能聊');
  // Which tool a cat thinks with is the cat's own: the page says so where it speaks of where replies come from.
  const words = html.replace(/<script[\s\S]*?<\/script>|<!--[\s\S]*?-->/g, ' ').replace(/<[^>]+>/g, ' ');
  assert.doesNotMatch(words, /Claude Code (?:或|\/) Codex/, 'never only Claude Code or Codex');
  const lead = /<p class="t-lead">([\s\S]*?)<\/p>/.exec(html)![1], under = /<section[^>]*id="a-under"[\s\S]*?<\/section>/.exec(html)![0];
  for (const [where, said] of [['the opening', lead], ['打开就能聊', start], ['底下是什么', under.replace(/<ol[\s\S]*<\/ol>/, '')], ['its last box', /<ol[\s\S]*<\/ol>/.exec(under)![0]]] as const) {
    assert.match(said, /其它模型/, where);
  }
  assert.match(start, /宪宪用 Claude Code，砚砚用 Codex，墨墨用 Kimi，小狸花和金哥用 OpenCode，别的猫用其它模型/);
  // A cat whose Agent is not usable here cannot come home as it is: the layout says so (set apart, smaller, a dashed
  // cushion), its Agent mark names why, its card's 自定义 is the way on, and 自定义 is one of the options beside the
  // cats (docs/xbot-frontend.md items 44, 45) — said once, in 打开就能聊, without the words the owner found machine-made.
  const prose = words.replace(/\salt="[^"]*"/g, '');
  assert.equal((html.replace(/\salt="[^"]*"/g, '').match(/现在领不了/g) || []).length, 1);
  assert.match(start.replace(/\salt="[^"]*"/g, ''), /现在领不了：它排在后面，小一号，脚下一圈虚线[^<]*「暂不支持」「未安装」或「未登录」[^<]*「自定义」按钮[^<]*「自定义」也是其中一个选项/);
  assert.doesNotMatch(html, /现在就能领|按原样领不了|接不上|只借它的长相/, 'not in the prose, nor in a picture\'s description');
  assert.doesNotMatch(read('README.md'), /现在就能领|按原样领不了|接不上|只借它的长相/);
  assert.doesNotMatch(start.replace(/\salt="[^"]*"/g, ''), /点「自定义」/, '自定义 is not a switch to press');
  assert.ok(prose.length > 0);
  // 关于示例: the showcase's computer has the four tools the app can connect (item 75: OpenCode too); the other three are
  // placed for the list, not seen running.
  const honest = /<p class="t-honest">([\s\S]*?)<\/p>/.exec(html)![1];
  assert.match(honest, /四种 Agent（Claude Code、Codex、Kimi、OpenCode）/);
  assert.match(honest, /另外三只猫是照引擎里已有的猫摆进列表的，只为列表完整，不表示它们的 Agent 在这里跑过/);
});

// ---------------------------------------------------------------- rules
test('the staged chats run only when the scripted preview says so: {preview: true, scene: "showcase", staged: true}; only its plays are played', () => {
  const T = tourRules();
  assert.equal(T.staged({ preview: true, scene: 'showcase', staged: true, plays: [] }), true);
  for (const other of [null, undefined, 'x', {}, { preview: true, scene: 'plain', staged: false }, { preview: true, scene: 'showcase', staged: false }, { preview: 'true', scene: 'showcase', staged: true }, { scene: 'showcase', staged: true }, { bots: cats }]) {
    assert.equal(T.staged(other), false, JSON.stringify(other));
  }
  assert.deepEqual([...T.plays({ preview: true, scene: 'showcase', staged: true, plays: ['宪宪', 7, '读书会'] })], ['宪宪', '读书会']);
  assert.deepEqual([...T.plays({ preview: true, scene: 'plain', staged: false, plays: ['宪宪'] })], [], 'nothing is played where play would not be served');
});

const day = (ago: number) => new Date(Date.now() - ago).toISOString();
const entry = (name: string, activity: Any = {}, more: Any = {}) => ({ bot: name, state: 'idle', ...more, activity: { readStatus: 'ready', counts: { approval: 0, failure: 0, running: 0, queued: 0 }, unread: 0, unreadHasMore: false, active: [], last: { messageId: 'm-' + name, time: day(3_600_000), from: 'cat', catName: name, text: name + '最后说的话', files: 0 }, ...activity } });
const unavailable = (name: string, more: Any = {}) => ({ bot: name, state: 'idle', ...more, activity: { readStatus: 'unavailable', counts: { approval: 0, failure: 0, running: 0, queued: 0 }, unread: null, unreadHasMore: false, active: [], last: null } });

test('a row says what was read whole; an activity not read whole (unavailable, partial) says nothing, so the row keeps what it showed', () => {
  const T = tourRules(), R = listRules(), now = Date.now();
  const waiting = T.rowView(entry('鲸鲸', { counts: { approval: 1, running: 0 }, unread: 2 }, { state: 'awaiting' }), false, R, now);
  assert.deepEqual(plain(waiting), { time: R.ago(Date.parse(waiting.iso), now), iso: waiting.iso, stamp: R.stamp(Date.parse(waiting.iso)), line: 'waiting', said: '鲸鲸最后说的话', badge: '2', dot: true });
  assert.ok(waiting.time && waiting.stamp);
  assert.equal(T.rowView(entry('宪宪', { counts: { running: 1 } }), false, R, now).line, 'busy');
  assert.equal(T.rowView(entry('宪宪', { active: [{ catId: 'x' }] }), false, R, now).line, 'busy');
  assert.equal(T.rowView(entry('产品评审', { last: { messageId: 'g', time: day(60_000), from: 'cat', catName: '烁烁', text: '怕大家嫌它太素', files: 0 } }), true, R, now).said, '烁烁：怕大家嫌它太素');
  assert.equal(T.rowView(unavailable('鲸鲸'), false, R, now), null, 'unavailable: unread null and zero counts are placeholders, not "nothing waiting"');
  assert.equal(T.rowView(entry('鲸鲸', { readStatus: 'partial', unread: null }), false, R, now), null);
  assert.equal(T.rowView({ bot: 'x' }, false, R, now), null);
  assert.equal(T.rowView(null, false, R, now), null);
});

// A clock the tests move by hand.
function clock() {
  let now = 0, seq = 0;
  const timers = new Map<number, { at: number; fn: () => void; every?: number }>();
  return {
    setTimeout: (fn: () => void, ms = 0) => { const id = ++seq; timers.set(id, { at: now + ms, fn }); return id; },
    setInterval: (fn: () => void, ms = 0) => { const id = ++seq; timers.set(id, { at: now + ms, fn, every: ms }); return id; },
    clearTimeout: (id: number) => { timers.delete(id); },
    clearInterval: (id: number) => { timers.delete(id); },
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        const [id, t] = due;
        now = t.at;
        if (t.every) t.at += t.every; else timers.delete(id);
        t.fn();
        await settle();
      }
      now = end;
      await settle();
    },
  };
}

test('one read at a time: calls while a read runs ask for one more after it, a read is given up after its time, and a late answer is dropped', async () => {
  const T = tourRules(), c = clock();
  const runs: Array<{ signal: AbortSignal; current: () => boolean; done: (v?: unknown) => void }> = [];
  let visible = true;
  const s = T.serial(({ signal, current }: Any) => new Promise((done) => runs.push({ signal, current, done })), { ms: 6000, visible: () => visible, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout, AbortController });
  s.refresh(); s.refresh(); s.refresh();
  await settle();
  assert.equal(runs.length, 1, 'never two in flight');
  runs[0]!.done();
  await settle();
  assert.equal(runs.length, 2, 'the calls made meanwhile become exactly one more read');
  runs[1]!.done();
  await settle();
  assert.equal(runs.length, 2, 'and no more');
  // Given up: the signal aborts, current() turns false, the next call starts at once.
  s.refresh();
  await settle();
  assert.equal(runs[2]!.current(), true);
  await c.advance(6000);
  assert.equal(runs[2]!.signal.aborted, true);
  assert.equal(runs[2]!.current(), false, 'an answer arriving now is dropped');
  s.refresh();
  await settle();
  assert.equal(runs.length, 4, 'a stalled read does not hold the next one back');
  // reset() (the chats stopped): the running read's answer is dropped too.
  s.reset();
  assert.equal(runs[3]!.current(), false);
  runs[3]!.done();
  await settle();
  // Nothing at all while the page is hidden.
  visible = false;
  s.refresh();
  await settle();
  assert.equal(runs.length, 4);
});

// ---------------------------------------------------------------- the page, running
// index.html's body as a tree of tests/fake-dom.ts elements (the page is hand-written and well formed).
function build(doc: Doc, source: string) {
  const body = /<body[^>]*>([\s\S]*)<\/body>/.exec(source)![1]!;
  const VOID = new Set(['img', 'source', 'br', 'meta', 'link', 'input', 'hr']);
  const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const stack: El[] = [doc.body];
  const re = /<!--[\s\S]*?-->|<script[\s\S]*?<\/script>|<\/([a-zA-Z0-9]+)\s*>|<([a-zA-Z0-9]+)((?:\s+[^\s=>]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    if (m[1]) { stack.pop(); continue; }
    if (m[2]) {
      const tag = m[2].toLowerCase(), el = doc.createElement(tag);
      for (const a of (m[3] ?? '').matchAll(/([^\s=]+)(?:="([^"]*)")?/g)) {
        if (a[1] === 'hidden') el.hidden = true; else el.setAttribute(a[1]!, decode(a[2] ?? ''));
      }
      stack.at(-1)!.append(el);
      if (!VOID.has(tag)) stack.push(el);
      continue;
    }
    if (m[4]) stack.at(-1)!.append(decode(m[4]));
  }
}

const cast = Object.fromEntries(catTemplates.map(template => [template[5], template[0]]));
const identity = (more: Any = {}) => ({ preview: true, scene: 'showcase', staged: true, zone: 'Asia/Shanghai', plays: [...cats, ...groups], cats, ...more });
const botsAnswer = { bots: cats.map(name => ({ name, avatar_seed: 'cat:' + cast[name], templateId: cast[name], accent: { primary: '#5B8C5A', secondary: '#D4E6D3' } })) };
const groupsAnswer = { groups: [{ id: 'g-review', name: '产品评审', members: ['宪宪', '砚砚', '烁烁'] }, { id: 'g-books', name: '读书会', members: ['鲸鲸', '小狸花', '墨墨', '金哥'] }] };
const status = (over: Record<string, Any> = {}) => ({
  bots: cats.map(name => over[name] ?? entry(name)),
  groups: [{ id: 'g-review', thread_id: 'g-review', ...entry('产品评审') }, { id: 'g-books', thread_id: 'g-books', ...entry('读书会') }].map(g => over[g.id] ? { id: g.id, ...over[g.id] } : g),
});

function page(opts: { abortable?: boolean } = {}) {
  const doc = new Doc();
  const patch = (el: Any) => { el.style.setProperty = (k: string, v: string) => { el.style[k] = v; }; el.style.removeProperty = (k: string) => { delete el.style[k]; }; return el; };
  const make = doc.createElement.bind(doc), makeNS = doc.createElementNS.bind(doc);
  doc.createElement = ((tag: string) => patch(make(tag))) as Any;
  doc.createElementNS = ((ns: string, tag: string) => patch(makeNS(ns, tag))) as Any;
  (doc as Any).visibilityState = 'visible';
  (doc as Any).head = { append: (s: Any) => { Promise.resolve().then(() => s.onload && s.onload()); } };
  build(doc, html);
  const c = clock();
  const requests: Array<{ path: string; init: Any; done: boolean; answer: (body: unknown, status?: number) => void }> = [];
  const fetch = (path: string, init: Any = {}) => new Promise((resolveIt, reject) => {
    const req = {
      path, init, done: false,
      answer(body: unknown, code = 200) { if (req.done) return; req.done = true; resolveIt({ ok: code < 300, status: code, json: async () => body }); },
    };
    if (opts.abortable !== false) init.signal?.addEventListener('abort', () => { if (!req.done) { req.done = true; reject(new Error('aborted')); } });
    requests.push(req);
  });
  const listeners = new Map<string, Array<(ev: Any) => void>>();
  const store = new Map<string, string>();
  const assigned: string[] = [];
  const window: Any = {
    addEventListener: (type: string, fn: (ev: Any) => void) => { listeners.set(type, [...(listeners.get(type) ?? []), fn]); },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
  };
  const context = vm.createContext({
    window, document: doc, console, fetch, AbortController,
    setTimeout: c.setTimeout, clearTimeout: c.clearTimeout, setInterval: c.setInterval, clearInterval: c.clearInterval,
    matchMedia: window.matchMedia,
    location: { protocol: 'http:', assign: (url: string) => { assigned.push(url); } },
    sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, String(v)); } },
  });
  for (const file of ['client/public/cat-avatars.js', 'client/public/chat-list-rules.js', 'showcase/tour-rules.js', 'showcase/tour.js']) vm.runInContext(read(file), context);
  const pending = (path: string) => requests.filter(r => r.path === path && !r.done);
  // The newest request for that path (an older one may still hang, given up).
  const answer = async (path: string, body: unknown, code = 200) => {
    await settle();
    const req = pending(path).at(-1);
    assert.ok(req, 'a request for ' + path + ' is waiting (made: ' + requests.map(r => r.path).join(', ') + ')');
    req.answer(body, code);
    await settle();
  };
  const row = (name: string) => doc.body.querySelector(`[data-row="${name}"]`)!;
  const line = (name: string) => text(row(name).querySelector('.t-row-line'));
  const count = (name: string) => text(row(name).querySelector('.t-row-count'));
  const time = (name: string) => text(row(name).querySelector('.t-row-time'));
  const dot = (name: string) => !!row(name).querySelector('.t-row-dot');
  const playButton = (name: string) => doc.body.querySelector(`button[data-play="${name}"]`)!;
  const chip = () => text(doc.body.querySelector('#live .t-live-text'));
  const off = () => doc.body.querySelector('#off')!.classList.contains('on');
  const actions = () => doc.body.querySelectorAll('.t-actions').map((n: El) => !n.hidden);
  const fire = (type: string, ev: Any = {}) => { for (const fn of listeners.get(type) ?? []) fn(ev); };
  // Boot with the staged showcase behind the page and everything read.
  const stage = async (id: Any = identity(), first: Any = status()) => {
    await answer('/__preview', id);
    await answer('/xbot-api/bots', botsAnswer);
    await answer('/xbot-api/groups', groupsAnswer);
    await answer('/xbot-api/bots/status', first);
  };
  return { doc, c, requests, pending, answer, row, line, count, time, dot, playButton, chip, off, actions, fire, stage, store, assigned };
}

test('the page says the staged chats run only when GET /__preview says so; anything else is "not running", with no buttons and no further reads', async () => {
  for (const [what, reply] of [['no such route (another server)', [{ error: 'not found' }, 404]], ['the plain preview', [{ preview: true, scene: 'plain', staged: false, plays: [], cats: ['团子', '栗子'] }, 200]], ['the showcase not staged yet', [{ preview: true, scene: 'showcase', staged: false, plays: [] }, 200]]] as const) {
    const p = page();
    await p.answer('/__preview', reply[0], reply[1]);
    assert.equal(p.chip(), '示例对话没在运行', what);
    assert.equal(p.off(), true, what + ': says how to start them');
    assert.ok(p.actions().every((shown: boolean) => !shown), what + ': no buttons');
    assert.ok(p.doc.body.querySelectorAll('button[data-play]').every((b: El) => b.hidden), what + ': nothing to play');
    assert.deepEqual(p.requests.map(r => r.path), ['/__preview'], what + ': the chats themselves are never read');
    assert.equal(p.line('鲸鲸'), '每天 9 点的提醒，到点在对话里叫你', 'each row keeps its own line');
    // Not every 8 seconds: only coming back to the page looks again.
    await p.c.advance(16_000);
    assert.equal(p.requests.length, 1, what);
    p.doc.listeners.get('visibilitychange')!.forEach(fn => fn({}));
    await settle();
    assert.equal(p.pending('/__preview').length, 1, what + ': coming back asks again');
  }
  // Staged, but one chat cannot be played: its button is not offered, the others are.
  const p = page();
  await p.stage(identity({ plays: cats.filter(n => n !== '斑斑') }));
  assert.equal(p.chip(), '示例对话在运行');
  assert.equal(p.off(), false);
  assert.ok(p.actions().every((shown: boolean) => shown));
  assert.equal(p.playButton('斑斑').hidden, true);
  assert.equal(p.playButton('宪宪').hidden, false);
  assert.equal(p.line('宪宪'), '宪宪最后说的话', 'the rows say what the chats say now');
});

test('a row whose activity was not read whole keeps what it showed: 等你确认, the unread count and the time are never cleared by a failed read', async () => {
  const p = page();
  await p.stage(identity(), status({
    鲸鲸: entry('鲸鲸', { counts: { approval: 1, running: 0 }, unread: 2 }, { state: 'awaiting' }),
    小狸花: unavailable('小狸花'),
  }));
  assert.equal(p.line('鲸鲸'), '等你确认');
  assert.equal(p.count('鲸鲸'), '2');
  assert.equal(p.dot('鲸鲸'), true);
  const shown = p.time('鲸鲸');
  assert.ok(shown);
  // First read unavailable: the row's own line, and no claim about unread or waiting.
  assert.equal(p.line('小狸花'), '想记住你的习惯，先问你一句');
  assert.equal(p.count('小狸花'), '');
  assert.equal(p.dot('小狸花'), false);
  assert.equal(p.time('小狸花'), '');
  // The next read: 鲸鲸's activity unavailable (unread null, zero counts, no last line), 宪宪's partial.
  await p.c.advance(8000);
  await p.answer('/xbot-api/bots/status', status({ 鲸鲸: unavailable('鲸鲸', { state: 'idle' }), 宪宪: entry('宪宪', { readStatus: 'partial', unread: null, last: null }) }));
  assert.equal(p.line('鲸鲸'), '等你确认', 'still waiting, as far as anyone knows');
  assert.equal(p.count('鲸鲸'), '2');
  assert.equal(p.dot('鲸鲸'), true);
  assert.equal(p.time('鲸鲸'), shown);
  assert.equal(p.line('宪宪'), '宪宪最后说的话');
  // A whole read later says it was answered: now it changes.
  await p.c.advance(8000);
  await p.answer('/xbot-api/bots/status', status());
  assert.equal(p.line('鲸鲸'), '鲸鲸最后说的话');
  assert.equal(p.count('鲸鲸'), '');
  assert.equal(p.dot('鲸鲸'), false);
  // The whole status read failing changes nothing while the preview still says the chats are staged.
  await p.c.advance(8000);
  await p.answer('/xbot-api/bots/status', { error: 'busy' }, 503);
  await p.answer('/__preview', identity());
  assert.equal(p.chip(), '示例对话在运行');
  assert.equal(p.line('宪宪'), '宪宪最后说的话');
});

test('reads never overlap or come out of order: a tick or coming back while one runs adds one read after it, a slow one is given up, its late answer dropped, nothing while hidden', async () => {
  const p = page({ abortable: false }); // a server that keeps answering after the page gave up
  await p.stage();
  await p.c.advance(8000);
  assert.equal(p.pending('/xbot-api/bots/status').length, 1);
  // Coming back to the tab and another tick while it runs: still one in flight.
  p.doc.listeners.get('visibilitychange')!.forEach(fn => fn({}));
  await p.c.advance(5000);
  assert.equal(p.pending('/xbot-api/bots/status').length, 1, 'no pile of reads');
  await p.answer('/xbot-api/bots/status', status({ 宪宪: entry('宪宪', { counts: { running: 1 } }) }));
  assert.equal(p.line('宪宪'), '正在输入…');
  // Exactly one read after it, and its (newer) answer is the one shown.
  assert.equal(p.pending('/xbot-api/bots/status').length, 1);
  await p.answer('/xbot-api/bots/status', status({ 宪宪: entry('宪宪', { last: { messageId: 'n', time: day(1000), from: 'cat', text: '写完了', files: 0 } }) }));
  assert.equal(p.line('宪宪'), '写完了');
  assert.equal(p.pending('/xbot-api/bots/status').length, 0);
  // A read that hangs is given up after 6 s; the next tick reads again and shows its answer …
  await p.c.advance(3000);
  const slow = p.pending('/xbot-api/bots/status')[0]!;
  assert.ok(slow);
  await p.c.advance(6000);
  assert.equal(slow.init.signal.aborted, true, 'given up');
  await p.c.advance(3000); // the next tick (its own 6 s have not run out)
  await p.answer('/xbot-api/bots/status', status({ 宪宪: entry('宪宪', { last: { messageId: 'z', time: day(500), from: 'cat', text: '更新的一句', files: 0 } }) }));
  assert.equal(p.line('宪宪'), '更新的一句');
  // … and the old answer, arriving now, does not paint over it.
  slow.answer(status({ 宪宪: entry('宪宪', { counts: { running: 1 } }) }));
  await settle();
  assert.equal(p.line('宪宪'), '更新的一句', 'a late answer is dropped');
  // Hidden: no reads at all.
  (p.doc as Any).visibilityState = 'hidden';
  const before = p.requests.length;
  await p.c.advance(30_000);
  assert.equal(p.requests.length, before);
});

test('看它现场演示 is a button: one press starts exactly one demo and opens the chat here; a middle click or a second press does nothing more; a refusal is said in place', async () => {
  const p = page();
  await p.stage();
  const b = p.playButton('宪宪');
  assert.equal(b.tagName, 'BUTTON');
  b.dispatch('click', { button: 0, metaKey: true });
  b.dispatch('click', { button: 0 });
  b.dispatch('auxclick', { button: 1 });
  await settle();
  const posts = p.requests.filter(r => r.path === '/__preview' && r.init.method === 'POST');
  assert.equal(posts.length, 1, 'exactly one demo');
  assert.deepEqual(JSON.parse(posts[0]!.init.body), { play: '宪宪' });
  assert.equal(b.getAttribute('aria-busy'), 'true');
  assert.equal(text(b), '正在开始…');
  assert.deepEqual(p.assigned, [], 'the chat opens only once the showcase took the line');
  posts[0]!.answer({ ok: true });
  await settle();
  assert.deepEqual(p.assigned, ['/#chat=' + encodeURIComponent('宪宪')], 'opened in this tab; Back returns here');
  assert.deepEqual(JSON.parse(p.store.get('clowder-tour:seen')!), ['宪宪'], 'its row gets its stamp on the way back');
  // A middle click alone starts nothing.
  p.playButton('砚砚').dispatch('auxclick', { button: 1 });
  await settle();
  assert.equal(p.requests.filter(r => r.path === '/__preview' && r.init.method === 'POST').length, 1);
  // Refused: said in place, the visitor stays, the button is ready again.
  const m = p.playButton('斑斑');
  m.dispatch('click', { button: 0 });
  await settle();
  p.requests.filter(r => r.path === '/__preview' && r.init.method === 'POST' && !r.done)[0]!.answer({ error: 'play: not sent' }, 502);
  await settle();
  assert.equal(text(m.closest('.t-copy')!.querySelector('.t-note')), '没能开始演示：示例没有收下这句话（502）。可以先打开这个对话看看。');
  assert.equal(p.assigned.length, 1);
  assert.equal(m.getAttribute('aria-busy'), null);
  assert.equal(text(m), '看它现场演示');
  // The plain link beside it opens the chat (a new tab is the browser's own), and stamps it.
  const link = p.doc.body.querySelector('a[data-chat="砚砚"]')!;
  assert.equal(link.href, '/#chat=' + encodeURIComponent('砚砚'));
  link.dispatch('click', { button: 0 });
  assert.ok(JSON.parse(p.store.get('clowder-tour:seen')!).includes('砚砚'));
});

// ---------------------------------------------------------------- the pictures' script
test('the script that retakes the pictures refuses anything but the staged showcase, before it loads or opens anything', async () => {
  const empty = mkdtempSync(join(tmpdir(), 'no-playwright-'));
  try {
    const cases: Array<[string, (path: string) => [number, string]]> = [
      ['a real instance with the same cat names', (path) => path === '/xbot-api/bots' ? [200, JSON.stringify({ bots: cats.map(name => ({ name })) })] : [404, '{"error":"not found"}']],
      ['the plain preview', (path) => path === '/__preview' ? [200, JSON.stringify({ preview: true, scene: 'plain', staged: false, plays: [], cats: ['团子'] })] : [404, '{}']],
      ['the showcase before its chats are staged', (path) => path === '/__preview' ? [200, JSON.stringify({ preview: true, scene: 'showcase', staged: false, plays: [] })] : [404, '{}']],
      ['a page that is not JSON', () => [200, '<!doctype html><title>x</title>']],
    ];
    for (const [what, answer] of cases) {
      const seen: string[] = [];
      const server = createServer((req, res) => { seen.push(req.method + ' ' + req.url); const [code, body] = answer(req.url!.split('?')[0]!); res.writeHead(code, { 'Content-Type': body.startsWith('<') ? 'text/html' : 'application/json' }); res.end(body); });
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
      const { port } = server.address() as { port: number };
      const child = spawn(process.execPath, ['scripts/showcase-shots.mjs'], { cwd: root, env: { ...process.env, BASE: `http://127.0.0.1:${port}/`, PLAYWRIGHT_MODULES: empty }, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
      const code = await new Promise<number | null>((done) => child.once('exit', done));
      await new Promise<void>((done) => server.close(() => done()));
      assert.equal(code, 1, what);
      assert.match(out, /is not the showcase with its chats staged \(its GET \/__preview did not say so\), so nothing was opened or taken/, what);
      assert.doesNotMatch(out, /Playwright/, what + ': refused before Playwright is even looked for');
      assert.deepEqual(seen, ['GET /__preview'], what + ': it only asked what BASE is');
    }
  } finally { rmSync(empty, { recursive: true, force: true }); }
  const shots = read('scripts/showcase-shots.mjs');
  assert.match(shots, /timezoneId: zone/, 'the browser runs in the showcase\'s own time zone');
  assert.match(shots, /TZ=Asia\/Shanghai npm run showcase/, 'the committed set comes from a showcase in Asia/Shanghai');
});

// ---------------------------------------------------------------- origin, pictures, words
test('the guide makes no request to another origin: no absolute URL anywhere, every read and asset on the same origin', () => {
  for (const [file, source] of [['index.html', html], ['tour.js', js], ['tour-rules.js', rulesJs], ['tour.css', css]] as const) {
    assert.doesNotMatch(source, /\b(?:https?|wss?):\/\//i, file + ' names no other site');
    assert.doesNotMatch(source, /(?:src|href|srcset)\s*=\s*["']\/\//i, file + ' has no protocol-relative URL');
    assert.doesNotMatch(source, /url\(\s*["']?(?:\/\/|https?:)/i, file + ' loads nothing from elsewhere in CSS');
    assert.doesNotMatch(source, /@import/i, file);
  }
  for (const url of [...attrs('src'), ...attrs('href'), ...attrs('srcset')]) assert.match(url, /^(?:\/(?!\/)|#|[\w.-]+(?:\/[\w.-]+)*$)/, url + ' is same-origin');
  for (const [, url] of js.matchAll(/(?:fetch|get)\("([^"]+)"/g)) assert.match(url!, /^\/(?!\/)/, url + ' is a path on this origin');
  // The product's stylesheets and modules are loaded from where the app serves them, not copied.
  for (const asset of ['tokens.css', 'app.css', 'cafe-theme.css', 'chat-presence.css']) assert.ok(html.includes(`href="/${asset}"`), asset);
  assert.match(js, /load\(ROOT \+ "cat-avatars\.js"\), load\(ROOT \+ "chat-list-rules\.js"\)/);
  assert.ok(html.indexOf('<script src="tour-rules.js"></script>') < html.indexOf('<script src="tour.js"></script>'));
  assert.deepEqual(readdirSync(new URL('../showcase/', import.meta.url)).filter(f => !['index.html', 'tour.css', 'tour.js', 'tour-rules.js', 'shots'].includes(f)), [], 'nothing else in showcase/');
});

test('every picture is a real screenshot in both themes, loaded with the page, with words that say what it shows, and the set stays small', () => {
  const lights = [...html.matchAll(/<img src="shots\/([\w-]+)-light\.png"[^>]*\salt="([^"]*)"/g)];
  const darks = [...html.matchAll(/<source srcset="shots\/([\w-]+)-dark\.png" media="\(prefers-color-scheme: dark\)">/g)].map(m => m[1]);
  assert.ok(lights.length >= 12);
  assert.deepEqual(lights.map(m => m[1]), darks, 'each picture has its dark twin, switched by the system theme');
  assert.doesNotMatch(html, /loading="lazy"/, 'loaded with the page, so a printed page has every picture');
  for (const [, name, alt] of lights) {
    assert.ok(alt!.length >= 12, name + ' has words for what it shows');
    for (const theme of ['light', 'dark']) assert.ok(existsSync(new URL(`../showcase/shots/${name}-${theme}.png`, import.meta.url)), `${name}-${theme}.png`);
  }
  assert.equal((html.match(/<img /g) || []).length, lights.length + 1, 'the brand mark is the only other image');
  const dir = new URL('../showcase/shots/', import.meta.url);
  const files = readdirSync(dir);
  assert.deepEqual(files.filter(f => !lights.some(([, name]) => f === `${name}-light.png` || f === `${name}-dark.png`)), [], 'no picture the page does not show');
  const total = files.reduce((n, f) => n + statSync(new URL(f, dir)).size, 0);
  assert.ok(total < 4.2 * 1024 * 1024, `${(total / 1048576).toFixed(2)} MB of pictures`);
  const shots = read('scripts/showcase-shots.mjs');
  assert.match(shots, /process\.env\.PLAYWRIGHT_MODULES/);
  assert.match(shots, /Playwright was not found in \$\{modules\}; set PLAYWRIGHT_MODULES/);
  assert.match(shots, /deviceScaleFactor: 2/);
  const pkg = JSON.parse(read('package.json'));
  assert.ok(!JSON.stringify({ ...pkg.dependencies, ...pkg.devDependencies }).includes('playwright'), 'Playwright is not a dependency');
});

test('printed or saved as PDF, every section shows, the words in the light theme, without what needs the running showcase, pictures kept whole', () => {
  const print = /@media print \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
  assert.match(print, /\.t-js \.t-reveal \{ opacity: 1 !important; transform: none !important;/);
  assert.match(print, /\.t-back, \.t-skip, \.t-live, \.t-actions, \.t-note/);
  assert.match(print, /\.t-fig, \.t-fig picture, \.t-tile,[^{]*\{ break-inside: avoid; \}/);
  assert.match(print, /\.t-float img, img\.t-float \{ box-shadow: none; \}/);
  assert.match(html, /!printing && !\(print && print\.matches\) \? "dark" : "light"/, 'the theme script prints in the light theme');
  assert.match(js, /addEventListener\("beforeprint"/, 'and every section and picture is ready before printing');
});

test('the guide speaks the app\'s own words, says once that the chats are staged, claims no more than is true, and is not part of the product', () => {
  const words = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->/g, ' ').replace(/<[^>]*\salt="([^"]*)"[^>]*>/g, ' $1 ').replace(/<[^>]+>/g, ' ');
  const literals = [js, rulesJs].map(src => [...src.replace(/^\s*\/\/.*$/gm, '').matchAll(/"([^"\\]*(?:\\.[^"\\]*)*)"/g)].map(m => m[1]).filter(s => /\p{Script=Han}/u.test(s!)).join(' ')).join(' ');
  for (const [where, said] of [['page', words], ['scripts', literals]] as const) {
    const plainWords = said!.replace(/clowder-bot/g, '');
    // Agent is the app's own word for Claude Code, Codex… since 2026-11-12; the engine's words are not.
    assert.doesNotMatch(plainWords, /\bBot\b|session|thread|会话|原生|群组/i, where + ' says 猫猫、对话、群聊');
  }
  assert.equal((words.match(/事先写好/g) || []).length, 1, 'staged, said once');
  assert.match(words, /npm run showcase/);
  // Memory: only a remembered preference with a recorded source leads back to its sentence.
  assert.doesNotMatch(words, /每一条都能回到/);
  assert.match(words, /记住的偏好记下了出处时，还能回到当初说的那句话/);
  // Not linked from the product, not in its build.
  for (const file of readdirSync(new URL('../client/public/', import.meta.url)).filter(f => /\.(js|css|html)$/.test(f))) {
    assert.doesNotMatch(read('client/public/' + file), /\/tour\/|showcase\//, file + ' does not link the guide');
  }
  assert.doesNotMatch(read('client/index.html'), /\/tour\/|showcase\//);
  // Landmarks, one h1, headings for each part, a way past the header.
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1);
  for (const tag of ['<header', '<main id="main"', '<footer', '<nav class="t-roster"']) assert.ok(html.includes(tag), tag);
  assert.match(html, /<a class="t-skip" href="#main">/);
  for (const id of attrs('aria-labelledby')) assert.ok(html.includes(`id="${id}"`), id);
  // Motion only on the product's own tokens and keyframes, and none when reduced motion is asked for.
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ html \{ scroll-behavior: auto; \} \}/);
  assert.match(js, /reduce\(\) \? "auto" : "smooth"/);
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ''), /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, 'no colour of its own: tokens only (a cat\'s accent comes from the server)');
});

test('回复是活的 says once that every cat talks as in a chat by default, with nothing to set, and how to see a follow-up join the reply being written', () => {
  const section = /<section[^>]*id="a-live"[\s\S]*?<\/section>/.exec(html)![0];
  // Said as what it is (item 39): every cat here, by default, nothing to set; a default manner (usually a few sentences), and what is asked for is still given.
  assert.match(section, /<p>这里的每只猫都像聊天一样说话：先说结论，通常几句话说完；要清单、表格、代码或长文时照给。这是默认的，不用设置。<\/p>/);
  assert.equal((html.match(/像聊天一样说话/g) || []).length, 1, 'said once, where it fits');
  // No switch for it anywhere on the page any more, nor the old promise that cats are told one by one.
  assert.doesNotMatch(html, /说话简短|简短|可以开关|单独开关|从新对话开始生效|会被叮嘱/);
  // Taken in only when the cat can take it in; otherwise it answers afterwards, in a reply of its own.
  assert.match(section, /它接得住，就在同一条回复里一起回答，排在你这句下面；接不住，写完这条再另起一条回答。/);
  assert.doesNotMatch(section, /同一条回复把你后来说的也一起回答/);
  assert.match(section, /<p class="t-try"><span class="t-try-k">怎么试<\/span>[^<]*；或者趁它还在写再说一句，看它在同一条回复里接着回答<\/p>/);
  // The picture of 资料 is the page as it is now: 置顶, 新对话 and 历史对话, nothing for how a cat talks; its words say so.
  // Item 46: its description first (no 职责 heading on screen), retaken at the new height. Item 66: beside the chat,
  // × at its top right, the pointer on its face showing the pencil, and 可以用这台电脑 (on for 宪宪) under 置顶.
  assert.match(html, /<img src="shots\/profile-light\.png" width="384" height="491" decoding="async" alt="宪宪的资料页：右上角是 ×，鼠标停在它的头像上，头像角上出现一支笔；最上面是它负责什么，下面是开着的「置顶」和「可以用这台电脑」、新对话和历史对话，收起的「高级」，最下面是「删除猫猫」。">/);
});

test('item 46: the guide\'s pictures and their words show the screens without the captions this sweep removed — no 「全体 · @ 群里每一只」, no sentence under 桌面通知, no 「最多选 3 项」 beside two picks, the groups after a gap in the list', () => {
  const html = read('showcase/index.html');
  const alts = [...html.matchAll(/\salt="([^"]*)"/g)].map(m => m[1]).join('\n');
  assert.doesNotMatch(alts, /群里每一只|一句说明|注明最多选|职责，/);
  assert.match(html, /alt="在群里输入 @ 弹出的列表：宪宪、砚砚、烁烁，最后是「全体」。"/);
  // 通用 holds the palettes since item 48 (retaken in item 66) and your face since item 70 (retaken in item 75); still
  // nothing written under 桌面通知.
  assert.match(html, /alt="设置的「通用」页：最上面是你的头像和「上传头像」，下面是主题「跟随系统」和十一套配色，再下面是「桌面通知」的开关。"/);
  assert.match(html, /隔开一段是群聊，「产品评审」有 3 条未读。/);
});

test('each picture is drawn at the size it was taken: the width and height in the page are half the file\'s pixels (taken at 2×), in both themes', () => {
  const size = (file: string) => { const png = readFileSync(new URL(`../showcase/shots/${file}`, import.meta.url)); return [png.readUInt32BE(16), png.readUInt32BE(20)]; };
  const imgs = [...html.matchAll(/<img src="shots\/([\w-]+)-light\.png" width="(\d+)" height="(\d+)"/g)];
  assert.equal(imgs.length, (html.match(/<img src="shots\//g) || []).length, 'every picture says its size');
  for (const [, name, width, height] of imgs) {
    for (const theme of ['light', 'dark']) assert.deepEqual(size(`${name}-${theme}.png`), [2 * Number(width), 2 * Number(height)], `${name}-${theme}.png`);
  }
});

test('the way in to 新建 that the page describes and the capture script clicks is the sidebar\'s own (item 43): the round ＋ opens one dialog, no menu', () => {
  const shots = read('scripts/showcase-shots.mjs');
  assert.match(shots, /await page\.locator\('#side-new'\)\.click\(\);\n\s+await page\.waitForSelector\('\.qc-card \.qc-face'\);/);
  assert.doesNotMatch(shots, /new-menu|\.pin\.add/);
  assert.match(shots, /await page\.locator\('#account'\)\.click\(\);\n\s+await page\.locator\('#account-settings'\)\.click\(\);/, '设置 is in 我\'s menu, opened from the owner\'s face');
  const start = /<section[^>]*id="a-start"[\s\S]*?<\/section>/.exec(html)![0];
  assert.match(start, /<p class="t-try"><span class="t-try-k">怎么试<\/span>点左栏上方的「＋」（新建），在弹窗里切换「猫猫」或「群聊」<\/p>/);
  assert.match(start, /alt="「新建」弹窗的「猫猫」一边（右上角可以切到「群聊」）：/);
  assert.doesNotMatch(html, /左上角「新建」|新建猫猫，或新建群聊|「新建猫猫」弹层/);
});

// ---------------------------------------------------------------- item 66: what came after the first guide
// Item 66 (T-30): the guide catches up with 回复与表情回应 (item 49), 可以用这台电脑 (items 52, 55–58), 应用 (items 54, 60),
// the detail panel beside the chat (items 50, 51), 改消息 under 定时 (item 61) and 事项 under 记忆 (item 62). What it puts
// in 「」 is the product's own word, read here from the product's files, so a renamed button shows up as a failure here.
const sectionOf = (id: string) => new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?<\\/section>`).exec(html)![0];
const proseOf = (part: string) => part.replace(/<[^>]*\salt="[^"]*"[^>]*>/g, ' ').replace(/<[^>]+>/g, ' ');
const altOf = (name: string) => new RegExp(`<img src="shots/${name}-light\\.png"[^>]*\\salt="([^"]*)"`).exec(html)?.[1] ?? '';

test('item 66: 回复与表情回应 is hosted in 读书会, where the scene stages the quote and the chips; it says the two limits as they are', () => {
  const part = sectionOf('a-react'), prose = proseOf(part);
  // The one group whose staged chat has a quoted reply and folded reactions; its row in the opening list leads here.
  assert.match(part, /data-host="读书会">/);
  assert.match(html, /<a class="t-row" href="#a-react" data-row="读书会"/);
  assert.match(scene, /room\.reply\(van, [^)]*\{ to: whalePick\.id \}\)/, 'the scene stages 墨墨 quoting 鲸鲸');
  assert.match(scene, /room\.say\([^)]*'👍', \{ replyTo: decided\.id \}\)/, 'and your 👍 on 鲸鲸\'s 定了');
  assert.match(scene, /room\.reply\(whale, [^)]*'🐾', \{ to: thanks\.id \}\)/, 'and 鲸鲸\'s 🐾 on your 辛苦鲸鲸啦');
  // The two buttons by their names in the app, where a hover shows them; the corner; the cat answering a quote of its words.
  const reactions = read('client/public/chat-reactions.js');
  for (const word of ['表情', '回复']) assert.ok(reactions.includes(`"${word}"`), word + ' is the button\'s own name');
  assert.match(prose, /鼠标停在一条消息上，旁边出现「表情」和「回复」；手机上长按消息，菜单里也有。挑一个表情，它就贴在那句话的角上；猫也会这样回你一个 🐾。/);
  assert.match(prose, /「回复」把那句话引在你的消息上面；在群里回复哪只猫的话，就由它来接。/);
  // Honest limits (item 49's two gates): not undone, not changed, and each one reaches the cat, which answers it.
  assert.match(prose, /表情发出去就收不回，也换不了；它跟一句话一样会送到猫那里，每回一个，猫都会再回你。/);
  assert.doesNotMatch(prose, /撤回表情|取消表情|换一个表情/);
  // The try line points at a cat's words the scene stages (墨墨's), and the 🐾 the showcase answers a lone emoji with.
  assert.match(part, /<p class="t-try"><span class="t-try-k">怎么试<\/span>鼠标停在墨墨那句话上，点「表情」挑一个；它会回你一个 🐾，贴在同一句话上<\/p>/);
  assert.match(read('scripts/preview-fixture.ts'), /: '🐾';/);
  assert.match(part, /<a class="t-btn t-btn-primary" data-chat="读书会">打开这个群<\/a>/);
  assert.doesNotMatch(part, /data-play=/, 'no demo: the 读书会 demo line is about the next meeting, not about reactions');
  const alt = altOf('react');
  for (const said of ['「表情」「回复」两个小按钮', '👍 ❤️ 🎉 👀 🐾', '你回过的 👍 圈着', '你的 👍 和鲸鲸的 🐾', '墨墨的回复上方引着鲸鲸的一句话，带着鲸鲸的小头像', '「辛苦鲸鲸啦，周六见。」，角上是鲸鲸回的 🐾']) assert.ok(alt.includes(said), said);
});

test('item 66: 可以用这台电脑 says the switch, the question asked each time, 在用电脑, how it stops, one cat at a time — and that the showcase does not really use this computer', () => {
  const part = sectionOf('a-computer'), prose = proseOf(part);
  const window: Any = {};
  vm.runInNewContext(read('client/public/profile-rules.js'), { window });
  const P = window.ClowderProfileRules;
  assert.match(part, /data-host="宪宪">/);
  assert.match(scene, /await call\('PUT', `\/bots\/\$\{enc\(ragdoll\.name\)\}\/computer`, \{ enabled: true \}\);/, 'the scene switches it on for 宪宪');
  // The switch by its title in 资料, what switching it on lets the cat do, and the question that comes first (every time).
  assert.equal(P.COMPUTER.TITLE, '可以用这台电脑');
  assert.match(prose, /在猫的资料里打开「可以用这台电脑」，它就能看到并操作这台电脑上的应用；看到的画面会发给它用的模型，所以每次打开都先问你。/);
  // The quiet line under the reply is the app's own words, and stopping: the stop button, or the switch (which ends the reply).
  assert.match(read('client/public/chat-live-rules.js'), /if \(area === "computer"\) return "在用电脑";/);
  assert.match(prose, /它在用电脑时，回复下面写着「在用电脑」。想让它停，按停止键；把开关关掉，它正在写的回复也会停下。/);
  // One cat at a time (item 55): said once, and that the question names whose goes off.
  assert.match(prose, /同一时间只有一只猫能用。给另一只猫打开时，会先说清谁的会关掉。/);
  assert.equal((html.match(/同一时间只有一只猫能用/g) || []).length, 2, 'once in the words, once in the picture of the question');
  // The try line: a sentence with 电脑 makes the showcase's 宪宪 go through the steps (its staged script steps aside), and
  // it says the steps are acted, not done on the visitor's computer.
  assert.match(scene, /live\.set\(room\.threadId, \(cat, said\) => \/电脑\/\.test\(said\) \? undefined/);
  assert.match(part, /<p class="t-try"><span class="t-try-k">怎么试<\/span>对宪宪说「用电脑帮我算一下 12 × 12」（示例里只是演一遍，不会真的动这台电脑）；再到砚砚的资料里点这个开关，看它问你什么<\/p>/);
  // The pictures: the step, and the question for 砚砚 while 宪宪 has it on, in the product's own sentences.
  assert.match(altOf('computer'), /「用电脑帮我算一下 12 × 12」，它的回复还在写，下面一行「在用电脑」；输入框右边的发送键变成了停止键。/);
  const ask = altOf('computer-ask'), consent = P.computerConsent('砚砚', ['宪宪']);
  assert.ok(ask.includes(consent.title), consent.title);
  assert.ok(ask.includes(consent.text.replace(/。$/, '')), consent.text);
  assert.ok(ask.includes(consent.handover), consent.handover);
  assert.match(ask, /按钮是「取消」和「打开」。$/);
  // A dialog's corners are its own: the picture is rounded as the card is (20px), so nothing behind it shows.
  assert.match(part, /<picture class="t-inset t-float" style="--t-r: 20px"><source srcset="shots\/computer-ask-dark\.png"/);
});

test('item 66: 应用 is the sidebar\'s dialog: 微信 read by name until switched off, the open chat only with the 10 minutes, apps of your own; MCP is said once, there', () => {
  const part = sectionOf('a-apps'), prose = proseOf(part);
  const appRules = read('client/public/apps-dialog-rules.js'), apps = read('client/public/apps-dialog.js');
  assert.doesNotMatch(part, /data-host=/, 'not a chat: it opens from the sidebar');
  assert.match(part, /<p class="t-host"><span class="t-host-k">左栏底部<\/span><\/p>/);
  assert.match(read('client/index.html'), /id="side-apps"[^>]*aria-label="应用"/);
  assert.match(prose, /「应用」打开一个弹窗：微信在最上面，下面是你自己加的应用，每个一行，写着现在怎么样。/);
  assert.equal((part.match(/左栏底部/g) || []).length, 2, 'where it is, said where it starts and in the try line');
  // 微信: the product's own sentence before 打开 (by a contact's name, until switched off), the 10 minutes for the open chat, read only.
  assert.match(appRules, /const WECHAT_LEAD = "打开后，猫猫可以按联系人的名字读这台 Mac 上的微信，直到你关闭。";/);
  assert.match(prose, /微信打开后，猫猫可以按联系人的名字读这台 Mac 上的微信，直到你关掉；要它读你正开着的那段聊天，得另外授权 10 分钟。两种都只是读。/);
  assert.ok(apps.includes('"授权 10 分钟"'));
  // Apps of your own: MCP said once on the whole page, as the product says it once (its add form).
  assert.match(appRules, /const CUSTOM_LEAD = "接入一个 MCP 服务。";/);
  assert.equal((proseOf(html.replace(/<script[\s\S]*?<\/script>|<!--[\s\S]*?-->/g, ' ')).match(/MCP/g) || []).length, 1);
  assert.match(prose, /也可以自己加一个：接一个 MCP 服务，本机程序或网址都行。加好的可以停用、再启用，原地改程序或网址，也能给某只猫单独关掉。/);
  for (const word of ['"停用"', '"编辑"', '"添加自定义应用"']) assert.ok(apps.includes(word), word);
  assert.match(appRules, /: app && app\.state === "off" \? "启用" : "停用"\)/);
  // The try line names what the scene stages: 网页阅读 with 斑斑 switched off; 本地笔记索引 paused.
  assert.match(scene, /call\('POST', '\/apps\/custom', \{ name: '网页阅读'/);
  assert.match(scene, /call\('PUT', `\/apps\/\$\{enc\(reader\.id\)\}\/cats\/\$\{enc\(bengal\.name\)\}`, \{ enabled: false \}\)/);
  assert.match(scene, /call\('POST', '\/apps\/custom', \{ name: '本地笔记索引'[\s\S]*?call\('PUT', `\/apps\/\$\{enc\(notesApp\.id\)\}\/enabled`, \{ enabled: false \}\)/);
  assert.match(part, /<p class="t-try"><span class="t-try-k">怎么试<\/span>点左栏底部的「应用」，打开「网页阅读」：斑斑那一行是关着的<\/p>/);
  assert.match(part, /<a class="t-btn t-btn-primary" href="\/" data-app>打开 clowder-bot<\/a>/);
  for (const word of ['未打开', '已连接', '已停用']) assert.ok(appRules.includes(`word: "${word}"`) || appRules.includes(`|| "${word}"`), word + ' is the list\'s own word');
  assert.equal(altOf('apps'), '「应用」弹窗：最上面是微信，未打开；下面一组是自己加的应用，「网页阅读」已连接，「本地笔记索引」已停用，最后一行「添加自定义应用」。');
  assert.match(part, /<figure class="t-fig t-float" style="--t-r: 20px">/);
});

test('item 66: the detail panel opens beside the chat from the name or a cat\'s face, × closes it, its face edits it; 定时 changes a repeating message, 记忆 has 事项', () => {
  const daily = sectionOf('a-daily');
  // (Item 75 adds 历史对话's 重命名 and 删除 in the middle; see its own test.)
  assert.match(proseOf(daily), /点顶栏的名字或对话里猫的头像，资料就在聊天旁边打开，两边都能接着用；右上角 × 关上，点它的头像改资料。资料、文件、记忆、定时；历史对话可以重命名、删除；用哪个 Agent、哪个模型，收在「高级」里，平时用不到。/);
  assert.doesNotMatch(html, /抽屉|铅笔/, 'the panel is no drawer over the chat, and its top right is no pencil any more');
  // 定时: the button is the product's 改消息, for repeating ones.
  assert.match(read('client/public/schedules.js'), /button\("secondary sched-edit-btn", "改消息"/);
  assert.match(proseOf(sectionOf('a-reminder')), /之后在它资料的「定时」里看得到，重复的提醒点开还能改消息。/);
  // 记忆: the four groups in the product's own words and order, 事项 among them; its picture shows the scene's matter and the way back.
  const memory = proseOf(sectionOf('a-memory'));
  assert.match(read('client/public/chat-experience-rules.js'), /const MEMORY = \{ profile: "关于你", taste: "你的偏好", matters: "事项" \};/);
  assert.match(memory, /在它资料的「记忆」里看得到：关于你、你的偏好、事项和这个对话的便笺，只能看、不在这里改。记住的偏好记下了出处时，还能回到当初说的那句话；事项的记录也一样。/);
  assert.match(scene, /title: '「页边」首页改版'/);
  assert.match(scene, /sourceStatus: 'current'/);
  assert.match(read('client/public/chat-experience.js'), /button\("text-btn ws-link", "在对话里查看"/);
  assert.equal(altOf('memory-tab'), '小狸花资料里的「记忆」页：「事项」展开着，记着「「页边」首页改版」；它的一条记录引着你的原话，旁边是「在对话里查看」。下面是这个对话的一条便笺。');
  // A host cat's colour behind a picture (.t-tinted) is wider than the picture: on a phone the page does not scroll sideways for it.
  assert.match(css, /\.t-page main \{ overflow-x: clip; \}/);
  // 通用's palettes in its picture are the product's eleven.
  assert.equal(JSON.parse(read('client/public/theme-lab/palettes.json')).length, 11);
  // ⌘K 纸页感 also finds 小狸花's 事项 chat, which the scene now stages.
  assert.match(scene, /'「页边」首页改版定下来走纸页感了，先把这个事项记一下。'/);
  assert.match(altOf('search'), /^⌘K 搜索「纸页感」：结果来自烁烁、产品评审和小狸花，/);
});

test('item 66: the capture script takes the new pictures without leaving its marks: one question to 宪宪 through the adapter, the 这台电脑 question cancelled, nothing picked, 微信\'s drawn mark put back', () => {
  const shots = read('scripts/showcase-shots.mjs');
  // Every picture the page shows is one the script takes (the set itself: see "every picture is a real screenshot").
  const taken = [...shots.matchAll(/await shoot\('([\w-]+)'/g)].map(m => m[1]).sort();
  const shown = [...html.matchAll(/<img src="shots\/([\w-]+)-light\.png"/g)].map(m => m[1]).sort();
  assert.deepEqual(taken, shown);
  for (const name of ['react', 'computer', 'computer-ask', 'apps']) assert.ok(shown.includes(name), name);
  // 宪宪 is asked once, through the adapter's own route, not typed into each page (that would send it twice).
  assert.equal((shots.match(/\/messages'/g) || []).length, 1);
  assert.match(shots, /fetch\(new URL\('\/xbot-api\/bots\/' \+ encodeURIComponent\('宪宪'\) \+ '\/messages', base\), \{ method: 'POST'[^\n]*text: '用电脑帮我算一下 12 × 12'/);
  assert.doesNotMatch(shots, /#input'\)\.fill\(/);
  // The slowed playback is put back whatever happens, and the reply is let finish before the next picture.
  assert.match(shots, /await preview\(\{ speed: 4 \}\);\n\s+try \{[\s\S]*?\} finally \{ await preview\(\{ speed: 1 \}\); \}/);
  // The question for 砚砚 is cancelled: nothing switched on, 宪宪 keeps it.
  assert.match(shots, /getByRole\('button', \{ name: '取消', exact: true \}\)\.click\(\); await page\.locator\('\.pf-modal'\)\.waitFor\(\{ state: 'detached' \}\)/);
  assert.doesNotMatch(shots, /name: '打开'/);
  // The emoji row is opened and closed again without a pick.
  assert.match(shots, /await page\.keyboard\.press\('Escape'\); await page\.locator\('\.rx-pick'\)\.waitFor\(\{ state: 'detached' \}\)/);
  assert.doesNotMatch(shots, /\.rx-pick'\)\.getByText|rx-emo'\)\.click/);
  // 微信's drawn mark, whichever computer retakes it, and its own icon put back afterwards.
  assert.match(shots, /await preview\(\{ wechat: 'icon-off' \}\);\n\s+try \{[\s\S]*?\} finally \{ await preview\(\{ wechat: 'icon-on' \}\); \}/);
  // The panel is framed as it stands beside the chat now, and hovers only where the picture is of the hover.
  assert.match(shots, /The detail panel from its top to the end of what it shows/);
  assert.equal((shots.match(/\{ keep: true \}/g) || []).length, 2, 'the emoji row over 鲸鲸\'s words, and the pencil on 宪宪\'s face');
});

// ---------------------------------------------------------------- item 75: rounds 29–38
// Item 75: a small catch-up, no new section. What the showcase stages changed (f6578566): OpenCode is on its computer, so
// 小狸花 and 金哥 are made like an owner's cats and can be picked in 新建; 砚砚 ends with a question answered in its card.
// Each thing the page adds is one sentence in a section it already has, in the product's own words.
test('item 75: four Agents on the showcase\'s computer, OpenCode for 小狸花 and 金哥, three cats placed for the list — as the scene and the adapter have it', () => {
  // The cats the scene places as engine-made members are the ones the page calls the other three.
  const engineMade = /const engineMade: Record<[^=]*> = \{([\s\S]*?)\} \};/.exec(scene)?.[1] ?? '';
  const placed = [...engineMade.matchAll(/(?:^|[\s,{])'?([\w-]+)'?: \{ id:/g)].map(m => catTemplates.find(template => template[0] === m[1])?.[5]);
  assert.deepEqual(placed, ['烁烁', '鲸鲸', '斑斑']);
  assert.match(read('scripts/preview-fixture.ts'), /native\.availableClients = \[\{ client: 'opencode', label: 'OpenCode', cli: 'opencode', installed: true, authenticated: true \}\];/);
  const agents = read('server/native/agents.ts');
  for (const face of ['dragon-li', 'golden-chinchilla']) assert.match(agents, new RegExp(`'${face}': \\{ client: 'opencode', runtimes: \\['opencode'\\], label: 'OpenCode' \\}`), face);
  assert.match(agents, /\{ codex: 'openai', claude: 'anthropic', kimi: 'kimi', opencode: 'opencode' \}/, 'the four the app connects');
  // The 新建 picture: 小狸花 picked (its card on OpenCode), and only 烁烁, 鲸鲸 and 斑斑 set apart.
  const alt = altOf('new-cat');
  assert.ok(alt.includes('宪宪、砚砚、墨墨、小狸花、金哥各坐在一个小垫子上'), alt);
  assert.ok(alt.includes('脚下一圈虚线的是烁烁、鲸鲸和斑斑'), alt);
  assert.ok(alt.includes('右边是选中的小狸花的卡片：狸花猫坐在它自己颜色的垫子上，用 OpenCode'), alt);
  assert.match(read('scripts/showcase-shots.mjs'), /\.qc-face\[data-face="dragon-li"\]'\)\.click\(\)/);
});

test('item 75: 砚砚\'s question is answered in its card — said once in its section, tried there, pictured beside the review; the capture script never answers it', () => {
  const part = sectionOf('a-cards'), prose = proseOf(part);
  // The card's words are the adapter's own (F306 drawn by item 59), and the question and its options are what the scene stages.
  const approvals = read('server/native/approvals.ts');
  assert.match(approvals, /title: `\$\{who\}有件事要问你`/);
  assert.match(approvals, /approve: \{ label: '提交回答' \}, reject: \{ label: '拒绝' \}/);
  assert.match(read('client/public/chat-cards.js'), /own\.placeholder = q\.options \? "其他…"/);
  assert.match(scene, /const title = '测试在哪个环境跑？';/);
  assert.match(scene, /options: \[\{ label: '测试', description: '本地的测试数据，几十秒跑完' \}, \{ label: '预发', description: '接近线上的配置，要几分钟' \}\]/);
  assert.match(scene, /`在\$\{picked\}环境跑完了：38 项全部通过，可以合并。`/, 'once answered, the waiting turn goes on');
  assert.match(prose, /做到一半要问你的，也是一张卡片：点一个选项或自己写一句，按「提交回答」，它就接着做。/);
  assert.equal((html.match(/做到一半要问你/g) || []).length, 1, 'said once');
  assert.match(part, /<p class="t-try"><span class="t-try-k">怎么试<\/span>最后那张卡片在问测试在哪个环境跑：点「预发」，再按「提交回答」，看它接着跑完<\/p>/);
  // The try is in the chat, so opening it comes first (as for 烁烁, 鲸鲸, 小狸花); the demo stays beside it.
  assert.match(part, /<div class="t-actions" hidden><a class="t-btn t-btn-primary" data-chat="砚砚">打开这个对话<\/a><button type="button" class="t-btn" data-play="砚砚">看它现场演示<\/button><\/div>/);
  // The picture: the review as before, and the question card laid over its lower right, at its own corners (16px).
  assert.match(part, /<figure class="t-fig t-pair t-pair-wide">\s*<picture class="t-main"><source srcset="shots\/cards-dark\.png"/);
  assert.match(part, /<picture class="t-inset t-float" style="--t-r: 16px"><source srcset="shots\/cards-ask-dark\.png"/);
  const ask = altOf('cards-ask');
  for (const said of ['「砚砚有件事要问你」', '「测试」（本地的测试数据，几十秒跑完）', '「预发」（接近线上的配置，要几分钟）', '「其他…」可以自己写', '按钮是「拒绝」和「提交回答」']) assert.ok(ask.includes(said), said);
  // Taken as staged and left waiting for whoever opens the chat next: nothing in it is clicked.
  const shots = read('scripts/showcase-shots.mjs');
  assert.match(shots, /await shoot\('cards-ask', page => around\(page, \['#thread \.ck-approval \.approval\.ck-ask'\], 0\)\);/);
  assert.doesNotMatch(shots, /提交回答|\.ask-opt|ck-other/);
});

test('item 75: 斑斑\'s voice note plays in the chat; its interactive preview is the one item not drawn yet, and the page says so', () => {
  const prose = proseOf(sectionOf('a-honest'));
  assert.match(scene, /\{ id: 'voice', kind: 'audio', v: 1, url: '\/uploads\/preview\/voice-note\.mp3', title: '语音讲解' \}/);
  assert.match(scene, /\{ id: 'preview-widget', kind: 'html_widget', v: 1, title: '交互预览'/);
  assert.match(read('server/native/blocks.ts'), /\} else hidden\+\+; \/\/ html_widget and unknown kinds remain counted in blocks_hidden/);
  assert.match(prose, /它发来的语音在对话里直接播放；交互预览这类暂时画不出来的内容，会写「还有 1 项内容暂时无法显示」，不会悄悄丢掉。/);
  const alt = altOf('honest');
  assert.ok(alt.includes('「语音讲解」的播放条'), alt);
  assert.ok(alt.includes('再下面写着「还有 1 项内容暂时无法显示」'), alt);
});

test('item 75: like the chat apps you use — 历史对话 renamed and deleted, your own face and the deleted groups on 通用, in the product\'s words', () => {
  const daily = proseOf(sectionOf('a-daily'));
  // 历史对话 in a cat's 资料 (item 63): its two icons.
  const workspace = read('client/public/workspace.js');
  assert.ok(workspace.includes('"重命名「"') && workspace.includes('submit: "删除"'));
  assert.match(daily, /历史对话可以重命名、删除；/);
  // Your face (item 70) and 已删除的群聊 with 找回 (item 72) are both on 设置 → 通用, the page the 通知 picture shows.
  const avatar = read('client/public/owner-avatar.js'), restore = read('client/public/group-restore.js');
  assert.match(avatar, /upload: "上传头像"/);
  assert.match(restore, /title: "已删除的群聊", restore: "找回"/);
  for (const source of [avatar, restore]) assert.match(source, /document\.querySelector\('\[data-spane="general"\]'\)/);
  assert.match(sectionOf('a-daily'), /<p>同一页还能换上你自己的头像，删掉的群聊也在这里找回。<\/p>/);
  // The list as staged now: 砚砚's question waits too.
  assert.ok(altOf('list').includes('小狸花和砚砚也在等你确认'));
  // The capture script keeps the set under its size: yesterday's identical reminder and 设置's menu are left out.
  const shots = read('scripts/showcase-shots.mjs');
  assert.match(shots, /around\(page, \['#thread \.ck-reminder ~ \.ck-reminder', '@last:1'\]/);
  assert.match(shots, /Math\.ceil\(document\.querySelector\('#setpage \.setnav'\)\.getBoundingClientRect\(\)\.right\)/);
});
