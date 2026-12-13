// ui/settings.js
// ROOM SETTINGS · USER SETTINGS — extracted from ui/interface.js at ddjp_393 as the seventh of
// the ten files roles.md §5 records.
//
// ── THE TWO LOCKS ARE READ AND TOGGLED HERE, AND OWNED ELSEWHERE ─────────────────────────────
// `_settingsLocked` and `_prefsLocked` are misclick locks. They are declared in ui/shell.js
// and SET there — by the gear sub-tab handler in `buildMainDom` and by `_relockAllPanels` — while
// this file only TOGGLES them from two lock buttons. **The setter goes where the value is owned**,
// so both come through `UIBase.host` as a reader and a setter, exactly as `_plLocked` does for
// ui/playlists.js. Measured as a CLASS before either was applied: the two are the same shape and
// applying the rule to one would have left the other rebinding another file's state.
//
// The STAGED room settings live here and nowhere else (ddjp_446): rows stage, Apply sends one
// message, and any lock or another room discards them — see `_stageSetting`. The per-row 3-second
// "Updating…" locks (`_setLocks`) are gone with the live writes they protected.
//
// Depends on: UIBase, Interface (via UIBase.host), Room, ChatPrefs, Actions, BotSettings, BotRuntime,
// Rep, Chat, ChatPanels, QueuePanels, Player, Media, Logger

