// File-073  Chat screen
// Job:      draws the room chat with its button, notes, dots and sounds, the private chats, the star and upvote buttons, and
//           rings the alarm of the bot. Also holds the names of the settings
// Rules:    Rule-108  Private chats use the code of the room chat
//           Rule-028  Keep a message with the room it came from
// Lessons:  -
// History:  History-005  Why the chat is worked out again each time

// --- Block-460  Star and upvote
// Both work once for each time a song plays, and cannot be undone.
const ChatPanels = (() => {

  const { refs } = UIBase;
  const H = UIBase.host;

  function _reflectReactions() {
    _syncNpButtons();
    QueuePanels.roomEvent("reactions");
  }
  // What the two buttons show, for the queue pane: it only redraws when this changes. Do they show something new?
  // Add it here too.
  function _npReactRecord() {
    const R = (typeof Reactions !== "undefined") ? Reactions : null;
    const sc = _npCount("save"), vc = _npCount("vote");
    return [!!(R && R.hasSaved && R.hasSaved()), !!(R && R.hasVoted && R.hasVoted()), sc.n, sc.adjusted, vc.n, vc.adjusted];
  }
  // Keep the song of this moment: another one can play by the time a playlist is chosen. No playlist chosen, no star.
  function _onStarPress() {
    if (typeof Reactions !== "undefined" && Reactions.hasSaved && Reactions.hasSaved()) return;
    const np = (typeof Queue !== "undefined" && Queue.getNowPlaying) ? Queue.getNowPlaying() : null;
    if (!np || !np.song) return;
    const pi = np.pi != null ? np.pi : null;
    PlaylistPanels._openAddToPlaylist(np.song.songKey, async () => {
      if (typeof Actions !== "undefined" && Actions.perform) {
        try { await Actions.perform("react.save", { pi: pi }); } catch (e) { return; }
        _reflectReactions();
      }
    });
  }
  async function _onVotePress() {
    if (typeof Reactions === "undefined" || !Reactions.vote) return;
    if (Reactions.hasVoted && Reactions.hasVoted()) return;
    try { await Actions.perform("react.vote"); } catch (e) { return; }
    _reflectReactions();
  }
  // empty: for the empty row when nothing plays.
  function _starBtn(opts) {
    const empty = !!(opts && opts.empty);
    const np = (typeof Queue !== "undefined" && Queue.getNowPlaying) ? Queue.getNowPlaying() : null;
    const playing = !empty && !!(np && np.song);
    const on = playing && typeof Reactions !== "undefined" && Reactions.hasSaved && Reactions.hasSaved();
    const kids = [H.el("span", { class: "np-ico", text: on ? "\u2605" : "\u2606" })];
    if (!empty) {
      const _sc = _npCount("save");
      kids.push(H.el("span", { class: "np-count" + (_sc.adjusted ? " adjusted" : ""), text: String(_sc.n), title: _sc.adjusted ? "owner-adjusted" : "" }));
    }
    const b = H.el("button", { class: "mini ico grab np-react" + (on ? " on" : ""),
      title: !playing ? "Save to playlist (nothing playing)" : (on ? "Saved to a playlist" : "Save this song") }, kids);
    b.disabled = !playing;
    if (!empty) b.onclick = _onStarPress;
    return b;
  }
  function _voteBtn(opts) {
    const empty = !!(opts && opts.empty);
    const np = (typeof Queue !== "undefined" && Queue.getNowPlaying) ? Queue.getNowPlaying() : null;
    const playing = !empty && !!(np && np.song);
    const on = playing && typeof Reactions !== "undefined" && Reactions.hasVoted && Reactions.hasVoted();
    const kids = [H.el("span", { class: "np-ico", text: "\u25B2" })];
    if (!empty) {
      const _vc = _npCount("vote");
      kids.push(H.el("span", { class: "np-count" + (_vc.adjusted ? " adjusted" : ""), text: String(_vc.n), title: _vc.adjusted ? "owner-adjusted" : "" }));
    }
    const b = H.el("button", { class: "mini ico upvote np-react" + (on ? " on" : ""),
      title: !playing ? "Upvote (nothing playing)" : (on ? "Upvoted" : "Upvote this song") }, kids);
    b.disabled = !playing;
    if (!empty) b.onclick = _onVotePress;
    return b;
  }
  function _npCount(kind) {
    const np = (typeof Queue !== "undefined" && Queue.getNowPlaying) ? Queue.getNowPlaying() : null;
    if (!np || !np.song || !np.song.songKey) return { n: 0, adjusted: false };
    const st = (typeof Queue !== "undefined" && Queue.getState) ? Queue.getState() : null;
    // By the play, not by the song: the same song later starts at 0 again.
    const c = st && st.counts ? st.counts[np.pi] : null;
    if (!c) return { n: 0, adjusted: false };
    return kind === "save"
      ? { n: c.saves || 0, adjusted: !!c.savesAdjusted }
      : { n: c.votes || 0, adjusted: !!c.votesAdjusted };
  }
  function _applyCount(span, kind) {
    if (!span) return;
    const c = _npCount(kind);
    span.textContent = String(c.n);
    span.title = c.adjusted ? "owner-adjusted" : "";
    span.classList.toggle("adjusted", c.adjusted);
  }
  function _syncNpButtons() {
    const np = (typeof Queue !== "undefined" && Queue.getNowPlaying) ? Queue.getNowPlaying() : null;
    const playing = !!(np && np.song);
    const R = (typeof Reactions !== "undefined") ? Reactions : null;
    _applyCount(refs.grabCount, "save");
    _applyCount(refs.upvoteCount, "vote");
    if (refs.grabBtn) {
      const on = playing && R && R.hasSaved && R.hasSaved();
      refs.grabBtn.disabled = !playing;
      refs.grabBtn.classList.toggle("on", !!on);
      if (refs.grabIco) refs.grabIco.textContent = on ? "\u2605" : "\u2606";
      refs.grabBtn.title = !playing ? "Save to playlist (nothing playing)" : (on ? "Saved to a playlist" : "Save this song");
    }
    if (refs.upvoteBtn) {
      const on = playing && R && R.hasVoted && R.hasVoted();
      refs.upvoteBtn.disabled = !playing;
      refs.upvoteBtn.classList.toggle("on", !!on);
      refs.upvoteBtn.title = !playing ? "Upvote (nothing playing)" : (on ? "Upvoted" : "Upvote this song");
    }
  }

  // --- Block-461  Private chats: what we hold
  let _dmView = "list";   // "list" or "convo"
  let _dmRows = [];
  let _dmMessages = [];
  let _dmNewError = "";
  let _dmBackfilled = 0;   // how many messages we asked for, last time
  let _dmConvo = null;   // the parts of the open chat, made once. null: the list is open
  const _dmUnsent = Object.create(null);   // what could not be sent while another chat was open: { my account and the person: { text, why } }
  const DM_SLOW_MS = 1000;
  const DM_BACKFILL_STEP = 50;
  const DM_MSG_CAP = 500;

  // Through a real ChatBuffer, so deleting, failing and order work the same as in the room chat.
  function _dmFoldMessage(list, msg, cap) {
    const max = (typeof cap === "number" && cap > 0) ? cap : DM_MSG_CAP;
    const out = (Array.isArray(list) ? list : []).slice();
    const b = ChatBuffer.create();
    for (const m of out) b.upsert(m.id, m.sender, m.body, m.failed, m.ts, m.redacted, m.tooLong);
    if (msg && msg.redact) b.redact(msg.id);
    else if (msg && msg.id) b.upsert(msg.id, msg.sender, msg.body, msg.failed, msg.ts, msg.redacted, msg.tooLong);
    const rows = b.ids().map((i) => b.get(i));
    return rows.length > max ? rows.slice(rows.length - max) : rows;
  }

  // --- Block-462  Private chats: in the lobby, and the dot
  // They belong to the account, so the same panel also opens without a room.
  let _dmLobby = false;
  function _dmShown() { return _dmLobby || H.rightTab() === "dm"; }
  function openLobbyDM(host) {
    if (!host) return;
    H.clear(host);
    const box = H.el("div", { class: "dm-box lobby-dm-box" });
    host.appendChild(box);
    refs.dmBox = box;
    _dmLobby = true;
    H.setDmLocked(true);
    _wireDMPanel();
    renderDMPanel();
  }
  function closeLobbyDM() {
    if (!_dmLobby) return;
    _dmLobby = false;
    _dmResetToList();
    try { if (Chat.setDMVisible) Chat.setDMVisible(false); } catch (e) {}
    refs.dmBox = null;
  }
  function lobbyDMOpen() { return _dmLobby; }

  function _renderDMBadge() {
    let n = 0;
    try { n = (typeof Chat !== "undefined" && Chat.dmUnreadCount) ? Chat.dmUnreadCount() : 0; } catch (e) { n = 0; }
    try {
      const lb = (typeof document !== "undefined" && document.getElementById) ? document.getElementById("btn-lobby-dm") : null;
      if (lb && lb.classList) lb.classList.toggle("has-unread", n > 0);
    } catch (e) {}
    if (!refs.tabDM) return;
    refs.tabDM.textContent = "DMs";
    if (typeof _renderLevelDots === "function") { try { _renderLevelDots(); } catch (e) {} }
    void n;
  }

  // --- Block-463  Private chats: search and list
  // One box finds people in the list and starts new chats: with a full ID, or with someone of this space.
  function _dmMatches(r, q) {
    const s = String(q || "").trim().toLowerCase();
    if (!s) return true;
    let name = "";
    try { name = String(H.shortName(r.userId || "") || "").toLowerCase(); } catch (e) { name = ""; }
    return String(r.userId || "").toLowerCase().indexOf(s) >= 0 || name.indexOf(s) >= 0;
  }
  // A whole ID that is not in the list yet, and is not you.
  function _dmStartable(q, rows) {
    const id = String(q || "").trim();
    if (!/^@[^\s:]+:\S+$/.test(id)) return false;
    let me = null;
    try { me = MiddleLayer.me(); } catch (e) { me = null; }
    if (me && id.toLowerCase() === String(me).toLowerCase()) return false;
    return !(rows || []).some((r) => String(r.userId || "").toLowerCase() === id.toLowerCase());
  }
  function _renderDMList(list, rows, box) {
    H.clear(list);
    const q = String((box && box._dmQuery) || "").trim();
    const isId = /^@[^\s:]+:\S+$/.test(q);
    let me = null;
    try { me = MiddleLayer.me(); } catch (e) { me = null; }
    if (isId && me && q.toLowerCase() === String(me).toLowerCase()) {
      list.appendChild(H.el("p", { class: "muted", text: "That is you." }));
    } else if (_dmStartable(q, rows)) {
      list.appendChild(_dmStartRow(q));
    }
    const shown = (rows || []).filter((r) => _dmMatches(r, q));
    const sg = _dmSuggestions(q, rows);
    const suggest = () => {
      if (!sg.length) return;
      list.appendChild(H.el("div", { class: "dm-suggest-head", text: "People in this space" }));
      const scroller = H.el("div", { class: "dm-suggest-list" });
      for (const m of sg) scroller.appendChild(_dmSuggestRow(m));
      list.appendChild(scroller);
    };
    if (!shown.length) {
      if (sg.length) { suggest(); return; }
      if (q && !isId) {
        list.appendChild(H.el("p", { class: "muted", text: q.charAt(0) === "@"
          ? "To start a chat, type their full ID, like @someone:server."
          : "No conversations match \u201c" + q + "\u201d. To start a new chat, type their full Matrix ID." }));
      }
      return;
    }
    for (const r of shown) list.appendChild(_dmRowEl(r, box));
    suggest();
  }

  // By the beginning of the user name, or of a word in the shown name. Only who is not in the list yet.
  function _dmSuggestions(q, rows) {
    // Keep this number inside: a test runs this function on its own.
    const SUGGEST_CAP = 50;
    const raw = String(q || "").trim().toLowerCase();
    if (!raw || /^@[^\s:]+:\S+$/.test(raw)) return [];
    const needle = raw.charAt(0) === "@" ? raw.slice(1) : raw;
    if (!needle) return [];
    let roster = [], me = null;
    try { const ms = MiddleLayer.members(); roster = (ms && ms.people) || []; } catch (e) { roster = []; }
    try { me = String(MiddleLayer.me() || "").toLowerCase(); } catch (e) { me = null; }
    const listed = new Set((rows || []).map((r) => String(r.userId || "").toLowerCase()));
    const out = [];
    for (const m of roster) {
      const id = String((m && m.ref) || "").toLowerCase();
      if (!id || id === me || listed.has(id)) continue;
      const local = H.shortName(id);
      const name = String((m && m.name) || "").toLowerCase();
      const byLocal = local.indexOf(needle) === 0;
      const byName = name.split(/\s+/).some((wd) => wd.indexOf(needle) === 0);
      if (byLocal || byName) out.push({ userId: m.ref, name: m.name || m.ref, byLocal: byLocal });
    }
    out.sort((a, b) => (Number(b.byLocal) - Number(a.byLocal)) || String(a.name).localeCompare(String(b.name)));
    return out.slice(0, SUGGEST_CAP);
  }
  function _dmSuggestRow(m) {
    const row = H.el("div", { class: "room-item dm-row dm-start dm-suggest" }, [
      H.avatarEl(m.userId, 28),
      H.el("div", { class: "dm-who-col" }, [
        H.el("span", { class: "dm-who", text: m.name }),
        H.el("span", { class: "dm-full-id", text: m.userId }),
      ]),
      H.el("span", { class: "dm-when", text: "Start a chat" }),
    ]);
    row.setAttribute("role", "button");
    row.setAttribute("tabindex", "0");
    row.onclick = () => _startDMByUserId(m.userId);
    row.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); row.onclick(); } };
    return row;
  }
  function _dmStartRow(userId) {
    const row = H.el("div", { class: "room-item dm-row dm-start" }, [
      H.avatarEl(userId, 28),
      H.el("div", { class: "dm-who-col" }, [
        H.el("span", { class: "dm-who", text: "Start a chat with " + userId }),
        H.el("span", { class: "dm-full-id", text: "Click, or press Enter" }),
      ]),
    ]);
    row.setAttribute("role", "button");
    row.setAttribute("tabindex", "0");
    row.onclick = () => _startDMByUserId(userId);
    row.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); row.onclick(); } };
    return row;
  }

  // --- Block-464  Private chats: one invite
  // "Just the two of you" only when the server said so. More people, or not to be seen? Then Accept asks once more,
  // in the same line.
  // Rules:    Rule-064  Join and leave one room at a time
  function _dmInviteText(inv) {
    const room = inv.name ? "\u201c" + inv.name + "\u201d" : "a room";
    if (inv.warn === "group") {
      const n = (inv.summary && inv.summary.state === "ok") ? inv.summary.joined : ((inv.people && inv.people.joined) || 0) + Math.max(0, ((inv.people && inv.people.invited) || 0) - 1);
      return "invited you to " + room + " \u2014 " + n + " people \u26a0";
    }
    if (inv.warn === "two") return inv.direct ? "wants to chat" : "invited you to " + room + " \u2014 just the two of you";
    return (inv.direct ? "wants to chat" : "invited you to " + room) + " \u2014 can't see who else is in it";
  }
  let _dmGated = [];
  // Another join or leave is running: both buttons wait, and the line says for what.
  function reflectDoor(d) {
    const s = d || ((typeof Room !== "undefined" && Room.doorState) ? Room.doorState() : null) || { busy: false };
    _dmGated = _dmGated.filter((g) => g.line.isConnected !== false);
    for (const g of _dmGated) g.apply(s);
  }
  function _dmInviteLine(inv) {
    const text = H.el("span", { class: "dm-request-note", text: _dmInviteText(inv) });
    const acc = H.el("button", { class: "mini", text: inv.needsConfirm ? "Accept\u2026" : "Accept" });
    const ref = H.el("button", { class: "mini", text: "Refuse" });
    const note = H.el("span", { class: "dm-invite-note muted", text: "" });
    const line = H.el("div", { class: "dm-invite-line" }, [text, acc, ref, note]);
    const g = { line: line, own: false, said: "" };   // own: this line is busy itself
    g.apply = (s) => {
      const busy = !!(s && s.busy);
      acc.disabled = g.own || busy; ref.disabled = g.own || busy;
      note.textContent = (busy && !g.own) ? "waits for: " + s.what : g.said;
    };
    _dmGated.push(g);
    const door = () => ((typeof Room !== "undefined" && Room.doorState) ? Room.doorState() : null);
    const lock = (v) => { g.own = !!v; g.apply(door()); };
    const stop = (e) => { if (e && e.stopPropagation) e.stopPropagation(); };
    const settle = (what) => (r) => {
      if (r && r.ok) { renderDMPanel(); return; }
      g.said = "could not " + what + ": " + ((r && (r.detail || r.reason)) || "failed") + " \u2014 it stays";
      // It failed: the invite stays, the line says why, and the buttons work again.
      lock(false);
    };
    const fail = (what) => (e) => settle(what)({ ok: false, detail: (e && e.message) || String(e) });
    const doAccept = (confirmed) => {
      g.said = ""; lock(true);
      Promise.resolve().then(() => Chat.acceptDMInvite(inv.roomId, { confirmed: confirmed })).then(settle("accept"), fail("accept"));
    };
    acc.onclick = (e) => {
      stop(e);
      if (!inv.needsConfirm) { doAccept(false); return; }
      const yes = H.el("button", { class: "mini", text: "Join" });
      const no = H.el("button", { class: "mini", text: "Cancel" });
      const ask = H.el("span", { class: "dm-invite-confirm" }, [
        H.el("span", { text: inv.warn === "group" ? "Join a room with more people than the two of you? " : "Join a room whose members you can't see? " }), yes, no]);
      const drop = () => { if (ask.parentNode) ask.parentNode.removeChild(ask); };
      yes.onclick = (ev) => { stop(ev); drop(); doAccept(true); };
      no.onclick = (ev) => { stop(ev); drop(); lock(false); };
      lock(true);
      line.appendChild(ask);
    };
    ref.onclick = (e) => {
      stop(e); g.said = ""; lock(true);
      Promise.resolve().then(() => Chat.declineDMInvite(inv.roomId)).then(settle("refuse"), fail("refuse"));
    };
    // An answer still runs, and the list was drawn again.
    try { if (Chat.dmAnswering && Chat.dmAnswering(inv.roomId)) lock(true); } catch (e) {}
    g.apply(door());
    return line;
  }

  // --- Block-465  Private chats: rows and panel
  function _dmRowEl(r, box) {
    const nameEl = H.el("span", { class: "dm-who", text: r.userId ? H.shortName(r.userId) : "someone" });
    // The ID too: people choose their own name, and two can have the same.
    const idEl = H.el("span", { class: "dm-full-id", text: r.userId || "" });
    const who = H.el("div", { class: "dm-who-col" }, [nameEl, idEl]);
    const when = H.el("span", { class: "dm-when", text: r.lastTs > 0 ? Panels.agoFromServer(r.lastTs) : "" });
    if (r.lastTs > 0) when.dataset.ts = String(r.lastTs);
    const row = H.el("div", { class: "room-item dm-row" + (r.unread ? " unread" : "") }, [
      H.avatarEl(r.userId, 28),
      who,
      when,
    ]);
    if (r.unread) row.appendChild(H.el("span", { class: "dm-dot", text: "●", title: r.request ? "Wants to chat" : "New message" }));
    if (r.request) {
      const lines = H.el("div", { class: "dm-request-actions dm-invite-lines" });
      for (const inv of (r.invites || [])) lines.appendChild(_dmInviteLine(inv));
      row.appendChild(lines);
    }
    // A request has no chat here yet, so there is nothing to forget.
    if (!H.dmLocked() && r.roomIds && r.roomIds.length) {
      const stop = (e) => { if (e && e.stopPropagation) e.stopPropagation(); };
      const forget = H.el("button", { class: "mini ico dm-forget", text: "✕",
        title: "Forget this conversation on this device. No messages are stored.", "aria-label": "Forget this conversation" });
      forget.onclick = (e) => { stop(e); if (H.dmLocked()) return; try { Chat.forgetConversation(r.roomIds); } catch (er) {} renderDMPanel(); };
      forget.onkeydown = stop;
      row.appendChild(forget);
    }
    row.setAttribute("role", "button");
    row.setAttribute("tabindex", "0");
    row.onclick = (r.roomIds && r.roomIds.length && r.roomId) ? () => _openDMConversation(r.roomId) : () => {};
    row.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); row.onclick(); } };
    return row;
  }

  function renderDMPanel() {
    const box = refs.dmBox;
    if (!box) return;
    _renderDMBadge();
    if (_dmLobby) { try { if (Chat.setDMVisible) Chat.setDMVisible(_dmView === "convo"); } catch (e) {} }
    // Do not build the open chat again: that takes the cursor and the half-typed text away.
    if (_dmView === "convo") { _renderDMConvo(box); return; }
    _leaveDMConvo();
    try { box.classList.remove("dm-convo"); } catch (e) {}
    H.clear(box);
    try {
      // Only the ages, in their place, or the text in the search box is lost.
      Panels._whileVisible("dm-list", () => (_dmShown() && _dmView === "list" && !!refs.dmBox),
        () => Panels._refreshAges(refs.dmBox, "dm-when"), 30000);
    } catch (e) {}

    // All rows at once, without WindowedList: the list is never longer than ChatPrefs.DM_CAP, plus some invites.
    let rows = [];
    try { rows = (typeof Chat !== "undefined" && Chat.conversations) ? Chat.conversations() : []; }
    catch (e) { rows = []; }
    _dmRows = rows;

    const head = H.el("div", { class: "dm-head" }, [
      H.el("span", { class: "dm-title", text: "Direct messages" }),
    ]);
    let clearBtn = null;
    if (rows.length > 0) {
      const locked = H.dmLocked();
      clearBtn = H.el("button", {
        class: "dm-clear", text: "Clear list",
        title: locked ? "Locked — unlock (right) to clear the list"
                      : "Forget which conversations you have had on this device. No messages are stored.",
        onclick: () => { if (H.dmLocked()) return; try { Chat.clearConversations(); } catch (e) {} renderDMPanel(); },
      });
      clearBtn.disabled = locked;
      const lock = H._panelLockBtn(locked,
        locked ? "Locked — click to unlock Clear list and each conversation's ✕" : "Unlocked — click to lock",
        () => { H.setDmLocked(!H.dmLocked()); renderDMPanel(); });
      head.appendChild(H.el("span", { class: "dm-head-actions" }, [clearBtn, lock]));
    }
    box.appendChild(head);

    const search = H.el("input", { class: "dm-search", type: "search", placeholder: "Search people by name or Matrix ID" });
    search.value = box._dmQuery || "";   // kept on the box, so it is still there after a redraw
    const list = H.el("div", { class: "dm-list" });
    // A button that forgets everything should not stand next to where you type.
    const syncClear = () => { if (clearBtn) clearBtn.style.display = String(box._dmQuery || "").trim() ? "none" : ""; };
    syncClear();
    search.oninput = () => { box._dmQuery = search.value || ""; syncClear(); _renderDMList(list, rows, box); };
    search.onkeydown = (e) => {
      // Enter starts the chat with this ID. No such ID? Then the first person we suggest, if nobody in the list fits.
      if (!e || e.key !== "Enter") return;
      const q = String(search.value || "").trim();
      if (_dmStartable(q, rows)) { if (e.preventDefault) e.preventDefault(); _startDMByUserId(q); return; }
      const sg = _dmSuggestions(q, rows);
      if (sg.length && !(rows || []).some((r) => _dmMatches(r, q))) {
        if (e.preventDefault) e.preventDefault();
        _startDMByUserId(sg[0].userId);
      }
    };
    box.appendChild(search);
    if (_dmNewError) box.appendChild(H.el("p", { class: "muted dm-new-error", text: _dmNewError }));
    _renderDMList(list, rows, box);
    box.appendChild(list);

  }

  // --- Block-466  Private chats: open, load, delete
  // Every refusal is said under the search box. Without that, the app seems to ignore the click.
  function _startDMByUserId(userId) {
    _dmNewError = "";
    if (!userId) { _dmNewError = "Type a user id, like @someone:server."; renderDMPanel(); return; }
    if (userId.indexOf("@") !== 0 || userId.indexOf(":") < 2) {
      _dmNewError = "That is not a user id. They look like @someone:server.";
      renderDMPanel(); return;
    }
    Promise.resolve(Actions.perform("chat.dm", { userId: userId })).then((res) => {
      if (res && res.ok) {
        _dmNewError = "";
        if (refs.dmBox) refs.dmBox._dmQuery = "";
        // Another chat was opened meanwhile, and that one stays.
        if (!res.late) _openDMConversation(res.roomId);
        return;
      }
      const why = (res && res.reason) || "failed";
      _dmNewError = why === "self" ? "That is you."
        : why === "no-user" ? "Type a user id, like @someone:server."
        : "Could not start that conversation. Check the id and that the server knows them.";
      renderDMPanel();
    }, (e) => {
      // The reason comes from Actions, for example that secure chat is offline.
      _dmNewError = (e && e.message) || "Could not start that conversation.";
      renderDMPanel();
    });
  }

  // Close it in Chat too, or it goes on receiving for a screen that shows the list.
  function _dmResetToList() {
    if (_dmView !== "convo") return;
    _dmView = "list";
    _dmMessages = [];
    _leaveDMConvo();
    try { Chat.closeDM(); } catch (e) {}
  }

  function _openDMFromAction(roomId) {
    if (!roomId) return;
    H.setRightTab("dm");
    H._relockAllPanels();
    _openDMConversation(roomId);
    QueuePanels.renderRightPanel();
  }

  function _openDMConversation(roomId) {
    let res = { ok: false };
    try { res = Chat.openDMRoom(roomId) || { ok: false }; } catch (e) { res = { ok: false }; }
    if (!res.ok) {
      const why = res.reason;
      _dmNewError = "That conversation could not be opened \u2014 " + (why === "group" ? "that room has more than two people in it, so it is not a direct message."
        : why === "left" ? "you are no longer in that room. Search their name to start a new chat."
        : why === "not-loaded" ? "its room has not loaded yet. Try again in a moment."
        : why === "gone" ? "its room is gone, and there is nobody known to start a new one with. Use Clear list to tidy it away."
        : why === "alone" ? "nobody else is in that room any more. Search their name to start a new chat."
        : "it is not a direct message.");
      renderDMPanel(); return;
    }
    _dmNewError = "";
    _dmView = "convo";
    _dmMessages = [];
    _leaveDMConvo();
    _dmBackfilled = DM_BACKFILL_STEP;
    renderDMPanel();
    try {
      Promise.resolve(Chat.backfillDM(DM_BACKFILL_STEP)).then((r) => {
        for (const m of ((r && r.messages) || [])) _dmMessages = _dmFoldMessage(_dmMessages, m, DM_MSG_CAP);
        if (_dmView === "convo") renderDMPanel();
      }).catch(() => {});
    } catch (e) {}
  }

  // Matrix gives us a number of messages, not a page. So ask for twice as many. What we have already is not added
  // again.
  function _loadEarlierDM() {
    const want = _dmBackfilled * 2;
    try {
      Promise.resolve(Chat.backfillDM(want)).then((r) => {
        _dmBackfilled = want;
        for (const m of ((r && r.messages) || [])) _dmMessages = _dmFoldMessage(_dmMessages, m, DM_MSG_CAP);
        renderDMPanel();
      }, () => {});
    } catch (e) {}
  }

  function _dmRedactionArrived(redactedId) {
    if (!redactedId) return;
    _dmMessages = _dmFoldMessage(_dmMessages, { id: redactedId, redact: true }, DM_MSG_CAP);
    renderDMPanel();
  }

  // The row changes when the deletion comes back from the server, not now.
  async function _deleteDMMessage(eventId) {
    if (!eventId) return;
    let res;
    try { res = await Chat.dmRedact(eventId); }
    catch (e) { res = { ok: false }; }
    if (!res || !res.ok) _noteChatOnce("That deletion did not go through.");
    else _noteChatOnce(CHAT_DELETE_NOTE);
  }

  // --- Block-467  Private chats: the open chat
  // Made once when it opens. After that only the list is painted again.
  function _renderDMConvo(box) {
    // The name of the person. The room for the answer can be another one, or there is none.
    let who = "";
    try { who = (Chat.currentDMPerson && Chat.currentDMPerson()) || ""; } catch (e) { who = ""; }
    if (!who) who = (_dmRows.find((r) => r.roomId === (Chat.currentDM && Chat.currentDM())) || {}).userId || "";
    if (!_dmConvo || _dmConvo.box !== box || _dmConvo.who !== who) { _leaveDMConvo(); _buildDMConvo(box, who); }
    const c = _dmConvo, unsent = _dmUnsent[c.key];
    if (unsent) { delete _dmUnsent[c.key]; H.bringBack(c.input, unsent.text); c.note.textContent = unsent.why; }
    _paintDMConvo();
  }

  // A text that came back and still stands there is kept for the next time that this chat opens.
  function _leaveDMConvo() {
    const c = _dmConvo;
    _dmConvo = null;
    if (c && c.input._back && String(c.input.value || "").startsWith(c.input._back)) _dmUnsent[c.key] = { text: c.input.value, why: c.note.textContent };
  }

  function _buildDMConvo(box, who) {
    H.clear(box);
    try { box.classList.add("dm-convo"); } catch (e) {}
    const back = H.el("button", { class: "mini", text: "← Conversations", onclick: () => {
      try { Chat.closeDM(); } catch (e) {}
      _dmView = "list"; _dmMessages = []; _leaveDMConvo(); renderDMPanel();
    } });
    box.appendChild(H.el("div", { class: "dm-head" }, [back, H.el("span", { class: "dm-title", text: H.shortName(who) })]));
    const top = H.el("div", { class: "dm-convo-top" });
    const msgs = H.el("div", { class: "dm-msgs chat-messages" });
    const note = H.el("div", { class: "dm-note muted" });
    const input = H.el("input", { class: "dm-input chat-input", type: "text", placeholder: "Message…" });
    let key = who;
    try { key = MiddleLayer.me() + " " + who; } catch (e) {}
    const doSend = async () => {
      const text = input.value;
      if (!text || !text.trim()) return;
      input.value = ""; input._back = "";
      note.textContent = "";
      try { input.focus(); } catch (e) {}
      let res = { ok: false, reason: "send-failed" };
      // A new chat can take a few seconds before it is ready.
      const slow = setTimeout(() => { note.textContent = "Sending…"; }, DM_SLOW_MS);
      try { res = await Chat.sendDM(text); } catch (e) { res = { ok: false, reason: "send-failed" }; }
      clearTimeout(slow);
      if (res.ok) { if (note.textContent === "Sending…") note.textContent = ""; return; }
      const why = res.reason === "too-long"
        ? "Too long — " + res.count + "/" + res.max + " characters. Shorten it to send."
        : res.reason === "no-crypto"
        ? "Secure chat is offline — the message was not sent."
        : "That didn't send. Try again.";
      // Is another chat open by now, or the list? Then the text waits until this one is open again, only in the memory of this page.
      const c = _dmConvo;
      if (!c || c.who !== who) { const old = _dmUnsent[key]; _dmUnsent[key] = { text: (old ? old.text + " " : "") + text, why }; return; }
      H.bringBack(c.input, text);
      c.note.textContent = why;
    };
    input.onkeydown = (e) => { if (e.key === "Enter") doSend(); };
    box.appendChild(top);
    box.appendChild(msgs);
    box.appendChild(note);
    box.appendChild(H.el("div", { class: "dm-input-row chat-input-row" },
      [input, H.el("button", { text: "Send", onclick: doSend })]));
    _dmConvo = { box, who, key, top, msgs, note, input, painted: false };
  }

  function _paintDMConvo() {
    const c = _dmConvo;
    if (!c) return;
    const msgs = c.msgs;
    const ctl = _liveScroll(msgs, { onLive: () => { try { Chat.dmCaughtUp(); } catch (e) {} }, onState: (lv) => { try { Chat.setDMLive(lv); } catch (e) {} } });
    if (c.painted) ctl.sync();
    const newest = _dmMessages.length ? _dmMessages[_dmMessages.length - 1].id : null;
    const was = c.newestId ? _dmMessages.findIndex((x) => x.id === c.newestId) : -1;
    // What came at the end since the last time, for the bar.
    const added = (c.painted && was >= 0) ? _dmMessages.slice(was + 1).map((x) => ({ key: x.id, mention: false })) : [];
    c.newestId = newest;
    H.clear(c.top);
    let roomless = false;
    try { roomless = !!(Chat.currentDM && !Chat.currentDM()); } catch (e) { roomless = false; }
    if (roomless) c.top.appendChild(H.el("p", { class: "muted dm-earlier-note", text: "There is no room with them any more \u2014 your first message starts a new one." }));
    if (_dmMessages.length >= _dmBackfilled) {
      c.top.appendChild(H.el("p", { class: "muted dm-earlier-note",
        text: "Showing the most recent " + _dmBackfilled + " messages. Earlier ones are not loaded." }));
      c.top.appendChild(H.el("button", { class: "mini", text: "Load earlier messages",
        onclick: () => _loadEarlierDM() }));
    }
    H.clear(msgs);
    for (const m of _dmMessages) {
      if (m.failed) continue;
      // In private chats you delete only your own.
      msgs.appendChild(_chatRow(msgs, m, { rowClass: "chat-msg dm-msg", onDelete: _deleteDMMessage, ownOnly: true }));
    }
    const first = !c.painted;
    c.painted = true;
    if (first) ctl.goLive(); else ctl.settle(added);
  }

  function _wireDMPanel() {
    if (typeof Chat === "undefined" || !Chat.onDMMessage) return;
    Chat.onDMRedaction(_dmRedactionArrived);
    Chat.onDMMessage((id, sender, body, failed, ts, roomId, tooLong) => {
      _dmMessages = _dmFoldMessage(_dmMessages, { id, sender, body, failed, ts, tooLong }, DM_MSG_CAP);
      if (_dmShown() && _dmView === "convo") renderDMPanel();
    });
    if (Chat.onDMNotify) Chat.onDMNotify(() => { _dmChime(); });
    Chat.onDMChange(() => {
      _renderDMBadge();
      if (_dmShown()) renderDMPanel();
    });
  }

  // --- Block-468  Room chat: numbers, and what we hold
  // One store for each Matrix room that a message came from. Another chat on the screen only shows another store:
  // none is thrown away while you are here, because chat is saved nowhere.
  // Rules:    Rule-014  A chat opens with its last 20 messages
  const CHAT_DOM_CAP = 600;   // rows on the screen, at most, while you follow the end
  const CHAT_BOTTOM_SLOP = 48;
  const CHAT_BACKFILL = 20;   // messages that a chat opens with
  const CHAT_HISTORY_WINDOW = 200;   // looked for in the newest 200 events, so everyone gets the same ones
  const CHAT_IMG_LRU = 30;   // pictures that stay loaded
  const FEED_IN_CHAT_LIMIT = CHAT_DOM_CAP;
  const UTD_TEXT = "Couldn't decrypt this message";
  const REDACTED_TEXT = "Message deleted";
  const ALL_HELD = Object.freeze({ ts: -Infinity, key: "" });

  function _newChatModel() {
    return {
      bufs: Object.create(null),
      views: Object.create(null),   // Matrix room -> { anchor: oldest row to show, pending, backfilled }
      activeId: null,
      paintedId: null,
      feedFromTs: null,   // room news from after this moment. null: none yet
      feed: [],
      gen: 0,   // one higher: build every row again
      started: false,
      io: null, imgLRU: [],
    };
  }
  function _chatModel(box) {
    // It hangs on the box, and every room gets a new box. So nothing of the last room can come back.
    if (!box._chat) box._chat = _newChatModel();
    return box._chat;
  }
  function _bufFor(model, channelId) {
    if (!model.bufs[channelId]) model.bufs[channelId] = ChatBuffer.create();
    return model.bufs[channelId];
  }
  function _viewFor(model, channelId) {
    if (!model.views[channelId]) model.views[channelId] = { anchor: null, pending: false, backfilled: false };
    return model.views[channelId];
  }
  function _resolveTiers() {
    let r = null;
    try { r = Room.chatTiers(); } catch (e) { r = null; }
    return r || { tiers: [], activeTier: null, activeId: null };
  }
  // A kind without a choice of its own is shown.
  function _feedShown(type) {
    let dflt = true;
    try {
      const k = (Room.FEED_KINDS && Room.FEED_KINDS[type]) || (Chat.EVENT_KINDS && Chat.EVENT_KINDS[type]);
      if (k && k.shownByDefault === false) dflt = false;
    } catch (e) {}
    try { return ChatPrefs.feedShown(type, dflt) !== false; } catch (e) { return dflt; }
  }

  // --- Block-469  Names of chats and settings
  // The one list with the names of settings, for the settings screen and for the list of who may change what. Never
  // write such a name somewhere else.
  function _chatTierName(tier) {
    // Only for the screen. The words on the left are used in Matrix, never change them. Keep the list inside: a test
    // runs this function on its own.
    const LABELS = {
      uncategorized: "All",
      guest: "Guest+",
      staff: "Staff",
      presence: "Present",
    };
    return LABELS[tier] || String(tier || "");
  }

  function _settingDisplayName(key) {
    const NAMES = {
      // The list of who may change what shows only the name. So each name says what it is about, also on its own.
      vis: "Who can join", chat: "Main chat is for", bg: "Background",
      minDjRank: "Who can DJ", songServices: "Song services", repeatCooldownMs: "Song can replay after",
      maxLen: "Longest a song can play", minLen: "Shortest a song can count as",
      minGate: "Every song plays at least", graceMs: "End songs early by", presendMs: "Wait before posting next song",
      vouchJitter: "Wait between each rank\u2019s turn",
      skipRoads: "Skip a song that won\u2019t play when",
      skipBlockedForSome: "Skip songs blocked for some people", skipBlockedForSomeRoads: "Skip a song blocked for some people when",
      botBlockedWarn: "Bot warns about blocked songs", botBlockedSkip: "Bot skips blocked songs",
      botBlockedStrike: "Bot strikes blocked songs", botBlockedFixMs: "Bot strikes a blocked song after",
      botBlockedRoads: "Bot skips or strikes a blocked song when",
      botPingMs: "DJ presence: time to answer",
      botQueueRemove: "DJ presence: remove from the queue when away", botQueueWarn: "DJ presence: warn first",
      botQueueThanks: "DJ presence: thank on return", botQueueAnnounce: "DJ presence: announce removal",
      botPresenceRemove: "Room presence: remove from the presence chat when away",
      botPresenceWarn: "Room presence: warn first",
      botPresencePingMs: "Room presence: time to answer",
      botPresenceThanks: "Room presence: thank on return",
      botPresenceAnnounce: "Room presence: announce removal",
      botAfkMs: "Room presence: away after", botPresenceChat: "Room presence: chat counts",
      activityPresence: "Room presence: actions that count",
      queueIdleMs: "DJ presence: away after", botQueueChat: "DJ presence: chat counts",
      activityQueue: "DJ presence: actions that count",
      checkpointCooldownMs: "Time between room summaries", checkpointEvery: "Summary every \u2026 actions",
      vouchTable: "Backups before an event is safe", receiptsPerMessage: "Backups sent with each message",
      checkpointTable: "Summaries to stand in for the owner", checkpointRankOffsetMs: "Extra wait per rank below owner",
      selfWitnessCheckpoint: "Allow solo summaries",
      repSummaryMs: "REP summary every", repSelfVotes: "Self-votes count in REP", repSelfSaves: "Self-saves count",
      repCountryOwnRank: "Who can set their own country", repCountryOthersRank: "Who can set someone else\u2019s country",
      repUnrankedCountries: "Include unranked people\u2019s countries",
      historySize: "History size", historySummaryEvery: "Songs per summary",
    };
    // No name? Then the key shows, so you see that something is missing.
    return NAMES[key] || String(key || "");
  }

  // --- Block-470  The chat button and its menu
  // Room says which chats there are and which one is open. The dot on the button is for the other chats: purple when
  // you were mentioned, or else orange.

  // Without a screen, so a test can read what a dot says.
  function _chatTierLabel(res, unreadFor, mentionFor) {
    const r = res || {};
    const tiers = Array.isArray(r.tiers) ? r.tiers : [];
    const unread = (typeof unreadFor === "function") ? unreadFor : (() => false);
    const mentioned = (typeof mentionFor === "function") ? mentionFor : (() => false);
    const rows = tiers.map((t) => ({
        tier: t.tier,
        main: !!t.main,
        active: t.tier === r.activeTier,
        unread: !!unread(t.tier),
        mentioned: !!mentioned(t.tier),
        label: _chatTierName(t.tier),
        letter: String(_chatTierName(t.tier) || "?").charAt(0).toUpperCase(),
      }));
    const others = rows.filter((x) => !x.active);
    const dot = others.some((x) => x.mentioned) ? "mentioned" : (others.some((x) => x.unread) ? "unread" : null);
    return { tiers: rows, dot: dot };
  }

  function _tierForChannel(roomId) {
    if (!roomId) return null;
    let res;
    try { res = Room.chatTiers(); } catch (e) { return null; }
    const hit = (res && res.tiers || []).find((t) => t.id === roomId);
    return hit ? hit.tier : null;
  }

  function _renderChatPicker() {
    const host = refs.chatPick;
    if (!host) return;
    let res;
    try { res = Room.chatTiers(); } catch (e) { return; }
    const lab = _chatTierLabel(res, (t) => { try { return ChatPrefs.tierUnread(t); } catch (e) { return false; } },
                                    (t) => { try { return !!ChatPrefs.tierMentioned(t); } catch (e) { return false; } });
    const cur = lab.tiers.filter((t) => t.active)[0] || null;
    const open = !!host._open;
    let locked = false;
    try { locked = _chatLocked(); } catch (e) { locked = false; }
    let go = true;
    try { go = ChatPrefs.goToPresent() !== false; } catch (e) { go = true; }
    if (refs.chatInput) refs.chatInput.placeholder = cur ? "Message " + cur.label + "\u2026" : "Message\u2026";
    // What the button and the menu show. The same as last time? Then build nothing: else a click lands on a button that
    // is gone. Something new in here? Add it to this list.
    const record = (g) => JSON.stringify([cur ? [cur.letter, cur.label] : null, lab.dot, locked, open,
      open ? lab.tiers.map((t) => [t.tier, t.label, t.active, t.main, t.mentioned, t.unread]) : null, open ? g : null]);
    if (host._drawn === record(go) && host.firstChild && !host._focusTier) {
      try { _renderLevelDots(); } catch (e) {}
      return;
    }
    host._drawn = record(go);
    let focusTier = host._focusTier || null;
    host._focusTier = null;
    try {
      const a = (typeof document !== "undefined") ? document.activeElement : null;
      if (!focusTier && a && a.dataset && a.dataset.tier && host.contains && host.contains(a)) focusTier = a.dataset.tier;
    } catch (e) {}
    H.clear(host);
    const btn = H.el("button", { class: "chat-pick-btn" + (lab.dot ? " " + lab.dot : "") + (locked ? " locked" : "") + (open ? " open" : ""),
      type: "button", text: cur ? cur.letter : "\u2013", title: cur ? "Chat: " + cur.label : "No chat yet",
      "aria-label": "Choose a chat" + (cur ? " \u2014 now " + cur.label : ""), "aria-haspopup": "true", "aria-expanded": open ? "true" : "false" });
    btn.onclick = () => { host._open = !host._open; if (host._open && cur) host._focusTier = cur.tier; _renderChatPicker(); };
    host.appendChild(btn);
    if (open) {
      const menu = H.el("div", { class: "chat-pick-menu", role: "menu" });
      for (const t of lab.tiers) {
        const item = H.el("button", { class: "chat-pick-item" + (t.active ? " active" : "") + (t.mentioned ? " mentioned" : (t.unread ? " unread" : "")),
          type: "button", role: "menuitem", text: t.label, "aria-current": t.active ? "true" : "false",
          title: t.main ? "The room's main chat" : "" },
          t.main ? [H.el("span", { class: "chat-tier-main", text: "\u2713", "aria-label": "main" })] : null);
        item.dataset.tier = t.tier;
        item.onclick = () => { host._open = false; _selectChatTier(t.tier); };
        menu.appendChild(item);
        if (focusTier === t.tier) host._focusEl = item;
      }
      const goBox = H.el("input", { type: "checkbox" });
      goBox.checked = go;
      // The box draws its own tick, so note that too.
      goBox.onchange = () => { try { ChatPrefs.setGoToPresent(!!goBox.checked); } catch (e) {} host._drawn = record(!!goBox.checked); };
      menu.appendChild(H.el("label", { class: "chat-pick-go" }, [goBox, H.el("span", { text: "Go to Present when it opens" })]));
      host.appendChild(menu);
    }
    try { if (host._focusEl && host._focusEl.focus) host._focusEl.focus(); } catch (e) {}
    host._focusEl = null;
    // Last, when the buttons are ready. Once this was done halfway, and 1,149 buttons stood in a row.
    try { _renderLevelDots(); } catch (e) {}
  }
  // Closed without a choice. The typing lock stays.
  function _closeChatPicker() {
    const host = refs.chatPick;
    if (!host || !host._open) return;
    host._open = false;
    _renderChatPicker();
  }
  let _pickerWired = false;
  function _wireChatPicker() {
    if (_pickerWired || typeof document === "undefined" || typeof document.addEventListener !== "function") return;
    _pickerWired = true;
    document.addEventListener("pointerdown", (e) => {
      const host = refs.chatPick;
      if (!host || !host._open) return;
      if (e && e.target && host.contains && host.contains(e.target)) return;
      _closeChatPicker();
    }, true);
    document.addEventListener("keydown", (e) => {
      const host = refs.chatPick;
      if (!e || e.key !== "Escape" || !host || !host._open) return;
      _closeChatPicker();
      try { if (host.firstChild && host.firstChild.focus) host.firstChild.focus(); } catch (x) {}
    });
  }

  // --- Block-471  Typing lock, and going to another chat
  // The chat on the screen can change by itself: you lost a chat, Present opens, the owner picks another main chat.
  // Is there unsent text then? Sending is locked and the text stays, until you pick a chat in the menu, also the same one.
  // So nobody writes in a chat that they did not choose. Decided by the owner.
  function _chatLocked() { const b = refs.chatBox; return !!(b && b._chat && b._chat.locked); }
  function _draftHeld() { return !!(refs.chatInput && String(refs.chatInput.value || "").trim()); }
  function _setChatLock(m, on) {
    m.locked = !!on;
    if (on) { try { if (refs.chatInput && typeof refs.chatInput.blur === "function") refs.chatInput.blur(); } catch (e) {} }
    _applySendState();
  }
  // For a text that comes back while another chat is on the screen: it was not written for that one.
  function _lockChat() { const box = refs.chatBox; if (box) { _setChatLock(_chatModel(box), true); _renderChatPicker(); } }
  // The last chat you could read is gone. Not the same as "still connecting": then you can type.
  function _chatGone() { try { return !!(Room.chatTiers() || {}).chatGone; } catch (e) { return false; } }
  function _applySendState() {
    const gone = _chatGone();
    try {
      if (refs.chatInput) {
        if (gone && !refs.chatInput.disabled && typeof refs.chatInput.blur === "function") refs.chatInput.blur();
        refs.chatInput.disabled = gone;
      }
    } catch (e) {}
    try { if (refs.chatSend) refs.chatSend.disabled = gone || _chatLocked(); } catch (e) {}
  }

  // The only way out of the typing lock.
  function _selectChatTier(tier) {
    const box = refs.chatBox;
    let res;
    try { res = Room.selectChatTier(tier); } catch (e) { return; }
    if (!box) return;
    const m = _chatModel(box);
    m.activeId = (res && res.activeId) || null;
    if (m.locked) _setChatLock(m, false);
    try {
      const buf = m.activeId ? m.bufs[m.activeId] : null;
      const ids = buf ? buf.ids() : [];
      const newest = ids.length ? (buf.get(ids[ids.length - 1]) || {}).ts : 0;
      if (newest && res.activeTier && _chatIsLive() && m.paintedId === m.activeId) ChatPrefs.tierMarkRead(res.activeTier, newest);
    } catch (e) {}
    _paint(box);
    _renderChatPicker();
  }

  // --- Block-472  Follow or read
  // live: at the end, and new messages keep you there. Not live: you scrolled up, nothing moves you, and a bar says how
  // many messages wait below. For room chats and private chats.
  function _liveScroll(box, hooks) {
    if (!box) return null;
    if (box._live) return box._live;
    const SLOP = 24, BAR = 36;   // how far from the end still counts as the end, and the height of the bar
    // pending: messages not seen yet, and if they mention you. seen: where the box was.
    const st = { live: true, top: 0, seen: 0, pending: new Map() };
    const call = (k, a) => { try { if (hooks && typeof hooks[k] === "function") hooks[k](a); } catch (e) {} };
    const holder = H.el("div", { class: "chat-live-bar" });
    const btn = H.el("button", { class: "chat-live-btn", type: "button" });
    holder.appendChild(btn);
    if (box.parentNode && box.parentNode.insertBefore) box.parentNode.insertBefore(holder, box.nextSibling || null);
    // A hidden box has no size and forgets its place. Never decide anything from it.
    const shown = () => box.clientHeight > 0;
    const atEnd = () => box.scrollHeight - box.scrollTop - box.clientHeight <= SLOP;
    const toEnd = () => { box.scrollTop = box.scrollHeight; st.seen = box.scrollTop; };
    const setLive = (v) => { if (st.live !== v) { st.live = v; call("onState", v); } };
    const caughtUp = () => { st.pending.clear(); call("onLive"); };
    const rowFor = (k) => {
      const kids = box.children || [];
      for (let i = kids.length - 1; i >= 0; i--) { const c = kids[i]; if (c && c.dataset && c.dataset.key === k) return c; }
      return null;
    };
    const view = () => { const r = box.getBoundingClientRect(); return { top: r.top, bottom: r.bottom - (st.live ? 0 : BAR) }; };
    const look = () => {
      if (!shown() || !st.pending.size || !box.getBoundingClientRect) return;
      const v = view();
      for (const [k, men] of Array.from(st.pending)) {
        const el = rowFor(k), b = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
        // Seen is: completely on the screen, and not under the bar.
        if (b && b.top >= v.top - 1 && b.bottom <= v.bottom + 1) { st.pending.delete(k); if (men) call("onSeen", k); }
      }
    };
    const draw = () => {
      let n = 0, men = false;
      if (!st.live) {
        const v = shown() && box.getBoundingClientRect ? view() : null;
        for (const [k, m] of st.pending) {
          const el = v ? rowFor(k) : null, b = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
          if (!b || b.bottom > v.bottom + 1) { n++; if (m) men = true; }
        }
      }
      btn.textContent = n > 0 ? "\u2193 " + n + " new" + (men ? " \u00b7 you were mentioned" : (n === 1 ? " message" : " messages")) : "\u2193 Back to live";
      holder.className = "chat-live-bar" + (st.live ? "" : " show") + (men ? " mention" : "");
    };
    const api = {
      // Before each redraw. The scroll event can come later than the next message.
      sync() { if (!shown()) return; if (atEnd()) { const was = st.live; setLive(true); if (!was || st.pending.size) caughtUp(); } else { setLive(false); st.top = box.scrollTop; } },
      isLive: () => st.live,
      settle(added) {
        const list = added || [];
        if (st.live) { if (shown()) toEnd(); }
        else for (const a of list) st.pending.set(a.key, !!a.mention);
        look(); draw();
      },
      goLive() { setLive(true); toEnd(); caughtUp(); draw(); },
      save() { return { live: st.live, top: st.top, pending: Array.from(st.pending) }; },
      load(s0) {
        setLive(s0 ? !!s0.live : true); st.top = s0 ? s0.top : 0; st.pending = new Map(s0 && s0.pending ? s0.pending : []);
        if (shown()) { if (st.live) { toEnd(); caughtUp(); } else box.scrollTop = st.top; }
        look(); draw();
      },
    };
    box.addEventListener("scroll", () => {
      if (!shown()) return;
      if (atEnd()) { const was = st.live; setLive(true); if (!was || st.pending.size) caughtUp(); }
      // A picture loaded and the chat got longer. That is not scrolling up.
      else if (st.live && box.scrollTop >= st.seen) toEnd();
      else { setLive(false); st.top = box.scrollTop; }
      st.seen = box.scrollTop;
      look(); draw();
    });
    btn.onclick = () => api.goLive();
    // The same, for browsers that send no scroll event. "load" does not go up, so catch it on the way down.
    box.addEventListener("load", (e) => {
      if (!st.live || !shown() || !e || !e.target || e.target.tagName !== "IMG") return;
      toEnd(); look(); draw();
    }, true);
    if (typeof ResizeObserver === "function") new ResizeObserver(() => {
      if (!shown()) return;
      if (st.live) { toEnd(); caughtUp(); } else if (Math.abs(box.scrollTop - st.top) > 1) box.scrollTop = st.top;
      look(); draw();
    }).observe(box);
    box._live = api; call("onState", true); draw();
    return api;
  }

  // --- Block-473  A chat was read
  // Rules:    Rule-095  Read means: on the screen and at the end
  function _chatCaughtUp(box) {
    try {
      const m = box._chat, r = _resolveTiers(), buf = m && m.activeId ? m.bufs[m.activeId] : null, ids = buf ? buf.ids() : [];
      const newest = ids.length ? ((buf.get(ids[ids.length - 1]) || {}).ts || 0) : 0;
      if (newest && r.activeTier) ChatPrefs.tierMarkRead(r.activeTier, newest);
    } catch (e) {}
    try { _renderChatPicker(); _renderLevelDotsNow(); } catch (e) {}
  }
  function _chatMentionSeen(box, key) {
    try {
      const m = box._chat, r = _resolveTiers(), buf = m && m.activeId ? m.bufs[m.activeId] : null, rec = buf ? buf.get(key) : null;
      if (rec && r.activeTier) ChatPrefs.tierMentionSeen(r.activeTier, rec.ts);
    } catch (e) {}
    try { _renderChatPicker(); _renderLevelDotsNow(); } catch (e) {}
  }
  const _chatIsLive = () => !!(refs.chatBox && refs.chatBox._live && refs.chatBox._live.isLive());
  function _chatAtBottom(box) { return (box.scrollHeight - box.scrollTop - box.clientHeight) <= CHAT_BOTTOM_SLOP; }
  function _eidSel(id) { return '[data-eid="' + (typeof CSS !== "undefined" && CSS.escape ? CSS.escape(id) : id) + '"]'; }

  // --- Block-474  What stands in a message
  // Pictures load when they come near the screen. The site of a picture or a link does not get to know where you came
  // from.
  function _chatObserver(box) {
    const st = _chatModel(box);
    if (st.io || typeof IntersectionObserver === "undefined") return st.io;
    st.io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const img = e.target;
        const src = img.dataset ? img.dataset.src : null;
        if (!src) continue;
        if (img.getAttribute("src") !== src) img.setAttribute("src", src);
        const id = img.dataset ? img.dataset.eid : null;
        if (!id) continue;
        const i = st.imgLRU.indexOf(id);
        if (i >= 0) st.imgLRU.splice(i, 1);
        st.imgLRU.push(id);
        while (st.imgLRU.length > CHAT_IMG_LRU) {
          const oldId = st.imgLRU.shift();
          const node = box.querySelector('img' + _eidSel(oldId));
          if (node) node.removeAttribute("src");
        }
      }
    }, { root: box, rootMargin: "200px 0px" });
    return st.io;
  }

  // Only as text, never as HTML: here comes what other people wrote.
  function _chatContent(box, record) {
    if (record.failed) return document.createTextNode(" " + UTD_TEXT);
    if (record.redacted) {
      const t = document.createElement("span");
      t.className = "chat-redacted";
      t.textContent = " " + REDACTED_TEXT;
      return t;
    }
    // Only private chats come here. In the room chat it is a line of news, that can be switched on.
    if (record.tooLong) {
      const t = document.createElement("span");
      t.className = "chat-redacted";
      t.textContent = " Message too long to show";
      return t;
    }
    const c = ChatBuffer.classify(record.body, ChatPrefs.classifyOpts());
    if (c.kind === "image" && c.src) {
      const img = document.createElement("img");
      img.className = "chat-img";
      img.alt = c.src;
      img.title = c.src;
      img.setAttribute("referrerpolicy", "no-referrer");
      img.style.maxWidth = "240px";
      img.style.maxHeight = "240px";
      img.style.borderRadius = "6px";
      img.style.display = "block";
      img.style.marginTop = "3px";
      if (record.id) img.dataset.eid = record.id;
      img.dataset.src = c.src;
      const io = _chatObserver(box);
      if (io) io.observe(img); else img.setAttribute("src", c.src);
      return img;
    }
    const parts = (c.kind === "text" && Array.isArray(c.parts)) ? c.parts : [{ text: String(record.body == null ? "" : record.body) }];
    if (!parts.some((p) => p.href)) return _textWithLongRuns(" " + parts.map((p) => p.text).join(""));
    const span = document.createElement("span");
    span.appendChild(document.createTextNode(" "));
    for (const p of parts) {
      if (!p.href) { span.appendChild(_textWithLongRuns(p.text)); continue; }
      const a = document.createElement("a");
      a.className = "chat-link";
      a.textContent = p.text;
      a.href = p.href;
      a.target = "_blank";
      a.rel = "noopener noreferrer nofollow";
      a.setAttribute("referrerpolicy", "no-referrer");
      span.appendChild(a);
    }
    return span;
  }

  const LONG_RUN = 30;
  // A long piece without a space may break anywhere. Normal words are never cut.
  function _textWithLongRuns(text) {
    if (!new RegExp("\\S{" + LONG_RUN + ",}").test(text)) return document.createTextNode(text);
    const span = document.createElement("span");
    for (const part of text.split(/(\s+)/)) {
      if (!part) continue;
      if (part.length >= LONG_RUN && !/\s/.test(part)) {
        const run = document.createElement("span");
        run.className = "chat-long";
        run.textContent = part;
        span.appendChild(run);
      } else {
        span.appendChild(document.createTextNode(part));
      }
    }
    return span;
  }

  // --- Block-475  One message row
  // For the room chat and for private chats. The end of the row keeps its place free, so showing the age and the cross
  // moves nothing.
  // Rules:    Rule-063  A person opens the same card everywhere
  // Lessons:  Lesson-016  A person not found looks like the lowest rank
  function _chatRow(box, record, opts) {
    const o = opts || {};
    // Someone who is not in the list of people gets the lowest rank here. So the card can offer too much. Room looks at
    // both ranks again before it kicks or bans.
    const level = H._rosterLevel(record.sender);
    const color = H.rankColor(level);
    const senderEl = H.el("span", { class: "sender", text: H.shortName(record.sender) });
    senderEl.style.color = color;
    Roster._wireCardTrigger(senderEl, record.sender, level);
    const av = H.avatarEl(record.sender, 20);
    av.dataset.avatarFor = record.sender;
    let me = null;
    try { me = MiddleLayer.me(); } catch (e) { me = null; }
    let pinged = false;
    try { pinged = !record.redacted && record.sender !== me && Chat.mentions(record.body, me); } catch (e) { pinged = false; }
    const avBox = H.el("span", { class: "chat-av" }, [av]);
    Roster._wireCardTrigger(avBox, record.sender, level);
    if (H.rankRing) H.rankRing(avBox, record.sender);
    const msg = H.el("div", { class: (o.rowClass || "chat-msg") + (pinged ? " chat-mention" : "") }, [avBox]);
    const body = H.el("div", { class: "chat-body" }, [senderEl, _chatContent(box, record)]);
    msg.appendChild(body);
    if (record.id) msg.dataset.eid = record.id;
    const ago = H.el("span", { class: "chat-ago" });
    const meta = H.el("span", { class: "chat-meta" }, [ago]);
    body.appendChild(meta);
    let del = null;
    const mayDel = () => !!(record.id && !record.redacted &&
      (_isOwnMessage(record.sender) || (!o.ownOnly && _mayDeleteOthers(record.sender))));
    // Again each time you look: the row stays when ranks change.
    const syncDel = () => {
      const may = mayDel();
      if (may && !del) {
        del = H.el("button", { class: "chat-del", text: "×", title: "Delete this message" });
        del.onclick = () => (o.onDelete || _deleteChatMessage)(record.id, record.sender);
        meta.appendChild(del);
      } else if (!may && del) {
        del.remove();
        del = null;
      }
    };
    const look = () => {
      let t = "";
      try { t = (typeof Panels !== "undefined" && Panels.agoFromServer && typeof record.ts === "number") ? (Panels.agoFromServer(record.ts) || "") : ""; }
      catch (e) { t = ""; }
      // From the clock of the server, now. A saved age would become wrong.
      ago.textContent = t;
      syncDel();
    };
    msg.onmouseenter = look;
    msg.onclick = (e) => {
      const t = e && e.target;
      if (t && t.closest && t.closest("button, a, .sender, .uc-trigger, img")) return;
      look();
      msg.classList.toggle("shown");
    };
    syncDel();
    return msg;
  }

  function _isOwnMessage(sender) {
    if (!sender) return false;
    let me = null;
    try { me = MiddleLayer.me(); } catch (e) { me = null; }
    return !!me && sender === me;
  }
  function _mayDeleteOthers(sender) {
    try { return !!Actions.describe("chat.redact", { userId: sender }).enabled; }
    catch (e) { return false; }
  }

  // --- Block-476  Delete a message
  // Deleting is a request. Who was offline or made a copy can still have the text. So never promise more.
  const CHAT_DELETE_NOTE = "Deleted for everyone still connected. Copies already saved elsewhere " +
    "are beyond reach.";

  async function _deleteChatMessage(eventId, sender) {
    if (!eventId) return;
    const own = _isOwnMessage(sender);
    let res;
    try {
      const args = { eventId: eventId, userId: sender };
      res = own ? await Actions.perform("chat.redact.own", args) : await Actions.perform("chat.redact", args);
    }
    catch (e) { res = { ok: false, reason: "redact-failed" }; }
    if (res && res.ok) {
      // The row changes when the deletion comes back. Else a deletion that failed would look good, only here.
      _noteChatOnce(CHAT_DELETE_NOTE);
      return;
    }
    _noteChatOnce(res && res.reason === "forbidden"
      ? "The server refused that deletion."
      : "That deletion did not go through.");
  }

  // --- Block-477  Notes over the chat
  // stay: true as long as it stands there. once: a result, gone after four seconds. slow: Matrix makes us wait, orange.
  // once goes before slow, and slow before stay.
  const NOTE_ONCE_MS = 4000, NOTE_FADE_MS = 500;
  function _noteState() {
    const n = refs.chatNote;
    if (!n) return null;
    if (!n._note) n._note = { stay: "", long: false, once: "", slow: "", fading: false, t1: null, t2: null };
    return n._note;
  }
  function _noteDraw() {
    const n = refs.chatNote, st = _noteState();
    if (!n || !st) return;
    const text = st.once || st.slow || st.stay || "";
    n.textContent = text;
    try {
      n.classList.toggle("show", !!text); n.classList.toggle("fading", !!(st.once && st.fading));
      n.classList.toggle("slow", !st.once && !!st.slow);
    } catch (e) {}
  }
  function _noteChatStay(text) { const st = _noteState(); if (!st) return; st.stay = text || ""; st.long = false; _noteDraw(); }
  function _noteChatOnce(text) {
    const st = _noteState();
    if (!st) return;
    try { clearTimeout(st.t1); clearTimeout(st.t2); } catch (e) {}
    st.once = text || ""; st.fading = false;
    _noteDraw();
    if (!st.once) return;
    st.t1 = setTimeout(() => {
      st.fading = true; _noteDraw();
      st.t2 = setTimeout(() => { st.once = ""; st.fading = false; _noteDraw(); }, NOTE_FADE_MS);
    }, NOTE_ONCE_MS);
  }
  function _noteTooLong(count, max, fromSend) {
    const st = _noteState();
    if (!st) return;
    // The counter of the text box calls this too, so the note goes when the text fits.
    const n = Number(count) || 0, cap = Number(max) || 0;
    if (!fromSend && !st.long) return;
    if (cap && n <= cap) { if (st.long) _noteChatStay(""); return; }
    st.stay = "Too long \u2014 " + n + "/" + cap + " characters. Shorten it to send."; st.long = true;
    _noteDraw();
  }
  function _noteChatSent() { _noteChatStay(""); }
  // Right after joining a new room the chat can come a moment later than the rest.
  const CHAT_CONNECTING_NOTE = "Chat is still connecting — your message is kept here. Send it again in a moment.";
  function _noteChatConnecting() { _noteChatStay(CHAT_CONNECTING_NOTE); }
  function _noteSlow() {
    const st = _noteState();
    if (!st) return;
    let c = null;
    try { c = (typeof MatrixStatus !== "undefined" && MatrixStatus.state) ? MatrixStatus.state().chat : null; } catch (e) { c = null; }
    const text = c ? "Matrix is slowing your messages and actions \u2014 yours sends in " + c.secs + " s." : "";
    if (text === st.slow) return;
    st.slow = text;
    _noteDraw();
  }
  try { if (typeof MatrixStatus !== "undefined" && MatrixStatus.onChange) MatrixStatus.onChange(_noteSlow); } catch (e) {}

  // --- Block-478  A row of room news
  function _feedRowText(row) {
    const r = row || {};
    return { who: r.sender ? H.shortName(r.sender) : "somebody", verb: r.verb || "did something" };
  }
  function _feedRow(row) {
    const t = _feedRowText(row);
    // No colour here: the page makes it grey. With the colour of the rank it looks like a message.
    const whoEl = H.el("span", { class: "sender", text: t.who });
    if (row.sender) Roster._wireCardTrigger(whoEl, row.sender);
    const n = H.el("div", { class: "chat-feed" + (row && row.moderation ? " chat-feed-mod" : "") },
                   [whoEl, H.el("span", { class: "chat-feed-verb", text: " " + t.verb })]);
    n.dataset.fid = row.eventId;
    return n;
  }

  // --- Block-479  Sounds
  // Made here, nothing is downloaded. Mentions and private messages each have a switch, a volume and a pause.
  const CHIME_GAP_MS = 3000;   // at most one sound in three seconds
  const CHIME_PEAK = 0.3;
  let _audioCtx = null;
  // A browser plays nothing before the first click or key.
  function _audio() {
    if (_audioCtx) { try { if (_audioCtx.state === "suspended") _audioCtx.resume(); } catch (e) {} return _audioCtx; }
    if (typeof AudioContext === "undefined") return null;
    try { _audioCtx = new AudioContext(); } catch (e) { _audioCtx = null; }
    return _audioCtx;
  }
  function _chime(ctx, volumePct) {
    const peak = CHIME_PEAK * volumePct / 100, t0 = ctx.currentTime;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(peak, t0 + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.6);
    g.connect(ctx.destination);
    for (const [freq, at] of [[880, 0], [1318.5, 0.12]]) {
      const o = ctx.createOscillator();
      o.type = "sine";
      o.frequency.setValueAtTime(freq, t0 + at);
      o.connect(g);
      o.start(t0 + at);
      o.stop(t0 + 0.62);
    }
  }
  function _mentionChime(m) {
    let on = true, vol = 33;
    try { on = ChatPrefs.mentionSound() !== false; vol = ChatPrefs.mentionVolume(); } catch (e) {}
    if (!on || !(vol > 0)) return false;
    const now = Date.now();
    if (m && m.lastChimeAt && now - m.lastChimeAt < CHIME_GAP_MS) return false;
    const ctx = _audio();
    if (!ctx) return false;
    if (m) m.lastChimeAt = now;
    try { _chime(ctx, vol); } catch (e) { return false; }
    return true;
  }
  let _lastDMChimeAt = 0;
  function _dmChime() {
    let on = true, vol = 33;
    try { on = ChatPrefs.dmSound() !== false; vol = ChatPrefs.dmVolume(); } catch (e) {}
    if (!on || !(vol > 0)) return false;
    const now = Date.now();
    if (_lastDMChimeAt && now - _lastDMChimeAt < CHIME_GAP_MS) return false;
    const ctx = _audio();
    if (!ctx) return false;
    _lastDMChimeAt = now;
    try { _chime(ctx, vol); } catch (e) { return false; }
    return true;
  }
  function _resetDMChimeGap() { _lastDMChimeAt = 0; }
  function previewChime(kind) {
    let vol = 33;
    try { vol = (kind === "dm") ? ChatPrefs.dmVolume() : ChatPrefs.mentionVolume(); } catch (e) {}
    const ctx = _audio();
    if (ctx && vol > 0) { try { _chime(ctx, vol); } catch (e) {} }
  }
  function _armAudio() {
    if (typeof document === "undefined" || !document.addEventListener) return;
    const arm = () => { _audio(); document.removeEventListener("pointerdown", arm); document.removeEventListener("keydown", arm); };
    document.addEventListener("pointerdown", arm);
    document.addEventListener("keydown", arm);
  }

  // --- Block-480  The alarm of the bot
  // A hidden tab can be put to sleep, and then the room of the bot stands still. This rings until someone looks at the
  // tab. BotRuntime.alarmNow decides, here we only play.
  const ALARM_TITLE = "\u23F0 The bot fell asleep \u2014 open this tab";
  const ALARM_LOOP_S = 2.4;
  const ALARM_NOTES = [[1318.5, 0], [880, 0.16], [1318.5, 0.6], [880, 0.76]];   // falls, where a mention goes up
  const _alarm = { buf: null, src: null, gain: null, flash: null, title: null, banner: null, wired: false, ctxs: [], state: "",
    pressed: false };
  function _alarmBuffer(ctx) {
    const rate = ctx.sampleRate || 44100, n = Math.round(ALARM_LOOP_S * rate);
    const buf = ctx.createBuffer(1, n, rate), d = buf.getChannelData(0);
    const len = Math.round(0.6 * rate);
    for (const [f, at] of ALARM_NOTES) {
      const i0 = Math.round(at * rate);
      for (let i = 0; i < len && i0 + i < n; i++) {
        const t = i / rate;
        const env = t < 0.015 ? t / 0.015 : Math.exp(-(t - 0.015) * 9);
        d[i0 + i] += env * Math.sin(2 * Math.PI * f * t);
      }
    }
    return buf;
  }
  function _alarmSoundOn(ctx, vol) {
    const peak = CHIME_PEAK * vol / 100;
    if (_alarm.src) { _alarm.gain.gain.value = peak; return true; }
    if (!_alarm.buf || _alarm.buf.sampleRate !== (ctx.sampleRate || 44100)) _alarm.buf = _alarmBuffer(ctx);
    const g = ctx.createGain();
    g.gain.value = peak;
    g.connect(ctx.destination);
    const src = ctx.createBufferSource();
    src.buffer = _alarm.buf;
    // It repeats inside the sound itself. A timer of the page is slow in a hidden tab, just when this must ring.
    src.loop = true;
    src.connect(g);
    src.start();
    _alarm.src = src; _alarm.gain = g;
    return true;
  }
  function _alarmSoundOff() {
    if (!_alarm.src) return;
    try { _alarm.src.stop(); } catch (e) {}
    try { _alarm.src.disconnect(); _alarm.gain.disconnect(); } catch (e) {}
    _alarm.src = null; _alarm.gain = null;
  }
  // When there can be no sound.
  function _alarmFlashOn() {
    if (_alarm.flash !== null || typeof document === "undefined") return;
    _alarm.title = document.title;
    let on = true;
    document.title = ALARM_TITLE;
    _alarm.flash = setInterval(() => { on = !on; try { document.title = on ? ALARM_TITLE : _alarm.title; } catch (e) {} }, 1000);
  }
  function _alarmFlashOff() {
    if (_alarm.flash === null) return;
    try { clearInterval(_alarm.flash); } catch (e) {}
    _alarm.flash = null;
    try { document.title = _alarm.title; } catch (e) {}
  }
  function _alarmBanner(show) {
    if (!show && !_alarm.banner) return;
    if (!_alarm.banner) {
      if (typeof document === "undefined" || !document.body || !document.body.appendChild) return;
      _alarm.banner = H.el("div", { class: "bot-alarm-banner" }, [
        H.el("div", { text: "The bot's alarm needs one click" }),
        H.el("div", { class: "bot-alarm-why",
          text: "Browsers only let a tab play sound after you click it once. Without that click, the alarm can't wake the bot." }),
        H.el("button", { class: "bot-alarm-arm", type: "button", text: "Arm the alarm", onclick: _alarmPress }),
      ]);
      document.body.appendChild(_alarm.banner);
    }
    _alarm.banner.style.display = show ? "" : "none";
  }
  // Only the button of this window counts. A click somewhere else is only for the sounds of the chat.
  function _alarmArmed() { return _alarm.pressed === true && !!(_audioCtx && _audioCtx.state === "running"); }
  function _alarmPress() {
    _alarm.pressed = true;
    _alarmHook(_audio());
    alarmUpdate();
  }
  function _alarmSay(state, m) {
    if (_alarm.state === state) return;
    _alarm.state = state;
    try { if (typeof Logger !== "undefined" && Logger.info) Logger.info("Bot alarm: " + m); } catch (e) {}
  }
  // Everything that can change something calls this. It never starts the sound system: only a click may.
  function alarmUpdate() {
    let mode = "asleep", vol = 33, bot = false, slept = false;
    try { mode = ChatPrefs.botAlarm(); vol = ChatPrefs.botAlarmVolume(); } catch (e) {}
    try { bot = typeof BotRuntime !== "undefined" && !!BotRuntime.actingAsBot && BotRuntime.actingAsBot() === true; } catch (e) { bot = false; }
    const inView = !(typeof document !== "undefined" && document.visibilityState === "hidden");
    try { slept = bot && BotRuntime.alarmSlept() === true; } catch (e) { slept = false; }
    // Someone looks at the tab: this sleep is over.
    if (slept && inView) { try { BotRuntime.alarmWoken(); } catch (e) {} slept = false; }
    let d = null;
    try { d = BotRuntime.alarmNow({ mode: mode, bot: bot, slept: slept, inView: inView, armed: _alarmArmed() }); } catch (e) { d = null; }
    d = d || {};
    let sounding = false;
    if (d.sound) { try { sounding = _alarmSoundOn(_audioCtx, vol); } catch (e) { sounding = false; } }
    if (!sounding) _alarmSoundOff();
    if (d.flash || (d.sound && !sounding)) _alarmFlashOn(); else _alarmFlashOff();
    _alarmBanner(!!d.banner);
    if (sounding) _alarmSay("sound", mode === "always" ? "ringing (always on)" : "ringing — this tab slept while hidden; it stops when the tab is shown");
    else if (_alarm.flash !== null) _alarmSay("flash", "sound cannot play here — the tab title flashes instead");
    else if (_alarm.state) _alarmSay("", "stopped");
  }
  function _alarmHook(ctx) {
    if (!ctx || _alarm.ctxs.indexOf(ctx) >= 0 || typeof ctx.addEventListener !== "function") return;
    _alarm.ctxs.push(ctx);
    try { ctx.addEventListener("statechange", alarmUpdate); } catch (e) {}
  }
  function _wireAlarm() {
    if (_alarm.wired) return;
    _alarm.wired = true;
    if (typeof document !== "undefined" && document.addEventListener) {
      document.addEventListener("visibilitychange", alarmUpdate);
    }
    try { ChatPrefs.onChange(alarmUpdate); } catch (e) {}
    try { if (typeof BotRuntime !== "undefined" && BotRuntime.onAlarmChange) BotRuntime.onAlarmChange(alarmUpdate); } catch (e) {}
    alarmUpdate();
  }
  function previewAlarm() {
    let vol = 33;
    try { vol = ChatPrefs.botAlarmVolume(); } catch (e) {}
    const ctx = _audio();
    _alarmHook(ctx);
    if (ctx && !_alarm.src) {
      try {
        if (!_alarm.buf || _alarm.buf.sampleRate !== (ctx.sampleRate || 44100)) _alarm.buf = _alarmBuffer(ctx);
        const g = ctx.createGain();
        g.gain.value = CHIME_PEAK * vol / 100;
        g.connect(ctx.destination);
        const src = ctx.createBufferSource();
        src.buffer = _alarm.buf;
        src.connect(g);
        src.start();
      } catch (e) {}
    }
    alarmUpdate();
  }

  // --- Block-481  The mention button
  function _mentionInsert(value, start, end, id) {
    const v = String(value == null ? "" : value);
    const a = Math.max(0, Math.min(v.length, Number(start) || 0));
    const b = Math.max(a, Math.min(v.length, (typeof end === "number") ? end : a));
    const left = v.slice(0, a), right = v.slice(b);
    const pre = (left && !/\s$/.test(left)) ? " " : "";
    const post = /^\s/.test(right) ? "" : " ";
    return { value: left + pre + id + post + right, caret: (left + pre + id).length + 1 };
  }
  function insertMention(userId) {
    if (!userId || !refs.chatInput) return;
    try { H.setRightTab("chat"); } catch (e) {}
    try { if (H._relockAllPanels) H._relockAllPanels(); } catch (e) {}
    try { if (typeof QueuePanels !== "undefined" && QueuePanels.renderRightPanel) QueuePanels.renderRightPanel(); } catch (e) {}
    const inp = refs.chatInput;
    const a = (typeof inp.selectionStart === "number") ? inp.selectionStart : String(inp.value || "").length;
    const b = (typeof inp.selectionEnd === "number") ? inp.selectionEnd : a;
    const r = _mentionInsert(inp.value, a, b, userId);
    inp.value = r.value;
    try { inp.focus(); inp.setSelectionRange(r.caret, r.caret); } catch (e) {}
    try { if (inp.oninput) inp.oninput(); } catch (e) {}
  }

  // --- Block-482  Dots on tabs and pane buttons
  // A button has a dot when something new came below it since you last saw that button. Opening it clears only that
  // one. Orange: new chat. Purple: for you.
  const _seenAt = { social: 0, chat: 0, dm: 0 };   // server times, only in memory
  function _onScreen(tab) {
    let pane = true, cur = "chat";
    try { if (typeof H.paneShown === "function") pane = !!H.paneShown("social"); } catch (e) { pane = true; }
    try { if (typeof H.rightTab === "function") cur = H.rightTab(); } catch (e) { cur = "chat"; }
    return pane && cur === tab;
  }
  // Looks useless, but keep it. Drawing dots can mark a chat as read, and that can ask for the dots again. That froze
  // the app once.
  let _drawingDots = false;
  function _renderLevelDots() {
    if (_drawingDots) return;
    _drawingDots = true;
    try { _renderLevelDotsNow(); } finally { _drawingDots = false; }
  }
  function _renderLevelDotsNow() {
    let pane = true;
    try { if (typeof H.paneShown === "function") pane = !!H.paneShown("social"); } catch (e) { pane = true; }
    const vChat = _onScreen("chat"), vDM = _onScreen("dm");
    if (vChat && refs.chatBox && refs.chatBox._chat) {
      const m = refs.chatBox._chat, r = _resolveTiers();
      const buf = m.activeId ? m.bufs[m.activeId] : null, ids = buf ? buf.ids() : [];
      const newest = ids.length ? ((buf.get(ids[ids.length - 1]) || {}).ts || 0) : 0;
      // On the screen and at the end: read.
      if (newest && r.activeTier && _chatIsLive()) { try { ChatPrefs.tierMarkRead(r.activeTier, newest); } catch (e) {} }
    }
    try { if (Chat.setDMVisible) Chat.setDMVisible(vDM && _dmView === "convo"); } catch (e) {}
    let tiers = [];
    try { tiers = ChatPrefs.tierList() || []; } catch (e) { tiers = []; }
    let chatNew = 0, chatMention = 0;
    for (const t of tiers) {
      if (t.lastTs > t.readTs) chatNew = Math.max(chatNew, t.lastTs);
      if ((t.mentionTs || 0) > t.readTs) chatMention = Math.max(chatMention, t.mentionTs);
    }
    let dmNew = 0;
    try { for (const c of (Chat.conversations() || [])) if (c.unread) dmNew = Math.max(dmNew, c.lastTs || 0, 1); } catch (e) { dmNew = 0; }
    if (pane) _seenAt.social = Math.max(_seenAt.social, chatNew, chatMention, dmNew);
    if (vChat) _seenAt.chat = Math.max(_seenAt.chat, chatNew, chatMention);
    if (vDM) _seenAt.dm = Math.max(_seenAt.dm, dmNew);
    const set = (n, c, on) => { try { if (n && n.classList) n.classList.toggle(c, !!on); } catch (e) {} };
    set(refs.tabChat, "unread", chatNew > _seenAt.chat);
    set(refs.tabChat, "mentioned", chatMention > _seenAt.chat);
    set(refs.tabDM, "mentioned", dmNew > _seenAt.dm);
    let social = null;
    try { social = refs.paneNav ? Array.from(refs.paneNav.children).find((b) => b.dataset && b.dataset.pane === "social") : null; } catch (e) { social = null; }
    set(social, "unread", chatNew > _seenAt.social);
    set(social, "mentioned", chatMention > _seenAt.social || dmNew > _seenAt.social);
  }

  // --- Block-483  Draw the chat box
  // Work out all rows, and make the box the same: rows that stay are kept, so pictures do not load again. A new message
  // and another chat are the same step.
  function _tooLongRow(rec) {
    const whoEl = H.el("span", { class: "sender", text: rec.sender ? H.shortName(rec.sender) : "somebody" });
    if (rec.sender) Roster._wireCardTrigger(whoEl, rec.sender);
    let verb = "sent a message that was too long to show";
    try { verb = Chat.EVENT_KINDS[Chat.TOO_LONG].verb || verb; } catch (e) {}
    const n = H.el("div", { class: "chat-feed" }, [whoEl, H.el("span", { class: "chat-feed-verb", text: " " + verb })]);
    if (rec.id) n.dataset.eid = rec.id;
    return n;
  }

  // Did this row change since it was made?
  function _sigOf(item, gen) {
    if (item.kind === "feed") return "f" + gen;
    if (item.kind === "long") return "l" + gen;
    const r = item.rec || {};
    return "m" + gen + (r.redacted ? "|R|" : "|-|") + r.body;
  }
  function _rowFor(box, item, sig) {
    const n = item.kind === "feed" ? _feedRow(item.row) : (item.kind === "long" ? _tooLongRow(item.rec) : _chatRow(box, item.rec));
    n.dataset.key = item.key;
    n.dataset.sig = sig;
    return n;
  }
  function _releaseRow(m, n) {
    if (!n) return;
    const walk = (x) => {
      if (!x || !x.children) return;
      if (x.tagName === "IMG" || x.tag === "img") {
        try { if (m.io) m.io.unobserve(x); } catch (e) {}
        const id = x.dataset ? x.dataset.eid : null;
        if (id) { const i = m.imgLRU.indexOf(id); if (i >= 0) m.imgLRU.splice(i, 1); }
      }
      for (const c of Array.from(x.children)) walk(c);
    };
    walk(n);
  }
  function _reconcile(box, m, items, stick) {
    const want = new Set(items.map((it) => it.key));
    // Keep the reader in place: find the first row that stays.
    let refKey = null, refTop = 0;
    const beforeTop = box.scrollTop;
    if (!stick) {
      for (const n of Array.from(box.children)) {
        const k = n.dataset ? n.dataset.key : null;
        if (k && want.has(k)) { refKey = k; refTop = n.offsetTop; break; }
      }
    }
    const have = Object.create(null);
    for (const n of Array.from(box.children)) {
      const k = n.dataset ? n.dataset.key : null;
      if (!k || !want.has(k)) { _releaseRow(m, n); n.remove(); continue; }
      have[k] = n;
    }
    const placed = Object.create(null);
    let i = 0;
    for (const it of items) {
      const sig = _sigOf(it, m.gen);
      let n = have[it.key];
      if (n && n.dataset.sig !== sig) {
        const fresh = _rowFor(box, it, sig);
        n.replaceWith(fresh);
        _releaseRow(m, n);
        n = fresh;
      } else if (!n) {
        n = _rowFor(box, it, sig);
      }
      const at = box.children[i] || null;
      if (at !== n) box.insertBefore(n, at);
      placed[it.key] = n;
      i++;
    }
    if (stick) box.scrollTop = box.scrollHeight;
    else if (refKey && placed[refKey]) box.scrollTop = beforeTop + (placed[refKey].offsetTop - refTop);
  }

  function _paint(box) {
    if (!box) return;
    const m = _chatModel(box);
    const id = m.activeId;
    const prevId = m.paintedId;
    const fresh = prevId !== id;
    const ctl = _liveScroll(box, { onLive: () => _chatCaughtUp(box), onSeen: (k) => _chatMentionSeen(box, k) });
    if (fresh && prevId && m.views[prevId]) m.views[prevId].place = ctl.save();
    m.paintedId = id;
    if (!id) return;
    const v = _viewFor(m, id);
    if (!fresh) ctl.sync();
    const stick = fresh ? (!v.place || v.place.live) : ctl.isLive();
    let showLong = false;
    try { showLong = _feedShown(Chat.TOO_LONG); } catch (e) { showLong = false; }
    // Not loaded yet? Show only the last few, or everything that happens to come in first is drawn.
    const opts = () => ({ anchor: v.anchor || (v.backfilled ? ALL_HELD : null), tail: CHAT_BACKFILL,
                          feedFromTs: m.feedFromTs, showFeed: _feedShown, showLong: showLong });
    let res = ChatBuffer.view(_bufFor(m, id), m.feed, opts());
    // Too many rows while you follow the end: the oldest go.
    if (stick && res.items.length > CHAT_DOM_CAP) {
      const first = res.items[res.items.length - CHAT_DOM_CAP];
      v.anchor = { ts: first.ts, key: first.key };
      res = ChatBuffer.view(_bufFor(m, id), m.feed, opts());
    }
    const msgs = res.items.filter((it) => it.kind !== "feed");
    const at = v.lastKey ? msgs.findIndex((it) => it.key === v.lastKey) : -1;
    let me = null; try { me = MiddleLayer.me(); } catch (e) { me = null; }
    const added = at >= 0 ? msgs.slice(at + 1).map((it) => {
      let men = false; try { men = !!me && it.rec && it.rec.sender !== me && Chat.mentions(it.rec.body, me); } catch (e) { men = false; }
      return { key: it.key, mention: men };
    }) : [];
    v.lastKey = msgs.length ? msgs[msgs.length - 1].key : v.lastKey;
    _reconcile(box, m, res.items, stick);
    if (fresh) { ctl.load(v.place || null); if (added.length) ctl.settle(added); } else ctl.settle(added);
  }

  // --- Block-484  Room news, and draw all again
  // Read again each time. News can also go away: when the room later refuses that act.
  function _readFeed(m) {
    if (m.feedFromTs === null) return [];
    let f = null;
    try { f = Room.recentEvents({ limit: FEED_IN_CHAT_LIMIT, since: m.feedFromTs }); } catch (e) { f = null; }
    return (f && Array.isArray(f.rows)) ? f.rows : [];
  }
  // The tab Feed starts at the same moment.
  function feedSince() {
    if (!refs.chatBox) return null;
    const m = _chatModel(refs.chatBox);
    return (m && typeof m.feedFromTs === "number") ? m.feedFromTs : null;
  }
  function renderChat(box) {
    box = box || refs.chatBox;
    if (!box) return;
    const m = _chatModel(box);
    m.feed = _readFeed(m);
    _paint(box);
  }

  // How chat looks was changed, so every row is made new.
  function _repaintChat(box) {
    box = box || refs.chatBox;
    if (!box) return;
    const m = _chatModel(box);
    m.gen++;
    m.imgLRU = [];
    renderChat(box);
  }

  // --- Block-485  A message or a deletion comes in
  // Rules:    Rule-014  A chat opens with its last 20 messages
  //           Rule-095  Read means: on the screen and at the end
  function addChatMessage(id, sender, body, failed, ts, roomId, tooLong) {
    const box = refs.chatBox || document.getElementById("chat-messages");
    if (!box) return;
    if (typeof roomId !== "string" || !roomId) return;   // we do not know from which room: never show it under another one
    // Present holds nothing from before you had it, by whatever way it comes in.
    let floor = null;
    try { floor = (typeof Room.chatFloor === "function") ? Room.chatFloor(roomId) : null; } catch (e) { floor = null; }
    if (typeof floor === "number" && !((Number(ts) || 0) > floor)) return;
    const m = _chatModel(box);
    const res = _bufFor(m, roomId).upsert(id, sender, body, failed, ts, false, tooLong);
    if (res.type === "noop") return;

    const tier = _tierForChannel(roomId);
    const lv = _viewFor(m, roomId);
    // Old messages that load are not new. A message that was too long lights no dot.
    const live = !lv.pending && (Number(ts) || 0) > (lv.liveFrom || 0);
    const onScreen = roomId === m.activeId && _onScreen("chat");
    if (tier && !failed && !tooLong && live) {
      try {
        // Also for the chat that you see: this makes its row, and without that row it never gets a dot.
        ChatPrefs.tierTouch(tier, ts);
        if (onScreen && _chatIsLive()) ChatPrefs.tierMarkRead(tier, ts);
      } catch (e) {}
      let me = null;
      try { me = MiddleLayer.me(); } catch (e) { me = null; }
      let pinged = false;
      try { pinged = !!me && sender !== me && Chat.mentions(body, me); } catch (e) { pinged = false; }
      if (pinged) {
        try {
          ChatPrefs.tierMention(tier, ts);
          if (onScreen && _chatIsLive()) ChatPrefs.tierMarkRead(tier, ts);
        } catch (e) {}
        const v = _viewFor(m, roomId);
        if (res.type === "insert" && v.backfilled && !v.pending && (Number(ts) || 0) > (v.liveFrom || 0)) _mentionChime(m);
      }
      _renderChatPicker();
    }
    if (roomId === m.activeId) _paint(box);
  }

  function removeChatMessage(redactedId, roomId) {
    const box = refs.chatBox || document.getElementById("chat-messages");
    if (!box || !redactedId || typeof roomId !== "string" || !roomId) return;
    const m = _chatModel(box);
    // Not _bufFor: a deletion may not make a store.
    const buf = m.bufs[roomId];
    if (!buf || !buf.redact(redactedId)) return;
    if (roomId === m.activeId) _paint(box);
  }

  function _ensureChatScrollWired(box) {
    if (!box || box.dataset.scrollWired) return;
    box.dataset.scrollWired = "1";
    box.addEventListener("scroll", () => {
      if (_chatAtBottom(box)) { if (box.children.length > CHAT_DOM_CAP) _paint(box); }
    });
  }

  // --- Block-486  Load the last messages
  // Rules:    Rule-014  A chat opens with its last 20 messages
  async function _backfillOne(box, channelId) {
    const m = _chatModel(box);
    const v = _viewFor(m, channelId);
    const opened = Object.create(null);
    try {
      let res = null;
      try { res = await Chat.backfillRecent(CHAT_BACKFILL, channelId, { window: CHAT_HISTORY_WINDOW }); } catch (e) { res = null; }
      const older = ((res && res.messages) || []).filter((x) => x && !x.failed);
      for (const x of older) if (x.id) opened[x.id] = true;
      _bufFor(m, channelId).prependOlder(older);
    } finally {
      v.pending = false;
      v.backfilled = true;
      const buf = _bufFor(m, channelId);
      // What is newer than this is live.
      v.liveFrom = buf.ids().reduce((mx, k) => Math.max(mx, (buf.get(k) || {}).ts || 0), 0);
      // The chat starts at the oldest message that this reading gave, not at the oldest that we hold. Other parts load
      // older
      // messages meanwhile, and they would show up in between.
      let first = null;
      for (const k of buf.ids()) { if (opened[k]) { const r = buf.get(k); first = { ts: r.ts, key: k }; break; } }
      if (!first) {
        let s = null;
        try { s = (typeof Room.chatOpenedAt === "function") ? Room.chatOpenedAt(channelId) : null; } catch (e) { s = null; }
        if (typeof s !== "number" && typeof m.feedFromTs === "number" && m.feedFromTs > 0) s = m.feedFromTs;
        if (typeof s === "number") first = { ts: s, key: "\uffff" };
      }
      v.anchor = first || ALL_HELD;
      if (channelId === m.activeId) _paint(box);
    }
  }
  function _backfillMissing(box, res) {
    const m = _chatModel(box);
    const jobs = [];
    for (const t of ((res && res.tiers) || [])) {
      if (!t || typeof t.id !== "string" || !t.id) continue;
      const v = _viewFor(m, t.id);
      if (v.backfilled || v.pending) continue;
      if (t.pastMessages === false) { v.backfilled = true; v.anchor = ALL_HELD; v.liveFrom = 0; continue; }   // Present looks back at nothing
      v.pending = true;
      jobs.push(_backfillOne(box, t.id));
    }
    return Promise.all(jobs);
  }

  // --- Block-487  Start the chat of a room
  async function startChat(box) {
    box = box || refs.chatBox;
    if (!box) return;
    const m = _chatModel(box);
    if (m.started) return;
    m.started = true;
    _ensureChatScrollWired(box);
    _armAudio();
    _wireAlarm();
    // Room chats begin without dots. Private chats keep theirs.
    try { ChatPrefs.tierClear(); } catch (e) {}
    _seenAt.social = 0; _seenAt.chat = 0;
    const r = _resolveTiers();
    m.activeId = r.activeId || null;
    let f = null;
    try { f = Room.recentEvents({ limit: 1 }); } catch (e) { f = null; }
    // Room news only from now on.
    m.feedFromTs = (f && typeof f.newestTs === "number" && isFinite(f.newestTs)) ? f.newestTs : 0;
    m.feed = [];
    _wireChatPicker();
    _applySendState();
    _paint(box);
    _renderChatPicker();
    await _backfillMissing(box, r);
  }

  // The chats changed, or the main chat. A chat that is new gets its last messages.
  function syncChatTier(box) {
    box = box || refs.chatBox;
    if (!box) return;
    const m = _chatModel(box);
    const r = _resolveTiers();
    const was = m.activeId;
    m.activeId = r.activeId || null;
    // Nobody picked this chat, and there is text in the box: lock it.
    if (m.started && was && m.activeId !== was && _draftHeld()) _setChatLock(m, true);
    const st = _noteState();
    if (m.activeId && st && st.stay === CHAT_CONNECTING_NOTE) _noteChatStay("");
    if (m.started) _backfillMissing(box, r);
    _applySendState();
    _paint(box);
    _renderChatPicker();
  }

  return {
    _onStarPress, _onVotePress, _starBtn, _voteBtn, _syncNpButtons, _npReactRecord,
    renderDMPanel, _dmResetToList, _openDMFromAction, _wireDMPanel, _renderDMBadge,
    openLobbyDM, closeLobbyDM, lobbyDMOpen,
    reflectDoor,
    _settingDisplayName, _renderChatPicker, _closeChatPicker, removeChatMessage, _repaintChat,
    addChatMessage, startChat, renderChat, syncChatTier, _chatRow, feedSince, _feedRow,
    _noteChatStay, _noteChatOnce, _noteTooLong, _noteChatSent, _noteChatConnecting,
    chatLocked: _chatLocked, lockChat: _lockChat,
    chatGone: _chatGone,
    insertMention, _mentionInsert, previewChime, _resetDMChimeGap, _renderLevelDots,
    alarmUpdate, previewAlarm,
  };
})();
