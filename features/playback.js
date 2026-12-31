// File-054  Playback
// Job:      knows by the clock of the room when a song is over, and sends the next one. It also sends the length of the song,
//           and tells the screen what plays
// Rules:    Rule-104  Only the clock of the room ends a song
//           Rule-115  The time of a song is a time of the server
//           Rule-038  Go by the playing, not by the song
// Lessons:  -
// History:  History-004  Playback has no rules for the bot

// --- Block-311  Start, listen and stop
// Rules:    Rule-025  Three events change the song: listen to all
const Playback = (() => {
  const GRACE_MS = 15000;   // in this time the screen gets no place in the song, so a song that still loads is not moved
  const TICK_MS = 2000;
  const EARLY_MARGIN_MS = 2000;   // my player may be done this much before the agreed length. That is a normal end
  const LEN_RETRY_MS = 5000;   // how often to ask my player for a length, while the room has none
  const JITTER_MS = 1200;   // only when the rank or the settings cannot be read
  const MAX_FAST_RETRIES = 5;   // so many tries without a real song, and then we wait longer
  const BACKOFF_MS = 15000;

  let eventsChannel = null;
  let loop = null;
  let _onState = null;
  let _advancing = false;
  let _advanceTimer = null;
  let _emptyAdvanceStreak = 0;
  let _lastAdvanceAttempt = 0;
  const knownDuration = {};   // song -> seconds, measured by my own player
  const _subs = [];
  const _NO_ROOM = Object.freeze({ nowPlaying: null, rotation: Object.freeze([]), settings: Object.freeze({}), advance: null });
  function _room() { return MiddleLayer.roomState() || _NO_ROOM; }

  function _cleanup() {
    for (const s of _subs) MiddleLayer.off(s[0], s[1]);
    _subs.length = 0;
    if (loop) clearInterval(loop);
    loop = null;
  }

  // Only listens. start() comes after the past of the room is read. With replayFollows the screen hears nothing until
  // then, or it would load every old song.
  function initWiring(channel, o) {
    _cleanup();
    eventsChannel = channel;
    _pushAfterStart = !!(o && o.replayFollows === true);
    _endedPi = null; _loggedSongPi = null; _lastAdvanceNote = ""; _declaredLenPi = null; _reloadedPi = null; _lenRetry = null;
    const notify = () => _notifyUI();
    MiddleLayer.on("roomState", notify); _subs.push(["roomState", notify]);
    const arm = () => _armEnd();
    // Every event that comes in sets the timer for the end of the song.
    MiddleLayer.on("arrivalStamp", arm); _subs.push(["arrivalStamp", arm]);
    Logger.debug("Playback: wired on " + channel);
  }

  function start() {
    if (loop) clearInterval(loop);
    loop = setInterval(_tick, TICK_MS);
    _started = true;
    if (_pushAfterStart) { _pushAfterStart = false; _notifyUI(); }
    _armEnd(false);   // is the song over already? Then the first check sees that
    Logger.debug("Playback: started ticking");
  }

  function init(channel) {
    initWiring(channel);
    start();
  }

  function stop() {
    if (loop) clearInterval(loop);
    loop = null;
    _started = false;
    if (_endTimer) { try { clearTimeout(_endTimer); } catch (e) {} _endTimer = null; }
    // Also the timers that wait for their turn. They would look at the next room.
    for (const k of Object.keys(_staggerTimers)) { try { clearTimeout(_staggerTimers[k]); } catch (e) {} delete _staggerTimers[k]; }
    if (_advanceTimer) { try { clearTimeout(_advanceTimer); } catch (e) {} _advanceTimer = null; }
    _advancing = false;
    _asked = null;
  }
  function destroy() { stop(); _cleanup(); eventsChannel = null; }

  // Tells at once what plays now, or a screen that comes later stays empty.
  function onStateChange(fn) {
    _onState = fn;
    if (_onState) _onState(_attach(_room().nowPlaying));
  }

  // --- Block-312  Share the length of the song
  // When my player starts, and again while the room has no length. It is sent only when the room does not agree yet.
  // Rules:    Rule-002  Read a time or length at the moment you use it
  //           Rule-059  Report a song only when you are sure
  // History:  History-003  When the bot goes before the owner
  function setDuration(songKey, d) {
    knownDuration[songKey] = d;
    _declareLength(songKey, d);
  }
  function _declareLength(songKey, d) {
    try {
      const s = _room();
      const np = s.nowPlaying;
      if (!np || !np.song || np.song.songKey !== songKey || !eventsChannel) return;
      if (typeof d !== "number" || !(d > 0)) return;
      // A player says "playing" after every pause. So remember for which playing we sent it.
      if (_declaredLenPi === np.pi) return;
      _staggeredEmit("len:" + np.pi, () => {
        const s2 = _room();
        if (!s2.nowPlaying || s2.nowPlaying.pi !== np.pi) return;
        const vid = s2.nowPlaying.song ? s2.nowPlaying.song.songKey : null;

        const r = _confirmReading(vid);
        if (!r.ok) {
          Logger.info("Playback: LEN not declared for pi=" + np.pi + " — " + r.why +
            (r.saw ? " (player is on " + r.saw + ", room says " + vid + ")" : "") +
            " — the room falls back to its grace floor");
          return;
        }
        const mine = r.sec;

        // Did the length change while we waited? Then the first one was still that of the song before.
        const captured = knownDurationFor(vid);
        if (typeof captured === "number" && Math.round(captured) !== mine) {
          Logger.warn("Playback: LEN player revised " + vid + " from " + Math.round(captured) +
            "s (read at song start) to " + mine + "s (read now) — declaring the LATER value. The " +
            "earlier one was almost certainly the previous song's length, read mid-swap");
          knownDuration[vid] = mine;
        }

        // Does the room agree on this by now? Then our event is not needed.
        const a2 = s2.advance;
        if (a2 && a2.pi === np.pi && typeof a2.gateLenSec === "number" && a2.gateLenSec === mine) {
          Logger.info("Playback: LEN not declared for pi=" + np.pi + " — the room already agrees " +
            "at " + mine + "s");
          return;
        }
        _declaredLenPi = np.pi;
        Logger.info("Playback: LEN declaring " + mine + "s for pi=" + np.pi + " vid=" + vid +
          " (room currently agrees " + (a2 && a2.gateLenSec != null ? a2.gateLenSec + "s" : "nothing") + ")");
        const lenPi = np.pi;
        // Did it get lost, and has the room no length yet? Then once more.
        Promise.resolve(MiddleLayer.act("play.len", { pi: lenPi, sec: mine }))
          .then((sent) => {
            if (!sent || !sent.eventId) return;
            return Promise.resolve(MiddleLayer.landed(sent.eventId)).then((ans) => {
              if (!ans || ans.status !== "none") return;
              const s3 = _room();
              const still = s3.nowPlaying && s3.nowPlaying.pi === lenPi;
              const agreed = s3.advance && s3.advance.pi === lenPi && typeof s3.advance.gateLenSec === "number";
              if (still && !agreed) return MiddleLayer.act("play.len", { pi: lenPi, sec: mine });
            });
          })
          .catch((e) => Logger.warn("Playback: length report failed: " + (e && e.message)));
      });
    } catch (e) {}
  }

  let _durationProvider = null;   // asks the player: { songKey, seconds }, read together
  let _declaredLenPi = null;
  function setDurationProvider(fn) { _durationProvider = (typeof fn === "function") ? fn : null; }

  function knownDurationFor(songKey) {
    return (songKey && knownDuration[songKey] != null) ? knownDuration[songKey] : null;
  }

  // why: no player, another song, or no length yet. These are three different things.
  function _confirmReading(expectedSongKey) {
    if (typeof _durationProvider !== "function") return { ok: false, why: "no-provider" };
    let r = null;
    try { r = _durationProvider(); } catch (e) { return { ok: false, why: "provider-threw" }; }
    if (!r || typeof r !== "object") return { ok: false, why: "no-reading" };
    // Keep the first part, also when it looks needless. Without it "no name" equals "no name", and an unknown song
    // counts
    // as the right one.
    if (!expectedSongKey || r.songKey !== expectedSongKey) {
      return { ok: false, why: "different-song", saw: r.songKey || null };
    }
    const sec = (typeof r.seconds === "number" && isFinite(r.seconds) && r.seconds > 0)
      ? Math.round(r.seconds) : null;
    if (sec === null) return { ok: false, why: "no-duration" };
    return { ok: true, sec: sec };
  }

  const _staggerTimers = Object.create(null);
  function _staggeredEmit(key, fn) {
    if (_staggerTimers[key]) return;
    let delay = 0;
    try {
      const st = _room().settings || {};
      const step = (typeof st.vouchJitter === "number" && isFinite(st.vouchJitter)) ? st.vouchJitter : 0;
      // The owner waits half a turn too. Asked again in the same moment, the player gives the same wrong length.
      const floor = Math.floor(step / 2);
      delay = MiddleLayer.myTurnMs("play.len", { floorMs: floor }) || 0;
    } catch (e) {}
    _staggerTimers[key] = setTimeout(() => {
      delete _staggerTimers[key];
      try { fn(); } catch (e) { Logger.warn("declaration emit: " + e.message); }
    }, delay);
  }

  // --- Block-313  Is this song over, and how far is it

  // Only for showing. A saved length can be of another time, so it always stays between these two.
  // History:  History-040  The extra message about the song length is gone
  const SAVED_MIN_SEC = 10, SAVED_MAX_SEC = 10 * 60;
  function _savedDurationFor(songKey) {
    try {
      // null only means: not loaded since the page opened.
      const m = Store.meta.peek(songKey), d = m ? m.durationSec : null;
      if (typeof d === "number" && isFinite(d) && d > 0) return Math.min(SAVED_MAX_SEC, Math.max(SAVED_MIN_SEC, Math.round(d)));
    } catch (e) {}
    return null;
  }
  // My own length, then the agreed one, then what this device saved earlier.
  function _displayDurationFor(songKey) {
    if (knownDuration[songKey]) return knownDuration[songKey];
    try {
      const s = _room();
      const np = s.nowPlaying, adv = s.advance;
      if (np && np.song && np.song.songKey === songKey && adv && adv.pi === np.pi
          && typeof adv.displayLenSec === "number" && adv.displayLenSec > 0) {
        return adv.displayLenSec;
      }
    } catch (e) {}
    return _savedDurationFor(songKey);
  }

  let _endedPi = null;   // the playing that my player finished
  // Every update has to say that the song is over. If one forgets it, the screen loads the song again. Only my own
  // player sets this, never the clock: someone who started late still hears the song.
  function _attach(np) {
    if (!np) return np;
    const out = (np.pi && np.pi === _endedPi) ? Object.assign({}, np, { ended: true }) : np;
    if (out.song) {
      const dd = _displayDurationFor(out.song.songKey);
      if (dd) return Object.assign({}, out, { duration: dd });
    }
    return out;
  }

  // Asked before a song is loaded. Otherwise someone who comes in at the end hears the old song from the start.
  function endedByClock(np) {
    if (!np || !np.pi || !np.song) return false;
    const maxLen = (np.settings && typeof np.settings.maxLen === "number") ? np.settings.maxLen : 0;
    if (maxLen > 0 && _elapsedSec(np) >= maxLen) return true;
    let s = null;
    try { s = _room(); } catch (e) { return false; }
    const adv = (s && s.advance && s.advance.pi === np.pi) ? s.advance : null;
    return !!(adv && typeof adv.endsAt === "number" && _nowMs() >= adv.endsAt);
  }

  function _elapsedSec(np) {
    if (!np || typeof np.startedAt !== "number") return 0;
    try {
      if (typeof ServerClock !== "undefined" && ServerClock.elapsedSince) {
        return ServerClock.elapsedSince(np.startedAt) / 1000;
      }
    } catch (e) {}
    return Math.max(0, (Date.now() - np.startedAt) / 1000);
  }
  function _nowMs() {
    try { if (typeof ServerClock !== "undefined" && ServerClock.serverNow) return ServerClock.serverNow(); }
    catch (e) {}
    return Date.now();
  }

  // --- Block-314  Tell the screen and the log
  // Does the next song not come? Look in the log for "Playback: SONG" (the agreed length, and when the next one may
  // come) and "Playback: ADVANCE" (why this tab did not send it). Is that time minutes too late? Then
  // someone sent a wrong length.
  let _loggedSongPi = null;
  let _lastAdvanceNote = "";   // what we said last, or it would come every 2 seconds
  function _rankLabel() {
    try { const r = MiddleLayer.myRanks(); if (r && r.room) return r.room === "above" ? "owner" : r.room; } catch (e) {}
    return "?";
  }
  function _logSong(np) {
    if (!np || !np.pi || np.pi === _loggedSongPi) return;
    _loggedSongPi = np.pi;
    _lastAdvanceNote = "";
    try {
      const s = _room();
      const adv = s.advance;
      const started = np.startedAt || 0;
      const rel = (t) => (typeof t === "number" && started ? ("+" + Math.round((t - started) / 1000) + "s") : "?");
      Logger.info("Playback: SONG pi=" + np.pi +
        " vid=" + (np.song ? np.song.songKey : "none") +
        " dj=" + (np.dj || "?") +
        " startedAt=" + started +
        " | agreedLen=" + (adv && adv.gateLenSec != null ? adv.gateLenSec + "s" : "none yet") +
        " gateOpens=" + (adv ? rel(adv.earliestAt) : "?") +
        " ceiling=" + (adv ? rel(adv.ceilingAt) : "?") +
        " | me=" + _rankLabel() + " slot=" + _mySlotMs() + "ms" +
        " blocked=" + (adv ? adv.blockedGuestPlus + "/g " + adv.blockedVipPlus + "/vip" : "?") +
        (adv && adv.skipWarranted ? " SKIP-WARRANTED" : ""));
    } catch (e) {}
  }
  function _mySlotMs() {
    try { const ms = MiddleLayer.myTurnMs("dj.play", { luck: () => 0 }); return ms === null ? -1 : ms; }
    catch (e) { return -1; }
  }
  function _noteAdvance(pi, note) {
    const key = String(pi) + "|" + note;
    if (key === _lastAdvanceNote) return;
    _lastAdvanceNote = key;
    Logger.info("Playback: ADVANCE pi=" + pi + " — " + note);
  }

  let _pushAfterStart = false;   // true while the past of the room is read
  function _notifyUI() {
    if (_pushAfterStart) return;
    const np = _room().nowPlaying;
    _logSong(np);
    if (_onState) _onState(_attach(np));
  }

  // Tells the person why this tab waits. Otherwise it looks broken.
  let _hold = null;
  let _onHold = null;
  function _setHold(reason) {
    const next = reason || null;
    if (next === _hold) return;
    _hold = next;
    if (next) Logger.info("Playback: holding — " + next);
    else Logger.info("Playback: hold cleared");
    if (_onHold) { try { _onHold(next); } catch (e) {} }
  }
  function onHoldChange(fn) { _onHold = fn; if (fn) { try { fn(_hold); } catch (e) {} } }

  // --- Block-315  Is it time for the next song
  // _tick runs every 2 seconds, and at the end of a song.
  // Rules:    Rule-075  Only a tab that is up to date may send
  async function _emitPlay(prev) {
    if (!eventsChannel) return null;
    return await MiddleLayer.act("dj.play", { p: prev || null });
  }

  function _tick() {
    const s = _room();
    const np = s.nowPlaying;
    const hasHead = (s.rotation || []).length > 0;

    if (!np) {
      // Nothing plays, or old events are missing and we cannot tell. In that case start nothing: others will.
      let short = null;
      try { const r = MiddleLayer.reach(); short = r ? r.short : null; }
      catch (e) { short = null; }
      if (short) {
        _noteAdvance("genesis", "HELD — this client's log is short below l=" + short.at +
          " (lowest held " + short.lowestHeld + ") with no floor to seed from, so `nothing is " +
          "playing` may be its own gap rather than the room's state. Not starting a song on it");
        return;
      }
      if (hasHead) _maybeAdvance(null);
      return;
    }
    // A playing without a song, for example because its event was deleted. No clock ends that, so go on to the next.
    if (!np.song) {
      if (hasHead) {
        _emptyAdvanceStreak++;
        _maybeAdvance(np.pi, false);
      }
      return;
    }
    _emptyAdvanceStreak = 0;

    // The longest time that the room allows. It is the last way out, so it also works when nobody can see the song.
    const maxLen = (np.settings && typeof np.settings.maxLen === "number") ? np.settings.maxLen : 0;
    const ceilElapsed = _elapsedSec(np);
    if (maxLen > 0 && ceilElapsed >= maxLen) {
      _maybeAdvance(np.pi, true);
      if (_onState) _onState(Object.assign({}, _attach(np), { elapsed: maxLen }));
      return;
    }

    const adv = (s.advance && s.advance.pi === np.pi) ? s.advance : null;
    // No agreed length yet? Then ask my player again.
    if (!adv || typeof adv.gateLenSec !== "number") _retryLength(np);
    const elapsed = Math.max(0, (_nowMs() - np.startedAt) / 1000);
    const endsAt = (adv && typeof adv.endsAt === "number") ? adv.endsAt : null;
    if (endsAt !== null && _nowMs() >= endsAt) {
      _maybeAdvance(np.pi, false);
      if (_onState) _onState(Object.assign({}, _attach(np), { elapsed: Math.min(elapsed, adv.gateLenSec) }));
      return;
    }
    if (_nowMs() - np.startedAt < GRACE_MS) return;
    if (_onState && (endsAt !== null || knownDuration[np.song.songKey])) _onState(Object.assign({}, _attach(np), { elapsed: elapsed }));
  }

  // --- Block-316  On time in a hidden tab
  // One timer for the next moment that counts: the end, the longest time, or trying again.
  // Lessons:  Lesson-010  A hidden tab slows its timers down
  let _started = false;
  let _endTimer = null;
  function _dueIn() {
    let st = null;
    try { st = _room(); } catch (e) { return null; }
    const np = st && st.nowPlaying;
    if (!np || !np.pi || !np.song) return null;
    const adv = (st.advance && st.advance.pi === np.pi) ? st.advance : null;
    const now = _nowMs();
    const ahead = [];
    if (adv && typeof adv.endsAt === "number") ahead.push(Math.max(adv.endsAt, typeof adv.earliestAt === "number" ? adv.earliestAt : 0) - now);
    const maxLen = (np.settings && typeof np.settings.maxLen === "number") ? np.settings.maxLen : 0;
    if (maxLen > 0 && typeof np.startedAt === "number") ahead.push(np.startedAt + maxLen * 1000 - now);
    if (!ahead.length) return null;
    let wait = Math.min.apply(null, ahead);
    if (_asked && _asked.key === np.pi) {
      if (!_asked.answeredAt) return null;   // its answer sets the timer again
      wait = Math.max(wait, _asked.answeredAt + ADVANCE_RESEND_MS - Date.now());
    }
    return wait;
  }
  // atOnce is false when the caller has just checked, or will do it.
  function _armEnd(atOnce) {
    if (_endTimer) { try { clearTimeout(_endTimer); } catch (e) {} _endTimer = null; }
    if (!_started) return;
    const wait = _dueIn();
    if (wait === null) return;
    if (wait <= 0) { if (atOnce !== false) _tick(); return; }
    _endTimer = setTimeout(() => { _endTimer = null; _tick(); _armEnd(false); }, wait);
  }

  let _lenRetry = null;   // { pi, at }
  function _retryLength(np) {
    if (!np || !np.song || !eventsChannel || _declaredLenPi === np.pi) return;
    const now = Date.now();
    if (_lenRetry && _lenRetry.pi === np.pi && now - _lenRetry.at < LEN_RETRY_MS) return;
    _lenRetry = { pi: np.pi, at: now };
    const r = _confirmReading(np.song.songKey);
    if (!r.ok) return;
    _declareLength(np.song.songKey, r.sec);
  }

  // --- Block-317  Send the next song
  // Many tabs may send this. It names the playing before it, so the room takes the first one and refuses the others.
  // exemptFromGate is only for the longest time: everything else waits for the agreed length.
  // Rules:    Rule-074  Anyone with the rank can do it, in turns
  // History:  History-003  When the bot goes before the owner
  const ADVANCE_RESEND_MS = 5000;   // MediaBlocked uses this too
  let _asked = null;   // the last "next song" we sent: { key, at, answeredAt }
  // First its answer, then 5 seconds more. Without this every check sends another one.
  function _waitingOnAnswer(key) {
    if (!_asked || _asked.key !== key) return false;
    const now = Date.now();
    if (!_asked.answeredAt) {
      let deadline = 22000;
      try { const t = MiddleLayer.engineTimes(); if (t && typeof t.answerMs === "number") deadline = t.answerMs; } catch (e) {}
      return (now - _asked.at) < deadline;
    }
    return (now - _asked.answeredAt) < ADVANCE_RESEND_MS;
  }
  function _noteAsked(key, sent) {
    const answer = (sent && sent.eventId) ? MiddleLayer.landed(sent.eventId) : null;
    if (!answer) { _asked = null; return; }
    const mine = { key: key, at: Date.now(), answeredAt: null };
    _asked = mine;
    Promise.resolve(answer)
      .then(() => { mine.answeredAt = Date.now(); _armEnd(); }, () => { mine.answeredAt = Date.now(); _armEnd(); });
  }

  function _maybeAdvance(prev, exemptFromGate) {
    if (_advancing) return;
    if (_waitingOnAnswer(prev || "genesis")) return;
    if (_emptyAdvanceStreak >= MAX_FAST_RETRIES) {
      const since = Date.now() - _lastAdvanceAttempt;
      if (since < BACKOFF_MS) return;
    }
    _advancing = true;
    _lastAdvanceAttempt = Date.now();
    let jitter = Math.floor(Math.random() * JITTER_MS);
    let presend = 300;   // one last short wait: did someone else send it?
    {
      try {
        const st = _room().settings || {}, turn = MiddleLayer.myTurnMs("dj.play");
        if (turn !== null) jitter = turn;
        if (typeof st.presendMs === "number") presend = st.presendMs;
      } catch (e) {}
    }
    // In a room with a bot, the bot does this. We only help when it is 10 seconds late.
    let backup = 0;
    try { const t = MiddleLayer.engineTimes(); backup = Math.max(0, (t && t.backupMs) || 0); }
    catch (e) { backup = 0; }
    const totalDelay = jitter + (exemptFromGate ? 0 : Math.max(0, presend)) + backup;
    _advanceTimer = setTimeout(async () => {
      _advanceTimer = null;
      try {
        const s0 = _room();
        const cur = s0.nowPlaying;
        const curPi = cur ? cur.pi : null;
        // Someone else was first. That is fine, not a mistake.
        if (curPi !== (prev || null)) {
          _noteAdvance(prev || "genesis", "stood down — the room already moved on to " +
            (curPi || "nothing") + ". A lost race is the protocol working, not a fault");
          _advancing = false; return;
        }

        const adv = s0.advance;
        if (!exemptFromGate && adv && cur && adv.pi === cur.pi && typeof adv.earliestAt === "number") {
          if (_nowMs() < adv.earliestAt) {
            _noteAdvance(cur.pi, "waiting for the gate — " +
              Math.round((adv.earliestAt - _nowMs()) / 1000) + "s to go, because the room's agreed " +
              "length is " + (adv.gateLenSec != null ? adv.gateLenSec + "s" : "unset (grace floor only)"));
            _advancing = false; return;
          }
        }

        // Not up to date? Then send nothing, also not at the longest time. But if this question itself fails, go on: a
        // broken check may never stop the music.
        let fit = null;
        try {
          fit = MiddleLayer.mayAdvance();
        } catch (e) { fit = null;  }
        if (fit && fit.ok === false) {
          _noteAdvance(curPi || "genesis", "HELD — " + fit.reason +
            (fit.state ? " (" + fit.state + ")" : "") +
            (fit.because ? " because=" + fit.because : "") +
            (fit.awaiting ? " waiting-for=" + fit.awaiting : "") +
            ". This client is not entitled to author " +
            "yet; something else in the room has to, or this one has to catch up first");
          _setHold(fit.reason);
          _advancing = false;
          return;
        }
        _setHold(null);
        _noteAdvance(curPi || "genesis", "SENDING the next play (p=" + (prev || "null") +
          ", waited " + totalDelay + "ms for my slot)");
        const sent = await _emitPlay(prev);
        _noteAsked(prev || "genesis", sent);
      } catch (e) { Logger.warn("Playback advance: " + e.message); }
      _advancing = false;
    }, totalDelay);
  }

  // --- Block-318  When my player is done
  // This only makes us look at the clock. The answer is for this device: "reload" (much too early, load the song once
  // more at the right place), "hold" (wait quietly for the next song), or null (it was about another playing).
  function shouldEndOn(np, songKey, pi) {
    if (typeof pi === "string" && pi && np && np.pi !== pi) return false;
    // Keep the part "songKey &&", for the same reason as in _confirmReading.
    return !!(np && np.song && songKey && np.song.songKey === songKey);
  }

  let _reloadedPi = null;   // the playing we loaded once more. A second early end just waits
  function _isEarly(np, adv) {
    const set = np.settings || {};
    const grace = (typeof set.graceMs === "number" && isFinite(set.graceMs)) ? set.graceMs : 0;
    const margin = Math.max(grace, EARLY_MARGIN_MS);
    let lenSec = (adv && adv.pi === np.pi && typeof adv.gateLenSec === "number") ? adv.gateLenSec : null;
    if (lenSec === null && typeof set.maxLen === "number" && set.maxLen > 0) lenSec = set.maxLen;   // no agreed length: then the longest time counts
    if (lenSec === null || typeof np.startedAt !== "number") return false;
    return (_nowMs() - np.startedAt) < lenSec * 1000 - margin;
  }
  function notifyEnded(songKey, pi) {
    const s = _room();
    const np = s.nowPlaying;
    if (!shouldEndOn(np, songKey, pi)) return null;
    let out = "hold";
    if (_isEarly(np, s.advance) && _reloadedPi !== np.pi) {
      _reloadedPi = np.pi;
      out = "reload";
      Logger.info("Playback: ENDED EARLY pi=" + np.pi + " vid=" + songKey + " — the room's clock is not there yet: this " +
        "device reloads it once at the room's point");
    } else {
      _endedPi = np.pi;
      Logger.info("Playback: ENDED pi=" + np.pi + " vid=" + songKey + " — holding quietly until the room's clock ends it" +
        (_reloadedPi === np.pi ? " (ended early again after its one reload)" : ""));
    }
    _tick();
    _armEnd(false);
    if (out === "hold" && _onState) _onState(_attach(np));
    return out;
  }

  return { init, initWiring, start, destroy, stop, onStateChange, onHoldChange, elapsedSec: _elapsedSec, setDuration, setDurationProvider, knownDurationFor, notifyEnded, shouldEndOn, endedByClock,
    ADVANCE_RESEND_MS,
    _tick  };   // for the tests
})();
