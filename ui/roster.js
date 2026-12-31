// File-079  People and your picture
// Job:      draws your own picture with its menu, Join and Leave, the People list, the card of a person, and the upgrade button
// Rules:    Rule-112  Screens ask Actions, never the engine
// Lessons:  -
// History:  -

// --- Block-531  Your picture and its ring
// MatrixStatus says the colour and the words. Red is only for a rank that is not the same everywhere.
const Roster = (() => {

  const { refs } = UIBase;
  const H = UIBase.host;

  let _joinResizeWired = false;

  function renderMyRank() {
    const myId = MiddleLayer.me() || "";
    H.headerFit().fullId = myId;
    if (refs.myIdBadge) refs.myIdBadge.textContent = myId;
    H._fitHeader();
    if (refs.myAvatarSlot && myId) {
      refs.myAvatarSlot.replaceChildren(H.avatarEl(myId, 28));
      ownPicture(refs.myAvatarSlot, { rank: true, layouts: true, room: true });
    }
    _drawMenuRank();
  }

  const OWN_RINGS = ["green", "orange", "red", "both"];
  const _ownSlots = [];   // each place where your picture stands
  let _ownWired = false;
  let _menu = null;
  function ownPicture(slot, opts) {
    if (!slot || !slot.classList) return slot;
    const rank = !(opts && opts.rank === false);
    const layouts = !!(opts && opts.layouts === true);
    const room = !!(opts && opts.room === true);
    let rec = null;
    for (const r of _ownSlots) if (r.slot === slot) rec = r;
    if (!rec) { rec = { slot: slot, rank: rank, layouts: layouts, room: room }; _ownSlots.push(rec); } else { rec.rank = rank; rec.layouts = layouts; rec.room = room; }
    slot.classList.add("st-ring");
    slot.classList.remove("rank-off");
    slot.setAttribute("role", "button");
    slot.setAttribute("tabindex", "0");
    slot.setAttribute("aria-label", "Your picture");
    slot.onclick = () => { if (_menu && _menu.rec === rec) _closeMenu(); else _openMenu(rec); };
    slot.onkeydown = (e) => { if (e && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); slot.onclick(); } };
    _paintOwn(rec);
    _wireOwn();
    return slot;
  }
  function _ownState(rec) {
    try { return MatrixStatus.state({ rank: rec ? rec.rank : true }); } catch (e) { return { lines: [], ring: "green", chat: null }; }
  }
  function _paintOwn(rec) {
    const ring = _ownState(rec).ring;
    for (const r of OWN_RINGS) { if (r === ring) rec.slot.classList.add("st-" + r); else rec.slot.classList.remove("st-" + r); }
    try { rec.slot.dataset.ring = ring; } catch (e) {}
  }
  function _wireOwn() {
    if (_ownWired || typeof MatrixStatus === "undefined" || !MatrixStatus.onChange) return;
    _ownWired = true;
    let waitSig = "";
    MatrixStatus.onChange(() => {
      for (const r of _ownSlots) _paintOwn(r);
      _drawMenuLines();
      _drawMenuRank();
      const sig = H.slowWaitSig ? H.slowWaitSig() : "";
      if (sig !== waitSig) { waitSig = sig; if (_rankRunningNow() && typeof _cardRank.note === "function") { try { _cardRank.note(); } catch (e) {} } }
    });
    if (typeof document !== "undefined" && document.addEventListener) {
      // A click outside or Escape closes the menu.
      document.addEventListener("pointerdown", (e) => {
        if (!_menu) return;
        const t = e && e.target;
        if (t && ((_menu.el.contains && _menu.el.contains(t)) || (_menu.rec.slot.contains && _menu.rec.slot.contains(t)))) return;
        _closeMenu();
      }, true);
      document.addEventListener("keydown", (e) => {
        if (!_menu || !e || e.key !== "Escape") return;
        const slot = _menu.rec.slot;
        _closeMenu();
        try { slot.focus(); } catch (x) {}
      });
    }
  }

  // --- Block-532  The menu under your picture
  // From top to bottom: you with your rank, the room, how it stands with Matrix, and the layouts. The first two have a
  // copy button for the ID.
  // Lessons:  Lesson-022  Owner and bot look the same in a room
  function _openMenu(rec) {
    _closeMenu();
    const myId = MiddleLayer.me() || "";
    const pic = H.el("button", { class: "st-pic", type: "button", "aria-label": "Change your picture" },
                     [H.avatarEl(myId, 48), H.el("span", { class: "st-pic-edit", "aria-hidden": "true", text: "\u270E" })]);
    pic.onclick = () => { _closeMenu(); _pickAvatarFile(); };
    // The rank, the room and the layouts: only inside a room.
    const rank = rec.room ? H.el("div", { class: "st-rank-line" }) : null;
    const who = H.el("div", { class: "st-who" }, [H.el("div", { class: "st-name", text: H.shortName(myId) }), H.el("div", { class: "st-id", text: myId }), rank]);
    const copy = H.copyButton("⧉", () => MiddleLayer.me() || "", "copy-btn icon-only st-copy", "Copy my Matrix ID");
    const parts = [H.el("div", { class: "st-head" }, [pic, who, copy])];
    const seg = rec.room ? _roomSegment() : null;
    if (seg) parts.push(seg);
    const lines = H.el("div", { class: "st-lines" });
    parts.push(lines);
    const el = H.el("div", { class: "st-menu", role: "dialog", "aria-label": "You and Matrix" }, parts);
    _menu = { el: el, lines: lines, rank: rank, rec: rec, stick: null, tiles: null };
    if (rec.layouts) el.appendChild(_menu.tiles = H.el("div", { class: "st-lays", role: "group", "aria-label": "Layout" }));
    _drawMenuRank();
    _drawMenuLines();
    _drawLayoutTiles();
    document.body.appendChild(el);
    _menu.stick = H.stickToButton(el, rec.slot);
  }
  function _roomSegment() {
    let cur = null;
    try { cur = Room.getCurrent ? Room.getCurrent() : null; } catch (e) { cur = null; }
    if (!cur || !cur.spaceId) return null;
    const copy = H.copyButton("⧉", () => cur.spaceId || "", "copy-btn icon-only st-copy st-room-copy", "Copy room ID");
    return H.el("div", { class: "st-head st-room" }, [
      H.el("div", { class: "st-who" }, [H.el("div", { class: "st-name", text: cur.name || cur.spaceId }), H.el("div", { class: "st-id", text: cur.spaceId })]),
      copy,
    ]);
  }
  const RANK_FILL = 0.16, RANK_EDGE = 0.55;
  function _tint(hex, a) {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || ""));
    return m ? "rgba(" + parseInt(m[1], 16) + ", " + parseInt(m[2], 16) + ", " + parseInt(m[3], 16) + ", " + a + ")" : "transparent";
  }
  // transport is the real level in Matrix. By the other reading, the owner would be called Bot.
  function _rankPill() {
    let rank = null;
    try { const r = MiddleLayer.myRanks(); rank = r ? r.transport : null; } catch (e) { rank = null; }
    const color = H.rankColor(rank);
    const pill = H.el("span", { class: "st-rank", text: H.rankName(rank) });
    pill.style.color = color;
    pill.style.background = _tint(color, RANK_FILL);
    pill.style.borderColor = _tint(color, RANK_EDGE);
    return pill;
  }
  function _drawMenuRank() {
    if (!_menu || !_menu.rank) return;
    _menu.rank.replaceChildren(_rankPill());
  }
  function _drawMenuLines() {
    if (!_menu) return;
    const rows = [];
    for (const l of _ownState(_menu.rec).lines) {
      rows.push(H.el("div", { class: "st-line", "data-kind": l.key }, [
        H.el("span", { class: "st-label", text: l.label }),
        l.act === "sign-in" ? _signInButton(l) : H.el("span", { class: "st-state st-" + l.tone, text: l.text }),
      ]));
    }
    _menu.lines.replaceChildren.apply(_menu.lines, rows);
  }
  // Matrix ended this session. The button leaves the room and loads the page again, and that shows the sign-in.
  function _signInButton(l) {
    const b = H.el("button", { class: "st-state st-" + l.tone + " st-signin", type: "button",
      text: (typeof SharedWords !== "undefined" && SharedWords.words("signed-out", "button")) || "" });
    b.onclick = (e) => {
      if (e && e.stopPropagation) e.stopPropagation();
      b.disabled = true;
      try { Room.leave("signing in again", { reloading: true }); } catch (x) {}
      try { location.reload(); } catch (x) {}
    };
    return b;
  }
  function _drawLayoutTiles() {
    if (!_menu || !_menu.tiles) return;
    let list = [], on = null;
    try { list = H.layouts ? H.layouts() : []; on = H.layoutMode ? H.layoutMode() : null; } catch (e) { list = []; }
    const tiles = list.map((l) => {
      const cols = [];
      for (let i = 0; i < (l.cols || 1); i++) cols.push(H.el("span", { class: "st-lay-col" }));
      const t = H.el("button", { class: "st-lay" + (l.id === on ? " on" : ""), type: "button", title: l.hint || l.label, "aria-pressed": l.id === on ? "true" : "false", "data-layout": l.id },
        [H.el("span", { class: "st-lay-pic" + (l.id === "phone" ? " st-lay-phone" : "") }, cols), H.el("span", { class: "st-lay-word", text: l.label })]);
      t.onclick = (e) => { if (e && e.stopPropagation) e.stopPropagation(); try { H._setLayout(l.id); } catch (x) {} _closeMenu(); };
      return t;
    });
    _menu.tiles.replaceChildren.apply(_menu.tiles, tiles);
  }
  function _closeMenu() {
    if (!_menu) return;
    if (_menu.stick) _menu.stick.stop();
    try { _menu.el.remove(); } catch (e) {}
    _menu = null;
  }

  // --- Block-533  Change your picture
  let _avatarUploading = false;
  function _pickAvatarFile() {
    if (_avatarUploading) return;
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.style.display = "none";
    input.onchange = () => {
      const file = input.files && input.files[0];
      if (file) _doAvatarUpload(file);
      input.remove();
    };
    document.body.appendChild(input);
    input.click();
  }

  function _setAvatarNote(text, isError) {
    const notes = [refs.avatarNote, (typeof document !== "undefined" && document.getElementById) ? document.getElementById("rooms-avatar-note") : null];
    for (const n of notes) {
      if (!n) continue;
      n.textContent = text || "";
      n.style.color = isError ? "#ff6b6b" : "#888";
    }
  }

  async function _doAvatarUpload(file) {
    if (!Media.uploadAvatar) return;
    _avatarUploading = true;
    _setAvatarNote("Uploading…", false);
    try {
      const r = await Media.uploadAvatar(file);
      if (r && r.ok) {
        _setAvatarNote("Updated", false);
        setTimeout(() => _setAvatarNote("", false), 2500);
      } else {
        _setAvatarNote((r && r.reason) || "Upload failed", true);
        setTimeout(() => _setAvatarNote("", false), 5000);
      }
    } catch (e) {
      Logger.warn("Avatar upload: " + (e && e.message));
      _setAvatarNote("Upload failed — try again", true);
      setTimeout(() => _setAvatarNote("", false), 5000);
    } finally {
      _avatarUploading = false;
    }
  }

  // --- Block-534  Join and Leave
  // Wide and compact: shorter words until the row fits, and only then two rows. Phone: always the full words, beside
  // the
  // other buttons or under them. A tap may not make anything jump.
  const _JOIN_LADDER = ["Join the DJ queue", "Join DJ queue", "Join queue", "Join", "JQ"];
  const _LEAVE_LADDER = ["Leave the DJ queue", "Leave DJ queue", "Leave queue", "Leave", "LQ"];
  function _fitJoinLabel(active) {
    const btn = refs.joinBtn;
    if (!btn) return;
    const ladder = active ? _LEAVE_LADDER : _JOIN_LADDER;
    btn.title = ladder[0];
    const row = btn.closest ? btn.closest(".playback-controls") : null;
    if (row && row.classList) row.classList.remove("pc-under");
    const fits = () => !row || row.scrollWidth <= row.clientWidth + 1;
    const stepDown = () => {
      for (let i = 0; i < ladder.length; i++) {
        btn.textContent = ladder[i];
        if (i === ladder.length - 1) break;
        if (!row) break;
        if (fits()) break;
      }
    };
    if (row && row.classList) row.classList.remove("pc-wrap");
    stepDown();
    if (row && row.classList && !fits()) { row.classList.add("pc-wrap"); stepDown(); }
    if (!_joinResizeWired) _wireJoinResize();
  }
  function _wireJoinResize() {
    if (_joinResizeWired) return;
    _joinResizeWired = true;
    let _rt;
    // Draw all of it, not only the words: or the reason why you may not join is gone.
    window.addEventListener("resize", () => {
      clearTimeout(_rt);
      _rt = setTimeout(() => { if (refs.joinBtn) renderJoinBtn(); }, 120);
    });
  }

  function _placePhoneJoin(active) {
    const btn = refs.joinBtn, lock = refs.leaveLockBtn;
    if (!btn) return;
    const full = active ? _LEAVE_LADDER[0] : _JOIN_LADDER[0];
    btn.textContent = full;
    btn.title = full;
    if (!_joinResizeWired) _wireJoinResize();
    const row = btn.closest ? btn.closest(".playback-controls") : null;
    if (!row || !row.classList) return;
    const lockShown = lock ? lock.style.display : null;
    row.classList.remove("pc-wrap", "pc-under");
    row.classList.add("pc-measure");
    // Measure with the widest: Leave and its lock. So Join and Leave always stand in the same place.
    btn.textContent = _LEAVE_LADDER[0];
    if (lock) lock.style.display = "";
    const fits = row.scrollWidth <= row.clientWidth + 1;
    btn.textContent = full;
    if (lock) lock.style.display = lockShown;
    row.classList.remove("pc-measure");
    row.classList.toggle("pc-under", !fits);
  }

  function renderJoinBtn() {
    if (!refs.joinBtn) return;
    const active = UserQueue.isActive();
    const stackLeft = UserQueue.stackCount ? UserQueue.stackCount() : 0;

    refs.joinBtn.classList.remove("active", "dropped", "refilling");

    let refused = null;
    // Leave always works. Maybe the room refused the join, and then this is the only way out.
    if (active) {
      refs.joinBtn.classList.add("active");
      refs.joinBtn.disabled = false;
    } else {
      const d = Actions.describe("dj.join");
      if (!d.enabled) refused = d.reason || null;
      // Without a song you would be in the queue and never play.
      refs.joinBtn.disabled = stackLeft === 0 || !d.enabled;
    }
    if (H.layoutMode && H.layoutMode() === "phone") _placePhoneJoin(active); else _fitJoinLabel(active);
    // After the fitting, because that writes its own hint.
    if (refused) refs.joinBtn.title = refused;

    if (refs.leaveLockBtn) {
      // It begins locked each time it appears, but a redraw does not lock it.
      const wasShown = refs.leaveLockBtn.style.display !== "none";
      if (active) {
        if (!wasShown) H._relock("leave");
        refs.leaveLockBtn.style.display = "";
      } else {
        refs.leaveLockBtn.style.display = "none";
        H._relock("leave");
      }
      H._renderLeaveLock();
    }
  }

  // --- Block-535  The card of a person: actions, and when to redraw
  // One row for each button. Actions says if it may be used and why not. A new button: a row here, and one in Actions.
  const _CARD_ACTIONS = [
    // Out of the room. Out of the DJ queue is something else (dj.remove, and staff can do that with
    // everyone). So keep the words apart.
    { action: "member.kick", label: "Remove From Room", icon: "\u21E5",
      confirm: (m) => "Remove " + m.name + " from this room?",
      note: "They are removed from all of this room's channels now. It does not keep them out.",
      danger: false },
    { action: "member.ban", label: "Ban", icon: "\u2298",
      confirm: (m) => "Ban " + m.name + " from this room?",
      note: "They are removed and cannot come back unless the ban is lifted.",
      danger: true },
    // \uFE0E: draw the sign as text, not as a coloured picture. closeOnRun: what it opens is behind the card.
    { action: "chat.dm", label: "Direct Message", icon: "\u2709\uFE0E",
      confirm: null, note: null, danger: false, closeOnRun: true },
    { action: "chat.mention", label: "Chat Mention", icon: "@",
      confirm: null, note: null, danger: false, closeOnRun: true },
  ];

  function _cardActions() {
    // An action that nobody knows would be a button that never works.
    const known = (typeof MiddleLayer !== "undefined" && MiddleLayer.ACTS) ? Object.keys(MiddleLayer.ACTS) : [];
    return _CARD_ACTIONS.filter((row) => known.indexOf(row.action) >= 0);
  }

  let _userCard = null;
  function _closeUserCard() {
    if (_userCard) { try { _userCard.remove(); } catch (e) {} _userCard = null; }
    _openCardRepaint = null;
    _cardRank.note = null;
  }

  // Everything about a running change in one object: a test takes it out together with the functions.
  const _cardRank = { BURST_MS: 200, burstTimer: null, note: null, wired: false, wasRunning: false };
  let _openCardRepaint = null;
  function _rankRunningNow() {
    try { const j = Room.rankJob ? Room.rankJob() : null; return !!(j && j.state === "running") || !!(Room.upgradeBotStep && Room.upgradeBotStep()); } catch (e) { return false; }
  }
  // One rank change gives twenty events or more. Drawing the card each time closed the list under your mouse. So:
  // while a
  // change runs, only its line; or else once for all events in this short time.
  function refreshUserCard() {
    if (typeof _openCardRepaint !== "function") return;
    if (_rankRunningNow()) { if (typeof _cardRank.note === "function") { try { _cardRank.note(); } catch (e) {} } return; }
    if (_cardRank.burstTimer) return;
    _cardRank.burstTimer = setTimeout(() => {
      _cardRank.burstTimer = null;
      if (typeof _openCardRepaint === "function") { try { _openCardRepaint(); } catch (e) {} }
    }, _cardRank.BURST_MS);
  }
  function _onRankJob(j) {
    const running = !!(j && j.state === "running") || _rankRunningNow();
    const turned = running !== _cardRank.wasRunning;
    _cardRank.wasRunning = running;
    if (turned) { if (typeof _openCardRepaint === "function") { try { _openCardRepaint(); } catch (e) {} } return; }
    if (typeof _cardRank.note === "function") { try { _cardRank.note(); } catch (e) {} }
  }

  // --- Block-536  The card of a person
  // Everything is asked again each time it draws. An open card draws again when a rank or a person changes.
  // Rules:    Rule-070  One rank change at a time, until it is read back
  //           Rule-063  A person opens the same card everywhere
  // History:  History-020  Repair uses the rank that was set last

  // Use this wherever a person is shown. For a picture, give it the box around it: the picture itself is replaced
  // when it
  // has loaded.
  function _wireCardTrigger(node, userId, rank) {
    if (!node || !userId) return node;
    const lvl = (typeof rank === "string") ? rank : H._rosterLevel(userId);
    node.setAttribute("role", "button");
    node.setAttribute("tabindex", "0");
    node.classList.add("uc-trigger");
    node.onclick = () => openUserCard({ userId: userId, name: H.shortName(userId), rank: lvl });
    node.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); node.onclick(); }
    };
    return node;
  }

  function _cardMount(node) {
    _closeUserCard();
    _userCard = node;
    document.body.appendChild(node);
  }

  function openUserCard(member) {
    if (!member || !member.userId) return;
    const m = {
      userId: member.userId,
      name: member.name || H.shortName(member.userId),
      rank: (typeof member.rank === "string") ? member.rank : H._rosterLevel(member.userId),
    };

    const result = H.el("div", { class: "uc-note muted" });

    const nameEl = H.el("span", { class: "uc-name", text: m.name });
    nameEl.style.color = H.rankColor(m.rank);
    // One lock for rank, remove and ban. It begins locked, and stays open until you close it or lose the right.
    let unlocked = false;
    const GATED = { "member.kick": true, "member.ban": true };   // the ones behind the lock
    let rankD = null, specs = [], anyGated = false;
    const fresh = () => {
      try {
        const ms = MiddleLayer.members();
        const r = ((ms && ms.people) || []).find((x) => x && x.ref === m.userId);
        if (r && typeof r.rank === "string") m.rank = r.rank;
      } catch (e) {}
      nameEl.style.color = H.rankColor(m.rank);
      const target = { userId: m.userId, targetRank: m.rank };
      rankD = Actions.describe("rank.assign", target);
      specs = _cardActions().map((spec) => ({ spec: spec, d: Actions.describe(spec.action, target) }));
      anyGated = rankD.enabled || specs.some((x) => GATED[x.spec.action] && x.d.enabled);
      if (!anyGated) unlocked = false;   // not back by itself when the right comes back
    };
    const lockSlot = H.el("div", { class: "uc-lock" });
    const headAv = H.el("span", { class: "uc-av" }, [H.avatarEl(m.userId, 40)]);
    const head = H.el("div", { class: "uc-head" }, [
      headAv,
      H.el("div", { class: "uc-id" }, [
        nameEl,
        H.el("span", { class: "uc-mxid", text: m.userId }),
      ]),
      lockSlot,
    ]);

    const rankSlot = H.el("div", { class: "uc-rank" });
    const offSlot = H.el("div", { class: "uc-rank-off" });
    const noteSlot = H.el("div", { class: "uc-rank-note muted" });
    const actsSlot = H.el("div", { class: "uc-acts" });
    const body = H.el("div", { class: "uc-body" }, [rankSlot, offSlot, noteSlot, actsSlot]);
    const LOCKED_TITLE = "Locked \u2014 unlock this card to change their rank, remove or ban them";
    let gatedNow = [];
    let rankSig = null;
    let rankPicker = null;
    let pickerOpen = false;
    // children is no real list: without Array.from this gives an error, and the card does not open.
    const shapeOf = (n) => JSON.stringify([n.disabled === true, n.title || "", Array.from(n.children || []).map((c) =>
      [c.value !== undefined ? c.value : (c.attrs && c.attrs.value), c.text !== undefined ? c.text : c.textContent, !!(c.disabled || (c.attrs && c.attrs.disabled)), !!c.selected])]);
    // What the running rank change is doing. Here we only show it.
    const note = () => {
      let j = null, up = null;
      try { j = Room.rankJob ? Room.rankJob() : null; } catch (e) { j = null; }
      try { up = Room.upgradeBotStep ? Room.upgradeBotStep() : null; } catch (e) { up = null; }
      H.clear(noteSlot);
      if (noteSlot.classList) noteSlot.classList.remove("uc-rank-waits");
      const waitLine = (sw) => { if (!sw) return; noteSlot.appendChild(sw); if (noteSlot.classList) noteSlot.classList.add("uc-rank-waits"); };
      if (up && !(j && j.state === "running")) {
        noteSlot.appendChild(H.el("span", { text: up.text }));
        waitLine(H.slowWait ? H.slowWait("ranks") : null);
        if (rankPicker && rankSig && rankSig.indexOf("shown|") === 0) {
          try { const d = Actions.describe("rank.assign", { userId: m.userId, targetRank: m.rank }); if (!d.enabled && d.reason) rankPicker.title = d.reason; } catch (e) {}
        }
        return;
      }
      if (!j) return;
      const mine = j.userId === m.userId;
      if (j.state === "running") {
        const of = j.total ? j.done + " of " + j.total : "";
        noteSlot.appendChild(H.el("span", { text: mine ? (j.repair ? "Repairing " + (m.name || j.name) + "'s rank\u2026" : "Changing to " + H.rankName(j.rank) + "\u2026") + (of ? " " + of : "")
          : "Waiting \u2014 a rank change for " + (j.name || j.userId) + " is running" + (of ? " (" + of + ")" : "") }));
        if (mine) {
          const fill = H.el("div", { class: "room-leave-fill" });
          fill.style.width = (j.total ? Math.round((100 * j.done) / j.total) : 0) + "%";
          noteSlot.appendChild(H.el("div", { class: "uc-rank-bar room-leave-track" }, [fill]));
          waitLine(H.slowWait ? H.slowWait("ranks") : null);
        }
        if (rankPicker && rankSig && rankSig.indexOf("shown|") === 0) {
          try { const d = Actions.describe("rank.assign", { userId: m.userId, targetRank: m.rank }); if (!d.enabled && d.reason) rankPicker.title = d.reason; } catch (e) {}
        }
        return;
      }
      if (!mine) return;
      if (j.state === "done") { noteSlot.appendChild(H.el("span", { text: H.rankName(j.rank) + " \u2713" })); return; }
      noteSlot.appendChild(H.el("span", { text: j.repair
        ? "Repair stopped at " + j.done + " of " + j.total + " \u2014 not confirmed: " + ((j.failed || []).join(", ") || "unknown")
        : "Not finished \u2014 not confirmed: " + ((j.failed || []).join(", ") || "unknown") }));
      // Trying again is also the repair: it sets everything once more.
      const again = H.el("button", { class: "mini uc-retry", text: j.repair ? "Repair again" : "Try again" });
      if (!unlocked) { again.disabled = true; again.title = LOCKED_TITLE; }
      else again.onclick = async () => {
        let tr = m.rank;
        if (j.repair) { try { const st = Room.rankStanding ? Room.rankStanding(m.userId) : null; if (st && typeof st.rank === "string") tr = st.rank; } catch (e) {} }
        const sent = Actions.perform("rank.assign", j.repair ? { userId: m.userId, targetRank: tr, newLevel: j.rank, repair: true }
          : { userId: m.userId, targetRank: m.rank, newLevel: j.rank });
        try { told(await sent); } catch (e) { result.textContent = e.message || "Couldn't change that rank."; }
      };
      noteSlot.appendChild(again);
    };
    // Their rank is not the same everywhere: say where, and offer to repair it. Not while a change for them runs or
    // stopped.
    const stand = () => {
      H.clear(offSlot);
      if (H.rankRing) H.rankRing(headAv, m.userId);
      let st = null, j = null;
      try { st = Room.rankStanding ? Room.rankStanding(m.userId) : null; } catch (e) { st = null; }
      if (!st || !st.outOfStep) return;
      try { j = Room.rankJob ? Room.rankJob() : null; } catch (e) { j = null; }
      if (j && j.userId === m.userId && j.state !== "done") return;
      const parts = [];
      if (typeof st.room === "string") parts.push(H.rankName(st.room) + " in the room");
      (st.byRank || []).filter((b) => b.rank !== st.room).forEach((b, i) =>
        parts.push(H.rankName(b.rank) + " in " + b.n + (i === 0 ? " of its " + st.count + (st.count === 1 ? " channel" : " channels") : "")));
      offSlot.appendChild(H.el("span", { class: "uc-off-line", text: m.name + "'s rank isn't the same everywhere in this room: " + parts.join(", ") + "." +
        // Not known which came last? Then offer each of them.
        (st.by === "unknown" ? " This device can't tell which was set last." : "") }));
      const offer = (typeof st.target === "string") ? [st.target]
        : [st.room].concat((st.byRank || []).map((b) => b.rank)).filter((r, i, a) => typeof r === "string" && a.indexOf(r) === i);
      const tr = (typeof st.rank === "string") ? st.rank : m.rank;
      let mine = 0;
      for (const rank of offer) {
        const d = Actions.describe("rank.assign", { userId: m.userId, targetRank: tr, newLevel: rank });
        if (!d.permitted) continue;
        mine++;
        const b = H.el("button", { class: "mini uc-repair", text: "Repair to " + H.rankName(rank) });
        if (MiddleLayer.rankReady(rank) !== true) { b.disabled = true; b.title = H.rankName(rank) + " \u2014 upgrade the room first"; }
        else if (!d.enabled) { b.disabled = true; b.title = d.reason || "Not available right now"; }
        else if (!unlocked) { b.disabled = true; b.title = LOCKED_TITLE; }
        else b.onclick = async () => {
          const sent = Actions.perform("rank.assign", { userId: m.userId, targetRank: tr, newLevel: rank, repair: true });
          try { told(await sent); } catch (e) { result.textContent = e.message || "Couldn't repair that rank."; }
        };
        offSlot.appendChild(b);
      }
      if (mine) return;
      let who = null;
      try { who = MiddleLayer.rankRepair ? MiddleLayer.rankRepair(m.userId, offer) : null; } catch (e) { who = null; }
      if (who && (who.owner || typeof who.rank === "string")) {
        offSlot.appendChild(H.el("span", { class: "uc-off-who", text: who.owner ? "Owner can repair it." : H.rankName(who.rank) + "+ can repair it." }));
      }
    };
    const REFUSED = { "rank-change-running": "Another rank change is running \u2014 wait for it to finish.",
                      "upgrade-first": "That rank needs the room upgraded first.", "denied": "Your rank cannot give that rank." };
    const told = (res) => { if (res && res.ok === false && REFUSED[res.reason]) result.textContent = REFUSED[res.reason]; };
    const paint = () => {
      fresh();
      gatedNow = [];
      const gatedBtns = gatedNow;
      H.clear(actsSlot);
      H.clear(lockSlot);
      if (anyGated) {
        lockSlot.appendChild(H._panelLockBtn(!unlocked,
          unlocked ? "Moderation unlocked \u2014 click to lock" : LOCKED_TITLE,
          () => { unlocked = !unlocked; paint(); }));
      }
      let row = null, picker = null;
      // You may not change it: a box with only their rank, and why not.
      if (!rankD.enabled) {
        row = H.el("div", { class: "uc-row" }, [H.el("span", { class: "uc-label", text: "Rank" })]);
        const shown = H.el("select", { class: "rank-select" });
        shown.appendChild(H.el("option", { value: String(m.rank), text: H.rankName(m.rank) }));
        shown.disabled = true;
        shown.title = rankD.reason || "Your rank cannot change theirs";
        row.appendChild(shown);
        picker = shown;
      }
      if (rankD.enabled) {
        row = H.el("div", { class: "uc-row" }, [H.el("span", { class: "uc-label", text: "Rank" })]);
        const sel = rankSelect(m.rank, async (lvl) => {
          if (!unlocked) { back(); return; }
          const sent = Actions.perform("rank.assign", { userId: m.userId, targetRank: m.rank, newLevel: lvl });
          let res;
          try { res = await sent; }
          catch (e) { back(); result.textContent = e.message || "Couldn't change that rank."; return; }
          if (!(res && res.ok === true)) back();
          told(res);
        }, m.userId);
        const drawn = sel.value;
        // No change was started, so show the old rank. Else you cannot pick the same one again.
        const back = () => { if (rankPicker === sel) sel.value = drawn; };
        if (!unlocked) { sel.disabled = true; sel.title = LOCKED_TITLE; }
        else {
          // The open list can lie over Remove and Ban.
          sel.onfocus = () => { pickerOpen = true; for (const b of gatedNow) { if (b._disarm) b._disarm(); b.disabled = true; } };
          sel.onblur = () => { pickerOpen = false; if (unlocked) for (const b of gatedNow) if (b._live) b.disabled = false; };
        }
        row.appendChild(sel);
        picker = sel;
      }
      // Is the list the same? Then leave it: it can be open.
      const sig = (rankD.enabled ? "live" : "shown") + "|" + shapeOf(picker);
      if (sig !== rankSig || !rankSlot.children.length) { H.clear(rankSlot); rankSlot.appendChild(row); rankSig = sig; rankPicker = picker; pickerOpen = false; }
      note();
      stand();
      for (const x of specs) {
        const spec = x.spec, d = x.d;
        const locked = !!GATED[spec.action] && !unlocked;
        const lbl = H.el("span", { class: "uc-lbl", text: d.label || spec.label });
        const btn = H.el("button", { class: "uc-action" + (spec.danger ? " uc-danger" : "") },
          [H.el("span", { class: "uc-ico", text: spec.icon || "" }), lbl]);
        btn.dataset.action = spec.action;
        if (GATED[spec.action]) gatedBtns.push(btn);
        btn.disabled = !d.enabled || locked;
        btn._live = !btn.disabled;
        if (GATED[spec.action] && pickerOpen) btn.disabled = true;
        if (!d.enabled && d.reason) btn.title = d.reason;
        else if (d.enabled && locked) btn.title = LOCKED_TITLE;
        const act = H.el("div", { class: "uc-act" }, [btn]);
        // You have the right, but not in this room. A phone shows no words under the mouse, so say it here too.
        const why = (GATED[spec.action] && d.permitted && !d.enabled && d.reason) ? H.el("div", { class: "uc-why muted", text: d.reason }) : null;
        if (d.enabled && !locked) {
          btn.onclick = () => _runCardAction(spec, m, btn, result, act, lbl);
        }
        actsSlot.appendChild(act);
        if (why) actsSlot.appendChild(why);
      }
    };
    paint();

    const close = H.el("button", { class: "mini", text: "Close", onclick: _closeUserCard });
    const card = H.el("div", { class: "uc-card" }, [head, body, result, H.el("div", { class: "uc-foot" }, [close])]);
    const overlay = H.el("div", { class: "uc-overlay" }, [card]);
    overlay.onclick = (e) => { if (e.target === overlay) _closeUserCard(); };
    _cardMount(overlay);
    _openCardRepaint = paint;
    _cardRank.note = note;
    if (!_cardRank.wired && Room.onRankJob) { Room.onRankJob(_onRankJob); _cardRank.wired = true; }
    _cardRank.wasRunning = _rankRunningNow();
  }

  // --- Block-537  Run an action of the card
  // Remove and Ban: the first click asks, and only the check mark at the other end of the row does it. The same place
  // again, or five seconds, cancels. So a double click never removes anyone.
  function _runCardAction(spec, m, btn, result, act, lbl) {
    const setLabel = (t) => { if (lbl) lbl.textContent = t; else btn.textContent = t; };
    const baseLabel = lbl ? lbl.textContent : btn.textContent;
    if (spec.confirm) {
      if (btn.dataset.armed === "1") { if (btn._disarm) btn._disarm(); return; }
      btn.dataset.armed = "1";
      const label = baseLabel;
      setLabel(spec.confirm(m));
      result.textContent = spec.note || "";
      const check = H.el("button", { class: "uc-confirm" + (spec.danger ? " uc-danger" : ""), text: "\u2713",
        title: "Yes \u2014 " + spec.confirm(m).replace(/\?$/, "") });
      check.dataset.confirmFor = spec.action;
      const disarm = () => {
        btn.dataset.armed = ""; setLabel(label); result.textContent = "";
        try { check.remove(); } catch (e) {}
        btn._disarm = null;
      };
      btn._disarm = disarm;
      check.onclick = () => { disarm(); _performCardAction(spec, m, btn, result, setLabel, label); };
      if (act) act.appendChild(check);
      setTimeout(() => { if (btn.dataset.armed === "1") disarm(); }, 5000);
      return;
    }
    _performCardAction(spec, m, btn, result, setLabel, baseLabel);
  }

  function _performCardAction(spec, m, btn, result, setLabel, label) {
    btn.disabled = true;
    setLabel("Working…");
    Actions.perform(spec.action, { userId: m.userId, targetRank: m.rank })
      .then((res) => {
        // Before the lines below: those count channels, and that says nothing about a chat.
        if (spec.closeOnRun) {
          _closeUserCard();
          // Use the room that comes back. Looking it up again could give another one.
          if (spec.action === "chat.dm" && res && res.ok !== false && res.roomId && !res.late) {
            ChatPanels._openDMFromAction(res.roomId);
          }
          if (spec.action === "chat.mention" && res && res.ok !== false && res.text) {
            ChatPanels.insertMention(res.text);
          }
          return;
        }
        // Some channels are still open: never say that it is done.
        if (res && res.ok === false) {
          const open = (res.failed || []).concat(res.unverified || []).length;
          result.textContent = "Not finished: " + (res.closed || 0) + " of " + (res.total || 0) +
            " channels done, " + open + " still open. Try again — repeating it is safe.";
          btn.disabled = false; setLabel(label);
          return;
        }
        if (res && res.reentry === "open") {   // anyone can come in here
          result.textContent = "Removed. This room is public, so they can come back in.";
        } else {
          result.textContent = "Done.";
        }
        setLabel(label);
      })
      .catch((e) => {
        result.textContent = (e && e.message) || "That didn't work.";
        btn.disabled = false; setLabel(label);
      });
  }

  // --- Block-538  The People list
  // Room decides who is active and in which order. The colour of the name is the rank, there is no word for it.
  // Rules:    Rule-076  Active means: a person did something
  function _repBadge(userId) {
    try { return (typeof Rep !== "undefined" && Rep.badge) ? (Rep.badge(userId) || null) : null; } catch (e) { return null; }
  }

  function renderRoster() {
    if (!refs.rosterBox) return;
    H.clear(refs.rosterBox);
    let ms = null;
    try { ms = MiddleLayer.members(); } catch (e) { ms = null; }
    const roster = ms ? ms.people : [];
    // null: not loaded yet. That is not the same as nobody.
    if (roster === null) {
      let late = false;
      try { late = !!(ms && ms.late); } catch (e) { late = false; }
      refs.rosterBox.appendChild(H.el("div", { class: "muted people-wait", text: late ? "Couldn't load people yet \u2014 retrying" : "Loading people\u2026" }));
      return;
    }
    if (!roster || roster.length === 0) {
      refs.rosterBox.appendChild(H.el("p", { class: "muted", text: "Just you so far" }));
      return;
    }
    let fold = null;
    try {
      const now = (typeof ServerClock !== "undefined" && ServerClock.serverNow) ? ServerClock.serverNow() : 0;
      fold = Room.presenceView ? Room.presenceView(now) : Room.recentlyActive(now);
    } catch (e) { fold = null; }
    const badges = Object.create(null);
    for (const m of roster) if (m && m.ref) badges[m.ref] = _repBadge(m.ref);
    // No REP number on this device? Then show nothing, never 0.
    const numberOf = (u) => (badges[u] && typeof badges[u].rep === "number") ? badges[u].rep : null;
    const ordered = Room.peopleOrder ? Room.peopleOrder(fold, roster, numberOf) : roster.map((m) => ({ member: m, active: null }));
    for (const it of ordered) {
      const member = it.member;
      const av = H.el("span", { class: "person-av" + (it.active ? " active" : "") }, [H.avatarEl(member.ref, 22)]);
      const nameEl = H.el("span", { class: "who", text: member.name || H.shortName(member.ref) });
      nameEl.style.color = H.rankColor(member.rank);
      _wireCardTrigger(nameEl, member.ref, member.rank);
      _wireCardTrigger(av, member.ref, member.rank);
      if (H.rankRing) H.rankRing(av, member.ref);
      const kids = [av, nameEl];
      if (it.active) {
        const ago = (typeof Panels !== "undefined" && Panels.agoFromServer) ? Panels.agoFromServer(it.active.lastTs) : "";
        if (ago) kids.push(H.el("span", { class: "person-ago", text: ago }));
      }
      const b = badges[member.ref];
      if (b && b.text) kids.push(H.el("span", { class: "person-rep", text: b.text }));
      const row = H.el("div", { class: "person" + (it.active ? "" : " inactive") }, kids);
      refs.rosterBox.appendChild(row);
    }
  }

  // --- Block-539  The list of ranks
  function rankSelect(currentRank, onPick, userId) {
    const sel = H.el("select", { class: "rank-select" });
    H.RANKS().forEach(r => {
      const d = Actions.describe("rank.assign", { userId: userId, targetRank: currentRank, newLevel: r.rank });
      // Not yours to give: leave it out. The next two are yours, but not now: show them grey, with the reason.
      if (!d.enabled && !d.permitted) return;
      if (MiddleLayer.rankReady(r.rank) !== true) {
        sel.appendChild(H.el("option", { value: r.rank, disabled: "disabled" }, H.rankName(r.rank) + " — upgrade the room first"));
        return;
      }
      if (!d.enabled) {
        sel.appendChild(H.el("option", { value: r.rank, disabled: "disabled" }, d.reason || r.name));
        return;
      }
      // Say what it does: this account becomes the bot of the room.
      const label = (r.rank === H.BOT_RANK()) ? "Bot (appoint as room bot)" : r.name;
      const opt = H.el("option", { value: r.rank, text: label });
      if (r.rank === currentRank) opt.selected = true;
      sel.appendChild(opt);
    });
    sel.onchange = () => onPick(sel.value);
    return sel;
  }

  // --- Block-540  Upgrade the room
  // Only the owner sees something here, and only when there is still something to unlock.
  function renderUpgradePanel() {
    const slot = refs.upgradeSlot;
    if (!slot) return;
    // runUpgrade shows its bar in the same place. The upgrade itself causes redraws, and those put a button over the
    // bar.
    if (RoomUpgrade.isRunning && RoomUpgrade.isRunning()) return;
    H.clearCountdown("upgrade-cooldown");
    H.clear(slot);
    // retryAt 0: look only at the right and the kind of room. The waiting time is shown below.
    if (!Actions.describe("room.upgrade", { retryAt: 0 }).enabled) return;
    let st;
    try { st = RoomUpgrade.status(); } catch (e) { return; }
    if (!st) return;

    if (st.currentBatch >= st.maxBatch) return;
    if (st.canUpgradeNow) {
      const label = st.inProgress ? "Resume (" + st.currentBatch + "/" + st.maxBatch + ")"
                                  : "Upgrade (" + st.currentBatch + "/" + st.maxBatch + ")";
      const btn = H.el("button", { class: "upgrade-btn", text: label });
      btn.onclick = () => runUpgrade();
      slot.appendChild(btn);
    } else if (st.nextAvailableAt) {
      const note = H.el("span", { class: "upgrade-note" });
      slot.appendChild(note);
      H.startCountdown("upgrade-cooldown", note, st.nextAvailableAt,
        "Next unlock in ", "",
        () => renderUpgradePanel());
    } else {
      H.clearCountdown("upgrade-cooldown");
    }
  }

  async function runUpgrade() {
    const slot = refs.upgradeSlot;
    if (!slot) return;
    if (RoomUpgrade.isRunning && RoomUpgrade.isRunning()) {
      Logger.warn("upgrade: already running — ignoring repeat trigger");
      return;
    }
    H.clear(slot);
    const fill = H.el("div", { class: "upgrade-bar-fill" });
    const lbl = H.el("span", { class: "upgrade-bar-label", text: "Starting…" });
    slot.appendChild(H.el("div", { class: "upgrade-bar" }, [H.el("div", { class: "upgrade-bar-track" }, [fill]), lbl]));
    let ok = true, res = null;
    try {
      res = await Actions.perform("room.upgrade", { onProgress: (completed, total, label, waitUntil) => {
        if (completed == null) {
          if (waitUntil) {
            H.slowCountdown("upgrade-ratelimit", lbl, waitUntil);
          } else {
            H.clearCountdown("upgrade-ratelimit");
            if (lbl.classList) lbl.classList.remove("slow-wait");
            lbl.textContent = label || "Waiting…";
          }
          return;
        }
        H.clearCountdown("upgrade-ratelimit");
        if (lbl.classList) lbl.classList.remove("slow-wait");
        fill.style.width = Math.round((completed / total) * 100) + "%";
        lbl.textContent = label + " (" + completed + "/" + total + ")";
      } });
    } catch (e) {
      ok = false;
      Logger.warn("upgrade: " + e.message);
    }
    H.clearCountdown("upgrade-ratelimit");
    if (ok) {
      fill.style.width = "100%";
      const bot = res && res.bot;
      const short = !!(bot && bot.ok === false);
      lbl.textContent = short ? "Done — the bot's level not confirmed: " + ((bot.failed || []).join(", ") || "unknown") : "Done";
      // Wait a moment before drawing the button: the news that it is done has to come back first.
      await new Promise(r => setTimeout(r, short ? H.UPGRADE_NOTE_PAUSE_MS() : H.UPGRADE_DONE_PAUSE_MS()));
    }
    renderUpgradePanel();
  }

  return {
    renderMyRank, ownPicture, renderJoinBtn, _wireCardTrigger, renderRoster, renderUpgradePanel,
    openUserCard, rankSelect, refreshUserCard,
  };
})();
