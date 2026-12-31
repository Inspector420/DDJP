// File-059  The bot and blocked songs
// Job:      looks up where the songs in the queue are blocked, and warns the DJ, skips or removes them, as the room wants.
//           Only on the tab of the bot
// Rules:    Rule-101  Reach REP and the history bot only through doors
//           Rule-075  Only a tab that is up to date may send
// Lessons:  -
// History:  -

// --- Block-343  What the room wants
// This is a guess of the bot and never part of the room: what is blocked, against the countries of the people here.
const RepGeo = (() => {
  const TICK_MS = 5000;
  const DECIDE_MS = 10000;   // later than this in the song: let it play
  const RETRY_MS = 10 * 60 * 1000;   // no source answered: ask again after this
  const SETTLE_MS = 60000;   // removed, but still in the queue after this: try again
  const ASK = Object.freeze({ list: "room" });
  let _s = null, _gen = 0;

  const _log = (m) => RepPorts.log("info", "blocked songs — " + m);
  const _plural = (n) => n + (n === 1 ? " person" : " people");

  function _wants(set) {
    const s = set || {};
    return { warn: s.botBlockedWarn !== false, skip: s.botBlockedSkip === true, unranked: s.repUnrankedCountries !== false,
      roads: Array.isArray(s.botBlockedRoads) ? s.botBlockedRoads : null,
      strike: s.botBlockedStrike === true, fixMs: (Number.isSafeInteger(s.botBlockedFixMs) && s.botBlockedFixMs > 0) ? s.botBlockedFixMs : null };
  }

  // Without answers the bot does nothing at all, and that must be seen: one line in the log and one above the room
  // settings. The owner does not want it on the Bot card.
  function _noteFor(why, keyless) {
    if (why === "off") return "The bot can’t tell where songs are blocked: “Look up where songs are blocked” is off on this " +
      "device, so it warns about and skips nothing.";
    if (why === "noAnswer") return "The bot can’t tell where songs are blocked: no source is answering, so songs it hasn’t looked up " +
      "yet aren’t checked.";
    if (why === "keyless") return "No " + keyless + " key on this device: the bot asks the other sources. Add one under “Where songs " +
      "are blocked” to ask " + keyless + " first.";
    return null;
  }
  // Only when it changed, not at every look.
  function _say(s, why, keyless) {
    const note = _noteFor(why, keyless);
    if (note === s.note) return;
    s.note = note;
    _log(note ? note : "the bot can tell where songs are blocked again");
  }

  // --- Block-344  Look every five seconds
  function _look() {
    const s = _s;
    if (!s) return Promise.resolve(null);
    const w = _wants(RepPorts.settings());
    if (!w.warn && !w.skip && !w.strike) { _say(s, null); return Promise.resolve("nothing-asked"); }
    const st = RepPorts.geoStatus() || { on: false, keyless: [] };
    if (st.on !== true) { _say(s, "off"); return Promise.resolve("off"); }
    _say(s, s.noAnswer ? "noAnswer" : ((st.keyless && st.keyless.length) ? "keyless" : null), (st.keyless || [])[0]);
    if (!RepPorts.mayAuthor()) return Promise.resolve("not-live");
    const now = RepPorts.serverNow();
    if (now === null) return Promise.resolve("no-clock");
    const np = RepPorts.nowPlaying(), queued = RepPorts.queuedSongs();
    const keys = [];
    if (np && np.songKey) keys.push(np.songKey);
    for (const q of queued) for (const k of q.songKeys) if (keys.indexOf(k) < 0) keys.push(k);
    const want = keys.filter((k) => !s.answers[k] && !(typeof s.tried[k] === "number" && now - s.tried[k] < RETRY_MS));
    let asked = Promise.resolve();
    if (want.length && !s.asking) {
      s.asking = true;
      for (const k of want) s.tried[k] = now;
      asked = Promise.resolve().then(() => RepPorts.geoMany(want, now, ASK)).then((r) => {
        s.asking = false;
        if (_s !== s || !r) return;
        for (const k of Object.keys(r.answers || {})) s.answers[k] = r.answers[k];
        if (r.asked > 0) s.noAnswer = !(r.reached > 0);
      }, () => { s.asking = false; });
    }
    // Countries come from the saved list of the bot, so one that was just set counts at once.
    return asked.then(() => Promise.resolve(RepPorts.countriesLoad(s.spaceId)).catch(() => null)).then((stored) => {
      if (_s !== s) return null;
      const cc = (stored && stored.cc && typeof stored.cc === "object") ? stored.cc : {};
      return _act(s, w, now, np, queued, cc);
    });
  }

  // Only people who are here now and have a country.
  function _present(s, now, cc) {
    const view = RepPorts.whoIsActive(now);
    const here = Object.create(null), bands = Object.create(null);
    for (const p of ((view && Array.isArray(view.people)) ? view.people : [])) {
      const u = p && p.userId;
      if (typeof u !== "string" || typeof cc[u] !== "string" || here[u]) continue;
      here[u] = cc[u];
      bands[u] = RepPorts.rankAtLeast(u, "vip") ? "vip" : (RepPorts.rankAtLeast(u, "guest") ? "guest" : null);
    }
    return { cc: here, bands: bands };
  }
  function _predict(s, songKey, here) {
    const geo = s.answers[songKey];
    if (!geo) return null;
    const v = RepPorts.blockedFor(geo, here.cc);
    if (!v) return null;
    return RepRules.geoCount(v.people, here.bands);
  }

  function _act(s, w, now, np, queued, cc) {
    const here = _present(s, now, cc);
    const done = [];
    if (w.skip && np && np.pi && np.songKey) done.push(_maybeSkip(s, w, now, np, here));
    _settleStrikes(s, now, np, queued);
    if (w.warn || w.strike) done.push(_warnings(s, w, queued, here));
    if (w.strike && w.fixMs) done.push(_maybeStrike(s, w, now, queued, here));
    return Promise.all(done).then(() => "looked");
  }

  // --- Block-345  Skip a song when it starts
  // In the first ten seconds or not at all, so nobody loses a song halfway. Only people with a rank count: the owner
  // chose that. The skip says "region", so the song does not count as played.
  function _maybeSkip(s, w, now, np, here) {
    if (s.decided === np.pi) return Promise.resolve();
    const late = !(typeof np.startedAt === "number") || now - np.startedAt > DECIDE_MS;
    const c = _predict(s, np.songKey, here);
    if (!c) {
      // The answer can still come in time, so only decide when it is too late.
      if (late) s.decided = np.pi;
      return Promise.resolve();
    }
    if (late) { s.decided = np.pi; return Promise.resolve(); }
    s.decided = np.pi;
    if (!(c.ranked.length > 0 && w.roads && RepPorts.roadTableMet(w.roads, c.guests, c.vips))) return Promise.resolve();
    const name = RepPorts.songName(np.songKey), codes = c.codes.ranked.join(", ");
    _log("skipping " + np.songKey + ": blocked for " + _plural(c.ranked.length) + " ranked here (" + codes + "), the bot's minimums met");
    return RepPorts.skip("region").then((r) => {
      // Not a fault: the song was over already.
      if (!r || !r.ok) {
        _log("the skip of " + np.songKey + " did not take — " + ((r && r.reason) || "no reason given") + "; the playing has moved on either way");
        return;
      }
      return _line(s, "Skipped " + name + " — it is blocked for " + _plural(c.ranked.length) + " here (" + codes + ").");
    }, () => {});
  }

  // --- Block-346  Warn the DJ
  // Once for each song in the queue. It remembers what it said: "plain", or "strike" (the bot will remove it).
  const _minutes = (ms) => { const m = Math.max(1, Math.floor(ms / 60000)); return m + (m === 1 ? " minute" : " minutes"); };
  function _warnings(s, w, queued, here) {
    const live = Object.create(null), sends = [];
    for (const q of queued) {
      const again = s.rewarn[q.dj] === true;
      delete s.rewarn[q.dj];
      q.songKeys.forEach((k, at) => {
        const id = q.dj + "\n" + k;
        live[id] = true;
        const said = s.warned[id];
        if (said === "strike" && !(again && at === 0)) return;
        const c = _predict(s, k, here);
        if (!c) return;
        const met = c.ranked.length > 0 && w.roads && RepPorts.roadTableMet(w.roads, c.guests, c.vips);
        const strikes = !!(w.strike && w.fixMs && met);
        // Warned before, but now the bot will remove it? Then warn again.
        if (said && !strikes) return;
        // Also with warnings off: never remove a song without a warning.
        if (!w.warn && !strikes) return;
        const people = w.unranked ? c.all : c.ranked;
        if (!people.length) return;
        const will = strikes ? "strike" : ((w.skip && met) ? "skip" : "none");
        const codes = w.unranked ? c.codes.all : c.codes.ranked;
        s.warned[id] = strikes ? "strike" : "plain";
        if (strikes) delete s.strikes[id];
        const text = q.dj + " — " + RepPorts.songName(k) + " is blocked for " + _plural(people.length) + " here (" + codes.join(", ") + "). " +
          (will === "strike" ? "The bot will remove it when you’re next to play unless you change it within " + _minutes(w.fixMs) +
            ((w.skip && met) ? "; if it starts before then, the bot will skip it." : ".")
            : (will === "skip" ? "The bot will skip it when it starts." : "The bot won’t act on it.")) +
          (w.unranked ? "" : " Unranked people’s countries aren’t counted.");
        _log("warned " + q.dj + " about " + k + ": " + _plural(people.length) + " (" + codes.join(", ") + "); " +
          (will === "strike" ? "the bot will strike it after " + _minutes(w.fixMs) : (will === "skip" ? "the bot will skip it" : "the bot won't act")));
        // Only a warning that arrived starts the time to fix it. Not arrived? Then the next look tries again.
        sends.push(_line(s, text).then((ok) => {
          if (_s !== s) return;
          if (!ok) { delete s.warned[id]; return; }
          if (strikes) { const t = RepPorts.serverNow(); s.strikes[id] = (typeof t === "number") ? t : null; }
        }));
      });
    }
    for (const id of Object.keys(s.warned)) if (!live[id]) delete s.warned[id];
    return Promise.all(sends);
  }

  // --- Block-347  Remove a song from the queue
  // Only when the DJ is next, the full time has passed, and it is still blocked for enough people now. The times are
  // only in this tab: after a reload they start again, so the bot is never too early.
  function _maybeStrike(s, w, now, queued, here) {
    const head = queued[0];
    if (!head || !head.songKeys.length) return Promise.resolve();
    const k = head.songKeys[0], id = head.dj + "\n" + k;
    const st = s.striking[id];
    if (st && st !== "failed") return Promise.resolve();
    const t = s.strikes[id];
    if (typeof t !== "number" || now - t < w.fixMs) return Promise.resolve();
    const c = _predict(s, k, here);
    if (!(c && c.ranked.length > 0 && w.roads && RepPorts.roadTableMet(w.roads, c.guests, c.vips))) return Promise.resolve();
    const codes = c.codes.ranked.join(", ");
    s.striking[id] = { at: now, n: c.ranked.length, codes: codes };
    _log("striking " + k + " from " + head.dj + ": blocked for " + _plural(c.ranked.length) + " ranked here (" + codes + "), the fix time over");
    return RepPorts.strike(head.dj, k).then((sent) => {
      if (_s !== s || sent) return;
      s.striking[id] = "failed";
      _log("the strike of " + k + " from " + head.dj + " did not go out; trying again at the next look");
    }, () => { if (_s === s) s.striking[id] = "failed"; });
  }
  // Say it only when the song is really gone, and did not start just before.
  function _settleStrikes(s, now, np, queued) {
    const live = Object.create(null);
    for (const q of queued) for (const k of q.songKeys) live[q.dj + "\n" + k] = true;
    for (const id of Object.keys(s.striking)) {
      const st = s.striking[id];
      if (live[id]) {
        if (st !== "failed" && now - st.at > SETTLE_MS) { s.striking[id] = "failed"; _log("the strike of " + id.split("\n")[1] + " did not take; trying again"); }
        continue;
      }
      delete s.striking[id];
      if (st === "failed") continue;
      const dj = id.split("\n")[0], k = id.split("\n")[1];
      if (np && np.dj === dj && np.songKey === k) { _log("the strike of " + k + " lost the race: it started first"); continue; }
      s.rewarn[dj] = true;   // the next song of this DJ gets a new warning, with new time
      _line(s, dj + " — " + RepPorts.songName(k) + " was removed from the queue: it is blocked for " + _plural(st.n) + " here (" + st.codes + ").");
    }
    for (const id of Object.keys(s.strikes)) if (!live[id]) delete s.strikes[id];
  }

  // --- Block-348  Send a line, start and stop
  function _line(s, text) {
    // The main chat of the room, looked up each time. Never the chat that happens to be open on this tab.
    const t = RepPorts.chatTiers();
    const mainId = (t && typeof t.mainId === "string") ? t.mainId : null;
    if (!mainId) return Promise.resolve(false);
    return Promise.resolve().then(() => RepPorts.sendChat(mainId, text)).then((r) => !(r && r.ok === false), () => false);
  }

  function enter(ctx) {
    const c = ctx || {};
    if (!RepPorts.actingAsBot() || typeof c.spaceId !== "string" || !c.channels) {
      if (_s) _stop("this tab is not the room's bot here");
      return;
    }
    if (_s && _s.spaceId === c.spaceId) { _s.channels = c.channels; return; }
    if (_s) _stop("another room");
    _start(c.spaceId, c.channels);
  }
  function leave(why) { if (_s) _stop(why || "the tab left the room"); }
  function _start(spaceId, channels) {
    const s = { gen: ++_gen, spaceId: spaceId, channels: channels, tick: null, asking: false, noAnswer: false, note: null,
      answers: Object.create(null), tried: Object.create(null), warned: Object.create(null), decided: null,
      strikes: Object.create(null), striking: Object.create(null), rewarn: Object.create(null) };
    _s = s;
    s.tick = setInterval(() => { if (_s === s) _look(); }, TICK_MS);
    _log("watching the room queue");
    _look();
  }
  function _stop(why) {
    const s = _s;
    if (!s) return;
    _s = null;
    if (s.tick) { clearInterval(s.tick); s.tick = null; }
    _log("stopped — " + why);
  }

  function roomNote() { return _s ? _s.note : null; }

  function _lookForTest() { return _look(); }
  function _stateForTest() {
    const s = _s;
    if (!s) return null;
    return { spaceId: s.spaceId, note: s.note, noAnswer: s.noAnswer, asking: s.asking, decided: s.decided,
      answers: Object.assign({}, s.answers), tried: Object.assign({}, s.tried), warned: Object.keys(s.warned).sort(), tick: !!s.tick,
      strikes: Object.assign({}, s.strikes), striking: Object.keys(s.striking).sort() };
  }

  return { enter, leave, roomNote, TICK_MS, DECIDE_MS, RETRY_MS, SETTLE_MS, _lookForTest, _stateForTest };
})();
