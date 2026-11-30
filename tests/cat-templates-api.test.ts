import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createApp } from '../server/app.js';
import { ApiError } from '../server/errors.js';
import { NativeFixture } from './native-fixture.js';
import type { NativeCat } from '../server/native/types.js';

const config = {
  runtimeId: 'codex', breed: { mode: 'auto' as const }, model: { mode: 'explicit' as const, value: 'gpt-6-astra' },
  effort: { mode: 'explicit' as const, value: 'xhigh' }, portrait: { roleDescription: '检查配置', personality: '简洁', teamStrengths: '核对' },
};

class TemplateFixture extends NativeFixture {
  receipts = new Map<string, { payload: string; id: string }>();
  roleDescriptionOverride?: string;
  override async request<T>(path: string, options: { method?: string; body?: any; headers?: Record<string, string> } = {}): Promise<T> {
    if (path.startsWith('/api/bot-cat-templates')) {
      throw new Error(`Retired P005 endpoint must not be called: ${path}`);
    }
    if (path === '/api/cats' && options.method === 'POST') {
      this.calls.push({ path, method: 'POST', body: options.body });
      if (this.fail) throw this.fail;
      if (options.body.breedId && options.body.breedId !== options.body.catId && !this.cats.some(c => c.breedId === options.body.breedId)) {
        throw new ApiError(400, `Unknown breedId "${options.body.breedId}"; choose an existing breed`);
      }
      const key = options.headers?.['idempotency-key'];
      const payload = JSON.stringify(options.body);
      if (key) {
        const receipt = this.receipts.get(key);
        if (receipt) {
          if (receipt.payload !== payload) throw new ApiError(409, 'This creation request already belongs to a different configuration');
          return { cat: structuredClone(this.cats.find(c => c.id === receipt.id)), idempotent: true } as T;
        }
      }
      const cat = { ...options.body, id: options.body.catId, breedId: options.body.breedId ?? options.body.catId, configurationRevision: 'r1' } as NativeCat;
      this.cats.push(cat);
      if (key) this.receipts.set(key, { payload, id: cat.id });
      return { cat: structuredClone(cat) } as T;
    }
    if (path === '/api/cats/runtime-models') {
      this.calls.push({ path, method: options.method || 'GET', body: options.body });
      if (this.fail) throw this.fail;
      return { status: 'live', models: [{ value: 'gpt-6-astra', label: 'GPT', efforts: [{ value: 'xhigh', label: 'xhigh' }] }] } as T;
    }
    const res = await super.request<any>(path, options);
    if (path === '/api/cat-templates' && this.roleDescriptionOverride) {
      res.templates = res.templates.map((tpl: any) =>
        tpl.id === 'maine-coon' ? { ...tpl, roleDescription: this.roleDescriptionOverride } : tpl);
    }
    return res as T;
  }
}

