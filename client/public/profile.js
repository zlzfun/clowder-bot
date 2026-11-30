// 资料页与群 (classic script, window.ClowderProfile). The rules live in
// profile-rules.js; app.js passes its own helpers and the technical parts it
// already draws through init(). What it draws:
//
//   catHead() / groupHead()  the drawer's identity: the portrait (a cat's own
//                            colour as a quiet wash behind it; a cat's is
//                            the button to 编辑资料), the name; a group's
//                            name is edited in place, with 「N 只猫猫」. A cat
//                            shown from inside a group (item 78) has the way
//                            back above: 「‹ 群名」.
//   catPage()                资料: 职责, 置顶, 可以用这台电脑 (item 52), 新对话
//                            and 历史对话 (inside a group: 发消息, item 78),
//                            then one folded 高级 (它用什么思考, 模型与画像,
//                            任务与执行, 导出对话 / 复制名字 / 运行面板),
//                            删除猫猫 last.
//   groupPage()              成员: faces and names (a cat's row opens its own
//                            资料, item 78), 添加猫猫, 移出, how to talk in a
//                            group, a folded 高级 with 任务, 删除群聊.
//   groupMenu()              a sidebar group row's menu: 改名, 删除群聊.
//
// Each page is the same element for the same chat across the drawer's
// frequent repaints (an open fold, a confirm in progress and focus survive);
// another chat builds its own. Requests: PATCH /xbot-api/groups/:id
// {name} or {add} / {remove} (what the owner means, applied by the server to
// the roster as it is now) and DELETE /xbot-api/groups/:id (docs/xbot-api.md),
// GET and PUT /xbot-api/bots/:name/computer {enabled, confirmOff?} for 这台电脑; 新对话
// opens chat-history.js's own dialog, the same one as the header's ⋯ menu. A
// change is shown only once the server has answered; nothing here stops work,
// routes messages or keeps a copy of the groups or of who may use the computer.
(() => {
  "use strict";
  const R = window.ClowderProfileRules;
  if (!R) throw new Error("profile-rules.js must load before profile.js");
  const enc = encodeURIComponent;

  let H = null;
  const node = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const button = (cls, text, click) => { const b = node("button", cls, text); b.type = "button"; if (click) b.addEventListener("click", click); return b; };
  const labelled = (cls, iconName, text, click) => { const b = button(cls, null, click); b.label = node("span", "", text); b.append(H.icon(iconName), b.label); return b; };
  let seq = 0;
  const uid = (prefix) => "pf-" + prefix + "-" + ++seq;
  const setText = (n, text) => { if (n.textContent !== text) n.textContent = text; };
  // A cat's name in 「」 keeps to one line (.pf-who, profile.css): at 390px
  // wide a short name could break after its opening bracket and leave the
  // rest on the next line. The punctuation right after it (」？ 」。 」，)
  // goes in the same span, so it never starts a line alone. A name wider
  // than the line breaks where it must, so it never runs out of the dialog
  // or the panel. The element's text is the sentence itself, character for
  // character.
  const QUOTED = /「[^「」\n]+」[。？！，、]?/gu;
  function setQuotedText(el, text) {
    const s = String(text == null ? "" : text), parts = [];
    let at = 0;
    for (const m of s.matchAll(QUOTED)) {
      if (m.index > at) parts.push(s.slice(at, m.index));
      parts.push(node("span", "pf-who", m[0]));
      at = m.index + m[0].length;
    }
    if (at < s.length) parts.push(s.slice(at));
    el.replaceChildren(...parts);
  }
  // Why a change did not stick, after a line that already says what did not happen (no second 没能完成：).
  const reason = (err) => H.visibleError(err).replace(/^没能完成：/, "");

  // cat/group: the page drawn for one chat; head: the drawer's identity;
  // advanced: which chats left 高级 open (by key, for this page's life).
  const S = { cat: null, group: null, head: null, advanced: new Set(), layer: null };

  // ------------------------------------------------------------ small parts
  // A status line under a section: what a request came to, in place.
  // quoted: a cat's name in 「」 kept to one line (setQuotedText).
  function say(line, text, bad, quoted) {
    if (quoted) setQuotedText(line, text || ""); else line.textContent = text || "";
    line.hidden = !text;
    line.classList.toggle("bad", !!bad);
    line.setAttribute("role", bad ? "alert" : "status");
  }

  // The one folded 高级: a fold of the original task-details kind. Its body
  // is drawn the first time it opens and kept; open or closed is per chat.
  function advanced(key, build) {
    const box = node("details", "task-details pf-adv");
    const sum = node("summary");
    sum.append(node("span", "", "高级"), H.icon("chevron"));
    const body = node("div", "pf-adv-body");
    box.append(sum, body);
    const fold = { box, body, built: false, open: () => { if (!fold.built) { fold.built = true; build(body); } } };
    box.open = S.advanced.has(key);
    if (box.open) fold.open();
    box.addEventListener("toggle", () => {
      if (box.open) { S.advanced.add(key); fold.open(); } else S.advanced.delete(key);
    });
    return fold;
  }
  const subhead = (text, cls) => node("h4", "pf-sub" + (cls ? " " + cls : ""), text);

  // ------------------------------------------------------------ dialogs
  // One at a time, on the original .modal / .modal-card. Escape and Tab stay
  // inside (while a request is on its way and every button waits, Tab stays
  // on the card); the page behind is inert until it closes; closing returns
  // focus to whatever opened it — `opener` may be a function that finds it
  // again, for a sidebar row the list has drawn anew meanwhile.
  function trapTab(ev, card) {
    const live = [...card.querySelectorAll("button, input, select, textarea, a[href]")]
      .filter((n) => !n.disabled && !n.hidden && n.tabIndex >= 0 && (!n.getClientRects || n.getClientRects().length));
    if (!live.length) { ev.preventDefault(); card.focus(); return; }
    const first = live[0], last = live[live.length - 1], here = document.activeElement;
    if (ev.shiftKey ? here === first || !live.includes(here) : here === last || !live.includes(here)) {
      ev.preventDefault();
      (ev.shiftKey ? last : first).focus();
    }
  }
  function dialog(title, opener) {
    if (S.layer) S.layer.close(true);
    const root = node("div", "modal pf-modal"), card = node("form", "modal-card pf-card");
    card.setAttribute("novalidate", "");
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    card.tabIndex = -1;
    const head = node("h2", "", title);
    head.id = uid("title");
    card.setAttribute("aria-labelledby", head.id);
    const body = node("div", "pf-dialog-body"), error = node("p", "error"), actions = node("div", "modal-actions");
    error.setAttribute("role", "alert");
    error.hidden = true;
    card.append(head, body, error, actions);
    root.append(card);
    document.body.append(root);
    // Nothing behind the dialog can be reached while it is open.
    const quiet = [...document.body.children].filter((n) => n !== root && !n.inert);
    for (const n of quiet) n.inert = true;
    let downOnRoot = false;
    const L = {
      card, head, body, actions, alive: true, busy: false,
      error(text) { error.textContent = text || ""; error.hidden = !text; },
      close(force) {
        if (!L.alive || (L.busy && !force)) return;
        L.alive = false;
        root.remove();
        for (const n of quiet) n.inert = false;
        if (S.layer === L) S.layer = null;
        const found = typeof opener === "function" ? opener() : opener;
        const back = found && found.isConnected ? found : H.fallbackFocus && H.fallbackFocus();
        if (back && back.focus) back.focus({ preventScroll: true });
      },
    };
    root.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") { ev.preventDefault(); if (!L.busy) L.close(); }
      else if (ev.key === "Tab") trapTab(ev, card);
      ev.stopPropagation();
    });
    root.addEventListener("mousedown", (ev) => { downOnRoot = ev.target === root; });
    root.addEventListener("click", (ev) => { if (ev.target === root && downOnRoot && !L.busy) L.close(); downOnRoot = false; });
    S.layer = L;
    card.focus();
    return L;
  }
  // Busy: the buttons wait, focus holds on the card instead of dropping to the page.
  function busy(L, on, buttons) {
    L.busy = on;
    if (on && L.card.contains(document.activeElement) && document.activeElement.tagName === "BUTTON") L.card.focus();
    for (const b of buttons) b.disabled = on;
  }
  // ------------------------------------------------------------ the drawer head
  // A cat: its portrait on a soft wash of its own colour (bots[].accent), its
  // name. Drawn again only when the face or the name changes. The portrait is
  // the head's way to 编辑资料 (item 51): a button, one node for the chat's
  // life (a new face is drawn inside it, so focus and the cue survive), with
  // a pencil that comes up at its corner under the pointer or keyboard focus
  // and stands there quietly where there is no hover (profile.css). It opens
  // the chat's loaded 资料, as the corner's pencil did (editProfile(null, …)).
  // group: the cat is shown from inside that group (item 78). Its first line
  // is then the way back to the group's details, a quiet 「‹ 群名」 (the
  // group's name as its head says it, else the name it would take), first in
  // the panel's Tab order; elsewhere it is not there. The same head for the
  // cat in both, so its own chat opened from here keeps it.
  function catHead(sel, data, group) {
    const key = R.key(sel), name = (data && data.name) || sel.id;
    let P = S.head;
    if (!P || P.key !== key) {
      const root = node("div", "pf-head");
      const backRow = node("div", "pf-back-row"), back = button("pf-back", null, () => { if (H.backToGroup) H.backToGroup(); });
      const backIcon = H.icon("chevronLeft"), backLabel = node("span", "pf-back-label");
      backIcon.setAttribute("aria-hidden", "true");
      back.append(backIcon, backLabel);
      backRow.append(back);
      backRow.hidden = true;
      const edit = button("pf-edit", null, (ev) => H.editProfile(null, ev.currentTarget));
      edit.setAttribute("aria-label", "编辑资料");
      const portrait = node("span", "pf-portrait"), mark = node("span", "pf-edit-mark"), tx = node("div", "tx"), title = node("b");
      mark.setAttribute("aria-hidden", "true");
      mark.append(H.icon("pencil"));
      edit.append(portrait, mark);
      tx.append(title);
      root.append(backRow, edit, tx);
      P = S.head = { key, root, edit, portrait, title, faceSig: null, backRow, back, backLabel };
    }
    P.root.classList.toggle("in-group", !!group);
    P.backRow.hidden = !group;
    if (group) {
      const label = R.trim(group.name) || R.defaultName(group, H.cats()) || "群聊";
      setText(P.backLabel, label);
      P.back.setAttribute("aria-label", "返回「" + label + "」");
    }
    const sig = H.catFaceSig(name);
    if (P.faceSig !== sig) { P.faceSig = sig; P.portrait.replaceChildren(H.catFace(name, "lg")); }
    setText(P.title, name);
    const bot = H.cats().find((b) => b && b.name === name);
    const tint = R.accent(bot);
    P.root.classList.toggle("tinted", !!tint);
    if (tint) { P.root.style.setProperty("--pf-accent", tint.primary); P.root.style.setProperty("--pf-accent-2", tint.secondary); }
    else { P.root.style.removeProperty("--pf-accent"); P.root.style.removeProperty("--pf-accent-2"); }
    return P.root;
  }

  // A group: its members' face (a picture, derived from them, not a control),
  // the name (a click edits it in place: Enter saves, Esc goes back, leaving
  // saves a change; since item 51 the head's only way to 改群名) and 「N 只猫猫」.
  function groupHead(sel, group) {
    const key = R.key(sel);
    let P = S.head;
    if (!P || P.key !== key) {
      const root = node("div", "pf-head group");
      const portrait = node("span", "pf-portrait"), tx = node("div", "tx"), title = node("b", "pf-title");
      const name = button("pf-name", null, () => editName(P));
      const label = node("span", "pf-name-text");
      name.append(label, H.icon("pencil"));
      const sub = node("div", "sub pf-head-sub");
      title.append(name);
      tx.append(title, sub);
      root.append(portrait, tx);
      P = S.head = { key, sel, root, portrait, title, name, label, sub, faceSig: null, edit: null, group };
    }
    P.sel = sel;
    P.group = group;
    const sig = H.groupFaceSig(group);
    if (P.faceSig !== sig) { P.faceSig = sig; P.portrait.replaceChildren(H.groupFace(group, "lg")); }
    const shown = R.trim(group.name) || group.id;
    setText(P.label, shown);
    P.name.setAttribute("aria-label", "改群名：" + shown);
    P.name.dataset.tip = "改群名";
    if (!P.edit) paintGroupSub(P);
    return P.root;
  }
  function paintGroupSub(P) {
    P.sub.classList.remove("bad");
    P.sub.removeAttribute("role");
    setText(P.sub, R.countText(R.known(P.group, H.cats()).length));
  }
  function editName(P) {
    if (!P || P.edit || S.head !== P) return;
    const group = P.group, input = node("input", "pf-name-input");
    input.type = "text";
    input.maxLength = 64;
    input.autocomplete = "off";
    input.value = R.trim(group.name);
    input.placeholder = R.defaultName(group, H.cats());
    input.setAttribute("aria-label", "群名");
    input.setAttribute("aria-describedby", P.sub.id || (P.sub.id = uid("name-sub")));
    const E = P.edit = { input, busy: false, done: false };
    P.title.replaceChildren(input);
    editHint(P);
    const finish = (refocus) => {
      if (E.done) return;
      E.done = true;
      P.edit = null;
      P.title.replaceChildren(P.name);
      paintGroupSub(P);
      if (refocus) P.name.focus({ preventScroll: true });
    };
    // byKey: Enter (focus stays with the name); otherwise the field was left
    // (Tab, a click elsewhere) and focus goes where the owner sent it.
    const save = async (byKey) => {
      if (E.busy || E.done) return;
      const value = input.value;
      if (R.trim(value) === R.trim(group.name)) { finish(byKey); return; }
      const problem = R.nameProblem(value);
      if (problem) { sayHead(P, problem); if (byKey) input.focus(); return; }
      E.busy = true;
      input.readOnly = true;
      setText(P.sub, "正在保存…");
      let answer;
      try {
        answer = await H.api("/xbot-api/groups/" + enc(group.id), { method: "PATCH", body: R.renameBody(value, group, H.cats()) });
      } catch (err) {
        E.busy = false;
        input.readOnly = false;
        if (E.done) return;
        sayHead(P, R.groupError(err, "rename").text);
        if (byKey && document.activeElement !== input) input.focus();
        return;
      }
      E.busy = false;
      const back = document.activeElement === input;
      const record = R.groupFrom(answer, group.id);
      if (record && S.head === P) P.group = record;
      finish(back);
      if (record && S.head === P) groupHead(P.sel, record);
      await H.groupChanged(group.id, record);
    };
    input.addEventListener("keydown", (ev) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === "Enter") { ev.preventDefault(); save(true); }
      else if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); if (!E.busy) finish(true); }
    });
    input.addEventListener("input", () => {
      if (E.busy) return;
      editHint(P);
    });
    input.addEventListener("blur", () => { if (!E.busy && !E.done) save(false); });
    input.focus();
    if (input.select) input.select();
  }
  // Editing the name in place: Enter saves, Esc goes back. Said to a screen
  // reader as the field's description, not printed under the name (item 46);
  // 正在保存… and a refusal still show there.
  function editHint(P) {
    P.sub.replaceChildren(node("span", "visually-hidden", "回车保存，Esc 取消"));
    P.sub.classList.remove("bad");
    P.sub.removeAttribute("role");
  }
  function sayHead(P, text) {
    P.sub.textContent = text;
    P.sub.classList.add("bad");
    P.sub.setAttribute("role", "alert");
  }
  // The selection to act for: the shell's current one when it is this chat.
  function current(P) {
    const now = H.selected ? H.selected() : null;
    return now && R.key(now) === P.key ? now : P.sel;
  }
  // A cat's 资料 shown while a group's chat is open (item 78).
  function inGroup() {
    const now = H.selected ? H.selected() : null;
    return !!now && now.type === "group";
  }
  // A group's freshest record: the shell's list (replaced by every poll) or
  // what this page last drew.
  function latest(P) {
    const id = P.group && P.group.id;
    const found = id && H.groups ? (H.groups() || []).find((g) => g && g.id === id) : null;
    return found || P.group;
  }

  // ------------------------------------------------------------ 资料 (a cat)
  function catPage(sel, data) {
    const key = R.key(sel);
    let P = S.cat;
    if (!P || P.key !== key) P = S.cat = buildCat(sel, key);
    // The same chat may come back as a new selection (a 新对话, a history
    // switch reopen it): the page acts for the one the shell has now.
    P.sel = sel;
    paintCat(P, data || { name: sel.id });
    return P.root;
  }

  function buildCat(sel, key) {
    // What 置顶 is doing is the cat's (saving(key)), not this page's.
    const P = { sel, key, data: { name: sel.id }, agentSig: null, configSig: null, exec: null };
    const root = node("div", "pf-page pf-cat");
    root.dataset.key = key;

    // 职责: what the cat is for (edited in 编辑资料). It stands first under the
    // tabs, in the size of content; its heading is for a screen reader (item 46).
    const duty = node("section", "psec pf-duty");
    const dutyText = node("p", "pf-duty-text"), dutyNone = node("p", "pf-weak");
    dutyNone.append(node("span", "", "还没写它负责什么。"), button("text-btn pf-link", "编辑资料", (ev) => H.editProfile(P.data, ev.currentTarget)));
    duty.append(node("h4", "visually-hidden", "职责"), dutyText, dutyNone);

    // 置顶: a switch row; the whole row is its label. The line under it says
    // only what is being saved (no hint while idle: 置顶 and the switch say it).
    const pin = node("div", "pf-row pf-pin");
    const pinCopy = node("span", "pf-row-copy");
    const pinTitle = node("span", "pf-row-title", "置顶");
    pinTitle.id = uid("pin");
    const pinHint = node("span", "pf-row-hint");
    pinHint.hidden = true;
    pinCopy.append(pinTitle, pinHint);
    const pinSwitch = button("g7-switch pf-switch", null, () => togglePin(P));
    pinSwitch.setAttribute("role", "switch");
    pinSwitch.setAttribute("aria-labelledby", pinTitle.id);
    pin.append(pinCopy, pinSwitch);
    pin.addEventListener("click", (ev) => { if (!pinSwitch.contains(ev.target)) pinSwitch.click(); });
    const pinLine = node("p", "pf-line");
    pinLine.hidden = true;

    // 这台电脑 (item 52): 置顶's twin under it, absent until the server has
    // said what it is (and wherever there is no driver for this system). The
    // lines under it are there only when something needs the owner: the
    // driver to install, the macOS grants turning it on waits for, a grant or
    // the driver gone while it is on, a change that failed.
    const comp = node("div", "pf-row pf-computer");
    comp.hidden = true;
    const compCopy = node("span", "pf-row-copy");
    const compTitle = node("span", "pf-row-title", R.COMPUTER.TITLE);
    compTitle.id = uid("computer");
    // Its busy line carries the app's spinner (the sidebar's, from the shell) while a request is on its way: it can take seconds.
    const compHint = node("span", "pf-row-hint"), compSpin = node("span", "pf-spin"), compHintText = node("span");
    compHint.hidden = true;
    compHint.id = uid("computer-hint");
    compSpin.hidden = true;
    compSpin.setAttribute("aria-hidden", "true");
    if (H.spin) compSpin.append(H.spin());
    compHint.append(compSpin, compHintText);
    compCopy.append(compTitle, compHint);
    const compSwitch = button("g7-switch pf-switch", null, () => toggleComputer(P));
    compSwitch.setAttribute("role", "switch");
    compSwitch.setAttribute("aria-labelledby", compTitle.id);
    compSwitch.setAttribute("aria-checked", "false");
    comp.append(compCopy, compSwitch);
    comp.addEventListener("click", (ev) => { if (!compSwitch.contains(ev.target)) compSwitch.click(); });
    const compNote = node("div", "pf-cnote");
    compNote.hidden = true;
    compNote.id = uid("computer-note");
    const compText = node("p", "pf-line pf-cnote-text"), compWords = node("span");
    const compStop = button("text-btn pf-link pf-cstop", R.COMPUTER.STOP, () => stopWaiting(P));
    compText.append(compWords, compStop);
    const compCmd = commandChip(R.COMPUTER.INSTALL);
    compNote.append(compText, compCmd);
    const compError = node("p", "pf-line");
    compError.hidden = true;
    compError.id = uid("computer-error");
    // A new page for the cat asks again; only a change or a wait in progress keeps what it was last told.
    // Nothing of it was on screen, so its row is not there until the read answers.
    const cs = computerOf(key);
    if (!cs.busy && !cs.wait) { cs.view = null; cs.revalidating = false; }

    // 对话: start a new one (chat-history.js's 新对话 dialog, which asks the
    // server and says why it cannot while the cat is busy), or open a saved
    // one (workspace.js's 历史对话).
    const convs = node("section", "psec pf-convs");
    // 新对话 and the 历史对话 fold name themselves; what 新对话 does to the
    // conversation is said in its dialog, where the owner decides (item 46).
    const fresh = labelled("secondary pf-new", "plus", "新对话", (ev) => H.newConversation(current(P), ev.currentTarget));
    fresh.setAttribute("aria-haspopup", "dialog");
    // Shown from inside a group (item 78): the cat's own chat, one click away.
    // 新对话 and 历史对话 are that chat's, so they wait there (paintCat).
    const openChat = labelled("secondary pf-new pf-open-chat", "bubble", "发消息", () => { if (H.openChat) H.openChat(P.data.name || P.sel.id); });
    openChat.hidden = true;
    const slot = node("div", "pf-convs-slot");
    convs.append(node("h4", "visually-hidden", "对话"), fresh, openChat, slot);

    // 高级: what is technical, as it was in 详情 and 任务.
    const fold = advanced(key, (body) => buildCatAdvanced(P, body));
    const foot = node("div", "pf-foot");
    const remove = button("text-btn danger pf-remove", "删除猫猫", () => H.deleteCat(P.data.name || sel.id));
    foot.append(remove);

    root.append(duty, pin, pinLine, comp, compNote, compError, convs, node("div", "pf-rule"), fold.box, foot);
    Object.assign(P, { root, duty, dutyText, dutyNone, pinSwitch, pinHint, pinLine, fresh, openChat, slot, fold, remove,
      comp, compHint, compSpin, compHintText, compSwitch, compNote, compWords, compStop, compCmd, compError, profileSeen: null });
    return P;
  }

  function buildCatAdvanced(P, body) {
    const agent = node("section", "psec pf-agent"), agentSlot = node("div");
    agent.append(subhead("它用什么思考"), agentSlot);
    const config = node("section", "pf-config");
    const work = node("section", "psec pf-work"), tasksSlot = node("div"), execSlot = node("div");
    work.append(tasksSlot, node("h4", "ws-exec-head", "执行"), execSlot);
    const acts = node("div", "pf-actions");
    const exp = labelled("secondary pf-act", "download", "导出对话", () => H.exportChat(P.data.name || P.sel.id));
    const copy = labelled("secondary pf-act", "clipboard", "复制名字", () => H.copyId(P.data.name || P.sel.id));
    const runtime = node("a", "secondary pf-act");
    runtime.target = "_blank";
    runtime.rel = "noopener";
    runtime.append(H.icon("link"), node("span", "", "在运行面板查看"));
    acts.append(exp, copy, runtime);
    body.append(agent, config, work, acts);
    Object.assign(P, { agentSlot, config, tasksSlot, execSlot, runtime });
    paintCatAdvanced(P);
  }

  function paintCat(P, data) {
    P.data = data;
    const name = data.name || P.sel.id;
    // 职责 once the profile has been read; until then the section waits.
    const read = Object.prototype.hasOwnProperty.call(data, "persona");
    const persona = R.trim(data.persona);
    P.duty.hidden = !read;
    P.dutyText.hidden = !persona;
    P.dutyNone.hidden = !!persona;
    setText(P.dutyText, persona);
    paintPin(P);
    // 这台电脑 is asked again each time the profile itself has been read (the
    // drawer opened, a save, the cat chosen again), never on the drawer's
    // routine repaints; until it answers the row is not there.
    if (read && data !== P.profileSeen) { P.profileSeen = data; readComputer(P.key, name); }
    paintComputer(P);
    // Inside a group (item 78) 发消息 stands for its own chat; the same page,
    // opened in that chat, has 新对话 and 历史对话 again.
    const group = inGroup();
    P.openChat.hidden = !group;
    P.fresh.hidden = group;
    P.slot.hidden = group;
    // 历史对话 is workspace.js's node (the same one while the conversation is the same).
    const convs = group ? null : H.conversations(P.sel);
    if (convs ? P.slot.firstChild !== convs || P.slot.childNodes.length !== 1 : P.slot.firstChild) P.slot.replaceChildren(...(convs ? [convs] : []));
    if (P.fold.built) paintCatAdvanced(P);
    P.remove.setAttribute("aria-label", "删除猫猫「" + name + "」");
  }

  function paintCatAdvanced(P) {
    if (!P.agentSlot) return;
    const data = P.data;
    const agent = H.agent(data);
    if (agent.sig !== P.agentSig) { P.agentSig = agent.sig; P.agentSlot.replaceChildren(agent.node()); }
    const config = H.config(data);
    if (config.sig !== P.configSig) {
      P.configSig = config.sig;
      const made = config.node();
      P.config.replaceChildren(...(made ? [made] : []));
      P.config.hidden = !made;
    }
    // The task cards are the conversation on screen's (workspace.js): inside a
    // group (item 78) they are the group's, in its own 成员 › 高级; the cat's
    // own runs (执行) are its own wherever it is shown.
    const group = inGroup();
    P.tasksSlot.hidden = group;
    const tasks = group ? null : H.tasks(P.sel);
    if (!tasks) { if (P.tasksSlot.firstChild) P.tasksSlot.replaceChildren(); }
    else if (P.tasksSlot.firstChild !== tasks) P.tasksSlot.replaceChildren(tasks);
    const name = data.name || P.sel.id;
    if (!P.exec || P.exec.dataset.bot !== name) { P.exec = H.exec(data); P.execSlot.replaceChildren(P.exec); }
    else H.syncExec(P.exec, data);
    const href = H.runtimeHref(data);
    P.runtime.hidden = !href;
    if (href && P.runtime.getAttribute("href") !== href) P.runtime.setAttribute("href", href);
  }

  // What 置顶 is doing, by cat and apart from the drawer's page: another
  // cat's 资料 can be opened and this one's opened again (a new page) while a
  // change is on its way. The answer lands here, and whichever page shows
  // that cat then says it; a second request waits for the first.
  //   { busy, want, said: {text, bad} | null }
  const saves = new Map();
  function saving(key) {
    let st = saves.get(key);
    if (!st) saves.set(key, (st = { busy: false, want: false, said: null }));
    return st;
  }
  // The page shown for this cat now, if any (the one drawn last for it).
  const pageOf = (key) => (S.cat && S.cat.key === key ? S.cat : null);
  // A section's status line as its cat's state says (rewritten only when it changes).
  function sayAs(line, said, quoted) {
    const text = said ? said.text : "", bad = !!(said && said.bad);
    if (line.textContent !== text || line.classList.contains("bad") !== bad || line.hidden !== !text) say(line, text, bad, quoted);
  }

  // The switch says what the list says, and only that: while a change is on
  // its way it keeps the confirmed state, is busy and inert (not disabled, so
  // focus stays on it) and the line under 置顶 says what is being saved.
  function paintPin(P) {
    const st = saving(P.key), name = P.data.name || P.sel.id;
    const bot = H.cats().find((b) => b && b.name === name);
    const on = bot ? !!bot.pinned : !!P.data.pinned;
    P.pinSwitch.setAttribute("aria-checked", String(on));
    if (st.busy) { P.pinSwitch.setAttribute("aria-disabled", "true"); P.pinSwitch.setAttribute("aria-busy", "true"); }
    else { P.pinSwitch.removeAttribute("aria-disabled"); P.pinSwitch.removeAttribute("aria-busy"); }
    setText(P.pinHint, st.busy ? (st.want ? "正在置顶…" : "正在取消置顶…") : "");
    P.pinHint.hidden = !st.busy;
    sayAs(P.pinLine, st.said);
  }
  async function togglePin(P) {
    const key = P.key, st = saving(key);
    if (st.busy) return;
    const name = P.data.name || P.sel.id;
    const next = P.pinSwitch.getAttribute("aria-checked") !== "true";
    Object.assign(st, { busy: true, want: next, said: null });
    paintPin(P);
    try {
      await H.pin(name, next);
    } catch (err) {
      st.said = { text: (next ? "没能置顶：" : "没能取消置顶：") + reason(err), bad: true };
    }
    st.busy = false;
    const shown = pageOf(key);
    if (shown) paintPin(shown);
  }

  // ------------------------------------------------------------ 这台电脑
  // GET /xbot-api/bots/:name/computer and PUT {enabled, confirmOff?}
  // (docs/xbot-api.md「这台电脑」); the rules and the words are
  // profile-rules.js's. What it is doing, by cat and apart from the page, as
  // 置顶's saves:
  //   { view, reading, again, busy: "" | "on" | "off", stale, ending, wait: {missing, told} | null,
  //     said: {text, code} | null, n, applied, timer, revalidating }
  // ending: the cat was replying when off was asked (the shell's replying
  // hook: the status poll's running turns, or the open chat's live reply);
  // off ends that reply, and the busy line says so while it does.
  // told: the cats the dialog the owner confirmed named (its `others` and
  // `lingering`), sent as the request's `confirmOff`; the wait sends the
  // request again by itself only while it touches no one else.
  // view is the server's last answer, drawn while it is asked again, never
  // kept as the truth: a new page for the cat starts without it, and another
  // cat turned on, or a cat deleted, drops it (forget; again: read once
  // more; stale: the change on its way may answer what was before, so it is
  // read again first). Answers are
  // numbered: one asked for before a later answer arrived is not drawn, and
  // nothing is read while a change is on its way (its answer is the view).
  // revalidating: the view was dropped while its row was on screen; the row
  // stays there, busy, until the read that follows answers (item 69).
  // The only repeated request is the wait for a macOS grant, every 2 s while
  // that cat's 资料 is showing (and the window is not hidden); coming back to
  // the window reads that 资料's row again at once (onReturn).
  const computers = new Map();
  const WAIT_MS = 2000;
  function computerOf(key) {
    let cs = computers.get(key);
    if (!cs) computers.set(key, (cs = { view: null, reading: false, again: false, busy: "", stale: false, ending: false, wait: null, said: null, n: 0, applied: 0, timer: 0, revalidating: false }));
    return cs;
  }
  const computerPath = (name) => "/xbot-api/bots/" + enc(name) + "/computer";
  // On screen: in the page, the drawer open, the window not hidden (another tab, minimised).
  const showing = (P) => P.root.isConnected && (!H.open || H.open()) && !(typeof document !== "undefined" && document.hidden);
  // The row is on screen for the owner now (kept there while it is read again).
  const rowShown = (P) => !!P && !!P.comp && !P.comp.hidden && showing(P);
  function repaintComputer(key) { const P = pageOf(key); if (P) paintComputer(P); }

  // A command to run, copyable: quick-create.js's chip and its look
  // (quick-create.css): a terminal's prompt mark, the command, 复制.
  function commandChip(command) {
    const chip = node("span", "qc-cmd pf-cmd");
    chip.append(H.icon("terminal"), node("code", "", command));
    const copy = button("qc-copy", "复制");
    copy.setAttribute("aria-label", "复制 " + command);
    let timer = 0;
    copy.addEventListener("click", async () => {
      let ok = false;
      try { ok = !!(H.copy && (await H.copy(command))); } catch (e) { ok = false; }
      copy.textContent = ok ? "已复制" : "没复制上";
      clearTimeout(timer);
      timer = setTimeout(() => { copy.textContent = "复制"; }, 1600);
    });
    chip.append(copy);
    return chip;
  }

  // The switch shows `on` as the server last said it and nothing else: while
  // a change is on its way, or turning on waits for a grant, it keeps that
  // state, busy and inert (not disabled, so focus stays on it); it cannot be
  // switched on where the driver is not installed. Each line under the row is
  // the switch's description while it is shown.
  function paintComputer(P) {
    const cs = computerOf(P.key), row = R.computerRow(cs.view, cs), sw = P.compSwitch;
    // The row leaving under the keyboard (switched off where this system has no driver): focus to 置顶's switch beside it.
    if (!row.shown && !P.comp.hidden && P.comp.contains(document.activeElement)) P.pinSwitch.focus();
    P.comp.hidden = !row.shown;
    const note = row.shown ? row.note : null, error = row.shown ? row.error : "";
    // Read again (item 69): the switch shows off only because a switch can
    // say nothing but on or off, so 正在确认… is what is said with it — its
    // description, and announced as it comes (a status) — until the read answers.
    const checking = row.shown && !cs.view && !!cs.revalidating && !!row.hint;
    if (checking) P.compHint.setAttribute("role", "status"); else P.compHint.removeAttribute("role");
    if (row.shown) {
      sw.setAttribute("aria-checked", String(row.on));
      if (row.busy) sw.setAttribute("aria-busy", "true"); else sw.removeAttribute("aria-busy");
      if (row.can) sw.removeAttribute("aria-disabled"); else sw.setAttribute("aria-disabled", "true");
      P.comp.classList.toggle("pf-locked", !row.can && !row.busy);
      setText(P.compHintText, row.hint);
      P.compSpin.hidden = !row.spin;
      P.compHint.hidden = !row.hint;
    }
    // 不等了 leaving under the keyboard: focus goes to the switch, not to the page.
    const leaving = !(note && note.stop) && document.activeElement === P.compStop;
    P.compNote.hidden = !note;
    if (note) {
      setText(P.compWords, note.text);
      P.compStop.hidden = !note.stop;
      P.compCmd.hidden = !note.command;
    }
    // The server's sentence may name a cat (「墨点」的已经关掉…).
    sayAs(P.compError, error ? { text: error, bad: true } : null, true);
    const told = [checking ? P.compHint.id : "", note ? P.compNote.id : "", error ? P.compError.id : ""].filter(Boolean).join(" ");
    if (told) sw.setAttribute("aria-describedby", told); else sw.removeAttribute("aria-describedby");
    if (leaving && row.shown) sw.focus();
    if (cs.wait && !cs.busy) waitAgain(P.key);
  }

  // Off asks nothing. On asks first, every time, what it means — and, while
  // other cats have it (the last view's `others`) or are off but not yet seen
  // to stop a reply that had it (`lingering`), what happens to them.
  function toggleComputer(P) {
    const cs = computerOf(P.key), row = R.computerRow(cs.view, cs);
    if (!row.shown || !row.can) return;
    const name = P.data.name || P.sel.id;
    if (row.on) changeComputer(P.key, name, false);
    else askComputer(P.key, name, cs.view.others, cs.view.lingering);
  }
  function askComputer(key, name, others, lingering) {
    const words = R.computerConsent(name, others, lingering);
    // Focus comes back to the switch of the page showing this cat then.
    const L = dialog(words.title, () => { const p = pageOf(key); return p ? p.compSwitch : null; });
    // Its name in the title, and the cats the handover names, each on one line.
    setQuotedText(L.head, words.title);
    const lead = (text) => { const p = node("p", "pf-lead pf-cwhy"); setQuotedText(p, text); return p; };
    L.body.append(lead(words.text));
    if (words.handover) L.body.append(lead(words.handover));
    const cancel = button("secondary", "取消", () => L.close());
    const go = node("button", "primary", R.COMPUTER.YES);
    go.type = "submit";
    L.actions.append(cancel, go);
    L.card.addEventListener("submit", (ev) => {
      ev.preventDefault();
      if (!L.alive) return;
      L.close();
      changeComputer(key, name, true, R.computerAffected({ others, lingering }));
    });
    cancel.focus();
  }

  // told: for a turn on, the cats the dialog the owner confirmed named — the
  // request's confirmOff: the server refuses (409 computer_confirm_changed,
  // changing nothing) one that would switch off or stop any other cat.
  async function changeComputer(key, name, enabled, told) {
    const cs = computerOf(key);
    if (cs.busy) return;
    // A turn on asked for again by the wait, rather than by the owner just now.
    const again = enabled && !!cs.wait;
    cs.busy = enabled ? "on" : "off";
    cs.ending = !enabled && !!(H.replying && H.replying(name));
    cs.said = null;
    if (!enabled) endWait(cs);
    const n = ++cs.n;
    repaintComputer(key);
    let view = null, failed = null;
    const body = enabled ? { enabled: true, confirmOff: Array.isArray(told) ? told : [] } : { enabled: false };
    try { view = R.computerView(await H.api(computerPath(name), { method: "PUT", body, serverError: true })); }
    catch (err) { failed = err; }
    cs.busy = "";
    cs.ending = false;
    cs.applied = Math.max(cs.applied, n);
    // Another cat was switched on while this was on its way (forget): this answer may be from before that.
    const stale = cs.stale;
    cs.stale = false;
    // Its row stays on screen, busy, while it is read again (stale: below); else the answer is what is drawn.
    cs.revalidating = stale && rowShown(pageOf(key));
    // One cat at a time: turning on may have switched the others off, also
    // when it was refused afterwards; refused because the cats it would touch
    // are not the ones the owner confirmed (computer_confirm_changed), they
    // were switched on or off, or started a reply, elsewhere since. Either
    // way what this page heard about them may no longer hold.
    if (enabled) forgetOthers(key);
    // Refused before anything changed (computer_confirm_changed): the refusal
    // carries this cat's view as it is now, drawn at once (not read again: a
    // read could only race it). With this 资料 on screen and no other dialog
    // open the dialog asks again, naming them; else the sentence says so, and
    // the switch asks when it is next pressed.
    if (failed && enabled && !stale && failed.status === 409 && failed.code === "computer_confirm_changed") {
      const fresh = R.computerView(failed.details);
      if (fresh) {
        endWait(cs);
        cs.view = fresh;
        const P = pageOf(key);
        if (P && showing(P) && !S.layer && !asking() && !fresh.on && (fresh.others.length || fresh.lingering.length)) {
          cs.said = null;
          repaintComputer(key);
          askComputer(key, name, fresh.others, fresh.lingering);
          return;
        }
        cs.said = { text: R.computerError(failed, enabled), code: String(failed.code || "") };
        repaintComputer(key);
        return;
      }
    }
    if (failed || !view || stale) {
      endWait(cs);
      if (failed) cs.said = { text: R.computerError(failed, enabled), code: String(failed.code || "") };
      // Not drawn as true: nothing is said about the computer until it is read
      // again — the row on screen stays, busy and never on (revalidating).
      if (stale) cs.view = null;
      repaintComputer(key);
      // What is true now, read again (a read that fails keeps the last answer: after
      // computer_other_running its `others` still name the cat whose turn goes on).
      await readComputer(key, name);
      return;
    }
    cs.view = view;
    // Nothing was switched: macOS has not given the driver its grants. Wait
    // for them — unless 不等了 was pressed while this was on its way.
    if (enabled && R.waitsForGrant(view) && (!again || cs.wait)) cs.wait = { missing: view.missing, told: told || [] };
    else endWait(cs);
    repaintComputer(key);
  }

  async function readComputer(key, name) {
    const cs = computerOf(key);
    if (cs.reading || cs.busy) return;
    cs.reading = true;
    const n = ++cs.n;
    let view = null;
    try { view = R.computerView(await H.api(computerPath(name), { serverError: true })); } catch (e) { view = null; }
    cs.reading = false;
    // Another cat was switched on while this was on its way (forgetOthers): it may say what was before; asked once more.
    if (cs.again) { cs.again = false; if (!cs.busy) return readComputer(key, name); }
    if (cs.busy || n <= cs.applied) return;
    cs.applied = n;
    // Read: the row shows what it says; failed with nothing to show, the row kept on screen goes (item 56).
    cs.revalidating = false;
    // A read that fails keeps the last answer; with none, nothing is said about the computer.
    if (view) cs.view = view;
    // computer_on_unknown said it was not known whether this cat went on: a read that says on settles it.
    if (view && view.on && cs.said && cs.said.code === "computer_on_unknown") cs.said = null;
    if (cs.wait && view) {
      if (view.on || !view.installed || !view.supported) endWait(cs);
      else if (view.permissions === "needed") cs.wait.missing = view.missing;
    }
    repaintComputer(key);
    if (!cs.wait || !view || view.permissions !== "granted") return;
    // The grants are there: the same request once more — unless it would now
    // switch off or stop a cat the confirmed dialog did not name (another was
    // switched on, or started a reply, meanwhile). Then nothing is sent: the
    // wait ends, the row shows it off as it is, and with this 资料 on screen
    // and no other dialog open the dialog asks again, naming them; else the
    // switch does when it is next pressed.
    const told = cs.wait.told;
    if (!R.computerUntold(told, R.computerAffected(view)).length) { await changeComputer(key, name, true, told); return; }
    endWait(cs);
    repaintComputer(key);
    const P = pageOf(key);
    if (P && showing(P) && !S.layer && !asking()) askComputer(key, name, view.others, view.lingering);
  }
  // A dialog of the app's is open (a form, a confirmation): nothing asks over it.
  const asking = () => [...document.querySelectorAll('[aria-modal="true"]')].some((n) => n.getClientRects().length > 0);

  // Turning a cat on switches every other cat off first, and a refusal may
  // come after some were (docs/xbot-api.md「同一时间只有一只猫」): what this
  // page heard about the others before then may be an "on" that is no longer
  // true, and the cats they name may have changed.
  function forgetOthers(key) {
    for (const k of [...computers.keys()]) if (k !== key) forget(k);
  }
  // What the page heard about a cat's switch is no longer drawn as true. Its
  // last answer is dropped, and nothing it asked for before now is drawn: the
  // row is not there until a read answers, as before the first one (a switch
  // can say neither on nor off truthfully, and a sentence would say no more
  // than its absence) — a read that fails leaves it so, and its 资料 asks
  // again whenever its profile is read again. The cat whose 资料 is drawn is
  // read now; a read already on its way is asked once more when it is back.
  // A row on screen does not leave for the read's time (item 69): it stays,
  // busy, 正在确认…, with the switch off and inert, until the read answers;
  // focus on it stays. A read that fails then takes it away as above.
  // A cat with its own change on its way stays busy as it is: that answer may
  // be from before now, so it is read again before it is believed (stale).
  function forget(k) {
    const cs = computers.get(k);
    if (!cs) return;
    if (cs.busy) { cs.stale = true; return; }
    const P = pageOf(k);
    cs.revalidating = rowShown(P);
    cs.view = null;
    cs.applied = cs.n;
    if (cs.reading) cs.again = true;
    if (!P) return;
    paintComputer(P);
    if (!cs.reading) readComputer(k, P.data.name || P.sel.id);
  }
  // A cat was deleted (app.js's confirmDelete; a refused deletion changes
  // nothing, docs/xbot-api.md「删除一只可能正用着电脑的猫」). Nothing of its
  // computer is kept, since a new cat may be given its name; the other cats'
  // views may name it among those a turn on would switch off: no longer known.
  function afterDelete(name) {
    const k = R.key({ type: "bot", id: name }), cs = computers.get(k);
    if (cs) { endWait(cs); computers.delete(k); }
    forgetOthers(k);
    repaintComputer(k);
  }

  // Waiting for a grant: read again in 2 s, only while this cat's 资料 is
  // showing; drawn again later, the page picks the wait up (paintComputer).
  function waitAgain(key) {
    const cs = computerOf(key);
    if (!cs.wait || cs.timer) return;
    cs.timer = setTimeout(() => {
      cs.timer = 0;
      const P = pageOf(key);
      if (!cs.wait || cs.busy || !P || !showing(P)) return;
      readComputer(key, P.data.name || P.sel.id).then(() => { if (cs.wait && !cs.busy && pageOf(key) === P && showing(P)) waitAgain(key); });
    }, WAIT_MS);
  }
  function endWait(cs) {
    cs.wait = null;
    if (cs.timer) { clearTimeout(cs.timer); cs.timer = 0; }
  }
  // Back to the window (it regains focus, or its tab is shown again) with a
  // cat's 资料 showing: its row is read again at once. A grant may have been
  // given or taken back in System Settings meanwhile, which nothing else
  // tells this page; a wait for a grant, paused while the window was hidden
  // (showing), goes on from this read without waiting 2 s more. Not before
  // the profile has been read (its own read is on its way), nor while a
  // change is on its way (its answer is what is drawn, read again where it
  // may be from before). A read already on its way may have been asked
  // before the grant changed: it is asked once more when it is back (again),
  // and a wait goes on from that one.
  function onReturn() {
    if (typeof document !== "undefined" && document.hidden) return;
    const P = S.cat;
    if (!P || !P.profileSeen || !showing(P)) return;
    const cs = computerOf(P.key);
    if (cs.busy) return;
    if (cs.reading) { cs.again = true; return; }
    // This read is the wait's next one.
    if (cs.timer) { clearTimeout(cs.timer); cs.timer = 0; }
    readComputer(P.key, P.data.name || P.sel.id).then(() => {
      if (cs.wait && !cs.busy && pageOf(P.key) === P && showing(P)) waitAgain(P.key);
    });
  }
  // 不等了: nothing was switched, so the switch stays off at once. The server
  // is told (PUT {enabled: false}: it asks the driver it started for this to
  // end) without the row turning busy; its answer, the plain off view, is
  // drawn if nothing newer was. Its failure is no failure of the owner's: it
  // is not said, the row is read again instead, and shows what is true.
  function stopWaiting(P) {
    const key = P.key, cs = computerOf(key), name = P.data.name || P.sel.id;
    endWait(cs);
    paintComputer(P);
    P.compSwitch.focus();
    const n = ++cs.n;
    H.api(computerPath(name), { method: "PUT", body: { enabled: false }, serverError: true })
      .then((answer) => R.computerView(answer), () => null)
      .then((view) => {
        if (cs.busy || n <= cs.applied) return;
        if (!view) { readComputer(key, name); return; }
        cs.applied = n;
        cs.view = view;
        repaintComputer(key);
      });
  }

  // ------------------------------------------------------------ 成员 (a group)
  function groupPage(sel, group) {
    const key = R.key(sel);
    let P = S.group;
    if (!P || P.key !== key) P = S.group = buildGroup(sel, key);
    P.sel = sel;
    P.group = group;
    paintGroupPage(P);
    return P.root;
  }

  function buildGroup(sel, key) {
    const P = { sel, key, group: null, busy: false, rows: new Map(), arm: null };
    const root = node("div", "pf-page pf-group");
    root.dataset.key = key;
    root.tabIndex = -1;
    // The tab is 成员 and the list shows who: the heading (with its count) is
    // for a screen reader; 添加猫猫 keeps its place (item 46).
    const sec = node("section", "psec pf-members-sec");
    const head = node("div", "pf-sec-head");
    const count = node("h4", "visually-hidden", "成员");
    const add = labelled("text-btn pf-add", "plus", "添加猫猫", (ev) => openAdd(P, ev.currentTarget));
    head.append(count, add);
    const list = node("ul", "pf-members");
    list.setAttribute("aria-label", "成员");
    const line = node("p", "pf-line");
    line.hidden = true;
    sec.append(head, list, line);
    // How to talk in a group is shown where the owner writes: the @ list
    // (the members, then 全体); no sentence about it here (item 46).
    const fold = advanced(key, (body) => {
      const work = node("section", "psec pf-work"), slot = node("div");
      work.append(slot);
      body.append(work);
      P.tasksSlot = slot;
      paintGroupAdvanced(P);
    });
    const foot = node("div", "pf-foot");
    const remove = button("text-btn danger pf-remove", "删除群聊", (ev) => removeGroup(P.group, ev.currentTarget));
    foot.append(remove);
    root.append(sec, node("div", "pf-rule"), fold.box, foot);
    Object.assign(P, { root, count, add, list, line, fold, remove });
    return P;
  }

  function paintGroupPage(P) {
    const cats = H.cats(), group = P.group, members = R.members(group, cats);
    const known = members.filter((m) => m.known).length;
    setText(P.count, "成员 · " + known);
    const choices = R.addable(group, cats), room = R.room(group, cats);
    P.add.disabled = P.busy || !choices.length || !room;
    P.add.dataset.tip = !choices.length ? "所有猫猫都已经在群里了" : !room ? "一个群最多 " + R.MAX + " 只猫猫" : "";
    if (!P.add.dataset.tip) delete P.add.dataset.tip;
    // Rows are kept by name, so a repaint never drops focus or a pending 移出.
    // A cat the list has is a button (its own 资料, item 78) and one it cannot
    // find is not: a row whose cat went or came back is drawn anew, focus
    // held on the page rather than lost with it.
    const keep = new Set();
    let at = P.list.firstChild, held = false;
    for (const m of members) {
      keep.add(m.name);
      let row = P.rows.get(m.name);
      if (row && row.known !== m.known) {
        held = held || row.li.contains(document.activeElement);
        if (at === row.li) at = row.li.nextSibling;
        row.li.remove();
        row = null;
      }
      if (!row) { row = memberRow(P, m); P.rows.set(m.name, row); }
      paintMember(P, row, m);
      if (row.li !== at) P.list.insertBefore(row.li, at);
      at = row.li.nextSibling;
    }
    for (const [name, row] of P.rows) if (!keep.has(name)) { row.li.remove(); P.rows.delete(name); }
    if (held && P.root.isConnected) P.root.focus({ preventScroll: true });
    if (P.fold.built) paintGroupAdvanced(P);
    P.remove.setAttribute("aria-label", "删除群聊「" + (R.trim(group.name) || group.id) + "」");
  }
  function paintGroupAdvanced(P) {
    if (!P.tasksSlot) return;
    const tasks = H.tasks(P.sel);
    if (P.tasksSlot.firstChild !== tasks) P.tasksSlot.replaceChildren(tasks);
  }

  // A member's row: who (face and name), then 移出 beside it, never inside.
  // A cat the list has is a button that opens its own 资料 while the group's
  // chat stays open (item 78), named by the name it shows; a cat it cannot
  // find (已不在的猫猫) is only shown.
  function memberRow(P, m) {
    const li = node("li", "pf-member"), face = node("span", "pf-member-face"), name = node("span", "pf-member-name");
    const row = { li, face, name, known: !!m.known, memberName: m.name, faceSig: null };
    row.who = m.known ? button("pf-member-who", null, () => inspectMember(P, row)) : node("span", "pf-member-who");
    row.who.append(face, name);
    const out = row.out = button("ghost pf-out", null, () => removeMember(P, m.name, out));
    const word = row.word = node("span", "pf-out-text", "移出");
    out.append(H.icon("x"), word);
    li.append(row.who, out);
    return row;
  }
  // The cat's own 资料 (the shell switches the panel to it). A 移出 waiting
  // for its second click is let go: its row leaves the screen.
  function inspectMember(P, row) {
    if (P.arm) { clearTimeout(P.arm.timer); P.arm = null; }
    if (H.inspectCat) H.inspectCat(row.memberName);
  }
  function paintMember(P, row, m) {
    row.memberName = m.name;
    if (row.known) row.who.dataset.member = m.name;
    const sig = m.known ? H.catFaceSig(m.name) : "unknown";
    if (row.faceSig !== sig) { row.faceSig = sig; row.face.replaceChildren(m.known ? H.catFace(m.name, "") : H.unknownFace()); }
    setText(row.name, m.known ? m.name : "已不在的猫猫");
    // The full name on hover only while the printed one is cut short (review r15).
    row.name.dataset.tip = row.name.textContent;
    row.name.dataset.tipOnly = "clipped";
    row.li.classList.toggle("gone", !m.known);
    const can = m.known && R.canRemove(P.group, H.cats(), m.name);
    row.out.hidden = !can;
    row.out.disabled = P.busy;
    const armed = P.arm && P.arm.name === m.name;
    row.out.classList.toggle("armed", !!armed);
    row.out.setAttribute("aria-label", armed ? "再点一次，把「" + m.name + "」移出群聊" : "把「" + m.name + "」移出群聊");
    row.out.dataset.tip = armed ? "再点一次移出" : "移出群聊";
    row.word.hidden = !armed;
  }

  // 移出: a second click within three seconds confirms, as stopping a task does.
  async function removeMember(P, name, btn) {
    if (P.busy) return;
    if (!P.arm || P.arm.name !== name) {
      if (P.arm) clearTimeout(P.arm.timer);
      P.arm = { name, timer: setTimeout(() => { P.arm = null; if (S.group === P) paintGroupPage(P); }, 3000) };
      paintGroupPage(P);
      return;
    }
    clearTimeout(P.arm.timer);
    P.arm = null;
    await changeMembers(P, R.removeBody(name), "已把「" + name + "」移出群聊。", btn);
  }

  // A members change says what the owner means ({remove: [name]}); the server
  // applies it to the roster as it is now and answers with the group, which
  // the page then shows (and hands to the shell for the list and header).
  async function changeMembers(P, body, done, focusBack) {
    const group = latest(P);
    P.busy = true;
    say(P.line, "");
    // The pressed control turns disabled: hold focus on the page meanwhile.
    if (focusBack && focusBack === document.activeElement) P.root.focus({ preventScroll: true });
    paintGroupPage(P);
    let ok = true, record = null;
    try {
      record = R.groupFrom(await H.api("/xbot-api/groups/" + enc(group.id), { method: "PATCH", body }), group.id);
    } catch (err) {
      ok = false;
      const what = R.groupError(err, "members");
      say(P.line, what.text, true);
      if (what.kind === "unsure" || what.kind === "gone") Promise.resolve(H.groupChanged(group.id)).catch(() => {});
    }
    P.busy = false;
    if (ok) {
      if (record && S.group === P) P.group = record;
      await H.groupChanged(group.id, record);
      if (S.group === P) say(P.line, done, false);
    }
    if (S.group === P) {
      paintGroupPage(P);
      if (document.activeElement === P.root || document.activeElement === document.body) P.add.focus({ preventScroll: true });
    }
    return ok;
  }

  // 添加猫猫: the cats not yet in the group, as face chips (the 新建群聊 look).
  function openAdd(P, opener) {
    const group = latest(P), cats = H.cats(), choices = R.addable(group, cats), room = R.room(group, cats);
    const L = dialog("添加猫猫", opener);
    const cancel = button("secondary", "取消", () => L.close());
    if (!choices.length || !room) {
      L.body.append(node("p", "pf-lead", !choices.length ? "所有猫猫都已经在这个群里了。" : "一个群最多 " + R.MAX + " 只猫猫，先移出一只再添加。"));
      cancel.textContent = "好";
      L.actions.append(cancel);
      cancel.focus();
      return;
    }
    const picked = [];
    const hint = node("p", "qc-hint");
    hint.id = uid("add-hint");
    hint.setAttribute("aria-live", "polite");
    // The title 添加猫猫 and the face chips say what to do: the legend is for
    // a screen reader (item 46).
    const set = node("fieldset", "qc-members-set"), chips = node("div", "qc-members");
    set.append(node("legend", "visually-hidden", "选要加进「" + (R.trim(group.name) || "群聊") + "」的猫猫"), chips, hint);
    const go = node("button", "primary", "添加");
    go.type = "submit";
    const boxes = choices.map((name) => {
      const chip = node("label", "qc-chip"), cb = node("input", "qc-sr");
      cb.type = "checkbox";
      cb.value = name;
      cb.setAttribute("aria-describedby", hint.id);
      chip.append(cb, H.catFace(name, ""), node("span", "qc-chip-name", name));
      cb.addEventListener("change", () => {
        const i = picked.indexOf(name);
        if (cb.checked && i < 0) picked.push(name);
        else if (!cb.checked && i >= 0) picked.splice(i, 1);
        L.error("");
        sync();
      });
      chips.append(chip);
      return cb;
    });
    function sync() {
      const full = picked.length >= room;
      for (const cb of boxes) cb.disabled = L.busy || (full && !cb.checked);
      // Said only when it explains something: why the rest turned unavailable
      // (the same rule as 新建's group side, item 45); a chip says it is picked.
      hint.textContent = full ? "群里满 " + R.MAX + " 只了" : "";
      go.disabled = L.busy || !picked.length;
    }
    L.body.append(set);
    L.actions.append(cancel, go);
    L.card.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      if (L.busy || !picked.length) return;
      busy(L, true, [cancel, go]);
      sync();
      // Only who to add: the server adds them to the roster as it is now.
      let failed = null, record = null;
      try { record = R.groupFrom(await H.api("/xbot-api/groups/" + enc(group.id), { method: "PATCH", body: R.addBody(picked) }), group.id); }
      catch (err) { failed = R.groupError(err, "members"); }
      if (!L.alive) return;
      if (failed) {
        busy(L, false, [cancel, go]);
        sync();
        L.error(failed.text);
        if (failed.kind === "unsure" || failed.kind === "gone") Promise.resolve(H.groupChanged(group.id)).catch(() => {});
        go.focus();
        return;
      }
      L.busy = false;
      if (record && S.group === P) P.group = record;
      L.close(true);
      await H.groupChanged(group.id, record);
      if (S.group === P) { paintGroupPage(P); say(P.line, "已添加「" + picked.join("」「") + "」。", false); }
    });
    sync();
    boxes[0].focus();
  }

  // ------------------------------------------------------------ rename / delete
  // 改名 from the sidebar row's menu (the drawer edits in place).
  function renameGroup(group, opener) {
    const L = dialog("改群名", opener);
    const box = node("div", "field"), lab = node("label", "", "群名"), input = node("input", ""), err = node("p", "qc-err");
    input.type = "text";
    input.maxLength = 64;
    input.autocomplete = "off";
    input.value = R.trim(group.name);
    input.placeholder = R.defaultName(group, H.cats());
    input.id = uid("rename");
    lab.htmlFor = input.id;
    err.setAttribute("role", "alert");
    // The placeholder is the name it gets when left empty; that it may be left
    // empty is told to a screen reader (as on 新建's group side, item 45).
    const said = node("span", "visually-hidden", R.nameSaid());
    said.id = uid("rename-said");
    input.setAttribute("aria-describedby", said.id);
    box.append(lab, input, said, err);
    L.body.append(box);
    const cancel = button("secondary", "取消", () => L.close());
    const go = node("button", "primary", "保存");
    go.type = "submit";
    L.actions.append(cancel, go);
    input.addEventListener("input", () => { err.textContent = ""; input.removeAttribute("aria-invalid"); L.error(""); });
    L.card.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      if (L.busy) return;
      if (R.trim(input.value) === R.trim(group.name)) { L.close(); return; }
      const problem = R.nameProblem(input.value);
      if (problem) { err.textContent = problem; input.setAttribute("aria-invalid", "true"); input.focus(); return; }
      busy(L, true, [cancel, go]);
      input.readOnly = true;
      let record = null;
      try { record = R.groupFrom(await H.api("/xbot-api/groups/" + enc(group.id), { method: "PATCH", body: R.renameBody(input.value, group, H.cats()) }), group.id); }
      catch (e) {
        if (!L.alive) return;
        busy(L, false, [cancel, go]);
        input.readOnly = false;
        L.error(R.groupError(e, "rename").text);
        input.focus();
        return;
      }
      if (!L.alive) return;
      L.busy = false;
      L.close(true);
      await H.groupChanged(group.id, record);
    });
    input.focus();
    if (input.select) input.select();
  }

  // 删除群聊: the engine keeps what was said; the group leaves the list.
  function removeGroup(group, opener) {
    const name = R.trim(group.name) || "这个群聊";
    const L = dialog("删除群聊", opener);
    L.body.append(node("p", "pf-lead", "删除「" + name + "」？它会从列表里消失。聊天记录和猫猫都还在，之后可以在设置里找回。"));
    const cancel = button("secondary", "取消", () => L.close());
    const go = node("button", "secondary pf-danger", "删除群聊");
    go.type = "submit";
    L.actions.append(cancel, go);
    L.card.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      if (L.busy) return;
      busy(L, true, [cancel, go]);
      try { await H.api("/xbot-api/groups/" + enc(group.id), { method: "DELETE" }); }
      catch (e) {
        if (!L.alive) return;
        busy(L, false, [cancel, go]);
        const what = R.groupError(e, "delete");
        L.error(what.text);
        if (what.kind !== "form") Promise.resolve(H.groupChanged(group.id)).catch(() => {});
        go.focus();
        return;
      }
      if (!L.alive) return;
      L.busy = false;
      L.close(true);
      await H.groupDeleted(group.id);
    });
    cancel.focus();
  }

  // A sidebar group row's menu (the shell places it like a cat row's menu and
  // focuses its first item). ↑/↓/Home/End move, Enter or Space picks, Esc and
  // Tab close it; focus goes back to the group's row, found again by the
  // group's id if the list has drawn it anew meanwhile (so does a dialog the
  // menu opened, when it closes).
  function groupMenu(group) {
    const menu = node("div", "pop panel-more pf-group-menu");
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", R.trim(group.name) || "群聊");
    const row = () => (H.groupRow ? H.groupRow(group.id) : null);
    const back = () => { const r = row(); if (r && r.focus) r.focus({ preventScroll: true }); };
    const item = (iconName, text, run, danger) => {
      const b = button("menu-row" + (danger ? " danger" : ""));
      b.setAttribute("role", "menuitem");
      b.append(H.icon(iconName), node("span", "", text));
      b.addEventListener("click", (ev) => { ev.stopPropagation(); H.closePops(); run(row); });
      menu.append(b);
    };
    item("pencil", "改名", (opener) => renameGroup(group, opener));
    menu.append(node("div", "mgap"));
    item("trash", "删除群聊", (opener) => removeGroup(group, opener), true);
    menu.addEventListener("keydown", (ev) => {
      const items = [...menu.children].filter((n) => n.tagName === "BUTTON");
      const at = items.indexOf(document.activeElement);
      const to = { ArrowDown: at + 1, ArrowUp: at < 0 ? items.length - 1 : at - 1, Home: 0, End: items.length - 1 }[ev.key];
      if (to !== undefined) {
        ev.preventDefault();
        items[(to + items.length) % items.length].focus();
      } else if (ev.key === "Escape" || ev.key === "Tab") {
        ev.preventDefault();
        H.closePops();
        back();
      } else return;
      ev.stopPropagation();
    });
    return menu;
  }

  let listening = false;
  function init(hooks) {
    H = hooks;
    if (listening) return;
    listening = true;
    if (typeof window.addEventListener === "function") window.addEventListener("focus", onReturn);
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") document.addEventListener("visibilitychange", onReturn);
  }

  window.ClowderProfile = Object.freeze({
    init,
    catHead, groupHead, catPage, groupPage, groupMenu, renameGroup, removeGroup,
    // A cat was deleted (这台电脑: what the page heard about its switch, and about it in the others' views).
    afterDelete,
    // Whether a drawer node is the page this module keeps for the chat shown.
    current: (n, sel) => !!n && !!sel && ((S.cat && S.cat.root === n && S.cat.key === R.key(sel)) || (S.group && S.group.root === n && S.group.key === R.key(sel))),
    // Open 高级 for this chat (the old 任务 tab, the work row above the composer).
    reveal: (sel) => {
      const key = R.key(sel);
      S.advanced.add(key);
      for (const P of [S.cat, S.group]) if (P && P.key === key && !P.fold.box.open) { P.fold.box.open = true; P.fold.open(); }
    },
    close: () => { if (S.layer) S.layer.close(true); },
  });
})();
