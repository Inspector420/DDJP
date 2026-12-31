// File-057  Reactions
// Job:      votes for the song that plays, or tells that you saved it to a playlist. Each person counts once for each playing
// Rules:    Rule-038  Go by the playing, not by the song
// Lessons:  -
// History:  -

// --- Block-327  What did I vote for
// The buttons get this from the room, so they still know it after a reload: from the events that we hold, and for
// older votes from the counts in the save point.
const Reactions = (() => {
  let eventsChannel = null;
  const _myVotes = new Set();   // by pi, the ID of a playing
  const _mySaves = new Set();
  let _subscribed = false;
  const _observers = [];

  // A vote does not change the song, so without this nothing would redraw the button.
  function onChange(fn) { if (typeof fn === "function") _observers.push(fn); }
  function _notifyChange() { for (const fn of _observers) { try { fn(); } catch (e) {} } }

  function _record(entry) {
    if (!entry || (entry.type !== "ddjp.dj.vote" && entry.type !== "ddjp.dj.save")) return;
    if (entry.sender == null || entry.sender !== MiddleLayer.me()) return;
    const p = entry.content ? entry.content.p : null;
    if (p == null) return;
    let added = false;
    if (entry.type === "ddjp.dj.vote") { if (!_myVotes.has(p)) { _myVotes.add(p); added = true; } }
    else if (entry.type === "ddjp.dj.save") { if (!_mySaves.has(p)) { _mySaves.add(p); added = true; } }
    if (added) _notifyChange();
  }

  // This also runs when my rank changes. So it does not empty the two lists.
  function init(channel) {
    eventsChannel = channel;
    if (!_subscribed) {
      MiddleLayer.on("roomState", _record);
      _subscribed = true;
    }
  }
  function destroy() {
    if (_subscribed) {
      MiddleLayer.off("roomState", _record);
      _subscribed = false;
    }
    eventsChannel = null;
    _myVotes.clear();
    _mySaves.clear();
  }

  function _curPi() {
    const s = MiddleLayer.roomState();
    const np = s ? s.nowPlaying : null;
    return np ? np.pi : null;
  }
  // The rule of the room itself, so a vote that comes too late is not even sent.
  function _onAir(pi) {
    try { return MiddleLayer.onAir(pi) === true; } catch (e) { return false; }
  }

  function _ledgerHas(kind, pi) {
    try {
      const me = MiddleLayer.me();
      // Votes from before the save point stand only in its seed, not in the state.
      const r = MiddleLayer.reach();
      const seed = r ? r.seed : null;
      const st = MiddleLayer.roomState();
      for (const led of [seed && seed.ledger, st && st.ledger]) {
        const c = led && led.counts && led.counts[pi], u = c && c[kind] && c[kind].users;
        if (Array.isArray(u) && u.indexOf(me) >= 0) return true;
      }
      return false;
    } catch (e) { return false; }
  }
  function _has(set, kind, pi) { return set.has(pi) || _ledgerHas(kind, pi); }
  function _roomHolds(set, pi) {
    const kind = (set === _myVotes) ? "v" : "s", t = (set === _myVotes) ? "ddjp.dj.vote" : "ddjp.dj.save";
    try {
      const me = MiddleLayer.me();
      const log = MiddleLayer.heldLog() || [];
      if (log.some((e) => e && (e.type === t || (e.content && e.content.t === t)) && e.sender === me && e.content && e.content.p === pi)) return true;
    } catch (e) {}
    return _ledgerHas(kind, pi);
  }

  // --- Block-328  Vote and save
  // The button lights up before the send, so a double click sends one.
  function _log(m) { try { if (typeof Logger !== "undefined") Logger.info("Reactions: " + m); } catch (e) {} }
  async function vote() {
    const pi = _curPi();
    if (!eventsChannel || pi == null) return { ok: false, reason: "nothing is playing" };
    if (_has(_myVotes, "v", pi)) { _log("vote refused — already voted pi=" + pi); return { ok: false, reason: "already voted this song" }; }
    if (!_onAir(pi)) { _log("vote not sent — pi=" + pi + " is not on air"); return { ok: false, reason: "that song had already ended" }; }
    _myVotes.add(pi);
    const sent = await MiddleLayer.act("react.vote", { p: pi });
    _log("vote sent pi=" + pi + " intent=" + (sent && sent.eventId));
    _follow(sent, 1, _myVotes, pi, () => MiddleLayer.act("react.vote", { p: pi }));
    return { ok: true };
  }
  function hasVoted() { const pi = _curPi(); return pi != null && _has(_myVotes, "v", pi); }

  // pi: the playing at the moment the star was pressed, because choosing a playlist takes time. Is that song over?
  // Then it is in the playlist, but no save is sent.
  async function recordSave(pi) {
    if (!eventsChannel || pi == null) return { ok: false, reason: "no play instance" };
    if (_has(_mySaves, "s", pi)) { _log("save refused — already saved pi=" + pi); return { ok: false, reason: "already saved this song" }; }
    if (!_onAir(pi)) { _log("save not sent — pi=" + pi + " is not on air (the song went into the playlist; no save is recorded)"); return { ok: false, reason: "that song had already ended" }; }
    _mySaves.add(pi);
    const sent = await MiddleLayer.act("react.save", { p: pi });
    _log("save sent pi=" + pi + " intent=" + (sent && sent.eventId));
    _follow(sent, 1, _mySaves, pi, () => MiddleLayer.act("react.save", { p: pi }));
    return { ok: true };
  }

  // Refused, or two times no answer? Then the button goes out again.
  function _follow(sent, attempt, set, pi, resend) {
    const answer = (sent && sent.eventId) ? MiddleLayer.landed(sent.eventId) : null;
    if (answer === null) return;
    Promise.resolve(answer).then((a) => {
      if (!a || a.status === "yes") return;
      // The bot does not answer a vote that it already has. So first look if the room has it.
      if (a.status === "none" && _roomHolds(set, pi)) { _log("no answer for intent=" + sent.eventId + ", but the room already holds it pi=" + pi + " — kept"); return; }
      if (a.status === "none" && attempt < 2 && _onAir(pi)) {
        _log("no answer for intent=" + sent.eventId + " (" + (a.reason || "none") + ") — resending pi=" + pi);
        return Promise.resolve(resend()).then((r2) => _follow(r2, attempt + 1, set, pi, resend));
      }
      if (set.has(pi)) { set.delete(pi); _log("latch cleared pi=" + pi + " — answer " + a.status + " (" + (a.reason || "") + ")"); _notifyChange(); }
    }).catch(() => {});
  }
  function hasSaved() { const pi = _curPi(); return pi != null && _has(_mySaves, "s", pi); }

  return { init, destroy, vote, hasVoted, recordSave, hasSaved, onChange };
})();
