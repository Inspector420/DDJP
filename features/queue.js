// File-056  Queue
// Job:      reads the queue of DJs of the room, and sends everything that changes it. It keeps no queue of its own
// Rules:    Rule-128  A song is one text: its service and its ID
//           Rule-075  Only a tab that is up to date may send
// Lessons:  -
// History:  -

// --- Block-323  Listen to the room
// It also needs what the room refused, so it hears every event of these kinds as it comes in.
// Rules:    Rule-025  Three events change the song: listen to all
// History:  History-041  Refused acts go through the middle layer too
const Queue = (() => {
  let eventsChannel = null;
  const _subs = [];
  const _stateListeners = [];
  // When a moderator last took a song from this DJ. It only makes a button grey for 3 seconds, the room never looks
  // at it.
  const _lastStrikeTs = Object.create(null);
  const STRIKE_COOLDOWN_MS = 3000;

  const TYPES = [
    "ddjp.dj.join", "ddjp.dj.declare", "ddjp.dj.leave",
    "ddjp.dj.play", "ddjp.dj.skip", "ddjp.media.skip", "ddjp.dj.move",
    "ddjp.dj.remove", "ddjp.dj.strike", "ddjp.dj.reset", "ddjp.dj.order", "ddjp.dj.undeclare",
    "ddjp.dj.vote", "ddjp.dj.save", "ddjp.count.set"   // only for the numbers on the screen
  ];

  function _cleanup() {
    for (const s of _subs) MiddleLayer.off("arrivalStamp", s.fn, s.kinds);
    _subs.length = 0;
  }

  function init(channel) {
    _cleanup();
    eventsChannel = channel;
    for (const k in _lastStrikeTs) delete _lastStrikeTs[k];
    const notify = () => _notify();
    // First keep the time, then tell the screen. The other way around, the button did not turn grey.
    const onStrike = (e) => {
      try { const x = e && e.content && e.content.x; if (x) _lastStrikeTs[x] = (typeof e.ts === "number" ? e.ts : 0); } catch (err) {}
      _notify();
    };
    const hear = (fn, of) => { const kinds = { of: of }; MiddleLayer.on("arrivalStamp", fn, kinds); _subs.push({ fn: fn, kinds: kinds }); };
    hear(notify, TYPES.filter((t) => t !== "ddjp.dj.strike"));
    hear(onStrike, ["ddjp.dj.strike"]);
    // Once for the whole page. An engine that cannot tell this throws, and then the next room tries again.
    if (!_historyHeard) {
      try { MiddleLayer.on("songHistory", _historyChanged); _historyHeard = true; } catch (e) {}
    }
    Logger.debug("Queue: init on " + channel);
  }

  function destroy() {
    _cleanup(); eventsChannel = null;
    for (const w of Array.from(_waits)) { try { w.cancel(); } catch (e) {} }
    _waits.clear();
  }
  const _waits = new Set();   // sends that wait until this tab may act: { cancel }

  function onStateChange(fn) { if (fn && !_stateListeners.includes(fn)) _stateListeners.push(fn); }
  function _notify() {
    const s = MiddleLayer.roomState();
    for (const fn of _stateListeners) { try { fn(s); } catch (e) { Logger.warn("Queue sub: " + e.message); } }
  }
  // The history is written after the queue changed, and sometimes without that. So it has a signal of its own.
  const _historyListeners = [];
  let _historyHeard = false;
  function onHistoryChange(fn) { if (fn && !_historyListeners.includes(fn)) _historyListeners.push(fn); }
  function _historyChanged() {
    for (const fn of _historyListeners) { try { fn(); } catch (e) { Logger.warn("Queue history sub: " + e.message); } }
  }

  // --- Block-324  Read queue and history
  // Without an open room you get an empty room, never null: the History tab reads the counts without looking first.
  const _NO_ROOM = Object.freeze({ nowPlaying: null, rotation: Object.freeze([]) });
  function getState() { return MiddleLayer.roomState() || _NO_ROOM; }
  function getRotation() { return getState().rotation || []; }
  function getNowPlaying() { return getState().nowPlaying || null; }
  function historyAddedAt(user, songKey, beforeTs) {
    try { return MiddleLayer.addedAt(user, songKey, beforeTs); }
    catch (e) {}
    return null;
  }
  // A phone can stop a hidden tab, so save the history now.
  try {
    if (typeof document !== "undefined" && document.addEventListener) {
      document.addEventListener("visibilitychange", () => {
        try { if (document.visibilityState === "hidden" && typeof MiddleLayer !== "undefined") MiddleLayer.act("history.saveNow"); }
        catch (e) {}
      });
    }
  } catch (e) {}
  function historyReach() {
    try {
      const h = MiddleLayer.songHistory();
      if (h) return h.reach;
    } catch (e) {}
    return null;
  }

  // Not from the state of the room: that begins again at the last save point, and the tab would be empty.
  function recentHistory(limit) {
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

  // --- Block-325  Wait until this tab may send
  // Every send asks here first, and a new one must do that too. It waits 15 seconds at most, and then it is refused.
  const LIVE_WAIT_MS = 15000;

  function _mayWrite(what) {
    try {
      const fit = MiddleLayer.mayAct();   // null: we cannot tell, so go on
      if (fit && fit.ok === false) {
        Logger.info("Queue: holding " + what + " until this client is live again — " + fit.reason);
        return { ok: false, reason: fit.reason, retrying: true };
      }
    } catch (e) {}
    return { ok: true };
  }

  // Never rejects. May we send already? Then it must not wait even a moment: others count on that.
  function _awaitWritable(what, first) {
    if (!first || first.ok) return Promise.resolve(first || { ok: true });
    return new Promise((resolve) => {
      let done = false;
      let listener = null, timer0 = null;
      let finish = (v) => { if (!done) { done = true; resolve(v); } };
      // Always let go of the listener, or this wakes up again every time the tab comes back.
      const letGo = () => { try { if (listener) MiddleLayer.off("mayAct", listener); } catch (e) {} listener = null; };
      listener = () => {
        if (done) { letGo(); return; }
        const again = _mayWrite(what);
        if (!again.ok) return;   // woken for nothing
        clearTimeout(timer0);
        letGo();
        Logger.info("Queue: live again — sending " + what + " now");
        finish({ ok: true });
      };
      // Listen first, then the timer. An engine that cannot tell throws here, and then there is no waiting at all.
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

  // --- Block-326  Send the queue acts
  // Each one gives back { eventId, l }, so that you can ask if the room took it (MiddleLayer.landed). Or it gives
  // { ok: false, reason } when nothing was sent.
  function _notASong(what, ids) {
    for (const v of ids) {
      if (Songs.isKey(v)) continue;
      Logger.warn("Queue: refusing " + what + " — " + JSON.stringify(v) + " is not a song key (a service and its id, `yt:…`)");
      return { ok: false, reason: "not a song key", retrying: false };
    }
    return null;
  }

  async function submitSong(songKey, url) {
    if (songKey) { const no = _notASong("a song", [songKey]); if (no) return no; }
    { const w = _mayWrite("a song"); if (!w.ok && !(await _awaitWritable("a song", w)).ok) return w; }
    if (!eventsChannel || !songKey) return;
    // This also joins. The link is made from the key and url is not used, so that every app makes the same link.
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
  // For moderators: takes one song out of the queue of someone else.
  async function strike(userId, songKey) {
    if (songKey) { const no = _notASong("a strike", [songKey]); if (no) return no; }
    { const w = _mayWrite("a strike"); if (!w.ok && !(await _awaitWritable("a strike", w)).ok) return w; }
    if (!eventsChannel || !userId || !songKey) return;
    return await MiddleLayer.act("dj.strike", { x: userId, v: songKey });
  }
  function lastStrikeTs(userId) { return _lastStrikeTs[userId] || 0; }
  async function reset() {
    { const w = _mayWrite("a reset"); if (!w.ok && !(await _awaitWritable("a reset", w)).ok) return w; }
    if (!eventsChannel) return;
    return await MiddleLayer.act("dj.reset", {});
  }
  async function reorder(songKeys) {
    if (Array.isArray(songKeys)) { const no = _notASong("a reorder", songKeys); if (no) return no; }
    { const w = _mayWrite("a reorder"); if (!w.ok && !(await _awaitWritable("a reorder", w)).ok) return w; }
    if (!eventsChannel || !Array.isArray(songKeys) || songKeys.length === 0) return;
    return await MiddleLayer.act("dj.order", { o: songKeys.slice() });
  }
  // Takes back one of my own songs that did not play yet. This is not a skip.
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
