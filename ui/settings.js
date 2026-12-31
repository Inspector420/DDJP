// File-081  Settings
// Job:      draws your own settings (saved at once, only for this device) and the room settings (sent together when
//           you press Apply)
// Rules:    -
// Lessons:  -
// History:  -

// --- Block-553  What waits and how panels redraw
const Settings = (() => {

  const { refs } = UIBase;
  const H = UIBase.host;

  let _staged = { room: null, values: {} };   // the changes that wait for Apply, and their room
  const _invalid = {};   // row: why it cannot be sent. One of these keeps Apply grey
  const _typed = {};   // row: { raw, err }, the wrong value to show again
  let _report = null;   // what the last Apply did
  let _bar = null;
  const SETTLE_MS = 5000;   // how long a change may take before we say that the room refused it
  const REPORT_MS = 5 * 60 * 1000;

  // Call it before emptying the box, and call what it gives back when all is drawn. Then the person stays at the same
  // place.
  function _holdScroll(boxEl) {
    const sc = boxEl ? boxEl.parentNode : null;
    const at = (sc && typeof sc.scrollTop === "number") ? sc.scrollTop : 0;
    return () => { if (sc && typeof sc.scrollTop === "number" && sc.scrollTop !== at) sc.scrollTop = at; };
  }

  // --- Block-554  Your own settings
  // Everything here is saved at once by ChatPrefs and never goes to the room. The lock only stops a slip of the
  // finger.
  function renderChatSettings() {
    const boxEl = refs.chatSettingsBox;
    if (!boxEl) return;
    _rep = null;
    const restoreScroll = _holdScroll(boxEl);
    H.clear(boxEl);

    const lockBtn = H.el("button", {
      class: "settings-lock" + (H.prefsLocked() ? " locked" : ""),
      text: H.prefsLocked() ? "\uD83D\uDD12 Unlock settings" : "\uD83D\uDD13 Lock settings",
      title: H.prefsLocked() ? "Settings are locked — click to unlock" : "Settings unlocked — click to lock"
    });
    lockBtn.onclick = () => { H.setPrefsLocked(!H.prefsLocked()); renderChatSettings(); };
    if (refs.chatSettingsBar) {
      H.clear(refs.chatSettingsBar);
      refs.chatSettingsBar.appendChild(H.el("div", { class: "settings-bar" }, [lockBtn]));
    }

    const wrap = H.el("div", { class: "prefs-body" + (H.prefsLocked() ? " prefs-locked" : "") });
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
    wrap.appendChild(_geoSection());
    const botRow = _botViewSection();
    if (botRow) wrap.appendChild(botRow);
    boxEl.appendChild(wrap);

    if (H.prefsLocked()) QueuePanels._disableAllControls(wrap);
    restoreScroll();
  }

  // --- Block-555  The Bot card and REP
  // Only the device that runs the bot sees this. Rep.botCard gives simple rows, and this draws them.
  function _botViewSection() {
    let isBot = false;
    try { isBot = !!(typeof BotRuntime !== "undefined" && BotRuntime.actingAsBot && BotRuntime.actingAsBot()); }
    catch (e) { isBot = false; }
    if (!isBot) return null;
    let on = false;
    try { on = ChatPrefs.botView() === true; } catch (e) { on = false; }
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

  const _ALARM_CHOICES = [["asleep", "When the bot falls asleep"], ["always", "Always on"], ["off", "Off"]];
  const _ALARM_NOTES = {
    // A bot that sleeps stops the whole room, so the alarm says how to prevent it.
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

  let _rep = null;   // the REP part as it is drawn: { sec, box, msg, sig, flows, owed }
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
    // Someone is busy in the card, for example with a file to check. Draw it when that is done.
    if (at.flows > 0) { at.owed = true; return; }
    const c = _repCard();
    if (!c) { at.box.remove(); _rep = null; return; }
    if (_repSig(c) === at.sig) { at.owed = false; return; }
    _repDraw(c, at.msg ? at.msg.textContent : "");
    if (H.prefsLocked()) QueuePanels._disableAllControls(at.box);
  }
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

  // --- Block-556  Darkness, room events and sounds
  function _dimRow(label, getPct, varName, commit, range) {
    const valEl = H.el("span", { class: "dim-val", text: getPct() + "%" });
    const lbl = H.el("div", { class: "dim-label" }, [H.el("span", { text: label }), valEl]);
    const slider = H.el("input", {
      type: "range", class: "dim-slider",
      min: String(range.min), max: String(range.max), step: "1",
      value: String(getPct()),
    });
    // While you drag, only the look changes. It is saved when you let go.
    slider.oninput  = () => { const v = Number(slider.value); valEl.textContent = v + "%"; Player._setDimVar(varName, v); };
    slider.onchange = () => { commit(Number(slider.value)); };
    return H.el("div", { class: "dim-row" }, [lbl, slider]);
  }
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
  // No list here: a new kind of event gets its tick by itself.
  function _feedKinds() {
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

  // --- Block-557  Where songs are blocked
  // Names, order and texts of the sources come from core/songs.js, so no service is named here. MetadataService does
  // the asking.
  const _GEO_RECHECK_CHOICES = [["30", "30 days"], ["60", "60 days"], ["90", "90 days"], ["365", "365 days"]];
  let _geoSaid = null;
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
      // Never show a saved key. Only say that there is one.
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

  // --- Block-558  Allowed sites for pictures and links
  // One list can serve two ticks. It is grey only when both are off.
  function _prefSection(cfg) {
    const sec = _prefCard(cfg.heading);

    const toggles = Array.isArray(cfg.toggles) && cfg.toggles.length
      ? cfg.toggles
      : [{ label: cfg.title, on: cfg.enabled, onToggle: cfg.onToggle }];
    const anyOn = toggles.some(t => !!t.on);

    for (const t of toggles) {
      const master = H.el("input", { type: "checkbox", class: "pref-master" });
      master.checked = !!t.on;
      master.onchange = () => t.onToggle(master.checked);
      sec.appendChild(H.el("label", { class: "pref-master-row" }, [master, H.el("span", { class: "pref-title", text: t.label })]));
    }
    if (cfg.note) sec.appendChild(H.el("div", { class: "pref-note", text: cfg.note }));

    const hosts = H.el("div", { class: "pref-hosts" + (anyOn ? "" : " pref-disabled") });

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

  // --- Block-559  Change, keep waiting, apply
  // "write": the owner. "request": the owner allowed this rank to ask the bot. null: neither. A request can be
  // refused, so the bar says "asked" until the room shows the new value. Closing the lock, another tab or another
  // room throws away what waits: the owner wants it so.
  function _maySetSetting(key) {
    try {
      if (Actions.describe("room.settings").enabled) return "write";
    } catch (e) {}
    try {
      const s = Room.getSettings() || {};
      const mine = MiddleLayer.myRanks(), myLevel = mine ? mine.transport : null;
      // The bot runs this same function on the request, so both always say the same. Never compare ranks here.
      const d = BotSettings.decide({ k: key, v: s[key] }, myLevel, s);
      return (d && d.ok) ? "request" : null;
    } catch (e) { return null; }
  }

  function _roomId() { try { const c = Room.getCurrent(); return (c && c.spaceId) || null; } catch (e) { return null; } }
  function _discardStaged() { _staged = { room: _roomId(), values: {} }; for (const k in _invalid) delete _invalid[k]; for (const k in _typed) delete _typed[k]; }
  // Use this in a row, not the value it was drawn with: a second change must build on the first.
  function _valueNow(key) {
    if (Object.prototype.hasOwnProperty.call(_staged.values, key)) return _staged.values[key];
    const d = Room.getSettings() || {};
    return d[key];
  }
  // redraw false is for rows in which someone types: a full redraw takes the cursor away. slot is the box, when a row
  // has more than one.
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
  // Hand over typed too, or a redraw shows the good value of the room, and nobody sees why Apply is grey.
  function _markInvalid(slot, key, msg, typed) {
    _invalid[slot] = msg;
    if (typed) _typed[slot] = typed; else delete _typed[slot];
    if (key) delete _staged.values[key];
    _renderBar();
  }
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
    const how = _maySetSetting(keys[0]);
    // A rank can have changed since. Then send nothing, instead of a half.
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
        // Nothing was sent, so the changes wait again.
        if (!H.settingsLocked() && _roomId() === report.room) {
          _staged = { room: report.room, values: Object.assign({}, values, _staged.values) };
        }
      }
      renderSettings();
    };
    if (how === "write") {
      Actions.perform("room.settings", { partial: values })
        .then((r) => settled(!(r && r.ok === false)),
              (e) => { Logger.warn("settings: " + ((e && e.message) || e)); settled(false); });
    } else {
      let cur = null, myLevel = null;
      try { cur = Room.getCurrent(); } catch (e) { cur = null; }
      try { const mine = MiddleLayer.myRanks(); myLevel = mine ? mine.transport : null; } catch (e) { myLevel = null; }
      if (!cur || !cur.channels || myLevel === null) { settled(false); return; }
      Promise.resolve(BotSettings.request(values))
        .then((r) => settled(!!(r && r.ok)), () => settled(false));
    }
    renderSettings();
  }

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

  let _host = null;   // the card or box that is being filled, see _box

  // --- Block-560  The parts of a settings row
  // The advanced settings always work. This list only decides whether they are drawn.
  const _ADVANCED = ["minGate", "graceMs", "presendMs", "vouchJitter", "checkpointCooldownMs", "checkpointEvery",
    "vouchTable", "receiptsPerMessage", "checkpointTable", "checkpointRankOffsetMs", "selfWitnessCheckpoint", "repSummaryMs",
    "historySize", "historySummaryEvery"];
  function _advancedOn() { try { return ChatPrefs.advancedShown() === true; } catch (e) { return false; } }
  let _advOn = false;
  let _sec = null;
  function _keysDrawn(n, out) {
    out = out || [];
    for (const c of Array.from((n && n.children) || [])) {
      const k = (c && c.getAttribute) ? c.getAttribute("data-key") : null;
      if (k && k.indexOf(":") < 0) out.push(k);
      _keysDrawn(c, out);
    }
    return out;
  }
  function _unoutline(n) {
    for (const c of Array.from((n && n.children) || [])) {
      const list = (c && typeof c.className === "string") ? c.className.split(/\s+/) : [];
      if (list.indexOf("set-adv") >= 0) c.className = list.filter((x) => x && x !== "set-adv").join(" ");
      _unoutline(c);
    }
  }
  const _box = () => _host || refs.settingsBox;
  const _moreOpen = {};
  const _name = (key) => ChatPanels._settingDisplayName(key);
  const _rankUp = (name) => ({
    uncategorized: "Everyone", guest: "Guests and up", player: "Players and up", vip: "VIPs and up",
    staff: "Staff and up", "high-staff": "High staff and up", owner: "Owner only",
  })[name] || (_rankLabel(name) + " and up");

  // Only the order in Bot permissions. A setting that is missing here stands under "Other".
  const _DELEG_GROUPS = [
    ["Room", ["vis", "chat", "bg"]],
    ["DJ queue", ["minDjRank", "songServices", "repeatCooldownMs"]],
    ["Songs", ["maxLen", "minLen", "minGate", "graceMs", "presendMs", "vouchJitter"]],
    ["Blocked songs", ["skipRoads", "skipBlockedForSome", "skipBlockedForSomeRoads", "botBlockedWarn", "botBlockedSkip", "botBlockedStrike",
      "botBlockedFixMs", "botBlockedRoads"]],
    ["DJ presence", ["botQueueRemove", "queueIdleMs", "botQueueChat", "activityQueue",
                        "botQueueWarn", "botPingMs", "botQueueThanks", "botQueueAnnounce"]],
    ["Room presence", ["botAfkMs", "botPresenceChat", "activityPresence", "botPresenceRemove",
                  "botPresenceWarn", "botPresencePingMs", "botPresenceThanks", "botPresenceAnnounce"]],
    ["Backups and history", ["checkpointCooldownMs", "checkpointEvery", "vouchTable", "receiptsPerMessage",
                             "checkpointTable", "checkpointRankOffsetMs", "selfWitnessCheckpoint"]],
    ["Song history", ["historySize", "historySummaryEvery"]],
    ["Reputation", ["repSummaryMs", "repSelfVotes", "repSelfSaves", "repCountryOwnRank", "repCountryOthersRank", "repUnrankedCountries"]],
  ];

  function _choiceList(key, options, current, onPick, editable) {
    const list = H.el("div", { class: "set-choices" + (editable ? "" : " set-off") });
    for (const [val, text] of options) {
      const r = H.el("input", { type: "radio", class: "pref-radio" });
      r.name = "set-" + key;
      r.checked = val === current;
      // Locked looks the same, only grey. So nothing moves when the lock opens.
      r.disabled = !editable;
      r.onchange = () => { if (r.checked && val !== current) onPick(val); };
      list.appendChild(H.el("label", { class: "pref-host" }, [r, H.el("span", { text: text })]));
    }
    return list;
  }

  function _section(id, title, summary, build, sub) {
    const card = H.el("div", { class: "set-sec" + (sub ? " set-sub" : ""), "data-section": id }, [
      H.el("div", { class: "set-card-head", text: title }),
    ]);
    refs.settingsBox.appendChild(card);
    const body = H.el("div", { class: "set-sec-body" });
    card.appendChild(body);
    const prev = _host, prevSec = _sec, sec = { adv: 0 };
    _host = body; _sec = sec;
    try { build(); } finally { _host = prev; _sec = prevSec; }
    // A card with only advanced rows goes away completely, with its title.
    if (sec.adv > 0 && _keysDrawn(body).every((k) => _ADVANCED.indexOf(k) >= 0)) {
      if (!_advOn) refs.settingsBox.removeChild(card);
      else { card.className += " set-adv"; _unoutline(body); }
    }
  }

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

  function _rowMore(row, key, more) {
    more = [row._moreDesc, more].filter(Boolean).join(" ");
    if (!more) return;
    const open = !!_moreOpen[key];
    const title = row._title || null, holder = row._titleHolder || null;
    const btn = H.el("button", { class: "set-more set-info", type: "button", text: "i",
      "aria-label": "About " + ((title && title.textContent) || "this setting"), title: open ? "Hide what this is" : "What this is" });
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    btn.onclick = (e) => { if (e && e.preventDefault) e.preventDefault(); _moreOpen[key] = !_moreOpen[key]; renderSettings(); };
    const text = open ? H.el("div", { class: "set-more-text", text: more }) : null;
    const after = (parent, node, ref) => {
      if (parent && typeof parent.insertBefore === "function") parent.insertBefore(node, ref ? ref.nextSibling : null);
      else if (parent) parent.appendChild(node);
    };
    if (title && holder) {
      after(title.parentNode || holder, btn, title);
      if (text) after(row, text, holder);
    } else {
      row.appendChild(btn);
      if (text) row.appendChild(text);
    }
  }

  function _fmtDur(v, unit, key) {
    if (typeof v !== "number" || !isFinite(v)) return "";
    if (key === "repeatCooldownMs" && v === 0) return "any time";
    const mins = (unit === "sec") ? v / 60 : (unit === "min") ? v : null;
    if (mins === null || mins < 1 || (unit === "min" && mins < 60)) return "";
    if (mins < 60) { const m = Math.floor(v / 60), r = Math.round(v % 60); return m + " min" + (r ? " " + r + " s" : ""); }
    const h = Math.floor(mins / 60), rm = Math.round(mins % 60);
    if (h >= 48 && rm === 0 && h % 24 === 0) return (h / 24) + " days";
    return h + " h" + (rm ? " " + rm + " min" : "");
  }

  function _lockedLook(box, locked) {
    const own = String(box.className || "").split(/\s+/).filter((c) => c && c !== "prefs-body" && c !== "prefs-locked");
    box.className = own.concat(["prefs-body"], locked ? ["prefs-locked"] : []).join(" ");
  }

  // --- Block-561  Room settings: lock, bar and row builders
  // Order: first the changes that wait are laid over the values of the room, so every row shows how it will be.
  function renderSettings() {
    if (!refs.settingsBox) return;
    const restoreScroll = _holdScroll(refs.settingsBox);
    H.clear(refs.settingsBox);
    if (H.settingsLocked() || _staged.room !== _roomId()) _discardStaged();
    _bar = null;
    if (refs.settingsBar) H.clear(refs.settingsBar);
    const s = Object.assign({}, Room.getSettings() || {}, _staged.values);
    const settingsDesc = Actions.describe("room.settings");
    const isOwner = settingsDesc.enabled;
    const _editableFor = (key) => _maySetSetting(key) !== null && !H.settingsLocked();
    _advOn = _advancedOn();

    refs.settingsBox.appendChild(H.el("div", { class: "set-panel-title", text: "Room settings" }));
    const advBox = H.el("input", { type: "checkbox", class: "pref-master" });
    advBox.checked = _advOn;
    advBox.onchange = () => { try { ChatPrefs.setAdvancedShown(!!advBox.checked); } catch (e) {} renderSettings(); };
    const advLabel = H.el("span", { class: "set-label", text: "Show advanced options" });
    const advHolder = H.el("label", { class: "pref-master-row" }, [advBox, advLabel]);
    const advRow = H.el("div", { class: "set-adv-toggle" }, [advHolder]);
    advRow._moreDesc = "These keep the room in agreement and running smoothly. Most people never need to change them.";
    advRow._title = advLabel; advRow._titleHolder = advHolder;
    _rowMore(advRow, ":advanced", null);
    refs.settingsBox.appendChild(advRow);
    if (!isOwner) {
      refs.settingsBox.appendChild(H.el("p", { class: "muted",
        // The reason from Actions. Our own words were wrong for the bot, which is not the owner but has the highest
        // rank.
        text: settingsDesc.reason || "Only the owner can change these." }));
    }
    // Only on the bot's device: what it cannot do about blocked songs.
    { const geoNote = _repRoomNote(); if (geoNote) refs.settingsBox.appendChild(H.el("p", { class: "muted", text: geoNote })); }

    // Everybody who may change one row needs the lock, not only the owner.
    const canChangeSomething = Object.keys(s).some((k) => _maySetSetting(k) !== null)
      || _maySetSetting("chat") !== null;
    _lockedLook(refs.settingsBox, H.settingsLocked() || !canChangeSomething);
    if (canChangeSomething) {
      const lockBtn = H.el("button", {
        class: "settings-lock" + (H.settingsLocked() ? " locked" : ""),
        text: H.settingsLocked() ? "\uD83D\uDD12 Unlock settings" : "\uD83D\uDD13 Lock settings",
        title: H.settingsLocked() ? "Settings are locked — click to unlock" : "Settings unlocked — click to lock"
      });
      lockBtn.onclick = () => { H.setSettingsLocked(!H.settingsLocked()); renderSettings(); };
      const applyBtn = H.el("button", { class: "pref-add-btn settings-apply", text: "Apply" });
      applyBtn.onclick = _applyStaged;
      const status = H.el("div", { class: "set-hint settings-bar-status" });
      refs.settingsBar.appendChild(H.el("div", { class: "settings-bar" }, [lockBtn, applyBtn, status]));
      _bar = { apply: applyBtn, status: status };
      _renderBar();
    }

    const optionRow = (key, label, current, options, onPick, desc, more) => {
      const row = H.el("div", { class: "set-row", "data-key": key });
      _rowHead(row, key, label, desc);
      row.appendChild(_choiceList(key, options, current, onPick, _editableFor(key)));
      _rowMore(row, key, more);
      _box().appendChild(row);
    };
    const onOff = (key, desc, more) => {
      const cb = H.el("input", { type: "checkbox", class: "pref-master" });
      cb.checked = !!s[key];
      cb.disabled = !_editableFor(key);
      cb.onchange = () => _stageSetting(key, { [key]: !!cb.checked });
      const row = H.el("div", { class: "set-row set-check-row", "data-key": key });
      const label = H.el("span", { class: "set-label", text: _name(key) });
      const holder = H.el("label", { class: "pref-master-row" }, [cb, label]);
      row.appendChild(holder);
      row._moreDesc = desc || null;
      row._title = label; row._titleHolder = holder;
      _rowMore(row, key, more);
      _box().appendChild(row);
    };
    const adv = (key, build) => {
      if (_ADVANCED.indexOf(key) < 0) { build(); return; }
      if (_sec) _sec.adv++;
      if (!_advOn) return;
      const box = H.el("div", { class: "set-sec-body set-adv" });
      _box().appendChild(box);
      const prev = _host; _host = box;
      try { build(); } finally { _host = prev; }
    };

    // Settings that this kind of room does not use.
    const idle = new Set(Room.idleSettings ? Room.idleSettings() : []);
    const live = (k) => !idle.has(k);
    const botHere = (typeof BotRuntime !== "undefined" && BotRuntime.botInRoom) ? !!BotRuntime.botInRoom() : true;
    const ms2 = (ms, per) => (typeof ms === "number") ? Math.round(ms / per) : 0;
    const dur = (v, unit, key) => _fmtDur(v, unit, key) || (v + (unit === "sec" ? " s" : " min"));
    const roads = Array.isArray(s.skipRoads) ? s.skipRoads.length : 0;
    const shared = Object.keys(s.botDelegation || {})
      .filter((k) => typeof s.botDelegation[k] === "string" && s.botDelegation[k] && live(k)).length;

    // --- Block-562  Room settings: room, queue, songs, blocked songs
    // Rules:    Rule-123  How Room settings show a setting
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
        // Not a backup setting, although the key sounds like it: next songs and reports take turns with it, in every
        // room.
        adv("vouchJitter", () => _renderNumberSettingRow("vouchJitter", _name("vouchJitter"), s.vouchJitter, 500, 5000, _editableFor("vouchJitter"),
          "Ranks take turns, strongest first, when posting the next song and reporting songs that won\u2019t play. This is the gap between turns.", 1, "ms",
          "Bigger spreads the work out and avoids duplicates but reacts more slowly; smaller is quicker and chattier. In rooms where everyone keeps backups, it spaces those out too."));
      }, true);
    });

    // Rows that only count while a switch is on. Off? Then one line says what happens instead.
    const under = (build) => {
      const box = H.el("div", { class: "set-deps" });
      _box().appendChild(box);
      const prev = _host; _host = box;
      try { build(); } finally { _host = prev; }
    };
    const insteadLine = (text) => _box().appendChild(H.el("div", { class: "set-notice", text: text }));

    // Three lists of rules. Nobody can play it. Some cannot, which has its own numbers, because lying pays more when
    // others can play it. And what the bot looked up about countries.
    _section("blocked", "Blocked songs", roads + (roads === 1 ? " skip rule" : " skip rules")
        + (s.skipBlockedForSome === true ? ", and songs blocked for some people" : ""), () => {
      _renderSkipRoadsSetting("skipRoads", _name("skipRoads"), s.skipRoads, _editableFor("skipRoads"),
        "When people report that a song won\u2019t play for them, the room skips it as soon as any rule below is met \u2014 unless someone ranked can play it.",
        "Each count means different people. Uncategorized people are never counted, so a crowd of newcomers can\u2019t force a skip. These rules never skip a song someone from Guest up can play (their app reports its length).");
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

    // --- Block-563  Room settings: presence, backups, history, REP, permissions
    // Rules:    Rule-123  How Room settings show a setting
    //           Rule-076  Active means: a person did something
    const afkMin = ms2(s.botAfkMs, 60000), idleMin = ms2(s.queueIdleMs, 60000);
    // A strange choice is allowed. We only say what it does.
    const warnLine = (text) => _box().appendChild(H.el("div", { class: "set-warn", text: text }));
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

    // When a DJ loses the place in the queue. Only the bot does that.
    if (botHere) {
      _section("place", "DJ presence", "Away after " + dur(idleMin, "min"), () => {
        onOff("botQueueRemove", null,
          "Off: nobody loses their queue place for being idle, and the bot posts none of the messages below.");
        if (s.botQueueRemove === false) { insteadLine("Nobody loses their queue place for being idle."); return; }
        _renderNumberSettingRow("queueIdleMs", _name("queueIdleMs"), s.queueIdleMs, 1, 1440, _editableFor("queueIdleMs"),
          "How long a queue place is held for someone who has stopped doing anything.", 60000, "min",
          "Keep it shorter than Room presence\u2019s away time: an idle place holds up everyone behind it. Coming back doesn\u2019t restore the place, but a moderator can put someone back.");
        if (s.queueIdleMs > s.botAfkMs) warnLine("A DJ can be marked away while keeping their place.");
        _renderFlagMapSetting(optionRow, _name("activityQueue"), "activityQueue", s.activityQueue, _editableFor("activityQueue"),
          "Things your player does on its own, like starting the next song, never count. Chat is never stored: the bot only notices that a message arrived, never what it said.",
          { key: "botQueueChat", value: s.botQueueChat, editable: _editableFor("botQueueChat") });
        if (s.botQueueChat === true && s.botPresenceChat !== true) warnLine("A DJ who only chats can be marked away.");
        botMessages("botQueueWarn", "botPingMs", "botQueueThanks", "botQueueAnnounce",
          "Idle DJs are removed after " + dur(idleMin, "min") + ", with no warning.", "their time runs out");
      }, true);
    }
    // Who counts as active. People uses that in every room, so this stays, also without a bot. The bot acts on this
    // time, so never let a device choose its own.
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

    // Not with the backups: a summary of songs is something else than a save point of the room.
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

    if (botHere) {
      const repMin = Math.max(ms2(s.repSummaryMs, 60000), _ROW_LEAST.repSummaryMs);
      _section("rep", "Reputation", "A summary every " + dur(repMin, "min"), () => {
        adv("repSummaryMs", () => _renderNumberSettingRow("repSummaryMs", _name("repSummaryMs"), s.repSummaryMs, 30, 1440, _editableFor("repSummaryMs"),
          "How often the bot sends everyone\u2019s REP, at least every 30 min. Devices look back twice this long for the latest one.", 60000, "min",
          "Shorter gets a newly opened device its numbers sooner; longer means fewer messages."));
        onOff("repSelfVotes", null,
          "A DJ\u2019s vote on their own song counts in their REP, as a vote given and a vote received. Songs\u2019 vote counts never change.");
        onOff("repSelfSaves", null,
          "A DJ\u2019s save of their own song counts, as a save given and a save received. Songs\u2019 save counts never change.");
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
          Array.from(idle), { keys: _ADVANCED, shown: _advOn }, isOwner);
      });
    }

    // No setting, so it works with the lock closed too.
    if (isOwner) _section("bans", "Ban log", "", _renderBans);

    restoreScroll();
  }

  // --- Block-3303  The ban log
  // Only the owner sees it. Room is asked when you press the button, and never by itself. Loading, not read and nobody are
  // three different lines. All words of other people go in as text.
  // Rules:    Rule-009  "I cannot tell" is a real answer
  //           Rule-063  A person opens the same card everywhere
  let _bans = { room: null, state: null, rows: [] };   // state: null (not asked), "loading", "failed" or "there"
  function _askBans() {
    const mine = _bans = { room: _roomId(), state: "loading", rows: [] };
    const end = (rows) => {
      if (_bans !== mine) return;   // another room, or asked again
      mine.state = Array.isArray(rows) ? "there" : "failed";
      mine.rows = rows || [];
      renderSettings();
    };
    renderSettings();
    Promise.resolve().then(() => Room.banLog()).then(end, () => end(null));
  }
  function _renderBans() {
    if (_bans.room !== _roomId()) _bans = { room: null, state: null, rows: [] };
    const b = _bans, row = H.el("div", { class: "set-row" });
    _rowHead(row, ":bans", "Who is banned, and by whom",
      "Everybody who is banned right now, also when somebody did it with another Matrix app. Somebody whose ban was taken back is not in it.");
    if (b.state === "loading") row.appendChild(H.el("div", { class: "muted ban-state", text: "Reading the ban log\u2026" }));
    if (b.state === "failed") row.appendChild(H.el("div", { class: "set-warn ban-state", text: "The ban log could not be read. Try again." }));
    if (b.state === "there" && !b.rows.length) row.appendChild(H.el("div", { class: "muted ban-state", text: "Nobody is banned." }));
    for (const one of b.rows) row.appendChild(_banRow(one));
    const ask = H.el("button", { class: "set-opt", type: "button", text: b.state === null ? "Show the ban log" : (b.state === "failed" ? "Try again" : "Look again") });
    ask.disabled = b.state === "loading";
    ask.onclick = _askBans;
    row.appendChild(H.el("div", { class: "set-opts" }, [ask]));
    _rowMore(row, ":bans", null);
    _box().appendChild(row);
  }
  function _banRow(one) {
    const person = (id) => Roster._wireCardTrigger(H.el("span", { class: "ban-name", text: H.shortName(id), title: id }), id);
    let when = "at an unknown time";
    try { if (one.at) when = "on " + new Date(one.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }); } catch (e) {}
    return H.el("div", { class: "ban-row" }, [
      H.el("div", {}, [person(one.who), H.el("span", { class: "uc-mxid", text: " " + one.who })]),
      H.el("div", { class: "ban-line" }, [H.el("span", { text: "Banned by " }), one.by ? person(one.by) : H.el("span", { text: "somebody unknown" }), H.el("span", { text: " " + when })]),
      one.reason ? H.el("div", { class: "ban-line", text: "Reason: " + one.reason }) : null,
      one.only ? H.el("div", { class: "ban-line set-warn", text: "Not in the room itself, only in: " + one.only.join(", ") }) : null,
    ]);
  }

  // --- Block-564  Ticks per kind and bot permissions
  // Rules:    Rule-120  Always send all settings, and whole tables
  let _delegationOpen = false;

  // chat is a setting of its own that stands in this list: chat never comes into the events of the room.
  function _renderFlagMapSetting(optionRow, label, key, value, editable, note, chat) {
    const entry = (Room.getSettingRanges() || {})[key];
    if (!entry || !Array.isArray(entry.keys)) return;
    const cur = (value && typeof value === "object" && !Array.isArray(value)) ? value : {};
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
    const entry = (Room.getSettingRanges() || {})[key];
    if (!entry || !Array.isArray(entry.keys)) return;
    const domain = entry.keys;
    const names = entry.values;
    const skip = new Set(Array.isArray(hidden) ? hidden : []);
    const advKeys = (advanced && Array.isArray(advanced.keys)) ? advanced.keys : [];
    // Not shown, but still saved: the table is always sent whole.
    const unlisted = (k) => skip.has(k) || (!!advanced && advanced.shown !== true && advKeys.indexOf(k) >= 0);
    const cur = (value && typeof value === "object") ? value : {};
    const wrap = H.el("div", { class: "set-row setting-delegation", "data-key": key });
    _rowHead(wrap, key, label, note);
    const set = Object.keys(cur).filter((k) => typeof cur[k] === "string" && cur[k] && !skip.has(k));
    const listed = set.map((k) => _name(k)).join(", ");
    wrap.appendChild(H.el("div", { class: "muted", text: set.length
      ? set.length + (set.length === 1 ? " setting is" : " settings are") + " shared: " + listed
      : (owner ? "Nothing is shared. Only you can change these settings."
               : "Nothing is shared \u2014 only the room's owner can change these settings.") }));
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
          sel.appendChild(H.el("option", { value: "", text: "Owner only" }));
          for (const n of names) {
            // No choice already means: only the owner.
            if (n === "owner") continue;
            sel.appendChild(H.el("option", { value: n, text: _rankUp(n) }));
          }
          sel.value = (typeof cur[k] === "string") ? cur[k] : "";
          sel.disabled = !editable;
          sel.onchange = () => {
            const next = {};
            // All keys, also the ones that are not shown, or their choice is lost.
            for (const kk of domain) {
              const v = (kk === k) ? sel.value : cur[kk];
              if (typeof v === "string" && v) next[kk] = v;
            }
            _stageSetting("botDelegation", { botDelegation: next });
          };
          row.appendChild(sel);
          wrap.appendChild(row);
        }
      }
    }
    _rowMore(wrap, key, null); _box().appendChild(wrap);
  }

  // --- Block-565  Song services and rank rows
  // No service and no rank is named here. A new one gets its row by itself.
  // Rules:    Rule-069  One number, list or rule has one home
  function _renderSongServiceRows(s, editable) {
    const r = (Room.getSettingRanges ? (Room.getSettingRanges().songServices || null) : null);
    const keys = (r && Array.isArray(r.keys)) ? r.keys : [];
    const cur = (s && s.songServices && typeof s.songServices === "object") ? s.songServices : {};
    let rows = [];
    try { rows = Songs.services(); } catch (e) { rows = []; }
    for (const short of keys) {
      const svc = rows.find((x) => x.short === short) || { short: short, name: short, allowInfo: null };
      const key = "songServices." + short;
      const row = H.el("div", { class: "set-row", "data-key": "songServices", "data-service": short });
      _rowHead(row, key, svc.name + " songs", svc.allowInfo || null);
      row.appendChild(_choiceList(key, [["off", "Off"], ["on", "On"]], cur[short] === true ? "on" : "off",
        (v) => _stageSetting("songServices", { songServices: Object.assign({}, cur, { [short]: v === "on" }) }), editable));
      _rowMore(row, key, null);
      _box().appendChild(row);
    }
  }

  function _renderRankBarRow(key, s, editable, desc, more) {
    const r = (Room.getSettingRanges ? (Room.getSettingRanges()[key] || null) : null);
    const values = (r && Array.isArray(r.values)) ? r.values : [];
    const cur = (s && typeof s[key] === "string") ? s[key] : null;
    const row = H.el("div", { class: "set-row", "data-key": key });
    const line = _rowHead(row, key, _name(key), desc);
    if (!values.length) {
      line.appendChild(H.el("div", { class: "set-value", text: cur ? _rankUp(cur) : "\u2014" }));
    } else {
      row.appendChild(_choiceList(key, values.map((v) => [v, _rankUp(v)]), cur,
        (name) => _stageSetting(key, { [key]: name }), editable));
    }
    _rowMore(row, key, more);
    _box().appendChild(row);
  }

  function _renderSettingNote(heading, text) {
    const row = H.el("div", { class: "set-intro" });
    if (heading) row.appendChild(H.el("div", { class: "set-label", text: heading }));
    row.appendChild(H.el("div", { class: "set-desc", text: text }));
    _box().appendChild(row);
  }

  // --- Block-566  Rank tables and skip rules
  // Rules:    Rule-120  Always send all settings, and whole tables
  //           Rule-069  One number, list or rule has one home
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
    const lim = (Room.getSettingRanges ? (Room.getSettingRanges()[key] || null) : null);
    for (let i = 0; i < specs.length; i++) {
      const cur = rows[i] || {};
      const row = H.el("div", { class: "set-row set-rank-row" });
      const rankName = _rankLabel(specs[i].name);
      row.appendChild(H.el("span", { class: "set-rank-name", text: rankName }));
      // People without a rank are never enough on their own. That is fixed, also for the owner, so only show it.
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
      const slot = key + ":" + i;
      _showTyped(slot, input, err);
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
        const base = _valueNow(key);
        // Let the engine build the table. A list of ranks of our own once put a value on the wrong rank.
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

  function _renderSkipRoadsSetting(key, title, roads, editable, hint, more) {
    const list = Array.isArray(roads) ? roads : [];
    const lim = (Room.getSettingRanges ? (Room.getSettingRanges()[key] || null) : null);
    const row = H.el("div", { class: "set-row", "data-key": key });
    _rowHead(row, key, title, hint);
    const describe = (r) => {
      const parts = [];
      if (r.guestPlus > 0) parts.push(r.guestPlus + " from Guest up");
      if (r.vipPlus > 0) parts.push(r.vipPlus + " from VIP up");
      return parts.length ? "Skip at " + parts.join(" and ") : "Empty rule (ignored)";
    };
    {
      const lo = lim ? lim.itemMin : 0, hi = lim ? lim.itemMax : Infinity;
      const most = lim ? lim.maxItems : Infinity, fewest = lim ? lim.minItems : 1;
      const clamp = (x) => Math.min(hi, Math.max(lo, Math.round(Number(x) || 0)));
      const draft = list.map((r) => ({ guestPlus: r.guestPlus || 0, vipPlus: r.vipPlus || 0 }));
      const box = H.el("div", { class: "set-rules" });
      let err = null;
      const commit = () => {
        // A rule without numbers is no rule. A list that the room would drop is not kept at all.
        const real = draft.filter((r) => r.guestPlus > 0 || r.vipPlus > 0);
        if (real.length < fewest || real.length > most) {
          if (err) {
            err.textContent = (real.length < fewest)
              ? ("A room needs at least " + fewest + " skip rule" + (fewest === 1 ? "" : "s") + " with a number above 0.")
              : ("Up to " + most + " rules.");
            err.style.display = "block";
          }
          _markInvalid(key, key, err ? err.textContent : "These skip rules cannot be sent.");
          return;
        }
        if (err) err.style.display = "none";
        _stageSetting(key, { [key]: real }, false);
      };
      const redraw = () => {
        while (box.firstChild) box.removeChild(box.firstChild);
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
            H.el("div", { class: "set-num" }, [
              H.el("span", { class: "set-pair" }, [H.el("span", { class: "set-unit", text: "Guest and up" }), g]),
              H.el("span", { class: "set-pair" }, [H.el("span", { class: "set-unit", text: "VIP and up" }), v])]),
          ]));
        });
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

  // --- Block-567  Numbers and the background link
  // A row may start higher than the engine allows. REP reads everything under 30 minutes as 30.
  // Rules:    Rule-069  One number, list or rule has one home
  const _ROW_LEAST = { repSummaryMs: 30 };
  function _renderNumberSettingRow(key, label, current, min, max, editable, hint, scale, unit, more) {
    const _r = (Room.getSettingRanges ? (Room.getSettingRanges()[key] || null) : null);
    const f = (_r && typeof _r.scale === "number" && _r.scale > 0)
      ? _r.scale : ((typeof scale === "number" && scale > 0) ? scale : 1);
    // min and max from the call are only for when the engine does not answer.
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
    _showTyped(key, input, err);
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
    line.appendChild(H.el("div", { class: "set-num" }, [
      words ? H.el("span", { class: "set-readout", text: words }) : null,
      H.el("span", { class: "set-range", text: min + "\u2013" + max }),
      unit ? H.el("span", { class: "set-unit", text: unit }) : null, input,
    ]));
    row.appendChild(err);
    _rowMore(row, key, more);
    _box().appendChild(row);
  }

  function _renderBgSettingRow(s, isOwner, editable) {
    const cur = (s && s.bg) || null;
    const row = H.el("div", { class: "set-row", "data-key": "bg" });
    _rowHead(row, "bg", _name("bg"), "A PNG or JPEG link from an approved image host, shown behind the room.", cur ? "Set" : "None");
    const input = H.el("input", { type: "text", class: "uq-input",
      placeholder: editable ? "Paste an image link" : "No background", value: cur || "" });
    input.disabled = !editable;
    input.setAttribute("aria-label", "Background image link");
    const clearBtn = H.el("button", { class: "set-opt", text: "Clear" });
    clearBtn.disabled = !editable;
    const err = H.el("div", { class: "set-hint", style: "color:#ff6b6b;display:none;" });
    const check = () => {
      const raw = input.value.trim();
      if (!raw) { err.style.display = "none"; delete _invalid.bg; delete _staged.values.bg; _renderBar(); return; }
      // The same list of sites that decides which pictures people load, so what is accepted here is also shown.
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
    row.appendChild(H.el("div", { class: "set-num set-link" }, [input, clearBtn]));
    if (!ChatPrefs.bgOpts().bgOn) {
      row.appendChild(H.el("div", { class: "set-desc",
        text: "You have backgrounds turned off for yourself (\u2699 Settings), so you won't see this even when it's set." }));
    }
    row.appendChild(err);
    _rowMore(row, "bg", null); _box().appendChild(row);
  }

  return { renderSettings, renderChatSettings, refreshRepCard };
})();