async function setup(t: any, { preSeedLegacy = false }: { preSeedLegacy?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'template-api-'));
  const workspace = join(dir, 'workspace');
  mkdirSync(workspace, { recursive: true });
  if (preSeedLegacy) {
    mkdirSync(join(workspace, '.cat-cafe'), { recursive: true });
    writeFileSync(join(workspace, '.cat-cafe', 'bot-cat-templates.json'), JSON.stringify({
      version: 1,
      entries: {
        'custom:migrated': {
          id: 'custom:migrated', revision: 4, name: '迁入模板', nameHint: '迁迁',
          runtimeId: 'codex', breed: { mode: 'explicit', breedId: 'maine-coon' },
          model: { mode: 'inherit' }, effort: { mode: 'inherit' },
          portrait: { roleDescription: '从旧工作区迁入' }, source: { kind: 'user' },
        },
      },
      creations: {},
    }));
  }
  const native = new TemplateFixture();
  const runtime = createApp({ native, dataFile: join(dir, 'presentation.json'), workspace });
  const server = runtime.app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const call = (path: string, method = 'GET', body?: unknown) => fetch(`http://127.0.0.1:${address.port}${path}`, {
    method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  t.after(async () => { await runtime.close(); await new Promise<void>(r => server.close(() => r())); rmSync(dir, { recursive: true, force: true }); });
  return { ...runtime, native, call, dir, workspace };
}

test('template CRUD runs in Bot presentation storage with CAS revisions and zero P005 calls', async t => {
  const r = await setup(t);
  const initial = await (await r.call('/xbot-api/cat-templates')).json();
  const maine = initial.templates.find((tpl: any) => tpl.id === 'seed:maine-coon');
  assert.ok(maine);
  assert.equal(initial.templates.length, 8);
  assert.equal((await r.call('/xbot-api/cat-templates', 'POST', { ...config, name: '新模板', nameHint: '' })).status, 201);
  const putRes = await r.call('/xbot-api/cat-templates/seed%3Amaine-coon', 'PUT', {
    ...config, name: maine.name, nameHint: '', expectedRevision: maine.revision,
  });
  assert.equal(putRes.status, 200);
  const updated = (await putRes.json()).template;
  assert.equal(updated.revision, maine.revision + 1);
  const conflict = await r.call('/xbot-api/cat-templates/seed%3Amaine-coon', 'PUT', {
    ...config, name: maine.name, nameHint: '', expectedRevision: maine.revision,
  });
  assert.equal(conflict.status, 409);
  await r.call('/xbot-api/cat-templates/seed%3Amaine-coon', 'DELETE', { expectedRevision: updated.revision });
  assert.equal((await r.call('/xbot-api/cat-templates/seed%3Amaine-coon')).status, 404);
  assert.equal('templates' in r.store.state, false);
  assert.equal(existsSync(join(r.dir, 'cat-templates.json')), true);
  assert.equal(r.native.calls.some(c => c.path.startsWith('/api/bot-cat-templates')), false);
});

test('non-destructive one-time migration preserves legacy P005 file and imports custom templates', async t => {
  const r = await setup(t, { preSeedLegacy: true });
  const list = await (await r.call('/xbot-api/cat-templates')).json();
  const migrated = list.templates.find((tpl: any) => tpl.id === 'custom:migrated');
  assert.ok(migrated);
  assert.equal(migrated.name, '迁入模板');
  assert.equal(migrated.revision, 4);
  assert.equal(existsSync(join(r.workspace, '.cat-cafe', 'bot-cat-templates.json')), true);
  assert.match(readFileSync(join(r.workspace, '.cat-cafe', 'bot-cat-templates.json'), 'utf8'), /迁入模板/);
});

test('model capabilities are native discovery results; arbitrary launch inputs are rejected', async t => {
  const r = await setup(t), body = { model: 'gpt-6-astra', refresh: true };
  const response = await r.call('/xbot-api/agents/codex/models', 'POST', body);
  assert.equal(response.status, 200);
  assert.deepEqual(r.native.calls.at(-1)?.body, { runtimeId: 'codex', ...body });
  assert.equal((await response.json()).models[0].efforts[0].value, 'xhigh');
  assert.equal((await r.call('/xbot-api/agents/codex/models', 'POST', { command: '/arbitrary/program' })).status, 400);
});

test('list, detail and create use factory defaults independently of the machine model catalog', async t => {
  const r = await setup(t);
  const list = await (await r.call('/xbot-api/cat-templates')).json();
  const maine = list.templates.find((tpl: any) => tpl.id === 'seed:maine-coon');
  const { template } = await (await r.call('/xbot-api/cat-templates/seed%3Amaine-coon')).json();
  assert.deepEqual(template, maine);
  assert.deepEqual(template.model, { mode: 'inherit' });
  assert.deepEqual(template.effort, { mode: 'inherit' });
  assert.deepEqual(template.breed, { mode: 'explicit', breedId: 'maine-coon' });
  assert.equal(r.native.calls.some(c => c.path === '/api/cats/runtime-models'), false);

  const { id, revision, name, nameHint, source, ...catConfig } = template;
  const body = { name: '跟随本机', catConfig, sourceTemplate: { id, revision }, idempotencyKey: randomUUID() };
  assert.equal((await r.call('/xbot-api/bots', 'POST', body)).status, 201);
  const postCat = r.native.calls.findLast(c => c.path === '/api/cats' && c.method === 'POST')!;
  // Native catalog had no maine-coon cat yet, so breedId is omitted on unpatched POST /api/cats.
  assert.equal('breedId' in postCat.body, false);
  const detail = await (await r.call('/xbot-api/bots/跟随本机')).json();
  assert.deepEqual(detail.cat_config.model, { mode: 'inherit' });
  assert.deepEqual(detail.cat_config.effort, { mode: 'inherit' });
  assert.equal(detail.templateId, 'maine-coon');

  const putRes = await r.call('/xbot-api/cat-templates/seed%3Amaine-coon', 'PUT', {
    ...catConfig, name, nameHint, model: { mode: 'explicit', value: 'gpt-6-astra' }, expectedRevision: revision,
  });
  assert.equal(putRes.status, 200);
  const edited = await (await r.call('/xbot-api/cat-templates')).json();
  const editedMaine = edited.templates.find((tpl: any) => tpl.id === 'seed:maine-coon');
  assert.deepEqual(editedMaine.model, { mode: 'explicit', value: 'gpt-6-astra' });
  assert.equal(editedMaine.revision, revision + 1);
});

test('creation preserves request identity, native configuration, existing-breed joining, and separate avatar/provenance IDs', async t => {
  const r = await setup(t), idempotencyKey = randomUUID();
  // Pre-seed a moonshot cat in native catalog so auto-inferred moonshot breed can join it.
  r.native.cats.push({
    id: 'existing-moonshot', name: '已有梵花', displayName: '已有梵花', breedId: 'moonshot',
    roleDescription: '已有成员', clientId: 'kimi', defaultModel: '', mentionPatterns: ['@已有梵花'],
    color: { primary: '#6B6F9E', secondary: '#E2E3F0' }, configurationRevision: 'r1',
  } as NativeCat);
  r.native.runtimes.push({ id: 'kimi', label: 'Kimi', clientId: 'kimi', installed: true, models: [], readiness: { status: 'configured', checkedAt: 1000 } });
  const list = await (await r.call('/xbot-api/cat-templates')).json();
  const moonshotSeed = list.templates.find((tpl: any) => tpl.id === 'seed:moonshot');
  const kimiConfig = {
    runtimeId: 'kimi', breed: { mode: 'auto' as const }, model: { mode: 'explicit' as const, value: 'kimi-code/kimi-for-coding' },
    effort: { mode: 'inherit' as const }, portrait: { roleDescription: '检查配置', personality: '简洁', teamStrengths: '核对' },
  };
  const body = { name: '配置猫', catConfig: kimiConfig, sourceTemplate: { id: moonshotSeed.id, revision: moonshotSeed.revision }, idempotencyKey };
  const { idempotencyKey: omittedKey, ...withoutKey } = body;
  assert.equal((await r.call('/xbot-api/bots', 'POST', withoutKey)).status, 400, 'creation requires a client retry identity');
  const response = await r.call('/xbot-api/bots', 'POST', body);
  assert.equal(response.status, 201);
  assert.equal((await r.call('/xbot-api/bots', 'POST', body)).status, 201, 'a replay goes back to native receipt handling');
  assert.equal(r.native.cats.length, 2);
  const created = r.native.cats.find(c => c.name === '配置猫')!;
  assert.equal(created.breedId, 'moonshot');
  const meta = r.store.bot(created.id);
  assert.equal(meta.templateId, 'turkish-van');
  assert.equal(meta.avatarSeed, 'cat:turkish-van');
  assert.equal(meta.sourceTemplate?.id, moonshotSeed.id);
  assert.equal('catConfig' in meta, false);
  const detail = await (await r.call('/xbot-api/bots/配置猫')).json();
  assert.equal(detail.cat_config.model.value, 'kimi-code/kimi-for-coding');
  assert.equal(detail.source_template.id, moonshotSeed.id);
  assert.equal((await r.call('/xbot-api/bots', 'POST', { ...body, runtimeId: 'codex' })).status, 400);
  assert.equal((await r.call('/xbot-api/bots', 'POST', { ...body, catConfig: { ...config, command: 'bad' } })).status, 400);
  assert.equal((await r.call('/xbot-api/bots/配置猫', 'PATCH', { catConfig: config })).status, 400);
});

test('OpenCode model lookup and template creation compose unpatched native endpoints cleanly', async t => {
  const r = await setup(t);
  assert.equal((await r.call('/xbot-api/agents/opencode/models', 'POST', {})).status, 404);
  r.native.availableClients = [{ client: 'opencode', label: 'OpenCode', cli: 'opencode', installed: false, authenticated: false }];
  const unavailable = await r.call('/xbot-api/agents/opencode/models', 'POST', {});
  assert.equal(unavailable.status, 200);
  assert.deepEqual(await unavailable.json(), { status: 'unavailable', models: [], message: 'not_installed' });

  r.native.availableClients = [{ client: 'opencode', label: 'OpenCode', cli: '/opt/homebrew/bin/opencode', installed: true, authenticated: true }];
  const configured = await r.call('/xbot-api/agents/opencode/models', 'POST', { refresh: true });
  assert.equal(configured.status, 200);
  assert.deepEqual(await configured.json(), { status: 'configured', models: [], effortOptions: [], defaultModelSource: 'tool_config', message: 'configured_only' });

  const ocTemplate = (await (await r.call('/xbot-api/cat-templates/seed%3Adragon-li')).json()).template;
  const ocConfig = { runtimeId: 'opencode', breed: { mode: 'explicit', breedId: 'dragon-li' }, model: { mode: 'inherit' }, effort: { mode: 'inherit' }, portrait: { roleDescription: '写代码' } };
  assert.equal((await r.call('/xbot-api/bots', 'POST', { name: '错', catConfig: { ...ocConfig, effort: { mode: 'explicit', value: 'high' } }, idempotencyKey: randomUUID() })).status, 422);
  assert.equal((await r.call('/xbot-api/bots', 'POST', { name: '旧模板', catConfig: ocConfig, sourceTemplate: { id: ocTemplate.id, revision: ocTemplate.revision - 1 }, idempotencyKey: randomUUID() })).status, 409);

  const key = randomUUID();
  const body = { name: '小狸花', catConfig: ocConfig, sourceTemplate: { id: ocTemplate.id, revision: ocTemplate.revision }, idempotencyKey: key };
  const created = await r.call('/xbot-api/bots', 'POST', body);
  assert.equal(created.status, 201);
  assert.equal(r.native.calls.some(c => c.path.startsWith('/api/bot-cat-templates')), false);
  const postCat = r.native.calls.findLast(c => c.path === '/api/cats' && c.method === 'POST')!;
  assert.equal(postCat.body.clientId, 'opencode');
  assert.equal('breedId' in postCat.body, false, 'omits breedId when dragon-li is not yet in native catalog');
  assert.equal(postCat.body.defaultModel, '');
  assert.equal(postCat.body.cli.command, '/opt/homebrew/bin/opencode');
  assert.equal(postCat.body.cli.effort, null);

  // Source template edited later: identical idempotent retry still succeeds without rejecting.
  await r.call('/xbot-api/cat-templates/seed%3Adragon-li', 'PUT', {
    ...ocConfig, name: ocTemplate.name, nameHint: ocTemplate.nameHint, expectedRevision: ocTemplate.revision,
  });
  assert.equal((await r.call('/xbot-api/bots', 'POST', body)).status, 201);
  assert.equal(r.native.cats.length, 1);

  // Lost response before store persistence + template edit:
  // retry replays original payload (no 409) and records original template provenance.
  const latestOc = (await (await r.call('/xbot-api/cat-templates/seed%3Adragon-li')).json()).template;
  const lostKey = randomUUID(), lostBody = { name: '小金渐层', catConfig: ocConfig, sourceTemplate: { id: latestOc.id, revision: latestOc.revision }, idempotencyKey: lostKey };
  const origReq = r.native.request.bind(r.native);
  let dropNextPost = true;
  r.native.request = (async (path: string, opts?: any) => {
    const out = await origReq(path, opts);
    if (path === '/api/cats' && opts?.method === 'POST' && dropNextPost) {
      dropNextPost = false;
      throw new ApiError(503, 'lost answer');
    }
    return out;
  }) as typeof r.native.request;
  assert.equal((await r.call('/xbot-api/bots', 'POST', lostBody)).status, 503);
  await r.call('/xbot-api/cat-templates/seed%3Adragon-li', 'PUT', {
    ...ocConfig, name: '改名后的狸花猫', nameHint: latestOc.nameHint, expectedRevision: latestOc.revision,
  });
  const recovered = await r.call('/xbot-api/bots', 'POST', lostBody);
  assert.equal(recovered.status, 201);
  const lostCat = r.native.cats.find(c => c.name === '小金渐层')!;
  assert.deepEqual(r.store.bot(lostCat.id).sourceTemplate, { id: latestOc.id, revision: latestOc.revision, name: latestOc.name });

  // Concurrent creations with the same name must not create two cats with duplicate names.
  r.native.request = origReq;
  const [c1, c2] = await Promise.all([
    r.call('/xbot-api/bots', 'POST', { name: '重名测试', catConfig: ocConfig, idempotencyKey: randomUUID() }),
    r.call('/xbot-api/bots', 'POST', { name: '重名测试', catConfig: ocConfig, idempotencyKey: randomUUID() }),
  ]);
  assert.deepEqual([c1.status, c2.status].sort(), [201, 409]);
  assert.equal(r.native.cats.filter(c => c.name === '重名测试').length, 1);
});

test('pending migrated reservation strips unavailable breedId persistently so retry matches native receipt', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'template-mig-retry-'));
  const workspace = join(dir, 'workspace');
  mkdirSync(join(workspace, '.cat-cafe'), { recursive: true });
  const key = randomUUID();
  const catId = `bot-${(await import('node:crypto')).createHash('sha256').update(key).digest('hex').slice(0, 24)}`;
  const req = {
    name: '待落盘猫',
    catConfig: { runtimeId: 'codex', breed: { mode: 'explicit' as const, breedId: 'maine-coon' }, model: { mode: 'inherit' as const }, effort: { mode: 'inherit' as const }, portrait: { roleDescription: '检查' } },
    idempotencyKey: key,
  };
  const { botCatRequestHash } = await import('../server/native/cat-templates.js');
  writeFileSync(join(workspace, '.cat-cafe', 'bot-cat-templates.json'), JSON.stringify({
    version: 1,
    entries: {},
    creations: {
      [key]: {
        requestHash: botCatRequestHash(req),
        payload: {
          catId, name: '待落盘猫', displayName: '待落盘猫', nickname: '待落盘猫',
          breedId: 'maine-coon', color: { primary: '#5B8C5A', secondary: '#D4E6D3' },
          mentionPatterns: ['@待落盘猫', `@${catId}`], clientId: 'openai',
          configurationSource: 'native_tool', defaultModel: '',
          cli: { command: 'codex', effort: null, defaultArgs: [] },
          roleDescription: '检查',
        },
        sourceTemplate: null,
      },
    },
  }));
  const native = new TemplateFixture();
  const runtime = createApp({ native, dataFile: join(dir, 'presentation.json'), workspace });
  const server = runtime.app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  t.after(async () => { await runtime.close(); await new Promise<void>(r => server.close(() => r())); rmSync(dir, { recursive: true, force: true }); });
  const call = (path: string, body: unknown) => fetch(`http://127.0.0.1:${address.port}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const first = await call('/xbot-api/bots', req);
  assert.equal(first.status, 201);
  const second = await call('/xbot-api/bots', req);
  assert.equal(second.status, 201, 'retry must freeze stripped payload and match native receipt without 409');
  assert.equal(native.cats.length, 1);
  assert.equal((await second.json()).native_id, catId);
});

test('recovery without a reservation strictly rejects changed runtimeId, effort, or portrait fields', async t => {
  const r = await setup(t);
  r.native.availableClients = [{ client: 'opencode', label: 'OpenCode', cli: 'opencode', installed: true, authenticated: true }];
  const key = randomUUID();
  const catId = `bot-${(await import('node:crypto')).createHash('sha256').update(key).digest('hex').slice(0, 24)}`;
  r.native.cats.push({
    id: catId, name: '老OpenCode猫', displayName: '老OpenCode猫', breedId: catId,
    roleDescription: '写代码', personality: '旧性格', teamStrengths: '旧擅长',
    clientId: 'opencode', defaultModel: '', cli: { effort: null },
    mentionPatterns: ['@老OpenCode猫'], color: { primary: '#888888', secondary: '#eeeeee' }, configurationRevision: 'r1',
  } as NativeCat);
  const baseConfig = {
    runtimeId: 'opencode', breed: { mode: 'explicit' as const, breedId: 'dragon-li' },
    model: { mode: 'inherit' as const }, effort: { mode: 'inherit' as const },
    portrait: { roleDescription: '写代码', personality: '旧性格', teamStrengths: '旧擅长' },
  };
  assert.equal((await r.call('/xbot-api/bots', 'POST', { name: '老OpenCode猫', catConfig: { ...baseConfig, runtimeId: null }, idempotencyKey: key })).status, 409);
  assert.equal((await r.call('/xbot-api/bots', 'POST', { name: '老OpenCode猫', catConfig: { ...baseConfig, portrait: { ...baseConfig.portrait, personality: '改了性格' } }, idempotencyKey: key })).status, 409);
  assert.equal((await r.call('/xbot-api/bots', 'POST', { name: '老OpenCode猫', catConfig: { ...baseConfig, portrait: { roleDescription: '写代码' } }, idempotencyKey: key })).status, 409);
  assert.equal((await r.call('/xbot-api/bots', 'POST', { name: '老OpenCode猫', catConfig: { ...baseConfig, effort: { mode: 'explicit', value: 'high' } }, idempotencyKey: key })).status, 409);
  const ok = await r.call('/xbot-api/bots', 'POST', { name: '老OpenCode猫', catConfig: baseConfig, idempotencyKey: key });
  assert.equal(ok.status, 201);
  assert.equal((await ok.json()).native_id, catId);
});
