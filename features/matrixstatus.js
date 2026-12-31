// File-049  Matrix status
// Job:      holds how things stand with Matrix, for the ring on your picture and its menu. It only listens: it never asks
//           Matrix anything
// Rules:    -
// Lessons:  -
// History:  -

// --- Block-294  The kinds, and what we remember
// The order here is the order in the menu.
const MatrixStatus = (() => {
  // Every send in the Matrix bridge names one of these keys. A wrong key is ignored without a word.
  const KINDS = Object.freeze([
    Object.freeze({ key: "connection", label: "Matrix" }),
    Object.freeze({ key: "myRank", label: "My Rank", room: true }),
    Object.freeze({ key: "actions", label: "Actions & Chat", sends: "chat and DM messages, deletions, every room event: queue, votes, skips, settings, checkpoints, the bot's sends" }),
    Object.freeze({ key: "ranks", label: "User Ranking & Invites", sends: "rank changes and their repair, invites to a room, the reconcile's channel invites, the presence chat's admits (and its removals)" }),
    Object.freeze({ key: "membership", label: "Room Joining & Leaving", sends: "joins, leaves, declines; a moderator's kicks and bans" }),
    Object.freeze({ key: "build", label: "Room Build & Upgrades", sends: "making a room, upgrade batches, Repair's channels, adding a channel to its Space" }),
  ]);
  const SEND_KINDS = KINDS.filter((k) => k.sends).map((k) => k.key);
  const SLOWED_MS = 60000;
  const TICK_MS = 1000;

  const _kinds = Object.create(null);
  for (const k of SEND_KINDS) _kinds[k] = { pushedAt: null, until: 0, held: 0 };   // held: messages that wait
  let _conn = null;   // "Online", "Offline", "needsMe", or null: nothing heard yet
  const _listeners = [];
  let _now = () => Date.now();
  let _later = (fn, ms) => setTimeout(fn, ms), _unlater = (h) => clearTimeout(h);
  let _timer = null;
  let _wired = false;

  // --- Block-295  What each line says, and the colour of the ring
  // A line is orange while we wait, and one calm minute longer, so it does not flicker.
  function connectionFrom(syncState, last) {
    if (syncState === "SYNCING" || syncState === "PREPARED" || syncState === "CATCHUP") return "Online";
    if (syncState === "ERROR" || syncState === "STOPPED") return "Offline";
    // Connecting again and unknown words keep the last answer, so a hiccup shows nothing.
    return (last === "Online" || last === "Offline") ? last : null;
  }
  function lineFrom(k, now) {
    if (!k || typeof k.pushedAt !== "number") return { state: "OK", tone: "ok", text: "OK" };
    if (k.until > now) { const n = Math.ceil((k.until - now) / 1000); return { state: "Waiting", tone: "warn", secs: n, text: "Waiting " + n + " s" }; }
    const ago = now - Math.max(k.pushedAt, k.until || 0);
    if (ago < SLOWED_MS) { const n = Math.max(0, Math.floor(ago / 1000)); return { state: "Slowed", tone: "warn", secs: n, text: "Slowed " + n + " s ago" }; }
    return { state: "OK", tone: "ok", text: "OK" };
  }
  function ringFrom(lines) {
    let red = false, orange = false;
    for (const l of lines) {
      // Red is only for your own rank. Everything else is orange.
      if (l.key === "myRank") { if (l.tone === "bad") red = true; }
      else if (l.tone !== "ok") orange = true;
    }
    return red && orange ? "both" : red ? "red" : orange ? "orange" : "green";
  }

  // --- Block-296  The answer for the screens, and the timer
  // One timer, and only while a line is orange.
  function _myRankLine() {
    try {
      if (typeof Room === "undefined" || !Room.rankStanding) return null;
      const me = MiddleLayer.me();
      const st = me ? Room.rankStanding(me) : null;
      if (!st) return null;   // no room is open: no line
      return st.ring ? { state: "Out of specs", tone: "bad", text: "Out of specs" } : { state: "In specs", tone: "ok", text: "In specs" };
    } catch (e) { return null; }
  }
  function state(opts) {
    _wire();
    const now = _now();
    if (_conn === null) _conn = connectionFrom(_syncNow(), null);
    const lines = [];
    for (const def of KINDS) {
      let l = null;
      if (def.key === "connection") {
        const c = _conn || "Online";   // before the first answer nothing is wrong
        l = c === "needsMe" ? { state: "Needs me", tone: "warn", text: _needsMeText(), act: "sign-in" }
          : c === "Online" ? { state: "Online", tone: "ok", text: "Online" } : { state: "Offline", tone: "warn", text: "Offline" };
      } else if (def.key === "myRank") {
        if (opts && opts.rank === false) continue;
        l = _myRankLine();
        if (!l) continue;
      } else {
        l = lineFrom(_kinds[def.key], now);
      }
      lines.push(Object.assign({ key: def.key, label: def.label }, l));
    }
    const a = _kinds.actions, held = a ? a.held : 0;
    const chat = held > 0
      ? { held: held, secs: Math.max(1, Math.ceil(Math.max(0, a.until - now) / 1000)) }
      : null;
    return { lines: lines, ring: ringFrom(lines), chat: chat };
  }
  function waitingSecs(kind) {
    const k = _kinds[kind];
    if (!k) return 0;
    const left = k.until - _now();
    return left > 0 ? Math.ceil(left / 1000) : 0;
  }
  function onChange(fn) { _wire(); if (typeof fn === "function" && _listeners.indexOf(fn) < 0) _listeners.push(fn); }
  function offChange(fn) { const i = _listeners.indexOf(fn); if (i >= 0) _listeners.splice(i, 1); }
  function _fire() {
    _tick();
    for (const fn of _listeners.slice()) { try { fn(); } catch (e) {} }
  }
  function _anyOrange() {
    const now = _now();
    for (const k of SEND_KINDS) if (lineFrom(_kinds[k], now).tone !== "ok") return true;
    return false;
  }
  function _tick() {
    if (_anyOrange()) {
      if (_timer === null) _timer = _later(() => { _timer = null; _fire(); }, TICK_MS);
    } else if (_timer !== null) { try { _unlater(_timer); } catch (e) {} _timer = null; }
  }

  // --- Block-297  What Matrix and the room tell us
  function _onPace(e) {
    const k = e && _kinds[e.kind];
    if (!k) return;
    const at = (typeof e.at === "number") ? e.at : _now();
    if (e.what === "pushed") {
      k.pushedAt = at;
      const ra = (typeof e.retryAfterMs === "number" && e.retryAfterMs > 0) ? e.retryAfterMs : 0;
      k.until = Math.max(k.until, at + ra);
      _fire();
    } else if (e.what === "held") {
      const n = (typeof e.n === "number" && e.n >= 0) ? e.n : 0;
      if (n !== k.held) { k.held = n; _fire(); }
    }
  }
  function _onStatus(news) { if (news.pace) _onPace(news.pace); else _onSync(news.sync); }
  function _onSync(syncState) {
    // The server ended this session. Only a new sign-in changes that.
    if (_conn === "needsMe") return;
    const c = connectionFrom(syncState, _conn);
    if (c !== _conn) { _conn = c; _fire(); }
  }
  function _onReport(r) {
    if (!r || r.kind !== "signed-out" || typeof SharedWords === "undefined") return;
    const st = SharedWords.stateOf(r);
    if (st === "needsMe" && _conn !== "needsMe") { _conn = "needsMe"; _fire(); }
    else if (st === "back" && _conn === "needsMe") { _conn = null; _fire(); }
  }
  function _needsMeText() {
    const t = (typeof SharedWords !== "undefined") ? SharedWords.words("signed-out", "card") : null;
    if (!t) { try { Logger.error("MatrixStatus: the shared words (core/sharedwords.js) are not loaded"); } catch (e) {} }
    return t || "—";
  }
  function _syncNow() {
    try { const s = MiddleLayer.status(); return s ? s.sync : null; } catch (e) { return null; }
  }
  function _wire() {
    if (_wired) return;
    // Without an engine it throws. Then the next look tries again.
    try { MiddleLayer.on("status", _onStatus); } catch (e) { return; }
    _wired = true;
    // An engine that cannot report just never says "needs me".
    try { if (typeof MiddleLayer !== "undefined" && MiddleLayer.on) MiddleLayer.on("report", _onReport); } catch (e) {}
    // Room must be loaded before this file, or a new rank does not change the ring.
    try { if (typeof Room !== "undefined" && Room.onRankChange) Room.onRankChange(() => _fire()); } catch (e) {}
  }
  _wire();

  // For the Logs screen, which may not talk to an engine itself.
  function logRequests() {
    try { MiddleLayer.logRequests(); } catch (e) {}
  }

  return {
    KINDS, state, onChange, offChange, waitingSecs,
    connectionFrom, lineFrom, ringFrom, SLOWED_MS,
    logRequests,
    _setClockForTest: function (now, later, unlater) { if (now) _now = now; if (later) _later = later; if (unlater) _unlater = unlater; },
    _tellForTest: function (e) { _onPace(e); },
    _syncForTest: function (s) { _onSync(s); },
    _reportForTest: function (r) { _onReport(r); },
    _resetForTest: function () { for (const k of SEND_KINDS) _kinds[k] = { pushedAt: null, until: 0, held: 0 }; _conn = null; if (_timer !== null) { try { _unlater(_timer); } catch (e) {} } _timer = null; },
    _timerForTest: function () { return _timer !== null; },
  };
})();
