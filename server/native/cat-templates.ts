import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { ApiError } from '../errors.js';
import type { NativeCat } from './types.js';
import type { NativeRuntime } from './bridge.js';
import { faceTools, runtimeForCat, type Face } from './agents.js';

const choice = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('inherit') }).strict(),
  z.object({ mode: z.literal('explicit'), value: z.string().trim().min(1).max(512) }).strict(),
]);
export const catConfigSchema = z.object({
  runtimeId: z.string().min(1).max(160).nullable(),
  breed: z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('auto') }).strict(),
    z.object({ mode: z.literal('explicit'), breedId: z.string().min(1).max(64) }).strict(),
  ]),
  model: choice, effort: choice,
  portrait: z.object({
    roleDescription: z.string().max(32768), personality: z.string().max(32768).optional(),
    teamStrengths: z.string().max(4096).optional(), strengths: z.array(z.string().max(200)).max(50).optional(),
    caution: z.string().max(4096).nullable().optional(),
  }).strict(),
}).strict();
const revisionSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1);
export const sourceTemplateSchema = z.object({ id: z.string().min(1).max(160), revision: revisionSchema }).strict();
export const catTemplateInputSchema = catConfigSchema.extend({
  name: z.string().trim().min(1).max(64),
  nameHint: z.string().trim().max(64).default(''),
}).strict();
export const catTemplateUpdateSchema = catTemplateInputSchema.extend({ expectedRevision: revisionSchema }).strict();
export const catTemplateDeleteSchema = z.object({ expectedRevision: revisionSchema }).strict();
export const catInstantiateSchema = z.object({
  name: z.string().trim().min(1).max(64).regex(/^[\p{L}\p{N}_ .-]+$/u, '名字包含不支持的字符'),
  catConfig: catConfigSchema,
  sourceTemplate: sourceTemplateSchema.optional(),
  idempotencyKey: z.string().uuid(),
}).strict();

const templateSchema = catTemplateInputSchema.extend({
  id: z.string().min(1).max(160),
  revision: revisionSchema,
  source: z.object({ kind: z.enum(['native-seed', 'user']), breedId: z.string().optional(), variantId: z.string().optional() }).strict(),
}).strict();
const tombstoneSchema = z.object({ deleted: z.literal(true), revision: revisionSchema }).strict();
const entrySchema = z.union([templateSchema, tombstoneSchema]);
const referenceSchema = z.object({ id: z.string(), revision: revisionSchema, name: z.string() }).strict();
const reservationSchema = z.object({
  requestHash: z.string(),
  payload: z.record(z.string(), z.unknown()),
  sourceTemplate: referenceSchema.nullable(),
  breedId: z.string().optional(),
}).strict();
const stateSchema = z.object({
  version: z.literal(1),
  entries: z.record(z.string(), entrySchema),
  creations: z.record(z.string(), reservationSchema),
}).strict();

type State = z.infer<typeof stateSchema>;
export type CatConfig = z.infer<typeof catConfigSchema>;
export type CatTemplate = z.infer<typeof templateSchema>;
export type CatTemplateCreation = z.infer<typeof catInstantiateSchema>;
export type CatTemplateReservation = z.infer<typeof reservationSchema>;
export interface CatBreed { id: string; name: string; color: { primary: string; secondary: string } }
export interface SourceTemplate { id: string; revision: number; name: string }
export const avatarBreed = (id: string) => id === 'moonshot' ? 'turkish-van' : id;

const record = (value: unknown): Record<string, any> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {};
const rows = (value: unknown): Record<string, any>[] => Array.isArray(value) ? value.map(record) : [];
const str = (value: unknown, fallback = '') => typeof value === 'string' ? value : fallback;
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)])) : value;
export const botCatRequestHash = (value: unknown) => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');

export function inferBotCatBreed(model: string): string | null {
  const value = model.toLowerCase().trim();
  const families: [string, RegExp][] = [
    ['ragdoll', /(?:claude|\bopus\b|\bsonnet\b|\bhaiku\b|\bfable\b)/],
    ['maine-coon', /(?:\bgpt(?:-|\b)|\bcodex\b|^o[134](?:-|$))/],
    ['siamese', /gemini/],
    ['dragon-li', /(?:\bglm(?:-|\b)|zhipu\/)/],
    ['moonshot', /(?:kimi|moonshot)/],
    ['dsh', /(?:deepseek|\bdsh\b)/],
  ];
  const matches = families.filter(([, pattern]) => pattern.test(value));
  return matches.length === 1 ? matches[0]![0] : null;
}

