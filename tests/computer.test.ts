import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createApp } from '../server/app.js';
import { NativeFixture } from './native-fixture.js';
import { ApiError } from '../server/errors.js';
import { Computer, computerEntry, computerTool, cuaDriver, driverRequirement, noComputer, type ComputerDriver, type ComputerGrants, type ComputerServer } from '../server/native/computer.js';
import { liveEvent } from '../server/native/live.js';
import type { NativeCat } from '../server/native/types.js';

const cat = (id: string, name: string) => ({ id, name, displayName: name, roleDescription: '测试', configurationSource: 'native_tool', clientId: 'openai', defaultModel: '', mentionPatterns: [], color: { primary: '#888888', secondary: '#eeeeee' }, configurationRevision: `${id}-r1` }) as NativeCat;
const [a, b, c] = [cat('cat-a', '猫甲'), cat('cat-b', '猫乙'), cat('cat-c', '猫丙')];
const real: ComputerServer = { command: '/Tools/CuaDriver.app/Contents/MacOS/cua-driver', args: ['mcp'], env: { CUA_DRIVER_RS_TELEMETRY_ENABLED: '0' } };

class Driver implements ComputerDriver {
  supported = true; server: ComputerServer | undefined = real; grants: ComputerGrants = { state: 'granted' };
  /** What the grants read once the driver was started. */
  onceStarted?: ComputerGrants; did: string[] = []; freshLooks = 0;
  async locate(fresh?: boolean) { if (fresh) this.freshLooks++; return this.server; }
  async permissions() { return this.grants; }
  async start() { this.did.push('start'); if (this.onceStarted) this.grants = this.onceStarted; }
  async stop() { this.did.push('stop'); }
  async quiet() { this.did.push('quiet'); }
}
function setup(cats = [a, b, c]) {
  const native = new NativeFixture(); native.cats = structuredClone(cats);
  const driver = new Driver(), ended: string[] = [], stopping = { failed: 0 };
  // `stopping.failed`: the cats' turns do not go away when asked to. A look (nothing is ended) says the same and is not counted in `ended`.
  const computer = new Computer(native, driver, async (known, look) => { if (!look) ended.push(known.id); return { stopped: look || stopping.failed ? 0 : 1, failed: stopping.failed }; }, 0,
    async ids => ids.map(id => native.cats.find(known => known.id === id)?.name ?? ''));
  const writes = () => native.calls.filter(call => call.method !== 'GET' && call.path.startsWith('/api/capabilities')).map(call => `${call.method} ${call.path.split('?')[0]}${call.body?.scope ? ':' + call.body.scope : ''}${call.body?.command ? ' ' + call.body.command : ''}${call.body?.scope === 'cat' ? `=${call.body.catId}:${call.body.enabled}` : ''}`);
  const on = () => native.capabilities.length && native.capabilities[0]!.mcpServer.command !== '/usr/bin/true' ? native.cats.filter(known => !native.capabilities[0]!.blockedCats?.includes(known.id)).map(known => known.id) : [];
  return { native, driver, computer, writes, on, ended, stopping };
}
const refused = async (work: Promise<unknown>, status: number, code?: string) => {
  await assert.rejects(work, (error: unknown) => error instanceof ApiError && error.status === status && (code === undefined || error.code === code));
};
/** What a refusal says: status, code and the words for the owner. */
const said = async (work: Promise<unknown>) => { try { await work; } catch (error) { return error instanceof ApiError ? `${error.status} ${error.code} ${error.message}` : String(error); } return 'no error'; };
const settle = () => new Promise(done => setTimeout(done, 5));
function app(cats = [a, b]) {
  const dir = mkdtempSync(join(tmpdir(), 'bot-computer-'));
  const native = new NativeFixture(); native.cats = structuredClone(cats);
  const driver = new Driver();
  const runtime = createApp({ native, dataFile: join(dir, 'presentation.json'), workspace: join(dir, 'workspace'), computer: driver });
  const patches = () => native.calls.filter(call => call.method === 'PATCH' && call.path === '/api/capabilities').map(call => `${call.body.scope}=${call.body.catId ?? ''}:${call.body.enabled}`);
  return { dir, native, driver, runtime, bridge: runtime.bridge, patches, end: async () => { await runtime.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('a step names the computer by the registry entry, whichever Agent named the tool', () => {
  assert.equal(computerEntry, 'computer');
  assert.equal(computerTool('mcp__computer__click'), true);
  assert.equal(computerTool('mcp:computer/get_window_state'), true);
  for (const other of ['mcp__cat-cafe-collab__post_message', 'mcp:codex/list_mcp_resources', 'computer', 'mcp__computers__click', 'Read']) assert.equal(computerTool(other), false, other);
  const step = (toolName: string) => liveEvent({ threadId: 't', type: 'tool_use', catId: 'cat-a', messageId: 'm', toolName, toolInput: { pid: 12, window_id: 3, element_token: 's1:4' } }, 't');
  assert.deepEqual(step('mcp__computer__click'), { kind: 'step', messageId: 'm', catId: 'cat-a', tool: 'mcp__computer__click', area: 'computer' });
  assert.deepEqual(step('mcp:computer/type_text'), { kind: 'step', messageId: 'm', catId: 'cat-a', tool: 'mcp:computer/type_text', area: 'computer' });
  assert.deepEqual(step('Read'), { kind: 'step', messageId: 'm', catId: 'cat-a', tool: 'Read' });
});

test('what a cat\'s page is told: no driver for this system, driver not installed, installed and off', async () => {
  const { native, driver, computer } = setup();
  assert.deepEqual(await new Computer(native, noComputer).view(a), { supported: false, installed: false, on: false, permissions: 'unknown' });
  driver.server = undefined;
  assert.deepEqual(await computer.view(a), { supported: true, installed: false, on: false, permissions: 'unknown' });
  driver.server = real; driver.grants = { state: 'needed', missing: ['screen_recording'] };
  assert.deepEqual(await computer.view(a), { supported: true, installed: true, on: false, permissions: 'needed', missing: ['screen_recording'] });
  assert.equal(native.calls.some(call => call.method !== 'GET'), false, 'reading changes nothing');
});

test('turning it on registers the entry with no cat on for a moment, then switches this cat only', async () => {
  const { native, driver, computer, writes, on } = setup();
  // After every registry write, which cats could use the tools right then: none until the last step.
  const usable: string[][] = [], request = native.request.bind(native);
  native.request = (async (path: string, options: any = {}) => { const result = await request(path, options); if ((options.method ?? 'GET') !== 'GET') usable.push(on()); return result; }) as typeof native.request;
  assert.deepEqual(await computer.set(a, true), { supported: true, installed: true, on: true, permissions: 'granted' });
  assert.deepEqual(writes(), ['POST /api/capabilities/mcp/install /usr/bin/true', 'PATCH /api/capabilities:project',
    `POST /api/capabilities/mcp/install ${real.command}`, 'PATCH /api/capabilities:cat=cat-a:true']);
  assert.deepEqual(usable, [[], [], [], ['cat-a']]);
  assert.deepEqual(native.capabilities[0], { id: 'computer', type: 'mcp', source: 'external', enabled: true,
    mcpServer: { transport: 'stdio', ...real }, blockedCats: ['cat-b', 'cat-c'] });
  assert.equal(driver.freshLooks, 1, 'the driver\'s identity was checked anew before the registry was pointed at it');
  assert.deepEqual(driver.did, ['quiet'], 'the driver was running and granted: not started, analytics switched off once');
  assert.equal((await computer.view(b)).on, false);
  // The same cat again: one toggle, nothing registered again.
  native.calls.length = 0;
  assert.equal((await computer.set(a, true)).on, true);
  assert.deepEqual(writes(), ['PATCH /api/capabilities:cat=cat-a:true']);
  assert.deepEqual(on(), ['cat-a']);
});

test('while a macOS grant is missing nothing is switched and the registry is not touched', async () => {
  const { native, driver, computer, writes } = setup();
  driver.grants = { state: 'unknown' }; driver.onceStarted = { state: 'needed', missing: ['accessibility', 'screen_recording'] };
  assert.deepEqual(await computer.set(a, true), { supported: true, installed: true, on: false, permissions: 'needed', missing: ['accessibility', 'screen_recording'] });
  assert.deepEqual(driver.did, ['start'], 'the driver was started so that it asks the owner itself');
  assert.deepEqual(writes(), []); assert.equal(native.capabilities.length, 0);
  // The owner granted both: the same request now goes through.
  driver.grants = { state: 'granted' };
  assert.equal((await computer.set(a, true)).on, true);
  assert.deepEqual(driver.did, ['start', 'quiet']);
});

test('what cannot be turned on says why, by code', async () => {
  const { native, driver, computer, writes } = setup();
  await refused(new Computer(native, noComputer).set(a, true), 422, 'computer_unsupported');
  driver.server = undefined;
  await refused(computer.set(a, true), 422, 'computer_absent');
  driver.server = real; driver.grants = { state: 'unknown' };
  await refused(computer.set(a, true), 503, 'computer_not_started');
  assert.deepEqual(writes(), []);
});

test('a registration that cannot be confirmed is taken out again; one that cannot be taken out says so', async () => {
  const { native, computer, writes } = setup();
  native.capabilityFailures.add('PATCH:project');
  await refused(computer.set(a, true), 502, 'computer_not_registered');
  assert.equal(native.capabilities.length, 0, 'withdrawn');
  assert.deepEqual(writes(), ['POST /api/capabilities/mcp/install /usr/bin/true', 'PATCH /api/capabilities:project', 'DELETE /api/capabilities/mcp/computer']);
  assert.match(native.calls.at(-1)!.path, /\?hard=true$/, 'removed, not just disabled');
  native.capabilityFailures.add('DELETE /api/capabilities/mcp/computer');
  await refused(computer.set(a, true), 502, 'computer_half_registered');
  // What is left is the placeholder, which offers no tools: no cat counts as on, and the next try starts over.
  assert.equal(native.capabilities[0]?.mcpServer.command, '/usr/bin/true');
  for (const known of [a, b, c]) assert.equal((await computer.view(known)).on, false);
  native.capabilityFailures.clear();
  assert.equal((await computer.set(a, true)).on, true);
  assert.deepEqual(native.capabilities[0]?.blockedCats, ['cat-b', 'cat-c']);
  // The block-all whose answer was lost: it did happen; what is read back decides, and the registration goes on.
  const again = setup();
  again.native.lostAnswers.add('PATCH:project');
  await refused(again.computer.set(a, true), 502, 'computer_not_registered');
  assert.equal(again.native.capabilities.length, 0);
});

test('an "on" that timed out here and is still waiting in the engine does not outlive a later "off"', async () => {
  const { native, computer, on } = setup();
  await computer.set(b, true); await computer.set(b, false);
  // The entry is there and no cat has it. The engine is slow: A's switch-on is taken in, but this app's request gives up first.
  let release!: () => void;
  native.capabilityHold = { key: 'PATCH:cat', release: new Promise<void>(done => { release = done; }) };
  await refused(computer.set(a, true), 503);
  assert.deepEqual(on(), [], 'not applied yet');
  // The owner turns A off. It reads as off already, and the block is written all the same, behind the waiting write.
  const off = computer.set(a, false);
  await settle();
  release();
  assert.equal((await off).on, false);
  await settle();
  assert.deepEqual(on(), [], 'the waiting "on" was applied first and the "off" after it stands');
  assert.deepEqual(native.capabilities[0]?.blockedCats?.includes('cat-a'), true);
});

test('turning it off takes only this cat off, ends the turns it is in the middle of, and with the last one ends the driver\'s process', async () => {
  const { native, driver, computer, on, ended, stopping } = setup();
  await computer.set(a, true); await computer.set(b, true, ['猫甲']);
  // Two cats on: a state from before the one-at-a-time rule, or written by another client of the registry.
  native.capabilities[0]!.blockedCats = native.capabilities[0]!.blockedCats!.filter(id => id !== 'cat-a');
  assert.deepEqual(on(), ['cat-a', 'cat-b']); driver.did.length = 0; ended.length = 0;
  assert.equal((await computer.set(a, false)).on, false);
  assert.deepEqual(on(), ['cat-b']); assert.deepEqual(driver.did, []); assert.deepEqual(ended, ['cat-a'], 'a running turn keeps the tools it started with, so it is ended');
  assert.equal((await computer.set(b, false)).on, false);
  assert.deepEqual(on(), []); assert.deepEqual(driver.did, ['stop']); assert.deepEqual(ended, ['cat-a', 'cat-b']);
  assert.equal(native.capabilities.length, 1, 'the entry stays, blocked for every cat: a new cat then starts blocked by the engine itself');
  // A cat that reads as off is treated the same: an earlier "off" may have blocked it and failed before its turn was ended.
  await computer.set(c, false);
  assert.deepEqual(ended, ['cat-a', 'cat-b', 'cat-c']);
  // A turn not seen to have ended is said: the switch is off, the running turn still has the computer.
  await computer.set(a, true); stopping.failed = 1;
  await refused(computer.set(a, false), 502, 'computer_still_running');
  assert.equal((await computer.view(a)).on, false);
  // Asking again does not take the registry's word for it: the turn is ended this time.
  stopping.failed = 0; ended.length = 0;
  assert.equal((await computer.set(a, false)).on, false);
  assert.deepEqual(ended, ['cat-a']);
  // The block was written and its answer lost: the request fails, and the running turn was ended all the same.
  await computer.set(a, true); ended.length = 0; native.lostAnswers.add('PATCH:cat');
  await refused(computer.set(a, false), 503);
  assert.deepEqual(ended, ['cat-a']); native.lostAnswers.clear();
  assert.equal((await computer.view(a)).on, false);
  // No entry at all: nobody was ever handed the tools, no turn is ended — and a driver started for a switch-on the owner
  // gave up on (it was waiting for the macOS grants) is asked to end.
  const bare = setup();
  bare.driver.grants = { state: 'unknown' }; bare.driver.onceStarted = { state: 'needed', missing: ['accessibility'] };
  assert.equal((await bare.computer.set(a, true)).permissions, 'needed');
  await bare.computer.set(a, false);
  assert.deepEqual(bare.ended, []); assert.deepEqual(bare.driver.did, ['start', 'stop']); assert.equal(bare.native.capabilities.length, 0);
  // Off also works where the driver is gone: a stale "on" must be removable.
  stopping.failed = 0; await computer.set(a, true); driver.server = undefined;
  assert.deepEqual(await computer.view(a), { supported: true, installed: false, on: true, permissions: 'unknown' });
  assert.equal((await computer.set(a, false)).on, false);
});

test('one cat at a time: switching a cat on switches the others off first and ends their turns', async () => {
  const { native, driver, computer, writes, on, ended } = setup();
  await computer.set(a, true);
  // The page of another cat is told who has it: that cat is switched off when this one is switched on.
  assert.deepEqual(await computer.view(b), { supported: true, installed: true, on: false, permissions: 'granted', others: ['猫甲'] });
  assert.deepEqual(await computer.view(a), { supported: true, installed: true, on: true, permissions: 'granted' });
  // After every registry write, who could use the tools right then: never two.
  const usable: string[][] = [], request = native.request.bind(native);
  native.request = (async (path: string, options: any = {}) => { const result = await request(path, options); if ((options.method ?? 'GET') !== 'GET') usable.push(on()); return result; }) as typeof native.request;
  native.calls.length = 0; driver.did.length = 0;
  assert.deepEqual(await computer.set(b, true, ['猫甲']), { supported: true, installed: true, on: true, permissions: 'granted' });
  assert.deepEqual(writes(), ['PATCH /api/capabilities:cat=cat-a:false', 'PATCH /api/capabilities:cat=cat-b:true']);
  assert.deepEqual(usable, [[], ['cat-b']]);
  assert.deepEqual(ended, ['cat-a'], 'the turn the other cat is in the middle of keeps its tools until it ends, so it is ended');
  assert.deepEqual(driver.did, [], 'the driver keeps running: a cat still has it');
  assert.deepEqual(await computer.view(a), { supported: true, installed: true, on: false, permissions: 'granted', others: ['猫乙'] });
  // More than one other cat (a state from before the rule): all of them.
  native.capabilities[0]!.blockedCats = ['cat-b'];
  ended.length = 0;
  assert.deepEqual((await computer.view(b)).others, ['猫甲', '猫丙']);
  assert.equal((await computer.set(b, true, ['猫甲', '猫丙'])).on, true);
  assert.deepEqual(on(), ['cat-b']); assert.deepEqual(ended.sort(), ['cat-a', 'cat-c']);
});

test('one cat at a time: a cat is only switched on once the other is seen to be off and stopped', async () => {
  const { native, driver, computer, on, ended, stopping } = setup();
  await computer.set(a, true);
  // The other cat's block cannot be written: nothing changes, and the words name it.
  native.capabilityFailures.add('PATCH:cat');
  assert.equal(await said(computer.set(b, true, ['猫甲'])), '502 computer_other_on 没能先把「猫甲」的关掉，所以这只猫的没有打开。请再试一次。');
  assert.deepEqual(on(), ['cat-a']); assert.deepEqual(ended, []);
  native.capabilityFailures.clear();
  // Its turn is not seen to end: it is off, this cat is not switched on, and the words say where to stop it.
  stopping.failed = 1;
  assert.equal(await said(computer.set(b, true, ['猫甲'])),
    '502 computer_other_running 「猫甲」的已经关掉，但它正在进行的这一轮还没有停下来，停下之前它还能用这台电脑，所以这只猫的先没有打开。请在「猫甲」的对话里点停止，然后再开一次。');
  assert.deepEqual(on(), []); assert.deepEqual(ended, ['cat-a']);
  // The page of another cat is told of it under `lingering` (already off, turn still going), not `others`.
  const viewB = await computer.view(b);
  assert.equal(viewB.others, undefined);
  assert.deepEqual(viewB.lingering, ['猫甲']);
  assert.equal((await computer.view(a)).others, undefined);
  assert.equal((await computer.view(a)).lingering, undefined);
  assert.deepEqual(ended, ['cat-a'], 'looking ends nothing');
  // Asked again while that turn is still going: the registry has no cat on, and this cat is still not let in beside it.
  assert.match(await said(computer.set(b, true, ['猫甲'])), /^502 computer_other_running 「猫甲」的已经关掉/);
  assert.match(await said(computer.set(c, true, ['猫甲'])), /^502 computer_other_running 「猫甲」的已经关掉/);
  assert.deepEqual(on(), []); assert.deepEqual(ended, ['cat-a', 'cat-a', 'cat-a']);
  // Asked again once it has stopped: nobody is named any more; on, and that cat is not asked about again.
  stopping.failed = 0;
  const calmB = await computer.view(b);
  assert.equal(calmB.others, undefined, 'it stopped by itself');
  assert.equal(calmB.lingering, undefined, 'it stopped by itself');
  assert.equal((await computer.set(b, true)).on, true);
  assert.deepEqual(on(), ['cat-b']); assert.deepEqual(ended, ['cat-a', 'cat-a', 'cat-a']);
  ended.length = 0; await computer.set(b, true); assert.deepEqual(ended, []);
  // The same after a cat's own switch was turned off with its turn still going.
  stopping.failed = 1;
  await refused(computer.set(b, false), 502, 'computer_still_running');
  assert.deepEqual((await computer.view(c)).lingering, ['猫乙']);
  assert.match(await said(computer.set(c, true, ['猫乙'])), /^502 computer_other_running 「猫乙」的已经关掉/);
  // That cat switched on again: the turn is its own once more, and nobody waits for it.
  stopping.failed = 0; ended.length = 0;
  assert.equal((await computer.set(b, true)).on, true); assert.deepEqual(ended, []);
  // The block was written and its answer lost: what the registry says decides, and the other cat's turn is ended.
  ended.length = 0; native.lostAnswers.add('PATCH:cat');
  assert.equal((await computer.set(a, true, ['猫乙'])).on, true, 'both writes went through; only their answers were lost');
  native.lostAnswers.clear();
  assert.deepEqual(on(), ['cat-a']); assert.deepEqual(ended, ['cat-b']);
  // While a macOS grant is missing nothing is switched: the cat that has it keeps it.
  driver.grants = { state: 'needed', missing: ['accessibility'] }; native.calls.length = 0; ended.length = 0;
  assert.deepEqual(await computer.set(b, true), { supported: true, installed: true, on: false, permissions: 'needed', missing: ['accessibility'], others: ['猫甲'] });
  assert.equal(native.calls.some(call => call.method !== 'GET'), false); assert.deepEqual(on(), ['cat-a']); assert.deepEqual(ended, []);
  // A cat whose name is not known is still spoken of (here still lingering from line 260? Wait: set(a, true) above turned b off; let's make a lingering first).
  driver.grants = { state: 'granted' };
  const nameless = new Computer(native, driver, async () => ({ stopped: 0, failed: 1 }), 0);
  assert.deepEqual((await nameless.view(b)).others, ['']);
  assert.match(await said(nameless.set(b, true, [''])), /^502 computer_other_running 另一只猫的已经关掉/);
  // Several others, one of which will not come off: the words say which did. Cats are said the way the page's dialog says them.
  const several = setup();
  await several.computer.set(a, true); several.native.capabilities[0]!.blockedCats = ['cat-b'];
  const write = several.native.request.bind(several.native);
  several.native.request = (async (path: string, options: any = {}) => {
    if (options.method === 'PATCH' && options.body?.scope === 'cat' && options.body.catId === 'cat-c' && options.body.enabled === false) throw new ApiError(500, 'capability store failed');
    return write(path, options);
  }) as typeof several.native.request;
  assert.equal(await said(several.computer.set(b, true, ['猫甲', '猫丙'])), '502 computer_other_on 没能先把「猫丙」的关掉，所以这只猫的没有打开。「猫甲」的已经关掉了。请再试一次。');
  assert.deepEqual(several.on(), ['cat-c'], 'only 猫甲 came off'); assert.deepEqual(several.ended, ['cat-a']);
  several.native.request = write; several.stopping.failed = 1; several.native.capabilities[0]!.blockedCats = ['cat-b'];
  assert.match(await said(several.computer.set(b, true, ['猫甲', '猫丙'])), /^502 computer_other_running 「猫甲」「猫丙」的已经关掉，/);
  // A cat that already had it (a state from before the rule, or a request sent twice): nothing is written for it, and the words do not say it is off.
  const both = setup();
  await both.computer.set(a, true); both.native.capabilities[0]!.blockedCats = ['cat-c'];
  both.native.capabilityFailures.add('PATCH:cat');
  assert.equal(await said(both.computer.set(b, true, ['猫甲'])), '502 computer_other_on 没能先把「猫甲」的关掉，这只猫的本来就开着。请再试一次。');
  assert.deepEqual(both.on(), ['cat-a', 'cat-b']); assert.deepEqual(both.ended, []);
  both.native.capabilityFailures.clear(); both.stopping.failed = 1;
  assert.equal(await said(both.computer.set(b, true, ['猫甲'])),
    '502 computer_other_running 「猫甲」的已经关掉，但它正在进行的这一轮还没有停下来，停下之前它还能用这台电脑，这只猫的本来就开着。请在「猫甲」的对话里点停止。');
  assert.deepEqual(both.on(), ['cat-b']);
  // The entry is gone (taken out by another client) while a cat's turn is still not seen to end: its own "off" asks once more.
  both.native.capabilities.length = 0;
  await refused(both.computer.set(a, false), 502, 'computer_still_running');
  both.stopping.failed = 0;
  assert.equal((await both.computer.set(a, false)).on, false);
});

test('one cat at a time: what is not known is not claimed — the registry unread after the block, and this cat\'s own switch failing after the other came off', async () => {
  // The other cat's block was sent, and the registry cannot be read back: it may be off, so its turn is ended all the same;
  // this cat stays off, and the words say what is known.
  const unread = setup();
  await unread.computer.set(a, true);
  const ask = unread.native.request.bind(unread.native);
  let armed = true, blind = false;
  unread.native.request = (async (path: string, options: any = {}) => {
    const method = options.method ?? 'GET';
    if (blind && method === 'GET' && path === '/api/capabilities') { blind = false; throw new ApiError(503, 'registry unread'); }
    const result = await ask(path, options);
    if (armed && method === 'PATCH' && options.body?.scope === 'cat' && options.body.enabled === false) { armed = false; blind = true; }
    return result;
  }) as typeof unread.native.request;
  unread.stopping.failed = 1;
  assert.equal(await said(unread.computer.set(b, true, ['猫甲'])), '502 computer_other_on 没能确认「猫甲」的已经关掉，所以这只猫的没有打开。请再试一次。');
  assert.deepEqual(unread.on(), [], 'the block had gone through'); assert.deepEqual(unread.ended, ['cat-a']);
  // Tried again: the registry now reads no cat on, and the turn that was not seen to end still keeps this cat out.
  assert.match(await said(unread.computer.set(b, true, ['猫甲'])), /^502 computer_other_running 「猫甲」的已经关掉/);
  assert.deepEqual(unread.on(), []);
  unread.stopping.failed = 0;
  assert.equal((await unread.computer.set(b, true, ['猫甲'])).on, true);
  assert.deepEqual(unread.on(), ['cat-b']); assert.deepEqual(unread.ended, ['cat-a', 'cat-a']);
  // The same with the turn seen to end the first time. The registry was not read then, so that cat is only done with once
  // it is read off: the next try asks once more (it may have started another turn while its block was on its way).
  const calm = setup();
  await calm.computer.set(a, true);
  const read = calm.native.request.bind(calm.native);
  let once = true, dark = false;
  calm.native.request = (async (path: string, options: any = {}) => {
    const method = options.method ?? 'GET';
    if (dark && method === 'GET' && path === '/api/capabilities') { dark = false; throw new ApiError(503, 'registry unread'); }
    const result = await read(path, options);
    if (once && method === 'PATCH' && options.body?.scope === 'cat' && options.body.enabled === false) { once = false; dark = true; }
    return result;
  }) as typeof calm.native.request;
  assert.match(await said(calm.computer.set(b, true, ['猫甲'])), /^502 computer_other_on 没能确认「猫甲」的已经关掉/);
  assert.deepEqual(calm.ended, ['cat-a']);
  assert.equal((await calm.computer.set(b, true)).on, true); assert.deepEqual(calm.ended, ['cat-a']);
  calm.ended.length = 0; await calm.computer.set(c, true, ['猫乙']); assert.deepEqual(calm.ended, ['cat-b'], 'and after that it is done with');

  // The other cat came off and stopped, then this cat's own switch could not be written: no cat has it now, and the words say so.
  const half = setup();
  await half.computer.set(a, true);
  const write = half.native.request.bind(half.native);
  half.native.request = (async (path: string, options: any = {}) => {
    if (options.method === 'PATCH' && options.body?.scope === 'cat' && options.body.enabled === true) throw new ApiError(500, 'capability store failed');
    return write(path, options);
  }) as typeof half.native.request;
  assert.equal(await said(half.computer.set(b, true, ['猫甲'])), '502 computer_not_on 「猫甲」的已经关掉了，但这只猫的没能打开。请再试一次。');
  assert.deepEqual(half.on(), []); assert.deepEqual(half.ended, ['cat-a']);
  assert.deepEqual(await half.computer.view(a), { supported: true, installed: true, on: false, permissions: 'granted' });
  // With no other cat to switch off, the failure is the write's own, as before.
  await refused(half.computer.set(b, true), 500);
  half.native.request = write;
  assert.equal((await half.computer.set(b, true)).on, true); assert.deepEqual(half.ended, ['cat-a'], 'nobody was left to stop');
});

test('one cat at a time: this cat\'s switch written but the registry unread is said as not known, not as failed', async () => {
  // `lose`: the answer to this cat's own write is lost as well.
  const dim = (lose: boolean) => {
    const made = setup(), ask = made.native.request.bind(made.native);
    let blind = false;
    made.native.request = (async (path: string, options: any = {}) => {
      const method = options.method ?? 'GET';
      if (blind && method === 'GET' && path === '/api/capabilities') { blind = false; throw new ApiError(503, 'registry unread'); }
      const result = await ask(path, options);
      if (method === 'PATCH' && options.body?.scope === 'cat' && options.body.enabled === true && made.native.capabilities[0]?.mcpServer.command !== '/usr/bin/true') {
        blind = armed; if (armed && lose) throw new ApiError(503, 'answer lost');
      }
      return result;
    }) as typeof made.native.request;
    let armed = false;
    return { ...made, arm: () => { armed = true; } };
  };
  for (const lose of [false, true]) {
    const { computer, on, ended, arm } = dim(lose);
    await computer.set(a, true); arm();
    assert.equal(await said(computer.set(b, true, ['猫甲'])), '502 computer_on_unknown 「猫甲」的已经关掉了，但没能确认这只猫的有没有打开。请再试一次。', `answer lost: ${lose}`);
    assert.deepEqual(on(), ['cat-b'], 'it is on, in fact'); assert.deepEqual(ended, ['cat-a']);
    // What the pages read afterwards is the registry's word.
    assert.deepEqual(await computer.view(b), { supported: true, installed: true, on: true, permissions: 'granted' });
    assert.deepEqual(await computer.view(a), { supported: true, installed: true, on: false, permissions: 'granted', others: ['猫乙'] });
  }
  // With no other cat involved the words say only that.
  const { computer, on, arm } = dim(false);
  await computer.set(a, true); await computer.set(a, false); arm();
  assert.equal(await said(computer.set(a, true)), '502 computer_on_unknown 没能确认这只猫的有没有打开。请再试一次。');
  assert.deepEqual(on(), ['cat-a']);
});

test('a change that is confirmed answers with what it read: a registry that cannot be read after that does not turn it into a failure', async () => {
  // After a cat's own write, the registry can be read once (the confirmation) and then not again.
  const { native, computer, on } = setup(), ask = native.request.bind(native);
  let reads = Infinity;
  native.request = (async (path: string, options: any = {}) => {
    const method = options.method ?? 'GET';
    if (method === 'GET' && path === '/api/capabilities' && reads-- <= 0) throw new ApiError(500, 'Internal Server Error');
    const result = await ask(path, options);
    if (armed && method === 'PATCH' && options.body?.scope === 'cat' && options.body.catId === armed.id && options.body.enabled === armed.enabled) reads = 1;
    return result;
  }) as typeof native.request;
  let armed: { id: string; enabled: boolean } | undefined;
  await computer.set(a, true);
  // 猫乙 takes it from 猫甲: on, and said as on.
  armed = { id: 'cat-b', enabled: true };
  assert.deepEqual(await computer.set(b, true, ['猫甲']), { supported: true, installed: true, on: true, permissions: 'granted' });
  assert.deepEqual(on(), ['cat-b']);
  // The same turning it off.
  reads = Infinity; armed = { id: 'cat-b', enabled: false };
  assert.deepEqual(await computer.set(b, false), { supported: true, installed: true, on: false, permissions: 'granted' });
  assert.deepEqual(on(), []);
  reads = Infinity; armed = undefined;
  assert.equal((await computer.view(b)).on, false);
});

test('one cat at a time: a block that lands after its request gave up still has that cat\'s active turn ended before another cat is let in', async () => {
  const native = new NativeFixture(); native.cats = structuredClone([a, b, c]);
  const running = new Set<string>(), ended: string[] = [];
  const computer = new Computer(native, new Driver(), async (known, look) => {
    if (look) return { stopped: 0, failed: running.has(known.id) ? 1 : 0 };
    ended.push(known.id); running.delete(known.id); return { stopped: 1, failed: 0 };
  }, 0, async ids => ids.map(id => native.cats.find(known => known.id === id)?.name ?? ''));
  const on = () => native.capabilities.length && native.capabilities[0]!.mcpServer.command !== '/usr/bin/true' ? native.cats.filter(known => !native.capabilities[0]!.blockedCats?.includes(known.id)).map(known => known.id) : [];
  await computer.set(a, true);
  // The engine is slow: A's block is taken in, but this app's request gives up first, and the registry still reads A on.
  let release!: () => void;
  native.capabilityHold = { key: 'PATCH:cat', release: new Promise<void>(done => { release = done; }) };
  assert.equal(await said(computer.set(b, true, ['猫甲'])), '502 computer_other_on 没能先把「猫甲」的关掉，所以这只猫的没有打开。请再试一次。');
  assert.deepEqual(on(), ['cat-a']); assert.deepEqual(ended, [], 'a cat seen to be still on keeps its reply');
  // The block lands. The registry reads no cat on — and A is still in a turn started with the tools.
  release(); await settle();
  running.add('cat-a');
  assert.deepEqual(on(), []);
  assert.equal((await computer.set(b, true, ['猫甲'])).on, true);
  assert.deepEqual(ended, ['cat-a'], 'ended before 猫乙 was let in'); assert.deepEqual(on(), ['cat-b']);
  // The same through a cat's own switch: its "off" gave up (its turns were ended then), it started another before the block landed.
  ended.length = 0;
  native.capabilityHold = { key: 'PATCH:cat', release: new Promise<void>(done => { release = done; }) };
  await refused(computer.set(b, false), 503);
  assert.deepEqual(on(), ['cat-b']); assert.deepEqual(ended, ['cat-b']);
  release(); await settle();
  running.add('cat-b');
  assert.deepEqual(on(), []);
  assert.equal((await computer.set(c, true, ['猫乙'])).on, true);
  assert.deepEqual(ended, ['cat-b', 'cat-b'], 'a turn it started before the block landed is ended before 猫丙 is let in');
  // Once seen off and stopped, a cat is not asked about again.
  ended.length = 0; await computer.set(a, true, ['猫丙']);
  assert.deepEqual(ended, ['cat-c']);
});

test('one cat at a time: nothing is written for the new cat while the other cat\'s turn is still being ended', async () => {
  const native = new NativeFixture(); native.cats = structuredClone([a, b]);
  const asked: string[] = [];
  let stopped!: () => void;
  const gate = new Promise<void>(done => { stopped = done; });
  const computer = new Computer(native, new Driver(), async (known, look) => { if (look) return { stopped: 0, failed: 0 }; asked.push(known.id); await gate; return { stopped: 1, failed: 0 }; }, 0,
    async ids => ids.map(id => native.cats.find(known => known.id === id)?.name ?? ''));
  const switched = (id: string, enabled: boolean) => native.calls.filter(call => call.method === 'PATCH' && call.body?.scope === 'cat' && call.body.catId === id && call.body.enabled === enabled).length;
  await computer.set(a, true);
  assert.deepEqual(asked, [], 'nobody had it before');
  const turning = computer.set(b, true, ['猫甲']);
  for (let tries = 0; tries < 50 && !asked.length; tries++) await settle();
  assert.deepEqual(asked, ['cat-a']);
  // 猫甲 is blocked and its turn is being ended — it still has the tools it started with. 猫乙 has not been written at all.
  await settle();
  assert.equal(switched('cat-a', false), 1); assert.equal(switched('cat-b', true), 0);
  assert.equal(native.capabilities[0]!.blockedCats?.includes('cat-b'), true);
  stopped();
  assert.equal((await turning).on, true); assert.equal(switched('cat-b', true), 1);
});

test('one cat at a time, through the routes: the other cat\'s reply is ended by native cancellation', async () => {
  const { native, bridge, runtime, end } = app();
  const server = runtime.app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/xbot-api`;
  const call = (name: string, method = 'GET', body?: unknown) => fetch(`${base}/bots/${encodeURIComponent(name)}/computer`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  try {
    const [first, second] = [native.cats[0]!, native.cats[1]!], thread = await bridge.direct(first);
    bridge.cancelPatience = 1500; native.cancelEndsAfterReads = 0;
    assert.equal((await (await call(first.name, 'PUT', { enabled: true })).json()).on, true);
    assert.deepEqual(await (await call(second.name)).json(), { supported: true, installed: true, on: false, permissions: 'granted', others: [first.name] });
    native.queues.set(thread.id, { queue: [], activeInvocations: [{ catId: first.id, invocationId: 'inv-1' }] });
    native.calls.length = 0;
    assert.deepEqual(await (await call(second.name, 'PUT', { enabled: true, confirmOff: [first.name] })).json(), { supported: true, installed: true, on: true, permissions: 'granted' });
    assert.deepEqual(native.calls.filter(item => item.path.includes('/cancel/')).map(item => `${item.method} ${item.path}`), [`POST /api/threads/${thread.id}/cancel/${first.id}`]);
    assert.deepEqual(native.queues.get(thread.id)!.activeInvocations, []);
    assert.deepEqual(await (await call(first.name)).json(), { supported: true, installed: true, on: false, permissions: 'granted', others: [second.name] });
    // The other cat's turn never goes away: said with its name, and nobody has the computer.
    native.queues.set((await bridge.direct(second)).id, { queue: [], activeInvocations: [{ catId: second.id, invocationId: 'inv-2' }] });
    native.cancelEndsAfterReads = Infinity; bridge.cancelPatience = 400;
    const refusal = await call(first.name, 'PUT', { enabled: true, confirmOff: [second.name] });
    assert.equal(refusal.status, 502);
    const told = await refusal.json();
    assert.equal(told.code, 'computer_other_running'); assert.match(told.error, new RegExp(`^「${second.name}」的已经关掉`));
    assert.equal((await (await call(first.name)).json()).on, false); assert.equal((await (await call(second.name)).json()).on, false);
  } finally { server.close(); await end(); }
});

test('a driver that moved is pointed at again without changing who is on', async () => {
  const { native, driver, computer, on } = setup();
  await computer.set(a, true);
  driver.server = { ...real, command: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver' };
  assert.equal((await computer.set(a, true)).on, true);
  assert.equal(native.capabilities[0]?.mcpServer.command, '/Applications/CuaDriver.app/Contents/MacOS/cua-driver');
  assert.deepEqual(on(), ['cat-a']);
  assert.deepEqual(native.capabilities[0]?.blockedCats, ['cat-b', 'cat-c']);
});

test('two switches at once register once, and the later one has the computer', async () => {
  const { native, computer, on } = setup();
  const [first, second] = await Promise.all([computer.set(a, true), computer.set(b, true, ['猫甲'])]);
  assert.equal(first.on && second.on, true);
  assert.equal(native.calls.filter(call => call.body?.command === '/usr/bin/true').length, 1);
  assert.deepEqual(on(), ['cat-b']);
  // Without confirming the earlier cat, a concurrent second switch is refused (409) before changing anything.
  const concurrent = setup();
  const [one, two] = await Promise.all([
    concurrent.computer.set(a, true),
    concurrent.computer.set(b, true).catch(error => error),
  ]);
  assert.equal(one.on, true);
  assert.equal(two instanceof ApiError && two.status === 409 && two.code === 'computer_confirm_changed', true);
  assert.deepEqual((two as ApiError).details, { supported: true, installed: true, on: false, permissions: 'granted', others: ['猫甲'] });
  assert.deepEqual(concurrent.on(), ['cat-a']);
});

test('a new cat is blocked before it exists whenever the entry is there, also while every cat is off', async () => {
  const { native, bridge, patches, end } = app();
  try {
    // No entry at all: nothing to do, nothing said.
    const first = await bridge.createBot({ name: '新猫一' });
    assert.equal(bridge.creationNotice(first), undefined); assert.deepEqual(patches(), []);
    // One cat on: the new cat's id goes on the block list first, and only then is the cat made.
    await bridge.computer.set(native.cats[0]!, true);
    native.calls.length = 0;
    const second = await bridge.createBot({ name: '新猫二' });
    const order = native.calls.filter(call => call.method !== 'GET' && (call.path === '/api/capabilities' || call.path === '/api/cats')).map(call => `${call.method} ${call.path}`);
    assert.deepEqual(order, ['PATCH /api/capabilities', 'POST /api/cats']);
    assert.deepEqual(patches(), [`cat=${second.id}:false`]);
    assert.equal((await bridge.computer.view(second)).on, false); assert.equal(bridge.creationNotice(second), undefined);
    // Every cat off: the engine would block the new cat itself, and it is blocked first all the same (see the late creation below).
    await bridge.computer.set(native.cats[0]!, false);
    native.calls.length = 0;
    const third = await bridge.createBot({ name: '新猫三' });
    assert.equal((await bridge.computer.view(third)).on, false); assert.deepEqual(patches(), [`cat=${third.id}:false`]);
  } finally { await end(); }
});

test('the block cannot be confirmed: no cat is made', async () => {
  const { native, bridge, end } = app();
  try {
    await bridge.computer.set(native.cats[0]!, true);
    for (const failure of ['PATCH:cat', 'GET /api/capabilities']) {
      native.capabilityFailures.clear(); native.capabilityFailures.add(failure); native.calls.length = 0;
      await refused(bridge.createBot({ name: '不该有的猫' }), 503, 'computer_unconfirmed');
      assert.equal(native.calls.some(call => call.path === '/api/cats' && call.method === 'POST'), false, failure);
      assert.equal(native.cats.some(known => known.name === '不该有的猫'), false);
    }
  } finally { await end(); }
});

test('a creation whose answer is lost, or whose later step fails, still leaves the cat without the computer', async () => {
  const { native, bridge, runtime, end } = app();
  try {
    await bridge.computer.set(native.cats[0]!, true);
    // The engine made the cat; this app never got the answer.
    native.lostAnswers.add('POST /api/cats');
    await refused(bridge.createBot({ name: '失联猫' }), 503);
    native.lostAnswers.clear();
    const lost = native.cats.find(known => known.name === '失联猫')!;
    assert.ok(lost, 'it exists in the engine');
    assert.equal((await bridge.computer.view(lost)).on, false, 'and it was blocked before it existed');
    // The engine made the cat; saving this app's own presentation data then failed.
    const save = runtime.store.save.bind(runtime.store);
    runtime.store.save = () => { throw new Error('ENOSPC'); };
    await assert.rejects(bridge.createBot({ name: '存盘失败猫' }));
    runtime.store.save = save;
    const unsaved = native.cats.find(known => known.name === '存盘失败猫')!;
    assert.equal((await bridge.computer.view(unsaved)).on, false);
  } finally { await end(); }
});

test('a creation that reaches the engine late does not start with the computer, whatever was switched meanwhile', async () => {
  // The entry exists and every cat is off: the creation's request times out here, the owner switches a cat on, then the engine makes the cat.
  const { native, bridge, end } = app();
  try {
    await bridge.computer.set(native.cats[0]!, true); await bridge.computer.set(native.cats[0]!, false);
    let release!: () => void;
    native.catHold = { release: new Promise<void>(done => { release = done; }) };
    await refused(bridge.createBot({ name: '迟到猫' }), 503);
    await bridge.computer.set(native.cats[0]!, true);
    release(); await settle();
    const late = native.cats.find(known => known.name === '迟到猫')!;
    assert.ok(late); assert.equal((await bridge.computer.view(late)).on, false);
  } finally { await end(); }
  // No entry yet: the same late creation, and the entry is registered for the first time meanwhile.
  const fresh = app();
  try {
    let release!: () => void;
    fresh.native.catHold = { release: new Promise<void>(done => { release = done; }) };
    await refused(fresh.bridge.createBot({ name: '迟到猫' }), 503);
    assert.equal((await fresh.bridge.computer.set(fresh.native.cats[0]!, true)).on, true);
    release(); await settle();
    const late = fresh.native.cats.find(known => known.name === '迟到猫')!;
    assert.ok(late); assert.equal((await fresh.bridge.computer.view(late)).on, false);
    assert.equal((await fresh.bridge.computer.view(fresh.native.cats[1]!)).on, false);
  } finally { await fresh.end(); }
  // A placeholder left by a registration that broke off: the new cat's id is blocked on it, the creation is late, and the
  // registration that follows writes the block list anew — the id that is no cat yet must still be on it.
  const leftover = app();
  try {
    leftover.native.capabilities.push({ id: 'computer', type: 'mcp', source: 'external', enabled: true, mcpServer: { transport: 'stdio', command: '/usr/bin/true', args: [] } });
    let release!: () => void;
    leftover.native.catHold = { release: new Promise<void>(done => { release = done; }) };
    await refused(leftover.bridge.createBot({ name: '迟到猫' }), 503);
    assert.equal(leftover.native.capabilities[0]!.blockedCats?.length, 1, 'blocked before it exists');
    assert.equal((await leftover.bridge.computer.set(leftover.native.cats[0]!, true)).on, true);
    release(); await settle();
    const late = leftover.native.cats.find(known => known.name === '迟到猫')!;
    assert.ok(late); assert.equal((await leftover.bridge.computer.view(late)).on, false);
  } finally { await leftover.end(); }
});

test('whether the cat already exists is asked inside the lock, after the switches before it', async () => {
  const { native, computer } = setup();
  await computer.set(a, true);
  // A switch is under way; the creation request queues behind it. By the time its turn comes the cat exists and the owner has it on.
  const made = cat('cat-new', '新来的');
  const switching = computer.set(b, true, ['猫甲']).then(() => { native.cats.push(structuredClone(made)); });
  native.calls.length = 0;
  const guarded = computer.guard('cat-new', async () => native.cats.some(known => known.id === 'cat-new'), async () => ({ cat: made }));
  await switching;
  assert.deepEqual(await guarded, { made: { cat: made } });
  assert.equal(native.calls.some(call => call.method === 'PATCH' && call.body?.catId === 'cat-new'), false, 'an existing cat is not touched');
  assert.equal((await computer.view(made)).on, true);
});

test('a repeated creation request leaves the cat as the owner has it now', async () => {
  const first = app();
  const key = randomUUID();
  try {
    await first.bridge.computer.set(first.native.cats[0]!, true);
    const made = await first.bridge.createBot({ name: '团子', simple: { face: 'maine-coon' }, idempotencyKey: key });
    assert.equal((await first.bridge.computer.view(made)).on, false);
    // The owner turns it on; later the same request arrives again at a Bot that was restarted (nothing remembered).
    await first.bridge.computer.set(made, true, [first.native.cats[0]!.name]);
    const restarted = createApp({ native: first.native, dataFile: join(first.dir, 'presentation.json'), workspace: join(first.dir, 'workspace'), computer: first.driver });
    first.native.calls.length = 0;
    const again = await restarted.bridge.createBot({ name: '团子', simple: { face: 'maine-coon' }, idempotencyKey: key });
    assert.equal(again.id, made.id);
    assert.deepEqual(first.patches(), [], 'no switch was written');
    assert.equal((await restarted.bridge.computer.view(again)).on, true);
    await restarted.close();
  } finally { await first.end(); }
});

test('the cat a template makes is named after the request key in the adapter, so it can be blocked first', async () => {
  const { native, bridge, end } = app();
  try {
    await bridge.computer.set(native.cats[0]!, true);
    const key = randomUUID();
    const expected = `bot-${createHash('sha256').update(key).digest('hex').slice(0, 24)}`;
    assert.equal(expected.length, 28);
    const made = await bridge.createBot({
      name: '模板阻断测试',
      idempotencyKey: key,
      catConfig: { runtimeId: 'codex', breed: { mode: 'explicit', breedId: 'maine-coon' }, model: { mode: 'inherit' }, effort: { mode: 'inherit' }, portrait: { roleDescription: '检查电脑默认阻断' } },
    });
    assert.equal(made.id, expected);
    assert.equal((await bridge.computer.view(made)).on, false);
  } finally { await end(); }
});

test('when the made cat still has the computer, each creation\'s own answer says so', async () => {
  const { native, bridge, end } = app();
  try {
    await bridge.computer.set(native.cats[0]!, true);
    // The block is confirmed, the cat is made — and the engine hands it the computer all the same.
    const request = native.request.bind(native);
    native.request = (async (path: string, options: any = {}) => {
      const result = await request(path, options);
      if (path === '/api/cats' && options.method === 'POST') { native.capabilities[0]!.blockedCats = native.capabilities[0]!.blockedCats!.filter(id => id !== options.body.catId); native.capabilityFailures.add('PATCH:cat'); }
      return result;
    }) as typeof native.request;
    const [one, two] = await Promise.all([bridge.createBot({ name: '并发一' }), bridge.createBot({ name: '并发二' }).catch(error => error)]);
    assert.match(bridge.creationNotice(one) ?? '', /它现在可以用这台电脑/);
    assert.equal(bridge.creationNotice(one), undefined, 'said once');
    assert.equal(two instanceof ApiError && two.code === 'computer_unconfirmed', true, 'the second was refused before any cat was made: the block could no longer be written');
  } finally { await end(); }
});

test('the routes: GET reads, PUT switches and answers with the view; a creation carries the notice', async () => {
  const { native, driver, runtime, end } = app();
  const server = runtime.app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const call = (path: string, method = 'GET', body?: unknown) => fetch(`http://127.0.0.1:${address.port}/xbot-api${path}`, {
    method, ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  try {
    const page = `/bots/${encodeURIComponent('猫甲')}/computer`;
    assert.deepEqual(await (await call(page)).json(), { supported: true, installed: true, on: false, permissions: 'granted' });
    assert.deepEqual(await (await call(page, 'PUT', { enabled: true })).json(), { supported: true, installed: true, on: true, permissions: 'granted' });
    assert.equal((await call(page, 'PUT', { enabled: 'yes' })).status, 400);
    assert.equal((await call(page, 'PUT', { enabled: true, app: 'x' })).status, 400);
    assert.equal((await call(`/bots/${encodeURIComponent('没有这只')}/computer`)).status, 404);
    driver.server = undefined;
    const absent = await call(`/bots/${encodeURIComponent('猫乙')}/computer`, 'PUT', { enabled: true });
    assert.equal(absent.status, 422); assert.equal((await absent.json()).code, 'computer_absent');
    const made = await call('/bots', 'POST', { name: '新猫' });
    assert.equal(made.status, 201); assert.equal((await made.json()).notice, undefined);
    native.capabilityFailures.add('PATCH:cat');
    const refusedCreation = await call('/bots', 'POST', { name: '又一只' });
    assert.equal(refusedCreation.status, 503); assert.equal((await refusedCreation.json()).code, 'computer_unconfirmed');
  } finally { server.close(); await end(); }
});

test('turning the computer off ends the turn the cat is in the middle of, by native cancellation', async () => {
  const { native, bridge, end } = app();
  try {
    const cat = native.cats[0]!, thread = await bridge.direct(cat);
    await bridge.computer.set(cat, true);
    const running = () => native.queues.set(thread.id, { queue: [], activeInvocations: [{ catId: cat.id, invocationId: 'inv-1' }, { catId: 'cat-b', invocationId: 'inv-2' }] });
    const listed = () => native.queues.get(thread.id)!.activeInvocations.map((run: any) => run.catId);
    bridge.cancelPatience = 1500; native.cancelEndsAfterReads = 0;
    running(); native.calls.length = 0;
    assert.equal((await bridge.computer.set(cat, false)).on, false);
    assert.deepEqual(native.calls.filter(call => call.path.includes('/cancel/')).map(call => `${call.method} ${call.path}`), [`POST /api/threads/${thread.id}/cancel/${cat.id}`]);
    assert.deepEqual(listed(), ['cat-b'], 'the turn is gone from the queue; another cat\'s turn in the same conversation is not touched');
    // The engine takes the cancellation and needs a moment to clean up: the answer waits until the turn is gone.
    await bridge.computer.set(cat, true); running(); native.cancelEndsAfterReads = 2;
    assert.equal((await bridge.computer.set(cat, false)).on, false);
    assert.deepEqual(listed(), ['cat-b']);
    // The turn never goes away: off in the registry, and said to be still running.
    await bridge.computer.set(cat, true); running(); native.cancelEndsAfterReads = Infinity; bridge.cancelPatience = 400;
    await refused(bridge.computer.set(cat, false), 502, 'computer_still_running');
    assert.equal((await bridge.computer.view(cat)).on, false); assert.deepEqual(listed(), [cat.id, 'cat-b']);
    // The engine answers that it cancelled nothing.
    await bridge.computer.set(cat, true); running(); native.cancelEndsAfterReads = 0; native.cancelAnswer = { ok: true, cancelled: false };
    await refused(bridge.computer.set(cat, false), 502, 'computer_still_running');
    // Idle: nothing is cancelled.
    native.cancelAnswer = { ok: true, cancelled: true };
    native.queues.delete(thread.id); await bridge.computer.set(cat, true); native.calls.length = 0;
    await bridge.computer.set(cat, false);
    assert.equal(native.calls.some(call => call.path.includes('/cancel/')), false);
  } finally { await end(); }
});

test('a cat that may be using the computer is not deleted in the middle of a turn, and nothing is changed for it', async () => {
  const { native, bridge, runtime, end } = app([a, b, c]);
  const server = runtime.app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/xbot-api`;
  const call = (name: string, method = 'GET', body?: unknown) => fetch(`${base}/bots/${encodeURIComponent(name)}/computer`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const remove = (name: string) => fetch(`${base}/bots/${encodeURIComponent(name)}`, { method: 'DELETE' });
  const did = () => native.calls.filter(item => item.path.includes('/cancel/') || (item.method !== 'GET' && (item.path.startsWith('/api/cats/') || item.path.startsWith('/api/capabilities')))).map(item => `${item.method} ${item.path}`);
  const refusal = { error: '它这一轮可能还在用这台电脑，所以没有删除。等它做完，或在它的对话里点停止，然后再删一次。', code: 'computer_still_running' };
  try {
    const [first, second, third] = [native.cats[0]!, native.cats[1]!, native.cats[2]!];
    const thread = await bridge.direct(first), other = await bridge.direct(third);
    assert.equal((await (await call(first.name, 'PUT', { enabled: true })).json()).on, true);
    // A cat that does not have it is deleted as before, also in the middle of a turn: nothing about the computer is asked of the engine.
    native.queues.set(other.id, { queue: [], activeInvocations: [{ catId: third.id, invocationId: 'inv-3' }] });
    native.calls.length = 0;
    assert.equal((await remove(third.name)).status, 200);
    assert.deepEqual(did(), [`DELETE /api/cats/${third.id}`]);
    // 猫甲 has the computer and is in the middle of a turn: not deleted, and nothing is changed for it — not switched off, not stopped.
    native.queues.set(thread.id, { queue: [], activeInvocations: [{ catId: first.id, invocationId: 'inv-1' }] });
    native.calls.length = 0;
    const kept = await remove(first.name);
    assert.equal(kept.status, 409); assert.deepEqual(await kept.json(), refusal);
    assert.deepEqual(did(), []);
    assert.equal(native.cats.some(known => known.id === first.id), true); assert.equal(bridge.store.state.bots[first.id]?.activeThreadId, thread.id);
    assert.equal((await (await call(first.name)).json()).on, true);
    assert.equal(native.queues.get(thread.id)!.activeInvocations.length, 1);
    // Its switch turned off with that turn not going away: off, and still not deleted — the turn started with the tools.
    native.cancelEndsAfterReads = Infinity; bridge.cancelPatience = 400;
    const off = await call(first.name, 'PUT', { enabled: false });
    assert.equal(off.status, 502); assert.equal((await off.json()).code, 'computer_still_running');
    assert.equal((await (await call(first.name)).json()).on, false);
    const still = await remove(first.name);
    assert.equal(still.status, 409); assert.deepEqual(await still.json(), refusal);
    const secondView = await (await call(second.name)).json();
    assert.equal(secondView.others, undefined, 'already off in registry');
    assert.deepEqual(secondView.lingering, [first.name], 'another cat is told of its lingering turn meanwhile');
    // The turn is over: deleted, and the next cat has the computer to itself.
    native.queues.get(thread.id)!.activeInvocations = [];
    native.calls.length = 0;
    assert.equal((await remove(first.name)).status, 200);
    assert.deepEqual(did(), [`DELETE /api/cats/${first.id}`]);
    assert.equal(native.cats.some(known => known.id === first.id), false); assert.equal(bridge.store.state.bots[first.id], undefined);
    assert.deepEqual(await (await call(second.name, 'PUT', { enabled: true })).json(), { supported: true, installed: true, on: true, permissions: 'granted' });
  } finally { server.close(); await end(); }
});

test('deleting a cat: one that never had the computer is not looked at; a turn that began during the deletion is asked to end', async () => {
  const { native, computer, ended, stopping } = setup();
  const looks: string[] = [], request = native.request.bind(native);
  // No entry: nobody has it, and nothing is looked at.
  assert.equal(await computer.retire(a, async () => 'gone'), 'gone'); assert.deepEqual(ended, []);
  await computer.set(a, true);
  // 猫乙 does not have it: deleted without a look at its turns (the stub would say it is in the middle of one).
  stopping.failed = 1;
  assert.equal(await computer.retire(b, async () => 'gone'), 'gone'); assert.deepEqual(ended, []);
  // 猫甲 has it and is in the middle of a turn: the deletion is not even sent.
  let sent = 0;
  await refused(computer.retire(a, async () => { sent++; }), 409, 'computer_still_running');
  assert.equal(sent, 0); assert.deepEqual(ended, [], 'nothing was ended either');
  // Idle when looked at: deleted; whatever began meanwhile is asked to end, after the deletion.
  stopping.failed = 0;
  native.request = (async (path: string, options: any = {}) => { looks.push(`${options.method ?? 'GET'} ${path}`); return request(path, options); }) as typeof native.request;
  const steps: string[] = [];
  assert.equal(await computer.retire(a, async () => { steps.push(`deleted after ${ended.length} stops`); return 'gone'; }), 'gone');
  assert.deepEqual(steps, ['deleted after 0 stops']); assert.deepEqual(ended, ['cat-a']);
  assert.equal(looks.some(step => !step.startsWith('GET ')), false, 'the registry is only read');
  // The registry unread: the cat may have it, so the same care is taken.
  native.capabilityFailures.add('GET /api/capabilities'); stopping.failed = 1;
  await refused(computer.retire(c, async () => { sent++; }), 409, 'computer_still_running'); assert.equal(sent, 0);
  stopping.failed = 0; ended.length = 0;
  assert.equal(await computer.retire(c, async () => 'gone'), 'gone'); assert.deepEqual(ended, ['cat-c']);
});

test('a cat deleted while the computer is being taken from it: the hand-over finds its turn first, the deletion waits', async () => {
  const { native, bridge, runtime, end } = app([a, b]);
  const server = runtime.app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/xbot-api`;
  try {
    const [first, second] = [native.cats[0]!, native.cats[1]!], thread = await bridge.direct(first);
    const put = (name: string, confirmOff?: string[]) => fetch(`${base}/bots/${encodeURIComponent(name)}/computer`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true, ...(confirmOff ? { confirmOff } : {}) }) });
    assert.equal((await (await put(first.name)).json()).on, true);
    native.queues.set(thread.id, { queue: [], activeInvocations: [{ catId: first.id, invocationId: 'inv-1' }] });
    // The turn takes a few looks to leave the queue: the deletion arrives while the hand-over is waiting for it.
    native.cancelEndsAfterReads = 3; bridge.cancelPatience = 3000; native.calls.length = 0;
    const turning = put(second.name, [first.name]);
    for (let tries = 0; tries < 200 && !native.calls.some(item => item.path.includes('/cancel/')); tries++) await settle();
    const removing = fetch(`${base}/bots/${encodeURIComponent(first.name)}`, { method: 'DELETE' });
    assert.deepEqual(await (await turning).json(), { supported: true, installed: true, on: true, permissions: 'granted' });
    assert.equal((await removing).status, 200);
    const steps = native.calls.filter(item => item.path.includes('/cancel/') || (item.method === 'DELETE' && item.path.startsWith('/api/cats/'))
      || (item.method === 'PATCH' && item.path === '/api/capabilities' && item.body.catId === second.id && item.body.enabled === true))
      .map(item => item.path.includes('/cancel/') ? 'cancel first' : item.method === 'DELETE' ? 'delete first' : 'second on');
    assert.deepEqual(steps, ['cancel first', 'second on', 'delete first']);
    assert.deepEqual(native.queues.get(thread.id)!.activeInvocations, [], 'the turn that had the tools was ended, not left behind');
  } finally { server.close(); await end(); }
});

