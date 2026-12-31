// File-078  Queue panels
// Job:      draws the queue pane (Room queue and My queue; History and Playlists have their own files) and shows the
//           right-hand tab you chose. The queue itself is Queue, in features
// Rules:    -
// Lessons:  -
// History:  -

// --- Block-525  Which right-hand panel shows
const QueuePanels = (() => {

  const { refs } = UIBase;
  const H = UIBase.host;

  let _commitAnchors = {};   // song: when its blue bar started

  function renderRightPanel() {
    const t = H.rightTab();
    if (refs.tabChat) refs.tabChat.classList.toggle("active", t === "chat");
    if (refs.tabDM) refs.tabDM.classList.toggle("active", t === "dm");
    if (refs.tabPeople) refs.tabPeople.classList.toggle("active", t === "people");
    if (refs.tabRoomset) refs.tabRoomset.classList.toggle("active", t === "roomset");
    if (refs.tabGear) refs.tabGear.classList.toggle("active", t === "gear");
    if (refs.chat) refs.chat.style.display = t === "chat" ? "flex" : "none";
    if (refs.dm) refs.dm.style.display = t === "dm" ? "flex" : "none";
    if (refs.roster) refs.roster.style.display = t === "people" ? "flex" : "none";
    if (t === "people") { try { Panels.renderActivePanel(); Roster.renderRoster(); } catch (e) {} }
    if (refs.settings) refs.settings.style.display = t === "roomset" ? "flex" : "none";
    if (refs.gear) refs.gear.style.display = t === "gear" ? "flex" : "none";
    try { ChatPanels._renderLevelDots(); } catch (e) {}
  }

  function _renderGear() {
    const g = H.gearTab();
    if (refs.subtabLogs) refs.subtabLogs.classList.toggle("active", g === "logs");
    if (refs.subtabSettings) refs.subtabSettings.classList.toggle("active", g === "settings");
    if (refs.logs) refs.logs.style.display = g === "logs" ? "flex" : "none";
    if (refs.chatSettings) refs.chatSettings.style.display = g === "settings" ? "flex" : "none";
    if (refs.subtabFeed) refs.subtabFeed.classList.toggle("active", g === "feed");
    if (refs.feedPanel) refs.feedPanel.style.display = g === "feed" ? "flex" : "none";
    // Also when the feed is closed: that stops its timer.
    if (typeof Panels !== "undefined" && Panels.renderFeedPanel) Panels.renderFeedPanel();
    if (g === "settings" && typeof Settings !== "undefined" && Settings.refreshRepCard) Settings.refreshRepCard();
  }

  function _disableAllControls(root) {
    if (!root || !root.querySelectorAll) return;
    const nodes = root.querySelectorAll("input, button, select, textarea");
    for (const n of nodes) n.disabled = true;
  }

  // --- Block-526  Redraw the queue pane only when needed
  // Two ways in. renderQueuePanel always draws: a tab click, a new room, your own click. roomEvent is for everything
  // that comes from the room, and draws only when the open tab would look different.
  // Rules:    Rule-097  A room event redraws only what it changed
  function renderQueuePanel() {
    if (!refs.queueBody) return;
    if (refs.tabRoom) refs.tabRoom.classList.toggle("active", H.queueTab() === "room");
    if (refs.tabMine) refs.tabMine.classList.toggle("active", H.queueTab() === "mine");
    if (refs.tabHistory) refs.tabHistory.classList.toggle("active", H.queueTab() === "history");
    if (refs.tabPlaylists) refs.tabPlaylists.classList.toggle("active", H.queueTab() === "playlists");
    H.clear(refs.queueBody);
    refs.queueBody.classList.remove("roomq-locked");
    if (H.queueTab() === "room") renderRoomQueue();
    else if (H.queueTab() === "history") Panels.renderHistory();
    else if (H.queueTab() === "playlists") PlaylistPanels.renderPlaylists();
    else renderMyQueue();
    _keepDrawn();
  }

  // Which news each tab listens to. My queue and History also have their own news, because at "queue" their lists can
  // still be old.
  const _HEARS = { room: ["queue", "reactions", "rank"], mine: ["mine"], history: ["queue", "rank", "history"], playlists: [] };
  // Everything the tab draws, as one text. Draw something new in a row? Put it in here too, or the row stays old.
  // Leave out what changes in place: locks, ages, and titles and pictures that come later.
  function _recordOf(tab) {
    if (tab === "room") return _roomqRecord();
    if (tab === "mine") return _mineRecord();
    if (tab === "history") return Panels.historyRecord();
    return null;
  }
  let _drawn = null;   // { body, tab, rec }: what the pane shows now
  function _keepDrawn() { _drawn = refs.queueBody ? { body: refs.queueBody, tab: H.queueTab(), rec: _recordOf(H.queueTab()) } : null; }
  function roomEvent(source) {
    if (!refs.queueBody) return;
    const tab = H.queueTab();
    if ((_HEARS[tab] || []).indexOf(source) < 0) return;
    const rec = _recordOf(tab);
    const same = !!_drawn && _drawn.body === refs.queueBody && _drawn.tab === tab;
    if (same && rec !== null && _drawn.rec === rec) return;
    // Only the list. The line to add a song stays, with what you are typing in it.
    if (same && tab === "mine") { _redrawMyList(); _drawn.rec = rec; return; }
    renderQueuePanel();
  }

  let _roomqRerenderTimer = null;
  let _roomqRerenderAt = 0;
  // Switches the remove-song button on again when its short wait is over. The soonest one counts.
  function _scheduleRoomqRerender(ms) {
    if (!(ms > 0)) return;
    const at = Date.now() + ms + 60;
    if (_roomqRerenderTimer !== null && _roomqRerenderAt <= at) return;
    if (_roomqRerenderTimer !== null) clearTimeout(_roomqRerenderTimer);
    _roomqRerenderAt = at;
    _roomqRerenderTimer = setTimeout(() => {
      _roomqRerenderTimer = null; _roomqRerenderAt = 0;
      if (H.queueTab() === "room") { renderRoomQueue(); _keepDrawn(); }
    }, ms + 60);
  }

  // --- Block-527  The buttons on a room queue row
  // The lock hides everything with the class rq-ctl, so the rows are not built again.
  function _roomqRowState(entry, index, rotation) {
    const ids = (rotation || []).map(r => r.user);
    const user = entry.user;
    const songId = (entry.pending && entry.pending.length) ? entry.pending[0].songKey : null;
    const strike = songId ? Actions.describe("dj.strike", { userId: user, songKey: songId })
                          : { enabled: false, reason: "No song to remove" };
    const nowMs = (typeof ServerClock !== "undefined" && ServerClock.serverNow) ? ServerClock.serverNow() : Date.now();
    // Only this screen knows the wait. The room would take a second removal at once.
    const coolUntil = (typeof Queue !== "undefined" && Queue.lastStrikeTs)
      ? Queue.lastStrikeTs(user) + (Queue.STRIKE_COOLDOWN_MS || 0) : 0;
    return { ids, user, songId, i: index, last: ids.length - 1, nowMs, coolUntil, cooling: coolUntil > nowMs,
             canMove: Actions.describe("dj.move", { userId: user }).enabled,
             strike: { enabled: !!strike.enabled, reason: strike.reason || null },
             remove: (({ enabled, reason }) => ({ enabled: !!enabled, reason: reason || null }))(Actions.describe("dj.remove", { userId: user })) };
  }
  function _roomqRowRecord(s) {
    // The end of the wait, not the seconds left, or every event would redraw the row.
    return [s.canMove, s.i === 0, s.i === s.last, s.strike.enabled, s.strike.reason, s.cooling ? s.coolUntil : 0, s.remove.enabled, s.remove.reason];
  }
  function _roomqRowControls(entry, index, rotation) {
    const s = _roomqRowState(entry, index, rotation);
    const ids = s.ids;
    const i = index, last = s.last;
    const isFirst = (i === 0), isLast = (i === last);
    const user = entry.user;
    const songId = s.songId;
    const mk = (glyph, title, fn, on) => {
      const b = H.el("button", { class: "mini rq-ctl", text: glyph, title: title, "aria-label": title });
      if (on) b.onclick = () => { if (H.roomqLocked()) return; fn(); }; else b.disabled = true;
      return b;
    };
    const sep = () => H.el("span", { class: "q-sep rq-ctl", "aria-hidden": "true" });
    // A move says after whom this DJ comes. null is the front.
    const moveAfter = (afterUserId) => Actions.perform("dj.move", { userId: user, afterUserId: afterUserId });
    const canMove = s.canMove;
    const moves = [
      mk("\u25B2",       "Move up",        () => moveAfter(i >= 2 ? ids[i - 2] : null), canMove && !isFirst),
      mk("\u25BC",       "Move down",      () => moveAfter(ids[i + 1]),                  canMove && !isLast),
      sep(),
      mk("\u23EB\uFE0E", "Move to top",    () => moveAfter(null),                         canMove && !isFirst),
      mk("\u23EC\uFE0E", "Move to bottom", () => moveAfter(ids[last]),                    canMove && !isLast),
    ];
    const strikeDesc = s.strike;
    const nowMs = s.nowMs, coolUntil = s.coolUntil, cooling = s.cooling;
    const strikeTitle = cooling ? ("Cooling down \u2014 " + Math.ceil((coolUntil - nowMs) / 1000) + "s")
                                : (strikeDesc.enabled ? "Remove this song" : (strikeDesc.reason || "Can't remove song"));
    const strikeBtn = mk("\u2715\uD83C\uDFB5", strikeTitle,
                         () => Actions.perform("dj.strike", { userId: user, songKey: songId }),
                         strikeDesc.enabled && !cooling);
    strikeBtn.classList.add("rq-strike");
    if (cooling) _scheduleRoomqRerender(coolUntil - nowMs);

    const rmDesc = s.remove;
    const removeBtn = mk("\u2715\uD83D\uDC64", rmDesc.enabled ? "Remove DJ from rotation" : (rmDesc.reason || "Can't remove"),
                         () => Actions.perform("dj.remove", { userId: user }), rmDesc.enabled);
    removeBtn.classList.add("rq-remove");
    return moves.concat([sep(), strikeBtn, removeBtn]);
  }

  // --- Block-528  The Room queue
  // Now Playing is the first row, and the waiting DJs count on from 2. Nothing playing? Then an empty row of the same
  // size stands there, so nothing jumps when a song starts.
  // Rules:    Rule-100  Empty your box before you draw in it
  function _roomqRecord() {
    const np = Queue.getNowPlaying();
    const rotation = Queue.getRotation() || [];
    const canReset = !!Actions.describe("dj.reset").enabled;
    const canManageRows = !!rotation.length && !!Actions.describe("dj.move", { userId: rotation[0].user }).enabled;
    const who = (u) => [u, H.shortName(u), H.rankColor(H._rosterLevel(u))];
    const playing = !!(np && np.song);
    const rows = [];
    rotation.forEach((entry, idx) => {
      const vid = (entry.pending && entry.pending.length) ? entry.pending[0].songKey : null;
      if (!vid) return;
      rows.push([who(entry.user), vid, canManageRows ? _roomqRowRecord(_roomqRowState(entry, idx, rotation)) : null]);
    });
    return JSON.stringify([canReset, canManageRows, playing ? [who(np.dj), np.song.songKey, ChatPanels._npReactRecord()] : null, rows]);
  }

  function renderRoomQueue() {
    if (!refs.queueBody) return;
    // The timer above calls this directly. Without this line the whole queue stood there twice.
    H.clear(refs.queueBody);
    const np = Queue.getNowPlaying();
    const rotation = Queue.getRotation();

    const canReset = Actions.describe("dj.reset").enabled;
    const canManageRows = !!(rotation && rotation.length) &&
      Actions.describe("dj.move", { userId: rotation[0].user }).enabled;
    const showRoomqControls = canReset || canManageRows;
    refs.queueBody.classList.toggle("roomq-locked", H.roomqLocked() && showRoomqControls);

    const playing = !!(np && np.song);
    const npHead = H.el("div", { class: "rq-np-head" });
    if (canReset) {
      npHead.appendChild(H.el("button", { class: "danger rq-reset", text: "Reset rotation",
        onclick: () => { if (!H.roomqLocked()) Actions.perform("dj.reset").catch((e) => Logger.warn("reset: " + ((e && e.message) || e))); } }));
    }
    npHead.appendChild(H.el("span", { class: "rq-np-tag", text: playing ? "Now Playing" : "Nothing playing" }));
    if (showRoomqControls) {
      refs.roomqLockBtn = H._roomqLockBtn();
      npHead.appendChild(refs.roomqLockBtn);
    } else {
      refs.roomqLockBtn = null;
    }
    refs.queueBody.appendChild(npHead);
    const list = H.el("div", { class: "rq-list" });
    if (playing) {
      const npRow = PlaylistPanels.songRow(np.song.songKey, { pos: "\u25B6", sub: H.shortName(np.dj), thumbMode: "cacheOnly",
        geo: true,
        actions: [ChatPanels._starBtn(), ChatPanels._voteBtn()] });
      npRow.classList.add("playing");
      const npWho = npRow.querySelector(".sr-when");
      if (npWho) {
        npWho.style.color = H.rankColor(H._rosterLevel(np.dj));
        Roster._wireCardTrigger(npWho, np.dj);
      }
      list.appendChild(npRow);
    } else {
      list.appendChild(H.el("div", { class: "song-row rq-np-empty", "aria-hidden": "true" }, [
        H.el("span", { class: "thumb-slot" }),
        H.el("span", { class: "sr-pos", text: "\u25B6" }),
        H.el("div", { class: "sr-main" }),
        H.el("span", { class: "uq-actions" }, [ChatPanels._starBtn({ empty: true }), ChatPanels._voteBtn({ empty: true })]),
      ]));
    }

    if (rotation && rotation.length) {
      rotation.forEach((entry, idx) => {
        const vid = (entry.pending && entry.pending.length) ? entry.pending[0].songKey : null;
        if (!vid) return;
        const row = PlaylistPanels.songRow(vid, {
          pos: (idx + 2) + ".",
          thumbMode: "fetch",
          list: "room",
          geo: true,
          sub: H.shortName(entry.user),
          actions: canManageRows ? _roomqRowControls(entry, idx, rotation) : [],
        });
        const whoEl = row.querySelector(".sr-when");
        if (whoEl) {
          whoEl.style.color = H.rankColor(H._rosterLevel(entry.user));
          Roster._wireCardTrigger(whoEl, entry.user);
        }
        list.appendChild(row);
      });
    }
    refs.queueBody.appendChild(list);
  }

  // --- Block-529  Long lists: draw only what you see
  // For My queue and an open playlist, which share one scroll place.
  const STACK_ROW_H = 34;   // only when no height is handed in
  const STACK_VIEWPORT_H = 320;
  const STACK_BUFFER = 6;   // extra rows on each side
  let _stackScrollTop = 0;
  function _resetStackScroll() {
    _stackScrollTop = 0;
    if (typeof PlaylistPanels !== "undefined" && PlaylistPanels.resetLibraryScroll) PlaylistPanels.resetLibraryScroll();
  }
  function _renderWindowedStack(parent, getList, rowFor, rowH) {
    const RH = (typeof rowH === "number" && rowH > 0) ? rowH : STACK_ROW_H;
    const scroller = H.el("div", { class: "uq-scroll" });
    scroller.style.overflowY = "auto";
    // Else the browser moves the scroll when rows change, that draws again, and the list runs away.
    scroller.style.overflowAnchor = "none";
    const topSpacer = H.el("div");
    const rowsBox = H.el("div");
    const botSpacer = H.el("div");
    scroller.appendChild(topSpacer); scroller.appendChild(rowsBox); scroller.appendChild(botSpacer);
    parent.appendChild(scroller);

    function _viewportH() {
      const h = scroller.clientHeight;
      return (typeof h === "number" && h > 0) ? h : STACK_VIEWPORT_H;
    }
    let painted = null;
    function paint() {
      const list = getList() || [];
      const r = WindowedList.visibleRange(_stackScrollTop, _viewportH(), RH, list.length, STACK_BUFFER);
      topSpacer.style.height = r.topPad + "px";
      botSpacer.style.height = r.botPad + "px";
      const items = list.slice(r.start, r.end);
      if (painted && painted.start === r.start && painted.end === r.end && painted.items.length === items.length &&
          painted.items.every((it, k) => it === items[k])) return;
      H.clear(rowsBox);
      for (let i = r.start; i < r.end; i++) {
        const row = rowFor(list[i], i);
        row.style.boxSizing = "border-box";
        row.style.height = RH + "px";
        rowsBox.appendChild(row);
      }
      painted = { start: r.start, end: r.end, items };
    }
    // A list that was replaced reports 0. Without this check the new list jumps to the top.
    scroller.addEventListener("scroll", () => { if (!scroller.isConnected) return; _stackScrollTop = scroller.scrollTop; paint(); });
    paint();
    // Once more when the page has its real size: the first time the height can still be 0.
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => { if (scroller.isConnected) paint(); });
    scroller.scrollTop = _stackScrollTop;
    return scroller;
  }

  // --- Block-530  My queue
  // The lock is only for Clear. An added song needs no message, but a refusal always says why.
  // Lessons:  Lesson-027  A redraw must not take anything away
  function renderMyQueue() {
    const input = H.el("input", { class: "uq-input chat-tint", placeholder: "Paste a song link…" });
    const note = H.el("div", { class: "uq-note muted" });
    _uqNote = note; _shownMoveNote = null;
    const addOne = () => {
      const v = input.value.trim();
      if (!v) return;
      const r = UserQueue.add(v);
      if (r.ok) {
        input.value = "";
        note.textContent = "";
      } else {
        note.textContent = "Couldn't add: " + r.reason;
      }
      Roster.renderJoinBtn();
    };
    input.onkeydown = (e) => { if (e.key === "Enter") addOne(); };
    refs.uqLockBtn = H._uqLockBtnEl();
    refs.uqClear = H.el("span", { class: "uq-clear-slot" });
    refs.queueBody.appendChild(H.el("div", { class: "uq-add" }, [input, refs.uqClear, H.el("button", { text: "Add", onclick: addOne }), refs.uqLockBtn]));
    refs.queueBody.appendChild(note);

    H._renderUqClear();
    _uqList = null;
    _renderMyList();
    _paintMoveNote();
  }

  let _uqNote = null, _shownMoveNote = null;
  function _paintMoveNote() {
    if (!_uqNote) return;
    const m = (UserQueue.moveNote && UserQueue.moveNote()) || null;
    if (m === _shownMoveNote) return;
    if (m) _uqNote.textContent = m;
    else if (_uqNote.textContent === _shownMoveNote) _uqNote.textContent = "";
    _shownMoveNote = m;
  }

  function _mineRecord() {
    const items = UserQueue.items ? UserQueue.items() : [];
    const slots = [];
    if (UserQueue.slotState) for (let i = 0; i < items.length; i++) slots.push(UserQueue.slotState(i));
    return JSON.stringify([items.map((s) => s.songKey), slots, (UserQueue.moveNote && UserQueue.moveNote()) || null]);
  }
  let _uqList = null;
  function _redrawMyList() {
    // Take the old list away first, or there are two.
    if (_uqList) { _uqList.remove(); _uqList = null; }
    H._renderUqClear();
    _renderMyList();
    _paintMoveNote();
  }
  function _renderMyList() {
    const items = UserQueue.items ? UserQueue.items() : [];
    {
      // A song that left the first two starts its bar again when it comes back.
      const top = {};
      for (let k = 0; k < Math.min(2, items.length); k++) top[items[k].songKey] = true;
      for (const v in _commitAnchors) if (!top[v]) delete _commitAnchors[v];
    }
    if (items.length) {
      const mv = (glyph, title, fn, on) => {
        const b = H.el("button", { class: "mini", text: glyph, title: title, "aria-label": title });
        if (on) b.onclick = fn; else { b.disabled = true; }
        return b;
      };
      const sep = () => H.el("span", { class: "q-sep", "aria-hidden": "true" });
      _uqList = _renderWindowedStack(refs.queueBody, () => (UserQueue.items ? UserQueue.items() : []), (song, i) => {
        const list = UserQueue.items ? UserQueue.items() : [];
        const isFirst = (i === 0), isLast = (i === list.length - 1);
        const moves = [
          mv("\u25B2",       "Move up",        () => UserQueue.moveUp(i),       !isFirst),
          mv("\u25BC",       "Move down",      () => UserQueue.moveDown(i),     !isLast),
          sep(),
          mv("\u23EB\uFE0E", "Move to top",    () => UserQueue.moveToTop(i),    !isFirst),
          mv("\u23EC\uFE0E", "Move to bottom", () => UserQueue.moveToBottom(i), !isLast),
        ];
        const removeBtn = mv("\u2715", "Remove", () => UserQueue.removeAt(i), true);
        const acts = moves.slice();
        if (moves.length) acts.push(sep());
        acts.push(removeBtn);
        const row = PlaylistPanels.songRow(song.songKey, {
          pos: isFirst ? "\u25B6" : (i + 1) + ".",
          thumbMode: "fetch",
          list: "mine",
          geo: true,
          actions: acts
        });
        // green: the room has this song in this place. sent: on its way. pending: waits to be sent. not-allowed: the
        // service is off in this room, so the song goes when its turn comes.
        const state = UserQueue.slotState ? UserQueue.slotState(i) : null;
        if (state === "not-allowed") {
          const slot = (row.querySelector && row.querySelector(".thumb-slot")) || null;
          let name = "this service";
          try { const sv = Songs.serviceOf(song.songKey); const r = Songs.services().find((x) => x.short === sv); if (r && r.name) name = r.name; } catch (e) {}
          if (slot) {
            slot.classList.add("not-allowed");
            slot.setAttribute("title", "Not allowed in this room: it is dropped from your queue when its turn comes, unless the owner turns " + name + " on first.");
          }
        } else if (state) {
          const vid = song.songKey;
          const bar = H.el("div", { class: "commit-bar " + state });
          const fill = H.el("div", { class: "commit-fill" });
          if (state === "pending") {
            // The time belongs to the song: changing another song does not start this bar again.
            if (_commitAnchors[vid] == null) _commitAnchors[vid] = Date.now();
            const elapsed = Date.now() - _commitAnchors[vid];
            if (elapsed > 0) fill.style.animationDelay = "-" + Math.round(elapsed) + "ms";
          } else {
            delete _commitAnchors[vid];
          }
          bar.appendChild(fill);
          row.appendChild(bar);
        }
        return row;
      }, PlaylistPanels.SONG_ROW_H());
    }
  }

  return {
    renderRightPanel, _renderGear, _disableAllControls,
    renderQueuePanel, _resetStackScroll, _renderWindowedStack,
    roomEvent,
  };
})();
