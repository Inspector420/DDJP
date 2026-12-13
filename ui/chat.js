// ui/chat.js
// CHAT · REACTIONS · THE DM PANEL · THE TIER STRIP · DELETING A MESSAGE — extracted from
// ui/interface.js at ddjp_392 as the sixth of the ten files `MODULES.md` §The app layers records.
//
// ── THIS CLUSTER TOOK THE HOLE ui/roster.js LEFT ─────────────────────────────────────────────
// `THE DM PANEL` sat in the MIDDLE of `JOIN BUTTON, ROSTER, UPGRADE` — a banner span that was
// otherwise the roster's. At ddjp_391 the roster was cut out around it, from the front and from
// the back, and the DM panel was left in place with no banner of its own. It comes here, because
// **a DM is a chat surface**: it shares `ChatBuffer`'s transition rules rather than copying them,
// which is the eighth signature's worked instance — `_dmFoldMessage` claiming *same rule as
// ChatBuffer* and then implementing it again.
//
// Assigned by the DOM surface it owns, not by enclosure (`MODULES.md` §The app layers). Enclosure would have sent
// it to ui/roster.js for the accident of where it sits.
//
// ── `rightTab` IS OWNED BY ui/shell.js AND WRITTEN HERE ─────────────────────────────────────
// Two writes in this file, the rest there. **The setter goes where the value is owned**, so it is
// published through `UIBase.host` and this file calls `H.setRightTab()`. Worth noting that the
// roster measurement flagged `rightTab` as a HALT candidate and re-measuring on the corrected
// regions cleared it — the write was always this cluster's, sitting inside the DM hole.
//
// Depends on: UIBase, Interface (via UIBase.host), Chat, ChatBuffer, ChatPrefs, Room,
// Actions, Reactions, Queue, QueuePanels, PlaylistPanels, Panels, Roster; BotRuntime and Logger (the bot's wake-up alarm, J68)

