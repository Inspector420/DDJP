// File-016  Session
// Job:      knows if this tab is caught up with the room, because only then it may send something
// Rules:    Rule-075  Only a tab that is up to date may send
//           Rule-032  Never pause a tab because it is hidden
// Lessons:  -
// History:  -

// --- Block-126  The five states
// The questions in this block only calculate, so tests can ask them directly.
const Session = (() => {

  const COLD        = "cold";   // no room is open
  const REPLAYING   = "replaying";   // reading the past of the room
  const CATCHING_UP = "catching-up";   // connected, but messages still stream in
  const LIVE        = "live";   // the only state that may send
  const SUSPENDED   = "suspended";   // we were away, and do not know what we missed

  const PHASES = [COLD, REPLAYING, CATCHING_UP, LIVE, SUSPENDED];

  // A sign of life is a heartbeat or an answer of the server. A hidden tab gets one heartbeat a minute, and the server
  // waits up to 30 seconds with an answer. So stay above both, and far below a real sleep.
  const BEAT_MS = 5000;
  const SLEEP_MS = 90000;

  const DEFAULT_SETTLE_MS = 500;

  function sleptDetected(lastLifeAt, now, sleepMs) {
    // The first sign of life is never a sleep, or every tab would start suspended.
    if (typeof lastLifeAt !== "number" || lastLifeAt <= 0) return false;
    const limit = (typeof sleepMs === "number" && sleepMs > 0) ? sleepMs : SLEEP_MS;
    return now - lastLifeAt > limit;
  }

  // Caught up means: nothing new came in for this long. Time alone says nothing on a slow connection.
  function settled(headBefore, headNow, waitedMs, settleMs) {
    if (headNow !== headBefore) return false;
    const need = (typeof settleMs === "number" && settleMs >= 0) ? settleMs : DEFAULT_SETTLE_MS;
    return waitedMs >= need;
  }

  function phaseMayAuthor(phase) { return phase === LIVE; }

  // --- Block-127  Change the state
  // Every change goes through _to: it tells the listeners, and writes one line in the log with the reason.
  let _phase = COLD;
  let _lastLifeAt = 0;
  let _beatHandle = null;
  let _settleFrom = 0;   // number of events when we last saw it change
  let _settleAt = 0;
  let _roomId = null;
  // The signal that we wait for ("offline", "connection"). null after a sleep: nothing ever says that a sleep is over.
  let _sticky = null;
  let _suspendedBecause = null;
  const _listeners = [];
  const _sleptListeners = [];

  // The bridge hands in the clock, the timers and the network, so tests can run this without a browser.
  let _env = {
    now: () => Date.now(),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (h) => clearInterval(h),
    headCount: () => 0,
    settleMs: () => DEFAULT_SETTLE_MS,   // the bridge gives half a turn of the room settings
    onConnectivity: null,
  };

  function attach(env) { _env = Object.assign({}, _env, env || {}); }

  function _emit(from, to, reason) {
    for (const fn of _listeners) {
      try { fn({ from: from, to: to, reason: reason, phase: to }); } catch (e) {}
    }
  }

  function _to(next, reason) {
    if (next === _phase) return false;
    // No room open: nothing can be behind. Only entering a room changes that.
    if (_phase === COLD && next !== REPLAYING) return false;
    const from = _phase;
    _phase = next;
    if (next === CATCHING_UP) {
      _settleFrom = _safeHead();
      _settleAt = _env.now();
    }
    _emit(from, next, reason || "");
    _say(from, next, reason || "");
    return true;
  }

  const _WORD = { cold: "cold", replaying: "replaying", "catching-up": "catching up", live: "live", suspended: "suspended" };
  let _notLiveSince = 0;
  let _lateGapMs = 0;
  let _lifeFrom = "beat";
  function _span(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return s + " s";
    const m = Math.floor(s / 60), r = s % 60;
    return m + " min" + (r ? " " + r + " s" : "");
  }
  function _secs(ms) { return Math.max(0, Math.round(ms / 1000)) + " s"; }
  function _why(reason, next) {
    switch (reason) {
      case "room-enter":      return "entered the room";
      case "replay-finished": return "the replay finished; waiting for the room's events to stop arriving";
      case "settled":         return "caught up: no new events for " + _env.settleMs() + " ms";
      case "offline":         return "the browser went offline";
      case "online":          return "the browser is back online";
      case "connection-lost": return "the connection to the homeserver dropped";
      case "connection-back": return "the connection to the homeserver is back";
      case "signed-out":      return "the session was signed out — sign in again";
      case "slept":           return "nothing from its heartbeat or the server for " + _secs(_lateGapMs) + " (the heartbeat runs every " +
                                     _secs(BEAT_MS) + ", the server answers at least every 30 s) — the machine slept or the page was frozen";
      case "resumed":         return (_lifeFrom === "answer" ? "the server answered again, " : "the heartbeat ran again, ") +
                                     _secs(_lateGapMs) + " after the last sign of life";
      case "room-leave":      return "left the room";
      default:                return reason || "no reason given";
    }
  }
  function _say(from, next, reason) {
    const now = _env.now();
    let tail = "";
    if (next === LIVE && _notLiveSince) tail = "; not live for " + _span(now - _notLiveSince);
    if (from === LIVE) _notLiveSince = now;
    if (next === COLD || next === REPLAYING) _notLiveSince = 0;
    try {
      if (typeof Logger !== "undefined" && Logger.info) {
        Logger.info("Session: " + (_WORD[next] || next) + " (was " + (_WORD[from] || from) + ") — " + _why(reason, next) + tail);
      }
    } catch (e) {}
  }

  function _safeHead() {
    try { const n = _env.headCount(); return (typeof n === "number") ? n : 0; }
    catch (e) { return 0; }
  }

  // --- Block-128  Signs of life
  function _life(from) {
    const now = _env.now();
    const slept = sleptDetected(_lastLifeAt, now, SLEEP_MS);
    _lateGapMs = now - _lastLifeAt;
    _lastLifeAt = now;
    _lifeFrom = from;
    // Told in every state, also when the tab was suspended already. The alarm of the bot needs it.
    if (slept) {
      for (const fn of _sleptListeners.slice()) { try { fn({ gapMs: _lateGapMs, from: from }); } catch (e) {} }
    }
    if (_phase === SUSPENDED) {
      // An answer ends every wait. A heartbeat only ends a wait after a sleep: "offline" and "connection lost" have their
      // own end.
      if (_sticky && from === "answer") _sticky = null;
      if (_sticky || slept) return;
      // Never straight to live. First look if messages still come in.
      _to(CATCHING_UP, "resumed");
      return;
    }
    if (slept) {
      _suspendedBecause = "slept";
      _to(SUSPENDED, "slept");
      return;
    }
    if (_phase === CATCHING_UP) {
      const head = _safeHead();
      if (head !== _settleFrom) { _settleFrom = head; _settleAt = now; return; }
      if (settled(_settleFrom, head, now - _settleAt, _env.settleMs())) _to(LIVE, "settled");
    }
  }
  function _beat() { _life("beat"); }
  function serverAnswered() { _life("answer"); }
  // The bridge asks this for every event before anyone handles it. After a sleep, the events come before the answer.
  function arrived() {
    if (!sleptDetected(_lastLifeAt, _env.now(), SLEEP_MS)) return;
    _life("arrival");
  }

  // --- Block-129  Start, and what happened to the room
  // Others say what happened. This file decides which state that gives.
  function start() {
    if (_beatHandle !== null) return;
    _lastLifeAt = _env.now();
    _beatHandle = _env.setInterval(_beat, BEAT_MS);
    if (typeof _env.onConnectivity === "function") {
      try {
        _env.onConnectivity((online) => {
          if (!online) { _sticky = "offline"; _suspendedBecause = "offline"; _to(SUSPENDED, "offline"); return; }
          // Do not set the clock here. A computer that slept while it was offline must still count as slept.
          _sticky = null;
          if (_phase === SUSPENDED) _to(CATCHING_UP, "online");
        });
      } catch (e) {}
    }
  }

  function stop() {
    if (_beatHandle !== null) { try { _env.clearInterval(_beatHandle); } catch (e) {} _beatHandle = null; }
  }

  function enterRoom(roomId) {
    _roomId = roomId || null;
    _settleFrom = 0; _settleAt = 0;
    // A wait of the last room must not hold this one.
    _sticky = null; _suspendedBecause = null;
    _lastLifeAt = _env.now();
    _to(REPLAYING, "room-enter");
  }

  function replayFinished() {
    if (_phase === COLD) return false;
    return _to(CATCHING_UP, "replay-finished");
  }

  function connectionLost(why) {
    const because = why === "signed-out" ? "signed-out" : "connection-lost";
    _sticky = "connection"; _suspendedBecause = because;
    return _to(SUSPENDED, because);
  }
  // Only for a real return after a lost connection, not for every answer. It does not count as a sign of life.
  function connectionBack() {
    _sticky = null;
    return (_phase === SUSPENDED) ? _to(CATCHING_UP, "connection-back") : false;
  }

  function sawEvent() {
    if (_phase !== CATCHING_UP) return;
    _settleFrom = _safeHead();
    _settleAt = _env.now();
  }

  function leaveRoom() { _roomId = null; _sticky = null; _suspendedBecause = null; _to(COLD, "room-leave"); }

  // --- Block-130  What others ask
  // Lessons:  Lesson-037  After a sleep, old timers and events come first
  function phase() { return _phase; }
  // First look if we just slept, and only then answer.
  function mayAuthor() { arrived(); return phaseMayAuthor(_phase); }
  // Only for suspended. For the other states, ask phase.
  function suspendedBecause() { return (_phase === SUSPENDED) ? _suspendedBecause : null; }
  function awaitingSignal() { return _sticky; }
  function roomId() { return _roomId; }
  // fn gets one object: { from, to, reason, phase }.
  function onChange(fn) { if (typeof fn === "function" && _listeners.indexOf(fn) < 0) _listeners.push(fn); }
  function offChange(fn) { const i = _listeners.indexOf(fn); if (i >= 0) _listeners.splice(i, 1); }
  function onSlept(fn) { if (typeof fn === "function" && _sleptListeners.indexOf(fn) < 0) _sleptListeners.push(fn); }

  function _setPhaseForTest(p) { if (PHASES.indexOf(p) >= 0) { const f = _phase; _phase = p; _emit(f, p, "test"); } }
  function _beatForTest() { _beat(); }
  function _setLastLifeForTest(t) { _lastLifeAt = t; }

  return {
    COLD, REPLAYING, CATCHING_UP, LIVE, SUSPENDED, PHASES: PHASES.slice(),
    BEAT_MS, SLEEP_MS,
    attach, start, stop,
    enterRoom, replayFinished, connectionLost, connectionBack, serverAnswered, arrived, sawEvent, leaveRoom,
    phase, roomId, mayAuthor, onChange, offChange, onSlept, suspendedBecause, awaitingSignal,
    sleptDetected, settled, phaseMayAuthor,
    _setPhaseForTest, _beatForTest, _setLastLifeForTest,
  };
})();

if (typeof module !== "undefined" && module.exports) module.exports = { Session };