/**
 * Builds the 8 default template seeds from unpatched upstream GET /api/cat-templates
 * (or raw cat-template.json) combined with faceTools runtime pairing.
 * Unedited seeds always present explicit breed and inherit model/effort.
 */
export function botCatTemplateSeeds(source: unknown): { templates: CatTemplate[]; breeds: CatBreed[] } {
  const raw = record(source), nativeBreeds = rows(raw.breeds);
  const roles = rows(raw.templates).length
    ? rows(raw.templates)
    : rows(raw.roleTemplates).length
      ? rows(raw.roleTemplates)
      : nativeBreeds.filter(b => !b.relationshipKey || b.relationshipKey === b.id);
  const templates: CatTemplate[] = [], breeds: CatBreed[] = [];
  const seen = new Set<string>();
  for (const role of roles) {
    const rawId = str(role.id).trim();
    const id = rawId === 'turkish-van' ? 'moonshot' : str(role.relationshipKey || rawId).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const breed = nativeBreeds.find(b => b.id === id) || {};
    const variant = rows(breed.variants).find(v => v.id === breed.defaultVariantId) || rows(breed.variants)[0] || {};
    const client = str(variant.clientId);
    const mappedFromVariant = ({ anthropic: 'claude', openai: 'codex', google: 'agy-native', kimi: 'kimi', opencode: 'opencode', antigravity: 'antigravity' } as Record<string, string>)[client] || null;
    const face = (rawId in faceTools ? faceTools[rawId as Face] : undefined) ?? (id in faceTools ? faceTools[id as Face] : undefined);
    const runtimeId = mappedFromVariant ?? (face?.client ? face.runtimes[0] ?? null : null);
    const color = record(role.color || breed.color);
    const title = str(role.name, str(breed.displayName, id));
    breeds.push({ id, name: title, color: { primary: str(color.primary, '#888888'), secondary: str(color.secondary, '#eeeeee') } });
    const portrait = {
      roleDescription: str(variant.roleDescription, str(breed.roleDescription, str(role.roleDescription))),
      personality: str(variant.personality, str(breed.personality, str(role.personality))),
      teamStrengths: str(variant.teamStrengths, str(breed.teamStrengths, str(role.teamStrengths))),
      ...(Array.isArray(variant.strengths) ? { strengths: variant.strengths.filter((s: unknown) => typeof s === 'string') } : {}),
      ...(typeof variant.caution === 'string' ? { caution: variant.caution } : {}),
    };
    const value = {
      id: `seed:${id}`, name: title, nameHint: str(role.nickname, str(breed.nickname)), runtimeId,
      breed: { mode: 'explicit' as const, breedId: id },
      model: { mode: 'inherit' as const },
      effort: { mode: 'inherit' as const },
      portrait,
      source: { kind: 'native-seed' as const, breedId: id, ...(variant.id ? { variantId: str(variant.id) } : {}) },
    };
    templates.push(templateSchema.parse({ ...value, revision: parseInt(botCatRequestHash(value).slice(0, 12), 16) }));
  }
  return { templates, breeds };
}

export function presentTemplate(template: CatTemplate): CatTemplate {
  const { revision, ...fields } = template;
  const { source } = fields;
  if (source.kind !== 'native-seed' || !source.breedId) return template;

  // Unedited seeds (including migrated P005 seeds whose revision equals the
  // digest of their wire fields) present explicit breed and inherit model/effort.
  const ordered = JSON.stringify(fields, (_key, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
  });
  const digest = createHash('sha256').update(ordered).digest('hex').slice(0, 12);
  if (revision !== Number.parseInt(digest, 16)) return template;

  return {
    ...template,
    breed: { mode: 'explicit', breedId: source.breedId },
    model: { mode: 'inherit' },
    effort: { mode: 'inherit' },
  };
}

