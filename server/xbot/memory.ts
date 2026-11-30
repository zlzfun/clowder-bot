import { randomUUID } from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { ApiError } from '../errors.js';
import type { NativeTransport } from '../native/types.js';

const kindSchema = z.enum(['profile', 'taste']);
const idSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/);
const revisionSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const requestIdSchema = z.string().trim().min(32).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const matterRevisionSchema = z.coerce.number().int().positive();

const profileActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('replace_content'),
    expectedRevision: revisionSchema,
    requestId: requestIdSchema.optional(),
    content: z.string().trim().min(1).max(20_000),
  }).strict(),
  z.object({
    action: z.literal('hard_forget'),
    expectedRevision: revisionSchema,
    requestId: requestIdSchema.optional(),
    confirmed: z.literal(true),
  }).strict(),
]);

const tasteCorrectionPatchSchema = z.object({
  takeaway: z.string().trim().min(1).max(500).nullable().optional(),
  scene: z.string().trim().min(1).max(8_000).optional(),
}).strict().refine((patch) => patch.takeaway !== undefined || patch.scene !== undefined, {
  message: '请至少修改一项内容',
});

const tasteActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('correct'),
    expectedRevision: revisionSchema,
    requestId: requestIdSchema.optional(),
    patch: tasteCorrectionPatchSchema,
  }).strict(),
  z.object({
    action: z.literal('confirm_takeaway'),
    expectedRevision: revisionSchema,
    requestId: requestIdSchema.optional(),
    candidateRevision: revisionSchema,
    takeaway: z.string().trim().min(1).max(500),
  }).strict(),
  z.object({
    action: z.literal('retire'),
    expectedRevision: revisionSchema,
    requestId: requestIdSchema.optional(),
  }).strict(),
  z.object({
    action: z.literal('hard_forget'),
    expectedRevision: revisionSchema,
    requestId: requestIdSchema.optional(),
    confirmed: z.literal(true),
  }).strict(),
]);
const mattersCatalogQuerySchema = z.object({
  query: z.string().trim().min(1).max(200).optional(),
  cursor: z.string().min(1).max(2000).optional(),
  limit: z.coerce.number().int().min(1).max(30).optional(),
}).strict();
const matterDetailQuerySchema = z.object({
  cursor: z.string().min(1).max(2000).optional(),
  limit: z.coerce.number().int().min(1).max(30).optional(),
  expectedRevision: matterRevisionSchema.optional(),
  history: z.enum(['true', 'false']).optional(),
}).strict();
const record = (value: unknown): Record<string, any> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {};
const strings = (value: unknown) => Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
const validId = (value: unknown) => typeof value === 'string' && idSchema.safeParse(value).success ? value : undefined;
const isMatterUnavailable = (error: unknown) =>
  error instanceof ApiError && error.status === 503 &&
  (error.message === 'matter_memory_unavailable' || record(error.details).error === 'matter_memory_unavailable');

function translateMatterError(error: unknown): never {
  if (error instanceof ApiError) {
    const code = typeof record(error.details).error === 'string' ? record(error.details).error : error.message;
    if (isMatterUnavailable(error)) throw new ApiError(503, '事项记忆当前不可用', error.details, 'matter_memory_unavailable');
    if (error.status === 404 && code === 'not_available') throw new ApiError(404, '没有找到这条事项，或当前没有权限查看', error.details, 'not_available');
    if (error.status === 409 && code === 'stale_revision') throw new ApiError(409, '这条事项已经更新，重新读取后再试', error.details, 'stale_revision');
    if (error.status === 400 && code === 'invalid_cursor') throw new ApiError(400, '分页位置已失效，请重新读取', error.details, 'invalid_cursor');
  }
  throw error;
}

