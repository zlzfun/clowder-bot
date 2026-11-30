import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { chatManner, chatPack, chatPackDefaults } from '../server/native/chat-pack.js';

function resolveUpstreamRoot(): string | null {
  for (const rel of ['../upstream/clowder-ai', '../../../../upstream/clowder-ai']) {
    const candidate = resolve(import.meta.dirname, rel);
    if (existsSync(join(candidate, 'packages/shared/src/schemas/pack.ts'))) return candidate;
  }
  return null;
}

function resolveBuiltRuntime(): string | null {
  const lock = JSON.parse(readFileSync(resolve(import.meta.dirname, '../upstream.lock.json'), 'utf8')) as { build: string };
  for (const base of ['..', '../../../..']) {
    const candidate = resolve(import.meta.dirname, base, lock.build);
    if (existsSync(join(candidate, 'packages/api/dist/domains/cats/services/context/governance-l0.js'))) {
      return candidate;
    }
  }
  return null;
}

function extractPatchAddedString(patchText: string, startMarker: string, endMarker: string): string {
  const added = patchText
    .split('\n')
    .filter(line => line.startsWith('+') && !line.startsWith('+++'))
    .map(line => line.slice(1))
    .join('\n');
  const start = added.indexOf(startMarker);
  const end = added.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `Expected markers ${startMarker}..${endMarker} in patch`);
  return added.slice(start, end + endMarker.length);
}

test('P002 patch contract: env-gated, post-L0-cache, scoped-member excluded, and coupled with P003/P004', () => {
  const p002 = readFileSync(resolve(import.meta.dirname, '../patches/0002-background-delegation-policy.patch'), 'utf8');
  const p003 = readFileSync(resolve(import.meta.dirname, '../patches/0003-background-output-checkpoint.patch'), 'utf8');
  const p004 = readFileSync(resolve(import.meta.dirname, '../patches/0004-task-background-control.patch'), 'utf8');

  const delegationBlock = extractPatchAddedString(
    p002,
    '<bot_background_delegation>',
    '</bot_background_delegation>',
  );
  assert.ok(delegationBlock.length > 2000, `Expected >2000 chars for <bot_background_delegation>, got ${delegationBlock.length}`);

  assert.match(p002, /CAT_CAFE_BOT_BACKGROUND_DELEGATION === '1'/);
  assert.match(p002, /=== 'scoped-member'/);
  assert.match(p002, /compileBaseL0ViaSubprocess/);

  // P003 shares the exact same CAT_CAFE_BOT_BACKGROUND_DELEGATION=1 switch.
  assert.match(p003, /CAT_CAFE_BOT_BACKGROUND_DELEGATION === '1'/);

  // P004 extends bot-background-delegation.ts with <bot_native_tasks> gated by CAT_CAFE_BOT_TASK_CONTROL=1.
  assert.match(p004, /bot-background-delegation\.ts/);
  assert.match(p004, /CAT_CAFE_BOT_TASK_CONTROL === '1'/);
  assert.match(p004, /<bot_native_tasks>/);
});

