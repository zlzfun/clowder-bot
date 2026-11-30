// 已删除的群聊 in 设置 → 通用 (classic script, window.ClowderGroupRestore;
// docs/xbot-frontend.md item 72). Loads before app.js, which calls init()
// once and open() each time 通用 is shown. A card of its own, the last in
// 通用 (under 主题 and 配色, and 桌面通知, which chat-notify.js adds), there
// only while it has something in it: each group chat deleted from
// the list, its face and name, and 找回 at the row's end. No deleted group,
// no card. The list is the server's (GET /xbot-api/groups/deleted), read when
// 通用 is shown and never in the background; 找回 is POST
// /xbot-api/groups/:id/restore, which answers once the group is back.
//
// - One 找回 at a time. While it is on its way every button here stays where
//   it is and keeps focus but does nothing (aria-disabled); the one pressed
//   says 正在找回…. A row goes only once the server has answered with the
//   group back; app.js then reads the sidebar's lists again (restored()).
//   Focus on that row's button moves to the row that takes its place (the
//   row before, for the last one), or, when the card goes with its last row,
//   to 主题.
// - A refusal leaves the row as it was and says why under the card.
// - A list that could not be read is never taken for an empty one: the card
//   says so on one line with 重试 (rows already shown stay).
// - Signing out (reset()) drops an answer still on its way, the list and
//   what was said.
(() => {
  "use strict";
  const LIST = "/xbot-api/groups/deleted";
  const WORDS = { title: "已删除的群聊", restore: "找回", restoring: "正在找回…", retry: "重试", retrying: "正在重试…" };
  const UI = { pane: null, sec: null, list: null, errRow: null, err: null, retry: null, said: null, voice: null };
  // groups: the deleted groups as last read ({id, name, members}), newest
  // deleted first as the server sends them; rows: each one's row by id;
  // busy: the group being restored ("" when none); loading: a read on its way;
  // failed: why the last read failed ("" when it was read); turn: moves on with
  // each read and each group restored, so an older read never draws over what
  // is newer; gen: the signed-in owner's turn, so an answer from before
  // signing out is dropped.
  const S = { groups: [], rows: new Map(), busy: "", loading: false, failed: "", turn: 0, gen: 0 };
  let H = null;

  function node(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  const nameOf = (g) => String((g && g.name) || "").trim() || "群聊";

  // ------------------------------------------------------------ the rules
  // The rows a read gives: each group once, by its id, with the name shown and
  // the members its face is drawn from. Nothing else of the record is kept.
  function listOf(groups) {
    const out = [], seen = new Set();
    for (const g of Array.isArray(groups) ? groups : []) {
      if (!g || typeof g.id !== "string" || !g.id || seen.has(g.id)) continue;
      seen.add(g.id);
      out.push({ id: g.id, name: nameOf(g), members: Array.isArray(g.members) ? g.members.map(String) : [] });
    }
    return out;
  }
  // A failure in the owner's words, after what did not happen: the server's
  // own words for a refusal (找不到这个已删除的群聊, or a return it could not
  // confirm); anything else (no connection, the service in trouble) in the
  // shell's words.
  function failure(lead, e) {
    const status = Number(e && e.status) || 0, msg = String((e && e.message) || "").trim();
    let why;
    if (status >= 400 && status !== 401 && /[㐀-鿿]/.test(msg)) why = msg;
    else if (status >= 500) why = "服务出了点问题，请稍后再试";
    // The shell's words lead a refusal with 没能完成：, which the lead already says.
    else why = String((H && H.explain(e)) || "").replace(/^没能完成：/, "") || "操作失败，稍后再试";
    return lead + "：" + why.replace(/[。.]+$/, "") + "。";
  }

  // ------------------------------------------------------------- requests
  // serverError: a 5xx keeps the server's own words (app.js apiFetch's rule).
  async function ask(method, path, serverError) {
    const res = await H.fetch(path, { method, credentials: "same-origin" }, serverError);
    const text = await res.text();
    let data = {};
    if (text) { try { data = JSON.parse(text); } catch (e) { data = { error: text }; } }
    if (!res.ok) {
      const err = new Error(data && typeof data.error === "string" && data.error ? data.error : "request failed");
      err.status = res.status;
      throw err;
    }
    return data && typeof data === "object" ? data : {};
  }
  // The list, read when 通用 is shown or 重试 is pressed. Not while a 找回 is
  // on its way: the row it is about stays as it is until the answer.
  async function load() {
    if (!H || !UI.sec || S.loading || S.busy) return;
    const gen = S.gen, turn = ++S.turn;
    S.loading = true;
    // Pressed again: what was said goes, so the next failure is said again.
    if (S.failed) UI.err.textContent = "";
    paint();
    let groups = null, failed = "";
    try {
      const data = await ask("GET", LIST);
      if (!Array.isArray(data.groups)) throw new Error("");
      groups = listOf(data.groups);
    } catch (e) { failed = failure("没加载出来", e); }
    if (gen !== S.gen) return;
    S.loading = false;
    const spot = where();
    // A group restored meanwhile: what is held here is newer than this read.
    if (turn === S.turn) {
      if (groups) S.groups = groups;
      S.failed = failed;
    }
    paint();
    land(spot);
  }
  async function restore(g) {
    if (!H || S.busy || !S.groups.some((x) => x.id === g.id)) return;
    const gen = S.gen;
    S.busy = g.id;
    say("");
    paint();
    let group = null, said = "";
    try {
      const data = await ask("POST", "/xbot-api/groups/" + encodeURIComponent(g.id) + "/restore", true);
      if (data.status !== "ok" || !data.group || data.group.id !== g.id) throw new Error("");
      group = data.group;
    } catch (e) { said = failure("没找回「" + g.name + "」", e); }
    if (gen !== S.gen) return;
    S.busy = "";
    if (!group) {
      paint();
      say(said);
      return;
    }
    const spot = where();
    S.turn++;
    S.groups = S.groups.filter((x) => x.id !== g.id);
    paint();
    land(spot);
    voice("已找回「" + g.name + "」");
    H.restored(group);
  }

  // ---------------------------------------------------------------- focus
  // Where focus is in the card before a change: on a row's 找回 (which row,
  // and its group), on 重试, elsewhere in the card, or outside it (null).
  function where() {
    const active = document.activeElement;
    if (!UI.sec || !active || !UI.sec.contains(active)) return null;
    const i = S.groups.findIndex((g) => { const r = S.rows.get(g.id); return !!r && r.btn === active; });
    return { el: active, id: i >= 0 ? S.groups[i].id : "", index: i, retry: active === UI.retry };
  }
  // After it: focus on a group still listed stays on its 找回, wherever its
  // row moved (moving a row drops focus). Focus left on something that went
  // (a row, 重试, the card) goes to the row that took its place, else the row
  // before, else 主题 (设置's close button when 主题 cannot take it). Focus
  // that is still on screen, or outside the card, stays where it is.
  function land(spot) {
    if (!spot) return;
    if (spot.el.isConnected && !UI.sec.hidden && !(spot.retry && UI.errRow.hidden) && document.activeElement === spot.el) return;
    const own = spot.id ? S.rows.get(spot.id) : null;
    if (own && !UI.sec.hidden) { own.btn.focus(); return; }
    const btns = S.groups.map((g) => S.rows.get(g.id).btn);
    const next = btns.length ? btns[Math.min(Math.max(spot.index, 0), btns.length - 1)] : null;
    if (next && !UI.sec.hidden) { next.focus(); return; }
    const theme = document.getElementById("settings-theme");
    const out = theme && !theme.hidden ? theme : document.getElementById("settings-close");
    if (out) out.focus();
  }

  // ---------------------------------------------------------------- 通用
  function mount() {
    const pane = document.querySelector('[data-spane="general"]');
    if (!pane || UI.sec) return;
    const sec = node("div", "setsec gr-sec");
    sec.hidden = true;
    const list = node("div", "setrows gr-list");
    list.hidden = true;
    const errRow = node("div", "gr-err-row");
    errRow.hidden = true;
    const err = node("p", "error gr-err");
    err.setAttribute("role", "alert");
    const retry = node("button", "btn gr-retry", WORDS.retry);
    retry.type = "button";
    retry.addEventListener("click", () => load());
    errRow.append(err, retry);
    const said = node("p", "error gr-said");
    said.setAttribute("role", "alert");
    said.hidden = true;
    sec.append(node("h4", "", WORDS.title), list, errRow, said);
    // What a 找回 did, for a screen reader: the row is gone and focus has moved on.
    // Outside the card, which goes with its last row.
    const quiet = node("p", "visually-hidden gr-voice");
    quiet.setAttribute("role", "status");
    quiet.setAttribute("aria-live", "polite");
    pane.append(sec, quiet);
    Object.assign(UI, { pane, sec, list, errRow, err, retry, said, voice: quiet });
  }
  // Last in 通用: a card added after this one (桌面通知, at its own init) goes above it.
  function keepLast() {
    const kids = UI.pane ? UI.pane.children : [];
    if (UI.voice && kids[kids.length - 1] !== UI.voice) UI.pane.append(UI.sec, UI.voice);
  }
  function face(g) {
    if (H && typeof H.groupFace === "function") return H.groupFace(g);
    // No face from the shell: two empty seats, as a group whose cats are not known.
    const av = node("span", "avatar group");
    av.dataset.seats = "2";
    av.append(node("span", "seat vacant"), node("span", "seat vacant"));
    return av;
  }
  function row(g) {
    const r = node("div", "setrow gr-row");
    const tx = node("div", "tx");
    const name = node("b", "gr-name");
    tx.append(name);
    const btn = node("button", "btn gr-btn", WORDS.restore);
    btn.type = "button";
    const it = { row: r, face: null, name, btn, sig: "" };
    // The group as now listed (a read may have renamed it).
    btn.addEventListener("click", () => { const now = S.groups.find((x) => x.id === g.id); if (now) restore(now); });
    r.append(tx, btn);
    return it;
  }
  // From what is held: one row per group in the server's order (a row is
  // kept, with its button and focus, as long as its group is listed), the
  // card only with rows or a failed read, and the busy state.
  function paint() {
    if (!UI.sec) return;
    const ids = new Set(S.groups.map((g) => g.id));
    for (const [id, r] of S.rows) if (!ids.has(id)) { r.row.remove(); S.rows.delete(id); }
    S.groups.forEach((g, i) => {
      let r = S.rows.get(g.id);
      if (!r) { r = row(g); S.rows.set(g.id, r); }
      const sig = JSON.stringify([g.name, g.members]);
      if (r.sig !== sig) {
        r.sig = sig;
        r.name.textContent = g.name;
        const next = face(g);
        next.classList.add("gr-face");
        if (r.face) r.face.replaceWith(next); else r.row.prepend(next);
        r.face = next;
      }
      if (UI.list.children[i] !== r.row) UI.list.insertBefore(r.row, UI.list.children[i] || null);
      const mine = S.busy === g.id;
      r.btn.textContent = mine ? WORDS.restoring : WORDS.restore;
      r.btn.setAttribute("aria-label", mine ? "正在找回「" + g.name + "」…" : "找回「" + g.name + "」");
      if (mine) r.btn.setAttribute("aria-busy", "true"); else r.btn.removeAttribute("aria-busy");
      if (S.busy) r.btn.setAttribute("aria-disabled", "true"); else r.btn.removeAttribute("aria-disabled");
    });
    UI.list.hidden = !S.groups.length;
    // A failed read: one line and 重试, never an empty list.
    UI.errRow.hidden = !S.failed;
    if (S.failed && !S.loading) UI.err.textContent = S.failed;
    UI.retry.textContent = S.loading ? WORDS.retrying : WORDS.retry;
    if (S.loading) UI.retry.setAttribute("aria-busy", "true"); else UI.retry.removeAttribute("aria-busy");
    if (S.loading || S.busy) UI.retry.setAttribute("aria-disabled", "true"); else UI.retry.removeAttribute("aria-disabled");
    UI.sec.hidden = !S.groups.length && !S.failed;
    if (UI.sec.hidden) say("");
  }
  function say(text) {
    if (!UI.said) return;
    UI.said.textContent = text || "";
    UI.said.hidden = !text;
  }
  // The same words twice in a row (two groups of one name) are still said: a zero-width space tells them apart.
  function voice(text) {
    if (!UI.voice) return;
    UI.voice.textContent = text && UI.voice.textContent === text ? text + String.fromCharCode(0x200b) : text || "";
  }

  // -------------------------------------------------------------------- init
  // Hooks from app.js:
  //   groupFace(g)            a group's stacked face, as the sidebar draws it;
  //   fetch(path, opt, srvErr) the shell's request for this session (apiFetch's
  //                           rules; an answer that lands after signing out
  //                           answers to no one);
  //   explain(e)              a failure in the shell's words (visibleError);
  //   restored(group)         the server has this group back: read the lists again.
  function init(hooks) {
    H = hooks;
    mount();
    paint();
  }
  // 通用 is shown: read the list.
  function open() {
    keepLast();
    load();
  }
  // Signing out: an answer still on its way is dropped; the list, what was
  // said and the card go.
  function reset() {
    S.gen++;
    S.turn++;
    S.busy = "";
    S.loading = false;
    S.failed = "";
    S.groups = [];
    say("");
    voice("");
    paint();
  }

  window.ClowderGroupRestore = Object.freeze({ init, open, reset, listOf });
})();
