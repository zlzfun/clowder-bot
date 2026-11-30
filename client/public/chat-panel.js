// Where the details panel sits (classic script, window.ClowderPanel; styles in
// chat-panel.css, docs/xbot-frontend.md item 50). Presentation only: no
// request, no stored state (whether it opens next time stays app.js's
// localStorage["xbot-panel-open"]).
//
// The panel (#panel) was a drawer over the chat card at every width (app.css,
// #243). Where the card has room for both, it now sits beside the chat: the
// chat's column narrows, nothing is dimmed, and both stay usable. Where it has
// none (a phone, or a window and sidebar that would leave the chat too narrow
// to read), it is the drawer with its scrim, exactly as before.
//
// One decision, one class. sync() measures the card itself (.main: the
// sidebar's width, the rail and the desktop shell's margins all change it,
// not only the window) and sets .pb-beside on it; chat-panel.css lays the
// panel out from that class alone, and the shell asks beside() for what
// follows from it (the scrim, Escape, whether the history is covered, what a
// chat link puts away). The mode follows the room and never the open state,
// so an open panel stays open when the room comes or goes.
//
// Also here: a cat's face beside its reply does what the header's identity
// chip does (one delegated listener on the history, so redrawn and repainted
// rows need nothing of their own; in a group the shell opens that cat's own
// 资料 instead, item 78); a second click where the chip was, after it opened
// the panel beside the chat and moved from under the pointer, closes it
// again; and the drawer taking an open panel over from beside the chat shows
// its scrim at once instead of fading it in (item 69).
(() => {
  "use strict";
  // The chat's own width beside the panel, at the least, in px. Chosen by
  // looking (item 50): its reading column (app.css: 100% - 64px) is then never
  // narrower than a phone's (390 - 32 = 358px), and the bubbles, cards,
  // tables, the composer with its quote and @ list, the header's chip and ⋯,
  // and the hover buttons beside a bubble still read as they do on a desktop;
  // narrower, replies wrap every few words. It keeps the panel beside at 1280
  // wide with any sidebar, at 1100 with the 280px sidebar and at 1024 with the
  // rail; 1024 with the full sidebar gets the drawer.
  const CHAT = 420;
  // app.css's phone layout (its 767px query): the drawer is the only place there.
  const DESK = 768;

  // How far the pointer may drift and still be "the same spot", in px.
  const REACH = 6;

  let H = {}, main = null, panel = null, header = null, armed = null, wasOpen = false;

  // Room for both: a desktop window, and a card wide enough for the panel and
  // a chat of CHAT px beside it.
  function fits(card, width, viewport) {
    return viewport >= DESK && card - width >= CHAT;
  }
  function beside() {
    return !!main && main.classList.contains("pb-beside");
  }
  // The drawer's scrim (app.js shows it through changed(), syncBackdrop).
  function scrimOf() {
    return H.scrim || (main && typeof main.querySelector === "function" ? main.querySelector("#panel-scrim") : null);
  }

  // The chip opened the panel beside the chat under a pointer that stays
  // put: the chat's column narrows, its header centres again, and the chip
  // moves left from under the pointer, which is then over the header's blank,
  // 更新 or ⋯ — or, where the card is only a little wider than the line, over
  // the panel's own head (beside the chat it starts at the card's top), its
  // blank or 编辑资料. A second click on that spot (within REACH px, nothing
  // done in between) is the owner closing it again, so it closes the panel
  // whatever is under the pointer now; where the chip is still under it, the
  // chip's own click does. Anything else ends it: the pointer moving away
  // (even if it comes back), a press or click outside the header and the
  // panel, a key, the panel opening or closing, the mode or the window
  // changing. A click by keyboard (Enter, Space) or by script has no position
  // and never sets it: focus stays on the chip, which has not moved for it.
  const pointed = (ev) => !!ev && ((ev.detail || 0) > 0 || (ev.clientX || 0) !== 0 || (ev.clientY || 0) !== 0);
  const near = (ev) => !!armed && Math.hypot((ev.clientX || 0) - armed.x, (ev.clientY || 0) - armed.y) <= REACH;
  // Where the spot can be now: the chat's header, or the panel.
  const within = (t) => !!t && ((!!header && header.contains(t)) || (!!panel && panel.contains(t)));
  // While set, neither the header nor the panel's head is a window drag area
  // in the desktop app (chat-panel.css, pb-reclick on the card): a drag area
  // there takes a click as the start of moving the window, and the second
  // click would never arrive.
  function arm(spot) {
    armed = spot;
    if (main) main.classList.toggle("pb-reclick", !!spot);
  }
  function disarm() {
    if (armed) arm(null);
  }
  // Before app.js's own click on the chip (capture on the chip itself): was
  // the panel open when this click came? Since item 78 the chip also takes
  // an open panel from a cat of the group back to the group's details: it
  // stays open, the chat's column does not narrow and the chip does not move.
  function beforeChip() {
    wasOpen = typeof H.open === "function" && !!H.open();
  }
  // After app.js's own click on the chip (bound before init): the panel is
  // open now and was not before, so this click opened it.
  function onChip(ev) {
    const opened = !wasOpen;
    wasOpen = false;
    if (opened && beside() && typeof H.open === "function" && H.open() && pointed(ev)) arm({ x: ev.clientX || 0, y: ev.clientY || 0 });
  }
  // The card's clicks, before whatever is under the pointer gets them
  // (capture): the second one lands in the header or in the panel's head.
  function onSpot(ev) {
    if (!armed) return;
    const again = near(ev);
    disarm();
    if (!again || !pointed(ev) || !beside() || typeof H.open !== "function" || !H.open()) return;
    if (!H.chip || H.chip.disabled || (typeof H.peer === "function" && H.peer())) return;
    // Elsewhere in the card it is not the spot; the chip still there: its own
    // click closes the panel (once).
    if (!within(ev.target) || H.chip.contains(ev.target)) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (typeof ev.stopImmediatePropagation === "function") ev.stopImmediatePropagation();
    if (typeof H.toggle === "function") H.toggle();
  }
  function onMove(ev) {
    if (armed && !near(ev)) disarm();
  }
  // A press or click that is not the second one at the spot (document,
  // capture: before the card's own).
  function onPress(ev) {
    if (armed && (!within(ev.target) || !near(ev))) disarm();
  }
  // A change that moves the chat's edge (the panel opening or closing beside
  // it, or the mode changing while it is open): the place being read is kept
  // across it at once, in the same frame — at the end it stays at the end,
  // further up the row at the top stays where it was (H.keep).
  function reflow(change) {
    const restore = typeof H.keep === "function" ? H.keep() : null;
    change();
    if (typeof restore === "function") restore();
  }
  function sync() {
    if (!main || !panel) return;
    const now = fits(main.clientWidth || 0, panel.offsetWidth || 0, window.innerWidth || 0);
    if (now === beside()) return;
    disarm();
    const open = typeof H.open === "function" && H.open();
    // An open panel becoming the drawer on the way across the line (the
    // window or the sidebar narrowed): its scrim is there at once, not faded
    // in as when the owner opens the drawer (chat-presence.css). The class
    // stays while the scrim does, since taking it away would start the fade
    // then; it goes when the scrim hides, the panel opens or closes, or the
    // panel is beside the chat again.
    const scrim = scrimOf();
    if (scrim) scrim.classList.toggle("pb-instant", !now && open);
    const flip = () => main.classList.toggle("pb-beside", now);
    // Closed, the chat keeps its width either way.
    if (open) reflow(flip); else flip();
    if (typeof H.changed === "function") H.changed(now);
  }
  // A change of the panel's own (open or closed) that moves the chat's edge
  // only when the panel is beside it. The drawer opened or closed by the
  // owner fades its scrim as ever.
  function moved(change) {
    disarm();
    const scrim = scrimOf();
    if (scrim) scrim.classList.remove("pb-instant");
    if (beside()) reflow(change); else change();
  }
  function onResize() {
    disarm();
    sync();
  }

  // A cat's face beside its reply (app.js marks it pb-face: a cat the history
  // knows, never the neutral tile of an unknown speaker; the read-only
  // exchange between two cats draws no such face). Not while the chip is
  // disabled, nor for a click that ends a text selection. The shell is told
  // which face (face(): in a group it opens that cat's own 资料, item 78);
  // without that hook it is the chip's toggle.
  function onFace(ev) {
    const face = ev.target && typeof ev.target.closest === "function" ? ev.target.closest(".pb-face") : null;
    if (!face || (ev.button && ev.button !== 0)) return;
    if (!H.chip || H.chip.disabled || (typeof H.peer === "function" && H.peer())) return;
    const sel = typeof window.getSelection === "function" ? window.getSelection() : null;
    if (sel && !sel.isCollapsed && String(sel)) return;
    if (typeof H.face === "function") H.face(face);
    else if (typeof H.toggle === "function") H.toggle();
  }

  // Hooks from app.js:
  //   main, panel     the card (.main) and the panel (#panel);
  //   thread          the history's scroll box (#thread), for the faces;
  //   chip            the header's identity button (#head-chip), in the
  //                   chat's header (.top) in the card;
  //   scrim           the drawer's scrim (optional: else .main's #panel-scrim);
  //   open()          the panel is open;
  //   keep()          note the place being read; returns what puts it back;
  //   changed(beside) the mode changed (the shell's scrim follows);
  //   toggle()        what a click on the chip does (closing it again);
  //   face(el)        what a click on a cat's face beside its reply does
  //                   (optional: else toggle());
  //   peer()          the read-only exchange between two cats is shown.
  function init(hooks) {
    H = hooks || {};
    main = H.main || null;
    panel = H.panel || null;
    if (H.thread && typeof H.thread.addEventListener === "function") H.thread.addEventListener("click", onFace);
    if (H.chip && typeof H.chip.addEventListener === "function") {
      header = (typeof H.chip.closest === "function" && H.chip.closest(".top")) || H.chip.parentElement || null;
      H.chip.addEventListener("click", beforeChip, true);
      H.chip.addEventListener("click", onChip);
      if (main && typeof main.addEventListener === "function") main.addEventListener("click", onSpot, true);
    }
    const doc = typeof document !== "undefined" ? document : null;
    if (doc && typeof doc.addEventListener === "function") {
      for (const type of ["pointermove", "mousemove"]) doc.addEventListener(type, onMove, { capture: true, passive: true });
      for (const type of ["pointerdown", "click"]) doc.addEventListener(type, onPress, true);
      doc.addEventListener("keydown", disarm, true);
    }
    const scrim = scrimOf();
    // Hidden by any way (the scrim, the phone's list, signing out): the next showing fades in.
    if (scrim && typeof window.MutationObserver === "function") {
      new window.MutationObserver(() => { if (scrim.hidden) scrim.classList.remove("pb-instant"); })
        .observe(scrim, { attributes: true, attributeFilter: ["hidden"] });
    }
    if (main && typeof window.ResizeObserver === "function") new window.ResizeObserver(() => sync()).observe(main);
    if (typeof window.addEventListener === "function") window.addEventListener("resize", onResize);
    sync();
  }

  window.ClowderPanel = Object.freeze({ init, beside, sync, moved, fits, CHAT });
})();
