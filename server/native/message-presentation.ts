import { createHash } from 'node:crypto';
import type { NativeMessage } from './types.js';

/**
 * The member check's refusals (patches/0001) as a chat can say them. The
 * engine records each one in the thread as a system line with internal ids
 * ("Error: Member bot-… is not in the execution roster of thread …"); a
 * mention that reaches cats outside the conversation (the engine's @all means
 * every cat the owner has) leaves one per cat. Refusals that follow the same
 * owner message are told once, by name: the first keeps the line, the others
 * are folded into it (null). Other messages are not in the map.
 *
 * The engine's line carries no reference to the message that caused it (only
 * an id and a time), so the fold goes by position and the sentence says only
 * who is not in the conversation, never which message it answers. Refusals of
 * two requests that arrive back to back therefore read as one line naming
 * every cat; a run cut by a page boundary is told on each page.
 */
export function rosterRefusals(messages: NativeMessage[], nameOf: (catId: string) => string | undefined, group: boolean): Map<string, string | null> {
  const told = new Map<string, string | null>();
  let first: string | undefined, names: string[] = [];
  for (const message of messages) {
    if (message.type === 'user') { first = undefined; names = []; continue; }
    const refused = message.type === 'system' ? /^Error: Member (\S+) is not in the execution roster of thread \S+$/.exec(message.content.trim())?.[1] : undefined;
    if (!refused) continue;
    const name = nameOf(refused) ?? '有只猫猫';
    if (!names.includes(name)) names.push(name);
    told.set(message.id, null);
    first ??= message.id;
    told.set(first, `${names.join('、')}不在这个${group ? '群' : '对话'}里，没有回答。`);
  }
  return told;
}

/**
 * The engine's receipt after the owner answered a request for confirmation: a
 * connector message from its approval hub that names the request, the card
 * message it belonged to and how it was resolved ("审批结果：品味提案 proposal_…
 * 已批准。" in the engine's words).
 */
export function approvalReceipt(message: NativeMessage): { proposalId: string; producerId: string; state: 'approved' | 'rejected' | 'closed'; cardMessageId?: string } | undefined {
  if (message.type !== 'connector') return undefined;
  const source = record(message.source), receipt = record(record(source.meta).approvalDecisionReceipt);
  if (source.connector !== 'approval-hub' || receipt.kind !== 'approval_decision_receipt' || typeof receipt.canonicalProposalId !== 'string') return undefined;
  const card = record(receipt.approvalCardRef).messageId;
  return { proposalId: receipt.canonicalProposalId, producerId: typeof receipt.producerId === 'string' ? receipt.producerId : '',
    state: receipt.resolution === 'accepted' ? 'approved' : receipt.resolution === 'rejected' ? 'rejected' : 'closed',
    ...(typeof card === 'string' ? { cardMessageId: card } : {}) };
}
/** That receipt in the chat's words. */
export function approvalReceiptText(receipt: NonNullable<ReturnType<typeof approvalReceipt>>): string {
  const said: Record<string, [string, string]> = {
    F221: ['已记住这个偏好。', '没有记这个偏好。'], F231: ['已更新关于你的资料。', '没有更新关于你的资料。'],
    F276: ['已记下这个人。', '没有记这个人。'], F139: ['定时已按你的确认处理。', '定时没有改动。'],
    F306: ['已按你的确认处理。', '没有同意这项确认。'],
  };
  const [yes, no] = said[receipt.producerId] ?? ['已同意。', '已拒绝。'];
  return receipt.state === 'approved' ? yes : receipt.state === 'rejected' ? no : '这件事已经结束。';
}

/**
 * A reminder that came due: the engine's scheduler puts its message into the
 * conversation as a connector line ("[定时任务] 该喝水了") and wakes the cat with
 * it. Returns the reminder's own words, without the engine's tag.
 */
export function scheduledReminder(message: NativeMessage): string | undefined {
  if (message.type !== 'connector' || record(message.source).connector !== 'scheduler') return undefined;
  return message.content.replace(/^\s*\[定时任务\]\s*/, '').trim() || undefined;
}

