(function () {
  // The desktop app: MyGo sets --mygo-titlebar-height and window.mygo.platform.
  const inApp = !!getComputedStyle(document.documentElement).getPropertyValue("--mygo-titlebar-height").trim();
  const shell = document.getElementById("shell");
  if (inApp) {
    const root = document.documentElement;
    const platform = (window.mygo && window.mygo.platform) || "";
    root.classList.add("in-app");
    root.classList.add(platform === "darwin" ? "os-mac" : platform === "linux" ? "os-linux" : "os-win");
  }
  const $ = (id) => document.getElementById(id);
  const login = $("login");
  // The product way in is the account (account.js). #login-code keeps the old
  // install-code form reachable for debugging; nothing in the product links to it.
  const legacyLogin = location.hash === "#login-code";
  const sidebar = $("sidebar");
  const backdrop = $("backdrop");
  const thread = $("thread");
  const input = $("input");
  // The composer's last rendered text and its IME state; see the composer
  // helpers further down for how they keep the draft plain and linkified.
  // composerEditCaret is the caret captured before an edit mutates the draft.
  let composerTextCache = "";
  let composerComposing = false;
  let composerEditCaret = null;
  const titleEl = $("title");
  const subtitle = $("subtitle");
  const updateBtn = $("update");
  const panel = $("panel");
  const panelBody = $("panel-body");
  const modal = $("modal");
  const modalForm = $("modal-form");
  const modalFields = $("modal-fields");
  const modalError = $("modal-error");
  const composer = $("composer");
  // plaintext-only keeps paste and drop plain in Chrome, Safari and current
  // Firefox; engines without it throw here and fall back to editable
  // everything, where the paste handler and the re-render keep the draft plain.
  try { document.createElement("div").contentEditable = "plaintext-only"; }
  catch (e) { input.setAttribute("contenteditable", "true"); }
  const lightbox = $("lightbox");

  const state = {
    bots: [],
    folders: [],
    groups: [],
    others: null,
    notes: [],
    sel: null,
    sig: "",
    streaming: false,
    pendingSends: [],
    replyErrors: [],
    firstRender: true,
    // The open single chat's last successful transcript read (loadThread):
    // {selection, threadId, messages, history, greeting}.
    chatRead: null,
    threadLoad: 0,
    panelLoad: 0,
    // Each list read (refreshLists, refreshRestored) takes the next number;
    // one numbered below listFloor never draws (item 78). A read drawn moves
    // the floor past itself, so an older one never draws over it; a read for
    // a change made here (any but the poll's) and signing out move it past
    // every read sent before them.
    listLoad: 0,
    listFloor: 0,
    knownNotes: null,
    owner: "",
    ownerName: "",
    // What the cats call the owner as the session last said it (owner_nickname;
    // "" for the cats' own way): 设置 → 通用's 猫怎么称呼你 (item 77). ownerName
    // (owner_name: the name, else 你) is what the sidebar and the greeting say.
    ownerNickname: "",
    // The owner's own photo as the session last said it (owner_avatar_url; "" for
    // the drawn person): the sidebar's face and 设置 → 通用's 头像 (item 70).
    ownerAvatarUrl: "",
    listSig: "",
    // The drawer tab last chosen; each kind of chat shows its own tabs
    // (profile-rules.js tabFor maps it, and the retired names, to one of them).
    tab: "profile",
    // A cat of the open group whose own 资料 the panel shows (item 78; "" for
    // the group's details): its face beside a reply or its row in 成员 opens
    // it, the group's chat staying on the left. Only while the panel is open:
    // closing it, or another chat, puts it away (clearPanelCat).
    panelCat: "",
    // That cat's native ID ("" when the list and its profile give none): a
    // list read finds it by this after a rename, made here or in another tab,
    // and never takes a new cat given the name of a deleted one for it.
    panelCatId: "",
    panelData: null,
    panelTouched: false,
    editOpen: false,
    messages: [],
    // The cat's context window as GET bots/:name/context reports it, for the
    // note beside 它用什么思考 (fetched per bot, never kept across a switch).
    ctxSnap: null,
    peer: null,
    replyTo: null,
    // Files waiting in the composer live in workspace.js (see attachReady).
    placeholder: "写一条消息",
    version: "",
    tip: "",
  };

  // Soft blobs: near-circles with an irregular edge. No eyes, no smile.
  const BLOBS = [
    "M40 8C56 5 72 16 73 34C74 53 61 72 42 73C22 74 7 60 8 40C9 20 24 11 40 8Z",
    "M38 7C55 4 71 15 74 33C77 52 62 73 41 74C20 75 6 59 7 39C8 19 21 10 38 7Z",
    "M42 6C59 8 74 20 73 38C72 57 58 74 39 73C19 72 6 57 8 38C10 18 25 4 42 6Z",
    "M36 9C52 5 70 14 73 32C76 51 63 73 43 74C21 75 6 61 7 41C8 21 20 13 36 9Z",
    "M41 7C58 6 73 18 74 36C75 55 60 74 40 73C19 72 5 56 8 37C11 17 24 8 41 7Z",
    "M39 8C54 4 71 17 73 35C75 54 59 75 38 73C17 71 6 55 9 36C12 17 24 12 39 8Z",
  ];

  const THEME_MOON = '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>';
  const THEME_SUN = '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>';

  let themeMode = "system";
  const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");
  function applyTheme(mode) {
    themeMode = ["light", "dark", "system"].includes(mode) ? mode : "system";
    const theme = themeMode === "system" ? (systemTheme.matches ? "dark" : "light") : themeMode;
    document.documentElement.setAttribute("data-theme", theme);
    $("theme-color")?.setAttribute("content", getComputedStyle(document.documentElement).getPropertyValue("--x-win").trim() || "#f0e5d6");
    $("settings-theme").value = themeMode;
    try { localStorage.setItem("xbot-theme", themeMode); } catch (e) {}
    if (inApp) api("/xbot-api/app/theme", { method: "POST", body: { theme } }).catch(() => {});
  }

  function initTheme() {
    let mode = "system";
    try { mode = localStorage.getItem("xbot-theme") || "system"; } catch (e) {}
    applyTheme(mode);
  }
  systemTheme.addEventListener("change", () => { if (themeMode === "system") applyTheme("system"); });

  let authenticated = false;
  // Moves on each time a session ends (showLogin, forgetOwner): a request sent
  // before then belongs to that session, not to the next sign-in (item 70).
  let authGen = 0;

  function zhError(msg) {
    msg = String(msg || "").trim();
    const timeout = msg.match(/request timeout after (\d+)m/i);
    if (timeout) return "超时（" + timeout[1] + " 分钟没有回应）";
    for (const [pattern, text] of [
      [/responses: empty response/i, EMPTY_REPLY],
      [/text is empty/i, "内容是空的"], [/unanswered tool calls/i, "有一张确认卡片还没处理"],
      [/cancelled|canceled/i, "已取消"], [/interrupted/i, "被中断"],
      [/context deadline exceeded|timeout/i, "超时"], [/connection refused|no such host/i, "连不上"],
    ]) if (pattern.test(msg)) return text;
    return /[㐀-鿿]/.test(msg) ? msg : "出错了";
  }

  function taskStatus(status) {
    return ({ done: "完成", failed: "失败", cancelled: "已取消", canceled: "已取消",
      interrupted: "已中断", denied: "已拒绝", declined: "已拒绝",
      running: "进行中", queued: "已排队" })[status] || zhError(status);
  }

  function errorDetails(host, raw, shown) {
    if (!raw || raw === shown) return;
    const toggle = el("button", "text-btn", "详情");
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", "false");
    const detail = el("pre", "error-raw", raw);
    detail.hidden = true;
    toggle.addEventListener("click", () => {
      detail.hidden = !detail.hidden;
      toggle.setAttribute("aria-expanded", String(!detail.hidden));
    });
    host.append(toggle, detail);
  }

  function visibleError(e, fallback) {
    if (e instanceof TypeError) return "连不上 clowder-bot";
    // A route not adapted here: say so plainly instead of the server's engine words.
    if (e && e.code === "not_adapted") return "这项功能在这里还用不了";
    const raw = String((e && e.message) || "");
    const msg = zhError(raw);
    if (e && e.status >= 400 && e.status < 500 && e.status !== 401 && raw && raw !== "request failed") return "没能完成：" + msg;
    return raw ? msg : fallback || "操作失败，稍后再试";
  }

  // serverError keeps the server's own words for a 5xx (see scheduleApi).
  async function apiFetch(path, opt, serverError) {
    let res;
    try { res = await fetch(path, opt); } catch (e) { throw new Error("连不上 clowder-bot"); }
    if (res.status === 401 && authenticated) showLogin(true);
    if (res.status >= 500 && !serverError) {
      const err = new Error("服务出了点问题，请稍后再试。");
      err.status = res.status;
      throw err;
    }
    return res;
  }

  // apiFetch's rules for a request of the session it was sent in (item 72;
  // 头像's and, since item 77, 猫怎么称呼你's too: ownerAvatar.init below): an
  // answer that lands after the session ended (authGen moved on) answers to
  // no one, so a 401 from before never signs the next sign-in out.
  async function sessionFetch(path, opt, serverError) {
    const gen = authGen;
    let res = null;
    try { res = await fetch(path, opt); } catch (e) {}
    if (gen !== authGen) throw new Error("signed out meanwhile");
    if (!res) throw new Error("连不上 clowder-bot");
    if (res.status === 401 && authenticated) showLogin(true);
    if (res.status >= 500 && !serverError) {
      const err = new Error("服务出了点问题，请稍后再试。");
      err.status = res.status;
      throw err;
    }
    return res;
  }

  async function api(path, opt) {
    opt = opt || {};
    const res = await apiFetch(path, {
      method: opt.method || "GET",
      credentials: "same-origin",
      signal: opt.signal,
      headers: opt.body ? { "Content-Type": "application/json" } : undefined,
      body: opt.body ? JSON.stringify(opt.body) : undefined,
    }, opt.serverError);
    const text = await res.text();
    let data = {};
    if (text) {
      try { data = JSON.parse(text); } catch (e) { data = { error: text }; }
    }
    if (res.status === 401) {
      const err = new Error(data.error || "unauthorized");
      err.status = 401;
      throw err;
    }
    if (!res.ok) {
      const err = new Error(data.error || "request failed");
      err.status = res.status;
      // The server's machine-readable reason (e.g. not_adapted: a route this
      // product has not adapted), so callers never match its wording.
      if (typeof data.code === "string") err.code = data.code;
      // What the server says is true now, with its refusal (e.g. the computer's
      // view with computer_confirm_changed), so the caller can show it at once.
      if (data.details !== undefined) err.details = data.details;
      throw err;
    }
    return data;
  }

  // A GET of the session it was sent in (sessionFetch), read as api reads it:
  // its JSON, or an error with the server's words and status (item 72).
  async function sessionJson(path) {
    const res = await sessionFetch(path, { method: "GET", credentials: "same-origin" });
    const text = await res.text();
    let data = {};
    if (text) {
      try { data = JSON.parse(text); } catch (e) { data = { error: text }; }
    }
    if (!res.ok) {
      const err = new Error(data.error || (res.status === 401 ? "unauthorized" : "request failed"));
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // Task cards require a second click before stopping a running task.
  function confirmTaskStop(button, action) {
    let until = 0;
    let timer = 0;
    const original = Array.from(button.childNodes, (node) => node.cloneNode(true));
    button.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (Date.now() < until) {
        clearTimeout(timer);
        until = 0;
        button.replaceChildren(...original);
        delete button.dataset.stopUntil;
        action();
        return;
      }
      until = Date.now() + 3000;
      button.dataset.stopUntil = String(until);
      button.textContent = "再点一次停止";
      timer = setTimeout(() => { until = 0; delete button.dataset.stopUntil; button.replaceChildren(...original); }, 3000);
    });
  }

  // ---- Bot status: sidebar second line ----
  // The line only says how the conversation is; it is part of its row, so a
  // click anywhere on the row opens (or stays in) that chat like any other.
  // What needs the owner is acted on in the chat's own status line.
  const stStatus = { map: {}, groups: {} };

  function spinIcon(size) {
    const s = rawSvg('<circle cx="12" cy="12" r="8.5" opacity=".22"/><path d="M12 3.5a8.5 8.5 0 0 1 8.5 8.5"/>', size, 2.8);
    s.classList.add("st-spin");
    return s;
  }

  // The second line is owned by the status poll; rows only record a signature so an
  // unchanged line is never rewritten and no row is touched without a change.
  function stDesc(name) {
    const st = stStatus.map[name] || null;
    // awaiting, failure and unknown come from the native activity the status carries.
    const side = st ? experienceRules.side(st) : null;
    const kind = side ? side.kind : "idle";
    let sig = kind;
    const line = el("span", "preview");
    if (kind === "awaiting" || kind === "failure" || kind === "unknown") {
      return { sig: sig + side.text, node: attentionLine(kind, side.text), off: false };
    }
    if (kind === "running" || kind === "queued") {
      line.className = "preview st run";
      line.append(spinIcon(11));
      const text = el("span");
      const summary = st.todo || workText(st.tool, st.tool_summary) || (kind === "queued" ? "等待执行" : "在处理");
      text.append(summary);
      line.title = summary;
      line.append(text);
      sig += summary;
    } else if (kind === "offline") {
      line.className = "preview st off";
      const mins = Math.round(Number(st && st.stale_seconds) / 60) || 1;
      line.append(el("span", "", "离线 · 最后状态 " + mins + " 分钟前"));
      sig += mins;
    } else {
      // The draft left in this chat, else the latest line said here (chat-list.js).
      const said = !(st && st.todo) && chatList.preview("bot", name);
      if (said) return { sig: sig + said.sig, node: said.node, off: false };
      const bot = (state.bots || []).find((b) => b.name === name);
      const text = (st && st.todo) || realPreview(st && st.last_message) || (bot ? lineForBot(bot) : "") || "没有消息";
      line.className = "preview";
      line.append(el("span", "", text));
      if (st && st.todo) line.title = st.todo;
      sig += text;
    }
    return { sig: sig, node: line, off: kind === "offline" };
  }

  // The second line for what needs the owner (等你确认), a failure, or a state
  // that cannot be told (never shown as idle). It is not a control of its own:
  // the row opens the chat, whose status line goes to the item.
  function attentionLine(kind, text) {
    const line = el("span", "preview st " + (kind === "awaiting" ? "wait" : kind === "failure" ? "fail" : "unknown"));
    if (kind === "awaiting") line.append(el("i", "wd"));
    line.append(el("span", "", text));
    line.title = text;
    return line;
  }

  // A group's second line, from its entry in the status (groups have no
  // server state of their own; the activity counts say it).
  function groupDesc(g) {
    const st = stStatus.groups[g.id] || null;
    const side = st ? experienceRules.side(st) : null;
    const kind = side ? side.kind : "idle";
    if (kind === "awaiting" || kind === "failure" || kind === "unknown") return { sig: kind + side.text, node: attentionLine(kind, side.text) };
    if (kind === "running" || kind === "queued") {
      const line = el("span", "preview st run");
      const text = kind === "queued" ? "等待执行" : "在处理";
      line.append(spinIcon(11), el("span", "", text));
      return { sig: kind, node: line };
    }
    // The draft left in this group, else the latest line said here (chat-list.js).
    const said = chatList.preview("group", g.id);
    if (said) return { sig: "idle" + said.sig, node: said.node };
    const text = lineForGroup(g);
    return { sig: "idle" + text, node: el("span", "preview", text) };
  }

  // New replies the server counted for a conversation (visible cat messages
  // after the read position). The open conversation never shows a dot.
  const unreadOf = (st) => (st ? experienceRules.side(st).unread : 0);

  function otherLabel(o) {
    const s = String((o && o.state) || "");
    if (s === "running" || s === "awaiting" || s === "busy") return "在忙";
    if (s === "away" || s === "offline" || s === "later" || s === "dnd") return "稍后回复";
    return "空闲";
  }

  function othersFolder() {
    const box = el("div", "folder");
    const collapsed = folderCollapsed("别人的");
    const head = el("div", "folder-head");
    const toggle = el("button", "folder-toggle");
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
    toggle.append(icon(collapsed ? "chevron" : "chevronDown"));
    const name = el("span", "folder-name");
    const lock = rawSvg('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>', 11, 2.2);
    lock.classList.add("lk");
    name.append(lock, document.createTextNode("别人的"));
    toggle.append(name, el("span", "folder-count", String(state.others.length)));
    toggle.addEventListener("click", () => {
      closeFolderMenus();
      setFolderCollapsed("别人的", !folderCollapsed("别人的"));
      state.listSig = "";
      renderLists();
    });
    head.append(toggle);
    box.append(head);
    const body = el("div", "folder-bots");
    body.hidden = collapsed;
    for (const o of state.others) {
      const slug = (o && o.bot) || "?";
      const row = el("div", "item other");
      row.dataset.obot = slug;
      row.dataset.osig = otherLabel(o);
      row.append(avatar(slug, null));
      const wrap = el("span", "item-body");
      const line = el("span", "name-line");
      line.append(el("span", "name", (o && o.name) || niceName(slug)));
      const pv = el("span", "preview st");
      pv.append(el("span", "", row.dataset.osig));
      wrap.append(line, pv);
      row.append(wrap);
      body.append(row);
    }
    box.append(body);
    return box;
  }


  function paintStatus() {
    const roster = $("roster");
    roster.querySelectorAll(".item[data-bot]").forEach((row) => {
      const d = stDesc(row.dataset.bot);
      if (row.dataset.stsig === d.sig) return;
      row.dataset.stsig = d.sig;
      row.classList.toggle("off", d.off);
      const old = row.querySelector(".preview");
      if (old) old.replaceWith(d.node);
    });
    roster.querySelectorAll(".item[data-group]").forEach((row) => {
      const g = state.groups.find((x) => x.id === row.dataset.group);
      if (!g) return;
      const d = groupDesc(g);
      if (row.dataset.stsig === d.sig) return;
      row.dataset.stsig = d.sig;
      const old = row.querySelector(".preview");
      if (old) old.replaceWith(d.node);
    });
    const bySlug = {};
    (state.others || []).forEach((o) => { if (o && o.bot) bySlug[o.bot] = o; });
    roster.querySelectorAll(".item[data-obot]").forEach((row) => {
      const label = otherLabel(bySlug[row.dataset.obot]);
      if (row.dataset.osig === label) return;
      row.dataset.osig = label;
      const text = row.querySelector(".preview span");
      if (text) text.textContent = label;
    });
    paintRailStatus();
    sortStatusRows();
  }

  function paintRailStatus() {
    document.querySelectorAll("#roster .item[data-bot], #pin-row .pin[data-bot]").forEach((row) => {
      const name = row.dataset.bot;
      const kind = (stStatus.map[name] || {}).state || "idle";
      if (row.dataset.railState === kind) return;
      row.dataset.railState = kind;
      const av = row.querySelector(".avatar");
      if (!av) return;
      const old = row.querySelector(".rail-status");
      if (old) old.remove();
      const busy = kind === "running" || kind === "awaiting";
      setTip(av, niceName(name), "right");
      if (row.classList.contains("pin")) setTip(row, niceName(name), "right");
      if (busy && !row.classList.contains("pin")) {
        const dot = el("span", "rail-status " + kind);
        dot.setAttribute("aria-hidden", "true");
        dot.append(kind === "running" ? spinIcon(10) : icon("awaiting"));
        av.append(dot);
      }
    });
  }

  // Newest conversation first inside each folder and among groups, with the
  // time of its latest line, its unread count and the page title's total
  // (chat-list.js). A row moves only when something is said, never because
  // work starts or stops; only out-of-place rows are moved.
  function sortStatusRows() {
    chatList.paint($("roster"));
    presence.rows($("roster")); // typing dots on a row whose cat replies (chat-presence.js)
  }

  async function refreshStatus() {
    let data;
    // As the ticket below, for the rest of this read (item 72): an answer that
    // lands after signing out notes no build (刷新更新 withdrawn then stays
    // withdrawn), draws nothing and says nothing about the lists.
    const gen = authGen;
    // The sign-in session this read belongs to: an answer that lands after signing out never notifies (chat-notify.js).
    const notifyTicket = notify.ticket();
    // A failed read keeps the last lists, said to be possibly out of date (chat-list.js).
    try { data = await api("/xbot-api/bots/status"); } catch (e) { if (gen === authGen) { chatList.stale(true); presence.rows(); } throw e; }
    if (gen !== authGen) return;
    chatList.stale(false);
    noteBuild(data && data.build_id); // a newer page on the server: 刷新更新 (item 72)
    const map = {};
    for (const b of (data && data.bots) || []) if (b && b.bot) map[b.bot] = b;
    stStatus.map = map;
    // Group chats' activity (GET …/status groups: {id, thread_id, activity}).
    const groups = {};
    for (const g of (data && Array.isArray(data.groups) ? data.groups : [])) if (g && g.id) groups[g.id] = g;
    stStatus.groups = groups;
    state.others = data && Array.isArray(data.others) ? data.others : null;
    // A finished reply or a new request in a chat not in view: a desktop notification, if the owner turned them on.
    notify.observe(data, notifyTicket);
    renderLists();
    paintStatus();
    // The stop control follows what the status says runs or waits in this chat.
    syncComposer();
    await refreshWork();
  }


  function showLogin(expired = false) {
    if (expired && state.sel && state.sel.type === "bot") {
      try { sessionStorage.setItem("xbot-selected-bot", state.sel.id); } catch (e) {}
    }
    authenticated = false;
    notify.reset(); // nothing read before signing out notifies afterwards (chat-notify.js)
    authGen++;
    // As in forgetOwner: the photo goes with the session, and an answer about it
    // still on its way is not drawn over the next sign-in's (item 70).
    state.ownerAvatarUrl = "";
    // So does what the cats call the owner (item 77); the next session says it again.
    state.ownerNickname = "";
    state.ownerName = "";
    ownerAvatar.reset();
    renderMe();
    // 刷新更新 and 已删除的群聊 go with the session too (item 72).
    withdrawReload();
    groupRestore.reset();
    closeSettings(false);
    closeModal();
    closePops();
    closeDrawer();
    closeShots();
    panel.classList.remove("open");
    $("panel-scrim").hidden = true;
    $("head-chip").classList.remove("on");
    $("head-chip").setAttribute("aria-expanded", "false");
    state.sel = null;
    // The closed panel holds no cat of a group (item 78).
    state.panelCat = "";
    state.panelCatId = "";
    ++state.threadLoad;
    ++state.panelLoad;
    state.listFloor = state.listLoad + 1;
    setStatus("");
    if (!legacyLogin) {
      shell.hidden = true;
      login.hidden = true;
      window.XBotAccount.show("login", expired ? { note: "登录已过期，请重新登录" } : {});
      return;
    }
    const notice = $("login-notice");
    if (expired) notice.textContent = "登录已过期，重新输入登录码";
    notice.hidden = !notice.textContent;
    shell.hidden = true;
    login.hidden = false;
    $("token").value = "";
    $("token").focus();
  }

  function showApp() {
    authenticated = true;
    $("login-notice").textContent = "";
    $("login-notice").hidden = true;
    login.hidden = true;
    shell.hidden = false;
  }

  // A newer version, downloaded in the background: one click installs it and
  // starts XBot again. The button is the whole interface on purpose — while it
  // downloads nothing shows, and a failure only appears when someone asks.
  const updateState = { state: "", latest: "" };
  // A newer page (item 72): the server says which build it serves (build_id
  // on /xbot-api/session and each status read). The first one heard is the
  // build this page was loaded from; a different one later means the server
  // has a newer page, and the same button offers 刷新更新. Nothing reloads by
  // itself. The desktop installer's offer (ready, manual) comes first.
  let initialBuildId = "";
  let webUpdateReady = false;
  function noteBuild(id) {
    if (typeof id !== "string" || !id) return;
    if (!initialBuildId) { initialBuildId = id; return; }
    if (id === initialBuildId || webUpdateReady) return;
    webUpdateReady = true;
    paintUpdate(updateState);
  }
  // Signing out: the offer goes with the session. The page itself has not
  // changed, so the build it was loaded from is kept: the next sign-in's
  // first read offers 刷新更新 again if the server has moved on meanwhile.
  function withdrawReload() {
    webUpdateReady = false;
    paintUpdate(updateState);
  }
  // The open chat's unsent words, kept for the reload 刷新更新 starts
  // (sessionStorage, this tab only): that chat opens again on boot and gets
  // them back once, if its composer is empty then. A cat is kept by its
  // native id too (nativeId), not only by its name: a cat renamed meanwhile
  // still gets them, and another cat given the name of a deleted one never does.
  const RELOAD_DRAFT = "clowder-reload-draft";
  function reloadDraft() {
    try {
      const d = JSON.parse(sessionStorage.getItem(RELOAD_DRAFT) || "null");
      if (d && (d.type === "bot" || d.type === "group") && typeof d.id === "string" && d.id && typeof d.text === "string" && d.text) {
        return { type: d.type, id: d.id, nativeId: d.type === "bot" && typeof d.nativeId === "string" ? d.nativeId : "", text: d.text };
      }
    } catch (e) {}
    return null;
  }
  function dropReloadDraft() {
    try { sessionStorage.removeItem(RELOAD_DRAFT); } catch (e) {}
  }
  // boot: the chat the reload left, while the lists still have it (a cat by
  // its native id when the key has one, under the name it has now); a key for
  // a chat that is gone (or one that cannot be read) does not stay behind.
  function reloadChat() {
    let saved = false;
    try { saved = sessionStorage.getItem(RELOAD_DRAFT) != null; } catch (e) {}
    if (!saved) return null;
    const d = reloadDraft();
    if (d && d.type === "group" && state.groups.some((g) => g.id === d.id)) return { type: "group", id: d.id };
    const bot = d && d.type === "bot"
      ? state.bots.find((b) => (d.nativeId ? String(b.native_id || b.id || "") === d.nativeId : b.name === d.id))
      : null;
    if (bot) return { type: "bot", id: bot.name };
    dropReloadDraft();
    return null;
  }
  // selectBot / selectGroup: the chat just opened is the one the reload left.
  // A cat with the key's name that is not the cat the words were written to
  // (another native id) takes the key away with it; any other chat leaves it waiting.
  function takeReloadDraft(sel) {
    const d = reloadDraft();
    if (!d || !sel || d.type !== sel.type) return;
    if (d.type === "bot" && d.nativeId) {
      if (botCatId(sel.id) !== d.nativeId) {
        if (d.id === sel.id) dropReloadDraft();
        return;
      }
    } else if (d.id !== sel.id) return;
    dropReloadDraft();
    if (!composerText(input)) { composerSet(d.text); syncComposer(); }
  }
  function reloadForUpdate() {
    const sel = state.peer ? null : state.sel;
    const draft = sel ? composerText(input) : "";
    if (draft.trim()) {
      const nativeId = sel.type === "bot" ? botCatId(sel.id) : "";
      try { sessionStorage.setItem(RELOAD_DRAFT, JSON.stringify({ type: sel.type, id: sel.id, ...(nativeId ? { nativeId } : {}), text: draft })); } catch (e) {}
    }
    location.reload();
  }

  function paintUpdate(st) {
    updateState.state = (st && st.state) || "";
    updateState.latest = (st && st.latest) || "";
    const busy = updateBtn.classList.contains("busy");
    if (busy) return;
    // "ready" is the only state worth interrupting for. A platform that
    // installs with its own installer offers the file instead.
    const offer = updateState.state === "ready" || updateState.state === "manual";
    updateBtn.hidden = !offer && !webUpdateReady;
    const label = updateBtn.querySelector(".update-label");
    if (!offer) {
      if (!webUpdateReady) return;
      label.textContent = "刷新更新";
      updateBtn.dataset.tip = "页面有新版本，点一下刷新";
      updateBtn.setAttribute("aria-label", "页面有新版本，点一下刷新");
      return;
    }
    const ready = updateState.state === "ready";
    label.textContent = ready ? "更新到 " + updateState.latest.replace(/^v/, "") : "下载新版";
    const tip = ready
      ? "新版本已下载，点一下重启并更新"
      : "这台电脑用安装包更新，点一下下载";
    updateBtn.dataset.tip = tip;
    updateBtn.setAttribute("aria-label", tip);
  }

  async function refreshUpdate() {
    const st = await api("/xbot-api/update").catch(() => null);
    paintUpdate(st);
  }

  updateBtn.addEventListener("click", async () => {
    // 刷新更新: only on this click, with the open chat's unsent words kept.
    if (updateState.state !== "ready" && updateState.state !== "manual") {
      if (webUpdateReady) reloadForUpdate();
      return;
    }
    if (!updateState.latest) return;
    if (updateState.state === "manual") {
      // Windows: hand the installer to the browser, which downloads it.
      const st = await api("/xbot-api/update").catch(() => null);
      if (st && st.download) window.open(st.download, "_blank", "noopener");
      return;
    }
    const label = updateBtn.querySelector(".update-label");
    updateBtn.classList.add("busy");
    updateBtn.disabled = true;
    label.textContent = "正在更新";
    try {
      await api("/xbot-api/update/install", { method: "POST" });
      // The process restarts and the page reconnects to the new version.
      label.textContent = "正在重启";
      waitForRestart(updateState.latest);
    } catch (e) {
      updateBtn.classList.remove("busy");
      updateBtn.disabled = false;
      label.textContent = "更新失败";
      updateBtn.dataset.tip = (e && e.message) || "更新失败，稍后再试";
      setTimeout(() => { updateBtn.classList.remove("busy"); refreshUpdate().catch(() => {}); }, 4000);
    }
  });

  // The account menu and restart check use the API's version display format.
  function shortVersion(v) {
    return String(v || "").trim().replace(/^v/, "").split("+")[0];
  }

  // waitForRestart reloads once the server reports the version we installed.
  // The old process keeps answering while it drains in-flight turns, so a 200
  // alone would reload the old page and give up waiting.
  function waitForRestart(want) {
    want = shortVersion(want);
    const started = Date.now();
    const tick = async () => {
      try {
        const res = await fetch("/xbot-api/session", { credentials: "same-origin" });
        if (res.ok) {
          const data = await res.json().catch(() => null);
          const now = (data && data.version) || "";
          if (now && (!want || now === want)) { location.reload(); return; }
        }
      } catch (e) {}
      // serve drains in-flight turns for up to two minutes before it
      // re-execs, and answers as the old version throughout. Wait past that
      // rather than reload a page that is still the old one: the new process
      // swaps in underneath it.
      if (Date.now() - started > 150000) { location.reload(); return; }
      setTimeout(tick, 700);
    };
    setTimeout(tick, 1200);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function setTip(node, text, placement) {
    if (!node) return;
    const value = text ? String(text) : "";
    if (value) node.dataset.tip = value;
    else delete node.dataset.tip;
    if (placement) node.dataset.tipPlacement = placement;
    else delete node.dataset.tipPlacement;
    node.removeAttribute("title");
  }

  function clip(s, n) {
    s = String(s || "").replace(/\s+/g, " ").trim();
    const chars = Array.from(s);
    if (chars.length <= n) return s;
    return chars.slice(0, n).join("") + "…";
  }

  function when(t) {
    if (!t) return "";
    const d = new Date(t);
    if (Number.isNaN(d.getTime())) return "";
    const hm = clockTime(t);
    const now = new Date();
    const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const days = Math.round((start(now) - start(d)) / 86400000);
    if (days === 0) return hm;
    if (days === 1) return "昨天 " + hm;
    return (d.getMonth() + 1) + "月" + d.getDate() + "日";
  }

  function clockTime(t) {
    const d = new Date(t);
    return !t || Number.isNaN(d.getTime()) ? "" : String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  }

  // One sender writing again within five minutes (including the boundary)
  // continues the group above it. Pure, so the same rule decides the name/time
  // header and the spacing for history, new pages and live appends.
  const GROUP_GAP_MS = 5 * 60 * 1000;

  function groupStart(prev, cur, prevKey, key) {
    if (!prev || prevKey !== key) return true;
    const a = Date.parse(prev.time || prev.ts || prev.at || "");
    const b = Date.parse(cur.time || cur.ts || cur.at || "");
    return !Number.isFinite(a) || !Number.isFinite(b) || b < a || b - a > GROUP_GAP_MS;
  }

  function niceName(slug) {
    // Names keep their exact case; only surrounding whitespace is trimmed.
    return String(slug || "").trim();
  }

  function hashName(name) {
    let h = 2166136261;
    const s = String(name || "?");
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return h >>> 0;
  }

  const ICONS = {
    plug: '<path d="M12 22v-5M9 8V2M15 8V2M18 8v5a6 6 0 0 1-12 0V8Z"/>',
    globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20M2 12h20"/>',
    monitor: '<rect width="20" height="14" x="2" y="3" rx="2"/><path d="M8 21h8M12 17v4"/>',
    phone: '<rect width="14" height="20" x="5" y="2" rx="2"/><path d="M12 18h.01"/>',
    settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
    gauge: '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
    spinner: '<circle cx="12" cy="12" r="8.5" opacity=".22"/><path d="M12 3.5a8.5 8.5 0 0 1 8.5 8.5"/>',
    "users-plus": '<circle cx="9" cy="7" r="3"/><path d="M3 21v-2a6 6 0 0 1 12 0v2M16 4a3 3 0 0 1 0 6M19 13v6M16 16h6"/>',
    person: '<circle cx="12" cy="8" r="4"/><path d="M4 22v-2a8 8 0 0 1 16 0v2"/>',
    awaiting: '<path d="M12 5v9"/><circle cx="12" cy="19" r="1" fill="currentColor" stroke="none"/>',
    logout: '<path d="M9 4H4v16h5"/><path d="M9 12h12m-5-5 5 5-5 5"/>',
    moon: THEME_MOON,
    sun: THEME_SUN,
    sidebar: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
    terminal: '<polyline points="4 17 10 11 4 5"/><path d="M12 19h8"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    clipboard: '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>',
    "folder-open": '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/><path d="m6 14 1.5-3h13l-1.5 3"/>',
    chevron: '<path d="m9 18 6-6-6-6"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    chevronLeft: '<path d="m15 18-6-6 6-6"/>',
    chevronDown: '<path d="m6 9 6 6 6-6"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    ellipsis: '<circle class="solid" cx="5" cy="12" r="1.5"/><circle class="solid" cx="12" cy="12" r="1.5"/><circle class="solid" cx="19" cy="12" r="1.5"/>',
    wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    // 应用 (the sidebar's, items 43 and 54): three tiles and a plus.
    "grid-plus": '<rect x="3.5" y="3.5" width="7" height="7" rx="1"/><rect x="13.5" y="3.5" width="7" height="7" rx="1"/><rect x="3.5" y="13.5" width="7" height="7" rx="1"/><path d="M17 13.5v7M13.5 17h7"/>',
    pin: '<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>',
    pencil: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/>',
    "trash-2": '<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6"/>',
    package: '<path d="m7.5 4.27 9 5.15M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16ZM3.3 7 12 12l8.7-5M12 22V12"/>',
    "file-pen": '<path d="M12 22H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8l6 6v4M14 2v6h6M21.378 14.626a1 1 0 0 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z"/>',
    send: '<path d="m22 2-7 20-4-9-9-4ZM22 2 11 13"/>',
    trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/>',
    maximize: '<path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3 13.5 10.5"/><path d="M3 21l7.5-7.5"/>',
    download: '<path d="M12 4v12"/><path d="m7 11 5 5 5-5"/><path d="M5 15v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4"/>',
    folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    "circle-check": '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
    "circle-x": '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6M9 9l6 6"/>',
    ban: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
    square: '<rect x="3" y="3" width="18" height="18" rx="2"/>',
    hourglass: '<path d="M5 22h14M5 2h14M17 22v-4.2a2 2 0 0 0-.6-1.4L12 12l-4.4 4.4a2 2 0 0 0-.6 1.4V22M7 2v4.2a2 2 0 0 0 .6 1.4L12 12l4.4-4.4a2 2 0 0 0 .6-1.4V2"/>',
    "circle-slash": '<circle cx="12" cy="12" r="10"/><path d="m4.929 4.929 14.142 14.142"/>',
    reply: '<polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/>',
    bubble: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    "alarm-clock": '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2"/><path d="M5 3 2 6"/><path d="m22 6-3-3"/>',
    device: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><circle class="solid" cx="12" cy="8" r="1"/>',
    swap: '<path d="m16 3 4 4-4 4"/><path d="M20 7H4"/><path d="m8 21-4-4 4-4"/><path d="M4 17h16"/>',
    arrowRight: '<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>',
    imageUp: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 9 5-5 5 5"/><path d="M12 4v12"/>',
    "refresh-cw": '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
    "book-open": '<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h3a6 6 0 0 1 6 4 6 6 0 0 1 6-4h3a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-4a5 5 0 0 0-5 3 5 5 0 0 0-5-3z"/>',
    "message-circle-question": '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
    "list-checks": '<path d="m3 17 2 2 4-4M3 7l2 2 4-4M13 6h8M13 12h8M13 18h8"/>',
    "file-text": '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v6h6M8 13h8M8 17h6"/>',
    chart: '<path d="M3 3v18h18M8 16v-4M13 16V8M18 16V5"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>',
    undo: '<path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/>',
  };

  function icon(name, extra) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.classList.add("icon");
    if (extra) svg.classList.add(extra);
    svg.innerHTML = ICONS[name] || ICONS.wrench;
    return svg;
  }

  function rawSvg(body, size, stroke) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", String(stroke));
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.innerHTML = body;
    return svg;
  }

  const CHECK_PATH = '<path d="M5 12.5l4.5 4.5L19 7.5"/>';
  const X_PATH = '<path d="M6 6l12 12"/><path d="M18 6L6 18"/>';
  const CLOCK_PATH = '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>';
  const PENCIL_PATH = '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>';
  const SEND_PATH = '<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>';

  function markInitial(name, paint, size) {
    if (size === "xs") return "";
    const given = paint && typeof paint.initial === "string" ? paint.initial.trim() : "";
    const raw = String(name || "").trim();
    if (!raw) return "";
    const chars = Array.from(raw);
    if (/\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}/u.test(chars[0])) return chars[0];
    if (/^[A-Za-z]{2}/.test(raw)) return chars[0].toUpperCase() + chars[1].toLowerCase();
    return Array.from(given || raw)[0].toLocaleUpperCase();
  }

  function faceFor(name, paint, size) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 80 80");
    svg.style.setProperty("--avatar-light", "#d3d3d3");
    svg.style.setProperty("--avatar-dark", "#3d3d3d");
    svg.style.setProperty("--avatar-letter-light", "#333333");
    svg.style.setProperty("--avatar-letter-dark", "#e4e4e4");
    svg.setAttribute("aria-hidden", "true");
    const blob = document.createElementNS("http://www.w3.org/2000/svg", "path");
    blob.setAttribute("d", BLOBS[hashName(name) % BLOBS.length]);
    blob.setAttribute("fill", "var(--avatar-fill)");
    svg.append(blob);
    const letter = markInitial(name, paint, size);
    if (letter) {
      const text = document.createElementNS("http://www.w3.org/2000/svg", "text");
      text.setAttribute("x", "40");
      text.setAttribute("y", "43");
      text.setAttribute("text-anchor", "middle");
      text.setAttribute("dominant-baseline", "central");
      text.setAttribute("fill", "var(--avatar-ink)");
      text.setAttribute("font-size", Array.from(letter).length > 1 ? "26" : "30");
      text.setAttribute("font-weight", "560");
      text.textContent = letter;
      svg.append(text);
    }
    return svg;
  }

  // A bot's fallback mark is a geometric tile derived from its name: four of
  // seven shapes, each in one of four turns. Only numbers go into the markup.
  function fnv(s) {
    let h = 0x811c9dc5;
    for (const ch of new TextEncoder().encode(String(s))) { h ^= ch; h = Math.imul(h, 0x01000193) >>> 0; }
    return h >>> 0;
  }

  function glyph(name) {
    let h = fnv(name);
    const take = (n) => { const v = h % n; h = Math.floor(h / n) || fnv(name + h); return v; };
    const S = 40;
    const shapes = [
      (x, y) => `<path d="M${x} ${y}h${S}v${S}h-${S}z"/>`,
      (x, y) => `<path d="M${x} ${y}h${S}A${S} ${S} 0 0 1 ${x} ${y + S}z"/>`,
      (x, y) => `<path d="M${x} ${y + S}h${S}A${S / 2} ${S / 2} 0 0 0 ${x} ${y + S}z"/>`,
      (x, y) => `<circle cx="${x + S / 2}" cy="${y + S / 2}" r="${S / 2 - 3}"/>`,
      (x, y) => `<path d="M${x} ${y}h${S}L${x} ${y + S}z"/>`,
      (x, y) => `<circle cx="${x + S / 2}" cy="${y + S / 2}" r="${S / 5}"/>`,
      (x, y) => `<path d="M${x} ${y + S / 2}h${S}v${S / 2}h-${S}z"/>`,
      () => "",
    ];
    let g = "";
    for (let i = 0; i < 4; i++) {
      const x = 20 + (i % 2) * S, y = 20 + Math.floor(i / 2) * S;
      const k = take(8), r = take(4) * 90;
      g += `<g transform="rotate(${r} ${x + S / 2} ${y + S / 2})">${shapes[k](x, y)}</g>`;
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 120 120" data-kind="glyph"><rect width="120" height="120" style="fill:var(--av-bg,#dcdce0)"/><g style="fill:var(--av-ink,#1a1a1a)">${g}</g></svg>`;
  }

  // The glyph markup is numbers only, so parsing it is safe. Parsing keeps
  // the <svg> in the SVG namespace; two on one page are told apart by index.
  let glyphCount = 0;
  function glyphSVG(name) {
    const doc = new DOMParser().parseFromString(glyph(name), "image/svg+xml");
    if (!doc.documentElement || doc.documentElement.nodeName !== "svg") return null;
    const svg = document.importNode(doc.documentElement, true);
    svg.setAttribute("id", "xbot-glyph-" + ++glyphCount);
    svg.setAttribute("aria-hidden", "true");
    return svg;
  }

  const catAvatars = window.ClowderAvatars;
  const avatarSignature = (paint) => JSON.stringify([paint.url || "", paint.seed || "", paint.templateId || ""]);

  // A last-resort fallback if the cat artwork helper cannot load.
  function drawGlyph(av, name) {
    const svg = glyphSVG(name);
    if (!svg) return;
    av.replaceChildren(svg);
    av.classList.add("glyph");
  }

  // The portrait inside a face: the uploaded photo, or the cat artwork (also
  // when the photo fails to load). Bot avatars and group seats share it.
  function drawFace(target, name, paint) {
    const seed = String(paint.seed || name || "");
    const drawCat = (into) => {
      if (!catAvatars) { drawGlyph(into, name || seed); return; }
      into.classList.remove("glyph", "blob");
      into.replaceChildren(catAvatars.createPortrait(seed, paint.templateId, name));
    };
    if (paint.url) {
      const img = document.createElement("img");
      img.alt = "";
      img.src = paint.url;
      img.decoding = "async";
      img.draggable = false;
      img.addEventListener("error", () => drawCat(img.parentElement || target), { once: true });
      target.append(img);
    } else {
      drawCat(target);
    }
  }

  // A group's face is its own members' portraits, huddled into one small
  // cluster like cats round a café table. Seats are the first four distinct
  // members in the group's order (the adapter gives names, or IDs for cats it
  // cannot find); each keeps its seat, and a member with no loaded cat leaves
  // it empty, so a roster reload never shifts a later cat forward. Fewer than
  // two members, or none, pad with empty seats: a group never reads as one cat
  // and no cat is made up. Built from the group record the caller holds.
  const GROUP_SEATS = 4;
  function groupFace(g) {
    const bots = state.bots || [];
    const members = Array.from(new Set((g && Array.isArray(g.members) ? g.members : []).map(String))).slice(0, GROUP_SEATS);
    const cast = members.map((m) => {
      const b = bots.find((x) => x.name === m) || bots.find((x) => x.native_id === m);
      return b ? { name: b.name, paint: paintOfBot(b) } : null;
    });
    while (cast.length < 2) cast.push(null);
    const sig = JSON.stringify(cast.map((c) => (c ? [c.name, avatarSignature(c.paint)] : 0)));
    return { group: true, id: (g && g.id) || "", cast, sig };
  }

  function paintGroup(av, face) {
    av.dataset.seats = String(face.cast.length);
    av.dataset.avatarSignature = face.sig;
    av.replaceChildren(...face.cast.map((c) => {
      const seat = el("span", c ? "seat" : "seat vacant");
      if (c) drawFace(seat, c.name, c.paint);
      return seat;
    }));
  }

  function avatar(name, paint, size) {
    paint = paint || {};
    const av = el("span", "avatar" + (size ? " " + size : ""));
    if (paint.group) {
      av.classList.add("group");
      if (paint.id) av.dataset.avatarGroup = paint.id;
      if (name) setTip(av, name, "right");
      paintGroup(av, paint);
      return av;
    }
    if (paint.botName) {
      av.dataset.avatarBot = paint.botName;
      av.dataset.avatarSize = size || "";
      av.dataset.avatarSignature = avatarSignature(paint);
    }
    if (name) setTip(av, name, "right");
    drawFace(av, name, paint);
    return av;
  }

  function paintOfBot(b) {
    if (!b) return null;
    return {
      bg: b.avatar_bg, ink: b.avatar_ink, url: b.avatar_url, initial: b.initial,
      avatar: b.avatar, seed: b.avatar_seed || b.name, templateId: b.templateId, botName: b.name, remote: !!b.remote,
    };
  }

  // Device views share the same grouping rule and face renderer.
  window.XBotMessages = { groupStart, clockTime, timeDivider };
  window.XBotFaces = {
    html: (name, seed, size) => avatar(name, { seed: seed || name }, size || "").outerHTML,
  };

  function paintOf(name) {
    return paintOfBot((state.bots || []).find((x) => x.name === name));
  }

  // A transcript line's face and name come from its own speaker
  // (chat-presentation.js). With no cat known it is the neutral tile, never
  // the open chat's bot.
  const presentation = window.ClowderPresentation;
  // Files, saved conversations and chat Tasks (workspace.js); init() is near the end.
  const workspace = window.ClowderWorkspace;
  // The status line, read position and read-only memory (chat-experience.js);
  // init() is near the end, after workspace.init.
  const experience = window.ClowderExperience;
  const experienceRules = window.ClowderExperienceRules;
  // A reply drawn while it is written, the history's keyed redraw, the stop
  // control's look and 回到最新 (chat-live.js); init() is near the end.
  const live = window.ClowderLive;
  const liveRules = window.ClowderLiveRules;
  // 开箱即用 (quick-create.js): the first-run stage, the no-chat line and the
  // quick 新建猫猫 / 新建群聊 dialogs; init() is near the end, after experience.init.
  const quick = window.ClowderQuickCreate;
  // 找得到: the sidebar as a contact list and each chat's draft (chat-list.js);
  // earlier messages, the header's ⋯ menu and the first-words suggestions
  // (chat-history.js). init() is near the end, after quick.init.
  const chatList = window.ClowderList;
  const listRules = window.ClowderListRules;
  const chatHistory = window.ClowderHistory;
  // Finding a message further back than the loaded history (chat-locate.js):
  // search hits and quote jumps; init() after chatHistory.init.
  const locate = window.ClowderLocate;
  // 资料页与群 (profile.js): the drawer's 资料 and 成员 pages, its identity
  // head, a group's rename / members / delete and its sidebar menu; and the @
  // list in a group's composer (mention.js). init() is near the end.
  const profile = window.ClowderProfile;
  const profileRules = window.ClowderProfileRules;
  const mention = window.ClowderMention;
  // 确认与提醒: what a cat attaches to a reply, asks the owner to confirm or
  // leaves unfinished (chat-cards.js), and desktop notifications
  // (chat-notify.js); both init() near the end, after live.init.
  const cards = window.ClowderCards;
  const notify = window.ClowderNotify;
  const ownerAvatar = window.ClowderOwnerAvatar;
  // 已删除的群聊 in 设置 → 通用 (group-restore.js, item 72); init() after ownerAvatar's.
  const groupRestore = window.ClowderGroupRestore;
  // 活起来 (chat-presence.js): 正在输入… in the header and on the sidebar row,
  // each cat's own colour, the seen paw and the panels' exits; init() near the end.
  const presence = window.ClowderPresence;
  // 回复与表情回应 (chat-reactions.js): the hover buttons, the chips on a
  // bubble's corner, the picker; init() near the end.
  const reactions = window.ClowderReactions;
  const reactionRules = window.ClowderReactionRules;
  // The details panel beside the chat where the card has room for both, else
  // the drawer over it (chat-panel.js, item 50); init() next to panelOpen.
  const panelPlace = window.ClowderPanel;
  // 应用 (apps-dialog.js, item 54): 微信 and the owner's custom apps, one
  // dialog over the chat; init() next to quick.init.
  const apps = window.ClowderApps;
  // An empty single chat's greeting invitation (chat-presentation.js): one
  // POST per chat thread for the page's life, never retried by itself. Its
  // outcome redraws only the line of the chat it was sent for, if that chat is still
  // the one on screen; the next read takes the server's word.
  const greetings = presentation.greetings(
    (name, threadId) => api("/xbot-api/bots/" + encodeURIComponent(name) + "/greeting", { method: "POST", body: { expectedThreadId: threadId } }),
    (name, threadId) => {
      const read = state.chatRead;
      if (!read || read.selection !== state.sel || read.selection.id !== name || read.threadId !== threadId) return;
      paintOpening();
      loadThread().catch(() => {});
    },
  );

  function speakerFace(who, size) {
    if (who.paint) return avatar(who.name, who.paint, size);
    const av = el("span", "avatar" + (size ? " " + size : ""));
    setTip(av, who.name, "right");
    drawGlyph(av, who.name);
    return av;
  }

  function refreshBotFaces() {
    // Existing transcript nodes may be reused when messages have not changed.
    // Refresh their portraits in place without interrupting an active reply.
    for (const old of document.querySelectorAll(".avatar[data-avatar-bot]")) {
      const paint = paintOf(old.dataset.avatarBot);
      if (!paint || old.dataset.avatarSignature === avatarSignature(paint)) continue;
      const next = avatar(old.dataset.avatarBot, paint, old.dataset.avatarSize);
      const unread = old.querySelector(".unread");
      old.replaceChildren(...next.childNodes, ...(unread ? [unread] : []));
      old.classList.remove("glyph", "blob");
      old.dataset.avatarSignature = next.dataset.avatarSignature;
    }
    // Group faces (header, drawer, empty chat) follow the reloaded group record
    // and its members' current portraits; one missing from the list keeps its seats.
    for (const old of document.querySelectorAll(".avatar[data-avatar-group]")) {
      const g = (state.groups || []).find((x) => x.id === old.dataset.avatarGroup);
      if (!g) continue;
      const face = groupFace(g);
      if (old.dataset.avatarSignature === face.sig) continue;
      const unread = old.querySelector(".unread");
      paintGroup(old, face);
      if (unread) old.append(unread);
    }
    // In a group, a face beside a reply is a target only while the list has its cat (item 78).
    syncFaces();
  }

  // Remote bots use their explicit cat seed when available; older peers receive
  // a deterministic cat fallback. "xbot:devices" repaints after peer data loads.
  function paintOfPeer(who) {
    if (!who.device) return paintOf(who.bot);
    const data = (window.xbotDevices && window.xbotDevices.S && window.xbotDevices.S.data) || {};
    const d = (data.devices || []).find((x) => x.label === who.device || x.name === who.device || x.id === who.device);
    const a = (d && d.bot_avatars && d.bot_avatars[who.bot]) || {};
    return { seed: !a.custom && a.avatar_seed ? a.avatar_seed : "glyph" };
  }

  function peerAvatar(who, size) {
    const av = avatar(who.bot, paintOfPeer(who), size);
    if (who.device) { av.dataset.peerBot = who.bot; av.dataset.peerDevice = who.device; }
    return av;
  }

  window.addEventListener("xbot:devices", () => {
    for (const old of document.querySelectorAll(".avatar[data-peer-device]")) {
      const size = ["xs", "lg"].find((c) => old.classList.contains(c)) || "";
      old.replaceWith(peerAvatar({ bot: old.dataset.peerBot, device: old.dataset.peerDevice }, size));
    }
  });

  async function copyText(text, btn) {
    let copied = false;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch (e) {
      const ta = el("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.append(ta);
      ta.select();
      try { copied = document.execCommand("copy"); } catch (e) {}
      ta.remove();
    }
    if (copied && btn) {
      btn.setAttribute("aria-label", "已复制");
      setTimeout(() => btn.setAttribute("aria-label", "复制"), 1200);
    }
    return copied;
  }

  function unwrap(content) {
    const text = content || "";
    const m = text.match(/^<untrusted_event\s+([^>]*)>\n([\s\S]*)\n<\/untrusted_event>$/);
    if (!m) return { text: text, untrusted: false, source: "", sender: "" };
    const source = /source="([^"]*)"/.exec(m[1]);
    const sender = /sender="([^"]*)"/.exec(m[1]);
    const type = /type="([^"]*)"/.exec(m[1]);
    const attrs = Object.fromEntries(Array.from(m[1].matchAll(/([\w-]+)="([^"]*)"/g), a => [a[1], a[2]]));
    return {
      attributes: attrs,
      type: type ? type[1] : "",
      text: m[2],
      untrusted: true,
      source: source ? source[1] : "",
      sender: sender ? sender[1] : "",
    };
  }

  // Display only: transcript content and routing identifiers stay intact.
  function displayText(text) {
    return String(text || "")
      .replace(/已转到后台\s*bg_[0-9a-f]{4,}\b\s*继续做/g, "已转到后台继续做")
      .replace(/\bbg_[0-9a-f]{4,}\b/g, "")
      .replace(/\bsa_[0-9a-f]{4,}\b/g, "")
      .replace(/后台命令\s*sh[0-9a-f]{6,}\s*/g, "后台命令").replace(/\bsh[0-9a-f]{6,}\b/g, "").trim();
  }

  function eventLine(parsed, key) {
    const attrs = parsed.attributes || {};
    const first = clip(plainText(displayText(parsed.text.split(/\r?\n/)[0]))
      .replace(/（(done|failed|cancelled|interrupted)）/g, (_, w) => "（" + taskStatus(w) + "）"), 80);
    const task = plainText(displayText(attrs.task_title || attrs.task || attrs.title || attrs.name));
    const failed = /fail|error/i.test(parsed.type + " " + (attrs.status || ""));
    const timeout = failed && /request timeout after (\d+)m/i.exec(parsed.text);
    const reason = timeout ? "超时（" + timeout[1] + " 分钟没有回应）" : "出错了";
    const label = parsed.source === "subagent"
      ? (failed ? "子任务失败：" + reason : (task ? "子任务「" + task + "」：" : "子任务：") + first)
      : ({ shell: "后台命令", webhook: "Webhook", watch: "监视" }[parsed.source] || "来自 " + (displayText(parsed.source) || "外部事件")) + "：" + first;
    const row = el("div", "routine-line event-line");
    const head = el("button", "secondary sysline event-toggle");
    head.type = "button";
    head.append(icon("bubble"), el("span", "", label));
    const drawer = el("div", "routine-drawer event-raw", parsed.text);
    drawer.hidden = !openRoutines.has(key);
    head.setAttribute("aria-expanded", String(!drawer.hidden));
    head.addEventListener("click", () => {
      drawer.hidden = !drawer.hidden;
      head.setAttribute("aria-expanded", String(!drawer.hidden));
      if (drawer.hidden) openRoutines.delete(key);
      else openRoutines.add(key);
    });
    row.append(head, drawer);
    return row;
  }

  function backgroundRelays(messages) {
    const normalize = text => String(text || "").replace(/\s+/g, " ").trim();
    const finalByBranch = new Map();
    messages.forEach((m, i) => {
      if (m.role === "assistant" && m.branch) finalByBranch.set(m.branch, i);
    });
    const suppressed = new Set();
    const pending = new Set();
    messages.forEach((m, i) => {
      const parsed = unwrap(m.content || "");
      if (m.role === "user" && parsed.untrusted && parsed.source === "subagent" && parsed.type === "fork_end") {
        if (normalize(parsed.text)) pending.add(normalize(parsed.text));
      }
      if (m.role !== "assistant" || presentation.isActivity(m)) return;
      if (m.branch) {
        if (finalByBranch.get(m.branch) === i && !(m.tool_calls || []).length && normalize(m.content)) {
          pending.add(normalize(m.content));
        }
        return;
      }
      if (!(m.tool_calls || []).length && pending.has(normalize(m.content))) suppressed.add(i);
      // Even a different or tool-calling first reply consumes the opportunity.
      pending.clear();
    });
    return suppressed;
  }

  function missedTimes(text, now = new Date()) {
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    let previousDay = "";
    return text.split(/,\s*/).map(value => {
      const match = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}:\d{2})$/.exec(value);
      if (!match) return value;
      const day = match.slice(1, 4).join("-");
      const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
      const label = date.toDateString() === now.toDateString() ? "今天" : date.toDateString() === yesterday.toDateString() ? "昨天" : match[2] + "-" + match[3];
      const result = (day === previousDay ? "" : label + " ") + match[4];
      previousDay = day;
      return result;
    }).join("、");
  }

  function routineOf(m) {
    if (m.role !== "user") return null;
    const parsed = unwrap(m.content || "");
    if (!parsed.untrusted || parsed.source !== "timer") return null;
    const text = parsed.text.trim();
    if (text.startsWith("Missed routine times from")) {
      const items = text.match(/^- /gm) || [];
      const more = /^- … and (\d+) more routines/m.exec(text);
      const count = items.length + (more ? Number(more[1]) - 1 : 0);
      const lines = text.split("\n").filter(line => /^- /.test(line)).map(line => {
        const m = /^- "[^"]*" "(.*)": (\d+) missed \((.*)\)$/.exec(line);
        if (m) return m[1] + " · 错过 " + m[2] + " 次（" + missedTimes(m[3]) + "）";
        const more = /^- … and (\d+) more routines/.exec(line);
        return more ? "另有 " + more[1] + " 项定时" : "其他定时";
      });
      return { label: "错过的定时 · " + count + " 项", prompt: "电脑关机或休眠期间，这些定时没有运行。\n" + lines.join("\n") };
    }
    const routine = /^<routine\b([^>]*)>([\s\S]*?)<\/routine>/.exec(text);
    if (!routine) return null;
    const name = /\bname="([^"]*)"/.exec(routine[1]);
    const id = /\bid="([^"]*)"/.exec(routine[1]);
    return {
      label: (name && name[1]) || (id && id[1]) || "定时",
      prompt: routine[2].trim(),
      time: when(m.time),
    };
  }

  // Drawers the owner opened stay open when a poll redraws the thread.
  const openRoutines = new Set();

  function routineLine(routine, key) {
    const row = el("details", "routine-line");
    if (key && openRoutines.has(key)) row.open = true;
    row.addEventListener("toggle", () => {
      if (!key) return;
      if (row.open) openRoutines.add(key);
      else openRoutines.delete(key);
    });
    const head = el("summary", "sysline");
    head.append(icon("alarm-clock"), el("span", "", routine.time ? "定时 · " + routine.label + " · " + routine.time : routine.label));
    const drawer = el("div", "routine-drawer");
    drawer.append(el("div", "routine-prompt", routine.prompt), el("div", "routine-source", "来源：定时"));
    row.append(head, drawer);
    return row;
  }

  // Both task rows and message bubbles use this priority order. The caller
  // supplies its real font/available width; filenames are never shortened.
  function compactPath(path, fits) {
    if (fits(path)) return path;
    const sep = path.includes("\\") && !path.includes("/") ? "\\" : "/";
    let root = "", rest = path;
    const drive = /^[A-Za-z]:[/\\]/.exec(path);
    if (drive) { root = path.slice(0, 2) + sep; rest = path.slice(3); }
    else if (/^~[/\\]/.test(path)) { root = "~" + sep; rest = path.slice(2); }
    else if (/^[/\\]/.test(path)) { root = sep; rest = path.slice(1); }
    const parts = rest.split(/[/\\]/).filter(Boolean), file = parts.at(-1) || path;
    const candidate = (head, tail) => root + [...parts.slice(0, head), "…", ...parts.slice(-tail)].join(sep);
    const choices = [];
    if (parts.length > 4) choices.push(candidate(2, 2));
    if (parts.length > 3) choices.push(candidate(2, 1));
    if (parts.length > 2) choices.push(candidate(1, 1));
    if (parts.length > 1) choices.push(candidate(0, 1));
    return choices.find(fits) || file;
  }

  const pathLabels = new Set();
  let pathFrame = 0, pathObserver, pathCanvas;
  function queuePathLayout() {
    if (pathFrame) return;
    pathFrame = requestAnimationFrame(() => {
      pathFrame = 0;
      for (const label of pathLabels) {
        if (!label.isConnected) { pathLabels.delete(label); continue; }
        const style = getComputedStyle(label);
        pathCanvas ||= document.createElement("canvas");
        const ctx = pathCanvas.getContext("2d"); ctx.font = style.font;
        const measure = text => ctx.measureText(text).width;
        let width;
        const card = label.closest(".notable-text.has-path");
        if (card) width = card.clientWidth - card.querySelector(".notable-prefix").getBoundingClientRect().width;
        else {
          const row = label.closest(".msg"), bubble = label.closest(".bubble, .bot-bubble");
          if (!row || !bubble) continue;
          const column = bubble.closest(".bubble-col, .body"), max = column ? getComputedStyle(column).maxWidth : "100%";
          const ratio = max.endsWith("%") ? parseFloat(max) / 100 : 1;
          const bs = getComputedStyle(bubble);
          width = row.clientWidth * ratio - parseFloat(bs.paddingLeft) - parseFloat(bs.paddingRight);
          // Short notices should fit as a sentence. Long paragraphs can wrap
          // naturally; do not reduce their paths merely because of other prose.
          const para = label.closest("p");
          if (para) {
            const walker = document.createTreeWalker(para, NodeFilter.SHOW_TEXT);
            let other = "", n;
            while ((n = walker.nextNode())) if (!n.parentElement.closest(".compact-path")) other += n.textContent;
            const spare = width - measure(other), count = para.querySelectorAll(".compact-path").length;
            if (spare > width / 3) width = spare / count;
          }
        }
        if (!(width > 0)) continue;
        const next = compactPath(label.dataset.path, text => measure(text) <= width);
        if (label.textContent !== next && !taskSelected(label)) label.textContent = next;
      }
    });
  }

  function pathLabel(path, tag = "span") {
    const label = el(tag, "compact-path", path); label.dataset.path = path; label.title = path;
    pathLabels.add(label); queuePathLayout();
    if (!pathObserver && typeof ResizeObserver !== "undefined") {
      pathObserver = new ResizeObserver(queuePathLayout);
      for (const root of document.querySelectorAll(".chat, #panel")) pathObserver.observe(root);
      document.fonts?.ready.then(queuePathLayout);
    }
    return label;
  }

  // One math formula as a span/div holding KaTeX's markup. KaTeX escapes the
  // TeX source itself and its escaped output is the library's supported
  // injection contract (no raw user HTML ever enters the tree any other way);
  // on any failure the original source stays visible and the bubble survives.
  // src is the formula's full source text including its delimiters — kept
  // separate from displayMode, because a sentence-middle $$…$$ renders as an
  // inline span but must still fall back as $$…$$, not with rewritten
  // delimiters (review-1 R5).
  function mathNode(tex, display, src) {
    const full = src === undefined ? (display ? "$$" + tex + "$$" : "$" + tex + "$") : src;
    const box = document.createElement(display ? "div" : "span");
    box.className = display ? "math-block" : "math-inline";
    try {
      if (!window.katex || typeof window.katex.renderToString !== "function") throw new Error("katex missing");
      // throwOnError: TeX that cannot parse must reach the catch above and
      // fall back to the source. With false, KaTeX returns .katex-error
      // markup instead and the original words would never come back.
      box.innerHTML = window.katex.renderToString(tex, { throwOnError: true, displayMode: !!display });
    } catch (e) {
      box.classList.add("math-raw");
      box.textContent = full; // fallback: the words the model sent
    }
    return box;
  }

  function appendPathText(parent, text) {
    const paths = /(?<![^\s，。；：（("'])((?:~\/|\/|[A-Za-z]:\\)[^\s，。；、）)<>"'`]+)/g;
    let last = 0;
    for (const match of text.matchAll(paths)) {
      if (match.index > last) parent.append(document.createTextNode(text.slice(last, match.index)));
      parent.append(pathLabel(match[0])); last = match.index + match[0].length;
    }
    if (last < text.length) parent.append(document.createTextNode(text.slice(last)));
  }

  // Text links (bubbles, composer draft, web cites) carry the site's own
  // /favicon.ico inside the shared link pad. Not a favicon service: those
  // answer unknown hosts with a placeholder globe that loads fine, while a
  // site without the file answers a page that fails as an image. The icon
  // takes no room until it loads; each site's outcome is kept, so a re-render
  // (the composer's, on every key) builds the same DOM and a failed site is
  // never re-fetched.
  const linkIcons = new Map(); // origin -> loaded (true) or failed (false)
  function linkIcon(a) {
    const site = a.origin;
    if (!/^https?:/.test(site) || linkIcons.get(site) === false) return a;
    const img = document.createElement("img");
    img.className = linkIcons.get(site) ? "link-icon ok" : "link-icon";
    img.alt = "";
    img.src = site + "/favicon.ico";
    img.onload = () => { linkIcons.set(site, true); img.classList.add("ok"); };
    img.onerror = () => { linkIcons.set(site, false); img.remove(); };
    a.prepend(img);
    return a;
  }
  window.XBotLinkIcon = linkIcon;

  function appendInline(parent, text) {
    // Math needs its neighbors glued on: `$5 and $6` is prose (the closing
    // side is a space), `$x^2$` is a formula. $$ pairs come first so a single
    // $ never eats their opening.
    const re = /(`[^`]+`)|(\$\$[^$]+\$\$)|(\$[^\s$][^$\n]*?[^\s$]\$|\$[^\s$]\$)|(\*\*[^*]+\*\*)|(\*[^*\n]+\*)|(\[[^\]]+\]\(https?:\/\/[^\s)]+\))|(https?:\/\/[A-Za-z0-9\-._~:?#@!$&()*+,;=%/[\]]*[A-Za-z0-9\-_~#@$&(*+=%/[])/g;
    let last = 0;
    let match;
    while ((match = re.exec(text))) {
      if (match.index > last) appendPathText(parent, text.slice(last, match.index));
      const tok = match[0];
      if (tok.charAt(0) === "`") {
        const code = tok.slice(1, -1);
        parent.append(/^(?:~[/\\]|[/\\]|[A-Za-z]:[/\\])/.test(code) && !/\s--?/.test(code) ? pathLabel(code, "code") : el("code", "", code));
      } else if (tok.startsWith("$$")) {
        // The sentence-middle $$…$$ tradeoff: rendered inline, but the
        // fallback keeps the full source including both $$ delimiters.
        parent.append(mathNode(tok.slice(2, -2), false, tok));
      } else if (tok.charAt(0) === "$") {
        parent.append(mathNode(tok.slice(1, -1), false, tok));
      } else if (tok.startsWith("**")) {
        parent.append(el("strong", "", tok.slice(2, -2)));
      } else if (tok.charAt(0) === "*") {
        parent.append(el("em", "", tok.slice(1, -1)));
      } else {
        // [text](url) or a bare URL; trailing punctuation stays prose.
        const lm = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(tok) || (match[7] && [tok, tok, tok]);
        if (lm) {
          const a = document.createElement("a");
          a.textContent = lm[1];
          a.href = lm[2];
          a.rel = "noopener noreferrer";
          a.target = "_blank";
          parent.append(linkIcon(a));
        } else {
          parent.append(document.createTextNode(tok));
        }
      }
      last = match.index + tok.length;
    }
    if (last < text.length) appendPathText(parent, text.slice(last));
  }

  function appendBlocks(parent, text) {
    const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
    let para = [];
    let list = null;
    let math = null; // lines gathered between $$ fences, or null outside one
    const flushPara = () => {
      if (!para.length) return;
      const p = document.createElement("p");
      appendInline(p, para.join("\n"));
      // A line break written inside a paragraph stays a break (chat-presentation.js).
      presentation.lineBreaks(p);
      parent.append(p);
      para = [];
    };
    const flushList = () => {
      if (!list) return;
      parent.append(list);
      list = null;
    };
    const flushMath = () => {
      if (math === null) return;
      parent.append(mathNode(math.join("\n").replace(/^\n+|\n+$/g, ""), true));
      math = null;
    };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (math !== null) {
        // First closing $$ wins: the rest of the line is prose again and may
        // hold further formulas (lastIndexOf would swallow them into the TeX).
        const end = line.indexOf("$$");
        if (end < 0) { math.push(line); continue; }
        math.push(line.slice(0, end));
        flushMath();
        const rest = line.slice(end + 2);
        if (rest.trim()) para.push(rest);
        continue;
      }
      const open = /^\s*\$\$(.*)$/.exec(line);
      if (open) {
        flushPara(); flushList();
        const body = open[1];
        // First closing $$ ends the formula; whatever follows is prose that
        // may itself contain another formula (…$$ one $$ and $$ two $$).
        const end = body.indexOf("$$");
        if (end >= 0) {
          // $$x^2$$ closed on the opening line; trailing prose goes on as text.
          if (body.slice(0, end).trim()) parent.append(mathNode(body.slice(0, end), true));
          const rest = body.slice(end + 2);
          if (rest.trim()) para.push(rest);
        } else {
          math = body.trim() ? [body] : [];
        }
        continue;
      }
      // Quote: consecutive > lines become one block; one > level is peeled
      // off and the rest renders through the same path, so >> nests and
      // lists, inline marks and math work inside. No > reaches the text.
      if (/^\s{0,3}>/.test(line)) {
        flushPara(); flushList();
        const inner = [];
        while (i < lines.length && /^\s{0,3}>/.test(lines[i])) inner.push(lines[i++].replace(/^\s{0,3}> ?/, ""));
        i--;
        const quote = document.createElement("blockquote");
        appendMarkdown(quote, inner.join("\n"));
        parent.append(quote);
        continue;
      }
      // GFM table: a header row with pipes directly over a |---| row. Cells
      // go through appendInline, so links stay http(s) and text stays text.
      if (line.indexOf("|") >= 0 && i + 1 < lines.length && tableAligns(lines[i + 1])) {
        const head = tableCells(line), aligns = tableAligns(lines[i + 1]);
        if (head.length === aligns.length) {
          flushPara(); flushList();
          const rows = [];
          i += 2;
          // A quote line ends the table even when it holds a pipe.
          while (i < lines.length && lines[i].indexOf("|") >= 0 && lines[i].trim() && !/^\s{0,3}>/.test(lines[i])) rows.push(tableCells(lines[i++]));
          i--;
          parent.append(tableNode(head, aligns, rows));
          continue;
        }
      }
      const h = /^(#{1,3})\s+(.*)$/.exec(line);
      if (h) {
        flushPara(); flushList();
        const p = document.createElement("p");
        p.style.fontWeight = "600";
        appendInline(p, h[2]);
        parent.append(p);
        continue;
      }
      const li = /^[-*]\s+(.*)$/.exec(line);
      if (li) {
        flushPara();
        if (!list) list = document.createElement("ul");
        const row = document.createElement("li");
        appendInline(row, li[1]);
        list.append(row);
        continue;
      }
      if (line.trim() === "") { flushPara(); flushList(); continue; }
      flushList();
      para.push(line);
    }
    flushPara();
    flushList();
    flushMath();
  }

  // A row's cells: outer pipes dropped, split on | outside `code` spans,
  // \| kept as a literal pipe.
  function tableCells(line) {
    let row = line.trim();
    if (row.startsWith("|")) row = row.slice(1);
    if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
    const cells = [];
    let cur = "", tick = false;
    for (let i = 0; i < row.length; i++) {
      const ch = row.charAt(i);
      if (ch === "\\" && row.charAt(i + 1) === "|") { cur += "|"; i++; continue; }
      if (ch === "`") tick = !tick;
      if (ch === "|" && !tick) { cells.push(cur.trim()); cur = ""; continue; }
      cur += ch;
    }
    cells.push(cur.trim());
    return cells;
  }

  // The |:---|---:| row's alignments, or null when the line is not one.
  function tableAligns(line) {
    if (line.indexOf("-") < 0 || !/^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(line)) return null;
    if (line.indexOf("|") < 0) return null;
    return tableCells(line).map((c) => c.endsWith(":") ? (c.startsWith(":") ? "center" : "right") : (c.startsWith(":") ? "left" : ""));
  }

  function tableNode(head, aligns, rows) {
    const wrap = el("div", "md-table");
    const table = document.createElement("table");
    const thead = document.createElement("thead"), tbody = document.createElement("tbody");
    const row = (cells, tag) => {
      const tr = document.createElement("tr");
      for (let c = 0; c < aligns.length; c++) {
        const cell = document.createElement(tag);
        if (aligns[c]) cell.style.textAlign = aligns[c];
        appendInline(cell, cells[c] || "");
        tr.append(cell);
      }
      return tr;
    };
    thead.append(row(head, "th"));
    for (const cells of rows) tbody.append(row(cells, "td"));
    table.append(thead);
    if (rows.length) table.append(tbody);
    wrap.append(table);
    return wrap;
  }

  // Per-language token rules for the code highlighter. Each profile names
  // its keywords, literal words, line-comment openers, whether /* */ and
  // triple-quoted strings exist, and which quotes may span lines.
  const codeLangs = (() => {
    const words = (s) => new Set(s.split(" "));
    const cLike = { block: true, line: ["//"], multi: "" };
    const p = {
      go: { ...cLike, multi: "`", kw: words("break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var"), lit: words("true false nil iota string int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 uintptr float32 float64 bool byte rune error any make new len cap append copy delete panic recover close") },
      js: { ...cLike, multi: "`", kw: words("async await break case catch class const continue debugger default delete do else export extends finally for from function if import in instanceof let new of return static super switch this throw try typeof var void while with yield as type interface enum implements private public protected readonly declare namespace keyof"), lit: words("true false null undefined NaN Infinity string number boolean any unknown never void object") },
      py: { block: false, line: ["#"], triple: true, multi: "", kw: words("and as assert async await break class continue def del elif else except finally for from global if import in is lambda match case nonlocal not or pass raise return try while with yield"), lit: words("True False None self cls print len range int str float bool list dict set tuple") },
      java: { ...cLike, kw: words("abstract assert break case catch class const continue default do else enum extends final finally for goto if implements import instanceof interface native new package private protected public return static strictfp super switch synchronized this throw throws transient try volatile while var record fun val when object override open data companion"), lit: words("true false null void int long short byte char boolean float double String") },
      c: { ...cLike, kw: words("auto break case const constexpr continue default do else enum extern for goto if inline register return sizeof static struct switch typedef union volatile while class namespace using template typename public private protected virtual override new delete this throw try catch include define ifdef ifndef endif pragma"), lit: words("true false NULL nullptr void int long short char float double unsigned signed bool size_t auto std") },
      rust: { ...cLike, kw: words("as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while"), lit: words("true false None Some Ok Err i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str String Vec Option Result Box") },
      sh: { block: false, line: ["#"], hashWord: true, multi: "\"'", kw: words("if then else elif fi for while until do done case esac in function return local export source alias unset set shift exit break continue select"), lit: words("echo cd ls cat grep sed awk git go npm pnpm make curl rm cp mv mkdir sudo printf read test true false") },
      sql: { block: true, line: ["--"], multi: "", kw: words("select from where and or not insert into values update set delete create table drop alter add index primary key foreign references join left right inner outer full on as group by order having limit offset distinct union all case when then else end is in like between exists default unique view with returning begin commit rollback SELECT FROM WHERE AND OR NOT INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE DROP ALTER ADD INDEX PRIMARY KEY FOREIGN REFERENCES JOIN LEFT RIGHT INNER OUTER FULL ON AS GROUP BY ORDER HAVING LIMIT OFFSET DISTINCT UNION ALL CASE WHEN THEN ELSE END IS IN LIKE BETWEEN EXISTS DEFAULT UNIQUE VIEW WITH RETURNING BEGIN COMMIT ROLLBACK"), lit: words("null true false NULL TRUE FALSE int integer text varchar boolean timestamp INT INTEGER TEXT VARCHAR BOOLEAN TIMESTAMP") },
      json: { block: false, line: [], multi: "", kw: words(""), lit: words("true false null") },
      yaml: { block: false, line: ["#"], multi: "", kw: words(""), lit: words("true false null yes no on off True False") },
    };
    const alias = { golang: "go", javascript: "js", jsx: "js", mjs: "js", cjs: "js", ts: "js", typescript: "js", tsx: "js", python: "py", python3: "py", py3: "py", kotlin: "java", kt: "java", scala: "java", cs: "java", csharp: "java", swift: "java", dart: "java", h: "c", cpp: "c", "c++": "c", cc: "c", hpp: "c", objc: "c", rs: "rust", bash: "sh", shell: "sh", zsh: "sh", console: "sh", jsonc: "json", json5: "json", yml: "yaml", toml: "yaml", ini: "yaml", postgres: "sql", postgresql: "sql", mysql: "sql", sqlite: "sql" };
    return (lang) => {
      const key = String(lang || "").trim().toLowerCase().split(/\s+/)[0];
      return p[key] || p[alias[key]] || null;
    };
  })();

  // Tokens become spans with textContent, never markup: the code stays the
  // literal source, only colored. An unknown language stays plain text, and
  // an unterminated quote on a single-line string is plain (streaming-safe).
  function highlight(codeEl, text, lang) {
    const L = codeLangs(lang);
    if (!L) { codeEl.textContent = text; return; }
    let plain = "";
    const flush = () => { if (plain) { codeEl.append(document.createTextNode(plain)); plain = ""; } };
    const span = (cls, v) => { flush(); codeEl.append(el("span", cls, v)); };
    let i = 0;
    while (i < text.length) {
      const ch = text.charAt(i);
      if (L.block && text.startsWith("/*", i)) {
        let j = text.indexOf("*/", i + 2);
        j = j < 0 ? text.length : j + 2;
        span("cm", text.slice(i, j)); i = j; continue;
      }
      const lc = L.line.find((m) => text.startsWith(m, i) && (!L.hashWord || i === 0 || /\s/.test(text.charAt(i - 1))));
      if (lc) {
        let j = text.indexOf("\n", i);
        if (j < 0) j = text.length;
        span("cm", text.slice(i, j)); i = j; continue;
      }
      if (L.triple && (text.startsWith('"""', i) || text.startsWith("'''", i))) {
        const q = text.slice(i, i + 3);
        let j = text.indexOf(q, i + 3);
        j = j < 0 ? text.length : j + 3;
        span("str", text.slice(i, j)); i = j; continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        const multi = L.multi.indexOf(ch) >= 0;
        let j = i + 1;
        while (j < text.length && text.charAt(j) !== ch && (multi || text.charAt(j) !== "\n")) {
          if (text.charAt(j) === "\\") j++;
          j++;
        }
        if (j < text.length && text.charAt(j) === ch) {
          span("str", text.slice(i, j + 1)); i = j + 1; continue;
        }
        plain += ch; i++; continue;
      }
      if (/[0-9]/.test(ch) && !/[A-Za-z0-9_$]/.test(text.charAt(i - 1) || "")) {
        const m = /^(?:0[xXbBoO][0-9a-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i, i + 64));
        span("num", m[0]); i += m[0].length; continue;
      }
      if (/[A-Za-z_$]/.test(ch)) {
        let j = i + 1;
        while (j < text.length && /[A-Za-z0-9_$]/.test(text.charAt(j))) j++;
        const word = text.slice(i, j);
        if (L.kw.has(word)) span("kw", word);
        else if (L.lit.has(word)) span("lit", word);
        else if (text.charAt(j) === "(") span("fn", word);
        else plain += word;
        i = j; continue;
      }
      plain += ch; i++;
    }
    flush();
  }

  function codeBlock(lang, code) {
    const wrap = el("div", "code-block");
    const head = el("div", "code-head");
    head.append(el("span", "", (lang || "text").trim() || "text"));
    const btn = el("button", "copy", "复制");
    btn.type = "button";
    btn.addEventListener("click", () => copyText(code, btn));
    head.append(btn);
    const pre = document.createElement("pre");
    const codeEl = document.createElement("code");
    highlight(codeEl, code.replace(/\n$/, ""), (lang || "").trim());
    pre.append(codeEl);
    wrap.append(head, pre);
    return wrap;
  }

  // Quotes are containers: a run of > lines outside a code fence is cut out
  // before fences are split, so a fence written inside a quote is parsed
  // after its > prefix is gone and stays inside the blockquote. A line holding
  // an odd number of ``` opens or closes a fence, matching appendFenced's
  // pairing; > lines inside a fence are code, not quotes. Likewise inside a
  // $$ block (same open/close rules as appendBlocks) a leading > is TeX.
  function appendMarkdown(parent, text) {
    const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
    let buf = [], fence = false, math = false;
    const flush = () => { if (buf.length) appendFenced(parent, buf.join("\n")); buf = []; };
    for (let i = 0; i < lines.length; i++) {
      // A line that opens, continues or closes a $$ block is TeX.
      let tex = false;
      if (!fence && math) {
        tex = true;
        if (lines[i].indexOf("$$") >= 0) math = false;
      } else if (!fence) {
        const open = /^\s*\$\$(.*)$/.exec(lines[i]);
        if (open && open[1].indexOf("$$") < 0) math = true;
      }
      if (!fence && !tex && /^\s{0,3}>/.test(lines[i])) {
        flush();
        const inner = [];
        while (i < lines.length && /^\s{0,3}>/.test(lines[i])) inner.push(lines[i++].replace(/^\s{0,3}> ?/, ""));
        i--;
        const quote = document.createElement("blockquote");
        appendMarkdown(quote, inner.join("\n"));
        parent.append(quote);
        continue;
      }
      if ((lines[i].split("```").length - 1) % 2) fence = !fence;
      buf.push(lines[i]);
    }
    flush();
  }

  function appendFenced(parent, text) {
    const src = String(text || "");
    const re = /```([^\n`]*)\n?([\s\S]*?)```/g;
    let last = 0;
    let match;
    while ((match = re.exec(src))) {
      if (match.index > last) appendBlocks(parent, src.slice(last, match.index));
      parent.append(codeBlock(match[1], match[2]));
      last = match.index + match[0].length;
    }
    if (last < src.length) appendBlocks(parent, src.slice(last));
  }

  function safeImage(url) {
    if (/^data:image\/(png|jpeg|jpg|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(url)) return true;
    try {
      const u = new URL(url, location.origin);
      return u.protocol === "https:" || u.protocol === "http:";
    } catch (e) { return false; }
  }

  function pullImages(text) {
    const images = [];
    let rest = String(text || "").replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (all, alt, url) => {
      if (safeImage(url)) { images.push(url); return ""; }
      return all;
    });
    rest = rest.replace(/(https?:\/\/[^\s)]+?\.(?:png|jpe?g|gif|webp))(?:\?[^\s)]*)?/gi, (url) => {
      if (safeImage(url)) { images.push(url); return ""; }
      return url;
    });
    return { text: rest.replace(/\n{3,}/g, "\n\n").trim(), images: images };
  }

  // pastedURLs turns stored image ids into the URLs that serve them.
  function pastedURLs(sel, ids) {
    if (!sel || sel.type !== "bot" || !ids || !ids.length) return [];
    return ids.map((id) => "/xbot-api/bots/" + encodeURIComponent(sel.id) + "/paste/" + encodeURIComponent(id));
  }

  function gallery(urls) {
    const box = el("div", "gallery");
    const extra = urls.length > 3 ? urls.length - 2 : 0;
    const show = extra ? urls.slice(0, 3) : urls;
    show.forEach((url, i) => {
      const cell = el("button", "thumb");
      cell.type = "button";
      const img = document.createElement("img");
      img.alt = "";
      img.src = url;
      img.addEventListener("error", () => { img.remove(); cell.classList.add("broken"); });
      cell.append(img);
      if (extra && i === show.length - 1) {
        cell.classList.add("more");
        const plus = el("span", "plus");
        plus.append(icon("plus"), el("span", "", String(extra)));
        cell.append(plus);
      }
      cell.setAttribute("aria-label", "查看第 " + (i + 1) + " 张图片");
      cell.addEventListener("click", () => openShots(urls, i, cell));
      box.append(cell);
    });
    return box;
  }

  let shots = null;

  function openShots(urls, index = 0, trigger = document.activeElement) {
    if (!urls.length) return;
    closeShots();
    // A snapshot of this gallery only: never consult the rest of the thread.
    const list = urls.slice();
    const events = new AbortController();
    const on = (node, type, fn, options = {}) => node.addEventListener(type, fn, { ...options, signal: events.signal });
    const stage = el("div", "image-stage");
    const status = el("div", "image-status", "正在载入…");
    status.setAttribute("role", "status");
    const count = el("div", "image-count");
    count.setAttribute("aria-live", "polite");
    count.hidden = list.length === 1;
    const control = (name, glyph, cls, action) => {
      const btn = el("button", "image-control " + cls);
      btn.type = "button";
      btn.setAttribute("aria-label", name);
      btn.title = name;
      btn.append(icon(glyph));
      on(btn, "click", action);
      return btn;
    };
    const close = control("关闭", "x", "image-close", closeShots);
    const prev = control("上一张", "chevronLeft", "image-prev", () => select(index - 1));
    const next = control("下一张", "chevron", "image-next", () => select(index + 1));
    prev.hidden = next.hidden = list.length === 1;
    let img, scale = 1, x = 0, y = 0, width = 0, height = 0;
    let gesture = null, lastTap = null, lastTouch = -Infinity, suppressClick = false;
    const pointers = new Map();
    const clamp = (v, bound) => Math.max(-bound, Math.min(bound, v));
    const paint = () => {
      x = clamp(x, Math.max(0, (width * scale - stage.clientWidth) / 2));
      y = clamp(y, Math.max(0, (height * scale - stage.clientHeight) / 2));
      img.style.transform = "translate(" + x + "px," + y + "px) scale(" + scale + ")";
      stage.classList.toggle("zoomed", scale > 1);
    };
    const fit = () => {
      scale = 1; x = y = 0;
      if (!img.naturalWidth) return;
      const ratio = Math.min(1, stage.clientWidth / img.naturalWidth, stage.clientHeight / img.naturalHeight);
      width = img.naturalWidth * ratio; height = img.naturalHeight * ratio;
      img.style.width = width + "px"; img.style.height = height + "px";
      paint();
    };
    const zoom = (value, cx, cy) => {
      if (!width) return;
      const rect = stage.getBoundingClientRect();
      const px = cx - rect.left - rect.width / 2, py = cy - rect.top - rect.height / 2;
      const target = Math.max(1, Math.min(6, value));
      x = px - (px - x) * target / scale;
      y = py - (py - y) * target / scale;
      scale = target; paint();
    };
    function select(to) {
      if (to < 0 || to >= list.length) return;
      index = to;
      pointers.clear(); gesture = lastTap = null;
      scale = 1; x = y = width = height = 0;
      stage.classList.remove("zoomed");
      count.textContent = (index + 1) + " / " + list.length;
      // Keep focused controls in the tab order even at an endpoint.
      prev.setAttribute("aria-disabled", String(index === 0));
      next.setAttribute("aria-disabled", String(index === list.length - 1));
      status.hidden = false; status.textContent = "正在载入…";
      const current = document.createElement("img");
      current.alt = "第 " + (index + 1) + " 张图片";
      current.draggable = false; current.hidden = true;
      current.onload = () => {
        if (img !== current || events.signal.aborted) return;
        status.hidden = true; current.hidden = false; fit();
      };
      current.onerror = () => {
        if (img !== current || events.signal.aborted) return;
        current.hidden = true; status.hidden = false; status.textContent = "图片暂时无法显示";
      };
      img = current; stage.replaceChildren(current, status); current.src = list[index];
    }
    lightbox.replaceChildren(stage, count, prev, next, close);
    const scroll = { left: thread.scrollLeft, top: thread.scrollTop };
    shots = { events, trigger, scroll };
    lightbox.hidden = false;
    lightbox.showModal();
    select(index);
    close.focus({ preventScroll: true });
    on(window, "resize", fit);
    on(lightbox, "cancel", ev => { ev.preventDefault(); closeShots(); });
    on(document, "keydown", ev => {
      if (ev.key === "Escape" || ev.key === "ArrowLeft" || ev.key === "ArrowRight") {
        ev.preventDefault(); ev.stopImmediatePropagation();
        if (ev.key === "Escape") closeShots();
        else select(index + (ev.key === "ArrowLeft" ? -1 : 1));
      } else if (ev.key === "Tab") {
        // Native dialog isolates the background; explicitly wrap focus as well.
        const controls = [prev, next, close].filter(btn => !btn.hidden);
        const i = controls.indexOf(document.activeElement);
        ev.preventDefault();
        controls[(i + (ev.shiftKey ? -1 : 1) + controls.length) % controls.length].focus({ preventScroll: true });
      }
    }, { capture: true });
    on(lightbox, "wheel", ev => {
      ev.preventDefault();
      if (!stage.contains(ev.target)) return;
      const delta = ev.deltaY * (ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? stage.clientHeight : 1);
      zoom(scale * Math.exp(-Math.max(-200, Math.min(200, delta)) * 0.003), ev.clientX, ev.clientY);
    }, { passive: false });
    on(stage, "dblclick", ev => {
      // Touch double taps are handled below; browsers may also emit dblclick.
      if (performance.now() - lastTouch < 500) return;
      const r = img.getBoundingClientRect();
      if (img.hidden || ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) return;
      ev.preventDefault(); zoom(scale > 1 ? 1 : 2.5, ev.clientX, ev.clientY);
    });
    const point = ev => ({ x: ev.clientX, y: ev.clientY });
    const pair = () => {
      const [a, b] = [...pointers.values()];
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y) };
    };
    on(lightbox, "pointerdown", () => { suppressClick = false; }, { capture: true });
    on(stage, "pointerdown", ev => {
      if (ev.button !== 0) return;
      if (ev.pointerType === "touch") lastTouch = performance.now();
      pointers.set(ev.pointerId, point(ev));
      stage.setPointerCapture(ev.pointerId);
      if (pointers.size === 1) gesture = { start: point(ev), last: point(ev), moved: false, multi: false, zoomed: scale > 1, image: ev.target === img };
      else {
        gesture.multi = true; gesture.pair = pair(); lastTap = null;
      }
    });
    on(stage, "pointermove", ev => {
      if (!pointers.has(ev.pointerId) || !gesture) return;
      pointers.set(ev.pointerId, point(ev));
      if (pointers.size > 1) {
        const now = pair(), before = gesture.pair;
        if (before && before.distance > 0) {
          zoom(scale * now.distance / before.distance, before.x, before.y);
          x += now.x - before.x; y += now.y - before.y; paint();
        }
        gesture.pair = now; gesture.moved = true;
      } else {
        if (Math.hypot(ev.clientX - gesture.start.x, ev.clientY - gesture.start.y) > 8) gesture.moved = true;
        if (scale > 1) {
          x += ev.clientX - gesture.last.x; y += ev.clientY - gesture.last.y; paint();
        }
      }
      gesture.last = point(ev);
    });
    const release = ev => {
      if (!pointers.has(ev.pointerId) || !gesture) return;
      pointers.delete(ev.pointerId);
      if (stage.hasPointerCapture(ev.pointerId)) stage.releasePointerCapture(ev.pointerId);
      suppressClick = gesture.moved || gesture.multi || ev.type !== "pointerup";
      if (pointers.size) { gesture.last = [...pointers.values()][0]; return; }
      const dx = ev.clientX - gesture.start.x, dy = ev.clientY - gesture.start.y;
      if (ev.type === "pointerup" && !gesture.multi) {
        if (!gesture.zoomed && ev.pointerType === "touch" && Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.25) {
          select(index + (dx < 0 ? 1 : -1));
        } else if (!gesture.moved && gesture.image && ev.pointerType === "touch") {
          const now = performance.now();
          if (lastTap && now - lastTap.time < 300 && Math.hypot(ev.clientX - lastTap.x, ev.clientY - lastTap.y) < 24) {
            zoom(scale > 1 ? 1 : 2.5, ev.clientX, ev.clientY); lastTap = null;
          } else lastTap = { ...point(ev), time: now };
        }
      }
      gesture = null;
    };
    on(stage, "pointerup", release);
    on(stage, "pointercancel", release);
    on(stage, "lostpointercapture", release);
    on(lightbox, "click", ev => {
      if (suppressClick) { suppressClick = false; return; }
      // Pointer capture retargets image clicks to the stage. Hit-test the image
      // rectangle so a tap on the picture never dismisses the viewer.
      const r = img.getBoundingClientRect();
      const onImage = !img.hidden && ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
      if ((ev.target === lightbox || ev.target === stage) && !onImage) closeShots();
    });
  }

  function closeShots() {
    if (!shots) return;
    const { events, trigger, scroll } = shots;
    shots = null;
    events.abort();
    lightbox.close(); lightbox.hidden = true; lightbox.replaceChildren();
    if (trigger && trigger.isConnected) trigger.focus({ preventScroll: true });
    else input.focus({ preventScroll: true });
    thread.scrollLeft = scroll.left; thread.scrollTop = scroll.top;
  }

  // An empty single chat has no welcome card: its cat is invited to say hello
  // in its own words (greetings, placeGreeting) and the real reply is the
  // chat's first message.
  const EMPTY_REPLY = "这次没有收到回复，请再试一次。";

  // The composer keeps the textarea's contract (plain text only, Enter sends,
  // Shift+Enter breaks a line, drafts and pasted pictures behave the same) but
  // renders as a contenteditable so http(s) URLs in the draft become links.
  const COMPOSER_MAX = 16000;
  // The body is an ASCII whitelist, aligned with the bubble pattern but
  // tighter: prose glued to the address (https://x.y这个) stops the link where
  // the address really ends instead of swallowing the sentence.
  const composerURL = /https?:\/\/[[A-Za-z0-9\-._~:?#@!$&()*+,;=%/\]]+/g;

  // Only http(s) counts as an address: the href comes from parsing the text,
  // so a javascript: or data: URL can never become a link.
  function composerSafeHref(url) {
    try {
      const parsed = new URL(url);
      return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : "";
    } catch (e) {
      return "";
    }
  }

  // Trailing punctuation stays prose: a URL before ,.)… must not eat it.
  function composerURLStop(url) {
    while (url.length > 2 && /[.,;:!?)\]}]$/.test(url)) url = url.slice(0, -1);
    return url;
  }

  function composerLinkNode(url, href) {
    const a = document.createElement("a");
    a.href = href;
    a.textContent = url; // never innerHTML: the draft is untrusted text
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    return linkIcon(a);
  }

  // A colored span that keeps its source characters: draft Markdown is
  // highlighted, never rendered into final layout (not WYSIWYG).
  function composerSpan(cls, text) {
    const s = document.createElement("span");
    s.className = cls;
    s.textContent = text; // never innerHTML: the draft is untrusted text
    return s;
  }

  // Inline draft tokens, leftmost first: code spans, [text](url) links, bold,
  // italic, then the bare composerURL addresses. Code spans win over URL
  // inside backticks; math is a bubble-side thing and stays plain here.
  const composerMD = new RegExp(
    "(`[^`\\n]+`)" +
    "|(\\[[^\\]\\n]*\\]\\(https?://[^\\s)\\n]+\\))" +
    "|(\\*\\*[^*\\n]+\\*\\*)" +
    "|(\\*[^*\\n]+\\*)" +
    "|" + composerURL.source,
  "g");

  function composerInline(out, text) {
    let last = 0;
    for (const m of text.matchAll(composerMD)) {
      if (m.index > last) out.push(document.createTextNode(text.slice(last, m.index)));
      const tok = m[0];
      if (m[1] != null) { // `code`
        out.push(composerSpan("md-code", tok));
      } else if (m[2] != null) { // [text](url)
        const url = tok.slice(tok.indexOf("](") + 2, -1);
        const href = composerSafeHref(url);
        out.push(href ? composerLinkNode(tok, href) : document.createTextNode(tok));
      } else if (m[3] != null) { // **bold**
        out.push(composerSpan("md-bold", tok));
      } else if (m[4] != null) { // *italic*
        out.push(composerSpan("md-italic", tok));
      } else { // bare http(s) address, same rules as before
        const url = composerURLStop(tok);
        if (!url) continue;
        const href = composerSafeHref(url);
        if (href) {
          out.push(composerLinkNode(url, href));
          // Punctuation trimmed off the address stays prose.
          if (url.length < tok.length) out.push(document.createTextNode(tok.slice(url.length)));
        } else {
          out.push(document.createTextNode(tok));
        }
      }
      last = m.index + tok.length;
    }
    if (last < text.length) out.push(document.createTextNode(text.slice(last)));
  }

  // The draft split into text nodes, links and colored spans. Line starts get
  // their heading/list marker first (so `* item` is a list dot, not italic);
  // anything that is not a usable http(s) address stays plain text.
  function composerNodes(text) {
    const out = [];
    const lines = String(text).split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (i) out.push(document.createTextNode("\n"));
      let rest = lines[i];
      const h = /^#{1,3}(?=\s)/.exec(rest);
      if (h) {
        out.push(composerSpan("md-heading", h[0]));
        rest = rest.slice(h[0].length);
      } else {
        const li = /^[-*](?=\s)/.exec(rest);
        if (li) {
          out.push(composerSpan("md-list", li[0]));
          rest = rest.slice(li[0].length);
        }
      }
      composerInline(out, rest);
    }
    return out;
  }

  // The editor's plain text: <br> and block edges both count as a newline, so
  // typing, Enter and paste all round-trip through the same string.
  function composerText(root = input) {
    let out = "";
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 3) { out += child.nodeValue; continue; }
        if (child.nodeType !== 1) continue;
        if (child.tagName === "BR") { out += "\n"; continue; }
        walk(child);
        if (child.tagName === "DIV" || child.tagName === "P") out += "\n";
      }
    };
    walk(root);
    return out;
  }

  function composerOffsetOf(root, node, offset) {
    let total = 0;
    const walk = (cur) => {
      if (cur.nodeType === 3) {
        total += cur === node ? offset : cur.nodeValue.length;
        return cur === node;
      }
      // An element boundary (including root) counts children, not characters.
      // Stop before that child; walking all of root used to mean "draft end".
      for (let i = 0; i < cur.childNodes.length; i++) {
        if (cur === node && i === offset) return true;
        if (walk(cur.childNodes[i])) return true;
      }
      if (cur === node) return true;
      if (cur !== root && (cur.tagName === "BR" || cur.tagName === "DIV" || cur.tagName === "P")) total++;
      return false;
    };
    walk(root);
    return total;
  }

  // The caret as a plain-text offset, or null when it is outside the editor.
  function composerCaret() {
    const sel = getSelection();
    if (!sel || !sel.rangeCount) return null;
    const r = sel.getRangeAt(0);
    if (!input.contains(r.startContainer)) return null;
    return composerOffsetOf(input, r.startContainer, r.startOffset);
  }

  function composerCaretTo(want) {
    const sel = getSelection();
    if (!sel) return;
    let remaining = Math.max(0, want);
    let spot = null;
    let lastText = null;
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (spot) return;
        if (child.nodeType === 3) {
          lastText = child;
          if (remaining <= child.nodeValue.length) { spot = [child, Math.max(0, remaining)]; return; }
          remaining -= child.nodeValue.length;
        } else if (child.nodeType === 1) {
          if (child.tagName === "BR") { remaining -= 1; continue; }
          walk(child);
          if (!spot && (child.tagName === "DIV" || child.tagName === "P")) remaining -= 1;
        }
      }
    };
    walk(input);
    const range = document.createRange();
    if (spot) range.setStart(spot[0], spot[1]);
    else if (lastText) range.setStart(lastText, lastText.nodeValue.length);
    else range.setStart(input, 0);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function composerRefreshHeight() {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 140) + "px";
  }

  // Renders the draft. No cap here: truncating after the fact silently eats
  // existing characters whenever the edit landed before the end, so the old
  // textarea's maxlength lives at the edit entry instead (see below).
  function renderComposer(text) {
    const nodes = composerNodes(text);
    const changed = nodes.length !== input.childNodes.length ||
      nodes.some((node, i) => !node.isEqualNode(input.childNodes[i]));
    // Ordinary typing already has the right DOM. Leave its native selection
    // alone; only replace nodes when highlighting or normalization needs it.
    if (changed) input.replaceChildren(...nodes);
    composerTextCache = text;
    return changed;
  }

  // Programmatic draft writes (fill, restore, refill, send): like assigning
  // the old textarea's value they start a fresh undo history.
  function composerSet(text) {
    renderComposer(text);
    composerHistory.stack = [{ text: composerTextCache, caret: Infinity }];
    composerHistory.index = 0;
  }

  // Undo/redo is ours, one step per accepted edit: the native history would
  // try to restore nodes that every re-render has long replaced. Keys are
  // handled in the keydown/beforeinput listeners further down.
  const composerHistory = { stack: [], index: -1, limit: 200 };
  function composerRecord(before, text, caret) {
    const h = composerHistory;
    if (!h.stack.length) { h.stack.push({ text: before, caret: Infinity }); h.index = 0; }
    if (h.stack[h.index].text === text) return;
    h.stack.length = h.index + 1; // a new edit abandons the redo tail
    h.stack.push({ text, caret: caret === null ? Infinity : caret });
    if (h.stack.length > h.limit) h.stack.shift();
    h.index = h.stack.length - 1;
  }
  function composerApply(entry) {
    renderComposer(entry.text);
    composerRefreshHeight();
    composerCaretTo(entry.caret);
    syncComposer();
  }
  function composerUndo() {
    const h = composerHistory;
    if (h.index <= 0) return;
    h.index--;
    composerApply(h.stack[h.index]);
  }
  function composerRedo() {
    const h = composerHistory;
    if (h.index >= h.stack.length - 1) return;
    h.index++;
    composerApply(h.stack[h.index]);
  }

  // Rewrites the draft's DOM only when its text changed, keeping the caret at
  // the same spot, so typing beside a link never jumps the cursor. This is the
  // edit entry, so the maxlength rule lives here: an edit that would push the
  // draft past COMPOSER_MAX is refused whole — the old textarea never accepted
  // the new characters by silently deleting older ones at the end.
  function refreshComposerLinks() {
    if (composerComposing) return;
    const text = composerText(input);
    if (text === composerTextCache) return;
    if (text.length > COMPOSER_MAX) {
      renderComposer(composerTextCache);
      composerRefreshHeight();
      composerCaretTo(composerEditCaret === null ? Infinity : composerEditCaret);
      return;
    }
    const before = composerTextCache;
    const caret = composerCaret();
    if (renderComposer(text) && caret !== null) composerCaretTo(caret);
    composerRecord(before, text, caret);
  }

  // One profile request per bot at a time: refreshWork and loadPanel share a
  // request still in flight instead of fetching the same profile twice.
  // A Map, so names like "constructor" are not mistaken for entries.
  const profileRequests = new Map();
  function fetchBotProfile(name) {
    const live = profileRequests.get(name);
    if (live && !live.done) return live.request;
    const entry = { done: false };
    entry.request = api("/xbot-api/bots/" + encodeURIComponent(name)).finally(() => { entry.done = true; });
    profileRequests.set(name, entry);
    return entry.request;
  }
  // A change made here to a cat (编辑资料, its face, its Agent, 置顶, a run
  // stopped, 改回默认设置; item 78): a read of its profile sent before it is
  // never joined again, so the next read is sent after the change.
  function forgetBotProfile(name) {
    profileRequests.delete(name);
  }
  // Whether a read fetchBotProfile handed out is still the cat's own: not once
  // a change made here since (forgetBotProfile) makes its answer one from before it.
  function profileCurrent(name, request) {
    const live = profileRequests.get(name);
    return !!live && live.request === request;
  }

  function doodle(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const wide = name === "devices" || name === "offline";
    const height = name === "devices" ? 110 : 120;
    for (const [k, v] of Object.entries({class: "doodle", width: wide ? 220 : 200, height, viewBox: "0 0 " + (wide ? 220 : 200) + " " + height, fill: "none", stroke: "currentColor", "stroke-width": 1.5, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true"})) svg.setAttribute(k, v);
    const use = document.createElementNS(svg.namespaceURI, "use");
    use.setAttribute("href", "#doodle-" + name);
    svg.append(use);
    return svg;
  }

  // face: an explicit paint (a group's groupFace); otherwise who's bot face.
  // Single chats never use it: an empty one shows at most its greeting line.
  function emptyState(heading, line, who, face) {
    const box = el("div", "empty");
    if (face) box.append(avatar(who, face, "lg"));
    else if (who) box.append(avatar(who, paintOf(who), "lg"));
    box.append(el("h2", "", heading), el("p", "", line));
    return box;
  }

  function toolSummary(call) {
    let args = {};
    try { args = JSON.parse((call.function && call.function.arguments) || "{}"); } catch (e) {}
    const name = (call.function && call.function.name) || "tool";
    const bits = [];
    for (const key of Object.keys(args)) {
      const v = args[key];
      if (typeof v === "string" && v) bits.push(v.length > 80 ? v.slice(0, 80) + "…" : v);
    }
    return { name: name, args: args, line: bits.join(" · ") };
  }

  function peerPhrase(name, args, who) {
    const text = clip(args.text || args.prompt || "", 72);
    const from = niceName(who) || "猫猫";
    if (name === "message_bot") {
      const to = args.bot || args.to || "";
      // The other bot's name, never the text: the exchange view has it.
      if (to) return { text: "", peer: to, sent: true };
      return { text: from + " 发给了另一只猫猫", peer: "" };
    }
    if (name === "post_group") {
      const g = args.name || args.id || "群";
      return { text: from + " 发到 " + niceName(g) + (text ? " · " + text : ""), peer: "" };
    }
    if (name === "create_group") return { text: from + " 建了群" + (args.name ? " · " + niceName(args.name) : ""), peer: "" };
    if (name === "fork_bot") return { text: from + " 复刻出 " + niceName(args.name || "新猫猫"), peer: "" };
    return null;
  }

  function toolIconName(name) {
    return /shell|bash|exec|terminal/i.test(name || "") ? "terminal" : "wrench";
  }

  function closeToolPop() {
    const pop = document.querySelector(".tool-pop");
    if (pop) pop.remove();
    document.querySelectorAll(".card.open").forEach((node) => node.classList.remove("open"));
  }

  function openToolPop(anchor, text) {
    closeToolPop();
    const pop = el("div", "pop tool-pop");
    const pre = document.createElement("pre");
    pre.textContent = text;
    pop.append(pre);
    document.body.append(pop);
    const r = anchor.getBoundingClientRect();
    const width = Math.min(420, window.innerWidth - 24);
    let left = r.left;
    if (left + width > window.innerWidth - 12) left = window.innerWidth - 12 - width;
    if (left < 12) left = 12;
    pop.style.width = width + "px";
    pop.style.left = left + "px";
    let top = r.bottom + 6;
    if (top + 180 > window.innerHeight) top = Math.max(12, r.top - 186);
    pop.style.top = top + "px";
    anchor.classList.add("open");
  }

  function toolShell(name, line, resultText) {
    const card = el("button", "card");
    card.type = "button";
    const head = el("span", "card-head");
    const well = el("span", "card-icon");
    well.append(icon(toolIconName(name)));
    const text = el("span", "card-copy");
    text.append(el("div", "card-title", name || "tool"));
    if (line) text.append(el("div", "card-sub", line));
    head.append(well, text);
    if (resultText) head.append(icon("chevron", "chev"));
    card.append(head);
    if (!resultText) card.disabled = true;
    else {
      card.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (card.classList.contains("open")) closeToolPop();
        else openToolPop(card, resultText);
      });
    }
    return card;
  }

  const messageContents = new WeakMap();
  let messageMenu = null;
  let messageTarget = null;
  let messagePress = null;
  let copyReceipt = null;

  function messageMenuPosition(x, y, width, height, viewportWidth, viewportHeight) {
    return {
      left: Math.max(8, Math.min(x + width > viewportWidth - 8 ? x - width : x, viewportWidth - width - 8)),
      top: Math.max(8, Math.min(y + height > viewportHeight - 8 ? y - height : y, viewportHeight - height - 8)),
    };
  }

  function mobileMessageMenuPosition(rect, width, height, viewportWidth, viewportHeight, right, headerBottom) {
    const left = Math.max(8, Math.min(right ? rect.right - width : rect.left, viewportWidth - width - 8));
    const above = rect.top - height - 8;
    return {left, top: above >= headerBottom + 8 ? above : rect.bottom + 8};
  }

  // Sample the spring's timing once. Normalize its small overshoot so the
  // requested .92 start and 3% peak can coexist with the shared Bezier curve.
  function popoverSpringFrames(easing, start, overshoot) {
    const [x1, y1, x2, y2] = easing.match(/[\d.]+/g).map(Number);
    const cubic = (a, b, t) => 3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t ** 2 * b + t ** 3;
    const samples = Array.from({length: 61}, (_, i) => ({offset: cubic(x1, x2, i / 60), progress: cubic(y1, y2, i / 60)}));
    const peak = Math.max(...samples.map(s => s.progress));
    return samples.map(({offset, progress}) => ({offset,
      opacity: Math.min(1, Math.max(0, progress)),
      transform: "scale(" + (progress <= 1 ? start + (1 - start) * progress : 1 + overshoot * (progress - 1) / (peak - 1)) + ")",
    }));
  }

  function animateMessageMenu(menu) {
    const style = getComputedStyle(menu), reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const duration = parseFloat(style.getPropertyValue(reduced ? "--dur-motion-reduced" : "--dur-pop"));
    const easing = style.getPropertyValue("--ease-spring").trim();
    const frames = reduced ? [{opacity: 0}, {opacity: 1}] : popoverSpringFrames(easing,
      Number(style.getPropertyValue("--pop-scale-start")), Number(style.getPropertyValue("--pop-scale-overshoot")));
    menu.animate(frames, {duration, fill: "both"});
  }

  const bubbleMotions = new WeakMap();
  function bubbleTargetMotion(style, mobile) {
    const press = mobile ? 0 : parseFloat(style.getPropertyValue("--dur-bubble-press"));
    const spring = parseFloat(style.getPropertyValue("--dur-bubble-spring"));
    const duration = press + spring;
    const from = Number(style.getPropertyValue(mobile ? "--press-scale" : "--bubble-press-scale"));
    const frames = popoverSpringFrames(style.getPropertyValue("--ease-spring"), from,
      Number(style.getPropertyValue("--bubble-spring-overshoot"))).map(f => ({offset: (press + f.offset * spring) / duration, transform: f.transform}));
    if (press) frames.unshift({offset: 0, transform: "scale(1)", easing: "ease-out"});
    return {frames, duration};
  }

  function animateBubbleTarget(bubble, mobile) {
    bubbleMotions.get(bubble)?.cancel();
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const motion = bubbleTargetMotion(getComputedStyle(bubble), mobile);
    bubbleMotions.set(bubble, bubble.animate(motion.frames, {duration: motion.duration}));
  }

  function closeMessageMenu() {
    if (messageMenu) {
      const menu = messageMenu, style = getComputedStyle(menu);
      menu.style.transform = style.transform;
      menu.style.setProperty("--leave-opacity", style.opacity);
      for (const animation of menu.getAnimations()) animation.cancel();
      menu.classList.replace("message-menu", "message-menu-leaving");
      menu.setAttribute("aria-hidden", "true"); menu.inert = true;
      menu.addEventListener("animationend", () => menu.remove(), {once: true});
    }
    messageTarget?.classList.remove("message-target");
    messageTarget = null;
    document.documentElement.classList.remove("message-menu-open");
    messageMenu = null;
    if (messagePress) {
      clearTimeout(messagePress.timer);
      messagePress.bubble.classList.remove("message-press");
    }
    messagePress = null;
  }

  function bindMessageMenu(row, m, text) {
    messageContents.set(row, {message: m, text});
    row.tabIndex = 0;
  }

  function messageAt(target) {
    if (target.closest(".code-block, pre")) return null;
    const bubble = target.closest(".bubble, .bot-bubble");
    const data = bubble && messageContents.get(bubble.closest(".msg"));
    return data ? {bubble, ...data} : null;
  }

  function showMessageMenu(data, x, y, mobile) {
    const pressed = mobile && messagePress?.bubble;
    closePops();
    copyReceipt?.remove();
    const selection = window.getSelection();
    const selected = selection && data.bubble.contains(selection.anchorNode) && data.bubble.contains(selection.focusNode) ? selection.toString() : "";
    if (mobile) selection?.removeAllRanges();
    const menu = el("div", "message-menu-surface message-menu");
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "消息操作");
    // On a cat's words, the five emoji over the rows (chat-reactions.js).
    const strip = reactions.strip(data.message, data.text, closeMessageMenu);
    if (strip) menu.append(strip);
    const items = [
      {label: "回复", glyph: "reply", run: () => armQuote(data.message.seq, previewText(data.message), quoteCat(data.message))},
      {label: "复制", glyph: "copy", run: async () => {
        if (!await copyText(selected || data.text)) { setStatus("复制失败，请再试一次"); return; }
        if (!mobile) return;
        const receipt = el("div", "message-copy-receipt", "已复制");
        receipt.setAttribute("role", "status");
        document.body.append(receipt);
        const r = data.bubble.getBoundingClientRect();
        receipt.style.left = Math.max(8, Math.min(r.left + (r.width - receipt.offsetWidth) / 2, innerWidth - receipt.offsetWidth - 8)) + "px";
        receipt.style.top = Math.max(8, r.top - receipt.offsetHeight - 8) + "px";
        copyReceipt = receipt;
        setTimeout(() => { receipt.remove(); if (copyReceipt === receipt) copyReceipt = null; }, 1500);
      }},
    ];
    for (const item of items) {
      if (item.label === "回复" && !reactionRules.canReply(data.message, !!state.peer)) continue;
      const button = el("button", "menu-row");
      button.type = "button";
      button.setAttribute("role", "menuitem");
      button.append(icon(item.glyph), el("span", "", item.label));
      button.addEventListener("click", () => { closeMessageMenu(); item.run(); });
      menu.append(button);
    }
    document.body.append(menu);
    // Measure the resting box, then rebound the pressed portrait to it.
    if (pressed) pressed.style.transition = "none";
    const r = data.bubble.getBoundingClientRect();
    if (pressed) pressed.style.removeProperty("transition");
    const headerBottom = document.querySelector(".chat > .top")?.getBoundingClientRect().bottom || 0;
    const position = mobile
      ? mobileMessageMenuPosition(r, menu.offsetWidth, menu.offsetHeight, innerWidth, innerHeight, data.bubble.closest(".msg").classList.contains("user"), headerBottom)
      : messageMenuPosition(x, y, menu.offsetWidth, menu.offsetHeight, innerWidth, innerHeight);
    menu.style.left = position.left + "px";
    menu.style.top = position.top + "px";
    menu.style.transformOrigin = mobile
      ? (data.bubble.closest(".msg").classList.contains("user") ? "100% " : "0% ") + (position.top < r.top ? "100%" : "0%")
      : Math.max(0, Math.min(menu.offsetWidth, x - position.left)) + "px " + Math.max(0, Math.min(menu.offsetHeight, y - position.top)) + "px";
    animateMessageMenu(menu);
    menu.classList.add("placed");
    messageMenu = menu;
    messageTarget = data.bubble;
    messageTarget.classList.add("message-target");
    animateBubbleTarget(messageTarget, mobile);
    document.documentElement.classList.add("message-menu-open");
    // Focus starts on the first row (回复), not on an emoji a stray Enter would send.
    (menu.querySelector("button.menu-row:not(:disabled)") || menu.querySelector("button:not(:disabled)"))?.focus({preventScroll: true});
  }

  thread.addEventListener("keydown", ev => {
    if (ev.key !== "ContextMenu" && !(ev.key === "F10" && ev.shiftKey)) return;
    if (ev.target.closest(".code-block, pre")) return;
    const row = ev.target.closest(".msg"), data = row && messageContents.get(row);
    const bubble = row?.querySelector(".bubble, .bot-bubble");
    if (!data || !bubble) return;
    ev.preventDefault(); ev.stopPropagation();
    const r = bubble.getBoundingClientRect();
    showMessageMenu({bubble, ...data}, r.left + r.width / 2, r.top + r.height / 2, false);
  });
  thread.addEventListener("contextmenu", (ev) => {
    const data = messageAt(ev.target);
    if (!data) return; // Code blocks keep the browser's own menu.
    ev.preventDefault();
    if (!matchMedia("(hover: none)").matches) showMessageMenu(data, ev.clientX, ev.clientY, false);
  });
  thread.addEventListener("pointerdown", (ev) => {
    if (ev.pointerType !== "touch" || !matchMedia("(hover: none)").matches) return;
    const data = messageAt(ev.target);
    if (!data) return;
    closeMessageMenu();
    data.bubble.classList.add("message-press");
    messagePress = {bubble: data.bubble, x: ev.clientX, y: ev.clientY, timer: setTimeout(() => showMessageMenu(data, ev.clientX, ev.clientY, true), 500)};
  });
  thread.addEventListener("pointermove", (ev) => {
    if (messagePress && Math.hypot(ev.clientX - messagePress.x, ev.clientY - messagePress.y) > 8) closeMessageMenu();
  });
  for (const event of ["pointerup", "pointercancel"]) thread.addEventListener(event, () => {
    if (messagePress) { clearTimeout(messagePress.timer); messagePress.bubble.classList.remove("message-press"); }
    messagePress = null;
  });
  document.addEventListener("pointerdown", ev => {
    if (messageMenu && !messageMenu.contains(ev.target)) closeMessageMenu();
  }, true);
  document.addEventListener("scroll", closeMessageMenu, true);
  window.addEventListener("resize", closeMessageMenu);
  document.addEventListener("keydown", ev => {
    if (!messageMenu) return;
    if (!["Escape", "ArrowDown", "ArrowUp", "Enter"].includes(ev.key)) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (ev.key === "Escape") { closeMessageMenu(); return; }
    const buttons = [...messageMenu.querySelectorAll("button:not(:disabled)")];
    const i = buttons.indexOf(document.activeElement);
    if (ev.key === "Enter") { buttons[Math.max(0, i)]?.click(); return; }
    buttons[(i + (ev.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length]?.focus();
  }, true);

  function systemLine(text, who, peer) {
    const row = el(peer ? "button" : "div", "sysline" + (peer ? " link" : ""));
    setTip(row, text);
    if (peer) {
      row.type = "button";
      row.dataset.peer = peer;
      row.addEventListener("click", () => openPeer(state.sel && state.sel.id, peer));
    }
    if (who) row.append(avatar(who, paintOf(who), "xs"));
    row.append(el("span", "label", text));
    return row;
  }

  // "writer@MacBook" is the bot writer on the paired device MacBook; a bot
  // on this computer has no device. Bot names never contain "@".
  function splitPeer(name) {
    const raw = String(name || "");
    const cut = raw.indexOf("@");
    return cut < 0 ? { bot: raw, device: "" } : { bot: raw.slice(0, cut), device: raw.slice(cut + 1) };
  }

  // Bot-to-bot traffic in the owner's chat: one centered gray line per run of
  // events with the same peer, never the other bot's text. A run ends at the
  // owner's message or a bot reply to the owner (any other row), so only the
  // trailing event lines can take another event.
  function peerMergeIndex(tail, peer) {
    for (let i = tail.length - 1; i >= 0; i--) if (tail[i] === peer) return i;
    return -1;
  }

  // The words around the peer's name for a run: sent, received, and bounced
  // counts. One message keeps its own wording; more say how many.
  function peerEventWords(g) {
    const total = g.sent + g.received;
    const lost = g.bounced ? g.bounced + " 条没送到" : "";
    if (total > 1) return { lead: "和", tail: "往来了 " + total + " 条消息", lost: lost };
    if (g.sent) return { lead: "已发消息给", tail: "", lost: lost };
    if (g.received) return { lead: "收到", tail: "的消息", lost: lost };
    return { lead: "发给", tail: "的消息没送到", lost: "" };
  }

  function paintPeerEvent(row) {
    const g = row._peer;
    const who = splitPeer(g.peer);
    const words = peerEventWords(g);
    const device = g.device || who.device;
    const name = el("span", "peer-event-name", niceName(who.bot) + (device ? " · " + device : ""));
    row.replaceChildren(el("span", "", words.lead), peerAvatar({ bot: who.bot, device: device }, "xs"), name);
    if (words.tail) row.append(el("span", "", words.tail));
    // The dot is its own flex item, so the row's gap puts an even space on both
    // sides; a space typed after it came out too thin next to the CJK text.
    if (words.lost) row.append(el("span", "peer-event-dot", " · "), el("span", "", words.lost));
    row.dataset.count = String(g.sent + g.received);
  }

  // Adds one event (kind sent, received or bounce) to the run it belongs to,
  // or starts a line at the end of container. device is the paired device's
  // display label when the transcript row has one (m.relay.device).
  function addPeerEvent(container, kind, peer, ts, device) {
    const tail = [];
    for (let n = container.lastElementChild; n && n._peer; n = n.previousElementSibling) tail.unshift(n);
    const at = peerMergeIndex(tail.map((n) => n._peer.peer), peer);
    let row = at < 0 ? null : tail[at];
    if (!row) {
      row = el("button", "sysline link peer-event");
      row.type = "button";
      row.dataset.peer = peer;
      row._peer = { peer: peer, sent: 0, received: 0, bounced: 0, first: ts || "" };
      row.addEventListener("click", () => openPeer(state.sel && state.sel.id, peer, row._peer.first));
      setTip(row, "查看往来");
      container.append(row);
    }
    if (device) row._peer.device = device;
    if (kind === "sent") row._peer.sent++;
    else if (kind === "received") row._peer.received++;
    else row._peer.bounced++;
    paintPeerEvent(row);
    return row;
  }

  // A remote bounce the outbox or the peer wrote back into the sender's inbox.
  function bounceTarget(parsed) {
    if (parsed.source !== "remote") return "";
    const m = /^message to (\S+@\S+?) was not delivered\b/.exec(parsed.text || "");
    return m ? m[1] : "";
  }

  function optionBadge(letter, ghost) {
    const badge = el("span", "opt-badge" + (ghost ? " ghost" : ""));
    if (ghost) badge.append(rawSvg(PENCIL_PATH, 14, 2.2));
    else badge.textContent = letter;
    return badge;
  }

  function optionCards(info, picked, question, choose = sendText, selected = null) {
    const card = el("div", "ask" + (picked != null ? " done" : ""));
    card.setAttribute("role", "radiogroup");
    if (question) card.setAttribute("aria-label", question);
    const opts = Array.isArray(info.args.options) ? info.args.options : [];
    const rows = [];
    let chosen = -1;
    opts.forEach((raw, i) => {
      let label = String(raw);
      let recommend = label === info.args.recommended;
      if (picked != null && chosen < 0 && (picked === label || picked === String(raw))) chosen = i;
      rows.push({ label: label, recommend: recommend });
    });
    if (question) card.append(el("p", "ask-q", question));
    if (picked != null) {
      const row = el("div", "ask-chosen");
      if (chosen >= 0) row.append(optionBadge(String.fromCharCode(65 + chosen)));
      else row.append(optionBadge("", true));
      row.append(el("span", "opt-t", chosen >= 0 ? rows[chosen].label : picked));
      const check = el("span", "ask-check");
      check.append(rawSvg(CHECK_PATH, 18, 2.4));
      row.append(check);
      card.append(row);
      return card;
    }
    const list = el("ul", "ask-opts");
    rows.forEach((row, i) => {
      const letter = String.fromCharCode(65 + i);
      const li = el("li", "ask-opt" + (row.recommend ? " recommend" : ""));
      li.tabIndex = 0;
      li.setAttribute("role", "radio");
      li.setAttribute("aria-checked", String(row.label === selected));
      li.append(optionBadge(letter), el("span", "opt-t", row.label));
      if (row.recommend) li.append(el("span", "opt-recommend", "推荐"));
      if (row.label === selected) li.append(rawSvg(CHECK_PATH, 16, 2.4));
      li.append(el("span", "opt-kbd", letter));
      li.addEventListener("click", () => choose(row.label));
      list.append(li);
    });
    const other = el("li", "ask-opt other");
    const field = document.createElement("input");
    field.placeholder = "其他…";
    field.setAttribute("aria-label", "其他");
    field.maxLength = 2000;
    const send = el("button", "ask-send");
    send.type = "button";
    send.setAttribute("aria-label", "发送");
    send.append(rawSvg(SEND_PATH, 14, 2.4));
    const submit = () => {
      const text = field.value.trim();
      if (text) sendText(text);
    };
    send.addEventListener("click", submit);
    field.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" || ev.isComposing || ev.keyCode === 229) return;
      ev.preventDefault();
      submit();
    });
    field.addEventListener("input", () => other.classList.toggle("typing", !!field.value.trim()));
    other.append(optionBadge("", true), field, send);
    list.append(other);
    card.addEventListener("keydown", (ev) => {
      if (ev.target.tagName === "INPUT") return;
      const items = Array.from(list.querySelectorAll(".ask-opt:not(.other)"));
      const i = items.indexOf(document.activeElement);
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        ev.preventDefault();
        const n = (i + (ev.key === "ArrowDown" ? 1 : items.length - 1)) % items.length;
        items[n].focus();
      } else if (ev.key === "Enter" || ev.key === " ") {
        if (i >= 0) { ev.preventDefault(); choose(rows[i].label); }
      } else if (/^[a-zA-Z]$/.test(ev.key)) {
        const hit = items.find((x) => x.querySelector(".opt-badge").textContent === ev.key.toUpperCase());
        if (hit) hit.focus();
      }
    });
    card.append(list);
    return card;
  }

  // Assistant image markup is a workspace artifact, not a bubble attachment.
  // Strip before link parsing (which otherwise leaves !alt). Protect source
  // examples and TeX; an incomplete image consumes only its own line.
  function stripBotImages(text) {
    const src = String(text || "");
    const tokens = /```[\s\S]*?(?:```|$)|`[^`\n]*(?:`|$)|\$\$[\s\S]*?(?:\$\$|$)|\$[^\s$][^$\n]*\$|\\[^\n]|\[(?:\\.|[^\]\\\n])*\]\((?:\\.|[^)\\\n])*\)|!\[/g;
    let out = "", last = 0, m;
    while ((m = tokens.exec(src))) {
      out += src.slice(last, m.index);
      if (m[0] !== "![") { out += m[0]; last = tokens.lastIndex; continue; }
      let i = tokens.lastIndex, depth = 1;
      const lineEnd = src.indexOf("\n", i), stop = lineEnd < 0 ? src.length : lineEnd;
      // A completed multiline alt is one image. An unfinished alt removes
      // only the first line, so later ordinary prose cannot disappear.
      for (; i < src.length && !src.startsWith("\n\n", i) && !src.startsWith("![", i) && depth; i++) {
        if (src[i] === "\\" && i + 1 < src.length && src[i + 1] !== "\n") i++;
        else if (src[i] === "[") depth++;
        else if (src[i] === "]") depth--;
      }
      if (depth || (i > stop && src[i] !== "(" && src[i] !== "[")) i = stop;
      // Complete image destinations may contain balanced parentheses. A
      // reference-style image is removed too, without consuming later prose.
      if (!depth && (src[i] === "(" || src[i] === "[")) {
        const open = src[i++], close = open === "(" ? ")" : "]";
        depth = 1;
        let quote = "";
        for (; i < src.length && src[i] !== "\n" && depth; i++) {
          if (src[i] === "\\" && i + 1 < src.length && src[i + 1] !== "\n") i++;
          else if (quote) { if (src[i] === quote) quote = ""; }
          else if (open === "(" && /["']/.test(src[i]) && /\s/.test(src[i - 1])) quote = src[i];
          else if (src[i] === open) depth++;
          else if (src[i] === close) depth--;
        }
      }
      last = tokens.lastIndex = i;
    }
    return out + src.slice(last);
  }

  function appendBotContent(parent, text) {
    const bubble = el("div", "prose bot-bubble");
    appendMarkdown(bubble, stripBotImages(text));
    parent.append(bubble);
  }

  function addBubbleTime(row, time) {
    const body = row.querySelector(".bubble-col, .body");
    if (body && time) {
      body.append(el("span", "ht", clockTime(time)));
    }
  }

  function timeDivider(previous, time, now = new Date()) {
    const current = new Date(time);
    if (!Number.isFinite(current.getTime())) return "";
    const prev = new Date(previous);
    if (Number.isFinite(prev.getTime()) && prev.toDateString() === current.toDateString() && current - prev < 30 * 60000) return "";
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    // Older days read like the sidebar's times: 11月3日, with the year only when it is not this year.
    const date = (current.getFullYear() === now.getFullYear() ? "" : current.getFullYear() + "年") + (current.getMonth() + 1) + "月" + current.getDate() + "日";
    const day = current.toDateString() === now.toDateString() ? "今天" : current.toDateString() === yesterday.toDateString() ? "昨天" : date;
    return day + " " + clockTime(time);
  }

  // The rows that take part in the time dividers: messages, run lines, and the
  // quiet notice lines (chat-cards.js: a reminder that came due, a receipt, a
  // refusal), so a notice that opens a new stretch of time comes after its
  // divider, and the reply that follows it shares that divider.
  const TIMED_ROWS = [".msg[data-time]", ".routine-line[data-time]", ".ck-notice[data-time]"];

  // Time only moves on: a reply drawn under a follow-up it took in began
  // before that message (chat-live-rules.js order()), so the rows on screen
  // are not always in time order. The latest time so far is what the next
  // row is measured against; an earlier one opens no divider and does not
  // move it back.
  function laterTime(a, b) {
    return Date.parse(a) > Date.parse(b) ? a : b;
  }

  function addTimeDivider(inner, row, previous) {
    const last = previous || Array.from(inner.querySelectorAll(TIMED_ROWS.join(", ")), (n) => n.dataset.time).reduce(laterTime, undefined);
    const label = timeDivider(last, row.dataset.time);
    if (label) inner.append(el("div", "tdiv", label));
  }

  // Single and group chats alike.
  function addTimeDividers(inner) {
    let previous;
    for (const row of inner.querySelectorAll(TIMED_ROWS.map((s) => ":scope > " + s).join(", "))) {
      const earlier = Date.parse(row.dataset.time) < Date.parse(previous);
      const label = row.dataset.timed || earlier ? "" : timeDivider(previous, row.dataset.time);
      if (label) row.before(el("div", "tdiv", label));
      previous = laterTime(previous, row.dataset.time);
    }
  }

  function appendRich(parent, text) {
    const src = String(text || "");
    const re = /```([^\n`]*)\n?([\s\S]*?)```/g;
    let last = 0;
    let match;
    const addText = (chunk) => {
      const pulled = pullImages(chunk);
      if (pulled.text) {
        const prose = el("div", "prose");
        appendMarkdown(prose, pulled.text);
        parent.append(prose);
      }
      if (pulled.images.length) parent.append(gallery(pulled.images));
    };
    while ((match = re.exec(src))) {
      if (match.index > last) addText(src.slice(last, match.index));
      parent.append(codeBlock(match[1], match[2]));
      last = match.index + match[0].length;
    }
    if (last < src.length) addText(src.slice(last));
  }

  // The row with this number; or, when the number is a reaction's (drawn on
  // a row rather than as one, reactions[].seq), the row it is drawn on.
  function lineBySeq(messages, seq) {
    const n = Number(seq);
    if (!n) return null;
    for (const m of messages || []) {
      if (Number(m.seq) === n) return m;
    }
    for (const m of messages || []) {
      if (Array.isArray(m.reactions) && m.reactions.some((r) => r && Number(r.seq) === n)) return m;
    }
    return null;
  }

  // A row that carries the reaction with this number (it is drawn on this row).
  const carriesSeq = (m, seq) => Array.isArray(m && m.reactions) && m.reactions.some((r) => r && Number(r.seq) === Number(seq));

  // The cat whose words a row is (its native ID), "" for the owner's and for system lines.
  const quoteCat = (m) => reactionRules.catOf(m);

  function previewText(m) {
    if (!m) return "";
    // A group's row: its own words (text), the owner's as typed.
    if (m.role == null && (m.kind === "person" || m.kind === "bot")) return String(m.kind === "bot" ? displayText(m.text || "") : m.text || "").replace(/\r\n/g, "\n").trim();
    const raw = m.role === "user" ? unwrap(m.content || "").text : sayText(m);
    return String(m.role === "assistant" ? displayText(raw) : raw).replace(/\r\n/g, "\n").trim();
  }

  function quoteLine(text) {
    return String(text || "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/`([^`]*)`/g, "$1")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/^\s{0,3}#{1,6}\s+/gm, "")
      .replace(/[*_~>]+/g, "")
      .replace(/^\s*[-*+]\s+/gm, "")
      .replace(/^\s*\d+[.)]\s+/gm, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function quoteSnippet(text) {
    const line = quoteLine(text);
    if (!line) return "“较早的消息";
    return "“" + line;
  }

  function quoteBlock(messages, seq) {
    const btn = el("button", "quote-block");
    btn.type = "button";
    const line = lineBySeq(messages, seq);
    // In a group, a cat's words are quoted with its face: whose they are,
    // without a word more (chat-reactions.css).
    const cat = state.sel && state.sel.type === "group" ? quoteCat(line) : "";
    btn.append(cat ? quoteFace(cat) : icon("bubble"));
    btn.append(el("span", "", quoteSnippet(previewText(line))));
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      jumpToSeq(seq);
    });
    return btn;
  }

  // A cat's small face in a quote: its name is its tip, and its label for a screen reader.
  function quoteFace(catId) {
    const who = catWho(catId);
    const av = speakerFace(who, "xs");
    av.setAttribute("role", "img");
    av.setAttribute("aria-label", who.name || "猫猫");
    return av;
  }

  // A quote's jump finds its message like a search hit does (chat-locate.js):
  // on screen it is centred, flashed and focused; further back, earlier pages
  // are read until it is drawn, or the jump says why it stopped.
  function jumpToSeq(seq) {
    if (!Number(seq)) return;
    if (state.sel && !state.peer) { locate.find({ sel: state.sel, seq: Number(seq) }); return; }
    // The read-only exchange between two cats has no earlier pages: on screen only.
    const row = thread.querySelector('.msg[data-seq="' + Number(seq) + '"]');
    if (row) locate.mark(row);
  }

  function userBubble(m, messages) {
    const parsed = unwrap(m.content || "");
    const row = el("div", "msg user");
    if (m.seq) row.dataset.seq = String(m.seq);
    // The native message ID: the status line and the read position find rows by it.
    if (m.native_message_id || m.id) row.dataset.mid = String(m.native_message_id || m.id);
    if (m.time) row.dataset.time = String(m.time);
    row.dataset.sender = "user";
    const wrap = el("div", "bubble-col");
    // A number that is a reaction drawn on this very row quotes nothing new.
    if (m.reply_to && !carriesSeq(m, m.reply_to)) wrap.append(quoteBlock(messages, m.reply_to));
    const pulled = pullImages(parsed.text);
    const pasted = pastedURLs(state.sel, m.images);
    if (pulled.text) {
      const bubble = el("div", "bubble");
      appendRich(bubble, pulled.text);
      wrap.append(bubble);
    }
    const images = [...pulled.images, ...pasted];
    if (images.length) wrap.append(gallery(images));
    // Files the message carried (native workspace_file blocks), as cards.
    const files = m.attachments || [];
    if (files.length) wrap.append(workspace.cards(files));
    if (!pulled.text && !pulled.images.length && !pasted.length && !files.length) {
      const bubble = el("div", "bubble");
      bubble.textContent = parsed.text;
      wrap.append(bubble);
    }
    if (parsed.untrusted && parsed.source !== "timer" && !parsed.source.startsWith("bot:")) {
      wrap.append(el("span", "tag warn", parsed.source ? "不可信 · " + parsed.source : "不可信"));
    }
    bindMessageMenu(row, m, parsed.text);
    row.append(wrap);
    addBubbleTime(row, m.time);
    return row;
  }

  // What the owner sees from the bot. The bot speaks with
  // send_message_to_user (notify_owner before the rename): one bubble per call
  // that landed. A run of bot lines between two inputs that made no such call
  // shows nothing, unless it predates tool-only chat; then its reply text
  // stays, so old history is not blank. Pictures queue on the run's final line
  // and show in its last bubble.
  const SAY_TOOLS = ["send_message_to_user", "notify_owner"];
  const TOOL_CHAT_SINCE = Date.parse("2026-10-27T11:00:00+08:00");

  // SILENT is a cat saying it has nothing to say: never shown as words. A
  // reply that is only that, with no picture or file, is not drawn; one that
  // brought pictures or files keeps them.
  const isSilent = (text) => String(text || "").trim() === "SILENT";
  const hasMedia = (m) => !!((m.images || []).length || (m.attachments || []).length);
  const silentOnly = (m) => isSilent(m.content) && !hasMedia(m);

  function sayLanded(result) {
    const out = String((result && result.content) || "");
    return out.startsWith("sent to the owner's chat") || out.includes("notified the owner");
  }

  // spokenLines maps a bot line's index to the bubbles it shows: a list of
  // {text, images, replyTo}, or null for a legacy line drawn from its content.
  // Lines it leaves out are not drawn.
  function spokenLines(messages) {
    const results = {};
    for (const m of messages) {
      if (m.role === "tool" && m.tool_call_id) results[m.tool_call_id] = m;
    }
    const spoken = new Map();
    let run = [];
    const close = () => {
      const says = [];
      const images = [];
      let replyTo = 0;
      let imageLine = -1;
      for (const i of run) {
        const m = messages[i];
        if ((m.images || []).length) { images.push(...m.images); imageLine = i; }
        if (m.reply_to) replyTo = m.reply_to;
        for (const call of m.tool_calls || []) {
          const info = toolSummary(call);
          if (SAY_TOOLS.includes(info.name) && sayLanded(results[call.id])) says.push({ i: i, text: String(info.args.text || "").trim() });
        }
      }
      if (!says.length && images.length) says.push({ i: imageLine, text: "" });
      if (says.length) {
        says[0].replyTo = replyTo;
        says[says.length - 1].images = images;
        for (const say of says) spoken.set(say.i, [...(spoken.get(say.i) || []), say]);
      } else {
        for (const i of run) {
          if (!(Date.parse(messages[i].time) >= TOOL_CHAT_SINCE)) spoken.set(i, null);
        }
      }
      run = [];
    };
    messages.forEach((m, i) => {
      // An execution record is not a reply: it neither speaks nor ends a run.
      if (m.role === "assistant" && !presentation.isActivity(m)) run.push(i);
      else if (m.role === "user" && !m.internal) close();
    });
    close();
    return spoken;
  }

  // sayText is what a bot line said to the owner, for quotes and previews.
  function sayText(m) {
    const said = (m.tool_calls || []).map(toolSummary).filter((info) => SAY_TOOLS.includes(info.name)).map((info) => String(info.args.text || "").trim()).filter(Boolean);
    return said.length ? said.join("\n\n") : (m.content || "");
  }

  // botBubble draws one bubble: say from spokenLines, or null for a legacy
  // line drawn from its content. who is the line's speaker; the first row of a
  // group carries its face and name, as in group chats.
  function botBubble(m, say, messages, who, cont, last = true) {
    const row = el("div", "msg bot with-face");
    if (m.seq) row.dataset.seq = String(m.seq);
    if (m.native_message_id || m.id) row.dataset.mid = String(m.native_message_id || m.id);
    if (m.time) row.dataset.time = String(m.time);
    row.dataset.sender = who.key;
    if (!cont) row.append(headFace(who));
    const body = el("div", "body");
    if (!cont) body.append(speakerHead(who, m.time));
    const replyTo = say ? say.replyTo : m.reply_to;
    if (replyTo && !carriesSeq(m, replyTo)) body.append(quoteBlock(messages, replyTo));
    // Pictures the bot showed with send_message_to_user, stored in paste/ like the
    // owner's own; the same gallery as userBubble.
    const pasted = pastedURLs(state.sel, say ? say.images : m.images);
    // A line's files show once, under its last bubble.
    const files = last ? m.attachments || [] : [];
    const told = say ? say.text : String(m.content || "").trim();
    // A request's message and an ended reply's stand-in words are not words (chat-cards.js).
    const said = cards.words(m, isSilent(told) ? "" : told);
    if (say) {
      if (said) appendBotContent(body, displayText(said));
    } else if (said) appendBotContent(body, displayText(window.XBotProviders.citedText(m.content,m.parts)));
    else if (!pasted.length && !files.length && !(m.parts || []).length && !(m.tool_calls || []).length) {
      appendBotContent(body, EMPTY_REPLY);
    }
    // Cards, checklists, choices and diffs, under the words of the line's last bubble.
    if (last) cards.blocks(body, m, messages, false);
    if (pasted.length) body.append(gallery(pasted));
    if (files.length) body.append(workspace.cards(files));
    if (!say) window.XBotProviders.decorate(body, m.parts);
    // How it ended, if it did not finish: 已停止 / 这次没完成 / 中途被打断, 详情, 再发一次.
    if (last) cards.ending(body, m, messages, false);
    bindMessageMenu(row, m, said);
    row.append(body);
    if (cont) markContinuation(row, m.time);
    addBubbleTime(row, m.time);
    return row;
  }

  // A reply still being written (in_progress): its row in the cat's reply
  // position, the same face, name line and grouping as a finished reply. The
  // words, typing dots and quiet step line are drawn into it by chat-live.js.
  // who null: a group's reply before any cat was named (no face, indented).
  function replyFrame(m, who, group, cont) {
    const row = el("div", "msg bot live" + (group ? "" : " with-face"));
    const id = m.native_message_id || m.id;
    if (id) row.dataset.mid = String(id);
    if (group && m.id) row.dataset.id = String(m.id);
    if (m.seq) row.dataset.seq = String(m.seq);
    if (m.time) row.dataset.time = String(m.time);
    if (who) row.dataset.sender = who.key;
    const body = el("div", "body");
    if (who && !cont) {
      row.append(headFace(who));
      body.append(speakerHead(who, m.time));
    }
    row.append(body);
    if (cont || !who) row.classList.add("cont");
    addBubbleTime(row, m.time);
    return row;
  }

  // The speaker of a reply the stream started before any read named it.
  function catWho(catId) {
    const bot = (state.bots || []).find((b) => b.native_id === catId || b.id === catId);
    return presentation.speaker({ speaker: bot || null, native_cat_id: catId, name: bot ? bot.name : "" });
  }

  // A reply row for chat-live.js (a send's typing bubble, or a reply the
  // stream started): grouped against the row above it like the history's.
  function liveRow(catId, time, prev) {
    const group = !!state.sel && state.sel.type === "group";
    const who = catId ? catWho(catId) : null;
    const cont = !!who && !!prev && prev.classList.contains("msg") && !!prev.dataset.sender
      && !groupStart({ time: prev.dataset.time }, { time }, prev.dataset.sender, who.key);
    return replyFrame({ time }, who, group, cont);
  }

  // What a read says about replies, for chat-live.js: which are still being
  // written, with the native words so far (the raw draft, whose length is the
  // stream's own position), and which have ended.
  function liveRows(messages, group) {
    const rows = (messages || []).filter((m) => m && (group ? m.kind === "bot" : m.role === "assistant")).map((m) => ({
      id: String(m.native_message_id || m.id || ""),
      catId: String(m.native_cat_id || ""),
      inProgress: !!m.in_progress && !presentation.isActivity(m),
      draft: m.native && typeof m.native.content === "string" ? m.native.content : String((group ? m.text : sayText(m)) || ""),
      // The owner's message it answers (native replyTo): a send's typing bubble goes to its own reply.
      replyTo: m.native && typeof m.native.replyTo === "string" ? m.native.replyTo : "",
    }));
    // A cat's whole answer that was one emoji is drawn on the row it reacts
    // to (reactions[], chat-reactions.js): a finished reply, so its row or
    // typing bubble goes in the same drawing and its late events change
    // nothing. What it answers is the record's own (reply_to_id: the row, or
    // an earlier reaction on it), never guessed from the order.
    for (const m of messages || []) {
      for (const r of m && Array.isArray(m.reactions) ? m.reactions : []) {
        if (!r || !r.id || r.mine === true) continue;
        rows.push({ id: String(r.id), catId: String(r.native_cat_id || ""), inProgress: false, draft: String(r.emoji || ""), replyTo: String(r.reply_to_id || "") });
      }
    }
    return rows;
  }

  // A reply in progress changes with every draft the engine saves; its words
  // are drawn live (live.frame), so only its place in the history decides a
  // redraw (follows included: taking in a follow-up moves it under that
  // message). Every other row, including a running execution record (drawn
  // from the history, not live), redraws on any change.
  function sigRows(messages) {
    const drawnLive = (m) => !!m && !!m.in_progress && !presentation.isActivity(m) && (m.role === "assistant" || m.kind === "bot");
    return (messages || []).map((m) => (drawnLive(m) ? {
      id: m.id, seq: m.seq, role: m.role, kind: m.kind, time: m.time, in_progress: true, native_cat_id: m.native_cat_id,
      presentation_kind: m.presentation_kind, speaker: m.speaker, sender: m.sender, attachments: m.attachments, follows: m.follows,
    } : m));
  }

  // The open conversation, as chat-live.js and the history name it.
  const chatKey = (sel) => (sel ? (sel.type === "group" ? "group:" : "bot:") + sel.id : "");

  // The name line of a bot group: the same .who as group chats.
  function speakerHead(who, time) {
    const name = el("div", "who");
    name.append(el("span", "", who.name));
    if (time) name.append(el("time", "", when(time)));
    return name;
  }

  // The face beside a message's name line: the name is printed there, so it
  // is not a tooltip as well (item 46). A cat's face opens the details as the
  // header's chip does (pb-face, chat-panel.js); the neutral tile of a speaker
  // nobody knows does not. In a group it opens that cat's own 资料 (item 78),
  // so only a cat the list still has is a target; the face carries its native
  // ID, which finds the cat after a rename and never a new cat given the name
  // of a deleted one (faceBot).
  function headFace(who) {
    const av = speakerFace(who);
    setTip(av, "");
    if (who.id) av.dataset.catId = String(who.id);
    const group = typeof state !== "undefined" && !!state.sel && state.sel.type === "group";
    if (who.paint && (!group || !!faceBot(av))) av.classList.add("pb-face");
    return av;
  }

  // The cat a face beside a reply is (item 78): by its native ID when it has
  // one (one the list no longer has is no cat, whatever its name), else by name.
  function faceBot(av) {
    const bots = state.bots || [], catId = av.dataset.catId || "";
    if (catId) return bots.find((b) => b.native_id === catId || b.id === catId) || null;
    const name = av.dataset.avatarBot || "";
    return name ? bots.find((b) => b.name === name) || null : null;
  }

  // The list changed while a group is open (refreshBotFaces: a poll, a
  // deletion here or in another tab): a face whose cat is gone stops being a
  // target before the history is drawn again, one whose cat is back is again.
  // The read-only exchange between two cats has no targets (item 50).
  function syncFaces() {
    if (!state.sel || state.sel.type !== "group" || state.peer) return;
    for (const av of thread.querySelectorAll(".msg > .avatar[data-avatar-bot]")) av.classList.toggle("pb-face", !!faceBot(av));
  }

  // An execution record (presentation_kind "activity") in its writer's name.
  // Opened ones stay open across redraws, with the routine drawers.
  function activityRow(m) {
    return presentation.activityLine(m, {
      open: openRoutines,
      face: (who) => speakerFace(who, "xs"),
      render: (parent, text) => {
        const prose = el("div", "prose");
        appendMarkdown(prose, text);
        parent.append(prose);
      },
    });
  }

  function skipMessage(m) {
    if (!m || m.role === "tool" || m.role === "system") return true;
    // A kernel note the owner did not say. The transcript row says so; the
    // interface does not recognize the text.
    return !!m.internal;
  }

  // read: the transcript read these rows came from (loadThread's state.chatRead).
  function renderMessages(messages, who, read) {
    stopSkeleton(); // the history is here: no loading skeleton after it
    const inner = el("div", "thread-inner");
    inner.dataset.chat = chatKey(state.sel);
    const prevTop = thread.scrollTop;
    const near = state.firstRender || live.following();
    if (!messages || !messages.length) {
      // No rows: at most the greeting's status line (placeGreeting), never a
      // made-up message. A chat with records but no rows stays blank.
      state.drawn = null;
      const keep = sendFeedback(inner, messages);
      if (read) placeGreeting(inner, read);
      chatHistory.top(inner); // a page of records with no rows may still have earlier ones
      const shown = live.commit(inner, keep);
      state.firstRender = false;
      if (near) thread.scrollTop = thread.scrollHeight;
      updateWorkTimes();
      live.rendered(shown);
      experience.rendered();
      return;
    }
    const anchor = near ? null : readingAnchor();
    const spoken = spokenLines(messages);
    let lastKey = "";
    let lastMsg = null;
    let lastRoutine = null;
    const relays = backgroundRelays(messages);
    const wakeRuns = routineRuns(messages);
    const latestCard = {};
    const latestApproval = {};
    messages.forEach((m, i) => {
      if (presentation.isActivity(m)) return;
      const card = codingCardOf(m && m.content);
      if (card) latestCard[card.id] = i;
      const appr = approvalCardOf(m && m.content);
      if (appr) latestApproval[appr.id] = i;
    });
    // Drawn in the engine's order, except that a reply that took in what the
    // owner said after it had begun goes under that message (follows,
    // chat-live-rules.js order()). Every index below is still the row's own.
    // The read position asks what was drawn (displacedBefore, chat-experience.js).
    const order = liveRules.order(messages, false);
    state.drawn = { messages, order, group: false };
    order.forEach((i) => {
      const m = messages[i];
      if (skipMessage(m) || wakeRuns.hidden.has(i)) return;
      // Background turns have no cards in the chat; the header badge lists them.
      if (m.kind === "fork" || m.kind === "fork_end") return;
      // A run's execution record sits where the server put it, folded; it is
      // never one of the bubbles and it ends the bubble group above it.
      if (presentation.isActivity(m)) {
        inner.append(activityRow(m));
        lastKey = "";
        return;
      }
      // A reply still being written: its row, which chat-live.js fills with
      // the words so far (or typing dots), never placeholder words.
      if (m.role === "assistant" && m.in_progress && !relays.has(i)) {
        const speaker = presentation.speaker(m);
        inner.append(live.frame(replyFrame(m, speaker, false, !groupStart(lastMsg, m, lastKey, speaker.key))));
        lastKey = speaker.key;
        lastMsg = m;
        return;
      }
      const routine = routineOf(m);
      if (routine) {
        lastRoutine = routineLine(routine, (state.sel ? state.sel.id : "") + ":" + (m.seq || m.time || i));
        lastRoutine.dataset.branch = m.branch || "";
        lastRoutine.dataset.time = m.time || ""; lastRoutine.dataset.timed = routine.time ? "true" : "";
        inner.append(lastRoutine);
        lastKey = "";
        return;
      }
      if (m.role === "assistant" && silentOnly(m)) return;
      // The engine's receipt reworded, or a refusal said by name: a quiet centred line (chat-cards.js).
      if (m.notice) { inner.append(cards.notice(m, m.content)); lastKey = ""; return; }
      const appr = approvalCardOf(m.content);
      if (appr) {
        if (latestApproval[appr.id] !== i) return;
        lastKey = "";
        const approval = approvalHistoryCard(appr, m.time);
        approval.dataset.branch = m.branch || "";
        inner.append(approval);
        return;
      }
      const card = codingCardOf(m.content);
      if (card) {
        if (latestCard[card.id] !== i) return;
        lastKey = "";
        inner.append(codingCard(card));
        return;
      }
      if (m.role === "user") {
        const parsed = unwrap(m.content || "");
        if (parsed.untrusted && parsed.source === "subagent" && parsed.type === "fork_end") return;
        if (parsed.untrusted && (parsed.source.startsWith("bot:") || parsed.source.startsWith("group:"))) {
          lastKey = "";
          if (parsed.source.startsWith("bot:")) {
            addPeerEvent(inner, "received", parsed.sender || parsed.source.slice(4), m.time, m.relay && m.relay.device);
          } else {
            inner.append(systemLine("群里 · " + (clip(pullImages(parsed.text).text, 80) || "一条消息")));
          }
          return;
        }
        if (bounceTarget(parsed)) {
          lastKey = "";
          addPeerEvent(inner, "bounce", bounceTarget(parsed), m.time);
          return;
        }
        if (parsed.untrusted) {
          inner.append(eventLine(parsed, (state.sel ? state.sel.id : "") + ":event:" + (m.seq || m.time || i)));
          lastKey = "";
          return;
        }
        const row = userBubble(m, messages);
        const cont = !groupStart(lastMsg, m, lastKey, "user");
        if (cont) row.classList.add("cont");
        lastMsg = m;
        lastKey = "user";
        inner.append(row);
        return;
      }
      if (relays.has(i) || !spoken.has(i)) return;
      // The row's own speaker, not the open chat's bot: two cats never share a group.
      const speaker = presentation.speaker(m);
      const key = speaker.key;
      const says = spoken.get(i);
      if (!says) {
        const visibleParts = (m.parts || []).some(p => !p.hosted || p.hosted.name !== "image_generation");
        if (!(m.content || visibleParts || (m.images || []).length || (m.attachments || []).length || (!(m.tool_calls || []).length && !(m.parts || []).length))) return;
      }
      const bubbles = says || [null];
      bubbles.forEach((say, k) => {
        const row = botBubble(m, say, messages, speaker, !groupStart(lastMsg, m, lastKey, key), k === bubbles.length - 1);
        inner.append(row);
        lastKey = key;
        lastMsg = m;
      });
    });
    // Rows that are all hidden (internal notes, background turns, a bare
    // SILENT) are still a conversation with a record: no greeting line,
    // unless the invitation is unconfirmed (placeGreeting).
    const keep = sendFeedback(inner, messages);
    if (read) placeGreeting(inner, read);
    addTimeDividers(inner);
    // 更早的消息 at the top; suggestions under the cat's greeting (chat-history.js).
    chatHistory.top(inner);
    chatHistory.starters(inner, read);
    // Rows that did not change keep their element: only new rows rise in.
    const shown = live.commit(inner, keep);
    cards.rendered(); // request cards and choices filled in place, before the scroll is placed
    presence.rendered(messages); // the seen paw by the owner's message a reply answers (chat-presence.js)
    reactions.rendered(messages, null); // 表情 · 回复 on hover, the chips on each bubble (chat-reactions.js)
    state.firstRender = false;
    thread.scrollTop = near ? thread.scrollHeight : Math.min(prevTop, thread.scrollHeight);
    keepReading(anchor);
    updateWorkTimes();
    live.rendered(shown);
    experience.rendered();
  }

  // The reason a greeting request failed, in the existing API error words.
  function greetingReason(view) {
    return view && view.state === "failed" ? visibleError(view.error).replace(/^没能完成：/, "") : "";
  }

  // A single chat's redraw key: its thread and rows, whether the native page
  // holds more, and what its greeting line says.
  function transcriptSig(read) {
    const view = greetings.view(read.selection.id, read);
    return JSON.stringify([read.threadId, sigRows(read.messages), read.history, read.greeting, view && [view.state, greetingReason(view)]]);
  }

  // A single chat's one greeting line, at the top of the stream where the
  // cat's own first message will land: what this page asked, never the cat's
  // words. In an empty chat the owner's own send or a reply error on screen
  // takes its place, so it never crowds out send feedback. Above rows (an
  // unconfirmed invitation only) it changes no layout and no row.
  function placeGreeting(inner, read) {
    inner.dataset.chatThread = read.threadId;
    inner.querySelector(":scope > .chat-greeting")?.remove();
    const name = read.selection.id;
    const view = greetings.view(name, read);
    const rows = read.messages.length > 0;
    const shown = !!view && (rows || !state.pendingSends.length && !state.replyErrors.length);
    if (!shown) return;
    const line = presentation.greetingLine(view, {
      name: niceName(name),
      face: avatar(name, paintOf(name), "xs"),
      reason: greetingReason(view),
      // 重试 asks again for this same thread, and only while it is the one open.
      retry: () => {
        const now = state.chatRead;
        if (!now || now.selection !== state.sel || now.selection.id !== name || now.threadId !== read.threadId) return;
        if (greetings.retry(name, read.threadId)) paintOpening();
      },
    });
    if (!line) return;
    inner.prepend(line);
  }

  // This page's own invitation moved on (sent, taken, failed): the chat on
  // screen redraws its line from the last read. Rows are never drawn here.
  function paintOpening() {
    const read = state.chatRead;
    const inner = thread.querySelector(":scope > .thread-inner");
    if (!read || read.selection !== state.sel || state.peer || state.streaming) return;
    if (!inner || inner.dataset.chatThread !== read.threadId) return;
    placeGreeting(inner, read);
    state.sig = transcriptSig(read);
  }

  // The owner's send (or a live reply) takes the greeting line's place.
  function dropGreeting(inner) {
    inner.querySelector(":scope > .chat-greeting")?.remove();
  }

  // A redraw keeps the row the owner is reading where it was, even when an
  // open execution record above it grew. Rows match by message seq or ID
  // (and by order, for the several bubbles of one line).
  function readingRows() {
    const seen = {};
    return Array.from(thread.querySelectorAll(":scope > .thread-inner > [data-seq], :scope > .thread-inner > [data-id]"), (row) => {
      const id = row.dataset.seq ? "seq:" + row.dataset.seq : "id:" + row.dataset.id;
      seen[id] = (seen[id] || 0) + 1;
      return { row, key: id + "#" + seen[id] };
    });
  }

  function readingAnchor() {
    const top = thread.getBoundingClientRect().top;
    for (const { row, key } of readingRows()) {
      const box = row.getBoundingClientRect();
      if (box.bottom > top) return { key, offset: box.top - top };
    }
    return null;
  }

  function keepReading(anchor) {
    if (!anchor) return;
    const hit = readingRows().find((r) => r.key === anchor.key);
    if (hit) thread.scrollTop += hit.row.getBoundingClientRect().top - thread.getBoundingClientRect().top - anchor.offset;
  }

  // group: the record GET /xbot-api/groups/:id returned with these messages.
  function renderGroup(messages, group) {
    stopSkeleton();
    const inner = el("div", "thread-inner grpchat");
    inner.dataset.chat = chatKey(state.sel);
    const prevTop = thread.scrollTop;
    const near = state.firstRender || live.following();
    if (!messages || !messages.length) {
      const who = group && group.name;
      state.drawn = null;
      // Records that show no rows may still have earlier ones (chat-history.js): offer those instead.
      if (!chatHistory.top(inner)) inner.append(emptyState(niceName(who) || "群聊", "还没有消息", who, groupFace(group)));
      const shown = live.commit(inner, sendFeedback(inner, messages));
      state.firstRender = false;
      if (near) thread.scrollTop = thread.scrollHeight;
      live.rendered(shown);
      experience.rendered();
      return;
    }
    const anchor = near ? null : readingAnchor();
    let last = "";
    let lastMsg = null;
    // A reply under the follow-ups it took in, as in single chats (follows).
    const order = liveRules.order(messages, true);
    state.drawn = { messages, order, group: true };
    for (const m of order.map((i) => messages[i])) {
      const mine = m.kind === "person";
      const text = m.text || "";
      if (!mine && m.kind === "bot" && last && last !== m.sender && mine === false) {
        // Bot speaking after another bot stays a bubble; the action line is the tool call.
      }
      // Each bot row speaks for its own speaker (native cat ID), never by name.
      const speaker = mine ? null : presentation.speaker(m);
      if (!mine && presentation.isActivity(m)) {
        inner.append(activityRow(m));
        last = "";
        continue;
      }
      // A receipt or a refusal: a quiet centred line, not a bubble (chat-cards.js).
      if (!mine && m.notice) { inner.append(cards.notice(m, text)); last = ""; continue; }
      // A reply still being written: its row, filled by chat-live.js.
      if (!mine && m.in_progress) {
        inner.append(live.frame(replyFrame(m, speaker, true, !groupStart(lastMsg, m, last, speaker.key))));
        last = speaker.key;
        lastMsg = m;
        continue;
      }
      if (!mine && /^\[action\]/i.test(text)) {
        const line = systemLine(clip(speaker.name + " · " + text.replace(/^\[action\]\s*/i, ""), 96));
        line.prepend(speakerFace(speaker, "xs"));
        inner.append(line);
        last = "";
        continue;
      }
      // As in single chats: a cat's bare SILENT is not drawn; with files it keeps them.
      if (!mine && isSilent(text) && !(m.attachments || []).length) continue;
      const row = el("div", "msg " + (mine ? "user" : "bot"));
      const key = mine ? "user" : speaker.key;
      row.dataset.sender = key;
      if (m.id) { row.dataset.id = String(m.id); row.dataset.mid = String(m.id); }
      // Its number in the conversation: what a reply quotes, and how a quote's jump finds it.
      if (m.seq) row.dataset.seq = String(m.seq);
      if (m.time) row.dataset.time = String(m.time);
      if (!groupStart(lastMsg, m, last, key)) row.classList.add("cont");
      // What it quotes, as in single chats (a number that is a reaction on this very row quotes nothing new).
      const quoted = m.reply_to && !carriesSeq(m, m.reply_to) ? quoteBlock(messages, m.reply_to) : null;
      lastMsg = m;
      const files = m.attachments || [];
      if (mine) {
        const wrap = el("div", "bubble-col");
        if (quoted) wrap.append(quoted);
        const pulled = pullImages(text);
        if (pulled.text) {
          const bubble = el("div", "bubble");
          appendRich(bubble, pulled.text);
          wrap.append(bubble);
        }
        if (pulled.images.length) wrap.append(gallery(pulled.images));
        if (files.length) wrap.append(workspace.cards(files));
        if (!pulled.text && !pulled.images.length && !files.length) wrap.append(el("div", "bubble", text));
        bindMessageMenu(row, m, text);
        row.append(wrap);
      } else {
        if (!row.classList.contains("cont")) row.append(headFace(speaker));
        const body = el("div", "body");
        if (!row.classList.contains("cont")) body.append(speakerHead(speaker, m.time));
        if (quoted) body.append(quoted);
        const said = cards.words(m, isSilent(text) ? "" : text);
        if (said || !files.length) appendBotContent(body, said);
        cards.blocks(body, m, messages, true);
        if (files.length) body.append(workspace.cards(files));
        cards.ending(body, m, messages, true);
        bindMessageMenu(row, m, said);
        row.append(body);
        if (row.classList.contains("cont")) markContinuation(row, m.time);
      }
      addBubbleTime(row, m.time);
      last = key;
      inner.append(row);
    }
    addTimeDividers(inner); // 今天 14:05 / 昨天 … between rows, as in single chats
    chatHistory.top(inner); // 更早的消息 at the top (chat-history.js)
    // Rows that did not change keep their element: only new rows rise in.
    const shown = live.commit(inner, sendFeedback(inner, messages));
    cards.rendered(); // request cards and choices filled in place, before the scroll is placed
    presence.rendered(messages); // the seen paw by the owner's message a reply answers (chat-presence.js)
    reactions.rendered(messages, group); // as in single chats; a cat that left the group gets no 表情
    state.firstRender = false;
    thread.scrollTop = near ? thread.scrollHeight : Math.min(prevTop, thread.scrollHeight);
    keepReading(anchor);
    live.rendered(shown);
    experience.rendered();
  }

  function codingCardOf(content) {
    const m = String(content || "").match(/^<coding_card id="([^"]*)" status="([^"]*)">\n([\s\S]*)\n<\/coding_card>$/);
    if (!m) return null;
    return { id: m[1], status: m[2], body: m[3] };
  }

  // Reads the attribute list of an opening <approval_card …> tag: key="value"
  // pairs in any order, and a > inside a quoted value does not end the tag.
  // Values are attribute-escaped like every other card attribute.
  function approvalCardTag(s) {
    const attr = (v) => v.replace(/&lt;/g, "<").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
    const attrs = {};
    let i = 0;
    for (;;) {
      while (s[i] === " ") i++;
      if (s[i] === ">") return { attrs: attrs, end: i + 1 };
      const eq = s.indexOf("=", i);
      if (eq < 0) return null;
      const key = s.slice(i, eq).trim();
      if (!key || s[eq + 1] !== '"') return null;
      const q = s.indexOf('"', eq + 2);
      if (q < 0) return null;
      attrs[key] = attr(s.slice(eq + 2, q));
      i = q + 1;
    }
  }

  function approvalCardOf(content) {
    const s = String(content || "");
    const open = "<approval_card ";
    const tail = "\n</approval_card>";
    if (!s.startsWith(open) || !s.endsWith(tail)) return null;
    const tag = approvalCardTag(s.slice(open.length));
    if (!tag) return null;
    // Cards written before title and subtitle existed still parse; those fields
    // come back empty and the renderer falls back to the tool name.
    if (tag.attrs.id == null || tag.attrs.tool == null || tag.attrs.state == null) return null;
    const body = s.slice(open.length + tag.end);
    return {
      id: tag.attrs.id,
      tool: tag.attrs.tool,
      state: tag.attrs.state,
      title: tag.attrs.title || "",
      subtitle: tag.attrs.subtitle || "",
      deadline: tag.attrs.deadline || "",
      notice: tag.attrs.notice || "",
      summary: body.slice(1, body.length - tail.length),
    };
  }

  // Only the server defines the decision window. Without a stamped
  // deadline there is no client countdown (for example a node command).
  function approvalDeadlineMs(opt) {
    if (!opt || opt.wait === 0) return null;
    const raw = opt.deadline || opt.expires || opt.expiry;
    if (raw) {
      const t = typeof raw === "number" ? raw : Date.parse(raw);
      if (!Number.isNaN(t)) return t;
    }
    return null;
  }

  // Long waits read as hours ("23 小时"), shorter ones as minutes or seconds.
  function approvalRemainText(ms) {
    const secs = Math.max(0, Math.ceil(ms / 1000));
    const hour = 3600;
    const minute = 60;
    if (secs >= hour) return Math.floor(secs / hour) + " 小时";
    if (secs >= minute) return Math.floor(secs / minute) + " 分钟";
    return secs + " 秒";
  }

  function approvalPresentation(opt) {
    const summary = String(opt.summary || "");
    const command = String(opt.command || summary);
    const send = opt.title === "对外发送" || opt.kind === "outbound" || opt.kind === "send";
    let title = opt.title || opt.tool || "操作";
    let body = summary;
    if (send) {
      const url = (command + " " + summary).match(/https?:\/\/[^\s'"<>]+/i);
      if (url) {
        try { title = "发到 " + new URL(url[0]).hostname; } catch (e) {}
      }
      // Read shell words without executing shell syntax.
      const words = command.replace(/\\\r?\n/g, "").match(/(?:'[^']*'|"(?:\\.|[^"\\])*"|[^\s'"])+/g) || [];
      const unquote = (word) => {
        if (word.startsWith("'") && word.endsWith("'")) return word.slice(1, -1);
        if (word.startsWith('"') && word.endsWith('"')) {
          return word.slice(1, -1).replace(/\\(["\\$`])/g, "$1");
        }
        return word;
      };
      let payload = "";
      for (let i = 0; i < words.length; i++) {
        const word = words[i];
        if (/^(?:-d|--data|--data-raw|--data-binary|--json)$/.test(word)) {
          payload = unquote(words[i + 1] || "");
          break;
        }
        const attached = word.match(/^(?:--(?:data|data-raw|data-binary|json)=|-d)(.+)$/);
        if (attached) { payload = unquote(attached[1]); break; }
      }
      const candidate = payload || command;
      try {
        const json = JSON.parse(candidate);
        body = ["text", "content", "message"].map((key) => json[key]).find((v) => typeof v === "string") || payload || summary;
      } catch (e) { body = payload || summary; }
      // A file upload names a source, rather than revealing the message.
      if (payload.startsWith("@")) body = summary;
    }
    return { send, title, body, command };
  }

  function approvalLine(title, summary, state, time, send = false) {
    const kind = state === "approved" ? "ok" : state === "declined" ? "no" : "exp";
    const row = el("div", "approval-line " + kind);
    const st = el("span", "st");
    if (state === "approved") st.append(rawSvg(CHECK_PATH, 18, 2.4));
    else if (state === "declined") st.append(rawSvg(X_PATH, 18, 2.4));
    else st.append(rawSvg(CLOCK_PATH, 17, 2));
    const what = el("span", "what");
    const decision = state === "approved" ? (send ? "已发送" : "已允许") :
      state === "declined" ? (send ? "没发" : "已拒绝") :
      state === "no_decision:restart" ? "已取消，没有执行" : "已过期，没有执行";
    what.append(document.createTextNode(decision + " · " + (title || "操作") + (summary ? " " : "")));
    if (summary) {
      const code = el("code");
      code.textContent = summary;
      what.append(code);
    }
    row.append(st, what);
    if (time) row.append(el("span", "when", when(time)));
    return row;
  }

  function pendingApprovalCard(opt) {
    const view = approvalPresentation(opt);
    const { title, send } = view;
    const summary = send ? view.body : String(opt.summary || "");
    const card = el("div", "approval");
    const head = el("div", "approval-head");
    const ico = el("span", "approval-ico");
    ico.append(rawSvg(ICONS.terminal, 16, 2));
    const main = el("div", "approval-main");
    main.append(el("div", "approval-title", title));
    if (opt.subtitle && !(send && opt.subtitle === "在本机上执行")) main.append(el("div", "approval-detail", opt.subtitle));
    if (send && summary) main.append(el("blockquote", "quote", summary));
    if (view.command && (send || view.command.length > 100 || view.command.includes("\n"))) {
      const toggle = el("button", "text-btn", "查看命令");
      toggle.type = "button";
      toggle.setAttribute("aria-expanded", "false");
      const command = el("code", "approval-chip", view.command);
      command.hidden = true;
      toggle.addEventListener("click", () => {
        command.hidden = !command.hidden;
        toggle.setAttribute("aria-expanded", String(!command.hidden));
      });
      main.append(toggle, command);
    } else if (!send && summary) main.append(el("code", "approval-chip", summary));
    head.append(ico, main);
    card.append(head);
    const actions = el("div", "approval-actions");
    let timerText = null;
    let tick = 0;
    let settled = false;
    const settle = (state) => {
      if (settled) return;
      settled = true;
      if (tick) window.clearInterval(tick);
      card.replaceWith(state === "auto_approved" ? systemLine("已到等待时限，正在按允许继续") : approvalLine(title, summary, state, Date.now(), send));
    };
    const deadlineMs = approvalDeadlineMs(opt);
    if (deadlineMs != null && deadlineMs <= Date.now()) {
      return systemLine("已到等待时限，正在按允许继续");
    }
    if (deadlineMs != null) {
      const timer = el("span", "approval-timer");
      timer.append(rawSvg(CLOCK_PATH, 13, 2));
      timerText = el("span");
      timer.append(timerText);
      const paint = () => {
        const left = deadlineMs - Date.now();
        if (left <= 0) { settle("auto_approved"); return; }
        const label = approvalRemainText(left) + (send ? "后照发" : "后按允许继续");
        if (timerText.textContent !== label) timerText.textContent = label;
      };
      paint();
      tick = window.setInterval(paint, 1000);
      actions.append(timer);
    }
    const deny = el("button", "secondary", send ? "不发" : "拒绝");
    const allow = el("button", "primary", send ? "发送" : "允许");
    deny.type = "button";
    allow.type = "button";
    const decide = async (ok) => {
      if (settled || allow.disabled) return;
      const clicked = ok ? allow : deny;
      const original = clicked.textContent;
      const spinner = rawSvg(ICONS.spinner, 13, 2);
      spinner.classList.add("approval-spinner");
      clicked.replaceChildren(spinner, document.createTextNode(send && ok ? "正在发送…" : "正在处理…"));
      clicked.setAttribute("aria-busy", "true");
      allow.disabled = true;
      deny.disabled = true;
      try {
        await opt.decide(ok);
        settle(ok ? "approved" : "declined");
      } catch (e) {
        if (e && e.status === 410) {
          settle("auto_approved");
          return;
        }
        clicked.textContent = original;
        clicked.removeAttribute("aria-busy");
        allow.disabled = false;
        deny.disabled = false;
        let err = card.querySelector(".approval-err");
        if (!err) {
          err = el("div", "approval-err");
          card.append(err);
        }
        err.textContent = visibleError(e, "确认失败");
      }
    };
    allow.addEventListener("click", () => decide(true));
    deny.addEventListener("click", () => decide(false));
    actions.append(deny, allow);
    card.append(actions);
    return card;
  }

  function approvalHistoryCard(card, time) {
    const st = card.state || "pending";
    if (card.tool === "ask_user") {
      if (!["pending", "approved", "auto_approved"].includes(st)) return systemLine("提问已结束（服务已重启）");
      const args = JSON.parse(card.summary);
      const automatic = st === "auto_approved";
      const box = el("div", "question-card");
      const botName = state.sel && state.sel.id;
      const choose = async (choice) => {
        if (automatic) { sendText(choice); return; }
        try {
          await api("/xbot-api/bots/" + encodeURIComponent(botName) + "/questions/" + encodeURIComponent(card.id), {method:"POST",body:{choice}});
          await loadThread();
        } catch (err) { setStatus(visibleError(err), true); }
      };
      box.append(optionCards({args}, automatic ? null : (args.choice || null), args.question, choose, automatic ? args.choice : null));
      if (card.notice) box.append(systemLine(card.notice));
      return box;
    }
    if (st === "auto_approved") return systemLine(card.notice);
    if (st === "pending") {
      const payload = {
        tool: card.tool || "",
        title: card.title || "",
        subtitle: card.subtitle || "",
        summary: card.summary || "",
        deadline: card.deadline || "",
        since: time || "",
        decide: async (ok) => {
          if (!state.sel || state.sel.type !== "bot") throw new Error("没有选中的猫猫");
          await api("/xbot-api/bots/" + encodeURIComponent(state.sel.id) + "/approvals/" + encodeURIComponent(card.id || ""), {
            method: "POST",
            body: { allow: ok },
          });
        },
      };
      return pendingApprovalCard(payload);
    }
    const view = approvalPresentation(card);
    return approvalLine(view.title, view.send ? view.body : card.summary || "", st, time, view.send);
  }

  function codingCard(card) {
    const row = el("div", "coding-card");
    const head = el("div", "coding-card-head");
    head.append(el("span", "k", "编码任务"), el("span", "coding-card-id", card.id || ""), el("span", "coding-card-status", card.status || ""));
    row.append(head);
    const pre = el("pre", "");
    pre.textContent = card.body || "";
    row.append(pre);
    return row;
  }

  function plainText(md) {
    return displayText(md)
      .replace(/^\s*(```|~~~)[^\n]*$/gm, " ")
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/gm, "")
      .replace(/`+/g, "")
      .replace(/(\*\*|__)([\s\S]*?)\1/g, "$2")
      .replace(/\*([^*\n]+)\*/g, "$1")
      .replace(/_([^_\n]+)_/g, "$1")
      .replace(/\s+/g, " ").trim();
  }

  function realPreview(text) {
    const raw = plainText(displayText(text));
    return raw && raw !== "SILENT" ? clip(raw, 72) : "";
  }

  // What a row says when nothing was said in its conversation yet (or the
  // status has not been read): the cat's own description, the group's members.
  function lineForBot(b) {
    if (b.description) return plainText(b.description);
    if (b.persona) return plainText(b.persona);
    return "没有消息";
  }

  function lineForGroup(g) {
    return (g.members || []).map(niceName).join(" · ") || "没有消息";
  }

  function primaryMark() {
    const mark = icon("pin", "primary-mark");
    setTip(mark, "默认接待");
    mark.setAttribute("aria-label", "默认接待的猫猫");
    return mark;
  }

  // A row's name as a tooltip only in the rail, where names are hidden; the
  // full sidebar prints it beside the face (item 46).
  function railTip(node) {
    node.dataset.tipOnly = "rail";
    return node;
  }

  // A printed name keeps its full name as a tooltip, shown only while it is
  // cut short (placeTip measures it at hover time; review r15).
  function clipTip(node, text) {
    node.dataset.tip = text;
    node.dataset.tipOnly = "clipped";
    return node;
  }

  // A face drawn beside its printed name (a list row, the @ list, the drawer):
  // no tooltip repeating the name (item 46).
  function untipped(av) {
    setTip(av, "");
    return av;
  }

  function listButton(name, preview, active, unread, paint, primary, label) {
    const btn = el("button", "item" + (active ? " active" : ""));
    btn.type = "button";
    setTip(railTip(btn), name, "right");
    const av = railTip(avatar(name, paint));
    if (unread) av.append(el("i", "unread"));
    const body = el("span", "item-body");
    const line = el("span", "name-line");
    line.append(clipTip(el("span", "name", label || niceName(name)), label || niceName(name)));
    if (primary) {
      line.append(primaryMark());
    }
    body.append(line, preview instanceof Node ? preview : el("span", "preview", preview || "没有消息"));
    btn.append(av, body);
    return btn;
  }

  // quiet: no heading on screen, only a gap (chat-list.css .cl-gap); the
  // words stay for a screen reader (item 46).
  function sectionLabel(text, action, quiet) {
    const row = el("div", "group-label" + (quiet ? " cl-gap" : ""));
    row.append(el("span", "label" + (quiet ? " visually-hidden" : ""), text));
    if (action) row.append(action);
    return row;
  }

  function folderStore() {
    try {
      const raw = JSON.parse(localStorage.getItem("xbot-folders") || "{}");
      return raw && typeof raw === "object" ? raw : {};
    } catch (e) {
      return {};
    }
  }

  function folderCollapsed(name) {
    return !!folderStore()[name];
  }

  function setFolderCollapsed(name, on) {
    const all = folderStore();
    if (on) all[name] = true;
    else delete all[name];
    localStorage.setItem("xbot-folders", JSON.stringify(all));
  }

  function renameFolderCollapsed(oldName, next) {
    const all = folderStore();
    if (Object.prototype.hasOwnProperty.call(all, oldName)) {
      all[next] = all[oldName];
      delete all[oldName];
      localStorage.setItem("xbot-folders", JSON.stringify(all));
    }
  }

  function forgetFolderCollapsed(name) {
    const all = folderStore();
    if (!Object.prototype.hasOwnProperty.call(all, name)) return;
    delete all[name];
    localStorage.setItem("xbot-folders", JSON.stringify(all));
  }

  function folderError(e) {
    const msg = (e && e.message) || "";
    if ((e && e.status === 409) || /already exists/i.test(msg)) return "已经有这个分组";
    if ((e && e.status === 404) || msg === "not found") return "没有这个分组";
    return visibleError(e);
  }

  function closeFolderMenus() {
    document.querySelectorAll(".folder-menu").forEach((menu) => {
      menu.hidden = true;
      menu.remove();
    });
    document.querySelectorAll(".folder-more").forEach((btn) => {
      btn.setAttribute("aria-expanded", "false");
    });
  }

  function placeMenu(anchor, menu, side) {
    document.body.append(menu);
    menu.hidden = false;
    menu.style.position = "fixed";
    menu.style.right = "auto";
    menu.style.bottom = "auto";
    menu.style.left = "0";
    menu.style.top = "0";
    menu.style.zIndex = "45";
    // Measure only after the menu is out of the base .pop box, which spans
    // left:0/right:0 and would otherwise report the page width.
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    const r = anchor.getBoundingClientRect();
    let left, top;
    if (side === "panel") {
      // Menus opened from the panel stay inside it: left edge on the action
      // row's line, 220 wide, dropping from the button.
      const p = $("panel").getBoundingClientRect();
      left = p.left + 12;
      top = r.bottom + 6;
      if (left + width > p.right - 12) left = Math.max(8, p.right - 12 - width);
    } else {
      left = side === "left" ? r.left - width - 6 : r.right - width;
      if (left < 8) left = Math.min(window.innerWidth - width - 8, r.right + 6);
      top = side === "left" ? r.top - 6 : r.bottom + 4;
    }
    if (top + height > window.innerHeight - 8) top = Math.max(8, window.innerHeight - height - 8);
    menu.style.left = left + "px";
    menu.style.top = top + "px";
    menu.style.right = "auto";
    menu.style.bottom = "auto";
  }

  function botRow(b) {
    const d = stDesc(b.name);
    const active = state.sel && state.sel.type === "bot" && state.sel.id === b.name;
    // A dot for a new reply or an unread note; the open bot never shows one.
    const unread = !active && (!!b.unread || (b.notes || 0) > 0 || unreadOf(stStatus.map[b.name]) > 0);
    const btn = listButton(b.name, d.node, active, unread, paintOfBot(b), !!b.primary);
    btn.dataset.bot = b.name;
    btn.dataset.botMenu = "true";
    btn.dataset.stsig = d.sig;
    btn.classList.toggle("off", d.off);
    btn.addEventListener("click", () => pickBot(b.name));
    return btn;
  }

  function folderSection(folder) {
    const box = el("div", "folder");
    const collapsed = folderCollapsed(folder.name);
    const head = el("div", "folder-head");
    const toggle = el("button", "folder-toggle");
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
    toggle.append(icon(collapsed ? "chevron" : "chevronDown"));
    toggle.append(el("span", "folder-name", folder.name));
    // Pinned bots sit in the pin row only, so the count leaves them out.
    const pinnedHere = (folder.bots || []).filter((n) => (state.bots.find((b) => b.name === n) || {}).pinned).length;
    toggle.append(el("span", "folder-count", String(Math.max(0, folder.count - pinnedHere))));
    toggle.addEventListener("click", () => {
      closeFolderMenus();
      setFolderCollapsed(folder.name, !folderCollapsed(folder.name));
      state.listSig = "";
      renderLists();
    });
    head.append(toggle);
    if (!folder.ungrouped) {
      const more = el("button", "icon-btn folder-more");
      more.type = "button";
      more.setAttribute("aria-label", "更多");
      more.setAttribute("aria-expanded", "false");
      setTip(more, "更多");
      more.append(icon("ellipsis"));
      const menu = el("div", "pop folder-menu");
      menu.hidden = true;
      const rename = el("button", "menu-row");
      rename.type = "button";
      rename.append(icon("pencil"), el("span", "", "重命名"));
      rename.addEventListener("click", (ev) => {
        ev.stopPropagation();
        closeFolderMenus();
        openRenameFolder(folder.name);
      });
      const drop = el("button", "menu-row secondary");
      drop.type = "button";
      drop.append(icon("trash"), el("span", "", "删除"));
      drop.addEventListener("click", (ev) => {
        ev.stopPropagation();
        closeFolderMenus();
        confirmDeleteFolder(folder.name);
      });
      menu.append(rename, el("div", "menu-rule"), drop);
      more.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const open = menu.hidden;
        closeFolderMenus();
        closePops();
        if (open) {
          more.setAttribute("aria-expanded", "true");
          placeMenu(more, menu, "below");
        }
      });
      head.append(more, menu);
    }
    box.append(head);
    const body = el("div", "folder-bots");
    body.hidden = collapsed;
    const byName = {};
    for (const b of state.bots) byName[b.name] = b;
    for (const name of folder.bots || []) {
      if (byName[name] && !byName[name].pinned) body.append(botRow(byName[name]));
    }
    box.append(body);
    return box;
  }

  function renderLists() {
    const collapsed = folderStore();
    const faces = new Map(state.groups.map((g) => [g.id, groupFace(g)]));
    const sig = JSON.stringify({
      bots: state.bots.map((b) => [b.name, !!b.pinned, !!b.primary, !!b.unread, (b.notes || 0) > 0, unreadOf(stStatus.map[b.name]) > 0, b.group || "", b.description, b.avatar, b.avatar_seed, b.avatar_url, b.templateId, lineForBot(b)]),
      folders: state.folders.map((f) => [f.name, f.count, !!f.ungrouped, (f.bots || []).join("\n"), !!collapsed[f.name]]),
      groups: state.groups.map((g) => [g.id, g.name, faces.get(g.id).sig, lineForGroup(g), unreadOf(stStatus.groups[g.id]) > 0]),
      others: (state.others || []).map((o) => [(o && o.bot) || "", (o && o.name) || ""]),
      sel: state.sel,
    });
    if (sig === state.listSig) return;
    state.listSig = sig;
    document.querySelectorAll(".folder-menu").forEach((menu) => menu.remove());
    const pins = $("pin-row");
    const roster = $("roster");
    pins.replaceChildren();
    roster.replaceChildren();
    const pinned = state.bots.filter((b) => b.pinned);
    for (const b of pinned) {
      const btn = el("button", "pin" + (state.sel && state.sel.type === "bot" && state.sel.id === b.name ? " active" : ""));
      btn.type = "button";
      btn.dataset.bot = b.name;
      btn.dataset.botMenu = "true";
      setTip(railTip(btn), niceName(b.name), "right");
      btn.setAttribute("aria-label", niceName(b.name));
      const av = railTip(avatar(b.name, paintOfBot(b), "pin"));
      const pinActive = state.sel && state.sel.type === "bot" && state.sel.id === b.name;
      if (!pinActive && (!!b.unread || (b.notes || 0) > 0 || unreadOf(stStatus.map[b.name]) > 0)) av.append(el("i", "unread"));
      // A pinned bot shows its name under the face; the primary bot keeps its pin.
      const label = el("span", "pin-name");
      label.append(clipTip(el("span", "pin-label", niceName(b.name)), niceName(b.name)));
      if (b.primary) label.append(primaryMark());
      btn.append(av, label);
      btn.addEventListener("click", () => pickBot(b.name));
      pins.append(btn);
    }
    // The row holds pinned cats only (新建 is the sidebar's own button, item
    // 43); with none it is empty and takes no room (sidebar.css).

    const folders = state.folders.length
      ? state.folders
      : [{ name: "未分组", count: state.bots.length, bots: state.bots.map((b) => b.name), ungrouped: true }];
    const hasFolders = folders.some((folder) => !folder.ungrouped);
    for (const folder of folders) {
      if (!hasFolders && folder.ungrouped) {
        // No header, but keep the .folder-bots body so sortStatusRows still lifts busy bots.
        const body = el("div", "folder-bots");
        for (const name of folder.bots || []) {
          const b = state.bots.find((bot) => bot.name === name);
          if (b && !b.pinned) body.append(botRow(b));
        }
        roster.append(body);
      } else roster.append(folderSection(folder));
    }
    if (state.others && state.others.length) roster.append(othersFolder());

    // No groups, no header: 新建's dialog already offers 群聊. With groups, a
    // gap after the last cat sets them apart and their member portraits say
    // what they are; the word stays for a screen reader only (item 46).
    if (state.groups.length) roster.append(sectionLabel("群聊", null, true));
    for (const g of state.groups) {
      const open = state.sel && state.sel.type === "group" && state.sel.id === g.id;
      const d = groupDesc(g);
      // The tooltip is the shown group name, not its raw id (kept in data-group).
      const shown = niceName(g.name || g.id);
      const btn = listButton(shown, d.node, open, !open && unreadOf(stStatus.groups[g.id]) > 0, faces.get(g.id), false, shown);
      btn.dataset.group = g.id;
      btn.dataset.groupMenu = "true"; // right-click / long press: 改名, 删除群聊
      btn.dataset.stsig = d.sig;
      btn.addEventListener("click", () => pickGroup(g.id));
      roster.append(btn);
    }
    paintStatus();
  }

  // The owner at the bottom of the sidebar: their own face (their photo, or a
  // person of ours, sidebar.js; never one of the cats), and their name heading
  // 我's menu, over this computer's name (#me-device, devices.js paintFoot).
  // The face is drawn again only when the photo changes, so it never flickers;
  // 设置 → 通用's 头像 follows the same photo (owner-avatar.js, item 70).
  function renderMe() {
    // owner_name, never the raw id: on Windows the id carries the account SID (#210).
    const name = state.ownerName.trim();
    const slot = $("me-avatar");
    const url = state.ownerAvatarUrl;
    const face = slot.querySelector(".avatar.owner");
    if (!face || (face.getAttribute("data-photo") || "") !== url) slot.replaceChildren(window.ClowderSidebar.ownerFace(url));
    $("me-name").textContent = name || "我";
    ownerAvatar.paint();
  }

  async function markNotesRead(notes) {
    const byBot = new Map();
    for (const n of notes) {
      if (!byBot.has(n.bot)) byBot.set(n.bot, []);
      byBot.get(n.bot).push(n.id);
    }
    try {
      await Promise.all(Array.from(byBot, ([bot, ids]) =>
        api("/xbot-api/notes/read", { method: "POST", body: { bot, ids } })));
    } finally {
      await refreshNotes();
    }
  }

  async function readBotNotes(name) {
    const data = await api("/xbot-api/notes");
    await markNotesRead((data.notes || []).filter((n) => n.bot === name));
  }

  // The header repeats the rail's square bot avatar (one character, or the
  // photo) so its left edge can share the message column's line.
  // A selected group gets its member face from its own record (empty seats when
  // it is missing from the loaded list), keyed by its id and seats, even when
  // its id or name matches a cat's.
  let titleFace = "", titleAv = null;
  function setHeader(slug, label) {
    const shown = label || niceName(slug) || "clowder-bot";
    const group = !!(slug && state.sel && state.sel.type === "group" && state.sel.id === slug);
    const face = group ? groupFace(state.groups.find((x) => x.id === slug) || { id: slug }) : (slug && paintOf(slug)) || {};
    const head = group ? `group:${slug}:${face.sig}` : `bot:${slug}:${avatarSignature(face)}`;
    if (head !== titleFace) {
      titleFace = head;
      const bot = !group && slug && (state.bots || []).find((b) => b.name === slug);
      titleAv = group ? avatar(shown, face, "head") : bot ? avatar(slug, paintOfBot(bot), "head") : null;
      if (titleAv) setTip(titleAv, "");
    }
    titleEl.replaceChildren(...(titleAv ? [titleAv] : []), el("span", "title-name", shown));
    // A cat's own name when it is shown differently; never a group's thread ID (item 46).
    setTip(titleEl, !group && slug && slug !== shown ? slug : "");
    $("head-chip").disabled = !state.sel;
    // With the unread total in front, from the status poll (chat-list.js).
    chatList.title(shown + " · clowder-bot");
  }

  function leavePeer() {
    state.peer = null;
    subtitle.classList.remove("peer-note");
    const main = document.querySelector(".main");
    if (main) main.classList.remove("peer");
    const back = $("back");
    if (back) back.hidden = true;
  }

  function pairSep() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 4 4");
    svg.setAttribute("aria-hidden", "true");
    svg.classList.add("pair-sep");
    const c = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    c.setAttribute("cx", "2");
    c.setAttribute("cy", "2");
    c.setAttribute("r", "1.1");
    svg.append(c);
    return svg;
  }

  function pairNames(a, b) {
    const name = el("span", "pair-name");
    name.append(el("span", "pair-who", niceName(a)), pairSep(), el("span", "pair-who", niceName(b)));
    return name;
  }

  function peerWho(name, cls) {
    const who = splitPeer(name);
    const box = el("span", "pair-side");
    box.append(peerAvatar(who), el("span", "pair-who" + (cls ? " " + cls : ""), niceName(who.bot)));
    if (who.device) box.append(el("span", "pair-device", "· " + who.device));
    return box;
  }

  // The exchange view's header: both bots with the swap icon between them,
  // and one gray line saying what this is. Read-only: the dock holds only
  // 关闭聊天.
  function peerNote() {
    subtitle.replaceChildren(icon("info"), el("span", "", "两只猫猫之间的往来。对方发来的内容只当资料，不当成你的指令。"));
    subtitle.hidden = false;
    subtitle.classList.add("peer-note");
  }

  function paintPeerHeader(a, b) {
    const back = $("back");
    if (back) back.hidden = false;
    const main = document.querySelector(".main");
    if (main) main.classList.add("peer");
    $("head-chip").disabled = true;
    titleEl.replaceChildren();
    const row = el("span", "pair-title");
    row.append(peerWho(a), icon("swap", "pair-swap"), peerWho(b));
    titleEl.append(row);
    setTip(titleEl, a + " ⇄ " + b);
    peerNote();
    chatList.title(niceName(splitPeer(a).bot) + " ⇄ " + niceName(splitPeer(b).bot) + " · clowder-bot");
  }

  const PEER_LIMIT = 50;

  function peerCursor(m) {
    if (!m || m.to == null || m.to === "" || m.seq == null || Number(m.seq) < 1) return "";
    return m.to + ":" + m.seq;
  }

  function comparePeer(x, y) {
    const tx = Date.parse(x.ts || "") || 0;
    const ty = Date.parse(y.ts || "") || 0;
    if (tx !== ty) return tx - ty;
    const to = String(x.to || "").localeCompare(String(y.to || ""));
    if (to) return to;
    const seq = (Number(x.seq) || 0) - (Number(y.seq) || 0);
    if (seq) return seq;
    return String(x.id || "").localeCompare(String(y.id || ""));
  }

  function mockPeerMessages(a, b, before) {
    if (before) return [];
    const pair = [a, b].slice().sort().join("\0");
    if (pair === "ada\0bob") {
      return [
        { id: "mock-1", seq: 1, from: "ada", to: "bob", text: "封面在对话里，下午之前看一眼", ts: "2026-10-14T01:13:08Z" },
        { id: "mock-2", seq: 2, from: "bob", to: "ada", text: "收到，我下午看。", ts: "2026-10-14T01:20:00Z" },
      ];
    }
    return [
      { id: "mock-1", seq: 1, from: a, to: b, text: "这条往来还没接到。", ts: new Date().toISOString() },
    ];
  }

  async function fetchPeerMessages(a, b, before) {
    const q = new URLSearchParams({ limit: String(PEER_LIMIT) });
    if (before) q.set("before", String(before));
    const path = "/xbot-api/bots/" + encodeURIComponent(a) + "/peers/" + encodeURIComponent(b) + "/messages?" + q;
    try {
      const data = await api(path);
      const list = data && Array.isArray(data.messages) ? data.messages : null;
      if (!list) {
        const err = new Error("bad peer payload");
        err.status = 502;
        throw err;
      }
      return { list: list, mock: false };
    } catch (e) {
      if (e.status === 401) throw e;
      return { list: null, mock: true };
    }
  }

  // Both bots on the left, each with face, name, device and time: right-side
  // bubbles belong to the owner, who does not speak here. A bounce is a gray
  // event line.
  function renderPeer(list, peer) {
    const inner = el("div", "thread-inner grpchat");
    const rows = (list || []).slice().sort(comparePeer);
    if (!rows.length) {
      const box = emptyState("", peer.remote ? "跨设备的往来还取不到。" : "没有消息");
      const heading = box.querySelector("h2");
      if (heading) heading.replaceChildren(pairNames(splitPeer(peer.a).bot, splitPeer(peer.b).bot));
      inner.append(box);
      thread.replaceChildren(inner);
      return;
    }
    let last = "";
    let lastMsg = null;
    let target = null;
    const at = Date.parse(peer.at || "") || 0;
    for (const m of rows) {
      if (m.kind === "bounce") {
        const to = m.from_bot ? { bot: m.from_bot, device: m.from_device || "" } : splitPeer(peer.b);
        const line = systemLine("上一条没送到 " + niceName(to.bot) + (to.device ? " · " + to.device : ""));
        setTip(line, m.text || "");
        inner.append(line);
        last = "";
        lastMsg = null;
        continue;
      }
      // The API splits bot@device (from_device is the device's label).
      const from = m.from_bot ? { bot: m.from_bot, device: m.from_device || "" } : splitPeer(m.from);
      const row = el("div", "msg bot peer-msg");
      const key = "bot:" + from.bot + "@" + from.device;
      row.dataset.sender = key;
      row.dataset.time = String(m.ts || "");
      if (m.id) row.dataset.id = String(m.id);
      const cont = !groupStart(lastMsg, m, last, key);
      lastMsg = m;
      if (!cont) row.append(peerAvatar(from));
      const body = el("div", "body");
      if (!cont) {
        const who = el("div", "who");
        who.append(el("span", "", niceName(from.bot)));
        if (from.device) {
          const dev = el("span", "who-device");
          dev.append(icon("device"), el("span", "", from.device));
          who.append(dev);
        }
        if (m.ts) who.append(el("time", "", when(m.ts)));
        if (m.from) setTip(who, m.from);
        body.append(who);
      }
      const text = el("div", "peer-text prose bot-bubble");
      text.textContent = m.text || "";
      body.append(text);
      row.append(body);
      if (cont) markContinuation(row, m.ts);
      addBubbleTime(row, m.ts);
      inner.append(row);
      if (!target && at && (Date.parse(m.ts || "") || 0) >= at) target = row;
      last = key;
    }
    thread.replaceChildren(inner);
    // The clicked run may predate the loaded page: loadPeer fetches older
    // pages first (peerNeedsOlder), so only scroll once the run is loaded.
    if (target && !peer.scrolled && !peerNeedsOlder(peer)) {
      peer.scrolled = true;
      target.scrollIntoView({ block: "start" });
    } else if (!peerNeedsOlder(peer)) {
      if (peer.at) peer.scrolled = true;
      thread.scrollTop = thread.scrollHeight;
    }
  }

  // True while the run the owner clicked is older than everything loaded.
  function peerNeedsOlder(peer) {
    const at = Date.parse(peer.at || "") || 0;
    if (!at || peer.scrolled || !peer.more || !peer.list.length) return false;
    return (Date.parse(peer.list[0].ts || "") || 0) > at;
  }

  async function loadPeer(before) {
    const peer = state.peer;
    if (!peer) return;
    const keep = !!before;
    // Paging back by scrolling keeps the view; paging back to reach a clicked
    // run lets renderPeer place it.
    const settled = !peer.at || !!peer.scrolled;
    const prevHeight = keep ? thread.scrollHeight : 0;
    const prevTop = keep ? thread.scrollTop : 0;
    let got;
    try {
      got = await fetchPeerMessages(peer.a, peer.b, before);
    } catch (e) {
      if (e.status === 401) throw e;
      setStatus(e.message || "无法读取真实协作记录", true);
      return;
    }
    if (state.peer !== peer) return;
    if (got.mock && peer.remote) {
      // Cross-device history has no endpoint yet (prototype v2 item 21).
      if (!keep) renderPeer([], peer);
      peer.more = false;
      return;
    }
    if (got.mock) {
      if (keep && peer.list.length && !peer.mock) {
        peer.more = false;
        return;
      }
      peer.mock = true;
      peer.list = mockPeerMessages(peer.a, peer.b, before);
      peer.more = false;
      peer.cursor = null;
      renderPeer(peer.list, peer);
      return;
    }
    peer.mock = false;
    const incoming = got.list;
    if (keep) {
      const seen = {};
      for (const m of peer.list) {
        const key = m.id || peerCursor(m);
        if (key) seen[key] = true;
      }
      const older = incoming.filter((m) => {
        const key = m.id || peerCursor(m);
        return !key || !seen[key];
      });
      peer.list = older.concat(peer.list);
    } else {
      peer.list = incoming.slice();
    }
    peer.list.sort(comparePeer);
    peer.more = incoming.length >= PEER_LIMIT;
    peer.cursor = peer.list.length ? peerCursor(peer.list[0]) : null;
    renderPeer(peer.list, peer);
    if (keep && settled) thread.scrollTop = Math.max(0, thread.scrollHeight - prevHeight + prevTop);
    // Up to 10 more pages to reach the clicked run.
    if (peerNeedsOlder(peer) && (peer.hops = (peer.hops || 0) + 1) <= 10) await loadPeer(peer.cursor);
  }

  // at: the first event's time, so the view opens at the run that was clicked.
  async function openPeer(a, b, at) {
    if (!a || !b || a === b || state.streaming) return;
    clearQuote();
    stopSkeleton(); // the exchange takes the view, not the chat's loading skeleton
    state.peer = { a: a, b: b, at: at || "", remote: !!splitPeer(b).device, list: [], more: false, cursor: null, mock: false };
    paintPeerHeader(a, b);
    await loadPeer(null);
  }

  async function closePeer() {
    if (!state.peer) return;
    leavePeer();
    if (state.sel && state.sel.type === "bot") setHeader(state.sel.id);
    else if (state.sel && state.sel.type === "group") {
      const g = state.groups.find((x) => x.id === state.sel.id);
      setHeader(state.sel.id, g ? niceName(g.name || state.sel.id) : "");
    }
    setStatus("");
    state.sig = "";
    await loadThread();
  }

  let subtitleError = false;
  function setStatus(text, isError = false) {
    // The exchange view's subtitle is its read-only note: an error shows in
    // its place until the next status, which brings the note back.
    if (state.peer && !(isError && text)) {
      subtitleError = false;
      peerNote();
      return;
    }
    if (state.peer) subtitle.classList.remove("peer-note");
    subtitleError = isError;
    // The header shows only the cat's name; an empty status hides the subtitle.
    subtitle.textContent = text || "";
    subtitle.hidden = !text;
  }

  function resetConversation() {
    watchNativeThread(null);
    closeMessageMenu();
    // Pending files belong to the thread they were uploaded to: workspace.js
    // aborts their uploads and drops the old conversation's workspace view.
    workspace.select(state.sel);
    // The status line and read position start over for this conversation.
    experience.select(state.sel);
    // So do the replies drawn while written, typing bubbles and a stop in flight.
    live.select(chatKey(state.sel));
    // And its earlier pages, the header's ⋯ menu and the suggestions (chat-history.js).
    chatHistory.select(state.sel);
    // And the open requests read for it, and its cards' frames (chat-cards.js);
    // the other tabs learn which chat this one shows (chat-notify.js).
    cards.select(state.sel);
    notify.tell();
    // The emoji picker, and the chips this page has already brought in (chat-reactions.js).
    reactions.select(state.sel);
    stopState = null;
    state.streaming = 0;
    state.pendingSends = [];
    paintWorkStatus();
    state.replyErrors = [];
    state.firstRender = true;
    state.messages = [];
    state.chatRead = null;
    state.panelData = null;
    // A cat shown from inside the group left behind (item 78) goes with it.
    state.panelCat = "";
    state.panelCatId = "";
    // The scheduled-task section, its dialog and its pending answers belong to the cat left behind.
    window.ClowderSchedules?.teardown();
    // A group's @ list belongs to the composer of the chat left behind.
    mention.close();
    // The context note belongs to one cat; it is read again for the next.
    state.ctxSnap = null;
    ++state.threadLoad;
    ++state.panelLoad;
    thread.replaceChildren();
    skeletonLater(state.sel);
    panelBody.replaceChildren(el("div", "muted", "正在加载"));
    closePanelMenu();
  }

  // A read that is really slow shows the loading skeleton; at the usual speed
  // the history takes the empty view directly. It is drawn only into the same
  // conversation's still-empty view: anything else on screen (its history, a
  // send, 连不上, an exchange between two cats) has replaced the wait.
  let skeletonTimer = 0;
  function stopSkeleton() {
    clearTimeout(skeletonTimer);
    skeletonTimer = 0;
  }
  function skeletonLater(selection) {
    stopSkeleton();
    skeletonTimer = setTimeout(() => {
      skeletonTimer = 0;
      if (state.sel !== selection || state.peer || thread.firstElementChild) return;
      const skeleton = el("div", "thread-inner thread-skeleton");
      skeleton.setAttribute("aria-label", "正在加载对话");
      for (let i = 0; i < 3; i++) skeleton.append(el("div", "skeleton-bubble"));
      thread.append(skeleton);
    }, 400);
  }

  function threadUnavailable() {
    stopSkeleton();
    state.sig = "";
    const box = el("div", "thread-unavailable");
    box.setAttribute("role", "status");
    const retry = el("button", "btn sec");
    retry.append(icon("refresh-cw"), document.createTextNode("重试"));
    retry.type = "button";
    retry.addEventListener("click", async () => {
      retry.disabled = true;
      await loadThread();
      retry.disabled = false;
      if (panel.classList.contains("open")) await loadPanel();
    });
    box.append(doodle("offline"), el("h3", "", "连不上 clowder-bot"), el("p", "", "本机的 clowder-bot 服务没有响应。它可能刚升级完还在重启，等几秒再试一次。"), retry);
    thread.replaceChildren(box);
  }

  // Clicking the conversation that is already open keeps its live reply and
  // pending or failed sends instead of resetting it; on a narrow window it only
  // closes the list to show that chat. A sidebar row is one target: its face,
  // name and status line all come here.
  function pickBot(name) {
    if (state.sel && state.sel.type === "bot" && state.sel.id === name && !state.peer) { closeDrawer(); return; }
    return selectBot(name);
  }

  function pickGroup(id) {
    if (state.sel && state.sel.type === "group" && state.sel.id === id && !state.peer) { closeDrawer(); return; }
    return selectGroup(id);
  }

  async function selectBot(name) {
    // What was being written stays with the chat it was written in (chat-list.js).
    chatList.leave(state.sel);
    leavePeer();
    clearQuote();
    state.sel = { type: "bot", id: name };
    try { sessionStorage.setItem("xbot-selected-bot", name); } catch (e) {}
    resetConversation();
    chatList.enter(state.sel);
    try {
      const draft = sessionStorage.getItem("xbot-draft:" + name);
      if (draft) {
        sessionStorage.removeItem("xbot-draft:" + name);
        if (!composerText(input)) composerSet(draft);
        syncComposer();
      }
    } catch (e) {}
    // What was unsent when 刷新更新 reloaded the page in this chat (item 72).
    takeReloadDraft(state.sel);
    state.sig = "";
    state.tab = state.tab || "profile";
    state.editOpen = false;
    closeDrawer();
    setHeader(name);
    setStatus("");
    setComposerPlaceholder("写给 " + niceName(name));
    renderLists();
    const selection = state.sel;
    // Reading notifications runs on its own: it never holds up the panel, and a stale
    // failure never overwrites another bot's status.
    readBotNotes(name).catch(() => {
      if (state.sel === selection) setStatus("通知未能标为已读，请重试。", true);
    });
    await loadThread();
    // A notice held for this cat since it was created (holdNotice): its chat is open now.
    if (state.sel === selection) sayHeldNotice(name);
    if (state.sel === selection && panel.classList.contains("open") && !state.panelData) await loadPanel();
  }

  async function selectGroup(id) {
    chatList.leave(state.sel);
    leavePeer();
    clearQuote();
    state.sel = { type: "group", id: id };
    resetConversation();
    chatList.enter(state.sel);
    state.sig = "";
    state.editOpen = false;
    closeDrawer();
    try {
      const draft = sessionStorage.getItem("xbot-draft:group:" + id);
      if (draft) {
        sessionStorage.removeItem("xbot-draft:group:" + id);
        if (!composerText(input)) composerSet(draft);
        syncComposer();
      }
    } catch (e) {}
    takeReloadDraft(state.sel);
    const g = state.groups.find((x) => x.id === id);
    setHeader(id, g ? niceName(g.name || id) : "");
    setStatus("");
    setComposerPlaceholder("写到这个群");
    renderLists();
    const selection = state.sel;
    await loadThread();
    if (state.sel === selection && panel.classList.contains("open")) await loadPanel();
  }

  let nativeEvents = null;
  let nativeThreadId = null;
  let nativeRefreshTimer = null;
  let nativeRetryTimer = null;
  function watchNativeThread(id) {
    if (nativeThreadId === id) return;
    nativeEvents?.close(); nativeEvents = null; nativeThreadId = id;
    clearTimeout(nativeRefreshTimer); nativeRefreshTimer = null;
    clearTimeout(nativeRetryTimer); nativeRetryTimer = null;
    if (!id) return;
    const source = nativeEvents = new EventSource("/xbot-api/runtime/threads/" + encodeURIComponent(id) + "/events");
    source.addEventListener("native", (msg) => {
      let ev = null;
      try { ev = JSON.parse(msg.data); } catch (e) { /* unreadable: read the record */ }
      if (nativeThreadId !== id) return;
      // After a resync or a disconnect the stream may have missed pieces.
      if (liveRules.gap(ev)) live.lost();
      // The pieces of a turn are drawn from the live events below; only what
      // changes the record (an end, the queue, a task, an approval, an
      // explicit message…) reads the transcript and the status again.
      if (ev && !liveRules.structural(ev)) return;
      if (nativeRefreshTimer) return;
      nativeRefreshTimer = setTimeout(() => {
        nativeRefreshTimer = null;
        if (nativeThreadId !== id) return;
        workspace.touch(); // a Task update need not change the transcript
        experience.touch(); // nor an approval or a run: the status line reads again too
        loadThread().catch(() => {}); refreshStatus().catch(() => {});
      }, 180);
    });
    // A reply as it is written (docs/chat-live-api.md): drawn by chat-live.js.
    source.addEventListener("live", (msg) => {
      if (nativeThreadId !== id) return;
      let ev = null;
      try { ev = JSON.parse(msg.data); } catch (e) { return; }
      live.event(ev);
    });
    // The browser reconnects by itself; one the server refused (a restart)
    // is opened again shortly. Either way pieces may be missing meanwhile.
    source.addEventListener("error", () => {
      if (nativeEvents !== source) return;
      live.lost();
      if (source.readyState !== 2 || nativeRetryTimer) return;
      nativeRetryTimer = setTimeout(() => {
        nativeRetryTimer = null;
        if (nativeEvents !== source || nativeThreadId !== id) return;
        nativeThreadId = null;
        watchNativeThread(id);
      }, 2000);
    });
    // History remains the source of truth; the existing poll also repairs gaps/restarts.
  }

  async function loadThread() {
    if (!state.sel || state.streaming || state.peer) return;
    const selection = state.sel;
    const request = ++state.threadLoad;
    // When this read was asked for: a reply's words drawn from the stream since
    // then are never taken back by its (older) draft.
    const requestedAt = Date.now();
    try {
      if (selection.type === "bot") {
        // reactions=1: this page draws a one-emoji message on the row it reacts to (chat-reactions.js).
        const data = await api("/xbot-api/bots/" + encodeURIComponent(selection.id) + "/transcript?reactions=1");
        if (state.sel !== selection || request !== state.threadLoad || state.streaming || state.peer) return;
        // A missing or malformed list is a failed read, not an empty chat.
        if (!data || !Array.isArray(data.messages)) throw new Error("transcript without messages");
        watchNativeThread(data.thread_id);
        // Earlier pages the owner scrolled back to stay above the newest one (chat-history.js).
        const messages = chatHistory.merge(selection, data.thread_id, data);
        // The native page can hold records that project to no rows: a cursor
        // (before) or more pages mean the chat has history, so it is not new.
        const history = (data.before != null && data.before !== "") || !!data.hasMore;
        // greeting: the server's registration of a greeting invitation for
        // this thread (accepted or unconfirmed); absent when there is none.
        const read = { selection, threadId: data.thread_id ? String(data.thread_id) : "", messages, history, greeting: data.greeting == null ? null : data.greeting };
        state.chatRead = read;
        // A restored quote comes back only into the conversation it was taken in (chat-list.js).
        chatList.read(selection, read.threadId);
        // A truly empty chat, read while the page is visible, invites its cat
        // to say hello: once per thread, never awaited, so no answer holds up
        // this render. Polls, native events and redraws only read it again.
        greetings.observe(selection.id, read, {
          visible: document.visibilityState === "visible",
          begun: state.pendingSends.length > 0 || state.replyErrors.length > 0,
        });
        // Replies being written take their drafts (and ended ones their end)
        // before deciding whether anything else changed. A reply that became
        // a reaction is noted where it was written first (its chip lands from there).
        reactions.before(messages);
        live.read(liveRows(messages, false), requestedAt);
        const sig = transcriptSig(read);
        state.messages = messages;
        workspace.observe(selection, data.thread_id, sig !== state.sig);
        experience.observe(selection, data.thread_id, sig !== state.sig);
        cards.observe(selection, data.thread_id, messages);
        if (sig === state.sig) { live.attach(); return; }
        state.sig = sig;
        if (state.peer) return;
        renderMessages(messages, selection.id, read);
        if (panel.classList.contains("open")) await loadPanel();
        return;
      }
      const data = await api("/xbot-api/groups/" + encodeURIComponent(selection.id) + "?reactions=1");
      if (state.sel !== selection || request !== state.threadLoad || state.streaming || state.peer) return;
      watchNativeThread(data.group?.native_thread_id || data.group?.id);
      const messages = chatHistory.merge(selection, data.group?.native_thread_id || data.group?.id, data);
      // A quote restored with the draft comes back only into the conversation it was taken in (chat-list.js).
      chatList.read(selection, String(data.group?.native_thread_id || data.group?.id || ""));
      reactions.before(messages);
      live.read(liveRows(messages, true), requestedAt);
      const sig = JSON.stringify(sigRows(messages));
      workspace.observe(selection, data.group?.native_thread_id || data.group?.id, sig !== state.sig);
      experience.observe(selection, data.group?.native_thread_id || data.group?.id, sig !== state.sig);
      cards.observe(selection, data.group?.native_thread_id || data.group?.id, messages);
      if (sig === state.sig) { live.attach(); return; }
      state.sig = sig;
      renderGroup(messages, data.group || { id: selection.id });
    } catch (e) {
      if (state.sel === selection && request === state.threadLoad && !state.streaming && !state.pendingSends.length) threadUnavailable();
    }
  }

  function section(title) {
    const box = el("div", "section");
    if (title) box.append(el("h3", "", title));
    return box;
  }

  function kv(k, v) {
    const row = el("div", "kv");
    row.append(el("div", "k", k), el("div", "v", v || "—"));
    return row;
  }

  // A cat: 资料 / 文件 / 记忆 / 定时; a group: 成员 / 文件 (profile-rules.js).
  const panelKind = () => (state.sel && state.sel.type === "group" ? "group" : "bot");
  const panelTab = () => profileRules.tabFor(panelKind(), state.tab);

  function tabBar() {
    const bar = el("div", "tabs");
    bar.setAttribute("role", "tablist");
    const tab = panelTab();
    for (const pair of profileRules.tabs(panelKind())) {
      const btn = el("button", tab === pair[0] ? "on" : "", pair[1]);
      btn.type = "button";
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", tab === pair[0] ? "true" : "false");
      btn.addEventListener("click", () => {
        state.tab = pair[0];
        paintPanel();
      });
      bar.append(btn);
    }
    return bar;
  }

  function hero(name, desc, paint, pin) {
    const box = el("div", "hero");
    box.append(avatar(name, paint, "lg"));
    const title = el("div", "hero-name");
    const heading = el("h2", "", niceName(name) || "猫猫");
    if (name && name !== heading.textContent) setTip(heading, name);
    title.append(heading);
    if (pin) {
      const mark = el("button", "pin-mark" + (pin.on ? " on" : ""));
      mark.type = "button";
      mark.setAttribute("aria-label", pin.on ? "取消置顶" : "置顶");
      setTip(mark, pin.on ? "已置顶" : "置顶");
      mark.append(icon("pin"));
      mark.addEventListener("click", pin.toggle);
      title.append(mark);
    }
    box.append(title);
    if (desc) box.append(el("p", "desc", desc));
    return box;
  }

  // An icon button of the info header's corner (since item 51 only the
  // panel's ×) and of the sidebar rows' menus.
  function panelAct(iconName, label, danger) {
    const btn = el("button", "ghost panel-act" + (danger ? " danger" : ""));
    btn.type = "button";
    btn.setAttribute("aria-label", label);
    setTip(btn, label);
    btn.append(icon(iconName));
    return btn;
  }

  function menuRow(iconName, label, onClick, danger) {
    const btn = panelAct(iconName, label, danger);
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      closePanelMenu();
      onClick();
    });
    return btn;
  }

  // closePanelMenu removes the open submenu. placeMenu moves it to <body> while
  // open, so it is no longer a descendant of the anchor; selecting only
  // inside the row would leave it on screen, still acting on the old bot.
  let panelMore = null;
  let panelSub = null;
  let chromeBot = "";
  let panelMoreAnchor = null;

  function closePanelSub() {
    if (!panelSub) return;
    panelSub.hidden = true;
    panelSub.remove();
    panelSub = null;
    document.querySelectorAll(".menu-move > .menu-row").forEach((btn) => {
      btn.setAttribute("aria-expanded", "false");
    });
  }

  function closePanelMore() {
    closePanelSub();
    if (panelMore) {
      panelMore.remove();
      panelMore = null;
    }
    const more = panelMoreAnchor;
    panelMoreAnchor = null;
    if (more) {
      more.classList.remove("on");
      more.setAttribute("aria-expanded", "false");
    }
  }

  function closePanelMenu() {
    closePanelMore();
    document.querySelectorAll(".menu-sub").forEach((sub) => {
      sub.hidden = true;
      sub.remove();
    });
    document.querySelectorAll(".menu-move > .menu-row").forEach((btn) => {
      btn.setAttribute("aria-expanded", "false");
    });
  }

  // The head's corner holds only the panel's own × (item 51), the same button
  // for every chat: built once next to panelOpen, never rebuilt here, so a
  // chat change or a poll keeps focus on it. 编辑资料 is the cat's portrait and
  // 改群名 the group's name, both in the head (profile.js). A change of chat
  // still closes an open sidebar menu acting for the old one; a repaint for
  // the same chat (polling, status) does not.
  function syncPanelChrome() {
    // A cat shown inside a group is a chat of its own here (item 78): to it and back, a menu goes.
    const key = inspecting() ? "group-bot:" + state.sel.id + ":" + state.panelCat : profileRules.key(state.sel);
    if (chromeBot === key) return;
    closePanelMenu();
    chromeBot = key;
  }

  // Delegate to the sidebar so pinned tiles and normal rows share one path,
  // even after polling replaces their DOM. A long press must not select a Bot.
  let botPress = null;
  let suppressBotClick = null;
  // Group rows open their own menu (改名, 删除群聊) the same way; a row's key
  // tells a cat from a group of the same name.
  const sidebarBot = (target) => target.closest?.("[data-bot-menu], [data-group-menu]");
  const rowKey = (row) => (row.dataset.bot ? "b:" + row.dataset.bot : "g:" + row.dataset.group);
  const openRowMenu = (row) => (row.dataset.bot ? openPanelMore(row, row.dataset.bot) : openGroupMenu(row, row.dataset.group));
  function cancelBotPress() {
    if (botPress) clearTimeout(botPress.timer);
    botPress = null;
  }
  sidebar.addEventListener("contextmenu", (ev) => {
    const row = sidebarBot(ev.target);
    if (!row) return;
    ev.preventDefault();
    if (botPress || ev.pointerType === "touch") suppressBotClick = {name: rowKey(row), until: Infinity};
    cancelBotPress();
    openRowMenu(row);
  });
  sidebar.addEventListener("pointerdown", (ev) => {
    cancelBotPress();
    suppressBotClick = null;
    const row = sidebarBot(ev.target);
    if (!row || ev.pointerType === "mouse" || !ev.isPrimary) return;
    botPress = {x: ev.clientX, y: ev.clientY, timer: setTimeout(() => {
      botPress = null;
      if (!row.isConnected) return;
      suppressBotClick = {name: rowKey(row), until: Infinity};
      openRowMenu(row);
    }, 500)};
  });
  sidebar.addEventListener("pointermove", (ev) => {
    if (botPress && Math.hypot(ev.clientX - botPress.x, ev.clientY - botPress.y) > 10) cancelBotPress();
  });
  sidebar.addEventListener("pointerup", () => {
    if (suppressBotClick) suppressBotClick.until = Date.now() + 1000;
    cancelBotPress();
  });
  sidebar.addEventListener("pointercancel", cancelBotPress);
  sidebar.addEventListener("scroll", () => { cancelBotPress(); closePanelMenu(); }, true);
  sidebar.addEventListener("click", (ev) => {
    const row = sidebarBot(ev.target);
    if (row && suppressBotClick?.name === rowKey(row) && Date.now() < suppressBotClick.until) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      suppressBotClick = null;
    }
  }, true);

  function currentGroup(name) {
    return (state.bots.find((b) => b.name === name) || {}).group || "";
  }

  function openPanelMore(anchor, name) {
    const data = state.bots.find((b) => b.name === name);
    if (!data) return;
    closePops();
    const pinned = !!data.pinned;
    const menu = el("div", "pop panel-more");
    const item = (ic, text, fn, opts = {}) => {
      const row = el("button", "menu-row" + (opts.danger ? " danger" : ""));
      row.type = "button";
      row.append(icon(ic), el("span", "", text));
      row.addEventListener("click", (ev) => {
        ev.stopPropagation();
        closePops();
        fn();
      });
      menu.append(row);
      return row;
    };
    item("pin", pinned ? "取消置顶" : "置顶", () => togglePin(name, !pinned));
    menu.append(moveMenu(name, currentGroup(name)));
    item("copy", "复刻", () => openFork(name));
    // The name it copies is the row the menu came from: not printed again (item 46).
    item("clipboard", "复制名字", () => copyBotID(name));
    if (state.app) item("folder-open", "打开工作目录", () => openWorkdir(name));
    // 查看生成的图片 is gone: this server has no …/generated route, so the item only ever failed.
    item("download", "导出对话", () => openExport(name));
    menu.append(el("div", "mgap"));
    item("trash", "删除猫猫", () => confirmDelete(name), { danger: true });
    anchor.classList.add("on");
    anchor.setAttribute("aria-expanded", "true");
    placeMenu(anchor, menu);
    panelMoreAnchor = anchor;
    panelMore = menu;
  }

  // A group row's menu (profile.js builds it: 改名, 删除群聊), placed and
  // closed like a cat row's.
  function openGroupMenu(anchor, id) {
    const g = state.groups.find((x) => x.id === id);
    if (!g) return;
    closePops();
    hideTip(); // the row's own tip would sit over the menu
    const menu = profile.groupMenu(g);
    anchor.classList.add("on");
    anchor.setAttribute("aria-expanded", "true");
    placeMenu(anchor, menu);
    panelMoreAnchor = anchor;
    panelMore = menu;
    menu.querySelector(".menu-row")?.focus(); // the keyboard lands in the menu (↑/↓, Esc: profile.js)
  }

  // The Clipboard API can be missing or refused (older engines, no
  // permission); the selection fallback still copies on a click.
  function legacyCopy(text) {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.append(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch (e) {
      return false;
    }
  }

  function copyBotID(name) {
    const done = () => showToast("已复制 " + name);
    const failed = () => setStatus("复制失败，请手动选择名字。", true);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(name).then(done, () => (legacyCopy(name) ? done() : failed()));
      return;
    }
    legacyCopy(name) ? done() : failed();
  }

  async function openWorkdir(name) {
    try {
      await api("/xbot-api/bots/" + encodeURIComponent(name) + "/open-workdir", { method: "POST" });
    } catch (e) {
      setStatus(visibleError(e), true);
    }
  }

  let toastTimer = 0;
  let toastOwner = null; // whose quiet note the toast shows (quietNote), null for any other toast
  // A done thing shows a check; a note (the search palette's) passes "info".
  function showToast(text, iconName = "check") {
    const box = $("toast");
    toastOwner = null;
    box.replaceChildren(icon(iconName), el("span", "", text));
    box.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { box.hidden = true; }, 3000);
  }

  // The same toast for a longer quiet note: a creation's `notice` (POST
  // /xbot-api/bots: the cat exists, one default could not be written), said
  // once after the new cat's chat opens, and the progress and outcome of
  // finding a message on an earlier page (chat-locate.js). Up long enough to
  // read; `busy` keeps it up with a spinner until the next note; "" hides it.
  // `owner` (chat-locate.js passes its lookup's token): "" then hides the toast
  // only while that owner's note is still the one up, never another toast.
  // A creation's notice waits, by the created cat's identity (native ID, else
  // its name), until that cat's chat is actually open: opening it may fail or
  // come later (打开聊天, the list). Said once, then forgotten. Page memory only.
  const heldNotices = new Map();
  function holdNotice(held) {
    if (!held || !held.text) return;
    heldNotices.set(held.nativeId ? "id:" + held.nativeId : "name:" + held.name, String(held.text));
  }
  function sayHeldNotice(name) {
    for (const key of ["id:" + (botCatId(name) || ""), "name:" + name]) {
      if (!heldNotices.has(key)) continue;
      const text = heldNotices.get(key);
      heldNotices.delete(key);
      quietNote(text);
      return;
    }
  }

  function quietNote(text, busy = false, owner = null) {
    const box = $("toast");
    if (!text) {
      if (owner && toastOwner !== owner) return;
      clearTimeout(toastTimer);
      box.hidden = true; toastOwner = null; return;
    }
    clearTimeout(toastTimer);
    toastOwner = owner;
    box.replaceChildren(busy ? spinIcon(16) : icon("info"), el("span", "", text));
    box.hidden = false;
    if (!busy) toastTimer = setTimeout(() => { box.hidden = true; }, Math.min(12000, 4000 + String(text).length * 80));
  }

  // 移到分组 is a full menu row: icon, label, the current group on the right,
  // and the existing sub menu.
  function moveMenu(botName, current) {
    const wrap = el("div", "menu-move");
    const btn = el("button", "menu-row");
    btn.type = "button";
    btn.setAttribute("aria-haspopup", "menu");
    btn.setAttribute("aria-expanded", "false");
    const now = el("span", "v");
    now.append(el("span", "", current || "未分组"), icon("chevron"));
    btn.append(icon("folder"), el("span", "", "移到分组"), now);
    const sub = el("div", "pop menu-sub");
    sub.hidden = true;
    const folders = state.folders.length ? state.folders : [{ name: "未分组", ungrouped: true }];
    for (const folder of folders) {
      const group = folder.ungrouped ? "" : folder.name;
      const here = group === (current || "");
      const item = el("button", "menu-row" + (here ? " here" : ""));
      item.type = "button";
      item.append(el("span", "", folder.name));
      if (here) item.append(icon("check", "mark"));
      item.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        closePops();
        if (here) return;
        try {
          await api("/xbot-api/bots/" + encodeURIComponent(botName), { method: "PATCH", body: { group: group } });
          await refreshLists();
        } catch (e) {
          setStatus(folderError(e), true);
        }
      });
      sub.append(item);
    }
    sub.append(el("div", "menu-rule"));
    const create = el("button", "menu-row");
    create.type = "button";
    create.append(icon("plus"), el("span", "", "新建分组"));
    create.addEventListener("click", (ev) => {
      ev.stopPropagation();
      closePops();
      openNewFolder(botName);
    });
    sub.append(create);
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const open = sub.hidden;
      if (open) {
        btn.setAttribute("aria-expanded", "true");
        placeMenu(btn, sub, "below");
        panelSub = sub;
      } else {
        sub.hidden = true;
        btn.setAttribute("aria-expanded", "false");
        if (panelSub === sub) panelSub = null;
      }
    });
    wrap.append(btn, sub);
    return wrap;
  }

  function openNewFolder(botName) {
    openModal("新建分组", [
      { name: "name", label: "名字", maxLength: 32 },
    ], async (v) => {
      const name = (v.name || "").trim();
      if (!name) throw new Error("需要一个名字");
      if (name === "未分组") throw new Error("不能用这个名字");
      try {
        await api("/xbot-api/groups", { method: "POST", body: { name: name } });
        if (botName) {
          await api("/xbot-api/bots/" + encodeURIComponent(botName), { method: "PATCH", body: { group: name } });
        }
      } catch (e) {
        throw new Error(folderError(e));
      }
      await refreshLists();
    });
  }

  function openRenameFolder(oldName) {
    openModal("重命名", [
      { name: "name", label: "名字", value: oldName, maxLength: 32 },
    ], async (v) => {
      const name = (v.name || "").trim();
      if (!name) throw new Error("需要一个名字");
      if (name === oldName) return;
      try {
        await api("/xbot-api/groups/" + encodeURIComponent(oldName), { method: "PATCH", body: { name: name } });
      } catch (e) {
        throw new Error(folderError(e));
      }
      renameFolderCollapsed(oldName, name);
      await refreshLists();
    }, "保存");
  }

  function confirmDeleteFolder(name) {
    openModal("删除分组", [
      { name: "warn", type: "note", label: "「" + name + "」里的猫猫不会被删除，会回到未分组。" },
    ], async () => {
      try {
        await api("/xbot-api/groups/" + encodeURIComponent(name), { method: "DELETE" });
      } catch (e) {
        throw new Error(folderError(e));
      }
      forgetFolderCollapsed(name);
      await refreshLists();
    }, "删除");
  }

  // 删除猫猫 (资料's last line, and a cat row's menu). The engine keeps what
  // was said; the cat leaves the list.
  function confirmDelete(name) {
    openModal("删除猫猫", [
      { name: "warn", type: "note", label: "删除「" + niceName(name) + "」？它会从列表里消失，和它的聊天记录不会被抹掉。" },
    ], async () => {
      try {
        await api("/xbot-api/bots/" + encodeURIComponent(name), { method: "DELETE" });
        chatList.forget({ type: "bot", id: name }); // its draft goes too (a new cat may reuse the name)
        profile.afterDelete(name); // and what the page heard about its computer
      } catch (e) {
        const msg = e.message || "";
        if (/primary/i.test(msg)) throw new Error("它是默认接待的猫猫，暂时不能删。");
        if (/last bot/i.test(msg)) throw new Error("最后一只猫猫不能删。");
        throw new Error(msg || "删除失败");
      }
      // Its own 资料 shown inside the open group (item 78): the panel goes back to the group's 成员.
      const wasInspecting = !!state.sel && state.sel.type === "group" && state.panelCat === name;
      if (wasInspecting) { clearPanelCat(); state.tab = "members"; }
      if (state.sel && state.sel.type === "bot" && state.sel.id === name) state.sel = null;
      const sel = state.sel;
      await refreshLists();
      // A group open (it may have lost a member): its chat stays, with its header, members and faces as the list now says.
      const g = sel && sel.type === "group" && state.sel === sel ? state.groups.find((x) => x.id === sel.id) : null;
      if (g) {
        setHeader(sel.id, niceName(g.name || sel.id));
        if (panel.classList.contains("open")) paintPanel();
        state.sig = "";
        loadThread().catch(() => {});
        // The page it was deleted from is gone: focus to the group's 成员, never to the page.
        if (wasInspecting && panel.classList.contains("open")) {
          const add = panelBody.querySelector(".pf-add");
          (add && !add.disabled ? add : $("panel-ident").querySelector(".pf-name") || $("head-chip")).focus({ preventScroll: true });
        }
        return;
      }
      const home = state.bots.find((b) => b.primary) || state.bots[0];
      if (home) await selectBot(home.name);
      else { paintPanel(); showNoChat(); }
    }, "删除");
  }

  // The fixed head: the chat's face and name. profile.js keeps it as one node
  // per chat (a group name being edited survives a repaint) and updates it in
  // place. Only the body scrolls.
  function panelGroup() {
    return state.groups.find((x) => x.id === state.sel.id) || { id: state.sel.id, name: state.sel.id, members: [] };
  }

  // A cat of the open group shown in the panel (item 78): its own 资料, while
  // the chat on the left stays the group's (state.sel). What the panel is
  // about: that cat, else the open chat.
  function inspecting() {
    return !!state.panelCat && !!state.sel && state.sel.type === "group";
  }
  function panelTarget() {
    return inspecting() ? { type: "bot", id: state.panelCat } : state.sel;
  }
  // Back to the group's own details: the cat's profile, its context note and
  // any read of them still on its way are dropped.
  function clearPanelCat() {
    if (!state.panelCat) return false;
    state.panelCat = "";
    state.panelCatId = "";
    state.panelData = null;
    state.ctxSnap = null;
    ++state.panelLoad;
    return true;
  }

  // A cat of the open group, from its face beside a reply (toggle: the same
  // face again closes the panel, as a face does in a single chat) or its row
  // in 成员 (focusBack: focus to the head's way back, inside the panel, as
  // the row it was on leaves). Another cat's page is never painted under this
  // one's name: what was read for it goes first. The panel opens if closed.
  async function inspectGroupCat(name, opts = {}) {
    if (!state.sel || state.sel.type !== "group" || state.peer) return;
    if (!(state.bots || []).some((b) => b.name === name)) return;
    const open = panel.classList.contains("open");
    if (open && state.panelCat === name) {
      if (opts.toggle) closePanel();
      return;
    }
    state.panelCat = name;
    state.panelCatId = botCatId(name);
    state.panelData = null;
    state.ctxSnap = null;
    ++state.panelLoad;
    if (!open) {
      rememberPanel(true);
      panelOpen(true);
    }
    if (window.innerWidth < 768) { sidebar.classList.remove("open"); syncBackdrop(); }
    // Its head, the way back and the page at once; what it is for, its pin and the rest once read.
    paintPanel();
    if (opts.focusBack) $("panel-ident").querySelector(".pf-back")?.focus({ preventScroll: true });
    try { await loadPanel(); } catch (e) { setStatus(visibleError(e), true); }
  }

  // From a cat back to its group's details, on 成员 (item 78): the head's
  // 「‹ 群名」 (memberFocus: focus to that cat's row in 成员, else the page's
  // 添加猫猫 or the head's name, else the chip; never the page itself) and the
  // header's chip (focus stays on the chip).
  function backToGroupPanel(opts = {}) {
    if (!inspecting()) return;
    const cat = state.panelCat;
    clearPanelCat();
    state.tab = "members";
    paintPanel();
    if (!opts.memberFocus) return;
    const row = [...panelBody.querySelectorAll(".pf-member-who")].find((n) => n.tagName === "BUTTON" && n.dataset.member === cat);
    const add = panelBody.querySelector(".pf-add");
    const to = (row && row.isConnected ? row : null) || (add && !add.disabled ? add : null) || $("panel-ident").querySelector(".pf-name") || $("head-chip");
    to.focus({ preventScroll: true });
  }

  function panelHead() {
    const target = panelTarget();
    const head = target.type === "group"
      ? profile.groupHead(state.sel, panelGroup())
      : profile.catHead(target, state.panelData || { name: target.id }, inspecting() ? panelGroup() : null);
    const ident = $("panel-ident");
    if (ident.firstChild !== head || ident.childNodes.length !== 1) {
      // A new head under the keyboard (a cat shown in a group renamed, item 78):
      // focus to the same control in it, not to the page.
      const was = ident.contains(document.activeElement) ? document.activeElement : null;
      const same = was && typeof was.closest === "function" ? [".pf-back", ".pf-edit"].find((c) => was.closest(c)) : "";
      ident.replaceChildren(head);
      if (same) head.querySelector(same)?.focus({ preventScroll: true });
    }
    ident.hidden = false;
  }

  function renderPanelHead() {
    panelHead();
    const tabs = $("panel-tabs");
    tabs.replaceChildren(tabBar());
    tabs.hidden = false;
  }

  // A cat: 资料 (profile.js: 职责, 置顶, 新对话 and 历史对话, a folded 高级 with
  // what is technical), 文件, 记忆, 定时. A group: 成员 and 文件; one of its
  // cats shown from inside it: that cat's 资料 alone (item 78).
  function paintPanel() {
    if (inspecting()) { paintInspected(); return; }
    const tab = state.sel ? panelTab() : "";
    // 资料 / 成员 (profile.js), 定时 (schedules.js) and workspace.js's pages
    // keep their own live state (an open fold, a confirm in progress, a form,
    // a folder, focus) across redraws: when the page shown is already this
    // chat's, it and the head are only brought up to date.
    const page = panelBody.querySelector(".pf-page");
    if (page && profile.current(page, state.sel) && tab === profileRules.home(panelKind())) {
      panelHead();
      if (state.sel.type === "group") profile.groupPage(state.sel, panelGroup());
      else profile.catPage(state.sel, state.panelData || { name: state.sel.id });
      syncPanelChrome(); return;
    }
    const sched = panelBody.querySelector(".pf-sched");
    if (sched && state.sel?.type === "bot" && tab === "schedule" && sched.dataset.bot === state.sel.id) {
      panelHead(); scheduleSection(sched, state.sel.id); syncPanelChrome(); return;
    }
    const own = panelBody.querySelector(".ws-pane");
    if (own && state.sel && tab === own.dataset.tab && workspace.current(own)) {
      panelHead(); syncPanelChrome(); return;
    }
    panelBody.replaceChildren();
    if (!state.sel) {
      window.ClowderSchedules?.teardown();
      $("panel-ident").hidden = true;
      $("panel-tabs").replaceChildren();
      syncPanelChrome();
      return;
    }
    const body = el("div", "tab-body");
    if (state.sel.type === "group") {
      renderPanelHead();
      body.append(tab === "files" ? workspace.filesView(state.sel) : profile.groupPage(state.sel, panelGroup()));
      panelBody.append(body);
      syncPanelChrome();
      return;
    }
    const data = state.panelData || { name: state.sel.id };
    renderPanelHead();
    syncPanelChrome();
    if (tab === "memory") body.append(experience.memoryView(state.sel, data));
    else if (tab === "files") body.append(workspace.filesView(state.sel));
    else if (tab === "schedule") body.append(scheduleView(data.name || state.sel.id));
    else body.append(profile.catPage(state.sel, data));
    panelBody.append(body);
  }

  // A cat of the open group (item 78): its head with the way back to the
  // group, and its 资料 with no tabs. 文件, 记忆 and 定时 belong to the
  // conversation on screen — workspace.js, chat-experience.js and
  // schedules.js follow the open chat, the group's — so they are not shown
  // as the cat's here; its own are one 发消息 away, in its chat. The group's
  // tab is left as it was. The page is brought up to date in place (an open
  // 高级, focus and a change on its way survive a poll's repaint); the
  // failure of the last read for this cat stays until one answers.
  function paintInspected() {
    const target = panelTarget(), data = state.panelData || { name: target.id };
    panelHead();
    const tabs = $("panel-tabs");
    tabs.replaceChildren();
    tabs.hidden = true;
    const page = panelBody.querySelector(".pf-page");
    if (page && profile.current(page, target)) profile.catPage(target, data);
    else if (state.panelData || panelBody.firstChild?.dataset?.unread !== target.id) {
      const body = el("div", "tab-body");
      body.append(profile.catPage(target, data));
      panelBody.replaceChildren(body);
    }
    syncPanelChrome();
  }

  // Opens 资料 (a group: 成员) at its folded 高级, where 任务与执行 now is:
  // the work row above the composer and the old 任务 entry land here.
  function openAdvanced() {
    if (!state.sel) return;
    // In a group: the group's own 成员 › 高级, not a cat shown there (item 78).
    clearPanelCat();
    state.tab = profileRules.home(panelKind());
    profile.reveal(state.sel);
    rememberPanel(true);
    panelOpen(true);
    paintPanel();
  }

  function ctxK(n) {
    if (!n) return "0";
    if (n < 1000) return String(n);
    return (n / 1000).toFixed(1).replace(/\.0$/, "") + "K";
  }

  // agentTrigger, agentPart, configPart and catConfigSection are 资料 › 高级's
  // 它用什么思考 and 模型与画像: they may name models and reasoning effort
  // (tests/vocabulary.test.ts lists them by name).
  // The Bot's local Agent, shared by 资料 › 高级 and the profile drawer.
  // Busy is a hint only: the server refuses a switch while work is in flight.
  function agentTrigger(data, aside) {
    return window.XBotAgents.trigger({api, data, aside,
      busy: () => ["running", "queued"].includes(stStatus.map[data.name]?.state),
      manage: () => { if (!modal.hidden) closeModal(); openSettings("agents"); },
      onBound: async (agent, picked) => {
        forgetBotProfile(data.name);
        showToast("已改用 " + ((agent && agent.label) || picked.label));
        await refreshLists();
        await loadPanel();
      }});
  }

  // 它用什么思考 in 资料 › 高级: the Agent row and its change dialog as before,
  // with the context window the cat reports beside it. Drawn again only when
  // what it shows changes, so a repaint never takes focus off it.
  function agentPart(data) {
    const snap = state.ctxSnap, meta = [];
    if (snap?.ceiling > 0) meta.push("窗口 " + ctxK(snap.ceiling));
    if (snap?.target > 0) meta.push("后台整理线 " + ctxK(snap.target));
    const note = meta.join(" · ");
    return {
      sig: JSON.stringify([data.name || "", data.agent || null, data.cat_config?.effort || null, note]),
      node: () => agentTrigger(data, note ? el("span", "v", note) : null),
    };
  }

  // 模型与画像 in 资料 › 高级 (catConfigSection below).
  function configPart(data) {
    return {
      sig: JSON.stringify([data.name || "", data.native_id || "", data.cat_config || null, data.agent?.id || "", data.agent?.label || "", data.agent?.configuredModel || ""]),
      node: () => catConfigSection(data),
    };
  }

  // The configuration copied into this cat when it was created (cat_config from
  // GET bots/:name; never read back from a template). 职责 and the Agent have
  // their own sections above, so they are left out; longer portrait text folds.
  function catConfigSection(data) {
    const templates = window.ClowderCatTemplates, config = data.cat_config;
    if (!templates || !config) return null;
    const rules = templates.rules, presets = window.ClowderAvatars?.presets || [];
    const agent = data.agent || {};
    // Names for native breed IDs, keyed by ID (moonshot is drawn as turkish-van).
    // An ID with no named portrait, such as an older synthetic bot-… ID, gets no
    // entry, so its 猫种 row is left out rather than showing the ID.
    const model = config.model?.mode === "explicit" ? config.model.value : agent.configuredModel || "";
    const ids = new Set(presets.map((p) => p.id));
    // A cat made from a name alone carries its own ID as its breed: no row.
    if (config.breed?.mode === "explicit" && !profileRules.ownBreed(config, data)) ids.add(config.breed.breedId);
    const family = rules.familyBreed(model).breedId;
    if (family) ids.add(family);
    const breeds = [...ids].map((id) => ({ id, name: presets.find((p) => p.id === rules.avatarOf(id))?.label || "" })).filter((b) => b.name);
    const ctx = { agents: agent.id ? [{ id: agent.id, label: agent.label || agent.id }] : [], breeds, defaultModel: agent.configuredModel || "" };
    const facts = (rows) => {
      const list = el("dl", "agent-facts ct-facts");
      for (const [label, value] of rows) list.append(el("dt", "", label), el("dd", "", value));
      return list;
    };
    const sec = el("div", "psec cat-config");
    sec.append(el("h4", "", "模型与画像"), facts(templates.describe(config, ctx).filter(([label]) => label !== "Agent")));
    const portrait = config.portrait || {};
    const more = [["性格", portrait.personality], ["擅长", portrait.teamStrengths], ["提醒", portrait.caution]]
      .filter(([, value]) => typeof value === "string" && value.trim())
      .map(([label, value]) => [label, value.trim()]);
    if (more.length) {
      const fold = el("details", "task-details cat-portrait");
      const summary = el("summary", "", "画像");
      summary.append(icon("chevron"));
      fold.append(summary, facts(more));
      sec.append(fold);
    }
    return sec;
  }

  // 记忆 is chat-experience.js's memoryView: 关于你 and 你的偏好 read only on
  // demand, then 这个对话的便笺 (the conversation's native notes).

  function elapsedWork(started, now = Date.now()) {
    const at = Date.parse(started);
    if (!Number.isFinite(at) || at <= 0) return "";
    const seconds = Math.max(0, Math.floor((now - at) / 1000));
    return seconds < 60 ? seconds + " 秒" : Math.floor(seconds / 60) + " 分" + (seconds % 60 ? " " + seconds % 60 + " 秒" : "");
  }

  // Transcript snapshots are replaced, never edited in place.
  const routineCache = new WeakMap();
  function routineRuns(messages) {
    if (routineCache.has(messages)) return routineCache.get(messages);
    const pending = new Map(), hidden = new Set(), recent = [];
    messages.forEach((m, i) => {
      const branch = m.branch || "";
      if (m.role === "user") {
        const rt = routineOf(m);
        if (rt) pending.set(branch, {m, i, rt});
        else if (!unwrap(m.content || "").untrusted && !m.internal) pending.delete(branch);
      }
      if (m.role !== "assistant" || !m.content || (m.tool_calls || []).length || presentation.isActivity(m)) return;
      const wake = pending.get(branch);
      if (!wake) return;
      const silent = isSilent(m.content);
      // A routine that said nothing is folded away, unless it brought files.
      if (silentOnly(m)) { hidden.add(wake.i); hidden.add(i); }
      recent.push({id: "routine:" + (wake.m.seq || wake.i), type: "routine", task: wake.rt.label, status: "done", summary: silent ? "没什么要说的" : m.content, finished_at: m.time, started_at: wake.m.time});
      pending.delete(branch);
    });
    const result = {hidden, recent}; routineCache.set(messages, result); return result;
  }

  function taskTypeLabel(ag) {
    const type = String(ag.type || "").trim();
    const labels = {research: "调研", dev: "开发", general: "通用", routine: "例程"};
    return Object.hasOwn(labels, type) ? labels[type] : (type && type !== ag.id ? clip(type, 24) : "子代理");
  }

  function taskTitle(ag) {
    const first = String(ag.task || "").trim().split(/[\r\n]/, 1)[0];
    const title = plainText(first);
    return title && title !== ag.id ? clip(title, 24) : taskTypeLabel(ag);
  }

  function taskSelected(host) {
    const selection = document.getSelection?.();
    return selection && !selection.isCollapsed && selection.rangeCount && selection.getRangeAt(0).intersectsNode(host);
  }

  function taskValue(host, text) {
    text = String(text || "");
    if (host.textContent !== text && !taskSelected(host)) host.textContent = text;
  }

  function taskProgress(ag) {
    const text = String(ag.current_step || "").trim();
    const title = taskTitle(ag).replace(/…$/, "");
    return title && plainText(text).replace(/^在\s*/, "").startsWith(title) ? "" : text;
  }

  function taskText(host, text) {
    text = String(text || "");
    if (host.dataset.text === text || taskSelected(host)) return;
    host.dataset.text = text;
    const parts = [...text.matchAll(/`([^`]+)`|((?<![^\s，。；：（(])(?:~\/|\/|[A-Za-z]:\\)[^\s，。·`]+)/g)];
    if (!parts.length) { host.textContent = text; return; }
    host.classList.add("task-text"); host.replaceChildren();
    let at = 0;
    for (const m of parts) { host.append(document.createTextNode(text.slice(at, m.index)), el("code", "", m[1] || m[2])); at = m.index + m[0].length; }
    host.append(document.createTextNode(text.slice(at)));
  }

  function taskStatusIcon(ag) {
    if (ag.status === "failed") return "x";
    if (["cancelled", "canceled", "interrupted"].includes(ag.status)) return "ban";
    return ag.status === "queued" ? "clock" : "circle-check";
  }

  function taskAvatar(ag, size = "") { return ag.type === "routine" ? icon("alarm-clock") : avatar(ag.id, null, size); }

  function paintGreeting() {
    const host = $("greeting");
    if (!host) return;
    const statuses = Object.values(stStatus.map);
    // Busy is working or waiting in line; a cat that waits for the owner (等你确认) is not busy (its row says so).
    const busy = statuses.filter(st => st.state === "running" || st.state === "queued");
    const hour = new Date().getHours();
    const hello = hour < 6 ? "夜深了" : hour < 12 ? "上午好" : hour < 18 ? "下午好" : "晚上好";
    const sig = JSON.stringify([hello, state.ownerName, busy.map(s => s.bot)]);
    if (host.dataset.sig === sig) return;
    host.dataset.sig = sig;
    // The owner by name only when the server knows one (its default owner_name is 你).
    const who = listRules.greetName(state.ownerName);
    host.replaceChildren(document.createTextNode(hello + (who ? "，" + who : "") + "。"));
    // 状态只写「有 N 只猫猫在忙」，有忙才出；不写已完成类状态。
    if (busy.length) {
      host.append(el("br"), el("span", "g", "有 "));
      const stack = el("span", "greet-stack");
      for (const st of busy.slice(0, 3)) stack.append(avatar(st.bot, paintOf(st.bot), "xs"));
      if (busy.length > 3) stack.append(el("span", "greet-more", "+" + (busy.length - 3)));
      host.append(stack, document.createTextNode(" " + busy.length + " 只猫猫"), el("span", "g", " 在忙。"));
    }
  }

  function paintWorkStatus() {
    const host = $("work-status");
    const selected = state.sel?.type === "bot" && !state.peer;
    // A run whose reply is drawn writing in the history is not said again here (chat-live.js).
    const writing = live.writing(), cat = selected ? botCatId(state.sel.id) : "";
    const shown = (a) => a.status === "running" && (writing.has("") || writing.has(String(a.native?.catId || cat)));
    const agents = selected && state.panelData?.name === state.sel.id ? (state.panelData.agents || []).filter(a => ["running", "awaiting"].includes(a.status) && !shown(a)) : [];
    const signature = JSON.stringify(agents.map(a => [a.id, a.type, a.task, a.current_step, a.started_at]));
    if (host.dataset.sig === signature) return;
    host.dataset.sig = signature;
    host.replaceChildren();
    if (!agents.length) return;
    const row = el("button", "wrow"); row.type = "button"; row.title = "打开任务";
    // Running executions sit below the Task cards in 资料 › 高级: land on them.
    row.addEventListener("click", () => { openAdvanced(); panelBody.querySelector(".ws-exec-head")?.scrollIntoView({ block: "start" }); });
    const stack = el("span", "work-stack");
    for (const ag of agents.slice(0, 3)) stack.append(taskAvatar(ag, "xs"));
    if (agents.length > 3) stack.append(el("span", "", "+" + (agents.length - 3)));
    row.append(stack);
    const started = agents.map(a => a.started_at).filter(t => Date.parse(t) > 0).sort()[0];
    if (agents.length === 1) {
      const ag = agents[0];
      const name = el("b"), step = el("span", "work-step"); taskText(name, taskTitle(ag)); taskText(step, taskProgress(ag)); step.hidden = !taskProgress(ag);
      // No 「第 N 步」: the engine's step count is not something the owner reads.
      row.append(name, step);
    } else { const many = el("span", "work-many"); many.append(el("b", "", agents.length + " 项"), el("span", "", "在处理")); row.append(many); }
    if (started) { const duration = el("span", "el"); duration.dataset.workSince = started; duration.dataset.longest = agents.length > 1 ? "true" : ""; row.append(el("span", "sep", "·"), duration); }
    row.append(icon("chevron")); host.append(row); updateWorkTimes();
  }

  function slowToolNotice(current, messages, pending, now = Date.now()) {
    const since = Date.parse(current?.since);
    if (current?.state !== "running" || !current.tool || !current.tool_summary || !Number.isFinite(since) || now - since < 3000) return "";
    const interjected = pending.some(row => !row.keepFailed && Date.parse(row.dataset.time) > since) ||
      messages.some(m => m.role === "user" && !m.internal && !unwrap(m.content || "").untrusted && Date.parse(m.time) > since);
    if (!interjected) return "";
    if (current.tool === "todo") return "正在更新待办，已 " + elapsedWork(current.since, now) + "。你的话会接在它后面，返回后马上回你。";
    return "在等 `" + String(current.tool_summary).replace(/`/g, "") + "` 返回，已 " + elapsedWork(current.since, now) + "。你的话会接在它后面，返回后马上回你。";
  }

  function updateWorkTimes() {
    for (const n of document.querySelectorAll("[data-work-since]")) taskText(n, (n.dataset.workPrefix || (n.dataset.longest ? "最久 " : "")) + elapsedWork(n.dataset.workSince));
    const inner = thread.querySelector(".thread-inner");
    const current = state.sel?.type === "bot" && !state.peer && stStatus.map[state.sel.id];
    const text = slowToolNotice(current, state.messages || [], state.pendingSends);
    let slow = inner?.querySelector(".slow-tool");
    if (!text) { slow?.remove(); return; }
    if (!inner) return;
    if (!slow) { slow = el("div", "slow-tool"); slow.append(icon("hourglass"), el("span")); }
    taskText(slow.querySelector("span"), niceName(state.sel.id) + " " + text);
    if (inner.lastElementChild !== slow) inner.append(slow);
  }

  async function refreshWork() {
    paintGreeting();
    const selection = state.sel;
    // A cat shown from inside the open group (item 78): its own runs, read as
    // for its single chat, go to its 资料 › 高级 only (the dock is the group's).
    // The page keeps the profile its panel read, with the runs this read
    // says: the group's panel is drawn again on every poll, and a profile new
    // each time would ask 这台电脑 again each time (item 52: only when the
    // profile is read). Where that read failed, this answer takes its place;
    // while it is still on its way, it paints. An answer sent before a change
    // made here to the cat (profileCurrent) is dropped, here as below: it
    // would put back what that change replaced.
    if (selection && selection.type === "group" && !state.peer && panel.classList.contains("open") && state.panelCat) {
      paintWorkStatus();
      const name = state.panelCat, request = state.panelLoad;
      const asked = fetchBotProfile(name);
      const data = await asked;
      if (!profileCurrent(name, asked)) return;
      if (state.sel !== selection || state.panelCat !== name || request !== state.panelLoad || !panel.classList.contains("open")) return;
      if (!state.panelData) {
        if (panelBody.firstChild?.dataset?.unread === name) { state.panelData = data; paintPanel(); }
        return;
      }
      state.panelData.agents = data.agents || [];
      const root = panelBody.querySelector(".task-view");
      if (root && root.dataset.bot === state.panelData.name) syncTaskView(root, state.panelData);
      updateWorkTimes();
      return;
    }
    if (!selection || selection.type !== "bot" || state.peer) { paintWorkStatus(); return; }
    const asked = fetchBotProfile(selection.id);
    const data = await asked;
    if (state.sel !== selection || !profileCurrent(selection.id, asked)) return;
    state.panelData = data;
    paintWorkStatus();
    // Only the task view drawn for this cat (in 资料 › 高级): a view still
    // showing the cat left behind waits for its own repaint and never takes this cat's cards.
    const root = panelBody.querySelector(".task-view");
    if (root && root.dataset.bot === data.name) syncTaskView(root, data);
    updateWorkTimes();
  }

  function updateTaskNotable(card, items) {
    const host = card.querySelector(".task-notable"), details = card.querySelector(".task-notable-details");
    const sig = JSON.stringify(items);
    if (host.dataset.notable === sig || taskSelected(host) || taskSelected(details)) return;
    host.dataset.notable = sig; host.replaceChildren(); details.replaceChildren();
    host.hidden = details.hidden = !items.length;
    if (!items.length) return;
    host.append(el("div", "notable-heading", "值得留意"));
    const icons = {delete:"trash-2",external_message:"send",write_outside:"file-pen",global_install:"package"};
    const labels = {delete:"删除",external_message:"外发消息",write_outside:"工作区外写入",global_install:"全局安装"};
    for (const item of items) {
      const row = el("div", "notable-row"), text = el("span", "notable-text", item.text);
      text.title = item.text;
      if (["write_outside", "delete"].includes(item.kind) && item.objects?.length === 1 && /[/\\]/.test(item.objects[0])) {
        const prefix = item.kind === "write_outside" ? "写入了 " : "删除了 ";
        if (item.text.startsWith(prefix)) {
          text.classList.add("has-path"); text.replaceChildren(el("span", "notable-prefix", prefix), pathLabel(item.objects[0]));
        }
      }
      row.append(icon(icons[item.kind]), text); host.append(row);
      const group = el("div", "notable-detail"); group.append(el("div", "", labels[item.kind]));
      const list = el("ul");
      for (const object of item.objects || []) list.append(el("li", "", object));
      if (item.incomplete) list.append(el("li", "", "有些步骤没有记下对象，或明细超过了记录上限"));
      group.append(list); details.append(group);
    }
  }

  // bot: the cat whose runs these are (the task view's own, item 78: a cat
  // shown inside a group is not the open chat).
  function taskCard(ag, bot) {
    const card = el("div", "task-record"); card.dataset.agent = ag.id;
    const compact = el("button", "recent-task"); compact.type = "button";
    compact.append(icon("circle-check"), el("b", "recent-name"), el("span", "recent-status"), icon("chevron"));
    const detail = el("div", "card tk");
    compact.addEventListener("click", () => { card.classList.add("expanded"); compact.setAttribute("aria-expanded", "true"); queuePathLayout(); });
    card.append(compact, detail);
    const head = el("div", "ch"), ct = el("div", "ct");
    const title = el("div", "task-heading"); title.append(el("b", "task-name"), el("span", "task-type ty")); ct.append(title);
    head.append(taskAvatar(ag, "xs"), ct, el("span", "task-state"));
    detail.append(head, el("div", "now"), el("div", "res"), el("div", "task-notable"), el("div", "task-error"));
    const info = el("details", "task-details"); info.hidden = ag.type === "routine";
    const infoTitle = el("summary", "", "任务详情"); infoTitle.append(icon("chevron"));
    info.append(infoTitle, el("p", "task-request"), el("code", "task-id"), el("div", "task-notable-details"));
    detail.append(info);
    const close = el("button", "task-fold"); close.type = "button"; close.setAttribute("aria-label", "收起结果"); close.append(icon("chevronDown"));
    close.addEventListener("click", () => { card.classList.remove("expanded"); compact.setAttribute("aria-expanded", "false"); });
    head.append(close);
    // Stop and cancel only: the old 引导 (steer) had no route on this server.
    const controls = el("div", "ca");
    const stop = el("button", "secondary task-stop"); stop.type = "button";
    const cancel = el("button", "secondary task-cancel"); cancel.type = "button"; cancel.append(icon("x"), document.createTextNode("取消"));
    stop.append(icon("square"), document.createTextNode("停止"));
    confirmTaskStop(stop, () => controlAgent(ag.id, bot));
    cancel.addEventListener("click", () => controlAgent(ag.id, bot));
    controls.append(stop, cancel);
    detail.append(controls);
    updateTaskCard(card, ag); return card;
  }

  function updateTaskCard(card, ag) {
    const hot = ["running", "awaiting", "queued"].includes(ag.status);
    card.classList.toggle("finished", !hot);
    const title = taskTitle(ag);
    taskText(card.querySelector(".recent-name"), title);
    const compact = card.querySelector(".recent-task");
    if (compact.dataset.state !== ag.status) { compact.dataset.state = ag.status; compact.firstElementChild.replaceWith(icon(ag.type === "routine" ? "alarm-clock" : taskStatusIcon(ag))); }
    taskValue(card.querySelector(".recent-status"), ag.finished_at ? when(ag.finished_at) : taskStatus(ag.status));
    card.querySelector(".recent-task").classList.toggle("failed", ag.status === "failed");
    card.querySelector(".recent-task").setAttribute("aria-expanded", String(card.classList.contains("expanded")));
    taskText(card.querySelector(".task-name"), title);
    const type = card.querySelector(".task-type");
    taskValue(type, taskTypeLabel(ag)); type.hidden = !ag.type || ag.type === "routine" || type.textContent === title;
    type.className = "task-type ty type-" + ({__proto__:null,research:"res",dev:"dev",general:"gen"}[ag.type] || "own");
    taskValue(card.querySelector(".task-request"), ag.task);
    taskValue(card.querySelector(".task-id"), ag.id);
    const stateLabel = card.querySelector(".task-state");
    const running = ["running", "awaiting"].includes(ag.status);
    const text = running ? "在跑" : taskStatus(ag.status);
    if (stateLabel.dataset.status !== ag.status && !taskSelected(stateLabel)) {
      stateLabel.dataset.status = ag.status; stateLabel.replaceChildren();
      if (["running", "awaiting"].includes(ag.status)) stateLabel.append(spinIcon(13));
      else stateLabel.append(icon(taskStatusIcon(ag)));
    }
    let label = stateLabel.querySelector(".state-text");
    if (!label) { label = el("span", "state-text"); stateLabel.append(label); }
    taskValue(label, text + (!hot && ag.finished_at ? " · " + when(ag.finished_at) : ""));
    stateLabel.classList.toggle("failed", ag.status === "failed");
    const now = card.querySelector(".now");
    let stepText = hot ? [taskProgress(ag), ag.steps ? "第 " + ag.steps + " 步" : ""].filter(Boolean).join(" · ") : "";
    if (running && Date.parse(ag.started_at) > 0) {
      now.dataset.workSince = ag.started_at; now.dataset.workPrefix = stepText ? stepText + " · " : "";
      stepText = now.dataset.workPrefix + elapsedWork(ag.started_at);
    } else { delete now.dataset.workSince; delete now.dataset.workPrefix; }
    taskText(now, stepText); now.hidden = !stepText;
    const result = card.querySelector(".res");
    taskValue(result, hot ? "" : ag.summary === "SILENT" ? "没什么要说的" : (ag.status === "failed" ? zhError(ag.summary || "") : plainText(displayText(ag.summary || "")))); result.hidden = !result.textContent;
    result.classList.toggle("failed", ag.status === "failed");
    updateTaskNotable(card, hot ? [] : (ag.notable || []));
    const rawError = card.querySelector(".task-error");
    const raw = ag.status === "failed" ? ag.summary || "" : "";
    if (rawError.dataset.raw !== raw) {
      rawError.dataset.raw = raw; rawError.replaceChildren();
      errorDetails(rawError, raw, result.textContent);
      const toggle = rawError.querySelector("button");
      if (toggle) { toggle.replaceChildren(document.createTextNode("原始错误"), icon("chevron")); toggle.classList.add("raw-error-toggle"); }
    }
    rawError.hidden = !rawError.childElementCount;
    card.querySelector(".ca").hidden = !hot;
    card.querySelector(".task-stop").hidden = !running; card.querySelector(".task-cancel").hidden = ag.status !== "queued";
    card.querySelector(".task-fold").hidden = hot;
  }

  // Scheduled tasks show the server's own words for every failure, a 5xx
  // included: it says when the runtime needs preparing, or when a create could
  // not be confirmed and the list should be checked before trying again.
  const scheduleApi = (path, opt) => api(path, Object.assign({}, opt, { serverError: true }));

  // The cat's own scheduled tasks are a module (schedules.js) on the drawer's
  // 定时 tab. It reads /xbot-api/bots/:name/routines itself (the profile carries
  // none), so the frequent repaints only keep it in place: an open form, a
  // history or a dialog survives them.
  function scheduleSection(root, name) {
    if (!window.ClowderSchedules || !name || root.dataset.bot !== name) return null;
    return window.ClowderSchedules.mount(root, { api: scheduleApi, bot: name, icon });
  }

  // 定时: a page of its own. Choosing the tab again draws a new page, which
  // moves the section into it and reads the list once more.
  function scheduleView(name) {
    const host = el("div", "pf-sched");
    host.dataset.bot = name;
    scheduleSection(host, name);
    return host;
  }

  function syncTaskView(root, data) {
    // The scheduled runs drawn in the history are the open chat's: only its own cat's (never a group's for a cat shown there, item 78).
    const own = !!state.sel && state.sel.type === "bot" && state.sel.id === data.name;
    const agents = [...(data.agents || []), ...(own ? routineRuns(state.messages || []).recent : [])];
    const sections = [
      ["进行中", agents.filter(a => ["running", "awaiting"].includes(a.status))],
      ["排队中", agents.filter(a => a.status === "queued")],
      ["最近结束", agents.filter(a => !["running", "awaiting", "queued"].includes(a.status)).sort((a,b) => Date.parse(b.finished_at || 0) - Date.parse(a.finished_at || 0)).slice(0,20)],
    ];
    const cards = new Map([...root.querySelectorAll("[data-agent]")].map(n => [n.dataset.agent, n]));
    const emptyActive = !sections[0][1].length && !sections[1][1].length;
    let idle = root.querySelector(".task-idle");
    if (emptyActive && !idle) { idle = el("div", "task-idle", "现在没有在跑或排队的任务。"); root.prepend(idle); }
    else if (!emptyActive) idle?.remove();
    const keep = new Set();
    for (const [label, items] of sections) {
      let section = [...root.children].find(n => n.dataset.section === label);
      if (!section) { section = el("section", "task-section"); section.dataset.section = label; section.append(el("h4"), el("div", "task-items")); root.append(section); }
      section.hidden = emptyActive && ["进行中", "排队中"].includes(label);
      taskValue(section.querySelector("h4"), label + " · " + items.length);
      const list = section.querySelector(".task-items");
      // None: the heading's count (· 0) says it (item 46).
      let next = list.firstElementChild;
      for (const item of items) {
        keep.add(item.id);
        const card = cards.get(item.id) || taskCard(item, root.dataset.bot);
        updateTaskCard(card, item);
        if (card !== next) list.insertBefore(card, next);
        next = card.nextElementSibling;
      }
    }
    for (const [id, card] of cards) if (!keep.has(id)) card.remove();
  }

  function computerView(data) {
    const root = el("div", "task-view"); root.dataset.bot = data.name; syncTaskView(root, data); return root;
  }

  // The panel's cat: the open single chat's, or one shown inside the open
  // group (item 78); a group's own details read nothing here. An answer for
  // a cat no longer shown, or overtaken by a later read, is dropped.
  async function loadPanel() {
    if (!state.sel) { paintPanel(); return; }
    if (state.sel.type === "group" && !state.panelCat) { state.panelData = null; state.ctxSnap = null; paintPanel(); return; }
    const selection = state.sel, name = panelTarget().id;
    const request = ++state.panelLoad;
    const still = () => state.sel === selection && panelTarget()?.type === "bot" && panelTarget().id === name && request === state.panelLoad;
    try {
      const [data, snap] = await Promise.all([
        fetchBotProfile(name),
        api("/xbot-api/bots/" + encodeURIComponent(name) + "/context").catch(() => ({ requests: [] })),
      ]);
      if (!still()) return;
      // A cat shown inside the group whose native ID the list did not give: its profile's.
      if (state.panelCat && !state.panelCatId && data && (data.native_id || data.id)) state.panelCatId = String(data.native_id || data.id);
      state.panelData = data;
      state.ctxSnap = snap;
      paintPanel();
      paintWorkStatus();
    } catch (e) {
      // The head stays (inside a group, its way back and the × with it).
      if (still()) {
        const failed = el("div", "muted", "连不上 clowder-bot");
        failed.dataset.unread = name;
        panelBody.replaceChildren(failed);
      }
    }
  }

  function labeled(label, node) {
    const box = el("label", "field", label);
    box.append(node);
    return box;
  }

  function textInput(value, max) {
    const node = document.createElement("input");
    node.value = value || "";
    if (max) node.maxLength = max;
    return node;
  }

  function choice(options, value) {
    const node = document.createElement("select");
    for (const pair of options) {
      const o = document.createElement("option");
      o.value = pair[0];
      o.textContent = pair[1];
      if (pair[0] === (value || "")) o.selected = true;
      node.append(o);
    }
    return node;
  }

  let profileReturnFocus = null;

  const AVATAR_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
  const AVATAR_MAX = 1024 * 1024;
  const AVATAR_BIG = "没换成：图片超过 1 MB。换一张小一点的，或者先裁一下。";
  const AVATAR_KIND = "没换成：只能用 PNG、JPEG、GIF、WebP。";
  const avatarURLOf = (name) => "/xbot-api/bots/" + encodeURIComponent(name) + "/avatar";

  // The same limits the server keeps, checked before sending so a wrong file
  // never costs a round trip. null means "fine".
  function avatarFileProblem(file) {
    if (file.size > AVATAR_MAX) return AVATAR_BIG;
    const type = String(file.type || "").toLowerCase();
    if (AVATAR_TYPES.indexOf(type) < 0 && !/\.(png|jpe?g|gif|webp)$/i.test(file.name || "")) return AVATAR_KIND;
    return null;
  }

  // After sending: the server's own words tell size from type. The type branch
  // stays rare on purpose: the server sniffs bytes, so nearly any file passes
  // as some image, and a plain refusal there is almost always the size.
  function avatarUploadProblem(e) {
    const status = e && e.status, msg = String((e && e.message) || "");
    if (status === 413 || /\btoo large\b|1 ?MB|1048576/i.test(msg)) return AVATAR_BIG;
    if (/\btype\b|unsupported/i.test(msg)) return AVATAR_KIND;
    // "bad avatar" is the multipart reader giving up past its 2 MiB cap.
    if (status === 400 && /bad avatar/i.test(msg)) return AVATAR_BIG;
    return "没换成：" + visibleError(e);
  }

  // Every surface shares these eight cats. A choice applies immediately.
  function avatarSection(name) {
    const pickOf = (b) => ({ avatar: (b && b.avatar) || "generated", seed: (b && (b.avatar_seed || b.seed)) || name, templateId: (b && b.templateId) || "ragdoll" });
    let picked = pickOf(state.panelData || (state.bots || []).find((b) => b.name === name));
    let busy = false;
    const root = el("div", "avatar-block");
    // A failed change leaves the avatar as it was and says why, right under it.
    const problem = el("p", "avatar-note err", "");
    problem.setAttribute("role", "alert");
    const fail = (text) => { problem.textContent = text; paint(); };
    const row = el("div", "avatar-row");
    const grid = el("div", "avatar-grid");
    grid.setAttribute("role", "group");
    grid.setAttribute("aria-label", "选择猫猫");
    const file = document.createElement("input");
    file.type = "file";
    file.accept = AVATAR_TYPES.join(",");
    file.hidden = true;
    const clear = el("button", "icon-btn");
    clear.type = "button";
    clear.setAttribute("aria-label", "恢复默认猫猫");
    setTip(clear, "恢复默认猫猫");
    clear.append(icon("undo"));
    // The faces here carry no tooltip: the name is printed under the big one,
    // and a tooltip of it on each breed in the grid only misled (item 46).
    const big = () => untipped(picked.avatar === "custom"
      ? avatar(name, { url: avatarURLOf(name) + "?v=" + Date.now(), seed: picked.seed, templateId: picked.templateId }, "xl")
      : avatar(name, { seed: picked.seed, templateId: picked.templateId }, "xl"));
    const pick = (label, make, on, onPick) => {
      const btn = el("button", "avatar-pick");
      btn.type = "button";
      btn.setAttribute("aria-label", label);
      btn.setAttribute("aria-pressed", String(!!on));
      btn.append(make());
      btn.addEventListener("click", onPick);
      return btn;
    };

    function paint() {
      const custom = picked.avatar === "custom";
      root.replaceChildren(big(), el("span", "avatar-name", name));
      if (problem.textContent) root.append(problem);
      // The faces with the chosen one ringed, under the big face, say what
      // this is; the grid is named for a screen reader (item 46).
      row.replaceChildren();
      const breed = catAvatars.resolveBreed(picked.seed, picked.templateId, name);
      if (custom || "cat:" + breed !== catAvatars.defaultSeed(picked.templateId)) row.append(clear);
      root.append(row, grid, file);
      grid.replaceChildren();
      for (const cat of catAvatars.presets) {
        const seed = "cat:" + cat.id;
        grid.append(pick(cat.label, () => untipped(avatar(name, { seed: seed }, "pick")),
          !custom && breed === cat.id, () => apply(seed)));
      }
      const up = el("button", "avatar-pick up");
      up.type = "button";
      up.setAttribute("aria-label", "上传图片");
      setTip(up, "上传图片");
      up.append(icon("imageUp"));
      up.addEventListener("click", () => file.click());
      grid.append(up);
    }

    // After the server took it, every list and the panel show the new face
    // (a read of its profile sent before is not joined, item 78).
    async function settled(fallback) {
      forgetBotProfile(name);
      await refreshLists();
      await loadPanel();
      picked = pickOf(state.panelData || (state.bots || []).find((b) => b.name === name) || fallback);
      paint();
    }

    async function apply(seed) {
      if (busy) return;
      busy = true;
      problem.textContent = "";
      try {
        await api("/xbot-api/bots/" + encodeURIComponent(name), { method: "PATCH", body: { avatar_seed: seed } });
        picked = { ...picked, avatar: "generated", seed: seed };
        await settled(picked);
      } catch (e) {
        fail("没换成：" + visibleError(e));
      } finally { busy = false; }
    }

    clear.addEventListener("click", async () => {
      if (busy) return;
      busy = true;
      problem.textContent = "";
      try {
        const res = await api(avatarURLOf(name), { method: "DELETE" });
        picked = { ...picked, avatar: "generated", seed: (res && res.avatar_seed) || catAvatars.defaultSeed(picked.templateId) };
        await settled(picked);
      } catch (e) {
        fail("没换成：" + visibleError(e));
      } finally { busy = false; }
    });
    file.addEventListener("change", async () => {
      const f = file.files && file.files[0];
      file.value = "";
      if (!f || busy) return;
      const bad = avatarFileProblem(f);
      if (bad) { fail(bad); return; }
      problem.textContent = "";
      busy = true;
      const url = URL.createObjectURL(f);
      const note = el("p", "avatar-note", "正在上传 " + f.name);
      const overlay = el("span", "avatar-spin");
      overlay.setAttribute("aria-hidden", "true");
      overlay.append(icon("spinner"));
      const preview = avatar(name, null, "xl");
      const img = document.createElement("img");
      img.alt = "";
      img.src = url;
      preview.replaceChildren(img, overlay);
      root.replaceChildren(preview, el("span", "avatar-name", name), row, note, grid, file);
      try {
        await uploadAvatar(name, f);
        picked = { ...picked, avatar: "custom" };
        await settled(picked);
      } catch (e) {
        fail(avatarUploadProblem(e));
      } finally {
        URL.revokeObjectURL(url);
        busy = false;
      }
    });
    paint();
    return root;
  }

  function profileForm(data) {
    const wrap = document.createElement("div");
    const head = avatarSection(data.name);
    const name = textInput(data.name, 64);
    name.dataset.profileFocus = "true";
    const description = textInput(data.description, 160);
    const duty = document.createElement("textarea");
    duty.value = data.persona || "";
    duty.rows = 8;
    duty.maxLength = 32768;
    duty.setAttribute("aria-label", "职责");
    const dutyBox = el("label", "field", "");
    dutyBox.append(duty);
    // Templates are copied once at creation, so nothing here binds a cat to one;
    // the 职责 above is edited directly. The JSON pair below is this cat's 资料.
    const err = el("p", "error", "");
    err.hidden = true;
    const save = $("modal-ok");
    save.textContent = "保存";
    save.hidden = false;
    save.type = "submit";
    const exp = el("button", "text-btn", "导出资料");
    exp.type = "button";
    const imp = el("button", "text-btn", "导入资料");
    imp.type = "button";
    const fileIn = document.createElement("input");
    fileIn.type = "file";
    fileIn.accept = "application/json,.json";
    fileIn.hidden = true;
    const actions = el("div", "profile-templates");
    actions.append(exp, imp, fileIn);
    modalForm.querySelector(".modal-actions").prepend(actions);
    // The first section has no heading: the dialog's title says what it is,
    // and its fields are labelled (item 46).
    const section = (title, ...fields) => {
      const group = el("section", "profile-section");
      if (title) group.append(el("h3", "", title));
      group.append(...fields);
      return group;
    };
    wrap.append(
      section("", head, labeled("名字", name), labeled("简介", description)),
      section("职责", dutyBox),
      section("它用什么思考", agentTrigger(data)),
      err,
    );
    // The line is the form's last, below 职责 and 它用什么思考: brought into view, or a refusal (导入资料's 503 computer_unconfirmed, a failed save) goes unseen.
    const showErr = (e, fallback) => { err.hidden = false; err.textContent = visibleError(e, fallback); if (err.scrollIntoView) err.scrollIntoView({ block: "nearest" }); };
    modalForm.onsubmit = async (ev) => {
      ev.preventDefault();
      err.hidden = true;
      const body = {
        name: name.value.trim(),
        description: description.value.trim(),
      };
      const nextDuty = duty.value.trim();
      if (!nextDuty) { showErr(null, "职责不能为空"); duty.focus(); return; }
      if (nextDuty !== (data.persona || "").trim()) body.persona = nextDuty;
      try {
        const res = await api("/xbot-api/bots/" + encodeURIComponent(data.name), { method: "PATCH", body: body });
        const next = (res && res.name) || body.name || data.name, renamed = next !== data.name;
        // A read of it sent before the save, under either name, is not joined again (item 78).
        forgetBotProfile(data.name);
        forgetBotProfile(next);
        closeModal();
        // Saved from a cat shown inside a group (item 78): the group's chat
        // stays, and the panel follows the cat to its new name (before the list
        // is read, which no longer has the old one); the header and the history
        // (their speakers' names and faces) follow the list. A list read that
        // drew while the save was on its way may have followed the cat by its
        // native ID already (followPanelCat), to this name or to one given in
        // another tab since: the panel is left where that read put it.
        const group = state.sel && state.sel.type === "group" ? state.sel : null;
        if (group && renamed && state.panelCat === data.name) { state.panelCat = next; state.panelData = null; state.ctxSnap = null; ++state.panelLoad; }
        await refreshLists();
        if (group) {
          if (state.sel !== group) return;
          const g = state.groups.find((x) => x.id === group.id);
          if (g) setHeader(group.id, niceName(g.name || group.id));
          if (renamed) { state.sig = ""; loadThread().catch(() => {}); }
          if (panel.classList.contains("open")) await loadPanel();
        } else if (state.sel && next !== state.sel.id) await selectBot(next);
        else await loadPanel();
      } catch (e) { showErr(e, "保存失败"); }
    };
    exp.addEventListener("click", async () => {
      err.hidden = true;
      try { await downloadTemplate(data.name); }
      catch (e) { showErr(e, "导出失败"); }
    });
    imp.addEventListener("click", () => fileIn.click());
    fileIn.addEventListener("change", async () => {
      const f = fileIn.files && fileIn.files[0];
      fileIn.value = "";
      if (!f) return;
      err.hidden = true;
      try {
        const tpl = JSON.parse(await f.text());
        // serverError: a 5xx keeps the server's own words (503 computer_unconfirmed: the cat was not made, try again).
        const res = await api("/xbot-api/bots/import", { method: "POST", body: tpl, serverError: true });
        closeModal();
        // A creation's notice (item 52: the new cat could not be kept off this computer), said once its chat is open.
        if (res && res.name && res.notice) holdNotice({ name: res.name, nativeId: res.native_id || "", text: res.notice });
        await refreshLists();
        if (res && res.name) await selectBot(res.name);
      } catch (e) { showErr(e, "导入失败"); }
    });
    return wrap;
  }

  // opener: what opened it (the head's portrait, 资料's 编辑资料), where focus
  // goes back when it closes; the focused element when none is given.
  function openProfile(data, opener) {
    if (!data || !data.name) return;
    profileReturnFocus = opener || document.activeElement;
    hideTip();
    $("modal-title").textContent = "编辑资料";
    modal.classList.add("profile-drawer");
    modalForm.classList.add("profile-modal");
    modalForm.setAttribute("role", "dialog");
    modalForm.setAttribute("aria-modal", "true");
    modalForm.setAttribute("aria-labelledby", "modal-title");
    $("modal-ok").className = "primary";
    $("modal-ok").disabled = false;
    $("modal-cancel").textContent = "取消";
    modalFields.replaceChildren(profileForm(data));
    modalError.hidden = true;
    modal.hidden = false;
    modalFields.scrollTop = 0;
    modalFields.querySelector("[data-profile-focus]").focus();
  }

  async function uploadAvatar(name, file) {
    const body = new FormData();
    body.append("file", file);
    const res = await apiFetch("/xbot-api/bots/" + encodeURIComponent(name) + "/avatar", {
      method: "POST", credentials: "same-origin", body: body,
    });
    const text = await res.text();
    let payload = {};
    if (text) { try { payload = JSON.parse(text); } catch (e) { payload = { error: text }; } }
    if (!res.ok) { const e = new Error(payload.error || "头像上传失败"); e.status = res.status; throw e; }
    return payload;
  }

  async function downloadTemplate(name) {
    const res = await apiFetch("/xbot-api/bots/" + encodeURIComponent(name) + "/template", { credentials: "same-origin" });
    if (!res.ok) {
      let msg = "导出失败";
      try { const data = await res.json(); if (data.error) msg = data.error; } catch (e) {}
      throw new Error(msg);
    }
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name + ".json";
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function openFork(src) {
    openModal("复刻猫猫", [
      // Everyday labels: the new cat's name, what it does (its role) and the sidebar folder (分组, not a 群聊).
      { name: "name", label: "名字" },
      { name: "role", label: "它负责什么", multiline: true },
      { name: "group", label: "分组" },
    ], async (v) => {
      const name = (v.name || "").trim();
      const role = (v.role || "").trim();
      if (!name) throw new Error("需要一个名字");
      if (!role) throw new Error("写一句它负责什么");
      const body = { name: name, role: role };
      const group = (v.group || "").trim();
      if (group) body.group = group;
      // serverError: a 5xx keeps the server's own words (503 computer_unconfirmed: the copy was not made, try again).
      const res = await api("/xbot-api/bots/" + encodeURIComponent(src) + "/fork", { method: "POST", body: body, serverError: true });
      const made = (res && res.name) || name;
      // A creation's notice (item 52), said once the copy's chat is open.
      if (res && res.notice) holdNotice({ name: made, nativeId: res.native_id || "", text: res.notice });
      await refreshLists();
      await selectBot(made);
    });
  }

  async function togglePin(name, pinned) {
    try {
      await api("/xbot-api/bots/" + encodeURIComponent(name) + "/pin", { method: "POST", body: { pinned: pinned } });
      forgetBotProfile(name);
      await refreshLists();
      if (panelTarget()?.type === "bot" && panelTarget().id === name && panel.classList.contains("open")) await loadPanel();
    } catch (e) {
      setStatus(visibleError(e), true);
    }
  }

  // Stops or unqueues one run (POST …/agents/:run/cancel) of the cat whose
  // runs the card shows (botName), else of the cat the panel is about.
  async function controlAgent(id, botName) {
    const target = panelTarget();
    const name = botName || (target && target.type === "bot" ? target.id : "");
    if (!name) return;
    const path = "/xbot-api/bots/" + encodeURIComponent(name) + "/agents/" + encodeURIComponent(id) + "/cancel";
    try {
      await api(path, { method: "POST" });
      forgetBotProfile(name);
      setStatus("已取消");
      await loadPanel(); return true;
    } catch (e) {
      setStatus(visibleError(e), true); return false;
    }
  }

  function closeDrawer() {
    sidebar.classList.remove("open");
    syncBackdrop();
  }

  function syncBackdrop() {
    const drawer = window.innerWidth < 768 && sidebar.classList.contains("open");
    backdrop.hidden = !drawer;
    // The drawer over the card (#243) covers part of the conversation: the
    // exposed conversation closes it. Beside the chat (chat-panel.js) the
    // panel covers nothing, so there is no scrim and nothing dims.
    $("panel-scrim").hidden = !(panel.classList.contains("open") && !drawer && !panelPlace.beside());
  }

  // After a list read has drawn (refreshLists, refreshRestored): the cat
  // shown inside the open group (item 78), found by its native ID. Renamed,
  // by a save here whose answer is still on its way or in another tab: the
  // panel follows it to its new name, what was read under the old one
  // dropped ("renamed"). Not in the list, even if a new cat now has its name:
  // "gone". With no native ID known (panelCatId), only its name can tell.
  function followPanelCat() {
    if (!state.panelCat) return "";
    if (!state.panelCatId) return state.bots.some((b) => b.name === state.panelCat) ? "" : "gone";
    const kept = state.bots.find((b) => String(b.native_id || b.id || "") === state.panelCatId);
    if (!kept) return "gone";
    if (kept.name === state.panelCat) return "";
    state.panelCat = kept.name;
    state.panelData = null;
    state.ctxSnap = null;
    ++state.panelLoad;
    return "renamed";
  }

  // poll: the 3 s poll's own read, which makes no read before it stale (so
  // reads slower than the poll still draw in turn).
  async function refreshLists(poll = false) {
    const request = ++state.listLoad;
    if (!poll) state.listFloor = request;
    const data = await api("/xbot-api/bots");
    const groups = await api("/xbot-api/groups");
    // Sent before a change made here, before a newer read already drawn, or
    // before signing out (item 78): it has the lists from before (a cat since
    // renamed under its old name), and drawing them would take back what
    // came after.
    if (request < state.listFloor) return;
    state.listFloor = request + 1;
    state.bots = data.bots || [];
    state.folders = groups.folders || [];
    state.groups = groups.groups || [];
    renderLists();
    refreshBotFaces();
    syncNoChat();
    // A cat shown inside the open group and deleted meanwhile (here or in another tab, item 78):
    // the panel shows the group's 成员 again. Renamed meanwhile: the panel follows it and reads
    // it under its new name (followPanelCat). Focus that was in the panel stays in it
    // (refocusPanel); focus elsewhere is left alone.
    const moved = followPanelCat();
    const focused = !!moved && panel.classList.contains("open") && panel.contains(document.activeElement);
    if (moved === "gone") { clearPanelCat(); state.tab = "members"; }
    // An open group drawer follows the record each poll brings (members edited elsewhere).
    if (state.sel && state.sel.type === "group" && panel.classList.contains("open")) paintPanel();
    if (moved === "renamed" && panel.classList.contains("open")) loadPanel().catch(() => {});
    if (focused && !panel.contains(document.activeElement)) refocusPanel(moved);
  }

  // Focus that was in the panel when a list read moved it off the cat's page
  // (item 78) stays in the panel, never dropped to the page. The cat gone: as
  // after 删除猫猫, the group's 添加猫猫, else the head's name, else the chip.
  // Renamed (its page drawn anew under the new name; on the head, panelHead
  // has already kept it on the same control): the new head's way back.
  function refocusPanel(moved) {
    const add = panelBody.querySelector(".pf-add"), ident = $("panel-ident");
    const to = moved === "renamed" ? ident.querySelector(".pf-back") : (add && !add.disabled ? add : ident.querySelector(".pf-name"));
    (to || $("head-chip")).focus({ preventScroll: true });
  }

  // The lists read again after 找回 (group-restore.js, item 72), as
  // refreshLists does, with the session's own requests (sessionJson): what
  // lands after the session ended answers to no one, so a 401 from before
  // never signs the next sign-in out and the lists from before are never
  // drawn over its own.
  async function refreshRestored() {
    const gen = authGen;
    // A read for a change made here, as in refreshLists (item 78).
    const request = ++state.listLoad;
    state.listFloor = request;
    const [data, groups] = await Promise.all([sessionJson("/xbot-api/bots"), sessionJson("/xbot-api/groups")]);
    if (gen !== authGen) return;
    if (request < state.listFloor) return;
    state.listFloor = request + 1;
    state.bots = data.bots || [];
    state.folders = groups.folders || [];
    state.groups = groups.groups || [];
    renderLists();
    refreshBotFaces();
    syncNoChat();
    const moved = followPanelCat();
    const focused = !!moved && panel.classList.contains("open") && panel.contains(document.activeElement);
    if (moved === "gone") { clearPanelCat(); state.tab = "members"; }
    if (state.sel && state.sel.type === "group" && panel.classList.contains("open")) paintPanel();
    if (moved === "renamed" && panel.classList.contains("open")) loadPanel().catch(() => {});
    if (focused && !panel.contains(document.activeElement)) refocusPanel(moved);
  }

  async function refreshNotes() {
    const data = await api("/xbot-api/notes");
    const notes = data.notes || [];
    if (state.knownNotes) {
      const seen = new Set(state.knownNotes);
      for (const n of notes) {
        if (!seen.has(n.id)) pushNote(n.bot || "clowder-bot", n.text || "", n.id);
      }
    }
    state.knownNotes = notes.map((n) => n.id);
    state.notes = notes;
  }

  function pushNote(title, body, tag) {
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.controller) {
        navigator.serviceWorker.controller.postMessage({ type: "notify", title: title, body: body, tag: tag });
        return;
      }
      new Notification(title, { body: body, tag: tag });
    } catch (e) {}
  }

  // Progress shows the purpose: the first summary line (a shell's description),
  // never the tool name or the command. Empty means the dot stands alone.
  function workText(tool, summary) {
    return tool === "todo" ? "正在更新待办" : String(summary || "").split("\n")[0].trim();
  }

  // How many owner messages in the loaded transcript carry exactly this text
  // (raw content, so image links and blank lines do not change the match).
  function ownerSends(text) {
    // Owner messages only: timer, webhook and other untrusted events never count.
    return (state.messages || []).filter((m) => m && m.role === "user" && !unwrap(m.content || "").untrusted &&
      String(m.content || "").replace(/\r\n/g, "\n").trim() === text).length;
  }

  // A send the server took stays on screen until a read of the history holds
  // that message (by the native ID its receipt named; in a single chat
  // without one, by one more copy of its text), so it never blinks out
  // between the answer and the next read. A failed one stays until resent.
  // ids: the native IDs of the rows just read. Returns the rows this page
  // holds after the history: sends, then reply errors.
  function sendFeedback(inner, messages) {
    const ids = new Set((messages || []).map((m) => String((m && (m.native_message_id || m.id)) || "")));
    const recorded = (row) => {
      if (row.dataset.mid) return ids.has(row.dataset.mid);
      if (!(state.sel && state.sel.type === "bot")) return true;
      if (ownerSends(row.dataset.sendText) <= row.baseline) return false;
      // Each new copy of the text resolves one such send.
      for (const other of state.pendingSends) {
        if (other !== row && other.accepted && !other.dataset.mid && other.dataset.sendText === row.dataset.sendText) other.baseline++;
      }
      return true;
    };
    state.pendingSends = state.pendingSends.filter((row) => !row.accepted || !recorded(row));
    if (state.pendingSends.length) inner.querySelector(".empty")?.remove();
    return [...state.pendingSends, ...state.replyErrors];
  }

  let sendStatus;
  function announceSend(text) {
    if (!sendStatus) {
      sendStatus = el("div", "visually-hidden");
      sendStatus.setAttribute("role", "status");
      sendStatus.setAttribute("aria-live", "polite");
      document.body.append(sendStatus);
    }
    sendStatus.textContent = text;
  }

  // The last row on screen, so a live reply or send groups against it the same
  // way the next full render will (groupStart).
  function lastRow(inner) {
    // The last thing on screen, not the last message: an event line or card
    // after it ends the group, as it does in renderMessages.
    const last = inner.lastElementChild;
    return last && last.classList.contains("msg") ? last : null;
  }

  // Marks a row appended live as a group continuation of the row above it,
  // using the same helper as the renderers.
  function markLiveGroup(inner, row) {
    const last = lastRow(inner);
    // Tool and event lines between turns break a group, as they do on render.
    if (!last || !last.dataset.sender || groupStart({ time: last.dataset.time }, { time: row.dataset.time }, last.dataset.sender, row.dataset.sender)) return;
    markContinuation(row, row.dataset.time);
  }

  function markContinuation(row, time) {
    row.classList.add("cont");
    row.querySelector(":scope > .avatar")?.remove();
    row.querySelector(".who")?.remove();
  }

  function optimisticMessage(text, images, files) {
    let inner = thread.querySelector(".thread-inner:not(.thread-skeleton)");
    if (!inner) {
      inner = el("div", "thread-inner" + (state.sel && state.sel.type === "group" ? " grpchat" : ""));
      inner.dataset.chat = chatKey(state.sel);
      thread.replaceChildren(inner);
    }
    inner.querySelector(".empty")?.remove();
    dropGreeting(inner);
    const row = el("div", "msg user optimistic");
    const body = el("div", "bubble-col");
    row.dataset.sender = "user";
    row.dataset.time = new Date().toISOString();
    if (text) { const bubble = el("div", "bubble"); appendRich(bubble, text); body.append(bubble); }
    // The picture is already on the server by the time a send starts, so the
    // optimistic row points at it directly. Nothing local to revoke, and the
    // row after the repaint looks exactly the same.
    if (images && images.length) body.append(gallery(pastedURLs(state.sel, images)));
    // Uploaded files are on the server too; their cards wait for the send.
    if (files && files.files.length) body.append(workspace.cards(files.files, { sending: true }));
    body.append(el("div", "send-state", "发送中"));
    row.append(body);
    markLiveGroup(inner, row);
    addBubbleTime(row, row.dataset.time);
    addTimeDivider(inner, row);
    inner.append(row);
    thread.scrollTop = thread.scrollHeight;
    state.pendingSends.push(row);
    return row;
  }

  // A UUID for an idempotent request (randomUUID needs a secure context).
  function requestKey() {
    try { if (crypto.randomUUID) return crypto.randomUUID(); } catch (e) { /* insecure context */ }
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    b[6] = (b[6] & 15) | 64;
    b[8] = (b[8] & 63) | 128;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
    return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
  }

  // A cat of the list as native events name it: the open single chat's, or
  // the one shown inside the open group (item 78, state.panelCatId).
  function botCatId(name) {
    const bot = (state.bots || []).find((b) => b.name === name);
    return bot ? String(bot.native_id || bot.id || "") : "";
  }

  // files: the composer's uploaded attachments ({ids, threadId, files}) from
  // workspace.takeAttachments(); a send that does not go out hands them back.
  // The send shows at once (the owner's bubble 发送中, and the cat's typing
  // bubble from chat-live.js); the server's answer is only its admission, and
  // the reply arrives on the thread's event stream and in the transcript.
  // card: a card's own action (a choice's pick, 再发一次 in chat-cards.js)
  // sends its own words through this same path. The composer's draft and
  // quote are not its own: they are never taken, and words that did not go
  // out stay with the card (which offers the action again), never in the
  // composer or the chat's draft. card.sent() is called once the server took it.
  async function sendText(text, pending, images, files, card) {
    text = (text || "").trim();
    images = images || [];
    files = files && files.ids && files.ids.length ? files : null;
    // A message sent while the cat works is taken in by the running turn or
    // queued behind it (native continue_current); nothing is interrupted.
    if ((!text && !images.length && !files) || !state.sel) return;
    const selection = state.sel;
    // The quote goes with this send and leaves the composer now, so a switch
    // before the answer cannot keep it as this chat's draft; it comes back
    // only if the send does not go out.
    const quote = !card && state.replyTo && state.replyTo.seq > 0 ? state.replyTo : null;
    if (quote) clearQuote();
    ++state.threadLoad;
    // The thread this conversation was read from: a send never lands in a
    // conversation that changed (another saved conversation) in the meantime.
    const threadId = files ? files.threadId : workspace.threadId();
    // What it quotes: only a quote taken in this same conversation.
    const replyTo = quote && (!quote.thread || !threadId || quote.thread === threadId) ? quote.seq : 0;
    // One key per request: resending exactly the same request after an
    // unknown outcome (same chat and conversation, words, quote, pictures and
    // files) reuses it, so a send that did land is not repeated; anything
    // changed (another quote, say) is another request with a new key.
    const sendSig = JSON.stringify([selection.type, selection.id, threadId || "", text, replyTo, images, files ? files.ids : []]);
    let sendKey = "";
    if (!pending) {
      // Resending a failed text from the composer replaces its failed row.
      state.pendingSends = state.pendingSends.filter((row) => {
        const stale = !row.accepted && row.querySelector(".send-failed") && row.dataset.sendText === text;
        if (stale) {
          if (row.retryKey && row.retrySig === sendSig) sendKey = row.retryKey;
          row.remove();
        }
        return !stale;
      });
    }
    sendKey = sendKey || requestKey();
    pending = pending || optimisticMessage(text, images, files);
    pending.dataset.sendText = text;
    pending.baseline = ownerSends(text);
    const marker = pending.querySelector(".send-state");
    marker.className = "send-state";
    marker.replaceChildren(document.createTextNode("发送中"));
    announceSend("发送中");
    // The cat's typing bubble at once, before the server has a row for its reply.
    const reply = live.expect(selection.type === "bot" ? botCatId(selection.id) : "");
    let accepted = false;
    const markSent = () => {
      accepted = true;
      pending.accepted = true;
      if (state.sel === selection) state.pendingSends = state.pendingSends.filter((row) => {
        // Only a failed copy of this same text is resolved by this send.
        if (row !== pending && !row.keepFailed && row.querySelector(".send-failed") && row.dataset.sendText === text) {
          row.remove();
          return false;
        }
        return true;
      });
      pending.classList.remove("optimistic");
      marker.remove();
      announceSend("已发送");
      // An older 回复出错了 line is resolved by the next accepted send.
      if (state.sel === selection) {
        state.replyErrors.forEach((row) => row.remove());
        state.replyErrors = [];
      }
    };
    state.streaming = (state.streaming || 0) + 1;
    let counted = true;
    const settle = () => {
      if (counted) {
        counted = false;
        if (state.sel === selection) state.streaming = Math.max(0, state.streaming - 1);
      }
    };
    try {
      const payload = { text: text, idempotencyKey: sendKey };
      if (images.length) payload.images = images;
      if (files) payload.attachments = files.ids;
      if (threadId) payload.expectedThreadId = threadId;
      if (replyTo) payload.reply_to = replyTo;
      const res = await apiFetch("/xbot-api/" + (selection.type === "group" ? "groups/" : "bots/") + encodeURIComponent(selection.id) + "/messages", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        const err = new Error(data.error || "发送失败");
        err.status = res.status;
        err.code = data.code || "";
        throw err;
      }
      markSent();
      try { if (card && card.sent) card.sent(); } catch (err) { /* the caller's own bookkeeping never fails the send */ }
      // The native admission (an event stream for a cat, JSON for a group): it
      // names the owner's message, so its row is matched when the history has it.
      const json = (res.headers.get("content-type") || "").includes("application/json");
      const answer = liveRules.receipt(json ? await res.json().catch(() => ({})) : await res.text().catch(() => ""), json);
      if (answer.userMessageId) pending.dataset.mid = answer.userMessageId;
      reply.accept(answer.userMessageId);
      if (answer.error) throw new Error(answer.error);
      if (state.sel !== selection) return;
      state.sig = "";
      settle();
      await loadThread();
    } catch (e) {
      // Session expired mid-send: keep the text so the input gets it back
      // after the owner logs in again (showLogin already dropped the thread).
      if (!accepted && !authenticated && !card) {
        const key = "xbot-draft:" + (selection.type === "group" ? "group:" : "") + selection.id;
        try { sessionStorage.setItem(key, text); } catch (err) {}
      }
      // The files of a send that did not go out return to the composer, or
      // wait for this conversation to open again.
      const filesBack = !accepted && files ? workspace.giveBack(files) : false;
      // Not sent: the words and quote go back to their chat's draft if the owner left it.
      if (state.sel !== selection) { if (!accepted && !card) chatList.giveBack(selection, text, quote); return; }
      setStatus("");
      reply.drop();
      if (accepted) {
        if (!state.pendingSends.includes(pending)) state.pendingSends.push(pending);
        pending.keepFailed = true;
        const error = el("div", "msg bot");
        const errorBody = el("div", "body");
        const errorText = el("div", "prose bot-bubble reply-error", "回复出错了：" + zhError(e.message));
        errorDetails(errorText, e.message, zhError(e.message));
        errorBody.append(errorText);
        error.append(errorBody);
        thread.querySelector(".thread-inner")?.append(error);
        state.replyErrors.push(error);
        announceSend("回复出错了");
        settle();
        state.sig = "";
        await loadThread();
        if (state.sel !== selection) return;
        // The transcript already holds this message: it did arrive, only the reply failed.
        if (!state.pendingSends.includes(pending)) return;
      }
      if (!marker.isConnected) pending.querySelector(".bubble-col")?.append(marker);
      marker.className = "send-state send-failed";
      // An unknown outcome (no answer, or a server fault) may still have
      // landed: resending the same message keeps its key. A refusal does not.
      pending.retryKey = !accepted && (!e.status || e.status >= 500) ? sendKey : "";
      pending.retrySig = sendSig;
      // The server's own reason for a refusal (a changed conversation, a
      // file that no longer belongs to it), when it gives one in Chinese.
      const reason = !accepted && e.status >= 400 && e.status < 500 && /\p{Script=Han}/u.test(e.message || "") ? "：" + e.message.replace(/[。.]+$/, "") : "";
      // A reply to a cat that has left the group, or a cat that cannot run now (nothing was stored):
      // the server's own sentence already says it did not go out.
      const failed = accepted ? "没送到" : (e.code === "reply_cat_left" || e.code === "target_unavailable") && reason ? reason.slice(1) : "没发出去" + reason;
      // A picture cannot go back into the textarea, but its words can: the
      // send cleared the input, so the text is restored whether or not a
      // picture came with it, and the row says what the picture needs.
      const pictureNote = images.length ? "；图片要重新贴一次" : "";
      const fileNote = files && !accepted ? (filesBack ? "，附件已放回" : "；附件需要重新添加") : "";
      // The quote comes back with its words, never onto newer words in the composer.
      if (!accepted && quote && !state.replyTo && !composerText(input).trim()) { state.replyTo = quote; paintQuoteBar(); }
      if (card && !accepted) {
        // A card's words stay with the card, which says so and offers the action again.
        marker.replaceChildren(el("span", "", failed));
        announceSend("没发出去");
      } else if (!composerText(input).trim() && text) {
        composerSet(text);
        composerRefreshHeight();
        marker.replaceChildren(el("span", "", failed + "，原文还在输入框里" + fileNote + pictureNote));
        announceSend("没发出去，原文还在输入框里" + (fileNote ? "，" + fileNote.replace(/^[，；]/, "") : "") + (images.length ? "，图片要重新贴一次" : ""));
      } else if (!text && (images.length || files)) {
        marker.replaceChildren(el("span", "", failed + (files ? (accepted ? "" : filesBack ? "，附件已放回输入框" : "；附件需要重新添加") : "") + pictureNote));
        announceSend("没发出去" + (files && filesBack ? "，附件已放回输入框" : "") + (images.length ? "，图片要重新贴一次" : ""));
      } else {
        // A newer draft is in the composer: keep it, and let the owner bring this text back.
        const back = el("button", "secondary", "放回输入框");
        back.type = "button";
        back.addEventListener("click", () => {
          const cur = composerText(input);
          composerSet(cur.trim() ? cur.replace(/\s*$/, "\n") + text : text);
          composerRefreshHeight();
          syncComposer();
          input.focus();
          composerCaretTo(Infinity);
        });
        marker.replaceChildren(el("span", "", failed + fileNote + pictureNote), back);
        announceSend("没发出去，可以放回输入框" + (images.length ? "，图片要重新贴一次" : ""));
      }
      syncComposer();
      // A refusal because the conversation moved: read where it is now.
      if (!accepted && e.status === 409) setTimeout(() => { state.sig = ""; loadThread().catch(() => {}); }, 0);
    } finally {
      settle();
      syncComposer();
    }
  }

  // ---- Stop ----
  // While this chat's cat works (a reply being written, a send waiting for its
  // reply, or the status saying something runs or waits in this conversation)
  // and nothing is typed, the send button stops it: the existing native stop
  // withdraws what has not started and cancels what runs. Finished work stays
  // as it is; the reply then ends as the transcript says (已停止 under its words).
  let stopState = null;
  function statusBusy() {
    const sel = state.sel;
    if (!sel || state.peer) return false;
    const entry = sel.type === "group" ? stStatus.groups[sel.id] : stStatus.map[sel.id];
    // This conversation's own thread only: the cat may be busy in another chat.
    const a = experienceRules.activity(entry && entry.activity);
    return !!a && (a.counts.running > 0 || a.counts.queued > 0);
  }
  const chatWorking = () => !!state.sel && !state.peer && (live.working() || statusBusy());

  // The status says this send is waiting behind other work in this chat.
  function sendQueued(userId) {
    const sel = state.sel;
    if (!sel || state.peer) return false;
    if (sel.type === "group") {
      const a = experienceRules.activity(stStatus.groups[sel.id] && stStatus.groups[sel.id].activity);
      return !!a && a.counts.queued > 0;
    }
    const st = stStatus.map[sel.id];
    return !!st && (st.queued || []).some((q) => q && ["queued", "pending"].includes(q.status) && q.threadId === st.thread_id
      && (!userId || q.messageId === userId || q.userMessageId === userId));
  }

  async function stopChat() {
    const selection = state.sel;
    if (!selection || state.peer || stopState) return;
    const scope = (selection.type === "group" ? "/xbot-api/groups/" : "/xbot-api/bots/") + encodeURIComponent(selection.id);
    stopState = { selection, at: Date.now() };
    live.stopping(true);
    syncComposer();
    try {
      await api(scope + "/stop", { method: "POST" });
      if (state.sel !== selection) return;
      announceSend("正在停止");
      live.stopped();
      // The engine ends the turn on its own; the history and status say how.
      state.sig = "";
      refreshStatus().catch(() => {});
      loadThread().catch(() => {});
    } catch (e) {
      if (state.sel !== selection) return;
      stopState = null;
      live.stopping(false);
      setStatus("没能停止：" + visibleError(e, "连不上 clowder-bot").replace(/^没能完成：/, ""), true);
      syncComposer();
    }
  }
  // 正在停止… lasts until nothing runs or waits here any more; if that takes
  // long, the button is offered again (the engine may still be winding down).
  function settleStop() {
    if (!stopState) return;
    if (!chatWorking()) { stopState = null; live.stopping(false); return; }
    if (Date.now() - stopState.at > 20000) {
      stopState = null;
      live.stopping(false);
      setStatus("还没停下来，可以再点一次停止", true);
    }
  }

  function closeModal() {
    modal.hidden = true;
    modal.classList.remove("profile-drawer");
    modalForm.classList.remove("profile-modal");
    modalForm.removeAttribute("role");
    modalForm.removeAttribute("aria-modal");
    modalForm.removeAttribute("aria-labelledby");
    if (profileReturnFocus) {
      // Back to what opened it: the head's portrait is one node per chat,
      // updated in place. Gone (another chat, a page drawn anew): this chat's
      // portrait, else the chip.
      const target = profileReturnFocus.isConnected ? profileReturnFocus
        : $("panel-ident").querySelector(".pf-edit") || $("head-chip");
      profileReturnFocus = null;
      target.focus({ preventScroll: true });
    }
    modalForm.querySelector(".profile-templates")?.remove();
    modalError.hidden = true;
    modalError.textContent = "";
    modalForm.onsubmit = null;
    if (!$("setpage").hidden) $("setpage").querySelector(`[data-set="${settingsSection}"]`).focus();
    $("modal-ok").hidden = false;
    $("modal-ok").className = "primary";
    $("modal-cancel").textContent = "取消";
  }

  function openModal(title, fields, onOk, okLabel, after) {
    $("modal-title").textContent = title;
    $("modal-ok").hidden = false;
    $("modal-ok").textContent = okLabel || "创建";
    // 删除猫猫 confirms with the same button as 删除群聊 (profile.js): a secondary in the danger colour.
    $("modal-ok").className = okLabel === "删除" ? (title === "删除猫猫" ? "secondary pf-danger" : "secondary") : "primary";
    $("modal-ok").disabled = false;
    $("modal-cancel").textContent = "取消";
    modalFields.replaceChildren();
    modalError.hidden = true;
    const inputs = {};
    for (const f of fields) {
      if (f.type === "note") {
        modalFields.append(el("p", "note", f.label));
        continue;
      }
      if (f.type === "check") {
        const row = el("label", "check-row");
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = !!f.checked;
        inputs[f.name] = cb;
        row.append(cb, el("span", "", f.label));
        modalFields.append(row);
        continue;
      }
      const label = el(f.type === "checks" ? "div" : "label", "field");
      label.append(el("span", "", f.label));
      if (f.type === "choice") {
        const box = el("div", "choice");
        box.setAttribute("role", "radiogroup");
        const group = "choice-" + f.name;
        const current = f.value || (f.options && f.options[0] && f.options[0][0]) || "";
        for (const pair of f.options || []) {
          const opt = el("label", "choice-opt");
          const radio = document.createElement("input");
          radio.type = "radio";
          radio.name = group;
          radio.value = pair[0];
          radio.checked = pair[0] === current;
          opt.append(radio, document.createTextNode(pair[1]));
          box.append(opt);
        }
        inputs[f.name] = box;
        label.append(box);
      } else if (f.type === "checks") {
        const box = el("div", "checks");
        inputs[f.name] = [];
        for (const opt of f.options || []) {
          const value = Array.isArray(opt) ? opt[0] : opt;
          const text = Array.isArray(opt) ? opt[1] : opt;
          const row = el("label", "member-option");
          setTip(row, value);
          const cb = document.createElement("input");
          cb.type = "checkbox";
          cb.value = value;
          cb.addEventListener("change", () => {
            inputs[f.name] = Array.from(box.querySelectorAll("input:checked")).map((n) => n.value);
          });
          const bot = state.bots.find((b) => b.name === value);
          row.append(cb, avatar(value, bot ? paintOfBot(bot) : null), el("span", "member-name", text), icon("check"));
          box.append(row);
        }
        label.append(box);
      } else if (f.multiline) {
        const ta = document.createElement("textarea");
        ta.rows = 3;
        ta.placeholder = f.placeholder || "";
        ta.maxLength = 4000;
        inputs[f.name] = ta;
        label.append(ta);
      } else {
        const inp = document.createElement("input");
        inp.placeholder = f.placeholder || "";
        inp.maxLength = f.maxLength || 64;
        if (f.value) inp.value = f.value;
        inp.autocomplete = "off";
        inputs[f.name] = inp;
        label.append(inp);
      }
      modalFields.append(label);
    }
    modal.hidden = false;
    if (after) after(inputs);
    const first = modalFields.querySelector("input, textarea");
    if (first) first.focus();
    modalForm.onsubmit = async (ev) => {
      ev.preventDefault();
      const values = {};
      for (const key of Object.keys(inputs)) {
        const node = inputs[key];
        if (Array.isArray(node)) values[key] = node.slice();
        else if (node instanceof HTMLInputElement && node.type === "checkbox") values[key] = node.checked;
        else if (node instanceof HTMLElement && node.classList.contains("choice")) {
          const picked = node.querySelector("input:checked");
          values[key] = picked ? picked.value : "";
        } else values[key] = node.value;
      }
      const ok = $("modal-ok");
      ok.disabled = true;
      try {
        await onOk(values);
        closeModal();
      } catch (e) {
        modalError.hidden = false;
        modalError.textContent = visibleError(e);
      } finally {
        ok.disabled = false;
      }
    };
  }

  function exportName(res, name, format) {
    const disp = res.headers.get("content-disposition") || "";
    const star = /filename\*=UTF-8''([^;]+)/i.exec(disp);
    if (star) {
      try { return decodeURIComponent(star[1].trim()); } catch (e) {}
    }
    const plain = /filename="([^"]+)"/i.exec(disp) || /filename=([^;]+)/i.exec(disp);
    if (plain) return plain[1].trim();
    return name + (format === "jsonl" ? ".jsonl" : ".md");
  }

  async function downloadExport(name, format, tools) {
    const q = "format=" + encodeURIComponent(format) + "&tools=" + (tools ? "1" : "0");
    const res = await apiFetch("/xbot-api/bots/" + encodeURIComponent(name) + "/export?" + q, {
      credentials: "same-origin",
    });
    if (res.status === 401) {
      throw new Error("需要重新登录");
    }
    if (!res.ok) {
      let msg = "";
      const text = await res.text().catch(() => "");
      if (text) {
        try { msg = (JSON.parse(text).error || "").trim(); } catch (e) { msg = text.trim().slice(0, 160); }
      }
      if (res.status === 404 || res.status === 501) throw new Error("导出失败");
      throw new Error(msg || "导出失败");
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = exportName(res, name, format);
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function openExport(name) {
    if (!name) return;
    closePops();
    openModal("导出对话", [
      { name: "format", label: "格式", type: "choice", value: "md", options: [["md", "Markdown"], ["jsonl", "JSONL"]] },
      { name: "tools", label: "包含工具细节", type: "check" },
    ], async (v) => {
      const format = v.format === "jsonl" ? "jsonl" : "md";
      await downloadExport(name, format, !!v.tools);
    }, "下载");
  }

  // 新建 (the sidebar's button, top or rail) opens one dialog at once, on its
  // 猫猫 side (quick-create.js: a face, a name, 创建), with a switch to 群聊;
  // 新建猫猫 / 新建群聊 from ⌘K open it on their side. Its 更多设置 hands over
  // to the template creator below. Each module sends its own create request;
  // the shell only opens what it made.
  function openNewBot(opener) {
    closePops();
    if (!modal.hidden) closeModal();
    if (!quick) { openTemplateCreate(opener); return; }
    quick.openCat({ opener: opener && opener.isConnected ? opener : document.activeElement });
  }

  // 应用 (apps-dialog.js, item 54): one dialog over the chat. Menus, the
  // tooltip and any other dialog close first; focus comes back to the button
  // it was opened from when it closes. The module sends its own requests.
  function openApps(opener) {
    closePops();
    hideTip();
    if (!modal.hidden) closeModal();
    if (quick) quick.close();
    apps.open({ opener: opener && opener.isConnected ? opener : document.activeElement });
  }

  // The template creator is the template module's own layer (cat-templates.js):
  // it reads the templates and Agents, sends the one create request, and keeps
  // a single layer open. Here it only hands back to the shell once the cat exists.
  function openTemplateCreate(opener) {
    closePops();
    if (!window.ClowderCatTemplates) { setStatus("新建猫猫暂不可用", true); return; }
    if (!modal.hidden) closeModal();
    window.ClowderCatTemplates.openCreate({
      api,
      opener: opener && opener.isConnected ? opener : document.activeElement,
      names: () => state.bots.map((b) => b.name),
      manageAgents: () => openSettings("agents"),
      onCreated: async (created) => {
        // A default the server could not write is said once, when this cat's chat is open (held by identity).
        if (created.notice) holdNotice({ name: created.name, nativeId: created.native_id || "", text: created.notice });
        await refreshLists();
        await selectBot(created.name);
      },
      onError: (e) => setStatus(visibleError(e), true),
    });
  }

  // The same dialog on its 群聊 side (quick-create.js): cats as face chips, an
  // optional name; it sends the create request and hands back the new group.
  function openNewGroup(opener) {
    closePops();
    if (!modal.hidden) closeModal();
    quick.openGroup({ opener: opener && opener.isConnected ? opener : document.activeElement });
  }

  // Files waiting in the composer belong to workspace.js: any file from the
  // picker, a paste or a drop is uploaded at once to this conversation's
  // thread, and a send carries the ids. These two answer the send button.
  function attachReady() { return workspace.attachReady(); }
  function attachBusy() { return workspace.attachBusy(); }

  function syncComposer() {
    const hasText = composerText(input).trim().length > 0;
    input.classList.toggle("is-empty", !hasText);
    const ready = attachReady() > 0;
    const canSend = hasText || ready;
    composer.classList.toggle("has-text", hasText);
    settleStop();
    // While this chat's cat works and nothing is typed, the button stops it;
    // with words typed it sends them (the cat takes them in as it works).
    const stop = !canSend && !attachBusy() && chatWorking();
    const send = $("send");
    live.sendButton(send, stop ? (stopState ? "stopping" : "stop") : "send");
    send.disabled = stop ? !!stopState : !canSend || attachBusy();
    send.classList.toggle("primary", canSend || stop);
    send.classList.toggle("secondary", !(canSend || stop));
  }
  // In stop mode the button is not a submit: Enter in an empty composer never stops.
  $("send").addEventListener("click", (ev) => {
    if (!$("send").classList.contains("lv-stop")) return;
    ev.preventDefault();
    stopChat();
  });

  // 我's menu closing; focus inside it goes back to the face it opened from.
  function closeAccount() {
    const menu = $("account-menu");
    const inside = !menu.hidden && menu.contains(document.activeElement);
    menu.hidden = true;
    $("account").setAttribute("aria-expanded", "false");
    if (inside) $("account").focus({ preventScroll: true });
  }

  setInterval(updateWorkTimes, 1000);

  function closePops() {
    closeMessageMenu();
    closeAccount();
    closePanelMenu();
    closeFolderMenus();
    closeToolPop();
  }

  document.addEventListener("click", (ev) => {
    const inSub = panelSub && panelSub.contains(ev.target);
    if (panelMore && !inSub && !panelMore.contains(ev.target) && !panelMoreAnchor?.contains(ev.target)) {
      closePanelMore();
    }
    if (authenticated && subtitleError) setStatus("");
  }, true);
  document.addEventListener("submit", () => { if (authenticated && subtitleError) setStatus(""); }, true);
  // Coming back to the tab reads the status again.
  document.addEventListener("visibilitychange", () => { if (authenticated && !document.hidden) refreshStatus().catch(() => {}); });

  $("login-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const err = $("login-error");
    err.hidden = true;
    if (!$("token").value.trim()) {
      err.hidden = false;
      err.textContent = "先填登录码";
      $("token").focus();
      return;
    }
    try {
      const res = await apiFetch("/xbot-api/login", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: $("token").value.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(res.status === 401 ? "登录码不对，重新复制终端里登录码那一行" : "登录失败，稍后再试");
      state.owner = data.owner || "";
      state.ownerName = data.owner_name || "";
      const session = await api("/xbot-api/session");
      state.ownerAvatarUrl = ownerAvatar.urlOf(session.owner_avatar_url);
      // What the cats call the owner (item 77): the session's, over the sign-in's own owner_name.
      state.ownerNickname = session.owner_nickname || "";
      state.ownerName = session.owner_name || state.ownerName;
      state.version = session.version || "";
      state.tip = session.tip || "";
      state.app = !!session.app;
      noteBuild(session.build_id);
      syncDevicesSession(session);
      renderMe();
      showApp();
      await boot();
      startPoll();
      offerClaimOnce();
    } catch (e) {
      err.hidden = false;
      err.textContent = visibleError(e, "登录失败");
    }
  });

  function forgetOwner() {
    state.sel = null;
    state.panelCat = "";
    state.panelCatId = "";
    state.knownNotes = null;
    state.listSig = "";
    // A list read still on its way is the leaving owner's (item 78).
    state.listFloor = state.listLoad + 1;
    // The photo goes with the owner; an answer about it still on its way is dropped (item 70).
    authGen++;
    state.ownerAvatarUrl = "";
    // So does what the cats call the owner (item 77).
    state.ownerNickname = "";
    state.ownerName = "";
    ownerAvatar.reset();
    renderMe();
    // 刷新更新 and 已删除的群聊 go with the owner too (item 72).
    withdrawReload();
    groupRestore.reset();
    try { sessionStorage.removeItem("xbot-selected-bot"); } catch (e) {}
  }
  const SIDE = { min: 240, max: 360, def: 280, snap: 200, rail: 72 };
  function readSide() {
    try {
      const saved = JSON.parse(localStorage.getItem("xbot.side") || "{}");
      return { w: Math.max(SIDE.min, Math.min(SIDE.max, Number(saved.w) || SIDE.def)), rail: !!saved.rail };
    } catch (e) { return { w: SIDE.def, rail: false }; }
  }
  let side = readSide();
  // The full sidebar or the rail (sidebar.js moves between them). The rail
  // stacks 新建, 应用 and the face at the bottom: 应用 goes before the face
  // there, after it in the full footer, so Tab follows what is seen.
  const sideMotion = window.ClowderSidebar.motion(sidebar, {
    start: () => { closeAccount(); hideTip(); },
    layout: (rail) => {
      const apps = $("side-apps"), wrap = $("account").closest(".account-wrap");
      const next = rail ? wrap : null;
      if (apps.nextElementSibling === next) return;
      const focused = document.activeElement === apps;
      apps.parentElement.insertBefore(apps, next);
      if (focused) apps.focus({ preventScroll: true });
    },
  });
  // animate: a snap the owner made with the grip (into or out of the rail);
  // a load, a resize or a drag within the full range paints at once.
  function syncSidebar(animate = false) {
    const rail = window.innerWidth >= 768 && side.rail;
    sideMotion.to(rail, rail ? SIDE.rail : side.w, animate);
  }
  function saveSide() { localStorage.setItem("xbot.side", JSON.stringify(side)); }
  const sideGrip = $("side-grip");
  let sidePointer = null;
  sideGrip.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0) return;
    sidePointer = ev.pointerId;
    sideGrip.setPointerCapture(ev.pointerId);
    document.body.classList.add("resizing");
    hideTip();
    ev.preventDefault();
  });
  sideGrip.addEventListener("pointermove", (ev) => {
    if (sidePointer !== ev.pointerId) return;
    const x = ev.clientX - sidebar.getBoundingClientRect().left;
    side = x < SIDE.snap ? { w: side.w, rail: true } : { w: Math.max(SIDE.min, Math.min(SIDE.max, x)), rail: false };
    syncSidebar(true);
  });
  const endSideResize = (ev) => {
    if (sidePointer !== ev.pointerId) return;
    sidePointer = null;
    document.body.classList.remove("resizing");
    if (sideGrip.hasPointerCapture(ev.pointerId)) sideGrip.releasePointerCapture(ev.pointerId);
    saveSide();
  };
  sideGrip.addEventListener("pointerup", endSideResize);
  sideGrip.addEventListener("pointercancel", endSideResize);
  sideGrip.addEventListener("lostpointercapture", endSideResize);
  sideGrip.addEventListener("dblclick", () => { side = { w: SIDE.def, rail: false }; syncSidebar(true); saveSide(); });
  // 新建: the top button of the full sidebar and the rail's; one dialog, 猫猫 first.
  for (const id of ["side-new", "rail-new"]) {
    const btn = $(id);
    btn.append(icon("plus"));
    btn.addEventListener("click", () => openNewBot(btn));
  }
  // 应用 (item 54): the full sidebar's pill and the rail's icon are the same button; it opens the dialog.
  $("side-apps").prepend(icon("grid-plus"));
  $("side-apps").addEventListener("click", () => openApps($("side-apps")));
  $("account").addEventListener("click", () => {
    const open = $("account-menu").hidden;
    closePops();
    $("account-menu").hidden = !open;
    $("account").setAttribute("aria-expanded", open ? "true" : "false");
  });
  function rememberPanel(open) {
    state.panelTouched = true;
    try { localStorage.setItem("xbot-panel-open", String(open)); } catch (e) {}
  }
  $("panel-scrim").addEventListener("click", () => {
    closePops();
    rememberPanel(false);
    panelOpen(false);
  });

  $("menu").addEventListener("click", () => {
    sidebar.classList.add("open");
    if (window.innerWidth < 768 && panel.classList.contains("open")) {
      rememberPanel(false);
      // Closed, the panel holds no cat of a group (item 78).
      clearPanelCat();
      panel.classList.remove("open");
      $("head-chip").classList.remove("on");
      $("head-chip").setAttribute("aria-expanded", "false");
    }
    syncBackdrop();
  });

  backdrop.addEventListener("click", () => {
    state.panelTouched = true;
    sidebar.classList.remove("open");
    clearPanelCat();
    panel.classList.remove("open");
    $("head-chip").classList.remove("on");
    $("head-chip").setAttribute("aria-expanded", "false");
    backdrop.hidden = true;
  });

  $("back").addEventListener("click", () => { closePeer(); });
  $("peer-close").addEventListener("click", () => { closePeer(); });

  thread.addEventListener("scroll", () => {
    const peer = state.peer;
    if (!peer || peer.loading || !peer.more || !peer.cursor) return;
    if (thread.scrollTop > 48) return;
    peer.loading = true;
    loadPeer(peer.cursor).finally(() => { if (state.peer) state.peer.loading = false; });
  });

  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || "");
  function panelOpen(open) {
    // Closed, the panel holds no cat of a group (item 78): the chip and ⌘\ open the group's own details again.
    if (!open) clearPanelCat();
    // Opening again over a scheduled-task section still in place reads its list again.
    if (open && !panel.classList.contains("open")) window.ClowderSchedules?.reopened();
    // Beside the chat the chat's column narrows or widens with it (chat-panel.js keeps the place being read).
    if (open !== panel.classList.contains("open")) panelPlace.moved(() => panel.classList.toggle("open", open));
    $("head-chip").classList.toggle("on", open);
    $("head-chip").setAttribute("aria-expanded", open ? "true" : "false");
    $("head-chip").setAttribute("aria-label", open ? "收起信息" : "打开信息");
    setTip($("head-chip"), (open ? "收起信息" : "打开信息") + (isMac ? "  ⌘\\" : "  Ctrl+\\"));
    syncBackdrop();
  }

  // What the header's identity chip does, and a cat's face beside its reply
  // too (chat-panel.js): one path for both.
  async function togglePanel() {
    const open = !panel.classList.contains("open");
    if (!open) { closePanel(); return; }
    rememberPanel(true);
    panelOpen(true);
    if (window.innerWidth < 768) sidebar.classList.remove("open");
    try { await loadPanel(); } catch (e) { setStatus(visibleError(e), true); }
  }
  // The header's chip: togglePanel, except that with a cat of the group shown
  // (item 78) it brings the open panel back to the group's details, focus
  // staying on the chip; a face beside a reply keeps the plain toggle.
  function chipPanel() {
    if (panel.classList.contains("open") && inspecting()) { backToGroupPanel(); return; }
    return togglePanel();
  }
  $("head-chip").addEventListener("click", chipPanel);

  // Putting the panel away as the owner's choice (remembered for next time):
  // the chip and a face (togglePanel), Escape, and the panel's own ×. Focus
  // that was inside the panel (or the × itself, refocus: some browsers do not
  // focus a clicked button) goes to the chip that opens it again, or to 返回
  // in the two-cat exchange, where the chip is disabled; never to the page.
  function closePanel(refocus) {
    const inside = !!refocus || panel.contains(document.activeElement);
    rememberPanel(false);
    closePops();
    panelOpen(false);
    if (!inside) return;
    const chip = $("head-chip"), back = $("back");
    const to = !chip.disabled ? chip : back && !back.hidden ? back : null;
    if (to) to.focus({ preventScroll: true });
  }
  // The × in the head's top-right corner: closes the panel in both of its
  // forms, for every chat, also where the chip is disabled. Built once.
  const panelX = panelAct("x", "收起信息");
  setTip(panelX, "收起信息" + (isMac ? "  ⌘\\" : "  Ctrl+\\"));
  panelX.addEventListener("click", () => closePanel(true));
  $("panel-actions").replaceChildren(panelX);
  $("panel-actions").hidden = false;

  // Beside the chat or over it (chat-panel.js): one decision, from the card's own width.
  panelPlace.init({
    main: document.querySelector(".main"), panel, thread, chip: $("head-chip"),
    open: () => panel.classList.contains("open"),
    // At the end the history stays at the end; further up, the row at the top stays where it was.
    keep: () => {
      const near = live.following(), anchor = near ? null : readingAnchor();
      return () => { if (near) thread.scrollTop = thread.scrollHeight; else keepReading(anchor); };
    },
    changed: () => syncBackdrop(),
    toggle: togglePanel,
    // In a group a cat's face opens that cat's own 资料 (item 78), and the same
    // face again closes it; a face whose cat is gone does nothing. Elsewhere the chip's toggle.
    face: (av) => {
      if (!state.sel || state.sel.type !== "group") { togglePanel(); return; }
      const bot = faceBot(av);
      if (bot) inspectGroupCat(bot.name, { toggle: true });
    },
    peer: () => !!state.peer,
  });

  document.addEventListener("keydown", (ev) => {
    if (!$("setpage").hidden) return;
    if (ev.key !== "\\" || !(ev.metaKey || ev.ctrlKey) || ev.altKey || ev.shiftKey) return;
    ev.preventDefault();
    const open = !panel.classList.contains("open");
    rememberPanel(open);
    panelOpen(open);
    if (open) loadPanel().catch(() => {});
  });

  // Search and jump (palette.js): ⌘K / Ctrl+K or the round 搜索 at the top of
  // the full sidebar opens it, Alt+↑ / Alt+↓ step through the chats in sidebar order.
  // It sees the chats and opens them, switches a cat's conversation and runs
  // its default actions only through these hooks.
  window.ClowderPalette.init({
    api, icon, visibleError, composer: input,
    chats: () => [
      ...state.bots.map((b) => ({ type: "bot", id: b.name, name: niceName(b.name), nativeId: b.native_id || b.id || "" })),
      ...state.groups.map((g) => ({ type: "group", id: g.id, name: niceName(g.name || g.id), members: (g.members || []).map(niceName) })),
    ],
    // The sidebar's rows top to bottom (a collapsed folder's cats are not shown there).
    order: () => [...document.querySelectorAll("#pin-row [data-bot], #roster [data-bot], #roster [data-group]")]
      .filter((n) => !n.closest("[hidden]"))
      .map((n) => (n.dataset.group ? { type: "group", id: n.dataset.group } : { type: "bot", id: n.dataset.bot })),
    face: (chat, size) => (chat.type === "group"
      ? avatar("", groupFace(state.groups.find((g) => g.id === chat.id) || { id: chat.id }), size)
      : avatar(chat.id, paintOf(chat.id), size)),
    selection: () => (state.peer ? null : state.sel),
    open: (sel) => (sel.type === "group" ? pickGroup(sel.id) : pickBot(sel.id)),
    // The open chat's history as drawn, for finding a message in it.
    history: (sel) => [...thread.children].find((n) => n.classList.contains("thread-inner") && n.dataset.chat === chatKey(sel)) || null,
    switchConversation: (threadId) => workspace.switchTo(threadId),
    newCat: (opener) => openNewBot(opener),
    newGroup: (opener) => openNewGroup(opener),
    settings: () => openSettings("general", { home: settingsNarrow.matches }),
    theme: () => (document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light"),
    setTheme: (mode) => applyTheme(mode),
    note: (text) => showToast(text, "info"),
    focusComposer: () => { if (window.innerWidth >= 768) input.focus({ preventScroll: true }); },
    // 搜索 gone from sight (the rail has none) and no composer to take focus: the 新建 on screen now.
    fallback: () => shownNew(),
    blocked: () => shell.hidden,
  });
  // The 新建 button on screen now (the top one, or the rail's; in a closed
  // drawer neither): where focus goes when the control a dialog came from is gone.
  function shownNew() {
    return [$("side-new"), $("rail-new")].find((b) => {
      if (!b || !b.getClientRects().length) return false;
      const r = b.getBoundingClientRect();
      return r.right > 0 && r.left < window.innerWidth && r.bottom > 0 && r.top < window.innerHeight;
    }) || null;
  }

  // The remote conversation is a full panel at z-index 12 over the whole card;
  // this panel sits at 30, so as a drawer it would cover its header and
  // composer, and beside the chat it would stay over the card's right side
  // with the details of a chat no longer in view. Close it when one opens.
  window.addEventListener("xbot:remote-open", () => {
    if (!panel.classList.contains("open")) return;
    rememberPanel(false);
    panelOpen(false);
  });

  let settingsOpener = null;
  let settingsSection = "general";
  let settingsRequest = 0;
  let settingsLevel = null;
  const settingsNarrow = window.matchMedia("(max-width: 640px)");
  function paintSettingsBar() {
    const page = $("setpage"), home = page.dataset.nav === "home";
    const tab = page.querySelector(`[data-set="${settingsSection}"]`);
    $("settings-back").hidden = home;
    $("settings-back-label").textContent = settingsLevel ? settingsLevel.backLabel : "设置";
    $("settings-bar-title").textContent = home ? "设置" : settingsLevel ? settingsLevel.title : (tab?.textContent.trim() || "设置");
  }
  function showSettingsHome() {
    const page = $("setpage");
    ++settingsRequest;
    window.ClowderCatTemplates?.teardown();
    window.XBotAgents?.unmount();
    settingsLevel = null;
    settingsError(null);
    page.dataset.nav = "home";
    paintSettingsBar();
    page.querySelector(`[data-set="${settingsSection}"]`)?.focus({ preventScroll: true });
  }
  function settingsError(err) {
    const node = $("settings-error");
    node.textContent = err ? visibleError(err) : "";
    node.hidden = !err;
  }
  function closeSettings(restore = true) {
    ++settingsRequest;
    window.ClowderCatTemplates?.teardown();
    window.XBotAgents?.unmount();
    $("setpage").hidden = $("setscrim").hidden = true;
    settingsLevel = null;
    shell.inert = false;
    if (restore) (settingsOpener?.isConnected && !settingsOpener.hidden ? settingsOpener : $("account")).focus({ preventScroll: true });
    settingsOpener = null;
  }
  async function openSettings(section = "general", { home = false } = {}) {
    const page = $("setpage");
    // Only sections in the nav open; a retired one (devices.js still asks for 设备) lands on 通用.
    if (![...page.querySelectorAll("[data-set]")].some((tab) => tab.dataset.set === section)) section = "general";
    const opening = page.hidden;
    if (opening) settingsOpener = document.activeElement?.closest("#account-menu") ? $("account") : document.activeElement;
    closePops();
    hideTip();
    page.hidden = $("setscrim").hidden = false;
    shell.inert = true;
    settingsSection = section;
    const request = ++settingsRequest;
    settingsLevel = null;
    page.dataset.nav = home ? "home" : "pane";
    paintSettingsBar();
    settingsError(null);
    for (const tab of page.querySelectorAll("[data-set]")) {
      const on = tab.dataset.set === section;
      tab.classList.toggle("on", on);
      tab.setAttribute("aria-current", on ? "page" : "false");
    }
    for (const pane of page.querySelectorAll("[data-spane]")) pane.hidden = pane.dataset.spane !== section;
    window.ClowderCatTemplates?.teardown();
    window.XBotAgents?.unmount();
    $("settings-theme").value = themeMode;
    for (const node of page.querySelectorAll("[data-settings-version]")) node.textContent = aboutVersion();
    if (opening) page.focus({ preventScroll: true });
    else if (settingsNarrow.matches && !home) $("settings-back").focus({ preventScroll: true });
    if (home) return;
    // 已删除的群聊 (group-restore.js, item 72): read only when 通用 is shown.
    if (section === "general") groupRestore.open();
    // 猫怎么称呼你 (owner-avatar.js, item 77): read again each time too.
    if (section === "general") ownerAvatar.open?.();
    try {
      if (section === "persona") {
        // The pane keeps its persona ID; it now lists 模板 (cat-templates.js).
        await window.ClowderCatTemplates.mount({api, host:$("settings-persona"), isCurrent:()=>request===settingsRequest, onLevel:level=>{ if (request===settingsRequest) { settingsLevel = level; paintSettingsBar(); } }});
      } else if (section === "agents") {
        await window.XBotAgents.settings({api, host:$("settings-agents"), isCurrent:()=>request===settingsRequest, onLevel:level=>{ if (request===settingsRequest) { settingsLevel = level; paintSettingsBar(); } }});
      }
    } catch (err) { if (request === settingsRequest) settingsError(err); }
  }
  window.XBotSettings = { open: openSettings, close: closeSettings, isOpen: () => !$("setpage").hidden };
  $("settings-theme").addEventListener("change", (ev) => applyTheme(ev.target.value));
  $("account-settings").prepend(icon("settings"));
  $("account-settings").addEventListener("click", () => openSettings("general", { home: settingsNarrow.matches }));
  $("settings-close").addEventListener("click", () => closeSettings());
  $("settings-close-m").addEventListener("click", () => closeSettings());
  $("settings-back").addEventListener("click", () => { if (settingsLevel) settingsLevel.back(); else showSettingsHome(); });
  // Widening the window from the phone home leaves no list to pick from: land on the section the desktop layout shows.
  settingsNarrow.addEventListener("change", (ev) => {
    if (!ev.matches && !$("setpage").hidden && $("setpage").dataset.nav === "home") openSettings(settingsSection);
  });
  $("setscrim").addEventListener("click", () => { if (!deviceLayerOpen() && modal.hidden) closeSettings(); });
  $("setpage").addEventListener("click", (ev) => {
    const tab = ev.target.closest("[data-set]");
    if (tab) openSettings(tab.dataset.set);
  });
  document.addEventListener("keydown", (ev) => {
    if ($("setpage").hidden || deviceLayerOpen() || !modal.hidden) return;
    if (ev.key === "Escape") { ev.preventDefault(); ev.stopImmediatePropagation(); closeSettings(); }
    else if (ev.key === "Tab") {
      const items = [...$("setpage").querySelectorAll('button:not(:disabled),select,a[href],input')].filter(n => n.getClientRects().length);
      const first = items[0], last = items.at(-1);
      if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
    }
  });
  function aboutVersion() { return (state.version || "dev") + (state.tip ? " · " + state.tip : ""); }

  $("settings-version").addEventListener("click", async (ev) => {
    if (await copyText(ev.currentTarget.textContent)) {
      const status = $("settings-version-status");
      status.textContent = "已复制";
      setTimeout(() => { status.textContent = ""; }, 2000);
    }
  });

  const tipEl = el("div", "tip");
  tipEl.setAttribute("role", "tooltip");
  tipEl.hidden = true;
  document.body.append(tipEl);
  let tipTimer = 0;
  let tipHost = null;

  function hideTip() {
    window.clearTimeout(tipTimer);
    tipHost = null;
    tipEl.hidden = true;
  }

  function placeTip(host) {
    const text = host.getAttribute("data-tip");
    if (!text || (host.getAttribute("aria-expanded") === "true" && host !== $("head-chip"))) { hideTip(); return; }
    // A label the full sidebar shows already (应用) is a tooltip only in the rail.
    if (host.dataset.tipOnly === "rail" && !host.closest(".sidebar.rail")) { hideTip(); return; }
    // A printed name: its tooltip only while it is cut short (review r15).
    if (host.dataset.tipOnly === "clipped" && !(host.scrollWidth > host.clientWidth)) { hideTip(); return; }
    tipEl.textContent = text;
    tipEl.hidden = false;
    const r = host.getBoundingClientRect();
    const tw = tipEl.offsetWidth;
    const th = tipEl.offsetHeight;
    let left = r.left + (r.width / 2) - (tw / 2);
    left = Math.max(8, Math.min(left, window.innerWidth - tw - 8));
    const right = host.dataset.tipPlacement === "right" && host.closest(".sidebar.rail");
    if (right) left = Math.max(8, Math.min(r.right + 8, window.innerWidth - tw - 8));
    let top = right ? Math.max(8, Math.min(r.top + (r.height - th) / 2, window.innerHeight - th - 8)) : r.bottom + 6;
    if (top + th > window.innerHeight - 8) top = Math.max(8, r.top - th - 6);
    tipEl.style.left = left + "px";
    tipEl.style.top = top + "px";
  }

  document.addEventListener("pointerover", (ev) => {
    const host = ev.target.closest && ev.target.closest("[data-tip]");
    if (!host || host === tipHost) return;
    window.clearTimeout(tipTimer);
    tipHost = host;
    tipTimer = window.setTimeout(() => { if (tipHost === host) placeTip(host); }, 420);
  });
  document.addEventListener("pointerout", (ev) => {
    if (!tipHost) return;
    const next = ev.relatedTarget && ev.relatedTarget.closest && ev.relatedTarget.closest("[data-tip]");
    if (next === tipHost) return;
    if (tipHost.contains(ev.relatedTarget)) return;
    hideTip();
  });
  document.addEventListener("focusin", (ev) => {
    const host = ev.target.closest && ev.target.closest("[data-tip]");
    if (!host) return;
    // Focus from the keyboard shows the tip at once; a tap or click focuses too,
    // and on a touch screen that tip lingered over the list after it moved
    // (pointer hover still shows it after the usual pause).
    try { if (!ev.target.matches(":focus-visible")) return; } catch (e) { /* older engines: as before */ }
    window.clearTimeout(tipTimer);
    tipHost = host;
    placeTip(host);
  });
  document.addEventListener("focusout", (ev) => {
    if (tipHost && ev.target.closest && ev.target.closest("[data-tip]") === tipHost) hideTip();
  });
  document.addEventListener("scroll", hideTip, true);
  document.addEventListener("click", hideTip, true);

  document.addEventListener("click", (ev) => {
    if (!ev.target.closest(".account-wrap")) closeAccount();
    if (!panelMoreAnchor?.contains(ev.target) && !ev.target.closest(".panel-more, .menu-sub")) closePanelMenu();
    if (!ev.target.closest(".folder-head") && !ev.target.closest(".folder-menu")) closeFolderMenus();
    if (!ev.target.closest(".tool-pop") && !ev.target.closest(".card")) closeToolPop();
    if (!ev.target.closest("#notes") && !ev.target.closest("#bell")) {
    }
  });

  function setComposerPlaceholder(text) {
    state.placeholder = text;
    if (!state.replyTo) input.dataset.placeholder = text;
  }

  function paintQuoteBar() {
    const bar = $("quote-bar");
    const on = !!(state.replyTo && state.sel && !state.peer);
    bar.hidden = !on;
    composer.classList.toggle("quoting", on);
    // In a group, replying to a cat's words goes to that cat: the bar carries
    // its face where the quote mark was (chat-reactions.css), and says no more.
    bar.querySelector(":scope > .avatar")?.remove();
    const cat = on && state.sel.type === "group" ? String(state.replyTo.cat || "") : "";
    if (cat) bar.insertBefore(quoteFace(cat), $("quote-bar-text"));
    if (on) {
      $("quote-bar-text").textContent = quoteSnippet(state.replyTo.text);
      input.dataset.placeholder = "回复…";
    } else {
      input.dataset.placeholder = state.placeholder || "写一条消息";
    }
  }

  // cat: whose words they are (native ID), "" for the owner's own.
  function armQuote(seq, text, cat) {
    const n = Number(seq);
    if (!n || !state.sel || state.peer) return;
    // thread: the conversation the quoted message is in (its seq means nothing elsewhere).
    state.replyTo = { seq: n, text: String(text || "").trim(), thread: workspace.threadId() || "" };
    if (cat) state.replyTo.cat = String(cat);
    paintQuoteBar();
    input.focus();
  }

  function clearQuote() {
    state.replyTo = null;
    paintQuoteBar();
  }

  $("quote-clear").addEventListener("click", () => {
    clearQuote();
    input.focus();
  });

  // Escape consumes one layer per press, topmost first. Device and pairing
  // layers have their own handlers and must see the key before this one.
  function deviceLayerOpen() {
    for (const id of ["devices-modal"]) {
      const layer = $(id);
      if (layer && layer.firstChild) return true;
    }
    return false;
  }

  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape") return;
    if (deviceLayerOpen()) return;
    if (!$("setpage").hidden && modal.hidden) return;
    hideTip();
    if (panelSub && !panelSub.hidden) { closePanelSub(); return; }
    if (panelMore) { closePanelMore(); return; }
    if (!lightbox.hidden) { closeShots(); return; }
    if (!modal.hidden) { closeModal(); return; }
    if (state.replyTo) { clearQuote(); return; }
    if (!$("account-menu").hidden) { closePops(); return; }
    // The drawer is the layer on top: Escape puts it away from anywhere. Beside
    // the chat (chat-panel.js) the panel is a column, not a layer: Escape closes
    // it only from inside it. Focus that was inside goes to the chip (closePanel).
    if (panel.classList.contains("open") && (!panelPlace.beside() || panel.contains(document.activeElement))) closePanel();
    sidebar.classList.remove("open");
    syncBackdrop();
  });

  modal.addEventListener("keydown", (ev) => {
    if (ev.key !== "Tab") return;
    const controls = [...modalForm.querySelectorAll("button, input, select, textarea")]
      .filter((node) => !node.disabled && node.getClientRects().length);
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (ev.shiftKey && document.activeElement === first) {
      ev.preventDefault();
      last.focus();
    } else if (!ev.shiftKey && document.activeElement === last) {
      ev.preventDefault();
      first.focus();
    }
  });

  modal.addEventListener("click", (ev) => { if (ev.target === modal) closeModal(); });
  $("modal-cancel").addEventListener("click", closeModal);

  composer.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const text = composerText(input);
    if (attachBusy()) { workspace.note("附件还在上传，等一下再发。"); return; }
    if ((!text.trim() && !attachReady()) || !state.sel) return;
    composerSet("");
    composerRefreshHeight();
    // The ready files leave the composer with this send; a failure hands them back.
    const files = workspace.takeAttachments();
    syncComposer();
    sendText(text, null, [], files);
  });

  // A file pasted from the clipboard (a screenshot, a copied file) arrives
  // here, not as text: it becomes an attachment, and its file name is not
  // pasted as well. Anything else falls through to the plain-text handler.
  input.addEventListener("paste", (ev) => {
    const files = workspace.filesFrom(ev.clipboardData);
    if (!files.length) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    workspace.addFiles(files);
  });

  // Rich pastes stay plain: the draft is text, and the cap still applies at
  // the edit entry (an over-cap paste is refused whole, like maxlength).
  // The insert that follows lands in the app's undo history like any edit.
  input.addEventListener("paste", (ev) => {
    const text = ev.clipboardData ? ev.clipboardData.getData("text/plain") : "";
    if (!text) return;
    ev.preventDefault();
    document.execCommand("insertText", false, text);
  });

  // A click on a highlighted URL opens the system browser through the same
  // off-origin path as the bubble links (target=_blank + noopener; the desktop
  // shell turns it into OpenExternal). The anchor sits inside the composer
  // form, so the click is consumed here and can never become a submit.
  // Links inside contenteditable never take focus, so the "caret in link" pad
  // is a class following the selection.
  document.addEventListener("selectionchange", () => {
    const sel = getSelection();
    const node = sel && sel.rangeCount ? sel.getRangeAt(0).startContainer : null;
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    const link = el && input.contains(el) ? el.closest("a") : null;
    for (const a of input.querySelectorAll("a.caret-in")) if (a !== link) a.classList.remove("caret-in");
    if (link) link.classList.add("caret-in");
  });
  input.addEventListener("click", (ev) => {
    const link = ev.target && ev.target.closest ? ev.target.closest("a") : null;
    if (!link || !input.contains(link)) return;
    ev.preventDefault();
    const href = link.getAttribute("href") || "";
    if (!composerSafeHref(href)) return;
    window.open(href, "_blank", "noopener");
  });

  // Dragging a file anywhere over the chat would otherwise make the browser
  // open it and leave XBot.
  const dropZone = thread.closest("main") || document;
  // During dragenter and dragover the browser hides the dragged files: only
  // the item types are readable. Accepting the drag must happen here anyway,
  // or the browser navigates to the dropped file instead of firing drop.
  // Any file is accepted: it becomes an attachment of the open conversation.
  for (const type of ["dragenter", "dragover"]) {
    dropZone.addEventListener(type, (ev) => {
      if (!workspace.carriesFiles(ev.dataTransfer)) return;
      ev.preventDefault();
      if (!state.peer && state.sel) composer.classList.add("dropping");
    });
  }
  dropZone.addEventListener("dragleave", (ev) => {
    if (ev.target !== dropZone && dropZone.contains(ev.relatedTarget)) return;
    composer.classList.remove("dropping");
  });
  dropZone.addEventListener("drop", (ev) => {
    if (!ev.dataTransfer) return;
    const files = workspace.filesFrom(ev.dataTransfer);
    composer.classList.remove("dropping");
    if (!files.length) return;
    ev.preventDefault();
    workspace.addFiles(files);
  });

  input.addEventListener("keydown", (ev) => {
    // Undo/redo is ours (see composerHistory): the browser's own history
    // would restore nodes that every re-render replaced.
    if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && (ev.key === "z" || ev.key === "Z" || ev.key === "y" || ev.key === "Y")) {
      ev.preventDefault();
      if (!composerComposing) { // mid-composition the IME owns undo
        if (ev.shiftKey || ev.key === "y" || ev.key === "Y") composerRedo();
        else composerUndo();
      }
      return;
    }
    if (ev.key !== "Enter" || ev.shiftKey || ev.isComposing || ev.keyCode === 229) return;
    ev.preventDefault();
    composer.requestSubmit();
  });

  // Intercept the menu-driven undo/redo too, and capture the caret before the
  // browser mutates the draft: a refused over-cap edit restores it.
  input.addEventListener("beforeinput", (ev) => {
    if (ev.inputType === "historyUndo") { ev.preventDefault(); composerUndo(); return; }
    if (ev.inputType === "historyRedo") { ev.preventDefault(); composerRedo(); return; }
    composerEditCaret = composerCaret();
  });

  input.addEventListener("compositionstart", () => {
    composerComposing = true;
    composerEditCaret = composerCaret();
  });
  input.addEventListener("compositionend", () => {
    composerComposing = false;
    refreshComposerLinks();
  });

  input.addEventListener("input", (ev) => {
    // A native undo/redo command (execCommand, some menus) skips beforeinput
    // and arrives here already applied against nodes the re-renders retired:
    // its result is wrong, so drop it and replay our own history instead.
    if (!composerComposing && (ev.inputType === "historyUndo" || ev.inputType === "historyRedo")) {
      const h = composerHistory, at = h.index;
      if (ev.inputType === "historyUndo") composerUndo();
      else composerRedo();
      if (h.index === at) { // nothing to step to: just undo the native damage
        renderComposer(composerTextCache);
        composerRefreshHeight();
        composerCaretTo(at >= 0 ? h.stack[at].caret : Infinity);
        syncComposer();
      }
      return;
    }
    composerRefreshHeight();
    refreshComposerLinks();
    syncComposer();
  });

  window.addEventListener("resize", () => {
    if (window.innerWidth >= 768) sidebar.classList.remove("open");
    syncSidebar();
    syncPanelDefault();
    syncBackdrop();
  });

  async function boot() {
    await refreshLists();
    await refreshStatus().catch(() => {});
    await refreshNotes();
    await refreshUpdate().catch(() => {});
    renderMe();
    let remembered = "";
    try { remembered = sessionStorage.getItem("xbot-selected-bot") || ""; } catch (e) {}
    const home = state.bots.find((b) => b.name === remembered) || state.bots.find((b) => b.primary) || state.bots[0];
    // A link to a chat (/#chat=<name>) opens that chat instead of the remembered
    // one. A name nothing answers to says so (linkMissing) and the app then
    // carries on as usual with the remembered chat: on purpose, the line names
    // the chat that was not found, so it is never read as the one that opened.
    const linked = openLinked();
    // 刷新更新 reloaded the page in a chat with unsent words (item 72): that chat opens again.
    const back = linked || state.sel ? null : reloadChat();
    if (linked) await linked;
    else if (back) await (back.type === "group" ? selectGroup(back.id) : selectBot(back.id));
    else if (!state.sel && home) await selectBot(home.name);
    else if (!state.sel) showNoChat();
    linkReady = true;
    // A link that came while the first chat was opening waited in the address: open it now.
    const late = openLinked();
    if (late) await late;
    // The drawer opens by itself only when no link asked for a chat to be shown.
    if (!linked && !late) syncPanelDefault();
  }

  // A link that opens a chat: /#chat=<name> (chat-list-rules.js linkName) opens
  // the cat with that name, else the group chat with it, the way a row of the
  // list opens it (pickBot / pickGroup: a chat already open stays as it is,
  // and the one left keeps its draft). The fragment leaves the address first,
  // so a reload or a later switch is not sent back to that chat. A name nothing
  // answers to opens nothing and says so once. What covers the conversation is
  // put away first (uncover), so the chat that opens is the one in view; but a
  // dialog that holds the owner's input or a decision (linkHeld) is never
  // thrown away for a link: the link then opens nothing and says why, and can
  // be opened again once the dialog is closed. #login-code and every other
  // fragment are left alone. Returns the opening when a chat is opened.
  function openLinked() {
    const name = listRules.linkName(location.hash);
    if (name === null) return null;
    try { history.replaceState(history.state, "", location.pathname + location.search); } catch (e) { /* the fragment stays */ }
    if (!name) return null;
    const target = listRules.linked(name, state.bots, state.groups);
    if (!target) { quietNote(listRules.linkMissing(name)); return null; }
    if (linkHeld()) { quietNote(listRules.linkHeld(name)); return null; }
    uncover();
    return Promise.resolve(target.type === "group" ? pickGroup(target.id) : pickBot(target.id));
  }
  // An open dialog with the owner's own input or a decision waiting (a create
  // form, a confirmation, a dialog of the drawer): any modal dialog except the
  // views that are only looked at (settings, the search palette, the picture
  // viewer), which uncover() puts away.
  function linkHeld() {
    for (const d of document.querySelectorAll('[aria-modal="true"], dialog[open]')) {
      if (d.id === "setpage" || d.id === "lightbox" || d.closest(".pal")) continue;
      if (!d.hidden && !d.closest("[hidden]")) return true;
    }
    return false;
  }
  // The views that only show something, put away so the chat a link opens is in
  // view: menus, settings, the search palette, the picture viewer and the
  // drawer over the conversation (closed without changing whether it opens
  // next time). A panel beside the chat covers nothing (chat-panel.js): it
  // stays, and follows the chat that opens.
  function uncover() {
    closePops();
    if (!$("setpage").hidden) closeSettings(false);
    if (window.ClowderPalette && window.ClowderPalette.isOpen()) window.ClowderPalette.close({ restore: false });
    closeShots();
    if (panel.classList.contains("open") && !panelPlace.beside()) panelOpen(false);
  }
  // …and the same when the address changes to one while the app is open (after
  // boot, which reads the first one itself).
  let linkReady = false;
  window.addEventListener("hashchange", () => { if (linkReady && !shell.hidden) openLinked(); });

  // No chat open (quick-create.js): with no cats yet, the stage where the first
  // one is brought home; otherwise one line pointing at the list. The no-chat
  // mark hides the composer (quick-create.css), which would send nowhere.
  function showNoChat() {
    const inner = el("div", "thread-inner no-chat");
    inner.append(state.bots.length ? quick.noChat() : quick.stage());
    thread.replaceChildren(inner);
  }

  // Every list read keeps the no-chat view in step with the cats: the first one
  // arriving from elsewhere retires an untouched stage for the no-chat line
  // (quick.release keeps one with a draft or a request on its way, and points
  // at the cat); the last one leaving brings the stage back. Other views, and
  // an open chat, are never touched.
  function syncNoChat() {
    if (state.sel) return;
    const stage = thread.querySelector(".qc-stage"), none = thread.querySelector(".qc-none");
    if ((stage && state.bots.length && quick.release(stage, state.bots.map((b) => b.name))) || (none && !state.bots.length)) showNoChat();
  }

  function syncPanelDefault() {
    if (state.panelTouched) return;
    let preference = null;
    try { preference = localStorage.getItem("xbot-panel-open"); } catch (e) {}
    // The panel starts closed everywhere (#243: as a drawer it covers the
    // conversation, and beside the chat it narrows it, item 50): nothing
    // changes until the owner asks for it. Only an explicit "true" from a
    // previous session opens it again.
    const wide = preference === "true";
    const was = panel.classList.contains("open");
    panelOpen(wide);
    if (wide && !was) loadPanel().catch(() => {});
  }

  // workspace.js draws with the shell's own helpers and reports back through these.
  workspace.init({
    api, apiFetch, icon, visibleError, syncComposer,
    face: (catId, name, size) => {
      const bot = (state.bots || []).find((b) => b.native_id === catId || b.id === catId);
      return bot ? avatar(bot.name, paintOfBot(bot), size) : speakerFace({ name: name || catId, paint: null }, size);
    },
    catName: (catId) => ((state.bots || []).find((b) => b.native_id === catId || b.id === catId) || {}).name || "",
    openImage: (url, trigger) => openShots([url], 0, trigger),
    toast: showToast,
    status: setStatus,
    copy: (text) => copyText(text),
    peer: () => !!state.peer,
    busy: () => !!state.streaming,
    // After switching to another saved conversation the cat talks in that thread: open it afresh.
    reselect: (sel) => (sel.type === "group" ? selectGroup(sel.id) : selectBot(sel.id)),
    reload: () => { state.sig = ""; return loadThread().catch(() => {}); },
    repaintPanel: () => { if (panel.classList.contains("open")) paintPanel(); },
    openTab: async (tab) => {
      closePops();
      // The open chat's own tab: in a group, the group's, not a cat shown there (item 78).
      clearPanelCat();
      // 任务 now sits in 资料 (a group: 成员) › 高级: open it there.
      if (profileRules.opensAdvanced(tab) && state.sel) { state.tab = profileRules.home(panelKind()); profile.reveal(state.sel); }
      else state.tab = tab;
      rememberPanel(true);
      panelOpen(true);
      if (window.innerWidth < 768) { sidebar.classList.remove("open"); syncBackdrop(); }
      await loadPanel();
    },
  });
  // The status line, read position and 记忆 (chat-experience.js).
  experience.init({
    api, icon, visibleError, thread,
    face: (catId, name, size) => {
      const bot = (state.bots || []).find((b) => b.native_id === catId || b.id === catId);
      return bot ? avatar(bot.name, paintOfBot(bot), size) : speakerFace({ name: name || catId, paint: null }, size);
    },
    peer: () => !!state.peer,
    // The history is covered: settings, the picture viewer, the panel as a
    // drawer over the card at any width (its scrim dims the history; beside the
    // chat it covers nothing, chat-panel.js), or the list's drawer on a phone.
    obscured: () => !$("setpage").hidden || !lightbox.hidden
      || (panel.classList.contains("open") && !panelPlace.beside())
      || (window.innerWidth < 768 && sidebar.classList.contains("open")),
    focusTask: (id) => workspace.focusTask(id),
    // Cats drawn writing in the history (chat-live.js): the line does not repeat 「…正在处理」 for them.
    writing: () => live.writing(),
    // Replies drawn below a reply although they came before it in the engine's
    // order (a reply under a follow-up it took in): confirming that reply read
    // covers them, so they must have been seen too (chat-live-rules.js displaced()).
    // …and before a cat's reaction (drawn on an older row) confirms, the unread replies before it (chat-reactions-rules.js).
    // …and when the newest reply is a cat's reaction (drawn on an older row), the newest
    // reply that is a row of its own, with its own displaced rows (chat-reactions-rules.js readFirst()).
    displacedBefore: (id) => {
      if (!state.drawn || state.peer) return [];
      const row = reactionRules.readFirst(state.drawn.messages, id);
      return [...liveRules.displaced(state.drawn, id), ...row, ...row.flatMap((r) => liveRules.displaced(state.drawn, r))];
    },
    // 去确认 finds the request's card in the history (chat-cards.js), or on an
    // earlier page when it is not drawn (a promise; chat-locate.js reads back).
    confirm: (item) => cards.find(item) || (item && item.messageId ? cards.locate(item) : false),
    // A confirmed read clears that conversation's dot at once; the next status poll agrees.
    onRead: (sel, threadId) => {
      const st = sel.type === "group" ? stStatus.groups[sel.id] : stStatus.map[sel.id];
      if (st && st.activity && (!st.thread_id || st.thread_id === threadId)) {
        st.activity = { ...st.activity, unread: 0, unreadHasMore: false };
        renderLists();
      }
    },
  });
  // Replies drawn while they are written, the history's keyed redraw, the
  // stop control's look and 回到最新 (chat-live.js).
  let gapRead = 0;
  // A cat's name by its native ID ("" when it is not in the list).
  const catNameOf = (catId) => ((state.bots || []).find((b) => b.native_id === catId || b.id === catId) || {}).name || "";
  live.init({
    // A reply that opens with its own cat's signature never shows it while written.
    catName: catNameOf,
    thread,
    // The same Markdown path as a finished reply (botBubble).
    render: (parent, text) => appendMarkdown(parent, stripBotImages(displayText(text))),
    row: liveRow,
    queued: sendQueued,
    busy: statusBusy,
    // The server's own count of replies not yet seen in this conversation.
    unread: () => {
      const a = experience.activity();
      return a && nativeThreadId && a.threadId === nativeThreadId ? experienceRules.unreadText(a) : "";
    },
    // A reply started or ended: the stop control, and the status lines that
    // leave out a cat already drawn writing (paintWorkStatus, chat-experience.js).
    changed: () => { syncComposer(); paintWorkStatus(); experience.rendered(); },
    // Words of a reply were missed (a reload or reconnect mid-reply): read the
    // draft a little sooner than the next poll, at most every 1.5 s.
    gap: () => {
      if (gapRead) return;
      gapRead = setTimeout(() => { gapRead = 0; loadThread().catch(() => {}); }, 1500);
    },
    focusComposer: () => { if (window.innerWidth >= 768) input.focus({ preventScroll: true }); },
  });
  // 确认与提醒 (chat-cards.js): request cards, a cat's blocks and how an
  // unfinished reply ended, in the history; picks and 再发一次 go out through
  // the normal send path.
  cards.init({
    api, apiFetch, icon, thread,
    render: (parent, text) => appendMarkdown(parent, displayText(text)),
    // A card's own words: the composer's draft and quote are left alone.
    send: (text, sent) => sendText(text, null, null, null, { sent }),
    reload: () => { state.sig = ""; return loadThread().catch(() => {}); },
    openImages: (urls, index, trigger) => openShots(urls, index, trigger),
    // 改回默认设置 under a reply that failed on the cat's own model setting (the server offers it as
    // ended.resetAgent): the server puts its settings back to the defaults, history kept. Only that can
    // fail the action; then the lists, its open panel and the conversation that shows it (the one it was
    // asked from, still open, or the cat's own or a group's with it) are read again (the reply no longer
    // offers it), and a read that fails is left to the next poll.
    resetAgent: async (name) => {
      const from = state.sel;
      await api("/xbot-api/bots/" + encodeURIComponent(name) + "/agent", { method: "PUT", body: { resetDefaults: true } });
      forgetBotProfile(name);
      try { await refreshLists(); } catch (e) { /* the next poll reads them */ }
      if (panelTarget()?.type === "bot" && panelTarget().id === name && panel.classList.contains("open")) await loadPanel().catch(() => {});
      const sel = state.sel;
      const group = sel && sel.type === "group" ? (state.groups || []).find((g) => g.id === sel.id) : null;
      if (sel && (sel === from || (sel.type === "bot" ? sel.id === name : !!group && (group.members || []).map(String).includes(name)))) {
        state.sig = "";
        await loadThread().catch(() => {});
      }
    },
    // A request's card further back than the history drawn (去确认): its message on earlier pages (chat-locate.js);
    // onCancel: that search ended quietly (a search, a quote's jump or another chat took over).
    locate: (item, onCancel) => locate.find({ sel: state.sel, messageId: item.messageId, onCancel }),
    // A card found where it is drawn ends a lookup still reading back (a search, an earlier 去确认).
    cancelLocate: () => locate.cancel(),
    // Which messages are the newest page's: a card on an earlier one is asked about by ID (chat-history.js).
    latest: () => chatHistory.latest(),
  });
  // 头像 in 设置 → 通用 (owner-avatar.js, item 70): the owner's photo, kept by
  // the server; what it answers is drawn here (renderMe) and there at once.
  // 猫怎么称呼你 under it (item 77): what the cats call the owner, the
  // engine's own setting; the name it answers is the sidebar's and the
  // greeting's at once. Its requests are the session's (sessionFetch:
  // apiFetch's rules, but one sent before the session ended answers to no
  // one, so a 401 from the old session never signs the next sign-in out, and
  // nothing is said; owner-avatar.js drops the answer too); a save keeps the
  // server's own words for a 5xx, which say whether the name was saved.
  ownerAvatar.init({
    url: () => state.ownerAvatarUrl,
    changed: (url) => { state.ownerAvatarUrl = url; renderMe(); },
    nickname: () => state.ownerNickname,
    nicknameChanged: (nickname, ownerName) => {
      state.ownerNickname = nickname;
      state.ownerName = ownerName || nickname || "你";
      renderMe();
      paintGreeting();
    },
    fetch: sessionFetch,
    explain: (e) => visibleError(e),
  });
  // 已删除的群聊 in 设置 → 通用 (group-restore.js, item 72): read when 通用 is
  // shown (openSettings), each with its face as the sidebar draws it and 找回.
  // Its requests are the session's as 头像's are (sessionFetch); a group the
  // server has back sends the sidebar to read its lists again, with the
  // session's requests too (refreshRestored).
  groupRestore.init({
    groupFace: (g) => avatar("", groupFace(g)),
    fetch: sessionFetch,
    explain: (e) => visibleError(e),
    restored: () => refreshRestored().catch(() => {}),
  });
  // Desktop notifications (chat-notify.js), from the status polled above: a
  // click focuses the tab and opens that chat (and finds a request's card).
  notify.init({
    // A cat is told apart by its native ID too: its name can change.
    selection: () => (state.peer || !state.sel ? null : { ...state.sel, nativeId: state.sel.type === "bot" ? botCatId(state.sel.id) : "" }),
    signedIn: () => authenticated,
    chatName: (note) => (note.type === "group" ? niceName(((state.groups || []).find((g) => g.id === note.id) || {}).name || "") : ""),
    open: async (note) => {
      if (!$("setpage").hidden) closeSettings(false);
      // The chat as it is now: a cat by its native ID (renamed since, it is still the same cat).
      const bot = note.type === "bot" ? (state.bots || []).find((b) => note.nativeId ? String(b.native_id || b.id || "") === note.nativeId : b.name === note.id) : null;
      const group = note.type === "group" ? (state.groups || []).find((g) => g.id === note.id) : null;
      if (!bot && !group) { showToast(note.type === "group" ? "这个群聊已经不在了" : "这只猫猫已经不在了", "info"); return; }
      if (group) await pickGroup(group.id); else await pickBot(bot.name);
      if (note.kind === "approval") cards.locateSoon(state.sel, { proposalId: note.proposalId, messageId: note.messageId });
    },
  });
  // 活起来 (chat-presence.js): what the cats are doing in the header and on
  // their sidebar rows (chat-live.js's replies, the status poll), their own
  // colours, the seen paw (after each redraw) and the panels' exits.
  presence.init({
    thread, live, chip: $("head-chip"), catName: catNameOf,
    bots: () => state.bots || [],
    selected: () => (state.peer ? null : state.sel),
    status: () => ({ bots: stStatus.map, groups: stStatus.groups }),
    // A failed status read: its typing dots go (refreshStatus repaints them through presence.rows()).
    stale: () => chatList.isStale(),
    // The calendar day changed: the open history is drawn again, so 今天 / 昨天 follow.
    redraw: () => { state.sig = ""; loadThread().catch(() => {}); },
  });
  // 回复与表情回应 (chat-reactions.js): the hover buttons, the chips and the
  // picker; a reaction is sent with the existing message route, not the composer.
  reactions.init({
    thread,
    selected: () => (state.peer ? null : state.sel),
    peer: () => !!state.peer,
    threadId: () => workspace.threadId(),
    messageOf: (row) => messageContents.get(row) || null,
    reply: (m) => armQuote(m.seq, previewText(m), quoteCat(m)),
    catName: catNameOf,
    chatName: (sel) => niceName(sel.type === "group" ? ((state.groups.find((g) => g.id === sel.id) || {}).name || sel.id) : sel.id),
    // The newest page's rows: a reaction drawn on an older page's row would come back as a line of its own.
    latest: () => chatHistory.latest(),
    fetch: apiFetch, receipt: liveRules.receipt, requestKey,
    // The cat's typing bubble at once, as for a send, only for an owner at the latest:
    // a reaction to an older message never pulls the view away from it.
    expect: (catId) => (live.following() ? live.expect(catId) : null),
    reload: () => { state.sig = ""; loadThread().catch(() => {}); },
    note: (text) => showToast(text, "info"),
    setTip,
  });
  // 应用 (apps-dialog.js) sends its own requests and draws with these.
  apps.init({ api, icon });
  // 开箱即用 (quick-create.js) draws with these and opens what it made.
  quick.init({
    api, icon,
    face: (name) => avatar(name, paintOf(name)),
    cats: () => (state.bots || []).map((b) => b.name),
    copy: (text) => copyText(text),
    refresh: () => refreshLists(),
    openCat: async (name) => { await refreshLists(); await selectBot(name); },
    // A created cat's notice: held by its identity, said once its chat is open.
    notice: (held) => holdNotice(held),
    openGroup: async (id) => { await refreshLists(); await selectGroup(id); },
    // Where the chat shows the new cat's face: its portrait glides there.
    landing: (name) => [...document.querySelectorAll("#title .avatar[data-avatar-bot]")].find((a) => a.dataset.avatarBot === name) || null,
    more: (opener) => openTemplateCreate(opener),
    showList: () => $("menu").click(),
    error: (e) => setStatus(visibleError(e), true),
    // The 新建 button on screen now (the top one, or the rail's): focus returns there after a dialog.
    opener: () => shownNew(),
  });
  // 找得到 (chat-list.js): rows read the status poll's latest lines; drafts
  // move between the composer and the chat they were written in.
  chatList.init({
    entries: () => ({ bots: stStatus.map, groups: stStatus.groups }),
    selected: () => state.sel,
    catId: (name) => botCatId(name),
    composer: {
      text: () => composerText(input),
      set: (text) => { composerSet(text); composerRefreshHeight(); syncComposer(); },
      quote: () => state.replyTo,
      setQuote: (q) => { state.replyTo = q; paintQuoteBar(); },
    },
  });
  // 找得到 (chat-history.js): earlier messages, the header's ⋯ menu, suggestions.
  chatHistory.init({
    api, visibleError, thread,
    selected: () => state.sel,
    name: (sel) => niceName(sel.type === "group" ? ((state.groups.find((g) => g.id === sel.id) || {}).name || sel.id) : sel.id),
    reload: () => { state.sig = ""; return loadThread().catch(() => {}); },
    reopen: (sel) => (sel.type === "group" ? selectGroup(sel.id) : selectBot(sel.id)),
    send: (text) => sendText(text, null, [], null),
    sendBusy: () => state.pendingSends.length > 0 || state.replyErrors.length > 0,
    working: () => !!state.streaming || chatWorking(),
    pendingFiles: () => workspace.pendingCount(),
    // The conversation on screen, so a stale view cannot start a new one.
    threadId: () => workspace.threadId(),
    conversations: () => workspace.openConversations(),
    openDetails: async () => {
      closePops();
      state.tab = "profile";
      rememberPanel(true);
      panelOpen(true);
      if (window.innerWidth < 768) { sidebar.classList.remove("open"); syncBackdrop(); }
      await loadPanel();
    },
    place: (anchor, menu) => placeMenu(anchor, menu, "below"),
    toast: showToast,
    status: setStatus,
  });
  // Finding a message further back than the loaded history (chat-locate.js):
  // earlier pages through chat-history.js's loader, a bounded number, with one
  // quiet note. The search palette's locate and a quote's jump go through it.
  locate.init({
    thread,
    selected: () => (state.peer ? null : state.sel),
    history: chatHistory,
    note: (text, busy, owner) => quietNote(text, busy, owner),
    rest: () => { if (window.innerWidth >= 768) input.focus({ preventScroll: true }); },
  });
  if (window.ClowderPalette) {
    // Called once the palette opened the chat: type/id name it as the app does, nativeId is a cat's native ID.
    // `still`: the palette's own operation (a reopened palette or another choice ends this lookup).
    window.ClowderPalette.locate = async ({ type, id, nativeId, messageId, still }) => {
      const sel = state.peer ? null : state.sel;
      if (!sel || sel.type !== type || !(sel.id === id || (type === "bot" && nativeId && botCatId(sel.id) === nativeId))) return false;
      return locate.find({ sel, messageId, still });
    };
  }
  // 资料页与群 (profile.js) draws with these. The technical parts of 资料 ›
  // 高级 stay the shell's own: the Agent row, the configuration, task and run cards.
  profile.init({
    api, icon, visibleError, toast: showToast,
    cats: () => state.bots || [],
    catFace: (name, size) => untipped(avatar(name, paintOf(name), size)),
    catFaceSig: (name) => avatarSignature(paintOf(name) || {}),
    groupFace: (g, size) => avatar(niceName(g.name || g.id), groupFace(g), size),
    groupFaceSig: (g) => groupFace(g).sig,
    unknownFace: () => speakerFace({ name: "?", paint: null }, ""),
    agent: agentPart,
    config: configPart,
    tasks: (sel) => workspace.tasksView(sel),
    exec: (data) => computerView(data),
    syncExec: (root, data) => syncTaskView(root, data),
    conversations: (sel) => workspace.conversationsView(sel),
    runtimeHref: (data) => "/runtime.html" + (data.thread_id ? "?thread=" + encodeURIComponent(data.thread_id) : ""),
    // 新对话 is the header ⋯ menu's own dialog (chat-history.js), opened from 资料.
    newConversation: (sel, opener) => chatHistory.newConversation(sel, opener),
    // The head's portrait passes no data: the chat's loaded 资料 (none yet: nothing opens).
    editProfile: (data, opener) => openProfile(data && data.name ? data : state.panelData || {}, opener),
    pin: async (name, on) => {
      await api("/xbot-api/bots/" + encodeURIComponent(name) + "/pin", { method: "POST", body: { pinned: on } });
      forgetBotProfile(name);
      await refreshLists();
    },
    exportChat: (name) => openExport(name),
    copyId: (name) => copyBotID(name),
    deleteCat: (name) => confirmDelete(name),
    // A cat of the group, from its row in 成员, and the way back (item 78).
    inspectCat: (name) => inspectGroupCat(name, { focusBack: true }),
    backToGroup: () => backToGroupPanel({ memberFocus: true }),
    // 发消息 on its 资料 there: its own chat, as a link to it opens one (the
    // drawer over the chat goes, the panel beside it stays and follows, on
    // the cat's 资料), the composer ready on a desktop (the page it was
    // pressed on is drawn anew).
    openChat: (name) => {
      uncover();
      state.tab = "profile";
      const going = pickBot(name);
      if (window.innerWidth >= 768) input.focus({ preventScroll: true });
      return going;
    },
    // A group's name or members changed: the list, the header and the drawer follow.
    // record: the group as the server answered the edit, shown at once.
    groupChanged: async (id, record) => {
      if (record) state.groups = state.groups.map((g) => (g.id === id ? Object.assign({}, g, record) : g));
      await refreshLists().catch(() => {});
      if (!state.sel || state.sel.type !== "group" || state.sel.id !== id) return;
      const g = state.groups.find((x) => x.id === id);
      if (g) setHeader(id, niceName(g.name || id));
      if (panel.classList.contains("open")) paintPanel();
      // An empty group's face and name come from its own read: read it again.
      state.sig = "";
      loadThread().catch(() => {});
    },
    // Gone from the list: an open group gives way to the home cat, as a deleted cat does.
    groupDeleted: async (id) => {
      const open = !!state.sel && state.sel.type === "group" && state.sel.id === id;
      if (open) state.sel = null;
      await refreshLists().catch(() => {});
      if (!open) return;
      const home = state.bots.find((b) => b.primary) || state.bots[0];
      if (home) await selectBot(home.name);
      else { paintPanel(); showNoChat(); }
    },
    closePops,
    selected: () => state.sel,
    groups: () => state.groups,
    // A group's sidebar row now (polling may have drawn it anew), for focus to return to.
    groupRow: (id) => [...document.querySelectorAll("#roster .item[data-group]")].find((n) => n.dataset.group === id) || null,
    fallbackFocus: () => input,
    // 这台电脑 (item 52): the install command's 复制, and whether 资料 is on
    // screen (the wait for a macOS grant reads again only while it is).
    copy: (text) => copyText(text),
    open: () => panel.classList.contains("open"),
    // The busy line's spinner (the sidebar's own), and whether this cat is in
    // the middle of a reply anywhere: the status poll's running turns (its own
    // chat and every group, the turns switching it off ends) or the reply the
    // open chat is drawing now, which the poll may not have seen yet.
    spin: () => spinIcon(11),
    replying: (name) => {
      const st = stStatus.map[name];
      if (st && Array.isArray(st.active) && st.active.length > 0) return true;
      const id = botCatId(name), now = live.presence();
      return !!id && !!now && Array.isArray(now.replies) && now.replies.some((r) => r.catId === id);
    },
  });
  // One programmatic edit of the draft (an @ suggestion): rendered like
  // typing, one undo step, the caret after it.
  function composerEdit(text, caret) {
    if (text.length > COMPOSER_MAX) return;
    const before = composerTextCache;
    renderComposer(text);
    composerRefreshHeight();
    composerCaretTo(caret);
    composerRecord(before, text, caret);
    syncComposer();
  }
  // A group's composer offers its members on @ (mention.js); the text is sent as typed.
  mention.init({
    input, composer, icon,
    face: (name) => untipped(avatar(name, paintOf(name), "xs")),
    members: () => {
      if (!state.sel || state.sel.type !== "group" || state.peer) return null;
      const g = state.groups.find((x) => x.id === state.sel.id);
      return g ? profileRules.known(g, state.bots) : [];
    },
    text: () => composerText(input),
    caret: () => composerCaret(),
    apply: composerEdit,
  });
  syncSidebar();
  initTheme(); // in the app this also tells the window which theme to use
  syncComposer();
  const hold = el("div", "thread-inner no-chat");
  hold.append(emptyState("clowder-bot", "登录之后，对话在这里继续。"));
  thread.replaceChildren(hold);

  // Clowder Bot: service worker registration disabled to avoid stale local assets.

  function startPoll() {
    if (startPoll.started) return;
    startPoll.started = true;
    let hiddenTicks = 0;
    setInterval(() => {
      if (shell.hidden) return;
      // In a background tab the status is read every 30 s instead of 3 s, so
      // the page title's unread count (chat-list.js) still says when a reply lands;
      // every 6 s while the owner has desktop notifications on (chat-notify.js
      // reads the same answer).
      hiddenTicks = document.hidden ? hiddenTicks + 1 : 0;
      if (!document.hidden || hiddenTicks % (notify.wanted() ? 2 : 10) === 0) refreshStatus().catch(() => {});
      if (state.streaming) return;
      if (!document.hidden) refreshUpdate().catch(() => {});
      refreshNotes().catch(() => {});
      refreshLists(true).catch(() => {});
      loadThread().catch(() => {});
    }, 3000);
  }

  // enterOwner opens the main interface for the owner: after an account sign-in,
  // a tap on a Bot in 我的设备 (name), or coming back from an account screen (null).
  let booted = false;
  async function enterOwner(name) {
    if (booted && authenticated) {
      login.hidden = true;
      shell.hidden = false;
      if (name) await selectBot(name);
      return;
    }
    if (name) { try { sessionStorage.setItem("xbot-selected-bot", name); } catch (e) {} }
    await ownerSession(await api("/xbot-api/session"));
  }
  api("/xbot-api/session").then(async data => {
    if (data.authed) await ownerSession(data);
    else if (legacyLogin) showLogin();
    else await window.XBotAccount.boot({owner: name => enterOwner(name).catch(() => showLogin()), signedOut: () => { forgetOwner(); authenticated = false; notify.reset(); booted = false; shell.hidden = true; }});
  }).catch(() => showLogin());
  // 把 session 里的入口语境交给设备模块：官网入口（隧道/代理）底栏写账号设备数。
  function syncDevicesSession(data) { if (window.xbotDevices) window.xbotDevices.setSession({ remote: !!data.remote }); }
  // 本机还没绑到登录着的账号：开机后给一次「把这台电脑绑到账号」确认（shot 04b）。
  function offerClaimOnce() {
    if (legacyLogin) return;
    const acct = window.XBotAccount && window.XBotAccount.state ? window.XBotAccount.state() : null;
    if (!acct || !acct.unbound || !window.xbotDevices) return;
    let said = false;
    try { said = sessionStorage.getItem("xbot-claim-dismissed") === "1"; } catch (e) {}
    if (!said) window.xbotDevices.offerClaim();
  }
  async function ownerSession(data) {
    if (!data || !data.authed) { showLogin(); return; }
    booted = true;
    state.owner = (data && data.owner) || "";
    state.ownerName = (data && data.owner_name) || "";
    state.ownerNickname = (data && data.owner_nickname) || "";
    state.ownerAvatarUrl = ownerAvatar.urlOf(data && data.owner_avatar_url);
    state.version = (data && data.version) || "";
    state.tip = (data && data.tip) || "";
    state.app = !!data.app;
    noteBuild(data.build_id);
    syncDevicesSession(data);
    // No model key gate: Bots run on local Agents with their own login.
    renderMe();
    showApp();
    await boot();
    startPoll();
    // The 账号 pane is retired: its old link (?s=account) opens 通用.
    if (new URLSearchParams(location.search).get("s") === "account") openSettings("general");
  }
})();
