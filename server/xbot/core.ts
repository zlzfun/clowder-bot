import express, { type Response } from 'express';
import { liveEvent } from '../native/live.js';
import { clip } from '../native/text.js';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { ApiError } from '../errors.js';
import { BotBridge, encode } from '../native/bridge.js';
import type { NativeCat, NativeThread } from '../native/types.js';
import { agentBinding, catFaces } from '../native/agents.js';
import { catConfigSchema, catConfiguration, sourceTemplateSchema } from '../native/cat-templates.js';

// The version shown in 关于 is the package's, read once.
const version: string = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
const label = z.string().trim().min(1).max(64).regex(/^[\p{L}\p{N}_ .-]+$/u, '名字包含不支持的字符');
const seed = z.string().min(1).max(80).regex(/^[^<>\x00-\x1f\x7f]+$/);
const botBody = { name: label, persona: z.string().max(32768).optional(), description: z.string().max(500).optional(),
  avatar_seed: seed.optional(), templateId: z.string().optional(), timezone: z.string().max(80).optional(),
  runtimeId: z.string().max(100).optional(), catConfig: catConfigSchema.optional(),
  sourceTemplate: sourceTemplateSchema.optional(), idempotencyKey: z.string().uuid().optional() };
// A cat from a name: a face (one of the engine's templates, whose portrait the cat starts with) or, with
// `custom` or words of the owner's own, a cat that only takes the face's looks.
// `rev` is the face's `rev` from GET /start: the portrait the owner was shown.
const simpleCat = z.object({ face: z.enum(catFaces).optional(), rev: z.string().min(1).max(64).optional(), custom: z.literal(true).optional(), about: z.string().trim().max(2000).optional(),
  personality: z.string().trim().max(500).optional(), agent: z.string().min(1).max(100).optional() }).strict();
