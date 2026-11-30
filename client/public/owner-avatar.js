// 头像 and 猫怎么称呼你 in 设置 → 通用 (classic script, window.ClowderOwnerAvatar;
// docs/xbot-frontend.md items 70 and 77). Loads before app.js, which calls
// init() once and open() each time 通用 is shown: a card of its own at the top
// of 通用, over 主题 and 配色, with the owner's face as the sidebar draws it
// (sidebar.js ownerFace) and, at the row's end, 上传头像 (更换头像 while a
// photo of theirs is in use) and 恢复默认 (only then). The photo is the
// server's (POST and DELETE /xbot-api/owner/avatar; the session's
// owner_avatar_url says which one is in use). app.js keeps the url it last
// heard (state.ownerAvatarUrl) and draws the sidebar's face from it; this
// module asks the server and repaints from what app.js holds, so the two faces
// never disagree.
//
// - A picture is checked before it is sent, with the server's own limits
//   (PNG, JPEG, GIF or WebP, 2 MB at most), so a wrong file never costs a
//   round trip. A browser that cannot tell a picture's type sends it as the
//   type its name says (the server checks the bytes against that type).
// - One request at a time. While it is on its way both buttons stay where
//   they are and keep focus, but do nothing (aria-disabled); the one pressed
//   says what is happening. The face changes only once the server has
//   answered with the photo in use; a refusal leaves it as it was and says
//   why under the card.
// - 恢复默认 goes away once the person is back; focus on it moves to 上传头像.
// - Signing out (reset()) drops an answer still on its way and what was said.
//
// 猫怎么称呼你 (item 77), the card's second row: what the cats call the owner,
// the engine's own setting (GET and PUT /xbot-api/owner/nickname; the
// session's owner_nickname says it at load). A small field (empty: 默认, the
// cats' own way), 保存, and 恢复默认 while a name of the owner's own is saved.
// app.js keeps the name it last heard (state.ownerNickname, and owner_name for
// the sidebar's name and the greeting); this module reads it again each time
// 通用 is shown and draws the field from what app.js holds.
//
// - One read at a time, never over an edit under way or a save on its way.
//   A read that failed says so under the card with 重试, and until a read
//   works the field and both buttons do nothing: the field may not show the
//   name in use, and saving from it (an empty one above all) would write over
//   the real one.
// - Checked before it is sent, with the server's rule: no line break or
//   control character, 64 characters at most once trimmed.
// - One save at a time, 保存 only with a change. Enter saves (not while an
//   IME composes); Escape puts back an unsaved edit and goes no further, so
//   设置 stays open (an unchanged field lets it close 设置). While a save is
//   on its way the field is read-only and the buttons keep focus but do
//   nothing (aria-disabled). Only the server's answer changes the name, in
//   both places; a refusal keeps the edit and says why under the card (a 5xx
//   in the server's own words, which say whether it was saved). A save with
//   no answer, or one that may have failed after the name was written (any
//   other 5xx, an answer without the name), is not called unsaved: it says
//   it could not tell, with 重试 beside it, and the read 重试 makes settles
//   it (the line goes once the name in use is the one sent, else 没保存。).
// - 恢复默认 goes away once the cats' own way is back; focus on it moves to
//   the field.
// - Signing out (reset()) drops answers on their way, the edit and what was
//   said.
(() => {
  "use strict";
  const PATH = "/xbot-api/owner/avatar";
  const NICK = "/xbot-api/owner/nickname";
  const MAX = 2 * 1024 * 1024;
  const NICK_MAX = 64;
  const TYPES = [["image/png", /\.png$/i], ["image/jpeg", /\.jpe?g$/i], ["image/gif", /\.gif$/i], ["image/webp", /\.webp$/i]];
  const HAN = /[㐀-鿿]/;
  const SAID = {
    big: "没换成：图片超过 2 MB。换一张小一点的，或者先裁一下。",
    kind: "没换成：只能用 PNG、JPEG、GIF、WebP。",
    nick: "没保存：称呼最多 64 个字，且不能换行。",
    lost: "没保存。",
  };
  const WORDS = {
    upload: "上传头像", replace: "更换头像", reset: "恢复默认", uploading: "正在上传…", resetting: "正在恢复…",
    nick: "猫怎么称呼你", none: "默认", save: "保存", saving: "正在保存…", retry: "重试", retrying: "正在重试…",
  };
  const UI = {
    sec: null, row: null, face: null, up: null, reset: null, file: null, said: null,
    nrow: null, nick: null, save: null, nreset: null, nerr: null, nsaid: null, retry: null,
  };
  // busy: the 头像 request on its way ("upload" | "reset" | ""); gen: the
  // signed-in owner's turn, so an answer from before signing out is dropped.
  const S = { busy: "", gen: 0 };
  // 猫怎么称呼你. busy: the save on its way ("save" | "reset" | ""); loading: a
  // read on its way; failed: why the last read failed ("" once one works;
  // nothing is saved meanwhile); said: why the last save did not happen;
  // unsure: the name the last save was to leave when it may have happened
  // all the same (null otherwise; the next read that works settles it);
  // shown: the saved name the field was last drawn from (an edit is the field
  // differing from it); turn: moves on with each save, so a read sent before
  // one never draws over its answer.
  const N = { busy: "", loading: false, failed: "", said: "", unsure: null, shown: "", turn: 0 };
  let H = null;

  function node(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  // ------------------------------------------------------------ the rules
  // The type a picture is sent as: the browser's own when it is one of the
  // four, else the one its name says; "" when neither.
  function typeOf(file) {
    const own = String((file && file.type) || "").toLowerCase();
    if (TYPES.some(([t]) => t === own)) return own;
    const name = String((file && file.name) || "");
    const hit = TYPES.find(([, re]) => re.test(name));
    return hit ? hit[0] : "";
  }
  // What is wrong with a picture before it is sent; null means fine.
  function problem(file) {
    if (Number(file && file.size) > MAX) return SAID.big;
    if (!typeOf(file)) return SAID.kind;
    return null;
  }
  // A photo this page may show: a path on this server, else none ("").
  function urlOf(value) {
    return typeof value === "string" && /^\/(?![/\\])/.test(value) ? value : "";
  }
  // A name the cats call the owner: trimmed text, else none ("": their own way).
  function nickOf(value) {
    return typeof value === "string" ? value.trim() : "";
  }
  // What is wrong with a name before it is sent (the server's rule); null means fine.
  function nickProblem(value) {
    const raw = String(value == null ? "" : value);
    return /[\r\n\x00-\x1f\x7f]/.test(raw) || raw.trim().length > NICK_MAX ? SAID.nick : null;
  }
  // A refusal in the owner's words. Size and type as the check before sending
  // says them; the server's own words for a picture it could not take (头像必须是
  // 2 MB 以内的有效图片, a part that never arrived); anything else (no
  // connection, the service in trouble) in the shell's words.
  function refusal(e) {
    const status = Number(e && e.status) || 0, msg = String((e && e.message) || "").trim();
    let why;
    if (status === 413) return SAID.big;
    if (status === 415) return SAID.kind;
    if (status >= 400 && status < 500 && status !== 401 && HAN.test(msg)) why = msg;
    // The shell's words lead a refusal with 没能完成：, which 没换成： already says.
    else why = String((H && H.explain(e)) || "").replace(/^没能完成：/, "") || "操作失败，稍后再试";
    return "没换成：" + why.replace(/[。.]+$/, "") + "。";
  }
  // A failure of the name's, after what did not happen (lead): the server's
  // own words for a refusal (称呼最多 64 个字，且不能换行); no connection and
  // server trouble in the shell's words.
  function failure(lead, e) {
    const status = Number(e && e.status) || 0, msg = String((e && e.message) || "").trim();
    let why;
    if (status >= 400 && status !== 401 && HAN.test(msg)) why = msg;
    else if (status >= 500) why = "服务出了点问题，请稍后再试";
    else why = String((H && H.explain(e)) || "").replace(/^没能完成：/, "") || "操作失败，稍后再试";
    return lead + "：" + why.replace(/[。.]+$/, "") + "。";
  }
  // A save that failed: what to say, and whether it is sure not to have
  // happened. A refusal (4xx) comes before anything is written: 没保存：. A
  // 5xx in the server's own words is said as it is, since they say whether
  // the name was saved (没能读到当前设置，这次没有保存: sure; 没能确认称呼是否已
  // 保存，请刷新后查看: not). Anything else may have come after the name was
  // written (no answer, any other 5xx, an answer without the name): 没能确认
  // 是否已保存：, in the shell's words for no connection, else server trouble.
  function unsaved(e) {
    const status = Number(e && e.status) || 0, msg = String((e && e.message) || "").trim();
    if (status >= 400 && status < 500) return { said: failure("没保存", e), sure: true };
    if (status >= 500 && /^没能(读到|确认)/.test(msg)) return { said: msg.replace(/[。.]+$/, "") + "。", sure: msg.startsWith("没能读到") };
    // No status but words: the request never got an answer (sessionFetch: 连不上 clowder-bot).
    const why = (status === 0 && msg && H ? String(H.explain(e) || "").replace(/^没能完成：/, "") : "") || "服务出了点问题，请稍后再试";
    return { said: "没能确认是否已保存：" + why.replace(/[。.]+$/, "") + "。", sure: false };
  }

  // ------------------------------------------------------------- requests
  // serverError: a 5xx keeps the server's own words (app.js sessionFetch).
  async function ask(path, opt, serverError) {
    const res = await H.fetch(path, Object.assign({ credentials: "same-origin" }, opt), serverError);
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
  // One request at a time; what the server answered is the photo in use.
  async function run(kind, send) {
    if (S.busy || !H) return;
    const gen = S.gen;
    S.busy = kind;
    say("");
    paint();
    let url = null, said = "";
    try { url = urlOf((await send()).avatar_url); } catch (e) { said = refusal(e); }
    if (gen !== S.gen) return;
    S.busy = "";
    if (url !== null) H.changed(url);
    paint();
    say(said);
  }
  function picked() {
    const f = UI.file.files && UI.file.files[0];
    UI.file.value = "";
    if (!f || S.busy) return;
    const bad = problem(f);
    if (bad) { say(bad); return; }
    const type = typeOf(f);
    run("upload", () => {
      const body = new FormData();
      body.append("file", String(f.type || "") === type ? f : new Blob([f], { type }), f.name || "avatar");
      return ask(PATH, { method: "POST", body });
    });
  }

  // The name in use, read when 通用 is shown or 重试 is pressed. Not while a
  // save is on its way: its answer is newer.
  async function readNick() {
    if (!H || !UI.nrow || N.loading || N.busy) return;
    const gen = S.gen, turn = N.turn;
    N.loading = true;
    paintNick();
    let nick = null, failed = "";
    try {
      const data = await ask(NICK, { method: "GET" });
      if (typeof data.nickname !== "string") throw new Error("");
      nick = nickOf(data.nickname);
    } catch (e) { failed = failure("没读到称呼", e); }
    if (gen !== S.gen) return;
    N.loading = false;
    // A save answered meanwhile: the name held here is newer than this read.
    if (turn === N.turn) {
      N.failed = failed;
      if (failed) N.said = "";
      else {
        if (nick !== nickOf(H.nickname())) H.nicknameChanged(nick, nick || "你");
        // A save that may have happened, read back here: settled, the line
        // gone once the name in use is the one it sent, else it did not.
        if (N.unsure !== null) {
          N.said = nick === N.unsure ? "" : SAID.lost;
          N.unsure = null;
        } else if (UI.nick.value.trim() === nick) N.said = "";
      }
    }
    paintNick();
  }
  // 保存 ("save": the field, trimmed; empty is the cats' own way) or 恢复默认
  // ("reset"). One at a time, never before a failed read has worked again.
  async function sendNick(kind) {
    if (!H || !UI.nrow || N.busy || N.failed) return;
    let nickname = null;
    if (kind === "save") {
      if (!changed()) return;
      const bad = nickProblem(UI.nick.value);
      if (bad) { N.said = bad; paintNick(); return; }
      nickname = UI.nick.value.trim() || null;
    }
    const gen = S.gen;
    N.turn++;
    N.busy = kind;
    N.said = "";
    N.unsure = null;
    paintNick();
    let answer = null, lost = null;
    try {
      const data = await ask(NICK, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ nickname }) }, true);
      if (typeof data.nickname !== "string") throw new Error("");
      answer = data;
    } catch (e) { lost = unsaved(e); }
    if (gen !== S.gen) return;
    N.busy = "";
    if (answer) {
      const nick = nickOf(answer.nickname);
      UI.nick.value = nick;
      N.shown = nick;
      H.nicknameChanged(nick, nickOf(answer.owner_name) || nick || "你");
    }
    N.said = lost ? lost.said : "";
    N.unsure = lost && !lost.sure ? nickname || "" : null;
    paintNick();
  }
  // The field differs from the saved name at all (Escape puts it back), or
  // once trimmed (保存 has something to send).
  const edited = () => UI.nick.value !== N.shown;
  const changed = () => UI.nick.value.trim() !== N.shown;
  function keys(ev) {
    // An IME uses Enter and Escape while it composes: neither is ours, and
    // Escape does not close 设置 either.
    if (ev.isComposing || ev.keyCode === 229) {
      if (ev.key === "Escape") ev.stopPropagation();
      return;
    }
    if (ev.key === "Enter") {
      ev.preventDefault();
      sendNick("save");
    } else if (ev.key === "Escape" && !N.busy && edited()) {
      ev.preventDefault();
      ev.stopPropagation();
      UI.nick.value = N.shown;
      N.said = "";
      N.unsure = null;
      paintNick();
    }
  }

  // ---------------------------------------------------------------- 通用
  function mount() {
    const pane = document.querySelector('[data-spane="general"]');
    if (!pane || UI.sec) return;
    const sec = node("div", "setsec oa-sec");
    const rows = node("div", "setrows");
    const row = node("div", "setrow oa-row");
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", "头像");
    const face = window.ClowderSidebar.ownerFace("", document);
    const acts = node("div", "oa-acts");
    const up = node("button", "btn oa-up", WORDS.upload);
    up.type = "button";
    const reset = node("button", "btn oa-reset", WORDS.reset);
    reset.type = "button";
    reset.hidden = true;
    const file = document.createElement("input");
    file.type = "file";
    file.accept = TYPES.map(([t]) => t).join(",");
    file.hidden = true;
    file.tabIndex = -1;
    up.addEventListener("click", () => { if (!S.busy) file.click(); });
    reset.addEventListener("click", () => run("reset", () => ask(PATH, { method: "DELETE" })));
    file.addEventListener("change", picked);
    acts.append(up, reset);
    row.append(face, acts, file);
    // 猫怎么称呼你: its name, then the field and its buttons at the row's end.
    const nrow = node("div", "setrow oa-nick-row");
    nrow.setAttribute("role", "group");
    nrow.setAttribute("aria-labelledby", "oa-nick-name");
    const label = node("label", "tx");
    label.setAttribute("for", "oa-nick");
    const name = node("b", "", WORDS.nick);
    name.id = "oa-nick-name";
    label.append(name);
    const nacts = node("div", "oa-acts oa-nick-acts");
    const nick = node("input", "oa-nick-input");
    nick.type = "text";
    nick.id = "oa-nick";
    nick.value = "";
    for (const [k, v] of [["maxlength", String(NICK_MAX)], ["placeholder", WORDS.none], ["autocomplete", "off"], ["spellcheck", "false"], ["enterkeyhint", "done"]]) nick.setAttribute(k, v);
    const save = node("button", "btn oa-nick-save", WORDS.save);
    save.type = "button";
    const nreset = node("button", "btn oa-nick-reset", WORDS.reset);
    nreset.type = "button";
    nreset.hidden = true;
    nick.addEventListener("input", () => { N.said = ""; N.unsure = null; paintNick(); });
    nick.addEventListener("keydown", keys);
    save.addEventListener("click", () => sendNick("save"));
    nreset.addEventListener("click", () => sendNick("reset"));
    nacts.append(nick, save, nreset);
    nrow.append(label, nacts);
    rows.append(row, nrow);
    const said = node("p", "error oa-said");
    said.setAttribute("role", "alert");
    said.hidden = true;
    // Under the card: why the name was not read or not saved, with 重试 for a
    // read (after a failed one, or a save that may have happened).
    const nerr = node("div", "oa-nick-err");
    nerr.hidden = true;
    const nsaid = node("p", "error oa-said oa-nick-said");
    nsaid.setAttribute("role", "alert");
    const retry = node("button", "btn oa-nick-retry", WORDS.retry);
    retry.type = "button";
    retry.hidden = true;
    retry.addEventListener("click", () => readNick());
    nerr.append(nsaid, retry);
    sec.append(rows, said, nerr);
    // First in the pane, over 主题's card.
    const first = pane.children ? Array.from(pane.children).find((n) => n.classList.contains("setsec")) : null;
    if (first) pane.insertBefore(sec, first); else pane.append(sec);
    Object.assign(UI, { sec, row, face, up, reset, file, said, nrow, nick, save, nreset, nerr, nsaid, retry });
  }
  // Both rows from what app.js holds.
  function paint() {
    if (!H) return;
    paintFace();
    paintNick();
  }
  // From the photo app.js holds: the face (drawn again only when it changes),
  // the buttons' words, 恢复默认 only with a photo, and the busy state.
  function paintFace() {
    if (!UI.row) return;
    const url = urlOf(H.url());
    if ((UI.face.getAttribute("data-photo") || "") !== url) {
      const next = window.ClowderSidebar.ownerFace(url, document);
      UI.face.replaceWith(next);
      UI.face = next;
    }
    const custom = !!url;
    UI.up.textContent = S.busy === "upload" ? WORDS.uploading : custom ? WORDS.replace : WORDS.upload;
    UI.reset.textContent = S.busy === "reset" ? WORDS.resetting : WORDS.reset;
    const leaving = !custom && !UI.reset.hidden && document.activeElement === UI.reset;
    UI.reset.hidden = !custom;
    if (leaving) UI.up.focus();
    for (const b of [UI.up, UI.reset]) {
      if (S.busy) b.setAttribute("aria-disabled", "true"); else b.removeAttribute("aria-disabled");
    }
    if (S.busy) UI.row.setAttribute("aria-busy", "true"); else UI.row.removeAttribute("aria-busy");
  }
  // From the name app.js holds: the field (followed only while it holds no
  // edit), 恢复默认 only with a name of the owner's own, what may be pressed,
  // and the line under the card.
  function paintNick() {
    if (!UI.nrow || !H) return;
    const saved = nickOf(H.nickname());
    if (saved !== N.shown) {
      if (!edited()) UI.nick.value = saved;
      N.shown = saved;
    }
    const blocked = !!N.failed, busy = !!N.busy;
    UI.nick.readOnly = busy || blocked;
    const off = (b, on) => { if (on) b.setAttribute("aria-disabled", "true"); else b.removeAttribute("aria-disabled"); };
    off(UI.nick, blocked);
    off(UI.save, busy || blocked || !changed());
    off(UI.nreset, busy || blocked);
    UI.save.textContent = N.busy === "save" ? WORDS.saving : WORDS.save;
    UI.nreset.textContent = N.busy === "reset" ? WORDS.resetting : WORDS.reset;
    const custom = !!N.shown;
    const leaving = !custom && !UI.nreset.hidden && document.activeElement === UI.nreset;
    UI.nreset.hidden = !custom;
    if (busy) UI.nrow.setAttribute("aria-busy", "true"); else UI.nrow.removeAttribute("aria-busy");
    // A failed read and 重试, else why the last save did not happen, with 重试
    // while it may have happened all the same (the field still works, so it
    // can be saved again). Pressed, what was said goes until the read
    // answers, so a second failure is said again; 重试 gone, focus on it
    // moves to the field.
    const check = blocked || N.unsure !== null;
    const text = check && N.loading ? "" : blocked ? N.failed : N.said;
    if (UI.nsaid.textContent !== text) UI.nsaid.textContent = text;
    UI.nerr.hidden = !check && !N.said;
    const retried = !check && !UI.retry.hidden && document.activeElement === UI.retry;
    UI.retry.hidden = !check;
    UI.retry.textContent = check && N.loading ? WORDS.retrying : WORDS.retry;
    if (check && N.loading) UI.retry.setAttribute("aria-busy", "true"); else UI.retry.removeAttribute("aria-busy");
    off(UI.retry, N.loading || busy);
    if (leaving || retried) UI.nick.focus();
  }
  function say(text) {
    if (!UI.said) return;
    UI.said.textContent = text || "";
    UI.said.hidden = !text;
  }

  // -------------------------------------------------------------------- init
  // Hooks from app.js:
  //   url()             the photo in use as app.js last heard it ("" for the person);
  //   changed(url)      the server answered with this one: keep it, draw it (the sidebar, then paint());
  //   nickname()        what the cats call the owner as app.js last heard it ("" for their own way);
  //   nicknameChanged(nickname, ownerName)
  //                     the server answered with this name: keep it, say it (the sidebar's name,
  //                     the greeting, then paint());
  //   fetch(path, opt, serverError)
  //                     the session's request (sessionFetch: a 401 signs out, a 5xx in the
  //                     shell's words unless serverError; an answer from before signing out
  //                     answers to no one);
  //   explain(e)        a failure in the shell's words (visibleError).
  function init(hooks) {
    H = hooks;
    mount();
    paint();
  }
  // 通用 is shown: read the name in use again.
  function open() {
    readNick();
  }
  // Signing out: answers still on their way are dropped; nothing said, no
  // edit and no failed read stays.
  function reset() {
    S.gen++;
    S.busy = "";
    N.turn++;
    N.busy = "";
    N.loading = false;
    N.failed = "";
    N.said = "";
    N.unsure = null;
    N.shown = "";
    if (UI.nick) UI.nick.value = "";
    say("");
    paint();
  }

  window.ClowderOwnerAvatar = Object.freeze({ init, open, paint, reset, problem, typeOf, urlOf, nickOf, nickProblem, MAX, NICK_MAX });
})();