const ChatPanels = (() => {

  const { refs } = UIBase;
  const H = UIBase.host;

  // ────────────────────────────────────────────────────────────────────────────────────────
  // ══ REACTIONS
  //
  // Save and upvote, and their latched state.
  // ────────────────────────────────────────────────────────────────────────────────────────

  // After any add/vote, refresh BOTH surfaces the affordances live on: the player bar
  // (persistent refs, updated in place) and the room-queue now-playing row (rebuilt).
  function _reflectReactions() {
    _syncNpButtons();
    QueuePanels.roomEvent("reactions");   // redraws the room queue only if its ★/▲ now read differently (J130)
  }
  // WHAT ★ AND ▲ SHOW ON NOW PLAYING, AS A RECORD (J130): the room queue's record of what it drew carries it, so a reaction
  // that changes them redraws the box and one that does not, nothing. Read as `_starBtn` and `_voteBtn` below read it.
  function _npReactRecord() {
    const R = (typeof Reactions !== "undefined") ? Reactions : null;
    const sc = _npCount("save"), vc = _npCount("vote");
    return [!!(R && R.hasSaved && R.hasSaved()), !!(R && R.hasVoted && R.hasVoted()), sc.n, sc.adjusted, vc.n, vc.adjusted];
  }
  // ★ press: capture the play-instance + song NOW (the picker is async and the song may
  // advance), open the same add-to-playlist picker History's ＋ uses, and only on a real
  // add emit ddjp.dj.save + latch the star lit for this instance. Cancelling saves nothing.
  // One-way: no-op once already saved this instance.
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
  // ▲ press: emit ddjp.dj.vote for the current instance + latch. One-way (no un-vote).
  async function _onVotePress() {
    if (typeof Reactions === "undefined" || !Reactions.vote) return;
    if (Reactions.hasVoted && Reactions.hasVoted()) return;
    try { await Actions.perform("react.vote"); } catch (e) { return; }
    _reflectReactions();
  }
  // ★ button for a row (the room-queue now-playing row). Reflects Reactions.hasSaved():
  // ☆ outline when not yet saved this instance, ★ filled once saved. Acts on the current
  // song, so no songKey arg — it reads now-playing itself.
  // `{ empty: true }` — THE EMPTY PLAY ROW'S (the owner's, `main/04-features.md` §DJ rotation; ui/queue.js): the same button,
  // disabled, its glyph and no count beside it, and no handler, so a click does nothing. Without it, as before: the playing
  // row's. The Player's own ★ and ▲ are not built here (ui/shell.js, kept in step by `_syncNpButtons`).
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
  // ▲ upvote button for a row. Reflects Reactions.hasVoted(). `{ empty: true }` as `_starBtn`'s.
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
  // The derived vote/save count for the now-playing song (from the reducer's counts map),
  // plus whether it was owner-adjusted. { n, adjusted }. 0 when nothing is playing / uncounted.
  function _npCount(kind) {
    const np = (typeof Queue !== "undefined" && Queue.getNowPlaying) ? Queue.getNowPlaying() : null;
    if (!np || !np.song || !np.song.songKey) return { n: 0, adjusted: false };
    const st = (typeof Queue !== "undefined" && Queue.getState) ? Queue.getState() : null;
    // KEYED ON THE PLAYING, not the song. Two plays of one track are two different moments in the
    // room and carry their own figures — which is also what makes the ★/▲ affordance agree with
    // the number beside it, since the affordance was always keyed on the instance.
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
  // Keep the player-bar ★/▲ buttons in step with the current now-playing song: reflect
  // its latched add/vote state (from Reactions), and disable both when nothing is playing.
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


  // ---------------------------------------------------------------------------
  // A list of recent conversations, scrollable, each opening into a one-to-one
  // chat, with an incoming message raising a notification in the panel itself.
  //
  // ── THE PANEL DECIDES NOTHING, AND THE FEATURE IS WHY ────────────────────────
  // Every row comes from `Chat.conversations()` and every unread mark comes from
  // the same row's own flag. There is no rank here, no `Capabilities` call, and no
  // second copy of "is this conversation unread" — the read marker lives in
  // `ChatPrefs` beside the index it marks, so the badge and the row can never
  // disagree. Sending is `Chat.sendDM`, which returns the same `{ok, reason}`
  // status room chat does, so a refusal renders instead of vanishing.
  //
  // ── WHAT IS PERSISTED, AND WHAT IS NOT ───────────────────────────────────────
  // The message list rendered here is RAM only, exactly like room chat: reload and
  // it is gone, and one capped backfill per conversation, plus "Load earlier
  // messages" when asked, is the whole history
  // policy. What survives a reload is the conversation INDEX — who and when, never
  // what — which is what makes this list non-empty on a second visit. `Clear` drops
  // it. See `core/chatprefs.js`, which holds the reasoning and the cap.
  //
  // ── NOT WINDOWED, DELIBERATELY ───────────────────────────────────────────────
  // `core/windowedlist.js` is the tool for a list that can grow without bound. This
  // one cannot: the index is capped at `ChatPrefs.DM_CAP` (invitation rows are added
  // on top of it), so a plain scrollable container is the honest amount of machinery.
  // The message view is bounded the same way room chat's is.
  // ── AN INBOX DOES NOT REMEMBER WHERE YOU WERE (v274) ──────────────────────────────────────
  // Resuming the last conversation is right for a ROOM — you were doing something there and want
  // it back. It is wrong for an inbox, where the reason to open the tab is almost always to see
  // what has arrived, and landing inside one conversation hides every other one behind a back
  // button. `_dmResetToList()` is called when the tab is shown, so the view is a property of
  // OPENING the panel rather than of the last thing that happened in it.
  let _dmView = "list";     // "list" | "convo"
  let _dmRows = [];         // the last rendered conversation list (RAM)
  let _dmMessages = [];     // messages of the OPEN conversation (RAM only, capped)
  let _dmNewError = "";     // the last refusal from starting a DM by id, shown not swallowed
  let _dmBackfilled = 0;    // how many messages the last fetch ASKED for — stated, not guessed
  // The OPEN conversation's persistent parts (ddjp_451): built once, then only its list repaints —
  // so the input is never replaced and keeps its focus and whatever was being typed. Null in the list.
  let _dmConvo = null;
  const DM_BACKFILL_STEP = 50;
  const DM_MSG_CAP = 500;

  // Pure: fold one arriving message into the RAM view. Split out and named so the
  // cap and the non-downgrading upsert are reachable by a guard rather than being
  // asserted as source text — the same reason `ChatBuffer`'s helpers are.
  function _dmFoldMessage(list, msg, cap) {
    const max = (typeof cap === "number" && cap > 0) ? cap : DM_MSG_CAP;
    const out = (Array.isArray(list) ? list : []).slice();
    // ── THE TRANSITION RULES ARE `ChatBuffer`'s, NOT A COPY OF THEM (gap 4) ──────────────────
    // This used to say *"Same rule as ChatBuffer"* in a comment and then implement it again — the
    // non-downgrade test, one line, restated. J11 then added a THIRD state (`redacted`, orthogonal
    // to `failed`, admitting real→redacted and refusing redacted→real) to `ChatBuffer` and **the
    // DM path inherited none of it**, because a comment saying "same rule" is not the same rule.
    // That is the duplication category this project has recorded four times, and the guard
    // covering the first copy could not reach the second.
    //
    // So the list is folded THROUGH a real `ChatBuffer` and the rules are read from where they
    // live: a late decryption failure still cannot clobber real text, a redaction is terminal, a
    // tombstone holds no body, and `keepTs` preserves the slot — none of it written here. The
    // buffer is rebuilt per fold, which is O(n) against DM_MSG_CAP and buys one definition.
    const b = ChatBuffer.create();
    for (const m of out) b.upsert(m.id, m.sender, m.body, m.failed, m.ts, m.redacted, m.tooLong);
    if (msg && msg.redact) b.redact(msg.id);
    else if (msg && msg.id) b.upsert(msg.id, msg.sender, msg.body, msg.failed, msg.ts, msg.redacted, msg.tooLong);
    const rows = b.ids().map((i) => b.get(i));
    return rows.length > max ? rows.slice(rows.length - max) : rows;
  }

  // ── THE DM PANEL IN THE LOBBY (J83, the owner's E3) ────────────────────────────────────────────────────────────────
  // DMs are the ACCOUNT's, bound at login, so the same panel is reachable with no room open: the lobby's Messages button
  // mounts it into its own box, and while it is open the panel counts as shown wherever this file asks "is the DM tab in
  // front of the person". Entering a room closes it (`enterMainScreen`), and the room's own DM tab takes over.
  let _dmLobby = false;
  function _dmShown() { return _dmLobby || H.rightTab() === "dm"; }
  function openLobbyDM(host) {
    if (!host) return;
    H.clear(host);
    const box = H.el("div", { class: "dm-box lobby-dm-box" });
    host.appendChild(box);
    refs.dmBox = box;
    _dmLobby = true;
    H.setDmLocked(true);   // the lobby's panel opens locked too (ddjp_635)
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

  // The unread mark on the DM tab and on the lobby's Messages button: a dot, never a count.
  function _renderDMBadge() {
    let n = 0;
    try { n = (typeof Chat !== "undefined" && Chat.dmUnreadCount) ? Chat.dmUnreadCount() : 0; } catch (e) { n = 0; }
    // THE LOBBY'S MESSAGES BUTTON carries the same dot (J83): a DM can arrive with no room open.
    try {
      const lb = (typeof document !== "undefined" && document.getElementById) ? document.getElementById("btn-lobby-dm") : null;
      if (lb && lb.classList) lb.classList.toggle("has-unread", n > 0);
    } catch (e) {}
    if (!refs.tabDM) return;
    // A PURPLE DOT, AND NO COUNT (owner ruling, ddjp_432). Every DM is addressed to you, so an unread one
    // carries the dot a mention carries; `n` is PEOPLE with something unread, however many rooms each has.
    refs.tabDM.textContent = "DMs";
    // Its dot is the LEVEL MODEL's (ddjp_441): purple while a DM is unread and the DMs tab is not in front of you.
    if (typeof _renderLevelDots === "function") { try { _renderLevelDots(); } catch (e) {} }
    void n;
  }

  // ── THE DM LIST'S PIECES (ddjp_433) — extracted and run by the J15 harness beside `renderDMPanel` ───
  // A search matches the full Matrix ID or the short name, any case. A person's REQUEST is a row like any
  // other, saying they want to chat, with Accept and Refuse on each invitation (J81). ONE ANSWER AT A TIME
  // PER INVITE is `Chat`'s rule (`_once` in features/chat.js), and it is the only enforcement: a UI lock here
  // was measured DOMINATED by `Chat`'s rule, so it was deleted. The UI only SHOWS the buttons disabled
  // while an answer is in flight, including across a redraw (`Chat.dmAnswering`).
  function _dmMatches(r, q) {
    const s = String(q || "").trim().toLowerCase();
    if (!s) return true;
    let name = "";
    try { name = String(H.shortName(r.userId || "") || "").toLowerCase(); } catch (e) { name = ""; }
    return String(r.userId || "").toLowerCase().indexOf(s) >= 0 || name.indexOf(s) >= 0;
  }
  // A full Matrix ID that is not already in the list, and is not you: something a chat can be started with.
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
      // An empty list with nothing typed SAYS NOTHING (the owner, ddjp_635): the search box above is the way in.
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

  // ── SUGGESTIONS FROM THE SPACE (owner request, ddjp_435) ────────────────────────────────────────
  // Typing the start of somebody's user name — "@" optional — suggests MEMBERS OF THE CURRENT SPACE,
  // online or not: `MiddleLayer.members()`, the space's joined members with their cleaned display names, the
  // list the People panel uses. A match is the start of the Matrix localpart or of any word in the
  // display name, any case. Never you, never someone already in the list (their row shows instead), and
  // at most fifty (owner request, ddjp_436 — it was eight), shown in a box of their own that scrolls, so a
  // big space can be browsed without burying your conversations. A full ID is the start row's job, not this.
  // The cap lives INSIDE the function so the J15 harness, which extracts functions by name, carries it along.
  function _dmSuggestions(q, rows) {
    const SUGGEST_CAP = 50;
    const raw = String(q || "").trim().toLowerCase();
    if (!raw || /^@[^\s:]+:\S+$/.test(raw)) return [];
    const needle = raw.charAt(0) === "@" ? raw.slice(1) : raw;
    if (!needle) return [];
    let roster = [], me = null;
    try { const ms = MiddleLayer.members(); roster = (ms && ms.people) || []; } catch (e) { roster = []; }   // 765a: the layer's people
    try { me = String(MiddleLayer.me() || "").toLowerCase(); } catch (e) { me = null; }
    const listed = new Set((rows || []).map((r) => String(r.userId || "").toLowerCase()));
    const out = [];
    for (const m of roster) {
      const id = String((m && m.ref) || "").toLowerCase();
      if (!id || id === me || listed.has(id)) continue;
      const local = id.replace(/^@/, "").split(":")[0];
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
  // The row a new chat is started from — the list's own row shape, marked as an action.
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
  // ── ONE DM-PANEL INVITATION (J81) ────────────────────────────────────────────────────────────────────────────────────
  // What the line says comes from the classifier's warning (D5): "just the two of you" only when the server's summary said
  // so; "N people ⚠" when anything shows more than the inviter; otherwise "can't see who else is in it". A warned or
  // unseeable line's Accept asks once more INLINE (never a browser dialog). Accept and Refuse each act on this one room.
  function _dmInviteText(inv) {
    const room = inv.name ? "\u201c" + inv.name + "\u201d" : "a room";
    if (inv.warn === "group") {
      const n = (inv.summary && inv.summary.state === "ok") ? inv.summary.joined : ((inv.people && inv.people.joined) || 0) + Math.max(0, ((inv.people && inv.people.invited) || 0) - 1);
      return "invited you to " + room + " \u2014 " + n + " people \u26a0";
    }
    if (inv.warn === "two") return inv.direct ? "wants to chat" : "invited you to " + room + " \u2014 just the two of you";
    return (inv.direct ? "wants to chat" : "invited you to " + room) + " \u2014 can't see who else is in it";
  }
  // ONE AT A TIME (the owner's rule, `ddjp_689`): a chat invite's Accept and Refuse are a join and a leave, so while another
  // join or leave runs (the transport's door, `Room.doorState`) both are greyed and the line says what they wait for. Each
  // line keeps its own reason too (its own answer running, the confirm open), so the door's never clears it.
  let _dmGated = [];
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
    const g = { line: line, own: false, said: "" };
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
      lock(false);   // NEVER A STUCK BUTTON (ruling 15): the invite stays, and the line says why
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
    try { if (Chat.dmAnswering && Chat.dmAnswering(inv.roomId)) lock(true); } catch (e) {}
    g.apply(door());   // one at a time: greyed now if another join or leave runs
    return line;
  }
  function _dmRowEl(r, box) {
    // ── THE ROOM LIST'S ROW SHAPE, REUSED (v273) ───────────────────────────────────────
    // `.room-item` is the established row: a bordered box with its own frame. Reused rather than invented — but not its
    // background, here: in DMs the row is see-through, the chat box's darkness (the owner's, `ddjp_678`: `.dm-row` in the
    // chat box's rule; its hover a see-through wash), while the room list keeps `.room-item`'s own #222 and hover. THE FULL MATRIX ID IS SHOWN under the short name, because it is the only
    // thing that actually identifies a person — a display name is chosen by them and is not unique.
    const nameEl = H.el("span", { class: "dm-who", text: r.userId ? H.shortName(r.userId) : "someone" });
    const idEl = H.el("span", { class: "dm-full-id", text: r.userId || "" });
    const who = H.el("div", { class: "dm-who-col" }, [nameEl, idEl]);
    // (A request's words are on its own invitation lines below — J81 — so the name column does not repeat them.)
    // `lastTs` is the message's SERVER stamp, so the age is read against the server clock (ddjp_448). It
    // carries the stamp so the age is rewritten IN PLACE while the list is on screen (ddjp_472).
    const when = H.el("span", { class: "dm-when", text: r.lastTs > 0 ? Panels.agoFromServer(r.lastTs) : "" });
    if (r.lastTs > 0) when.dataset.ts = String(r.lastTs);
    const row = H.el("div", { class: "room-item dm-row" + (r.unread ? " unread" : "") }, [
      H.avatarEl(r.userId, 28),
      who,
      when,
    ]);
    if (r.unread) row.appendChild(H.el("span", { class: "dm-dot", text: "●", title: r.request ? "Wants to chat" : "New message" }));
    if (r.request) {
      // ONE LINE PER INVITATION, EACH ANSWERED ON ITS OWN (J81, D9; rulings 15 and 16). The person keeps one row (ddjp_432);
      // one click acts on one room, a line that warns asks once more, and a failure says why and leaves the buttons usable.
      const lines = H.el("div", { class: "dm-request-actions dm-invite-lines" });
      for (const inv of (r.invites || [])) lines.appendChild(_dmInviteLine(inv));
      row.appendChild(lines);
    }
    // ✕ FORGETS THIS CONVERSATION ON THIS DEVICE (the owner, ddjp_635), behind the line's lock: shown only while it is
    // open. A request with no conversation yet has nothing here to forget — Refuse is its answer — so it carries none.
    // The click and the key stop at the ✕, so neither opens the conversation it sits on.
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
    // A request with no conversation yet opens nothing — answering it is the only thing to do with it.
    row.onclick = (r.roomIds && r.roomIds.length && r.roomId) ? () => _openDMConversation(r.roomId) : () => {};
    row.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); row.onclick(); } };
    return row;
  }

  function renderDMPanel() {
    const box = refs.dmBox;
    if (!box) return;
    _renderDMBadge();
    // THE CONVERSATION IS NOT CLEARED HERE (ddjp_451). It builds once and repaints its own list, so a
    // message arriving — every one re-renders this panel — never takes the input away mid-sentence.
    // In the lobby the panel is on screen whenever it is open, so a conversation open there is read (J83).
    if (_dmLobby) { try { if (Chat.setDMVisible) Chat.setDMVisible(_dmView === "convo"); } catch (e) {} }
    if (_dmView === "convo") { _renderDMConvo(box); return; }
    _dmConvo = null;
    try { box.classList.remove("dm-convo"); } catch (e) {}
    H.clear(box);
    // The list's ages are rewritten IN PLACE while it is on screen (ddjp_472) — never by a rebuild, which
    // would lose what is being typed in the new-conversation box.
    try {
      Panels._whileVisible("dm-list", () => (_dmShown() && _dmView === "list" && !!refs.dmBox),
        () => Panels._refreshAges(refs.dmBox, "dm-when"), 30000);
    } catch (e) {}

    let rows = [];
    try { rows = (typeof Chat !== "undefined" && Chat.conversations) ? Chat.conversations() : []; }
    catch (e) { rows = []; }
    _dmRows = rows;

    const head = H.el("div", { class: "dm-head" }, [
      H.el("span", { class: "dm-title", text: "Direct messages" }),
    ]);
    // ── CLEAR LIST AND THE LOCK, SIDE BY SIDE (the owner, ddjp_635) ───────────────────────────────
    // The app's own lock (`_panelLockBtn`, the square every panel uses) with Clear list beside it in the lock's own
    // style and height. Behind it: Clear list, and each conversation's ✕. Both forget on this device only. It opens
    // locked and stays open until clicked, like the playlists lock; leaving the panel locks it again (ui/shell.js).
    // With nothing in the list there is nothing behind it, so neither is drawn.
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

    // NO EARLY RETURN FOR AN EMPTY LIST (ddjp_434): the search box is also how a chat is started, and a
    // person with no conversations yet is exactly who needs it. `_renderDMList` says what to do instead.

    // ── THE SEARCH BOX, THEN ONE ROW PER PERSON (owner rulings, ddjp_433) ──────────────────────────
    // Requests are rows in this list now, in the same shape as a conversation, with Accept and Refuse in
    // the row; the separate "message requests" block is gone. Typing filters the rows only, so the box
    // keeps its focus and text; the text lives on the DM box, so a redraw keeps it and its filter.
    const search = H.el("input", { class: "dm-search", type: "search", placeholder: "Search people by name or Matrix ID" });
    search.value = box._dmQuery || "";
    const list = H.el("div", { class: "dm-list" });
    // CLEAR LIST STEPS ASIDE WHILE YOU TYPE (owner request, ddjp_435) — a button that forgets every
    // conversation should not sit beside a box you are typing a name into.
    const syncClear = () => { if (clearBtn) clearBtn.style.display = String(box._dmQuery || "").trim() ? "none" : ""; };
    syncClear();
    search.oninput = () => { box._dmQuery = search.value || ""; syncClear(); _renderDMList(list, rows, box); };
    // ONE BOX FINDS PEOPLE AND STARTS A CHAT (owner request, ddjp_434). Enter on a full Matrix ID that is
    // not in the list starts it, as the "Start a chat with …" row does.
    search.onkeydown = (e) => {
      if (!e || e.key !== "Enter") return;
      const q = String(search.value || "").trim();
      if (_dmStartable(q, rows)) { if (e.preventDefault) e.preventDefault(); _startDMByUserId(q); return; }
      // Otherwise Enter picks the TOP SUGGESTION, when no conversation in the list matches (ddjp_435).
      const sg = _dmSuggestions(q, rows);
      if (sg.length && !(rows || []).some((r) => _dmMatches(r, q))) {
        if (e.preventDefault) e.preventDefault();
        _startDMByUserId(sg[0].userId);
      }
    };
    box.appendChild(search);
    // A refusal is named right under the box it came from — never swallowed.
    if (_dmNewError) box.appendChild(H.el("p", { class: "muted dm-new-error", text: _dmNewError }));
    _renderDMList(list, rows, box);
    box.appendChild(list);

    // (The separate "@someone:server / Start" box that stood here is gone — the search box above does it.)
  }

  // The refusals, named. `openDM` answers a reason and this turns each into a sentence — an
  // unnamed failure is what makes a typo look like a working conversation.
  function _startDMByUserId(userId) {
    _dmNewError = "";
    if (!userId) { _dmNewError = "Type a user id, like @someone:server."; renderDMPanel(); return; }
    if (userId.indexOf("@") !== 0 || userId.indexOf(":") < 2) {
      _dmNewError = "That is not a user id. They look like @someone:server.";
      renderDMPanel(); return;
    }
    // THROUGH THE ADAPTER (J31). The user card's Message button already dispatched `chat.dm`;
    // this panel's own "start a conversation" input called the feature directly, so one act had
    // two routes and only one of them was re-checked.
    //
    // THE REJECTION BRANCH IS NOT THE SAME AS BEFORE, AND THAT IS THE POINT. `Chat.openDM`
    // RESOLVES `{ ok: false, reason }`; `Actions.perform` REJECTS when the descriptor is not
    // enabled — which for `chat.dm` means `Chat.cryptoReady()` is false. The old handler flattened
    // every rejection to one sentence, so routing without touching it would have replaced a
    // specific "Secure chat is offline" with "Could not start that conversation" — a routing
    // change quietly making a message worse. The adapter's reason is used when it has one.
    Promise.resolve(Actions.perform("chat.dm", { userId: userId })).then((res) => {
      if (res && res.ok) { _dmNewError = ""; if (refs.dmBox) refs.dmBox._dmQuery = ""; _openDMConversation(res.roomId); return; }
      const why = (res && res.reason) || "failed";
      _dmNewError = why === "self" ? "That is you."
        : why === "no-user" ? "Type a user id, like @someone:server."
        : "Could not start that conversation. Check the id and that the server knows them.";
      renderDMPanel();
    }, (e) => {
      _dmNewError = (e && e.message) || "Could not start that conversation.";
      renderDMPanel();
    });
  }

  // The inbox's default state. Closing the open conversation matters as much as changing the view:
  // leaving `Chat`'s room bound would keep a conversation receiving into a panel showing the list.
  function _dmResetToList() {
    if (_dmView !== "convo") return;
    _dmView = "list";
    _dmMessages = [];
    _dmConvo = null;
    try { Chat.closeDM(); } catch (e) {}
  }

  // ── OPEN A CONVERSATION AND LAND IN IT (v274) ─────────────────────────────────────────────
  // The user card's Message button ran `chat.dm`, which creates or finds the room — and then
  // nothing moved. The action's job is the ROOM; landing the person in it is the panel's, and no
  // one was doing it. This is the panel's half, callable from anywhere that has a room id.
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
    // A REFUSAL IS SAID, under the search box (ddjp_437). This redrew the list and nothing else, which looks
    // exactly like the app ignoring the click — and it kept "ignoring" it, so it looked permanent.
    // The reason is NAMED (ddjp_438): one sentence for every case hid which one happened.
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
    _dmConvo = null;          // a conversation opened is a fresh build
    _dmBackfilled = DM_BACKFILL_STEP;
    renderDMPanel();
    // One capped backfill, present-forward after — the same policy room chat has.
    try {
      Promise.resolve(Chat.backfillDM(DM_BACKFILL_STEP)).then((r) => {
        for (const m of ((r && r.messages) || [])) _dmMessages = _dmFoldMessage(_dmMessages, m, DM_MSG_CAP);
        if (_dmView === "convo") renderDMPanel();
      }).catch(() => {});
    } catch (e) {}
  }

  // Ask for more of the same conversation. Doubles rather than paginating, because
  // `recentChatMessages` takes a COUNT and not a cursor — asking for twice as many and re-folding
  // is the honest use of the seam that exists, and `_dmFoldMessage` deduplicates by id so the
  // overlap costs nothing. What is NOT claimed is that this reaches the beginning: it reaches
  // further, and the note says which.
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

  // A redaction ARRIVING for a DM. Routed through `_dmFoldMessage`, so the transition rules are
  // `ChatBuffer`'s — the same ones room chat uses — rather than a second copy here.
  function _dmRedactionArrived(redactedId) {
    if (!redactedId) return;
    _dmMessages = _dmFoldMessage(_dmMessages, { id: redactedId, redact: true }, DM_MSG_CAP);
    renderDMPanel();
  }

  // Sending one. The row goes when the redaction comes BACK through the door, not optimistically —
  // same rule as room chat, so this client is not the one place a failed deletion looks like
  // success.
  async function _deleteDMMessage(eventId) {
    if (!eventId) return;
    let res;
    try { res = await Chat.dmRedact(eventId); }
    catch (e) { res = { ok: false }; }
    if (!res || !res.ok) _noteChatOnce("That deletion did not go through.");
    else _noteChatOnce(CHAT_DELETE_NOTE);
  }

  // ── THE CONVERSATION, SHAPED LIKE ROOM CHAT (owner report, ddjp_451) ────────────────────────────
  // It used to be rebuilt WHOLE on every render — and every arriving message renders — so each one,
  // the echo of my own included, replaced the input: focus gone after every send, and a half-typed
  // message thrown away when the other person spoke. Room chat never had this because its input is
  // built once and only its rows move. The same shape here: `_buildDMConvo` makes the head, the list,
  // the note and the composer ONCE per opened conversation; `_paintDMConvo` repaints the list (and the
  // notes above it) in place. The list is chat's own `chat-messages` box, scrolling on its own inside a
  // box that does not (`dm-convo`), and it follows the newest message unless the reader scrolled up.
  function _renderDMConvo(box) {
    // The conversation is a PERSON (ddjp_432): named from them, not from whichever room a reply goes to — which
    // can differ from the row's room, and is null for a conversation whose room is gone (ddjp_439).
    let who = "";
    try { who = (Chat.currentDMPerson && Chat.currentDMPerson()) || ""; } catch (e) { who = ""; }
    if (!who) who = (_dmRows.find((r) => r.roomId === (Chat.currentDM && Chat.currentDM())) || {}).userId || "";
    if (!_dmConvo || _dmConvo.box !== box || _dmConvo.who !== who) _buildDMConvo(box, who);
    _paintDMConvo();
  }

  function _buildDMConvo(box, who) {
    H.clear(box);
    try { box.classList.add("dm-convo"); } catch (e) {}
    const back = H.el("button", { class: "mini", text: "← Conversations", onclick: () => {
      try { Chat.closeDM(); } catch (e) {}
      _dmView = "list"; _dmMessages = []; _dmConvo = null; renderDMPanel();
    } });
    box.appendChild(H.el("div", { class: "dm-head" }, [back, H.el("span", { class: "dm-title", text: H.shortName(who) })]));
    // What this conversation is not showing, and a room that is gone — above the list, repainted with it.
    const top = H.el("div", { class: "dm-convo-top" });
    // THE ROOM CHAT'S OWN BOX. `chat-messages` brings its look and its own scroll; `dm-msgs` keeps only
    // what a DM list needs beside it. One description of a message box, as for the composer below.
    const msgs = H.el("div", { class: "dm-msgs chat-messages" });
    const note = H.el("div", { class: "dm-note muted" });
    // ── THE CHAT PANEL'S OWN CLASSES, NOT A SECOND SET (browser run) ───────────────────────
    // `.dm-input` declared only `flex: 1; min-width: 0` — no background, colour, border, padding
    // or font-size — so it rendered as a browser-default white box with black text beside a
    // dark-themed panel. `.dm-input-row button` had NO RULE AT ALL, so Send was a bare default
    // button. Both are solved already by `.chat-input` and `.chat-input-row button` one panel over.
    //
    // WHY NOT A NEW RULE: there is nothing about a DM composer that differs from a chat composer —
    // same width behaviour, same dark field, same send affordance. A second set of declarations
    // would be two descriptions of one appearance, free to drift the next time either is touched.
    // `dm-input` / `dm-input-row` stay on the elements so the DM-specific gap rule still applies.
    const input = H.el("input", { class: "dm-input chat-input", type: "text", placeholder: "Message…" });
    // SENT LIKE ROOM CHAT (ddjp_451): the field empties AT ONCE and keeps its focus, so the next message
    // can be typed while this one goes — by Enter or by the Send button. A failure puts the text back,
    // unless something new has been typed since, which is chat's rule too.
    const doSend = async () => {
      const text = input.value;
      if (!text || !text.trim()) return;
      input.value = "";
      try { input.focus(); } catch (e) {}
      let res = { ok: false, reason: "send-failed" };
      try { res = await Chat.sendDM(text); } catch (e) { res = { ok: false, reason: "send-failed" }; }
      if (res.ok) { note.textContent = ""; return; }
      if (!input.value) input.value = text;
      note.textContent = res.reason === "too-long"
        ? "Too long — " + res.count + "/" + res.max + " characters. Shorten it to send."
        : res.reason === "no-crypto"
        ? "Secure chat is offline — the message was not sent."
        : "That didn't send. Try again.";
    };
    input.onkeydown = (e) => { if (e.key === "Enter") doSend(); };
    box.appendChild(top);
    box.appendChild(msgs);
    box.appendChild(note);
    box.appendChild(H.el("div", { class: "dm-input-row chat-input-row" },
      [input, H.el("button", { text: "Send", onclick: doSend })]));
    _dmConvo = { box, who, top, msgs, note, input, painted: false };
  }

  function _paintDMConvo() {
    const c = _dmConvo;
    if (!c) return;
    const msgs = c.msgs;
    // LIVE OR READING, the room chats' controller (ddjp_492): opened live at the bottom; scrolled up, you stay
    // where you are and the bar counts what arrives.
    const ctl = _liveScroll(msgs, { onLive: () => { try { Chat.dmCaughtUp(); } catch (e) {} }, onState: (lv) => { try { Chat.setDMLive(lv); } catch (e) {} } });
    if (c.painted) ctl.sync();
    const newest = _dmMessages.length ? _dmMessages[_dmMessages.length - 1].id : null;
    const was = c.newestId ? _dmMessages.findIndex((x) => x.id === c.newestId) : -1;
    const added = (c.painted && was >= 0) ? _dmMessages.slice(was + 1).map((x) => ({ key: x.id, mention: false })) : [];
    c.newestId = newest;
    H.clear(c.top);
    let roomless = false;
    try { roomless = !!(Chat.currentDM && !Chat.currentDM()); } catch (e) { roomless = false; }
    if (roomless) c.top.appendChild(H.el("p", { class: "muted dm-earlier-note", text: "There is no room with them any more \u2014 your first message starts a new one." }));
    // ── WHAT THIS CONVERSATION IS NOT SHOWING (gap 2) ───────────────────────────────────────
    // `backfillDM` IS called on open — with 50, not room chat's CHAT_BACKFILL — so the brief's premise was
    // half right: the start of a conversation is not unreached because nothing asks, it is
    // unreached because **nothing asks TWICE**. One capped fetch, present-forward after, and no
    // way back. Stated rather than implied, and a control that asks for more.
    if (_dmMessages.length >= _dmBackfilled) {
      c.top.appendChild(H.el("p", { class: "muted dm-earlier-note",
        text: "Showing the most recent " + _dmBackfilled + " messages. Earlier ones are not loaded." }));
      c.top.appendChild(H.el("button", { class: "mini", text: "Load earlier messages",
        onclick: () => _loadEarlierDM() }));
    }
    H.clear(msgs);
    for (const m of _dmMessages) {
      if (m.failed) continue;   // an undecryptable message is hidden, as in room chat
      // `sender` is the chat panel's own name styling; `dm-sender` keeps only the flex behaviour
      // a DM row needs, so there is one rule deciding what a name looks like in this app.
      // THE SAME BUILDER ROOM CHAT USES. Every branch that used to live here — the sender span,
      // the tombstone, the own-rows-only delete — was the same decision written twice.
      // A CHAT ROW TOO (owner report, ddjp_467): with `dm-msg` alone it lost every rule written for
      // `chat-msg` — among them the one that shows the delete ×, which stayed clickable but invisible.
      msgs.appendChild(_chatRow(msgs, m, { rowClass: "chat-msg dm-msg", onDelete: _deleteDMMessage, ownOnly: true }));   // DMs: your own messages only (ddjp_469)
    }
    const first = !c.painted;
    c.painted = true;
    if (first) ctl.goLive(); else ctl.settle(added);
  }

  // The notification. A message in the OPEN conversation is rendered; one in any
  // other conversation moves the index and repaints the list, which is what makes
  // the badge and the row's dot appear without the person doing anything. Wired in
  // `enterMainScreen` beside the room-chat wiring.
  function _wireDMPanel() {
    if (typeof Chat === "undefined" || !Chat.onDMMessage) return;
    Chat.onDMRedaction(_dmRedactionArrived);
    Chat.onDMMessage((id, sender, body, failed, ts, roomId, tooLong) => {
      _dmMessages = _dmFoldMessage(_dmMessages, { id, sender, body, failed, ts, tooLong }, DM_MSG_CAP);
      if (_dmShown() && _dmView === "convo") renderDMPanel();
    });
    // A NEW DM CHIMES (ddjp_432), with its own on/off and volume, separate from the mention sound.
    if (Chat.onDMNotify) Chat.onDMNotify(() => { _dmChime(); });
    Chat.onDMChange(() => {
      _renderDMBadge();
      if (_dmShown()) renderDMPanel();
    });
  }

  // ────────────────────────────────────────────────────────────────────────────────────────
  // ══ CHAT
  //
  // The model, the view, and the box that renders it. Rows are placed by server time and id,
  // never arrival order.
  // ────────────────────────────────────────────────────────────────────────────────────────

  // ---------------------------------------------------------------------------
  // CHAT — MODEL FIRST, THEN THE SCREEN (ddjp_425)
  // ---------------------------------------------------------------------------
  // Chat is a bounded RAM model backed by Matrix, and the box is only ever a RENDERING of it.
  // Decrypted text never touches disk (ephemeral/E2E preserved; cleared on boot).
  //
  // ── WHY IT IS BUILT THIS WAY: THE PATCHED BOX SHOWED THE WRONG ROOM ──────────────────────────
  // Until ddjp_424 the box was PATCHED: one DOM element shared by every tier, a row inserted here
  // and replaced there, and per-tier sets of "mounted ids" doing the bookkeeping. Driven against
  // the real file (with a positive control, and the whole suite green throughout):
  //   · a TIER SWITCH left the old tier's rows on screen under the new tier's name — the box was
  //     never cleared and the repaint rebuilt only the new tier's mounted ids;
  //   · a MAIN-CHAT CHANGE did the same, through the same repaint;
  //   · a JOIN drew every message TWICE — the backfill ran before the box knew its tier and filed
  //     under `_active`, while the live copies of the same messages filed under the tier's name;
  //   · a message from a channel NO TIER NAMED was filed and drawn under whichever tier was visible.
  // Each was a plausible screen rather than an error. None could be seen by a guard, because the
  // shared fake DOM had no way to say which rows were in the box.
  //
  // ── THE SHAPE NOW ────────────────────────────────────────────────────────────────────────
  //   1. MESSAGES ARE FILED BY THE CHANNEL THEY ARRIVED ON — `room_id`, a fact of the transport —
  //      and never by a tier name resolved at arrival. One `ChatBuffer` per channel id. A message
  //      with no channel is not filed, and one whose channel is no tier is filed and drawn nowhere.
  //   2. `ChatBuffer.view` — PURE — turns the active channel's buffer plus the feed's rows into the
  //      list of rows to show.
  //   3. The box is RECONCILED to that list: rows it no longer holds leave, rows that changed are
  //      rebuilt, existing rows are kept (so an image does not reload), and a different channel is
  //      a fresh screen rather than a patch.
  // So a tier switch, a main-chat change and a new message are one operation — recompute and
  // reconcile — and none of the four faults above has anywhere to live. `check-chat-view` drives
  // the real file against a DOM double that can answer "what is on screen".
  //
  // ── THE WINDOW ───────────────────────────────────────────────────────────────────────────
  // On entry every readable tier is backfilled with its last CHAT_BACKFILL messages. While a
  // channel's backfill is in flight its view is "the last CHAT_BACKFILL readable messages", so the
  // scrollback flood (which arrives NEWEST-first through `Event.decrypted`) cannot pile up. When it
  // lands, the window's ANCHOR is set to the oldest of those; from then on the view is everything
  // from the anchor forward. Scrolling up loads nothing older (owner ruling, ddjp_492), and chat
  // never pages Matrix on scroll. Following the tail past CHAT_DOM_CAP moves it forward.
  //
  // ── THE FEED, GO-FORWARD (owner ruling, ddjp_425) ──────────────────────────────────────────
  // The Feed tab is gone and its rows sit between messages, in every tier, at their server time.
  // They are read from `Room.recentEvents` (the fold is unchanged, and still excludes what the room
  // refused) on the re-derive announcement, and shown only if strictly after the GO-FORWARD LINE:
  // the newest server stamp this client held when the chat started — after the join path's replay,
  // so history does not read as new. A server stamp and never the device clock (README trap 2).
  // Which kinds show is `ChatPrefs.feedShown`, a device choice made ONE KIND AT A TIME, defaulting to
  // `Room.FEED_KINDS[type].shownByDefault` (saves, skips, unplayable-song skips, room settings changes,
  // strikes, removals, resets and moves on — the last five the owner's at `ddjp_639`; the rest off).
  const CHAT_DOM_CAP = 600;        // most rows mounted while following the tail
  const CHAT_BOTTOM_SLOP = 48;     // px from the bottom still counts as "at the bottom"
  const CHAT_BACKFILL = 20;        // rows each room chat opens with, and fetches on entry (owner ruling, ddjp_492; was 10)
  // THE WINDOW THOSE TWENTY ARE FOUND IN (J128, the owner's): the newest 200 events of the chat, whatever else this client
  // holds — so two people get the same twenty — fetched, when short, in one request. Readable only: the twenty are twenty
  // messages this person can read. Present opens with none (`pastMessages: false` on its tier, from `Room.chatTiers()`).
  const CHAT_HISTORY_WINDOW = 200;
  const CHAT_IMG_LRU = 30;         // max inline images kept decoded (with a live src) at once
  const FEED_IN_CHAT_LIMIT = CHAT_DOM_CAP;   // feed rows read per re-derive; never more than a screenful
  const UTD_TEXT = "Couldn't decrypt this message";   // shown for an undecryptable message
  // What a tombstone says. Deliberately about the ACT and not the actor: the row keeps its
  // author's name and colour, so "Message deleted" beside it already reads as *they took it back*.
  // Naming a redactor here would be wrong the moment a moderator case exists.
  const REDACTED_TEXT = "Message deleted";
  // An anchor that admits everything held — the window of a channel whose history fits on screen.
  const ALL_HELD = Object.freeze({ ts: -Infinity, key: "" });

  // ── THE MODEL ────────────────────────────────────────────────────────────────────────────
  // Anchored on the box, so its lifetime is the room's: `enterMainScreen` clears the screen and
  // `buildMainDom` builds a NEW box on every room entry, so nothing of the last room's chat can
  // reach this one. (`_resetChatState` existed for a room change and was filed as unused three
  // times; with the box as the model's owner there is nothing to reset, and it is gone.)
  function _newChatModel() {
    return {
      bufs: Object.create(null),    // channel id -> ChatBuffer — keyed by where a message ARRIVED
      views: Object.create(null),   // channel id -> { anchor, pending, backfilled }
      activeId: null,               // the channel the box shows (the resolver's `activeId`)
      paintedId: null,              // the channel the box last painted; a change is a fresh screen
      feedFromTs: null,             // the go-forward line, a server stamp; null = no feed yet
      feed: [],                     // the last feed reading, already cut to after the line
      gen: 0,                       // bumped to rebuild every row (a display preference changed)
      started: false,
      io: null, imgLRU: [],
    };
  }
  // ── A SWITCH NEVER REPLACES A BUFFER, AND THE MEASUREMENT THAT FORCED IT (J12) ────────────────
  // Before J12 there was ONE buffer on the box and a tier change replaced it wholesale. DRIVEN
  // (J12's probe, R0): 120 messages in, switch, 0 out — a different buffer object, the old one
  // unreachable. Chat is RAM-only, so the only recovery was a ten-message backfill against a buffer
  // cap of 5000. So every channel's buffer is held on the model for the room's life, and a switch only
  // changes WHICH buffer the box renders — never replaces one. `check-chat-tiers` PART A drives it.
  function _chatModel(box) {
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
  // The one resolution, read through the feature layer. The panel never picks a channel itself.
  function _resolveTiers() {
    let r = null;
    try { r = Room.chatTiers(); } catch (e) { r = null; }
    return r || { tiers: [], activeTier: null, activeId: null };
  }
  // Is this KIND of room event shown on this device? The device's own choice if it made one, else the
  // kind's default, read from beside its name in `Room.FEED_KINDS` (owner ruling, ddjp_427). A kind the
  // table does not name is shown — hiding what nobody chose to hide would be a filter nobody set.
  function _feedShown(type) {
    let dflt = true;
    try {
      // A room kind (the log's vocabulary) or a chat kind (ddjp_430 — chat never reaches the log).
      const k = (Room.FEED_KINDS && Room.FEED_KINDS[type]) || (Chat.EVENT_KINDS && Chat.EVENT_KINDS[type]);
      if (k && k.shownByDefault === false) dflt = false;
    } catch (e) {}
    try { return ChatPrefs.feedShown(type, dflt) !== false; } catch (e) { return dflt; }
  }

  // ── THE CHAT BUTTON, ITS MENU AND THEIR DOTS (J12; a button since J128, the owner's) ─────────────────────────────
  // Four declarations, extracted by name and EXECUTED by `check-chat-tiers` — the seventh guard
  // in the tree to run this file rather than read it. Same argument as J13's feed panel and J16's
  // activity panel: the subject is a CLAIM about what a badge means, and a regex proving a label
  // is spelled here proves nothing about whether it is ever rendered, or about what it says when
  // a tier is silent.
  // THE STRIP WENT (J128): a row of tier buttons above the box was replaced by ONE button between the text box and Send —
  // the chat's letter, always shown, even with one chat — which opens a small menu upwards: every chat this person can read
  // by its full name, the main chat's ✓, the current one marked, a dot per chat, and "Go to Present when it opens".
  //
  // THE PANEL DECIDES NOTHING. Which tiers exist and which is active is `Room.chatTiers()`;
  // whether a tier is unread is `ChatPrefs.tierUnread`. A second copy of either here is the drift
  // P7 is about, and the P7 collision is the one thing J12's Open names.

  // ── WHAT A TIER IS CALLED ON SCREEN ────────────────────────────────────────────────────────
  // The tier IDs are protocol — they are channel-key slugs and rank names, and they must not
  // change. What a person reads is a different question, and it was being answered by printing
  // the protocol name: the strip said `uncategorized (main)`, `guest`, `staff`. "Uncategorized"
  // is what the LADDER calls its bottom rung; as the name of a chat room it tells a reader
  // nothing, and "guest" reads as *only* guests rather than *guests and above*.
  //
  // DISPLAY-ONLY AND THAT IS THE WHOLE POINT. Nothing downstream reads these strings — the tier
  // id still travels everywhere else, so this cannot drift into a second vocabulary.
  //
  // AN UNKNOWN TIER FALLS BACK TO ITS ID RATHER THAN TO A BLANK. A tier added to the channel
  // table and not to this map should look unfinished, not invisible: `check-chat-tiers` asserts
  // the fallback (it does not fail on a missing label), so the menu still shows something a
  // person can name when they report it.
  // THE MAP LIVES INSIDE THE FUNCTION so `check-chat-tiers` can EXTRACT AND EXECUTE it — its
  // extractor takes `function` declarations, and a bare `const` beside one would have to be
  // stubbed by the guard, which would prove the menu renders something and nothing about what it
  // says. Called rather than read, the real labels are what the assertions see.
  function _chatTierName(tier) {
    const LABELS = {
      uncategorized: "All",        // the ladder's bottom rung is everyone in the room ("All": the owner's ruling 39, J89 — short on a phone)
      guest: "Guest+",             // guests AND above — "guest" alone reads as only guests
      staff: "Staff",
      presence: "Present",         // the bot-managed channel: who the room says is here now
    };
    return LABELS[tier] || String(tier || "");
  }

  // ── WHAT A SETTING IS CALLED, IN ONE PLACE ─────────────────────────────────────────────────
  // The delegation table listed every row by its RAW KEY — `checkpointRankOffsetMs`,
  // `vouchJitter`, `receiptsPerMessage` — while the settings panel a few lines above called the
  // same three things "Head start for each rank (seconds)", "Turn-taking step & peer jitter (ms)"
  // and "Backups carried per message". So the owner met two vocabularies for one setting, in one
  // panel, and the delegation one was the machine's.
  //
  // MEASURED: 22 of the 25 delegable keys already had a human label at their row's call site.
  // This is that name, hoisted so both places read it — the row and the delegation table cannot
  // disagree because there is one source.
  //
  // A KEY WITH NO NAME FALLS BACK TO THE KEY. Same reason as the chat tiers: a setting added to
  // the domain and not named here must look unfinished rather than invisible (`check-settings-render`
  // PART A holds the fallback).
  function _settingDisplayName(key) {
    // ONE NAME PER SETTING, EVERYWHERE. The settings panel titles its rows from this table and the
    // delegation list lists by it — so a setting cannot be called one thing in the panel and another
    // where who may change it is shown. (The feed does NOT name settings: it says "changed the room
    // settings" — `features/room.js`. This comment claimed otherwise until the ddjp_498 audit.) Plain words, no units
    // (the unit belongs to the control). Renamed in the settings rework by the owner's approval, and again so
    // each title explains itself with its sentence behind its ⓘ (owner-approved preview, ddjp_487; More until `ddjp_702`).
    const NAMES = {
      vis: "Who can join", chat: "Main chat is for", bg: "Background",
      minDjRank: "Who can DJ", songServices: "Song services", repeatCooldownMs: "Song can replay after",
      // The song trio is named by CONCEPTS.md §4.2, the one place they are disambiguated: two clamps
      // on the agreed length, a floor on play time, and a margin off the length — three ideas.
      maxLen: "Longest a song can play", minLen: "Shortest a song can count as",
      minGate: "Every song plays at least", graceMs: "End songs early by", presendMs: "Wait before posting next song",
      vouchJitter: "Wait between each rank\u2019s turn",
      skipRoads: "Skip a song that won\u2019t play when",
      skipBlockedForSome: "Skip songs blocked for some people", skipBlockedForSomeRoads: "Skip a song blocked for some people when",
      // The bot's own (J153 (d)): each name says it is the bot's, since the delegation list shows a name alone.
      botBlockedWarn: "Bot warns about blocked songs", botBlockedSkip: "Bot skips blocked songs",
      botBlockedStrike: "Bot strikes blocked songs", botBlockedFixMs: "Bot strikes a blocked song after",
      botBlockedRoads: "Bot skips or strikes a blocked song when",
      // ONE VOCABULARY FOR THE AWAY SETTINGS (owner, ddjp_497): "DJ presence: …" and "Room presence: …"
      // with the SAME words after that phrase, so the two cards read side by side and each name still
      // says whose it is on its own. Held by `check-settings-rows` PART I.
      // THE TWO SWEEPS SHARE A SHAPE, NOT A NAME (ddjp_495). The panel shows each row under its card
      // heading, but the delegation list shows the name ALONE -- so "Warn before removing"
      // twice would be two settings nobody could tell apart there. Each name says whose it is.
      botPingMs: "DJ presence: time to answer",
      // EACH REMOVAL SAYS WHAT IT REMOVES FROM (J112's presence labels, `ddjp_620`; the owner's to judge live): "Room presence:
      // remove when away" read as a removal from the room. The twins still read side by side; that one word is theirs.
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
    return NAMES[key] || String(key || "");
  }

  // Pure. One resolution + the read markers -> the button's and the menu's labels. Separated from the renderer so
  // what a badge CLAIMS can be driven without a DOM.
  function _chatTierLabel(res, unreadFor, mentionFor) {
    const r = res || {};
    const tiers = Array.isArray(r.tiers) ? r.tiers : [];
    const unread = (typeof unreadFor === "function") ? unreadFor : (() => false);
    const mentioned = (typeof mentionFor === "function") ? mentionFor : (() => false);
    const rows = tiers.map((t) => ({
        tier: t.tier,
        // The room's MAIN tier is marked rather than renamed, because "main" is a fact about the
        // room and the tier keeps its own name in every client regardless of which is main.
        main: !!t.main,
        active: t.tier === r.activeTier,
        // A TIER WITH NO TRAFFIC CARRIES NO BADGE, and that is a decision rather than a
        // side-effect. `tierUnread` answers false for a tier with no row at all — nothing has
        // ever arrived there — so a silent staff channel does not invite somebody to open an
        // empty room. A tier you have NEVER OPENED but which HAS traffic does carry one, because
        // there is something there you have not seen, which is what a badge is for.
        unread: !!unread(t.tier),
        // ddjp_431 — somebody used your full Matrix ID in this tier and you have not opened it since.
        mentioned: !!mentioned(t.tier),
        // THE MAIN TIER IS MARKED BY A SMALL ✓ ON THE RIGHT, not " (main)" in its name (the owner's ruling 39, J89): "Everyone
        // (main)" took too much of a phone's width. The menu draws the mark from `main`; the label is the tier's name alone.
        label: _chatTierName(t.tier),
        // THE BUTTON SHOWS ONE LETTER (J128, the owner's): the first of the full name — A, G, S, P.
        letter: String(_chatTierName(t.tier) || "?").charAt(0).toUpperCase(),
      }));
    // THE BUTTON'S DOT (J128, the owner's): something unseen in any OTHER chat — purple if any has a mention of you, otherwise
    // orange; purple wins. The chat on screen is not counted: what it holds is in front of you.
    const others = rows.filter((x) => !x.active);
    const dot = others.some((x) => x.mentioned) ? "mentioned" : (others.some((x) => x.unread) ? "unread" : null);
    // NO EXPLANATORY LINE (owner ruling, ddjp_453). This carried a sentence under the strip —
    // "Tiers your rank grants. Unread marks…" — which explained the strip once and cost a line of
    // chat forever. Removed, and deliberately NOT moved into a tooltip — and the menu carries none either (J128).
    return { tiers: rows, dot: dot };
  }

  // Which tier a channel id belongs to, resolved through the feature layer rather than by
  // reversing the `chat_` key here — the UI does not own the channel vocabulary.
  function _tierForChannel(roomId) {
    if (!roomId) return null;
    let res;
    try { res = Room.chatTiers(); } catch (e) { return null; }
    const hit = (res && res.tiers || []).find((t) => t.id === roomId);
    return hit ? hit.tier : null;
  }

  // ── THE BUTTON AND THE MENU, DRAWN (J128, the owner's) ──────────────────────────────────────────────────────────
  // Into `refs.chatPick`, the holder between the text box and Send. The button is the current chat's letter and the dot for
  // the others; clicking it opens the menu UPWARDS, over the chat. Each menu item is a button (Tab, Enter and Space reach
  // it); picking one shows that chat, closes the menu and ends a typing lock. The menu closes without a pick by clicking the
  // button again, clicking anywhere else, or Escape (`_closeChatPicker`) — and a lock stays. The text box's hint names the
  // chat in full: "Message Staff…". Its open/closed state lives on the holder, so a new room's holder starts closed.
  // THE PANEL DECIDES NOTHING HERE EITHER: the chats, which is active and which is main are `Room.chatTiers()`'s; what is
  // unseen is `ChatPrefs`'; "Go to Present" is `ChatPrefs.goToPresent`, which `Room` acts on.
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
    // ── DRAWN ONLY WHEN WHAT IT SHOWS CHANGES (`ddjp_670`; J130's rule — the lists compare a record of what they drew) ──────
    // Every live message asked for this (a new message is a dot to weigh), and it rebuilt the button and the menu each time:
    // in a busy room a click could land on a button already gone, and keyboard focus on the button or "Go to Present" dropped
    // to the page. So what the button and the menu show is kept as a record — the letter and its name, the dot, the lock's
    // outline, open or closed, and, open, each item's name, mark, ✓ and dot and the box's tick — and they are rebuilt only
    // when it differs. Nothing they show changes. The text box's hint and the level dots are drawn every time, as before.
    if (refs.chatInput) refs.chatInput.placeholder = cur ? "Message " + cur.label + "\u2026" : "Message\u2026";
    const record = (g) => JSON.stringify([cur ? [cur.letter, cur.label] : null, lab.dot, locked, open,
      open ? lab.tiers.map((t) => [t.tier, t.label, t.active, t.main, t.mentioned, t.unread]) : null, open ? g : null]);
    if (host._drawn === record(go) && host.firstChild && !host._focusTier) {
      try { _renderLevelDots(); } catch (e) {}
      return;
    }
    host._drawn = record(go);
    // A redraw while the menu is open keeps the keyboard where it was — a change it shows rebuilds the items.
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
        // `active` marks the current chat (the queue's own selected marker, as the strip had); the dot is purple over orange.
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
      // The box shows its own tick as it is clicked, so the record takes it too: the next message rebuilds nothing.
      goBox.onchange = () => { try { ChatPrefs.setGoToPresent(!!goBox.checked); } catch (e) {} host._drawn = record(!!goBox.checked); };
      menu.appendChild(H.el("label", { class: "chat-pick-go" }, [goBox, H.el("span", { text: "Go to Present when it opens" })]));
      host.appendChild(menu);
    }
    try { if (host._focusEl && host._focusEl.focus) host._focusEl.focus(); } catch (e) {}
    host._focusEl = null;
    // THE DOTS COME AFTER THE BUTTON IS BUILT (ddjp_443). They were drawn in the middle — after the clear, before the
    // buttons — so anything that redrew this row from inside them added a whole extra set: the owner's screenshot,
    // 1149 copies. Drawn last, a nested redraw can only REPLACE the row, never stack onto it.
    try { _renderLevelDots(); } catch (e) {}
  }
  // Closed without a pick — clicking elsewhere, or Escape. A typing lock stays: only a pick ends it.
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
      if (e && e.target && host.contains && host.contains(e.target)) return;   // inside: the button or an item does its own thing
      _closeChatPicker();
    }, true);
    document.addEventListener("keydown", (e) => {
      const host = refs.chatPick;
      if (!e || e.key !== "Escape" || !host || !host._open) return;
      _closeChatPicker();
      try { if (host.firstChild && host.firstChild.focus) host.firstChild.focus(); } catch (x) {}
    });
  }

  // ── THE TYPING LOCK (J128, the owner's) ─────────────────────────────────────────────────────────────────────────────
  // When the chat on screen changes by anything but this person's own pick — the chat they were reading went away, Go to
  // Present, the room's main chat moving while they follow it — and the box holds unsent text, that text would go to a chat
  // they did not choose. So: the box loses focus, Send is greyed, Enter does nothing (even after clicking back into the box),
  // the text stays, and the chat button carries a red outline. ONLY PICKING A CHAT IN THE MENU ENDS IT — the one they were
  // in, or the current one to confirm. Closing the menu without a pick keeps it; emptying the box keeps it. An empty box
  // locks nothing: the move simply happens. Kept on the box's model, so a new room starts unlocked.
  function _chatLocked() { const b = refs.chatBox; return !!(b && b._chat && b._chat.locked); }
  function _draftHeld() { return !!(refs.chatInput && String(refs.chatInput.value || "").trim()); }
  function _setChatLock(m, on) {
    m.locked = !!on;
    if (on) { try { if (refs.chatInput && typeof refs.chatInput.blur === "function") refs.chatInput.blur(); } catch (e) {} }
    _applySendState();
  }
  // ── NO CHAT TO SEND TO (`ddjp_670`, a part of the job the owner chose) ──────────────────────────────────────────────────
  // When the last chat this account can read goes, there is no send target (`Room.applyChatTiers`): the send box cannot be
  // typed into and Send is greyed, the text in it stays, and nothing new is said — no note, the hint as it was; the box keeps
  // the typing boxes' look (the sheet's chat tint, which a disabled box keeps). When a readable chat comes back, the box works
  // again, aimed at it. Decided by the room (`chatGone`); the send re-checks it (`ui/shell.js` `sendChat`, `Chat.send`).
  // The opening's "no chat yet" is not this: that box stays typeable, and Enter says the chat is still connecting.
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

  // The switch. Re-points the feature layer through the ONE resolver, then shows that channel's
  // model — a fresh screen, because the box now shows a different source. Nothing is re-inited
  // and nothing is lost: every channel's buffer is retained on the model (J12).
  function _selectChatTier(tier) {
    const box = refs.chatBox;
    let res;
    try { res = Room.selectChatTier(tier); } catch (e) { return; }
    if (!box) return;
    const m = _chatModel(box);
    m.activeId = (res && res.activeId) || null;
    // A PICK ENDS A TYPING LOCK (J128) — whichever chat is picked; the current one confirms.
    if (m.locked) _setChatLock(m, false);
    // Reading a tier is what clears its badge, and it is marked at the tier's OWN newest stamp
    // rather than at a clock — the marker and the messages have to be on one scale or a badge
    // could survive being read (P2, one level up from the clock rule).
    try {
      const buf = m.activeId ? m.bufs[m.activeId] : null;
      const ids = buf ? buf.ids() : [];
      const newest = ids.length ? (buf.get(ids[ids.length - 1]) || {}).ts : 0;
      // Opening a tier no longer reads it (ddjp_493): it is read when you are at its bottom — `_chatCaughtUp`.
      if (newest && res.activeTier && _chatIsLive() && m.paintedId === m.activeId) ChatPrefs.tierMarkRead(res.activeTier, newest);
    } catch (e) {}
    _paint(box);
    _renderChatPicker();
  }

  // LIVE OR READING (owner rulings, ddjp_492) — one small controller per chat box, the four room chats and a DM.
  // LIVE: at the bottom, and new messages keep you there. READING: scrolled up, and nothing moves you — a
  // slim bar at the bottom says "Back to live", or how many new messages came in; tapping it, or scrolling
  // to the end, makes you live again. A pane shown again after being hidden returns you to live, or to your
  // exact reading place (a hidden box forgets its scroll). A hidden box never changes which you are.
  // `save`/`load` let one box carry a place per chat. Images only grow their message (owner ruling).
  function _liveScroll(box, hooks) {
    if (!box) return null;
    if (box._live) return box._live;
    const SLOP = 24, BAR = 36;
    // `pending`: each new message that has not yet been fully on screen -> whether it mentions you.
    // `seen`: where the box was last left — by a scroll, or by going to the end. A live chat that finds itself short of its
    // end WITHOUT having moved up has grown below (an image loading), not been scrolled (J112, `ddjp_620`).
    const st = { live: true, top: 0, seen: 0, pending: new Map() };
    const call = (k, a) => { try { if (hooks && typeof hooks[k] === "function") hooks[k](a); } catch (e) {} };
    const holder = H.el("div", { class: "chat-live-bar" });
    const btn = H.el("button", { class: "chat-live-btn", type: "button" });
    holder.appendChild(btn);
    if (box.parentNode && box.parentNode.insertBefore) box.parentNode.insertBefore(holder, box.nextSibling || null);
    const shown = () => box.clientHeight > 0;
    const atEnd = () => box.scrollHeight - box.scrollTop - box.clientHeight <= SLOP;
    const toEnd = () => { box.scrollTop = box.scrollHeight; st.seen = box.scrollTop; };
    const setLive = (v) => { if (st.live !== v) { st.live = v; call("onState", v); } };
    const caughtUp = () => { st.pending.clear(); call("onLive"); };            // reaching the bottom clears everything
    const rowFor = (k) => {                                                 // newest rows are at the end
      const kids = box.children || [];
      for (let i = kids.length - 1; i >= 0; i--) { const c = kids[i]; if (c && c.dataset && c.dataset.key === k) return c; }
      return null;
    };
    const view = () => { const r = box.getBoundingClientRect(); return { top: r.top, bottom: r.bottom - (st.live ? 0 : BAR) }; };
    // SEEN = fully on screen, and not under the bar. A seen mention clears its purple.
    const look = () => {
      if (!shown() || !st.pending.size || !box.getBoundingClientRect) return;
      const v = view();
      for (const [k, men] of Array.from(st.pending)) {
        const el = rowFor(k), b = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
        if (b && b.top >= v.top - 1 && b.bottom <= v.bottom + 1) { st.pending.delete(k); if (men) call("onSeen", k); }
      }
    };
    const draw = () => {
      let n = 0, men = false;
      if (!st.live) {
        const v = shown() && box.getBoundingClientRect ? view() : null;
        for (const [k, m] of st.pending) {
          const el = v ? rowFor(k) : null, b = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
          if (!b || b.bottom > v.bottom + 1) { n++; if (m) men = true; }   // still BELOW you
        }
      }
      btn.textContent = n > 0 ? "\u2193 " + n + " new" + (men ? " \u00b7 you were mentioned" : (n === 1 ? " message" : " messages")) : "\u2193 Back to live";
      holder.className = "chat-live-bar" + (st.live ? "" : " show") + (men ? " mention" : "");
    };
    const api = {
      // Where the reader IS right now, before a redraw — a scroll event can arrive after the next message.
      sync() { if (!shown()) return; if (atEnd()) { const was = st.live; setLive(true); if (!was || st.pending.size) caughtUp(); } else { setLive(false); st.top = box.scrollTop; } },
      isLive: () => st.live,
      // After a redraw: `added` is [{ key, mention }] — new messages at the end.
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
      if (!shown()) return;                                                   // hidden: nothing changes
      // Arriving at the bottom clears everything; already there with nothing waiting, there is nothing to clear.
      if (atEnd()) { const was = st.live; setLive(true); if (!was || st.pending.size) caughtUp(); }
      else if (st.live && box.scrollTop >= st.seen) toEnd();                 // grew below a live chat, not scrolled up (J112)
      else { setLive(false); st.top = box.scrollTop; }
      st.seen = box.scrollTop;
      look(); draw();
    });
    btn.onclick = () => api.goLive();
    // AN IMAGE THAT LOADS GROWS ITS MESSAGE, AND A LIVE CHAT STAYS AT ITS END (J112, `ddjp_620`). Measured in Chromium: an
    // image message's load left a live chat ~200px short, and the scroll that growth caused read as scrolling up ("Back to
    // live" showed) — most of all after switching back to the chat, when the images that came while it was hidden load at
    // once. Two halves, because Chromium was seen to send the growth's scroll BEFORE the image's `load`: the scroll handler
    // above keeps a live chat that grew without moving up at its end, and this catches growth that sent no scroll. `load`
    // does not bubble, so it is caught on its way down to the image.
    box.addEventListener("load", (e) => {
      if (!st.live || !shown() || !e || !e.target || e.target.tagName !== "IMG") return;
      toEnd(); look(); draw();
    }, true);
    if (typeof ResizeObserver === "function") new ResizeObserver(() => {   // shown again, or resized
      if (!shown()) return;
      if (st.live) { toEnd(); caughtUp(); } else if (Math.abs(box.scrollTop - st.top) > 1) box.scrollTop = st.top;
      look(); draw();
    }).observe(box);
    box._live = api; call("onState", true); draw();
    return api;
  }
  // The room chat reached its bottom: its tier is read (orange and purple go). A mention seen on screen: purple goes.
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

  // Lazily load an inline image's src only when it scrolls into view, and keep at
  // most CHAT_IMG_LRU images decoded — scroll one far away and it's released;
  // scroll back and it reloads (served from the browser's HTTP cache, so the
  // image host isn't re-hit). RAM-only; nothing persisted. One observer per box, on the model.
  function _chatObserver(box) {
    const st = _chatModel(box);
    if (st.io || typeof IntersectionObserver === "undefined") return st.io;
    st.io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const img = e.target;
        const src = img.dataset ? img.dataset.src : null;
        if (!src) continue;
        if (img.getAttribute("src") !== src) img.setAttribute("src", src);   // (re)load
        const id = img.dataset ? img.dataset.eid : null;
        if (!id) continue;
        const i = st.imgLRU.indexOf(id);
        if (i >= 0) st.imgLRU.splice(i, 1);
        st.imgLRU.push(id);                                  // most-recently-shown last
        while (st.imgLRU.length > CHAT_IMG_LRU) {             // release the least-recent
          const oldId = st.imgLRU.shift();
          const node = box.querySelector('img' + _eidSel(oldId));
          if (node) node.removeAttribute("src");             // free decode; data-src kept for reload
        }
      }
    }, { root: box, rootMargin: "200px 0px" });
    return st.io;
  }

  // Inner content for a message record, decided at RENDER time from the viewer's
  // current chat prefs (ChatPrefs): an undecryptable placeholder, an inline image,
  // or text in which every allowed https link is clickable (the owner, `ddjp_639`:
  // links inside sentences, not only a message that is one bare link). Images and
  // links are BOTH on by default, for allowlisted hosts only (each can be turned off
  // under the gear → Settings tab). Images/links are
  // built via createElement + setAttribute/textContent — never innerHTML
  // (check-html-safety) — and classify only ever yields an https URL on a host the
  // user allowlisted.
  // EVERY CHAT BODY IS DRAWN HERE: room chat (every tier, the presence chat included) and DMs (the
  // room's DM tab and the lobby's) build their rows with `_chatRow`, which calls this — one function.
  function _chatContent(box, record) {
    if (record.failed) return document.createTextNode(" " + UTD_TEXT);
    // THE TOMBSTONE (J11b). A vanished row is indistinguishable from one that was never there, so
    // a deletion leaves a mark instead of a hole. Checked AFTER `failed` deliberately: a message
    // this device never decrypted is hidden by the caller, and a redaction must not turn a hidden
    // row into a visible one — a deletion causing a row to APPEAR is backwards. The buffer keeps
    // `failed` across a redaction for exactly that reason.
    if (record.redacted) {
      const t = document.createElement("span");
      t.className = "chat-redacted";
      t.textContent = " " + REDACTED_TEXT;
      return t;
    }
    // Over the limit (ddjp_430). Room chat shows these as a chat event instead; a DM, which has no
    // event settings, draws its row with this, because silently losing a person's message is worse.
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
      img.title = c.src;                                   // hover shows where the image points
      img.setAttribute("referrerpolicy", "no-referrer");   // don't leak the room to the image host
      img.style.maxWidth = "240px";
      img.style.maxHeight = "240px";
      img.style.borderRadius = "6px";
      img.style.display = "block";
      img.style.marginTop = "3px";
      if (record.id) img.dataset.eid = record.id;
      img.dataset.src = c.src;
      const io = _chatObserver(box);
      if (io) io.observe(img); else img.setAttribute("src", c.src);   // no IO -> load directly
      return img;
    }
    const parts = (c.kind === "text" && Array.isArray(c.parts)) ? c.parts : [{ text: String(record.body == null ? "" : record.body) }];
    if (!parts.some((p) => p.href)) return _textWithLongRuns(" " + parts.map((p) => p.text).join(""));
    const span = document.createElement("span");
    span.appendChild(document.createTextNode(" "));
    for (const p of parts) {
      if (!p.href) { span.appendChild(_textWithLongRuns(p.text)); continue; }   // the plain parts as plain text always was
      const a = document.createElement("a");
      a.className = "chat-link";
      a.textContent = p.text;                              // label is the URL as typed (safe text node)
      a.href = p.href;                                     // https-only, allowlisted host (classify-enforced)
      a.target = "_blank";
      a.rel = "noopener noreferrer nofollow";              // no window.opener, no referrer, no SEO transfer
      a.setAttribute("referrerpolicy", "no-referrer");
      span.appendChild(a);
    }
    return span;
  }

  // A VERY LONG UNBROKEN RUN (owner report, ddjp_469) — "xxxx…" with no space — becomes a span that may
  // break ANYWHERE, so it starts right after the name as the design has it; the browser would otherwise
  // move it whole to a fresh line before breaking it. Ordinary words are left as they are, never split.
  const LONG_RUN = 30;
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

  // ── ONE MESSAGE ROW, TWO SURFACES (v274) ──────────────────────────────────────────────────
  // The DM thread had its own row builder — its own sender span, its own tombstone branch, its own
  // delete control — and **none of the avatar work**, because v285's avatars reached the
  // conversation LIST and not the messages inside a conversation. That is the seventh instance of
  // one rule with two implementations and the SECOND in DMs, after `_dmFoldMessage` said *"same
  // rule as ChatBuffer"* and then implemented it again.
  //
  // **THEY MERGE, AND THE DIFFERENCES ARE TWO ARGUMENTS.** Everything that looked DM-specific was
  // the same decision written twice: hide a failed row, tombstone a redacted one, offer delete on
  // your own only and never on a tombstone. What genuinely differs is WHICH delete function to
  // call and WHICH class the row carries. Both are now parameters, so avatars, the live avatar
  // refresh, tombstones and anything added later arrive in both for free.
  function _chatRow(box, record, opts) {
    const o = opts || {};
    const level = H._rosterLevel(record.sender);
    const color = H.rankColor(level);
    const senderEl = H.el("span", { class: "sender", text: H.shortName(record.sender) });
    senderEl.style.color = color;
    // The card, from chat (J14). `_rosterLevel` answers the lowest rung (0 before 765a) for somebody not in the
    // roster, which is the right fallback: a descriptor computed against too WEAK a
    // target rank can only be MORE permissive than the truth — so `Room.kick`/`Room.ban`
    // re-read both ranks live and refuse. That is the same defence-in-depth
    // `rank.assign` has always relied on, and it is why a stale roster level here is a
    // rendering imprecision rather than a permission hole.
    Roster._wireCardTrigger(senderEl, record.sender, level);
    const av = H.avatarEl(record.sender, 20);
    av.dataset.avatarFor = record.sender;   // lets onAvatarChange find and refresh it
    // THE ACCENT (ddjp_431): a message that mentions THIS account, and is not its own, is marked.
    let me = null;
    try { me = MiddleLayer.me(); } catch (e) { me = null; }
    let pinged = false;
    try { pinged = !record.redacted && record.sender !== me && Chat.mentions(record.body, me); } catch (e) { pinged = false; }
    // ── ONE ROW FOR EVERY CHAT AND DM (owner-approved canvas, ddjp_468) ────────────────────────────
    // avatar · body · meta. The BODY holds the name — which never splits — then the text, so wrapped lines
    // stay beside the avatar instead of running back under it (chat's old inline row) and the name is not
    // squeezed into two lines (the DM row's old flex). The META, at the row's end, holds HOW LONG AGO and
    // the × where your rights allow; it shows on hover, and on a tap where there is no hover. The age is
    // read from the SERVER clock each time you look — never stored, so it is never stale.
    // The PROFILE PICTURE opens the card, like the name (ddjp_478) — wired on a WRAPPER, because a picture that
    // finishes loading is swapped in for the placeholder, and a handler on the placeholder would go with it.
    const avBox = H.el("span", { class: "chat-av" }, [av]);
    Roster._wireCardTrigger(avBox, record.sender, level);
    if (H.rankRing) H.rankRing(avBox, record.sender);   // a rank not the same everywhere: the ring (the owner's plan, part 1)
    const msg = H.el("div", { class: (o.rowClass || "chat-msg") + (pinged ? " chat-mention" : "") }, [avBox]);
    const body = H.el("div", { class: "chat-body" }, [senderEl, _chatContent(box, record)]);
    msg.appendChild(body);
    if (record.id) msg.dataset.eid = record.id;   // window key (dedup + in-place update)
    const ago = H.el("span", { class: "chat-ago" });
    const meta = H.el("span", { class: "chat-meta" }, [ago]);
    // AT THE END OF THE MESSAGE, not in a column of its own (owner report, ddjp_474): a column took its width
    // from EVERY line of a long message, and the text re-wrapped on hover. Inline after the text it sits on
    // the last line, or a line of its own when that one has no room — a spot RESERVED before you look (owner
    // ruling, ddjp_484), hidden rather than absent, so showing it moves nothing. The stylesheet sizes it.
    body.appendChild(meta);
    // THE × FOLLOWS YOUR RIGHTS AS THEY ARE NOW (ddjp_470). Rows are kept, not rebuilt, when ranks change —
    // yours or the author's — so a × decided only at build went stale. It is decided at build (so a
    // keyboard can reach it) and AGAIN each time you look: added if you may now, removed if you no longer
    // may. The click is still re-checked by the actions list.
    let del = null;
    const mayDel = () => !!(record.id && !record.redacted &&
      (_isOwnMessage(record.sender) || (!o.ownOnly && _mayDeleteOthers(record.sender))));
    const syncDel = () => {
      const may = mayDel();
      if (may && !del) {
        del = H.el("button", { class: "chat-del", text: "×", title: "Delete this message" });
        del.onclick = () => (o.onDelete || _deleteChatMessage)(record.id, record.sender);
        meta.appendChild(del);   // beside the age, in the meta
      } else if (!may && del) {
        del.remove();
        del = null;
      }
    };
    const look = () => {
      let t = "";
      try { t = (typeof Panels !== "undefined" && Panels.agoFromServer && typeof record.ts === "number") ? (Panels.agoFromServer(record.ts) || "") : ""; }
      catch (e) { t = ""; }
      ago.textContent = t;
      syncDel();
    };
    msg.onmouseenter = look;
    // A TAP shows the meta where there is no hover (the CSS applies `.shown` only then). A tap on the ×,
    // a name, a link or an image does that thing instead.
    msg.onclick = (e) => {
      const t = e && e.target;
      if (t && t.closest && t.closest("button, a, .sender, .uc-trigger, img")) return;   // a name or picture opens the card
      look();
      msg.classList.toggle("shown");
    };
    // ── TAKE IT BACK (J11; other people's rows since ddjp_469) ──────────────────────────────
    // Your own rows always; someone else's only where `_mayDeleteOthers` allows, and the click is
    // re-checked through the actions list. Not on a tombstone: there is nothing left to take back,
    // and offering it would send a second redaction the homeserver has no reason to honour.
    syncDel();
    return msg;
  }

  // Own-ness compared against the live account id rather than a cached one, so a row rendered
  // before a re-login does not keep somebody else's affordance.
  function _isOwnMessage(sender) {
    if (!sender) return false;
    let me = null;
    try { me = MiddleLayer.me(); } catch (e) { me = null; }
    // Yours only: someone else's message is `_mayDeleteOthers` (ddjp_469).
    return !!me && sender === me;
  }
  // SOMEONE ELSE'S MESSAGE (owner ruling, ddjp_469): staff and above, and only from someone ranked BELOW
  // you — the rule is Capabilities' `chat.redact`, asked through the actions list, which reads the AUTHOR's rank itself (3a),
  // and AVAILABLE only where this chat room's Matrix bar lets you. This read the bar alone, so in a bot
  // room staff were offered the × on the owner's messages. Matrix enforces the bar; "below you" is ours.
  function _mayDeleteOthers(sender) {
    try { return !!Actions.describe("chat.redact", { userId: sender }).enabled; }
    catch (e) { return false; }
  }

  // ── WHAT A DELETION ACTUALLY PROMISES, AND THE PANEL SAYS IT ───────────────────────────────
  // A redaction is a REQUEST other clients honour, not an erasure. The homeserver strips the
  // content from its copy and tells everyone; each client then removes it if it is listening. A
  // client that had already rendered the message and is not running may still show it, and
  // anything already screenshotted or copied is beyond reach entirely. Stated the way J16 stated
  // chat's invisibility and J13 stated its reach — a promise the tree cannot keep must not be
  // implied by silence.
  const CHAT_DELETE_NOTE = "Deleted for everyone still connected. Copies already saved elsewhere " +
    "are beyond reach.";

  async function _deleteChatMessage(eventId, sender) {
    if (!eventId) return;
    // THROUGH THE ACTIONS LIST (ddjp_469), so the rule is checked again at the moment of the click: your
    // own message is `chat.redact.own` (anyone may); someone else's is `chat.redact` — staff and above,
    // only from people ranked below you, and only where this chat's Matrix bar lets you.
    const own = _isOwnMessage(sender);
    let res;
    try {
      const args = { eventId: eventId, userId: sender };
      res = own ? await Actions.perform("chat.redact.own", args) : await Actions.perform("chat.redact", args);
    }
    catch (e) { res = { ok: false, reason: "redact-failed" }; }
    if (res && res.ok) {
      // NOT REMOVED HERE. The row goes when the redaction comes BACK through the door, so the
      // local view and every other client change for the same reason at the same point. Removing
      // optimistically would make this client the one place a failed deletion still looks like a
      // success, which is the failure mode hardest to notice from inside it.
      _noteChatOnce(CHAT_DELETE_NOTE);
      return;
    }
    _noteChatOnce(res && res.reason === "forbidden"
      ? "The server refused that deletion."
      : "That deletion did not go through.");
  }

  // ── THE NOTE STRIP (J128, the owner's) ──────────────────────────────────────────────────────────────────────────────
  // The note line under the box went. What it said — chat still connecting, a message too long, a deletion's result — is a
  // small see-through strip floating over the bottom of the chat, ONLY while there is something to say: just above where
  // "Back to live" appears, never over it, grey, not a button, and clicks and scrolling pass through it (the stylesheet:
  // `.chat-note-bar`, `.chat-note`). It takes no layout space, so nothing moves when it shows. Two kinds:
  //   · A NOTE THAT STAYS TRUE STAYS, until it is not true: "still connecting" until a chat is there (`syncChatTier`),
  //     "too long" until the text fits or is sent (`_noteTooLong`, from the box's counter and from a send).
  //   · A ONE-OFF RESULT (a deletion's) shows for NOTE_ONCE_MS and then fades over NOTE_FADE_MS (the owner's: 4 s, 0.5 s),
  //     over a note that stays true, which shows again when it has gone.
  // The state lives on the strip's element, so a new room's strip starts empty.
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
      n.classList.toggle("slow", !st.once && !!st.slow);   // orange, for this note only (`ddjp_697`)
    } catch (e) {}
  }
  // A note that stays true; "" clears it.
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
  // "Too long": set by a refused send (`fromSend`), and kept TRUE by the box's counter — the count it states follows the
  // text while it is still over, and it goes when the text fits.
  function _noteTooLong(count, max, fromSend) {
    const st = _noteState();
    if (!st) return;
    const n = Number(count) || 0, cap = Number(max) || 0;
    if (!fromSend && !st.long) return;
    if (cap && n <= cap) { if (st.long) _noteChatStay(""); return; }
    st.stay = "Too long \u2014 " + n + "/" + cap + " characters. Shorten it to send."; st.long = true;
    _noteDraw();
  }
  // A message went: neither "still connecting" nor "too long" is true of the box any more. A one-off fades on its own.
  function _noteChatSent() { _noteChatStay(""); }
  // NO CHAT YET (`ddjp_621`; found in the owner's check 8): a new member's first open of a fresh room can wire no chat until
  // its channel has joined. A message sent then stays in the box and this says why; `syncChatTier` clears it once the chat
  // is there.
  const CHAT_CONNECTING_NOTE = "Chat is still connecting — your message is kept here. Send it again in a moment.";
  function _noteChatConnecting() { _noteChatStay(CHAT_CONNECTING_NOTE); }
  // MATRIX IS SLOWING YOUR MESSAGES (the owner's plan, part 3, `ddjp_697`; his "it should be the same overlayed version as the
  // other not a space for text above"): a note that stays true — while a message or action of yours is held because Matrix
  // asked us to wait — in orange for this note only, with the countdown; gone when it has gone. Read from `MatrixStatus` only.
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

  // ── A FEED ROW (moved from the Feed panel, ddjp_425) ──────────────────────────────────────
  // Who did what, in the fold's own words (`Room.FEED_KINDS[type].verb`). The panel's version also
  // carried a relative age against `ServerClock`; a chat row carries none — it sits in time order
  // between messages that carry none either, and a stale "3 mins ago" frozen into a row that is
  // only rebuilt when something changes would be a plausible value that is quietly wrong.
  function _feedRowText(row) {
    const r = row || {};
    return { who: r.sender ? H.shortName(r.sender) : "somebody", verb: r.verb || "did something" };
  }
  function _feedRow(row) {
    const t = _feedRowText(row);
    // GREY, AND ONLY THE STYLESHEET SAYS SO (owner request, ddjp_428). The name used to take the person's
    // rank colour INLINE, which overrode the `.chat-feed` rules and could be near-white — so an event read
    // like a message. It borrows `sender` for weight and spacing and nothing colours it here.
    const whoEl = H.el("span", { class: "sender", text: t.who });
    // The same one trigger every surface a person appears in uses (J14).
    if (row.sender) Roster._wireCardTrigger(whoEl, row.sender);
    // MODERATION IS TEAL (the owner, J131; blue until `ddjp_658`): a class, coloured by the stylesheet — the kind's own
    // `moderation`, as `Room.FEED_KINDS` states it and the fold copies it. Chat and the Gear Feed tab both draw this row.
    const n = H.el("div", { class: "chat-feed" + (row && row.moderation ? " chat-feed-mod" : "") },
                   [whoEl, H.el("span", { class: "chat-feed-verb", text: " " + t.verb })]);
    n.dataset.fid = row.eventId;
    return n;
  }

  // ── THE MENTION CHIME (ddjp_431) — made in the browser, never downloaded ───────────────────────────
  // Two soft sine notes under one envelope, synthesised with Web Audio, so there is no file to fetch and
  // no third party to ask. On by default at a third of full volume (owner ruling); the volume scales
  // the peak linearly, so a setting of 66 is twice as loud as 33. At most one chime per CHIME_GAP_MS — a
  // burst of mentions is badged and plays once. Browsers refuse sound until the page has been touched,
  // so the context is created (and resumed) on the first click or key after the chat starts; a mention
  // before that is badged and silent. The gap is measured on this device's clock, which is correct here:
  // it compares two moments on this device and never a server stamp (README trap 2).
  const CHIME_GAP_MS = 3000;
  const CHIME_PEAK = 0.3;          // the peak gain at 100% — a chime, not an alarm
  let _audioCtx = null;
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
    for (const [freq, at] of [[880, 0], [1318.5, 0.12]]) {       // A5, then E6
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
  // A NEW DM (ddjp_432): the same chime, its OWN switch and volume and its own burst gap, so a DM and a
  // mention in the same moment are two things you asked to hear rather than one swallowing the other.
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
  // The settings panel plays one at the chosen volume when a slider is released: `kind` "dm" or mention.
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

  // ── THE BOT'S WAKE-UP ALARM (J68; the owner's decision 3, `ddjp_634`) ──────────────────────────────────────────────────
  // A hidden bot that falls asleep — the computer slept, or the browser froze its tab — pauses the room until somebody comes
  // back. On the bot's tab only (`BotRuntime.actingAsBot()`, asked live), when Session's real-sleep test fires and the tab is
  // not in view, this plays an alarm until the tab is shown; "always on" plays from arming, so the tab is never silent and
  // never slowed; "off" plays nothing. WHAT TO DO is `BotRuntime.alarmNow`, the pure decision; this only gathers its five
  // inputs and does what it says.
  //
  // THE SOUND is the chime's family — sine, A5 and E6, a 15 ms attack and a soft decay, `CHIME_PEAK` at 100% — in another
  // pattern: two FALLING pairs and a rest, where a mention is one rising pair, so an alarm cannot be taken for a mention.
  // IT LOOPS IN THE AUDIO GRAPH: written once into a buffer the context plays with `loop`, never re-triggered by a page timer,
  // because a hidden tab's timers are exactly what get slowed. IT SHARES THE CHIME'S AudioContext — one context a page. ONLY
  // ITS OWN BUTTON ARMS IT (the owner's, 771: "only its own button arms the alarm"): the window says why a click is needed
  // (a browser allows sound only after one) and holds "Arm the alarm"; a tap or key anywhere else does what it does and
  // arms only chat's chimes (`_armAudio`). Armed is the context running AND that button pressed in this tab; a context that
  // will not run is not armed. IF SOUND CANNOT PLAY, the tab title flashes instead (a page timer — a fallback, not the alarm).
  const ALARM_TITLE = "\u23F0 The bot fell asleep \u2014 open this tab";
  const ALARM_LOOP_S = 2.4;
  const ALARM_NOTES = [[1318.5, 0], [880, 0.16], [1318.5, 0.6], [880, 0.76]];   // E6, A5 · E6, A5 · then a rest
  // `pressed`: the window's button was pressed in this tab (a page's, so a reload starts without it).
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
        const env = t < 0.015 ? t / 0.015 : Math.exp(-(t - 0.015) * 9);   // the chime's attack, and a decay to silence by 0.6 s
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
      // THE BANNER EXPLAINS ITSELF (the owner, ddjp_639): under its line, a smaller second one says why a click is needed.
      // ITS WORDS AND ITS BUTTON are the drawing he accepted (771): a real <button>, so Enter and Space arm it too, as on
      // any button (a browser gives a focused button a click for either).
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
  function _alarmArmed() { return _alarm.pressed === true && !!(_audioCtx && _audioCtx.state === "running"); }
  // THE ARMING PRESS, the window's button and nothing else: it creates or resumes the context (a browser may suspend it
  // again; the next press resumes it), then decides.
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
  // THE ONE PLACE IT DECIDES: every change that could matter calls this — the tab shown or hidden, a sleep, the mode, the
  // button's press, the context's state, the tab becoming or stopping being the bot. It never creates a context: a click does.
  function alarmUpdate() {
    let mode = "asleep", vol = 33, bot = false, slept = false;
    try { mode = ChatPrefs.botAlarm(); vol = ChatPrefs.botAlarmVolume(); } catch (e) {}
    try { bot = typeof BotRuntime !== "undefined" && !!BotRuntime.actingAsBot && BotRuntime.actingAsBot() === true; } catch (e) { bot = false; }
    const inView = !(typeof document !== "undefined" && document.visibilityState === "hidden");
    try { slept = bot && BotRuntime.alarmSlept() === true; } catch (e) { slept = false; }
    // SEEN IS WOKEN: a sleep the tab is in view for has nothing to wake, and hiding it again later is not a new sleep.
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
  // Once per page. NO PAGE-WIDE ARMING (771): a tap or key elsewhere is not heard here at all; the window's button
  // (`_alarmPress`) is the only arming, and the window shows only on the bot's tab.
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
  // The settings panel plays one pass of the alarm at the chosen volume when the slider is released, as the chimes do — and a
  // ringing alarm takes the new volume.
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

  // ── THE @ BUTTON'S EFFECT (ddjp_431) ─────────────────────────────────────────────────────────────
  // Pure: the person's full Matrix ID into `value` at the caret (replacing a selection), with a space
  // before it unless one is there or it is the start, and a space after unless one is there. The caret
  // lands after the space that follows the ID — inserted or already present — so typing carries on.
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
    try { if (inp.oninput) inp.oninput(); } catch (e) {}      // the character counter follows
  }

  // ── NOTIFICATION DOTS AT EVERY LEVEL, IN EVERY LAYOUT (owner rulings, ddjp_441) ─────────────────────
  // The levels: the layout switch (Compact's Chat|Queues, Phone's Queues|Player|Chat) → the right-panel tabs
  // (Chat, DMs) → the chat button (J128: the tier strip's buttons until then; it dots for the chats NOT on screen) → the
  // chats in its menu, and the DM rows. The leaves are the read markers (`ChatPrefs`); every level
  // above shows a dot while something UNREAD below it arrived after that level was last ON SCREEN. So:
  // opening a button clears that button and nothing deeper; a button is never dotted above something read
  // (it only ever looks at unread leaves); something newer re-lights the path. Orange = new chat; purple =
  // personal (a mention, a DM, a request). The "seen" marks are server stamps and live in RAM — after a reload
  // the path re-lights for whatever is still unread below, which on joining is only DMs.
  const _seenAt = { social: 0, chat: 0, dm: 0 };
  function _onScreen(tab) {
    let pane = true, cur = "chat";
    try { if (typeof H.paneShown === "function") pane = !!H.paneShown("social"); } catch (e) { pane = true; }
    try { if (typeof H.rightTab === "function") cur = H.rightTab(); } catch (e) { cur = "chat"; }
    return pane && cur === tab;
  }
  // NEVER RE-ENTERED (ddjp_442): drawing the dots moves read markers, and nothing a marker move triggers may
  // draw the dots again inside this one. MEASURED DOMINATED TODAY: read markers no longer fire `onChange`, so a
  // mutation removing this stays green. Kept anyway, and said so, because what it prevents is not a wrong dot
  // but a frozen app — the next path that moves a marker and redraws cannot bring the loop back.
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
    // The tier ON SCREEN is read now — but only at its bottom (ddjp_493): on sight alone it stays unread.
    if (vChat && refs.chatBox && refs.chatBox._chat) {
      const m = refs.chatBox._chat, r = _resolveTiers();
      const buf = m.activeId ? m.bufs[m.activeId] : null, ids = buf ? buf.ids() : [];
      const newest = ids.length ? ((buf.get(ids[ids.length - 1]) || {}).ts || 0) : 0;
      if (newest && r.activeTier && _chatIsLive()) { try { ChatPrefs.tierMarkRead(r.activeTier, newest); } catch (e) {} }
    }
    // An open DM is read only while it is on screen — `Chat` is told, and reads it the moment it is.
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

  // ── A MESSAGE THAT WAS TOO LONG (ddjp_430) — shown as a chat event, grey like the room's ──────────
  // Who sent it and that it was too long; never any of its text, which was dropped at `Chat`'s door.
  // `data-eid` is the message's own id, so a deletion finds the row the way it finds any message.
  function _tooLongRow(rec) {
    const whoEl = H.el("span", { class: "sender", text: rec.sender ? H.shortName(rec.sender) : "somebody" });
    if (rec.sender) Roster._wireCardTrigger(whoEl, rec.sender);
    let verb = "sent a message that was too long to show";
    try { verb = Chat.EVENT_KINDS[Chat.TOO_LONG].verb || verb; } catch (e) {}
    const n = H.el("div", { class: "chat-feed" }, [whoEl, H.el("span", { class: "chat-feed-verb", text: " " + verb })]);
    if (rec.id) n.dataset.eid = rec.id;
    return n;
  }

  // ── RECONCILING THE BOX TO THE VIEW ──────────────────────────────────────────────────────
  // A row's signature says whether its content changed since it was built; `gen` forces every row
  // to rebuild when a display preference changes (text <-> image <-> link).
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
  // A row leaving the box takes its image out of the observer and the LRU with it.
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
    // Keep the reader where they are: remember the first row that survives, and where it was.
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

  // Paint the active channel from the model. No feed re-read: that happens on the re-derive
  // announcement (`renderChat`), not on every message.
  function _paint(box) {
    if (!box) return;
    const m = _chatModel(box);
    const id = m.activeId;
    // A DIFFERENT SOURCE IS A FRESH SCREEN: it opens at the bottom instead of anchoring on a row of
    // the channel it replaced. What REMOVES that channel's rows is `_reconcile`, which drops every row
    // the new view does not hold. LATTICE-MEASURED at ddjp_425, with a control: an eager clear that
    // stood here was DOMINATED by it — dropping the clear alone left `check-chat-view` green,
    // dropping the reconcile's removal alone turned it red — so the clear was deleted rather than
    // kept as a second copy that reads like the enforcement. (An earlier draft of this comment called
    // the clear the fix for the tier-switch defect. The measurement said otherwise.)
    const prevId = m.paintedId;
    const fresh = prevId !== id;
    const ctl = _liveScroll(box, { onLive: () => _chatCaughtUp(box), onSeen: (k) => _chatMentionSeen(box, k) });
    if (fresh && prevId && m.views[prevId]) m.views[prevId].place = ctl.save();   // each chat keeps its own place
    m.paintedId = id;
    if (!id) return;
    const v = _viewFor(m, id);
    if (!fresh) ctl.sync();
    const stick = fresh ? (!v.place || v.place.live) : ctl.isLive();
    let showLong = false;
    try { showLong = _feedShown(Chat.TOO_LONG); } catch (e) { showLong = false; }
    // Until this chat's history has LANDED its view is the last CHAT_BACKFILL rows — never everything held,
    // which drew whatever reached the buffer first in full (owner report, ddjp_492).
    const opts = () => ({ anchor: v.anchor || (v.backfilled ? ALL_HELD : null), tail: CHAT_BACKFILL,
                          feedFromTs: m.feedFromTs, showFeed: _feedShown, showLong: showLong });
    let res = ChatBuffer.view(_bufFor(m, id), m.feed, opts());
    // Following the tail past the cap moves the window forward rather than letting it grow.
    if (stick && res.items.length > CHAT_DOM_CAP) {
      const first = res.items[res.items.length - CHAT_DOM_CAP];
      v.anchor = { ts: first.ts, key: first.key };
      res = ChatBuffer.view(_bufFor(m, id), m.feed, opts());
    }
    // New messages at the end since this chat was last drawn — including those that came while you were in another
    // chat — each marked if it mentions you, for the bar and its purple.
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

  // Read the feed and paint. Called on the re-derive announcement — the one signal that fires for
  // everything that reached the fold — so a feed row can also LEAVE: an event that sorts earlier and
  // arrives late can turn an accepted act into a refused one (the twenty-first signature), and a
  // row that was shown must go when the fold stops narrating it. Derived, never accumulated.
  function _readFeed(m) {
    if (m.feedFromTs === null) return [];
    let f = null;
    // The line is the FOLD's rule now (`since`, ddjp_447) — the Gear Feed tab asks the same question,
    // and one rule answered in one place cannot come apart.
    try { f = Room.recentEvents({ limit: FEED_IN_CHAT_LIMIT, since: m.feedFromTs }); } catch (e) { f = null; }
    return (f && Array.isArray(f.rows)) ? f.rows : [];
  }
  // Chat's go-forward line, SHARED with the Gear Feed tab so both start from one moment (ddjp_447).
  // Null until chat has started in this room — the tab then shows nothing and says why.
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

  // A chat display pref changed (image/link toggle, a host edit, a feed kind). Every row is rebuilt
  // from its record, and the feed is re-read so a hidden kind leaves and a shown one returns.
  function _repaintChat(box) {
    box = box || refs.chatBox;
    if (!box) return;
    const m = _chatModel(box);
    m.gen++;
    m.imgLRU = [];
    renderChat(box);
  }

  // Live receive. Filed into the buffer of the channel it ARRIVED on, then — only if that channel
  // is the one on screen — the box is reconciled to the new view. ts is the Matrix
  // origin_server_ts; the buffer orders by it, so a message delivered out of arrival order (E2E
  // history decrypts newest-first; late keys) lands in its correct slot.
  function addChatMessage(id, sender, body, failed, ts, roomId, tooLong) {
    const box = refs.chatBox || document.getElementById("chat-messages");
    if (!box) return;
    // NO SOURCE, NO ROW. A message that cannot say which room it came from cannot be shown under
    // any room's name; the tree before this filed it under the visible tier.
    if (typeof roomId !== "string" || !roomId) return;
    // NOTHING SAID BEFORE THIS TAB FIRST HAD THE CHAT (the owner's correction to J128): a chat that opens with no past
    // messages (Present) has a floor, the newest SERVER stamp this client held there when the room first offered it
    // (`Room.chatFloor`). A message stamped at or below it is not filed — not held, not shown, not counted, no chime —
    // whichever door brought it: the people list's read-back decrypting history, a re-add's first sync, a late decrypt.
    // Asked here at arrival, so a message landing before the panel has drawn the chat is held to it too. Null: no floor.
    let floor = null;
    try { floor = (typeof Room.chatFloor === "function") ? Room.chatFloor(roomId) : null; } catch (e) { floor = null; }
    if (typeof floor === "number" && !((Number(ts) || 0) > floor)) return;
    const m = _chatModel(box);
    const res = _bufFor(m, roomId).upsert(id, sender, body, failed, ts, false, tooLong);
    if (res.type === "noop") return;

    // THE BADGE IS TOUCHED FOR EVERY TIER INCLUDING THE VISIBLE ONE, and the visible one is then
    // marked read immediately below. Touching only the hidden tiers would look equivalent and is
    // not: `tierTouch` is what CREATES the row, so a tier that had only ever been read while
    // visible would have no row at all and `tierUnread` would answer false for it forever after.
    // An over-long message does not light a badge: it has nothing to read, and with its event off by
    // default a badge would point at a tier with nothing new on it.
    // CHAT COUNTS FROM THE MOMENT YOU JOIN (owner ruling, ddjp_441): history loading at entry is not new.
    // And a message is READ ON ARRIVAL only if its tier is ON SCREEN — the tier you last viewed, while the
    // chat is off screen (Compact on Queues, another right-panel tab), used to be marked read and lit nothing.
    const tier = _tierForChannel(roomId);
    const lv = _viewFor(m, roomId);
    const live = !lv.pending && (Number(ts) || 0) > (lv.liveFrom || 0);
    const onScreen = roomId === m.activeId && _onScreen("chat");
    if (tier && !failed && !tooLong && live) {
      try {
        ChatPrefs.tierTouch(tier, ts);
        if (onScreen && _chatIsLive()) ChatPrefs.tierMarkRead(tier, ts);   // read only at the bottom (ddjp_493)
      } catch (e) {}
      // A MENTION (ddjp_431): somebody else's message with this account's full Matrix ID in it. The purple
      // mark is read state like the orange one (cleared at the bottom, or once the mention is seen); the chime is for a LIVE one
      // only — never history arriving at entry, never a late decrypt of something older than the line.
      let me = null;
      try { me = MiddleLayer.me(); } catch (e) { me = null; }
      let pinged = false;
      try { pinged = !!me && sender !== me && Chat.mentions(body, me); } catch (e) { pinged = false; }
      if (pinged) {
        try {
          ChatPrefs.tierMention(tier, ts);
          if (onScreen && _chatIsLive()) ChatPrefs.tierMarkRead(tier, ts);   // read only at the bottom (ddjp_493)
        } catch (e) {}
        const v = _viewFor(m, roomId);
        if (res.type === "insert" && v.backfilled && !v.pending && (Number(ts) || 0) > (v.liveFrom || 0)) _mentionChime(m);
      }
      _renderChatPicker();
    }
    if (roomId === m.activeId) _paint(box);
  }

  // ── A REDACTION ARRIVING (J11) ─────────────────────────────────────────────────────────────
  // ROUTED TO THE CHANNEL THE REDACTION ARRIVED IN, never to the tier being viewed — and a
  // redaction from a channel that holds no buffer here changes nothing. The tree before ddjp_425
  // routed an unrecognised channel to the VISIBLE tier, so a redaction could tombstone a message of
  // the same id in a room it did not come from.
  //
  // TOMBSTONE, NOT REMOVAL. `ChatBuffer.redact` mutates the record IN PLACE, which is what makes
  // this safe: the update branch never touches `order[]`, so the row keeps its chronological slot.
  // Remove-then-reinsert would land it at the FRONT, because `_place` sorts on the ts it is handed
  // and the original is lost with the record (J11's probe, R1b). The view then draws the mark
  // in the slot the message occupied. A record this device could not decrypt keeps `failed` across
  // a redaction, so it stays out of the view — a deletion must not reveal that an unreadable
  // message existed. And a redaction for a message this client never held is a no-op: it is the
  // normal case (buffers are per channel and capped, the client may have joined after the message),
  // and a mark for a message the person never saw would create a row rather than annotate one.
  function removeChatMessage(redactedId, roomId) {
    const box = refs.chatBox || document.getElementById("chat-messages");
    if (!box || !redactedId || typeof roomId !== "string" || !roomId) return;
    const m = _chatModel(box);
    const buf = m.bufs[roomId];              // never `_bufFor` — a redaction must not CREATE a buffer
    if (!buf || !buf.redact(redactedId)) return;
    if (roomId === m.activeId) _paint(box);
  }

  // Wire the scroll handler once per box: collapse back to the cap when we return to the bottom.
  function _ensureChatScrollWired(box) {
    if (!box || box.dataset.scrollWired) return;
    box.dataset.scrollWired = "1";
    box.addEventListener("scroll", () => {
      // Scrolling up no longer loads older messages (owner ruling, ddjp_492): a room chat is its last twenty and
      // what arrives after.
      if (_chatAtBottom(box)) { if (box.children.length > CHAT_DOM_CAP) _paint(box); }
    });
  }



  // ── ENTRY: EVERY READABLE TIER, ITS LAST CHAT_BACKFILL, ONCE ────────────────────────────────
  // One fetch per tier channel through `Chat.backfillRecent(count, chatId)`, which refuses a channel
  // this client may not receive from. Undecryptable backfilled messages are dropped before they
  // reach the buffer, so they never surface an error row. The SDK's scrollback re-fires
  // `Event.decrypted` for older history while the fetch runs; those land in the SAME channel buffer
  // through `addChatMessage`, and the view shows the last CHAT_BACKFILL until the fetch returns and
  // the anchor is set — so the flood can neither duplicate nor reverse anything.
  async function _backfillOne(box, channelId) {
    const m = _chatModel(box);
    const v = _viewFor(m, channelId);
    const opened = Object.create(null);   // the ids the read returned: what this chat opens with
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
      // THE LIVE LINE (ddjp_431): the newest stamp held once history has landed. A mention newer than this
      // is somebody speaking now and may chime; one at or below it is history and only badges.
      v.liveFrom = buf.ids().reduce((mx, k) => Math.max(mx, (buf.get(k) || {}).ts || 0), 0);
      // ── THE CHAT OPENS ON WHAT THE READ RETURNED, AND WHAT IS SAID AFTER GOES UNDER IT (the owner's correction to J128,
      // ddjp_665: "for all chats except present, we try to pull up last 20 messages / we place them, dont make mistakes in
      // order, and rpesent takes over under it") ───────────────────────────────────────────────────────────────────────────
      // The line is the OLDEST message the read returned (by the buffer's own (ts, id) order; an over-long one counts, shown
      // or not) — its last twenty readable in the window, or fewer when the window holds fewer. Nothing else held counts.
      // 664 measured the line over EVERYTHING HELD: with more than twenty rows drawn, at the twentieth from the end; with
      // twenty or fewer, at the oldest readable held. What is held at that moment is the twenty and whatever arrived while
      // the read was out — the people list's read-back decrypting older history, a late decrypt, a message said meanwhile —
      // so, DRIVEN on 664 through the real bridge and this panel (`check-chat-picker` PART K): a window of seven drew twenty,
      // thirteen of them older, with or without a page landing, and a message said while the chat opened pushed out the
      // oldest of the twenty. (650's correction, "nothing older than what it opened with", is this rule: it took "what it
      // opened with" from what was held rather than from what the read returned.) With nothing returned, the line is the
      // newest server stamp this client held in the chat when the room offered it (`Room.chatOpenedAt`; the go-forward
      // line's stamp if that is unread): only what is said after shows. A later arrival older than the line is held but
      // never drawn, and is below `liveFrom`, so it lights no dot and plays nothing. Present's own floor is `Room.chatFloor`,
      // at the door.
      let first = null;
      for (const k of buf.ids()) { if (opened[k]) { const r = buf.get(k); first = { ts: r.ts, key: k }; break; } }
      if (!first) {
        let s = null;
        try { s = (typeof Room.chatOpenedAt === "function") ? Room.chatOpenedAt(channelId) : null; } catch (e) { s = null; }
        if (typeof s !== "number" && typeof m.feedFromTs === "number" && m.feedFromTs > 0) s = m.feedFromTs;
        if (typeof s === "number") first = { ts: s, key: "\uffff" };   // the stamp itself is before: nothing at it shows
      }
      v.anchor = first || ALL_HELD;   // no server stamp of any kind to measure by: what arrives is shown
      if (channelId === m.activeId) _paint(box);
    }
  }
  // A tier that has not been backfilled yet — every tier at entry, and one that appears later (a
  // room upgrade, a presence join) when the resolution is next synced.
  // PRESENT OPENS WITH NO PAST MESSAGES (J128, the owner's): a tier whose resolution says `pastMessages: false` asks for
  // nothing — its view is everything that arrives from now, and it is held for the session like any other chat's.
  function _backfillMissing(box, res) {
    const m = _chatModel(box);
    const jobs = [];
    for (const t of ((res && res.tiers) || [])) {
      if (!t || typeof t.id !== "string" || !t.id) continue;
      const v = _viewFor(m, t.id);
      if (v.backfilled || v.pending) continue;
      if (t.pastMessages === false) { v.backfilled = true; v.anchor = ALL_HELD; v.liveFrom = 0; continue; }
      v.pending = true;
      jobs.push(_backfillOne(box, t.id));
    }
    return Promise.all(jobs);
  }

  // Start the room's chat: bind the box to the resolver's channel, draw the go-forward line, and
  // backfill every readable tier. Order-independent — it reads the resolution itself, so it no
  // longer depends on a caller having seeded the box's tier first (the H1 ordering hazard).
  async function startChat(box) {
    box = box || refs.chatBox;
    if (!box) return;
    const m = _chatModel(box);
    if (m.started) return;
    m.started = true;
    _ensureChatScrollWired(box);
    _armAudio();
    _wireAlarm();   // J68: the bot's wake-up alarm, once per page
    // CHAT COUNTS FROM JOINING (owner ruling, ddjp_441): last session's tier markers are dropped, so nothing old
    // lights a chat dot; DMs keep theirs (they carry over). The levels' "seen" marks start over with the room.
    try { ChatPrefs.tierClear(); } catch (e) {}
    _seenAt.social = 0; _seenAt.chat = 0;
    const r = _resolveTiers();
    m.activeId = r.activeId || null;
    // THE GO-FORWARD LINE: the newest SERVER stamp this client holds as the chat starts. The join
    // path awaits every channel's replay before the screen is entered, so history is already in and
    // none of it reads as new. `newestTs` is measured over everything held, not only narrated rows.
    let f = null;
    try { f = Room.recentEvents({ limit: 1 }); } catch (e) { f = null; }
    m.feedFromTs = (f && typeof f.newestTs === "number" && isFinite(f.newestTs)) ? f.newestTs : 0;
    m.feed = [];
    _wireChatPicker();
    _applySendState();
    _paint(box);
    _renderChatPicker();
    await _backfillMissing(box, r);
  }

  // The resolution moved — the room's main chat changed, a tier appeared or went. A device following
  // the room follows it; one with an override stays (that is the resolver's rule, not this panel's).
  // A channel that is new since entry gets its backfill.
  function syncChatTier(box) {
    box = box || refs.chatBox;
    if (!box) return;
    const m = _chatModel(box);
    const r = _resolveTiers();
    const was = m.activeId;
    m.activeId = r.activeId || null;
    // THE TYPING LOCK STARTS HERE AND NOWHERE ELSE (J128): a pick is `_selectChatTier`, so a change seen here is one this
    // person did not make. Only from a chat to a different one, only with text in the box, never at the chat's start.
    if (m.started && was && m.activeId !== was && _draftHeld()) _setChatLock(m, true);
    const st = _noteState();
    if (m.activeId && st && st.stay === CHAT_CONNECTING_NOTE) _noteChatStay("");   // the chat is here now
    if (m.started) _backfillMissing(box, r);
    _applySendState();   // the last readable chat gone, or one back (`ddjp_670`)
    _paint(box);
    _renderChatPicker();
  }

  // ────────────────────────────────────────────────────────────────────────────────────────

  // ────────────────────────────────────────────────────────────────────────────────────────
  // ══ EXPORTS
  // ────────────────────────────────────────────────────────────────────────────────────────

  return {
    _onStarPress, _onVotePress, _starBtn, _voteBtn, _syncNpButtons, _npReactRecord,   // J130: ★/▲ as a record
    renderDMPanel, _dmResetToList, _openDMFromAction, _wireDMPanel, _renderDMBadge,
    openLobbyDM, closeLobbyDM, lobbyDMOpen,   // J83: the DM panel in the lobby (E3)
    reflectDoor,   // one at a time (`ddjp_689`): a chat invite's buttons wait while another join or leave runs
    _settingDisplayName, _renderChatPicker, _closeChatPicker, removeChatMessage, _repaintChat,
    addChatMessage, startChat, renderChat, syncChatTier, _chatRow, feedSince, _feedRow,
    _noteChatStay, _noteChatOnce, _noteTooLong, _noteChatSent, _noteChatConnecting,   // J128: the note strip
    chatLocked: _chatLocked,                                                         // J128: the typing lock, for the send
    chatGone: _chatGone,                                                             // no chat to send to (`ddjp_670`), for the send
    insertMention, _mentionInsert, previewChime, _resetDMChimeGap, _renderLevelDots,
    alarmUpdate, previewAlarm,   // J68: the bot's wake-up alarm
  };
})();
