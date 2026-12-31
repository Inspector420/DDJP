// File-011  Song history
// Job:      works out and keeps the list of songs that were played in this room, only to show it
// Rules:    Rule-127  Song history never decides anything in the room
// Lessons:  -
// History:  -

// --- Block-037  What history holds
// Rows go from old to new, one for each play. l is always a position in the room.
const History = (() => {

  // Full? Then the oldest songs go: they can be worked out again. The setting historySize can make this smaller.
  const MAX = 5000;
  function _max() {
    let v = null;
    try { v = (typeof _env.size === "function") ? _env.size() : null; } catch (e) { v = null; }
    return (Number.isSafeInteger(v) && v >= 1 && v <= MAX) ? v : MAX;
  }

  let _entries = [];   // oldest first
  let _ranges = [];   // the stretches we really read, as [from, to]
  let _added = Object.create(null);   // when someone added a song: the last four times
  let _addedL = Object.create(null);   // the same by position
  let _retainKeep = null;   // the songs that are queued or playing
  let _lastRestore = null;
  let _verified = Object.create(null);   // the stretches that were checked against the room
  let _origin = null;   // where the room begins, once we found it
  let _opened = true;   // false until the stored table was read
  let _openedEpoch = -1;
  // Raise this number when the order or the way of working out rows changes. Else old wrong rows are never looked at
  // again.
  const KEY_V = "v3|";
  let _touchedBeforeRestore = [], _restoredOnce = false;
  let _seenEnds = new Map();   // endings that came before their row
  let _sums = [];   // the summaries of the bot that we took: { n, from, to, count }
  let _differSaid = new Set();
  const _isBot = (r) => !!(r && r.src === "summary");

  // The bridge fills these in. Not filled in means an empty list, never whatever else is loaded.
  let _env = {
    log: () => [],
    seed: null,
    pageRange: null,
    anchorOf: null,
    size: null,
    say: null,
  };
  function _say(line) { try { if (typeof _env.say === "function") _env.say(line); } catch (e) {} }

  // --- Block-038  What we know, and when it is enough
  // The window: the newest songs of the room, as many as historySize says, without a hole. When we have those, nothing
  // older is read.
  // Rules:    Rule-015  Claim only what was really read
  // History:  History-016  What the owner wants from song history
  function _cover(lo, hi) {
    if (typeof lo !== "number" || typeof hi !== "number" || hi < lo) return;
    // Below the window nothing may be claimed, or the table would say that it reaches the start of the room.
    const w = windowFrom();
    if (w !== null) { if (hi < w) return; if (lo < w) lo = w; }
    const all = _ranges.concat([[lo, hi]]).sort((a, b) => a[0] - b[0]);
    const out = [];
    for (const r of all) {
      const last = out[out.length - 1];
      if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]);
      else out.push([r[0], r[1]]);
    }
    _ranges = out;
    _wrote = true;
  }
  // The oldest rows went away, so what was below them is not known any more.
  function _clipBelow(l) {
    if (typeof l !== "number") return;
    _ranges = _ranges.filter((r) => r[1] >= l).map((r) => [Math.max(r[0], l), r[1]]);
    for (const k of Object.keys(_verified)) if (_verified[k] && typeof _verified[k].hi === "number" && _verified[k].hi < l) delete _verified[k];
    _sums = _sums.filter((s) => s.to >= l).map((s) => (s.from < l ? Object.assign({}, s, { from: l }) : s));
    _wrote = true;
  }
  // What we read ourselves, together with what the bot's summaries say.
  function _spans() {
    if (!_sums.length) return _ranges;
    const all = _ranges.concat(_sums.map((s) => [s.from, s.to])).sort((a, b) => a[0] - b[0]);
    const out = [];
    for (const r of all) { const last = out[out.length - 1]; if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]); else out.push([r[0], r[1]]); }
    return out;
  }
  function _insideSums(lo, hi) {
    if (!_sums.length || typeof lo !== "number" || typeof hi !== "number") return false;
    if (hi < lo) return true;
    let at = lo;
    for (const s of _sums) { if (s.from > at) break; if (s.to >= at) at = s.to + 1; if (at > hi) return true; }
    return at > hi;
  }
  // The newest hole. Read only as deep as that; older holes come later.
  function _newestUnheld(lo, hi) {
    let at = lo, last = null;
    for (const r of _spans()) {
      if (r[1] < at) continue;
      if (r[0] > hi) break;
      if (r[0] > at) last = at;
      at = r[1] + 1;
      if (at > hi) return last;
    }
    return at <= hi ? at : last;
  }
  // The one that reaches furthest. An old part that was sent again has a high number, but an old count.
  function _newestSum() { let t = null; for (const s of _sums) if (!t || s.to > t.to || (s.to === t.to && s.n > t.n)) t = s; return t; }
  function _countMet() {
    const s = _newestSum();
    if (!s || !(s.count >= 0)) return false;
    // A count can come from a time when the history size was smaller. Only believe it when the summaries go back to
    // position 0.
    if (s.count < _max() && !(_sums.length && _sums[0].from <= 0)) return false;
    const sp = _spans(), last = sp[sp.length - 1];
    if (!last || s.to < last[0] || s.to > last[1]) return false;
    let n = 0;
    for (const e of _entries) if (e && typeof e.l === "number" && e.l >= last[0] && e.l <= s.to) n++;
    return n >= Math.min(s.count, _max());
  }
  // The position of the oldest song in the window, or null when the window is not full yet.
  function windowFrom() {
    const sp = _spans(), n = sp.length;
    if (!n || _entries.length < _max()) return null;
    const lo = _entries[0] && _entries[0].l;
    if (typeof lo !== "number") return null;
    return (sp[n - 1][0] <= lo) ? lo : null;
  }
  function _fromStart() {
    const n = _ranges.length;
    if (n === 1 && _ranges[0][0] <= 0) return true;
    const sp = _spans();
    if (sp.length === 1 && sp[0][0] <= 0) return true;
    const s = _newestSum();
    return !!(s && s.count < _max() && _countMet());
  }
  function _full() { return _fromStart() || windowFrom() !== null || _countMet(); }
  // Every song takes at least one position. So this tells how far down we still need to read at most.
  function _rowsAbove(l) { let n = 0; for (const e of _entries) if (e && typeof e.l === "number" && e.l > l) n++; return n; }
  function _verifiedTopBelow(l) {
    let top = null;
    for (const k of Object.keys(_verified)) { const v = _verified[k]; if (v && typeof v.hi === "number" && v.hi < l && (top === null || v.hi > top)) top = v.hi; }
    return top;
  }
  function _verifiedSpan(lo, hi) {
    if (typeof lo !== "number" || typeof hi !== "number") return false;
    if (hi < lo) return true;
    const rs = Object.keys(_verified).map((k) => _verified[k]).filter((v) => v && typeof v.lo === "number" && typeof v.hi === "number").sort((a, b) => a.lo - b.lo);
    let at = lo;
    for (const v of rs) { if (v.lo > at) break; if (v.hi >= at) at = v.hi + 1; if (at > hi) return true; }
    return at > hi;
  }

  // --- Block-039  Put rows in
  // The bot's row always wins, and its summary is the whole story of its stretch. After that, the newest calculation
  // wins. Votes and endings that a row already had are kept.
  function _mergeIn(incoming, finals, incomingWins, ended, reasons) {
    const _hadEnd = Object.create(null), _hadWhy = Object.create(null);
    for (const e of _entries) if (e && e.pi && e.cutShortBy !== undefined) _hadEnd[e.pi] = e.cutShortBy;
    for (const e of _entries) if (e && e.pi && e.endedBy !== undefined) _hadWhy[e.pi] = e.endedBy;
    const _hadAt = Object.create(null);
    for (const e of _entries) if (e && e.pi && typeof e.endedAt === "number") _hadAt[e.pi] = e.endedAt;
    const _bot = new Map();
    for (const e of _entries) if (_isBot(e)) _bot.set(e.pi, e);
    if (_bot.size) for (const r of (incoming || [])) if (r && !_isBot(r) && _bot.has(r.pi)) _differ(_bot.get(r.pi), r);
    // A song in a stretch of the bot that the bot does not name does not come in.
    if (_sums.length && incoming && incoming.length) incoming = incoming.filter((r) => {
      if (!r || _isBot(r) || typeof r.l !== "number" || _bot.has(r.pi) || !_sums.some((m) => r.l >= m.from && r.l <= m.to)) return true;
      if (!_differSaid.has(r.pi)) { _differSaid.add(r.pi);
        _say(r.pi + " at l=" + r.l + " (" + (r.songKey || "no song") + ", from " + (r.src || "unknown") + ") is not in the bot's summaries for that stretch — it is not taken into song history"); }
      return false;
    });
    const before = new Set(_entries.map((e) => e && e.pi));
    let unique = _entries.length;
    for (const e of (incoming || [])) if (e && e.pi && !before.has(e.pi)) { before.add(e.pi); unique++; }
    // Other ways to make rows know no votes. Without this, the votes disappear each time old events are forgotten.
    const _had = Object.create(null);
    for (const e of _entries) if (e && e.pi && e.counts) _had[e.pi] = e.counts;
    _entries = merge(_entries, incoming, incomingWins, _max());
    _wrote = true;
    const _final = Object.assign(Object.create(null), _had, finals || {});
    for (const e of (incoming || [])) if (e && e.pi && e.counts) _final[e.pi] = e.counts;
    for (let i = 0; i < _entries.length; i++) {
      const e = _entries[i];
      if (e && !e.counts && _final[e.pi]) _entries[i] = Object.assign({}, e, { counts: _final[e.pi] });
    }
    for (let i = 0; i < _entries.length; i++) {
      const e = _entries[i];
      if (!e || !e.pi || _isBot(e)) continue;
      // The end of a song is seen by the stretch after it, often without a row for the song. So ended goes by play.
      const v = (ended && Object.prototype.hasOwnProperty.call(ended, e.pi)) ? ended[e.pi] : (e.cutShortBy !== undefined ? e.cutShortBy : _hadEnd[e.pi]);
      if (v !== undefined && e.cutShortBy !== v) _entries[i] = Object.assign({}, e, { cutShortBy: v });
    }
    for (let i = 0; i < _entries.length; i++) {
      const e = _entries[i];
      if (!e || !e.pi || _isBot(e)) continue;
      // null means: the calculation saw no reason, so the old one goes. Not there means: it did not see the end.
      const v = (reasons && Object.prototype.hasOwnProperty.call(reasons, e.pi)) ? reasons[e.pi] : (e.endedBy !== undefined ? e.endedBy : _hadWhy[e.pi]);
      if (v === null && e.endedBy !== undefined) { const c = Object.assign({}, e); delete c.endedBy; _entries[i] = c; }
      else if (typeof v === "string" && e.endedBy !== v) _entries[i] = Object.assign({}, e, { endedBy: v });
    }
    for (let i = 0; i < _entries.length; i++) {
      const e = _entries[i];
      if (!e || !e.pi || e.endedAt !== undefined || _isBot(e)) continue;
      const v = _seenEnds.has(e.pi) ? _seenEnds.get(e.pi) : _hadAt[e.pi];
      if (v !== undefined) _entries[i] = Object.assign({}, e, { endedAt: v });
    }
    if (unique > _max() && _entries.length && typeof _entries[0].l === "number") _clipBelow(_entries[0].l);
  }
  // The server time of the one event that ended the song. No answer of the calculation means no end: never guess.
  function _endsIn(list, accepted) {
    const out = Object.create(null);
    if (!Array.isArray(accepted) || !accepted.length) return out;
    const acc = new Set(accepted.map(String));
    for (const e of (list || [])) {
      const t = e && (e.type || (e.content && e.content.t));
      if (!_ADVANCES[t] || !acc.has(_idOf(e))) continue;
      const p = e.content && e.content.p;
      if (typeof p === "string" && p && typeof e.ts === "number" && e.ts > 0) out[p] = e.ts;
    }
    return out;
  }
  function _endsOnto(ends) {
    if (!ends) return;
    for (const pi of Object.keys(ends)) { _seenEnds.delete(pi); _seenEnds.set(pi, ends[pi]); }
    while (_seenEnds.size > MAX) _seenEnds.delete(_seenEnds.keys().next().value);
    for (let i = 0; i < _entries.length; i++) {
      const e = _entries[i];
      if (e && e.pi && !_isBot(e) && Object.prototype.hasOwnProperty.call(ends, e.pi) && e.endedAt !== ends[e.pi]) { _entries[i] = Object.assign({}, e, { endedAt: ends[e.pi] }); _wrote = true; }
    }
  }
  const _FIELDS = [["songKey", (r) => r.songKey], ["DJ", (r) => r.dj], ["start", (r) => r.at], ["end", (r) => r.endedAt],
    ["votes", (r) => (r.counts ? r.counts.votes : undefined)], ["saves", (r) => (r.counts ? r.counts.saves : undefined)],
    ["ending", (r) => r.cutShortBy], ["reason", (r) => r.endedBy]];
  // Only compare what both rows know. Said once for each song.
  function _differ(bot, mine) {
    if (!bot || !mine || _differSaid.has(bot.pi)) return false;
    const diffs = [];
    for (const [name, get] of _FIELDS) {
      const b = get(bot), m = get(mine);
      if (b === undefined || m === undefined || b === null || m === null) continue;
      if (b !== m) diffs.push(name + " " + b + " (this device: " + m + ")");
    }
    if (!diffs.length) return false;
    _differSaid.add(bot.pi);
    _say("the bot's summary n=" + bot.sum + " says " + bot.pi + " at l=" + bot.l + ": " + diffs.join(", ") + "; this device's row came from " +
      (mine.src || "unknown") + " — the bot's row is kept");
    return true;
  }

  // --- Block-040  When songs were added, and the holes
  // For the rule about playing the same song again. It asks who added a song when, by position and not by a clock.
  function _isAdd(e) {
    const t = e && (e.type || (e.content && e.content.t));
    return (t === "ddjp.dj.declare" || t === "ddjp.dj.join") && e.content && typeof e.content.v === "string" && !!e.content.v;
  }
  function _noteAdd(user, songKey, ts, l) {
    if (!user || !songKey || typeof ts !== "number") return;
    const k = user + "\u0000" + songKey;
    const list = _added[k] || (_added[k] = []);
    if (list.indexOf(ts) < 0) { list.push(ts); list.sort((a, b) => a - b); }
    if (list.length > 4) list.splice(0, list.length - 4);
    if (typeof l === "number") { const pl = _addedL[k] || (_addedL[k] = []); if (pl.indexOf(l) < 0) { pl.push(l); pl.sort((a, b) => a - b); } if (pl.length > 4) pl.splice(0, pl.length - 4); }
  }
  function addedAtL(user, songKey, beforeL) {
    const list = _addedL[user + "\u0000" + songKey];
    if (!list || !list.length) return null;
    for (let i = list.length - 1; i >= 0; i--) if (typeof beforeL !== "number" || list[i] <= beforeL) return list[i];
    return null;
  }
  // Whoever is about to forget events must hand them here first.
  function noteAdds(events, isLegal) {
    let n = 0;
    for (const e of (Array.isArray(events) ? events : [])) {
      if (!_isAdd(e)) continue;
      if (typeof isLegal === "function" && isLegal(e.eventId || e.event_id) === false) continue;
      _noteAdd(e.sender, e.content.v, e.ts, e.l); n++;
    }
    return n;
  }
  function addedAt(user, songKey, beforeTs) {
    const list = _added[user + "\u0000" + songKey];
    if (!list || !list.length) return null;
    for (let i = list.length - 1; i >= 0; i--) if (typeof beforeTs !== "number" || list[i] <= beforeTs) return list[i];
    return null;
  }
  function _retain(state) {
    if (!state || !Array.isArray(state.rotation)) return;
    const keep = new Set();
    for (const r of state.rotation) for (const s of (r && r.pending) || []) if (s && s.songKey) keep.add(r.user + "\u0000" + s.songKey);
    const np = state.nowPlaying;
    if (np && np.dj && np.song && np.song.songKey) keep.add(np.dj + "\u0000" + np.song.songKey);
    for (const k of Object.keys(_added)) if (!keep.has(k)) delete _added[k];
    for (const k of Object.keys(_addedL)) if (!keep.has(k)) delete _addedL[k];
    _retainKeep = keep;
  }
  function holes() {
    const out = [];
    // Nothing older than the window is a hole.
    if (windowFrom() !== null) return out;
    if (_sums.length && _countMet()) return out;
    let at = 0;
    for (const r of _spans()) { if (r[0] > at) out.push([at, r[0] - 1]); at = r[1] + 1; }
    return out;
  }

  // Connecting again happens at every rank change. It may not close a table that is open: only opening a room opens
  // it.
  function attach(env) { _env = Object.assign({}, _env, env || {}); if (env && env.awaitOpen && _openedEpoch !== _epoch) _opened = false; }

  // --- Block-041  From events to rows
  // A play does not say which song it was: that is whatever was next in the DJ's queue. So rows come from running the
  // room's own calculation over a stretch of events.
  // Rules:    Rule-046  A stretch needs the state of the save point before it
  function foldRange(events, seed) {
    try {
      const st = StateDeriver.derive(Array.isArray(events) ? events : [], seed);
      return Array.isArray(st.history) ? st.history.slice() : [];
    } catch (e) { return []; }
  }

  function merge(existing, incoming, incomingWins, cap) {
    const byPi = Object.create(null);
    const out = [];
    for (const list of (incomingWins ? [incoming || [], existing || []] : [existing || [], incoming || []])) {
      for (const e of list) {
        if (!e || !e.pi) continue;
        if (byPi[e.pi] !== undefined) {
          const i = byPi[e.pi], cur = out[i];
          if (_isBot(e) && (!_isBot(cur) || (e.sum || 0) > (cur.sum || 0))) out[i] = e;
          continue;
        }
        byPi[e.pi] = out.length;
        out.push(e);
      }
    }
    // By position, and never by time: every server has its own clock.
    out.sort((a, b) => {
      const la = (typeof a.l === "number") ? a.l : (a.at || 0);
      const lb = (typeof b.l === "number") ? b.l : (b.at || 0);
      if (la !== lb) return la - lb;
      return String(a.pi) < String(b.pi) ? -1 : (String(a.pi) > String(b.pi) ? 1 : 0);
    });
    const k = (Number.isSafeInteger(cap) && cap >= 1 && cap <= MAX) ? cap : MAX;
    if (out.length > k) return out.slice(out.length - k);
    return out;
  }

  // Compare the IDs like this, and not as words in a language. Everyone must get the same order, also with capitals.
  function _roomOrder(a, b) {
    if (a.l !== b.l) return a.l - b.l;
    const x = String((a && (a.eventId || a.event_id)) || ""), y = String((b && (b.eventId || b.event_id)) || "");
    return x < y ? -1 : (x > y ? 1 : 0);
  }
  function ingest(events, seed, opts) {
    // Before the tab is live, early events are still missing, and the rows would hold the wrong songs.
    if (opts && (opts.src === "trim" || opts.src === "settle") && typeof _env.settled === "function") { let _s = true; try { _s = _env.settled() !== false; } catch (e) { _s = true; }
      if (!_s) return { added: 0, total: _entries.length, deferred: "not-settled" }; }
    // What the engine forgets comes in the order of arrival. So sort first.
    let list = Array.isArray(events) ? events.slice().sort(_roomOrder) : [];
    if (!list.length) return { added: 0, total: _entries.length };
    let _st = null;
    if (opts && opts.settle && opts.settle.seed && typeof opts.settle.seed === "object") {
      const at = opts.settle.at;
      _st = _settleOnce(typeof at === "number" ? list.filter((e) => e && typeof e.l === "number" && e.l <= at) : list, seed, opts.settle.seed, at);
      if (_st.dropped.length) { const gone = new Set(_st.dropped.map((d) => d.pi)); list = list.filter((e) => !gone.has(_idOf(e))); }
    }
    const before = _entries.length;
    const posOf = Object.create(null);
    for (const e of list) {
      const id = e && (e.eventId || e.event_id);
      if (id && typeof e.l === "number") posOf[id] = e.l;
    }
    const stamp = _floorSig();
    let both = null;
    try { both = StateDeriver.deriveBoth(list, seed); } catch (e) { both = null; }
    const rows = (both && both.state && Array.isArray(both.state.history)) ? both.state.history.slice() : foldRange(list, seed);
    const folded = rows.map((h) => {
      if (!h) return h;
      const withPos = (posOf[h.pi] !== undefined) ? Object.assign({}, h, { l: posOf[h.pi] }) : Object.assign({}, h);
      withPos.floorSig = stamp;
      withPos.src = (opts && opts.src) || "fold";
      return withPos;
    });
    // Only for songs that ended. The votes of the song that plays still change.
    const live = both && both.state && both.state.nowPlaying ? both.state.nowPlaying.pi : null;
    const cs = (both && both.state && both.state.counts) || {};
    const _finals = Object.create(null);
    for (const pi of Object.keys(cs)) if (pi !== live) _finals[pi] = { votes: cs[pi].votes || 0, saves: cs[pi].saves || 0 };
    const acc = (both && Array.isArray(both.accepted)) ? new Set(both.accepted) : null;
    const _addsFrom = (opts && opts.retain) || !_retainKeep ? list : list.filter((e) => _isAdd(e) && _retainKeep.has(e.sender + "\u0000" + e.content.v));
    noteAdds(_addsFrom, acc ? (id) => acc.has(id) : null);
    const lo = (opts && typeof opts.from === "number") ? opts.from
      : list.reduce((m, e) => (typeof e.l === "number" && (m === null || e.l < m)) ? e.l : m, null);
    const hi = (opts && typeof opts.to === "number") ? opts.to
      : list.reduce((m, e) => (typeof e.l === "number" && (m === null || e.l > m)) ? e.l : m, null);
    _cover(lo, hi);
    const removed = [];
    // Two plays can have the same position, and the room picks one. The row of the other one leaves again.
    if (opts && opts.src === "refresh" && both && both.state && typeof lo === "number" && typeof hi === "number") {
      const keep = new Set(folded.map((r) => r && r.pi));
      for (const r of _entries) if (r && r.src === "refresh" && typeof r.l === "number" && r.l >= lo && r.l <= hi && !keep.has(r.pi)) removed.push(r);
      if (removed.length) _entries = _entries.filter((r) => removed.indexOf(r) < 0);
    }
    // The save point can have chosen another play than we did. Then our rows of the other one leave too.
    if (opts && (opts.src === "trim" || opts.src === "settle") && _st && _st.dropped.length && both && both.state && typeof lo === "number" && typeof hi === "number") {
      const keep = new Set(folded.map((r) => r && r.pi)), n0 = removed.length;
      for (const r of _entries) if (r && (r.src === "refresh" || r.src === "trim" || r.src === "settle") && typeof r.l === "number" && r.l >= lo && r.l <= hi && !keep.has(r.pi)) removed.push(r);
      if (removed.length > n0) _entries = _entries.filter((r) => removed.indexOf(r) < 0);
    }
    if (!(opts && opts.src === "verify")) _dropKeysChangedBy(folded);
    if (!_restoredOnce) for (const r of folded) if (r && typeof r.l === "number") _touchedBeforeRestore.push(r.l);
    _mergeIn(folded, _finals, true, both && both.state ? both.state.cutShortBy : null, both && both.state ? both.state.endedBy : null);
    _endsOnto(_endsIn(list, both && both.accepted));
    if (opts && opts.retain && both && both.state) _retain(both.state);
    const _uncounted = new Set(_st ? _st.dropped.map((d) => d.pi) : []);
    return { added: _entries.length - before, total: _entries.length, settled: (_st && _st.dropped.length) ? { at: opts.settle.at, dropped: _st.dropped.slice() } : null,
      removed: removed.map((r) => ({ pi: r.pi, l: r.l, samePos: folded.some((f) => f && f.l === r.l), settledAt: _uncounted.has(r.pi) ? opts.settle.at : null })) };
  }

  function refresh(seed) {
    if (typeof _env.settled === "function") { let _s = true; try { _s = _env.settled() !== false; } catch (e) { _s = true; }
      if (!_s) return { added: 0, total: _entries.length, deferred: "not-settled" }; }
    if (!_opened) return { added: 0, total: _entries.length, deferred: "not-opened" };
    let log = _env.log() || [];
    if (!log.length) return { added: 0, total: _entries.length };
    const isSegment = _looksLikeSegment(log);
    let _cutFrom = null;
    let _whole = true; try { _whole = (typeof _env.heldComplete === "function") ? _env.heldComplete() !== false : true; } catch (e) { _whole = true; }
    // Not the whole log? Then only use what is above the save point, together with its state.
    if (seed === undefined && (isSegment || !_whole) && typeof _env.cut === "function") {
      let c = null; try { c = _env.cut(); } catch (e) { c = null; }
      if (typeof c === "number" && log.some((e) => typeof e.l === "number" && e.l <= c)) { log = log.filter((e) => typeof e.l === "number" && e.l > c); _cutFrom = c + 1; }
      if (!log.length) return { added: 0, total: _entries.length };
    }
    const s = (seed !== undefined) ? seed : ((isSegment || _cutFrom !== null) ? _floorSeed() : undefined);
    if ((isSegment || _cutFrom !== null) && s === undefined) {
      return { added: 0, total: _entries.length, refused: "segment-without-seed" };
    }
    // From just above the save point, not from the first event. Else a small hole stays, and nobody can tell if a song
    // was
    // played.
    let from;
    try { const h = (typeof _env.heldFrom === "function") ? _env.heldFrom() : null; const f0 = log[0] && log[0].l;
          if (typeof h === "number") from = (typeof f0 === "number") ? Math.min(h, f0) : h; } catch (e) { from = undefined; }
    if (_cutFrom !== null) from = _cutFrom;
    let settle = null;
    if (s === undefined && _cutFrom === null && typeof _env.cut === "function") {
      let c = null; try { c = _env.cut(); } catch (e) { c = null; }
      const fs = (typeof c === "number") ? _floorSeed() : undefined;
      if (typeof c === "number" && fs && typeof fs === "object" && log.some((e) => typeof e.l === "number" && e.l <= c)) settle = { at: c, seed: fs };
    }
    const o = (typeof from === "number") ? { retain: true, from: from, src: "refresh" } : { retain: true, src: "refresh" };
    if (settle) o.settle = settle;
    return ingest(log, s, o);
  }

  function _floorSeed() {
    if (typeof _env.seed === "function") { try { return _env.seed(); } catch (e) {} }
    return undefined;
  }

  // In a log from the start of the room, the first play follows nothing.
  function _looksLikeSegment(log) {
    for (const e of log) {
      if (!e || !e.content) continue;
      const t = e.type || e.content.t;
      if (t === "ddjp.dj.play" || t === "ddjp.dj.skip" || t === "ddjp.media.skip") {
        return !!e.content.p;
      }
    }
    return false;
  }

  // --- Block-042  Read older songs
  // Newest first, from save point to save point, and no deeper than the songs we still miss. What has no start to
  // calculate from stays a hole.
  // Rules:    Rule-046  A stretch needs the state of the save point before it
  //           Rule-015  Claim only what was really read
  //           Rule-079  Say "read everything" only when it is true
  async function backfill(fromL, seed, toL) {
    if (typeof _env.pageRange !== "function") return { ok: false, reason: "no-pager" };
    const _sp0 = _spans();
    let ceiling = _sp0.length ? _sp0[0][0] : ((typeof toL === "number") ? toL : null);
    if (ceiling === null) return { ok: false, reason: "nothing-read-yet" };
    if (fromL >= ceiling) return { ok: true, added: 0, reason: "already-covered" };
    let events = null;
    const ep = _epoch;   // look at it after every wait: another room can be open by then
    if (seed === undefined) {
      const n0 = _entries.length;
      let hi = ceiling - 1;
      while (hi >= fromL && !_full() && hi - fromL + 1 > Math.max(1, _max() - _rowsAbove(hi))) {
        const st = await _stepDown(fromL, hi, ep);
        if (st && st.reset) return { ok: false, reason: "reset" };
        if (!st || st.whole) break;
        hi = st.next;
      }
      if (_full()) { const sp = _spans(); return { ok: true, added: Math.max(0, _entries.length - n0), total: _entries.length, reachedFrom: sp.length ? sp[0][0] : null, window: windowFrom() }; }
      { const sp = _spans(); ceiling = sp.length ? sp[0][0] : ceiling; }
      if (fromL >= ceiling) return { ok: true, added: Math.max(0, _entries.length - n0), total: _entries.length, reachedFrom: ceiling };
    }
    try { events = await _env.pageRange(fromL, ceiling); }
    catch (e) { return { ok: false, reason: "page-threw" }; }
    if (ep !== _epoch) return { ok: false, reason: "reset" };
    if (!Array.isArray(events) || !events.length) return { ok: false, reason: "page-empty" };
    // The download can stop earlier. Only claim what it really reached.
    const reached = (typeof events.reachedFrom === "number") ? Math.max(fromL, events.reachedFrom) : fromL;
    const _within = events.filter((e) => typeof e.l === "number" && e.l >= reached);
    let _added = 0, _r = null;
    for (const sg of _segments(_within, _anchorsIn(_within), seed)) {
      _r = ingest(sg.seg, sg.seed, { from: Math.max(reached, sg.lo + 1), to: Math.min(ceiling, sg.hi), src: "backfill",
        settle: sg.next ? { at: sg.next.l, seed: sg.next.seed } : undefined }); _added += (_r && _r.added) || 0; }
    const r = { added: _added, total: _entries.length };
    return { ok: true, added: r.added, total: r.total, reachedFrom: reached };
  }
  async function _fillHole(a, b, tries, ep) {
    let filled = 0;
    let from = a, events = null, anchor = null, reachedStart = false;
    for (let t = 0; t < tries; t++) {
      // One more than the hole: the save point that closes it stands just above it.
      try { events = await _env.pageRange(from, b + 1); } catch (e) { events = null; }
      if (ep !== _epoch) return { reset: true, filled: filled };
      if (!Array.isArray(events)) break;
      const reach = (typeof events.reachedFrom === "number") ? events.reachedFrom : from;
      reachedStart = (from <= 0 && reach <= 0);
      const anchors = events.map((e) => (typeof _env.anchorOf === "function") ? _env.anchorOf(e) : null)
        .filter((x) => x && typeof x.l === "number" && x.l < a);
      if (anchors.length) { anchor = anchors.sort((x, y) => y.l - x.l)[0]; break; }
      if (reachedStart || reach > from) break;
      // No save point yet, so read further down.
      from = Math.max(0, a - (b - a + 1) * Math.pow(2, t + 1));
    }
    if (!Array.isArray(events)) return { filled: filled };
    const base = anchor ? anchor : (reachedStart ? { l: -1, seed: undefined } : null);
    const inner = events.map((e) => ({ e, an: (typeof _env.anchorOf === "function") ? _env.anchorOf(e) : null }))
      .filter((x) => x.an && typeof x.an.l === "number" && x.an.l >= a && x.an.l <= b).map((x) => x.an)
      .sort((x, y) => x.l - y.l);
    const cuts = (base ? [base] : []).concat(inner);
    for (let i = 0; i < cuts.length; i++) {
      const lo = cuts[i].l, hi = (i + 1 < cuts.length) ? cuts[i + 1].l : b;
      const seg = events.filter((e) => typeof e.l === "number" && e.l > lo && e.l <= hi);
      if (!seg.length) continue;
      ingest(seg, cuts[i].seed, { from: Math.max(a, lo + 1), to: hi, src: "gaps", settle: (i + 1 < cuts.length) ? { at: cuts[i + 1].l, seed: cuts[i + 1].seed } : undefined });
      filled++;
    }
    // Read completely, so positions without a song are known too.
    if (base) _cover(a, b);
    return { filled: filled };
  }
  // Reads the part just under hi. Twice as much, only when there is no save point in it.
  async function _stepDown(a, hi, ep) {
    let span = Math.max(1, _max() - _rowsAbove(hi));
    for (;;) {
      if (hi - a + 1 <= span) return { whole: true };
      const from = hi + 1 - span;
      let events = null;
      try { events = await _env.pageRange(from, hi + 1); } catch (e) { events = null; }
      if (ep !== _epoch) return { reset: true };
      if (!Array.isArray(events)) return null;
      const an = events.map((e) => (typeof _env.anchorOf === "function") ? _env.anchorOf(e) : null)
        .filter((x) => x && typeof x.l === "number" && x.l >= from - 1 && x.l < hi).sort((x, y) => x.l - y.l);
      if (!an.length) { span *= 2; continue; }
      let filled = 0;
      for (let i = 0; i < an.length; i++) {
        const lo = an[i].l, top = (i + 1 < an.length) ? an[i + 1].l : hi;
        const seg = events.filter((e) => typeof e.l === "number" && e.l > lo && e.l <= top);
        if (!seg.length) continue;
        ingest(seg, an[i].seed, { from: lo + 1, to: top, src: "gaps", settle: (i + 1 < an.length) ? { at: an[i + 1].l, seed: an[i + 1].seed } : undefined });
        filled++;
      }
      _cover(an[0].l + 1, hi);
      return { filled: filled, next: an[0].l };
    }
  }
  // Reads the first position from the room itself, when only a summary of the bot has it.
  async function confirmStart() {
    if (typeof _env.pageRange !== "function" || !(_ranges.length && _ranges[0][0] === 1)) return { ok: false, reason: "not-needed" };
    const r = await _fillHole(0, 0, 6, _epoch);
    return { ok: !r.reset, complete: _ranges.length === 1 && _ranges[0][0] <= 0 };
  }
  async function fillGaps(maxTries) {
    if (typeof _env.pageRange !== "function") return { ok: false, reason: "no-pager", filled: 0 };
    const tries = (typeof maxTries === "number") ? maxTries : 6;
    let filled = 0;
    const ep = _epoch;
    for (const [a, b] of holes().reverse()) {
      let hi = b;
      while (hi >= a && !_full()) {
        if (hi - a + 1 <= Math.max(1, _max() - _rowsAbove(hi))) { const r = await _fillHole(a, hi, tries, ep); filled += r.filled; if (r.reset) return { ok: false, reason: "reset", filled: filled }; break; }
        const st = await _stepDown(a, hi, ep);
        if (st && st.reset) return { ok: false, reason: "reset", filled: filled };
        if (!st) break;
        if (st.whole) { const r = await _fillHole(a, hi, tries, ep); filled += r.filled; if (r.reset) return { ok: false, reason: "reset", filled: filled }; break; }
        filled += st.filled; hi = st.next;
      }
      if (_full()) break;
    }
    return { ok: true, filled: filled, holes: holes().length };
  }

  // --- Block-043  Read the list, and another save point
  // When the room follows another save point, what we worked out above it no longer counts.

  // Newest first. The screen makes "5 minutes ago" from it.
  function recent(limit) {
    const out = _entries.slice().reverse();
    if (typeof limit === "number" && limit >= 0 && out.length > limit) return out.slice(0, limit);
    return out;
  }
  function count() { return _entries.length; }

  function _floorSig() {
    try {
      if (typeof Floor !== "undefined" && Floor.current && Floor.sigOf) {
        const f = Floor.current();
        return f ? Floor.sigOf(f) : null;
      }
    } catch (e) {}
    return null;
  }

  let _coverageSig = null;
  function reconcileFloor(sig, floorL) {
    const before = _entries.length;
    if (typeof sig !== "string" && sig !== null) return { dropped: 0, reason: "no-signature" };
    const cut = (typeof floorL === "number") ? floorL : null;
    // Rows above the new save point were made under the old one. They go, and are read again. Never guess them: that is
    // worse than a hole.
    _entries = _entries.filter((e) => {
      if (!e) return false;
      if (_isBot(e)) return true;
      if (e.floorSig === sig) return true;
      if (e.floorSig === undefined) return true;
      if (cut !== null && typeof e.l === "number" && e.l <= cut) return true;
      return false;
    });
    _wrote = true;
    const dropped = before - _entries.length;
    // Also when no row went: what we read there was worked out with the old one.
    if (cut !== null && (dropped > 0 || _coverageSig !== sig)) {
      _ranges = _ranges.filter((r) => r[0] <= cut).map((r) => [r[0], Math.min(r[1], cut)]);
      for (const k of Object.keys(_verified)) if (_verified[k].hi > cut) delete _verified[k];
    }
    _coverageSig = sig;
    return { dropped: dropped, remaining: _entries.length, sig: sig, cut: cut };
  }

  // Only tests use this and backing. A row must have a save point that covers it, or events that we still hold.
  function unbackedRows(heldFrom, floorL) {
    const held = (typeof heldFrom === "number") ? heldFrom : null;
    const cut = (typeof floorL === "number") ? floorL : null;
    const bad = [];
    for (const e of _entries) {
      if (!e || typeof e.l !== "number") continue;
      const byCheckpoint = cut !== null && e.l <= cut;
      const byEvents = held !== null && e.l >= held;
      if (!byCheckpoint && !byEvents) bad.push({ pi: e.pi, l: e.l });
    }
    return bad;
  }
  function backing(heldFrom, floorL) {
    const bad = unbackedRows(heldFrom, floorL);
    return { ok: bad.length === 0, unbacked: bad.length, rows: bad.slice(0, 10) };
  }

  // What goes on this device. restore, further on, reads it back.
  function snapshot() {
    const c = coverage();
    const adds = {};
    for (const k of Object.keys(_added)) adds[k] = _added[k].slice();
    const addsL = {};
    for (const k of Object.keys(_addedL)) addsL[k] = _addedL[k].slice();
    return { v: 2, rows: _entries.slice(), ranges: _ranges.map((r) => r.slice()), adds: adds, addsL: addsL,
             fromL: c.fromL, toL: c.toL, complete: c.complete, verified: Object.assign({}, _verified), origin: _origin ? Object.assign({}, _origin) : null,
             sums: _sums.map((x) => Object.assign({}, x)) };
  }

  // --- Block-044  Calculate between two save points
  // The one way to work out such a stretch. Checking, rebuilding and the audit all use it, so they always agree. Two
  // plays can have the same position, and the save point counted the one that its maker heard. A tab that has both must not
  // choose for itself, or every device shows another history. Decided by the owner.
  const _ADVANCES = { "ddjp.dj.play": 1, "ddjp.dj.skip": 1, "ddjp.media.skip": 1 };
  const SETTLE_MAX = 8;   // more would take too many tries
  const _idOf = (e) => String((e && (e.eventId || e.event_id)) || "");
  const _ordered = (list) => list.slice().sort(_roomOrder);
  function _headOf(list, seed) {
    try { const st = StateDeriver.derive(_ordered(list), seed); return (st && st.nowPlaying) ? st.nowPlaying.pi : null; } catch (e) { return undefined; }
  }
  // Leaves out as few plays with the same position as needed, until the stretch ends with the song of the save point.
  function _settle(seg, aSeed, bSeed) {
    const out = { seg: seg, dropped: [], unsettled: false };
    if (!Array.isArray(seg) || !seg.length || !bSeed || typeof bSeed !== "object") return out;
    const want = (bSeed.nowPlaying && bSeed.nowPlaying.pi) ? bSeed.nowPlaying.pi : null;
    const head = _headOf(seg, aSeed);
    if (head === undefined || head === want) return out;
    const byL = new Map();
    for (const e of seg) {
      const t = e && (e.type || (e.content && e.content.t));
      if (!_ADVANCES[t] || typeof e.l !== "number") continue;
      if (!byL.has(e.l)) byL.set(e.l, []);
      byL.get(e.l).push(e);
    }
    const cand = _ordered([].concat(...Array.from(byL.values()).filter((g) => g.length > 1)));
    if (!cand.length || cand.length > SETTLE_MAX) return Object.assign(out, { unsettled: true, head: head, want: want });
    const pick = (k, from, acc) => {
      if (acc.length === k) { const drop = new Set(acc); const rest = seg.filter((e) => !drop.has(e)); return _headOf(rest, aSeed) === want ? { rest: rest, acc: acc.slice() } : null; }
      for (let i = from; i < cand.length; i++) { acc.push(cand[i]); const r = pick(k, i + 1, acc); acc.pop(); if (r) return r; }
      return null;
    };
    for (let k = 1; k <= cand.length; k++) {
      const r = pick(k, 0, []);
      if (r) return { seg: r.rest, dropped: r.acc.map((e) => ({ pi: _idOf(e), l: e.l })), unsettled: false, head: head, want: want };
    }
    return Object.assign(out, { unsettled: true, head: head, want: want });
  }
  let _settleMemo = null;
  // The live log asks this at every song, so the last answer is kept.
  function _settleOnce(closed, aSeed, bSeed, at) {
    const np = (x) => (x && x.nowPlaying && x.nowPlaying.pi) || "";
    const key = [_epoch, at, closed.length, closed.length ? _idOf(closed[0]) : "", closed.length ? _idOf(closed[closed.length - 1]) : "",
      aSeed ? np(aSeed) + "/" + aSeed.tick : "start", np(bSeed) + "/" + bSeed.tick].join("|");
    if (_settleMemo && _settleMemo.key === key) {
      const gone = new Set(_settleMemo.dropped.map((d) => d.pi));
      return { seg: closed.filter((e) => !gone.has(_idOf(e))), dropped: _settleMemo.dropped.slice(), unsettled: _settleMemo.unsettled };
    }
    const r = _settle(closed, aSeed, bSeed);
    _settleMemo = { key: key, dropped: r.dropped.slice(), unsettled: r.unsettled };
    return r;
  }
  function _segmentRows(seg, aSeed, bSeed, prevByPi) {
    const _st = _settle(seg, aSeed, bSeed);
    seg = _st.seg;
    const posOf = Object.create(null); for (const e of seg) if (e && e.eventId) posOf[e.eventId] = e.l;
    let st = null, acc = null; try { const b = StateDeriver.deriveBoth ? StateDeriver.deriveBoth(seg, aSeed) : null; st = (b && b.state) ? b.state : StateDeriver.derive(seg, aSeed); acc = (b && b.accepted) || null; } catch (e) { st = null; }
    if (!st) return null;
    const cs = st.counts || {}, live = st.nowPlaying ? st.nowPlaying.pi : null;
    const lOf = (pi, d) => (posOf[pi] !== undefined) ? posOf[pi] : ((prevByPi && prevByPi.get(pi) && typeof prevByPi.get(pi).l === "number") ? prevByPi.get(pi).l : d);
    const rows = (st.history || []).filter((h) => h && h.pi).map((h) => Object.assign({}, h, { l: lOf(h.pi, h.l),
      counts: (h.pi !== live && cs[h.pi]) ? { votes: cs[h.pi].votes || 0, saves: cs[h.pi].saves || 0 } : h.counts }));
    // The song that plays over the save point. When the calculation misses it, take it from the save point itself.
    const banked = bSeed && bSeed.nowPlaying && bSeed.nowPlaying.pi ? bSeed.nowPlaying : null;
    if (banked && !rows.some((r) => r.pi === banked.pi)) {
      const old = prevByPi ? prevByPi.get(banked.pi) : null;
      rows.push(Object.assign({}, old || {}, { pi: banked.pi, songKey: (banked.song || {}).songKey || null, dj: banked.dj || null,
        at: (typeof banked.startedAt === "number") ? banked.startedAt : ((old && old.at) || null), l: lOf(banked.pi, null), src: "floor" }));
    }
    return { rows: rows, live: live, banked: banked ? banked.pi : null, settled: _st, ends: _endsIn(seg, acc), ended: st.cutShortBy || null, reasons: st.endedBy || null };
  }
  const _k3 = (r) => [r.pi, r.songKey].join("|");
  function _anchorsIn(events, given) {
    const list = Array.isArray(given) ? given : ((typeof _env.anchorOf === "function") ? (events || []).map((e) => { try { return _env.anchorOf(e); } catch (x) { return null; } }) : []);
    const byL = new Map();
    for (const a of list) if (a && typeof a.l === "number" && a.seed) byL.set(a.l, a);
    return Array.from(byL.values()).sort((x, y) => x.l - y.l);
  }
  function _segments(events, anchors, baseSeed) {
    const ev = (events || []).filter((e) => e && typeof e.l === "number" && !(e.type === "ddjp.checkpoint")).slice()
      .sort(_roomOrder);
    const cuts = (baseSeed === null) ? (anchors || []).slice() : [{ l: -Infinity, seed: baseSeed }].concat(anchors || []);
    const out = [];
    for (let i = 0; i < cuts.length; i++) {
      const lo = cuts[i].l, hi = (i + 1 < cuts.length) ? cuts[i + 1].l : Infinity;
      out.push({ lo: lo, hi: hi, seed: cuts[i].seed, next: (i + 1 < cuts.length) ? cuts[i + 1] : null, seg: ev.filter((e) => e.l > lo && e.l <= hi) });
    }
    return out;
  }
  function deriveAnchored(events, anchors, o) {
    const all = (events || []).filter((e) => e && typeof e.l === "number");
    const posOf = Object.create(null); for (const e of all) if (e.eventId) posOf[e.eventId] = e.l;
    const rows = new Map(), floorChecks = [], settled = [], ended = Object.create(null), reasons = Object.create(null);
    const ends = Object.create(null);
    const _an = _anchorsIn(all, anchors);
    for (const sg of _segments(all, _an, (o && o.fromAnchor) ? null : undefined)) {
      const r = _segmentRows(sg.seg, sg.seed, sg.next ? sg.next.seed : null, rows);
      if (!r) continue;
      if (r.ended) Object.assign(ended, r.ended);
      if (r.reasons) Object.assign(reasons, r.reasons);
      if (r.ends) Object.assign(ends, r.ends);
      for (const row of r.rows) if (!rows.has(row.pi) || row.src !== "floor") rows.set(row.pi, Object.assign({}, row, { l: posOf[row.pi] !== undefined ? posOf[row.pi] : row.l }));
      if (sg.next) floorChecks.push({ floorL: sg.next.l, segmentHead: r.live, floorHead: (sg.next.seed && sg.next.seed.nowPlaying) ? sg.next.seed.nowPlaying.pi : null });
      if (sg.next && r.settled && r.settled.dropped.length) settled.push({ floorL: sg.next.l, dropped: r.settled.dropped.slice(), kept: r.settled.want });
    }
    // A song ends in the next stretch. So the endings are put on the rows afterwards.
    for (const [pi, row] of rows) if (Object.prototype.hasOwnProperty.call(ended, pi)) rows.set(pi, Object.assign({}, row, { cutShortBy: ended[pi] }));
    for (const [pi, row] of rows) if (Object.prototype.hasOwnProperty.call(reasons, pi)) {
      const c = Object.assign({}, row); if (typeof reasons[pi] === "string") c.endedBy = reasons[pi]; else delete c.endedBy; rows.set(pi, c); }
    for (const [pi, row] of rows) if (Object.prototype.hasOwnProperty.call(ends, pi)) rows.set(pi, Object.assign({}, row, { endedAt: ends[pi] }));
    return { rows: Array.from(rows.values()).sort((a, b) => (a.l || 0) - (b.l || 0)), floorChecks: floorChecks, settled: settled };
  }
  // Only tests use this one.
  function verifyFrom(events, anchors) {
    const all = (events || []).filter((e) => e && typeof e.l === "number");
    if (!all.some((e) => e.l <= 1)) return { ok: false, reason: "did-not-reach-the-start", changed: 0 };
    const hi = all.reduce((m, e) => Math.max(m, e.l), 0);
    const truth = deriveAnchored(all, anchors).rows;
    const key = (r) => [r.pi, r.songKey, r.startedAt, r.endedAt || null].join("|");
    const before = new Set(_entries.filter((e) => e && typeof e.l === "number" && e.l <= hi).map(key));
    const after = new Set(truth.map(key));
    let changed = 0; for (const k of before) if (!after.has(k)) changed++; for (const k of after) if (!before.has(k)) changed++;
    _entries = _entries.filter((e) => !(e && typeof e.l === "number" && e.l <= hi && !_isBot(e)));
    _mergeIn(truth.map((r) => Object.assign({}, r, { src: "verify", floorSig: _floorSig() })), null, true);
    _cover(0, hi);
    return { ok: true, changed: changed, rows: truth.length };
  }

  // --- Block-045  History size and summaries of the bot
  // A summary is believed: nothing is calculated for its stretch. For each song the newest summary counts. The bridge
  // has
  // already checked who sent it.
  // Rules:    Rule-079  Say "read everything" only when it is true
  //           Rule-015  Claim only what was really read

  // Smaller: the oldest songs go now. Larger: nothing goes, and the bridge reads the songs that are missing.
  function resize() {
    const k = _max();
    let n = 0;
    if (_entries.length > k) {
      n = _entries.length - k;
      _entries = _entries.slice(n);
      _wrote = true;
      if (_entries.length && typeof _entries[0].l === "number") _clipBelow(_entries[0].l);
    }
    const lo = (_entries.length && typeof _entries[0].l === "number") ? _entries[0].l : null;
    // The size went up. The marks below our oldest row must go, because the rows they stood for are gone.
    if (lo !== null && !_full()) {
      for (const key of Object.keys(_verified)) { const v = _verified[key]; if (v && typeof v.lo === "number" && v.lo < lo) { delete _verified[key]; _wrote = true; } }
    }
    return { size: k, dropped: n };
  }
  function takeSummaries(list) {
    const ok = (s) => s && [s.n, s.from, s.to, s.count].every((v) => Number.isSafeInteger(v) && v >= 0) && s.to >= s.from && Array.isArray(s.rows);
    const xs = (Array.isArray(list) ? list : []).filter(ok).slice().sort((a, b) => (b.n - a.n) || ((b.l || 0) - (a.l || 0)));
    const out = { taken: 0, rows: 0, left: 0, differ: 0, newest: null };
    if (!xs.length) return out;
    const marks = _sums.slice();
    const byPi = new Map(_entries.map((r) => [r.pi, r]));
    const incoming = new Map(), leave = new Set();
    for (const s of xs) {
      if (marks.some((m) => m.n === s.n)) continue;
      const newerHolds = (l) => marks.some((m) => m.n > s.n && l >= m.from && l <= m.to);
      const named = new Set(s.rows.map((r) => r && r.pi));
      for (const r of s.rows) {
        if (!r || typeof r.pi !== "string" || typeof r.l !== "number" || newerHolds(r.l)) continue;
        const cur = incoming.get(r.pi) || byPi.get(r.pi);
        if (cur && _isBot(cur) && (cur.sum || 0) >= s.n) continue;
        const row = Object.assign({}, r, { src: "summary", sum: s.n });
        if (cur && !_isBot(cur) && _differ(row, cur)) out.differ++;
        incoming.set(r.pi, row); out.rows++;
      }
      // Our own rows that the summary does not name go away.
      for (const e of _entries) {
        if (!e || typeof e.l !== "number" || e.l < s.from || e.l > s.to || named.has(e.pi) || newerHolds(e.l) || leave.has(e.pi)) continue;
        if (_isBot(e) && (e.sum || 0) > s.n) continue;
        leave.add(e.pi);
        if (_isBot(e) || _differSaid.has(e.pi)) continue;
        _differSaid.add(e.pi); out.left++;
        _say(e.pi + " at l=" + e.l + " (" + (e.songKey || "no song") + ", from " + (e.src || "unknown") + ") is not in the bot's summary n=" + s.n +
          " (l=" + s.from + ".." + s.to + ") — it leaves song history");
      }
      marks.push({ n: s.n, from: s.from, to: s.to, count: s.count });
      out.taken++;
      if (!out.newest || s.to > out.newest.to || (s.to === out.newest.to && s.n > out.newest.n)) out.newest = { n: s.n, from: s.from, to: s.to, count: s.count };
    }
    if (!out.taken) return out;
    if (leave.size) _entries = _entries.filter((e) => !(e && leave.has(e.pi) && !incoming.has(e.pi)));
    _sums = marks.sort((a, b) => a.from - b.from);
    _wrote = true;
    if (incoming.size) _mergeIn(Array.from(incoming.values()), null, true);
    return out;
  }
  function summaryTop() { let n = null; for (const s of _sums) if (n === null || s.n > n) n = s.n; return n; }
  // For the tab of the bot.
  function summaries() { return _sums.map((s) => ({ n: s.n, from: s.from, to: s.to, count: s.count })); }
  function readingOf(from, to) {
    if (typeof from !== "number" || typeof to !== "number") return [];
    return _entries.filter((r) => r && typeof r.l === "number" && r.l >= from && r.l <= to).map((r) => Object.assign({}, r));
  }
  function size() { return _max(); }

  // --- Block-046  Check against the room
  // Each stretch between two save points is read from the room once, and gets a mark. So opening the same room again
  // reads nothing. Newest first.
  // Rules:    Rule-015  Claim only what was really read
  function origin() { return _origin ? Object.assign({}, _origin) : null; }
  function setOrigin(o) {
    if (!o || typeof o.l !== "number" || o.start !== true) return;
    if (!_origin) _origin = { l: 0, h: o.h || null, banked: null, start: true };
  }
  function markOpened() { _opened = true; _openedEpoch = _epoch; }
  // True when this save point belongs to the same chain. Else the bridge reads one page to find out.
  function knowsFloor(h) {
    if (typeof h !== "string" || !h) return false;
    if (_origin && _origin.h === h) return true;
    for (const k of Object.keys(_verified)) { const ab = k.slice(KEY_V.length).split(">"); if (ab[0] === h || ab[1] === h) return true; }
    return false;
  }
  // Another part changed a row, so the mark of that stretch goes and it is checked again.
  function _dropKeysChangedBy(rows) {
    const keys = Object.keys(_verified); if (!keys.length) return;
    const byPi = new Map(_entries.map((r) => [r.pi, r]));
    for (const r of rows || []) {
      if (!r || typeof r.l !== "number") continue;
      const old = byPi.get(r.pi);
      if (old && _k3(old) === _k3(r)) continue;
      if (old && _isBot(old) && !_isBot(r)) continue;
      for (const k of keys) { const v = _verified[k]; if (!v || r.l < v.lo || r.l > v.hi) continue;
        // This is the song that still plays at the end. Its row belongs to the next stretch.
        if (!old && ((v.live && r.pi === v.live) || (v.banked && r.pi === v.banked))) continue;
        delete _verified[k]; }
    }
  }
  function _cutsFrom(chain) {
    const ch = (chain || []).filter((c) => c && c.h && typeof c.l === "number" && c.seed);
    if (ch.length && ch[0].prevNull) setOrigin({ start: true, l: 0, h: ch[0].h });
    return [{ h: "start", l: -Infinity, seed: undefined }].concat(ch);
  }
  // From what this device still holds. The same calculation as the check, so the check finds nothing to correct.
  function rebuildAnchored(events, chain) {
    const ev = (events || []).filter((e) => e && typeof e.l === "number" && e.type !== "ddjp.checkpoint")
      .sort(_roomOrder);
    const cuts = _cutsFrom(chain);
    let segments = 0, added = 0;
    const w = windowFrom(), reachesFirst = !!(cuts[1] && cuts[1].prevNull);
    for (let i = 0; i < cuts.length; i++) {
      const a = cuts[i], b = (i + 1 < cuts.length) ? cuts[i + 1] : null;
      if (w !== null && b && (b.l < w || (a.h === "start" && !reachesFirst))) continue;
      // The bot tells about this one. Do not claim it from the few events that we hold.
      if (b && _sums.some((m) => m.to >= Math.max(0, a.l + 1) && m.from <= b.l)) continue;
      const seg = ev.filter((e) => e.l > a.l && (!b || e.l <= b.l)); if (!seg.length) continue;
      if (!b) { const r = ingest(seg, a.seed, { src: "cache" }); added += (r && r.added) || 0; segments++; continue; }
      const sr = _segmentRows(seg, a.seed, b.seed, new Map(_entries.map((r) => [r.pi, r]))); if (!sr) continue;
      const rows = sr.rows.map((r) => Object.assign({}, r, { src: "cache", floorSig: _floorSig() }));
      _dropKeysChangedBy(rows);
      if (!_restoredOnce) for (const r of rows) if (typeof r.l === "number") _touchedBeforeRestore.push(r.l);
      const n0 = _entries.length; _mergeIn(rows.filter((r) => r.src !== "floor"), null, true, sr.ended, sr.reasons); _mergeIn(rows.filter((r) => r.src === "floor"), null, false, sr.ended, sr.reasons); added += Math.max(0, _entries.length - n0); segments++;
      _endsOnto(sr.ends);
      _cover(Math.max(0, a.l + 1), b.l);
    }
    return { segments: segments, added: added };
  }
  async function verifyIncremental(chain, opts) {
    if (typeof _env.pageRange !== "function") return { ok: false, reason: "no-pager", pages: 0 };
    const older = (opts && typeof opts.older === "function") ? opts.older : null;
    let ch = (chain || []).filter((c) => c && c.h && typeof c.l === "number" && c.seed);
    let pages = 0, verified = 0, skipped = 0, changed = 0, walked = 0, summarised = 0;
    const ep = _epoch;
    const endedAll = Object.create(null), reasonsAll = Object.create(null);
    const endsAll = Object.create(null);
    const START = { h: "start", l: 0, seed: undefined };
    const one = async (a, b) => {
      const key = KEY_V + a.h + ">" + b.h;
      if (_verified[key]) { skipped++; return "skipped"; }
      const lo = (a.h === "start") ? 0 : a.l + 1, hi = b.l;
      if (_insideSums(lo, hi)) { summarised++; return "summarised"; }
      let events = null; try { events = await _env.pageRange(lo, hi); pages++; } catch (e) { events = null; }
      if (ep !== _epoch) return "reset";
      if (!Array.isArray(events)) return "failed";
      // We did not reach the start of the room, so this cannot be checked.
      if (a.h === "start" && !events.some((e) => typeof e.l === "number" && e.l <= 1)) return "failed";
      const seg = events.filter((e) => e && typeof e.l === "number" && e.l >= lo && e.l <= hi && e.type !== "ddjp.checkpoint")
        .sort(_roomOrder);
      const prev = new Map(_entries.map((r) => [r.pi, r]));
      const sr = _segmentRows(seg, a.seed, b.seed, prev);
      if (!sr) return "failed";
      const produced = sr.rows.map((r) => Object.assign({}, r, { src: r.src === "floor" ? "floor" : "verify", floorSig: _floorSig() }));
      const keepPi = new Set(produced.map((r) => r.pi)); if (sr.live) keepPi.add(sr.live); if (sr.banked) keepPi.add(sr.banked);
      const before = _entries.filter((r) => r && typeof r.l === "number" && r.l >= lo && r.l <= hi && !_isBot(r));
      _entries = _entries.filter((r) => !(r && typeof r.l === "number" && r.l >= lo && r.l <= hi && !keepPi.has(r.pi) && !_isBot(r)));
      const botPi = new Set(_entries.filter(_isBot).map((r) => r.pi));
      const was = new Set(before.map(_k3)), now = new Set(produced.filter((r) => !botPi.has(r.pi)).map(_k3));
      for (const k of was) if (!now.has(k)) changed++; for (const k of now) if (!was.has(k)) changed++;
      _mergeIn(produced.filter((r) => r.src !== "floor"), null, true, sr.ended, sr.reasons); _mergeIn(produced.filter((r) => r.src === "floor"), null, false, sr.ended, sr.reasons);
      _endsOnto(sr.ends); if (sr.ends) Object.assign(endsAll, sr.ends);
      if (sr.ended) Object.assign(endedAll, sr.ended); if (sr.reasons) Object.assign(reasonsAll, sr.reasons);
      _cover(lo, hi); _verified[key] = { lo: lo, hi: hi, live: sr.live || null, banked: sr.banked || null }; verified++;
      return "verified";
    };
    const origin = () => { if (ch.length && ch[0].prevNull) setOrigin({ start: true, l: 0, h: ch[0].h }); };
    origin();
    let i = ch.length - 1;
    for (;;) {
      if (i >= 1) {
        const w = windowFrom();
        if (w !== null && ch[i].l < w) break;
        if (await one(ch[i - 1], ch[i]) === "reset") return { ok: false, reason: "reset", pages: pages };
        i--; continue;
      }
      if (!ch.length) break;
      const c0 = ch[0], w = windowFrom();
      if (w !== null && c0.l < w) break;
      if (c0.prevNull || !older) { if (await one(START, c0) === "reset") return { ok: false, reason: "reset", pages: pages }; break; }
      if (_verifiedSpan((w !== null) ? w : 0, c0.l)) break;
      if (_insideSums((w !== null) ? w : 0, c0.l)) break;
      let ext = [];
      // Read no deeper than the smallest of these: the songs we miss, where an earlier check stopped, the newest hole.
      let need = Math.max(1, _max() - _rowsAbove(c0.l));
      if (w !== null) need = Math.min(need, c0.l - w + 1);
      const top = _verifiedTopBelow(c0.l);
      if (top !== null) need = Math.min(need, c0.l - top + 1);
      if (_sums.length) { const u = _newestUnheld((w !== null) ? w : 0, c0.l); if (u !== null) need = Math.min(need, c0.l - u + 1); }
      try { ext = await older(c0, Math.max(need, (ch.length > 1) ? (ch[1].l - c0.l + 1) : 1)); } catch (e) { ext = []; }
      if (ep !== _epoch) return { ok: false, reason: "reset", pages: pages };
      const seen = new Set(ch.map((c) => c.h));
      ext = (Array.isArray(ext) ? ext : []).filter((c) => c && c.h && typeof c.l === "number" && c.seed && c.l < c0.l && !seen.has(c.h));
      if (!ext.length) {
        if (windowFrom() === null) { if (await one(START, c0) === "reset") return { ok: false, reason: "reset", pages: pages }; }
        break;
      }
      walked += ext.length; ch = ext.concat(ch); i = ext.length; origin();
    }
    // Once more at the end. We read newest first, but a song's end stands in the stretch after it.
    if (verified) _mergeIn([], null, true, endedAll, reasonsAll);
    if (verified) _endsOnto(endsAll);
    return { ok: true, pages: pages, verified: verified, skipped: skipped, changed: changed, walked: walked, summarised: summarised, window: windowFrom() };
  }

  // --- Block-047  Compare with the room, and restore
  // Rules:    Rule-015  Claim only what was really read

  // For a report. It changes nothing.
  function auditAgainst(events, opts) {
    const evs = (Array.isArray(events) ? events : []).filter((e) => e && typeof e.l === "number").slice().sort(_roomOrder);
    const posOf = Object.create(null); for (const e of evs) if (e.eventId) posOf[e.eventId] = e.l;
    const win = (opts && typeof opts.from === "number") ? opts.from : null;
    const _anch = deriveAnchored(evs, opts && opts.anchors, win !== null ? { fromAnchor: true } : null);
    const truth = (win !== null) ? _anch.rows.filter((r) => typeof r.l === "number" && r.l >= win) : _anch.rows;
    let _raw = null; if (win === null) { try { _raw = StateDeriver.derive(evs); } catch (e) { _raw = null; } }
    const rawRows = (_raw && Array.isArray(_raw.history)) ? _raw.history : [];
    const mine = _entries.slice();
    const tset = new Map(truth.map((r) => [r.pi, r])), mset = new Map(mine.map((r) => [r.pi, r]));
    const ranges = _ranges.map((r) => r.slice());
    const why = (l) => { if (typeof l !== "number") return "position unknown";
      if (!ranges.length || l < ranges[0][0]) return "below the first covered position — never fetched";
      if (ranges.some((r) => l >= r[0] && l <= r[1])) return "claimed as covered, yet absent";
      return "in an uncovered hole"; };
    const row = (r) => ({ pi: r.pi, l: (typeof r.l === "number") ? r.l : (posOf[r.pi] !== undefined ? posOf[r.pi] : null), songKey: r.songKey || null, dj: r.dj || r.user || null });
    const missing = truth.filter((r) => !mset.has(r.pi)).map((r) => Object.assign(row(r), { why: why(posOf[r.pi]) }));
    const extra = mine.filter((r) => !tset.has(r.pi)).map((r) => Object.assign(row(r), { src: r.src || "unknown", floorSig: r.floorSig === undefined ? null : r.floorSig }));
    const differs = truth.filter((r) => mset.has(r.pi) && (mset.get(r.pi).songKey || null) !== (r.songKey || null))
      .map((r) => Object.assign(row(r), { deviceSongKey: mset.get(r.pi).songKey || null, src: mset.get(r.pi).src || "unknown" }));
    const rset = new Map(rawRows.map((r) => [r.pi, r]));
    const rawVsFloors = (win !== null) ? [] : truth.filter((r) => !rset.has(r.pi)).map((r) => Object.assign(row(r), { raw: "absent" }))
      .concat(rawRows.filter((r) => !tset.has(r.pi)).map((r) => Object.assign(row(r), { raw: "only in the raw fold" })))
      .concat(truth.filter((r) => rset.has(r.pi) && (rset.get(r.pi).songKey || null) !== (r.songKey || null)).map((r) => Object.assign(row(r), { raw: "song " + rset.get(r.pi).songKey })));
    const anchorsUsed = _anchorsIn(evs, opts && opts.anchors);
    const rawHeads = (win !== null) ? [] : anchorsUsed.map((a) => { let h = null; try { const s2 = StateDeriver.derive(evs.filter((e) => e.l <= a.l)); h = s2 && s2.nowPlaying ? s2.nowPlaying.pi : null; } catch (x) {} return { floorL: a.l, rawHead: h, floorHead: (a.seed && a.seed.nowPlaying) ? a.seed.nowPlaying.pi : null }; })
      .filter((x) => x.rawHead !== x.floorHead);
    return { truthCount: truth.length, deviceCount: mine.length, missing: missing, extra: extra, differs: differs, rawVsFloors: rawVsFloors, rawHeadsDisagree: rawHeads,
             floorChecks: _anch.floorChecks.filter((c) => c.segmentHead !== c.floorHead), settled: _anch.settled, coverage: { ranges: ranges, complete: !!(ranges.length && ranges[0][0] <= 0) },
             stored: _lastRestore ? Object.assign({}, _lastRestore) : null, eventsRead: evs.length, reachedFrom: (opts && typeof opts.reachedFrom === "number") ? opts.reachedFrom : null,
             window: win };
  }

  // May never throw. Everything here can be worked out again, so something strange just means: start empty.
  // Only once in a visit: a second time would bring back rows that were corrected.
  function restore(snap) {
    if (Array.isArray(snap)) snap = { v: 1, rows: snap };
    if (!snap || typeof snap !== "object" || (snap.v !== 1 && snap.v !== 2) || !Array.isArray(snap.rows)) {
      return { ok: false, reason: "unreadable", restored: 0 };
    }
    if (snap.v === 2 && Array.isArray(snap.ranges)) {
      // First what we read, then the rows, because too many rows make it smaller again.
      for (const r of snap.ranges) if (Array.isArray(r)) _cover(r[0], r[1]);
      for (const k of Object.keys(snap.adds || {})) for (const ts of snap.adds[k] || []) {
        const i = k.indexOf("\u0000"); if (i > 0) _noteAdd(k.slice(0, i), k.slice(i + 1), ts);
      }
      for (const k of Object.keys(snap.addsL || {})) { const pl = (snap.addsL[k] || []).filter((x) => typeof x === "number"); if (pl.length) _addedL[k] = pl.slice(-4); }
    } else {
      const lo = (snap.complete === true) ? 0 : snap.fromL;
      if (typeof lo === "number" && typeof snap.toL === "number") _cover(lo, snap.toL);
    }
    if (Array.isArray(snap.sums)) for (const x of snap.sums) {
      if (!x || ![x.n, x.from, x.to, x.count].every((v) => Number.isSafeInteger(v) && v >= 0) || x.to < x.from || _sums.some((y) => y.n === x.n)) continue;
      _sums.push({ n: x.n, from: x.from, to: x.to, count: x.count });
    }
    _sums.sort((a, b) => a.from - b.from);
    const _rows = snap.rows.filter((r) => r && typeof r.pi === "string");
    // Rows without songKey are from an older version. They are skipped.
    const _kept = _rows.filter((r) => Object.prototype.hasOwnProperty.call(r, "songKey"));
    _mergeIn(_kept.map((r) => r.src ? r : Object.assign({}, r, { src: "stored" })));
    _lastRestore = { rows: snap.rows.length, ranges: Array.isArray(snap.ranges) ? snap.ranges.slice() : null, v: snap.v };
    const _twoAtOne = (lo, hi) => { const at = new Set();
      for (const r of _entries) { if (!r || typeof r.l !== "number" || r.l < lo || r.l > hi) continue; if (at.has(r.l)) return true; at.add(r.l); }
      return false; };
    let older = 0, doubled = 0;
    if (snap.verified && typeof snap.verified === "object") for (const k of Object.keys(snap.verified)) { const v = snap.verified[k];
      if (v && typeof v.hi === "number" && k.indexOf(KEY_V) !== 0) older++;
      // Three kinds of marks do not count any more: from an older way of working, where something wrote before this, and
      // where two songs have one position.
      if (!v || typeof v.hi !== "number" || k.indexOf(KEY_V) !== 0) continue;
      if (_touchedBeforeRestore.some((l) => l >= v.lo && l <= v.hi)) continue;
      if (_twoAtOne(v.lo, v.hi)) { doubled++; continue; }
      _verified[k] = { lo: v.lo, hi: v.hi, live: v.live || null, banked: v.banked || null }; }
    _restoredOnce = true;
    if (snap.origin && snap.origin.start === true && !_origin) _origin = { l: 0, h: snap.origin.h || null, banked: null, start: true };
    _coverageSig = null;
    return { ok: true, restored: _entries.length, olderMarks: older, doubled: doubled, skipped: _rows.length - _kept.length };
  }

  // --- Block-048  What we have, reset and tell
  // Rules:    Rule-079  Say "read everything" only when it is true

  // Nobody uses this yet. It is meant for deleting old events, and that cannot be undone.
  function droppableBelow(floorL) {
    if (typeof floorL !== "number" || !_entries.length) return null;
    return floorL;
  }

  function coverage() {
    // complete: this device read the events of the room back to the start. Only that is told to the calculation of the
    // room.
    const n = _ranges.length;
    const complete = n === 1 && _ranges[0][0] <= 0;
    const sp = _spans(), m = sp.length, top = _newestSum();
    return { fromL: m ? sp[0][0] : null, toL: m ? sp[m - 1][1] : null, complete: complete,
             entries: _entries.length, cap: _max(), ranges: sp.map((r) => r.slice()),
             topFromL: m ? sp[m - 1][0] : null,   // how far back we know everything, without a hole
             windowFrom: windowFrom(), fromStart: _fromStart(), full: _full(), eventsFrom: n ? _ranges[0][0] : null,
             summaries: top ? { taken: _sums.length, n: top.n, to: top.to, count: top.count, met: _countMet() } : null };
  }

  let _epoch = 0;   // goes up at every change of room
  // Everything that belongs to one room must be emptied here.
  function reset() { _epoch++; _entries = []; _ranges = []; _added = Object.create(null); _addedL = Object.create(null); if (_env.awaitOpen) _opened = false;
    _verified = Object.create(null); _origin = null; _lastRestore = null; _touchedBeforeRestore = []; _restoredOnce = false; _seenEnds = new Map();
    _sums = []; _differSaid = new Set(); }

  function _setForTest(list) { _entries = (list || []).slice(); }

  const _listeners = [];
  let _wrote = false, _depth = 0;
  function onChange(fn) { if (typeof fn === "function" && _listeners.indexOf(fn) < 0) _listeners.push(fn); }
  function offChange(fn) { const i = _listeners.indexOf(fn); if (i >= 0) _listeners.splice(i, 1); }
  // One call without details for each thing that wrote, not for each row. Who listens looks for itself.
  function _tell() {
    if (!_wrote || _depth > 0) return;
    _wrote = false;
    for (const fn of _listeners.slice()) { try { fn(); } catch (e) {} }
  }
  // Every function that writes goes out through one of these, or the screen stays one song behind.
  const _op = (fn) => function () { _depth++; try { return fn.apply(null, arguments); } finally { _depth--; _tell(); } };
  const _opAsync = (fn) => function () { return Promise.resolve(fn.apply(null, arguments)).finally(() => { _tell(); }); };
  const _quiet = (fn) => function () { try { return fn.apply(null, arguments); } finally { _wrote = false; } };

  return {
    auditAgainst, deriveAnchored, windowFrom, verifyFrom: _op(verifyFrom), verifyIncremental: _opAsync(verifyIncremental), rebuildAnchored: _op(rebuildAnchored), origin, setOrigin, markOpened, knowsFloor, MAX, attach, noteAdds, addedAt, addedAtL, holes, fillGaps: _opAsync(fillGaps), confirmStart: _opAsync(confirmStart), reconcileFloor: _op(reconcileFloor), unbackedRows, backing, snapshot, restore: _op(restore), resize: _op(resize), size, takeSummaries: _op(takeSummaries), summaryTop, summaries, readingOf, droppableBelow, ingest: _op(ingest), refresh: _op(refresh), _looksLikeSegment, backfill: _opAsync(backfill), recent, count, coverage, reset: _quiet(reset), foldRange, merge, _setForTest, onChange, offChange };
})();

if (typeof module !== "undefined" && module.exports) module.exports = { History };
