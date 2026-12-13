// features/queue.js
// The room queue = the DJ rotation. Reads { nowPlaying, rotation } from the
// stream and emits the ddjp.dj.* events. Every send goes to the highest-rank
// channel we can write to (room.js passes it in), so the event carries our rank
// via channel origin. Move/remove/reset are rank-gated in the reducer.
// Every song these sends name is a KEY (`yt:` + YouTube's id, `core/songs.js`): the join's `v` and `u`, a strike's and an
// undeclare's `v`, every entry of an order's `o`. A song that is not a key never reaches the wire — `_notASong` refuses the
// send by name — so a room made by this build holds no bare id (the owner's: rooms made before it stop working, and there
// is no second way of reading one). `check-song-services` PART B drives every send.
// Depends on: MiddleLayer (3b: every read, send and wait), Songs, Logger — and StreamManager in ONE place, the shortcut
// block in `init` (Queue's typed listener for refused acts).
// THE SENDS GO THROUGH `MiddleLayer.act` (3b), which answers the transport's `{ eventId, l }`; the transport chooses the channel
// from the open room's handle. `eventsChannel`, the channel Room hands `init`, is kept as the "connected" mark only.

const Queue = (() => {
  let eventsChannel = null;
  const _subs = [];
  const _stateListeners = [];
  // Advisory strike cooldown (display-level, reducer-inert): server ts of the last
  // ddjp.dj.strike per TARGET DJ, recorded BEFORE the strike's notice goes out (`init`). The UI
  // greys that DJ's remove-song button until
  // ServerClock.serverNow() >= ts + STRIKE_COOLDOWN_MS. The reducer never reads this —
  // it's timing/UX only, so it can't affect derived truth (no wall-clock in derive).
  const _lastStrikeTs = Object.create(null);
  const STRIKE_COOLDOWN_MS = 3000;

  // ddjp.media.skip advances the room like any other advance; leaving it out meant the panel did
  // not repaint when the availability escape fired, so the queue showed a song that had already
  // ended. Same omission Playback had on its own list.
  const TYPES = [
    "ddjp.dj.join", "ddjp.dj.declare", "ddjp.dj.leave",
    "ddjp.dj.play", "ddjp.dj.skip", "ddjp.media.skip", "ddjp.dj.move",
    "ddjp.dj.remove", "ddjp.dj.strike", "ddjp.dj.reset", "ddjp.dj.order", "ddjp.dj.undeclare",
    // Count-affecting (derived into state.counts): a remote vote/save/owner-set must
    // notify state listeners too, so the ★/▲ counts repaint without the local user acting.
    "ddjp.dj.vote", "ddjp.dj.save", "ddjp.count.set"
  ];

  // ══ SHORTCUT: QUEUE'S TYPED LISTENER FOR REFUSED ACTS (3b; the owner's 33rd, item 1, his words: "Queue keeps its own listener
  // for refused acts in 3b, so the Feed and the strike cooldown behave exactly as today; everything else in Queue moves. Name it
  // as a shortcut in one place, with a check that lists it and fails if any other feature copies it, and put its removal in
  // package 5's statement.") ════════════════════════════════════════════════════════════════════════════════════════════
  // WHY IT STAYS: the middle layer's `on("roomState")` fires only when the room's state moved (his Q2), and two things here
  // need to hear entries the room REFUSED: the screens' `Queue.onStateChange` listener is the only live redraw of Gear → Feed,
  // which shows refused acts in red with the room's reason, and a refused strike restarts its target's ✕🎵 grey (`onStrike`).
  // THIS IS ITS ONE PLACE: `_cleanup` and the typed loop in `init`, the only `StreamManager` names in this file.
  // `check-refused-listener` lists it, and fails if any other feature or moved file subscribes to StreamManager itself.
  // REMOVED BY: package 5's statement, when the Feed becomes the layer's fact.
  function _cleanup() {
    for (const s of _subs) StreamManager.off(s[0], s[1]);
    _subs.length = 0;
  }

  function init(channel) {
    _cleanup();
    eventsChannel = channel;
    for (const k in _lastStrikeTs) delete _lastStrikeTs[k];   // per-room cooldown state
    const notify = () => _notify();
    // ── A STRIKE'S TIME IS RECORDED, THEN THE ROOM QUEUE IS TOLD — IN ONE HANDLER (J130's correction, `ddjp_661`) ──────────
    // The time was recorded by a second handler, subscribed after the notify, and `StreamManager.on` calls a type's handlers
    // in the order they subscribed: the room queue redrew while `lastStrikeTs` still read 0, so ✕🎵 stayed live, no timer
    // was set, and nothing redrew it after. One handler holds the order now, whatever was subscribed before or after it.
    // It takes the strike's place in the loop, so no other listener moves relative to the queue's notice. The time is the
    // event's `ts`, the server's stamp (advisory display cooldown; the reducer reads no time).
    const onStrike = (e) => {
      try { const x = e && e.content && e.content.x; if (x) _lastStrikeTs[x] = (typeof e.ts === "number" ? e.ts : 0); } catch (err) {}
      _notify();
    };
    for (const t of TYPES) {
      const fn = (t === "ddjp.dj.strike") ? onStrike : notify;
      StreamManager.on(t, fn); _subs.push([t, fn]);
    }
    // ══ END OF THE SHORTCUT ══════════════════════════════════════════════════════════════════════════════════════════════
    // SONG HISTORY'S NOTICE, PASSED ON ONCE A PAGE (J130's correction, `ddjp_662`) — at the first room's `init`, when the room's
    // transport is bound; never again and never removed, as the screen's own listener is wired once a page (ui/screens.js).
    // Heard through the middle layer (`on("songHistory")`, 3b); an engine that cannot tell it throws, and the next `init` asks again.
    if (!_historyHeard) {
      try { MiddleLayer.on("songHistory", _historyChanged); _historyHeard = true; } catch (e) { /* not heard yet */ }
    }
    Logger.debug("Queue: init on " + channel);
  }

  // THE ROOM'S LEAVE (J83): a send still held for this client to become live belongs to the room being left — it is answered
  // `left` at once, its timer and its live-listener gone, and nothing is sent (E4: leaving sends nothing for the person).
  function destroy() {
    _cleanup(); eventsChannel = null;
    for (const w of Array.from(_waits)) { try { w.cancel(); } catch (e) {} }
    _waits.clear();
  }
  const _waits = new Set();   // the sends held for this client to become live, each { cancel }

  function onStateChange(fn) { if (fn && !_stateListeners.includes(fn)) _stateListeners.push(fn); }
  function _notify() {
    const s = MiddleLayer.roomState();
    for (const fn of _stateListeners) { try { fn(s); } catch (e) { Logger.warn("Queue sub: " + e.message); } }
  }
  // ── SONG HISTORY WROTE (J130's correction, `ddjp_662`) ─────────────────────────────────────────────────────────────────────
  // The History tab heard only `onStateChange`, and song history is written AFTER it on a page's first room (this module's
  // `init` subscribes before the transport's history feed, once a page) and with no queue event at all when a tab that was not
  // settled pays the refresh it owes, or the engine trims, follows a save point or moves on. Song history now says when it
  // wrote, through the middle layer (`on("songHistory")`); this passes it on, because ui/ may only reach a feature —
  // the same reason `recentHistory` is delegated here. No argument: the tab reads what it shows and compares its record.
  const _historyListeners = [];
  let _historyHeard = false;
  function onHistoryChange(fn) { if (fn && !_historyListeners.includes(fn)) _historyListeners.push(fn); }
  function _historyChanged() {
    for (const fn of _historyListeners) { try { fn(); } catch (e) { Logger.warn("Queue history sub: " + e.message); } }
  }

  // --- reads ---
  // THE SCREENS' AND ROOM'S PASS-THROUGHS (the owner's Q9: kept for them until they move), each reading the middle layer.
  // WITH NO ROOM OPEN the layer's `roomState()` answers null (cannot tell, his answer 4), and `getState` KEEPS TODAY'S answer
  // there, an empty room — nothing playing, nobody in the rotation, no counts — because the History pane reads
  // `Queue.getState().counts` unguarded (`ui/panels.js`), and a null there would change what a person sees (his answer 4:
  // named on STATUS §What is owed). `getRotation` and `getNowPlaying` answer as they did: `[]` and `null`.
  const _NO_ROOM = Object.freeze({ nowPlaying: null, rotation: Object.freeze([]) });
  function getState() { return MiddleLayer.roomState() || _NO_ROOM; }
  function getRotation() { return getState().rotation || []; }
  function getNowPlaying() { return getState().nowPlaying || null; }
  // The repeat rule's other half (J73 Q10): when `user` last added `songKey`, up to `beforeTs`.
  function historyAddedAt(user, songKey, beforeTs) {
    try { return MiddleLayer.addedAt(user, songKey, beforeTs); }
    catch (e) {}
    return null;
  }
  // STORED WHEN THE TAB HIDES (J73 job 6, Q9): a phone backgrounding the app must not lose what the
  // debounce had not written yet.
  try {
    if (typeof document !== "undefined" && document.addEventListener) {
      document.addEventListener("visibilitychange", () => {
        try { if (document.visibilityState === "hidden" && typeof MiddleLayer !== "undefined") MiddleLayer.act("history.saveNow"); }
        catch (e) {}
      });
    }
  } catch (e) {}
  // How much of the room the history actually accounts for. Delegated for the same reason
  // recentHistory is: `History` is a backend module and ui/ may only reach a feature.
  function historyReach() {
    try {
      const h = MiddleLayer.songHistory();
      if (h) return h.reach;
    } catch (e) {}
    return null;
  }

  // Newest-first (optionally limited) play history for display, delegated through the
  // middle layer (`songHistory`, the transport's `roomHistory`) — the app never reaches into a
  // backend internal (check-boundaries).
  function recentHistory(limit) {
    // ── READ THE MODULE THAT KEEPS ITS OWN LIST, NOT THE LIVE FOLD ──────────────────────────
    // The fold's history is deliberately not seeded from a checkpoint, so once a client trims to
    // its floor the fold's list restarts there and the pane empties. `History` accumulates instead
    // and can page back past the floor, which is the whole reason it was separated.
    try {
      const h = MiddleLayer.songHistory({ limit: limit });
      const rows = h ? h.rows : null;
      if (Array.isArray(rows)) return rows;
    } catch (e) {}
    return [];
  }

  function myId() { return MiddleLayer.me(); }
  function myPending() {
    const me = myId();
    const e = getRotation().find(r => r.user === me);
    return e ? e.pending : [];
  }

  // --- actions ---
  // submitSong = join with a song. Works whether or not we're already a member,
  // so the personal queue can feed songs in without tracking membership.
  // ── DO NOT SPEAK BEFORE YOU KNOW WHERE THE ROOM IS ──────────────────────────────────────
  // ONE HELPER, EVERY SENDER. This began as a check inside submitSong alone, and that was not
  // enough: the reconcile also calls undeclare and reorder, so the same window stayed open behind
  // two other doors. A room still diverged on reload with only submitSong gated — the advance
  // chain agreed (both clients moved to the next song together) while the ROTATION did not, which
  // is the signature of one client holding queue events the other refused.
  //
  // The queue reconciles against derived state, so on a reload it sees its songs "missing" while
  // replay is still running and tries to correct the room. Those sends carry positions below the
  // room's head: the sender accepts them (its own head is legitimately low at that instant) and
  // everyone else refuses them as backdated.
  //
  // Gating one call is the bug this codebase keeps repeating — a rule reached by SOME of the paths
  // that need it. Anything here that writes to the room asks first.
  // ── IT SAID "WILL RETRY WHEN LIVE" AND NOTHING RETRIED ────────────────────────────────────────
  // Reported from a live room: a song offered while the session was not live was logged as deferred
  // and then **dropped**. The message named a mechanism that did not exist — every caller simply
  // returned `{ retrying: true }` and nobody ever looked at it again. A person sees a click that
  // does nothing, and the log says the opposite of what happened.
  //
  // It bites hardest when the tab is not focused, because that is when a session goes quiet — so
  // "add a song, then go and look at something else" loses the song.
  //
  // NOW IT ACTUALLY WAITS. `onAuthorReady` is the hook the transport already exposes for exactly
  // this (heard through the middle layer, `on("mayAct")`, since 3b), and it is the one `backends/backend2/runner.js` uses to hold its own writes until the
  // clock has caught up. Every caller here is `async` and already awaits, so waiting costs them
  // nothing. The timeout is the honest part: if liveness never comes back the act is refused with a
  // reason rather than hanging a promise nobody resolves.
  const LIVE_WAIT_MS = 15000;

  function _mayWrite(what) {
    try {
      const fit = MiddleLayer.mayAct();   // null: no engine answers — unknown is not a no
      if (fit && fit.ok === false) {
        Logger.info("Queue: holding " + what + " until this client is live again — " + fit.reason);
        return { ok: false, reason: fit.reason, retrying: true };
      }
    } catch (e) { /* unknown is not a no */ }
    return { ok: true };
  }

  // Resolves `{ ok: true }` once this client may author, or a refusal if it does not become live
  // within the window. Never rejects: a caller's `if (!w.ok) return w` stays exactly as it was.
  // `first` is the refusal the caller already has, so THE LIVE PATH NEVER BECOMES ASYNCHRONOUS.
  // An earlier version awaited unconditionally and moved every send one microtask later; guards that
  // call `UserQueue.joinRoomQueue()` without awaiting then asserted before the send had happened.
  // A fix that changes when a working path runs is a fix that breaks the working path.
  function _awaitWritable(what, first) {
    if (!first || first.ok) return Promise.resolve(first || { ok: true });
    return new Promise((resolve) => {
      let done = false;
      let listener = null, timer0 = null;
      let finish = (v) => { if (!done) { done = true; resolve(v); } };
      // ONE-SHOT (`ddjp_558`): the listener is removed when the wait resolves, either way, so it never wakes a second time — the
      // owner's log printed "live again — sending a song now" again at every later go-live, from listeners nothing removed.
      const letGo = () => { try { if (listener) MiddleLayer.off("mayAct", listener); } catch (e) {} listener = null; };
      listener = () => {
        if (done) { letGo(); return; }
        const again = _mayWrite(what);
        if (!again.ok) return;               // a spurious wake; keep waiting for a real one
        clearTimeout(timer0);
        letGo();
        Logger.info("Queue: live again — sending " + what + " now");
        finish({ ok: true });
      };
      // HEARD FIRST, THEN THE TIMER (3b): an engine that cannot tell when this client may act again throws here, and the refusal
      // stands at once with no timer armed — as before 3b, when a transport without `onAuthorReady` was never waited on.
      try { MiddleLayer.on("mayAct", listener); } catch (e) { listener = null; finish(first); return; }
      timer0 = setTimeout(() => {
        Logger.warn("Queue: gave up holding " + what + " — this client did not become live");
        letGo();
        finish({ ok: false, reason: first.reason, retrying: false });
      }, LIVE_WAIT_MS);
      const held = { cancel: () => { clearTimeout(timer0); letGo(); finish({ ok: false, reason: "the room was left", retrying: false }); } };
      _waits.add(held);
      const finish0 = finish;
      finish = (v) => { _waits.delete(held); finish0(v); };
    });
  }

  // ── A SONG GOES ON THE WIRE ONLY AS A KEY ────────────────────────────────────────────────────────────────────────────
  // Asked by every send that names a song, before anything else it does: the refusal for the FIRST song that is not a key,
  // or null. The refusal is the same shape as the live-wait's (`{ ok: false, reason }`), so a caller following its send
  // (UserQueue's `_follow`) stops waiting on it rather than reading a silence.
  function _notASong(what, ids) {
    for (const v of ids) {
      if (Songs.isKey(v)) continue;
      Logger.warn("Queue: refusing " + what + " — " + JSON.stringify(v) + " is not a song key (a service and its id, `yt:…`)");
      return { ok: false, reason: "not a song key", retrying: false };
    }
    return null;
  }

  // EVERY SEND BELOW RETURNS WHAT WAS SENT — `{ eventId, l }` from the transport, through `MiddleLayer.act` — so a caller
  // can ask whether the room took it (J65; `MiddleLayer.landed`). A refusal before sending still
  // returns its `{ ok: false, reason }` object, exactly as before.
  async function submitSong(songKey, url) {
    if (songKey) { const no = _notASong("a song", [songKey]); if (no) return no; }
    { const w = _mayWrite("a song"); if (!w.ok && !(await _awaitWritable("a song", w)).ok) return w; }
    if (!eventsChannel || !songKey) return;
    // URL CANONICALIZATION: the on-wire `u` is ALWAYS
    // the canonical link derived purely from the song's key (`Songs.linkOf`) — never the
    // raw pasted string. This makes `u` a pure function of `v`, so a witness's compact record
    // can drop it and rebuild it byte-for-byte (Vouch). The only thing discarded is a
    // pasted `?t=` timestamp the app never reads. `url` stays in the signature for callers but
    // is intentionally unused. Unconditional: every room this app creates canonicalises.
    return await MiddleLayer.act("dj.declare", { v: songKey, u: Songs.linkOf(songKey) });
  }
  async function join() {
    { const w = _mayWrite("a join"); if (!w.ok && !(await _awaitWritable("a join", w)).ok) return w; }
    if (!eventsChannel) return;
    return await MiddleLayer.act("dj.join", {});
  }
  async function leave() {
    { const w = _mayWrite("a leave"); if (!w.ok && !(await _awaitWritable("a leave", w)).ok) return w; }
    if (!eventsChannel) return;
    return await MiddleLayer.act("dj.leave", {});
  }
  async function move(userId, afterUserId) {
    { const w = _mayWrite("a move"); if (!w.ok && !(await _awaitWritable("a move", w)).ok) return w; }
    if (!eventsChannel || !userId) return;
    return await MiddleLayer.act("dj.move", { x: userId, after: afterUserId || null });
  }
  async function remove(userId) {
    { const w = _mayWrite("a remove"); if (!w.ok && !(await _awaitWritable("a remove", w)).ok) return w; }
    if (!eventsChannel || !userId) return;
    return await MiddleLayer.act("dj.remove", { x: userId });
  }
  // Strike ONE specific declared song from a target DJ's buffer (ddjp.dj.strike) — the
  // moderator counterpart to undeclare. Staff+ / rank-blind, gated in the reducer. Total:
  // an unknown target or a songKey not in their buffer is a clean no-op.
  async function strike(userId, songKey) {
    if (songKey) { const no = _notASong("a strike", [songKey]); if (no) return no; }
    { const w = _mayWrite("a strike"); if (!w.ok && !(await _awaitWritable("a strike", w)).ok) return w; }
    if (!eventsChannel || !userId || !songKey) return;
    return await MiddleLayer.act("dj.strike", { x: userId, v: songKey });
  }
  // Advisory strike cooldown (display-level): the server ts of the last strike against
  // `userId` (0 if none). The UI greys that DJ's remove-song button until
  // ServerClock.serverNow() >= this + STRIKE_COOLDOWN_MS. Never read by the reducer.
  function lastStrikeTs(userId) { return _lastStrikeTs[userId] || 0; }
  async function reset() {
    { const w = _mayWrite("a reset"); if (!w.ok && !(await _awaitWritable("a reset", w)).ok) return w; }
    if (!eventsChannel) return;
    return await MiddleLayer.act("dj.reset", {});
  }
  // Reorder MY declared buffer. songKeys is the desired order (front = next to
  // play). The reducer applies it in sorted order, so the outcome is consensus.
  async function reorder(songKeys) {
    if (Array.isArray(songKeys)) { const no = _notASong("a reorder", songKeys); if (no) return no; }
    { const w = _mayWrite("a reorder"); if (!w.ok && !(await _awaitWritable("a reorder", w)).ok) return w; }
    if (!eventsChannel || !Array.isArray(songKeys) || songKeys.length === 0) return;
    return await MiddleLayer.act("dj.order", { o: songKeys.slice() });
  }
  // Remove ONE song from MY OWN declared buffer WITHOUT playing it (ddjp.dj.undeclare).
  // Sender-only (the reducer gates it to the sender's own buffer, no rank needed);
  // the reducer is total (unknown/already-played id is a no-op) and converges. This
  // is the "take a declared song back off the room queue" primitive (14 §4b) — NOT a
  // skip (the now-playing song is never in a buffer).
  async function undeclare(songKey) {
    if (songKey) { const no = _notASong("an undeclare", [songKey]); if (no) return no; }
    { const w = _mayWrite("an undeclare"); if (!w.ok && !(await _awaitWritable("an undeclare", w)).ok) return w; }
    if (!eventsChannel || !songKey) return;
    return await MiddleLayer.act("dj.undeclare", { v: songKey });
  }

  return {
    init, destroy, onStateChange, onHistoryChange,
    getState, getRotation, getNowPlaying, recentHistory, historyAddedAt, historyReach, myId, myPending,
    submitSong, join, leave, move, remove, strike, reset, reorder, undeclare,
    lastStrikeTs, STRIKE_COOLDOWN_MS
  };
})();
