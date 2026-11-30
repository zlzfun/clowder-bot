// The chat's status line, read position and memory (classic
// script, window.ClowderExperience). Loads after chat-experience-rules.js and
// workspace.js and before app.js, which calls init() once and a few hooks:
// select() when the conversation changes, observe() after each transcript or
// group read, touch() on a native event, rendered() after the history is
// drawn, and memoryView() for the drawer's 记忆.
//
// - Status line (above the composer): one line from GET <scope>/activity in
//   place of the separate execution and Task lines. What waits for the owner
//   leads, then failures, runs, the queue and unfinished Tasks; every other
//   kind keeps its count. It opens in place onto a short list whose rows find
//   the real message (by native message ID) or Task (by Task ID); past the
//   first few, 查看其余 N 项 shows every listed item in place, and stays open
//   across refreshes until the owner folds it or the conversation changes.
//   A partial or failed read says it cannot tell; it never reads as idle.
//   With nothing to say and the chat gone cold since its last reply (F338
//   warmth "expired"), one quiet hint takes the line's place: not a control.
// - Read position: GET never marks anything read. POST <scope>/read confirms
//   the newest visible cat reply only while the page is visible, the chat is
//   not covered, that reply is on screen (for a moment) and the open
//   conversation's thread is the one the reply belongs to. A reply drawn
//   below it although it came first (under a follow-up it took in) has to
//   have been on screen too, since the position covers it. While the newest
//   reply is not drawn or not in sight, the newest finished cat reply drawn
//   that is on screen is confirmed instead (newest in the engine's order, not
//   where it is drawn; never one older than a reply already confirmed); the
//   count left is then read again from the server
//   and the conversation's dot is not cleared. One request at a time, never
//   twice for the same reply. A refusal (404, 409) is about that
//   one reply: a newer reply is still confirmed. A late answer for another
//   conversation or thread changes nothing here.
// - Memory (a cat's 记忆): 关于你, 你的偏好 and 事项 folded and read only when
//   opened (GET /xbot-api/memory/profile|taste|matters), each entry's source
//   on demand with its revision, and each matter's records on demand for its
//   revision, a page at a time (加载更多); then the conversation's own notes,
//   named for what they are: 这个对话的便笺. 事项 and the notes stay read
//   only. An entry of 关于你 or 你的偏好 offers, beside its 来源, what the
//   engine lets the owner do with it (item 76; POST /xbot-api/memory/:kind/
//   :id/actions): 修改 in place, 采用要点 for a point a preference proposes,
//   停用 for a preference and 忘掉, the last two after one question in the
//   card. Each attempt carries the revision shown and one request ID, kept
//   while the owner retries the same change; one change per entry at a time;
//   what is typed, and where focus was, survive every redraw. A change is
//   said as done only from the engine's answer, and the list is read again
//   so what shows is what the engine now holds.
//
// Nothing here schedules, approves or completes anything. A request is
// answered on its own card in the history (chat-cards.js); the line's 去确认
// goes there, or to the runtime panel when the card is not drawn.
(() => {
  "use strict";
  const X = window.ClowderExperienceRules;
  const enc = encodeURIComponent;
  const $ = (id) => document.getElementById(id);
  let H = null;
  // How long the newest reply stays on screen before it counts as seen.
  const DWELL = 800;
  const LIST_MAX = 6;
  const RUNTIME = "/runtime.html";
  const ICON = { approval: "awaiting", failure: "circle-x", running: "hourglass", queued: "clock", task: "list-checks", reply: "bubble", unknown: "info" };

  // ------------------------------------------------------------------ helpers
  function node(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function button(cls, text, onClick, label) {
    const b = node("button", cls, text);
    b.type = "button";
    if (label) b.setAttribute("aria-label", label);
    if (onClick) b.addEventListener("click", onClick);
    return b;
  }
  const note = (text, cls) => node("p", "ws-note" + (cls ? " " + cls : ""), text);
  function waiting(text) { const p = note(text, "ws-wait"); p.setAttribute("role", "status"); return p; }
  function failure(text, retry, retryText) {
    const p = node("p", "ws-note ws-bad");
    p.setAttribute("role", "alert");
    p.append(document.createTextNode(text + " "));
    if (retry) p.append(button("text-btn ws-link", retryText || "重试", retry));
    return p;
  }
  function runtimeLink(text) {
    const a = node("a", "ws-link", text);
    a.href = RUNTIME;
    a.target = "_blank";
    a.rel = "noopener";
    return a;
  }
  function stamp(t) {
    if (!t) return "";
    const d = new Date(t), now = new Date();
    const hm = String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
    const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day(now) - day(d)) / 86400000);
    if (diff === 0) return "今天 " + hm;
    if (diff === 1) return "昨天 " + hm;
    return (d.getFullYear() !== now.getFullYear() ? d.getFullYear() + "年" : "") + (d.getMonth() + 1) + "月" + d.getDate() + "日 " + hm;
  }
  const keyOf = (sel) => (sel && sel.id ? (sel.type === "group" ? "group:" : "bot:") + sel.id : "");
  const scopeOf = (sel) => (sel.type === "group" ? "/xbot-api/groups/" : "/xbot-api/bots/") + enc(sel.id);
  const pageVisible = () => document.visibilityState !== "hidden";

  // -------------------------------------------------------------------- state
  const S = {
    sel: null, key: "", gen: 0, threadId: "",
    act: null, state: "idle", error: "", req: 0, at: 0, askedAt: 0, loading: null,
    open: false, more: false, said: null, strip: null, sig: "",
  };
  // Replies confirmed, or refused for themselves, by conversation, thread and
  // message: never sent twice. A refusal never covers the conversation, so a
  // newer reply there is still confirmed.
  const done = new Set();
  const R = { pending: "", timer: 0, inflight: false, until: 0 };
  const doneKey = (key, threadId, id) => key + "|" + threadId + "|" + id;

  function select(sel) {
    S.gen++;
    clearTimeout(R.timer);
    Object.assign(R, { pending: "", timer: 0, inflight: false, until: 0 });
    Object.assign(S, {
      sel: sel && sel.id ? { type: sel.type === "group" ? "group" : "bot", id: String(sel.id) } : null,
      threadId: "", act: null, state: "idle", error: "", at: 0, askedAt: 0, loading: null, open: false, more: false, said: null, sig: "",
    });
    S.key = keyOf(S.sel);
    if (mem && mem.key !== S.key) mem = null;
    paint();
    if (S.sel) loadActivity();
  }

  // After each transcript or group read: the thread it came from and whether
  // the history changed. The activity follows that poll, slower while hidden.
  function observe(sel, threadId, changed) {
    if (!S.sel || keyOf(sel) !== S.key) return;
    const id = threadId ? String(threadId) : "";
    if (id && id !== S.threadId) {
      // Another thread: what was read belongs to the old one.
      if (S.threadId) {
        clearTimeout(R.timer);
        Object.assign(R, { pending: "", timer: 0, until: 0 });
        Object.assign(S, { act: null, open: false, more: false, said: null, sig: "" });
        if (S.state !== "unavailable") S.state = "idle";
      }
      S.threadId = id;
      S.at = 0;
    }
    if (S.state !== "unavailable") {
      const age = Date.now() - S.at;
      if (changed || !S.at || age > (pageVisible() ? 6000 : 30000)) loadActivity(!!changed || !S.at);
    }
    paint();
    check();
  }
  // A native event arrived for this conversation: the next read refreshes.
  function touch() { S.at = 0; }

  // ------------------------------------------------------------- activity
  async function loadActivity(force = true) {
    if (!S.sel) return;
    if (S.loading && !force) return S.loading;
    const gen = S.gen, req = ++S.req, scope = scopeOf(S.sel);
    if (!S.act && S.state !== "unavailable") S.state = "loading";
    const job = (async () => {
      // When it was asked for: what it says is at least that recent.
      const askedAt = Date.now();
      try {
        const data = await H.api(scope + "/activity");
        if (gen !== S.gen || req !== S.req) return;
        const a = X.activity(data);
        if (!a) throw Object.assign(new Error("状态的返回格式无法识别"), { status: 0 });
        // Another thread's state never shows here; the transcript names the
        // thread and the next read asks again.
        if (S.threadId && a.threadId && a.threadId !== S.threadId) { S.at = 0; return; }
        Object.assign(S, { act: a, state: "ready", error: "", at: Date.now(), askedAt });
      } catch (e) {
        if (gen !== S.gen || req !== S.req) return;
        S.at = Date.now();
        // A server without the projection keeps the earlier lines.
        if (e.status === 404 && !S.act) S.state = "unavailable";
        else Object.assign(S, { state: "error", error: H.visibleError(e, "连不上 clowder-bot") });
      } finally {
        if (gen === S.gen && req === S.req) S.loading = null;
      }
      if (gen !== S.gen) return;
      paint();
      check();
    })();
    S.loading = job;
    return job;
  }

  // ----------------------------------------------------------- the message rows
  // A history row by native message ID: the last of a message's bubbles, or
  // the row a reaction with that ID is drawn on (data-rx, chat-reactions.js).
  function findRow(id) {
    const host = H.thread;
    if (!id || !host) return null;
    let hit = null;
    for (const row of host.querySelectorAll("[data-mid]")) {
      if (row.dataset.mid === id || String(row.dataset.rx || "").split(" ").includes(id)) hit = row;
    }
    return hit;
  }
  // On screen in the history's own viewport.
  function inSight(row) {
    const host = H.thread;
    if (!row || !host || !row.isConnected) return false;
    const a = host.getBoundingClientRect(), b = row.getBoundingClientRect();
    return b.bottom > a.top + 4 && b.top < a.bottom - 4;
  }
  const latestInSight = () => {
    const id = S.act && S.act.latestMessageId;
    return !id || inSight(findRow(id));
  };
  function hit(row) {
    row.scrollIntoView({ block: "center" });
    if (row.tabIndex < 0 && !row.hasAttribute("tabindex")) row.tabIndex = -1;
    row.classList.remove("cx-hit");
    void row.offsetWidth;
    row.classList.add("cx-hit");
    setTimeout(() => row.classList.remove("cx-hit"), 1500);
    row.focus({ preventScroll: true });
  }

  // ------------------------------------------------------------- read position
  // Replies drawn below others that came after them (a reply under a
  // follow-up it took in) and that have been in sight in this conversation
  // and thread: page bookkeeping only, never sent anywhere.
  const viewed = new Set();
  // The reply is in sight, and every reply drawn below it that came before
  // it in the engine's order (H.displacedBefore) is or has been too: the
  // server's read position is cumulative, so confirming this reply confirms
  // those. One that is not drawn at all has nothing to be seen.
  // When the newest reply is a cat's reaction (drawn on an older row, found
  // by data-rx), the hook also names the newest reply that is a row of its
  // own (chat-reactions-rules.js readFirst()): it too must be in sight, have
  // been seen here, or be confirmed. Each piece of evidence is that row's own
  // (its message ID), never another row's or a reaction's in its place.
  function seenThrough(id) {
    const before = H.displacedBefore ? (H.displacedBefore(id) || []).map(findRow).filter(Boolean) : [];
    for (const row of before) if (inSight(row)) viewed.add(doneKey(S.key, S.threadId, row.dataset.mid));
    return inSight(findRow(id)) && before.every((row) => viewed.has(doneKey(S.key, S.threadId, row.dataset.mid)) || done.has(doneKey(S.key, S.threadId, row.dataset.mid)));
  }
  // The finished cat replies drawn in the history, by native message ID, in
  // the engine's order (oldest first): what may be confirmed while the newest
  // reply is not drawn or not in sight. A message drawn as several bubbles
  // takes the place of its last, as findRow does (how it ended is drawn under
  // that one). Not a reply still being written, an owner's message, another
  // person's or a reply that was stopped (the server does not count it as a
  // visible reply).
  function visibleCatCandidates() {
    const host = H.thread;
    if (!host) return [];
    const last = new Map();
    for (const row of host.querySelectorAll(".msg.bot[data-mid]:not(.live):not(.optimistic):not(.peer-msg)")) {
      last.delete(row.dataset.mid);
      last.set(row.dataset.mid, row);
    }
    const stopped = (row) => {
      const label = row.querySelector(".ck-ended-label");
      return !!label && String(label.textContent || "").trim() === "已停止";
    };
    const ids = [...last].filter(([, row]) => !stopped(row)).map(([id]) => id);
    return H.displacedBefore && ids.length > 1 ? engineOrder(ids) : ids;
  }
  // Drawn order (ids) back to the engine's: a reply drawn below others that
  // came after it (H.displacedBefore names it for each of them) goes before
  // them; every other pair keeps the order it is drawn in. So a reply that
  // came first never counts as newer than one drawn above it.
  function engineOrder(ids) {
    const at = new Map(ids.map((id, i) => [id, i]));
    const after = ids.map(() => new Set()), waits = ids.map(() => 0);
    ids.forEach((id, i) => {
      for (const prev of H.displacedBefore(id) || []) {
        const p = at.get(prev);
        if (p === undefined || p === i || after[p].has(i)) continue;
        after[p].add(i);
        waits[i]++;
      }
    });
    // Each time, the first drawn of those with nothing left before them.
    const ready = ids.map((_, i) => i).filter((i) => !waits[i]), out = [];
    while (ready.length) {
      const i = ready.shift();
      out.push(i);
      for (const j of after[i]) if (!--waits[j]) {
        let k = 0;
        while (k < ready.length && ready[k] < j) k++;
        ready.splice(k, 0, j);
      }
    }
    // Names that contradict each other: the rest as drawn.
    const placed = new Set(out);
    return [...out, ...ids.map((_, i) => i).filter((i) => !placed.has(i))].map((i) => ids[i]);
  }
  function target() {
    if (!S.sel || H.peer()) return "";
    return X.readTarget(S.act, {
      pageVisible: document.visibilityState === "visible",
      obscured: !!(H.obscured && H.obscured()),
      threadId: S.threadId,
      done: (id) => done.has(doneKey(S.key, S.threadId, id)),
      seen: seenThrough,
      candidates: visibleCatCandidates(),
    });
  }
  // Called whenever what is on screen may have changed. Waits a moment with
  // the reply in sight before confirming it.
  function check() {
    const id = target();
    if (!id || R.inflight || Date.now() < R.until) {
      if (!id && R.pending) { clearTimeout(R.timer); R.pending = ""; }
      return;
    }
    if (R.pending === id) return;
    clearTimeout(R.timer);
    R.pending = id;
    const gen = S.gen;
    R.timer = setTimeout(() => { if (gen === S.gen && R.pending === id) { R.pending = ""; confirm(id); } }, DWELL);
  }
  async function confirm(id) {
    // Still true after the wait?
    if (target() !== id || R.inflight) return;
    const gen = S.gen, threadId = S.threadId, sel = S.sel, conv = S.key, key = doneKey(conv, threadId, id);
    // The answer counts here only while the same conversation shows the same thread.
    const current = () => gen === S.gen && threadId === S.threadId;
    // An earlier reply was confirmed while the newest is still ahead: the
    // server's count of what is left is read again.
    let again = false;
    R.inflight = true;
    try {
      const reply = await H.api(scopeOf(sel) + "/read", { method: "POST", body: { expectedThreadId: threadId, messageId: id } });
      // Recorded under the reply's own conversation and thread only.
      done.add(key);
      const read = reply && typeof reply.readMessageId === "string" ? reply.readMessageId : "";
      // The position the server holds may already be further on: that reply is confirmed too.
      if (read && read !== id && reply.threadId === threadId) done.add(doneKey(conv, threadId, read));
      if (current() && reply && reply.threadId === threadId && read) {
        // Only the newest reply clears the count here and the conversation's dot (H.onRead).
        if (S.act && read === S.act.latestMessageId) {
          S.act = { ...S.act, unread: 0, unreadHasMore: false };
          if (H.onRead) H.onRead(sel, threadId, read);
        } else again = true;
      }
    } catch (e) {
      // 404 says this reply is not (or no longer) a visible reply of that
      // thread, not that reading is unsupported; 409 says the thread moved.
      // Either way only this reply is not asked about again: a newer one is.
      // An answer for a thread or conversation the chat has left leaves
      // nothing behind: no refusal, no wait, no reload.
      if (current()) {
        if (e.status === 404 || e.status === 409) done.add(key);
        if (e.status === 409) { S.at = 0; loadActivity(); }
        else if (e.status !== 404) R.until = Date.now() + 20000;
      }
    } finally {
      if (gen === S.gen) R.inflight = false;
    }
    // Another conversation now: its own state was reset when it opened.
    if (gen !== S.gen) return;
    if (again) { S.at = 0; loadActivity(); }
    paint();
    check();
  }

  // --------------------------------------------------------------- status line
  function mountStrip() {
    const work = $("work-status");
    if (!work || S.strip) return;
    const box = node("div", "cx-status");
    box.hidden = true;
    work.after(box);
    S.strip = box;
    box.addEventListener("keydown", (ev) => {
      if (ev.key !== "Escape" || !S.open) return;
      ev.preventDefault();
      ev.stopPropagation();
      S.open = false;
      paint();
      box.querySelector(".cx-row")?.focus({ preventScroll: true });
    });
  }
  const total = (a) => (a ? X.KINDS.reduce((n, k) => n + a.counts[k], 0) : 0);

  function paint() {
    const box = S.strip;
    if (!box || !H) return;
    const dock = box.parentElement;
    // In charge once this conversation's activity is being read; a server
    // without it keeps the earlier execution and Task lines.
    const on = !!S.sel && !H.peer() && S.state !== "unavailable" && S.state !== "idle";
    if (dock && dock.classList) dock.classList.toggle("cx-on", on);
    const fresh = !!S.act && S.act.unread > 0 && !latestInSight();
    // A cat already drawn writing in the history is not said again here (H.writing: chat-live.js).
    const writing = H.writing ? H.writing() : null;
    const view = on ? X.line(S.act, { failed: S.state === "error", showUnread: fresh, writing }) : null;
    // The quiet warmth hint opens onto nothing.
    if (!view || view.kind === "warmth") S.open = false;
    box.hidden = !view;
    const sig = JSON.stringify([view, S.open, S.open && S.act, S.open && S.more, S.state, S.error, S.said, fresh]);
    if (sig === S.sig) return;
    S.sig = sig;
    if (!view) { box.replaceChildren(); return; }
    // Gone cold since the last reply (F338): one quiet line, not a control.
    if (view.kind === "warmth") {
      const hint = node("div", "cx-warmth");
      hint.setAttribute("role", "status");
      hint.append(H.icon("clock"), node("span", "cx-warmth-text", view.lead));
      box.replaceChildren(hint);
      return;
    }
    const keep = box.contains(document.activeElement) ? document.activeElement.dataset.cxFocus || "" : "";
    const row = button("wrow cx-row", null, () => { S.open = !S.open; S.said = null; paint(); });
    row.dataset.kind = view.kind;
    row.dataset.cxFocus = "row";
    row.setAttribute("aria-expanded", String(S.open));
    row.setAttribute("aria-controls", "cx-list");
    const lead = view.catId ? H.face(view.catId, view.catName, "xs") : H.icon(ICON[view.kind] || "info");
    // One failure with the cat's name: the name may shrink, 「这次没完成」 stays
    // whole, the reason follows in regular weight (review r15).
    if (view.who) {
      const said = node("span", "cx-said-fail");
      said.append(node("b", "cx-lead cx-who", view.who), node("b", "cx-lead cx-what", view.lead));
      row.append(lead, said);
    } else row.append(lead, node("b", "cx-lead", view.lead));
    if (view.label) { const l = node("span", "cx-label", view.label); l.title = view.label; row.append(l); }
    if (view.rest.length) row.append(node("span", "cx-rest", "· " + view.rest.join(" · ")));
    if (view.partial) row.append(node("span", "cx-partial", "· 部分状态读不到"));
    row.append(H.icon("chevron", "cx-chev"));
    row.setAttribute("aria-label", [(view.who || "") + view.lead, view.label, ...view.rest, view.partial ? "部分状态读不到" : ""].filter(Boolean).join("，") + "。" + (S.open ? "收起" : "展开查看"));
    const parts = [row];
    if (S.open) parts.push(listView(fresh));
    box.replaceChildren(...parts);
    if (keep) [...box.querySelectorAll("[data-cx-focus]")].find((n) => n.dataset.cxFocus === keep)?.focus({ preventScroll: true });
  }

  function listView(fresh) {
    const list = node("div", "cx-list");
    list.id = "cx-list";
    list.setAttribute("role", "group");
    list.setAttribute("aria-label", "需要留意的事项");
    const a = S.act;
    const all = a ? a.items : [];
    // Short by default; every listed item stays reachable in place. The
    // owner's choice holds across refreshes of the same conversation.
    const items = S.more ? all : all.slice(0, LIST_MAX);
    for (const item of items) list.append(itemRow(item));
    if (all.length > LIST_MAX) {
      const rest = all.length - LIST_MAX;
      const fold = button("text-btn ws-link", S.more ? "收起" : "查看其余 " + rest + " 项", () => { S.more = !S.more; S.said = null; paint(); },
        S.more ? "收起其余 " + rest + " 项" : "查看其余 " + rest + " 项");
      fold.dataset.cxFocus = "more";
      fold.setAttribute("aria-expanded", String(S.more));
      const li = node("div", "cx-item cx-more-row");
      li.append(fold);
      list.append(li);
    }
    if (fresh) {
      const li = node("div", "cx-item");
      li.dataset.kind = "reply";
      const go = button("text-btn ws-link", "看最新回复", () => locate({ kind: "reply", messageId: a.latestMessageId }));
      go.dataset.cxFocus = "reply";
      li.append(H.icon(ICON.reply), node("span", "cx-tag", X.TAG.reply), node("span", "cx-text", X.unreadText(a) + " 条还没看到"), node("span", "cx-acts"));
      li.lastChild.append(go);
      list.append(li);
    }
    // Counted by the server without a row of its own: said, never dropped.
    const more = total(a) - all.length;
    if (more > 0) list.append(note("另有 " + more + " 项没有列出。", "cx-more"));
    if (S.state === "error") list.append(failure("状态没能刷新：" + S.error + (a ? "。下面是上次读到的结果，可能已经变化。" : "。"), () => loadActivity()));
    else if (a && a.readStatus !== "ready") {
      const p = failure("部分状态暂时读不到，这里不代表已经空闲或全部完成。", () => loadActivity());
      list.append(p);
      for (const e of a.errors.slice(0, 3)) list.append(note([e.source, e.message].filter(Boolean).join("：") || "读取失败", "cx-err"));
    }
    if (S.said) {
      const p = note(S.said.text, "cx-said");
      p.setAttribute("role", "status");
      if (S.said.runtime) p.append(document.createTextNode(" "), runtimeLink("打开运行面板"));
      list.append(p);
    }
    return list;
  }

  let confirming = 0;
  function itemRow(item) {
    const li = node("div", "cx-item");
    li.dataset.kind = item.kind;
    li.append(item.catId ? H.face(item.catId, item.catName, "xs") : H.icon(ICON[item.kind] || "info"));
    li.append(node("span", "cx-tag", X.TAG[item.kind]));
    const text = X.itemText(item) || item.catName || X.TAG[item.kind];
    const t = node("span", "cx-text", text);
    t.title = text;
    li.append(t);
    const acts = node("span", "cx-acts");
    // A request with its card in the history (chat-cards.js): 去确认 goes to
    // that card, which answers it in place. A card further back than the
    // history drawn is looked for on earlier pages (a promise); when it is
    // not found there either, the line says so and offers the runtime panel.
    // Only a request with no message to look for opens the runtime panel
    // straight away (the link's own target).
    if (item.kind === "approval" && H.confirm) {
      const go = runtimeLink("去确认");
      go.dataset.cxFocus = "confirm:" + item.id;
      go.setAttribute("aria-label", "去确认：" + text);
      go.addEventListener("click", (ev) => {
        // Only the latest 去确认 in this conversation speaks (a newer one ends a lookup before it quietly).
        const gen = S.gen, turn = ++confirming;
        const res = H.confirm(item);
        // Found at once: an earlier 去确认's 没有找到 goes, as when a lookup finds it.
        if (res === true) {
          ev.preventDefault();
          if (S.said) { S.said = null; paint(); }
          return;
        }
        if (!res || typeof res.then !== "function") return;
        ev.preventDefault();
        // undefined: the lookup gave way (another card was found, a search or a quote's jump took over), so there is nothing to say.
        Promise.resolve(res).then((found) => found, () => false).then((found) => {
          if (gen !== S.gen || turn !== confirming || found === undefined) return;
          if (found !== true) say("当前显示的对话里没有找到这条确认的消息。可以在运行面板确认。", true);
          else if (S.said) { S.said = null; paint(); }
        });
      });
      acts.append(go);
      li.append(acts);
      return li;
    }
    // A Task opens at its card (its source message is only where it began).
    if (item.messageId && !(item.kind === "task" && item.taskId)) {
      const b = button("text-btn ws-link", "查看", () => locate(item), "在对话里查看：" + text);
      b.dataset.cxFocus = "msg:" + item.id;
      acts.append(b);
    } else if (item.taskId) {
      const b = button("text-btn ws-link", "打开任务", () => locate(item), "打开任务：" + text);
      b.dataset.cxFocus = "task:" + item.id;
      acts.append(b);
    }
    // Approvals are made with the existing controls, never from this line.
    if (item.kind === "approval") acts.append(runtimeLink("去确认"));
    if (acts.childNodes.length) li.append(acts);
    return li;
  }

  function say(text, runtime) {
    S.said = text ? { text, runtime: !!runtime } : null;
    S.open = true;
    paint();
  }

  // Find what an item points at: the message by its native ID, else the Task.
  // Nothing is located by guess.
  async function locate(item) {
    S.said = null;
    if (item.messageId && !(item.kind === "task" && item.taskId)) {
      const row = findRow(item.messageId);
      if (row) { paint(); hit(row); return true; }
      if (item.kind === "approval") say("当前显示的对话里没有这条确认的消息。可以在运行面板确认。", true);
      else say("这条消息不在当前显示的对话里。");
      return false;
    }
    if (item.taskId && H.focusTask) {
      const ok = await H.focusTask(item.taskId);
      if (!ok) say("「任务」页里还没有读到这项任务。");
      return ok;
    }
    say("这一项没有可以定位的消息或任务。");
    return false;
  }

  // After the history was drawn (or scrolled): what is in sight may differ.
  let scrollTimer = 0;
  function rendered() { paint(); check(); }
  function onScroll() {
    if (scrollTimer) return;
    scrollTimer = setTimeout(() => { scrollTimer = 0; rendered(); }, 200);
  }

  // ------------------------------------------------------------------ 记忆
  // Owner-level memory read on demand, kept across conversations; each
  // fold reads again when it opens. Sources by entry and revision; a
  // matter's records by matter and revision, a page at a time.
  const FOLDS = ["profile", "taste", "matters"];
  const EMPTY = { profile: "还没有保存关于你的资料。", taste: "还没有保存的偏好。", matters: "还没有保存的事项。" };
  const fresh = () => ({ state: "idle", data: null, error: null, req: 0, more: null, job: null });
  const MEM = { profile: fresh(), taste: fresh(), matters: fresh() };
  const SRC = new Map();
  // A matter's records by "matters:<id>@<revision>": { state, data, error, req, more }.
  const DET = new Map();
  let mem = null;

  function memoryView(sel, data) {
    if (!sel || !sel.id) return waiting("正在加载");
    // Group chats show none of the owner's own records.
    if (sel.type === "group") return node("p", "hint cx-group-mem", "群聊没有可查看的记忆。关于你的资料和偏好，在和猫猫的单聊里查看。");
    const key = keyOf(sel);
    if (!mem || mem.key !== key) mem = buildMemory(sel);
    const n = mem.notes;
    if (data && Array.isArray(data.memory) && data !== n.from) {
      // The drawer brought the notes with it; an older read cannot replace them.
      n.req++;
      Object.assign(n, { from: data, list: data.memory, state: "ready", error: "" });
    } else if (!n.list && n.state === "idle") {
      // The drawer had no notes with it: read them once (a failure offers 重试).
      loadNotes(mem);
    }
    paintNotes();
    for (const kind of FOLDS) paintMem(kind);
    // The drawer puts this same page back after drawing itself again (its
    // body is replaced around it): focus that was on an editor's field or one
    // of the entries' buttons goes back there once the page is in place,
    // unless the owner has put it somewhere else meanwhile.
    if (mem.focus) {
      const page = mem, want = mem.focus;
      Promise.resolve().then(() => giveBack(page, want));
    }
    return mem.root;
  }

  function buildMemory(sel) {
    const root = node("div", "cx-mem");
    // ed: what the owner is doing with an entry of 关于你 or 你的偏好 (by
    // "<kind>:<id>"); said: a fold's own line after an entry went (忘掉);
    // focus: the data-mem-focus of the control last in use here.
    const page = { key: keyOf(sel), sel: { ...sel }, root, folds: {}, notes: { list: null, from: null, state: "idle", error: "", req: 0, sig: "" }, ed: new Map(), said: { profile: null, taste: null }, focus: "" };
    for (const kind of FOLDS) {
      const box = node("details", "task-details cx-fold");
      box.dataset.kind = kind;
      const sum = node("summary");
      sum.append(node("span", "", X.MEMORY[kind]), H.icon("chevron"));
      const body = node("div", "cx-fold-body");
      box.append(sum, body);
      box.addEventListener("toggle", () => {
        if (box.open) { loadMemory(kind); return; }
        // Folded: what was said about the last change goes; an open editor stays as typed.
        if (kind === "matters") return;
        page.said[kind] = null;
        for (const d of page.ed.values()) if (d.kind === kind) d.note = null;
      });
      page.folds[kind] = { box, body, sig: "" };
      root.append(box);
    }
    track(page);
    // The conversation's notes (native thread notes): kept read only, as
    // before, and named for their reach.
    const sec = node("section", "psec cx-notes");
    const h = node("h4", "", "这个对话的便笺");
    const count = node("span", "ws-count");
    h.append(count);
    // The heading says its reach (这个对话的); no sentence saying it again (item 46).
    const list = node("div", "cx-note-list");
    sec.append(h, list);
    root.append(sec);
    Object.assign(page.notes, { count, listEl: list });
    return page;
  }

  const unreadable = () => Object.assign(new Error("返回格式无法识别"), { status: 0 });
  // Reads the list; resolves true once read, false when it failed, null when
  // a newer read took its place (m.job is the newest).
  function loadMemory(kind) {
    const job = readMemory(kind);
    MEM[kind].job = job;
    return job;
  }
  async function readMemory(kind) {
    const m = MEM[kind], req = ++m.req;
    if (!m.data) m.state = "loading";
    // A page still on its way belongs to the list read before this one.
    m.more = null;
    paintMem(kind);
    let ok = false;
    try {
      const data = await H.api("/xbot-api/memory/" + kind);
      if (req !== m.req) return null;
      const got = kind === "matters" ? X.matters(data) : X.memory(data, kind);
      if (!got) throw unreadable();
      Object.assign(m, { state: "ready", data: got, error: null, more: null });
      ok = true;
      // Every matter's records go once the list is read again: a message
      // edited since keeps the matter's revision (only its sources say they
      // changed), so records kept by revision could keep words no longer said.
      // Their folds close and read afresh when opened.
      if (kind === "matters") DET.clear();
      else if (mem) {
        for (const [k, d] of mem.ed) {
          // A change still on its way says for itself what came of it.
          if (d.kind !== kind || d.busy) continue;
          const listed = got.entries.some((x) => x.id === d.id);
          // An entry no longer listed takes what was being done with it
          // along, but only once the list was read whole: one missing from
          // a list read in part may still be there, and what was typed for
          // it stays until it shows again.
          if (!listed && got.readStatus === "ready") { mem.ed.delete(k); continue; }
          // Read again: "could not read it again" no longer holds, and a
          // forgotten entry still listed is there after all.
          if (d.note && d.note.bad) d.note = null;
          if (listed) d.gone = false;
        }
      }
    } catch (e) {
      if (req !== m.req) return null;
      Object.assign(m, { state: "error", error: X.memoryError(e) });
    }
    paintMem(kind);
    return ok;
  }
  // Reads the list again until a read that was not overtaken answers: whether
  // what shows is what the engine holds now.
  async function reread(kind) {
    const m = MEM[kind];
    let job = loadMemory(kind);
    for (;;) {
      const ok = await job;
      if (ok !== null) return ok;
      if (!m.job || m.job === job) return m.state === "ready";
      job = m.job;
    }
  }

  // The next page of 事项: one request at a time, and none kept once the
  // list has been read again since it was asked for.
  async function moreMatters() {
    const m = MEM.matters, d = m.data;
    if (!d || !d.nextCursor || (m.more && m.more.state === "loading")) return;
    const req = m.req, from = d.entries.length, more = { state: "loading", from };
    m.more = more;
    paintMem("matters");
    try {
      const data = await H.api("/xbot-api/memory/matters?" + new URLSearchParams({ cursor: d.nextCursor }));
      if (req !== m.req || m.more !== more) return;
      const page = X.matters(data);
      if (!page) throw unreadable();
      m.data = X.moreMatters(m.data, page);
      m.more = { state: "done", from };
    } catch (e) {
      if (req !== m.req || m.more !== more) return;
      m.more = { state: "error", error: X.memoryError(e), from, restart: !!e && e.status === 400 };
    }
    paintMem("matters");
  }

  // What a fold shows, as one string: a redraw only when it changed. What the
  // owner types is not in it (the editor keeps its own fields).
  function memSig(kind) {
    const m = MEM[kind];
    const own = kind === "matters" ? [...DET] : [...SRC].filter(([k]) => k.startsWith(kind + ":"));
    const acting = kind === "matters" || !mem ? null : [mem.said[kind], [...mem.ed.values()].filter((d) => d.kind === kind)
      .map((d) => [d.id, d.mode, d.busy, d.base, d.cand, d.issue, d.issueField, d.error, d.note, d.gone])];
    return JSON.stringify([m.state, m.data, m.error, m.more, own, S.threadId, acting]);
  }

  function paintMem(kind) {
    if (!mem) return;
    const f = mem.folds[kind], m = MEM[kind];
    if (!f.box.open && !f.body.childNodes.length && m.state === "idle") return;
    const sig = memSig(kind);
    if (f.sig === sig) return;
    f.sig = sig;
    const opened = new Set([...f.body.querySelectorAll("details.cx-src")].filter((d) => d.open).map((d) => d.dataset.key));
    // A source or records fold's summary that had focus gets it back after
    // the redraw; focus on 加载更多 goes where landing() says. An entry's
    // field or button gets it back by its data-mem-focus, with the selection
    // a field had (the editor's fields are the same elements throughout).
    const here = document.activeElement;
    const inside = here && f.body.contains(here);
    const keep = inside ? focusKey(here) : "";
    const range = keep ? selectionOf(here) : null;
    const back = inside && here.parentElement && here.parentElement.dataset ? here.parentElement.dataset.key || "" : "";
    const again = inside && here.dataset ? here.dataset.more || "" : "";
    const retry = () => loadMemory(kind);
    const parts = [];
    // An entry that went (忘掉) is said once, where the list begins.
    if (kind !== "matters" && mem.said[kind]) parts.push(saidLine(kind, mem.said[kind]));
    if (m.state === "error" && !m.data) {
      const e = m.error || { kind: "error", text: "暂时读不到" };
      if (e.kind === "missing") parts.push(note("当前后端还没有开放这部分。"));
      else if (e.kind === "denied") parts.push(failure("没有权限读取：" + e.text + "。", retry));
      else parts.push(failure("没能读取：" + e.text + "。这不代表没有内容。", retry));
    } else if (!m.data) parts.push(waiting("正在读取…"));
    else {
      const d = m.data;
      if (m.state === "error") parts.push(failure("刷新没有成功，显示的是上次读取的结果。", retry));
      if (d.readStatus === "unavailable") parts.push(failure("暂时读不到" + (d.entries.length ? "全部内容，下面只显示读到的部分" : "，这不代表没有内容") + "。", retry));
      else if (d.readStatus === "partial") parts.push(failure("部分内容暂时读不到，下面只显示读到的部分。", retry));
      if (d.entries.length) {
        const list = node("div", "cx-entries");
        const first = landed(m.more);
        d.entries.forEach((e, i) => {
          const card = kind === "matters" ? matterCard(e, opened) : entryCard(kind, e, opened);
          if (i === first) mark(card, kind);
          list.append(card);
        });
        parts.push(list);
      } else if (d.readStatus === "ready" && !d.nextCursor) parts.push(note(EMPTY[kind]));
      if (kind === "matters" && d.nextCursor) parts.push(moreRow(kind, m.more, moreMatters, retry));
    }
    f.body.replaceChildren(...parts);
    const to = keep ? findKey(f.body, keep) : null;
    if (to) focusOn(mem, to, range);
    else if (back) [...f.body.querySelectorAll("details.cx-src")].find((d) => d.dataset.key === back)?.firstChild?.focus?.({ preventScroll: true });
    else if (again) landing(f, again)?.focus?.({ preventScroll: true });
  }

  // Where focus goes from the 加载更多 a redraw replaced: the button again, or
  // the first item it brought. A last page that brought nothing new leaves
  // neither: for the list, the 重试 of what could not be read, else the last
  // matter's 记录, else 事项 itself; for a matter's records, its own 记录,
  // never another matter's.
  function landing(f, again) {
    const to = [...f.body.querySelectorAll("button")].find((b) => b.dataset.more === again) || [...f.body.querySelectorAll("[data-from]")].find((x) => x.dataset.from === again);
    if (to) return to;
    if (again !== "matters") return [...f.body.querySelectorAll("details.cx-src")].find((d) => d.dataset.key === again)?.firstChild;
    const last = [...f.body.querySelectorAll(".cx-entry")].pop();
    return retryIn(f) || (last && last.querySelector("details.cx-src")?.firstChild) || f.box.firstChild;
  }
  // The 重试 of what a fold could not read (all of it, or a part), if any.
  const retryIn = (f) => [...f.body.children].filter((c) => !c.classList.contains("cx-entries")).map((c) => c.querySelector("button")).find(Boolean) || null;

  // 加载更多 under a list, or what kept it from reading on. restart reads
  // from the first page (the server no longer knows where the last one ended).
  const landed = (more) => (more && more.state === "done" ? more.from : -1);
  function mark(el, from) { el.dataset.from = from; el.tabIndex = -1; }
  function moreRow(from, more, load, restart) {
    let row;
    if (more && more.state === "error") {
      row = more.restart ? failure("没能读取更多：" + more.error.text + "。", restart, "重新读取") : failure("没能读取更多：" + more.error.text + "。", load);
    } else {
      const busy = !!more && more.state === "loading";
      row = node("p", "cx-more");
      row.append(button("text-btn ws-link", busy ? "正在读取…" : "加载更多", load));
      if (busy) row.lastChild.setAttribute("aria-busy", "true");
    }
    row.lastChild.dataset.more = from;
    return row;
  }

  const NO_ACTIONS = Object.freeze({ edit: false, adopt: false, retire: false, forget: false });
  function entryCard(kind, e, opened) {
    const d = mem.ed.get(kind + ":" + e.id) || null;
    // Forgotten, though the list could not be read again since: nothing more to do with it.
    const can = d && d.gone ? NO_ACTIONS : X.memoryActions(kind, e);
    const card = node("div", "lib-card cx-entry");
    card.dataset.memFocus = fkey(kind, e.id, "card");
    const k = node("div", "k", e.title || X.MEMORY[kind]);
    if (e.status === "retired") k.append(node("span", "cx-flag", "已停用"));
    else if (e.status === "unknown") k.append(node("span", "cx-flag", "状态未知"));
    card.append(k);
    // 修改 puts the editor where the words were; once the entry changed
    // since it opened, what is saved now shows above it.
    const editing = !!d && d.mode === "edit";
    if (!editing || d.base !== e.revision) card.append(...contentOf(kind, e));
    if (editing) { syncEditor(kind, e, d); card.append(d.box); }
    // A point the engine proposes is not saved content: apart, with its own two choices.
    const proposed = can.adopt || (!!d && d.mode === "cand");
    if (proposed) card.append(candidateBar(kind, e, d));
    const meta = [];
    if (e.updatedAt) meta.push("更新于 " + stamp(e.updatedAt));
    if (meta.length) card.append(node("p", "cx-meta", meta.join(" · ")));
    // Proposed changes are not saved content: counted apart, never shown as it.
    const pending = e.pendingCount - (proposed && e.candidate ? 1 : 0);
    if (pending > 0) card.append(node("p", "cx-meta cx-pending", "另有 " + pending + " 条待确认的修改，确认前不算已保存，也不在上面的内容里。"));
    const key = kind + ":" + e.id + "@" + e.revision;
    const foot = node("div", "cx-foot");
    foot.append(fold(key, "来源", opened, () => loadSource(kind, e, key), (body) => paintSource(body, kind, e, key)));
    const acts = actionLinks(kind, e, d, can);
    if (acts) foot.append(acts);
    card.append(foot);
    if (d && ASK[d.mode]) card.append(askRow(kind, e, d));
    // 采用要点 pressed as it was: what kept it from going through, under the card's own buttons.
    else if (d && !d.mode && d.error) card.append(problem(kind, e.id, d.error));
    if (d && d.note) card.append(noteLine(d.note));
    return card;
  }

  // What an entry says. A preference whose parts are known shows its point,
  // the owner's own words as they were said, and the scene; otherwise its
  // content as the server put it together.
  function contentOf(kind, e) {
    if (kind !== "taste" || !e.structured) return [node("div", "v cx-content", e.content || "（没有内容）")];
    const parts = [];
    if (e.takeaway) parts.push(node("div", "v cx-content", e.takeaway));
    for (const q of e.quotes) parts.push(node("blockquote", "cx-quote", q));
    if (e.scene) parts.push(node("p", "cx-scene", e.scene));
    return parts.length ? parts : [node("div", "v cx-content", "（没有内容）")];
  }

  // ---- 修改, 采用要点, 停用, 忘掉 (item 76) ----
  // Every control here carries data-mem-focus "<kind>:<id>:<role>", by which
  // focus finds it again after a redraw. A change on its way holds the
  // entry's controls with aria-disabled (and the one pressed with aria-busy)
  // instead of disabling them, so focus stays where it was; a second press
  // does nothing.
  const fkey = (kind, id, role) => kind + ":" + id + ":" + role;
  const focusKey = (el) => (el && el.dataset && el.dataset.memFocus) || "";
  const findKey = (root, key) => (key ? [...root.querySelectorAll("[data-mem-focus]")].find((n) => n.dataset.memFocus === key) || null : null);
  const entryOf = (kind, id) => (MEM[kind].data && MEM[kind].data.entries.find((x) => x.id === id)) || null;
  const nameOf = (kind, e) => e.title || X.MEMORY[kind];
  function edOf(kind, id) {
    const k = kind + ":" + id;
    let d = mem.ed.get(k);
    if (!d) {
      d = { kind, id, mode: "", busy: "", base: "", cand: "", from: null, rids: {}, issue: "", issueField: "", error: null, note: null, gone: false, box: null, fields: null };
      mem.ed.set(k, d);
    }
    return d;
  }
  function memButton(cls, text, kind, id, role, onClick, label) {
    const b = button(cls, text, (ev) => {
      const d = mem && mem.ed.get(kind + ":" + id);
      if ((d && d.busy) || b.getAttribute("aria-disabled") === "true") return;
      onClick(ev);
    }, label);
    b.dataset.memFocus = fkey(kind, id, role);
    return b;
  }
  function hold(b, busyText) {
    b.setAttribute("aria-disabled", "true");
    if (busyText) { b.textContent = busyText; b.setAttribute("aria-busy", "true"); }
  }

  // Beside 来源: what this entry offers. None while an editor or a question is
  // open on it (they carry their own buttons).
  function actionLinks(kind, e, d, can) {
    if (d && d.mode) return null;
    const name = nameOf(kind, e), list = [];
    if (can.edit) list.push(memButton("text-btn ws-link", "修改", kind, e.id, "edit", () => openEdit(kind, e.id), "修改：" + name));
    if (can.retire) list.push(memButton("text-btn ws-link", "停用", kind, e.id, "retire", () => openAsk(kind, e.id, "retire"), "停用：" + name));
    if (can.forget) list.push(memButton("text-btn ws-link", "忘掉", kind, e.id, "forget", () => openAsk(kind, e.id, "forget"), "忘掉：" + name));
    if (!list.length) return null;
    const box = node("span", "cx-mem-acts");
    for (const b of list) { if (d && d.busy) hold(b); box.append(b); }
    return box;
  }

  // A proposed point: its words, then 修改 (change it before taking it) and
  // 采用要点 (take it as it is). While it is being changed the editor stands
  // in place of its words; if it changed meanwhile, the new words show too.
  function candidateBar(kind, e, d) {
    const bar = node("div", "cx-cand");
    bar.append(node("p", "cx-cand-lead", "待确认的要点"));
    const editing = !!d && d.mode === "cand";
    const moved = editing && (!e.candidate || e.candidate.revision !== d.cand);
    if (e.candidate && (!editing || moved)) bar.append(node("p", "cx-cand-text", e.candidate.takeaway));
    if (editing) { syncEditor(kind, e, d); bar.append(d.box); return bar; }
    if (d && d.mode) return bar;
    const acts = node("div", "cx-cand-acts");
    const change = memButton("text-btn ws-link", "修改", kind, e.id, "cand-edit", () => openCand(kind, e.id), "修改待确认的要点");
    const take = memButton("text-btn ws-link", "采用要点", kind, e.id, "adopt", () => adoptNow(kind, e.id));
    if (d && d.busy) { hold(change); hold(take, d.busy === "adopt" ? "正在采用…" : ""); }
    acts.append(change, take);
    bar.append(acts);
    return bar;
  }

  // 停用 and 忘掉 ask once, in the card; 取消 has focus first.
  const ASK = {
    retire: { q: "停用这条？之后不能再启用。", yes: "停用", busy: "正在停用…", cls: "secondary", body: () => ({ action: "retire" }) },
    forget: { q: "忘掉这条？之后找不回来，聊天记录还在。", yes: "忘掉", busy: "正在忘掉…", cls: "secondary ws-danger", body: () => ({ action: "hard_forget", confirmed: true }) },
  };
  function askRow(kind, e, d) {
    const a = ASK[d.mode], mode = d.mode, stop = stopped(e, d);
    const box = node("div", "cx-ask");
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", a.yes + "：" + nameOf(kind, e));
    const bar = node("div", "modal-actions");
    const no = memButton("secondary", "取消", kind, e.id, "no", () => closeMode(kind, e.id, true));
    const yes = memButton(a.cls, a.yes, kind, e.id, "yes", () => send(kind, e.id, a.body(), mode));
    if (d.busy) { hold(no); hold(yes, d.busy === mode ? a.busy : ""); }
    else if (stop) hold(yes);
    bar.append(no, yes);
    // Stopped since it was asked: nothing left to ask.
    const q = node("p", "cx-ask-text", stop ? stop + "。" : a.q);
    if (stop) q.setAttribute("role", "status");
    box.append(q, bar);
    if (d.error && !stop) box.append(problem(kind, e.id, d.error));
    box.addEventListener("keydown", escaped(kind, e.id));
    return box;
  }
  // An entry stopped (停用) since an editor or a question opened on it takes
  // no change but 忘掉 (the engine refuses the rest): what it says instead.
  // The editor stays open with what was typed, to be read or copied.
  const STOPPED = { edit: "这条已经停用，不能再保存", cand: "这条已经停用，不能再采用", retire: "这条已经停用了" };
  const stopped = (e, d) => (e && d && e.status === "retired" && STOPPED[d.mode]) || "";

  // Escape closes what is open on the entry, never the drawer around it; it
  // waits while a change is on its way. While text is being composed it is
  // the input method's own (and still not the drawer's).
  const escaped = (kind, id) => (ev) => {
    if (ev.key !== "Escape") return;
    ev.stopPropagation();
    if (ev.isComposing) return;
    ev.preventDefault();
    closeMode(kind, id, true);
  };

  // The editor, built once when it opens and kept until it closes: the
  // fields are the owner's typing, and no redraw or read replaces them.
  function buildEditor(kind, e, d) {
    const box = node("div", "cx-edit");
    const name = nameOf(kind, e);
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", (d.mode === "cand" ? "修改待确认的要点：" : "修改：") + name);
    const fields = {};
    const area = (role, label, value, max, rows, shown) => {
      const wrap = node(shown ? "label" : "div", "field cx-field");
      const t = node("textarea");
      t.value = value;
      t.maxLength = max;
      t.rows = rows;
      t.dataset.memFocus = fkey(kind, e.id, role);
      if (shown) wrap.append(node("span", "", label));
      else t.setAttribute("aria-label", label);
      wrap.append(t);
      t.addEventListener("input", (ev) => typed(kind, e.id, ev));
      fields[role] = t;
      return wrap;
    };
    if (d.mode === "cand") box.append(area("cand", "要点", d.from.takeaway, X.LIMIT.takeaway, 2, false));
    else if (kind === "taste") {
      box.append(area("takeaway", "要点", d.from.takeaway, X.LIMIT.takeaway, 2, true));
      // The owner's own words stay as they were said: shown, never a field.
      d.quotes = node("div", "cx-edit-quotes");
      box.append(d.quotes);
      box.append(area("scene", "当时的背景", d.from.scene, X.LIMIT.scene, rowsFor(d.from.scene, 3, 8), true));
    } else box.append(area("text", name, d.from.content, X.LIMIT.content, rowsFor(d.from.content, 3, 12), false));
    d.info = node("p", "cx-meta cx-edit-info");
    d.info.hidden = true;
    d.msg = node("div", "cx-edit-msg");
    d.msgSig = "";
    const bar = node("div", "modal-actions");
    d.cancel = memButton("secondary", "取消", kind, e.id, "cancel", () => closeMode(kind, e.id, true));
    d.save = memButton("primary", d.mode === "cand" ? "采用要点" : "保存", kind, e.id, "save", () => submit(kind, e.id));
    bar.append(d.cancel, d.save);
    box.append(d.info, d.msg, bar);
    box.addEventListener("keydown", escaped(kind, e.id));
    d.fields = fields;
    d.box = box;
  }
  const rowsFor = (text, min, max) => Math.min(max, Math.max(min, String(text || "").split("\n").length + 1));

  // The editor brought up to date with the entry as read now and with what
  // is going on, in place.
  function syncEditor(kind, e, d) {
    const busy = !!d.busy, stop = stopped(e, d);
    const roles = Object.keys(d.fields);
    for (const role of roles) {
      const t = d.fields[role];
      t.readOnly = busy || !!stop;
      if (d.issue && !stop && (d.issueField || roles[0]) === role) t.setAttribute("aria-invalid", "true");
      else t.removeAttribute("aria-invalid");
    }
    if (d.quotes) d.quotes.replaceChildren(...e.quotes.map((q) => node("blockquote", "cx-quote", q)));
    // Stopped: that alone is said (below, as the editor's alert).
    let info = "";
    if (stop) info = "";
    else if (d.mode === "edit" && e.revision !== d.base) info = "这条刚更新过，上面是现在保存的内容。";
    else if (d.mode === "cand") info = !e.candidate ? "这条待确认的要点已经不在了。" : e.candidate.revision !== d.cand ? "待确认的要点刚变过，上面是现在的。" : "";
    d.info.textContent = info;
    d.info.hidden = !info;
    const sig = JSON.stringify([d.issue, d.error, stop]);
    if (d.msgSig !== sig) {
      d.msgSig = sig;
      d.msg.replaceChildren(...(stop ? [failure(stop + "。")] : d.issue ? [failure(d.issue)] : d.error ? [problem(kind, e.id, d.error)] : []));
    }
    for (const b of [d.cancel, d.save]) { b.removeAttribute("aria-disabled"); b.removeAttribute("aria-busy"); }
    d.save.textContent = d.mode === "cand" ? "采用要点" : "保存";
    if (busy) { hold(d.cancel); hold(d.save, d.mode === "cand" ? "正在采用…" : "正在保存…"); }
    else if (stop || (d.mode === "cand" && !e.candidate)) hold(d.save);
  }

  // A refusal, or an answer that did not say, in words; 重新读取 where the
  // list may have moved on.
  function problem(kind, id, err) {
    const p = failure(err.text + "。", err.reread ? () => rereadFor(kind, id) : null, "重新读取");
    if (err.reread) p.lastChild.dataset.memFocus = fkey(kind, id, "reread");
    return p;
  }
  function noteLine(n) {
    const p = note(n.text, "cx-done" + (n.bad ? " ws-bad" : ""));
    p.setAttribute("role", n.bad ? "alert" : "status");
    return p;
  }
  function saidLine(kind, n) {
    const p = noteLine(n);
    p.dataset.memFocus = kind + "::said";
    p.tabIndex = -1;
    return p;
  }

  function openEdit(kind, id) {
    const page = mem, e = entryOf(kind, id);
    if (!page || !e || !X.memoryActions(kind, e).edit) return;
    const d = edOf(kind, id);
    if (d.busy || d.gone) return;
    Object.assign(d, {
      mode: "edit", base: e.revision, cand: "", rids: {}, issue: "", issueField: "", error: null, note: null,
      from: kind === "taste" ? { takeaway: e.takeaway || "", scene: e.scene } : { content: e.content },
    });
    buildEditor(kind, e, d);
    page.said[kind] = null;
    paintMem(kind);
    caretEnd(page, d.fields[kind === "taste" ? "takeaway" : "text"]);
  }
  function openCand(kind, id) {
    const page = mem, e = entryOf(kind, id);
    if (!page || !e || !X.memoryActions(kind, e).adopt) return;
    const d = edOf(kind, id);
    if (d.busy || d.gone) return;
    Object.assign(d, { mode: "cand", base: e.revision, cand: e.candidate.revision, rids: {}, issue: "", issueField: "", error: null, note: null, from: { takeaway: e.candidate.takeaway } });
    buildEditor(kind, e, d);
    page.said[kind] = null;
    paintMem(kind);
    caretEnd(page, d.fields.cand);
  }
  function openAsk(kind, id, mode) {
    const page = mem, e = entryOf(kind, id);
    if (!page || !e) return;
    const can = X.memoryActions(kind, e);
    if (!(mode === "retire" ? can.retire : can.forget)) return;
    const d = edOf(kind, id);
    if (d.busy || d.gone) return;
    Object.assign(d, { mode, rids: {}, issue: "", issueField: "", error: null, note: null, box: null, fields: null });
    page.said[kind] = null;
    paintMem(kind);
    focusOn(page, findKey(page.folds[kind].body, fkey(kind, id, "no")));
  }
  // 取消 or Escape: what was open goes, with what was typed in it; focus goes
  // back to the button that opened it.
  const OPENER = { edit: "edit", cand: "cand-edit", retire: "retire", forget: "forget" };
  function closeMode(kind, id, refocus) {
    const page = mem, d = page && page.ed.get(kind + ":" + id);
    if (!d || d.busy || !d.mode) return;
    const was = d.mode;
    Object.assign(d, { mode: "", rids: {}, issue: "", issueField: "", error: null, box: null, fields: null, quotes: null });
    paintMem(kind);
    if (!refocus) return;
    const body = page.folds[kind].body;
    focusOn(page, findKey(body, fkey(kind, id, OPENER[was])) || findKey(body, fkey(kind, id, "card")));
  }

  // Typing makes it another change: the next 保存 is a new request (its own
  // ID). What was said about the last try stays until then, except that a
  // field's own complaint goes once the field is touched.
  function typed(kind, id, ev) {
    const d = mem && mem.ed.get(kind + ":" + id);
    if (!d) return;
    d.rids = {};
    if (!d.issue || (ev && ev.isComposing)) return;
    d.issue = "";
    d.issueField = "";
    const e = entryOf(kind, id);
    if (e && d.box) { syncEditor(kind, e, d); mem.folds[kind].sig = memSig(kind); }
    else paintMem(kind);
  }

  // 保存 / 采用要点 in the editor: checked here first (nothing is sent for
  // what the engine would refuse anyway, or for no change at all).
  function submit(kind, id) {
    const page = mem, d = page && page.ed.get(kind + ":" + id), e = entryOf(kind, id);
    if (!d || !e || d.busy || !d.fields) return;
    // Stopped since it opened: nothing goes (the editor says so, the typing kept).
    if (stopped(e, d)) return;
    let made;
    if (d.mode === "cand") {
      if (!e.candidate) return;
      made = X.candidateEdit(d.fields.cand.value);
      if (made.body) made.body = { ...made.body, candidateRevision: e.candidate.revision };
    } else if (kind === "taste") made = X.tasteEdit(d.from, { takeaway: d.fields.takeaway.value, scene: d.fields.scene.value });
    else made = X.profileEdit(d.from.content, d.fields.text.value);
    if (made.issue) {
      Object.assign(d, { issue: made.issue, issueField: made.field || "", error: null });
      paintMem(kind);
      const roles = Object.keys(d.fields);
      focusOn(page, d.fields[made.field && d.fields[made.field] ? made.field : roles[0]]);
      return;
    }
    if (made.unchanged) { closeMode(kind, id, true); return; }
    send(kind, id, made.body, d.mode === "cand" ? "adopt" : "save");
  }
  function adoptNow(kind, id) {
    const e = entryOf(kind, id);
    if (!e || !X.memoryActions(kind, e).adopt) return;
    send(kind, id, { action: "confirm_takeaway", candidateRevision: e.candidate.revision, takeaway: e.candidate.takeaway }, "adopt");
  }

  // One request ID per attempt: kept while the same change is tried again
  // (the engine then answers once, whichever try reached it), a new one once
  // anything in it differs — what was typed, the revision, the action.
  function requestId() {
    let r = "";
    try {
      // randomUUID only in a secure context (this computer's own address);
      // getRandomValues everywhere else; then the clock and Math.random.
      const c = globalThis.crypto;
      if (c && typeof c.randomUUID === "function") r = String(c.randomUUID()).replace(/[^A-Za-z0-9]/g, "");
      else if (c && typeof c.getRandomValues === "function") r = [...c.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
    } catch { r = ""; }
    if (r.length < 32) {
      r = Date.now().toString(36);
      while (r.length < 40) r += Math.random().toString(36).slice(2);
    }
    return "mem-" + r.slice(0, 60);
  }
  function keyFor(d, payload) {
    const sig = JSON.stringify(payload), had = d.rids[payload.action];
    if (had && had.sig === sig) return had.rid;
    const rid = requestId();
    d.rids[payload.action] = { sig, rid };
    return rid;
  }

  // Focus is on this entry (its card, or the editor, question or line in it),
  // or nowhere in particular (a browser that does not focus a pressed
  // button, or the control pressed gone with a redraw): an answer for this
  // entry may move it to where the result is. Anywhere else — another
  // entry's editor, another fold, outside the page — it stays where the
  // owner put it.
  const focusInEntry = (page, kind, id) => {
    const a = document.activeElement;
    if (!a || a === document.body || a === document.documentElement || !a.isConnected) return true;
    const card = page.root.contains(a) && a.closest ? a.closest(".cx-entry") : null;
    return !!card && focusKey(card) === fkey(kind, id, "card");
  };
  // Asked when the change goes out, before each redraw and after it: focus
  // may move for this entry only if it was on it, or nowhere, every time. A
  // redraw can take away a control of another entry or of the fold (focus
  // then nowhere); looked at before, focus was there, and it is not taken.
  function focusWatch(page, kind, id) {
    let mine = focusInEntry(page, kind, id);
    return () => (mine = mine && focusInEntry(page, kind, id));
  }
  const DONE = { replace_content: "已保存", correct: "已保存", confirm_takeaway: "已采用这条要点", retire: "已停用", hard_forget: "已忘掉" };

  // The change itself, then the list read again: the card then shows what
  // the engine holds. Done is said only from the engine's answer for this
  // entry and action; a list that could not be read again says so.
  async function send(kind, id, body, busy) {
    const page = mem, e = entryOf(kind, id);
    if (!page || !e || !e.revision) return;
    // A stopped entry takes nothing but 忘掉: no request the engine would refuse.
    if (e.status === "retired" && body.action !== "hard_forget") return;
    const d = edOf(kind, id);
    if (d.busy) return;
    const payload = { ...body, expectedRevision: e.revision };
    payload.requestId = keyFor(d, payload);
    const name = nameOf(kind, e), mine = focusWatch(page, kind, id);
    Object.assign(d, { busy, issue: "", issueField: "", error: null, note: null });
    page.said[kind] = null;
    paintMem(kind);
    let error = null;
    try {
      const res = await H.api("/xbot-api/memory/" + kind + "/" + enc(id) + "/actions", { method: "POST", body: payload, serverError: true });
      if (!X.memoryReceipt(res, body.action, id)) throw Object.assign(new Error(""), { status: 0 });
    } catch (err) {
      error = err || new Error("");
    }
    // Another conversation's page now: nothing of this one is drawn there.
    // What the engine holds now is read again where that list is open.
    if (mem !== page) {
      if (!error && mem && mem.folds[kind].box.open) loadMemory(kind);
      return;
    }
    if (error) {
      // Kept as typed, open as it was; the same change tried again keeps its ID.
      mine();
      Object.assign(d, { busy: "", error: X.memoryActionError(error) });
      paintMem(kind);
      const pressed = !d.mode ? "adopt" : d.fields ? "save" : "yes";
      if (mine()) focusOn(page, findKey(page.folds[kind].body, fkey(kind, id, pressed)) || findKey(page.folds[kind].body, fkey(kind, id, "card")));
      return;
    }
    d.rids = {};
    mine();
    const ok = await reread(kind);
    if (mem !== page) return;
    const done = DONE[body.action], gone = body.action === "hard_forget";
    Object.assign(d, { busy: "", mode: "", box: null, fields: null, quotes: null, error: null });
    if (gone && ok) {
      page.ed.delete(kind + ":" + id);
      page.said[kind] = { text: done + "「" + name + "」。" };
    } else if (gone) {
      d.gone = true;
      d.note = { text: done + "，但没能重新读取，这里还显示着它。", bad: true };
    } else if (!ok) d.note = { text: done + "，但没能重新读取，这里显示的还是之前的内容。", bad: true };
    // Read again, though not all of it, and this one not among what was read:
    // said where the list begins, as its card is not there to say it.
    else if (!entryOf(kind, id)) { d.note = null; page.said[kind] = { text: done + "「" + name + "」。" }; }
    else d.note = { text: done + "。" };
    mine();
    paintMem(kind);
    if (!mine()) return;
    const body2 = page.folds[kind].body, card = findKey(body2, fkey(kind, id, "card"));
    const to = (gone && ok) || !card ? findKey(body2, kind + "::said")
      : body.action === "retire" ? card
        : findKey(body2, fkey(kind, id, "edit")) || card;
    focusOn(page, to || page.folds[kind].box.firstChild, null, true);
  }

  // 重新读取 after a refusal: the list again, the owner's typing untouched.
  // If the entry is no longer there, the fold says so.
  async function rereadFor(kind, id) {
    const page = mem, d = page && page.ed.get(kind + ":" + id);
    if (!d || d.busy || d.rereading) return;
    const before = d.error, mine = focusWatch(page, kind, id);
    d.rereading = true;
    d.error = null;
    const ok = await reread(kind);
    d.rereading = false;
    if (mem !== page) return;
    const f = page.folds[kind], body = f.body;
    // Not read: what was said still holds, and the fold says the read failed.
    if (!ok) d.error = before;
    mine();
    if (!entryOf(kind, id)) {
      // Gone only by a list read whole. Not among what a list read in part
      // (or not read) has: what was being done with it stays, as typed,
      // until it shows again, and the fold says what could not be read.
      const whole = ok && !!MEM[kind].data && MEM[kind].data.readStatus === "ready";
      if (whole) {
        page.ed.delete(kind + ":" + id);
        page.said[kind] = { text: "这条已经不在了。" };
      }
      paintMem(kind);
      if (mine()) focusOn(page, (whole && findKey(body, kind + "::said")) || retryIn(f) || f.box.firstChild);
      return;
    }
    paintMem(kind);
    if (!mine()) return;
    const first = d.fields ? d.fields[Object.keys(d.fields)[0]] : null;
    focusOn(page, findKey(body, fkey(kind, id, "reread")) || first || findKey(body, fkey(kind, id, "no")) || findKey(body, fkey(kind, id, "card")));
  }

  // Focus on an element of this page (a card or a line gets tabindex -1 to
  // take it), with a field's selection put back; remembered as the control
  // in use.
  const FOCUSABLE = "button, textarea, input, select, a, summary";
  function selectionOf(el) {
    return el && typeof el.selectionStart === "number" && typeof el.selectionEnd === "number" ? [el.selectionStart, el.selectionEnd, el.selectionDirection || "none"] : null;
  }
  function focusOn(page, el, range, scroll) {
    if (!el || !page) return;
    if (!el.matches(FOCUSABLE) && !el.hasAttribute("tabindex")) el.tabIndex = -1;
    const keep = range || selectionOf(el);
    el.focus(scroll ? undefined : { preventScroll: true });
    if (keep && typeof el.setSelectionRange === "function") {
      try { el.setSelectionRange(keep[0], keep[1], keep[2]); } catch { /* not a text field */ }
    }
    page.focus = focusKey(el);
  }
  function caretEnd(page, field) {
    if (!field) return;
    const end = String(field.value || "").length;
    focusOn(page, field, [end, end, "none"]);
  }
  function giveBack(page, want) {
    if (mem !== page || page.focus !== want || !page.root.isConnected) return;
    const now = document.activeElement;
    if (now && now !== document.body && now !== document.documentElement && now.isConnected) return;
    const to = findKey(page.root, want);
    if (to) focusOn(page, to);
  }
  // Which control is in use on this page: the last one focused, typed in or
  // pressed; forgotten once focus goes somewhere else on purpose.
  function track(page) {
    const root = page.root;
    const take = (ev) => { page.focus = focusKey(ev.target); };
    root.addEventListener("focusin", take);
    root.addEventListener("input", take);
    root.addEventListener("keydown", take);
    root.addEventListener("focusout", (ev) => {
      const to = ev.relatedTarget;
      if (to && root.contains(to)) return;
      if (to) { page.focus = ""; return; }
      // Nowhere in particular: let go only if the page was not just being drawn again.
      setTimeout(() => {
        const a = document.activeElement;
        if (root.isConnected && !(a && root.contains(a))) page.focus = "";
      }, 0);
    });
  }

  // A fold under an entry, read when the owner opens it.
  function fold(key, label, opened, load, paint) {
    const box = node("details", "task-details cx-src");
    box.dataset.key = key;
    const sum = node("summary");
    sum.append(node("span", "", label), H.icon("chevron"));
    const body = node("div", "cx-src-body");
    box.append(sum, body);
    // Reopened by a redraw, not by the owner: that does not read again.
    if (opened.has(key)) { box.quiet = true; box.open = true; }
    box.addEventListener("toggle", () => {
      if (box.quiet) { box.quiet = false; return; }
      if (box.open) load();
    });
    if (box.open) paint(body);
    return box;
  }

  async function loadSource(kind, e, key) {
    const was = SRC.get(key);
    if (was && was.state === "loading") return;
    const req = (was ? was.req : 0) + 1;
    SRC.set(key, { state: "loading", data: was ? was.data : null, error: null, req });
    paintMem(kind);
    try {
      const data = await H.api("/xbot-api/memory/" + kind + "/" + enc(e.id) + "/source?" + new URLSearchParams({ revision: e.revision }));
      if (SRC.get(key)?.req !== req) return;
      const got = X.sources(data);
      if (!got) throw unreadable();
      SRC.set(key, { state: "ready", data: got, error: null, req });
    } catch (err) {
      if (SRC.get(key)?.req !== req) return;
      SRC.set(key, { state: "error", data: null, error: X.memoryError(err), req });
    }
    paintMem(kind);
  }

  // Its 重试, 重新读取 and 在对话里查看 carry data-mem-focus too (the entry's
  // own key with a "src-" role): a redraw of the fold puts focus back on them,
  // and an answer for another entry never finds focus gone from here.
  function paintSource(body, kind, e, key) {
    const s = SRC.get(key);
    const retry = () => loadSource(kind, e, key);
    const reread = () => { loadMemory(kind); };
    const tagged = (el, role) => { el.dataset.memFocus = fkey(kind, e.id, "src-" + role); return el; };
    const failed = (text, again, role, label) => { const p = failure(text, again, label); tagged(p.lastChild, role); return p; };
    if (!s || s.state === "loading") { body.replaceChildren(waiting("正在读取来源…")); return; }
    if (s.state === "error") {
      const err = s.error;
      if (err.kind === "changed") body.replaceChildren(failed("这条已经更新，重新读取后再看来源。", reread, "reread", "重新读取"));
      else if (err.kind === "missing") body.replaceChildren(failed("没有找到这一版的来源：它可能已经变化。", reread, "reread", "重新读取"));
      else if (err.kind === "denied") body.replaceChildren(failure("没有权限查看来源：" + err.text + "。"));
      else body.replaceChildren(failed("没能读取来源：" + err.text + "。", retry, "retry"));
      return;
    }
    const d = s.data;
    if (d.status === "not_recorded") { body.replaceChildren(note("没有记录这条的来源。")); return; }
    if (d.status === "unavailable") { body.replaceChildren(failed("来源暂时读不到。", retry, "retry")); return; }
    if (!d.sources.length) { body.replaceChildren(note("没有记录这条的来源。")); return; }
    const list = node("ul", "cx-src-list");
    for (const src of d.sources) {
      const li = node("li");
      li.append(node("span", "cx-src-label", src.label || "来源"));
      if (src.occurredAt) li.append(node("time", "cx-src-time", stamp(src.occurredAt)));
      const here = showHere(src);
      if (here) li.append(tagged(here, "here-" + src.messageId));
      list.append(li);
    }
    body.replaceChildren(list);
  }

  // Only a message in the conversation open now can be shown in place.
  function showHere(src) {
    if (!(src.canOpen && src.messageId && src.threadId && src.threadId === S.threadId && mem && mem.key === S.key)) return null;
    return button("text-btn ws-link", "在对话里查看", () => locate({ kind: "source", messageId: src.messageId }));
  }

  // ---- 事项: a card per matter; its records folded, read for its revision.
  const recordsKey = (e) => "matters:" + e.id + "@" + e.revision;
  const NONE = new Set();
  function recordsPath(e, cursor) {
    const q = new URLSearchParams();
    if (e.revision) q.set("expectedRevision", String(e.revision));
    if (cursor) q.set("cursor", cursor);
    const qs = q.toString();
    return "/xbot-api/memory/matters/" + enc(e.id) + (qs ? "?" + qs : "");
  }

  function matterCard(e, opened) {
    const key = recordsKey(e), det = DET.get(key);
    const card = node("div", "lib-card cx-entry");
    const k = node("div", "k", e.title || X.MEMORY.matters);
    if (e.status === "retired") k.append(node("span", "cx-flag", "已停用"));
    else if (e.status === "unknown") k.append(node("span", "cx-flag", "状态未知"));
    card.append(k);
    if (e.content) card.append(node("div", "v cx-content", e.content));
    const meta = [];
    if (e.updatedAt) meta.push("更新于 " + stamp(e.updatedAt));
    // The list may not say it while the matter's records do.
    if (e.sourcesChanged || !!(det && det.state === "ready" && det.data && det.data.sourcesChanged)) meta.push("部分来源有变化");
    if (meta.length) card.append(node("p", "cx-meta", meta.join(" · ")));
    // Kept open through a redraw only while its records are still held.
    card.append(fold(key, e.entryCount ? "记录 · " + e.entryCount : "记录", det ? opened : NONE, () => loadRecords(e, key), (body) => paintRecords(body, e, key)));
    return card;
  }

  // A matter's answer for another matter or revision is not this one's.
  function checked(data, e) {
    const got = X.matter(data);
    if (!got || got.id !== e.id) throw unreadable();
    if (e.revision && got.revision && got.revision !== e.revision) throw Object.assign(new Error(""), { status: 409 });
    return got;
  }

  // A read is this fold's only while its own entry is still there: records let
  // go of (the list read again) and read anew start another one, and an
  // earlier read that answers late lands nowhere.
  let detReq = 0;
  async function loadRecords(e, key) {
    const was = DET.get(key);
    if (was && was.state === "loading") return;
    const req = ++detReq;
    const loading = { state: "loading", data: null, error: null, req, more: null };
    DET.set(key, loading);
    paintMem("matters");
    try {
      const data = await H.api(recordsPath(e));
      if (DET.get(key) !== loading) return;
      DET.set(key, { state: "ready", data: checked(data, e), error: null, req, more: null });
    } catch (err) {
      if (DET.get(key) !== loading) return;
      DET.set(key, { state: "error", data: null, error: X.memoryError(err), req, more: null });
    }
    paintMem("matters");
  }

  // The next page of a matter's records: one at a time; an answer for a fold
  // read again (closed and opened, or another revision) since is dropped. A
  // matter that changed or went in between shows only that.
  async function moreRecords(e, key) {
    const d = DET.get(key);
    if (!d || d.state !== "ready" || !d.data.nextCursor || (d.more && d.more.state === "loading")) return;
    const from = d.data.entries.length, more = { state: "loading", from };
    d.more = more;
    paintMem("matters");
    try {
      const data = await H.api(recordsPath(e, d.data.nextCursor));
      if (DET.get(key) !== d || d.more !== more) return;
      d.data = X.moreRecords(d.data, checked(data, e));
      d.more = { state: "done", from };
    } catch (err) {
      if (DET.get(key) !== d || d.more !== more) return;
      const error = X.memoryError(err);
      if (error.kind === "changed" || error.kind === "missing") Object.assign(d, { state: "error", data: null, error, more: null });
      else d.more = { state: "error", error, from, restart: !!err && err.status === 400 };
    }
    paintMem("matters");
  }

  const RECORD_FLAG = { superseded: "旧版", retired: "已停用", unknown: "状态未知" };
  function paintRecords(body, e, key) {
    const s = DET.get(key);
    const reread = () => { loadMemory("matters"); };
    if (!s || s.state === "loading") { body.replaceChildren(waiting("正在读取…")); return; }
    if (s.state === "error") {
      const err = s.error;
      if (err.kind === "changed") body.replaceChildren(failure("这条已经更新，重新读取后再看。", reread, "重新读取"));
      else if (err.kind === "missing") body.replaceChildren(failure("没有找到这条事项：它可能已经变化。", reread, "重新读取"));
      else if (err.kind === "denied") body.replaceChildren(failure("没有权限查看详情：" + err.text + "。"));
      else body.replaceChildren(failure("没能读取详情：" + err.text + "。", () => loadRecords(e, key)));
      return;
    }
    const d = s.data, parts = [];
    if (d.entries.length) {
      const list = node("ul", "cx-records");
      const first = landed(s.more);
      d.entries.forEach((r, i) => {
        const li = record(r);
        if (i === first) mark(li, key);
        list.append(li);
      });
      parts.push(list);
    } else if (!d.nextCursor) parts.push(note("还没有记录。"));
    if (d.nextCursor) parts.push(moreRow(key, s.more, () => moreRecords(e, key), () => loadRecords(e, key)));
    body.replaceChildren(...parts);
  }

  // One record: what was noted, the words it quotes while they are still
  // what was said, when, and where it was said when that is here.
  function record(r) {
    const li = node("li", "cx-record");
    const text = r.summary || (r.quote ? "" : "（没有内容）");
    if (text) li.append(node("p", "cx-record-text", text));
    if (r.quote) li.append(node("blockquote", "cx-quote", r.quote));
    const meta = node("p", "cx-record-meta");
    if (r.at) meta.append(node("time", "cx-src-time", stamp(r.at)));
    if (r.sourceStatus === "changed") meta.append(node("span", "", "原话已改动"));
    if (RECORD_FLAG[r.status]) meta.append(node("span", "", RECORD_FLAG[r.status]));
    const here = showHere(r);
    if (here) meta.append(here);
    if (meta.childNodes.length) li.append(meta);
    return li;
  }

  // ------------------------------------------------- 这个对话的便笺
  // Read only (GET /xbot-api/bots/:id/memory). A failed read says so and
  // offers 重试; it is never shown as "no notes".
  const notesPath = (page) => "/xbot-api/bots/" + enc(page.sel.id) + "/memory";
  async function loadNotes(page) {
    const n = page.notes, req = ++n.req;
    n.state = "loading";
    if (mem === page) paintNotes();
    try {
      const data = await H.api(notesPath(page));
      if (mem !== page || req !== n.req) return;
      if (!data || !Array.isArray(data.memory)) throw Object.assign(new Error("返回格式无法识别"), { status: 0 });
      Object.assign(n, { list: data.memory, state: "ready", error: "" });
    } catch (e) {
      if (mem !== page || req !== n.req) return;
      Object.assign(n, { state: "error", error: String(H.visibleError(e, "稍后再试")).replace(/[。.]+$/, "") });
    }
    paintNotes();
  }
  function paintNotes() {
    if (!mem) return;
    const n = mem.notes, list = Array.isArray(n.list) ? n.list.filter((x) => x && x.id != null) : null;
    n.count.textContent = list ? " · " + list.length : "";
    const sig = JSON.stringify([list, n.state, n.error]);
    if (n.sig === sig) return;
    n.sig = sig;
    const box = n.listEl;
    const parts = [];
    let retry = null;
    if (n.state === "error") {
      // 重试 pressed and failed again: it gets focus back.
      const p = failure("便笺没能读取：" + n.error + "。这不代表没有便笺。", () => { n.again = true; loadNotes(mem); });
      retry = p.lastChild;
      parts.push(p);
    }
    // None: 这个对话的便笺 · 0 says it (item 46).
    if (list && list.length) parts.push(...list.map(noteCard));
    else if (!list && n.state !== "error") parts.push(waiting("正在读取…"));
    box.replaceChildren(...parts);
    if (n.state === "loading") return;
    if (n.again && retry) retry.focus({ preventScroll: true });
    n.again = false;
  }
  function noteCard(item) {
    const card = node("div", "lib-card cx-note");
    card.append(node("div", "v", String(item.text || "")));
    return card;
  }

  // ------------------------------------------------------------------ public
  function init(hooks) {
    H = hooks;
    mountStrip();
    if (H.thread) H.thread.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") { clearTimeout(R.timer); R.pending = ""; return; }
      check();
    });
    window.addEventListener("focus", () => check());
  }

  window.ClowderExperience = Object.freeze({
    init, select, observe, touch, rendered, check, locate, memoryView, paint,
    // Whether the status line is in charge for the open conversation (the
    // earlier execution and Task lines step aside).
    active: () => !!S.sel && S.state !== "unavailable" && S.state !== "idle",
    activity: () => S.act,
    // The last read that succeeded, for this conversation, with when it was
    // asked for (chat-live.js ends a reply whose end it missed only on a read
    // asked for after that reply's last sign of life). null after a failure.
    activityRead: () => (S.sel && S.act && S.state === "ready" ? { key: S.key, threadId: S.threadId, askedAt: S.askedAt, activity: S.act } : null),
    load: () => loadActivity(),
  });
})();