/**
 * Lines the engine writes into a conversation when it steps in by itself, in the chat's words. Its own
 * wording is for its web client or addressed to the cat ("刚才 runtime 重启了…你上一轮还没做完",
 * "没进小信箱"). Returns the words for a quiet line, null when the page already says everything
 * (nothing is drawn), undefined for any other message.
 *
 * - `restart-recovery`: a reply cut off by a restart of the engine or by the computer going to sleep
 *   (the source's label tells which); the engine wakes the cat to pick it up
 *   (restart-continuation/RestartContinuation.ts).
 * - `owner-ask-check`: a reply ended waiting for the owner while the owner was away; the engine asks
 *   the cat to settle what it can by itself (routing/owner-ask-correction.ts).
 * - the summary of one `cat_cafe_remember` call (routes/callback-remember-routes.ts): a message of the
 *   cat's with a card that only refers to each item's own request card or receipt. Items with a card
 *   of their own are already on the page; what is said here is what would otherwise go unsaid: an
 *   item that was written without asking, and an item that did not go through.
 */
export function engineNote(message: NativeMessage): string | null | undefined {
  if (message.type === 'connector') {
    const source = record(message.source);
    if (source.connector === 'restart-recovery') return source.label === '睡眠接续' ? '电脑睡着时中断了，接着做。' : '刚才中断了，接着做。';
    if (source.connector === 'owner-ask-check') return '上一条在等你决定；能自己定的会先定。';
    return undefined;
  }
  if (message.type !== 'assistant') return undefined;
  const blocks = record(message.extra?.rich).blocks;
  const group = (Array.isArray(blocks) ? blocks : []).map(record).map(block => record(block.meta)).find(meta => meta.kind === 'memory_group');
  if (!group) return undefined;
  const rows = (Array.isArray(record(group.memoryGroup).rows) ? record(group.memoryGroup).rows as unknown[] : []).map(record);
  const failed = rows.filter(row => typeof row.statusCode !== 'number' || row.statusCode >= 400).length;
  const written = rows.filter(row => typeof row.statusCode === 'number' && row.statusCode < 400 && typeof row.messageId !== 'string').length;
  const said = [written ? `记下了 ${written} 件事` : '', failed ? `有 ${failed} 项没记成` : ''].filter(Boolean).join('，');
  return said ? `${said}。` : null;
}

/** Whether a connector notice is a restart or sleep auto-continuation line, so the chat can draw it clearly. */
export function continuationKind(message: NativeMessage): 'restart' | 'sleep' | undefined {
  if (message.type !== 'connector') return undefined;
  const source = record(message.source);
  if (source.connector !== 'restart-recovery') return undefined;
  return source.label === '睡眠接续' ? 'sleep' : 'restart';
}

/** A reply the engine is still producing: an unpublished draft or a response that has not settled. */
export function replyInProgress(message: NativeMessage): boolean {
  return message.type === 'assistant'
    && (message.isDraft === true || ['queued', 'processing'].includes(message.lifecycle?.status ?? ''));
}

/**
 * How a reply that did not finish normally ended, from the native response
 * lifecycle: stopped by the owner, failed (with native's own reason or
 * structured CLI diagnostics when it gave one, for an optional details view) or
 * interrupted. Undefined for a reply that completed or is still being written.
 */
export function replyEnding(message: NativeMessage): { how: 'stopped' | 'failed' | 'interrupted'; reason?: string; code?: string } | undefined {
  if (message.type !== 'assistant') return undefined;
  const status = message.lifecycle?.status, rawReason = message.lifecycle?.reason;
  const how = status === 'failed' ? 'failed' : status === 'interrupted' ? 'interrupted' : status === 'canceled' || status === 'cancelled' ? 'stopped' : undefined;
  if (!how) return undefined;
  if (how === 'stopped') return { how };
  const diag = record(record(message.metadata).cliDiagnostics);
  const code = typeof diag.reasonCode === 'string' && diag.reasonCode.trim() ? diag.reasonCode.trim() : undefined;
  const diagLines = [diag.publicSummary, diag.safeExcerpt]
    .filter((part): part is string => typeof part === 'string' && !!part.trim())
    .map(part => part.trim());
  const lifeReason = typeof rawReason === 'string' && rawReason.trim() ? rawReason.trim() : undefined;
  const reason = diagLines.length && (!lifeReason || lifeReason === 'PROVIDER_EXECUTION_FAILED')
    ? diagLines.join('\n')
    : lifeReason ?? (diagLines.length ? diagLines.join('\n') : undefined);
  return {
    how,
    ...(reason ? { reason: reason.slice(0, 2000) } : {}),
    ...(code ? { code } : {}),
  };
}