function translateOwnerActionError(error: unknown): never {
  if (error instanceof ApiError) {
    const code = typeof record(error.details).error === 'string' ? record(error.details).error : error.message;
    if (code === 'stale_revision') throw new ApiError(409, '这条记忆已经更新，重新读取后再试', error.details, 'stale_revision');
    if (code === 'source_unavailable') throw new ApiError(409, '这条记忆的来源当前不可读，重新读取后再试', error.details, 'source_unavailable');
    if (code === 'candidate_unavailable') throw new ApiError(409, '这条待确认的要点已经变化，重新读取后再试', error.details, 'candidate_unavailable');
    if (code === 'conflict') throw new ApiError(409, '这条记忆当前有冲突的改动，重新读取后再试', error.details, 'conflict');
    if (code === 'idempotency_conflict') throw new ApiError(409, '这次修改和之前的请求不一致，重新读取后再试', error.details, 'idempotency_conflict');
    if (code === 'not_available') throw new ApiError(404, '没有找到这条记忆，或当前已无法修改', error.details, 'not_available');
    if (code === 'invalid_content') throw new ApiError(400, '修改后的内容不符合要求，请精简或调整后再试', error.details, 'invalid_content');
    if (code === 'invalid_request') throw new ApiError(400, '提交的修改格式不正确', error.details, 'invalid_request');
    if (code === 'invalid_action' || error.status === 403 || error.status === 401) {
      throw new ApiError(error.status === 401 ? 401 : 403, '当前没有权限修改这条记忆', error.details, 'invalid_action');
    }
    if (code === 'mutation_unavailable' || error.status === 503) {
      throw new ApiError(503, '记忆修改暂时不可用，若已提交请重新读取后再确认', error.details, 'mutation_unavailable');
    }
  }
  throw error;
}