// A group's name is a native thread title, free text unlike a cat's @-mentionable name.
const groupTitle = z.string().trim().min(1).max(64).regex(/^[^<>\x00-\x1f\x7f]+$/, '名字包含不支持的字符');
const sse = (res: Response, event: string, data: unknown) => {
  if (!res.destroyed && !res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
};
const ownerNicknameBody = z.object({ nickname: z.string().nullable() }).strict();
const readCoCreator = (snapshot: unknown): Record<string, unknown> | undefined => {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return undefined;
  const config = (snapshot as { config?: unknown }).config;
  if (!config || typeof config !== 'object' || Array.isArray(config)) return undefined;
  const coCreator = (config as { coCreator?: unknown }).coCreator;
  return coCreator && typeof coCreator === 'object' && !Array.isArray(coCreator)
    ? (coCreator as Record<string, unknown>)
    : undefined;
};
// Upstream packages/shared/src/co-creator-display.ts: legacy prefilled '大当家'
// is inactive until explicitly set by the user (nicknameSource === 'user').
const coCreatorNickname = (coCreator: Record<string, unknown> | undefined): string => {
  if (!coCreator) return '';
  const raw = typeof coCreator.nickname === 'string' ? coCreator.nickname.trim() : '';
  if (!raw) return '';
  if (raw === '大当家' && coCreator.nicknameSource !== 'user') return '';
  return raw;
};
const buildCoCreatorPatch = (cur: Record<string, unknown> | undefined, nickname: string | null): Record<string, unknown> => {
  const src = cur ?? {};
  const name = typeof src.name === 'string' && src.name.trim() ? src.name.trim() : 'co-creator';
  const rawMentions = Array.isArray(src.mentionPatterns)
    ? src.mentionPatterns.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map(v => v.trim())
    : [];
  const mentionPatterns = rawMentions.length > 0 ? rawMentions : ['@co-creator'];
  // Omit optional fields (aliases, timeZone, avatar, color): upstream updateRuntimeCoCreator
  // preserves omitted optional fields, avoiding lost updates from concurrent native writers.
  return { name, mentionPatterns, nickname };
};
export function createXbotCoreRouter(bridge: BotBridge) {
  const { store, native } = bridge;
  const router = express.Router();
  const streams = new Set<Response>();
  let nicknameOp: Promise<void> = Promise.resolve();
  const serializeNickname = <T>(work: () => Promise<T>): Promise<T> => {
    const run = nicknameOp.then(work);
    nicknameOp = run.then(() => undefined, () => undefined);
    return run;
  };
  const bot = (name: string) => bridge.cat(name);
  const direct = async (name: string) => bridge.direct(await bot(name));
  const panel = async (cat: NativeCat) => {
    const thread = await bridge.direct(cat);
    const [memory, queue, runtimes] = await Promise.all([bridge.notes(thread.id), bridge.queue(thread.id), bridge.runtimes()]);
    return { ...bridge.botItem(cat), persona: cat.roleDescription, timezone: store.bot(cat.id).timezone ?? 'Asia/Shanghai',
      agent: agentBinding(cat, runtimes), persona_card: null, memory, routines: [],
      cat_config: catConfiguration(cat, runtimes), source_template: store.bot(cat.id).sourceTemplate ?? null,
      agents: queue.activeInvocations.map(i => ({ id: i.invocationId ?? i.catId, type: 'agent', status: i.status ?? 'running', task: '正在处理', mode: 'chat', steps: 0, started_at: i.startedAt ? new Date(i.startedAt).toISOString() : '', native: i })),
      native: { cat, thread, queue }, memory_description: '这段对话的共享笔记。长期记忆由 Clowder AI 管理。' };
  };
  router.get('/session', async (_req, res) => {
    const [, configSnapshot] = await Promise.all([
      native.request('/api/health'),
      native.request('/api/config').catch(() => null),
    ]);
    const owner_nickname = configSnapshot ? coCreatorNickname(readCoCreator(configSnapshot)) : '';
    const owner_avatar_url = store.state.ownerAvatarData && store.state.ownerAvatarMime
      ? `/xbot-api/owner/avatar?t=${store.state.ownerAvatarUpdated ?? 0}`
      : '';
    res.json({ authed: true, owner: 'local', owner_name: owner_nickname || '你', owner_nickname, owner_avatar_url, app: false, version, build_id: bridge.buildId, tip: '', remote: false, engine: 'clowder-ai' });
  });
  router.get('/bots', async (_req, res) => res.json({ bots: (await bridge.cats()).map(cat => bridge.botItem(cat)) }));
  router.get('/bots/status', async (_req, res) => res.json(await bridge.statuses()));
  router.get('/status', async (_req, res) => res.json(await bridge.statuses()));
  router.get('/groups', async (_req, res) => {
    const cats = await bridge.cats();
    const folders = store.state.folders.map(name => ({ name, bots: cats.filter(c => store.bot(c.id).folder === name).map(c => c.name), ungrouped: false }));
    const ungrouped = cats.filter(c => !store.bot(c.id).folder).map(c => c.name);
    const groups = await Promise.all(store.state.groupThreadIds.map(id => bridge.group(id)));
    res.json({ order: store.state.folders, folders: [...folders.map(f => ({ ...f, count: f.bots.length })), { name: '', bots: ungrouped, count: ungrouped.length, ungrouped: true }], groups: groups.map(t => bridge.groupItem(t, cats)) });
  });
  const deletedTimestamp = (value: unknown): number => {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value) { const ms = Date.parse(value); if (Number.isFinite(ms)) return ms; }
    return 0;
  };
  const deletedIso = (value: unknown): string | null => {
    if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString();
    if (typeof value === 'string' && value) return value;
    return null;
  };
  const groupOps = new Map<string, Promise<unknown>>();
  const serializeGroup = async <T>(id: string, work: () => Promise<T>): Promise<T> => {
    const prev = groupOps.get(id);
    const turn = (prev ?? Promise.resolve()).catch(() => {}).then(work);
    groupOps.set(id, turn);
    try { return await turn; } finally { if (groupOps.get(id) === turn) groupOps.delete(id); }
  };
  const isKnownBotGroup = (thread: NativeThread): boolean => (
    store.state.groupThreadIds.includes(thread.id)
    || (store.state.deletedGroupThreadIds?.includes(thread.id) ?? false)
    || Object.hasOwn(store.state.groupProjects, thread.id)
    || bridge.workspaces.isGroupProjectPath(thread.projectPath)
  );
  const trackDeletedGroup = (id: string) => {
    const deleted = store.state.deletedGroupThreadIds ?? [];
    if (!deleted.includes(id)) {
      deleted.push(id);
      store.state.deletedGroupThreadIds = deleted;
      return true;
    }
    return false;
  };
  router.get('/groups/deleted', async (_req, res) => {
    const [{ threads }, cats] = await Promise.all([
      native.request<{ threads: NativeThread[] }>('/api/threads?deleted=true'),
      bridge.cats(),
    ]);
    const activeIds = new Set(store.state.groupThreadIds);
    const seen = new Set<string>();
    const recoverable: NativeThread[] = [];
    for (const t of threads) {
      if (seen.has(t.id) || !isKnownBotGroup(t)) continue;
      seen.add(t.id);
      recoverable.push(t);
    }
    // Recover any group tracked in deletedGroupThreadIds whose native restore succeeded
    // before a prior confirmation read failed (no longer listed under ?deleted=true).
    const unconfirmed = (store.state.deletedGroupThreadIds ?? []).filter(id => !activeIds.has(id) && !seen.has(id));
    if (unconfirmed.length) {
      const extra = await Promise.all(unconfirmed.map(id => bridge.thread(id).catch(err => {
        if (err instanceof ApiError && err.status === 404) return null;
        throw err;
      })));
      for (const t of extra) {
        if (t && !seen.has(t.id)) {
          seen.add(t.id);
          recoverable.push(t);
        }
      }
    }
    const groups = recoverable
      .sort((a, b) => {
        const diff = deletedTimestamp(b.deletedAt) - deletedTimestamp(a.deletedAt);
        return diff !== 0 ? diff : (b.createdAt ?? 0) - (a.createdAt ?? 0);
      })
      .map(t => ({ ...bridge.groupItem(t, cats), deleted_at: deletedIso(t.deletedAt) }));
    res.json({ groups });
  });
  router.post('/groups/:id/restore', async (req, res) => {
    const id = req.params.id;
    res.json(await serializeGroup(id, async () => {
      const cats = await bridge.cats();
      const isTracked = store.state.groupThreadIds.includes(id);
      if (isTracked) {
        const active = await bridge.thread(id);
        if (!active.deletedAt) return { status: 'ok', group: bridge.groupItem(active, cats) };
      }
      const { threads } = await native.request<{ threads: NativeThread[] }>('/api/threads?deleted=true');
      const target = threads.find(t => t.id === id);
      if (!target) {
        const existing = await bridge.thread(id).catch(() => null);
        if (existing && !existing.deletedAt && isKnownBotGroup(existing)) {
          if (!store.state.groupThreadIds.includes(existing.id)) store.state.groupThreadIds.push(existing.id);
          if (store.state.deletedGroupThreadIds?.length) {
            store.state.deletedGroupThreadIds = store.state.deletedGroupThreadIds.filter(tid => tid !== existing.id);
          }
          store.save();
          return { status: 'ok', group: bridge.groupItem(existing, cats) };
        }
        throw new ApiError(404, '找不到这个已删除的群聊');
      }
      if (!isKnownBotGroup(target)) throw new ApiError(404, '找不到这个已删除的群聊');
      if (trackDeletedGroup(target.id)) store.save();
      await native.request(`/api/threads/${encode(id)}/restore`, { method: 'POST', body: {} });
      const restored = await bridge.thread(id).catch(() => null);
      if (!restored || restored.deletedAt) throw new ApiError(502, '没能确认群聊是否已找回，请刷新后查看');
      if (!store.state.groupThreadIds.includes(restored.id)) store.state.groupThreadIds.push(restored.id);
      if (store.state.deletedGroupThreadIds?.length) {
        store.state.deletedGroupThreadIds = store.state.deletedGroupThreadIds.filter(tid => tid !== restored.id);
      }
      store.save();
      return { status: 'ok', group: bridge.groupItem(restored, cats) };
    }));
  });
  router.get('/notes', (_req, res) => res.json({ notes: [] }));
  router.post('/notes/read', (_req, res) => res.json({ status: 'ok' }));
  // `reactions=1`: this page draws reactions, so a message that is one emoji answering another is given on that row
  // (docs/chat-experience-api.md「回复与表情回应」). A page that does not say so gets every message as a line.
  const view = (query: Record<string, unknown>) => ({ reactions: query.reactions === '1' });
  router.get('/bots/:name/transcript', async (req, res) => res.json(await bridge.transcript(await bot(req.params.name), typeof req.query.before === 'string' ? req.query.before : undefined, view(req.query))));
  router.post('/bots/:name/greeting', async (req, res) => {
    const { expectedThreadId } = z.object({ expectedThreadId: z.string().min(1).max(100) }).strict().parse(req.body);
    res.json(await bridge.greet(await bot(req.params.name), expectedThreadId));
  });
  router.get('/bots/:name/steps', async (req, res) => {
    const thread = await direct(req.params.name), page = await bridge.messages(thread.id);
    res.json({ steps: page.messages.flatMap(m => (m.toolEvents ?? []).map(event => ({ time: new Date(m.timestamp).toISOString(), tool: 'Clowder AI', summary: JSON.stringify(event), native: event }))) });
  });
  router.get('/bots/:name/todos', async (req, res) => {
    const thread = await direct(req.params.name);
    const progress = await native.request(`/api/threads/${encode(thread.id)}/task-progress`);
    res.json({ items: [], native: progress, supported: false, reason: '任务进展请在运行面板查看' });
  });
  router.get('/bots/:name', async (req, res) => res.json(await panel(await bot(req.params.name))));
  router.get('/groups/:id', async (req, res) =>
    res.json(await bridge.groupTranscript(await bridge.group(req.params.id), typeof req.query.before === 'string' ? req.query.before : undefined, view(req.query))));
  router.post('/bots', async (req, res) => {
    const input = z.object({ ...botBody, simple: simpleCat.optional() }).strict().superRefine((value, ctx) => {
      if ((value.catConfig || value.simple) && !value.idempotencyKey) ctx.addIssue({ code: 'custom', path: ['idempotencyKey'], message: '创建猫猫需要请求标识' });
    }).parse(req.body);
    const cat = await bridge.createBot(input);
    // The cat exists either way; a second native step (its starting CLI arguments, keeping it off this computer) may not have gone through.
    const notices = [bridge.startingArgumentsMissing(cat) ? '猫猫建好了，但有一项默认设置没写进去：在对话里让它设提醒可能不生效。到它的资料 → 高级里重新选一次「它用什么思考」就能补上。' : undefined,
      bridge.creationNotice(cat)].filter(Boolean);
    res.status(201).json({ name: cat.name, native_id: cat.id, ...(notices.length ? { notice: notices.join('\n') } : {}) });
  });
  router.patch('/bots/:name', async (req, res) => {
    const cat = await bot(req.params.name);
    const input = z.object({ ...botBody, name: label.optional(), group: z.string().max(80).optional() }).omit({ runtimeId: true, templateId: true, catConfig: true, sourceTemplate: true, idempotencyKey: true }).strict().parse(req.body);
    if (input.group && !store.state.folders.includes(input.group)) throw new ApiError(400, '分组不存在');
    if (input.name && (await bridge.cats()).some(c => c.id !== cat.id && c.name.toLowerCase() === input.name!.toLowerCase())) throw new ApiError(409, '已经有一只叫这个名字的猫猫了', undefined, 'name_taken');
    const update: Record<string, unknown> = {};
    if (input.name) Object.assign(update, { name: input.name, displayName: input.name, nickname: input.name, mentionPatterns: [`@${input.name}`, `@${cat.id}`] });
    if (input.persona !== undefined) update.roleDescription = z.string().trim().min(1).parse(input.persona);
    if (input.description !== undefined) update.teamStrengths = input.description;
    if (Object.keys(update).length) await native.request(`/api/cats/${encode(cat.id)}`, { method: 'PATCH', body: { ...update, expectedRevision: cat.configurationRevision } });
    const meta = store.bot(cat.id);
    if (input.group !== undefined) meta.folder = input.group;
    if (input.timezone !== undefined) meta.timezone = input.timezone;
    if (input.avatar_seed !== undefined) { meta.avatarSeed = input.avatar_seed; delete meta.avatarData; delete meta.avatarMime; }
    store.save(); res.json({ name: input.name ?? cat.name });
  });
  router.post('/bots/:name/pin', async (req, res) => { const cat = await bot(req.params.name); store.bot(cat.id).pinned = z.object({ pinned: z.boolean() }).parse(req.body).pinned; store.save(); res.json({ status: 'ok' }); });
  router.post('/bots/:name/fork', async (req, res) => {
    const input = z.object({ name: label, role: z.string().min(1).max(32768), group: z.string().max(80).optional() }).strict().parse(req.body);
    if (input.group && !store.state.folders.includes(input.group)) throw new ApiError(400, '分组不存在');
    const cat = await bridge.createBot({ name: input.name, persona: input.role }, await bot(req.params.name));
    const notice = bridge.creationNotice(cat);
    store.bot(cat.id).folder = input.group; store.save(); res.json({ name: cat.name, ...(notice ? { notice } : {}) });
  });
  router.delete('/bots/:name', async (req, res) => {
    const cat = await bot(req.params.name);
    // A cat that may be using the computer in a turn it is in the middle of is not deleted (Computer.retire): its conversation is forgotten below.
    await bridge.computer.retire(cat, () => native.request(`/api/cats/${encode(cat.id)}`, { method: 'DELETE', body: { expectedRevision: cat.configurationRevision } }));
    delete store.state.bots[cat.id]; store.save(); res.json({ status: 'ok', history: 'preserved_by_clowder_ai' });
  });
  router.post('/groups', async (req, res) => {
    const input = z.object({ name: groupTitle.optional(), members: z.array(z.string()).min(2).max(10).optional(), projectId: z.string().optional(),
      idempotencyKey: z.uuid().optional() }).strict().parse(req.body);
    if (input.projectId) throw new ApiError(410, '新群聊会自动分配文件目录，无需关联项目');
    if (!input.members) {
      const folder = label.parse(input.name);
      if (store.state.folders.includes(folder)) throw new ApiError(409, '分组已存在');
      store.state.folders.push(folder); store.save(); return res.json({ name: folder });
    }
    const members = await Promise.all(input.members.map(name => bot(name)));
    if (new Set(members.map(c => c.id)).size !== members.length) throw new ApiError(400, '成员不能重复');
    // The key names both the group's directory and the native thread creation, so sending the same
    // request again (an answer that got lost) arrives at the same group instead of making a second one.
    const directoryKey = input.idempotencyKey ?? randomUUID();
    // Unnamed, a group is called after its members; it can be renamed later.
    const joined = members.map(c => c.name).join('、');
    const title = input.name ?? clip(joined, 64);
    const directory = await bridge.workspaces.groupPath(directoryKey);
    if (input.idempotencyKey) {
      // Native answers a repeated key with the thread it made, but applies the request's members to it
      // again (pinned upstream routes/threads.ts), which would undo a member change made since and skip
      // the busy-member check. A group this key already made is answered as it is now, without replaying.
      const made = (await Promise.all(store.state.groupThreadIds.map(id => bridge.thread(id)))).find(known => known.projectPath === directory);
      if (made) return res.json(bridge.groupItem(made, await bridge.cats()));
    }
    const thread = await bridge.newThread(title, members.map(c => c.id), directoryKey, directory);
    if (!store.state.groupThreadIds.includes(thread.id)) { store.state.groupThreadIds.push(thread.id); store.save(); }
    res.status(201).json(bridge.groupItem(thread, members));
  });
  // One edit, delete, or restore of a group at a time: each works from the state native has at that moment.
  router.patch('/groups/:name', async (req, res) => {
    const names = z.array(z.string()).min(1).max(10);
    const input = z.object({ name: groupTitle.optional(), members: z.array(z.string()).min(2).max(10).optional(), add: names.optional(), remove: names.optional() }).strict()
      .refine(value => value.name !== undefined || value.members !== undefined || value.add !== undefined || value.remove !== undefined, { message: '没有要修改的内容' })
      .refine(value => !(value.members && (value.add || value.remove)), { message: '成员只能用一种方式修改' }).parse(req.body);
    const index = store.state.folders.indexOf(req.params.name);
    if (index >= 0) {
      if (input.members || input.add || input.remove) throw new ApiError(400, '分组没有成员设置');
      const name = label.parse(input.name);
      if (store.state.folders.includes(name) && name !== req.params.name) throw new ApiError(409, '分组已存在');
      store.state.folders[index] = name;
      for (const meta of Object.values(store.state.bots)) if (meta.folder === req.params.name) meta.folder = name;
      store.save(); return res.json({ name });
    }
    // A group chat: its name is the native thread title, its members the native preferredCats.
    const id = (await bridge.group(req.params.name)).id;
    const edit = async () => {
      const thread = await bridge.group(id), update: Record<string, unknown> = {}, current = thread.preferredCats ?? [];
      if (input.name !== undefined) update.title = input.name;
      let next: string[] | undefined;
      if (input.members) {
        const members = await Promise.all(input.members.map(name => bot(name)));
        if (new Set(members.map(c => c.id)).size !== members.length) throw new ApiError(400, '成员不能重复');
        next = members.map(c => c.id);
      } else if (input.add || input.remove) {
        // What the owner meant — "add this cat", "take that one out" — applied to the roster as it is now,
        // so a page that has not caught up with another change cannot undo it by sending its old list.
        const adding = (await Promise.all((input.add ?? []).map(name => bot(name)))).map(c => c.id);
        const removing = new Set((await Promise.all((input.remove ?? []).map(name => bot(name)))).map(c => c.id));
        if (adding.some(cat => removing.has(cat))) throw new ApiError(400, '不能同时加入和移出同一只猫猫');
        next = [...current.filter(cat => !removing.has(cat)), ...[...new Set(adding)].filter(cat => !current.includes(cat))];
        if (next.length < 2) throw new ApiError(400, '群聊里至少要有两只猫猫');
        if (next.length > 10) throw new ApiError(400, '一个群聊最多 10 只猫猫');
      }
      if (next) {
        const kept = new Set(next), leaving = current.filter(cat => !kept.has(cat));
        if (leaving.length) {
          // Leaving the group does not stop what a cat is doing there; say so instead of pretending it did.
          const work = await bridge.queue(thread.id);
          const busy = leaving.find(cat => work.activeInvocations.some(i => i.catId === cat)
            || work.queue.some(entry => entry.targetCatId === cat || entry.targetCats?.includes(cat)));
          if (busy) throw new ApiError(409, '有猫猫还在这个群里处理事情，等它做完或先停止，再把它移出');
        }
        update.preferredCats = next;
      }
      await native.request(`/api/threads/${encode(thread.id)}`, { method: 'PATCH', body: update });
      return { ...bridge.groupItem(await bridge.thread(thread.id), await bridge.cats()), name: input.name ?? thread.title ?? '群聊' };
    };
    res.json(await serializeGroup(id, edit));
  });
  router.delete('/groups/:name', async (req, res) => {
    if (store.state.folders.includes(req.params.name)) {
      store.state.folders = store.state.folders.filter(n => n !== req.params.name);
      for (const meta of Object.values(store.state.bots)) if (meta.folder === req.params.name) delete meta.folder;
      store.save();
    } else {
      const thread = await bridge.group(req.params.name);
      await serializeGroup(thread.id, async () => {
        if (!store.state.groupThreadIds.includes(thread.id)) throw new ApiError(404, '找不到这个群聊');
        await native.request(`/api/threads/${encode(thread.id)}`, { method: 'DELETE' });
        store.state.groupThreadIds = store.state.groupThreadIds.filter(id => id !== thread.id);
        trackDeletedGroup(thread.id);
        store.save();
      });
    }
    res.json({ status: 'ok' });
  });
  const validateAvatar = (bytes: Buffer, mime: string) => {
    if (bytes.length > 2 * 1024 * 1024 || bytes.length < 12) throw new ApiError(400, '头像必须是 2 MB 以内的有效图片');
    const valid = (mime === 'image/png' && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
      || (mime === 'image/jpeg' && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)
      || (mime === 'image/gif' && /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString()))
      || (mime === 'image/webp' && bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP');
    if (!valid) throw new ApiError(415, '只支持 PNG、JPEG、GIF 和 WebP 图片');
  };
  const hasFileFieldName = (disp: string): boolean => {
    if (!/^content-disposition:\s*form-data(?:\s*;|\s*$)/i.test(disp)) return false;
    let i = disp.indexOf(';') + 1;
    while (i > 0 && i < disp.length) {
      let inQuote = false, end = i;
      while (end < disp.length) {
        const ch = disp[end]!;
        if (ch === '\\' && inQuote) { end += 2; continue; }
        if (ch === '"') inQuote = !inQuote;
        else if (ch === ';' && !inQuote) break;
        end++;
      }
      if (disp.slice(i, end).trim() === 'name="file"') return true;
      i = end < disp.length ? end + 1 : 0;
    }
    return false;
  };
  const parseAvatarUpload = (req: express.Request): { bytes: Buffer; mime: string } => {
    const boundary = req.headers['content-type']?.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i)?.slice(1).find(Boolean);
    if (!boundary || boundary.length > 200 || !Buffer.isBuffer(req.body)) throw new ApiError(400, '需要上传头像文件');
    const dashBoundary = Buffer.from(`--${boundary}`), crlf = Buffer.from('\r\n'), crlf2 = Buffer.from('\r\n\r\n');
    const crlfBoundary = Buffer.concat([crlf, dashBoundary]);
    const bytes = req.body as Buffer;
    const isPadding = (at: number, allowEof: boolean): boolean => {
      let k = at;
      while (k < bytes.length && (bytes[k] === 0x20 || bytes[k] === 0x09)) k++;
      return (allowEof && k === bytes.length) || bytes.subarray(k, k + 2).equals(crlf);
    };
    let pos = bytes.subarray(0, dashBoundary.length).equals(dashBoundary) ? 0 : bytes.indexOf(crlfBoundary);
    if (pos > 0) pos += 2;
    let avatar: Buffer | undefined, mime = '', sawClose = false;
    while (pos >= 0 && bytes.subarray(pos, pos + dashBoundary.length).equals(dashBoundary)) {
      const afterStart = pos + dashBoundary.length;
      if (bytes.subarray(afterStart, afterStart + 2).equals(Buffer.from('--')) && isPadding(afterStart + 2, true)) { sawClose = true; break; }
      if (!isPadding(afterStart, false)) break;
      const headerStart = bytes.indexOf(crlf, afterStart) + 2;
      const headEnd = bytes.indexOf(crlf2, headerStart);
      if (headEnd < 0) throw new ApiError(400, '上传格式不正确');
      let search = headEnd + 4, next = -1, isClose = false;
      while (search < bytes.length) {
        const cand = bytes.indexOf(crlfBoundary, search);
        if (cand < 0) break;
        const after = cand + crlfBoundary.length;
        if (isPadding(after, false)) { next = cand; break; }
        if (bytes.subarray(after, after + 2).equals(Buffer.from('--')) && isPadding(after + 2, true)) {
          next = cand; isClose = true; break;
        }
        search = cand + 2;
      }
      if (next < 0) throw new ApiError(400, '上传数据不完整');
      const headers = bytes.subarray(headerStart, headEnd).toString('utf8').split('\r\n');
      const disp = headers.find(h => /^content-disposition:/i.test(h)) ?? '';
      if (!avatar && hasFileFieldName(disp)) {
        avatar = bytes.subarray(headEnd + 4, next);
        const ct = headers.find(h => /^content-type:/i.test(h)) ?? '';
        mime = ct.match(/^content-type:\s*([^\s;]+)/i)?.[1]?.toLowerCase() ?? '';
      }
      if (isClose) { sawClose = true; break; }
      pos = next + 2;
    }
    if (!sawClose) throw new ApiError(400, '上传数据不完整');
    if (!avatar) throw new ApiError(400, '未收到头像文件');
    validateAvatar(avatar, mime);
    return { bytes: avatar, mime };
  };
  const saveOwnerAvatar = (next?: { data: string; mime: string; updated: number }) => {
    const prev = {
      ownerAvatarData: store.state.ownerAvatarData,
      ownerAvatarMime: store.state.ownerAvatarMime,
      ownerAvatarUpdated: store.state.ownerAvatarUpdated,
    };
    if (next) Object.assign(store.state, { ownerAvatarData: next.data, ownerAvatarMime: next.mime, ownerAvatarUpdated: next.updated });
    else { delete store.state.ownerAvatarData; delete store.state.ownerAvatarMime; delete store.state.ownerAvatarUpdated; }
    try { store.save(); }
    catch (err) {
      if (prev.ownerAvatarData !== undefined) store.state.ownerAvatarData = prev.ownerAvatarData; else delete store.state.ownerAvatarData;
      if (prev.ownerAvatarMime !== undefined) store.state.ownerAvatarMime = prev.ownerAvatarMime; else delete store.state.ownerAvatarMime;
      if (prev.ownerAvatarUpdated !== undefined) store.state.ownerAvatarUpdated = prev.ownerAvatarUpdated; else delete store.state.ownerAvatarUpdated;
      throw err;
    }
  };
  const ownerAvatarHeaders = (mime: string) => ({
    'Content-Type': mime,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': 'private, no-cache',
  });
  router.get('/owner/avatar', (_req, res) => {
    if (!store.state.ownerAvatarData || !store.state.ownerAvatarMime) throw new ApiError(404, '尚未设置自定义头像');
    res.set(ownerAvatarHeaders(store.state.ownerAvatarMime)).send(Buffer.from(store.state.ownerAvatarData, 'base64'));
  });
  router.post('/owner/avatar', express.raw({ type: 'multipart/form-data', limit: '3mb' }), (req, res) => {
    const { bytes, mime } = parseAvatarUpload(req);
    const now = Date.now(), updated = now > (store.state.ownerAvatarUpdated ?? 0) ? now : (store.state.ownerAvatarUpdated ?? 0) + 1;
    saveOwnerAvatar({ data: bytes.toString('base64'), mime, updated });
    res.json({ avatar: 'custom', avatar_url: `/xbot-api/owner/avatar?t=${updated}` });
  });
  router.delete('/owner/avatar', (_req, res) => {
    saveOwnerAvatar();
    res.json({ avatar: 'generated', avatar_url: '' });
  });
  router.get('/owner/nickname', async (_req, res) => {
    const snapshot = await native.request('/api/config');
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot) || !('config' in snapshot) || !snapshot.config || typeof snapshot.config !== 'object') {
      throw new ApiError(502, '没能读到称呼设置');
    }
    res.json({ nickname: coCreatorNickname(readCoCreator(snapshot)) });
  });
  router.put('/owner/nickname', async (req, res) => {
    const { nickname } = ownerNicknameBody.parse(req.body);
    if (nickname !== null && /[\r\n\x00-\x1f\x7f]/.test(nickname)) {
      throw new ApiError(400, '称呼最多 64 个字，且不能换行');
    }
    const trimmed = (nickname ?? '').trim();
    if (trimmed.length > 64) {
      throw new ApiError(400, '称呼最多 64 个字，且不能换行');
    }
    const result = await serializeNickname(async () => {
      const snapshot = await native.request('/api/config');
      if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot) || !('config' in snapshot) || !snapshot.config || typeof snapshot.config !== 'object') {
        throw new ApiError(502, '没能读到当前设置，这次没有保存');
      }
      const patch = buildCoCreatorPatch(readCoCreator(snapshot), trimmed || null);
      const updated = await native.request('/api/config/co-creator', { method: 'PATCH', body: patch });
      const nextCoCreator = readCoCreator(updated);
      const confirmed = nextCoCreator ? coCreatorNickname(nextCoCreator) : undefined;
      if (confirmed !== trimmed) {
        throw new ApiError(502, trimmed
          ? '没能确认称呼是否已保存，请刷新后查看'
          : '没能确认称呼是否已恢复默认，请刷新后查看');
      }
      return { nickname: confirmed, owner_name: confirmed || '你' };
    });
    res.json(result);
  });
  router.get('/bots/:name/avatar', async (req, res) => {
    const meta = store.bot((await bot(req.params.name)).id);
    if (!meta.avatarData) throw new ApiError(404, '这只猫猫用的是自带的头像');
    res.set({ 'Content-Type': meta.avatarMime!, 'X-Content-Type-Options': 'nosniff' }).send(Buffer.from(meta.avatarData, 'base64'));
  });
  router.post('/bots/:name/avatar', express.raw({ type: 'multipart/form-data', limit: '3mb' }), async (req, res) => {
    const cat = await bot(req.params.name);
    const { bytes, mime } = parseAvatarUpload(req);
    Object.assign(store.bot(cat.id), { avatarData: bytes.toString('base64'), avatarMime: mime, avatarUpdated: Date.now() });
    store.save(); res.json({ avatar: 'custom', avatar_seed: bridge.botItem(cat).avatar_seed });
  });
  router.delete('/bots/:name/avatar', async (req, res) => {
    const cat = await bot(req.params.name), meta = store.bot(cat.id);
    delete meta.avatarData; delete meta.avatarMime; delete meta.avatarUpdated; delete meta.avatarSeed;
    store.save(); res.json({ avatar: 'generated', avatar_seed: bridge.botItem(cat).avatar_seed });
  });
  router.get('/bots/:name/template', async (req, res) => {
    const cat = await bot(req.params.name), meta = store.bot(cat.id);
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encode(cat.name)}.json`);
    res.json({ name: cat.name, description: cat.teamStrengths ?? '', persona: cat.roleDescription, timezone: meta.timezone ?? 'Asia/Shanghai', avatar: meta.avatarData ?? '', avatar_mime: meta.avatarMime ?? '', avatar_seed: bridge.botItem(cat).avatar_seed, routines: [], templateId: bridge.botItem(cat).templateId });
  });
  router.post('/bots/import', async (req, res) => {
    const input = z.object({ ...botBody, avatar: z.string().max(3_000_000).optional(), avatar_mime: z.string().max(80).optional(), routines: z.array(z.unknown()).max(100).optional() }).strict().parse(req.body);
    if (input.routines?.length) throw new ApiError(422, '定时不能随导入一起带过来，请在猫猫的「定时」里重新设置');
    if (input.avatar) validateAvatar(Buffer.from(input.avatar, 'base64'), input.avatar_mime ?? '');
    const cat = await bridge.createBot(input);
    if (input.avatar) Object.assign(store.bot(cat.id), { avatarData: input.avatar, avatarMime: input.avatar_mime, avatarUpdated: Date.now() });
    const notice = bridge.creationNotice(cat);
    store.save(); res.json({ name: cat.name, ...(notice ? { notice } : {}) });
  });
  router.get('/bots/:name/export', async (req, res) => {
    const cat = await bot(req.params.name), thread = await bridge.direct(cat);
    const jsonl = req.query.format === 'jsonl';
    const rows = await bridge.allMessages(thread.id);
    res.type(jsonl ? 'application/x-ndjson' : 'text/markdown');
    res.send(jsonl ? rows.map(r => JSON.stringify(r)).join('\n') : `# ${cat.name}\n\n${rows.map(r => `## ${r.type} · ${new Date(r.timestamp).toISOString()}\n\n${r.content}`).join('\n\n')}`);
  });
  for (const action of ['stop', 'cancel']) router.post(`/bots/:name/${action}`, async (req, res) => {
    const cat = await bot(req.params.name), thread = await bridge.direct(cat); res.json(await bridge.stop(thread.id));
  });
  router.post('/bots/:name/agents/:run/cancel', async (req, res) => {
    const cat = await bot(req.params.name), thread = await bridge.direct(cat), queue = await bridge.queue(thread.id);
    const run = queue.activeInvocations.find(i => i.invocationId === req.params.run || i.catId === req.params.run);
    if (!run) throw new ApiError(404, '这个任务已结束或不存在');
    res.json(await bridge.stop(thread.id, run.catId));
  });
  router.post('/groups/:id/stop', async (req, res) => res.json(await bridge.stop((await bridge.group(req.params.id)).id)));
  router.post('/bots/:name/new', async (req, res) => {
    // Optional: the conversation the page is showing. A view that is no longer current must not start a new one.
    const { expectedThreadId } = z.object({ expectedThreadId: z.string().min(1).max(200).optional() }).strict().parse(req.body ?? {});
    const cat = await bot(req.params.name);
    if (expectedThreadId && (await bridge.direct(cat)).id !== expectedThreadId) throw new ApiError(409, '对话已变化，请刷新后重试');
    const thread = await bridge.workspaces.newConversation(cat);
    res.json({ status: 'ok', conversation_id: thread.id });
  });
  router.post('/bots/:name/compact', async (req, res) => {
    const cat = await bot(req.params.name), thread = await bridge.direct(cat);
    res.json(await native.request(`/api/threads/${encode(thread.id)}/sessions/${encode(cat.id)}/compact-native`, { method: 'POST', body: {} }));
  });
  router.get('/bots/:name/memory', async (req, res) => res.json({ memory: await bridge.notes((await direct(req.params.name)).id) }));
  router.post('/bots/:name/memory', async (req, res) => {
    const input = z.object({ text: z.string().trim().min(1).max(10000), scope: z.literal('conversation').default('conversation') }).strict().parse(req.body);
    const thread = await direct(req.params.name), key = `note-${randomUUID()}`;
    await native.request('/api/memory', { method: 'POST', body: { threadId: thread.id, key, value: input.text, updatedBy: 'user' } });
    res.status(201).json({ id: key, scope: 'conversation', text: input.text });
  });
  router.delete('/bots/:name/memory/:memoryId', async (req, res) => {
    const thread = await direct(req.params.name);
    await native.request(`/api/memory?${new URLSearchParams({ threadId: thread.id, key: req.params.memoryId })}`, { method: 'DELETE' });
    res.json({ status: 'ok' });
  });
  router.get('/bots/:name/context', async (req, res) => {
    const cat = await bot(req.params.name), thread = await bridge.direct(cat);
    res.json({ ceiling: cat.resolvedContext?.windowTokens ?? 0, target: cat.resolvedContext?.inputCeilingTokens ?? 0, requests: [], detail: null,
      native: await native.request(`/api/threads/${encode(thread.id)}/sessions?catId=${encode(cat.id)}`), reason: '对话记录与用量请在运行面板查看；这里不估算 Token 消耗。' });
  });
  router.get('/bots/:name/peers/:peer/messages', async (req, res) => {
    const [left, right, cats] = await Promise.all([bot(req.params.name), bot(req.params.peer), bridge.cats()]);
    const threads = await Promise.all(store.state.groupThreadIds.map(id => bridge.group(id)));
    const pages = await Promise.all(threads.filter(t => t.preferredCats?.includes(left.id) && t.preferredCats.includes(right.id)).map(t => bridge.messages(t.id)));
    res.json({ messages: pages.flatMap(p => p.messages).filter(m => m.catId === left.id || m.catId === right.id).map(m => ({ id: m.id, time: new Date(m.timestamp).toISOString(), sender: cats.find(c => c.id === m.catId)?.name, kind: 'bot', text: m.content })), more: pages.some(p => p.hasMore) });
  });
  const messageBody = z.object({ text: z.string().trim().max(100000), reply_to: z.number().int().positive().optional(), images: z.array(z.string()).max(4).optional(),
    attachments: z.array(z.uuid()).max(8).optional(), expectedThreadId: z.string().min(1).optional(), idempotencyKey: z.uuid().optional(),
  }).strict().refine(v => v.text.length > 0 || !!v.attachments?.length, { message: '请填写消息或选择附件' });
  router.post('/bots/:name/messages', async (req, res) => {
    const input = messageBody.parse(req.body);
    if (input.images?.length) throw new ApiError(422, '图片请作为附件发送');
    const cat = await bot(req.params.name), thread = await bridge.direct(cat);
    const receipt = await bridge.send(thread, input, cat);
    // Native HTTP acknowledges durable admission. Do not hold a fake run open or cancel on disconnect.
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    sse(res, 'queued', receipt); sse(res, 'done', { background: true, native: receipt }); res.end();
  });
  router.post('/groups/:id/messages', async (req, res) => {
    const input = messageBody.parse(req.body);
    if (input.images?.length) throw new ApiError(422, '图片请作为附件发送');
    const receipt = await bridge.send(await bridge.group(req.params.id), input);
    res.status(202).json({ ...receipt, status: 'queued' });
  });
  router.get('/runtime/threads/:id/events', async (req, res) => {
    const id = req.params.id;
    await bridge.thread(id); // Native ownership read precedes joining the socket room.
    let ready = false;
    const release = await native.subscribe(id, event => {
      if (!ready) return;
      if (res.writableLength > 1_000_000) { res.end(); return; }
      sse(res, 'native', event);
      // The same event in the few fields a chat needs to draw a reply as it is written.
      const live = liveEvent(event, id);
      if (live) sse(res, 'live', live);
    });
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' }); res.flushHeaders();
    ready = true;
    streams.add(res); sse(res, 'native', { type: 'resync', threadId: id });
    const heartbeat = setInterval(() => { if (!res.destroyed) res.write(': heartbeat\n\n'); }, 20_000);
    res.on('close', () => { clearInterval(heartbeat); release(); streams.delete(res); });
  });
  return { router, close: () => { for (const res of streams) res.end(); streams.clear(); } };
}