test('Candidate A (F129 Pack): rejected by boundedString(500), AC-A8, U-07 single-pack slot, and delivery scope', async t => {
  const upstream = resolveUpstreamRoot();
  if (!upstream) return t.skip('upstream/clowder-ai is not checked out here');

  const p002 = readFileSync(resolve(import.meta.dirname, '../patches/0002-background-delegation-policy.patch'), 'utf8');
  const delegationBlock = extractPatchAddedString(
    p002,
    '<bot_background_delegation>',
    '</bot_background_delegation>',
  );

  // 1. Verify upstream Pack schemas enforce boundedString(500) & overridable: true & limited scopes.
  const packSchemaSrc = readFileSync(join(upstream, 'packages/shared/src/schemas/pack.ts'), 'utf8');
  for (const snippet of [
    'const boundedString = (max: number) => z.string().min(1).max(max);',
    "export const PackScopeSchema = z.enum(['all-cats', 'specific-breeds']);",
    'rule: boundedString(500),',
    'constraints: z.array(PackConstraintSchema).max(50),',
    'behavior: boundedString(500),',
    'overridable: z.literal(true),',
    'behaviors: z.array(PackBehaviorSchema).max(50),',
  ]) {
    assert.ok(packSchemaSrc.includes(snippet), `Expected pack.ts to contain: ${snippet}`);
  }

  // Empirical Zod check matching upstream PackGuardrailsSchema / PackDefaultsSchema.
  const boundedString = (max: number) => z.string().min(1).max(max);
  const PackScopeSchema = z.enum(['all-cats', 'specific-breeds']);
  const PackDefaultsSchema = z.object({
    behaviors: z.array(
      z.object({
        id: boundedString(100),
        scope: PackScopeSchema,
        breeds: z.array(boundedString(50)).max(20).optional(),
        behavior: boundedString(500),
        overridable: z.literal(true),
      }).strict(),
    ).max(50),
  }).strict();
  const PackGuardrailsSchema = z.object({
    constraints: z.array(
      z.object({
        id: boundedString(100),
        scope: PackScopeSchema,
        breeds: z.array(boundedString(50)).max(20).optional(),
        rule: boundedString(500),
        severity: z.enum(['block', 'warn']),
      }).strict(),
    ).max(50),
  }).strict();

  assert.equal(
    PackDefaultsSchema.safeParse({
      behaviors: [{ id: 'bg-delegation', scope: 'all-cats', behavior: delegationBlock, overridable: true }],
    }).success,
    false,
    'defaults.yaml must reject unchopped <bot_background_delegation> (>500 chars)',
  );
  assert.equal(
    PackGuardrailsSchema.safeParse({
      constraints: [{ id: 'bg-delegation', scope: 'all-cats', rule: delegationBlock, severity: 'block' }],
    }).success,
    false,
    'guardrails.yaml must reject unchopped <bot_background_delegation> (>500 chars)',
  );

  // 2. Verify F129 AC-A8 forbids arbitrary instruction text in guardrails/workflows.
  const f129Doc = readFileSync(join(upstream, 'docs/features/F129-pack-system-multi-agent-mod.md'), 'utf8');
  assert.ok(f129Doc.includes('workflows/guardrails 不能有任意 instruction 文本'));

  // 3. Verify U-07 single-pack loader and that chat-pack already occupies the single slot.
  const loaderSrc = readFileSync(join(upstream, 'packages/api/src/domains/packs/getActivePackBlocks.ts'), 'utf8');
  assert.ok(loaderSrc.includes('Phase A: single-pack (first installed wins)'));
  assert.ok(loaderSrc.includes('const pack = await store.get(manifests[0].name)'));
  assert.equal(chatPack.name, 'clowder-bot-chat');
  assert.ok(chatPackDefaults.behaviors[0].behavior.length <= 500);
  const chatPackSrc = readFileSync(resolve(import.meta.dirname, '../server/native/chat-pack.ts'), 'utf8');
  assert.ok(chatPackSrc.includes('the engine has another pack'));

  // 4. Verify Pack blocks bypass native L0 channel when hasNativeL0=true and follow staticIdentity resume gating.
  const routeSerialSrc = readFileSync(
    join(upstream, 'packages/api/src/domains/cats/services/agents/routing/route-serial.ts'),
    'utf8',
  );
  const invokeSrc = readFileSync(
    join(upstream, 'packages/api/src/domains/cats/services/agents/invocation/invoke-single-cat.ts'),
    'utf8',
  );
  assert.ok(routeSerialSrc.includes('buildStaticIdentityPackOnly(catId, { packBlocks })'));
  assert.ok(
    invokeSrc.includes(
      'let injectSystemPrompt = !canSkipOnResume || !isResume || forceReinjection || staticIdentityChanged;',
    ),
    'warm unchanged resume skips staticIdentity prepend (unlike native L0)',
  );
  assert.ok(
    invokeSrc.includes(
      '!canSkipOnResume || !isResume || forceReinjection || staticIdentityChanged || forceContinuityColdIdentity;',
    ),
  );
});

