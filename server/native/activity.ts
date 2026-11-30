import { ApiError } from '../errors.js';
import type { BotBridge, QueueView } from './bridge.js';
import { approvalReceipt, engineNote, messageDisplayText, messagePresentation, replyEnding, replyInProgress } from './message-presentation.js';
import { PageReading, soleEmoji } from './reactions.js';
import type { NativeCat, NativeMessage } from './types.js';
import { clip, firstPlainLine, firstRawLine, plainLine } from './text.js';
import { blockLine, messageBlocks, requestLine } from './blocks.js';
import { approvalLine } from './approvals.js';
import { readRuntimeInteractionsPartial, runtimeCardBinding, runtimeSummary } from './runtime-interactions.js';

export interface ActivityItem {
  id: string; kind: 'approval'|'failure'|'running'|'queued'|'task'; label: string; threadId: string;
  catId?: string; catName?: string; messageId?: string; taskId?: string; proposalId?: string;
}
export interface ActivityView {
  threadId: string; readStatus: 'ready'|'partial'|'unavailable'; items: ActivityItem[];
  counts: Record<ActivityItem['kind'], number>; unread: number|null; unreadHasMore: boolean; latestMessageId: string|null;
  /** The newest thing said in the conversation, for a contact-list line and its order. Null when nothing was said or it cannot be read. */
  last: { messageId: string; time: string; from: 'owner'|'cat'; catId?: string; catName?: string; text: string; firstLine?: string; files: number }|null;
  errors: Array<{ source: string; message: string }>;
  active: QueueView['activeInvocations']; queued: QueueView['queue'];
  /** F338 cache warmth of the direct chat's active session when confirmed warm or expired. */
  warmth?: 'warm'|'expired';
}
const record = (value: unknown): Record<string, any> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {};
const orderTime = (message: NativeMessage) => message.timelineOrderAt ?? message.timestamp;
const after = (message: NativeMessage, cursor?: {messageId: string; orderTime: number}) => !cursor
  || orderTime(message) > cursor.orderTime || (orderTime(message) === cursor.orderTime && message.id > cursor.messageId);
const rank = { approval: 0, failure: 1, running: 2, queued: 3, task: 4 };