/**
 * Display-only text, shared by direct and group chats. Native records stay
 * untouched. A reply still in progress has whatever was written so far, which
 * may be nothing: the row then carries `in_progress` and the chat draws a
 * typing indicator instead of placeholder words.
 */
export function messageDisplayText(message: NativeMessage, threadId: string, catName?: string): string {
  const note = engineNote(message);
  if (note !== undefined) return note ?? '';
  const text = message.type === 'assistant' ? withoutOwnSignatureLines(withoutLeadingSignature(withoutCatSignature(message, threadId), catName), catName) : message.content;
  const content = message.type === 'assistant' && text.trim() === 'SILENT' ? '' : text;
  if (content || replyInProgress(message)) return content;
  if (['canceled', 'cancelled'].includes(message.lifecycle?.status ?? '')) return '已停止';
  // The same words the chat puts under such a reply (chat-cards-rules.js ENDED): a list row, a search hit and a
  // notification show this text alone, where there is no 详情 to look at.
  if (message.lifecycle?.status === 'interrupted') return '中途被打断';
  return message.lifecycle?.status === 'failed' ? '这次没完成' : '';
}

/**
 * Some models open a reply with the paw signature instead of closing with it
 * ("[快手/Haiku🐾]  今天…", seen in real group replies). It is hidden only when
 * it is the speaking cat's own name and words follow it (on the same line or,
 * as in "[快手/Haiku🐾]\n\n7", on the next), so a reply that quotes another
 * cat's signature, or mentions one further inside, keeps its text.
 */
function withoutLeadingSignature(text: string, catName?: string): string {
  if (!catName || !text.startsWith('[')) return text;
  // Spaces before words on the same line go with the signature; when the words start on a later line,
  // only the empty lines in between go, so an indented first line (a code block) keeps its indentation.
  const match = /^\[([^\[\]\r\n/]{1,80})(?:\/[^\[\]\r\n]{0,80})?\s?🐾\](?:[ \t]+(?=\S)|(?:[ \t]*\r?\n)+(?=[ \t]*\S))/u.exec(text);
  return match && match[1]!.trim() === catName ? text.slice(match[0].length) : text;
}

/**
 * A reply that went on after the cat had signed carries that signature in the middle: the owner said
 * something more while the cat was writing, the engine let the same reply continue, and the words for the
 * second message follow the first part's closing signature ("…纸箱。\n\n[快手/haiku🐾]\n\n狗喜欢的…", seen on
 * the isolated runtime, 2026-11-12). Such a signature is a paragraph of its own: a line at the left margin
 * that is nothing but the speaking cat's own paw signature, with a blank line (or the start, or the end)
 * on either side, outside code fences. Only that is hidden, with one of the blank lines around it.
 * Anything else stays as written: another cat's signature, one inside a sentence, a quoted or indented
 * one, one that continues a list item or stands directly above or below other text.
 */
