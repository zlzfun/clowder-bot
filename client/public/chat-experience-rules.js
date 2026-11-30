// Rules for the chat's status line, read position and memory (classic
// script, window.ClowderExperienceRules). No DOM and no network:
// chat-experience.js draws from these and tests load the same file.
//
// Everything here is a native fact as the server projected it (GET
// <scope>/activity, GET /xbot-api/bots/status, GET /xbot-api/memory/…). These
// helpers only check, order and name those facts. They never infer a state
// the record does not show: a read that was partial or failed is "cannot
// tell", never idle; a finished run is not a reply; a Task marked done is
// that Task only. For 关于你 and 你的偏好 they also say which native actions an
// entry offers and build those requests from what the owner typed (item 76);
// whether a change happened is only ever the engine's answer.
(() => {
  "use strict";
  const str = (v) => (typeof v === "string" ? v : "");
  const oneLine = (v) => String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);
  const at = (v) => {
    if (v == null || v === "") return 0;
    const t = typeof v === "number" ? (v > 0 && v < 1e12 ? v * 1000 : v) : Date.parse(String(v));
    return Number.isFinite(t) && t > 0 ? t : 0;
  };

  // ---- Activity ----
  // Native order of attention: what waits for the owner, what failed, what
  // runs, what waits in line, and unfinished Tasks.
  const KINDS = Object.freeze(["approval", "failure", "running", "queued", "task"]);
  const RANK = { approval: 0, failure: 1, running: 2, queued: 3, task: 4 };
  const READ = ["ready", "partial", "unavailable"];

  // GET <scope>/activity, checked. Unknown kinds are dropped (nothing is
  // guessed about them); counts are the server's, never fewer than the items
  // listed. null when the answer is not an activity record at all.
  function activity(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const items = (Array.isArray(data.items) ? data.items : [])
      .filter((i) => i && typeof i === "object" && Object.hasOwn(RANK, i.kind) && (typeof i.id === "string" || typeof i.id === "number"))
      .map((i, n) => ({
        id: String(i.id), kind: i.kind, label: oneLine(i.label), threadId: str(i.threadId),
        catId: str(i.catId), catName: oneLine(i.catName), messageId: str(i.messageId), taskId: str(i.taskId), proposalId: str(i.proposalId), n,
      }))
      .sort((a, b) => RANK[a.kind] - RANK[b.kind] || a.n - b.n)
      .map(({ n, ...i }) => i);
    const counts = {};
    for (const k of KINDS) {
      const listed = items.filter((i) => i.kind === k).length;
      const said = count(data.counts && data.counts[k]);
      counts[k] = Math.max(said == null ? 0 : said, listed);
    }
    return {
      threadId: str(data.threadId),
      readStatus: READ.includes(data.readStatus) ? data.readStatus : "unavailable",
      items, counts,
      unread: count(data.unread),
      unreadHasMore: data.unreadHasMore === true,
      latestMessageId: str(data.latestMessageId) || null,
      errors: (Array.isArray(data.errors) ? data.errors : []).filter((e) => e && typeof e === "object")
        .map((e) => ({ source: oneLine(e.source), message: oneLine(e.message) })).filter((e) => e.source || e.message),
      // F338: whether the chat's earlier context is still at hand (a single
      // chat, read ready, nothing running or waiting in line); "" when the
      // server did not say.
      warmth: data.warmth === "warm" || data.warmth === "expired" ? data.warmth : "",
    };
  }

  // Words for each kind: the tag in the list, and the short count.
  const TAG = { approval: "等你确认", failure: "失败", running: "处理中", queued: "排队中", task: "未完成任务", reply: "新回复" };
  const SHORT = { approval: "等你确认", failure: "失败", running: "处理中", queued: "排队", task: "任务", reply: "新回复" };
  function lead(kind, n) {
    if (kind === "approval") return n > 1 ? n + " 项等你确认" : "等你确认";
    if (kind === "failure") return n > 1 ? n + " 项失败" : "失败";
    if (kind === "running") return n > 1 ? n + " 项在处理" : "在处理";
    if (kind === "queued") return n > 1 ? n + " 项在排队" : "在排队";
    if (kind === "task") return n + " 项任务未完成";
    return "";
  }
  const unreadText = (a) => (a && a.unread > 0 ? String(a.unread) + (a.unreadHasMore ? "+" : "") : "");
  // An item's own words beside its kind: the server's label, without
  // repeating the kind it already shows (an approval label may begin with
  // 等你确认).
  function itemText(item) {
    if (!item) return "";
    let text = item.label;
    if (item.kind === "approval") text = text.replace(/^等你确认[：:]?\s*/, "");
    return text;
  }

  // The one status line above the composer. The most urgent kind leads and
  // every other kind keeps its count, so nothing concurrent is hidden. New
  // replies show only while the newest one is out of sight (showUnread). A
  // partial read, or a read that failed (failed), says so instead of falling
  // back to "nothing going on". null: nothing to say.
  // What the history already shows: a cat drawn writing there (its live reply
  // or typing bubble, opts.writing: a Set of native cat IDs; "" is a group's
  // bubble whose cat is not named yet and stands for any) is not said again
  // here as 「…正在处理」. Only running items go: waiting in line, a request
  // and a failure always stay, and work the server counts but does not list
  // keeps its count.
  function withoutShown(a, writing) {
    if (!a || !writing || !writing.size) return a;
    const drop = a.items.filter((i) => i.kind === "running" && (writing.has("") || writing.has(i.catId)));
    if (!drop.length) return a;
    return { ...a, items: a.items.filter((i) => !drop.includes(i)), counts: { ...a.counts, running: Math.max(0, a.counts.running - drop.length) } };
  }

  // Nothing waits, runs, failed or is unread, and the server says the chat's
  // earlier context has gone cold (F338 warmth "expired"): one quiet hint
  // that the next reply may take a little longer. It never stands in for
  // anything more urgent, never while a cat is drawn writing, and opens onto
  // nothing.
  function line(a, opts = {}) {
    const writing = !!(opts.writing && opts.writing.size);
    a = withoutShown(a, opts.writing);
    if (!a) return opts.failed ? { kind: "unknown", lead: "暂时无法确认状态", label: "", rest: [], partial: false, catId: "", catName: "" } : null;
    const top = KINDS.find((k) => a.counts[k] > 0) || "";
    const fresh = opts.showUnread ? unreadText(a) : "";
    const partial = a.readStatus !== "ready" || !!opts.failed;
    const rest = KINDS.filter((k) => k !== top && a.counts[k] > 0).map((k) => SHORT[k] + " " + a.counts[k]);
    if (!top) {
      if (fresh) return { kind: "reply", lead: fresh + " 条新回复", label: "", rest: [], partial, catId: "", catName: "" };
      if (partial) return { kind: "unknown", lead: "暂时无法确认状态", label: "", rest: [], partial: false, catId: "", catName: "" };
      if (a.warmth === "expired" && !writing && !(a.unread > 0) && !a.unreadHasMore) return { kind: "warmth", lead: "隔了一阵，下一句可能慢一点", label: "", rest: [], partial: false, catId: "", catName: "", expandable: false };
      return null;
    }
    if (fresh) rest.push(SHORT.reply + " " + fresh);
    const first = a.items.find((i) => i.kind === top) || null;
    const n = a.counts[top], text = itemText(first);
    let head = lead(top, n), label = text, who = "";
    // One run or one queued message: its own label says who and what.
    if ((top === "running" || top === "queued") && n === 1 && text) { head = text; label = ""; }
    else if ((top === "running" || top === "queued") && n > 1) label = "";
    // One failure: its label (「团子这次没完成：原因」) already says it failed, so
    // the kind word 「失败」 is not put before it (item 46). It is cut into the
    // cat's name (who, which may shrink), the words that say it failed (lead,
    // always whole) and the reason after 「：」 (label, regular weight; review r15).
    else if (top === "failure" && n === 1 && text) ({ who, what: head, reason: label } = failureParts(text, first.catName));
    return {
      kind: top, lead: head, label, rest, partial, who,
      catId: first ? first.catId : "", catName: first ? first.catName : "",
    };
  }
  // 「<name>这次没完成：<reason>」 → {who: name, what: 这次没完成, reason}. Without
  // the cat's name at its start the words before 「：」 are what is said.
  function failureParts(text, name) {
    let who = "", body = String(text || "");
    if (name && body.startsWith(name) && body.length > name.length) { who = name; body = body.slice(name.length); }
    const at = body.search(/[：:]/);
    const what = (at >= 0 ? body.slice(0, at) : body).trim();
    return { who: what ? who : "", what: what || body.trim(), reason: at >= 0 ? body.slice(at + 1).trim() : "" };
  }

  // ---- Sidebar ----
  // One status entry of GET /xbot-api/bots/status (a bot, with its server
  // state) or of its groups list (no state: read from the activity counts).
  // awaiting comes from an open native approval; unknown is a partial read
  // with nothing proven to run, and is never shown as idle.
  function side(entry) {
    const a = activity(entry && entry.activity);
    const said = entry && typeof entry.state === "string" ? entry.state : "";
    let kind = said;
    if (!["running", "queued", "awaiting", "unknown", "idle", "offline"].includes(kind)) {
      if (!a) kind = "idle";
      else if (a.counts.approval > 0) kind = "awaiting";
      else if (a.counts.running > 0) kind = "running";
      else if (a.counts.queued > 0) kind = "queued";
      else if (a.readStatus !== "ready") kind = "unknown";
      else kind = "idle";
    }
    const approvals = a ? a.counts.approval : 0, failures = a ? a.counts.failure : 0;
    let text = "";
    if (kind === "awaiting") text = approvals > 1 ? approvals + " 项等你确认" : "等你确认";
    else if (kind === "unknown") text = "暂时无法确认状态";
    else if (kind === "idle" && failures > 0) { kind = "failure"; text = failures > 1 ? failures + " 项失败" : "有一项失败"; }
    return { kind, text, unread: a && a.unread > 0 ? a.unread : 0, threadId: str(entry && entry.thread_id) || (a ? a.threadId : "") };
  }

  // ---- Read position ----
  // The reply to confirm as read, or "". The newest visible cat reply the
  // server named (latestMessageId), only while there is something unread,
  // only for the thread the open chat shows, only with the page visible and
  // the chat not covered, only once it is on screen (seen), and never one
  // already confirmed or refused (done). While that reply is not drawn or not
  // in sight, the newest of the drawn cat replies (ctx.candidates, oldest
  // first) that is in sight instead: the server's position is cumulative, so
  // that one covers only what came before it. The search stops at the first
  // reply already confirmed or refused, so scrolling back up never confirms
  // anything older than it again.
  function readTarget(a, ctx) {
    if (!a || !ctx || !ctx.pageVisible || ctx.obscured) return "";
    const id = a.latestMessageId;
    if (!id || !ctx.threadId || a.threadId !== ctx.threadId) return "";
    if (!(a.unread > 0 || a.unreadHasMore)) return "";
    if (ctx.done && ctx.done(id)) return "";
    if (ctx.seen && ctx.seen(id)) return id;
    if (!Array.isArray(ctx.candidates)) return "";
    for (let i = ctx.candidates.length - 1; i >= 0; i--) {
      const cid = ctx.candidates[i];
      if (ctx.done && ctx.done(cid)) break;
      if (ctx.seen && ctx.seen(cid)) return cid;
    }
    return "";
  }

  // ---- Long-term memory ----
  const MEMORY = { profile: "关于你", taste: "你的偏好", matters: "事项" };
  const words = (v) => str(v).replace(/\r\n?/g, "\n").trim();
  // GET /xbot-api/memory/profile|taste, checked. Entries keep the native
  // order, retired ones after the rest. pendingCount is the number of
  // proposed changes not yet confirmed: they are never part of the content.
  // A preference read from a server that projects its parts (item 76) keeps
  // them: the point (takeaway, null while there is none), the owner's own
  // words (quotes, never changed here), the scene, and a point proposed but
  // not yet confirmed (candidate, with the candidate's own revision). Without
  // them (structured false) only its content is known.
  function memory(data, kind) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const k = data.kind === "profile" || data.kind === "taste" ? data.kind : kind;
    const entries = (Array.isArray(data.entries) ? data.entries : [])
      .filter((e) => e && typeof e === "object" && (typeof e.id === "string" || typeof e.id === "number"))
      .map((e, n) => ({
        id: String(e.id), title: oneLine(e.title), content: words(e.content),
        revision: e.revision == null ? "" : String(e.revision),
        status: e.status === "active" || e.status === "retired" ? e.status : "unknown",
        pendingCount: count(e.pendingCount) || 0, updatedAt: at(e.updatedAt), n,
        ...(k === "taste" ? tasteParts(e) : {}),
      }))
      .sort((a, b) => (a.status === "retired") - (b.status === "retired") || a.n - b.n)
      .map(({ n, ...e }) => e);
    return { kind: k, readStatus: READ.includes(data.readStatus) ? data.readStatus : "unavailable", entries };
  }
  function tasteParts(e) {
    const c = e.candidate && typeof e.candidate === "object" && !Array.isArray(e.candidate) ? e.candidate : null;
    const proposed = c ? words(c.takeaway) : "";
    return {
      structured: typeof e.takeaway === "string" || e.takeaway === null || typeof e.scene === "string" || Array.isArray(e.quotes),
      takeaway: words(e.takeaway) || null,
      scene: words(e.scene),
      quotes: (Array.isArray(e.quotes) ? e.quotes : []).map(words).filter(Boolean),
      candidate: c && typeof c.revision === "string" && c.revision && proposed ? { revision: c.revision, takeaway: proposed } : null,
    };
  }

  // ---- 关于你 and 你的偏好: what the owner may change (item 76) ----
  // POST /xbot-api/memory/:kind/:id/actions (server/xbot/memory.ts, the
  // engine's owner actions). Which actions an entry offers, as the engine
  // takes them: an entry without a revision offers none; 修改 only while it
  // is active (a preference only when its parts are known), 采用要点 only for
  // an active preference with a proposed point, 停用 only for an active
  // preference; 忘掉 always (the engine forgets a retired one too). 事项 and
  // the conversation's notes offer nothing.
  const LIMIT = Object.freeze({ content: 20000, takeaway: 500, scene: 8000 });
  function memoryActions(kind, e) {
    const can = { edit: false, adopt: false, retire: false, forget: false };
    if (!e || !e.id || !e.revision || (kind !== "profile" && kind !== "taste")) return can;
    const active = e.status === "active";
    can.edit = active && (kind === "profile" || e.structured === true);
    can.adopt = kind === "taste" && active && !!e.candidate;
    can.retire = kind === "taste" && active;
    can.forget = true;
    return can;
  }
  // 修改 on 关于你: the whole text again. Unchanged (once trimmed) sends
  // nothing; empty or too long is said before anything is sent.
  function profileEdit(from, typed) {
    const content = words(typed);
    if (!content) return { issue: "内容不能为空。" };
    if (content.length > LIMIT.content) return { issue: "内容最多 " + LIMIT.content + " 字。" };
    if (content === words(from)) return { unchanged: true };
    return { body: { action: "replace_content", content } };
  }
  // 修改 on a preference: only the parts the owner changed from what the
  // editor opened with (from), so a part changed elsewhere meanwhile is not
  // put back. A point cleared goes as null; the scene cannot be cleared; the
  // two cannot both be left empty. The owner's own words are never sent.
  function tasteEdit(from, typed) {
    const point = words(typed && typed.takeaway), scene = words(typed && typed.scene);
    if (point.length > LIMIT.takeaway) return { issue: "要点最多 " + LIMIT.takeaway + " 字。", field: "takeaway" };
    if (scene.length > LIMIT.scene) return { issue: "当时的背景最多 " + LIMIT.scene + " 字。", field: "scene" };
    const patch = {};
    if (point !== words(from && from.takeaway)) patch.takeaway = point || null;
    if (scene !== words(from && from.scene)) {
      if (!scene) return { issue: "当时的背景不能清空。", field: "scene" };
      patch.scene = scene;
    }
    if (!Object.keys(patch).length) return { unchanged: true };
    if (!point && !scene) return { issue: "要点和当时的背景不能都空着。", field: "takeaway" };
    return { body: { action: "correct", patch } };
  }
  // 采用要点 with the proposed point as the owner left it (changed or not).
  function candidateEdit(typed) {
    const takeaway = words(typed);
    if (!takeaway) return { issue: "要点不能为空。" };
    if (takeaway.length > LIMIT.takeaway) return { issue: "要点最多 " + LIMIT.takeaway + " 字。" };
    return { body: { action: "confirm_takeaway", takeaway } };
  }
  // The engine's answer, checked: done (applied, or replayed for a request
  // it had already done) for this entry and this action, with the revision
  // and status that action leaves; forgetting only once the entry itself is
  // deleted. Anything else does not say the change happened.
  function memoryReceipt(data, action, id) {
    if (!data || typeof data !== "object" || data.action !== action || data.memoryId !== id || (data.outcome !== "applied" && data.outcome !== "replayed")) return false;
    if (action === "hard_forget") return !!data.forgetScope && typeof data.forgetScope === "object" && data.forgetScope.canonicalMemory === "deleted";
    return typeof data.revision === "string" && !!data.revision && data.status === (action === "retire" ? "retired" : "active");
  }
  // A refused or unanswered change in words. 409 (changed meanwhile, the
  // proposed point gone, a conflicting change) and 404 (gone, or no longer
  // changeable) offer to read the list again; no answer, a 5xx or an answer
  // that does not say may have gone through, so they say it is not known and
  // offer the same. The server's own Chinese words are kept.
  function memoryActionError(error) {
    const status = error && typeof error.status === "number" ? error.status : 0;
    const said = oneLine(error && error.message).replace(/[。.]+$/, "");
    const zh = /\p{Script=Han}/u.test(said);
    if (status === 409) return { kind: "changed", text: zh ? said : "这条已经更新，重新读取后再试", reread: true };
    if (status === 404) return { kind: "missing", text: zh ? said : "没有找到这条，或者现在不能改了", reread: true };
    if (status === 401 || status === 403) return { kind: "denied", text: zh ? said : "没有权限修改", reread: false };
    if (status >= 400 && status < 500) return { kind: "refused", text: zh ? said : "改的内容不符合要求", reread: false };
    if (!zh) return { kind: "unsure", text: "没能确认有没有改好，可以重新读取看看", reread: true };
    return { kind: "unsure", text: /重新读取|确认/.test(said) ? said : said + "，没能确认有没有改好", reread: true };
  }
  // GET /xbot-api/memory/:kind/:id/source?revision=…, checked.
  function sources(data) {
    if (!data || typeof data !== "object") return null;
    const status = ["ready", "not_recorded", "unavailable"].includes(data.status) ? data.status : "unavailable";
    const list = (Array.isArray(data.sources) ? data.sources : []).filter((s) => s && typeof s === "object")
      .map((s) => ({ label: oneLine(s.label), occurredAt: at(s.occurredAt), canOpen: s.canOpen === true, threadId: str(s.threadId), messageId: str(s.messageId) }))
      .filter((s) => s.label || s.occurredAt);
    return { status, sources: list };
  }
  // ---- 事项 (native matters), read only ----
  // GET /xbot-api/memory/matters, checked: the native order as it is (pages
  // are appended, never re-sorted, so 加载更多 moves nothing already shown).
  // revision is the native positive integer, 0 when missing (the detail is
  // then read without one). entryCount 0 may also mean "not said".
  const posInt = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0);
  const cursor = (v) => (typeof v === "string" && v ? v : "");
  function matters(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const seen = new Set();
    const entries = (Array.isArray(data.entries) ? data.entries : [])
      .filter((e) => e && typeof e === "object" && typeof e.id === "string" && e.id && !seen.has(e.id) && seen.add(e.id))
      .map((e) => ({
        id: e.id, title: oneLine(e.title), content: str(e.content).replace(/\r\n?/g, "\n").trim(),
        revision: posInt(e.revision),
        status: e.status === "active" || e.status === "retired" ? e.status : "unknown",
        entryCount: count(e.entryCount) || 0,
        sourcesChanged: e.summaryStatus === "sources_changed",
        updatedAt: at(e.updatedAt),
      }));
    return { kind: "matters", readStatus: READ.includes(data.readStatus) ? data.readStatus : "unavailable", entries, nextCursor: cursor(data.nextCursor) };
  }
  // Two reads in one list: what is listed once stays where it is; a page that
  // could not read everything makes the whole list partial (or unavailable
  // while nothing at all was read).
  const joined = (a, b, n) => (a === "ready" && b === "ready" ? "ready" : n ? "partial" : "unavailable");
  function moreMatters(list, page) {
    const have = new Set(list.entries.map((e) => e.id));
    const entries = [...list.entries, ...page.entries.filter((e) => !have.has(e.id))];
    return { ...list, readStatus: joined(list.readStatus, page.readStatus, entries.length), entries, nextCursor: page.nextCursor };
  }
  // GET /xbot-api/memory/matters/:id, checked: the matter's records in the
  // native order. The words quoted are kept only while their source is
  // current; a changed source keeps no quote. at: when it was said, else when
  // it was recorded. sourcesChanged: the matter says some of its records'
  // sources changed (an edited message keeps the revision; only this says it).
  // null when the answer is not a matter at all.
  const RECORD = ["active", "superseded", "retired"];
  const SOURCE = ["current", "changed", "thread_only"];
  function matter(data) {
    if (!data || typeof data !== "object" || !data.matter || typeof data.matter !== "object" || typeof data.matter.id !== "string" || !Array.isArray(data.entries)) return null;
    const seen = new Set();
    const entries = data.entries
      .filter((e) => e && typeof e === "object" && typeof e.id === "string" && e.id && !seen.has(e.id) && seen.add(e.id))
      .map((e) => {
        const src = e.source && typeof e.source === "object" ? e.source : {};
        const sourceStatus = SOURCE.includes(e.sourceStatus) ? e.sourceStatus : "unknown";
        return {
          id: e.id, status: RECORD.includes(e.status) ? e.status : "unknown", sourceStatus,
          summary: str(e.summary).replace(/\r\n?/g, "\n").trim(),
          quote: sourceStatus === "current" ? str(e.quote).replace(/\r\n?/g, "\n").trim() : "",
          at: at(src.occurredAt) || at(e.recordedAt),
          canOpen: src.canOpen === true, threadId: str(src.threadId), messageId: str(src.messageId),
        };
      });
    return { id: data.matter.id, revision: posInt(data.matter.revision), sourcesChanged: data.matter.summaryStatus === "sources_changed", entries, nextCursor: cursor(data.nextCursor) };
  }
  // Once a page says some sources changed, the records read so far say so.
  function moreRecords(detail, page) {
    const have = new Set(detail.entries.map((e) => e.id));
    return { ...detail, sourcesChanged: !!(detail.sourcesChanged || page.sourcesChanged), entries: [...detail.entries, ...page.entries.filter((e) => !have.has(e.id))], nextCursor: page.nextCursor };
  }

  // A failed memory read in words, by kind of failure. A failure is never an
  // empty memory.
  function memoryError(error) {
    const status = error && error.status;
    const said = oneLine(error && error.message).replace(/[。.]+$/, "");
    const zh = /\p{Script=Han}/u.test(said);
    if (status === 401 || status === 403) return { kind: "denied", text: zh ? said : "没有权限读取" };
    if (status === 404) return { kind: "missing", text: zh ? said : "没有找到" };
    if (status === 409) return { kind: "changed", text: zh ? said : "内容已经更新" };
    return { kind: "error", text: zh ? said : "暂时读不到" };
  }

  window.ClowderExperienceRules = Object.freeze({
    KINDS, TAG, SHORT, MEMORY, activity, line, withoutShown, lead, itemText, failureParts, side, readTarget, memory, sources, matters, moreMatters, matter, moreRecords, memoryError, oneLine, unreadText,
    LIMIT, memoryActions, profileEdit, tasteEdit, candidateEdit, memoryReceipt, memoryActionError,
  });
})();
