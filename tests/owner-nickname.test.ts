import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { createApp } from '../server/app.js';
import { ApiError } from '../server/errors.js';
import type { NativeTransport } from '../server/native/types.js';
import { NativeFixture } from './native-fixture.js';

async function startServer(native: NativeTransport, dir: string) {
  const runtime = createApp({ dataFile: join(dir, 'presentation.json'), workspace: dir, native });
  const server = runtime.app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return {
    runtime,
    base: `http://127.0.0.1:${address.port}/xbot-api`,
    close: async () => {
      await runtime.close();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

test('owner nickname: GET/PUT lifecycle, 大当家 legacy rule, field preservation, and /session', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'clowder-owner-nickname-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const native = new NativeFixture();
  native.coCreator = {
    name: 'zhuliuzi',
    nickname: '大当家',
    aliases: ['老板', '老大'],
    mentionPatterns: ['@zhuliuzi', '@boss'],
    timeZone: 'Asia/Shanghai',
    avatar: 'https://example.com/a.png',
    color: { primary: '#112233', secondary: '#ddeeff' },
  };

  const srv = await startServer(native, dir);
  t.after(async () => { await srv.close(); });

  // Legacy '大当家' without nicknameSource === 'user' is treated as unset.
  const initNick = await fetch(`${srv.base}/owner/nickname`);
  assert.equal(initNick.status, 200);
  assert.deepEqual(await initNick.json(), { nickname: '' });

  const initSession = await fetch(`${srv.base}/session`);
  assert.equal(initSession.status, 200);
  const initSessJson = await initSession.json() as any;
  assert.equal(initSessJson.owner_nickname, '');
  assert.equal(initSessJson.owner_name, '你');

  // Set nickname (with surrounding spaces) and confirm all coCreator fields are preserved.
  const putRes = await fetch(`${srv.base}/owner/nickname`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nickname: '  阿狸  ' }),
  });
  assert.equal(putRes.status, 200);
  assert.deepEqual(await putRes.json(), { nickname: '阿狸', owner_name: '阿狸' });

  const patchCall = native.calls.findLast(c => c.path === '/api/config/co-creator' && c.method === 'PATCH');
  assert.ok(patchCall);
  assert.deepEqual(patchCall.body, {
    name: 'zhuliuzi',
    mentionPatterns: ['@zhuliuzi', '@boss'],
    nickname: '阿狸',
  });
  // Optional fields remain preserved in native without resending stale copies.
  assert.deepEqual(native.coCreator.aliases, ['老板', '老大']);
  assert.equal(native.coCreator.timeZone, 'Asia/Shanghai');
  assert.equal(native.coCreator.avatar, 'https://example.com/a.png');
  assert.deepEqual(native.coCreator.color, { primary: '#112233', secondary: '#ddeeff' });
  assert.equal(native.coCreator.nickname, '阿狸');
  assert.equal(native.coCreator.nicknameSource, 'user');

  // Read back via GET /owner/nickname and GET /session.
  assert.deepEqual(await (await fetch(`${srv.base}/owner/nickname`)).json(), { nickname: '阿狸' });
  const sessAfterSet = await (await fetch(`${srv.base}/session`)).json() as any;
  assert.equal(sessAfterSet.owner_nickname, '阿狸');
  assert.equal(sessAfterSet.owner_name, '阿狸');

  // Explicitly setting '大当家' marks nicknameSource: 'user' and stays active.
  const daRes = await fetch(`${srv.base}/owner/nickname`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nickname: '大当家' }),
  });
  assert.equal(daRes.status, 200);
  assert.deepEqual(await daRes.json(), { nickname: '大当家', owner_name: '大当家' });
  assert.deepEqual(await (await fetch(`${srv.base}/owner/nickname`)).json(), { nickname: '大当家' });
  const sessDa = await (await fetch(`${srv.base}/session`)).json() as any;
  assert.equal(sessDa.owner_nickname, '大当家');
  assert.equal(sessDa.owner_name, '大当家');

  // Setting '你' keeps owner_name as '你' while native nickname is '你'.
  const niRes = await fetch(`${srv.base}/owner/nickname`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nickname: '你' }),
  });
  assert.equal(niRes.status, 200);
  assert.deepEqual(await niRes.json(), { nickname: '你', owner_name: '你' });
  assert.deepEqual(await (await fetch(`${srv.base}/owner/nickname`)).json(), { nickname: '你' });

  // Clearing with empty string / whitespace / null sets native nickname to null and restores '你'.
  for (const clearVal of ['', '   ', null]) {
    const clearRes = await fetch(`${srv.base}/owner/nickname`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nickname: clearVal }),
    });
    assert.equal(clearRes.status, 200);
    assert.deepEqual(await clearRes.json(), { nickname: '', owner_name: '你' });
    const lastPatch = native.calls.findLast(c => c.path === '/api/config/co-creator' && c.method === 'PATCH');
    assert.equal(lastPatch?.body.nickname, null);
    assert.equal(native.coCreator.nickname, undefined);
    assert.equal(native.coCreator.nicknameSource, 'user');
    assert.deepEqual(await (await fetch(`${srv.base}/owner/nickname`)).json(), { nickname: '' });
  }
});

