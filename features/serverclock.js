// File-065  Server clock
// Job:      works out the time of the server without sending anything, so that everyone sees the same moment of a song
// Rules:    Rule-115  The time of a song is a time of the server
// Lessons:  Lesson-005  Old events made the clock minutes wrong
// History:  -

// --- Block-399  How far this device is off
// Every event carries the time of the server. We compare it with our own time when it arrives, and use the middle one
// of the last 12. Only for showing and timing: it never decides which song plays, and the room never reads it.
const ServerClock = (() => {
  const WINDOW = 12;

  let _subscribed = false;
  let _samples = [];
  let _offset = 0;
  let _haveOffset = false;

  const _observers = [];
  function onChange(fn) { if (typeof fn === "function") _observers.push(fn); }
  function _notify() { for (const fn of _observers) { try { fn(); } catch (e) {} } }

  function _median(arr) {
    if (!arr.length) return 0;
    const a = arr.slice().sort((x, y) => x - y);
    const m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }

  function _observe(entry) {
    if (!entry || typeof entry.ts !== "number" || entry.ts <= 0) return;
    const localNow = _localNow();
    const sample = localNow - entry.ts;   // above zero: this device is ahead
    _samples.push(sample);
    if (_samples.length > WINDOW) _samples.shift();
    const next = _median(_samples);
    if (next !== _offset || !_haveOffset) { _offset = next; _haveOffset = true; _notify(); }
  }

  // Without any event yet, this is the time of the device.
  function serverNow() { return _localNow() - _offset; }

  function elapsedSince(anchorMs) {
    if (typeof anchorMs !== "number") return 0;
    return Math.max(0, serverNow() - anchorMs);
  }

  function offsetMs() { return _offset; }
  function hasOffset() { return _haveOffset; }

  let _clock = null;
  function _localNow() { return _clock ? _clock() : Date.now(); }
  function _setClockForTest(fn) { _clock = fn; }

  // --- Block-400  When it may learn
  function _live() {
    try {
      if (typeof MiddleLayer === "undefined" || !MiddleLayer.mayAct) return false;
      const v = MiddleLayer.mayAct();
      return !!(v && v.ok);
    // Not sure if it is live? Then learn nothing. Our own clock is seconds off, an old event is minutes off.
    } catch (e) { return false; }
  }

  // A hidden tab gets its events late, and that looks just like a wrong clock.
  function _hidden() {
    try { return typeof document !== "undefined" && document.visibilityState === "hidden"; }
    catch (e) { return false; }
  }
  function _onStreamEvent(entry) {
    if (!_live()) return;
    if (_hidden()) return;
    _observe(entry);
  }

  function _onShown() {
    if (_hidden()) return;
    if (_samples.length === 0) return;
    // The last answer stays until new events come. Back to zero would make every song jump.
    _samples = [];
    Logger.debug("ServerClock: back in the foreground — samples taken around the throttle are "
      + "discarded and the offset is relearned from fresh traffic; the last estimate stands "
      + "until then");
  }

  function init() {
    if (!_subscribed) {
      MiddleLayer.on("arrivalStamp", _onStreamEvent);
      try {
        if (typeof document !== "undefined" && document.addEventListener) {
          document.addEventListener("visibilitychange", _onShown);
        }
      } catch (e) {}
      _subscribed = true;
    }
  }
  function destroy() {
    if (_subscribed) {
      MiddleLayer.off("arrivalStamp", _onStreamEvent); _subscribed = false;
      try { if (typeof document !== "undefined" && document.removeEventListener) document.removeEventListener("visibilitychange", _onShown); } catch (e) {}
    }
    _samples = []; _offset = 0; _haveOffset = false;
  }

  return {
    init, destroy, onChange,
    serverNow, elapsedSince, offsetMs, hasOffset,
    _observe, _setClockForTest,
  };
})();

if (typeof module !== "undefined" && module.exports) module.exports = { ServerClock };
