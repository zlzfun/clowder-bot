import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { createApp } from '../server/app.js';
import { computeBuildId } from '../server/native/bridge.js';
import { ProductStore } from '../server/product-store.js';
import { NativeFixture } from './native-fixture.js';

async function startServer(opts: { dataFile: string; workspace: string; native?: NativeFixture; buildId?: string }) {
  const native = opts.native ?? new NativeFixture();
  const runtime = createApp({ dataFile: opts.dataFile, workspace: opts.workspace, native, buildId: opts.buildId });
  const server = runtime.app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}/xbot-api`;
  const call = async (path: string, method = 'GET', body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : {} };
  };
  return {
    runtime,
    native,
    base,
    call,
    close: async () => {
      await runtime.close();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

test('T-36 build_id: deterministic across restarts, changes on manifest/version change, falls back when manifest absent, and honors overrides', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'clowder-build-id-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const pkg = join(dir, 'package.json');
  const manifest = join(dir, 'manifest.json');
  writeFileSync(pkg, JSON.stringify({ version: '0.3.0' }));
  writeFileSync(manifest, '{"files":[]}');

  const id1 = computeBuildId({ packagePath: pkg, manifestPath: manifest });
  const id2 = computeBuildId({ packagePath: pkg, manifestPath: manifest });
  assert.match(id1, /^[0-9a-f]{12}$/);
  assert.equal(id1, id2, 'identical assets produce identical build_id');

  writeFileSync(manifest, '{"files":[{"target":"client/public/app.js"}]}');
  const idChangedManifest = computeBuildId({ packagePath: pkg, manifestPath: manifest });
  assert.notEqual(idChangedManifest, id1, 'changing manifest changes build_id');

  writeFileSync(pkg, JSON.stringify({ version: '0.3.1' }));
  const idChangedVersion = computeBuildId({ packagePath: pkg, manifestPath: manifest });
  assert.notEqual(idChangedVersion, idChangedManifest, 'changing package version changes build_id');

  const missingManifest = join(dir, 'missing-manifest.json');
  const idFallback = computeBuildId({ packagePath: pkg, manifestPath: missingManifest });
  assert.match(idFallback, /^[0-9a-f]{12}$/, 'missing manifest falls back cleanly');
  assert.equal(idFallback, computeBuildId({ packagePath: pkg, manifestPath: missingManifest }));

  const prevEnv = process.env.BOT_BUILD_ID;
  process.env.BOT_BUILD_ID = 'env-build-42';
  t.after(() => {
    if (prevEnv === undefined) delete process.env.BOT_BUILD_ID;
    else process.env.BOT_BUILD_ID = prevEnv;
  });
  assert.equal(computeBuildId({ packagePath: pkg, manifestPath: manifest }), 'env-build-42');
  assert.equal(computeBuildId({ buildId: 'opt-build-99', packagePath: pkg, manifestPath: manifest }), 'opt-build-99');

  delete process.env.BOT_BUILD_ID;
  const ws = join(dir, 'workspace');
  mkdirSync(ws);
  const first = await startServer({ dataFile: join(dir, 'p1.json'), workspace: ws });
  const second = await startServer({ dataFile: join(dir, 'p2.json'), workspace: ws });
  t.after(async () => { await first.close(); await second.close(); });

  const [s1, st1, bs1] = await Promise.all([
    first.call('/session'),
    first.call('/status'),
    first.call('/bots/status'),
  ]);
  const s2 = await second.call('/session');
  assert.match(s1.json.build_id, /^[0-9a-f]{12}$/);
  assert.equal(st1.json.build_id, s1.json.build_id);
  assert.equal(bs1.json.build_id, s1.json.build_id);
  assert.equal(s2.json.build_id, s1.json.build_id, 'restart with identical assets preserves build_id');

  const custom = await startServer({ dataFile: join(dir, 'p3.json'), workspace: ws, buildId: 'custom-v2' });
  t.after(async () => { await custom.close(); });
  assert.equal((await custom.call('/session')).json.build_id, 'custom-v2');
  assert.equal((await custom.call('/status')).json.build_id, 'custom-v2');
  assert.equal((await custom.call('/bots/status')).json.build_id, 'custom-v2');
});

test('T-14 deleted group recovery: delete, list newest-first, restore with native confirmation, idempotent replay, legacy pre-feature discovery, and path containment', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'clowder-group-restore-'));
  const ws = join(dir, 'workspace');
  mkdirSync(ws);
  const dataFile = join(dir, 'presentation.json');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // Existing presentation.json without deletedGroupThreadIds loads cleanly.
  writeFileSync(dataFile, JSON.stringify({
    version: 1,
    bots: {},
    groupThreadIds: [],
    folders: [],
    messageRefs: {},
  }));

  const native = new NativeFixture();
  native.cats = [
    { id: 'cat-a', name: '团子', displayName: '团子', roleDescription: 'a', clientId: 'openai', defaultModel: '', mentionPatterns: ['@团子'], color: { primary: '#9B7EBD', secondary: '#E8DFF5' } },
    { id: 'cat-b', name: '栗子', displayName: '栗子', roleDescription: 'b', clientId: 'openai', defaultModel: '', mentionPatterns: ['@栗子'], color: { primary: '#5B8C5A', secondary: '#D4E6D3' } },
  ];

  const srv = await startServer({ dataFile, workspace: ws, native, buildId: 'g-test' });
  t.after(async () => { await srv.close(); });

  // Initially empty (and GET /groups/deleted is not swallowed by GET /groups/:id).
  const initialDeleted = await srv.call('/groups/deleted');
  assert.equal(initialDeleted.status, 200);
  assert.deepEqual(initialDeleted.json, { groups: [] });

  // Create two groups via the API.
  const g1 = await srv.call('/groups', 'POST', { name: '早茶群', members: ['团子', '栗子'] });
  assert.equal(g1.status, 201);
  const g2 = await srv.call('/groups', 'POST', { name: '晚茶群', members: ['团子', '栗子'] });
  assert.equal(g2.status, 201);

  // Also seed a soft-deleted single-cat thread (must NOT appear) and a pre-feature deleted group thread
  // whose ID was never recorded in deletedGroupThreadIds (must be discovered via groupsRoot containment!).
  const singleCatThreadId = 'single-cat-deleted';
  native.threads.set(singleCatThreadId, {
    id: singleCatThreadId,
    title: '团子',
    preferredCats: ['cat-a'],
    projectPath: join(ws, 'cats', 'cat-a'),
    createdAt: 1000,
    deletedAt: 5000,
  });
  const legacyGroupId = 'legacy-group-deleted';
  native.threads.set(legacyGroupId, {
    id: legacyGroupId,
    title: '旧群聊',
    preferredCats: ['cat-a', 'cat-b'],
    projectPath: join(ws, 'groups', 'legacy-key'),
    createdAt: 1100,
    deletedAt: 2000,
  });
  // Path-escape / sibling-prefix / symlink traps must NOT count as group threads.
  const outsideDir = join(dir, 'outside');
  mkdirSync(outsideDir);
  mkdirSync(join(ws, 'groups'), { recursive: true });
  symlinkSync(outsideDir, join(ws, 'groups', 'symlink-escape'));
  for (const [badId, badPath] of [
    ['trap-root', join(ws, 'groups')],
    ['trap-prefix', join(ws, 'groups-evil', 'x')],
    ['trap-dotdot', join(ws, 'groups', '..', 'cats', 'cat-a')],
    ['trap-symlink', join(ws, 'groups', 'symlink-escape')],
  ] as const) {
    native.threads.set(badId, {
      id: badId,
      title: badId,
      preferredCats: ['cat-a', 'cat-b'],
      projectPath: badPath,
      createdAt: 1200,
      deletedAt: 9000,
    });
  }

  // Delete 早茶群 first, then 晚茶群 later so 晚茶群 has a newer deletedAt.
  const del1 = await srv.call(`/groups/${encodeURIComponent(g1.json.id)}`, 'DELETE');
  assert.equal(del1.status, 200);
  native.threads.get(g1.json.id)!.deletedAt = 3000;

  const del2 = await srv.call(`/groups/${encodeURIComponent(g2.json.id)}`, 'DELETE');
  assert.equal(del2.status, 200);
  native.threads.get(g2.json.id)!.deletedAt = 4000;

  assert.equal(srv.runtime.store.state.groupThreadIds.length, 0);
  assert.deepEqual(srv.runtime.store.state.deletedGroupThreadIds, [g1.json.id, g2.json.id]);

  // GET /groups/deleted returns only Bot group threads, sorted newest-deleted first.
  const listed = await srv.call('/groups/deleted');
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.json.groups.map((g: any) => g.id), [g2.json.id, g1.json.id, legacyGroupId]);
  assert.equal(listed.json.groups[0].name, '晚茶群');
  assert.deepEqual(listed.json.groups[0].members, ['团子', '栗子']);
  assert.equal(listed.json.groups[0].deleted_at, new Date(4000).toISOString());

  // Cannot restore a non-group or trap thread or unknown id.
  for (const badId of [singleCatThreadId, 'trap-root', 'trap-prefix', 'trap-dotdot', 'trap-symlink', 'does-not-exist']) {
    const res = await srv.call(`/groups/${encodeURIComponent(badId)}/restore`, 'POST', {});
    assert.equal(res.status, 404, `expected 404 for ${badId}`);
  }

  // Restore 晚茶群 and verify native thread, store state, sidebar list, and idempotency.
  const restored = await srv.call(`/groups/${encodeURIComponent(g2.json.id)}/restore`, 'POST', {});
  assert.equal(restored.status, 200);
  assert.equal(restored.json.status, 'ok');
  assert.equal(restored.json.group.id, g2.json.id);
  assert.equal(restored.json.group.name, '晚茶群');
  assert.equal(native.threads.get(g2.json.id)?.deletedAt, undefined);
  assert.ok(srv.runtime.store.state.groupThreadIds.includes(g2.json.id));
  assert.ok(!srv.runtime.store.state.deletedGroupThreadIds?.includes(g2.json.id));

  // Idempotent replay when already active.
  const replay = await srv.call(`/groups/${encodeURIComponent(g2.json.id)}/restore`, 'POST', {});
  assert.equal(replay.status, 200);
  assert.equal(replay.json.group.id, g2.json.id);

  // Restore legacy pre-feature group too.
  const restoredLegacy = await srv.call(`/groups/${encodeURIComponent(legacyGroupId)}/restore`, 'POST', {});
  assert.equal(restoredLegacy.status, 200);
  assert.equal(restoredLegacy.json.group.id, legacyGroupId);
  assert.ok(srv.runtime.store.state.groupThreadIds.includes(legacyGroupId));

  // Sidebar /groups now contains both restored groups, and /groups/deleted only has 早茶群.
  const activeGroups = await srv.call('/groups');
  assert.deepEqual(activeGroups.json.groups.map((g: any) => g.id), [g2.json.id, legacyGroupId]);
  const remainingDeleted = await srv.call('/groups/deleted');
  assert.deepEqual(remainingDeleted.json.groups.map((g: any) => g.id), [g1.json.id]);

  // Persistence check: reopening ProductStore keeps groupThreadIds and deletedGroupThreadIds.
  const reopened = new ProductStore(dataFile);
  assert.deepEqual(reopened.state.groupThreadIds, [g2.json.id, legacyGroupId]);
  assert.deepEqual(reopened.state.deletedGroupThreadIds, [g1.json.id]);

  // Truthfulness check: if native restore fails to clear deletedAt, Bot returns 502 and does NOT add to groupThreadIds.
  const stubbornNative = {
    async request<T>(path: string, opts?: { method?: string; body?: unknown }): Promise<T> {
      if (path === `/api/threads/${g1.json.id}/restore` && opts?.method === 'POST') {
        return { ...native.threads.get(g1.json.id) } as T;
      }
      return native.request<T>(path, opts);
    },
    subscribe: native.subscribe.bind(native),
    close: native.close.bind(native),
  };
  const truthfulSrv = await startServer({ dataFile: join(dir, 'p-truth.json'), workspace: ws, native: stubbornNative as any });
  t.after(async () => { await truthfulSrv.close(); });
  const failedRestore = await truthfulSrv.call(`/groups/${encodeURIComponent(g1.json.id)}/restore`, 'POST', {});
  assert.equal(failedRestore.status, 502);
  assert.ok(!truthfulSrv.runtime.store.state.groupThreadIds.includes(g1.json.id));

  // Finding 1 regression: if native restore succeeds but the confirmation read fails (502),
  // the group is NOT stranded: GET /groups/deleted still surfaces it and a retry restores it cleanly.
  let failReadOnce = true;
  const flakyReadNative = {
    async request<T>(path: string, opts?: { method?: string; body?: unknown }): Promise<T> {
      if (path === `/api/threads/${legacyGroupId}` && (!opts?.method || opts.method === 'GET') && failReadOnce) {
        failReadOnce = false;
        throw new Error('transient read timeout');
      }
      return native.request<T>(path, opts);
    },
    subscribe: native.subscribe.bind(native),
    close: native.close.bind(native),
  };
  const flakySrv = await startServer({ dataFile: join(dir, 'p-flaky.json'), workspace: ws, native: flakyReadNative as any });
  t.after(async () => { await flakySrv.close(); });
  // Delete legacyGroupId again on native first.
  native.threads.get(legacyGroupId)!.deletedAt = 6000;
  const firstTry = await flakySrv.call(`/groups/${encodeURIComponent(legacyGroupId)}/restore`, 'POST', {});
  assert.equal(firstTry.status, 502);
  assert.equal(native.threads.get(legacyGroupId)?.deletedAt, undefined, 'native already restored it');
  assert.ok(!flakySrv.runtime.store.state.groupThreadIds.includes(legacyGroupId));
  const stillVisible = await flakySrv.call('/groups/deleted');
  assert.ok(stillVisible.json.groups.some((g: any) => g.id === legacyGroupId), 'stranded group stays recoverable in GET /groups/deleted');
  const secondTry = await flakySrv.call(`/groups/${encodeURIComponent(legacyGroupId)}/restore`, 'POST', {});
  assert.equal(secondTry.status, 200);
  assert.ok(flakySrv.runtime.store.state.groupThreadIds.includes(legacyGroupId));

  // Finding 2 regression: concurrent DELETE and RESTORE are serialized on the group id,
  // so native deletedAt state and store.state.groupThreadIds never diverge.
  let releaseDelete!: () => void;
  const deleteGate = new Promise<void>(resolve => { releaseDelete = resolve; });
  const slowDeleteNative = {
    async request<T>(path: string, opts?: { method?: string; body?: unknown }): Promise<T> {
      if (path === `/api/threads/${g2.json.id}` && opts?.method === 'DELETE') {
        const res = await native.request<T>(path, opts);
        await deleteGate;
        return res;
      }
      return native.request<T>(path, opts);
    },
    subscribe: native.subscribe.bind(native),
    close: native.close.bind(native),
  };
  const raceDataFile = join(dir, 'p-race.json');
  writeFileSync(raceDataFile, JSON.stringify({
    version: 1, bots: {}, groupThreadIds: [g2.json.id], deletedGroupThreadIds: [], folders: [], messageRefs: {},
  }));
  const raceSrv = await startServer({ dataFile: raceDataFile, workspace: ws, native: slowDeleteNative as any });
  t.after(async () => { await raceSrv.close(); });
  const delPromise = raceSrv.call(`/groups/${encodeURIComponent(g2.json.id)}`, 'DELETE');
  await new Promise(resolve => setTimeout(resolve, 20));
  const restorePromise = raceSrv.call(`/groups/${encodeURIComponent(g2.json.id)}/restore`, 'POST', {});
  releaseDelete();
  const [delRes, resRes] = await Promise.all([delPromise, restorePromise]);
  assert.equal(delRes.status, 200);
  assert.equal(resRes.status, 200);
  assert.equal(native.threads.get(g2.json.id)?.deletedAt, undefined, 'serialized restore ran after delete');
  assert.ok(raceSrv.runtime.store.state.groupThreadIds.includes(g2.json.id), 'groupThreadIds matches native active state');

  // Finding 3 regression: legacy project-backed groups in store.state.groupProjects outside workspace/groups
  // are discovered by GET /groups/deleted and restorable via POST /groups/:id/restore.
  const projectGroupId = 'legacy-project-group';
  native.threads.set(projectGroupId, {
    id: projectGroupId,
    title: '老项目群',
    preferredCats: ['cat-a', 'cat-b'],
    projectPath: join(dir, 'custom-project-dir'),
    createdAt: 1300,
    deletedAt: 7000,
  });
  const projDataFile = join(dir, 'p-proj.json');
  writeFileSync(projDataFile, JSON.stringify({
    version: 1, bots: {}, groupThreadIds: [], folders: [], messageRefs: {},
    groupProjects: { [projectGroupId]: 'proj-1' },
  }));
  const projSrv = await startServer({ dataFile: projDataFile, workspace: ws, native });
  t.after(async () => { await projSrv.close(); });
  const projDeleted = await projSrv.call('/groups/deleted');
  assert.equal(projDeleted.json.groups[0].id, projectGroupId);
  const projRestored = await projSrv.call(`/groups/${encodeURIComponent(projectGroupId)}/restore`, 'POST', {});
  assert.equal(projRestored.status, 200);
  assert.ok(projSrv.runtime.store.state.groupThreadIds.includes(projectGroupId));

  // Round 2 Finding 1 regression: natively deleted group whose ID is still in stale groupThreadIds
  // (e.g., DELETE succeeded natively before its answer was lost) still appears in GET /groups/deleted.
  const staleDeletedId = g1.json.id;
  const staleDataFile = join(dir, 'p-stale.json');
  writeFileSync(staleDataFile, JSON.stringify({
    version: 1, bots: {}, groupThreadIds: [staleDeletedId], folders: [], messageRefs: {},
  }));
  const staleSrv = await startServer({ dataFile: staleDataFile, workspace: ws, native });
  t.after(async () => { await staleSrv.close(); });
  const staleList = await staleSrv.call('/groups/deleted');
  assert.ok(staleList.json.groups.some((g: any) => g.id === staleDeletedId), 'natively deleted group is shown even when stale groupThreadIds still lists it');

  // Round 2 Finding 2 regression: when unconfirmed deletedGroupThreadIds read fails with 5xx/network
  // (not 404), GET /groups/deleted returns 5xx instead of pretending { groups: [] }.
  const errDataFile = join(dir, 'p-unconfirmed-err.json');
  writeFileSync(errDataFile, JSON.stringify({
    version: 1, bots: {}, groupThreadIds: [], deletedGroupThreadIds: ['unconfirmed-missing'], folders: [], messageRefs: {},
  }));
  const failingReadNative = {
    async request<T>(path: string, opts?: { method?: string; body?: unknown }): Promise<T> {
      if (path === '/api/threads/unconfirmed-missing') throw new Error('native timeout');
      if (path === '/api/threads?deleted=true') return { threads: [] } as T;
      return native.request<T>(path, opts);
    },
    subscribe: native.subscribe.bind(native),
    close: native.close.bind(native),
  };
  const errSrv = await startServer({ dataFile: errDataFile, workspace: ws, native: failingReadNative as any });
  t.after(async () => { await errSrv.close(); });
  const errRes = await errSrv.call('/groups/deleted');
  assert.equal(errRes.status, 500, 'transient failure on unconfirmed thread read is reported instead of empty list');

  // Round 2 Finding 3 regression: a second /api/cats failure after native confirmation & store.save()
  // does not fail the restore response.
  let catsCalls = 0;
  const flakyCatsNative = {
    async request<T>(path: string, opts?: { method?: string; body?: unknown }): Promise<T> {
      if (path === '/api/cats' && (!opts?.method || opts.method === 'GET')) {
        catsCalls++;
        if (catsCalls > 1) throw new Error('cats list unavailable');
      }
      return native.request<T>(path, opts);
    },
    subscribe: native.subscribe.bind(native),
    close: native.close.bind(native),
  };
  const catsSrv = await startServer({ dataFile: join(dir, 'p-cats.json'), workspace: ws, native: flakyCatsNative as any });
  t.after(async () => { await catsSrv.close(); });
  const catsRestore = await catsSrv.call(`/groups/${encodeURIComponent(staleDeletedId)}/restore`, 'POST', {});
  assert.equal(catsRestore.status, 200);
  assert.equal(catsRestore.json.status, 'ok');
  assert.equal(catsRestore.json.group.id, staleDeletedId);
});
