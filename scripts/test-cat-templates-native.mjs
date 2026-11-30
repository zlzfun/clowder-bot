import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  CatTemplateStore,
  botCatRequestHash,
  botCatTemplateSeeds,
  inferBotCatBreed,
  presentTemplate,
} from '../server/native/cat-templates.ts';
import { catTemplates } from '../tests/native-fixture.ts';
import { root, lock } from './upstream-source.mjs';

const nativeTemplateApiPayload = {
  templates: catTemplates.map(([id, name, roleDescription, personality, teamStrengths, nickname]) => ({
    id,
    name,
    nickname,
    roleDescription,
    personality,
    teamStrengths,
    color: { primary: '#888888', secondary: '#eeeeee' },
  })),
  clientDefaults: {},
};

const inputOf = ({ id, revision, source, ...input }) => structuredClone(input);

const create = (t, { source = () => nativeTemplateApiPayload, legacyFile } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'clowder-template-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, store: new CatTemplateStore(join(dir, 'cat-templates.json'), source, legacyFile) };
};

test('one shipped default per cat identity from unpatched GET /api/cat-templates', () => {
  const original = structuredClone(nativeTemplateApiPayload);
  const { templates, breeds } = botCatTemplateSeeds(nativeTemplateApiPayload);
  assert.equal(templates.length, 8);
  assert.equal(new Set(templates.map(t => t.source.breedId)).size, 8);
  assert.deepEqual(breeds.map(b => b.id), ['ragdoll', 'maine-coon', 'siamese', 'moonshot', 'dsh', 'dragon-li', 'bengal', 'golden-chinchilla']);
  assert.equal(templates.find(t => t.id === 'seed:ragdoll').runtimeId, 'claude');
  assert.equal(templates.find(t => t.id === 'seed:maine-coon').runtimeId, 'codex');
  assert.equal(templates.find(t => t.id === 'seed:moonshot').runtimeId, 'kimi');
  assert.equal(templates.find(t => t.id === 'seed:dsh').runtimeId, null);
  assert.equal(templates.find(t => t.id === 'seed:dragon-li').runtimeId, 'opencode');
  assert.equal(templates.find(t => t.id === 'seed:golden-chinchilla').runtimeId, 'opencode');
  assert.equal(templates.find(t => t.id === 'seed:bengal').runtimeId, 'antigravity');
  assert.deepEqual(nativeTemplateApiPayload, original, 'seeding cannot mutate the source payload');

  const shippedFile = resolve(root, lock.source, 'cat-template.json');
  if (existsSync(shippedFile)) {
    const shipped = JSON.parse(readFileSync(shippedFile, 'utf8'));
    const fromShipped = botCatTemplateSeeds(shipped);
    assert.equal(fromShipped.templates.length, 8);
    assert.deepEqual(fromShipped.breeds.map(b => b.id), breeds.map(b => b.id));
  }
});

test('user overrides and deletion tombstones survive reopening; same-breed custom templates remain independent', async t => {
  const { dir, store } = create(t);
  const seed = await store.get('seed:ragdoll');
  const input = inputOf(seed);
  input.model = { mode: 'explicit', value: 'claude-opus-5-5' };
  const updated = await store.save(input, seed.id, seed.revision);
  assert.equal(updated.revision, seed.revision + 1);
  const reopened = new CatTemplateStore(join(dir, 'cat-templates.json'), () => nativeTemplateApiPayload);
  assert.equal((await reopened.get(seed.id)).model.value, 'claude-opus-5-5');
  const custom = await reopened.save({ ...input, name: '自己的布偶猫' });
  assert.notEqual(custom.id, seed.id);
  await reopened.remove(seed.id, updated.revision);
  const final = new CatTemplateStore(join(dir, 'cat-templates.json'), () => nativeTemplateApiPayload);
  await assert.rejects(() => final.get(seed.id), e => e.status === 404);
  assert.equal((await final.get(custom.id)).name, '自己的布偶猫');
  assert.equal((await final.list()).templates.length, 8);
});

test('Bot factory presets inherit local tool settings and preserve saved overrides', async t => {
  const { dir, store } = create(t);
  const { templates } = await store.list();
  for (const seed of templates) {
    const presented = presentTemplate(seed);
    assert.deepEqual(presented, {
      ...seed,
      breed: { mode: 'explicit', breedId: seed.source.breedId },
      model: { mode: 'inherit' },
      effort: { mode: 'inherit' },
    }, seed.id);
  }
  const seed = await store.get('seed:maine-coon');
  const input = inputOf(seed);
  const saved = await store.save(input, seed.id, seed.revision);
  assert.deepEqual(presentTemplate(saved), saved, 'even saving the original values is an explicit choice');
  const custom = await store.save({ ...input, name: '自己的缅因猫' });
  assert.deepEqual(presentTemplate(custom), custom);
});

test('parallel writes with one revision across separate store instances cannot silently overwrite each other', async t => {
  const { dir, store } = create(t);
  const store2 = new CatTemplateStore(join(dir, 'cat-templates.json'), () => nativeTemplateApiPayload);
  const seed = await store.get('seed:ragdoll');
  const input = inputOf(seed);
  const results = await Promise.allSettled([
    store.save({ ...input, name: 'A' }, seed.id, seed.revision),
    store2.save({ ...input, name: 'B' }, seed.id, seed.revision),
  ]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.status, 409);
  await assert.rejects(() => store.remove(seed.id, seed.revision), e => e.status === 409);
});