/** Owner-only native reads and lifecycle action forwarding. No local memory persistence or duplicate stores in Bot. */
export function createMemoryRouter(native: NativeTransport) {
  const router = express.Router();
  router.get('/memory/matters', async (req, res) => {
    const query = mattersCatalogQuerySchema.parse(req.query);
    const search = new URLSearchParams();
    if (query.query !== undefined) search.set('query', query.query);
    if (query.cursor !== undefined) search.set('cursor', query.cursor);
    if (query.limit !== undefined) search.set('limit', String(query.limit));
    const qs = search.toString();
    let data: Record<string, any>;
    try {
      data = record(await native.request(`/api/memory/matters${qs ? `?${qs}` : ''}`));
    } catch (error) {
      if (isMatterUnavailable(error)) return res.json({ kind: 'matters', readStatus: 'unavailable', entries: [] });
      translateMatterError(error);
    }
    if (!Array.isArray(data.items)) throw new ApiError(502, '记忆返回格式不完整，请稍后重试');
    let unavailableCount = 0;
    const entries = [];
    for (const raw of data.items) {
      const item = record(raw);
      const rev = matterRevisionSchema.safeParse(item.revision);
      if (!idSchema.safeParse(item.matterId).success || !rev.success || typeof item.revision !== 'number')
        throw new ApiError(502, '记忆条目缺少有效标识或版本');
      if (item.unavailable === true) { unavailableCount++; continue; }
      entries.push({
        id: item.matterId,
        title: typeof item.title === 'string' && item.title.trim() ? item.title : '未命名事项',
        content: typeof item.description === 'string' ? item.description : '',
        revision: rev.data,
        status: ['active', 'retired'].includes(item.status) ? item.status : 'unknown',
        entryCount: Number.isSafeInteger(item.entryCount) && item.entryCount >= 0 ? item.entryCount : 0,
        ...(item.summaryStatus === 'sources_changed' ? { summaryStatus: 'sources_changed' as const } : {}),
        ...(typeof item.updatedAt === 'number' || typeof item.updatedAt === 'string' ? { updatedAt: item.updatedAt } : {}),
        ...(typeof item.createdAt === 'number' || typeof item.createdAt === 'string' ? { createdAt: item.createdAt } : {}),
      });
    }
    const readStatus = unavailableCount > 0 ? (entries.length > 0 ? 'partial' : 'unavailable') : 'ready';
    const nextCursor = typeof data.nextCursor === 'string' && data.nextCursor ? data.nextCursor : undefined;
    res.json({ kind: 'matters', readStatus, entries, ...(nextCursor ? { nextCursor } : {}) });
  });
  router.get('/memory/matters/:id', async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const query = matterDetailQuerySchema.parse(req.query);
    const search = new URLSearchParams();
    if (query.cursor !== undefined) search.set('cursor', query.cursor);
    if (query.limit !== undefined) search.set('limit', String(query.limit));
    if (query.expectedRevision !== undefined) search.set('expectedRevision', String(query.expectedRevision));
    if (query.history !== undefined) search.set('history', query.history);
    const qs = search.toString();
    let data: Record<string, any>;
    try {
      data = record(await native.request(`/api/memory/matters/${encodeURIComponent(id)}${qs ? `?${qs}` : ''}`));
    } catch (error) {
      translateMatterError(error);
    }
    const matter = record(data.matter);
    const rev = matterRevisionSchema.safeParse(matter.revision);
    if (!idSchema.safeParse(matter.matterId).success || !rev.success || typeof matter.revision !== 'number' || !Array.isArray(data.entries))
      throw new ApiError(502, '记忆返回格式不完整，请稍后重试');
    const entries = data.entries.map((raw: unknown) => {
      const entry = record(raw);
      if (!idSchema.safeParse(entry.entryId).success) throw new ApiError(502, '记忆条目缺少有效标识或版本');
      const src = record(entry.source);
      const threadId = validId(src.threadId);
      const messageId = validId(src.messageId);
      const canOpen = Boolean(threadId && messageId);
      const sourceStatus = ['current', 'changed', 'thread_only'].includes(entry.sourceStatus) ? entry.sourceStatus : 'unknown';
      const occurredAt = typeof src.timestamp === 'number' || typeof src.timestamp === 'string' ? src.timestamp : null;
      return {
        id: entry.entryId,
        status: ['active', 'superseded', 'retired'].includes(entry.status) ? entry.status : 'unknown',
        sourceStatus,
        ...(typeof entry.summary === 'string' && entry.summary.trim() ? { summary: entry.summary } : {}),
        ...(typeof entry.quote === 'string' && sourceStatus === 'current' ? { quote: entry.quote } : {}),
        ...(typeof entry.recordedAt === 'number' || typeof entry.recordedAt === 'string' ? { recordedAt: entry.recordedAt } : {}),
        source: {
          canOpen,
          ...(threadId ? { threadId } : {}),
          ...(messageId ? { messageId } : {}),
          occurredAt,
        },
      };
    });
    const nextCursor = typeof data.nextCursor === 'string' && data.nextCursor ? data.nextCursor : undefined;
    res.json({
      matter: {
        id: matter.matterId,
        title: typeof matter.title === 'string' && matter.title.trim() ? matter.title : '未命名事项',
        content: typeof matter.description === 'string' ? matter.description : '',
        revision: rev.data,
        status: ['active', 'retired'].includes(matter.status) ? matter.status : 'unknown',
        ...(data.summaryStatus === 'sources_changed' ? { summaryStatus: 'sources_changed' as const } : {}),
        ...(typeof matter.updatedAt === 'number' || typeof matter.updatedAt === 'string' ? { updatedAt: matter.updatedAt } : {}),
        ...(typeof matter.createdAt === 'number' || typeof matter.createdAt === 'string' ? { createdAt: matter.createdAt } : {}),
      },
      entries,
      ...(nextCursor ? { nextCursor } : {}),
    });
  });
  router.get('/memory/:kind', async (req, res) => {
    const kind = kindSchema.parse(req.params.kind);
    const data = record(await native.request(`/api/memory/${kind}`));
    if (!['ready', 'partial', 'unavailable'].includes(data.readStatus) || !Array.isArray(data.entries))
      throw new ApiError(502, '记忆返回格式不完整，请稍后重试');
    const entries = data.entries.map((raw: unknown) => {
      const item = record(raw);
      if (!idSchema.safeParse(item.id).success || !revisionSchema.safeParse(item.revision).success)
        throw new ApiError(502, '记忆条目缺少有效标识或版本');
      const pending = kind === 'profile'
        ? (Array.isArray(item.proposals) ? item.proposals.filter((p: any) => ['pending', 'approving'].includes(p?.status)).length : 0)
        : (item.takeawayCandidate?.status === 'pending_owner_confirmation' ? 1 : 0) + (Number.isSafeInteger(item.pendingCorrectionCount) ? Math.max(0, item.pendingCorrectionCount) : 0);
      const content = kind === 'profile' ? item.content : [item.takeaway, ...strings(item.quotes), item.scene].filter(v => typeof v === 'string' && v.trim()).join('\n\n');
      if (typeof content !== 'string') throw new ApiError(502, '记忆内容暂时不可读');
      const cand = kind === 'taste' ? record(item.takeawayCandidate) : {};
      const candidate = kind === 'taste' &&
        cand.status === 'pending_owner_confirmation' &&
        revisionSchema.safeParse(cand.candidateRevision).success &&
        typeof cand.takeaway === 'string' &&
        cand.takeaway.trim()
        ? { revision: cand.candidateRevision as string, takeaway: cand.takeaway.trim() }
        : undefined;
      return {
        id: item.id,
        title: typeof item.title === 'string' ? item.title : kind === 'profile' ? '关于你' : '你的偏好',
        content,
        revision: item.revision,
        status: ['active', 'retired'].includes(item.status) ? item.status : 'unknown',
        pendingCount: pending,
        ...(typeof item.updatedAt === 'number' || typeof item.updatedAt === 'string' ? { updatedAt: item.updatedAt } : typeof item.when === 'string' ? { updatedAt: item.when } : {}),
        ...(kind === 'taste' ? {
          takeaway: typeof item.takeaway === 'string' ? item.takeaway : null,
          scene: typeof item.scene === 'string' ? item.scene : '',
          quotes: strings(item.quotes),
          ...(candidate ? { candidate } : {}),
        } : {}),
      };
    });
    res.json({ kind, readStatus: data.readStatus, entries });
  });
  router.post('/memory/:kind/:id/actions', async (req, res, next) => {
    if (req.params.kind === 'matters') { next(); return; }
    const kind = kindSchema.parse(req.params.kind);
    const id = idSchema.parse(req.params.id);
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      throw new ApiError(400, '请求格式不正确');
    }
    const raw = record(req.body);
    if (kind === 'profile' && typeof raw.action === 'string' && !['replace_content', 'hard_forget'].includes(raw.action)) {
      throw new ApiError(400, '不支持这个操作');
    }
    if (kind === 'taste' && typeof raw.action === 'string' && !['correct', 'confirm_takeaway', 'retire', 'hard_forget'].includes(raw.action)) {
      throw new ApiError(400, '不支持这个操作');
    }
    const action = kind === 'profile' ? profileActionSchema.parse(req.body) : tasteActionSchema.parse(req.body);
    const requestId = action.requestId ?? `bot-mem-${randomUUID().replace(/-/g, '')}`;
    const nativeBody = { ...action, requestId };
    let data: Record<string, any>;
    try {
      data = record(await native.request(`/api/memory/${kind}/${encodeURIComponent(id)}/actions`, {
        method: 'POST',
        body: nativeBody,
      }));
    } catch (error) {
      translateOwnerActionError(error);
    }
    if (data.action !== action.action || data.memoryId !== id || !['applied', 'replayed'].includes(data.outcome)) {
      throw new ApiError(502, '未能确认记忆修改结果，请重新读取后再试');
    }
    if (action.action === 'hard_forget') {
      const forgetScope = record(data.forgetScope);
      if (forgetScope.canonicalMemory !== 'deleted') {
        throw new ApiError(502, '未能确认记忆遗忘结果，请重新读取后再试');
      }
      return res.json({
        action: 'hard_forget',
        outcome: data.outcome,
        memoryId: id,
        forgetScope,
      });
    }
    const expectedStatus = action.action === 'retire' ? 'retired' : 'active';
    if (!revisionSchema.safeParse(data.revision).success || data.status !== expectedStatus) {
      throw new ApiError(502, '未能确认记忆修改结果，请重新读取后再试');
    }
    return res.json({
      action: data.action,
      outcome: data.outcome,
      memoryId: id,
      revision: data.revision,
      status: data.status,
    });
  });
  router.get('/memory/:kind/:id/source', async (req, res) => {
    const kind = kindSchema.parse(req.params.kind), id = idSchema.parse(req.params.id);
    const { revision } = z.object({ revision: revisionSchema }).strict().parse(req.query);
    const data = record(await native.request(`/api/memory/${kind}/${encodeURIComponent(id)}/source?${new URLSearchParams({ revision })}`));
    if (!['ready', 'not_recorded', 'unavailable'].includes(data.status)) throw new ApiError(502, '记忆来源格式不完整，请稍后重试');
    // Profile has multiple coordinates; Taste exposes one settled proposal coordinate.
    // This is only a display projection, with native visibility and revision checks retained.
    if (kind === 'profile') {
      if (!Array.isArray(data.sources)) throw new ApiError(502, '记忆来源格式不完整，请稍后重试');
      res.json(data);
    } else {
      const canOpen = data.canOpen === true && typeof data.threadId === 'string' && typeof data.messageId === 'string';
      res.json({ status: data.status, sources: data.status === 'ready' ? [{
        label: typeof data.title === 'string' && data.title.trim() ? data.title : '偏好来源', occurredAt: null, canOpen,
        ...(canOpen ? {threadId:data.threadId,messageId:data.messageId} : {}),
      }] : [] });
    }
  });
  // Explicitly fail all unimplemented paths and writers under this surface.
  router.use('/memory', (_req, res) => res.status(405).json({ error: '不支持这个记忆操作' }));
  return router;
}