/** Reads of native facts plus human read positions. No lifecycle, scheduler or decision authority. */
export class Activity {
  constructor(private bridge: BotBridge) {}
  approvals(): Promise<{ items: unknown[] }> { return this.bridge.native.request('/api/approval-hub/pending'); }
  /** The replies a chat shows as such. `cats` gives each speaker's name: what is shown is decided with it, here as in the transcript. */
  visibleReplies(threadId: string, messages: NativeMessage[], cats: NativeCat[]) {
    const presentation = messagePresentation(messages);
    // Visibility never depends on a leading signature: it is only hidden when words follow it.
    return messages.filter(message => message.catId && message.type === 'assistant' && !message.isDraft
      && !['queued', 'processing', 'canceled', 'cancelled'].includes(message.lifecycle?.status ?? '')
      && presentation.get(message.id) !== 'activity'
      // By what the chat shows: a signed SILENT or a signature alone is no reply; a failure says so in words.
      && (!!messageDisplayText(message, threadId, cats.find(cat => cat.id === message.catId)?.name).trim() || this.bridge.workspaces.messageFiles(threadId, message).length > 0
        || (rich => rich.blocks.length > 0 || rich.hidden > 0)(messageBlocks(message))))
      .sort((a, b) => orderTime(a) - orderTime(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  /** Messages folded onto an earlier row on this page as a single-emoji reaction (`PageReading.react`), excluded from unread reply counts. */
  private foldedReactionIds(threadId: string, messages: NativeMessage[], cats: NativeCat[]): Set<string> {
    const presentation = messagePresentation(messages);
    const reading = new PageReading({ hasMore: false, reactions: true });
    const folded = new Set<string>();
    for (const message of messages) {
      if (this.bridge.isInvitation(threadId, message)) continue;
      if (message.type !== 'user' && message.type !== 'assistant') continue;
      if (engineNote(message) !== undefined) continue;
      if (presentation.get(message.id) !== 'message') continue;
      if (message.type === 'assistant' && !message.catId) continue;
      const catName = message.catId ? cats.find(cat => cat.id === message.catId)?.name : undefined;
      const text = messageDisplayText(message, threadId, catName);
      const inProgress = replyInProgress(message), ending = replyEnding(message);
      const rich = message.type === 'user' ? { blocks: [], hidden: 0 } : messageBlocks(message);
      const attachments = this.bridge.workspaces.messageFiles(threadId, message);
      const emoji = !inProgress && !ending && !attachments.length && !rich.blocks.length && !rich.hidden ? soleEmoji(text) : undefined;
      if (emoji && message.replyTo && reading.react(message, { id: message.id, seq: 0, reply_to_id: message.replyTo, emoji, time: '', mine: message.type === 'user' })) {
        folded.add(message.id);
        continue;
      }
      if (message.type === 'user' || text.trim() || attachments.length || inProgress || rich.blocks.length || rich.hidden) {
        reading.drawn(message, {});
      }
    }
    return folded;
  }
  unavailable(threadId: string): ActivityView {
    return { threadId, readStatus: 'unavailable', items: [], counts: { approval: 0, failure: 0, running: 0, queued: 0, task: 0 },
      unread: null, unreadHasMore: false, latestMessageId: null, last: null, active: [], queued: [], errors: [{source:'thread',message:'暂时无法确认进度'}] };
  }
  async read(threadId: string, cats?: NativeCat[], pending?: Promise<{items: unknown[]}>, catId?: string): Promise<ActivityView> {
    await this.bridge.thread(threadId);
    const names = cats ?? await this.bridge.cats();
    const view = this.unavailable(threadId); view.errors = [];
    const annotate = (catId: unknown) => typeof catId === 'string' ? {catId, catName: names.find(cat => cat.id === catId)?.name ?? catId} : {};
    const sessionsRead = catId
      ? this.bridge.native.request<{ sessions?: Array<Record<string, any>> }>(`/api/threads/${encodeURIComponent(threadId)}/sessions?catId=${encodeURIComponent(catId)}`).catch(() => null)
      : Promise.resolve(null);
    const inputs = await Promise.allSettled([
      this.bridge.queue(threadId),
      this.bridge.native.request<{tasks: unknown[]}>(`/api/tasks?threadId=${encodeURIComponent(threadId)}`),
      this.bridge.messages(threadId),
      pending ?? this.approvals(),
    ]);
    const sources = ['queue', 'tasks', 'messages', 'approvals'];
    let ready = 0;
    let threadMessages: NativeMessage[] = [];
    for (const [index, result] of inputs.entries()) {
      if (result.status === 'rejected') { view.errors.push({source:sources[index]!,message:'暂时无法确认进度，请重试'}); continue; }
      try {
        const data = record(result.value);
        if (index === 0) {
          if (!Array.isArray(data.queue) || !Array.isArray(data.activeInvocations)) throw new Error('queue unavailable');
          view.active = data.activeInvocations; view.queued = data.queue;
          for (const raw of data.activeInvocations) {
            const item = record(raw), who = annotate(item.catId);
            view.items.push({id:`running:${item.invocationId ?? item.catId}`,kind:'running',threadId,...who,label:`${who.catName ?? '猫猫'}正在处理`});
          }
          for (const raw of data.queue) {
            const item = record(raw);
            if (!['queued', 'pending'].includes(item.status)) continue;
            const targets = item.targetCatId ? [item.targetCatId] : Array.isArray(item.targetCats) ? item.targetCats : [];
            const who = annotate(targets.length === 1 ? targets[0] : undefined);
            view.items.push({id:`queued:${item.id}`,kind:'queued',threadId,...who,label:who.catName ? `${who.catName}的消息排队中` : '消息排队中',
              ...(typeof item.userMessageId === 'string' ? {messageId:item.userMessageId} : {})});
          }
        } else if (index === 1) {
          if (!Array.isArray(data.tasks)) throw new Error('tasks unavailable');
          for (const raw of data.tasks) {
            const item = record(raw);
            if (item.threadId !== threadId || !['todo', 'doing', 'blocked'].includes(item.status) || typeof item.id !== 'string') continue;
            view.items.push({id:`task:${item.id}`,kind:'task',threadId,taskId:item.id,...annotate(item.ownerCatId),
              label:`${typeof item.title === 'string' ? item.title : '任务'} · ${{todo:'待办',doing:'进行中',blocked:'受阻'}[item.status as 'todo'|'doing'|'blocked']}`,
              ...(typeof item.sourceMessageId === 'string' ? {messageId:item.sourceMessageId} : {})});
          }
        } else if (index === 2) {
          if (!Array.isArray(data.messages) || typeof data.hasMore !== 'boolean') throw new Error('messages unavailable');
          threadMessages = data.messages as NativeMessage[];
          const replies = this.visibleReplies(threadId, data.messages, names), cursor = this.bridge.store.state.readCursors[threadId];
          const folded = this.foldedReactionIds(threadId, data.messages, names);
          const countable = replies.filter(message => !folded.has(message.id));
          const unread = countable.filter(message => after(message, cursor));
          view.unread = unread.length;
          const oldest = data.messages[0] as NativeMessage|undefined;
          view.unreadHasMore = data.hasMore && (!cursor || !!oldest && after(oldest, cursor));
          view.latestMessageId = countable.at(-1)?.id ?? null;
          // What the owner said counts too, except the opening invitation the app sent on their behalf.
          // A reply that took in something the owner said after it had begun is the later of the two, as the chat draws it
          // (bridge.laterInputs): the conversation's last line is then the cat's answer, not the owner's follow-up.
          const later = this.bridge.laterInputs(data.messages as NativeMessage[]);
          const followed = (message: NativeMessage) => (data.messages as NativeMessage[]).find(other => other.id === later.get(message.id));
          const spoken = (message: NativeMessage) => { const taken = followed(message); return taken ? Math.max(orderTime(message), orderTime(taken) + 0.5) : orderTime(message); };
          const said = [...replies, ...(data.messages as NativeMessage[]).filter(message => message.type === 'user' && !this.bridge.isInvitation(threadId, message))]
            .sort((a, b) => spoken(a) - spoken(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).at(-1);
          if (said) {
            // A reply that is only a card or a list is named after it.
            const rich = said.type === 'user' ? { blocks: [], hidden: 0 } : messageBlocks(said);
            // A request for confirmation is said in the chat's words, not in the engine's text of that message.
            const words = requestLine(said) ?? messageDisplayText(said, threadId, names.find(cat => cat.id === said.catId)?.name);
            // A cat writes Markdown; the list shows its words. What the owner typed stays as typed.
            const text = ((said.type === 'user' ? words : plainLine(words) || words) || blockLine(rich.blocks) || (rich.hidden ? '发来了暂时无法显示的内容' : '')).replace(/\s+/g, ' ').trim();
            const clipped = clip(text, 140);
            const firstLine = clipped ? (said.type === 'user' ? firstRawLine(words, 140) : firstPlainLine(words, 140)) || clipped : '';
            view.last = { messageId: said.id, time: new Date(Math.max(said.timestamp, followed(said)?.timestamp ?? 0)).toISOString(), from: said.type === 'user' ? 'owner' : 'cat',
              ...(said.type === 'user' ? {} : annotate(said.catId)), text: clipped,
              ...(firstLine ? { firstLine } : {}),
              files: this.bridge.workspaces.messageFiles(threadId, said).length };
          }
          for (const message of unread) if (message.lifecycle?.status === 'failed') {
            const who = annotate(message.catId);
            view.items.push({id:`failure:${message.id}`,kind:'failure',threadId,messageId:message.id,...who,
              label:`${who.catName ?? '猫猫'}这次没完成${message.content.trim() ? '：'+message.content.trim().slice(0, 160) : ''}`});
          }
        } else {
          if (!Array.isArray(data.items)) throw new Error('approvals unavailable');
          for (const raw of data.items) {
            const item = record(raw), nav = record(item.navigation), card = record(nav.approvalCardRef);
            if (item.resolution !== 'open' || nav.state !== 'anchored' || card.threadId !== threadId
              || typeof card.messageId !== 'string' || typeof item.proposalId !== 'string') continue;
            view.items.push({id:`approval:${item.sourceFeatureId}:${item.proposalId}`,kind:'approval',threadId,
              messageId:card.messageId,proposalId:item.proposalId,...annotate(item.requesterCatId),
              label:approvalLine(item) ? `等你确认：${approvalLine(item)}` : '等你确认'});
          }
        }
        ready++;
      } catch { view.errors.push({source:sources[index]!,message:'暂时无法确认进度，请重试'}); }
    }
    // Upstream F306ApprovalAdapter only projects `approval` into approval-hub/pending;
    // discover pending `question` / `elicitation` / `conversation_decision` cards from messages.
    let runtimeFailed = false;
    if (threadMessages.length) {
      const knownF306 = new Set(view.items.filter(i => i.kind === 'approval' && i.proposalId).map(i => i.proposalId!));
      const receiptSettled = new Set(
        threadMessages.map(approvalReceipt).filter((r): r is NonNullable<typeof r> => !!r && r.producerId === 'F306').map(r => r.proposalId),
      );
      const extraIds = threadMessages
        .map(runtimeCardBinding)
        .filter((b): b is NonNullable<typeof b> => !!b && !knownF306.has(b.interactionId) && !receiptSettled.has(b.interactionId))
        .map(b => b.interactionId);
      if (extraIds.length) {
        const { records: interactions, failed } = await readRuntimeInteractionsPartial(this.bridge.native, extraIds);
        if (failed) {
          runtimeFailed = true;
          view.errors.push({ source: 'runtime-interactions', message: '暂时无法确认进度，请重试' });
        }
        for (const [id, rec] of interactions) {
          if (rec.status !== 'pending') continue;
          const cardRef = record(rec.cardRef), req = record(rec.request), owner = record(req.owner);
          const cardThread = cardRef.threadId ?? owner.threadId;
          if (cardThread !== threadId || typeof cardRef.messageId !== 'string') continue;
          const line = runtimeSummary(rec);
          view.items.push({
            id: `approval:F306:${id}`, kind: 'approval', threadId,
            messageId: cardRef.messageId, proposalId: id, ...annotate(owner.catId),
            label: line ? `等你确认：${line}` : '等你确认',
          });
        }
      }
    }
    view.items = [...new Map(view.items.map(item => [item.id,item])).values()].sort((a,b)=>rank[a.kind]-rank[b.kind]);
    for (const item of view.items) view.counts[item.kind]++;
    view.readStatus = ready === inputs.length && !runtimeFailed ? 'ready' : ready ? 'partial' : 'unavailable';
    if (catId && view.readStatus === 'ready' && !view.active.length && !view.queued.length) {
      const sessionData = await sessionsRead;
      const sessions = Array.isArray(sessionData?.sessions) ? sessionData.sessions.map(record) : [];
      const active = sessions.filter(s => s.status === 'active').at(-1);
      const status = record(active?.cacheWarmth).status;
      if (status === 'warm' || status === 'expired') view.warmth = status;
    }
    return view;
  }
  async acknowledge(threadId: string, messageId: string, stillCurrent: () => boolean) {
    await this.bridge.thread(threadId);
    const message = this.visibleReplies(threadId, await this.bridge.allMessages(threadId), await this.bridge.cats()).find(item => item.id === messageId);
    if (!message) throw new ApiError(404, '这条可见回复不属于当前对话');
    if (!stillCurrent()) throw new ApiError(409, '对话已变化，请刷新后重试');
    if (!Number.isFinite(orderTime(message))) throw new ApiError(502, '消息顺序暂时不可确认');
    const current = this.bridge.store.state.readCursors[threadId];
    if (after(message, current)) {
      this.bridge.store.state.readCursors[threadId] = {messageId,orderTime:orderTime(message)};
      this.bridge.store.save();
    }
    return {threadId,readMessageId:this.bridge.store.state.readCursors[threadId]?.messageId ?? messageId};
  }
}
