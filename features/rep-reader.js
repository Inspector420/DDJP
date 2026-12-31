// File-061  Reputation reader
// Job:      reads the last summary of the bot on every device, counts on from there, and gives the REP number of a person
// Rules:    Rule-101  Reach REP and the history bot only through doors
//           Rule-056  Show no number rather than a half one
//           Rule-005  Believe a bot summary only from the owner level
// Lessons:  -
// History:  -

// --- Block-354  Count on from the last summary
// For everyone, also people whom the bot did not name yet: an addition can name them later.
// Lessons:  Rule-009  "I cannot tell" is a real answer
//           Lesson-017  A tab that is behind proves nothing
const RepReader = (() => {
  const TICK_MS = 15000;
  const SOON_MS = 1000;
  const ADDS_CAP = 500;   // a new summary clears them
  const SEEN_CAP = 5000;

  let _r = null, _gen = 0;

  const _log = (msg) => RepPorts.log("info", msg);
  const _warn = (msg) => RepPorts.log("warn", msg);
  function _now() { const t = RepPorts.serverNow(); return (typeof t === "number" && isFinite(t) && t > 0) ? t : null; }
  function _interval() { return RepRules.intervalOf(RepPorts.settings() || {}); }
  function _dur(ms) { if (!(ms >= 0)) return "?"; if (ms < 7200000) return Math.round(ms / 60000) + " min"; return Math.round(ms / 3600000) + " h"; }

  function _refreshPlays(r) {
    const map = Object.create(null);
    for (const p of (RepPorts.playings() || [])) if (p && typeof p.pi === "string" && typeof p.l === "number") map[p.pi] = p;
    r.plays = map;
    r.order = Object.keys(map).map((k) => map[k]).sort((a, b) => RepRules.compareAt(a.l, a.pi, b.l, b.pi));
    r.playsAt = _now();
  }
  // The bot does the same in Block-331  Count a vote once (_verdict). Do you change one? Then change both.
  function _verdict(r, e) {
    const legal = RepPorts.isLegal(e.eventId);
    if (legal !== null) return { eligible: legal !== false, onAir: null };
    const x = { pi: e.content && e.content.p, l: e.l, id: e.eventId };
    let a = RepRules.onAirAmong(r.order || [], x);
    if (a === null) { const n = _now(); if (r.playsAt === null || n === null || n - r.playsAt >= 1000) { _refreshPlays(r); a = RepRules.onAirAmong(r.order || [], x); } }
    return { eligible: true, onAir: a };
  }
  function _playing(r, pi) {
    if (typeof pi !== "string") return null;
    let p = r.plays[pi];
    if (!p) { const n = _now(); if (r.playsAt === null || n === null || n - r.playsAt >= 1000) { _refreshPlays(r); p = r.plays[pi]; } }
    return p || null;
  }

  function _count(r, e) {
    if (!r.sum || !e || !RepRules.kindOf(e.type)) return false;
    const pi = e.content && e.content.p;
    const playing = _playing(r, pi);
    if (!playing) { _hold(r, e); return false; }
    const vd = _verdict(r, e);
    const res = RepRules.add(r.acc, { type: e.type, voter: e.sender, pi: pi }, playing, r.sum.cut, vd.eligible, vd.onAir);
    if (res.added) r.fwd = null;
    else if (res.why === "not eligible") _say(r, pi, "the room's fold refused it", e);
    else if (res.why === "not on air where it landed") _say(r, pi, "its song had already ended where it landed (song history's rows)", e);
    return res.added;
  }
  // Say it once for each song and reason. Without this, votes seemed to do nothing and nobody could see why.
  function _say(r, pi, why, e) {
    const k = String(pi) + "\u0000" + why;
    if (r.said[k]) return;
    r.said[k] = 1;
    if (++r.saidN > SEEN_CAP) { r.said = Object.create(null); r.saidN = 0; }
    _log("a " + (RepRules.kindOf(e.type) === "v" ? "vote" : "save") + " on " + pi + " (l=" + e.l + ", by " + e.sender + ") is not counted — " + why);
  }
  function _hold(r, e) {
    const h = r.acc.held;
    if (typeof (e.content && e.content.p) !== "string" || typeof e.eventId !== "string") return;
    if (h.some((x) => x.id === e.eventId)) return;
    _say(r, e.content.p, "its song is not in song history yet; it waits", e);
    h.push({ id: e.eventId, type: e.type, sender: e.sender, p: e.content.p, l: e.l, ts: e.ts });
    if (h.length > RepRules.LIMITS.heldUnknown) h.splice(0, h.length - RepRules.LIMITS.heldUnknown);
  }
  // Votes whose song was not in the song history yet.
  function _retryHeld(r, now) {
    const I = _interval(), keep = [], settled = RepPorts.mayAuthor();
    let n = 0;
    for (const h of r.acc.held) {
      const e = { eventId: h.id, type: h.type, sender: h.sender, content: { p: h.p }, l: h.l, ts: h.ts };
      if (_playing(r, h.p)) { if (_count(r, e)) n++; continue; }
      if (settled && I !== null && now !== null && typeof h.ts === "number" && h.ts < now - RepRules.LIMITS.lookbackFactor * I) { _say(r, h.p, "its song never reached song history; no longer waited for", e); continue; }
      keep.push(h);
    }
    r.acc.held = keep;
    if (n) _changed(r);
  }
  function _changed(r) { if (r && r.ready && _r === r) RepPorts.peopleChanged(); }
  function _countAll(r, list) { let n = 0; for (const e of (list || [])) if (_count(r, e)) n++; return n; }

  // --- Block-355  Take a message of the bot
  function _take(r, m, how) {
    const kind = m.type === RepRules.TYPES.summary ? "summary" : (m.type === RepRules.TYPES.addition ? "addition" : null);
    if (!kind || typeof m.id !== "string") return false;
    // The same message can come in live and when we read back.
    if (r.seen[m.id]) return false;
    r.seen[m.id] = 1;
    if (++r.seenN > SEEN_CAP) { r.seen = Object.create(null); r.seenN = 0; }
    const t = RepRules.trust({ channel: m.channel, id: m.id, senderIs: (rank) => RepPorts.rankAtLeast(m.sender, rank) });
    if (!t.ok) { _log("ignored a REP " + kind + " from " + (m.channel || "another channel") + " / " + m.sender + " — " + t.why); return false; }
    const body = RepRules.unstamp(m.body);
    const reserved = RepPorts.sideReserved();
    const codes = RepPorts.countryCodes();
    if (kind === "summary") {
      const v = RepRules.readSummary(body, reserved, codes);
      if (!v.ok) { _log("ignored a REP summary from " + m.sender + " — " + v.why); return false; }
      const cand = Object.assign({}, v.value, { id: m.id, l: (typeof m.l === "number") ? m.l : 0, ts: m.ts, sender: m.sender });
      if (r.sum && RepRules.newer(r.sum, cand) !== cand) return false;
      _adopt(r, cand, how);
      _countriesMoved(r);
      return true;
    }
    const v = RepRules.readAddition(body, reserved, codes);
    if (!v.ok) { _log("ignored a REP addition from " + m.sender + " — " + v.why); return false; }
    const a = Object.assign({}, v.value, { id: m.id });
    // An addition can come before its summary, so keep it.
    if (r.sum && a.n < r.sum.n) return false;
    r.adds.push(a);
    if (r.adds.length > ADDS_CAP) r.adds.splice(0, r.adds.length - ADDS_CAP);
    if (r.sum && a.of === r.sum.id && a.n === r.sum.n) {
      r.pub = null;
      _log("addition " + a.k + " to n=" + a.n + " from " + m.sender + " — " + a.rows.length + " people");
      _changed(r);
      _countriesMoved(r);
    }
    return true;
  }
  // Countries can be shown at once. They are the word of the bot and not a count, so they do not wait.
  function _countriesOf(r) {
    if (!r || !r.sum) return {};
    if (!r.cc) r.cc = RepRules.publishedCountries(r.sum, r.adds);
    return Object.assign({}, r.cc);
  }
  function _countriesMoved(r) {
    if (!r || _r !== r) return;
    r.cc = null;
    const cc = _countriesOf(r);
    const sig = Object.keys(cc).sort().map((u) => u + "=" + cc[u]).join(",");
    if (sig === r.ccSig) return;
    r.ccSig = sig;
    _log("countries from summary n=" + (r.sum ? r.sum.n : "?") + " — " + Object.keys(cc).length + " people with a country");
    RepPorts.peopleChanged();
  }
  function _adopt(r, sum, how) {
    r.sum = sum;
    r.adds = r.adds.filter((a) => a.n >= sum.n);
    r.pub = null; r.fwd = null; r.cc = null; r.noRow = Object.create(null);
    // A new summary has everything before its cut, so what we counted there goes away.
    for (const pi of Object.keys(r.acc.byPi)) {
      const p = r.acc.byPi[pi];
      if (RepRules.compareAt(p.l, pi, sum.cut.pos, sum.cut.pi) < 0) delete r.acc.byPi[pi];
    }
    r.ready = false; r.waitSaid = false; r.shortSaid = false;
    const added = RepRules.published(sum, r.adds);
    _log("summary n=" + sum.n + " from " + sum.sender + " (cut l=" + sum.cut.pos + ", " + sum.rows.length + " people" +
      (sum.more ? ", " + sum.more + " left out: size limit" : "") + ", +" + (Object.keys(added).length - sum.rows.length) +
      " added; " + how + ") — counting forward from the cut");
    _readFromCut(r);
  }

  // --- Block-356  When a number may be shown
  // Only when everything after the cut has been read: from this tab, and from the server for the part it does not hold.
  function _readFromCut(r) {
    if (_r !== r || !r.sum || r.ready || r.reading) return;
    const sum = r.sum;
    if (!RepPorts.mayAuthor()) {
      if (!r.waitSaid) { r.waitSaid = true; _log("reading back from the cut — none shown yet (this tab is still catching up)"); }
      return;
    }
    const from = RepPorts.heldFrom();
    if (from === undefined) {
      if (!r.waitSaid) { r.waitSaid = true; _log("reading back from the cut — none shown (this tab cannot say where its log starts)"); }
      return;
    }
    const held = _countAll(r, RepPorts.heldLog());
    if (from === null || from <= sum.cut.pos) { _ready(r, "the held log reaches the cut", held); return; }
    r.reading = true;
    Promise.resolve(RepPorts.pageReactions(sum.cut.pos, from - 1, null)).then((got) => {
      r.reading = false;
      if (_r !== r) return;
      if (r.sum !== sum) { _readFromCut(r); return; }
      const list = Array.isArray(got) ? got : [];
      const paged = _countAll(r, list);
      if (typeof list.reachedFrom === "number" && list.reachedFrom <= sum.cut.pos) {
        _ready(r, "read back from the cut, l=" + sum.cut.pos + " to l=" + (from - 1) + " (" + list.length + " event(s) paged)", held + paged);
        return;
      }
      if (!r.shortSaid) {
        r.shortSaid = true;
        _log("reading back from the cut stopped short" + (typeof list.reachedFrom === "number" ? " at l=" + list.reachedFrom : "") +
          " — none shown yet; tried again");
      }
    }, (e) => { r.reading = false; _warn("reading back from the cut failed — " + ((e && e.message) || e) + "; tried again"); });
  }
  function _countedSinceCut(r) {
    let n = 0;
    for (const pi of Object.keys(r.acc.byPi)) { const p = r.acc.byPi[pi]; n += Object.keys(p.v || {}).length + Object.keys(p.s || {}).length; }
    return n;
  }
  function _ready(r, how, n) {
    // The log says apart what is counted now and what was counted before. One number looked like a fault.
    r.ready = true; r.fwd = null;
    _log("showing REP from summary n=" + r.sum.n + " — " + Object.keys(_published(r)).length + " people (" + how + "; " + n +
      " newly counted, " + Math.max(0, _countedSinceCut(r) - n) + " already counted since the cut)");
    _noteNoRow(r);
    _changed(r);
  }
  function _published(r) { if (!r.pub) r.pub = RepRules.published(r.sum, r.adds); return r.pub; }
  function _forward(r) { if (!r.fwd) r.fwd = RepRules.contributions(r.acc); return r.fwd; }

  // Someone is active here, but the bot did not name them: say once in the log why there is no number.
  function _noteNoRow(r) {
    if (!r.ready || !r.sum) return;
    const view = RepPorts.whoIsActive(_now());
    if (!view || !Array.isArray(view.people)) return;
    const pub = _published(r);
    for (const p of view.people) {
      const u = p && p.userId;
      if (typeof u !== "string" || pub[u] || r.noRow[u]) continue;
      r.noRow[u] = 1;
      _log(u + " is active here and has no row from the bot (not in the bot's view when it last published" +
        (r.sum.more ? ", or one of the " + r.sum.more + " it left out at the size limit" : "") + ")");
    }
  }

  // --- Block-357  Look back, and listen
  function _lookBack(r) {
    // Not before the settings of the room are read: how far we look back depends on them.
    if (!RepPorts.mayAuthor()) { _soon(r); return; }
    const now = _now(), I = _interval();
    if (now === null || I === null) return;
    const span = RepRules.LIMITS.lookbackFactor * I;
    r.looking = true;
    Promise.resolve(RepPorts.readOwnerChannelBack(now - span)).then((list) => {
      r.looking = false;
      if (_r !== r) return;
      if (!list || list.ok !== true) {
        if (!r.lookSaid) { r.lookSaid = true; _log("could not read the owner-level channel back yet — tried again"); }
        return;
      }
      r.looked = true;
      for (const m of list) {
        if (!m) continue;
        _take(r, { id: m.id, channel: RepRules.TRUST.channel, sender: m.sender, ts: m.ts, l: m.l, type: m.type, body: m.body }, "read back");
      }
      if (!r.sum) _log("no summary from the bot in the last " + _dur(span) + " — none shown");
    }, (e) => { r.looking = false; _warn("reading the owner-level channel back failed — " + ((e && e.message) || e)); });
  }

  function _onReaction(e) {
    const r = _r;
    if (!r || !r.sum) return;
    if (_count(r, e)) _changed(r);
    if (!r.ready) _soon(r);
  }
  function _onMessage(m) {
    const r = _r, t = m.kind === "rep.summary" ? RepRules.TYPES.summary : (m.kind === "rep.add" ? RepRules.TYPES.addition : null);
    if (!r || !t) return;
    _take(r, { id: m.id, channel: m.where, sender: m.from, ts: m.at, l: m.place, type: t, body: m.says }, "live");
  }
  function _onSettings() { _changed(_r); }   // a switch for own votes changes the numbers at once
  let _settingsHeard = false;
  function _onCaughtUp() { if (_r) _soon(_r); }
  let _caughtUpHeard = false;
  function _soon(r) {
    // Within a second, and only once.
    if (!r || r.soonTimer || _r !== r) return;
    r.soonTimer = setTimeout(() => { r.soonTimer = null; if (_r === r) _step(r); }, SOON_MS);
  }
  function _step(r) {
    if (_r !== r) return;
    if (!r.looked && !r.looking) _lookBack(r);
    if (r.sum && !r.ready) _readFromCut(r);
    if (r.sum && r.acc.held.length) _retryHeld(r, _now());
    if (r.ready) _noteNoRow(r);
  }

  // --- Block-358  What the screens get
  // The row of the bot, plus what this device counted since then, with the switches of the room as they are now.
  function badge(userId) {
    const r = _r;
    if (!r || !r.ready || !r.sum || typeof userId !== "string") return null;
    const row = _published(r)[userId];
    if (!row) return null;   // the bot did not name this person: show nothing, never a 0
    const rep = RepRules.shown(RepRules.plus(row, _forward(r)[userId]), RepPorts.settings() || {}).REP;
    return { rep: rep, text: rep + " REP" };
  }

  function countries() { return _countriesOf(_r); }

  // --- Block-359  Start and stop
  function enter(ctx) {
    const c = ctx || {};
    if (typeof c.spaceId !== "string" || !c.channels || !c.channels.events_owner) { if (_r) _stop("no room with an owner-level channel"); return; }
    if (_r && _r.spaceId === c.spaceId) return;
    if (_r) _stop("another room");
    _start(c.spaceId);
  }
  function leave(why) { if (_r) _stop(why || "the tab left the room"); }
  function _start(spaceId) {
    const r = { gen: ++_gen, spaceId: spaceId, sum: null, adds: [], acc: RepRules.newAccumulator(),
      plays: Object.create(null), order: [], playsAt: null, pub: null, fwd: null, cc: null, ccSig: "", ready: false, reading: false, looked: false,
      looking: false, lookSaid: false, waitSaid: false, shortSaid: false, noRow: Object.create(null),
      seen: Object.create(null), seenN: 0, said: Object.create(null), saidN: 0, tick: null, soonTimer: null };
    _r = r;
    RepPorts.onReactions(_onReaction);
    RepPorts.onMessage(_onMessage);
    // These two lists keep their listeners when a room is left, so only once per page.
    if (!_settingsHeard) { _settingsHeard = true; RepPorts.onSettingsChange(_onSettings); }
    if (!_caughtUpHeard) { _caughtUpHeard = true; RepPorts.onCaughtUp(_onCaughtUp); }
    r.tick = setInterval(() => { if (_r === r) _step(r); }, TICK_MS);
    _step(r);
  }
  function _stop(why) {
    const r = _r;
    if (!r) return;
    _r = null;
    RepPorts.offReactions(_onReaction);
    RepPorts.offMessage(_onMessage);
    if (r.tick) { clearInterval(r.tick); r.tick = null; }
    if (r.soonTimer) { clearTimeout(r.soonTimer); r.soonTimer = null; }
    _log("reader stopped — " + why);
  }

  function _stateForTest() {
    const r = _r;
    if (!r) return null;
    return { gen: r.gen, spaceId: r.spaceId, ready: r.ready, looked: r.looked, reading: r.reading,
      sum: r.sum ? { id: r.sum.id, n: r.sum.n, cut: r.sum.cut, people: r.sum.rows.length, more: r.sum.more, sender: r.sum.sender } : null,
      adds: r.adds.length, held: r.acc.held.length, playings: Object.keys(r.acc.byPi).length,
      timers: { tick: !!r.tick, soon: !!r.soonTimer } };
  }
  function _stepForTest() { if (_r) _step(_r); }

  return { enter, leave, badge, countries, TICK_MS, SOON_MS, _stateForTest, _stepForTest };
})();