test('only the driver\'s own signed build is accepted, by an absolute real path', async () => {
  assert.equal(driverRequirement, 'identifier "com.trycua.driver" and anchor apple generic and certificate leaf[subject.OU] = "YCK386LBJ7"');
  const dir = mkdtempSync(join(tmpdir(), 'bot-driver-'));
  try {
    // A relative place is not looked at; an empty tools directory has no driver; another system has none at all.
    assert.equal(await cuaDriver(dir, { BOT_COMPUTER_DRIVER_APP: 'tools/CuaDriver.app', HOME: dir }, 'darwin').locate(true).then(found => found === undefined || !found.command.startsWith('tools/')), true);
    assert.equal(cuaDriver(dir, {}, 'linux').supported, false);
    assert.equal(await cuaDriver(dir, {}, 'linux').locate(), undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the pinned driver: the lock names one release by checksum, and the installer installs nothing it cannot verify', { skip: process.platform !== 'darwin' }, () => {
  const lock = JSON.parse(readFileSync(new URL('../computer-driver.lock.json', import.meta.url), 'utf8'));
  assert.match(lock.darwin.sha256, /^[0-9a-f]{64}$/); assert.match(lock.tag, /^cua-driver-rs-v\d+\.\d+\.\d+$/);
  assert.equal(lock.tag.endsWith(lock.version), true); assert.equal(lock.darwin.asset.includes(lock.version), true);
  // The adapter accepts the same identity the installer pins.
  assert.equal(driverRequirement.includes(`identifier "${lock.bundleId}"`) && driverRequirement.includes(`"${lock.teamIdentifier}"`), true);
  const dir = mkdtempSync(join(tmpdir(), 'bot-driver-'));
  const install = (...args: string[]) => spawnSync(process.execPath, [new URL('../scripts/install-computer-driver.mjs', import.meta.url).pathname, ...args],
    { encoding: 'utf8', env: { ...process.env, BOT_DATA_DIR: dir } });
  try {
    const check = install('--check');
    assert.equal(check.status, 1); assert.match(check.stdout, /还没有安装/);
    writeFileSync(join(dir, 'fake.tar.gz'), 'not the driver');
    const wrong = install('--from', join(dir, 'fake.tar.gz'));
    assert.equal(wrong.status, 1); assert.match(wrong.stderr, /没有安装/);
    assert.equal(existsSync(join(dir, 'tools', 'CuaDriver.app')), false);
    assert.deepEqual(readdirSync(join(dir, 'tools')), [], 'nothing is left behind');
    // `--from` with no file is a mistake, not a reason to download.
    for (const args of [['--from'], ['--from', '--check']]) { const bare = install(...args); assert.equal(bare.status, 1, args.join(' ')); assert.match(bare.stderr, /--from/); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('server-enforced confirmOff (T-22) and separated others/lingering view & copy (T-23)', async () => {
  // 1. Another cat is switched on: omitted or empty confirmOff is refused (409) BEFORE touching registry or cancelling turns.
  const { native, driver, computer, writes, on, ended, stopping } = setup();
  await computer.set(a, true);
  native.calls.length = 0; ended.length = 0;
  for (const bad of [undefined, [] as string[], ['猫丙']]) {
    let caught: unknown;
    try { await computer.set(b, true, bad); } catch (err) { caught = err; }
    assert.ok(caught instanceof ApiError && caught.status === 409 && caught.code === 'computer_confirm_changed');
    assert.equal(caught.message, '现在「猫甲」正用着这台电脑，请再确认一次。');
    assert.deepEqual(caught.details, { supported: true, installed: true, on: false, permissions: 'granted', others: ['猫甲'] });
    assert.deepEqual(writes(), [], 'nothing written to registry');
    assert.deepEqual(ended, [], 'nothing cancelled');
    assert.deepEqual(on(), ['cat-a']);
  }

  // 2. Only a lingering cat (already off in registry, turn still going): view separates `lingering`, 409 says it truthfully without claiming its switch is on or asserting a turn is definitely running when queue reads fail.
  stopping.failed = 1;
  await refused(computer.set(a, false), 502, 'computer_still_running');
  native.calls.length = 0; ended.length = 0;
  assert.deepEqual(await computer.view(b), { supported: true, installed: true, on: false, permissions: 'granted', lingering: ['猫甲'] });
  let lingeringRefusal: unknown;
  try { await computer.set(b, true, []); } catch (err) { lingeringRefusal = err; }
  assert.ok(lingeringRefusal instanceof ApiError && lingeringRefusal.status === 409 && lingeringRefusal.code === 'computer_confirm_changed');
  assert.equal(lingeringRefusal.message, '「猫甲」的已经关掉，但还没确认已经停下；打开后会先停下，请再确认一次。');
  assert.deepEqual(lingeringRefusal.details, { supported: true, installed: true, on: false, permissions: 'granted', lingering: ['猫甲'] });
  assert.deepEqual(writes(), []);
  assert.deepEqual(ended, [], 'did not cancel unconfirmed lingering turn');

  // 3. Both switched-on (`others`) and already-off lingering (`lingering`) present at once.
  stopping.failed = 0;
  await computer.set(c, true, ['猫甲']); // clears cat-a (now idle), turns cat-c on
  stopping.failed = 1;
  await refused(computer.set(c, false), 502, 'computer_still_running'); // cat-c is now lingering
  native.capabilities[0]!.blockedCats = native.capabilities[0]!.blockedCats!.filter(id => id !== 'cat-a'); // cat-a is on externally
  const bothView = await computer.view(b);
  assert.deepEqual(bothView, { supported: true, installed: true, on: false, permissions: 'granted', others: ['猫甲'], lingering: ['猫丙'] });
  native.calls.length = 0; ended.length = 0;
  let bothRefusal: unknown;
  try { await computer.set(b, true, ['猫甲']); } catch (err) { bothRefusal = err; }
  assert.ok(bothRefusal instanceof ApiError && bothRefusal.status === 409 && bothRefusal.code === 'computer_confirm_changed');
  assert.equal(bothRefusal.message, '现在「猫甲」正用着这台电脑，「猫丙」的已经关掉且还没确认停下，请再确认一次。');
  assert.deepEqual(bothRefusal.details, bothView);
  assert.deepEqual(writes(), []);
  assert.deepEqual(ended, []);
  // Confirming both lets it proceed once turns end.
  let cFailsStop = true;
  const bothEnded: string[] = [];
  const activeBoth = new Computer(native, driver, async (known, look) => {
    if (look) return { stopped: 0, failed: known.id === 'cat-c' ? 1 : 0 };
    if (cFailsStop && known.id === 'cat-c') { cFailsStop = false; return { stopped: 0, failed: 1 }; }
    bothEnded.push(known.id); return { stopped: 1, failed: 0 };
  }, 0, async ids => ids.map(id => native.cats.find(known => known.id === id)?.name ?? ''));
  await refused(activeBoth.set(c, false), 502, 'computer_still_running');
  native.capabilities[0]!.blockedCats = native.capabilities[0]!.blockedCats!.filter(id => id !== 'cat-a'); // cat-a on externally
  assert.equal((await activeBoth.set(b, true, ['猫甲', '猫丙'])).on, true);
  assert.deepEqual(on(), ['cat-b']);
  assert.deepEqual(bothEnded.sort(), ['cat-a', 'cat-c']);
  // Keep original `computer` synced for step 4.
  stopping.failed = 0;
  await computer.set(b, true, ['猫甲']);

  // 3b. Regression (Codex Finding 1): an idle lingering cat that starts a new turn right after `affected()` saw idle must NOT be cancelled unconfirmed.
  const raceNative = new NativeFixture(); raceNative.cats = structuredClone([a, b]);
  let raceRunning = false, raceCannotStop = false, startAfterLook = false;
  const raceStopped: string[] = [];
  const raceComp = new Computer(raceNative, driver, async (known, look) => {
    if (look) {
      const seen = raceRunning;
      if (startAfterLook) { startAfterLook = false; queueMicrotask(() => { raceRunning = true; }); }
      return { stopped: 0, failed: seen ? 1 : 0 };
    }
    if (raceCannotStop) return { stopped: 0, failed: 1 };
    if (raceRunning) { raceStopped.push(known.id); raceRunning = false; }
    return { stopped: 1, failed: 0 };
  }, 0, async ids => ids.map(id => raceNative.cats.find(known => known.id === id)?.name ?? ''));
  await raceComp.set(a, true); raceRunning = true; raceCannotStop = true;
  await refused(raceComp.set(a, false), 502, 'computer_still_running');
  raceRunning = false; raceCannotStop = false;
  assert.equal((await raceComp.view(b)).lingering, undefined);
  startAfterLook = true;
  assert.equal((await raceComp.set(b, true, [])).on, true);
  assert.deepEqual(raceStopped, [], 'new turn started after affected() saw idle was NOT cancelled unconfirmed');

  // 3c. Regression (Codex Round 2): driver move triggers reinstall, during which an external client enables cat-c; recheck refuses 409 without cancelling cat-a or cat-c.
  const moveNative = new NativeFixture(); moveNative.cats = structuredClone([a, b, c]);
  const moveDriver = new Driver();
  const moveEnded: string[] = [];
  const moveComp = new Computer(moveNative, moveDriver, async (known, look) => {
    if (!look) moveEnded.push(known.id);
    return { stopped: look ? 0 : 1, failed: 0 };
  }, 0, async ids => ids.map(id => moveNative.cats.find(known => known.id === id)?.name ?? ''));
  await moveComp.set(a, true);
  moveDriver.server = { ...real, command: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver' };
  const origReq = moveNative.request.bind(moveNative);
  let signalInstall!: () => void, finishInstall!: () => void;
  const installSeen = new Promise<void>(done => { signalInstall = done; });
  const installRelease = new Promise<void>(done => { finishInstall = done; });
  moveNative.request = (async (path: string, options: any = {}) => {
    const res = await origReq(path, options);
    if (path === '/api/capabilities/mcp/install' && options.body?.command === moveDriver.server?.command) { signalInstall(); await installRelease; }
    return res;
  }) as typeof moveNative.request;
  const moving = moveComp.set(b, true, ['猫甲']).catch(error => error);
  await installSeen;
  await origReq('/api/capabilities', { method: 'PATCH', body: { capabilityId: 'computer', capabilityType: 'mcp', source: 'external', scope: 'cat', catId: 'cat-c', enabled: true } });
  finishInstall();
  const moveRefusal = await moving;
  assert.ok(moveRefusal instanceof ApiError && moveRefusal.status === 409 && moveRefusal.code === 'computer_confirm_changed');
  assert.deepEqual((moveRefusal.details as { others?: string[] }).others, ['猫甲', '猫丙']);
  assert.deepEqual(moveEnded, [], 'neither cat-a nor cat-c was cancelled');
  assert.deepEqual(moveNative.capabilities[0]?.blockedCats, ['cat-b']);

  // 4. Extra confirmed cat (already off/stopped before PUT arrives) is allowed; renamed cat is refused with the fresh name.
  assert.equal((await computer.set(a, true, ['猫乙', '猫丙'])).on, true);
  native.cats[0]!.name = '大猫甲';
  let renamedRefusal: unknown;
  try { await computer.set(b, true, ['猫甲']); } catch (err) { renamedRefusal = err; }
  assert.ok(renamedRefusal instanceof ApiError && renamedRefusal.status === 409 && renamedRefusal.code === 'computer_confirm_changed');
  assert.deepEqual((renamedRefusal.details as { others?: string[] }).others, ['大猫甲']);

  // 5. Unnamed cats match one-for-one: confirming one unnamed cat rejects when two are present.
  const nameless = new Computer(native, driver, async () => ({ stopped: 1, failed: 0 }), 0);
  native.capabilities[0]!.blockedCats = ['cat-b']; // cat-a and cat-c are on
  let twoUnnamed: unknown;
  try { await nameless.set(b, true, ['']); } catch (err) { twoUnnamed = err; }
  assert.ok(twoUnnamed instanceof ApiError && twoUnnamed.status === 409 && twoUnnamed.code === 'computer_confirm_changed');
  assert.equal(twoUnnamed.message, '现在另外几只猫正用着这台电脑，请再确认一次。');
  assert.equal((await nameless.set(b, true, ['', ''])).on, true);

  // 6. No entry in registry yet, but a lingering cat is busy: 409 BEFORE registering placeholder.
  const orphan = setup();
  await orphan.computer.set(a, true);
  orphan.stopping.failed = 1;
  await refused(orphan.computer.set(a, false), 502, 'computer_still_running');
  orphan.native.capabilities.length = 0; // removed externally
  orphan.native.calls.length = 0; orphan.ended.length = 0;
  let orphanRefusal: unknown;
  try { await orphan.computer.set(b, true, []); } catch (err) { orphanRefusal = err; }
  assert.ok(orphanRefusal instanceof ApiError && orphanRefusal.status === 409 && orphanRefusal.code === 'computer_confirm_changed');
  assert.deepEqual(orphan.writes(), [], 'did not register entry on 409');
  assert.equal(orphan.native.capabilities.length, 0);

  // 7. HTTP route: schema validation & 409 response body carries fresh ComputerView in `details`.
  const { native: appNative, bridge, runtime, end } = app([a, b, c]);
  const server = runtime.app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/xbot-api`;
  const call = (name: string, method = 'GET', body?: unknown) => fetch(`${base}/bots/${encodeURIComponent(name)}/computer`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  try {
    const [first, second] = [appNative.cats[0]!, appNative.cats[1]!];
    assert.equal((await call(first.name, 'PUT', { enabled: true, confirmOff: '猫乙' })).status, 400);
    assert.equal((await (await call(first.name, 'PUT', { enabled: true })).json()).on, true);
    const stalePut = await call(second.name, 'PUT', { enabled: true, confirmOff: [] });
    assert.equal(stalePut.status, 409);
    const body = await stalePut.json();
    assert.equal(body.code, 'computer_confirm_changed');
    assert.equal(body.error, `现在「${first.name}」正用着这台电脑，请再确认一次。`);
    assert.deepEqual(body.details, { supported: true, installed: true, on: false, permissions: 'granted', others: [first.name] });
    // Now put first into lingering via active turn, verify HTTP 409 with lingering in details.
    const thread = await bridge.direct(first);
    appNative.queues.set(thread.id, { queue: [], activeInvocations: [{ catId: first.id, invocationId: 'inv-1' }] });
    appNative.cancelEndsAfterReads = Infinity; bridge.cancelPatience = 300;
    assert.equal((await call(first.name, 'PUT', { enabled: false })).status, 502);
    const lingeringPut = await call(second.name, 'PUT', { enabled: true });
    assert.equal(lingeringPut.status, 409);
    const lingeringBody = await lingeringPut.json();
    assert.equal(lingeringBody.code, 'computer_confirm_changed');
    assert.equal(lingeringBody.error, `「${first.name}」的已经关掉，但还没确认已经停下；打开后会先停下，请再确认一次。`);
    assert.deepEqual(lingeringBody.details, { supported: true, installed: true, on: false, permissions: 'granted', lingering: [first.name] });
  } finally { server.close(); await end(); }
});