export function catConfiguration(cat: NativeCat, runtimes: NativeRuntime[]): CatConfig | null {
  if (cat.configurationSource !== 'native_tool') return null;
  const cli = cat.cli && typeof cat.cli === 'object' ? cat.cli as Record<string, unknown> : {};
  return {
    runtimeId: runtimeForCat(cat, runtimes)?.id ?? null,
    breed: cat.breedId ? { mode: 'explicit', breedId: cat.breedId } : { mode: 'auto' },
    model: cat.defaultModel ? { mode: 'explicit', value: cat.defaultModel } : { mode: 'inherit' },
    effort: typeof cli.effort === 'string' && cli.effort ? { mode: 'explicit', value: cli.effort } : { mode: 'inherit' },
    portrait: {
      roleDescription: cat.roleDescription,
      ...(cat.personality !== undefined ? { personality: cat.personality } : {}),
      ...(cat.teamStrengths !== undefined ? { teamStrengths: cat.teamStrengths } : {}),
      ...(Array.isArray(cat.strengths) ? { strengths: cat.strengths.filter((s): s is string => typeof s === 'string') } : {}),
      ...(typeof cat.caution === 'string' || cat.caution === null ? { caution: cat.caution } : {}),
    },
  };
}

/**
 * Presentation-layer template library and creation reservation store.
 * Persists user overrides, custom templates, deletion tombstones and
 * idempotency snapshots in Bot's own presentation directory while reading
 * default seeds from unpatched GET /api/cat-templates.
 */
async function acquireFileLock(lockPath: string): Promise<number> {
  mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 300; attempt += 1) {
    try {
      const fd = openSync(lockPath, 'wx', 0o600);
      writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
      return fd;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        const stat = statSync(lockPath);
        if (Date.now() - stat.mtimeMs > 30_000) {
          let ownerAlive = false;
          try {
            const owner = JSON.parse(readFileSync(lockPath, 'utf8')) as { pid?: number };
            if (typeof owner.pid === 'number') {
              try { process.kill(owner.pid, 0); ownerAlive = true; } catch (e) { ownerAlive = (e as NodeJS.ErrnoException).code !== 'ESRCH'; }
            }
          } catch {}
          if (!ownerAlive) unlinkSync(lockPath);
        }
      } catch {
        // Lock released between stat and unlink.
      }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }
  throw new ApiError(503, '模板存储正忙，请稍后重试');
}

function releaseFileLock(lockPath: string, fd: number) {
  try {
    if (fstatSync(fd).ino === statSync(lockPath).ino) unlinkSync(lockPath);
  } catch {
    // Already unlinked or replaced.
  } finally {
    closeSync(fd);
  }
}

export class CatTemplateStore {
  private queue: Promise<unknown> = Promise.resolve();
  private creationQueue: Promise<unknown> = Promise.resolve();
  constructor(
    readonly file: string,
    readonly source: () => Promise<unknown> | unknown,
    readonly legacyFile?: string,
  ) {}

  private withLock<T>(operation: () => Promise<T> | T): Promise<T> {
    const run = async (): Promise<T> => {
      const lockPath = `${this.file}.lock`;
      const lockFd = await acquireFileLock(lockPath);
      try {
        return await operation();
      } finally {
        releaseFileLock(lockPath, lockFd);
      }
    };
    const next = this.queue.catch(() => {}).then(run);
    this.queue = next.catch(() => {});
    return next;
  }

