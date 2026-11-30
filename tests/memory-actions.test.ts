import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from '../server/app.js';
import { ApiError } from '../server/errors.js';
import { NativeFixture } from './native-fixture.js';

const REV_1 = 'sha256:' + '1'.repeat(64);
const REV_2 = 'sha256:' + '2'.repeat(64);
const CAND_REV = 'sha256:' + 'c'.repeat(64);
const REQ_ID = 'bot-client-req-' + 'a'.repeat(24);

async function setup(t: any) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'bot-memory-actions-')));
  const workspace = join(dir, 'workspace');
  await mkdir(workspace);
  const native = new NativeFixture();
  const runtime = createApp({ native, workspace, dataFile: join(dir, 'presentation.json') });
  const server = runtime.app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  t.after(async () => {
    await runtime.close();
    await new Promise<void>(r => server.close(() => r()));
    await rm(dir, { recursive: true, force: true });
  });
  const call = (path: string, method = 'GET', body?: unknown) =>
    fetch(`http://127.0.0.1:${addr.port}/xbot-api${path}`, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { ...runtime, native, dir, call };
}

test('GET /xbot-api/memory/taste projects structured takeaway, scene, quotes and valid pending candidate without dropping existing fields', async t => {
  const r = await setup(t);
  r.native.memoryViews.taste = {
    readStatus: 'ready',
    entries: [
      {
        id: 'taste-1',
        title: '先给结论',
        takeaway: '沟通时先给结论',
        quotes: ['先说结论，细节放后面'],
        scene: '日常协作沟通时',
        status: 'active',
        revision: REV_1,
        updatedAt: '2026-11-30T06:00:00Z',
        takeawayCandidate: {
          status: 'pending_owner_confirmation',
          candidateRevision: CAND_REV,
          takeaway: '  优先给结论再展开  ',
        },
        pendingCorrectionCount: 1,
      },
      {
        id: 'taste-2',
        title: '待补要点',
        takeaway: null,
        quotes: ['原话一', 42],
        scene: '写文档时',
        status: 'retired',
        revision: REV_2,
        takeawayCandidate: {
          status: 'confirmed',
          candidateRevision: CAND_REV,
          takeaway: '不应该透出',
        },
      },
      {
        id: 'taste-3',
        title: '坏候选版本',
        quotes: [],
        status: 'active',
        revision: REV_1,
        takeawayCandidate: {
          status: 'pending_owner_confirmation',
          candidateRevision: 'bad-rev',
          takeaway: '也不该透出',
        },
      },
    ],
  };

  const res = await r.call('/memory/taste');
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.kind, 'taste');
  assert.equal(json.readStatus, 'ready');
  assert.deepEqual(json.entries, [
    {
      id: 'taste-1',
      title: '先给结论',
      content: '沟通时先给结论\n\n先说结论，细节放后面\n\n日常协作沟通时',
      revision: REV_1,
      status: 'active',
      pendingCount: 2,
      updatedAt: '2026-11-30T06:00:00Z',
      takeaway: '沟通时先给结论',
      scene: '日常协作沟通时',
      quotes: ['先说结论，细节放后面'],
      candidate: { revision: CAND_REV, takeaway: '优先给结论再展开' },
    },
    {
      id: 'taste-2',
      title: '待补要点',
      content: '原话一\n\n写文档时',
      revision: REV_2,
      status: 'retired',
      pendingCount: 0,
      takeaway: null,
      scene: '写文档时',
      quotes: ['原话一'],
    },
    {
      id: 'taste-3',
      title: '坏候选版本',
      content: '',
      revision: REV_1,
      status: 'active',
      pendingCount: 1,
      takeaway: null,
      scene: '',
      quotes: [],
    },
  ]);

  // Profile preserves existing shape without taste fields
  r.native.memoryViews.profile = {
    readStatus: 'ready',
    entries: [{ id: 'capsule', title: '关于你', content: '喜欢美式', status: 'active', revision: REV_1, proposals: [] }],
  };
  const pJson = await (await r.call('/memory/profile')).json();
  assert.deepEqual(pJson.entries[0], {
    id: 'capsule',
    title: '关于你',
    content: '喜欢美式',
    revision: REV_1,
    status: 'active',
    pendingCount: 0,
  });
});

