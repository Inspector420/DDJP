// File-051  Blocked songs
// Job:      reports a song that cannot play on this device, and sends the skip when the room allows it
// Rules:    Rule-059  Report a song only when you are sure
//           Rule-074  Anyone with the rank can do it, in turns
// Lessons:  -
// History:  History-003  When the bot goes before the owner

// --- Block-298  Who reported what
const MediaBlocked = (() => {

  function countedReason(reason) {
    if (typeof reason !== "string" || !reason) return null;
    try {
      const vocab = MiddleLayer.blockedReasons();
      if (vocab && !Object.prototype.hasOwnProperty.call(vocab, reason)) return null;
    } catch (e) {}
    return reason;
  }

  let eventsChannel = null;
  let _subscribed = false;
  let _pendingTimer = null;
  let _pendingPi = null;

  const _blocked = {};   // playing -> the people who reported it
  const _iCannotSee = {};   // playing -> my own reason
  const _mine = {};   // playing -> my own reports that came in, also from my other tabs: event -> did the room refuse it

  const _observers = [];
  function onChange(fn) { if (typeof fn === "function") _observers.push(fn); }
  function _notify() { for (const fn of _observers) { try { fn(); } catch (e) {} } }

  // null: my turn cannot be told. Then nothing is planned.
  function _delayForRank() {
    return MiddleLayer.myTurnMs("play.blocked");
  }

  function _ingest(entry) {
    if (!entry || !entry.content) return;
    // p is left over from an older event.
    const p = entry.content.pi || entry.content.p;
    const who = entry.sender;
    if (typeof p !== "string" || who == null) return;
    if (who === MiddleLayer.me()) {
      (_mine[p] || (_mine[p] = new Map())).set(entry.eventId, false);
      iReportedBlocked(p);   // the room can forget the event later, so ask now
    }
    const set = _blocked[p] || (_blocked[p] = new Set());
    if (!set.has(who)) {
      set.add(who);
      const k = entry.content.k;
      // Says that a report came in, not that the room counted it.
      Logger && Logger.info && Logger.info(
        "MediaBlocked: report from " + who + " (" + ((typeof k === "string" && k) ? k : "no reason") + ") on pi=" + p +
        " \u2014 " + set.size + " for this playing");
      _notify();
      const s = MiddleLayer.roomState();
      const np = s ? s.nowPlaying : null;
      if (np && np.pi === p) _maybeScheduleSkip();
    }
  }

  function blockedCount(pi) { return (pi && _blocked[pi]) ? _blocked[pi].size : 0; }
  // Only when the room took it. Asked again each time, because an older event that comes late can change the answer. Did
  // the room forget the event? Then its last answer counts.
  function iReportedBlocked(pi) {
    const mine = pi ? _mine[pi] : null;
    if (!mine) return false;
    for (const id of mine.keys()) {
      const v = MiddleLayer.verdict(id);
      if (v && v.is !== "not-held") mine.set(id, v.is === "refused");
    }
    return Array.from(mine.values()).some((refused) => !refused);
  }

  // --- Block-299  Report it myself
  // The player fails, notifyPlayerFailed looks if it is really about this song, we wait our turn, and one report goes.
  // Lessons:  Lesson-036  Test the real code, with what the app hands it
  function reportCannotSee(pi, reason) {
    if (typeof pi !== "string") return;
    const k = countedReason(reason);
    if (k === null) return;
    _iCannotSee[pi] = { k: k };
    _maybeScheduleReport();
  }

  function shouldReportBlocked(np, songKey) {
    return !!(np && np.song && songKey && np.song.songKey === songKey);
  }

  function notifyPlayerFailed(reason, songKey) {
    const s = MiddleLayer.roomState();
    const np = s ? s.nowPlaying : null;
    if (!shouldReportBlocked(np, songKey)) {
      Logger && Logger.debug && Logger.debug(
        "MediaBlocked: player failed (" + (reason || "no reason") + ") for " + songKey +
        " — not declared; it is not the song the room says is playing");
      return;
    }
    if (countedReason(reason) === null) {
      Logger && Logger.info && Logger.info(
        "MediaBlocked: player failed (" + (reason || "no reason") + ") on pi=" + np.pi +
        " — not reported: not a reason the room counts");
      return;
    }
    Logger && Logger.info && Logger.info(
      "MediaBlocked: player failed (" + reason + ") on pi=" + np.pi +
      " — scheduling my staggered blocked report");
    reportCannotSee(np.pi, reason);
  }

  // Nobody calls this, on purpose: all our reasons are for good. A reason that can pass by itself would need it.
  function clearCannotSee(pi) { if (pi) delete _iCannotSee[pi]; }

  // How often my report for a playing left, and if one still waits for its answer. Twice is the most: once, and once
  // more when it got lost.
  const REPORTS_MAX = 2;
  const _reports = {};   // playing -> { left, waits }
  function _mayReport(pi) { const r = _reports[pi]; return !r || (!r.waits && r.left < REPORTS_MAX); }

  function _clearPending() { if (_pendingTimer) { clearTimeout(_pendingTimer); _pendingTimer = null; } }

  function _maybeScheduleReport() {
    const s = MiddleLayer.roomState();
    const np = s ? s.nowPlaying : null;
    if (!np || !eventsChannel) return;
    const pi = np.pi;
    if (!_iCannotSee[pi]) return;
    if (iReportedBlocked(pi) || !_mayReport(pi)) return;
    if (_pendingPi === pi && _pendingTimer) return;
    _clearPending();
    _pendingPi = pi;
    const wait = _delayForRank();
    if (wait === null) {
      Logger && Logger.warn && Logger.warn("MediaBlocked: my report for pi=" + pi + " not armed — my turn can't be told");
      return;
    }
    _pendingTimer = setTimeout(() => { _reportNow(pi); }, wait);
  }

  // Will the room skip anyway? Then my report changes nothing, and it is not sent. A length from someone with a rank
  // can stop the skip again. Then _onLength looks once more.
  function _roomWillAct(pi) {
    const s = MiddleLayer.roomState();
    const adv = s ? s.advance : null;
    return !!(adv && adv.pi === pi && adv.skipWarranted);
  }

  function _reportNow(pi) {
    _clearPending();
    const s = MiddleLayer.roomState();
    const np = s ? s.nowPlaying : null;
    if (!np || np.pi !== pi) return;
    if (!_iCannotSee[pi]) return;
    if (iReportedBlocked(pi) || !_mayReport(pi)) return;
    if (_roomWillAct(pi)) {
      Logger && Logger.info && Logger.info("MediaBlocked: my report for pi=" + pi + " not sent — the room already acts on the reports it has");
      return;
    }
    _sendReport(pi);
  }
  function _sendReport(pi) {
    const r = _reports[pi] || (_reports[pi] = { left: 0, waits: false });
    const body = { pi: pi, k: _iCannotSee[pi].k };
    r.waits = true;
    return Promise.resolve(MiddleLayer.act("play.blocked", body))
      .then((sent) => _followReport(pi, r, sent))
      .catch((e) => { r.waits = false; Logger && Logger.warn && Logger.warn("MediaBlocked report failed: " + (e && e.message)); });
  }
  // No answer? Once more, if it still matters. A report that never left does not count.
  function _followReport(pi, r, sent) {
    if (!sent || !sent.eventId) { r.waits = false; return; }
    r.left++;
    const asked = MiddleLayer.landed(sent.eventId);
    if (asked === null) { r.waits = false; return; }
    return Promise.resolve(asked).then((a) => {
      r.waits = false;
      if (!a || a.status !== "none") return;
      const s = MiddleLayer.roomState();
      const np = s ? s.nowPlaying : null;
      if (!np || np.pi !== pi || !_iCannotSee[pi] || iReportedBlocked(pi) || _roomWillAct(pi)) return;
      const again = _mayReport(pi);
      Logger && Logger.info && Logger.info("MediaBlocked: my report for pi=" + pi + " got lost " +
        (again ? "\u2014 sending it once more" : "twice \u2014 not sent again"));
      return again ? _sendReport(pi) : undefined;
    });
  }

  function _onLength(entry) {
    const s = MiddleLayer.roomState();
    const np = s ? s.nowPlaying : null;
    const pi = entry && entry.content ? entry.content.pi : null;
    if (np && np.pi && pi === np.pi) _maybeScheduleReport();
  }

  // --- Block-300  Send the skip of the room
  // The rules of the room count the reports. When they allow a skip, anyone may send it, whatever their rank: every app
  // counts for itself, so it cannot be faked.
  // Lessons:  Lesson-021  A refused event of our own started the next one
  // History:  History-002  Skipping a blocked song ignores missing messages
  let _armedPi;   // the playing we planned for; undefined: none yet
  function _onNowPlaying() {
    const s = MiddleLayer.roomState();
    const np = s ? s.nowPlaying : null;
    const pi = (np && np.pi) ? np.pi : null;
    if (_armedPi !== undefined && pi === _armedPi) return;
    _armedPi = pi;
    _pendingPi = null;
    _clearPending();
    _clearSkipPending();
    _skipAsked = null;
    _maybeScheduleReport();
    _maybeScheduleSkip();
  }

  let _skipTimer = null;
  let _skipPendingPi = null;

  let _skipAsked = null;   // the last skip we sent: { pi, answeredAt }
  function _nowMs() {
    try { if (typeof ServerClock !== "undefined" && ServerClock.serverNow) return ServerClock.serverNow(); }
    catch (e) {}
    return Date.now();
  }
  // Without this number we never send again. Then the longest time of the room ends the song.
  function _resendMs() {
    try { if (typeof Playback !== "undefined" && typeof Playback.ADVANCE_RESEND_MS === "number") return Playback.ADVANCE_RESEND_MS; }
    catch (e) {}
    return null;
  }
  // null: do not plan one now. withSlot: also wait my turn. Not when the timer fires, because then it is over.
  function _escapeWait(adv, withSlot) {
    let wait = withSlot ? _skipDelayForRank() : 0;
    if (wait === null) {
      Logger && Logger.warn && Logger.warn("MediaBlocked: my escape for pi=" + adv.pi + " not armed — my turn can't be told");
      return null;
    }
    if (typeof adv.skipAt === "number") wait = Math.max(wait, adv.skipAt - _nowMs());   // the first moment that the room takes a skip
    if (_skipAsked && _skipAsked.pi === adv.pi) {
      if (_skipAsked.answeredAt === null) return null;   // its answer plans the next one
      const r = _resendMs();
      if (r === null) return null;
      wait = Math.max(wait, _skipAsked.answeredAt + r - Date.now());
    }
    return Math.max(0, wait);
  }
  function _noteSkipAsked(pi, sent) {
    const mine = { pi: pi, answeredAt: null };
    _skipAsked = mine;
    const answered = () => { if (_skipAsked === mine) { mine.answeredAt = Date.now(); _maybeScheduleSkip(); } };
    Promise.resolve(sent).then((s) => {
      const asked = (s && s.eventId) ? MiddleLayer.landed(s.eventId) : null;
      if (asked === null) { answered(); return; }
      return Promise.resolve(asked).then(answered, answered);
    }, answered);
  }

  function _clearSkipPending() { if (_skipTimer) { clearTimeout(_skipTimer); _skipTimer = null; } }

  function _skipDelayForRank() {
    return MiddleLayer.myTurnMs("media.skip");
  }

  function _maybeScheduleSkip() {
    const s = MiddleLayer.roomState();
    const np = s ? s.nowPlaying : null, adv = s ? s.advance : null;
    if (!np || !eventsChannel) return;
    if (!adv || adv.pi !== np.pi || !adv.skipWarranted) return;
    if (_skipPendingPi === np.pi && _skipTimer) return;
    const wait = _escapeWait(adv, true);
    if (wait === null) return;
    _clearSkipPending();
    _skipPendingPi = np.pi;
    _skipTimer = setTimeout(() => { _maybeAuthorSkip(np.pi); }, wait);
  }

  function _maybeAuthorSkip(pi) {
    _clearSkipPending();
    const s = MiddleLayer.roomState();
    const np = s ? s.nowPlaying : null, adv = s ? s.advance : null;
    if (!np || np.pi !== pi) return;
    if (!adv || adv.pi !== pi || !adv.skipWarranted) return;
    const wait = _escapeWait(adv, false);
    if (wait === null) return;
    if (wait > 0) { _maybeScheduleSkip(); return; }
    // The two counts are only for people who read the events.
    const sent = MiddleLayer.act("media.skip", {
      p: pi, blockedGuestPlus: adv.blockedGuestPlus, blockedVipPlus: adv.blockedVipPlus,
    });
    _noteSkipAsked(pi, sent);
    Promise.resolve(sent).catch((e) => Logger && Logger.warn && Logger.warn("MediaBlocked skip failed: " + (e && e.message)));
  }

  // --- Block-301  Start and stop
  // A refused report under my name must reach _ingest too, so it hears every event of these kinds as it comes in.
  // Rules:    Rule-025  Three events change the song: listen to all
  // History:  History-041  Refused acts go through the middle layer too
  const HEARS = [
    [_ingest, { of: ["ddjp.play.blocked"] }],
    [_onNowPlaying, { of: ["ddjp.dj.play", "ddjp.dj.skip", "ddjp.media.skip"] }],
    [_onLength, { of: ["ddjp.play.len"] }],
  ];
  function init(channel) {
    eventsChannel = channel;
    if (!_subscribed) {
      for (const [fn, kinds] of HEARS) MiddleLayer.on("arrivalStamp", fn, kinds);
      _subscribed = true;
    }
    _armedPi = undefined;
    _skipAsked = null;
    _onNowPlaying();
  }
  function destroy() {
    if (_subscribed) {
      for (const [fn, kinds] of HEARS) MiddleLayer.off("arrivalStamp", fn, kinds);
      _subscribed = false;
    }
    _clearPending();
    _clearSkipPending();
    _armedPi = undefined;
    _skipAsked = null;
    eventsChannel = null;
    for (const k of Object.keys(_blocked)) delete _blocked[k];
    for (const k of Object.keys(_iCannotSee)) delete _iCannotSee[k];
    for (const k of Object.keys(_mine)) delete _mine[k];
    for (const k of Object.keys(_reports)) delete _reports[k];
  }

  return {
    init, destroy, onChange,
    reportCannotSee, clearCannotSee, blockedCount, iReportedBlocked,
    countedReason, notifyPlayerFailed, shouldReportBlocked,
    _ingest, _delayForRank, _maybeAuthorSkip,
  };
})();

if (typeof module !== "undefined" && module.exports) module.exports = { MediaBlocked };