test('Candidate B (shared-rules.local.md): violates generated-runtime boundary, lacks env/projection gating', async t => {
  const upstream = resolveUpstreamRoot();
  if (!upstream) return t.skip('upstream/clowder-ai is not checked out here');

  const govSrc = readFileSync(
    join(upstream, 'packages/api/src/domains/cats/services/context/governance-l0.ts'),
    'utf8',
  );
  const sigSrc = readFileSync(
    join(upstream, 'packages/api/src/domains/cats/services/agents/providers/l0-dependency-signature.ts'),
    'utf8',
  );
  const gitignoreSrc = readFileSync(join(upstream, '.gitignore'), 'utf8');
  const agentsMd = readFileSync(resolve(import.meta.dirname, '../AGENTS.md'), 'utf8');

  assert.ok(govSrc.includes("export const SHARED_RULES_RELPATH = 'cat-cafe-skills/refs/shared-rules.md';"));
  assert.ok(govSrc.includes('### 本地治理覆盖（shared-rules.local.md）'));
  assert.ok(sigSrc.includes("'cat-cafe-skills/refs/shared-rules.local.md'"));
  assert.ok(gitignoreSrc.includes('*.local.md'));
  assert.ok(!govSrc.includes('CAT_CAFE_BOT_BACKGROUND_DELEGATION'));
  assert.ok(agentsMd.includes('changes in generated runtime builds, monkey patches, hooks, injected policy prompts'));

  // If the compiled runtime build exists (read-only), verify loadCompiledGovernanceL0 in an isolated temp dir.
  const builtRuntime = resolveBuiltRuntime();
  if (builtRuntime) {
    const govMod = await import(
      pathToFileURL(join(builtRuntime, 'packages/api/dist/domains/cats/services/context/governance-l0.js')).href
    ) as {
      loadCompiledGovernanceL0: (root: string) => Promise<{ content: string; source: string }>;
    };
    const tempRoot = mkdtempSync(join(tmpdir(), 'p002-gov-eval-'));
    t.after(() => rmSync(tempRoot, { recursive: true, force: true }));
    const refsDir = join(tempRoot, 'cat-cafe-skills/refs');
    mkdirSync(refsDir, { recursive: true });
    copyBaseSharedRules(join(upstream, 'cat-cafe-skills/refs/shared-rules.md'), join(refsDir, 'shared-rules.md'));

    const baseResult = await govMod.loadCompiledGovernanceL0(tempRoot);
    assert.equal(baseResult.source, 'base');

    writeFileSync(join(refsDir, 'shared-rules.local.md'), '<bot_background_delegation>test</bot_background_delegation>', 'utf8');
    const localResult = await govMod.loadCompiledGovernanceL0(tempRoot);
    assert.equal(localResult.source, 'local');
    assert.ok(localResult.content.includes('### 本地治理覆盖（shared-rules.local.md）'));
    assert.ok(localResult.content.includes('<bot_background_delegation>test</bot_background_delegation>'));
  }
});

function copyBaseSharedRules(src: string, dest: string) {
  writeFileSync(dest, readFileSync(src, 'utf8'), 'utf8');
}

test('Candidate C (F237 prompt-injection / PipelinePromptBuilder): 48-entry TEMPLATE_FILES (3 editable, 45 readonly; non-template 404) & Custom User Hooks is Future Work', t => {
  const upstream = resolveUpstreamRoot();
  if (!upstream) return t.skip('upstream/clowder-ai is not checked out here');

  const routeSrc = readFileSync(join(upstream, 'packages/api/src/routes/prompt-injection.ts'), 'utf8');
  const loaderSrc = readFileSync(
    join(upstream, 'packages/api/src/domains/cats/services/context/prompt-template-loader.ts'),
    'utf8',
  );
  const builderSrc = readFileSync(
    join(upstream, 'packages/api/src/domains/prompt-hooks/PipelinePromptBuilder.ts'),
    'utf8',
  );
  const f237Doc = readFileSync(join(upstream, 'docs/features/F237-prompt-injection-visibility.md'), 'utf8');

  // Verify the live TEMPLATE_FILES registry in prompt-template-loader.ts: 48 entries (3 editable, 45 readonly).
  const tableMatch = loaderSrc.match(/const TEMPLATE_FILES:\s*Record<string,\s*\{\s*base:\s*string;\s*local:\s*string\s*\}>\s*=\s*\{([\s\S]*?)\n\};/);
  assert.ok(tableMatch, 'Expected TEMPLATE_FILES registry in prompt-template-loader.ts');
  const entries = [...tableMatch[1].matchAll(/^\s*([A-Za-z0-9_]+):\s*\{\s*base:\s*'[^']+',\s*local:\s*'([^']*)'\s*\}/gm)];
  assert.equal(entries.length, 48, `Expected 48 entries in TEMPLATE_FILES, got ${entries.length}`);
  const editable = entries.filter(([, , local]) => local.length > 0).map(([, id]) => id);
  const readonly = entries.filter(([, , local]) => local.length === 0);
  assert.deepEqual(editable.sort(), ['C1', 'S13', 'S6']);
  assert.equal(readonly.length, 45);

  // Verify route write gates: 404 for non-template / custom IDs, 403 for readonly template IDs.
  assert.ok(routeSrc.includes('reply.status(404);') && routeSrc.includes('Segment ${id} is not template-backed'));
  assert.ok(routeSrc.includes('if (!meta.allowLocalOverride)') && routeSrc.includes('Segment ${id} is readonly'));
  assert.ok(builderSrc.includes("const hooksDir = join(root, 'assets', 'prompt-hooks');"));
  assert.ok(f237Doc.includes('**Custom User Hooks** — operator-registered hooks with security sandboxing'));
  assert.ok(f237Doc.includes("operators can't register their own hooks yet"));
});