test('POST /xbot-api/memory/profile/:id/actions forwards replace_content and hard_forget, validates strictly, and verifies native receipts', async t => {
  const r = await setup(t);
  const orig = r.native.request.bind(r.native);
  let nextResult: Record<string, unknown> = {
    action: 'replace_content',
    memoryId: 'capsule',
    revision: REV_2,
    status: 'active',
    outcome: 'applied',
  };
  r.native.request = async (path, options) => {
    if (path.endsWith('/actions') && options?.method === 'POST') {
      r.native.calls.push({ path, method: 'POST', body: options.body });
      return nextResult as any;
    }
    return orig(path, options);
  };

  // replace_content without caller requestId generates >= 32 char requestId
  const rep1 = await r.call('/memory/profile/capsule/actions', 'POST', {
    action: 'replace_content',
    expectedRevision: REV_1,
    content: '  喜欢热美式  ',
  });
  assert.equal(rep1.status, 200);
  assert.deepEqual(await rep1.json(), nextResult);
  const call1 = r.native.calls.at(-1)!;
  assert.equal(call1.path, '/api/memory/profile/capsule/actions');
  assert.equal(call1.body.content, '喜欢热美式');
  assert.ok(typeof call1.body.requestId === 'string' && call1.body.requestId.length >= 32);

  // replace_content preserves caller requestId
  const rep2 = await r.call('/memory/profile/primer%3Aada/actions', 'POST', {
    action: 'replace_content',
    expectedRevision: REV_1,
    requestId: REQ_ID,
    content: '和 Ada 的关系',
  });
  assert.equal(rep2.status, 502, 'mismatched memoryId in native receipt must fail closed as 502');

  nextResult = { action: 'replace_content', memoryId: 'primer:ada', revision: REV_2, status: 'active', outcome: 'replayed' };
  const rep3 = await r.call('/memory/profile/primer%3Aada/actions', 'POST', {
    action: 'replace_content',
    expectedRevision: REV_1,
    requestId: REQ_ID,
    content: '和 Ada 的关系',
  });
  assert.equal(rep3.status, 200);
  assert.equal(r.native.calls.at(-1)!.body.requestId, REQ_ID);

  // hard_forget requires confirmed: true
  const unconfirmed = await r.call('/memory/profile/capsule/actions', 'POST', {
    action: 'hard_forget',
    expectedRevision: REV_2,
    confirmed: false,
  });
  assert.equal(unconfirmed.status, 400);

  nextResult = {
    action: 'hard_forget',
    outcome: 'applied',
    memoryId: 'capsule',
    forgetScope: { canonicalMemory: 'deleted', derivedProjections: 'invalidated', originalSource: 'preserved', immutableAudit: 'retained' },
  };
  const forget = await r.call('/memory/profile/capsule/actions', 'POST', {
    action: 'hard_forget',
    expectedRevision: REV_2,
    confirmed: true,
  });
  assert.equal(forget.status, 200);
  assert.equal((await forget.json()).forgetScope.canonicalMemory, 'deleted');

  // Mismatched actions for profile return 400 不支持这个操作
  for (const action of ['retire', 'correct', 'confirm_takeaway']) {
    const bad = await r.call('/memory/profile/capsule/actions', 'POST', { action, expectedRevision: REV_1 });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error, '不支持这个操作');
  }
  assert.equal((await r.call('/memory/profile/capsule/actions', 'POST', { action: 'replace_content', expectedRevision: REV_1, content: '   ' })).status, 400);
});