test('owner nickname: validation rejects >64 chars, control chars/newlines, and bad payloads without patching native', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'clowder-owner-nickname-val-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const native = new NativeFixture();
  const srv = await startServer(native, dir);
  t.after(async () => { await srv.close(); });

  // Exactly 64 chars is accepted.
  const exact64 = '猫'.repeat(64);
  const ok64 = await fetch(`${srv.base}/owner/nickname`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nickname: ` ${exact64} ` }),
  });
  assert.equal(ok64.status, 200);
  assert.deepEqual(await ok64.json(), { nickname: exact64, owner_name: exact64 });

  const patchCountBefore = native.calls.filter(c => c.path === '/api/config/co-creator').length;

  for (const invalid of ['猫'.repeat(65), 'a\nb', 'ab\n', 'a\rb', 'a\tb', 'a\x00b', 'a\x7fb']) {
    const res = await fetch(`${srv.base}/owner/nickname`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nickname: invalid }),
    });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: '称呼最多 64 个字，且不能换行' });
  }

  for (const badBody of [{}, { nickname: 123 }, { nickname: 'ok', extra: true }]) {
    const res = await fetch(`${srv.base}/owner/nickname`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(badBody),
    });
    assert.equal(res.status, 400);
  }

  assert.equal(native.calls.filter(c => c.path === '/api/config/co-creator').length, patchCountBefore);
});