const Settings = (() => {

  const { refs } = UIBase;
  const H = UIBase.host;

  // --- state and constants this cluster owns, moved out with it -------------
  // Staged room settings (ddjp_446): `values` is every change waiting for Apply, `room` the room they
  // were made in. `_invalid` holds a message per control whose typed value cannot be sent, and holds
  // Apply back. `_report` is the last Apply's outcome, `_bar` the rendered bar's live parts.
  let _staged = { room: null, values: {} };
  const _invalid = {};
  const _typed = {};   // slot -> { raw, err }: the bad value typed there and its red line, drawn again with its row (`_markInvalid`)
  let _report = null;
  let _bar = null;
  const SETTLE_MS = 5000;           // a sent write's grace to come back before a missing key is named
  const REPORT_MS = 5 * 60 * 1000;  // how long the bar keeps saying what the last Apply did

  // ────────────────────────────────────────────────────────────────────────────────────────
  // ══ USER SETTINGS PANEL
  //
  // Per-user device config: chat display toggles, the host allowlist, the two dim sliders, the sounds, and where songs are
  // blocked (J153 (c)). Never touches the backend.
  // ────────────────────────────────────────────────────────────────────────────────────────

  // ── A REDRAW KEEPS THE READER'S PLACE (owner report, ddjp_461) ─────────────────────────────────
  // Both settings panels redraw WHOLE — on every lock click, every staged edit. Emptying a box
  // collapses its scrolling area, and a browser that lays it out before the box is refilled resets the
  // scroll to the top: local settings jumped back to its first row on every lock click. Room settings
  // happened not to, which nothing guaranteed. So each renderer notes the position BEFORE emptying its
  // box and calls the returned function when it is done: one rule, both panels, no timing assumed.
  function _holdScroll(boxEl) {
    const sc = boxEl ? boxEl.parentNode : null;
    const at = (sc && typeof sc.scrollTop === "number") ? sc.scrollTop : 0;
    return () => { if (sc && typeof sc.scrollTop === "number" && sc.scrollTop !== at) sc.scrollTop = at; };
  }

  // Build the gear → Settings sub-tab: Images and Links (each a toggle, default hosts you can
  // uncheck, and your own as removable chips), then dimming, feed, sound, where songs are blocked and, for the bot only,
  // its view. Reads/writes ChatPrefs; a change re-renders chat live through the ChatPrefs.onChange
  // wiring in enterMainScreen (ui/screens.js). Plain DOM only.
  function renderChatSettings() {
    const boxEl = refs.chatSettingsBox;
    if (!boxEl) return;
    _rep = null;   // the bot's REP card is drawn afresh below, or not at all (J117)
    // Note the reader's place BEFORE the box is emptied (ddjp_461): every lock click redraws this
    // panel whole, and it jumped back to its first row. See `_holdScroll`.
    const restoreScroll = _holdScroll(boxEl);
    H.clear(boxEl);

    // Master lock — mirrors the Room-tab settings lock (same .settings-lock button).
    // These are per-user display prefs, so the lock just guards against accidental
    // changes: locked by default, re-locked on entry to this sub-tab, no timed relock.
    const lockBtn = H.el("button", {
      class: "settings-lock" + (H.prefsLocked() ? " locked" : ""),
      text: H.prefsLocked() ? "\uD83D\uDD12 Unlock settings" : "\uD83D\uDD13 Lock settings",
      title: H.prefsLocked() ? "Settings are locked — click to unlock" : "Settings unlocked — click to lock"
    });
    lockBtn.onclick = () => { H.setPrefsLocked(!H.prefsLocked()); renderChatSettings(); };
    // In the same bar as the room panel's, in its OWN SLOT above the scrolling list (ddjp_459), so the
    // lock stays in view and no setting scrolls behind it. These settings stay LIVE — only room
    // settings are staged.
    if (refs.chatSettingsBar) {
      H.clear(refs.chatSettingsBar);
      refs.chatSettingsBar.appendChild(H.el("div", { class: "settings-bar" }, [lockBtn]));
    }

    // Everything below lives in one wrapper so a single pass can disable it all
    // while locked (the lock button itself stays enabled, outside the wrapper). Its `prefs-locked` is also the
    // locked look the room settings share: every card in the chat box's darkness (`_lockedLook`).
    const wrap = H.el("div", { class: "prefs-body" + (H.prefsLocked() ? " prefs-locked" : "") });
    // Images: ONE shared provider list, TWO independent toggles — inline chat
    // images and room backgrounds. The list greys only when BOTH are off; with
    // either on it stays active (it's feeding a live consumer). Removing a host
    // drops it from both at once (the merged-providers design).
    wrap.appendChild(_prefSection({
      heading: "Images",
      note: "On by default. These approved providers are shared by inline chat images and room backgrounds. A provider sees your IP when an image loads from it.",
      toggles: [
        { label: "Images in chat", on: ChatPrefs.imagesEnabled(), onToggle: (v) => ChatPrefs.setImagesEnabled(v) },
        { label: "Room backgrounds", on: ChatPrefs.bgEnabled(), onToggle: (v) => ChatPrefs.setBgEnabled(v) },
      ],
      defaults: ChatPrefs.imageDefaults(),
      onDefault: (h, on) => ChatPrefs.setDefaultImageHost(h, on),
      custom: ChatPrefs.imageCustomHosts(),
      onAdd: (h) => ChatPrefs.addImageHost(h),
      onRemove: (h) => ChatPrefs.removeImageHost(h),
    }));
    wrap.appendChild(_prefSection({
      heading: "Links",
      title: "Links in chat",
      note: "On by default. A link to an allowed host becomes clickable and opens in a new tab.",
      enabled: ChatPrefs.linksEnabled(),
      onToggle: (v) => ChatPrefs.setLinksEnabled(v),
      defaults: ChatPrefs.linkDefaults(),
      onDefault: (h, on) => ChatPrefs.setDefaultLinkHost(h, on),
      custom: ChatPrefs.linkCustomHosts(),
      onAdd: (h) => ChatPrefs.addLinkHost(h),
      onRemove: (h) => ChatPrefs.removeLinkHost(h),
    }));
    wrap.appendChild(_dimSection());
    wrap.appendChild(_feedSection());
    wrap.appendChild(_soundSection());
    wrap.appendChild(_geoSection());   // where songs are blocked: this device's lookups (J153 (c))
    // ONLY THE BOT SEES THIS, and only while it is actually running as the bot. It is not a
    // permission — anybody may flip a device-local display pref — it is that the row is
    // meaningless to a client that is not the bot, and a control that does nothing is the
    // "button that did nothing" defect this tree has already shipped once.
    const botRow = _botViewSection();
    if (botRow) wrap.appendChild(botRow);
    boxEl.appendChild(wrap);

    // When locked, every control below the lock button is inert (mirrors the
    // Room-tab lock, which disables each settings control while locked).
    if (H.prefsLocked()) QueuePanels._disableAllControls(wrap);
    restoreScroll();
  }

  // The bot's view toggle. Returns null for every client that is not currently the room's bot, so
  // the section simply does not exist rather than appearing greyed out for everybody else.
  function _botViewSection() {
    let isBot = false;
    try { isBot = !!(typeof BotRuntime !== "undefined" && BotRuntime.actingAsBot && BotRuntime.actingAsBot()); }
    catch (e) { isBot = false; }
    if (!isBot) return null;
    let on = false;
    try { on = ChatPrefs.botView() === true; } catch (e) { on = false; }
    // A CARD WITH ONE CHECKBOX, like every other on/off here (owner-approved canvas, ddjp_465). It was a
    // loose row in the old room-settings style, with a button that said what clicking it would do.
    const sec = _prefCard("Bot");
    const cb = H.el("input", { type: "checkbox", class: "pref-master" });
    cb.checked = on;
    cb.onchange = () => { try { ChatPrefs.setBotView(!!cb.checked); } catch (e) {} renderChatSettings(); };
    sec.appendChild(H.el("label", { class: "pref-master-row" }, [cb, H.el("span", { class: "pref-title", text: "Play songs on this device" })]));
    sec.appendChild(H.el("div", { class: "pref-note", text: on
      ? "This account is the room's bot. Playing the songs, and reporting song lengths like anyone else."
      : "This account is the room's bot. Not loading the songs. Everything else works as normal — this account still moderates, "
        + "sweeps for idle DJs and reads the room. It will not report song lengths or say it "
        + "cannot see the song, because not playing is deliberate." }));
    _botAlarmRows(sec);
    _repSection(sec);
    return sec;
  }

  // ── THE BOT'S WAKE-UP ALARM (J68; the owner's decision 3, `ddjp_634`) ─────────────────────────────────────────────────
  // Beside "Play songs on this device" and per device as that is (`ChatPrefs`): the mode, one of three, through the panel's
  // one list for a choice among several (`_choiceList`), with what the chosen one means under it — "always on"'s instructions
  // to mute the computer or the browser rather than the tab, and "off"'s warning of why the alarm exists — and the volume,
  // 10 to 100, which plays a sample when it is released, as the chimes do. The sound itself is the page's (ui/chat.js).
  const _ALARM_CHOICES = [["asleep", "When the bot falls asleep"], ["always", "Always on"], ["off", "Off"]];
  const _ALARM_NOTES = {
    asleep: "If this tab falls asleep while it is hidden — the computer slept, or the browser froze the tab — it plays an alarm "
      + "until you show the tab. A hidden bot that falls asleep pauses the room until someone comes back.",
    always: "Plays from the moment it is armed, so the browser never slows this tab. To silence it, mute the computer, or this "
      + "browser in the system's sound mixer — not the tab: a muted tab may count as silent, and the browser would slow it again.",
    off: "No alarm. A hidden bot can fall asleep — the computer sleeps, or the browser freezes the tab — and the room pauses until "
      + "someone comes back to it.",
  };
  function _botAlarmRows(sec) {
    let mode = "asleep", vol = 33, R = { min: 10, max: 100 };
    try { mode = ChatPrefs.botAlarm(); vol = ChatPrefs.botAlarmVolume(); if (ChatPrefs.ALARM_RANGE) R = ChatPrefs.ALARM_RANGE; } catch (e) {}
    sec.appendChild(H.el("div", { class: "pref-title pref-alarm-head", text: "Wake-up alarm" }));
    sec.appendChild(_choiceList("botAlarm", _ALARM_CHOICES, mode, (v) => { try { ChatPrefs.setBotAlarm(v); } catch (e) {} renderChatSettings(); }, true));
    sec.appendChild(H.el("div", { class: "pref-note pref-note-flat", text: _ALARM_NOTES[mode] || _ALARM_NOTES.asleep }));
    const valEl = H.el("span", { class: "dim-val", text: vol + "%" });
    const slider = H.el("input", { type: "range", class: "dim-slider", min: String(R.min), max: String(R.max), step: "1", value: String(vol) });
    slider.dataset.kind = "botAlarm";
    slider.oninput = () => { valEl.textContent = Number(slider.value) + "%"; };
    slider.onchange = () => {
      try { ChatPrefs.setBotAlarmVolume(Number(slider.value)); } catch (e) {}
      try { ChatPanels.previewAlarm(); } catch (e) {}
    };
    sec.appendChild(H.el("div", { class: "dim-row" }, [H.el("div", { class: "dim-label" }, [H.el("span", { text: "Alarm volume" }), valEl]), slider]));
  }

  // ── REP ON THE BOT CARD (H4, J84-5) ─────────────────────────────────────────────────────────────────────────────────
  // REP's one name in this file: `Rep.botCard()` hands plain rows — the bot's own REP settings, the export, the Replace flow,
  // Rebuild with its days and Start fresh (J117) — and this renders them with the panel's own pieces, deciding nothing. A row
  // that needs the page is lent three primitives here, and only these: download a JSON, pick a JSON, confirm (inline, in the
  // card).
  // THE CARD REDRAWS ITSELF (J117, `ddjp_630`). Nothing redrew it when the bot side moved on, so it could read "Starting…", or
  // a fill-back's greyed buttons, until the next lock click. Now the bot side says when its card would read differently
  // (`Room.onBotCardChange`, wired in ui/screens.js) and `refreshRepCard` redraws this REP section ALONE, in place, while the
  // panel is open — the gear's Settings sub-tab — and once more when the panel opens (`QueuePanels._renderGear`): only when the
  // card reads differently from what is drawn, keeping its last message and the prefs lock, and never while a flow runs in it
  // (a redraw would throw its preview away) — then it is owed, and drawn when the flow settles. A redraw writes nothing that
  // raises the signal again (the fifty-seventh signature): asking for the card only notes, on the bot side, what was drawn.
  let _rep = null;   // the REP section as drawn: { sec, box, msg, sig, flows, owed }
  // H6 (J153 (d)): the bot's one line about blocked songs, or null — asked of REP at this one site.
  function _repRoomNote() { try { return Rep.roomNote() || null; } catch (e) { return null; } }
  function _repSection(sec) {
    _rep = null;
    const c = _repCard();
    if (!c) return;
    _rep = { sec: sec, box: null, msg: null, sig: "", flows: 0, owed: false };
    _repDraw(c, "");
  }
  function _repCard() {
    let c = null;
    try { c = (typeof Rep !== "undefined" && Rep.botCard) ? Rep.botCard() : null; } catch (e) { c = null; }
    return c;
  }
  function _repSig(c) { try { return JSON.stringify(c); } catch (e) { return ""; } }
  function _repDraw(c, said) {
    const at = _rep;
    const box = H.el("div", { class: "rep-card" });
    box.appendChild(H.el("div", { class: "set-card-head rep-card-head", text: c.heading || "Reputation" }));
    if (c.note) box.appendChild(H.el("div", { class: "pref-note pref-note-flat", text: c.note }));
    const msg = H.el("div", { class: "pref-note pref-note-flat rep-card-msg" });
    if (said) msg.textContent = said;
    const ui = _repUi(box, msg);
    for (const r of (c.rows || [])) { const el = _repRow(r, ui, msg); if (el) box.appendChild(el); }
    box.appendChild(msg);
    if (at.box && at.box.parentNode === at.sec) at.sec.replaceChild(box, at.box); else at.sec.appendChild(box);
    at.box = box; at.msg = msg; at.sig = _repSig(c); at.owed = false;
  }
  function _repOpen() { try { return H.rightTab() === "gear" && H.gearTab() === "settings"; } catch (e) { return false; } }
  function refreshRepCard() {
    const at = _rep;
    if (!at || !at.box || !_repOpen()) return;
    if (at.flows > 0) { at.owed = true; return; }
    const c = _repCard();
    if (!c) { at.box.remove(); _rep = null; return; }   // the bot side stopped here: no REP section
    if (_repSig(c) === at.sig) { at.owed = false; return; }
    _repDraw(c, at.msg ? at.msg.textContent : "");
    if (H.prefsLocked()) QueuePanels._disableAllControls(at.box);
  }
  // One row: what the bot side said it is, drawn; a change handed back to it; its answer shown when it refuses. A flow (a
  // button, or a span's action — J117's Rebuild) is waited for, and one cancelled says nothing. A FLOW HOLDS THE CARD STILL
  // (J117, `ddjp_630`): a change heard while it runs is owed, and drawn once it settles — unless its own answer redrew the panel.
  function _repRow(r, ui, msg) {
    const after = (res) => { if (res && res.ok === false) msg.textContent = res.why || "That didn't work."; else renderChatSettings(); };
    const flow = (p) => {
      const at = _rep;
      if (at) at.flows++;
      Promise.resolve(p).then((res) => {
        if (at) at.flows--;
        if (!(res && res.ok === false && res.why === "cancelled")) after(res);
        if (at && at === _rep && at.owed && !at.flows) refreshRepCard();
      });
    };
    if (r.kind === "toggle") {
      const cb = H.el("input", { type: "checkbox" });
      cb.checked = r.value === true;
      cb.onchange = () => after(r.set(!!cb.checked));
      return H.el("label", { class: "pref-master-row rep-row" }, [cb, H.el("span", { class: "pref-title", text: r.label })]);
    }
    if (r.kind === "number" || r.kind === "days") {
      const inp = H.el("input", { type: "number", class: "rep-num", min: String(r.min), max: String(r.max), step: "1", value: String(r.value) });
      const kids = [H.el("span", { class: "pref-title", text: r.label }), inp, H.el("span", { class: "muted", text: r.unit || "" })];
      if (r.kind === "number") inp.onchange = () => after(r.set(Number(inp.value)));
      else {
        const go = H.el("button", { class: "mini", text: r.action || r.label });
        if (r.enabled === false) go.disabled = true;
        go.onclick = () => flow(r.run(ui, Number(inp.value)));
        kids.push(go);
      }
      return H.el("div", { class: "rep-row" }, kids);
    }
    if (r.kind === "button") {
      const b = H.el("button", { class: "mini", text: r.label });
      if (r.enabled === false) b.disabled = true;
      b.onclick = () => flow(r.run(ui));
      return H.el("div", { class: "rep-row" }, [b]);
    }
    return null;
  }
  // The three primitives the bot side's flow may ask for. A file that does not parse is handed on as such, for the bot
  // side to refuse; a pick or a confirmation never answered leaves everything as it was.
  function _repUi(box, msg) {
    return {
      download: (name, data) => {
        try {
          const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: "application/json" }));
          const a = H.el("a", { href: url, download: name });
          document.body.appendChild(a); a.click(); a.remove();
          setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) {} }, 10000);
        } catch (e) {}
      },
      pick: () => new Promise((resolve) => {
        const inp = H.el("input", { type: "file", accept: ".json,application/json" });
        inp.setAttribute("style", "display:none");
        inp.onchange = () => {
          const f = inp.files && inp.files[0];
          inp.remove();
          if (!f) { resolve(null); return; }
          const rd = new FileReader();
          rd.onload = () => { let o = null; try { o = JSON.parse(String(rd.result)); } catch (e) { o = { unreadable: true }; } resolve(o); };
          rd.onerror = () => resolve({ unreadable: true });
          rd.readAsText(f);
        };
        inp.addEventListener("cancel", () => { inp.remove(); resolve(null); });
        document.body.appendChild(inp); inp.click();
      }),
      confirm: (lines, o) => new Promise((resolve) => {
        const pv = H.el("div", { class: "rep-preview" + (o && o.other ? " rep-other" : "") });
        for (const l of (lines || [])) pv.appendChild(H.el("div", { text: l }));
        const done = (v) => { pv.remove(); resolve(v); };
        pv.appendChild(H.el("div", { class: "rep-preview-btns" }, [
          H.el("button", { class: "mini", text: "Confirm", onclick: () => done(true) }),
          H.el("button", { class: "mini", text: "Cancel", onclick: () => done(false) })]));
        box.insertBefore(pv, msg);
      }),
    };
  }

  // The background/panel dimness sliders (percent 10..100, per-user). Live preview
  // on drag (CSS var only); commit to ChatPrefs on release. View-only — no DOM
  // rebuild during a drag, no protocol event.
  function _dimRow(label, getPct, varName, commit, range) {
    const valEl = H.el("span", { class: "dim-val", text: getPct() + "%" });
    const lbl = H.el("div", { class: "dim-label" }, [H.el("span", { text: label }), valEl]);
    const slider = H.el("input", {
      type: "range", class: "dim-slider",
      min: String(range.min), max: String(range.max), step: "1",
      value: String(getPct()),
    });
    slider.oninput  = () => { const v = Number(slider.value); valEl.textContent = v + "%"; Player._setDimVar(varName, v); };
    slider.onchange = () => { commit(Number(slider.value)); };
    return H.el("div", { class: "dim-row" }, [lbl, slider]);
  }
  // ONE LOCAL CARD, HEADED LIKE ROOM SETTINGS' (owner-approved canvas, ddjp_465). A local card is local's
  // own `pref-section` with the SAME small heading room settings' groups carry — `set-card-head`, one
  // element in both panels, not a look-alike. A note that sits under no checkbox is flat (not indented).
  function _prefCard(heading) {
    return H.el("div", { class: "pref-section" }, [H.el("div", { class: "set-card-head", text: heading })]);
  }

  function _dimSection() {
    const sec = _prefCard("Appearance");
    sec.appendChild(H.el("div", { class: "pref-note pref-note-flat", text: "How dark the room background and the panels look. Applies to this device only." }));
    sec.appendChild(_dimRow("Background dimness", () => ChatPrefs.bgDim(),   "--bg-dim",   (v) => ChatPrefs.setBgDim(v),   ChatPrefs.DIM_RANGES.bgDim));
    sec.appendChild(_dimRow("Panel dimness",      () => ChatPrefs.panelDim(), "--panel-dim", (v) => ChatPrefs.setPanelDim(v), ChatPrefs.DIM_RANGES.panelDim));
    return sec;
  }
  // ── ROOM EVENTS IN CHAT — ONE CHECKBOX PER KIND (owner rulings ddjp_425, ddjp_427) ────────────
  // The feed's rows sit between chat messages, and which kinds appear is a device choice made ONE KIND
  // AT A TIME — upvotes apart from saves, song starts apart from skips. Allowed as a LOCAL knob because
  // nothing acts on what the feed displays — contrast the activity window below, removed because the
  // People panel IS the basis for the bot's action (`roles.md` §6).
  //
  // EVERYTHING IS READ, NOTHING IS LISTED. The kinds are `Room.FEED_KINDS`' rows in that table's order,
  // each box is labelled in the fold's own words (its `verb`), and each box starts at the kind's
  // `shownByDefault` until this device changes it — so a kind added to the table appears here, named
  // and defaulted, the day it is added. `check-chat-view` PART E extracts these two and runs them.
  function _feedKinds() {
    // The room's kinds, then chat's own (ddjp_430 — the too-long message). Two tables because chat
    // never reaches the room's log; one panel because to a person they are all "things in chat".
    let kinds = {};
    try { kinds = Object.assign({}, Room.FEED_KINDS || {}); } catch (e) { kinds = {}; }
    try { Object.assign(kinds, (typeof Chat !== "undefined" && Chat.EVENT_KINDS) || {}); } catch (e) {}
    return Object.keys(kinds).map((type) => {
      const k = kinds[type] || {};
      const verb = typeof k.verb === "string" && k.verb ? k.verb : type;
      return { type: type, dflt: k.shownByDefault !== false, label: verb.charAt(0).toUpperCase() + verb.slice(1) };
    });
  }
  function _feedSection() {
    const sec = _prefCard("Room events in chat");
    sec.appendChild(H.el("div", { class: "pref-note pref-note-flat", text: "Which room events appear between chat messages, from when you entered the room. Applies to this device only." }));
    for (const k of _feedKinds()) {
      const box = H.el("input", { type: "checkbox", class: "pref-master" });
      let on = k.dflt;
      try { on = ChatPrefs.feedShown(k.type, k.dflt) !== false; } catch (e) { on = k.dflt; }
      box.checked = on;
      box.onchange = () => { try { ChatPrefs.setFeedShown(k.type, box.checked, k.dflt); } catch (e) {} };
      sec.appendChild(H.el("label", { class: "pref-master-row" }, [box, H.el("span", { class: "pref-title", text: k.label })]));
    }
    return sec;
  }

  // ── THE MENTION SOUND (ddjp_431) — on by default at a third of full volume, this device only ─────────
  // A checkbox and a volume slider, borrowing the pref and dim-slider rows beside it. The slider commits
  // on release and plays the chime at the new volume, so the choice is heard rather than guessed.
  // Two chimes, each its own switch and volume (owner rulings ddjp_431, ddjp_432): a mention, and a new DM.
  function _soundRow(sec, o) {
    let on = true, vol = 33;
    try { on = o.get() !== false; vol = o.vol(); } catch (e) {}
    const box = H.el("input", { type: "checkbox", class: "pref-master" });
    box.checked = on;
    box.onchange = () => { try { o.set(box.checked); } catch (e) {} };
    sec.appendChild(H.el("label", { class: "pref-master-row" }, [box, H.el("span", { class: "pref-title", text: o.title })]));
    const valEl = H.el("span", { class: "dim-val", text: vol + "%" });
    const slider = H.el("input", { type: "range", class: "dim-slider", min: "0", max: "100", step: "1", value: String(vol) });
    slider.dataset.kind = o.kind;
    slider.oninput = () => { valEl.textContent = Number(slider.value) + "%"; };
    slider.onchange = () => {
      try { o.setVol(Number(slider.value)); } catch (e) {}
      try { ChatPanels.previewChime(o.kind); } catch (e) {}
    };
    sec.appendChild(H.el("div", { class: "dim-row" }, [H.el("div", { class: "dim-label" }, [H.el("span", { text: o.label }), valEl]), slider]));
  }
  function _soundSection() {
    const sec = _prefCard("Sounds");
    sec.appendChild(H.el("div", { class: "pref-note pref-note-flat", text: "Short chimes, made in the browser. Applies to this device only." }));
    _soundRow(sec, { kind: "mention", title: "Sound when someone mentions you", label: "Mention volume",
      get: () => ChatPrefs.mentionSound(), vol: () => ChatPrefs.mentionVolume(),
      set: (v) => ChatPrefs.setMentionSound(v), setVol: (v) => ChatPrefs.setMentionVolume(v) });
    _soundRow(sec, { kind: "dm", title: "Sound for a new direct message", label: "DM volume",
      get: () => ChatPrefs.dmSound(), vol: () => ChatPrefs.dmVolume(),
      set: (v) => ChatPrefs.setDMSound(v), setVol: (v) => ChatPrefs.setDMVolume(v) });
    return sec;
  }

  // ── WHERE SONGS ARE BLOCKED (J153 (c), the owner's) — THIS DEVICE'S LOOKUPS ─────────────────────────────────────────────
  // A card like the others here, each explanation a note under its row (local settings carry notes, not ⓘ): whether this
  // device looks up where the songs on its screen are blocked (on: his "works out of the box"), a person's own key for each
  // song service that takes one, which lets the device ask that service first, and how long an answer is kept (his 30, 60,
  // 90 or 365 days). All are `ChatPrefs`', this device's and account's, never the room's; the lookups themselves are
  // `MetadataService`'s, which reads these at each one. THE SOURCES, THEIR ORDER AND EACH KEY'S WORDS ARE THE SONG TABLE'S
  // (`core/songs.js`, a row's `regions`): no word here names a service or a source.
  // THE KEY IS NEVER DRAWN: once kept, the card says one is set and offers Remove. A string that is not a key is refused by
  // `ChatPrefs.setApiKey`, and the card says why, once, under that service's key, after its redraw.
  // THE FAVOURITE AND AUTO FALLBACK (J153 (d), the owner's "auto fallback and lets you pick a favorite"; on every device's
  // card, the supervisor's): which source is asked first, per song service that has sources, and whether the others are
  // asked when it does not answer or is down. What is chosen, and what a chosen source that is not ready means, is the song
  // table's one rule (`Songs.regionOrder`) over this device's choices (`ChatPrefs.geoChoices`), the reading the lookup path
  // makes; the card says why when the chosen one is not asked first.
  const _GEO_RECHECK_CHOICES = [["30", "30 days"], ["60", "60 days"], ["90", "90 days"], ["365", "365 days"]];
  let _geoSaid = null;   // { service, text }: a refused key's line, said once
  function _geoSection() {
    const sec = _prefCard("Where songs are blocked");
    sec.appendChild(H.el("div", { class: "pref-note pref-note-flat", text: "Looks up where the songs in My queue, the room queue and your playlists are blocked, and keeps each answer on this device. Applies to this device only." }));
    let on = true, days = 90, sources = [], keyed = [];
    try { on = ChatPrefs.geoLookup() !== false; days = ChatPrefs.geoRecheckDays(); } catch (e) {}
    try { sources = Songs.regionSources(); } catch (e) { sources = []; }
    try { keyed = Songs.services().map((r) => ({ short: r.short, words: Songs.apiKeyOf(r.short) })).filter((k) => k.words); } catch (e) { keyed = []; }
    const box = H.el("input", { type: "checkbox", class: "pref-master" });
    box.checked = on;
    box.onchange = () => { try { ChatPrefs.setGeoLookup(!!box.checked); } catch (e) {} renderChatSettings(); };
    sec.appendChild(H.el("label", { class: "pref-master-row" }, [box, H.el("span", { class: "pref-title", text: "Look up where songs are blocked" })]));
    const order = sources.map((x, i) => (i ? "then " : "") + x.name + (x.key ? ", if you add your own key below" : "")).join("; ");
    sec.appendChild(H.el("div", { class: "pref-note", text: "Each lookup tells the service it asks this device's address and which song." + (order ? " Asked in turn: " + order + "." : "") }));
    for (const k of keyed) {
      const w = k.words;
      let held = "";
      try { held = ChatPrefs.apiKey(k.short); } catch (e) { held = ""; }
      sec.appendChild(H.el("div", { class: "pref-title pref-alarm-head", text: w.label }));
      if (held) {
        const x = H.el("button", { class: "pref-chip-x", text: "\u00D7", title: "Remove", onclick: () => { try { ChatPrefs.setApiKey(k.short, ""); } catch (e) {} _geoSaid = null; renderChatSettings(); } });
        sec.appendChild(H.el("div", { class: "pref-add-row" }, [H.el("span", { class: "pref-chip" }, [H.el("span", { text: "A key is set" }), x])]));
      } else {
        const input = H.el("input", { type: "password", class: "pref-add-input", placeholder: w.placeholder, autocomplete: "off", spellcheck: "false" });
        input.dataset.kind = "apiKey";
        input.dataset.service = k.short;
        const save = () => {
          const v = input.value; input.value = "";
          let kept = false;
          try { kept = ChatPrefs.setApiKey(k.short, v) === true; } catch (e) { kept = false; }
          _geoSaid = (kept || !String(v).trim()) ? null : { service: k.short, text: w.refused };
          renderChatSettings();
        };
        const saveBtn = H.el("button", { class: "pref-add-btn", text: "Save", onclick: save });
        input.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); save(); } };
        sec.appendChild(H.el("div", { class: "pref-add-row" }, [input, saveBtn]));
      }
      if (_geoSaid && _geoSaid.service === k.short) { sec.appendChild(H.el("div", { class: "pref-note pref-note-flat", text: _geoSaid.text })); _geoSaid = null; }
      sec.appendChild(H.el("div", { class: "pref-note pref-note-flat", text: w.note }));
    }
    const shorts = [];
    for (const x of sources) if (shorts.indexOf(x.short) < 0) shorts.push(x.short);
    const nameOf = (id) => { const x = sources.find((y) => y.id === id); return x ? x.name : String(id); };
    for (const sh of shorts) {
      let plan = null, svc = "";
      try { plan = Songs.regionOrder(sh, ChatPrefs.geoChoices(sh)); } catch (e) { plan = null; }
      try { const r = Songs.services().find((y) => y.short === sh); svc = r ? r.name : ""; } catch (e) { svc = ""; }
      const mine = sources.filter((x) => x.short === sh);
      sec.appendChild(H.el("div", { class: "pref-title pref-alarm-head", text: "Favourite source" + (shorts.length > 1 && svc ? " for " + svc : "") }));
      sec.appendChild(_choiceList("geoFavourite-" + sh, mine.map((x) => [x.id, x.name]), plan ? (plan.chosen || plan.favourite) : null,
        (v) => { try { ChatPrefs.setGeoFavourite(sh, v); } catch (e) {} renderChatSettings(); }, true));
      const first = plan && plan.favourite ? nameOf(plan.favourite) : null;
      sec.appendChild(H.el("div", { class: "pref-note pref-note-flat", text: (plan && plan.chosen && !plan.chosenReady)
        ? nameOf(plan.chosen) + " needs your own key on this device: until one is set, " + (first || "the next source") + " is asked first."
        : "Asked first." }));
    }
    let fb = true;
    try { fb = ChatPrefs.geoFallback() !== false; } catch (e) {}
    const fbox = H.el("input", { type: "checkbox", class: "pref-master" });
    fbox.checked = fb;
    fbox.onchange = () => { try { ChatPrefs.setGeoFallback(!!fbox.checked); } catch (e) {} renderChatSettings(); };
    sec.appendChild(H.el("label", { class: "pref-master-row" }, [fbox, H.el("span", { class: "pref-title", text: "Auto fallback" })]));
    // What "down" means is the lookup path's (its two numbers, read, never restated here).
    let downWords = "";
    try {
      const M = (typeof MetadataService !== "undefined") ? MetadataService : null;
      if (M && typeof M.DOWN_AFTER === "number" && typeof M.DOWN_MS === "number") {
        downWords = " A source that fails " + M.DOWN_AFTER + " times in a row is down, and is left alone for " + Math.round(M.DOWN_MS / 60000) + " minutes.";
      }
    } catch (e) { downWords = ""; }
    sec.appendChild(H.el("div", { class: "pref-note pref-note-flat", text: (fb
      ? "When the favourite gives no answer or is down, the others are asked in turn."
      : "Only the favourite is asked. When it gives no answer or is down, nothing is looked up.") + downWords }));
    sec.appendChild(H.el("div", { class: "pref-title pref-alarm-head", text: "Recheck blocked countries after" }));
    sec.appendChild(_choiceList("geoRecheck", _GEO_RECHECK_CHOICES, String(days), (v) => { try { ChatPrefs.setGeoRecheckDays(Number(v)); } catch (e) {} renderChatSettings(); }, true));
    sec.appendChild(H.el("div", { class: "pref-note pref-note-flat", text: "How long an answer is kept before the song is looked up again, whichever service gave it." }));
    return sec;
  }

  // ── THE DEVICE-LOCAL ACTIVITY WINDOW IS GONE (v272) ──────────────────────────────────────
  // `_activityWindowSection` offered "How far back the People tab counts someone as active. This
  // device only — nobody else sees it and nothing in the room depends on it." The second half of
  // that sentence stopped being true the moment a bot could act on `botAfkMs`: the People panel is
  // the surface showing the basis for the bot REMOVING somebody, so a wider local window makes the
  // panel say a person is present while the bot is about to remove them.
  //
  // REMOVED RATHER THAN NARROWED. A knob narrowed until it cannot disagree is a control that does
  // nothing, which this tree files as a visible lie; and a knob that CAN disagree is the collision
  // itself. The window is `botAfkMs` and lives in the room settings panel, where an owner changes
  // it for everyone — including for the bot that acts on it.


  // One settings section. Supports a SHARED host list governed by one or more
  // master toggles: the list is active when ANY toggle is on, and greys only when
  // ALL are off. `cfg.toggles` is an array of { label, on, onToggle }; the legacy
  // single-toggle form (cfg.enabled/onToggle/title) is still accepted and wrapped.
  // Checkbox `.checked`/`.onchange` are set imperatively (el doesn't bind those).
  // Mutations go through ChatPrefs, which notifies onChange -> the panel
  // re-renders, so controls always reflect persisted state.
  function _prefSection(cfg) {
    const sec = _prefCard(cfg.heading);

    // Normalize to a toggle list. Legacy callers pass title/enabled/onToggle.
    const toggles = Array.isArray(cfg.toggles) && cfg.toggles.length
      ? cfg.toggles
      : [{ label: cfg.title, on: cfg.enabled, onToggle: cfg.onToggle }];
    const anyOn = toggles.some(t => !!t.on);   // list active when ANY toggle is on

    for (const t of toggles) {
      const master = H.el("input", { type: "checkbox", class: "pref-master" });
      master.checked = !!t.on;
      master.onchange = () => t.onToggle(master.checked);
      sec.appendChild(H.el("label", { class: "pref-master-row" }, [master, H.el("span", { class: "pref-title", text: t.label })]));
    }
    if (cfg.note) sec.appendChild(H.el("div", { class: "pref-note", text: cfg.note }));

    const hosts = H.el("div", { class: "pref-hosts" + (anyOn ? "" : " pref-disabled") });

    // A LONG LIST READS IN GROUPS (the owner, `ddjp_639`): a default that names its kind is drawn under that kind's heading,
    // the per-host toggles unchanged. The link sites name theirs (`ChatPrefs.linkDefaults`); the image providers name none.
    let group = null;
    for (const d of cfg.defaults) {
      if (d.groupLabel && d.groupLabel !== group) {
        group = d.groupLabel;
        hosts.appendChild(H.el("div", { class: "set-group-label pref-host-group", text: group }));
      }
      const cb = H.el("input", { type: "checkbox" });
      cb.checked = !!d.on;
      cb.disabled = !anyOn;
      cb.onchange = () => cfg.onDefault(d.host, cb.checked);
      hosts.appendChild(H.el("label", { class: "pref-host" }, [cb, H.el("span", { text: d.host })]));
    }

    for (const h of cfg.custom) {
      const x = H.el("button", { class: "pref-chip-x", text: "×", title: "Remove", disabled: !anyOn, onclick: () => cfg.onRemove(h) });
      hosts.appendChild(H.el("span", { class: "pref-chip" }, [H.el("span", { text: h }), x]));
    }

    const input = H.el("input", { type: "text", class: "pref-add-input", placeholder: "add a host, e.g. example.com", disabled: !anyOn });
    const submit = () => { const v = input.value; input.value = ""; if (v) cfg.onAdd(v); };
    const addBtn = H.el("button", { class: "pref-add-btn", text: "Add", disabled: !anyOn, onclick: submit });
    input.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } };
    hosts.appendChild(H.el("div", { class: "pref-add-row" }, [input, addBtn]));

    sec.appendChild(hosts);
    return sec;
  }

  // ────────────────────────────────────────────────────────────────────────────────────────
  // ══ ROOM SETTINGS PANEL
  //
  // Owner-written room dials. Bounds come from the reducer through the feature seam, so the
  // panel cannot offer a value the reducer will refuse.
  // ────────────────────────────────────────────────────────────────────────────────────────

  // ── WHO MAY CHANGE WHICH SETTING, AND HOW IT GETS WRITTEN (J17's missing half) ─────────────
  // The room's `botDelegation` table maps a settings KEY to the weakest rank allowed to REQUEST
  // it. `BotSettings.decide` has always enforced that and `BotSettings.request` has always been
  // able to send one — but NOTHING CALLED IT. The table was configurable and unreachable: an
  // owner could delegate `maxLen` to staff and no staff member had any control that asked.
  //
  // THE PANEL IS REUSED RATHER THAN DUPLICATED. Every row already knows its key, its label, its
  // bounds and its wording; a second delegated-settings panel would be a second copy of all of it,
  // free to drift. So the rows stay exactly as they are and only two things change: WHETHER a row
  // is editable becomes a per-key question, and the WRITE routes to the bot when the person is
  // not the owner.
  //
  // "write"   — I am the owner: `Room.setSettings`, straight to the blob, as before.
  // "request" — I am not, but this key is delegated to a rank I hold: `ddjp.bot.request`, which
  //             the bot re-checks against the same table before authoring anything.
  // null      — neither. The row renders inert, exactly as it does today.
  //
  // THE REQUEST IS NOT A WRITE AND MUST NOT LOOK LIKE ONE. The bot may be offline, may refuse, or
  // may not exist; `_barStatus` says so rather than reporting it applied.
  // THE RULE IS ASKED, NEVER RESTATED — AND TWO GUARDS INSISTED. A first version compared the
  // table and the rank here with `Capabilities.atLeast`; `check-boundaries` rule D and
  // `check-ui-no-permission` both refused it, and they were right twice over. The UI must not
  // decide permission, and this particular decision already HAS an owner: `BotSettings.decide` is
  // the function the BOT runs on an arriving request. Asking it means the panel and the bot cannot
  // disagree about who may change what — the panel offers exactly what the bot would honour,
  // because it is the same function answering.
  //
  // THE VALUE PASSED IS THE CURRENT ONE, and `decide` deliberately does not validate values —
  // `applySettingsEvent` re-validates everything and is TOTAL. So this asks purely "may this
  // person request this key", which is the question.
  function _maySetSetting(key) {
    try {
      if (Actions.describe("room.settings").enabled) return "write";
    } catch (e) { /* not the owner, or unreadable — fall through to the delegated path */ }
    try {
      const s = Room.getSettings() || {};
      const mine = MiddleLayer.myRanks(), myLevel = mine ? mine.transport : null;   // in words: BotSettings' doors read it back (765a)
      const d = BotSettings.decide({ k: key, v: s[key] }, myLevel, s);
      return (d && d.ok) ? "request" : null;
    } catch (e) { return null; }
  }

  // ── STAGED, THEN ONE APPLY (owner rulings, ddjp_446 — main/04-features.md §Room settings panel) ───
  // A row no longer sends anything. It STAGES its change here, and Apply sends every staged key in ONE
  // message: the owner's one `room.settings` (one `ddjp.room.settings`), or a delegated person's one
  // `ddjp.bot.request` carrying them all. Which route is still `_maySetSetting`'s answer, asked per key
  // at Apply — so a rank that moved in between refuses instead of guessing.
  //
  // ANY LOCK DISCARDS, and so does another room: `renderSettings` empties the staged set whenever it
  // finds the panel locked or the room changed. Every lock path ends in a render — the lock button,
  // and `_relockAllPanels`, which every tab switch calls — so there is one rule and no second copy.
  //
  // A row that stays IN PLACE while being typed into (numbers, tables, the background link) stages
  // with `redraw === false`: a full redraw on every change would take the focus out of the next
  // field. Such a row reads the latest value through `_valueNow`, never the one it was drawn with,
  // or two edits in one table would keep only the second.
  //
  // `slot` names the control whose error this change clears — a table cell rather than the table.
  // A value equal to the room's own is UNSTAGED rather than staged: there is nothing to send.
  function _roomId() { try { const c = Room.getCurrent(); return (c && c.spaceId) || null; } catch (e) { return null; } }
  function _discardStaged() { _staged = { room: _roomId(), values: {} }; for (const k in _invalid) delete _invalid[k]; for (const k in _typed) delete _typed[k]; }
  function _valueNow(key) {
    if (Object.prototype.hasOwnProperty.call(_staged.values, key)) return _staged.values[key];
    const d = Room.getSettings() || {};
    return d[key];
  }
  function _stageSetting(key, partial, redraw, slot) {
    if (H.settingsLocked() || _maySetSetting(key) === null) return false;
    if (_staged.room !== _roomId()) _discardStaged();
    const d = Room.getSettings() || {};
    for (const k of Object.keys(partial || {})) {
      if (JSON.stringify(partial[k]) === JSON.stringify(d[k])) delete _staged.values[k];
      else _staged.values[k] = partial[k];
    }
    delete _invalid[slot || key];
    delete _typed[slot || key];
    if (redraw === false) _renderBar(); else renderSettings();
    return true;
  }
  // A typed value that cannot be sent: it is not staged, and Apply waits until it is fixed or locked away.
  // AND THE ROW SHOWS IT WHEREVER IT IS DRAWN AGAIN (`ddjp_670`; the owner's rules, `main/04-features.md` §Room settings panel,
  // *Show advanced options*: the toggle "neither applies nor discards a staged change", and a bad value "keeps Apply blocked
  // while hidden, until it is fixed or locked away"). A row redrawn — "Show advanced options" off and on, or the panel drawn again by another
  // change — read the room's value and drew no red line, while Apply stayed blocked by a value nobody could see. `typed` is
  // what was typed and the red line's words; a number row and a table's cell draw them again until the value is fixed (staged)
  // or locked away (discarded), as the block itself lasts.
  function _markInvalid(slot, key, msg, typed) {
    _invalid[slot] = msg;
    if (typed) _typed[slot] = typed; else delete _typed[slot];
    if (key) delete _staged.values[key];
    _renderBar();
  }
  // A row's input and red line, given back the bad value it holds (`_markInvalid`), if it holds one.
  function _showTyped(slot, input, err) {
    const t = _typed[slot];
    if (!t) return;
    input.value = t.raw;
    err.textContent = t.err;
    err.style.display = "block";
  }

  function _applyStaged() {
    if (H.settingsLocked()) return;
    if (_staged.room !== _roomId()) { _discardStaged(); renderSettings(); return; }
    if (Object.keys(_invalid).length) return;
    const values = Object.assign({}, _staged.values);
    const keys = Object.keys(values);
    if (!keys.length) return;
    // ONE ROUTE FOR THE WHOLE BATCH. An owner writes every key; a delegated person may stage only
    // keys the bot would honour, which never includes `botDelegation` (`decide` refuses it as
    // not-a-setting, and so `_stageSetting` does too). If a rank moved since staging, some keys
    // answer differently now — refuse by name rather than send half, and keep them staged.
    const how = _maySetSetting(keys[0]);
    const off = keys.filter((k) => _maySetSetting(k) !== how || how === null);
    if (off.length) {
      _invalid.__route = "You can no longer change " + off.map(_name).join(", ") + ". Lock the panel to discard.";
      _renderBar();
      return;
    }
    _discardStaged();
    const report = { how: how, sent: values, at: Date.now(), room: _roomId(), state: "sending" };
    _report = report;
    const settled = (sent) => {
      if (_report !== report) return;
      if (sent) {
        report.state = "sent"; report.at = Date.now();
        setTimeout(() => { if (_report === report) renderSettings(); }, SETTLE_MS + 50);
      } else {
        report.state = "failed";
        // Nothing left the machine, so nothing is lost: the changes are staged again — unless the
        // panel was locked or the room left meanwhile, which discards them by the same ruling.
        if (!H.settingsLocked() && _roomId() === report.room) {
          _staged = { room: report.room, values: Object.assign({}, values, _staged.values) };
        }
      }
      renderSettings();
    };
    if (how === "write") {
      // THROUGH THE ADAPTER (J31), which re-checks the owner descriptor. `Room.setSettings` merges the
      // batch onto the full blob and posts ONE event. A refusal RESOLVES `{ok:false}` there and
      // REJECTS here; both end in `settled(false)`, so neither reaches the console unhandled.
      Actions.perform("room.settings", { partial: values })
        .then((r) => settled(!(r && r.ok === false)),
              (e) => { Logger.warn("settings: " + ((e && e.message) || e)); settled(false); });
    } else {
      let cur = null, myLevel = null;
      try { cur = Room.getCurrent(); } catch (e) { cur = null; }
      try { const mine = MiddleLayer.myRanks(); myLevel = mine ? mine.transport : null; } catch (e) { myLevel = null; }   // in words (765a)
      if (!cur || !cur.channels || myLevel === null) { settled(false); return; }
      Promise.resolve(BotSettings.request(cur.channels, myLevel, values))
        .then((r) => settled(!!(r && r.ok)), () => settled(false));
    }
    renderSettings();
  }

  // What the bar says. Staged work first, then the last Apply's OUTCOME — read from the room, not
  // assumed: a key the room did not take is named, and the list follows the room as keys land.
  // A REQUEST IS AN ASK, AND THE WORDING SAYS SO — the bot may be offline, may refuse on rank, or
  // may not exist, so a delegated Apply never reads as done until the room shows it.
  function _barStatus() {
    const bad = Object.keys(_invalid);
    if (bad.length) return _invalid[bad[0]];
    const n = Object.keys(_staged.values).length;
    if (n) return n + (n === 1 ? " change" : " changes") + " waiting. Nothing is sent until Apply.";
    const r = _report;
    if (!r || r.room !== _roomId() || Date.now() - r.at > REPORT_MS) return "";
    if (r.state === "sending") return r.how === "request" ? "Sending your request to the room's bot\u2026" : "Applying\u2026";
    if (r.state === "failed") return "That could not be sent. Your changes are staged again \u2014 try Apply once more.";
    const now = Room.getSettings() || {};
    const missing = Object.keys(r.sent).filter((k) => JSON.stringify(now[k]) !== JSON.stringify(r.sent[k]));
    if (!missing.length) return r.how === "request" ? "The bot applied your changes." : "Applied.";
    if (r.how === "request") {
      return "Asked the room's bot. Still waiting for: " + missing.map(_name).join(", ") + ". It applies them "
        + "only if the bot is running and the room still delegates them to your rank.";
    }
    if (Date.now() - r.at < SETTLE_MS) return "Applying\u2026";
    return "The room did not take: " + missing.map(_name).join(", ") + ".";
  }

  function _renderBar() {
    if (!_bar) return;
    const n = Object.keys(_staged.values).length;
    _bar.apply.textContent = n ? "Apply (" + n + ")" : "Apply";
    _bar.apply.disabled = H.settingsLocked() || !n || Object.keys(_invalid).length > 0;
    _bar.status.textContent = _barStatus();
  }

  // ── THE PANEL'S LAYOUT: SECTIONS, ONE ROW SHAPE, ONE NAME (settings rework, owner-approved) ────
  // Every row has the same parts, in order: its title (from the one name table,
  // `ChatPanels._settingDisplayName`) with an ⓘ right after it holding its sentence and any longer explanation (ddjp_487; a
  // "More" link until `ddjp_702`), then the control. Rows render into whichever SECTION is being built — `_box()` is that
  // section's body, or the panel itself outside one — so the row helpers never learn where they
  // are. Nothing collapses (ddjp_464; see `_section`), with ONE exception, the owner's: the "Show advanced
  // options" toggle (J127, below), which decides whether the advanced rows are drawn at all.
  let _host = null;

  // ── ADVANCED OPTIONS (J127, the owner's) ────────────────────────────────────────────────────
  // How the room keeps everyone in agreement and running smoothly; most people never need to change them.
  // EXACTLY THESE TWELVE, held once, here, and DISPLAY ONLY: no rule reads this list and every one of them
  // applies whether or not it is drawn. While this device's "Show advanced options" is off (the default,
  // remembered per device and per account in `ChatPrefs`) their rows are not drawn, here or in the Bot
  // permissions list; on, they are drawn with an outline in the toggle's colour. So the owner's rule
  // reads: A SETTING IS SHOWN WHEREVER IT HAS AN EFFECT, AND NOWHERE IT HAS NONE — UNLESS IT IS ADVANCED
  // AND THE TOGGLE IS OFF. Driven in every room type, both ways, by `check-settings-rows` PARTs I and J.
  const _ADVANCED = ["minGate", "graceMs", "presendMs", "vouchJitter", "checkpointCooldownMs", "checkpointEvery",
    "vouchTable", "receiptsPerMessage", "checkpointTable", "checkpointRankOffsetMs", "selfWitnessCheckpoint", "repSummaryMs",
    "historySize", "historySummaryEvery"];
  // Read once per render. A preference that cannot be read reads as off, the default.
  function _advancedOn() { try { return ChatPrefs.advancedShown() === true; } catch (e) { return false; } }
  let _advOn = false;   // this render's answer
  let _sec = null;      // the card being built: how many advanced rows it asked for
  // The setting keys drawn under a node (an item of a row, `key:item`, is not a row).
  function _keysDrawn(n, out) {
    out = out || [];
    for (const c of Array.from((n && n.children) || [])) {
      const k = (c && c.getAttribute) ? c.getAttribute("data-key") : null;
      if (k && k.indexOf(":") < 0) out.push(k);
      _keysDrawn(c, out);
    }
    return out;
  }
  // Inside a card outlined whole, its rows' own boxes drop their outline: one line round the card, not two. The class is
  // taken out as a whole token — a pattern would also read `set-adv` inside a longer class name.
  function _unoutline(n) {
    for (const c of Array.from((n && n.children) || [])) {
      const list = (c && typeof c.className === "string") ? c.className.split(/\s+/) : [];
      if (list.indexOf("set-adv") >= 0) c.className = list.filter((x) => x && x !== "set-adv").join(" ");
      _unoutline(c);
    }
  }
  const _box = () => _host || refs.settingsBox;
  const _moreOpen = {};                // which rows show their longer explanation
  const _name = (key) => ChatPanels._settingDisplayName(key);
  // A rank as the set of people it admits. Display only — ui/ compares no rank to anything.
  const _rankUp = (name) => ({
    uncategorized: "Everyone", guest: "Guests and up", player: "Players and up", vip: "VIPs and up",
    staff: "Staff and up", "high-staff": "High staff and up", owner: "Owner only",
  })[name] || (_rankLabel(name) + " and up");

  // The delegation list's grouping — the panel's own sections, so a setting is found where it
  // lives. Presentation only: a key in no group still gets a row under "Other", failing open.
  const _DELEG_GROUPS = [
    ["Room", ["vis", "chat", "bg"]],
    ["DJ queue", ["minDjRank", "songServices", "repeatCooldownMs"]],
    ["Songs", ["maxLen", "minLen", "minGate", "graceMs", "presendMs", "vouchJitter"]],
    ["Blocked songs", ["skipRoads", "skipBlockedForSome", "skipBlockedForSomeRoads", "botBlockedWarn", "botBlockedSkip", "botBlockedStrike",
      "botBlockedFixMs", "botBlockedRoads"]],
    // The panel's two presence cards since ddjp_497, in the panel's order.
    ["DJ presence", ["botQueueRemove", "queueIdleMs", "botQueueChat", "activityQueue",
                        "botQueueWarn", "botPingMs", "botQueueThanks", "botQueueAnnounce"]],
    ["Room presence", ["botAfkMs", "botPresenceChat", "activityPresence", "botPresenceRemove",
                  "botPresenceWarn", "botPresencePingMs", "botPresenceThanks", "botPresenceAnnounce"]],
    ["Backups and history", ["checkpointCooldownMs", "checkpointEvery", "vouchTable", "receiptsPerMessage",
                             "checkpointTable", "checkpointRankOffsetMs", "selfWitnessCheckpoint"]],
    ["Song history", ["historySize", "historySummaryEvery"]],
    ["Reputation", ["repSummaryMs", "repSelfVotes", "repSelfSaves", "repCountryOwnRank", "repCountryOthersRank", "repUnrankedCountries"]],
  ];

  // ONE LIST for every choice among several (ddjp_464): options are [value, text] pairs, and picking the
  // current one does nothing. It lives HERE so no row keeps its own copy.
  // DRAWN THE SAME LOCKED OR NOT (J135, the owner's: "have the settings all shown the same but uneditable even unlocked if no
  // rights to them"; his own settings' style, which replaced his first choice, B). A choice that cannot be changed — locked,
  // or not this person's — is the same list with its radios DISABLED: no click, tap or key reaches them and a screen reader
  // hears them unavailable. The CHOSEN one stays bright: in the room panel the sheet draws a disabled radio itself (a grey
  // ring, the chosen one the accent's ring and dot), because Chromium greys every disabled radio alike — the reason ruling
  // ddjp_483 showed the chosen option's words instead, which this replaces. A value that is none of the options is a list
  // with none chosen; the reducer folds only listed values, so a room does not reach it. check-settings-apply PART M.
  function _choiceList(key, options, current, onPick, editable) {
    const list = H.el("div", { class: "set-choices" + (editable ? "" : " set-off") });
    for (const [val, text] of options) {
      const r = H.el("input", { type: "radio", class: "pref-radio" });
      r.name = "set-" + key;
      r.checked = val === current;
      r.disabled = !editable;
      r.onchange = () => { if (r.checked && val !== current) onPick(val); };
      list.appendChild(H.el("label", { class: "pref-host" }, [r, H.el("span", { text: text })]));   // local's list item
    }
    return list;
  }

  function _section(id, title, summary, build, sub) {
    // FLAT CARDS, LIKE LOCAL SETTINGS (owner-approved canvas, ddjp_464). A group is a card with a small
    // heading and ALWAYS shows its settings — nothing collapses, with one exception, the owner's (J127): the
    // advanced toggle. A sub-group becomes its OWN card at the
    // panel's root, after its parent, so its rows still read in order; a parent's rows after it stay in
    // the parent's card. `summary` described a closed section and has nothing left to describe.
    const card = H.el("div", { class: "set-sec" + (sub ? " set-sub" : ""), "data-section": id }, [
      H.el("div", { class: "set-card-head", text: title }),
    ]);
    refs.settingsBox.appendChild(card);
    const body = H.el("div", { class: "set-sec-body" });
    card.appendChild(body);
    const prev = _host, prevSec = _sec, sec = { adv: 0 };
    _host = body; _sec = sec;
    try { build(); } finally { _host = prev; _sec = prevSec; }
    // A CARD WHOSE ROWS ARE ALL ADVANCED (J127, the owner's) hides whole while the toggle is off — its heading and
    // its introduction with it — and is outlined as a card while it is on. Decided from what the card DREW, so a
    // card's own list of rows is written nowhere but in its build.
    if (sec.adv > 0 && _keysDrawn(body).every((k) => _ADVANCED.indexOf(k) >= 0)) {
      if (!_advOn) refs.settingsBox.removeChild(card);
      else { card.className += " set-adv"; _unoutline(body); }
    }
  }

  // THE TITLE SAYS WHAT IT IS; THE SENTENCE WAITS BEHIND ⓘ (owner ruling, ddjp_487; ⓘ since `ddjp_702`). A row no longer
  // prints its explanation under the title — it is kept on the row, and `_rowMore` shows it with any further detail when
  // the title's ⓘ is tapped. Returns the title line, so a row can put its value there: a number's input, or what a locked
  // row is set to. The title is kept on the row (`_title`, and `_titleHolder`, the row's part that holds it) for the ⓘ.
  function _rowHead(row, key, title, desc, readout) {
    const label = H.el("span", { class: "set-label", text: title });
    const line = H.el("div", { class: "set-title-line" }, [
      label,
      readout ? H.el("span", { class: "set-readout", text: readout }) : null,
    ]);
    row.appendChild(line);
    row._moreDesc = desc || null;
    row._title = label; row._titleHolder = line;
    return line;
  }

  // ⓘ IN PLACE OF "MORE" (`ddjp_702`, the owner's: "then in room settings all the more text buttont ake space maybe it could jsut be
  // a i in circle button next to the title of the element like show advence options i or who can join i"): a small round ⓘ right
  // after the row's title, on the title's line; tapping it shows the same explanation under the title, tapping again hides it
  // (`aria-expanded` says which). Every row that had More has it; a row with nothing to explain has none. A row whose title was not
  // kept (none today) gets it at its end, where More was.
  function _rowMore(row, key, more) {
    more = [row._moreDesc, more].filter(Boolean).join(" ");
    if (!more) return;
    const open = !!_moreOpen[key];
    const title = row._title || null, holder = row._titleHolder || null;
    const btn = H.el("button", { class: "set-more set-info", type: "button", text: "i",
      "aria-label": "About " + ((title && title.textContent) || "this setting"), title: open ? "Hide what this is" : "What this is" });
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    // In a row whose title sits in a <label>, the tap is the ⓘ's alone: it never ticks the label's box.
    btn.onclick = (e) => { if (e && e.preventDefault) e.preventDefault(); _moreOpen[key] = !_moreOpen[key]; renderSettings(); };
    const text = open ? H.el("div", { class: "set-more-text", text: more }) : null;
    const after = (parent, node, ref) => {
      if (parent && typeof parent.insertBefore === "function") parent.insertBefore(node, ref ? ref.nextSibling : null);
      else if (parent) parent.appendChild(node);
    };
    if (title && holder) {
      after(title.parentNode || holder, btn, title);   // on the title's line, right after the title
      if (text) after(row, text, holder);               // the explanation under the title
    } else {
      row.appendChild(btn);
      if (text) row.appendChild(text);
    }
  }

  // A duration in words, beside the number a person types: 600 sec reads "10 min". Empty when the
  // number already says it plainly. `repeatCooldownMs` at 0 is the one value that means "off".
  function _fmtDur(v, unit, key) {
    if (typeof v !== "number" || !isFinite(v)) return "";
    if (key === "repeatCooldownMs" && v === 0) return "any time";   // "Song can replay after · any time" (ddjp_487)
    const mins = (unit === "sec") ? v / 60 : (unit === "min") ? v : null;
    if (mins === null || mins < 1 || (unit === "min" && mins < 60)) return "";
    if (mins < 60) { const m = Math.floor(v / 60), r = Math.round(v % 60); return m + " min" + (r ? " " + r + " s" : ""); }
    const h = Math.floor(mins / 60), rm = Math.round(mins % 60);
    if (h >= 48 && rm === 0 && h % 24 === 0) return (h / 24) + " days";
    return h + " h" + (rm ? " " + rm + " min" : "");
  }

  // LOCKED, BOTH SETTINGS PANELS LOOK THE SAME (the owner's, `main/04-features.md` §Room settings panel): the box takes the
  // classes this device's settings wear — `prefs-body`, and `prefs-locked` while locked — so ONE rule of the sheet, the chat
  // box's own, gives every card of both panels the chat box's darkness while locked (nothing is dimmed: the words and controls
  // are drawn as they are). The box is the app's own (`settings-box`, ui/shell.js) and outlives a render, so its classes are set
  // on every render and its own are kept.
  function _lockedLook(box, locked) {
    const own = String(box.className || "").split(/\s+/).filter((c) => c && c !== "prefs-body" && c !== "prefs-locked");
    box.className = own.concat(["prefs-body"], locked ? ["prefs-locked"] : []).join(" ");
  }

  function renderSettings() {
    if (!refs.settingsBox) return;
    // Note the reader's place BEFORE the box is emptied (ddjp_461) — see `_holdScroll`.
    const restoreScroll = _holdScroll(refs.settingsBox);
    H.clear(refs.settingsBox);
    // ANY LOCK DISCARDS, AND SO DOES ANOTHER ROOM (owner ruling, ddjp_446) — see `_stageSetting`.
    if (H.settingsLocked() || _staged.room !== _roomId()) _discardStaged();
    _bar = null;
    // The bar's slot is emptied with the box: a panel with nothing to change shows no bar, and no gap.
    if (refs.settingsBar) H.clear(refs.settingsBar);
    // Every row reads `s`, so laying the staged values over the room's HERE shows each row — and each
    // section summary — as it will be once applied, and no row has to learn that staging exists.
    const s = Object.assign({}, Room.getSettings() || {}, _staged.values);
    const settingsDesc = Actions.describe("room.settings");
    const isOwner = settingsDesc.enabled;
    // Master lock: the owner must explicitly unlock before any room setting can change.
    // Locked by default and re-locked on every entry to the Room tab (see the tab handler);
    // NO timed auto-relock — it stays as the owner leaves it until they lock or leave the tab.
    // EDITABILITY IS PER-KEY NOW, NOT ONE BOOLEAN. The owner may change everything; a delegated
    // person may change exactly the keys the room's `botDelegation` table grants their rank, and
    // nothing else. `_editableFor` answers that per row, and the master lock still applies to both
    // — a delegated person can fat-finger a dial as easily as an owner can.
    //
    // THE SINGLE `editable` BOOLEAN IS GONE, not merely unused. Every row now asks per key, and
    // leaving the old name in scope would be a second answer to the same question — free to
    // disagree the moment somebody reaches for the shorter one. The row that is genuinely
    // owner-only (`botDelegation`) says so at its call site instead.
    const _editableFor = (key) => _maySetSetting(key) !== null && !H.settingsLocked();
    _advOn = _advancedOn();

    refs.settingsBox.appendChild(H.el("div", { class: "set-panel-title", text: "Room settings" }));
    // ── "SHOW ADVANCED OPTIONS" (J127, the owner's) ──────────────────────────────────────────
    // Under the title, for ANYONE, locked or not: it changes only what this device shows, so neither the lock
    // nor who may change what has any say in it. Not a room setting (no key, no event), and not a collapsible
    // header: a checkbox in local settings' row shape, its explanation behind its ⓘ as every row's is
    // (the owner's words). Flipping it neither applies nor discards a staged change: only a lock or another
    // room discards (`_discardStaged`), and Apply sends what is staged whether its row is drawn or not.
    const advBox = H.el("input", { type: "checkbox", class: "pref-master" });
    advBox.checked = _advOn;
    advBox.onchange = () => { try { ChatPrefs.setAdvancedShown(!!advBox.checked); } catch (e) { /* unreadable: stays off */ } renderSettings(); };
    const advLabel = H.el("span", { class: "set-label", text: "Show advanced options" });
    const advHolder = H.el("label", { class: "pref-master-row" }, [advBox, advLabel]);
    const advRow = H.el("div", { class: "set-adv-toggle" }, [advHolder]);
    advRow._moreDesc = "These keep the room in agreement and running smoothly. Most people never need to change them.";
    advRow._title = advLabel; advRow._titleHolder = advHolder;   // its ⓘ after the title (`ddjp_702`)
    _rowMore(advRow, ":advanced", null);   // ":" — an id no setting key can be
    refs.settingsBox.appendChild(advRow);
    // THE DESCRIPTOR'S OWN REASON, NOT A SENTENCE WRITTEN HERE. "Only the owner can change these"
    // is FALSE on the bot's screen — the bot IS at owner rank, and the reason it may not edit them
    // is that it changes settings only when asked. A hardcoded sentence that contradicts the
    // account reading it is the same defect class as the rank named "Owner" that appoints a bot
    // and the header that called the human owner "Bot": both were wrong words on a correct
    // mechanism, and both reached the owner because nothing reads rendered text.
    if (!isOwner) {
      refs.settingsBox.appendChild(H.el("p", { class: "muted",
        text: settingsDesc.reason || "Only the owner can change these." }));
    }
    // THE BOT'S OWN LINE (J153 (d), the owner's: "at the top of room settings or even log only is ok, i dotn want it in the bot
    // card"): on the bot's tab, what it cannot do about blocked songs, beside the note above. Nothing anywhere else.
    { const geoNote = _repRoomNote(); if (geoNote) refs.settingsBox.appendChild(H.el("p", { class: "muted", text: geoNote })); }

    // ── THE LOCK IS FOR ANYONE WHO CAN CHANGE SOMETHING, NOT JUST THE OWNER ──────────────────
    // `_settingsLocked` starts TRUE and every editable row is gated on it. Rendering the unlock
    // button `if (isOwner)` was correct while the owner was the only person who could change
    // anything — and became a DEAD END the moment delegation shipped: a staff member granted
    // `maxLen` saw the row, could not unlock, and had no way to reach it. The feature was
    // reachable in every layer except the one a person touches.
    //
    // ANYONE WITH AT LEAST ONE CHANGEABLE ROW GETS THE LOCK, which is the same rule the rows
    // themselves use rather than a second one: if `_editableFor` can ever answer true for this
    // person, the lock is theirs to open. Somebody with nothing delegated gets no button, because
    // unlocking would reveal nothing.
    const canChangeSomething = Object.keys(s).some((k) => _maySetSetting(k) !== null)
      || _maySetSetting("chat") !== null;
    // EVERYTHING UNDER THE BAR — the title, Show advanced options, the note, every card — takes the locked look while this lock
    // is shut, and ALWAYS for someone who gets no lock (the owner's: "as if it was locked for those who cant change them"): the
    // cards' black becomes the chat box's darkness; unlocked, solid. The bar, in its own slot, is as it was; Show advanced
    // options still ticks, ⓘ still opens, and Apply still greys itself while locked (`_renderBar`).
    _lockedLook(refs.settingsBox, H.settingsLocked() || !canChangeSomething);
    if (canChangeSomething) {
      const lockBtn = H.el("button", {
        class: "settings-lock" + (H.settingsLocked() ? " locked" : ""),
        text: H.settingsLocked() ? "\uD83D\uDD12 Unlock settings" : "\uD83D\uDD13 Lock settings",
        title: H.settingsLocked() ? "Settings are locked — click to unlock" : "Settings unlocked — click to lock"
      });
      lockBtn.onclick = () => { H.setSettingsLocked(!H.settingsLocked()); renderSettings(); };
      // THE BAR, SPLIT IN TWO (owner ruling, ddjp_446): the lock and Apply, in their own slot ABOVE the
      // scrolling area (ddjp_459), so both stay in view and nothing scrolls behind them. Apply is the
      // only way a room setting leaves.
      const applyBtn = H.el("button", { class: "pref-add-btn settings-apply", text: "Apply" });
      applyBtn.onclick = _applyStaged;
      const status = H.el("div", { class: "set-hint settings-bar-status" });
      // Into its OWN SLOT above the scrolling area (ddjp_459) — never into the box that scrolls.
      refs.settingsBar.appendChild(H.el("div", { class: "settings-bar" }, [lockBtn, applyBtn, status]));
      _bar = { apply: applyBtn, status: status };
      _renderBar();
    }

    // A CHOICE AMONG SEVERAL is a radio list, and ON/OFF is a checkbox with its title — the shapes local
    // settings uses (owner-approved canvas, ddjp_464). Both stage through `_stageSetting`, as the pill
    // buttons did; nothing is sent before Apply.
    const optionRow = (key, label, current, options, onPick, desc, more) => {
      const row = H.el("div", { class: "set-row", "data-key": key });
      _rowHead(row, key, label, desc);
      row.appendChild(_choiceList(key, options, current, onPick, _editableFor(key)));   // the same list locked or not (J135)
      _rowMore(row, key, more);
      _box().appendChild(row);
    };
    const onOff = (key, desc, more) => {
      const cb = H.el("input", { type: "checkbox", class: "pref-master" });
      cb.checked = !!s[key];
      cb.disabled = !_editableFor(key);
      cb.onchange = () => _stageSetting(key, { [key]: !!cb.checked });
      const row = H.el("div", { class: "set-row set-check-row", "data-key": key });
      // Local settings' OWN row: `pref-master-row` and its indented `pref-note` — borrowed, not copied.
      const label = H.el("span", { class: "set-label", text: _name(key) });
      const holder = H.el("label", { class: "pref-master-row" }, [cb, label]);
      row.appendChild(holder);
      row._moreDesc = desc || null;   // behind its ⓘ, like every other row (ddjp_487; ⓘ since `ddjp_702`)
      row._title = label; row._titleHolder = holder;
      _rowMore(row, key, more);
      _box().appendChild(row);
    };
    // AN ADVANCED ROW (J127, the owner's — the list is `_ADVANCED`): not drawn while this device's toggle is off;
    // on, drawn inside ONE box outlined in the toggle's colour, so a table's title and its rank rows share one
    // line. The box BORROWS the card body's rule (`set-sec-body`), so the rows in it keep the borderless look a
    // card gives its rows — the outline is the box's, never a row's (`.set-sec-body > .set-row` drops a row's).
    const adv = (key, build) => {
      if (_ADVANCED.indexOf(key) < 0) { build(); return; }
      if (_sec) _sec.adv++;
      if (!_advOn) return;
      const box = H.el("div", { class: "set-sec-body set-adv" });
      _box().appendChild(box);
      const prev = _host; _host = box;
      try { build(); } finally { _host = prev; }
    };

    const idle = new Set(Room.idleSettings ? Room.idleSettings() : []);
    const live = (k) => !idle.has(k);
    const botHere = (typeof BotRuntime !== "undefined" && BotRuntime.botInRoom) ? !!BotRuntime.botInRoom() : true;
    const ms2 = (ms, per) => (typeof ms === "number") ? Math.round(ms / per) : 0;
    const dur = (v, unit, key) => _fmtDur(v, unit, key) || (v + (unit === "sec" ? " s" : " min"));
    const roads = Array.isArray(s.skipRoads) ? s.skipRoads.length : 0;
    const shared = Object.keys(s.botDelegation || {})
      .filter((k) => typeof s.botDelegation[k] === "string" && s.botDelegation[k] && live(k)).length;

    _section("room", "Room",
      (s.vis === "public" ? "Anyone can join" : "Invite only") + ", main chat " + _rankUp(s.chat)
        + ", " + (s.bg ? "custom background" : "no background"), () => {
      optionRow("vis", _name("vis"), s.vis,
        [["private", "Invite only"], ["public", "Anyone can join"]],
        (v) => _stageSetting("vis", { vis: v }),
        "Invite only rooms need an invite. Open rooms can be joined by anyone who finds them.");
      optionRow("chat", _name("chat"), s.chat,
        [["uncategorized", _rankUp("uncategorized")], ["guest", _rankUp("guest")], ["staff", _rankUp("staff")]],
        (v) => _stageSetting("chat", { chat: v }),
        "Which of the room\u2019s three chats is the main one.");
      _renderBgSettingRow(s, isOwner, _editableFor("bg"));
    });

    const repeatMin = ms2(s.repeatCooldownMs, 60000);
    _section("queue", "DJ queue",
      _rankUp(s.minDjRank) + " can DJ, " + (repeatMin > 0 ? "songs can replay after " + dur(repeatMin, "min") : "songs can replay any time"), () => {
      _renderRankBarRow("minDjRank", s, _editableFor("minDjRank"), "The lowest rank that can join the DJ queue.",
        "Raising it never removes anyone already in the queue. It decides who may join from now on, and "
        + "someone who leaves or drops out is judged by the rule in force when they come back.");
      _renderSongServiceRows(s, _editableFor("songServices"));
      _renderNumberSettingRow("repeatCooldownMs", _name("repeatCooldownMs"), s.repeatCooldownMs, 0, 43200, _editableFor("repeatCooldownMs"),
        "A song that played within this time can\u2019t be queued again. Set 0 to allow repeats.", 60000, "min",
        "Your app refuses a recent repeat when you try to queue it. Skipping a repeat someone queued earlier needs a bot in the room. Very long windows can do less than they look: each app only remembers so much play history, and one that can\u2019t see far enough back blocks nothing rather than guessing.");
    });

    _section("songs", "Songs",
      "Songs count as " + s.minLen + " s to " + dur(s.maxLen, "sec"), () => {
      _renderNumberSettingRow("maxLen", _name("maxLen"), s.maxLen, 10, 86400, _editableFor("maxLen"),
        "A song is never taken as longer than this, so one broken song can\u2019t stall the room.", 1, "sec");
      _renderNumberSettingRow("minLen", _name("minLen"), s.minLen, 5, 20, _editableFor("minLen"),
        "A song is never taken as shorter than this, so nobody can claim a song is short to skip it early.", 1, "sec",
        "Together with Longest a song can play it bounds the length everyone agrees on, so a false length report can\u2019t move a song on early or hold it forever. (CONCEPTS.md \u00a74.2 is where these three song settings are told apart.)");
      _section("fine", "Fine-tuning", "Rarely needs changing", () => {
        adv("minGate", () => _renderNumberSettingRow("minGate", _name("minGate"), s.minGate, 0, 60, _editableFor("minGate"),
          "Even a very short song plays at least this long before the room moves on by itself.", 1000, "sec",
          "Without it, an honest move to the next song and a griefing one would look the same on a very short song. Longer is safer but adds a little silence after very short songs."));
        adv("graceMs", () => _renderNumberSettingRow("graceMs", _name("graceMs"), s.graceMs, 0, 10, _editableFor("graceMs"),
          "A small margin taken off the agreed length, so honest differences in where a song ends don\u2019t hold the room up.", 1000, "sec",
          "It absorbs disagreement about where a song ends, not network delay. Bigger moves on a little sooner; smaller waits for the full length."));
        adv("presendMs", () => _renderNumberSettingRow("presendMs", _name("presendMs"), s.presendMs, 0, 5000, _editableFor("presendMs"),
          "How long your app waits before posting the next song, in case someone else already did.", 1, "ms",
          "Keep this small. It exists so two apps don\u2019t both post the next song at once."));
        // NOT A BACKUP SETTING, whatever its key says: playback, blocked-song reports and length
        // reports all stagger by rank on this step, in every room type — which is why it lives here
        // and is never on an engine's idle list.
        adv("vouchJitter", () => _renderNumberSettingRow("vouchJitter", _name("vouchJitter"), s.vouchJitter, 500, 5000, _editableFor("vouchJitter"),
          "Ranks take turns, strongest first, when posting the next song and reporting songs that won\u2019t play. This is the gap between turns.", 1, "ms",
          "Bigger spreads the work out and avoids duplicates but reacts more slowly; smaller is quicker and chattier. In rooms where everyone keeps backups, it spaces those out too."));
      }, true);
    });

    // -- DEPENDENT ROWS SIT UNDER THEIR SWITCH, INDENTED, AND LEAVE WITH IT (ddjp_495) ---------
    // Declared before the first card that uses them ("Blocked songs", J153): a `const` is not there above its own line.
    // The owner-approved canvas: a row that only means something while a switch is on is drawn
    // under it and is ABSENT while it is off -- the rule `activityPresence` already followed
    // under a switch -- and the switch's place is taken by one plain line saying what
    // happens instead. `s` holds staged values, so this answers before Apply as well as after.
    const under = (build) => {
      const box = H.el("div", { class: "set-deps" });
      _box().appendChild(box);
      const prev = _host; _host = box;
      try { build(); } finally { _host = prev; }
    };
    const insteadLine = (text) => _box().appendChild(H.el("div", { class: "set-notice", text: text }));

    _section("blocked", "Blocked songs", roads + (roads === 1 ? " skip rule" : " skip rules")
        + (s.skipBlockedForSome === true ? ", and songs blocked for some people" : ""), () => {
      _renderSkipRoadsSetting("skipRoads", _name("skipRoads"), s.skipRoads, _editableFor("skipRoads"),
        "When people report that a song won\u2019t play for them, the room skips it as soon as any rule below is met \u2014 unless someone ranked can play it.",
        "Each count means different people. Uncategorized people are never counted, so a crowd of newcomers can\u2019t force a skip. These rules never skip a song someone from Guest up can play (their app reports its length).");
      // SKIP SONGS BLOCKED FOR SOME PEOPLE (J153, the owner's): a switch, with ITS OWN table under it, drawn by the same
      // control as the skip rules above; absent while the switch is off, as every dependent row is.
      onOff("skipBlockedForSome",
        "When this is on, enough ranked people saying they can\u2019t see a song cut it short, even if others can play it. Uncategorized people never count.");
      if (s.skipBlockedForSome === true) {
        under(() => {
          _renderSkipRoadsSetting("skipBlockedForSomeRoads", _name("skipBlockedForSomeRoads"), s.skipBlockedForSomeRoads,
            _editableFor("skipBlockedForSomeRoads"),
            "The room skips a song as soon as any rule below is met, even if others can play it.",
            "Kept apart from the rules above so it can be stricter: here people saying they can\u2019t see a song is enough.");
        });
      } else {
        insteadLine("Songs are skipped only when no one ranked can play them.");
      }
      // THE BOT'S OWN (J153 (d), the owner's): what the bot does with where songs are blocked, on its own lookups — only where
      // the room has a bot, as the queue-place rules (below), since nothing else acts on them. Its fix time is drawn under its
      // strike switch; its minimums, one table for its skips and its strikes, while either is on — absent while both are off,
      // as the room's own table above.
      if (botHere) {
        _box().appendChild(H.el("div", { class: "set-group-label", text: "The bot" }));
        onOff("botBlockedWarn", null,
          "The bot posts one line in the main chat when a song in the room queue is blocked where someone here is: how many people, " +
          "which countries, and what the bot will do. Once per song. It works from its own lookups of where songs are blocked.");
        onOff("botBlockedSkip", null,
          "The bot skips a song as it starts when it is blocked where enough ranked people here are, by the rules below. " +
          "Uncategorized people never count. It works from its own lookups, not from people saying they can\u2019t see it.");
        onOff("botBlockedStrike", null,
          "The bot warns the DJ about a queued song blocked where enough ranked people here are, by the rules below, and strikes it " +
          "when the DJ is next to play if it hasn’t been changed in time. Uncategorized people never count. It works from its own lookups.");
        if (s.botBlockedStrike === true) {
          under(() => {
            _renderNumberSettingRow("botBlockedFixMs", _name("botBlockedFixMs"), s.botBlockedFixMs, 1, 1440, _editableFor("botBlockedFixMs"),
              "How long a DJ has, from the bot’s warning, to change a blocked song. A DJ next to play before then plays it, and " +
              "the bot’s skip, if on, applies as it starts.", 60000, "min");
          });
        }
        if (s.botBlockedSkip === true || s.botBlockedStrike === true) {
          under(() => {
            _renderSkipRoadsSetting("botBlockedRoads", _name("botBlockedRoads"), s.botBlockedRoads, _editableFor("botBlockedRoads"),
              "The bot skips or strikes a song blocked here as soon as any rule below is met, counting ranked people only.",
              "Kept apart from the room\u2019s own rules above: these count the bot\u2019s lookups against people\u2019s countries, not people " +
              "saying they can\u2019t see a song.");
          });
        } else {
          insteadLine("The bot never skips or strikes a song for where it\u2019s blocked.");
        }
      }
    });

    // ── PRESENCE ACTS IN EVERY ROOM; THE QUEUE-PLACE RULES ONLY WITH A BOT ─────────────────────
    // The presence settings are ROOM truth for the People panel's "who is active" list as well as
    // the bot's away rule (`features/room.js`, WHO COUNTS AS ACTIVE), so they act with or without a
    // bot and are always shown. The reply window, the queue-place rules and delegation are the bot's
    // alone — `Room.idleFor` reads the queue pair and only the bot calls it — so they wait for one.
    const afkMin = ms2(s.botAfkMs, 60000), idleMin = ms2(s.queueIdleMs, 60000);
    // AN ODD CHOICE IS SAID, NEVER REFUSED (owner, ddjp_497): both times and both chat switches stay
    // freely configurable, and the DJ card says in amber what a surprising combination will do.
    const warnLine = (text) => _box().appendChild(H.el("div", { class: "set-warn", text: text }));
    // THE BOT'S MESSAGES, THE SAME FOUR ROWS FOR EACH HALF. One builder so the two cards cannot
    // drift into two shapes; the keys differ, the order and the rules do not.
    const botMessages = (warn, ping, thanks, announce, pingText, whenText) => {
      _box().appendChild(H.el("div", { class: "set-group-label", text: "Bot messages" }));
      onOff(warn, null, "The bot posts \u201cAFK check\u201d in the main chat, then waits for an answer. Off: people are removed the moment " + whenText + ", with no message first.");
      if (s[warn] !== false) {
        under(() => {
          _renderNumberSettingRow(ping, _name(ping), s[ping], 15, 3600, _editableFor(ping),
            "After the bot asks someone if they\u2019re still there, how long it waits for an answer.", 1000, "sec");
          onOff(thanks, null, "Posted when a warned person does something in time.");
        });
      } else {
        insteadLine(pingText);
      }
      onOff(announce, null, "Posted in the main chat when the bot removes someone. Off: the removal still happens, without a message.");
    };

    // -- THE QUEUE-PLACE RULES ACT ONLY WITH A BOT -- `Room.idleFor` reads them and only the bot calls it.
    if (botHere) {
      _section("place", "DJ presence", "Away after " + dur(idleMin, "min"), () => {
        onOff("botQueueRemove", null,
          "Off: nobody loses their queue place for being idle, and the bot posts none of the messages below.");
        if (s.botQueueRemove === false) { insteadLine("Nobody loses their queue place for being idle."); return; }
        _renderNumberSettingRow("queueIdleMs", _name("queueIdleMs"), s.queueIdleMs, 1, 1440, _editableFor("queueIdleMs"),
          "How long a queue place is held for someone who has stopped doing anything.", 60000, "min",
          "Keep it shorter than Room presence\u2019s away time: an idle place holds up everyone behind it. Coming back doesn\u2019t restore the place, but a moderator can put someone back.");
        if (s.queueIdleMs > s.botAfkMs) warnLine("A DJ can be marked away while keeping their place.");
        // ALWAYS SHOWN (ddjp_498). It hid when Room presence's actions switch was off, though DJ
        // presence never read that switch: a setting in force that nobody could see.
        // CHAT IS ONE OF ITS TICKS (the owner's change at check 14, ddjp_621) — drawn here, stored as
        // `botQueueChat` as before (see `_renderFlagMapSetting`).
        _renderFlagMapSetting(optionRow, _name("activityQueue"), "activityQueue", s.activityQueue, _editableFor("activityQueue"),
          "Things your player does on its own, like starting the next song, never count. Chat is never stored: the bot only notices that a message arrived, never what it said.",
          { key: "botQueueChat", value: s.botQueueChat, editable: _editableFor("botQueueChat") });
        if (s.botQueueChat === true && s.botPresenceChat !== true) warnLine("A DJ who only chats can be marked away.");
        botMessages("botQueueWarn", "botPingMs", "botQueueThanks", "botQueueAnnounce",
          "Idle DJs are removed after " + dur(idleMin, "min") + ", with no warning.", "their time runs out");
      }, true);
    }
    // -- PRESENCE ACTS IN EVERY ROOM; REMOVING PEOPLE FROM ITS CHAT ONLY WITH A BOT ---------------
    // The presence settings are ROOM truth for the People panel's "who is active" list as well as
    // the bot's away rule (`features/room.js`, WHO COUNTS AS ACTIVE), so they act with or without a
    // bot and are always shown -- and they STAY when removal is off, because People still reads them.
    _section("presence", "Room presence", "Away after " + dur(afkMin, "min"), () => {
      _renderNumberSettingRow("botAfkMs", _name("botAfkMs"), s.botAfkMs, 1, 1440, _editableFor("botAfkMs"),
        "After this long without activity, someone no longer counts as active in People, and a bot treats them as away.", 60000, "min",
        "This measures what people do, not whether they\u2019re watching. Someone quietly listening for an hour counts as away.");
      _renderFlagMapSetting(optionRow, _name("activityPresence"), "activityPresence", s.activityPresence, _editableFor("activityPresence"),
        "Being listed as present costs the room nothing, so this is usually more generous than the queue list. People counts the chat you can see. Chat is never stored: a bot only notices that a message arrived, never what it said.",
        { key: "botPresenceChat", value: s.botPresenceChat, editable: _editableFor("botPresenceChat") });
      if (botHere) {
        onOff("botPresenceRemove", null,
          "Off: nobody is removed from the presence chat. People still shows who is away, using the time above.");
        if (s.botPresenceRemove === false) {
          insteadLine("Nobody is removed from the presence chat. People still marks someone away after " + dur(afkMin, "min") + ".");
        } else {
          botMessages("botPresenceWarn", "botPresencePingMs", "botPresenceThanks", "botPresenceAnnounce",
            "Away people are removed from the presence chat after " + dur(afkMin, "min") + ", with no warning.", "they count as away");
        }
      } else {
        _box().appendChild(H.el("div", { class: "set-notice",
          text: "DJ presence, removing people who are away, and who can ask the bot for changes, appear here when a bot is in the room." }));
      }
    }, true);
    const gapMin = ms2(s.checkpointCooldownMs, 60000);
    _section("backups", "Backups and history",
      "A summary every " + dur(gapMin, "min") + " or " + s.checkpointEvery + " actions", () => {
      _renderSettingNote(null, live("vouchTable")
        ? "Everyone keeps small backups so the room can rebuild anything that gets deleted, and saves summaries so old history can be cleared. These settings change who does this and when, never what happened."
        : "The bot saves a summary of the room on this schedule, so old history can be cleared.");
      adv("checkpointCooldownMs", () => _renderNumberSettingRow("checkpointCooldownMs", _name("checkpointCooldownMs"), s.checkpointCooldownMs, 0, 1440, _editableFor("checkpointCooldownMs"),
        "The shortest time between two summaries of the room.", 60000, "min",
        "Applies to everyone, the owner included. Lower clears old history sooner; higher means less traffic."));
      adv("checkpointEvery", () => _renderNumberSettingRow("checkpointEvery", _name("checkpointEvery"), s.checkpointEvery, 5, 1000, _editableFor("checkpointEvery"),
        "A summary is also due after this many actions, even if the gap hasn\u2019t passed.", 1, "actions",
        "The gap covers quiet rooms; this covers busy ones."));
      if (live("vouchTable") || live("receiptsPerMessage")) {
        _section("keep", "Who keeps backups", "How many people must hold each backup", () => {
          if (live("vouchTable")) {
            adv("vouchTable", () => _renderTableSetting(_name("vouchTable"), "vouchTable", s.vouchTable, _editableFor("vouchTable"), true,
              "For each rank, how many people at that rank or higher must hold a backup before an event is safe.",
              "Nobody backs up their own events, so a rank needs one more person present than its number. Leave a rank blank if it should never be enough on its own, and tick Always helps so it still pitches in. The owner\u2019s own events always count as backed up: only they can delete them, and they always have them."));
          }
          if (live("receiptsPerMessage")) {
            adv("receiptsPerMessage", () => _renderNumberSettingRow("receiptsPerMessage", _name("receiptsPerMessage"), s.receiptsPerMessage, 10, 50, _editableFor("receiptsPerMessage"),
              "How many backups travel with each message.", 1, "per message",
              "More spreads history faster, but too many makes a message too big to send. 10 fits comfortably."));
          }
        }, true);
      }
      if (live("checkpointTable") || live("checkpointRankOffsetMs") || live("selfWitnessCheckpoint")) {
        _section("standin", "Standing in for the owner", "When the owner is away", () => {
          if (live("checkpointTable")) {
            adv("checkpointTable", () => _renderTableSetting(_name("checkpointTable"), "checkpointTable", s.checkpointTable, _editableFor("checkpointTable"), false,
              "When the owner is away, how many people at each rank must produce matching summaries to stand in for the owner\u2019s.",
              "They have to agree with each other and line up with the last summary, or none of them is used. The people it takes are ones you promoted, so this is a number about how far you trust your own staff together. Higher is safer and harder to reach; blank means that rank can never stand in.",
              "This also decides when old history is deleted: once a summary is trusted, the history under it is cleared."));
          }
          if (live("checkpointRankOffsetMs")) {
            adv("checkpointRankOffsetMs", () => _renderNumberSettingRow("checkpointRankOffsetMs", _name("checkpointRankOffsetMs"), s.checkpointRankOffsetMs, 0, 120, _editableFor("checkpointRankOffsetMs"),
              "The owner saves first. Each rank below waits this much longer, so only one summary gets sent.", 1000, "sec",
              "Give it long enough for the owner\u2019s summary to arrive. A few seconds is usually right."));
          }
          if (live("selfWitnessCheckpoint")) {
            adv("selfWitnessCheckpoint", () => onOff("selfWitnessCheckpoint", "Lets someone save a summary when they personally hold every backup for that stretch.",
              "Useful in a quiet room, and safe because they could rebuild everything themselves."));
          }
        }, true);
      }
    });

    // -- SONG HISTORY (the owner's, `consensus/history-rules.md` §12) -- the room's window, and, with a bot, the songs in one of
    // its summaries on the song history channel (without one that row acts on nothing, as REP's). Both advanced (his words: "all
    // these settings are advenced"), so with the toggle off the card is not drawn. Its own card, not "Backups and history"'s:
    // that card's "summary" is a save point, and the bot's history summaries are another thing.
    _section("songhistory", "Song history", "Keeps the newest " + s.historySize + " songs", () => {
      adv("historySize", () => _renderNumberSettingRow("historySize", _name("historySize"), s.historySize, 500, 5000, _editableFor("historySize"),
        "How many songs History keeps, and how far back a device reads the room\u2019s past songs.", 1, "songs",
        "Fewer means less to read when someone opens the room. A song played longer ago than this is not known to the replay rule."));
      if (botHere) {
        adv("historySummaryEvery", () => _renderNumberSettingRow("historySummaryEvery", _name("historySummaryEvery"), s.historySummaryEvery, 5, 100, _editableFor("historySummaryEvery"),
          "How many finished songs the bot puts in one summary of song history.", 1, "songs",
          "Devices read the bot\u2019s summaries before anything else, so opening the room asks Matrix much less."));
      }
    });

    // -- REPUTATION (J84, the owner's ruling 23) -- only with a bot: the bot sends REP, so without one these act on nothing.
    // Rows for REP's room settings and nothing else: what REP does with them is REP's pieces' (ruling 21).
    if (botHere) {
      // The header says the interval REP uses: a room set below the row's least is read as it (`_ROW_LEAST`, the owner, ddjp_644).
      const repMin = Math.max(ms2(s.repSummaryMs, 60000), _ROW_LEAST.repSummaryMs);
      _section("rep", "Reputation", "A summary every " + dur(repMin, "min"), () => {
        adv("repSummaryMs", () => _renderNumberSettingRow("repSummaryMs", _name("repSummaryMs"), s.repSummaryMs, 30, 1440, _editableFor("repSummaryMs"),
          "How often the bot sends everyone\u2019s REP, at least every 30 min. Devices look back twice this long for the latest one.", 60000, "min",
          "Shorter gets a newly opened device its numbers sooner; longer means fewer messages."));
        onOff("repSelfVotes", null,
          "A DJ\u2019s vote on their own song counts in their REP, as a vote given and a vote received. Songs\u2019 vote counts never change.");
        onOff("repSelfSaves", null,
          "A DJ\u2019s save of their own song counts, as a save given and a save received. Songs\u2019 save counts never change.");
        // THE COUNTRIES (J153 (b)): people set theirs with the bot's `!setcountry`, and it rides on REP's messages.
        _renderRankBarRow("repCountryOwnRank", s, _editableFor("repCountryOwnRank"), "The lowest rank that can set their own country with !setcountry.",
          "Countries are public: they travel with REP, and one already sent stays in the room's history. Someone else can still set yours.");
        _renderRankBarRow("repCountryOthersRank", s, _editableFor("repCountryOthersRank"), "The rank needed to set someone else\u2019s country with !setcountry @user.",
          "Clearing someone else\u2019s, with !setcountry @user none, needs the same rank.");
        onOff("repUnrankedCountries", null,
          "When this is off, unranked people\u2019s countries are left out of REP, so nobody else sees them.");
      }, true);
    }

    if (botHere) {
      _section("perms", "Bot permissions",
        shared === 0 ? "Only the owner can change settings" : (shared + (shared === 1 ? " setting shared" : " settings shared")), () => {
        _renderDelegationSetting("Who can ask the bot to change settings", "botDelegation", s.botDelegation, isOwner && !H.settingsLocked(),
          "Choose the lowest rank that can ask the bot to change each setting. Anything left as Owner only stays with the owner. This list itself can never be shared: whoever could change it could give themselves everything else.",
          Array.from(idle), { keys: _ADVANCED, shown: _advOn }, isOwner);   // its advanced rows follow the same toggle (J127)
      });
    }

    restoreScroll();
  }

  // ── THE DELEGATION TABLE (J17) ─────────────────────────────────────────────────────────────
  // A map control rather than a per-rank one, because `botDelegation` is keyed by SETTING. Both
  // halves are read from `SETTING_RANGES` — the key domain from the entry's own `keys()` and the
  // rank vocabulary from its `values` — rather than restated here. That is the whole reason the
  // key got a row: a key with no row leaves the panel with no bounds to read and forces it to
  // restate the vocabulary, which is the `chat` drift `roles.md` §Confusables already flags.
  //
  // `botDelegation` NEVER APPEARS IN ITS OWN LIST, and the panel does not have to remember that:
  // the domain it iterates is the reducer's, and the reducer's excludes it structurally. A panel
  // filtering it out by name would be a second copy of the rule, free to disagree.
  // Collapsed by default — see the shape decision inside. Module-level so the disclosure
  // survives the re-render that toggling it causes.
  let _delegationOpen = false;

  // ── A BOOLEAN MAP CONTROL ─────────────────────────────────────────────────────────────────
  // One checkbox per group (ddjp_464), like local settings' host list — see the note inside.
  //
  // THE DOMAIN COMES FROM THE REDUCER, through the feature layer — `check-boundaries` rule D
  // forbids `ui/` naming `StateDeriver` at all. So a group added to `ACTIVITY_GROUPS` grows a row
  // here with no edit, and a group removed loses one.
  //
  // WRITES THE WHOLE MAP, never one key. The blob is last-write-wins and the reducer accepts a
  // flag map WHOLE or refuses it whole, so posting a single-key object would mean the map became
  // that one key and every other group silently reverted to absent — which reads as false.
  //
  // CHAT, THE LIST'S LAST TICK (the owner's change at check 14, ddjp_621). `chat` is `{ key, value, editable }`
  // for that side's chat switch (`botQueueChat`, `botPresenceChat`), which had a row of its own. A UI MERGE
  // ONLY: the tick stages that ONE boolean key, exactly as its row did, and never the map — statederiver
  // keeps chat apart from ACTIVITY_GROUPS (chat reaches the timers through raw listeners, never the fold),
  // so it stays its own key, and no room's stored settings change. It keeps its own delegation, too.
  function _renderFlagMapSetting(optionRow, label, key, value, editable, note, chat) {
    const entry = (Room.getSettingRanges() || {})[key];
    if (!entry || !Array.isArray(entry.keys)) return;
    const cur = (value && typeof value === "object" && !Array.isArray(value)) ? value : {};
    // A CHECKBOX LIST, one per group, like local settings' list of image hosts (ddjp_464). It was a row of
    // "Counts | Doesn't" buttons per group. Each tick stages the whole map, as each button did; whether it
    // may be changed is this map's own answer (`editable`), not a per-group key that no rule knows.
    const head = H.el("div", { class: "set-row", "data-key": key });
    _rowHead(head, key, label, note);
    const list = H.el("div", { class: "set-choices" + (editable ? "" : " set-off") });
    for (const g of entry.keys) {
      const cb = H.el("input", { type: "checkbox" });
      cb.checked = cur[g] === true;
      cb.disabled = !editable;
      cb.onchange = () => {
        const next = {};
        for (const k of entry.keys) next[k] = (k === g) ? !!cb.checked : (cur[k] === true);
        const patch = {}; patch[key] = next;
        _stageSetting(key, patch);
      };
      list.appendChild(H.el("label", { class: "pref-host", "data-key": key + ":" + g }, [cb, H.el("span", { text: H.activityGroupName(g, "long") })]));
    }
    if (chat && chat.key) {
      const cb = H.el("input", { type: "checkbox" });
      cb.checked = chat.value === true;
      cb.disabled = !chat.editable;
      cb.onchange = () => _stageSetting(chat.key, { [chat.key]: !!cb.checked });
      list.appendChild(H.el("label", { class: "pref-host", "data-key": chat.key + ":tick" }, [cb, H.el("span", { text: "Sending a chat message" })]));
    }
    head.appendChild(list);
    _rowMore(head, key, null); _box().appendChild(head);
  }

  function _renderDelegationSetting(label, key, value, editable, note, hidden, advanced, owner) {
    // Bounds through the FEATURE LAYER (`Room.getSettingRanges`), never the reducer: rule D.
    const entry = (Room.getSettingRanges() || {})[key];
    if (!entry || !Array.isArray(entry.keys)) return;
    const domain = entry.keys;
    const names = entry.values;
    // Settings this room's engine never acts on are not LISTED — offering to delegate a control that
    // changes nothing is the inert control the panel no longer shows. They stay in the MAP: the write
    // below rebuilds it from the whole domain, so a delegation this room does not list survives.
    const skip = new Set(Array.isArray(hidden) ? hidden : []);
    // THE ADVANCED ROWS FOLLOW THE PANEL'S TOGGLE (J127, the owner's). `advanced` is `{ keys, shown }`, handed in
    // so this function names nothing outside itself. Hidden, they leave the LIST — a group left with no rows takes
    // its label with it — and stay in the MAP like the idle ones above; shown, each row carries the outline. The
    // SUMMARY LINE below counts and names them either way (the owner's): a delegation in force is not hidden by a
    // display choice. No `advanced` handed in: every row is drawn, none outlined.
    const advKeys = (advanced && Array.isArray(advanced.keys)) ? advanced.keys : [];
    const unlisted = (k) => skip.has(k) || (!!advanced && advanced.shown !== true && advKeys.indexOf(k) >= 0);
    // `cur` is declared BEFORE it is read. v288's first bug was a temporal-dead-zone read of it that
    // threw on every render and killed everything after `renderSettings` in `enterMainScreen`.
    const cur = (value && typeof value === "object") ? value : {};
    const wrap = H.el("div", { class: "set-row setting-delegation", "data-key": key });
    _rowHead(wrap, key, label, note);
    const set = Object.keys(cur).filter((k) => typeof cur[k] === "string" && cur[k] && !skip.has(k));
    // READ BY PEOPLE WHO ARE NOT THE OWNER, so it never tells them "only you". The words follow WHO is reading, never the lock
    // (J135): the owner's line was the other one while locked, a line longer, so the row moved when the panel unlocked.
    const listed = set.map((k) => _name(k)).join(", ");
    wrap.appendChild(H.el("div", { class: "muted", text: set.length
      ? set.length + (set.length === 1 ? " setting is" : " settings are") + " shared: " + listed
      : (owner ? "Nothing is shared. Only you can change these settings."
               : "Nothing is shared \u2014 only the room's owner can change these settings.") }));
    // Collapsed by default: nothing is delegated in almost every room, so the honest default view is
    // the one line above rather than a list of every setting reading "Owner only".
    const toggle = H.el("button", { class: "set-opt", text: _delegationOpen ? "Hide the list"
      : (owner ? "Choose what others can ask for" : "See what others can ask for") });
    toggle.onclick = () => { _delegationOpen = !_delegationOpen; renderSettings(); };
    wrap.appendChild(H.el("div", { class: "set-opts" }, [toggle]));
    if (_delegationOpen) {
      const placed = new Set();
      const groups = _DELEG_GROUPS.map((g) => [g[0], g[1].filter((k) => domain.indexOf(k) >= 0 && !unlisted(k))]);
      for (const g of groups) g[1].forEach((k) => placed.add(k));
      const rest = domain.filter((k) => !placed.has(k) && !unlisted(k));
      if (rest.length) groups.push(["Other", rest]);
      for (const g of groups) {
        if (!g[1].length) continue;
        wrap.appendChild(H.el("div", { class: "set-group-label", text: g[0] }));
        for (const k of g[1]) {
          const row = H.el("div", { class: "dim-row delegation-row" + (advKeys.indexOf(k) >= 0 ? " set-adv" : "") });
          row.appendChild(H.el("span", { class: "dim-label delegation-key", text: _name(k) }));
          const sel = H.el("select", { class: "rank-select delegation-rank" });
          sel.setAttribute("aria-label", _name(k) + ": who can ask");
          // "Owner only" is the ABSENCE of a row, not a rank — and it says OWNER, because people who
          // are not the owner read this list too. `owner` itself is skipped: delegating to the owner
          // would mean exactly what "Owner only" already means.
          sel.appendChild(H.el("option", { value: "", text: "Owner only" }));
          for (const n of names) {
            if (n === "owner") continue;
            sel.appendChild(H.el("option", { value: n, text: _rankUp(n) }));
          }
          sel.value = (typeof cur[k] === "string") ? cur[k] : "";
          sel.disabled = !editable;
          sel.onchange = () => {
            // WHOLE-OR-NOTHING over the WHOLE domain, unlisted keys included, so a removal can be
            // expressed and a delegation this room does not list is kept rather than dropped.
            const next = {};
            for (const kk of domain) {
              const v = (kk === k) ? sel.value : cur[kk];
              if (typeof v === "string" && v) next[kk] = v;
            }
            // OWNER-ONLY, AND STILL NEVER A REQUEST. It stages like every row now (ddjp_446), and the
            // delegable path still cannot carry the one control that widens delegation: a non-owner's
            // `_maySetSetting("botDelegation")` is null (`decide` refuses it as not-a-setting), so it
            // can neither be staged nor sent, and the bot refuses it again on arrival.
            _stageSetting("botDelegation", { botDelegation: next });
          };
          row.appendChild(sel);
          wrap.appendChild(row);
        }
      }
    }
    // `_box()` — the section body while one renders. Never `refs.settingsBody`, a name that has
    // never existed and once threw here, silently skipping seven renders downstream.
    _rowMore(wrap, key, null); _box().appendChild(wrap);
  }

  // ── THE ROOM'S SONG SERVICES (`ddjp_716`, the owner's) ── one Off/On row per service a room must turn on, right under "Who can
  // DJ" and the same shape: the services are the reducer's own domain (`Room.getSettingRanges().songServices.keys`, derived from
  // the song table), each row's name and ⓘ text are its row's in `core/songs.js` — so a new service brings its row here with no
  // edit to this file. Off unless the room's `songServices` turns it on; the whole map is staged, as the fold takes it whole.
  function _renderSongServiceRows(s, editable) {
    const r = (Room.getSettingRanges ? (Room.getSettingRanges().songServices || null) : null);
    const keys = (r && Array.isArray(r.keys)) ? r.keys : [];
    const cur = (s && s.songServices && typeof s.songServices === "object") ? s.songServices : {};
    let rows = [];
    try { rows = Songs.services(); } catch (e) { rows = []; }
    for (const short of keys) {
      const svc = rows.find((x) => x.short === short) || { short: short, name: short, allowInfo: null };
      const key = "songServices." + short;
      const row = H.el("div", { class: "set-row", "data-key": "songServices", "data-service": short });   // the key, as every row names it
      _rowHead(row, key, svc.name + " songs", svc.allowInfo || null);
      row.appendChild(_choiceList(key, [["off", "Off"], ["on", "On"]], cur[short] === true ? "on" : "off",
        (v) => _stageSetting("songServices", { songServices: Object.assign({}, cur, { [short]: v === "on" }) }), editable));
      _rowMore(row, key, null);
      _box().appendChild(row);
    }
  }

  // ── WHO MAY JOIN THE DJ QUEUE (J07) ──────────────────────────────────────────────────────────
  // A rank row, and the OPTIONS ARE DERIVED FROM THE REDUCER'S OWN TABLE rather than written here.
  // `Room.getSettingRanges().minDjRank.values` is the vocabulary the fold will accept, so the panel
  // cannot offer a rank the reducer refuses — the same relationship every number row already has
  // with its bounds, and the reason this key's validation was put in that table at all.
  //
  // Contrast `Main chat` a few lines above, whose three values ARE written in this file and again
  // in the reducer. That is the older shape and the drift this row exists not to repeat; it is left
  // alone here because changing it is not this job.
  //
  // The label is a DISPLAY form of the rank NAME — ui/ compares no rank to a number, so there is
  // nothing here for check-boundaries rule H to catch. It reuses `_rankUp`, the helper every rank
  // choice in this panel uses; a second copy of that transform is exactly the
  // duplication this row is otherwise built to avoid.
  // ONE BUILDER FOR EVERY RANK BAR (J153 (b)): `minDjRank`'s row, and the two who-can-set-a-country rows, which have its shape.
  function _renderRankBarRow(key, s, editable, desc, more) {
    // The options are DERIVED from the reducer's own table, so the panel cannot offer a rank the
    // fold refuses; the labels are display forms of the rank NAMES (ui/ compares no rank).
    const r = (Room.getSettingRanges ? (Room.getSettingRanges()[key] || null) : null);
    const values = (r && Array.isArray(r.values)) ? r.values : [];
    const cur = (s && typeof s[key] === "string") ? s[key] : null;
    const row = H.el("div", { class: "set-row", "data-key": key });
    const line = _rowHead(row, key, _name(key), desc);
    if (!values.length) {
      // No options to list at all — the only case the shared builder cannot cover.
      line.appendChild(H.el("div", { class: "set-value", text: cur ? _rankUp(cur) : "\u2014" }));
    } else {
      // The same list as every choice (ddjp_464), drawn the same whether or not it can be changed (J135).
      row.appendChild(_choiceList(key, values.map((v) => [v, _rankUp(v)]), cur,
        (name) => _stageSetting(key, { [key]: name }), editable));
    }
    _rowMore(row, key, more);
    _box().appendChild(row);
  }

  // A plain explanatory row: an optional bold heading plus body text. Used to introduce a group of
  // settings once, instead of repeating the same context in every row's hint.
  function _renderSettingNote(heading, text) {
    // A section's short introduction — said once, rather than repeated in every row.
    const row = H.el("div", { class: "set-intro" });
    if (heading) row.appendChild(H.el("div", { class: "set-label", text: heading }));
    row.appendChild(H.el("div", { class: "set-desc", text: text }));
    _box().appendChild(row);
  }

  // ── The two per-rank TABLES. Editing any row posts the WHOLE table, because the reducer accepts
  // a table only if it is COMPLETE and well-formed — that all-or-nothing rule is what stops a room
  // ending up half on a new policy and half on the old one. A BLANK count means "never": that rank
  // can never satisfy on its own (it can still help via the always toggle).
  // ONE ROW PER LADDER RUNG, asked for rather than written down. This was six hand-written labels
  // against a seven-rung ladder — guest missing, uncategorized wrongly editable — and since an edit
  // posts the whole table, six values went into seven slots and the last landed on the wrong rung.
  // Capabilities owns the row set and the edit so the count cannot drift from the ladder again, and
  // so a guard can RUN the rule instead of only reading it (check-settings-rows).
  const _rankRows = () => Room.getSettingRows();
  const _rankLabel = (name) => name.replace(/(^|-)([a-z])/g, (m, d, c) => (d ? "-" : "") + c.toUpperCase());

  function _renderTableSetting(title, key, table, editable, withAlways, hint, more, warn) {
    const head = H.el("div", { class: "set-row", "data-key": key });
    _rowHead(head, key, title, hint);
    if (warn) head.appendChild(H.el("div", { class: "set-warn", text: warn }));
    _rowMore(head, key, more);
    _box().appendChild(head);
    const rows = Array.isArray(table) ? table : [];
    const specs = _rankRows();
    // BOUNDS COME FROM THE REDUCER'S TABLE (J62), as the number rows' do.
    const lim = (Room.getSettingRanges ? (Room.getSettingRanges()[key] || null) : null);
    for (let i = 0; i < specs.length; i++) {
      const cur = rows[i] || {};
      const row = H.el("div", { class: "set-row set-rank-row" });
      const rankName = _rankLabel(specs[i].name);
      row.appendChild(H.el("span", { class: "set-rank-name", text: rankName }));
      // A locked rung is shown READ-ONLY even to the owner: uncategorized is a structural rule, not a
      // preference, and is displayed so the rule is visible instead of merely absent. Every other rung draws its box locked or
      // not (J135), disabled when this person cannot change the table now.
      if (!specs[i].editable) {
        const txt = (typeof cur.enough === "number") ? String(cur.enough) : "never";
        const extra = (withAlways && cur.always) ? ", always helps" : "";
        row.appendChild(H.el("span", { class: "set-value", text: txt + extra }));
        _box().appendChild(row);
        continue;
      }
      const input = H.el("input", { type: "number", class: "uq-input", value: (typeof cur.enough === "number") ? String(cur.enough) : "" });
      input.disabled = !editable;
      input.setAttribute("aria-label", rankName + ": people needed");
      if (lim) { input.min = String(lim.enoughMin); input.max = String(lim.enoughMax); }
      input.placeholder = "never";
      const controls = [input];
      let always = null;
      if (withAlways) {
        always = H.el("input", { type: "checkbox" });
        always.checked = (cur.always === true);
        always.disabled = !editable;
        controls.push(H.el("label", { class: "set-hint", style: "display:flex;align-items:center;gap:4px;" },
          [always, H.el("span", { text: "Always helps" })]));
      }
      const err = H.el("div", { class: "set-hint", style: "color:#ff6b6b;display:none;" });
      // STAGED ON CHANGE, no Set button (ddjp_446). The table is read FRESH through `_valueNow`,
      // not from `rows`, which is what this table looked like when it was drawn: a second edit
      // before Apply must build on the first, or the first is silently lost.
      const slot = key + ":" + i;
      _showTyped(slot, input, err);   // a bad value typed here, drawn again with its red line (`ddjp_670`)
      const stageRow = () => {
        const rawVal = String(input.value).trim();
        const n = (rawVal === "") ? null : Math.round(Number(rawVal));
        if (n !== null && (!isFinite(n) || (lim && (n < lim.enoughMin || n > lim.enoughMax)))) {
          err.textContent = lim ? ("Enter " + lim.enoughMin + "-" + lim.enoughMax + ", or leave blank for never.")
                                : "Enter a whole number, or leave blank for never.";
          err.style.display = "block";
          _markInvalid(slot, null, rankName + ": " + err.textContent, { raw: String(input.value), err: err.textContent });
          return;
        }
        err.style.display = "none";
        // The complete table is built by Capabilities, not here: the posted shape is the ladder's.
        const base = _valueNow(key);
        const next = Room.editSettingTable(Array.isArray(base) ? base : [], i, n, withAlways, always ? always.checked : false);
        if (!next) {
          err.textContent = "That row cannot be changed.";
          err.style.display = "block";
          _markInvalid(slot, null, rankName + ": that row cannot be changed.", { raw: String(input.value), err: err.textContent });
          return;
        }
        _stageSetting(key, { [key]: next }, false, slot);
      };
      input.onchange = stageRow;
      if (always) always.onchange = stageRow;
      row.appendChild(H.el("div", { class: "set-num" }, controls));
      row.appendChild(err);
      _box().appendChild(row);
    }
  }

  // The SKIP ROADS control. Each road is a pair (guest+, VIP+) of distinct-blocked-user
  // thresholds; the room skips when ANY road's both numbers are met. Rendered as plain
  // rows the owner reads as "5 blocked from guest up, OR 4 from VIP up, OR 3 and 2". Editable
  // by whoever may change it; others see the current roads. Stages the whole list at once so a
  // half-edited table never reaches the reducer.
  function _renderSkipRoadsSetting(key, title, roads, editable, hint, more) {
    const list = Array.isArray(roads) ? roads : [];
    const lim = (Room.getSettingRanges ? (Room.getSettingRanges()[key] || null) : null);   // J62: the reducer's table
    const row = H.el("div", { class: "set-row", "data-key": key });
    _rowHead(row, key, title, hint);
    const describe = (r) => {
      const parts = [];
      if (r.guestPlus > 0) parts.push(r.guestPlus + " from Guest up");
      if (r.vipPlus > 0) parts.push(r.vipPlus + " from VIP up");
      return parts.length ? "Skip at " + parts.join(" and ") : "Empty rule (ignored)";
    };
    // THE EDITOR, LOCKED OR NOT (J135, the owner's): its short sentences, which a locked panel drew instead, are gone, so
    // nothing moves when the panel unlocks. Locked, or not this person's to change: every box, Remove and Add disabled.
    {
      // The reducer drops a malformed list WHOLESALE and says nothing, so this panel never assembles
      // one (J62, fixed at ddjp_419). Every bound is the reducer's own (`lim`); the 0 and Infinity
      // are only what is left when that table cannot be reached.
      const lo = lim ? lim.itemMin : 0, hi = lim ? lim.itemMax : Infinity;
      const most = lim ? lim.maxItems : Infinity, fewest = lim ? lim.minItems : 1;
      const clamp = (x) => Math.min(hi, Math.max(lo, Math.round(Number(x) || 0)));
      const draft = list.map((r) => ({ guestPlus: r.guestPlus || 0, vipPlus: r.vipPlus || 0 }));
      const box = H.el("div", { class: "set-rules" });
      let err = null;
      const commit = () => {
        const real = draft.filter((r) => r.guestPlus > 0 || r.vipPlus > 0);   // a blank road is not a rule
        if (real.length < fewest || real.length > most) {
          if (err) {
            err.textContent = (real.length < fewest)
              ? ("A room needs at least " + fewest + " skip rule" + (fewest === 1 ? "" : "s") + " with a number above 0.")
              : ("Up to " + most + " rules.");
            err.style.display = "block";
          }
          _markInvalid(key, key, err ? err.textContent : "These skip rules cannot be sent.");
          return;                                             // never stage a list the rules would drop
        }
        if (err) err.style.display = "none";
        _stageSetting(key, { [key]: real }, false);           // every valid draft is staged (ddjp_446)
      };
      const redraw = () => {
        while (box.firstChild) box.removeChild(box.firstChild);   // no innerHTML in the DOM layer
        draft.forEach((r, i) => {
          const txt = H.el("span", { text: describe(r) });
          const g = H.el("input", { type: "number", class: "uq-input", value: String(r.guestPlus) }); if (lim) { g.min = String(lim.itemMin); g.max = String(lim.itemMax); }
          const v = H.el("input", { type: "number", class: "uq-input", value: String(r.vipPlus) }); if (lim) { v.min = String(lim.itemMin); v.max = String(lim.itemMax); }
          g.disabled = !editable; v.disabled = !editable;
          g.setAttribute("aria-label", "Rule " + (i + 1) + ": people from Guest up");
          v.setAttribute("aria-label", "Rule " + (i + 1) + ": people from VIP up");
          g.onchange = () => { r.guestPlus = clamp(g.value); g.value = String(r.guestPlus); txt.textContent = describe(r); commit(); };
          v.onchange = () => { r.vipPlus = clamp(v.value); v.value = String(r.vipPlus); txt.textContent = describe(r); commit(); };
          const del = H.el("button", { class: "set-opt", text: "Remove" });
          del.disabled = !editable;
          del.setAttribute("aria-label", "Remove rule " + (i + 1));
          del.onclick = () => { if (!editable) return; draft.splice(i, 1); redraw(); commit(); };
          box.appendChild(H.el("div", { class: "set-rule" }, [
            H.el("div", { class: "set-rule-top" }, [txt, del]),
            // EACH LABEL KEPT WITH ITS BOX (owner report, ddjp_488): loose in one wrapping row, a narrow window
            // broke the line between "VIP and up" and its own box.
            H.el("div", { class: "set-num" }, [
              H.el("span", { class: "set-pair" }, [H.el("span", { class: "set-unit", text: "Guest and up" }), g]),
              H.el("span", { class: "set-pair" }, [H.el("span", { class: "set-unit", text: "VIP and up" }), v])]),
          ]));
        });
        // An empty list is SAID, locked or not (ddjp_479): "No skip rules", above the button that adds one.
        if (!draft.length) box.appendChild(H.el("div", { class: "set-value", text: "No skip rules" }));
        const full = draft.length >= most;
        const add = H.el("button", { class: "pref-add-btn", text: "Add a rule" });
        add.disabled = full || !editable;
        add.onclick = () => { if (!editable || draft.length >= most) return; draft.push({ guestPlus: 0, vipPlus: 0 }); redraw(); };
        const bar = [add];
        if (full) bar.push(H.el("span", { class: "set-range", text: "Up to " + most + " rules." }));
        box.appendChild(H.el("div", { class: "set-num" }, bar));
        err = H.el("div", { class: "set-hint", style: "color:#ff6b6b;display:none;" });
        box.appendChild(err);
      };
      redraw();
      row.appendChild(box);
    }
    _rowMore(row, key, more);
    _box().appendChild(row);
  }

  // A generic NUMERIC setting row (maxLen/minLen/gate dials): an <input> that STAGES on change; drawn the same for someone
  // who cannot change it now — locked, or not theirs — and DISABLED (J135; it was a line of words, so a row moved on unlock). The range mirrors the
  // reducer's validation so the UI can't offer an out-of-range value; the reducer re-validates
  // regardless. Stages a partial with just this key; Apply sends it with the rest.
  // `scale` (optional) lets a row show friendly units while storing raw ones — e.g. the checkpoint
  // cooldown is shown in MINUTES but stored in ms. min/max are expressed in the SHOWN unit.
  // A ROW MAY START ABOVE WHAT THE FOLD TAKES, NEVER BELOW IT (the owner, `ddjp_644`), in the row's own unit. The REP summary
  // interval folds from 10 min — rooms already set there must fold as every build does, so `SETTING_RANGES` keeps it — but REP
  // reads anything shorter than 30 min as 30 (`RepRules.intervalOf`; `check-rep-rules` S holds this equal to its floor), so the
  // row starts there.
  const _ROW_LEAST = { repSummaryMs: 30 };
  function _renderNumberSettingRow(key, label, current, min, max, editable, hint, scale, unit, more) {
    // BOUNDS COME FROM THE REDUCER, converted into the unit the person types. The caller's min/max
    // are a fallback only: each row once carried its own copy, three drifted when the reducer
    // narrowed its ranges, and two compared a seconds input against millisecond bounds.
    const _r = (Room.getSettingRanges ? (Room.getSettingRanges()[key] || null) : null);
    const f = (_r && typeof _r.scale === "number" && _r.scale > 0)
      ? _r.scale : ((typeof scale === "number" && scale > 0) ? scale : 1);
    if (_r) { min = _r.min / f; max = _r.max / f; }
    if (typeof _ROW_LEAST[key] === "number" && _ROW_LEAST[key] > min) min = _ROW_LEAST[key];
    const cur = (typeof current === "number") ? (current / f) : "";
    const row = H.el("div", { class: "set-row", "data-key": key });
    const words = _fmtDur(cur, unit, key);
    const line = _rowHead(row, key, label, hint);
    const input = H.el("input", { type: "number", class: "uq-input", value: String(cur) });
    input.disabled = !editable;
    input.setAttribute("aria-label", label + (unit ? " (" + unit + ")" : ""));
    input.min = String(min); input.max = String(max);
    const err = H.el("div", { class: "set-hint", style: "color:#ff6b6b;display:none;" });
    _showTyped(key, input, err);   // a bad value typed here, drawn again with its red line (`ddjp_670`)
    // STAGED ON CHANGE, no Set button (ddjp_446): Apply sends it with everything else.
    const submit = () => {
      const n = Math.round(Number(input.value));
      if (!isFinite(n) || n < min || n > max) {
        err.textContent = "Enter a number from " + min + " to " + max + ".";
        err.style.display = "block";
        _markInvalid(key, key, label + ": " + err.textContent, { raw: String(input.value), err: err.textContent });
        return;
      }
      err.style.display = "none";
      _stageSetting(key, { [key]: n * f }, false);
    };
    input.onchange = submit;
    input.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } };
    // THE TEXT BEFORE THE BOX (owner report, ddjp_488): with the words, range and unit after it, each box sat
    // wherever its text happened to end, and no two lined up. Before it, every box ends at the row's right edge.
    line.appendChild(H.el("div", { class: "set-num" }, [   // on the title line; it wraps below a long title
      words ? H.el("span", { class: "set-readout", text: words }) : null,
      H.el("span", { class: "set-range", text: min + "\u2013" + max }),
      unit ? H.el("span", { class: "set-unit", text: unit }) : null, input,
    ]));
    row.appendChild(err);
    _rowMore(row, key, more);
    _box().appendChild(row);
  }

  // The room background-image control (the owner, or a rank it is delegated to). A validated
  // PNG/JPEG link from an approved provider; clients download it into their per-room cache and paint
  // it (see the _bg engine). Anyone who cannot change it now sees the same box and Clear, disabled (J135). Validation
  // uses the SAME provider allowlist as chat images (ChatPrefs), so the hint and
  // the gate agree with what each viewer will actually load.
  function _renderBgSettingRow(s, isOwner, editable) {
    const cur = (s && s.bg) || null;
    const row = H.el("div", { class: "set-row", "data-key": "bg" });
    _rowHead(row, "bg", _name("bg"), "A PNG or JPEG link from an approved image host, shown behind the room.", cur ? "Set" : "None");
    // Locked or not the same (J135): an empty value still says so, in the box's own "No background" (ddjp_479).
    const input = H.el("input", { type: "text", class: "uq-input",
      placeholder: editable ? "Paste an image link" : "No background", value: cur || "" });
    input.disabled = !editable;
    input.setAttribute("aria-label", "Background image link");
    const clearBtn = H.el("button", { class: "set-opt", text: "Clear" });
    clearBtn.disabled = !editable;
    const err = H.el("div", { class: "set-hint", style: "color:#ff6b6b;display:none;" });
    // CHECKED AS IT IS TYPED, and there is no Set button (owner ruling, ddjp_446). An approved link
    // is staged; an unapproved one is not, and holds Apply back until it is fixed or locked away.
    // An empty field changes nothing — Clear is what stages the removal.
    const check = () => {
      const raw = input.value.trim();
      if (!raw) { err.style.display = "none"; delete _invalid.bg; delete _staged.values.bg; _renderBar(); return; }
      const safe = Media.safeBgUrl(raw, ChatPrefs.bgOpts().hostAllowed);
      if (!safe) {
        err.textContent = "That isn't an approved image link. Use a PNG or JPEG from an approved host (see \u2699 Settings).";
        err.style.display = "block";
        _markInvalid("bg", "bg", err.textContent);
        return;
      }
      err.style.display = "none";
      _stageSetting("bg", { bg: safe }, false);
    };
    input.oninput = check;
    input.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); check(); } };
    clearBtn.onclick = () => { input.value = ""; err.style.display = "none"; _stageSetting("bg", { bg: null }, false); };
    // A LINK, NOT A NUMBER (J112, the owner's, `ddjp_620`): the box takes the width its row has — the number boxes' 92px
    // was too small for a link — and Clear keeps its own width beside it (`index.html` `.set-num.set-link`).
    row.appendChild(H.el("div", { class: "set-num set-link" }, [input, clearBtn]));
    if (!ChatPrefs.bgOpts().bgOn) {
      row.appendChild(H.el("div", { class: "set-desc",
        text: "You have backgrounds turned off for yourself (\u2699 Settings), so you won't see this even when it's set." }));
    }
    row.appendChild(err);
    _rowMore(row, "bg", null); _box().appendChild(row);
  }


  // ────────────────────────────────────────────────────────────────────────────────────────
  // ══ EXPORTS
  // ────────────────────────────────────────────────────────────────────────────────────────

  return { renderSettings, renderChatSettings, refreshRepCard };
})();
