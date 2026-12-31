// File-024  Bot runner
// Job:      runs a bot room, on the bot's own tab: takes requests, passes on what may stand, starts and ends songs, makes
//           save points
// Rules:    Rule-075  Only a tab that is up to date may send
//           Rule-066  What starts in a room stops in leave
// Lessons:  Lesson-010  A hidden tab slows its timers down
// History:  -

// --- Block-188  Who may run, and is it still here
// Rules:    Rule-027  One bot in a room, at exactly 99
const B2Runner = (() => {
  const MODE = "backend2";

  let _on = false;
  let _ch = null;
  let _rawBridge = null;   // where we listen, so that stop can end it
  let _timer = null;
  let _oneShot = null;
  let _groupShot = null, _groupShotAt = 0;
  let _gateT0 = 0;
  let _dueTimer = null;
  let _gate = null;
  let _beat = null;
  let _spaceId = null;
  let _seen = 0;
  let _stood = 0;
  let _failed = 0;
  let _announced = false;
  let _lastSeal = 0;
  let _lastSealL = null;   // a place in the log, never a number of events: the log gets shorter
  let _sealedN = null;
  let _held = [];
  let _dropped = 0;
  let _liveHookArmed = false;
  // Every request ends in one of these, or it still waits.
  let _refused = 0, _expired = 0, _absorbed = 0;
  // How old a request is: server time against server time, own time against own time. Never mixed.
  let _lastServerTs = null, _lastServerLocal = 0;
  const MAX_HELD_INTENTS = 200;

  function runnerLevel() {
    try { return Ranks.levelOf("owner"); } catch (e) { return null; }
  }

  function isRunner(roomId) {
    const want = runnerLevel();
    if (want === null) return false;
    const got = MatrixBridge.getMyPowerLevel(roomId);
    return got === want;
  }

  function running() { return _on; }
  function room() { return _ch ? { log: _ch.events_owner || null, intents: _ch.events_uncategorized || null, spaceId: _spaceId } : null; }

  // Asked by every timer and message. If the tab left without stopping the bot, it would write one room into another.
  function _inItsRoom() {
    if (!_on) return false;
    let mode = null, log = null;
    try { mode = (typeof Backends !== "undefined" && Backends.active) ? Backends.active() : null; } catch (e) { mode = null; }
    try { const f = (typeof StreamManager !== "undefined" && StreamManager.foldScope) ? StreamManager.foldScope() : null; log = f ? f.log : null; }
    catch (e) { log = null; }
    if (mode === MODE && _ch && log && log === _ch.events_owner) return true;
    stop("this tab is no longer in its room");
    return false;
  }

  // --- Block-189  Start and end the songs
  // The bot ends a song at endsAt, the same moment that every screen shows. Without an agreed length: at the longest
  // time
  // that the room allows.
  const ADVANCE_RETRY_MS = 5000;
  const LEN_DISAGREE_SEC = 2;
  let _advSent = null;   // the next song that is on its way
  let _lenPassed = Object.create(null);
  let _ownSeq = 0;
  function _serverNow() {
    if (_offset !== null) return Date.now() + _offset;
    return (_lastServerTs === null) ? null : _lastServerTs + (Date.now() - _lastServerLocal);
  }
  function _advanceDue(st, now) {
    const np = st && st.nowPlaying;
    if (!np || !np.pi) {
      const someone = ((st && st.rotation) || []).some((r) => r && Array.isArray(r.pending) && r.pending.length > 0);
      return someone ? { p: null, key: "genesis", at: now } : null;
    }
    const a = (st.advance && st.advance.pi === np.pi) ? st.advance : null;
    if (!a || typeof np.startedAt !== "number") return null;
    if (typeof a.endsAt === "number") return { p: np.pi, key: np.pi, at: a.endsAt };
    if (typeof a.ceilingAt === "number") return { p: np.pi, key: np.pi, at: a.ceilingAt };
    return null;
  }
  function _advanceTick() {
    if (!_on || !_announced || !_mayAuthor()) return;
    const now = _serverNow();
    if (now === null) return;
    let st = null;
    try { st = StreamManager.getState(); } catch (e) { return; }
    const due = _advanceDue(st, now);
    if (!due || now < due.at) return;
    // Our own message can come back late. So only try again when it is back and the song did not change, or after a
    // long wait.
    if (_advSent && _advSent.key === due.key) {
      const echoed = _advSent.echoAt !== null;
      const since = Date.now() - (echoed ? _advSent.echoAt : _advSent.at);
      const wait = echoed ? ADVANCE_RETRY_MS : ((B2Authority.POLICY && B2Authority.POLICY.answerWindowMs) || 20000);
      if (since < wait) return;
    }
    const mine = { key: due.key, at: Date.now(), id: null, echoAt: null };
    _advSent = mine;
    _say(due.p ? "ending the song " + due.p : "starting the first song");
    let me = null;
    try { me = MatrixBridge.getUserId(); } catch (e) { me = null; }
    const r = B2Authority.submit(B2Authority.stamp({ t: "ddjp.dj.play", p: due.p }, me, Ranks.levelOf("owner"), null, null));
    _openSoon();
    if (r && r.promise && typeof r.promise.then === "function") {
      r.promise.then(function (res) {
        if (!res || !(res.eventId || res.carrier)) return;
        mine.id = res.eventId || res.carrier;
        mine.carrier = res.carrier || res.eventId;
        const e = _echoLocal.get(res.carrier || res.eventId);
        if (e && mine.echoAt === null) mine.echoAt = e.at;
      }, function () {});
    }
  }

  function _nextDueIn() {
    if (!_on || !_announced || !_mayAuthor()) return null;
    const now = _serverNow();
    if (now === null) return null;
    let st = null;
    try { st = StreamManager.getState(); } catch (e) { return null; }
    const due = _advanceDue(st, now);
    if (!due) return null;
    let wait = due.at - now;
    if (_advSent && _advSent.key === due.key) {
      const echoed = _advSent.echoAt !== null;
      const w = echoed ? ADVANCE_RETRY_MS : ((B2Authority.POLICY && B2Authority.POLICY.answerWindowMs) || 20000);
      wait = Math.max(wait, (echoed ? _advSent.echoAt : _advSent.at) + w - Date.now());
    }
    return Math.max(0, wait);
  }
  // One timer for the next moment, set again by every message. It never sets itself for right now, or it could go
  // round for ever.
  function _armDue(fromItself) {
    if (_dueTimer !== null) { try { clearTimeout(_dueTimer); } catch (e) {} _dueTimer = null; }
    if (typeof setTimeout !== "function") return;
    const ms = _nextDueIn();
    if (ms === null || (fromItself && !(ms > 0))) return;
    _dueTimer = setTimeout(function () {
      _dueTimer = null;
      if (!_inItsRoom()) return;
      try { _advanceTick(); } catch (e) { _loudWrite(e); }
      _armDue(true);
    }, ms);
  }
  function _onAnswer() {
    if (!_on || !_inItsRoom()) return;
    try { _advanceTick(); } catch (e) { _loudWrite(e); }
    if (_mayAuthor()) _openSoon();
    _armDue();
  }

  // --- Block-190  The bot's own acts, and the server clock
  function takesOwn() { return _on === true && _inItsRoom(); }
  function submitOwn(type, content) {
    const id = "$own-" + (++_ownSeq) + "-" + Date.now();
    let me = null;
    try { me = MatrixBridge.getUserId(); } catch (e) { me = null; }
    const body = Object.assign({}, content, { t: type, l: 0, dv: 2 });
    const now = _serverNow();
    _intake({ type: "m.room.message", event_id: id, room_id: _ch.events_uncategorized, sender: me,
              ts: (now === null) ? Date.now() : now, content: { body: JSON.stringify(body) },
              ddjpType: type, ddjpBody: body, own: true });
    return { eventId: id, l: 0 };
  }

  // Continue from the save point that the room was opened from, or the queue before it is lost. Then check that it
  // really
  // gives back the same room.
  function _buildSealSeed(log) {
    let base;
    try { base = (StreamManager.floorSeed && StreamManager.floorSeed()) || undefined; } catch (e) { base = undefined; }
    let seed = null;
    try { seed = StateDeriver.buildSeed(log, base); } catch (e) { seed = null; }
    if (!seed) return null;
    try {
      const again = StateDeriver.derive([], seed);
      const whole = StateDeriver.derive(log, base);
      const q = (x) => JSON.stringify((x.rotation || []).map((r) => [r.user, (r.pending || []).map((p) => p.songKey)]));
      const np = (x) => (x.nowPlaying ? x.nowPlaying.pi : null);
      const same = q(again) === q(whole) && np(again) === np(whole) &&
                   JSON.stringify(again.settings || {}) === JSON.stringify(whole.settings || {});
      return same ? seed : null;
    } catch (e) { return null; }
  }

  function stats() {
    return { seen: _seen, stood: _stood, failed: _failed, held: _held.length, dropped: _dropped,
             pending: B2Authority.pending(), merged: B2Authority.merged(), refused: _refused,
             expired: _expired, absorbed: _absorbed };
  }
  function _noteServerTs(raw) {
    if (raw && typeof raw.ts === "number" && (_lastServerTs === null || raw.ts > _lastServerTs)) {
      _lastServerTs = raw.ts; _lastServerLocal = Date.now();
    }
  }
  function _ageOf(raw) {
    const now = _serverNow();
    if (!raw || typeof raw.ts !== "number" || now === null) return 0;
    return now - raw.ts;
  }

  const RT_MAX_MS = 3500;
  const _sentLocal = new Map();   // our message -> when it left
  const _echoLocal = new Map();   // our message -> when it came back, if that was before we knew its id
  let _offset = null, _offsetRt = Infinity, _offsetAt = 0;
  // Our own messages tell how far the server clock is off. The quickest trip is the best one.
  function _sample(t0, t1, stamp) {
    const rt = t1 - t0;
    if (!(rt >= 0 && rt <= RT_MAX_MS) || typeof stamp !== "number") return;
    if (rt <= _offsetRt || (Date.now() - _offsetAt) > 300000) {
      _offset = stamp - (t0 + t1) / 2; _offsetRt = rt; _offsetAt = Date.now();
    }
  }
  function _noteOwnEcho(raw) {
    if (!raw || !raw.event_id || typeof raw.ts !== "number") return;
    let me = null;
    try { me = MatrixBridge.getUserId(); } catch (e) { me = null; }
    if (!me || raw.sender !== me) return;
    const now = Date.now();
    if (_sentLocal.has(raw.event_id)) { _sample(_sentLocal.get(raw.event_id), now, raw.ts); _sentLocal.delete(raw.event_id); }
    else _echoLocal.set(raw.event_id, { ts: raw.ts, at: now });
    if (_advSent && _advSent.echoAt === null && (raw.event_id === _advSent.carrier || raw.event_id === _advSent.id)) _advSent.echoAt = now;
    while (_echoLocal.size > 50) _echoLocal.delete(_echoLocal.keys().next().value);
    while (_sentLocal.size > 50) _sentLocal.delete(_sentLocal.keys().next().value);
  }

  // --- Block-191  Start, go live and stop
  function start(opts) {
    const o = opts || {};
    const ch = o.channels || null;
    const spaceId = o.spaceId || null;
    // Change nothing before all checks are good. A refusal also stops a bot that still runs for another room.
    const refuse = (r) => { if (_on) stop("the room this tab entered refused it: " + r.reason); return r; };
    if (!ch || !ch.events_uncategorized || !ch.events_owner) {
      return refuse({ ok: false, reason: "a runner needs both the intents and the log channels" });
    }
    // A bot can be in a shared room too. Passing on there would do every act twice.
    const mode = (typeof Backends !== "undefined" && Backends.active) ? Backends.active() : null;
    if (mode !== MODE) {
      return refuse({ ok: false, reason: "this client is not running the bot-run engine", mode: mode });
    }
    if (spaceId) {
      let declared = null;
      try { declared = Backends.resolveMode(MatrixBridge.getCreateContent(spaceId)); } catch (e) { declared = null; }
      if (declared !== MODE) {
        return refuse({ ok: false, reason: "this room does not declare the bot-run engine", declared: declared });
      }
    }
    if (!isRunner(ch.events_owner)) {
      return refuse({ ok: false, reason: "not the runner in this room", level: MatrixBridge.getMyPowerLevel(ch.events_owner) });
    }
    const bad = B2Authority.validatePolicy ? B2Authority.validatePolicy() : [];
    if (bad.length) return refuse({ ok: false, reason: "the send table fails its check: " + bad.join("; ") });
    if (_on && _ch && _ch.events_owner === ch.events_owner) return { ok: true, already: true };
    if (_on) stop("the tab entered another bot room");

    _ch = ch;
    _spaceId = spaceId;
    _on = true;
    _seen = 0; _stood = 0; _failed = 0; _announced = false; _held = []; _dropped = 0;
    _refused = 0; _expired = 0; _absorbed = 0; _lastServerTs = null; _lastServerLocal = 0;
    _advSent = null; _lenPassed = Object.create(null);
    _offset = null; _offsetRt = Infinity; _offsetAt = 0; _sentLocal.clear(); _echoLocal.clear();
    _lastSeal = 0; _lastSealL = null; _sealedN = null;
    B2Authority.reset();
    B2Authority.attach(function (type, payload) { return _write(type, payload); });
    _rawBridge = MatrixBridge;
    _rawBridge.onRawEvent(_onRaw);
    try { if (typeof _rawBridge.onServerAnswer === "function") _rawBridge.onServerAnswer(_onAnswer); } catch (e) {}
    _say("listening for intents on " + _ch.events_uncategorized);
    _timer = setInterval(function () {
      if (!_inItsRoom()) return;
      try { _advanceTick(); } catch (e) { _loudWrite(e); }
    }, 250);
    _gateT0 = Date.now();
    _gate = setInterval(function () {
      if (!_inItsRoom()) return;
      _openSoon();
    }, B2Authority.POLICY.gate.intervalMs);
    _beat = setInterval(function () {
      if (!_inItsRoom()) return;
      _say("seen " + _seen + ", relayed " + _stood + ", merged " + B2Authority.merged() +
           ", refused " + _refused + ", too old " + _expired + ", handled " + _absorbed +
           ", failed " + _failed + ", waiting " + B2Authority.pending() + ", held " + _held.length +
           (_dropped ? ", dropped " + _dropped : "") + ", may-write=" + _mayAuthor());
      _drainHeld();
      _maybeSeal();
    }, 60000);

    // Once per page, and it fires each time that the tab is caught up again.
    if (!_liveHookArmed) {
      try { MatrixBridge.onAuthorReady(_onLive); _liveHookArmed = true; } catch (e) { _loudWrite(e); }
    }
    if (_mayAuthor()) _goLive();
    return { ok: true };
  }
  function _onLive() {
    if (!_on || !_inItsRoom()) return;
    if (!_announced) _goLive();
    else _drainHeld();
    _armDue();
  }

  function _mayAuthor() {
    try {
      if (typeof MatrixBridge.mayAuthor !== "function") return true;
      const fit = MatrixBridge.mayAuthor();
      return !(fit && fit.ok === false);
    } catch (e) { return false; }
  }
  function _goLive() {
    if (!_on || _announced) return;
    _announced = true;
    announce();
    _drainHeld();
    _say("caught up — announced and now relaying");
  }

  function stop(why) {
    if (!_on) return { ok: true, already: true };
    _on = false;
    try { (_rawBridge || MatrixBridge).offRawEvent(_onRaw); } catch (e) {}
    try { const b = _rawBridge || MatrixBridge; if (typeof b.offServerAnswer === "function") b.offServerAnswer(_onAnswer); } catch (e) {}
    _rawBridge = null;
    if (_timer) { clearInterval(_timer); _timer = null; }
    if (_gate) { clearInterval(_gate); _gate = null; }
    if (_oneShot) { clearTimeout(_oneShot); _oneShot = null; }
    if (_groupShot) { clearTimeout(_groupShot); _groupShot = null; }
    if (_dueTimer !== null) { clearTimeout(_dueTimer); _dueTimer = null; }
    if (_beat) { clearInterval(_beat); _beat = null; }
    let out = null;
    // What was accepted still goes out, to its own room. What was only kept is dropped.
    try { out = B2Authority.flush(); } catch (e) { _loudWrite(e); }
    const sent = (out && out.sent) || 0;
    const dropped = _held.length;
    _held = [];
    _say("stopped — " + (why || "asked to stop") + (sent ? "; first sent " + sent + " promised act(s) to " + (_ch && _ch.events_owner) : "") +
      (dropped ? "; " + dropped + " held intent(s) dropped" : ""));
    return { ok: true, sent: sent, dropped: dropped };
  }

  // "I listen from now on." Older requests are never read, so nothing is done twice.
  function announce() {
    return B2Authority.submitRaw("ddjp.bot.here", {});
  }

  // --- Block-192  Take in and judge requests
  function _onRaw(raw) {
    if (!_on || !raw || !_inItsRoom()) return;
    _noteServerTs(raw);
    _noteOwnEcho(raw);
    try { _advanceTick(); } catch (e) { _loudWrite(e); }
    if (_mayAuthor()) _openSoon();
    _armDue();
    if (raw.type !== "m.room.message") return;
    if (raw.room_id !== _ch.events_uncategorized) return;
    _intake(raw);
  }
  function _intake(raw) {
    // Behind? Keep it, do not lose it. It is judged later, with the rank and the room of that moment.
    if (!_mayAuthor()) {
      _held.push(raw);
      while (_held.length > MAX_HELD_INTENTS) { _held.shift(); _dropped++; }
      return;
    }
    _drainHeld();
    _consider(raw);
  }

  function _drainHeld() {
    if (!_held.length || !_mayAuthor()) return;
    const batch = _held;
    _held = [];
    _say("catching up on " + batch.length + " held intent(s)");
    for (const r of batch) _consider(r);
  }

  function _consider(raw) {
    let intent = null;
    try { intent = JSON.parse(raw.content.body); } catch (e) { return; }
    if (!intent || typeof intent.t !== "string") return;
    _seen++;
    // Keep these lines: without them a deaf bot and a quiet room look the same.
    _say("saw " + intent.t + " from " + raw.sender);

    const rank = MatrixBridge.getUserEffectiveRank(_spaceId, _ch, raw.sender);
    const state = StreamManager.getState();
    const window = (B2Authority.POLICY && B2Authority.POLICY.answerWindowMs) || 20000;
    if (_ageOf(raw) > window) {
      _expired++;
      _say("too old to answer " + intent.t + " from " + raw.sender + " — dropped");
      return;
    }
    const verdict = B2Authority.evaluate(
      Object.assign({}, intent, { actor: raw.sender }), state, rank,
      (typeof StreamManager.getLog === "function")
        ? { log: StreamManager.getLog(), seed: (typeof StreamManager.floorSeed === "function") ? (StreamManager.floorSeed() || undefined) : undefined }
        : undefined);
    if (!verdict.ok) {
      _refused++;
      _say("refused " + intent.t + " from " + raw.sender + " — " + (verdict.reason || "no reason"));
      if (!verdict.silent && (!B2Authority.classify(intent.t) || !B2Authority.classify(intent.t).bot)) {
        B2Authority.submit(B2Authority.refusal(intent, raw.sender, rank, raw.event_id, verdict.reason, verdict.code));
        _openSoon();
      }
      return;
    }

    _stood++;
    if (!B2Authority.relays(intent.t)) {
      _absorbed++;
      _say("accepted " + intent.t + " from " + raw.sender + " — handled by the bot, not relayed");
      return;
    }
    // Only the first length, or another one from a higher rank, can change something.
    if (intent.t === "ddjp.play.len" && typeof intent.pi === "string") {
      const prev = _lenPassed[intent.pi];
      const sec = Number(intent.sec);
      if (prev && !(rank > prev.rank && Math.abs(sec - prev.sec) >= LEN_DISAGREE_SEC)) {
        _absorbed++;
        _say("length for " + intent.pi + " from " + raw.sender + " changes nothing — not passed on");
        return;
      }
      _lenPassed[intent.pi] = { rank: rank, sec: sec };
      const keys = Object.keys(_lenPassed);
      if (keys.length > 40) delete _lenPassed[keys[0]];
    }
    _say("relaying " + intent.t + " from " + raw.sender + " at rank " + rank);
    const r = B2Authority.submit(B2Authority.stamp(intent, raw.sender, rank, raw.event_id, null));
    _openSoon();
    if (r && r.tooFast) { _stood--; _refused++; }
  }

  // --- Block-193  Make save points
  // Once a minute: did something change that counts, and are there enough events or is it long enough ago? The same
  // rule
  // as in a shared room.
  function sealDue(o) {
    const log = Array.isArray(o.log) ? o.log : [];
    const floorL = (o.floor && typeof o.floor.floorL === "number") ? o.floor.floorL : -Infinity;
    const sealedL = (typeof o.lastSealL === "number") ? o.lastSealL : -Infinity;
    const anchor = Math.max(floorL, sealedL);
    const above = log.filter(function (e) { return e && typeof e.l === "number" && e.l > anchor; });
    const changed = (typeof o.countable === "function") ? o.countable(above) : above.length;
    if (changed === 0) return { due: false, reason: "nothing-changed", newEvents: 0 };
    if (changed >= o.every) return { due: true, reason: "count", newEvents: changed };
    let newest = null;
    for (const e of log) if (e && typeof e.ts === "number" && (newest === null || e.ts > newest)) newest = e.ts;
    const sinceFloor = (typeof o.floorAt === "number" && typeof newest === "number") ? newest - o.floorAt : Infinity;
    if (sinceFloor < o.cooldownMs) return { due: false, reason: "not-due", newEvents: changed, sinceFloor: sinceFloor };
    if (o.inflight) return { due: false, reason: "in-flight", newEvents: changed, sinceFloor: sinceFloor };
    return { due: true, reason: "time", newEvents: changed, sinceFloor: sinceFloor };
  }

  function _countable(list) {
    let legal = null;
    try { legal = (typeof StreamManager !== "undefined" && StreamManager.isLegal) ? StreamManager.isLegal : null; } catch (e) { legal = null; }
    const kept = (typeof legal === "function")
      ? list.filter(function (e) { const id = e && (e.eventId || e.event_id); return !(id && !legal(id)); })
      : list;
    try {
      if (typeof Checkpoint !== "undefined" && typeof Checkpoint._countable === "function") return Checkpoint._countable(kept);
    } catch (e) {}
    return kept.length;
  }

  function _maybeSeal() {
    if (!_on || !_mayAuthor()) return null;
    let st = null;
    try { st = StreamManager.getState(); } catch (e) { return null; }
    if (!st) return null;
    const set = st.settings || {};
    const every = (typeof set.checkpointEvery === "number" && set.checkpointEvery > 0) ? set.checkpointEvery : 40;
    const cool = (typeof set.checkpointCooldownMs === "number") ? set.checkpointCooldownMs : 1200000;

    let log = [];
    try { log = StreamManager.getLog() || []; } catch (e) { return null; }
    const floor = B2Checkpoint.floor();
    const now = Date.now();
    const verdict = sealDue({
      log: log, floor: floor, floorAt: B2Checkpoint.floorAt(), lastSealL: _lastSealL,
      inflight: _sealedN !== null && (!floor || floor.n < _sealedN) && (now - _lastSeal) < cool,
      every: every, cooldownMs: cool, countable: _countable,
    });
    if (!verdict.due) return verdict;

    const head = log.length ? log[log.length - 1] : null;
    // The start state of the reducer, not what the screen shows: nobody can go on from that.
    const seed = _buildSealSeed(log);
    if (!seed) { _say("seal refused — the starting state does not reproduce this room"); return verdict; }
    const out = B2Checkpoint.seal(seed, {
      isRunner: true,
      floorL: head ? (head.l || null) : null,
      covers: head ? (head.eventId || null) : null,
    });
    if (!out || !out.ok) { _say("seal refused — " + ((out && out.reason) || "unknown")); return verdict; }
    _lastSeal = now;
    _lastSealL = (head && typeof head.l === "number") ? head.l : null;
    _sealedN = out.cp.n;
    _say("sealing checkpoint n=" + out.cp.n + " (" + verdict.reason + ") over " + verdict.newEvents + " countable event(s)");
    B2Authority.submitRaw(B2Checkpoint.TYPE, out.cp);
    return verdict;
  }

  // --- Block-194  Open the gate and write
  function _openSoon() {
    let r = null;
    try { r = B2Authority.openIfDue(); } catch (e) { _loudWrite(e); return; }
    // An act that may not wait: one timer for the moment that the gate may open again.
    if (r && r.reason === "between-openings" && r.urgent === true && !_oneShot && typeof setTimeout === "function") {
      _oneShot = setTimeout(function () { _oneShot = null; if (_on && _inItsRoom()) _openSoon(); }, Math.max(0, r.waitMs || 0));
    }
    // A group that waits: one timer for the beat of the gate on which it is due.
    if (r && typeof r.dueInMs === "number" && typeof setTimeout === "function") {
      const I = B2Authority.POLICY.gate.intervalMs, now = Date.now();
      const due = now + Math.max(r.dueInMs, r.reason === "between-openings" ? (r.waitMs || 0) : 0);
      const at = _gateT0 + Math.max(1, Math.ceil((due - _gateT0) / I)) * I;
      if (_groupShot && _groupShotAt <= at) return;
      if (_groupShot) clearTimeout(_groupShot);
      _groupShotAt = at;
      _groupShot = setTimeout(function () { _groupShot = null; if (_on && _inItsRoom()) _openSoon(); }, Math.max(0, at - now));
    }
  }
  function _write(type, payload) {
    if (!_ch || !_ch.events_owner) return null;
    let out = null;
    const t0 = Date.now();
    // sendEvent makes the whole message itself. Do not wrap it.
    try { out = MatrixBridge.sendEvent(_ch.events_owner, type, payload || {}); }
    catch (e) { _failed++; _loudWrite(e); return null; }
    if (out && typeof out.then === "function") {
      return out.then(function (res) {
        if (res && res.eventId) {
          const e = _echoLocal.get(res.eventId);
          if (e) { _sample(t0, e.at, e.ts); _echoLocal.delete(res.eventId); }
          else _sentLocal.set(res.eventId, t0);
        }
        return res;
      }).catch(function (e) { _failed++; _loudWrite(e); return null; });
    }
    return out;
  }
  function _say(m) { try { Logger.info("backend2: runner " + m); } catch (e) {} }
  function _loudWrite(e) {
    try { Logger.error("backend2: runner write failed — " + ((e && e.message) || e)); } catch (x) {}
  }

  return { start, stop, announce, isRunner, runnerLevel, running, room, stats, _onRaw, takesOwn, submitOwn, _advanceTick, _serverNow, _buildSealSeed,
    _maybeSeal, sealDue };
})();