function withoutOwnSignatureLines(text: string, catName?: string): string {
  if (!catName || !text.includes('🐾]')) return text;
  const lines = text.split(/\r?\n/), kept: string[] = [];
  let fence = '', opening = false;
  for (const [index, line] of lines.entries()) {
    // The reply began with the signature: the blank line after it goes with it.
    if (opening) { opening = false; if (line.trim() === '') continue; }
    // A fence opens or closes with at most three spaces before it; more is code, and inside a fence only a bare marker closes it.
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (mark) {
      const marker = mark[1]!;
      if (!fence) { if (marker[0] !== '`' || !mark[2]!.includes('`')) fence = marker; }
      else if (marker[0] === fence[0] && marker.length >= fence.length && !mark[2]!.trim()) fence = '';
    }
    const own = !fence && !mark ? /^\[([^\[\]\r\n/]{1,80})(?:\/[^\[\]\r\n]{0,80})?\s?🐾\][ \t]*$/u.exec(line) : null;
    const alone = (index === 0 || lines[index - 1]!.trim() === '') && (index === lines.length - 1 || lines[index + 1]!.trim() === '');
    if (own && alone && own[1]!.trim() === catName) {
      // It stood between two blank lines: one of them is enough.
      if (!kept.length) opening = true;
      else if (kept.at(-1)!.trim() === '' && index < lines.length - 1) kept.pop();
      continue;
    }
    kept.push(line);
  }
  return kept.join('\n').trimEnd();
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** The pinned native outputLayout identifies the host-produced answer suffix. */
function withoutCatSignature(message: NativeMessage, threadId: string): string {
  const text = message.content, layout = record(message.extra?.outputLayout);
  const tail = record(layout.hostTail), owner = record(layout.owner), revision = record(layout.contentRevision);
  if (layout.hostTail !== undefined) {
    const start = tail.start;
    const valid = layout.v === 1 && layout.status === 'available' && message.origin === 'stream'
      && !message.extra?.isExplicitPost && owner.threadId === threadId && owner.catId === message.catId
      && typeof owner.turnInvocationId === 'string' && turnKey(message) === JSON.stringify([message.catId, owner.turnInvocationId])
      && tail.kind === 'cat_signature' && tail.producer === 'codex_stream_finalizer'
      && ['runtime_canonical', 'provider_observed_fallback'].includes(String(tail.basis))
      && typeof start === 'number' && Number.isSafeInteger(start) && start >= 0 && start + 2 < text.length && tail.end === text.length
      && tail.gluePrefixLength === 2 && text.slice(start, start + 2) === '\n\n'
      && revision.length === text.length && revision.sha256 === createHash('sha256').update(text).digest('hex');
    // A cat may also sign by itself just before the host tail; that line goes too.
    return valid ? withoutStandaloneSignature(text.slice(0, start as number)) : text;
  }
  return withoutStandaloneSignature(text);
}

// Older records and provider-written signatures have no host range. Only a
// standalone final paw signature is hidden, outside Markdown code fences.
function withoutStandaloneSignature(text: string): string {
  const signature = /(?:^|\r?\n)(?: {0,3}\[[^\[\]\r\n]+🐾\][ \t]*(?:\r?\n|$))+\s*$/u.exec(text);
  if (!signature) return text;
  let fence = '';
  for (const line of text.slice(0, signature.index).split(/\r?\n/)) {
    const match = /^[ \t>]*(?:(?:[-+*]|\d+[.)])[ \t]+)?(`{3,}|~{3,})(.*)$/.exec(line);
    if (!match) continue;
    const marker = match[1]!;
    if (!fence) {
      if (marker[0] !== '`' || !match[2]!.includes('`')) fence = marker;
    } else if (marker[0] === fence[0] && marker.length >= fence.length && !match[2]!.trim()) fence = '';
  }
  return fence ? text : text.slice(0, signature.index).trimEnd();
}

/** Only exact native turn identity may join a stream to its explicit chat posts. */
function turnKey(message: NativeMessage): string | undefined {
  if (!message.catId) return;
  const identities = [
    message.lifecycle?.kind === 'response' ? message.lifecycle.invocationId : undefined,
    record(message.extra?.turnExecution).invocationId,
    record(message.extra?.stream).turnInvocationId,
  ].filter((id): id is string => typeof id === 'string' && id.length > 0);
  const unique = [...new Set(identities)];
  // The outer stream.invocationId can be shared by several cats: never use it.
  if (unique.length !== 1) return;
  return JSON.stringify([message.catId, unique[0]]);
}

/** Read-only view classification; original content, IDs and times are never rewritten. */
export function messagePresentation(messages: NativeMessage[]): Map<string, 'message' | 'activity'> {
  const explicitTurns = new Set(messages.filter(m => m.type === 'assistant' && m.origin === 'callback'
    && m.extra?.isExplicitPost === true).map(turnKey).filter((key): key is string => !!key));
  return new Map(messages.map(message => {
    const key = turnKey(message);
    const failed = ['failed', 'canceled', 'cancelled'].includes(message.lifecycle?.status ?? '');
    const activity = message.type === 'assistant' && message.origin === 'stream' && !failed
      && key !== undefined && explicitTurns.has(key);
    return [message.id, activity ? 'activity' : 'message'];
  }));
}
