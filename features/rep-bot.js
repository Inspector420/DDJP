// File-058  Reputation bot
// Job:      keeps the full REP table of the room on the device of the bot, sends it out in short messages, answers !rep and
//           !setcountry, and can export, replace or rebuild the table. Only on one tab of the bot
// Rules:    Rule-101  Reach REP and the history bot only through doors
//           Rule-075  Only a tab that is up to date may send
//           Rule-056  Show no number rather than a half one
// Lessons:  -
// History:  History-021  Why REP is not in the save points

// --- Block-329  The fixed numbers and the settings of the bot
const RepBot = (() => {
  const TABLE_V = 1;
  const TICK_MS = 15000;   // look at least this often
  const SOON_MS = 1000;   // after a vote or a message, at most this often
  const SAVE_MS = 1000;   // save the table this long after a change
  const EARLY_CAP = 20000;   // votes heard before the table is loaded
  const DAY = 86400000;
  // Only for this device and this room. They are on the Bot card and are no room settings.
  const PREFS = Object.freeze({
    windowDays: Object.freeze({ dflt: 7, min: 1, max: 365, label: "Fill-back window", unit: "days" }),
    commands: Object.freeze({ dflt: true, label: "Answer commands" }),
    cooldownS: Object.freeze({ dflt: 60, min: 0, max: 3600, label: "Command cooldown per person", unit: "seconds" }),
    roomLimit: Object.freeze({ dflt: 6, min: 1, max: 60, label: "Replies a minute, room-wide", unit: "a minute" }),
  });
  const WINDOW = Object.freeze({ days: 7, min: 1, max: 365 });
  const REPLY_MAX = 512;
  const LIVE_MS = 120000;   // a command older than this is never answered
  const SAID_MAX = 64;
  const USER_RE = /^@[^\s:]+:\S+$/;
  const TOPS = Object.freeze({
    "@topv": Object.freeze({ by: "REP", words: "votes" }), "@topvr": Object.freeze({ by: "VR", words: "votes received" }),
    "@topvg": Object.freeze({ by: "VG", words: "votes given" }), "@tops": Object.freeze({ by: "S", words: "saves" }),
    "@topsr": Object.freeze({ by: "SR", words: "saves received" }), "@topsg": Object.freeze({ by: "SG", words: "saves given" }),
  });
  const TOP = Number.MAX_SAFE_INTEGER;

  let _s = null, _gen = 0;
  let _chatHeard = false;
  let _caughtUpHeard = false;
  function _onCaughtUp() { if (_s) _soon(_s); }

  const _log = (msg) => RepPorts.log("info", msg);
  const _warn = (msg) => RepPorts.log("warn", msg);
  function _now() { const t = RepPorts.serverNow(); return (typeof t === "number" && isFinite(t) && t > 0) ? t : null; }
  function _interval() { return RepRules.intervalOf(RepPorts.settings() || {}); }
  function _windowMs(prefs) {
    const d = prefs && prefs.windowDays;
    return (typeof d === "number" && isFinite(d) && d >= WINDOW.min && d <= WINDOW.max) ? Math.round(d * DAY) : WINDOW.days * DAY;
  }
  function _prefOk(key, v) {
    const d = PREFS[key];
    if (!d) return false;
    if (typeof d.dflt === "boolean") return typeof v === "boolean";
    return typeof v === "number" && isFinite(v) && Math.floor(v) === v && v >= d.min && v <= d.max;
  }
  function _prefsOf(pf) { const out = {}; for (const k of Object.keys(PREFS)) out[k] = (pf && _prefOk(k, pf[k])) ? pf[k] : PREFS[k].dflt; return out; }
  function _short(id) { return (typeof id === "string" && id.length > 14) ? id.slice(0, 12) + "…" : String(id); }
  function _dur(ms) { if (!(ms >= 0)) return "?"; if (ms < 120000) return Math.round(ms / 1000) + " s"; if (ms < 7200000) return Math.round(ms / 60000) + " min"; return Math.round(ms / 3600000) + " h"; }

  // --- Block-330  The table, and the country of each person
  // base: the six numbers of everyone, up to the cut. cut: where the last summary stopped, null is the start of the
  // room.
  // fwd: every song after that, with who voted and saved. since: how far back the table goes, null is the start of the room.
  // last: the last summary, whom it named, and what was added to it.
  function _newTable(spaceId) {
    return { v: TABLE_V, room: spaceId, since: null, base: Object.create(null), cut: null,
      fwd: { byPi: Object.create(null), held: [] }, last: null, lastMsgAt: null, counted: 0, heard: null };
  }
  function _split(a) {
    const out = RepRules.zero();
    if (!Array.isArray(a)) return null;
    for (let i = 0; i < 6; i++) { const v = a[i] === undefined ? 0 : a[i]; if (typeof v !== "number" || !isFinite(v) || v < 0 || Math.floor(v) !== v) return null; out[i] = v; }
    return out;
  }
  const _users = (a) => (Array.isArray(a) ? a.filter((u) => typeof u === "string" && u.charAt(0) === "@") : []);
  // Something wrong in it? Then it is no table.
  function _revive(t, spaceId) {
    try {
      if (!t || typeof t !== "object" || t.v !== TABLE_V || t.room !== spaceId || !t.base || typeof t.base !== "object" ||
          !t.fwd || typeof t.fwd !== "object" || !t.fwd.byPi || typeof t.fwd.byPi !== "object") return null;
      const out = _newTable(spaceId);
      // Old tables can hold half milliseconds, and every device refuses those.
      out.since = (typeof t.since === "number" && isFinite(t.since)) ? Math.floor(t.since) : null;
      for (const u of Object.keys(t.base)) { const sp = _split(t.base[u]); if (sp && u.charAt(0) === "@") out.base[u] = sp; }
      if (t.cut && typeof t.cut.pi === "string" && typeof t.cut.pos === "number") out.cut = { pi: t.cut.pi, pos: t.cut.pos };
      for (const pi of Object.keys(t.fwd.byPi)) {
        const e = _songOf(t.fwd.byPi[pi]);
        if (e) out.fwd.byPi[pi] = e;
      }
      out.fwd.held = Array.isArray(t.fwd.held) ? t.fwd.held.filter((h) => h && typeof h.p === "string").slice(-RepRules.LIMITS.heldUnknown) : [];
      if (t.last && typeof t.last.n === "number" && Math.floor(t.last.n) === t.last.n && typeof t.last.at === "number") {
        const a = t.last.adds || {};
        out.last = { n: t.last.n, at: t.last.at, id: typeof t.last.id === "string" ? t.last.id : null, named: _users(t.last.named),
          leftOut: _users(t.last.leftOut), more: (typeof t.last.more === "number") ? t.last.more : 0,
          lowestKept: (typeof t.last.lowestKept === "number") ? t.last.lowestKept : null,
          activeSig: (typeof t.last.activeSig === "string") ? t.last.activeSig : "",
          adds: { k: (typeof a.k === "number") ? a.k : 0, people: _users(a.people) },
          headL: (typeof t.last.headL === "number") ? t.last.headL : null };
      }
      out.lastMsgAt = (typeof t.lastMsgAt === "number") ? t.lastMsgAt : null;
      out.counted = (typeof t.counted === "number") ? t.counted : 0;
      out.heard = (t.heard && typeof t.heard.l === "number") ? { l: t.heard.l, ts: t.heard.ts || 0 } : null;
      if (!out.last && t.last && typeof t.last.n === "number" && Math.floor(t.last.n) !== t.last.n) out.unreadLast = t.last.n;
      return out;
    } catch (e) { return null; }
  }
  // One song of fwd, as it was saved: who played it, where it stands, and who voted and saved. Null when it is none.
  function _songOf(p) {
    if (!p || typeof p !== "object" || typeof p.l !== "number") return null;
    const e = { dj: typeof p.dj === "string" ? p.dj : null, l: p.l, v: Object.create(null), s: Object.create(null) };
    for (const k of ["v", "s"]) for (const u of Object.keys((p[k] && typeof p[k] === "object") ? p[k] : {})) if (u.charAt(0) === "@") e[k][u] = 1;
    return e;
  }
  function _plain(t) { return JSON.parse(JSON.stringify(t)); }
  // Saved a moment later, so many votes are one save.
  function _dirty(s) {
    if (!s || s.saveTimer || _s !== s) return;
    s.saveTimer = setTimeout(() => { s.saveTimer = null; if (_s === s && s.table) _saveTable(s); }, SAVE_MS);
  }
  // The browser can refuse a save. What only this tab knows is gone when the tab closes, so the Bot card says it, and every
  // look tries again.
  function _saved(s, what, answer) {
    Promise.resolve(answer).catch(() => false).then((ok) => {
      const was = !!s.unsaved[what], now = ok !== true;
      if (now && _s !== s) { _warn("could not save " + what + " when this tab stopped — what changed since the last good save is lost"); return; }
      if (now) s.unsaved[what] = true; else delete s.unsaved[what];
      if (was === now) return;
      if (now) _warn("could not save " + what + " on this device — only this tab has it now; tried again at every look");
      else _log("saved " + what + " again");
      if (_s === s) _announce();
    });
  }
  const TABLE = "the reputation table", COUNTRIES = "the countries of people";
  function _saveTable(s) { let answer = false; try { answer = RepPorts.storeSave(s.spaceId, _plain(s.table)); } catch (e) {} _saved(s, TABLE, answer); }

  // Apart from the table, so a new table does not lose the countries.
  function _reviveCountries(stored) {
    const out = Object.create(null), codes = RepPorts.countryCodes() || [];
    const cc = (stored && typeof stored === "object" && stored.cc && typeof stored.cc === "object") ? stored.cc : {};
    for (const u of Object.keys(cc)) if (USER_RE.test(u) && codes.indexOf(cc[u]) >= 0) out[u] = cc[u];
    return out;
  }
  function _plainCountries(cc) { const out = {}; for (const u of Object.keys(cc || {}).sort()) out[u] = cc[u]; return out; }
  function _saveCountries(s) { let answer = false; if (!s.noCountries) try { answer = RepPorts.countriesSave(s.spaceId, { v: 1, cc: _plainCountries(s.countries) }); } catch (e) {} _saved(s, COUNTRIES, answer); }
  function _ccOut(s, users) {
    const out = {}, all = (RepPorts.settings() || {}).repUnrankedCountries !== false;
    for (const u of users) {
      const c = s.countries[u];
      if (typeof c !== "string") continue;
      if (!all && !RepPorts.rankAtLeast(u, "guest")) continue;   // no rank: only when the room allows it
      out[u] = c;
    }
    return out;
  }

  // --- Block-331  Count a vote once
  // Lessons:  Rule-009  "I cannot tell" is a real answer
  //           Lesson-017  A tab that is behind proves nothing
  function _refreshPlays(s) {
    const map = Object.create(null);
    for (const r of (RepPorts.playings() || [])) if (r && typeof r.pi === "string" && typeof r.l === "number") map[r.pi] = r;
    s.plays = map;
    s.order = Object.keys(map).map((k) => map[k]).sort((a, b) => RepRules.compareAt(a.l, a.pi, b.l, b.pi));
    s.playsAt = _now();
  }
  // The reader does the same in Block-354  Count on from the last summary (_verdict). Do you change one? Then change both.
  function _verdict(s, e) {
    const legal = RepPorts.isLegal(e.eventId);
    if (legal !== null) return { eligible: legal !== false, onAir: null };
    const x = { pi: e.content && e.content.p, l: e.l, id: e.eventId };
    let a = RepRules.onAirAmong(s.order || [], x);
    if (a === null) { const n = _now(); if (s.playsAt === null || n === null || n - s.playsAt >= 1000) { _refreshPlays(s); a = RepRules.onAirAmong(s.order || [], x); } }
    return { eligible: true, onAir: a };
  }
  function _playing(s, pi) {
    if (typeof pi !== "string") return null;
    let p = s.plays[pi];
    if (!p) { const n = _now(); if (s.playsAt === null || n === null || n - s.playsAt >= 1000) { _refreshPlays(s); p = s.plays[pi]; } }
    return p || null;
  }

  // into: a rebuild counts in a table of its own, and never in the real one.
  function _count(s, e, st, into) {
    const t = into || s.table;
    if (!e || !RepRules.kindOf(e.type)) return false;
    const r = { type: e.type, voter: e.sender, pi: e.content && e.content.p };
    const playing = _playing(s, r.pi);
    if (!playing) { _hold(t, e); return false; }
    const vd = _verdict(s, e);
    const res = RepRules.add(t.fwd, r, playing, t.cut, vd.eligible, vd.onAir);
    if (st) { if (res.added) st[RepRules.kindOf(e.type) === "v" ? "votes" : "saves"]++; else if (res.why === "already counted") st.dup++; }
    if (!res.added) return false;
    t.counted++;
    if (typeof e.l === "number" && (!t.heard || e.l > t.heard.l)) t.heard = { l: e.l, ts: (typeof e.ts === "number") ? e.ts : 0 };
    return true;
  }
  // Its song is not in the song history yet: keep the vote until it is.
  function _hold(t, e) {
    const h = t.fwd.held;
    if (typeof (e.content && e.content.p) !== "string") return;
    if (h.some((x) => x.id === e.eventId)) return;
    h.push({ id: e.eventId, type: e.type, sender: e.sender, p: e.content.p, l: e.l, ts: e.ts });
    if (h.length > RepRules.LIMITS.heldUnknown) h.splice(0, h.length - RepRules.LIMITS.heldUnknown);
  }
  function _retryHeld(s, now, I) {
    const t = s.table, keep = [], settled = RepPorts.mayAuthor();
    let n = 0;
    for (const h of t.fwd.held) {
      const e = { eventId: h.id, type: h.type, sender: h.sender, content: { p: h.p }, l: h.l, ts: h.ts };
      if (_playing(s, h.p)) { if (_count(s, e)) n++; continue; }
      if (settled && I !== null && typeof h.ts === "number" && h.ts < now - RepRules.LIMITS.lookbackFactor * I) continue;
      keep.push(h);
    }
    t.fwd.held = keep;
    return n;
  }

  // --- Block-332  Listen, and look what must be done
  function _onReaction(e) {
    const s = _s;
    if (!s || s.writer === false) return;
    if (!s.table) { if (!s.noBase && s.early.length < EARLY_CAP) s.early.push(e); return; }
    if (_count(s, e)) { _dirty(s); _soon(s); }
  }
  function _onMessage(m) {
    const s = _s;
    if (!s || s.writer !== true) return;
    // In a bot room the ID of our summary is only known when it comes back. An addition needs that ID.
    const t = s.table;
    if (t && t.last && !t.last.id && m.where === "events_owner" && m.from === s.me && m.kind === "rep.summary" && m.says && m.says.n === t.last.n && typeof m.id === "string") {
      t.last.id = m.id;
      _dirty(s);
    }
  }
  // Whatever came in, something may have to be done now.
  function _onAwake(sign) {
    const s = _s;
    if (s && s.writer === true && sign.came) _soon(s);
  }
  function _soon(s) {
    if (!s || s.soonTimer || _s !== s) return;
    s.soonTimer = setTimeout(() => { s.soonTimer = null; _step(); }, SOON_MS);
  }

  function _step() { try { _stepNow(); } finally { _announce(); } }
  function _stepNow() {
    const s = _s;
    if (!s || s.writer !== true || !s.loaded || s.sending) return;
    if (s.unsaved[TABLE]) _dirty(s);
    if (s.unsaved[COUNTRIES]) _saveCountries(s);
    const now = _now();
    if (now === null) return;
    if (!s.ready) {
      if (!RepPorts.mayAuthor()) return;
      s.ready = true;
      _onReady(s);
    }
    // Reading back failed before: try again now.
    if (s.fill === "retry") _onReady(s);
    if (s.fill) return;
    const t = s.table;
    if (!t) return;
    const I = _interval();
    if (_retryHeld(s, now, I)) _dirty(s);
    if (I === null) return;
    // The same answer that the People tab shows. The bot is a normal person here, and has a REP number too.
    const view = RepPorts.whoIsActive(now);
    if (!view || !Array.isArray(view.people)) return;
    const active = [];
    for (const p of view.people) if (p && typeof p.userId === "string" && active.indexOf(p.userId) < 0) active.push(p.userId);
    active.sort();
    _headNow(s);
    const why = _summaryDue(s, now, I, active);
    const fresh = why ? [] : _newcomers(s, active);
    s.unsent = (why ? 1 : 0) + (fresh.length ? 1 : 0);
    if (!why && !fresh.length) return;
    // Never faster than one message in five seconds.
    const gap = (t.lastMsgAt === null) ? Infinity : now - t.lastMsgAt;
    if (gap < RepRules.LIMITS.spacingMs) {
      if (!s.soonTimer) s.soonTimer = setTimeout(() => { s.soonTimer = null; _step(); }, Math.max(SOON_MS, RepRules.LIMITS.spacingMs - gap));
      return;
    }
    if (why) _sendSummary(s, now, active, why);
    else _sendAddition(s, now, fresh);
  }

  // --- Block-333  Fill in what was missed
  // After being away, the bot reads back to the cut, but not further than its window. Votes that were counted already
  // change nothing. Until this is done, nothing is sent.
  function _onReady(s) {
    const now = _now();
    if (now === null) { s.fill = "retry"; return; }
    s.fill = "running";
    if (s.table) _fillBack(s, now);
    else _noTable(s, now);
  }
  function _retry(s, what) {
    if (_s !== s) return;
    s.fill = "retry";
    if (!s.retrySaid) { s.retrySaid = true; _log(what + " — tried again at the next look"); }
  }
  function _done(s) { if (_s !== s) return; s.fill = null; s.retrySaid = false; _dirty(s); _step(); }
  // What this tab holds, and the older part from the server. fromL: the position to start from.
  function _gather(s, fromL, notBefore, wholeKnown) {
    const all = RepPorts.heldLog() || [];
    const held = all.filter((e) => !(e && typeof e.ts === "number" && e.ts < notBefore));
    const heldOld = all.length - held.length;
    // null: the tab holds everything. undefined: it cannot say, so read all of it from the server.
    const hf = RepPorts.heldFrom();
    const toL = (hf === null && wholeKnown !== false) ? null : (typeof hf === "number" ? hf - 1 : TOP);
    if (toL === null || toL < fromL) return Promise.resolve({ ok: true, events: held, paged: 0, reachedFrom: fromL, byTime: false, capped: false, heldOld: heldOld });
    return Promise.resolve(RepPorts.pageReactions(fromL, toL, notBefore)).then((page) => {
      if (!Array.isArray(page) || typeof page.reachedFrom !== "number") return { ok: false };
      const byTime = page.stoppedByTime === true;
      return { ok: true, events: page.concat(held), paged: page.length, reachedFrom: page.reachedFrom, byTime: byTime,
        capped: !byTime && page.reachedFrom > fromL, heldOld: heldOld };
    }, () => ({ ok: false }));
  }
  function _unread(what, fromL, g, W, said) {
    const days = Math.round(W / DAY);
    const _log = (m) => { if (said) said.push(m); RepPorts.log("info", m); };
    if (g.capped) _log(what + " stopped at l=" + g.reachedFrom + " (the page limit) — l=" + fromL + " to l=" + (g.reachedFrom - 1) + " was not read");
    else if (g.byTime && g.reachedFrom > fromL) _log(what + " read back " + days + " day(s) — l=" + fromL + " to l=" + (g.reachedFrom - 1) + " is older than that and was not read");
    if (g.heldOld > 0) _log(what + " left out " + g.heldOld + " held event(s) older than " + days + " day(s)");
  }
  function _stats() { return { votes: 0, saves: 0, dup: 0, twice: 0 }; }
  // A tab that starts hears the same votes twice. Take them out first, or the log says that they were counted already,
  // and that looks like a fault.
  function _once(list) {
    const seen = new Set(), out = [];
    let twice = 0;
    for (const e of list) {
      const id = e && e.eventId;
      if (typeof id === "string" && id) { if (seen.has(id)) { twice++; continue; } seen.add(id); }
      out.push(e);
    }
    return { list: out, twice: twice };
  }
  const _twiceSaid = (n) => n ? n + " read twice (held by this tab and heard again as it replayed), taken once" : "";
  function _said(st) {
    return st.votes + " vote(s) and " + st.saves + " save(s) counted, " + st.dup + " already counted" + (st.twice ? "; " + _twiceSaid(st.twice) : "");
  }
  function _beyond(s, now, W) {
    const t = s.table, edge = now - W;
    const from = (t.heard && typeof t.heard.ts === "number" && t.heard.ts > 0) ? t.heard.ts : (t.last ? t.last.at : null);
    if (typeof from !== "number" || from >= edge) return;
    const days = Math.ceil((edge - from) / DAY);
    if (t.since === null || t.since < edge) t.since = edge;
    _log(days + " day(s) beyond the window were not filled");
  }

  function _fillBack(s, now) {
    const t = s.table, W = s.windowMs, fromL = t.cut ? t.cut.pos : 0;
    _gather(s, fromL, now - W).then((g) => {
      if (_s !== s) return;
      if (!g.ok) { _retry(s, "the fill-back could not read the room back"); return; }
      // Before counting, because counting moves the last vote that we heard.
      _beyond(s, now, W);
      const st = _stats(), once = _once(g.events.concat(s.early));
      st.twice = once.twice;
      for (const e of once.list) _count(s, e, st);
      s.early = [];
      if (g.capped) _log("the fill-back stopped at l=" + g.reachedFrom + " (the page limit) — l=" + fromL + " to l=" + (g.reachedFrom - 1) + " not filled");
      _log("filling back from l=" + fromL + " (the last " + Math.round(W / DAY) + " day(s)) — " + g.paged + " event(s) paged, " + _said(st));
      if (st.votes + st.saves) s.afterFill = "after the fill-back, which counted " + (st.votes + st.saves);
      _done(s);
    });
  }

  // --- Block-334  No table: the first one, or was it lost?
  // Rules:    Rule-042  Never rebuild a lost REP table by itself
  function _noTable(s, now) {
    // There can be a good table on this device. So make no new one: that is for the owner to say.
    if (s.unread) {
      s.noBase = true; s.early = []; s.fill = null;
      _log("the table on this device could not be read — it is kept, and nothing is published: load the page again to try once more, or import a reputation file, rebuild, or start fresh");
      _announce();
      return;
    }
    const W = s.windowMs;
    Promise.resolve(RepPorts.readOwnerChannelBack(now - W)).then((list) => {
      if (_s !== s) return;
      if (list && list.ok === false) { _retry(s, "could not read its own messages back"); return; }
      const plan = _rebuildPlan(s, Array.isArray(list) ? list : []);
      // Our own summary is in the room, so there was a table.
      if (plan) {
        s.noBase = true; s.early = []; s.fill = null;
        _log("no table, and its own summaries are in the room (" + plan.sums.length + " within the window, the newest " + _day(plan.last.ts) +
          ") — the table was lost, and is not rebuilt on its own: nothing is published; import a reputation file, rebuild, or start fresh");
        _announce();
        return;
      }
      if (RepPorts.holdsWholeRoom() === true) {
        _neverHad(s, list, () => {
          s.table = _newTable(s.spaceId);
          const st = _stats();
          for (const e of RepPorts.heldLog().concat(s.early)) _count(s, e, st);
          s.early = [];
          _log("no table — counting this room from its start, which this tab holds (" + (st.votes + st.saves) + " vote(s) and save(s) counted)");
          _done(s);
        });
        return;
      }
      _gather(s, 0, now - W, false).then((g) => {
        if (_s !== s) return;
        if (!g.ok) { _retry(s, "the fill-back could not read the room back"); return; }
        // The whole room could be read.
        if (g.reachedFrom <= 0 && !g.byTime && !g.capped) {
          _neverHad(s, list, () => {
            s.table = _newTable(s.spaceId);
            const st = _stats();
            for (const e of g.events.concat(s.early)) _count(s, e, st);
            s.early = [];
            _log("no table and no summary — the room is younger than the window: counted from its start (" + g.paged +
              " event(s) paged, " + _said(st) + ")");
            _done(s);
          });
          return;
        }
        s.noBase = true; s.early = []; s.fill = null;
        _log("no table and no summary within the window (" + Math.round(W / DAY) + " days) — import a reputation file, rebuild, or start fresh");
        _announce();
      });
    });
  }
  const _ownSummary = (s, m) => !!m && m.sender === s.me && m.type === RepRules.TYPES.summary;
  // Reads our own messages back to the start of the room, and stops at the first summary. Only when there is none at
  // all, build() makes the first table. Start not reached? Then we cannot know, and that counts as lost.
  function _neverHad(s, list, build) {
    const fromWindow = !!list && list.complete === true;
    const reading = fromWindow ? Promise.resolve(list)
      : Promise.resolve(RepPorts.readOwnerChannelBack(0, (m) => _ownSummary(s, m))).catch(() => null);
    reading.then((all) => {
      if (_s !== s) return;
      const read = Array.isArray(all) && all.ok === true;
      const own = read ? all.filter((m) => _ownSummary(s, m)) : [];
      const back = (all && typeof all.reachedTs === "number") ? _day(all.reachedTs) : "?";
      const pages = (all && typeof all.pages === "number") ? all.pages : 0;
      const how = fromWindow ? "its own messages within the window reach back to the room's start (" + back + ")"
        : (!read ? "reading its own messages back to the room's start failed after " + pages + " page(s)"
          : "read its own messages back to " + (all.complete === true ? "the room's start (" + back + ")" : back) + ", " + pages + " page(s)");
      if (own.length) {
        s.noBase = true; s.early = []; s.fill = null;
        _log("no table; " + how + ": a summary of its own from " + _day(own[own.length - 1].ts) + " — the room had a table, lost, and it is " +
          "not rebuilt on its own: nothing is published; import a reputation file, rebuild, or start fresh");
        _announce();
        return;
      }
      if (read && all.complete === true) {
        _log("no table; " + how + ": no summary of its own — this room never had a table");
        build();
        return;
      }
      s.noBase = true; s.unsure = true; s.early = []; s.fill = null;
      _log("no table and no summary of its own within the window; " + how + (read ? " — the page limit, short of the room's start" : "") +
        ": it could not read back far enough to know whether this room had a table; nothing is published; import a reputation file, rebuild, or start fresh");
      _announce();
    });
  }

  // --- Block-335  Rebuild a table from the room
  // Makes a table of its own and changes nothing. Only a yes of the owner puts it in the place of the real one.
  function _rebuildPlan(s, list) {
    const sums = [], adds = [];
    const reserved = RepPorts.sideReserved();
    for (const m of list) {
      if (!m || m.sender !== s.me || typeof m.id !== "string") continue;
      const body = RepRules.unstamp(m.body);
      if (m.type === RepRules.TYPES.summary) { const v = RepRules.readSummary(body, reserved); if (v.ok) sums.push(Object.assign({}, v.value, { id: m.id, l: m.l, ts: m.ts })); }
      else if (m.type === RepRules.TYPES.addition) { const v = RepRules.readAddition(body, reserved); if (v.ok) adds.push(Object.assign({}, v.value, { id: m.id, l: m.l, ts: m.ts })); }
    }
    if (!sums.length) return null;
    sums.sort((a, b) => (RepRules.newer(a, b) === a ? 1 : -1));
    // For each person the newest message that names them, with the cut of that message.
    const who = Object.create(null);
    let used = 0;
    for (const S of sums) {
      for (const r of S.rows) who[r.user] = { split: r.split.slice(), cut: S.cut };
      const mine = adds.filter((a) => a.of === S.id && a.n === S.n).sort((x, y) => x.k - y.k);
      used += mine.length;
      for (const a of mine) for (const r of a.rows) who[r.user] = { split: r.split.slice(), cut: S.cut };
    }
    const last = sums[sums.length - 1];
    const lastAdds = adds.filter((a) => a.of === last.id && a.n === last.n);
    return { sums: sums, last: last, lastAdds: lastAdds, who: who, used: used };
  }
  // From our own messages. Each person starts from their own row, and gets only the votes after the cut of that row.
  function _fromOwn(s, plan, now, W) {
    const C = plan.last.cut;
    let low = C;
    for (const u of Object.keys(plan.who)) { const c = plan.who[u].cut; if (RepRules.compareAt(c.pos, c.pi, low.pos, low.pi) < 0) low = c; }
    const t = _newTable(s.spaceId);
    t.cut = { pi: C.pi, pos: C.pos };
    t.since = (typeof plan.last.since === "number") ? plan.last.since : null;
    for (const u of Object.keys(plan.who)) t.base[u] = plan.who[u].split.slice();
    const pre = RepRules.newAccumulator();
    return _gather(s, low.pos, now - W).then((g) => {
      if (!g.ok) return { ok: false, why: "it could not read the room back" };
      const st = _stats(), pre1 = _stats(), once = _once(g.events.concat(s.early));
      for (const e of once.list) {
        if (!e || !RepRules.kindOf(e.type)) continue;
        const pi = e.content && e.content.p, playing = _playing(s, pi);
        if (playing && RepRules.compareAt(playing.l, playing.pi, C.pos, C.pi) < 0) {
          const closer = plan.sums.find((S) => RepRules.compareAt(playing.l, playing.pi, S.cut.pos, S.cut.pi) < 0);
          // The vote came after the summary that closed its song, so the bot did not count it then either.
          if (closer && typeof e.l === "number" && typeof closer.l === "number" && e.l >= closer.l) continue;
          const vd = _verdict(s, e);
          const res = RepRules.add(pre, { type: e.type, voter: e.sender, pi: pi }, playing, low, vd.eligible, vd.onAir);
          if (res.added) pre1[RepRules.kindOf(e.type) === "v" ? "votes" : "saves"]++; else if (res.why === "already counted") pre1.dup++;
          continue;
        }
        _count(s, e, st, t);
      }
      const add = RepRules.contributionsFrom(pre, (u) => (plan.who[u] ? plan.who[u].cut : null));
      for (const u of Object.keys(add)) t.base[u] = RepRules.plus(t.base[u], add[u]);
      const moved = Object.keys(add).filter((u) => add[u].some((x) => x > 0)).length;
      const L = plan.last, set = RepPorts.settings() || {};
      const lastPeople = [];
      for (const a of plan.lastAdds) for (const r of a.rows) if (lastPeople.indexOf(r.user) < 0) lastPeople.push(r.user);
      t.last = { n: L.n, at: (typeof L.ts === "number") ? L.ts : now, id: L.id, named: L.rows.map((r) => r.user), leftOut: [], more: L.more,
        lowestKept: L.more > 0 && L.rows.length ? Math.min.apply(null, L.rows.map((r) => RepRules.shown(r.split, set).REP)) : null,
        activeSig: "", adds: { k: plan.lastAdds.reduce((m, a) => Math.max(m, a.k), 0), people: lastPeople } };
      t.lastMsgAt = Math.max(t.last.at, plan.lastAdds.reduce((m, a) => Math.max(m, typeof a.ts === "number" ? a.ts : 0), 0));
      _log("rebuild over the last " + Math.round(W / DAY) + " day(s), from its own messages — " + Object.keys(plan.who).length + " people from " +
        plan.sums.length + " summary(ies) and " + plan.used + " addition(s); cut l=" + C.pos + "; filling back from l=" + low.pos +
        " — " + g.paged + " event(s) paged; " +
        "before the cut, " + pre1.votes + " vote(s) and " + pre1.saves + " save(s), each added only for the people whose own row was cut " +
        "before its song — " + moved + (moved === 1 ? " person's numbers" : " people's numbers") + " moved" +
        (pre1.dup ? " (" + pre1.dup + " already counted)" : "") +
        "; from the cut on, " + _said(st) + (once.twice ? "; " + _twiceSaid(once.twice) : ""));
      const unread = [];
      _unread("the rebuild", low.pos, g, W, unread);
      return { ok: true, table: t, notBefore: now - W, unread: unread, votes: pre1.votes + st.votes, saves: pre1.saves + st.saves, note: null,
        found: "From " + plan.sums.length + " summary(ies) and " + plan.used + " addition(s) of its own, the newest " + _day(L.ts) };
    });
  }
  // The bot has no messages of its own here: count the votes of the room. Often only a part, and it says so.
  function _fromRoom(s, now, W) {
    const whole = RepPorts.holdsWholeRoom() === true;
    return _gather(s, 0, now - W, whole ? undefined : false).then((g) => {
      if (!g.ok) return { ok: false, why: "it could not read the room back" };
      const t = _newTable(s.spaceId), once = _once(g.events.concat(s.early)), st = Object.assign(_stats(), { twice: once.twice });
      for (const e of once.list) _count(s, e, st, t);
      const all = g.reachedFrom <= 0 && !g.byTime && !g.capped && !(g.heldOld > 0);
      t.since = all ? null : now - W;
      _log("rebuild over the last " + Math.round(W / DAY) + " day(s), from the room's own votes and saves (no summary of its own in them) — " +
        g.paged + " event(s) paged, " + _said(st) + "; " + (all ? "the whole room: nothing in it is older" : "partial: what is older was not counted"));
      const unread = [];
      _unread("the rebuild", 0, g, W, unread);
      const days = Math.round(W / DAY);
      return { ok: true, table: t, notBefore: now - W, unread: unread, votes: st.votes, saves: st.saves,
        note: all ? "The whole room: nothing in it is older than " + days + " day(s)." : "PARTIAL: votes and saves older than " + days + " day(s) are not in it.",
        found: "From the room's own votes and saves: no summary of its own in those days" };
    });
  }

  // --- Block-336  Is a summary or an addition due?
  // A summary goes when the last one is one interval old and something changed. It waits for the next song, so its cut
  // is the start of that song. Someone who becomes active in between goes out in an addition.
  // History:  History-018  A quiet room gets no REP message
  const _sig = (active) => active.join("\u0000");
  // The highest position in the room, without our own REP messages. It never goes down, also when old messages are
  // forgotten.
  function _headNow(s) {
    let n = (typeof s.headSeen === "number") ? s.headSeen : -1;
    for (const e of RepPorts.heldLog()) {
      if (!e || typeof e.l !== "number" || e.type === RepRules.TYPES.summary || e.type === RepRules.TYPES.addition) continue;
      if (e.l > n) n = e.l;
    }
    s.headSeen = n;
    return n;
  }
  // An older summary has no headL. Then send.
  function _happened(s, last) { return typeof last.headL !== "number" || _headNow(s) > last.headL; }
  function _summaryDue(s, now, I, active) {
    const t = s.table, last = t.last;
    if (s.freshNow) return s.freshNow;
    if (!last) return _atSongChange(s, "the first summary");
    const age = now - last.at;
    // Devices look back two intervals, so repeat it before that.
    if (age >= RepRules.LIMITS.refreshFactor * I && _happened(s, last)) return "a refresh (the last is " + _dur(age) + " old)";
    if (s.afterFill) return s.afterFill;
    if (s.wantFresh) return "a fresh summary (more than " + RepRules.LIMITS.freshAfterPeople + " people added)";
    if (age >= I && (t.counted > 0 || _sig(active) !== last.activeSig)) return _atSongChange(s, "the interval");
    return null;
  }
  function _atSongChange(s, why) {
    const np = RepPorts.nowPlaying();
    if (!np) return why + ", nothing playing";
    if (s.awaitFrom === undefined) { s.awaitFrom = np.pi; return null; }
    return (np.pi !== s.awaitFrom) ? why + ", at the song change" : null;
  }
  function _newcomers(s, active) {
    const t = s.table, last = t.last;
    if (!last) return [];
    const known = new Set(last.named.concat(last.adds.people, last.leftOut));
    let fresh = active.filter((u) => !known.has(u));
    if (!fresh.length) return [];
    // The last summary was full. Only someone with more REP than the lowest in it gets an addition.
    if (last.more > 0 && typeof last.lowestKept === "number") {
      const set = RepPorts.settings() || {}, keep = [], out = [];
      for (const u of fresh) (RepRules.shown(t.base[u] || RepRules.zero(), set).REP > last.lowestKept ? keep : out).push(u);
      if (out.length) { last.leftOut = last.leftOut.concat(out); _dirty(s); }
      fresh = keep;
    }
    if (fresh.length && last.adds.people.length + fresh.length > RepRules.LIMITS.freshAfterPeople) {
      s.wantFresh = true;
      _soon(s);
      return [];
    }
    if (fresh.length && !last.id) return [];   // its ID is not known yet
    return fresh;
  }
  // The song that plays now, or the last one when nothing plays.
  function _cutNow(s) {
    const np = RepPorts.nowPlaying();
    let p = null;
    if (np) p = _playing(s, np.pi);
    else { const rows = RepPorts.playings(1) || []; p = (rows[0] && typeof rows[0].l === "number") ? rows[0] : null; }
    if (!p) return null;
    const cut = { pi: p.pi, pos: p.l };
    const old = s.table && s.table.cut;
    if (old && RepRules.compareAt(cut.pos, cut.pi, old.pos, old.pi) < 0) return { pi: old.pi, pos: old.pos };   // never go back, or votes count twice
    return cut;
  }

  // --- Block-337  Send it
  // The table only changes when the message really went out. A vote that comes in meanwhile, for a song before the cut,
  // goes away with that song: every device reads it like that too.
  function _foldTo(t, cut) {
    const before = { byPi: Object.create(null), held: [] }, after = Object.create(null);
    for (const pi of Object.keys(t.fwd.byPi)) {
      const p = t.fwd.byPi[pi];
      if (RepRules.compareAt(p.l, pi, cut.pos, cut.pi) < 0) before.byPi[pi] = p; else after[pi] = p;
    }
    const base = Object.create(null);
    for (const u of Object.keys(t.base)) base[u] = t.base[u].slice();
    const add = RepRules.contributions(before);
    for (const u of Object.keys(add)) base[u] = RepRules.plus(base[u], add[u]);
    return { base: base, closed: Object.keys(before.byPi), after: after };
  }
  function _sendSummary(s, now, active, why) {
    const t = s.table;
    const cut = _cutNow(s);
    if (!cut) return;
    const f = _foldTo(t, cut);
    // Always higher than the last one, because the highest number wins.
    const n = Math.max(now, t.last ? t.last.n + 1 : 0);
    const rows = active.map((u) => ({ user: u, split: f.base[u] || RepRules.zero() }));
    const fit = RepRules.fitSummary({ n: n, cut: cut, since: t.since, rows: rows, cc: _ccOut(s, active) }, RepPorts.settings() || {});
    const kept = fit.body.rows.map((r) => r[0]);
    const bytes = RepRules.sentBytes(RepRules.TYPES.summary, fit.body);
    const headL = _headNow(s);
    s.sending = true;
    Promise.resolve(RepPorts.send("rep.summary", fit.body)).then((res) => {
      s.sending = false;
      if (_s !== s) return;
      if (!res || res.ok !== true) { _warn("summary n=" + n + " not sent — " + ((res && res.reason) || "refused") + "; tried again at the next look"); return; }
      t.base = f.base;
      for (const pi of f.closed) delete t.fwd.byPi[pi];
      t.cut = cut;
      // Take the ID from this answer. Waiting for our own message is too late: it can come back before the answer. Only a
      // bot room gives no ID here.
      t.last = { n: n, at: now, id: (typeof res.eventId === "string" && res.eventId) ? res.eventId : null, named: kept,
        leftOut: active.filter((u) => kept.indexOf(u) < 0), more: fit.more,
        lowestKept: (typeof fit.lowestKept === "number") ? fit.lowestKept : null, activeSig: _sig(active), adds: { k: 0, people: [] },
        headL: headL };
      t.lastMsgAt = now; t.counted = 0;
      s.awaitFrom = undefined; s.wantFresh = false; s.afterFill = ""; s.freshNow = null; s.unsent = 0;
      _log("summary n=" + n + " cut l=" + cut.pos + " — " + kept.length + " people" + (fit.more ? " (" + fit.more + " left out: size limit)" : "") +
        ", " + bytes + " bytes (" + why + ")");
      _dirty(s); _soon(s);
    }, (e) => { s.sending = false; _warn("summary n=" + n + " not sent — " + ((e && e.message) || e)); });
  }
  function _sendAddition(s, now, fresh) {
    const t = s.table, last = t.last;
    const k = last.adds.k + 1;
    const body = RepRules.addition({ of: last.id, n: last.n, k: k, rows: fresh.map((u) => ({ user: u, split: t.base[u] || RepRules.zero() })),
      cc: _ccOut(s, fresh) });
    s.sending = true;
    Promise.resolve(RepPorts.send("rep.add", body)).then((res) => {
      s.sending = false;
      if (_s !== s) return;
      if (!res || res.ok !== true) { _warn("addition to n=" + last.n + " not sent — " + ((res && res.reason) || "refused")); return; }
      // A new summary went out meanwhile, and that one names them.
      if (t.last !== last) return;
      last.adds.k = k;
      last.adds.people = last.adds.people.concat(fresh);
      t.lastMsgAt = now; s.unsent = 0;
      _log("addition to n=" + last.n + " — " + fresh.length + " people (" + last.adds.people.length + " since the summary)");
      _dirty(s); _soon(s);
    }, (e) => { s.sending = false; _warn("addition to n=" + last.n + " not sent — " + ((e && e.message) || e)); });
  }

  // --- Block-338  Answer !rep and !setcountry
  // Only new commands in the chats of the room, never in a private chat. Not allowed or too many: no answer, only a
  // line in the log.
  function _totals(t) {
    const out = Object.create(null), fwd = RepRules.contributions(t.fwd);
    for (const u of Object.keys(t.base)) out[u] = RepRules.plus(t.base[u], fwd[u]);
    for (const u of Object.keys(fwd)) if (!out[u]) out[u] = RepRules.plus(null, fwd[u]);
    return out;
  }

  function _onChat(eventId, sender, body, failed, ts, roomId) {
    const s = _s;
    if (!s || s.writer !== true || failed || typeof body !== "string") return;
    const m = /^\s*!rep(?:\s+(\S+))?\s*$/i.exec(body);
    const c = m ? null : /^\s*!setcountry(?:\s+([\s\S]*?))?\s*$/i.exec(body);
    if (!m && !c) return;
    const now = _now();
    if (now === null || typeof ts !== "number" || s.startedAt === null || ts < s.startedAt || ts < now - LIVE_MS) return;
    if (typeof eventId === "string") { if (s.cmdSeen[eventId]) return; s.cmdSeen[eventId] = 1; }
    const what = m ? "!rep" + (m[1] ? " " + m[1] : "") : "!setcountry" + (c[1] ? " " + c[1] : "");
    const ignored = (why) => _log("command " + what + " from " + sender + " ignored — " + why);
    if (s.prefs.commands !== true) { ignored("commands are off on this device"); return; }
    const tiers = RepPorts.chatTiers();
    const tier = (tiers && Array.isArray(tiers.tiers) ? tiers.tiers : []).find((x) => x && x.id === roomId);
    if (!tier) { ignored("a DM"); return; }
    // Only the owner may use !rep.
    if (m && !RepPorts.mayCommand(sender)) { ignored("not the owner"); return; }
    // Before the rank is looked at, because a refusal of !setcountry gets an answer too.
    const cool = s.prefs.cooldownS * 1000, prev = s.cmdLast[sender];
    if (cool > 0 && typeof prev === "number" && now - prev < cool) { ignored("cooldown"); return; }
    s.replies = s.replies.filter((x) => x > now - 60000);
    if (s.replies.length >= s.prefs.roomLimit) { ignored("room limit"); return; }
    let text = null;
    if (m) {
      text = _answer(s, m[1] || "");
      if (!text) { ignored("not a command it knows (!rep @user:server, or @topv @topvr @topvg @tops @topsr @topsg)"); return; }
    } else {
      const a = _setCountry(s, sender, c[1] || "");
      if (!a.reply) { ignored(a.ignore); return; }
      text = a.reply;
    }
    s.cmdLast[sender] = now; s.replies.push(now);
    Promise.resolve(RepPorts.sendChat(roomId, text)).then((res) => {
      if (res && res.ok === true) _log("command " + what + " from " + sender + " → replied in " + tier.tier);
      else _warn("command " + what + " from " + sender + " — the reply was not sent (" + ((res && res.reason) || "refused") + ")");
    }, (e) => { _warn("command " + what + " — the reply was not sent (" + ((e && e.message) || e) + ")"); });
  }
  function _answer(s, arg) {
    const top = TOPS[arg.toLowerCase()];
    const user = /^@[^\s:]+:\S+$/.test(arg) ? arg : null;
    if (!top && !user) return null;
    if (!s.table) return "No reputation table yet.";   // a country is not kept then either
    const set = RepPorts.settings() || {}, all = _totals(s.table);
    if (user) {
      if (!all[user]) return user + " is not in the reputation table.";
      const x = RepRules.shown(all[user], set);
      return user + " VG=" + x.VG + " VR=" + x.VR + " SG=" + x.SG + " SR=" + x.SR;
    }
    const val = (x) => (top.by === "S" ? x.SG + x.SR : x[top.by]);
    const ranked = Object.keys(all).map((u) => ({ u: u, v: val(RepRules.shown(all[u], set)) })).filter((r) => r.v > 0)
      .sort((a, b) => (b.v - a.v) || (a.u < b.u ? -1 : (a.u > b.u ? 1 : 0))).slice(0, 10);
    if (!ranked.length) return "Top by " + top.words + ": nobody yet.";
    const line = (k) => "Top " + (k < ranked.length ? k + " of " + ranked.length : ranked.length) + " by " + top.words + ": " +
      ranked.slice(0, k).map((r, i) => (i + 1) + ". " + r.u + " " + r.v).join(" · ");
    let k = ranked.length;
    while (k > 1 && line(k).length > REPLY_MAX) k--;
    return line(k).slice(0, REPLY_MAX);
  }

  function _setCountry(s, sender, arg) {
    let target = sender, rest = String(arg).trim();
    const at = /^(@[^\s:]+:\S+)(?:\s+([\s\S]*))?$/.exec(rest);
    if (at) { target = at[1]; rest = (at[2] || "").trim(); }
    if (!rest) return { ignore: "no country given (!setcountry <country>, or !setcountry @user:server <country>; none clears)" };
    if (!s.table) return { reply: "No reputation table yet." };
    const others = target !== sender, set = RepPorts.settings() || {};
    const bar = others ? set.repCountryOthersRank : set.repCountryOwnRank;
    if (typeof bar !== "string" || !bar) return { ignore: "the room's settings could not be read" };
    // The room settings say which rank may do it.
    if (!RepPorts.rankAtLeast(sender, bar)) {
      return { reply: (RepPorts.rankLabel(bar) || bar) + " rank required to set " + (others ? "someone else\u2019s" : "your own") + " country." };
    }
    if (/^none$/i.test(rest)) {
      const had = s.countries[target];
      delete s.countries[target];
      _saveCountries(s);
      _log("country cleared for " + target + " by " + sender + (had ? " (was " + had + ")" : " (had none)"));
      return { reply: "understood country cleared for " + target };
    }
    const r = RepPorts.country(rest);
    const said = rest.length > SAID_MAX ? rest.slice(0, SAID_MAX) + "\u2026" : rest;
    if (!r || r.ok !== true || !r.country) {
      if (r && r.why === "ambiguous") return { reply: said + " could mean more than one country \u2014 use its full name or its code" };
      return { reply: "unknown country: " + said + " \u2014 use a name, a two-letter code or the number code" };
    }
    s.countries[target] = r.country.code;
    _saveCountries(s);
    _log("country " + r.country.code + " set for " + target + " by " + sender);
    return { reply: "understood country " + r.country.name + " set for " + target };
  }

  // --- Block-339  Export, replace, start fresh
  // Rules:    Rule-003  First a backup, then show, then ask
  const FORMAT = "ddjp-rep-table";
  function _day(ms) { try { return new Date(ms).toISOString().slice(0, 10); } catch (e) { return "?"; } }
  function _exportOf(s, now) {
    const rows = Object.create(null), t = s.table;
    if (t) { const all = _totals(t); for (const u of Object.keys(all).sort()) rows[u] = all[u]; }
    // Who voted on the song that plays now. Those votes are in the rows too, and a Replace during this song may not count them again.
    const cut = t ? _cutNow(s) : null, song = cut ? t.fwd.byPi[cut.pi] : null;
    return { format: FORMAT, v: 1, room: s.spaceId, roomName: RepPorts.roomName() || null, exportedAt: now,
      since: t ? t.since : null, people: Object.keys(rows).length, rows: rows, countries: _plainCountries(s.countries),
      song: song ? Object.assign({ pi: cut.pi }, _plain(song)) : null };
  }
  function _fileName(s, now, what) {
    const name = String(RepPorts.roomName() || s.spaceId).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "room";
    return "ddjp-rep-" + name + "-" + _day(now) + (what ? "-" + what : "") + ".json";
  }
  // One bad row, and the whole file is refused.
  function _readFile(o) {
    if (!o || typeof o !== "object" || Array.isArray(o) || o.format !== FORMAT) return { ok: false, why: "not a reputation file" };
    if (o.v !== 1) return { ok: false, why: "a version of the file this app does not read" };
    if (typeof o.room !== "string" || !o.room) return { ok: false, why: "it names no room" };
    if (typeof o.exportedAt !== "number" || !isFinite(o.exportedAt)) return { ok: false, why: "it has no export date" };
    if (!o.rows || typeof o.rows !== "object" || Array.isArray(o.rows)) return { ok: false, why: "it has no rows" };
    const rows = Object.create(null);
    for (const u of Object.keys(o.rows)) {
      const d = RepRules.decodeRow([u].concat(Array.isArray(o.rows[u]) ? o.rows[u] : [null]));
      if (!d) return { ok: false, why: "a row that does not read (" + u + ")" };
      rows[u] = d.split;
    }
    const countries = _reviveCountries({ cc: (o.countries && typeof o.countries === "object" && !Array.isArray(o.countries)) ? o.countries : {} });
    return { ok: true, value: { room: o.room, roomName: typeof o.roomName === "string" ? o.roomName : null, exportedAt: Math.floor(o.exportedAt),
      since: (typeof o.since === "number" && isFinite(o.since)) ? Math.floor(o.since) : null, rows: rows, people: Object.keys(rows).length,
      countries: countries, song: (o.song && typeof o.song.pi === "string" && _songOf(o.song)) ? { pi: o.song.pi, votes: _songOf(o.song) } : null } };
  }
  function exportTable(ui) {
    const s = _s, now = _now();
    if (!s || s.writer !== true || !s.table || now === null || !ui || typeof ui.download !== "function") return { ok: false, why: "no table to export" };
    const data = _exportOf(s, now);
    ui.download(_fileName(s, now), data);
    _log("table exported (" + data.people + " people)");
    return { ok: true };
  }
  const PREVIEW_NAMES = 8;
  function _peopleLine(file) {
    const set = RepPorts.settings() || {};
    const ranked = Object.keys(file.rows).map((u) => ({ u: u, v: RepRules.shown(file.rows[u], set).REP }))
      .sort((a, b) => (b.v - a.v) || (a.u < b.u ? -1 : (a.u > b.u ? 1 : 0)));
    if (!ranked.length) return "0 people";
    return file.people + " people: " + ranked.slice(0, PREVIEW_NAMES).map((r) => r.u + " (" + r.v + " REP)").join(", ") +
      (ranked.length > PREVIEW_NAMES ? " and " + (ranked.length - PREVIEW_NAMES) + " more" : "");
  }
  // ui is lent by the settings page: download(name, data), pick(), confirm(lines). fresh: an empty table.
  function replaceTable(ui, fresh) {
    const s = _s, now = _now();
    if (!s || s.writer !== true || !s.loaded || now === null || !ui) return Promise.resolve({ ok: false, why: "the bot side is not running here" });
    // Before that it does not know which song plays, and would count the whole room again on top of the new table.
    if (!s.ready) return Promise.resolve({ ok: false, why: "still catching up — try again in a moment" });
    if (s.fill === "running") return Promise.resolve({ ok: false, why: "a fill-back is running — try again in a moment" });
    const backup = _exportOf(s, now);
    ui.download(_fileName(s, now, "backup"), backup);
    _log("backup downloaded (" + backup.people + " people) before " + (fresh ? "starting fresh" : "a replace"));
    const picked = fresh ? Promise.resolve(null) : Promise.resolve(ui.pick());
    return picked.then((raw) => {
      let file = null;
      if (!fresh) {
        if (raw === null || raw === undefined) { _log("replace cancelled — nothing changed"); return { ok: false, why: "cancelled" }; }
        const v = _readFile(raw);
        if (!v.ok) { _log("replace refused — " + v.why + "; nothing changed"); return { ok: false, why: v.why }; }
        file = v.value;
        if (file.people === 0) {
          _log("replace refused — the file holds 0 people; nothing changed (Start fresh gives an empty table)");
          return { ok: false, why: "That file holds 0 people — nothing changed. For an empty table, use Start fresh." };
        }
      }
      const other = file && file.room !== s.spaceId;
      const lines = fresh
        ? ["Start fresh: an empty reputation table for this room.", "Every number starts again from now; nothing before is kept."]
        : [_peopleLine(file), "Exported " + _day(file.exportedAt),
           other ? "ANOTHER ROOM: " + (file.roomName ? file.roomName + " (" + file.room + ")" : file.room) : "This room: " + (RepPorts.roomName() || file.roomName || file.room),
           "Votes and saves since " + _day(file.exportedAt) + " are not added, except for the song that plays now."]
          .concat(Object.keys(file.countries).length ? ["Countries for " + Object.keys(file.countries).length + " people, kept over this room's."] : []);
      if (s.unread) lines.unshift(EMPTY_BACKUP);
      return Promise.resolve(ui.confirm(lines, { other: !!other })).then((yes) => {
        if (yes !== true) { _log((fresh ? "start fresh" : "replace") + " cancelled — nothing changed"); return { ok: false, why: "cancelled" }; }
        if (_s !== s || s.writer !== true) return { ok: false, why: "the room was left — nothing changed" };
        if (s.fill === "running") return { ok: false, why: "a fill-back is running — nothing changed" };
        // A song can have started just now. Without its place there is no cut, and the whole room would count again.
        _refreshPlays(s);
        if (RepPorts.nowPlaying() && !_cutNow(s)) return { ok: false, why: "a song just started — nothing changed, try again in a moment" };
        _install(s, file, fresh);
        return { ok: true };
      });
    });
  }
  // The file comes from this same song. Its votes go from the numbers back to the song, so none of them counts twice.
  function _takeOver(t, song) {
    const one = RepRules.contributions({ byPi: { [song.pi]: song.votes } });
    if (Object.keys(one).some((u) => !t.base[u] || one[u].some((n, i) => n > t.base[u][i]))) return;   // they are not in the numbers
    for (const u of Object.keys(one)) t.base[u] = t.base[u].map((n, i) => n - one[u][i]);
    t.fwd.byPi[song.pi] = song.votes;
  }
  const EMPTY_BACKUP = "CAREFUL: the saved table could not be read, so the backup is empty. The new table takes its place. Load the page again first, to try to read it once more.";
  // The cut is the start of the song that plays now. Everything from there on is counted again.
  function _install(s, file, fresh) {
    const now = _now(), old = s.table;
    const t = _newTable(s.spaceId);
    if (file) for (const u of Object.keys(file.rows)) t.base[u] = file.rows[u].slice();
    // Only for the people in the file. All others keep their country.
    if (file && Object.keys(file.countries || {}).length) { for (const u of Object.keys(file.countries)) s.countries[u] = file.countries[u]; _saveCountries(s); }
    t.since = file ? file.since : now;
    t.last = old ? old.last : null;   // its number goes on, or devices keep the old summary
    t.lastMsgAt = old ? old.lastMsgAt : null;
    s.table = t;
    t.cut = _cutNow(s);
    if (file && file.song && file.room === s.spaceId && t.cut && t.cut.pi === file.song.pi) _takeOver(t, file.song);
    for (const e of (RepPorts.heldLog() || [])) _count(s, e);
    t.counted = 0;
    s.noBase = false; s.unread = false; s.early = [];
    s.freshNow = fresh ? "after Start fresh" : "after a Replace";
    _log(fresh ? "started fresh — an empty table; backup downloaded first"
      : "table replaced from a file (" + file.people + " people, room " + _short(file.room) + ", " + _day(file.exportedAt) + ") — backup downloaded first");
    _dirty(s); _step();
  }

  // --- Block-340  The button Rebuild
  // Rules:    Rule-003  First a backup, then show, then ask
  function rebuild(ui, days) {
    const s = _s, now = _now();
    if (!s || s.writer !== true || !s.loaded || now === null || !ui) return Promise.resolve({ ok: false, why: "the bot side is not running here" });
    if (!(typeof days === "number" && Math.floor(days) === days && days >= WINDOW.min && days <= WINDOW.max)) return Promise.resolve({ ok: false, why: "1 to 365 days" });
    if (!s.ready) return Promise.resolve({ ok: false, why: "still catching up — try again in a moment" });
    if (s.fill !== null) return Promise.resolve({ ok: false, why: "a fill-back is running — try again in a moment" });
    const W = days * DAY, backup = _exportOf(s, now);
    ui.download(_fileName(s, now, "backup"), backup);
    _log("backup downloaded (" + backup.people + " people) before a rebuild over the last " + days + " day(s)");
    const gone = () => ({ ok: false, why: "the room was left — nothing changed" });
    const cannot = (what) => { _log("rebuild could not read " + what + " back — nothing changed"); return { ok: false, why: "It could not read " + what + " back — nothing changed." }; };
    return Promise.resolve(RepPorts.readOwnerChannelBack(now - W)).then((list) => {
      if (_s !== s) return gone();
      if (list && list.ok === false) return cannot("its own messages");
      const plan = _rebuildPlan(s, Array.isArray(list) ? list : []);
      return (plan ? _fromOwn(s, plan, now, W) : _fromRoom(s, now, W)).then((b) => {
        if (_s !== s) return gone();
        if (!b.ok) return cannot("the room");
        const rows = _totals(b.table), people = Object.keys(rows).length;
        if (!people) {
          _log("rebuild found 0 people over the last " + days + " day(s) — nothing changed (Start fresh gives an empty table)");
          return { ok: false, why: "It found 0 people in the last " + days + " day(s) — nothing changed. Read back further, or use Start fresh for an empty table." };
        }
        const had = s.table ? Object.keys(_totals(s.table)).length : null;
        const lines = [_peopleLine({ rows: rows, people: people }),
          "Read back " + days + " day(s): " + _day(now - W) + " to " + _day(now) + ".",
          b.found + "; " + b.votes + " vote(s) and " + b.saves + " save(s) counted.", b.note]
          .concat(b.unread)
          .concat([had === null ? "There is no table now: this becomes it." : "It replaces the current table (" + had + " people), never merged."])
          .filter(Boolean);
        if (s.unread) lines.unshift(EMPTY_BACKUP);
        return Promise.resolve(ui.confirm(lines, { other: false })).then((yes) => {
          if (yes !== true) { _log("rebuild cancelled — nothing changed"); return { ok: false, why: "cancelled" }; }
          if (_s !== s || s.writer !== true) return gone();
          if (s.fill !== null) return { ok: false, why: "a fill-back is running — nothing changed" };
          _installBuilt(s, b, days);
          return { ok: true };
        });
      });
    }, () => cannot("its own messages"));
  }
  function _installBuilt(s, b, days) {
    const t = b.table, old = s.table;
    // Our number must stay the highest, or devices keep the old summary.
    if (old && old.last && (!t.last || old.last.n > t.last.n)) t.last = old.last;
    if (old && typeof old.lastMsgAt === "number" && !(t.lastMsgAt >= old.lastMsgAt)) t.lastMsgAt = old.lastMsgAt;
    s.table = t;
    // What came in while the owner was reading the preview.
    for (const e of (RepPorts.heldLog() || [])) if (!(e && typeof e.ts === "number" && e.ts < b.notBefore)) _count(s, e);
    t.counted = 0;
    s.noBase = false; s.unread = false; s.early = []; s.afterFill = "";
    s.freshNow = "after the rebuild";
    _log("table rebuilt over the last " + days + " day(s) (" + Object.keys(_totals(t)).length + " people) — backup downloaded first");
    _dirty(s); _step();
  }

  // --- Block-341  The Bot card
  // Gives rows with plain values. The settings page draws them. After every look we compare with what was shown last,
  // and only a real change makes the page draw the card again.
  function setPref(key, value) {
    const s = _s;
    if (!s || s.writer !== true) return { ok: false, why: "the bot side is not running here" };
    if (!_prefOk(key, value)) return { ok: false, why: PREFS[key] ? "out of range" : "no such setting" };
    s.prefs[key] = value;
    if (key === "windowDays") s.windowMs = value * DAY;
    try { RepPorts.prefsSave(s.spaceId, Object.assign({}, s.prefs)); } catch (e) {}
    _log(PREFS[key].label + " set to " + value + (PREFS[key].unit ? " " + PREFS[key].unit : ""));
    return { ok: true };
  }

  let _cardSaid = null;
  const _cardSig = (c) => JSON.stringify(c);
  function card() { const c = _cardOf(_s); _cardSaid = _cardSig(c); return c; }
  function _announce() {
    let sig = null;
    try { sig = _cardSig(_cardOf(_s)); } catch (e) { return; }
    if (sig === _cardSaid) return;
    _cardSaid = sig;
    RepPorts.cardChanged();
  }
  function _cardOf(s) {
    if (!s) return null;
    const head = "Reputation (REP)";
    if (s.writer === false) return { heading: head, note: "Another tab of this account writes REP for this room — this tab only reads.", rows: [] };
    if (s.writer !== true || !s.loaded) return { heading: head, note: "Starting…", rows: [] };
    const p = s.prefs, rows = [];
    const num = (key) => ({ kind: "number", key: key, label: PREFS[key].label, unit: PREFS[key].unit, value: p[key], min: PREFS[key].min, max: PREFS[key].max,
      set: (v) => setPref(key, v) });
    rows.push(num("windowDays"));
    rows.push({ kind: "toggle", key: "commands", label: PREFS.commands.label, value: p.commands, set: (v) => setPref("commands", v) });
    rows.push(num("cooldownS"));
    rows.push(num("roomLimit"));
    rows.push({ kind: "button", key: "export", label: "Export reputation table", enabled: !!s.table, run: (ui) => exportTable(ui) });
    rows.push({ kind: "button", key: "replace", label: "Replace reputation table…", enabled: s.fill === null, run: (ui) => replaceTable(ui, false) });
    // Can be pressed while the bot still starts, and then says that it must wait.
    rows.push({ kind: "days", key: "rebuild", label: "Rebuild from the last", unit: "days", value: p.windowDays, min: WINDOW.min, max: WINDOW.max,
      action: "Rebuild…", enabled: s.fill === null, run: (ui, days) => rebuild(ui, days) });
    rows.push({ kind: "button", key: "startFresh", label: "Start fresh", enabled: s.fill === null, run: (ui) => replaceTable(ui, true) });
    const note = s.noBase ? (s.unread ? "This browser could not read the reputation table that it saved. The table is kept, and nothing is published. Load the page again to try once more. " +
        "Or make a new one that takes its place: Replace…, Rebuild, or Start fresh." : s.unsure ? "No reputation table — nothing is published: it could not read back far enough to know whether this room " +
        "had a table. Import a file with Replace…, Rebuild, or Start fresh." : "No reputation table — nothing is published. Import a file with Replace…, Rebuild, or Start fresh.")
      : (s.fill ? "Filling in what it missed…" : (s.table ? "A table of " + Object.keys(_totals(s.table)).length + " people." : "Looking for a base…"));
    const lost = Object.keys(s.unsaved);
    const care = lost.length ? "This browser could not save " + lost.join(" and ") + ". Only this tab has it: export the table before you close the tab. It keeps trying. " : "";
    return { heading: head, note: care + note, rows: rows };
  }

  // --- Block-342  Start and stop
  function enter(ctx) {
    const c = ctx || {};
    const bot = RepPorts.actingAsBot();
    if (!bot || typeof c.spaceId !== "string" || !c.channels || !c.channels.events_owner) {
      if (_s) _stop("this tab is not the room's bot here");
      return;
    }
    if (_s && _s.spaceId === c.spaceId) return;
    if (_s) _stop("another room");
    _start(c.spaceId);
  }
  function leave(why) { if (_s) _stop(why || "the tab left the room"); }
  function _start(spaceId) {
    const s = { gen: ++_gen, spaceId: spaceId, me: RepPorts.myId(), writer: null, release: null, table: null,
      loaded: false, ready: false, noBase: false, early: [], plays: Object.create(null), order: [], playsAt: null, sending: false,
      awaitFrom: undefined, wantFresh: false, afterFill: "", unsent: 0, tick: null, soonTimer: null, saveTimer: null,
      fill: null, retrySaid: false, unsaved: Object.create(null), windowMs: WINDOW.days * DAY, unsure: false, unread: false, noCountries: false,
      prefs: _prefsOf(null), startedAt: _now(), cmdLast: Object.create(null), cmdSeen: Object.create(null), replies: [], freshNow: null,
      countries: Object.create(null) };
    _s = s;
    RepPorts.onReactions(_onReaction);
    RepPorts.onMessage(_onMessage);
    RepPorts.onAwake(_onAwake);
    // These two lists keep their listeners when a room is left, so only once per page.
    if (!_chatHeard) { _chatHeard = true; RepPorts.onChat(_onChat); }
    if (!_caughtUpHeard) { _caughtUpHeard = true; RepPorts.onCaughtUp(_onCaughtUp); }
    s.tick = setInterval(() => { if (_s === s) _step(); }, TICK_MS);
    Promise.resolve(RepPorts.writerLock(spaceId, () => new Promise((release) => { s.release = release; }))).then((got) => {
      if (_s !== s) { if (s.release) s.release(); return null; }
      if (got === false) {
        s.writer = false;
        _detach(s);
        _log("another tab of this account writes REP for this room — this tab only reads");
        _announce();
        return null;
      }
      if (got !== true) _log("this browser has no single-writer lock (no Web Locks) — this tab writes REP for this room");   // the browser cannot say: go on
      s.writer = true;
      const prefs = Promise.resolve().then(() => RepPorts.prefsLoad(spaceId)).catch(() => null);
      const countries = Promise.resolve().then(() => RepPorts.countriesLoad(spaceId)).catch(() => { s.noCountries = true; return null; });
      const table = Promise.resolve().then(() => RepPorts.storeLoad(spaceId)).catch(() => { s.unread = true; return null; });
      return Promise.all([table, prefs, countries]).then(([stored, pf, cc]) => {
        if (_s !== s) return;
        s.countries = _reviveCountries(cc);
        s.table = _revive(stored, spaceId);
        s.windowMs = _windowMs(pf);
        s.prefs = _prefsOf(pf);
        s.loaded = true;
        const t = s.table, now = _now();
        _log("bot side started for " + _short(spaceId) + " — " + (t
          ? "table of " + Object.keys(t.base).length + " people, cut l=" + (t.cut ? t.cut.pos : "the start") +
            (t.last ? ", last summary n=" + t.last.n + " (age " + _dur(now !== null ? now - t.last.at : -1) + ")" : ", no summary yet")
          : "no table") + "; window " + Math.round(s.windowMs / DAY) + " day(s)");
        if (t && typeof t.unreadLast === "number") {
          _log("the stored last summary (n=" + t.unreadLast + ") had no whole serial, so no device could read it — not kept; a new " +
            "summary goes out");
          delete t.unreadLast;
        }
        _step();
      });
    }).catch((e) => { _warn("the bot side could not start — " + ((e && e.message) || e)); });
  }
  function _detach(s) {
    RepPorts.offReactions(_onReaction);
    RepPorts.offMessage(_onMessage);
    RepPorts.offAwake(_onAwake);
    if (s.tick) { clearInterval(s.tick); s.tick = null; }
    if (s.soonTimer) { clearTimeout(s.soonTimer); s.soonTimer = null; }
    if (s.saveTimer) { clearTimeout(s.saveTimer); s.saveTimer = null; }
  }
  function _stop(why) {
    const s = _s;
    if (!s) return;
    _s = null;
    _detach(s);
    const dropped = (s.sending ? 1 : 0) + (s.unsent || 0);
    let people = 0;
    if (s.writer === true && s.table) {
      people = Object.keys(s.table.base).length;
      _saveTable(s);   // we do not wait for it
    }
    if (s.release) { try { s.release(); } catch (e) {} }
    _log("stopped — " + why + "; " + (s.writer === true && s.table ? "table saved (" + people + " people)" : "no table to save") +
      ", " + dropped + " unsent dropped");
    _announce();
  }

  function _stateForTest() {
    const s = _s;
    if (!s) return null;
    return { gen: s.gen, spaceId: s.spaceId, writer: s.writer, loaded: s.loaded, ready: s.ready, noBase: s.noBase, sending: s.sending,
      fill: s.fill, windowMs: s.windowMs, afterFill: s.afterFill, prefs: Object.assign({}, s.prefs), freshNow: s.freshNow,
      countries: _plainCountries(s.countries),
      table: s.table ? _plain(s.table) : null, timers: { tick: !!s.tick, soon: !!s.soonTimer, save: !!s.saveTimer } };
  }
  function _stepForTest() { _step(); }

  return { enter, leave, card, exportTable, replaceTable, rebuild, setPref, TICK_MS, SOON_MS, SAVE_MS, TABLE_V, WINDOW,
    _stateForTest, _stepForTest };
})();
