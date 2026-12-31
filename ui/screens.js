// File-080  Screens
// Job:      switches between the pages, draws the room list, opens a room, and links every change to the parts that
//           must be drawn again. app.js reaches it through Interface
// Rules:    -
// Lessons:  -
// History:  -

// --- Block-541  Show one page
const Screens = (() => {

  const { refs, _bg } = UIBase;
  const H = UIBase.host;

  let _mainWired = false;
  let _chatPrefsWired = false;
  let _roomsLocked = true;
  let _armedLeave = null;   // the room that asks "Leave anyway?" in its row
  let _othersOpen = false;   // the line with other Matrix rooms is open
  let _othersArmed = false;
  let _othersSpaces = new Set();
  let _othersAsk = null;

  let _currentScreen = null;
  function showScreen(id) {
    if (PlaylistPanels.previewActive()) PlaylistPanels._closePreview();
    if (PlaylistPanels.regionBlocksOpen()) PlaylistPanels._geoClose();
    // Leaving the room list closes its lock and everything that was opened in it.
    if (id !== "screen-rooms") { _roomsLocked = true; _armedLeave = null; _othersOpen = false; _othersArmed = false; _othersAsk = null; _othersSpaces = new Set(); }
    ["screen-login", "screen-encryption", "screen-rooms", "screen-accounts", "screen-main"].forEach(s => {
      const elx = document.getElementById(s);
      if (elx) elx.style.display = "none";
    });
    const target = document.getElementById(id);
    if (target) target.style.display = "flex";
    _currentScreen = id;
  }

  // --- Block-542  Keep the room list up to date
  // Only draws when the room list is on the screen. A job that runs draws only its own row again.
  let _roomsLiveWired = false;
  let _roomListBusy = false;   // a room is being made: that gives many changes, and they would cover its progress bar
  function setRoomListBusy(v) { _roomListBusy = !!v; }
  let _resumeHandler = null;
  function setResumeHandler(fn) { _resumeHandler = (typeof fn === "function") ? fn : null; }
  function _wireLiveRoomList() {
    if (_roomsLiveWired) return;
    if (!Room.onRoomsChanged) return;
    Room.onRoomsChanged((scanned) => {
      if (_roomListBusy) return;
      if (_currentScreen === "screen-rooms") renderRoomList(scanned);
    });
    if (Room.onLeft) Room.onLeft(_onRoomLeft);
    if (Room.onLeaveJob) Room.onLeaveJob(_onLeaveJob);
    if (Room.onDoorChange) Room.onDoorChange(() => _reflectDoor());
    if (Room.onJoinJob) Room.onJoinJob(_onJoinJob);
    if (Room.onRepairJob) Room.onRepairJob(_onRepairJob);
    try { if (typeof MatrixStatus !== "undefined" && MatrixStatus.onChange) MatrixStatus.onChange(_onStatus); } catch (e) {}
    _roomsLiveWired = true;
  }
  const _runningRows = new Set();
  let _waitSigSeen = "";
  function _onStatus() {
    if (_currentScreen !== "screen-rooms") return;
    const sig = H.slowWaitSig ? H.slowWaitSig() : "";
    // Matrix asks us to wait: draw again only when the seconds to show have changed.
    if (sig === _waitSigSeen) return;
    _waitSigSeen = sig;
    const joining = ((Room.joinJobs && Room.joinJobs()) || []).some((j) => j.state !== "failed");
    if (joining) { renderRoomList(Room.scanDDJPRooms()); return; }
    for (const k of Array.from(_runningRows)) { _runningRows.delete(k); _redrawRoomRow(k); }
  }
  const _repairSeen = Object.create(null);
  function _onRepairJob(spaceId) {
    if (_currentScreen !== "screen-rooms") return;
    const j = Room.repairJob ? Room.repairJob(spaceId) : null, st = j ? j.state : null;
    if (_repairSeen[spaceId] === st && st === "running" && _redrawRoomRow(spaceId)) return;
    _repairSeen[spaceId] = st;
    renderRoomList(Room.scanDDJPRooms());
  }
  function _onLeaveJob(spaceId) {
    if (_currentScreen !== "screen-rooms") return;
    const others = Room.OTHERS || "others";
    _redrawRoomRow(String(spaceId).indexOf(others + ":") === 0 ? others : spaceId);
  }
  function _onJoinJob() {
    if (_currentScreen !== "screen-rooms") return;
    renderRoomList(Room.scanDDJPRooms());
  }

  // --- Block-543  Join a room by its ID
  // This only joins, it does not open the room. The row under "Joining" says how it goes. The button is never grey: a
  // press waits for its turn. Failed? Then the ID stays in the box.
  let _joinNote = "";
  let _joinBoxWired = false;
  function _wireJoinBox() {
    if (_joinBoxWired) return;
    const b = (typeof document !== "undefined") ? document.getElementById("btn-join-room") : null;
    if (!b) return;
    b.onclick = () => { joinRoomById(); };
    _joinBoxWired = true;
  }
  function joinRoomById() {
    const box = (typeof document !== "undefined") ? document.getElementById("input-join-code") : null;
    const id = box ? String(box.value || "").trim() : "";
    if (!id) { _joinNote = "Paste a Space ID to join."; renderRoomList(Room.scanDDJPRooms()); return Promise.resolve({ ok: false, reason: "empty" }); }
    _joinNote = "";
    return Promise.resolve(Room.joinById(id)).then((r) => {
      if (r && r.ok && box && String(box.value || "").trim() === id) box.value = "";
      return r;
    }, (e) => ({ ok: false, why: (e && e.message) || String(e) }));
  }
  function _joiningRow(j) {
    const name = H.el("span", { class: "room-invite-name", title: j.spaceId, text: j.spaceId });
    if (j.state === "failed") {
      // Not a room of DDJP? Then the app has already left it again.
      const words = !j.rejected ? "Couldn't join (" + (j.why || "failed") + ")."
        : (j.leftAgain === false ? (j.unreadable ? "Couldn't check this room in time, and leaving it again failed: " : "That isn't a DDJP room, and leaving it again failed: ") + (j.name || j.spaceId) + " (" + (j.why || "failed") + ")."
          : (j.unreadable ? "Couldn't check this room in time, so the app left it. Try again." : "That isn't a DDJP room."));
      return H.el("div", { class: "room-invite-wrap" }, [H.el("div", { class: "room-item room-invite-row" }, [name]),
        H.el("p", { class: "room-invite-note", text: words })]);
    }
    const b = H.el("button", { class: "btn-primary room-accept-btn", text: (j.state === "waiting" && j.waitsFor) ? "Waits for: " + j.waitsFor : "Joining\u2026" });
    b.disabled = true;
    const row = H.el("div", { class: "room-item room-invite-row" }, [name, b]);
    const sw = (j.state === "running" && H.slowWait) ? H.slowWait("membership") : null;
    return sw ? H.el("div", { class: "room-invite-wrap" }, [row, sw]) : row;
  }

  // --- Block-544  Leave lock and one at a time
  // Joining and leaving go one at a time. While one runs, every such button is grey and says what it waits for. A new
  // button like that goes through _gate.
  const _roomRows = Object.create(null);   // room: { el, build }, to draw one row again
  function _redrawRoomRow(spaceId) {
    const r = _roomRows[spaceId];
    if (!r || !r.el || !r.el.parentNode) return false;
    const fresh = r.build();
    r.el.parentNode.replaceChild(fresh, r.el);
    r.el = fresh;
    _reflectDoor();
    return true;
  }
  function _failedWords(failed) {
    const groups = [];
    for (const f of failed || []) {
      const g = groups[groups.length - 1];
      if (g && g.why === f.why) g.labels.push(f.label); else groups.push({ why: f.why, labels: [f.label] });
    }
    return groups.map((g) => g.labels.join(", ") + " (" + g.why + ")").join("; ");
  }
  function _ownerWarning(n) {
    return "You're the owner. " + (n && n.visibility === "public"
      ? "Join Room with its Space ID brings you back (as owner)."
      : "Only Staff or above still here can invite you back (as owner).") + " If nobody is left, the room is lost.";
  }

  let _gated = [];
  let _doorNote = null;
  function _gate(btn) { btn._gateOwn = !!btn.disabled; btn._gateTitle = btn.title || ""; _gated.push(btn); return btn; }
  // A button can also be grey for its own reason. That one is kept apart.
  function _gateOwn(btn, v) { btn._gateOwn = !!v; _applyGate(btn, Room.doorState ? Room.doorState() : null); }
  function _applyGate(btn, d) {
    const busy = !!(d && d.busy);
    btn.disabled = !!btn._gateOwn || busy;
    btn.title = busy ? "Waits for: " + d.what : (btn._gateTitle || "");
  }
  function _reflectDoor() {
    const d = (Room.doorState ? Room.doorState() : null) || { busy: false };
    for (const b of _gated) _applyGate(b, d);
    const list = (typeof document !== "undefined") ? document.getElementById("room-list") : null;
    if (list && d.busy) {
      if (!_doorNote || _doorNote.parentNode !== list) { _doorNote = H.el("p", { class: "muted rooms-note" }); list.insertBefore(_doorNote, list.firstChild); }
      _doorNote.textContent = "One at a time: " + d.what + " — the others wait.";
    } else if (_doorNote) { if (_doorNote.parentNode) _doorNote.parentNode.removeChild(_doorNote); _doorNote = null; }
    try { if (ChatPanels.reflectDoor) ChatPanels.reflectDoor(d); } catch (e) {}
  }
  function _renderRoomsLock(any) {
    const slot = (typeof document !== "undefined") ? document.getElementById("rooms-lock") : null;
    if (!slot) return;
    H.clear(slot);
    if (!any) return;
    slot.appendChild(H._panelLockBtn(_roomsLocked,
      _roomsLocked ? "Locked — click to unlock Leave on each room" : "Unlocked — click to lock",
      () => { _roomsLocked = !_roomsLocked; _armedLeave = null; _othersAsk = null; renderRoomList(Room.scanDDJPRooms()); }));
  }
  // Removed from the room, or left in another app: go to the list and say so.
  function _onRoomLeft(info) {
    if (!info || !info.removed) return;
    _pendingJoinId = null;
    try { H._bgLeaveRoom(); } catch (e) {}
    setLobbyNote("You are no longer in " + (info.name || info.left) + " \u2014 it was closed on this tab.");
    showScreen("screen-rooms");
    renderRoomList(Room.scanDDJPRooms());
  }

  let _lobbyNote = "";   // why you are here: removed, or your room did not open again
  function setLobbyNote(text) { _lobbyNote = text || ""; }

  let _lobbyDMOpen = false;
  function _wireLobbyDM() {
    const b = (typeof document !== "undefined") ? document.getElementById("btn-lobby-dm") : null;
    if (b && !b._ddjpWired) { b._ddjpWired = true; b.onclick = () => toggleLobbyDM(); }
    try { ChatPanels._wireDMPanel(); ChatPanels._renderDMBadge(); } catch (e) {}
  }
  // The same message panel as in a room. Opening a room takes it over.
  function toggleLobbyDM(open) {
    const host = (typeof document !== "undefined") ? document.getElementById("lobby-dm") : null;
    if (!host) return;
    _lobbyDMOpen = (typeof open === "boolean") ? open : !_lobbyDMOpen;
    host.style.display = _lobbyDMOpen ? "flex" : "none";
    if (_lobbyDMOpen) ChatPanels.openLobbyDM(host); else ChatPanels.closeLobbyDM();
  }

  function renderRoomsIdentity() {
    const slot = document.getElementById("rooms-identity");
    if (!slot) return;
    H.clear(slot);
    const myId = MiddleLayer.me() || "";
    if (!myId) return;
    const pic = H.el("span", { class: "rooms-my-pic" }, [H.avatarEl(myId, 28)]);
    slot.appendChild(pic);
    Roster.ownPicture(pic, { rank: false });
    slot.appendChild(H.el("span", { id: "rooms-avatar-note", class: "rooms-avatar-note" }));
    slot.appendChild(H.el("span", { class: "my-id", title: myId, text: myId }));
  }

  // --- Block-545  The room list: top part
  // Nothing is decided here. Room says which rooms need attention, what is left over and what runs, every time again.
  function renderRoomList(scanned) {
    _wireLiveRoomList();
    _wireLobbyDM();
    _wireJoinBox();
    renderRoomsIdentity();
    const list = document.getElementById("room-list");
    if (!list) return;
    H.clear(list);
    _gated = []; _doorNote = null;
    for (const k of Object.keys(_roomRows)) delete _roomRows[k];
    _runningRows.clear();
    if (_lobbyNote) list.appendChild(H.el("p", { class: "muted rooms-note", text: _lobbyNote }));
    if (_joinNote) list.appendChild(H.el("p", { class: "muted rooms-note", text: _joinNote }));
    const joining = (Room.joinJobs && Room.joinJobs()) || [];
    if (joining.length) {
      list.appendChild(H.el("h3", { class: "room-section-title", text: "Joining" }));
      for (const j of joining) list.appendChild(_joiningRow(j));
    }

    const ownedRaw = (scanned && scanned.owned) || [];
    const joined = (scanned && scanned.joined) || [];
    const invited = (scanned && scanned.invited) || [];
    const unconfirmed = (scanned && scanned.unconfirmed) || [];

    const pending = (Room.pendingCreate && Room.pendingCreate()) || null;
    // A room that is made halfway gets its own line, so not here too.
    const owned = pending ? ownedRaw.filter(r => r.spaceId !== pending.spaceId) : ownedRaw;

    const lo = (Room.leftovers && Room.leftovers()) || null;
    const loCount = lo ? lo.count : 0;
    const others = (Room.otherRooms && Room.otherRooms()) || null;
    const othersCount = others ? others.count : 0;
    _renderRoomsLock(owned.length + joined.length + loCount + othersCount > 0);
    if (!pending && owned.length === 0 && joined.length === 0 && invited.length === 0 && unconfirmed.length === 0) {
      if (!joining.length && !loCount && !othersCount) list.appendChild(H.el("p", { class: "muted", text: "No rooms yet — create one or join with a Space ID" }));
      setCreateRoomVisible(true);
      leftoverLine();
      otherLine();
      _reflectDoor();
      return;
    }
    setCreateRoomVisible(owned.length === 0);

    function section(title, rooms, builder) {
      if (rooms.length === 0) return;
      list.appendChild(H.el("h3", { class: "room-section-title", text: title }));
      rooms.forEach(room => list.appendChild(builder(room)));
    }

    // A room that stands here is not in the lists below.
    const attn = (Room.needsAttention && Room.needsAttention({ owned: owned, joined: joined })) || [];
    const inAttn = Object.create(null);
    for (const a of attn) inAttn[a.spaceId] = true;
    if (attn.length) {
      list.appendChild(H.el("h3", { class: "room-section-title", text: "Needs attention" }));
      for (const a of attn) {
        const entry = { el: null, build: () => attentionRow(a) };
        entry.el = entry.build();
        _roomRows[a.spaceId] = entry;
        list.appendChild(entry.el);
      }
    }

    if (pending) {
      list.appendChild(H.el("h3", { class: "room-section-title", text: "Finish creating" }));
      const row = H.el("div", { class: "room-item room-invite-row" });
      row.appendChild(H.el("span", { class: "room-invite-name",
        text: (pending.name || pending.spaceId) + " — interrupted (" + pending.built + "/" + pending.total + " channels)" }));
      const resumeBtn = H.el("button", { class: "btn-primary room-accept-btn", text: "Resume" });
      resumeBtn.onclick = () => {
        resumeBtn.disabled = true; resumeBtn.textContent = "Resuming…";
        if (_resumeHandler) _resumeHandler(pending);
        else Logger.warn("Interface: no resume handler registered");
      };
      const discardBtn = H.el("button", { class: "btn-secondary room-accept-btn", text: "Discard" });
      discardBtn.onclick = async () => {
        if (!window.confirm("Discard the half-built room \"" + (pending.name || pending.spaceId) + "\"? "
          + "This leaves its channels behind and can't be resumed afterward.")) return;
        resumeBtn.disabled = true; _gateOwn(discardBtn, true); discardBtn.textContent = "Discarding…";
        try { await Room.discardPendingCreate(); }
        catch (e) { Logger.warn("Discard failed: " + e.message); }
        renderRoomList(Room.scanDDJPRooms());
      };
      row.appendChild(resumeBtn);
      row.appendChild(_gate(discardBtn));
      list.appendChild(row);
    }

    // --- Block-546  The room list: rooms and invitations
    function openButton(room) {
      const b = H.el("button", { class: "btn-secondary room-open-btn", text: "Open",
        title: "Open this room" });
      b.onclick = (ev) => {
        if (ev && ev.stopPropagation) ev.stopPropagation();
        openRoom(room);
      };
      return _gate(b);
    }

    function roomRow(room, owned) {
      const job = Room.leaveJob ? Room.leaveJob(room.spaceId) : null;
      const showLeave = !_roomsLocked && !job && _armedLeave !== room.spaceId;
      const lines = leaveLines(room, job);
      if (!owned && !showLeave && !lines.length) {
        const btn = H.el("button", { class: "room-item" }, [room.name || room.spaceId]);
        btn.onclick = () => openRoom(room);
        return withWaiting(_gate(btn), room);
      }
      const row = H.el("div", { class: lines.length ? "room-with-open" : "room-item room-with-open" });
      // The row around it has the look. This class takes it over, or the browser draws a white button.
      const btn = H.el("button", { class: "room-item-main" }, [room.name || room.spaceId]);
      if (owned) btn.appendChild(H.el("span", { class: "room-badge-owner", text: "owner" }));
      btn.onclick = () => openRoom(room);
      row.appendChild(_gate(btn));
      if (owned) row.appendChild(openButton(room));
      if (showLeave) row.appendChild(leaveButton(room));
      if (!lines.length) return withWaiting(row, room);
      return withWaiting(H.el("div", { class: "room-item room-invite-wrap" }, [row].concat(lines)), room);
    }
    function leaveButton(room) {
      const b = H.el("button", { class: "btn-secondary room-open-btn room-leave-btn", text: "Leave", title: "Leave this room for good" });
      b.onclick = (ev) => {
        if (ev && ev.stopPropagation) ev.stopPropagation();
        if (_roomsLocked) return;
        const n = Room.leaveNotice ? Room.leaveNotice(room.spaceId) : null;
        // An owner first reads in the row how to come back.
        if (n && n.owner) { _armedLeave = room.spaceId; _redrawRoomRow(room.spaceId); return; }
        Room.leaveForGood(room.spaceId);
      };
      return _gate(b);
    }
    function leaveLines(room, job, again0, words) {
      const againAct = again0 || (() => Room.leaveForGood(room.spaceId));
      const runningWords = (words && words.running) || ((j) => (j.resumed ? "Finishing the leave from last time… " : "Leaving… ") + j.done + " of " + j.total + " channels");
      const line = (text, cls, buttons) => H.el("div", { class: "room-invite-row room-leave-line" },
        [H.el("span", { class: cls || "enc-sub", text: text })].concat(buttons && buttons.length ? [H.el("span", { class: "dm-head-actions" }, buttons)] : []));
      const stop = (ev) => { if (ev && ev.stopPropagation) ev.stopPropagation(); };
      if (job && job.state === "waiting") return [line(job.waitsFor ? "Waits for: " + job.waitsFor + "…" : (job.resumed ? "Finishing the leave from last time…" : "Leaving…"))];
      if (job && job.state === "running") {
        const fill = H.el("div", { class: "room-leave-fill" });
        fill.style.width = (job.total ? Math.round((job.done / job.total) * 100) : 0) + "%";
        const others = Room.OTHERS || "others";
        _runningRows.add(String(room.spaceId).indexOf(others + ":") === 0 ? others : room.spaceId);
        const sw = H.slowWait ? H.slowWait("membership") : null;
        return [line(runningWords(job)), H.el("div", { class: "room-leave-track" }, [fill])].concat(sw ? [sw] : []);
      }
      if (job && job.state === "failed") {
        const again = H.el("button", { class: "btn-secondary room-open-btn room-leave-btn", text: "Leave again", title: "Finish leaving: only what is left is sent" });
        again.onclick = (ev) => { stop(ev); if (_roomsLocked) return; againAct(); };
        if (_roomsLocked) { again.disabled = true; again.title = "Locked — unlock (right of Recent Rooms) to leave"; }
        return [line("Left " + job.left + " of " + job.total + ". Couldn't leave: " + _failedWords(job.failed) + ".", "room-invite-note", [_gate(again)])];
      }
      if (_armedLeave === room.spaceId && !_roomsLocked) {
        const n = Room.leaveNotice ? Room.leaveNotice(room.spaceId) : null;
        const go = H.el("button", { class: "btn-secondary room-open-btn room-leave-btn", text: "Leave anyway" });
        go.onclick = (ev) => { stop(ev); if (_roomsLocked) return; _armedLeave = null; Room.leaveForGood(room.spaceId); };
        const no = H.el("button", { class: "btn-secondary room-open-btn", text: "Cancel" });
        no.onclick = (ev) => { stop(ev); _armedLeave = null; _redrawRoomRow(room.spaceId); };
        return [line(_ownerWarning(n), "enc-sub", [_gate(go), no])];
      }
      return [];
    }
    const listed = (owned) => (room) => {
      const entry = { el: null, build: () => roomRow(room, owned) };
      entry.el = entry.build();
      _roomRows[room.spaceId] = entry;
      return entry.el;
    };

    section("Your rooms", owned.filter((r) => !inAttn[r.spaceId]), listed(true));

    section("Joined rooms", joined.filter((r) => !inAttn[r.spaceId]), listed(false));

    function inviteButtons(row, acts) {
      const note = H.el("span", { class: "room-invite-note muted", text: "" });
      // Failed? Then the row says why, and the buttons work again. Never leave one stuck.
      const btns = acts.map((a) => _gate(H.el("button", { class: a.cls, text: a.label })));
      const lock = (v) => { for (const b of btns) _gateOwn(b, v); };
      acts.forEach((a, i) => {
        btns[i].onclick = async () => {
          lock(true); note.textContent = ""; btns[i].textContent = a.busy;
          let r = null, err = null;
          try { r = await a.run(); } catch (e) { err = e; }
          if (!err && !(r && r.ok === false)) { renderRoomList(Room.scanDDJPRooms()); return; }
          const why = err ? ((err && err.message) || String(err)) : ((r.failed && r.failed.join(", ")) || r.reason || "failed");
          Logger.warn("Interface: " + a.label.toLowerCase() + " failed — " + why);
          lock(false); btns[i].textContent = a.label;
          note.textContent = "could not " + a.label.toLowerCase() + ": " + why + " \u2014 it stays";
        };
        row.appendChild(btns[i]);
      });
      row.appendChild(note);
      return row;
    }

    section("Room invitations", invited, (room) => {
      const row = H.el("div", { class: "room-item room-invite-row" });
      row.appendChild(H.el("span", { class: "room-invite-name", text: room.name || room.spaceId }));
      inviteButtons(row, [
        { label: "Accept", busy: "Joining…", cls: "btn-primary room-accept-btn", run: () => Room.acceptInvite(room.spaceId) },
        { label: "Decline", busy: "Declining…", cls: "btn-secondary room-decline-btn", run: () => Room.declineInvite(room.spaceId) },
      ]);
      if (room.waiting && room.waiting.length) {
        const wrap = H.el("div", { class: "room-invite-wrap" }, [row]);
        wrap.appendChild(H.el("p", { class: "muted room-invite-waiting",
          text: "also waiting: " + room.waiting.join(", ") + " \u2014 joined when you open the room" }));
        return wrap;
      }
      return row;
    });

    // --- Block-547  The room list: repair, leftovers, other rooms
    // The owner wants people to find and leave their old rooms here, without another Matrix app.

    // These are left by themselves. The button is only for what failed.
    function leftoverLine() {
      const key = Room.LEFTOVERS || "leftovers";
      const build = () => {
        const job = Room.leaveJob ? Room.leaveJob(key) : null;
        const now = (Room.leftovers && Room.leftovers()) || null;
        const n = now ? now.count : 0;
        if (!n && !job) return H.el("span", { class: "room-leftover-none" });
        const lines = leaveLines({ spaceId: key }, job, () => Room.leaveLeftovers());
        const row = H.el("div", { class: lines.length ? "room-invite-row" : "room-item room-invite-row" },
          [H.el("span", { class: "room-invite-name", text: "Leftover channels from rooms you left: " + n })]);
        return lines.length ? H.el("div", { class: "room-item room-invite-wrap" }, [row].concat(lines)) : row;
      };
      if (!loCount && !(Room.leaveJob && Room.leaveJob(key))) return;
      const entry = { el: null, build: build };
      entry.el = build();
      _roomRows[key] = entry;
      list.appendChild(entry.el);
    }

    // Repair only adds channels, so it is not behind the lock. One at a time.
    function attentionRow(a) {
      const room = { spaceId: a.spaceId, name: a.name };
      const job = Room.repairJob ? Room.repairJob(a.spaceId) : null;
      const leave = Room.leaveJob ? Room.leaveJob(a.spaceId) : null;
      const busy = Room.repairRunning ? Room.repairRunning() : null;
      const top = H.el("div", { class: "room-invite-row room-attn-top" });
      const nameBtn = H.el("button", { class: "room-item-main" }, [a.name]);
      if (a.owned) nameBtn.appendChild(H.el("span", { class: "room-badge-owner", text: "owner" }));
      nameBtn.onclick = () => openRoom(room);
      top.appendChild(_gate(nameBtn));
      const acts = [];
      const running = !!(job && (job.state === "running" || job.state === "waiting"));
      if (a.kind === "missing" && a.repair === "yes" && !running && !(job && job.state === "failed")) {
        const b = H.el("button", { class: "btn-secondary room-open-btn room-repair-btn", text: "Repair", title: "Make the channels this room should already have" });
        if (busy && busy.spaceId !== a.spaceId) { b.disabled = true; b.title = "Waits for: repairing " + busy.name; }
        b.onclick = (ev) => { if (ev && ev.stopPropagation) ev.stopPropagation(); Room.repairRoom(a.spaceId); };
        acts.push(b);
      }
      if (!_roomsLocked && !leave && _armedLeave !== a.spaceId && !running) acts.push(leaveButton(room));
      if (acts.length) top.appendChild(H.el("span", { class: "dm-head-actions room-attn-acts" }, acts));
      const lines = [H.el("p", { class: "room-invite-note room-attn-why", text: a.words })];
      if (a.kind === "missing" && a.repair === "owner") lines.push(H.el("p", { class: "muted room-invite-why room-attn-who", text: "Only its owner can repair it." }));
      if (job && job.state === "waiting") lines.push(H.el("p", { class: "enc-sub room-attn-line", text: job.waitsFor ? job.waitsFor + "…" : "Repairing…" }));
      if (job && job.state === "running") {
        const fill = H.el("div", { class: "room-leave-fill" });
        fill.style.width = (job.total ? Math.round((job.done / job.total) * 100) : 0) + "%";
        lines.push(H.el("p", { class: "enc-sub room-attn-line", text: "Repairing… " + job.done + " of " + job.total + " channel" + (job.total === 1 ? "" : "s") }));
        lines.push(H.el("div", { class: "room-leave-track" }, [fill]));
        _runningRows.add(a.spaceId);
        const sw = H.slowWait ? H.slowWait("build") : null;
        if (sw) lines.push(sw);
      }
      if (job && job.state === "failed") {
        const again = H.el("button", { class: "btn-secondary room-open-btn room-repair-btn", text: "Repair again", title: "Make what is still missing" });
        if (busy && busy.spaceId !== a.spaceId) { again.disabled = true; again.title = "Waits for: repairing " + busy.name; }
        again.onclick = (ev) => { if (ev && ev.stopPropagation) ev.stopPropagation(); Room.repairRoom(a.spaceId); };
        lines.push(H.el("div", { class: "room-invite-row room-leave-line" }, [
          H.el("span", { class: "room-invite-note", text: "Repair stopped at " + job.done + " of " + job.total + " — couldn't make: " + _failedWords(job.failed) + "." }),
          H.el("span", { class: "dm-head-actions" }, [again])]));
      }
      for (const l of leaveLines(room, leave)) lines.push(l);
      return withWaiting(H.el("div", { class: "room-item room-invite-wrap room-attn-row" }, [top].concat(lines)), a);
    }

    function otherLine() {
      const key = Room.OTHERS || "others";
      const otherWords = { running: (j) => "Leaving " + j.done + " of " + j.total + "…" };
      const build = () => {
        const now = (Room.otherRooms && Room.otherRooms()) || null;
        const n = now ? now.count : 0;
        const job = Room.leaveJob ? Room.leaveJob(key) : null;
        if (!n && !job) return H.el("span", { class: "room-leftover-none" });
        const ids = now ? now.rooms.map((r) => r.roomId) : [];
        const stop = (ev) => { if (ev && ev.stopPropagation) ev.stopPropagation(); };
        const redraw = () => { renderRoomList(Room.scanDDJPRooms()); };
        const acts = [];
        if (!_othersOpen) {
          const show = H.el("button", { class: "btn-secondary room-open-btn room-other-show", text: "Show", title: "List them" });
          show.onclick = (ev) => { stop(ev); _othersOpen = true; redraw(); };
          acts.push(show);
        } else {
          const hide = H.el("button", { class: "btn-secondary room-open-btn room-other-hide", text: "Hide" });
          hide.onclick = (ev) => { stop(ev); _othersOpen = false; _othersArmed = false; _othersSpaces = new Set(); redraw(); };
          acts.push(hide);
          if (!_roomsLocked && !job && !_othersArmed && n) {
            const all = H.el("button", { class: "btn-secondary room-open-btn room-leave-btn", text: "Leave all", title: "Leave every room listed here" });
            all.onclick = (ev) => { stop(ev); if (_roomsLocked) return; _othersArmed = true; redraw(); };
            acts.push(_gate(all));
          }
        }
        const head = H.el("div", { class: "room-invite-row room-other-head" },
          [H.el("span", { class: "room-invite-name", text: "Other Matrix rooms on this account (not DDJP): " + n }), H.el("span", { class: "dm-head-actions" }, acts)]);
        const parts = [head];
        if (_othersOpen && _othersArmed && !_roomsLocked && !job) {
          const go = H.el("button", { class: "btn-secondary room-open-btn room-leave-btn", text: "Leave all anyway" });
          go.onclick = (ev) => { stop(ev); if (_roomsLocked) return; _othersArmed = false; Room.leaveOtherRooms(ids, { all: true }); };
          const no = H.el("button", { class: "btn-secondary room-open-btn", text: "Cancel" });
          no.onclick = (ev) => { stop(ev); _othersArmed = false; redraw(); };
          parts.push(H.el("div", { class: "room-invite-row room-leave-line" },
            [H.el("span", { class: "enc-sub", text: "Leave all " + n + "? Some can't be rejoined without a new invite." }), H.el("span", { class: "dm-head-actions" }, [_gate(go), no])]));
        }
        for (const l of leaveLines({ spaceId: key }, job, () => Room.leaveOtherRooms(ids, { all: true }), otherWords)) parts.push(l);
        if (_othersOpen && n) {
          parts.push(H.el("p", { class: "muted room-invite-why room-other-intro", text: "Spaces first, then rooms in no space; quietest first. Not listed: DDJP rooms, and your chats and invites (those are in Messages)." }));
          const byId = {};
          for (const r of now.rooms) byId[r.roomId] = r;
          const spacesFirst = (rs) => rs.filter((r) => r.space).concat(rs.filter((r) => !r.space));
          // above holds the spaces around this one: a space can stand inside itself, and then this would never stop.
          const rowOf = (r, above) => {
            const rk = key + ":" + r.roomId;
            const rj = Room.leaveJob ? Room.leaveJob(rk) : null;
            const sub = (Room.otherRoomWords ? Room.otherRoomWords(r, now.now) : []).join(" · ");
            const words = H.el("div", { class: "room-other-words" }, [H.el("span", { class: "room-invite-name room-other-name", title: r.roomId, text: r.name })]
              .concat(sub ? [H.el("span", { class: "muted room-other-sub", text: sub })] : []));
            const line = H.el("div", { class: "room-invite-row room-other-row" }, [words]);
            const inside = (r.space && typeof r.inside === "number") ? r.inside : 0;
            const asking = inside > 0 && _othersAsk === r.roomId && !_roomsLocked && !rj && !job;
            if (!_roomsLocked && !rj && !job && !asking) {
              const b = H.el("button", { class: "btn-secondary room-open-btn room-leave-btn", text: "Leave", title: inside ? "Leave this space and the rooms inside it" : "Leave this room" });
              b.onclick = (ev) => { stop(ev); if (_roomsLocked) return; if (inside > 0) { _othersAsk = r.roomId; redraw(); return; } Room.leaveOtherRooms([r.roomId]); };
              line.appendChild(_gate(b));
            }
            const rl = leaveLines({ spaceId: rk }, rj, () => Room.leaveOtherRooms([r.roomId]), otherWords);
            if (asking) {
              const go = H.el("button", { class: "btn-secondary room-open-btn room-leave-btn", text: "Leave anyway" });
              go.onclick = (ev) => { stop(ev); if (_roomsLocked) return; _othersAsk = null; Room.leaveOtherRooms([r.roomId]); };
              const no = H.el("button", { class: "btn-secondary room-open-btn", text: "Cancel" });
              no.onclick = (ev) => { stop(ev); _othersAsk = null; redraw(); };
              rl.push(H.el("div", { class: "room-invite-row room-leave-line room-other-ask" },
                [H.el("span", { class: "enc-sub", text: "Leave " + r.name + " and the " + inside + " room" + (inside === 1 ? "" : "s") + " inside it you're in?" }),
                 H.el("span", { class: "dm-head-actions" }, [_gate(go), no])]));
            }
            const kids = (r.space && Array.isArray(r.kids)) ? spacesFirst(r.kids.map((id) => byId[id]).filter((k) => k && !above.has(k.roomId))) : [];
            const open = kids.length > 0 && _othersSpaces.has(r.roomId);
            if (kids.length) {
              const t = H.el("button", { class: "room-other-toggle", text: open ? "▾" : "▸", title: open ? "Hide the rooms inside" : "Show the rooms inside", "aria-expanded": open ? "true" : "false" });
              t.onclick = (ev) => { stop(ev); if (_othersSpaces.has(r.roomId)) _othersSpaces.delete(r.roomId); else _othersSpaces.add(r.roomId); redraw(); };
              line.insertBefore(t, line.firstChild);
            }
            const item = rl.length ? H.el("div", { class: "room-invite-wrap room-other-item" }, [line].concat(rl)) : line;
            if (!open) return item;
            const deeper = new Set(above); deeper.add(r.roomId);
            return H.el("div", { class: "room-other-branch" }, [item, H.el("div", { class: "room-other-kids" }, kids.map((k) => rowOf(k, deeper)))]);
          };
          const tops = spacesFirst(now.rooms.filter((r) => r.top !== false));
          parts.push(H.el("div", { class: "room-other-list" }, tops.map((r) => rowOf(r, new Set()))));
        }
        return H.el("div", { class: "room-item room-invite-wrap room-other" }, parts);
      };
      if (!othersCount && !(Room.leaveJob && Room.leaveJob(key))) return;
      const entry = { el: null, build: build };
      entry.el = build();
      _roomRows[key] = entry;
      list.appendChild(entry.el);
    }

    section("Invitations not confirmed", unconfirmed, (inv) => {
      const row = H.el("div", { class: "room-item room-invite-row room-unconfirmed-row" });
      row.appendChild(H.el("span", { class: "room-invite-name", text: "\u201c" + (inv.name || inv.roomId) + "\u201d" + (inv.from ? " from " + inv.from : "") }));
      inviteButtons(row, [
        { label: "Decline", busy: "Declining…", cls: "btn-secondary room-decline-btn", run: () => Room.declineInvite(inv.roomId) },
      ]);
      return H.el("div", { class: "room-invite-wrap" }, [row, H.el("p", { class: "muted room-invite-why", text: inv.why || "not confirmed" })]);
    });
    leftoverLine();
    otherLine();
    _reflectDoor();
  }
  function withWaiting(rowEl, room) {
    if (!room || !room.waiting) return rowEl;
    const wrap = H.el("div", { class: "room-invite-wrap" }, [rowEl]);
    wrap.appendChild(H.el("p", { class: "muted room-invite-waiting",
      text: room.waiting + " channel invitation" + (room.waiting === 1 ? "" : "s") + " waiting \u2014 accepted when you open it" }));
    return wrap;
  }
  function setCreateRoomVisible(visible) {
    const section = document.getElementById("create-room-section");
    if (section) section.style.display = visible ? "flex" : "none";
  }

  // --- Block-548  Open a room
  // The card shows at once, the joining goes on behind it. After every wait, look if this is still the room that the
  // person wants.
  let _pendingJoinId = null;

  function showRoomLoading(room) {
    showScreen("screen-main");
    const main = document.getElementById("screen-main");
    if (!main) return;
    H.clear(main);

    const back = H.el("button", { class: "back-btn", text: "← Rooms" });
    back.onclick = () => {
      _pendingJoinId = null;
      // Really stop it. Else the room goes on opening, and runs unseen with its bot.
      Room.cancelOpening("back on the loading card");
      H._bgLeaveRoom();
      showScreen("screen-rooms");
      renderRoomList(Room.scanDDJPRooms());
    };

    const fill = H.el("div", { class: "room-loading-bar-fill" });
    const word = H.el("p", { class: "muted", text: "Loading room…" });
    const card = H.el("div", { class: "room-loading" }, [
      H.el("h2", { class: "room-loading-title", title: room.spaceId || "", text: room.name || room.spaceId }),
      H.el("div", { class: "room-loading-bar-track" }, [fill]),
      word
    ]);

    main.appendChild(H.el("div", { class: "room-loading-screen" }, [back, card]));
    return { progress(p) {
      if (!p) return;
      if (p.step === "joining") {
        fill.className = "room-loading-bar-fill steps";
        fill.style.width = (p.total ? Math.round((p.done / p.total) * 100) : 100) + "%";
        word.textContent = "Joining channels: " + p.done + " of " + p.total;
        return;
      }
      fill.className = "room-loading-bar-fill"; fill.style.width = "";
      word.textContent = p.step === "waiting" ? "Waiting: " + (p.what || "its turn") + "…" : (p.step === "loading" ? "Loading songs and chat…" : word.textContent);
    } };
  }

  async function openRoom(room, opts) {
    const o = opts || {};
    _pendingJoinId = room.spaceId;
    if (!o.reopen) _lobbyNote = "";
    if (ChatPanels.lobbyDMOpen && ChatPanels.lobbyDMOpen()) toggleLobbyDM(false);
    const card = showRoomLoading(room);
    const t0 = Date.now();
    let joinedAt = null;
    const shows = { onProgress: (p) => {
      if (p && p.step === "loading" && joinedAt === null) joinedAt = Date.now() - t0;
      if (card && card.progress && _pendingJoinId === room.spaceId) card.progress(p);
    } };
    try {
      await (o.reopen ? Room.reopen(room.spaceId, shows) : Room.join(room.spaceId, shows));
    } catch (e) {
      const msg = (e && e.message) ? e.message : String(e);
      if (!(e && e.cancelled)) Logger.warn("Join failed: " + msg);
      if (_pendingJoinId !== room.spaceId) return;
      _pendingJoinId = null;
      if (o.reopen && !(e && e.cancelled)) _lobbyNote = "Could not reopen " + (room.name || room.spaceId) + " \u2014 " + msg;
      showScreen("screen-rooms");
      renderRoomList(Room.scanDDJPRooms());
      return;
    }
    // They went back, or chose another room: do not pull them in.
    if (_pendingJoinId !== room.spaceId) return;
    _pendingJoinId = null;
    Logger.info("Speed: " + (o.reopen ? "reopening a room after a reload" : "opening a room") + " to the room loaded " + (Date.now() - t0) +
      " ms" + (joinedAt !== null ? " (channels joined at " + joinedAt + " ms)" : ""));
    enterMainScreen(Room.getCurrent());
  }

  function reopenAfterReload() {
    const sid = (Room.rememberedRoom && Room.rememberedRoom()) || null;
    if (!sid) return false;
    let name = sid;
    try {
      const sc = Room.scanDDJPRooms() || {};
      const hit = [].concat(sc.owned || [], sc.joined || []).find((r) => r && r.spaceId === sid);
      if (hit && hit.name) name = hit.name;
    } catch (e) {}
    openRoom({ spaceId: sid, name: name }, { reopen: true });
    return true;
  }

  // --- Block-549  Link changes to the screen
  // The one list of what is drawn again after which change.
  // Rules:    Rule-132  Listen once per page, start timers per room
  //           Rule-097  A room event redraws only what it changed
  // Lessons:  Lesson-026  A new rank does not redraw by itself
  function _wireMainOnce() {
    if (_mainWired) return;
    _mainWired = true;
    // Also the chat and the feed: a late event can take back something that they showed.
    Queue.onStateChange(() => { Player.renderNowPlaying(); ChatPanels._syncNpButtons(); QueuePanels.roomEvent("queue"); _peopleRedraw(); ChatPanels.renderChat(); Panels.renderFeedPanel(); Roster.renderJoinBtn(); });
    Playback.onStateChange(Player.onPlaybackStateChange);
    Playback.onHoldChange((reason) => { H.reflectPlaybackHold(reason); });
    Chat.onMessage(ChatPanels.addChatMessage);
    Chat.onRedaction(ChatPanels.removeChatMessage);
    UserQueue.onChange(() => { QueuePanels.roomEvent("mine"); Roster.renderJoinBtn(); });
    Queue.onHistoryChange(() => { QueuePanels.roomEvent("history"); });
    if (typeof Reactions !== "undefined" && Reactions.onChange) {
      // Your own vote does not change the room, so the line above does not tell it.
      Reactions.onChange(() => { ChatPanels._syncNpButtons(); QueuePanels.roomEvent("reactions"); });
    }
    MiddleLayer.on("members", _peopleChanged);
    if (Room.onPeopleViewChange) Room.onPeopleViewChange(Panels.peopleViewChanged);
    if (Room.onPeopleViewChange) Room.onPeopleViewChange(PlaylistPanels.geoChanged);
    if (Room.onBotCardChange) Room.onBotCardChange(Settings.refreshRepCard);
    if (Room.onChatTiersChanged) Room.onChatTiersChanged(() => ChatPanels.syncChatTier());
    Room.onRankChange(() => { Roster.renderMyRank(); Roster.renderJoinBtn(); Player.renderNowPlaying(); _peopleChanged(); ChatPanels.syncChatTier(); ChatPanels._repaintChat(refs.chatBox); QueuePanels.roomEvent("rank"); Roster.renderUpgradePanel(); Settings.renderSettings(); });
    // Every picture made by H.avatarEl carries the name of its person, so this finds them all. No link any more
    // means: back to the letters.
    if (Media.onAvatarChange) Media.onAvatarChange((userId) => {
      const url = Media.getAvatarUrl ? Media.getAvatarUrl(userId) : null;
      function _applyUrl(node) {
        if (!node) return;
        const sz = parseInt(node.style.width) || H.AVATAR_CSS_SIZE();
        if (!url) {
          if (node.tagName === "IMG") {
            const fresh = H._initialsEl(userId, sz);
            fresh.style.cssText = node.style.cssText.replace(/object-fit:cover;?/, "");
            fresh.dataset.avatarFor = userId;
            node.replaceWith(fresh);
            return fresh;
          }
          return node;
        }
        if (node.tagName === "IMG") {
          if (node.src !== url) node.src = url;
          return node;
        } else {
          const img = document.createElement("img");
          img.src = url;
          img.alt = H.shortName(userId);
          img.style.cssText = node.style.cssText;
          img.dataset.avatarFor = userId;
          img.onerror = () => { img.replaceWith(H._initialsEl(userId, parseInt(img.style.width) || H.AVATAR_CSS_SIZE())); };
          node.replaceWith(img);
          return img;
        }
      }
      const nodes = (document && document.querySelectorAll) ? Array.from(document.querySelectorAll('[data-avatar-for="' + userId + '"]')) : [];
      for (const node of nodes) {
        const was = node;
        const now = _applyUrl(node) || node;
        if (refs.npAvatar === was && now !== was) refs.npAvatar = now;
      }
    });
    if (RoomUpgrade.onStatusChange) RoomUpgrade.onStatusChange(() => Roster.renderUpgradePanel());
    // The main chat can be another one now.
    if (Room.onSettingsChange) Room.onSettingsChange((s) => {
      ChatPanels.syncChatTier();
      Player._bgOnSetting(_bg.roomId, (s && s.bg) || null);
      Settings.renderSettings();
    });

  }

  function _peopleRedraw() {
    if (H.rightTab() === "people") { Roster.renderRoster(); Panels.renderActivePanel(); }
    else Panels.labelPeopleTab();
  }
  function _peopleChanged() { _peopleRedraw(); Roster.refreshUserCard(); }

  // --- Block-550  Enter the room screen
  // Lessons:  Lesson-018  One error leaves half the screen empty
  function enterMainScreen(room) {
    if (ChatPanels.lobbyDMOpen && ChatPanels.lobbyDMOpen()) toggleLobbyDM(false);
    showScreen("screen-main");
    const main = document.getElementById("screen-main");
    if (!main) return;
    H.clear(main);
    QueuePanels._resetStackScroll();
    H.buildMainDom(main, room);

    _wireMainOnce();
    ChatPanels._wireDMPanel();
    ChatPanels.renderDMPanel();
    H.reflectCryptoBanner();
    if (refs.chatBox) ChatPanels.startChat(refs.chatBox);
    Roster.renderMyRank();
    Player.renderNowPlaying();
    QueuePanels.renderQueuePanel();
    Roster.renderRoster();
    Panels.renderActivePanel();
    ChatPanels._renderChatPicker();
    Roster.renderUpgradePanel();
    Settings.renderSettings();
    Panels.renderLogs();
    if (!_chatPrefsWired) {
      ChatPrefs.load();
      try { H._setLayout(ChatPrefs.layout()); } catch (e) {}
      // Backgrounds and darkness are also choices of this person, so they are done again here.
      ChatPrefs.onChange(() => { ChatPanels._repaintChat(refs.chatBox); ChatPanels._renderChatPicker(); Settings.renderChatSettings(); Settings.renderSettings(); Player._bgApplyToggle(); Player._applyDisplayDims(); });
      _chatPrefsWired = true;
    }
    Player._applyDisplayDims();
    Settings.renderChatSettings();
    QueuePanels._renderGear();
    QueuePanels.renderRightPanel();
    Roster.renderJoinBtn();
    Player._bgEnterRoom(room && room.spaceId ? room.spaceId : (Room.getCurrent() || {}).spaceId || null);
    Player.initSongPlayer();
  }

  // --- Block-551  Recovery key pages
  // These pages only draw and check. app.js hands in what each button does.
  function _encMount(node) {
    const host = document.getElementById("screen-encryption");
    if (!host) return;
    H.clear(host);
    host.appendChild(node);
    showScreen("screen-encryption");
  }

  function showEnterRecoveryKey({ onUnlock, onForgot, onLogout }) {
    const input = H.el("input", { type: "password", class: "enc-input", placeholder: "Recovery key (e.g. EsTc ABCD …)" });
    const err = H.el("p", { class: "enc-error" });
    const btn = H.el("button", { class: "btn-primary", text: "Unlock" });
    btn.onclick = async () => {
      err.textContent = "";
      // An Enter from the login page can still arrive here, and would skip this step.
      if (!input.value || !input.value.trim()) { err.textContent = "Enter your recovery key first."; return; }
      btn.disabled = true; btn.textContent = "Unlocking…";
      try { await onUnlock(input.value); }
      catch (e) { err.textContent = (e && e.message) || "Couldn't unlock."; btn.disabled = false; btn.textContent = "Unlock"; }
    };
    input.onkeydown = (e) => { if (e.key === "Enter") btn.click(); };
    const forgot = H.el("button", { class: "enc-link", text: "I don't have my recovery key" });
    forgot.onclick = () => onForgot();
    const logout = H.el("button", { class: "enc-link enc-link-muted", text: "Log out" });
    logout.onclick = () => onLogout && onLogout();
    _encMount(H.el("div", { class: "enc-box" }, [
      H.el("h2", { text: "Unlock encrypted messages" }),
      H.el("p", { class: "enc-sub", text: "Enter the recovery key you saved when you set up your account in Element. This verifies this device and restores your encrypted message history." }),
      input, err, btn,
      H.el("div", { class: "enc-divider" }),
      forgot, logout,
    ]));
    setTimeout(() => input.focus(), 0);
  }

  function showResetWarning({ onConfirm, onBack }) {
    const ack1 = H.el("input", { type: "checkbox", class: "enc-check" });
    const ack2 = H.el("input", { type: "checkbox", class: "enc-check" });
    const err = H.el("p", { class: "enc-error" });
    const cont = H.el("button", { class: "btn-primary", text: "Create a new recovery key", disabled: true });
    const refresh = () => { cont.disabled = !(ack1.checked && ack2.checked); };
    ack1.onchange = refresh; ack2.onchange = refresh;
    cont.onclick = async () => {
      err.textContent = "";
      cont.disabled = true;
      try { await onConfirm(); }
      catch (e) { err.textContent = (e && e.message) || "Couldn't make a new key."; refresh(); }
    };
    const back = H.el("button", { class: "btn-secondary", text: "Go back" });
    back.onclick = () => onBack();
    _encMount(H.el("div", { class: "enc-box enc-box-wide" }, [
      H.el("h2", { text: "Create a new recovery key?" }),
      H.el("p", { class: "enc-sub", text: "Do this only if you genuinely cannot find your existing recovery key. Check Element and your password manager first — the old key cannot be recovered once you replace it." }),
      H.el("label", { class: "enc-ack" }, [ack1, H.el("span", { text: "I understand that creating a new key permanently replaces my old one, and any encrypted messages that only the old key could unlock will become unreadable." })]),
      H.el("label", { class: "enc-ack" }, [ack2, H.el("span", { text: "I understand this affects encrypted messages only — my account, my rooms, and my ownership are not affected — and that I should look for my existing key before continuing." })]),
      err, cont, back,
    ]));
  }

  function showSaveNewKey({ recoveryKey, confirmMatch, onConfirm, onBack, onLogout }) {
    const keyBox = H.el("div", { class: "enc-key", text: recoveryKey });
    const copy = H.copyButton("Copy", () => recoveryKey, "btn-secondary", "Copy the recovery key");
    const saved = H.el("input", { type: "checkbox", class: "enc-check" });
    const reentry = H.el("input", { type: "text", class: "enc-input", placeholder: "Type your recovery key again to confirm" });
    const err = H.el("p", { class: "enc-error" });
    const cont = H.el("button", { class: "btn-primary", text: "Confirm & continue", disabled: true });
    const refresh = () => { cont.disabled = !(saved.checked && reentry.value.trim().length > 0); };
    saved.onchange = refresh; reentry.oninput = refresh;
    cont.onclick = async () => {
      err.textContent = "";
      if (!confirmMatch(reentry.value)) { err.textContent = "That doesn't match the key above. Check and try again."; return; }
      cont.disabled = true; cont.textContent = "Setting up…";
      try { await onConfirm(); }
      catch (e) { err.textContent = (e && e.message) || "Couldn't finish setup."; cont.disabled = false; cont.textContent = "Confirm & continue"; }
    };
    const children = [
      H.el("h2", { text: "Save your recovery key" }),
      H.el("p", { class: "enc-sub", text: "This is the only way to unlock your encrypted messages on another device or after logging out. Save it in a password manager now — it won't be shown again." }),
      keyBox, copy,
      H.el("label", { class: "enc-ack" }, [saved, H.el("span", { text: "I have saved my recovery key somewhere safe." })]),
      reentry, err, cont,
    ];
    if (onBack) { const back = H.el("button", { class: "enc-link", text: "Back" }); back.onclick = () => onBack(); children.push(back); }
    else if (onLogout) { const logout = H.el("button", { class: "enc-link enc-link-muted", text: "Log out" }); logout.onclick = () => onLogout(); children.push(logout); }   // a server can refuse the key: there is always a way out
    _encMount(H.el("div", { class: "enc-box enc-box-wide" }, children));
  }

  // --- Block-552  Accounts page
  // Only draws. app.js does the work.
  function showAccounts(opts) {
    opts = opts || {};
    const screen = document.getElementById("screen-accounts");
    if (!screen) return;
    H.clear(screen);

    const rows = (opts.accounts || []).map((a) => {
      const isActive = a.userId === opts.activeUserId;
      const left = H.el("div", { class: "acct-id" }, [
        H.el("span", { class: "my-id", title: a.userId, text: a.userId }),
        isActive ? H.el("span", { class: "acct-badge", text: "Active" }) : null,
      ]);
      const actions = H.el("div", { class: "acct-actions" });
      if (!isActive) {
        const signedIn = opts.hasSession ? opts.hasSession(a.userId) : true;
        const sw = H.el("button", { class: "btn-secondary", text: signedIn ? "Switch" : "Sign in" });
        sw.onclick = () => { sw.disabled = true; opts.onSwitch && opts.onSwitch(a.userId); };
        const forget = H.el("button", { class: "enc-link enc-link-muted", text: "Forget" });
        forget.onclick = async () => {
          if (!confirm("Forget " + a.userId + " on this browser? This deletes everything of this account here: its playlists, My queue, its settings, and its sign-in with the chat keys. " +
            "Is it the bot of a room? Then the reputation table goes too. Nothing brings the playlists, My queue and that table back. To read secure chat again you need the recovery key. " +
            "Does another tab still use this account? Close it first, or a part of it stays on this device. " +
            "You can export the playlists and that table first: cancel, and switch to this account.")) return;
          forget.disabled = true; forget.textContent = "Forgetting…";
          try { opts.onForget && await opts.onForget(a.userId); } catch (e) {}
        };
        actions.appendChild(sw); actions.appendChild(forget);
      }
      return H.el("div", { class: "acct-row" }, [left, actions]);
    });

    const add = H.el("button", { class: "btn-primary", text: "Add account" });
    add.onclick = () => opts.onAdd && opts.onAdd();
    const back = H.el("button", { class: "btn-secondary", text: "Back" });
    back.onclick = () => opts.onBack && opts.onBack();

    screen.appendChild(H.el("div", { class: "accounts-wrap" }, [
      H.el("div", { class: "accounts-head" }, [H.el("h2", { text: "Accounts" }), back]),
      H.el("p", { class: "enc-sub", text: "Each account keeps its own separate storage and encryption on this browser." }),
      H.el("div", { class: "accounts-list" }, rows.length ? rows : [H.el("p", { class: "muted", text: "No accounts yet." })]),
      add,
    ]));
    showScreen("screen-accounts");
  }

  return {
    showScreen, renderRoomList, setCreateRoomVisible, enterMainScreen,
    showEnterRecoveryKey, showResetWarning, showSaveNewKey, showAccounts,
    setRoomListBusy, setResumeHandler, openRoom,
    reopenAfterReload, setLobbyNote, toggleLobbyDM,
  };
})();