test('owner nickname: falls back safely on missing coCreator defaults, serializes concurrent writes, and verifies snapshot', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'clowder-owner-nickname-ser-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const events: string[] = [];
  let releaseFirstGet!: () => void;
  const firstGetGate = new Promise<void>(resolve => { releaseFirstGet = resolve; });
  let getCount = 0;
  let state: Record<string, unknown> = { name: '', mentionPatterns: [] };
  let spoofMismatch = false;

  const customNative: NativeTransport = {
    async request<T>(path: string, options: { method?: string; body?: any } = {}): Promise<T> {
      const method = options.method ?? 'GET';
      if (path === '/api/health') return { status: 'ok' } as T;
      if (path === '/api/config' && method === 'GET') {
        const idx = ++getCount;
        events.push(`GET:${idx}:start`);
        if (idx === 1) await firstGetGate;
        events.push(`GET:${idx}:end`);
        return { config: { coCreator: structuredClone(state) } } as T;
      }
      if (path === '/api/config/co-creator' && method === 'PATCH') {
        events.push(`PATCH:${options.body.nickname}`);
        if (spoofMismatch) {
          return { config: { coCreator: { ...options.body, nickname: '别人', nicknameSource: 'user' } } } as T;
        }
        state = {
          ...options.body,
          ...(options.body.nickname === null ? {} : { nickname: options.body.nickname }),
          nicknameSource: 'user',
        };
        if (options.body.nickname === null) delete state.nickname;
        return { config: { coCreator: structuredClone(state) } } as T;
      }
      throw new ApiError(404, 'Not found');
    },
    async subscribe() { return () => {}; },
    async close() {},
  };

  const srv = await startServer(customNative, dir);
  t.after(async () => { await srv.close(); });

  const req1 = fetch(`${srv.base}/owner/nickname`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nickname: '第一只' }),
  });
  // Yield so req1 enters GET /api/config first.
  await new Promise(resolve => setTimeout(resolve, 25));

  const req2 = fetch(`${srv.base}/owner/nickname`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nickname: '第二只' }),
  });
  await new Promise(resolve => setTimeout(resolve, 25));

  // Second write must still be queued behind req1's GET+PATCH.
  assert.deepEqual(events, ['GET:1:start']);

  releaseFirstGet();
  const [res1, res2] = await Promise.all([req1, req2]);
  assert.equal(res1.status, 200);
  assert.equal(res2.status, 200);
  assert.deepEqual(await res1.json(), { nickname: '第一只', owner_name: '第一只' });
  assert.deepEqual(await res2.json(), { nickname: '第二只', owner_name: '第二只' });
  assert.deepEqual(events, ['GET:1:start', 'GET:1:end', 'PATCH:第一只', 'GET:2:start', 'GET:2:end', 'PATCH:第二只']);
  assert.equal(state.name, 'co-creator');
  assert.deepEqual(state.mentionPatterns, ['@co-creator']);

  // Native confirmation mismatch fails truthfully with 502 (both set and clear without config snapshot).
  spoofMismatch = true;
  const mismatchRes = await fetch(`${srv.base}/owner/nickname`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nickname: '阿狸' }),
  });
  assert.equal(mismatchRes.status, 502);

  let dropPatchSnapshot = true;
  const origReq = customNative.request.bind(customNative);
  customNative.request = async <T>(path: string, options: { method?: string; body?: any } = {}): Promise<T> => {
    if (path === '/api/config/co-creator' && options.method === 'PATCH' && dropPatchSnapshot) return {} as T;
    return origReq(path, options);
  };
  const clearUnconfirmed = await fetch(`${srv.base}/owner/nickname`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nickname: null }),
  });
  assert.equal(clearUnconfirmed.status, 502);
  dropPatchSnapshot = false;
});

test('owner nickname: native errors propagate on /owner/nickname while /session stays resilient without /api/config', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'clowder-owner-nickname-err-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  let healthFails = false;
  const minimalNative: NativeTransport = {
    async request<T>(path: string): Promise<T> {
      if (path === '/api/health') {
        if (healthFails) throw new ApiError(503, 'Clowder AI 运行时未连接');
        return { status: 'ok' } as T;
      }
      throw new ApiError(503, 'Clowder AI 运行时未连接');
    },
    async subscribe() { return () => {}; },
    async close() {},
  };

  const srv = await startServer(minimalNative, dir);
  t.after(async () => { await srv.close(); });

  // Minimal mock without /api/config: /session still succeeds with fallback defaults.
  const sessRes = await fetch(`${srv.base}/session`);
  assert.equal(sessRes.status, 200);
  const sess = await sessRes.json() as any;
  assert.equal(sess.owner_nickname, '');
  assert.equal(sess.owner_name, '你');

  // /owner/nickname does NOT swallow native errors.
  const getNick = await fetch(`${srv.base}/owner/nickname`);
  assert.equal(getNick.status, 503);
  const putNick = await fetch(`${srv.base}/owner/nickname`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nickname: '阿狸' }),
  });
  assert.equal(putNick.status, 503);

  // /session still fails when /api/health fails.
  healthFails = true;
  assert.equal((await fetch(`${srv.base}/session`)).status, 503);
});