  /** Serializes template-based cat creations across processes sharing this store directory. */
  withCreationLock<T>(operation: () => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const lockPath = `${this.file}.create.lock`;
      const lockFd = await acquireFileLock(lockPath);
      try {
        return await operation();
      } finally {
        releaseFileLock(lockPath, lockFd);
      }
    };
    const next = this.creationQueue.catch(() => {}).then(run);
    this.creationQueue = next.catch(() => {});
    return next;
  }

  private readState(): State {
    if (existsSync(this.file)) {
      // Invalid state is never replaced by fresh defaults.
      return stateSchema.parse(JSON.parse(readFileSync(this.file, 'utf8')));
    }
    if (this.legacyFile && existsSync(this.legacyFile)) {
      // Strict import: corrupt/unrecognized legacy data fails explicitly rather
      // than creating an empty store that hides the legacy file permanently.
      const migrated = stateSchema.parse(JSON.parse(readFileSync(this.legacyFile, 'utf8')));
      this.writeState(migrated);
      return migrated;
    }
    return { version: 1, entries: {}, creations: {} };
  }

  private writeState(state: State) {
    stateSchema.parse(state);
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  private merged(state: State, rawSource: unknown) {
    const { templates, breeds } = botCatTemplateSeeds(rawSource);
    const known = new Set(templates.map(t => t.id));
    const effective = templates.flatMap(t => {
      const saved = state.entries[t.id];
      return saved && 'deleted' in saved ? [] : [saved || t];
    });
    for (const [id, saved] of Object.entries(state.entries)) {
      if (!known.has(id) && !('deleted' in saved)) effective.push(saved);
    }
    return { templates: effective, breeds };
  }

  async list(): Promise<{ templates: CatTemplate[]; breeds: CatBreed[] }> {
    const rawSource = await this.source();
    return this.withLock(() => this.merged(this.readState(), rawSource));
  }

  async get(id: string): Promise<CatTemplate> {
    const { templates } = await this.list();
    const template = templates.find(t => t.id === id);
    if (!template) throw new ApiError(404, '模板不存在或已删除');
    return template;
  }

  async save(input: z.input<typeof catTemplateInputSchema>, id?: string, expectedRevision?: number): Promise<CatTemplate> {
    const value = catTemplateInputSchema.parse(input);
    const rawSource = await this.source();
    return this.withLock(() => {
      const state = this.readState();
      const { templates, breeds } = this.merged(state, rawSource);
      const current = id ? templates.find(t => t.id === id) : undefined;
      if (id && !current) throw new ApiError(404, '模板不存在或已删除');
      if (current && current.revision !== expectedRevision) throw new ApiError(409, '模板已更新，请重新打开');
      if (value.breed.mode === 'explicit' && !breeds.some(b => b.id === (value.breed as { breedId: string }).breedId)) {
        throw new ApiError(422, '请选择有效猫种');
      }
      const template = templateSchema.parse({
        ...value,
        id: current?.id || `custom:${randomUUID()}`,
        revision: current ? current.revision + 1 : 1,
        source: current?.source || { kind: 'user' },
      });
      state.entries[template.id] = template;
      this.writeState(state);
      return template;
    });
  }

  async remove(id: string, expectedRevision: number): Promise<void> {
    const rawSource = await this.source();
    return this.withLock(() => {
      const state = this.readState();
      const current = this.merged(state, rawSource).templates.find(t => t.id === id);
      if (!current) throw new ApiError(404, '模板不存在或已删除');
      if (current.revision !== expectedRevision) throw new ApiError(409, '模板已更新，请重新打开');
      state.entries[id] = { deleted: true, revision: current.revision + 1 };
      this.writeState(state);
    });
  }

  async previous(input: CatTemplateCreation): Promise<CatTemplateReservation | undefined> {
    return this.withLock(() => {
      const previous = this.readState().creations[input.idempotencyKey];
      if (previous && previous.requestHash !== botCatRequestHash(input)) {
        throw new ApiError(409, '创建请求的配置已改变，请重新创建', undefined, 'request_changed');
      }
      return previous;
    });
  }

  async reserve(input: CatTemplateCreation, payload: Record<string, unknown>, breedId?: string): Promise<CatTemplateReservation> {
    const rawSource = input.sourceTemplate ? await this.source() : undefined;
    return this.withLock(() => {
      const state = this.readState();
      const previous = state.creations[input.idempotencyKey];
      const requestHash = botCatRequestHash(input);
      if (previous) {
        if (previous.requestHash !== requestHash) {
          throw new ApiError(409, '创建请求的配置已改变，请重新创建', undefined, 'request_changed');
        }
        return previous;
      }
      const template = input.sourceTemplate
        ? this.merged(state, rawSource).templates.find(t => t.id === input.sourceTemplate!.id)
        : undefined;
      if (input.sourceTemplate && (!template || template.revision !== input.sourceTemplate.revision)) {
        throw new ApiError(409, '模板已更新或删除，请重新选择');
      }
      const saved = reservationSchema.parse({
        requestHash,
        payload,
        sourceTemplate: template ? { id: template.id, revision: template.revision, name: template.name } : null,
        ...(breedId ? { breedId } : {}),
      });
      state.creations[input.idempotencyKey] = saved;
      this.writeState(state);
      return saved;
    });
  }

  /**
   * Freezes an updated wire payload onto an existing pending reservation before
   * sending POST /api/cats (for example, stripping an unavailable breedId from a
   * migrated P005 reservation so later retries match the exact submitted body).
   */
  async updatePendingPayload(idempotencyKey: string, payload: Record<string, unknown>): Promise<CatTemplateReservation> {
    return this.withLock(() => {
      const state = this.readState();
      const current = state.creations[idempotencyKey];
      if (!current) throw new ApiError(404, '找不到对应的创建预约');
      const updated = reservationSchema.parse({ ...current, payload });
      state.creations[idempotencyKey] = updated;
      this.writeState(state);
      return updated;
    });
  }
}
