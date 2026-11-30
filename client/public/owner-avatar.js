// 头像 in 设置 → 通用 (classic script, window.ClowderOwnerAvatar;
// docs/xbot-frontend.md item 70). Loads before app.js, which calls init()
// once: a card of its own at the top of 通用, over 主题 and 配色, with the
// owner's face as the sidebar draws it (sidebar.js ownerFace) and, at the
// row's end, 上传头像 (更换头像 while a photo of theirs is in use) and
// 恢复默认 (only then). The photo is the server's (POST and DELETE
// /xbot-api/owner/avatar; the session's owner_avatar_url says which one is in
// use). app.js keeps the url it last heard (state.ownerAvatarUrl) and draws
// the sidebar's face from it; this module asks the server and repaints from
// what app.js holds, so the two faces never disagree.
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
(() => {
  "use strict";
  const PATH = "/xbot-api/owner/avatar";
  const MAX = 2 * 1024 * 1024;
  const TYPES = [["image/png", /\.png$/i], ["image/jpeg", /\.jpe?g$/i], ["image/gif", /\.gif$/i], ["image/webp", /\.webp$/i]];
  const SAID = {
    big: "没换成：图片超过 2 MB。换一张小一点的，或者先裁一下。",
    kind: "没换成：只能用 PNG、JPEG、GIF、WebP。",
  };
  const WORDS = { upload: "上传头像", replace: "更换头像", reset: "恢复默认", uploading: "正在上传…", resetting: "正在恢复…" };
  const UI = { sec: null, row: null, face: null, up: null, reset: null, file: null, said: null };
  // busy: the request on its way ("upload" | "reset" | ""); gen: the signed-in
  // owner's turn, so an answer from before signing out is dropped.
  const S = { busy: "", gen: 0 };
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
  // A refusal in the owner's words. Size and type as the check before sending
  // says them; the server's own words for a picture it could not take (头像必须是
  // 2 MB 以内的有效图片, a part that never arrived); anything else (no
  // connection, the service in trouble) in the shell's words.
  function refusal(e) {
    const status = Number(e && e.status) || 0, msg = String((e && e.message) || "").trim();
    let why;
    if (status === 413) return SAID.big;
    if (status === 415) return SAID.kind;
    if (status >= 400 && status < 500 && status !== 401 && /[㐀-鿿]/.test(msg)) why = msg;
    // The shell's words lead a refusal with 没能完成：, which 没换成： already says.
    else why = String((H && H.explain(e)) || "").replace(/^没能完成：/, "") || "操作失败，稍后再试";
    return "没换成：" + why.replace(/[。.]+$/, "") + "。";
  }

  // ------------------------------------------------------------- requests
  async function ask(method, body) {
    const res = await H.fetch(PATH, { method, credentials: "same-origin", body });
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
      return ask("POST", body);
    });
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
    reset.addEventListener("click", () => run("reset", () => ask("DELETE")));
    file.addEventListener("change", picked);
    acts.append(up, reset);
    row.append(face, acts, file);
    rows.append(row);
    const said = node("p", "error oa-said");
    said.setAttribute("role", "alert");
    said.hidden = true;
    sec.append(rows, said);
    // First in the pane, over 主题's card.
    const first = pane.children ? Array.from(pane.children).find((n) => n.classList.contains("setsec")) : null;
    if (first) pane.insertBefore(sec, first); else pane.append(sec);
    Object.assign(UI, { sec, row, face, up, reset, file, said });
  }
  // From the photo app.js holds: the face (drawn again only when it changes),
  // the buttons' words, 恢复默认 only with a photo, and the busy state.
  function paint() {
    if (!UI.row || !H) return;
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
  function say(text) {
    if (!UI.said) return;
    UI.said.textContent = text || "";
    UI.said.hidden = !text;
  }

  // -------------------------------------------------------------------- init
  // Hooks from app.js:
  //   url()             the photo in use as app.js last heard it ("" for the person);
  //   changed(url)      the server answered with this one: keep it, draw it (the sidebar, then paint());
  //   fetch(path, opt)  the shell's request (apiFetch: a 401 signs out, a 5xx in its words);
  //   explain(e)        a failure in the shell's words (visibleError).
  function init(hooks) {
    H = hooks;
    mount();
    paint();
  }
  // Signing out: an answer still on its way is dropped, nothing said stays.
  function reset() {
    S.gen++;
    S.busy = "";
    say("");
    paint();
  }

  window.ClowderOwnerAvatar = Object.freeze({ init, paint, reset, problem, typeOf, urlOf, MAX });
})();