test('creation reservation freezes a snapshot, survives template deletion and rejects changed retries', async t => {
  const { dir, store } = create(t);
  const seed = await store.get('seed:ragdoll');
  const { name, nameHint, ...catConfig } = inputOf(seed);
  const input = { name: '一只猫', catConfig, sourceTemplate: { id: seed.id, revision: seed.revision }, idempotencyKey: randomUUID() };
  const payload = { catId: 'test-cat', defaultModel: '', roleDescription: catConfig.portrait.roleDescription };
  await store.reserve(input, payload, 'ragdoll');
  await store.remove(seed.id, seed.revision);
  const reopened = new CatTemplateStore(join(dir, 'cat-templates.json'), () => nativeTemplateApiPayload);
  assert.deepEqual((await reopened.previous(input)).payload, payload);
  assert.deepEqual((await reopened.reserve(input, { defaultModel: 'different' })).payload, payload);
  await assert.rejects(() => reopened.previous({ ...input, name: '改变了名字' }), e => e.status === 409);
  await assert.rejects(() => reopened.reserve({ ...input, idempotencyKey: randomUUID() }, payload), e => e.status === 409);
});

test('non-destructive one-time migration imports legacy P005 store without deleting it', async t => {
  const legacyDir = mkdtempSync(join(tmpdir(), 'clowder-legacy-tpl-'));
  t.after(() => rmSync(legacyDir, { recursive: true, force: true }));
  const legacyFile = join(legacyDir, 'workspace/.cat-cafe/bot-cat-templates.json');
  mkdirSync(join(legacyDir, 'workspace/.cat-cafe'), { recursive: true });
  const customId = `custom:${randomUUID()}`;
  const key = randomUUID();
  const legacyReq = {
    name: '老猫',
    catConfig: { runtimeId: 'codex', breed: { mode: 'explicit', breedId: 'maine-coon' }, model: { mode: 'inherit' }, effort: { mode: 'inherit' }, portrait: { roleDescription: '老模板创建' } },
    idempotencyKey: key,
  };
  const legacyContent = JSON.stringify({
    version: 1,
    entries: {
      [customId]: {
        id: customId, revision: 3, name: '保留自定义模板', nameHint: '老墨',
        runtimeId: 'codex', breed: { mode: 'explicit', breedId: 'maine-coon' },
        model: { mode: 'explicit', value: 'gpt-6-astra' }, effort: { mode: 'inherit' },
        portrait: { roleDescription: '从旧库迁出' }, source: { kind: 'user' },
      },
      'seed:dsh': { deleted: true, revision: 9 },
    },
    creations: {
      [key]: {
        requestHash: botCatRequestHash(legacyReq),
        payload: { catId: 'bot-legacy', name: '老猫' },
        sourceTemplate: null,
      },
    },
  }, null, 2);
  writeFileSync(legacyFile, legacyContent);

  const { store } = create(t, { legacyFile });
  const list = await store.list();
  assert.equal(list.templates.some(tpl => tpl.id === customId && tpl.name === '保留自定义模板'), true);
  assert.equal(list.templates.some(tpl => tpl.id === 'seed:dsh'), false);
  assert.equal((await store.previous(legacyReq))?.payload.catId, 'bot-legacy');
  assert.equal(existsSync(legacyFile), true, 'legacy file must not be deleted');
  assert.equal(readFileSync(legacyFile, 'utf8'), legacyContent, 'legacy file must stay untouched');
});

test('corrupted legacy file fails explicitly without writing an empty presentation file that hides it', async t => {
  const legacyDir = mkdtempSync(join(tmpdir(), 'clowder-bad-legacy-'));
  t.after(() => rmSync(legacyDir, { recursive: true, force: true }));
  const legacyFile = join(legacyDir, 'bot-cat-templates.json');
  writeFileSync(legacyFile, '{corrupt');
  const { store } = create(t, { legacyFile });
  await assert.rejects(() => store.list());
  assert.equal(existsSync(store.file), false, 'must not create empty store hiding legacy file');
});

test('corrupted saved state is reported, never replaced with fresh defaults', async t => {
  const { store } = create(t);
  const seed = await store.get('seed:ragdoll');
  await store.save(inputOf(seed));
  writeFileSync(store.file, '{broken');
  await assert.rejects(() => store.list());
  await assert.rejects(() => store.save(inputOf(seed)));
  assert.equal(readFileSync(store.file, 'utf8'), '{broken');
});

test('model family identity survives subseries and version changes; unknown models need explicit identity', () => {
  for (const model of ['claude-opus-5-5', 'claude-sonnet-5', 'opus', 'fable']) assert.equal(inferBotCatBreed(model), 'ragdoll');
  for (const model of ['gpt-6-astra', 'gpt-5.4', 'gpt-5.3-codex']) assert.equal(inferBotCatBreed(model), 'maine-coon');
  assert.equal(inferBotCatBreed('kimi-code/kimi-for-coding'), 'moonshot');
  assert.equal(inferBotCatBreed('zhipu/glm-5.2'), 'dragon-li');
  assert.equal(inferBotCatBreed('deepseek-v4'), 'dsh');
  assert.equal(inferBotCatBreed('o9'), null);
  assert.equal(inferBotCatBreed('claude-gpt-6'), null);
  assert.equal(inferBotCatBreed('unknown-provider/model'), null);
});