test('POST /xbot-api/memory/taste/:id/actions forwards correct, confirm_takeaway, retire, hard_forget and rejects invalid inputs', async t => {
  const r = await setup(t);
  let nextResult: Record<string, unknown> = {};
  r.native.request = async (path, options) => {
    r.native.calls.push({ path, method: options?.method ?? 'GET', body: options?.body });
    return nextResult as any;
  };

  nextResult = { action: 'correct', memoryId: 'taste-1', revision: REV_2, status: 'active', outcome: 'applied' };
  const corr = await r.call('/memory/taste/taste-1/actions', 'POST', {
    action: 'correct',
    expectedRevision: REV_1,
    requestId: REQ_ID,
    patch: { takeaway: '  新要点  ', scene: '  新场景  ' },
  });
  assert.equal(corr.status, 200);
  assert.deepEqual(r.native.calls.at(-1)!.body, {
    action: 'correct',
    expectedRevision: REV_1,
    requestId: REQ_ID,
    patch: { takeaway: '新要点', scene: '新场景' },
  });

  // Allow clearing takeaway with null when scene is present or alone
  const clearTakeaway = await r.call('/memory/taste/taste-1/actions', 'POST', {
    action: 'correct',
    expectedRevision: REV_1,
    patch: { takeaway: null },
  });
  assert.equal(clearTakeaway.status, 200);
  assert.deepEqual(r.native.calls.at(-1)!.body.patch, { takeaway: null });

  // Reject empty patch, whitespace-only takeaway/scene, or uneditable fields like quotes
  assert.equal((await r.call('/memory/taste/taste-1/actions', 'POST', { action: 'correct', expectedRevision: REV_1, patch: {} })).status, 400);
  assert.equal((await r.call('/memory/taste/taste-1/actions', 'POST', { action: 'correct', expectedRevision: REV_1, patch: { takeaway: '   ' } })).status, 400);
  assert.equal((await r.call('/memory/taste/taste-1/actions', 'POST', { action: 'correct', expectedRevision: REV_1, patch: { quotes: ['改原话'] } })).status, 400);

  // confirm_takeaway
  nextResult = { action: 'confirm_takeaway', memoryId: 'taste-1', revision: REV_2, status: 'active', outcome: 'applied' };
  const conf = await r.call('/memory/taste/taste-1/actions', 'POST', {
    action: 'confirm_takeaway',
    expectedRevision: REV_1,
    candidateRevision: CAND_REV,
    takeaway: '确认的要点',
  });
  assert.equal(conf.status, 200);

  // retire
  nextResult = { action: 'retire', memoryId: 'taste-1', revision: REV_2, status: 'retired', outcome: 'applied' };
  const ret = await r.call('/memory/taste/taste-1/actions', 'POST', {
    action: 'retire',
    expectedRevision: REV_1,
  });
  assert.equal(ret.status, 200);
  assert.equal((await ret.json()).status, 'retired');

  // hard_forget
  nextResult = {
    action: 'hard_forget',
    outcome: 'applied',
    memoryId: 'taste-1',
    forgetScope: { canonicalMemory: 'deleted', derivedProjections: 'invalidated', originalSource: 'preserved', immutableAudit: 'retained' },
  };
  const forget = await r.call('/memory/taste/taste-1/actions', 'POST', {
    action: 'hard_forget',
    expectedRevision: REV_2,
    confirmed: true,
  });
  assert.equal(forget.status, 200);

  // Mismatched action for taste + matters 405
  const bad = await r.call('/memory/taste/taste-1/actions', 'POST', { action: 'replace_content', expectedRevision: REV_1, content: 'x' });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, '不支持这个操作');
  assert.equal((await r.call('/memory/matters/matter_1/actions', 'POST', { action: 'retire', expectedRevision: REV_1 })).status, 405);
});

test('memory action error translation preserves conflict/permission/unavailable semantics and never reports unconfirmed writes as success', async t => {
  const r = await setup(t);
  let behavior: () => unknown = () => ({});
  r.native.request = async () => behavior() as any;

  const cases: Array<[number, string, number]> = [
    [409, 'stale_revision', 409],
    [409, 'source_unavailable', 409],
    [409, 'candidate_unavailable', 409],
    [409, 'conflict', 409],
    [409, 'idempotency_conflict', 409],
    [404, 'not_available', 404],
    [400, 'invalid_content', 400],
    [403, 'invalid_action', 403],
    [503, 'mutation_unavailable', 503],
  ];

  for (const [nativeStatus, code, expectedStatus] of cases) {
    behavior = () => { throw new ApiError(nativeStatus, code, { error: code }); };
    const res = await r.call('/memory/profile/capsule/actions', 'POST', {
      action: 'replace_content',
      expectedRevision: REV_1,
      content: '新内容',
    });
    assert.equal(res.status, expectedStatus, code);
    const body = await res.json();
    assert.equal(body.code, code);
    assert.match(body.error, /\p{Script=Han}/u);
    assert.doesNotMatch(body.error, /Bot|XBot|Thread|session|会话|线程|原生|调用|群组|模型|Clowder AI/i);
  }

  // Unconfirmed native responses (missing revision, wrong status, missing deletion proof) fail with 502
  for (const badReceipt of [
    { action: 'retire', memoryId: 'taste-1', revision: REV_2, status: 'active', outcome: 'applied' },
    { action: 'retire', memoryId: 'taste-1', revision: 'not-a-rev', status: 'retired', outcome: 'applied' },
    { action: 'retire', memoryId: 'taste-1', revision: REV_2, status: 'retired', outcome: 'rejected' },
  ]) {
    behavior = () => badReceipt;
    const res = await r.call('/memory/taste/taste-1/actions', 'POST', { action: 'retire', expectedRevision: REV_1 });
    assert.equal(res.status, 502);
  }

  behavior = () => ({ action: 'hard_forget', memoryId: 'taste-1', outcome: 'applied', forgetScope: { canonicalMemory: 'kept' } });
  const badForget = await r.call('/memory/taste/taste-1/actions', 'POST', { action: 'hard_forget', expectedRevision: REV_1, confirmed: true });
  assert.equal(badForget.status, 502);

  // Bot never stores local memory copies
  assert.deepEqual(r.store.state.files, {});
  assert.equal(existsSync(join(r.dir, 'presentation.json')), false);
});
