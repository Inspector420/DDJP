// File-010  Floor
// Job:      finds, checks and keeps the save point that this device starts computing from. It lives in memory only, and is
//           earned again from the save points that come in at every opening
// Rules:    Rule-016  Order is the position first, then the event ID
//           Rule-084  Take the owner's save point without checking it
//           Rule-058  Not connected means: I have nothing
// Lessons:  -
// History:  History-019  The save points of others are enough to forget
//           History-037  The later of two equal save points counts
// Protected: which save point a device accepts: devices that choose in another way see another room

// --- Block-030  What the floor holds, and who hears of a change
// Listeners hear every change: adopted or moved (a newer floor), retreated (an older one that is proved), demoted (it
// does not hold, but old events are gone), needs-fetch, withdrawn. No flags beside it: nobody would read them.
// The bridge listens. Without that, nothing is ever forgotten, and no error tells you.
const Floor = (() => {

  const SEEN_CAP = 24;
  let _seen = [];
  // { n, prev, seed, h, covers, floorL, thin, by, grade, ts }. ts: the time of the server when it began to count.
  // grade: real (computed here), verified (the owner's), quorum (a group), stale (a group that does not fit any more).
  let _trusted = null;
  // The floor that was refused last, so thinJoin does not take the same one back.
  let _refusedSig = null;
  // The name of a save point, also for other files.
  const sigOf = (f) => (f ? (f.n + ":" + (f.h || "")) : null);

  let _env = {
    log: () => [],
    settings: () => ({}),
    myRank: () => null,
    trimmed: () => false,
  };
  function attach(env) { _env = Object.assign({}, _env, env || {}); }

  const _listeners = [];
  function onChange(fn) { if (typeof fn === "function" && _listeners.indexOf(fn) < 0) _listeners.push(fn); }

  let _emitting = false;
  // A change made inside a listener is told to nobody. So a listener may not take or drop a floor directly.
  function _emit(kind, detail) {
    if (_emitting) return;
    _emitting = true;
    const ev = Object.assign({ kind: kind, floorL: position(), grade: grade() }, detail || {});
    try { for (const fn of _listeners) { try { fn(ev); } catch (e) {} } }
    finally { _emitting = false; }
  }

  // checkpointformat.js must be loaded before this file.
  const fingerprint = CheckpointFormat.fingerprint;
  const verify = CheckpointFormat.verify;

  // --- Block-031  Take in a save point, and find its edge
  // The rank is the one of the channel it came in on, never what the message says. place: { l, id } of that message.
  function remember(cp, originRank, author, ts, place) {
    if (!cp || !verify(cp) || !author) return false;
    // It must say at which event it ends. Without that nobody can tell what lies before it.
    { const _id = (typeof cp.covers === "string" && cp.covers.indexOf("..") > 0) ? cp.covers.split("..")[1] : "";
      if (!_id) return false; }
    // Two devices of one person can make two. Both stay: the next save point can go on from either.
    _seen = _seen.filter((x) => !(x.u === author && x.h === cp.h && !CheckpointFormat.laterInLog(x.place, place))).concat([{
      u: author, r: (typeof originRank === "number") ? originRank : 0,
      ts: (typeof ts === "number") ? ts : null, place: place || null,
      n: cp.n, prev: cp.prev || null, h: cp.h, seed: cp.seed,
      covers: cp.covers || null,
      floorL: (typeof cp.floorL === "number") ? cp.floorL : null,
      thin: cp.thin === true,
    }]);
    if (_seen.length > SEEN_CAP) _seen = _seen.slice(-SEEN_CAP);
    // My own save point became the floor before the server gave it a time. Only that time is filled in here.
    if (_trusted && _trusted.h === cp.h && (_trusted.ts === null || _trusted.ts === undefined)
        && typeof ts === "number") {
      _trusted.ts = ts;
    }
    return true;
  }

  // Everything after the edge. boundaryId unknown: everything at that position counts as after it.
  function afterBoundary(events, floorL, boundaryId) {
    const bid = String(boundaryId == null ? "" : boundaryId);
    return (events || []).filter((e) => {
      const l = (typeof e.l === "number") ? e.l : 0;
      if (l !== floorL) return l > floorL;
      return String(e.eventId) > bid;
    });
  }

  function boundaryOf(floor, log) {
    if (!floor) return null;
    const id = (typeof floor.covers === "string") ? floor.covers.split("..")[1] : null;
    if (typeof floor.floorL === "number") return { l: floor.floorL, id: id };
    if (id) {
      const e = (log || []).find((x) => x.eventId === id);
      if (e && typeof e.l === "number") return { l: e.l, id: id };
    }
    return null;
  }

  // --- Block-3324  Which of two save points counts
  // Above 0: a. It ends further in the room, or it ends at the same event and its own message is the later one. Never by
  // which came in first.
  // Rules:    Rule-109  All devices must choose the same save point
  function _compare(a, b) {
    if (_pos(a) !== _pos(b)) return _pos(a) - _pos(b);
    const x = _endOf(a), y = _endOf(b);
    if (x !== y) return x > y ? 1 : -1;
    if (a.h === b.h) return 0;
    const p = _placeOf(a), q = _placeOf(b);
    return CheckpointFormat.laterInLog(p, q) ? 1 : CheckpointFormat.laterInLog(q, p) ? -1 : 0;
  }
  function _endOf(f) { return (typeof f.covers === "string") ? String(f.covers.split("..")[1]) : ""; }
  // My own save point gets its place when its message comes in. Did the same one come in twice? Then the later place.
  function _placeOf(f) {
    let best = null;
    for (const c of _seen) if (c.h === f.h && CheckpointFormat.laterInLog(c.place, best)) best = c.place;
    return best;
  }

  // --- Block-032  Search a floor to trust
  // Goes back from the newest. The owner's is taken at once. From others there must be enough different people, whose
  // save points follow from each other. Then the oldest of them is taken: only that one has all of them behind it.
  // Rules:    Rule-111  Check save points by computing them
  function chainVerifies(cps, log) {
    const list = (Array.isArray(cps) ? cps : []).filter((c) => c && typeof c.covers === "string" && typeof c.h === "string");
    if (list.length < 2) return false;
    const events = Array.isArray(log) ? log : _env.log();
    const idx = (id) => events.findIndex((e) => e.eventId === id);
    const lastId = (c) => c.covers.split("..")[1];
    const posOf = (c) => (typeof c.floorL === "number") ? c.floorL : idx(lastId(c));
    // The state in the oldest one is not checked here: this proves that they agree, not that it is true.
    const ordered = list.slice().sort((a, b) => (posOf(a) - posOf(b)) || _compare(a, b));
    let state = ordered[0].seed;
    for (let i = 1; i < ordered.length; i++) {
      const cp = ordered[i];
      const from = idx(ordered[i - 1].covers.split("..")[1]) + 1;
      const to = idx(lastId(cp));
      if (from <= 0 || to < 0 || to < from - 1) return false;
      const seed = StateDeriver.buildSeed(events.slice(from, to + 1), state);
      if (fingerprint(cp.n, cp.prev || null, seed, cp.floorL, cp.thin, cp.covers) !== cp.h) return false;
      state = cp.seed;
    }
    return true;
  }

  function select(myRank, settings, chainVerify, exclude) {
    const myTier = TrustPolicy.observerTier(myRank);
    const list = _seen.filter((cp) => cp && typeof cp.h === "string" && typeof cp.covers === "string" && typeof cp.floorL === "number");   // the sort below needs floorL
    // By position, never by n: every author counts n for himself.
    const ordered = list.slice().sort((a, b) => _compare(b, a));

    // When a group does not fit together, try again without the newest one.
    for (let start = 0; start < ordered.length; start++) {
      const seenAuthor = Object.create(null);
      const quorum = [];
      for (let i = start; i < ordered.length; i++) {
        const cp = ordered[i];
        if (exclude && exclude.has && exclude.has(cp.h)) continue;
        const t = TrustPolicy.tierOf(cp.r);
        // TrustPolicy refuses lower ranks too. This line only makes it readable.
        if (t > myTier) continue;
        if (t === 0) return { floor: cp, tier: 0, verified: false };
        const who = cp.u || null;
        if (!who || seenAuthor[who]) continue;
        seenAuthor[who] = 1;
        quorum.push(cp);
        const tier = TrustPolicy.substituteTrusted(quorum, settings, myRank);
        if (tier === null) continue;
        if (typeof chainVerify === "function" && chainVerify(quorum) !== true) break;
        // group: its newest one tells since when the floor counts.
        return { floor: quorum[quorum.length - 1], tier: tier, verified: true, group: quorum };
      }
    }
    return null;
  }

  // --- Block-033  Take a floor
  // Only one that counts before the one of now. thinJoin fetches just the events it needs to check a group. When it cannot check, it
  // takes nothing and says why.
  function _pos(x) { return (x && typeof x.floorL === "number") ? x.floorL : NO_FLOOR; }

  function adopt(selected, computedSelf) {
    if (!selected || !selected.floor) return false;
    const grade = TrustPolicy.gradeForTier(selected.tier, computedSelf === true);
    if (grade === "none") return false;
    const f = selected.floor;
    if (_trusted && _compare(f, _trusted) <= 0) return false;
    // revalidate and standOn build the same object. Keep all fields the same, also thin: the fingerprint includes it.
    _trusted = {
      n: f.n, prev: f.prev || null, seed: f.seed, h: f.h, covers: f.covers,
      floorL: (typeof f.floorL === "number") ? f.floorL : null,
      thin: f.thin === true,
      by: f.by || f.u || null, grade: grade,
      ts: _anchorTsFor(selected),
    };
    _emit("adopted", { by: _trusted.by, computedSelf: computedSelf === true });
    _refusedSig = null;
    return true;
  }

  async function thinJoin(pageFn) {
    // With a check that always says no, only the owner's can come out.
    const free = select(_env.myRank(), _env.settings(), function () { return false; });
    if (free && free.tier === 0) {
      if (!adopt(free)) return { mode: "none", reason: "owner-floor-ungraded" };
      return { mode: "owner", paged: 0, floorL: position() };
    }

    const span = _quorumSpan();
    if (!span) return { mode: "none", reason: "no-candidates" };
    if (typeof pageFn !== "function") return { mode: "none", reason: "no-pager" };

    let paged = null;
    try { paged = await pageFn(span.fromL, span.toL); }
    catch (e) { return { mode: "none", reason: "page-threw" }; }

    // A plain list means: from what we already had, nothing new was fetched.
    const events = Array.isArray(paged) ? paged : (paged && paged.events);
    const fetched = !Array.isArray(paged) && !!(paged && paged.fetched);
    if (!Array.isArray(events) || !events.length) return { mode: "none", reason: "page-empty" };

    const selected = select(_env.myRank(), _env.settings(),
      function (quorum) { return chainVerifies(quorum, events); });
    if (!selected) return { mode: "none", reason: "unverified", paged: events.length };

    // It was just refused with the same events, so ask for new ones and do not simply try again.
    if (!fetched && _refusedSig && sigOf(selected.floor) === _refusedSig) {
      return { mode: "none", reason: "refused-and-nothing-learned", paged: events.length };
    }
    if (!adopt(selected)) return { mode: "none", reason: "ungraded", paged: events.length };
    return { mode: "quorum", paged: events.length, floorL: position() };
  }

  // Both ends too, because two events can have the same position.
  function _quorumSpan() {
    const myTier = TrustPolicy.observerTier(_env.myRank());
    let lo = null, hi = null;
    for (const e of _seen) {
      if (!e || typeof e.floorL !== "number") continue;
      if (TrustPolicy.tierOf(e.r) > myTier) continue;
      if (lo === null || e.floorL < lo) lo = e.floorL;
      if (hi === null || e.floorL > hi) hi = e.floorL;
    }
    if (lo === null) return null;
    return { fromL: lo, toL: hi };
  }

  // --- Block-034  Check the floor again
  // Only a floor of a group can lose its proof, when somebody deletes a save point. If an older one still fits, step
  // back to that. If not: a device that still has the old events drops the floor, one that forgot them keeps it as "stale".
  // Rules:    Rule-103  Never listen to "retreated"
  function revalidate() {
    if (!_trusted || _trusted.grade !== "quorum") return { moved: false, reason: "not-a-quorum-floor" };
    const _tried = new Set();
    for (let _guard = 0; _guard < 64; _guard++) {
    let selected = null;
    try {
      selected = select(_env.myRank(), _env.settings(), (q) => chainVerifies(q, _env.log()), _tried);
    } catch (e) { return { moved: false, reason: "check-threw" }; }   // an error while checking says nothing about the floor

    if (selected && selected.floor && _pos(selected.floor) === _pos(_trusted) && _compare(selected.floor, _trusted) <= 0) {
      return { moved: false, reason: "still-holds" };
    }
    if (selected) {
      const grade = TrustPolicy.gradeForTier(selected.tier, false);
      if (grade === "none") { _withdraw(); return { moved: true, reason: "ungradeable" }; }
      const f = selected.floor;
      const _next = { n: f.n, prev: f.prev || null, seed: f.seed, h: f.h, covers: f.covers,
                      floorL: _pos(f), thin: f.thin === true,
                      by: f.by || f.u || null, grade: grade,
                      ts: _anchorTsFor(selected) };
      // Step back only to one that this device can prove, or it computes from before the events it still has.
      if (_pos(f) < _pos(_trusted)) {
        let pr = null;
        try { pr = (typeof _env.canProve === "function") ? _env.canProve(_next) : (_env.trimmed() ? { ok: false, needsFetch: true } : { ok: true }); }
        catch (e) { pr = { ok: false, needsFetch: true }; }
        if (pr && pr.ok) { _trusted = _next; _emit("retreated", { reason: "replaced-by-older" }); return { moved: true, reason: "retreated" }; }
        if (pr && pr.needsFetch) return _weakened("replaced-by-older");
        _tried.add(f.h); continue;
      }
      _trusted = _next;
      _emit("moved", { reason: "revalidated" });
      return { moved: true, reason: "replaced" };
    }
    break;
    }

    return _weakened("stopped-verifying");
  }

  function _weakened(why) {
    _refusedSig = sigOf(_trusted);
    // Not sure if old events were forgotten? Then act as if they were.
    let trimmed = true;
    try { trimmed = !!_env.trimmed(); } catch (e) { trimmed = true; }
    if (!trimmed) { _withdraw(); return { moved: true, reason: "withdrawn", why: why }; }
    if (_trusted.grade === "stale") return { moved: false, reason: "already-stale", why: why };
    _trusted = Object.assign({}, _trusted, { grade: "stale" });
    _emit("demoted", { reason: why });
    // Now StreamManager.fetchBack looks for a floor that proves itself.
    _emit("needs-fetch", { reason: why });
    return { moved: true, reason: "demoted-stale", why: why };
  }

  // --- Block-035  Prove one floor
  // Compute from the save point before it, over the events between, and get exactly the same fingerprint. needFrom says
  // how far back events are needed.
  function proves(f, events, opts) {
    const byPosition = !!(opts && opts.byPosition);
    if (!f || typeof f.covers !== "string" || typeof f.h !== "string") return { ok: false, reason: "no-floor" };
    const ev = (Array.isArray(events) ? events : []).slice().sort((a, b) => (a.l !== b.l) ? a.l - b.l : (a.eventId < b.eventId ? -1 : 1));
    const idx = (id) => ev.findIndex((e) => e.eventId === id);
    let from = 0, base, needFrom = 1;
    if (f.prev) {
      const pred = _seen.find((c) => c && c.h === f.prev);
      if (!pred || typeof pred.covers !== "string") return { ok: false, reason: "no-predecessor" };
      needFrom = (typeof pred.floorL === "number") ? pred.floorL : 1;
      const p = idx(pred.covers.split("..")[1]);
      // Its last event is gone, but the position still shows where to begin. The fingerprint decides if that was right.
      if (p < 0 && byPosition && typeof pred.floorL === "number") {
        const after = afterBoundary(ev, pred.floorL, pred.covers.split("..")[1]);
        from = after.length ? ev.indexOf(after[0]) : ev.length;
      } else if (p < 0) return { ok: false, reason: "predecessor-boundary-not-held", needFrom: needFrom };
      else from = p + 1;
      base = pred.seed;
    } else if (!ev.length || typeof ev[0].l !== "number" || ev[0].l > 1) return { ok: false, reason: "room-start-not-held", needFrom: 1 };
    const to = idx(f.covers.split("..")[1]);
    if (to < 0) return { ok: false, reason: "boundary-not-held", needFrom: needFrom };
    let seed;
    try { seed = StateDeriver.buildSeed(ev.slice(from, to + 1), base); } catch (e) { return { ok: false, reason: "rebuild-threw" }; }
    return (fingerprint(f.n, f.prev || null, seed, f.floorL, f.thin, f.covers) === f.h) ? { ok: true } : { ok: false, reason: "does-not-rebuild" };
  }

  // For an older floor after a fetch: adopt takes only newer ones.
  function standOn(f, tier) {
    if (!f || typeof f.floorL !== "number") return false;
    const grade = TrustPolicy.gradeForTier(tier, false);
    if (grade === "none") return false;
    _trusted = { n: f.n, prev: f.prev || null, seed: f.seed, h: f.h, covers: f.covers, floorL: _pos(f), thin: f.thin === true,
                 by: f.by || f.u || null, grade: grade, ts: (typeof f.ts === "number") ? f.ts : null };
    _refusedSig = null;
    _emit("retreated", { reason: "fetched-and-proved" });
    return true;
  }

  function standOnStart() { _withdraw(); return true; }

  function _withdraw() { _refusedSig = sigOf(_trusted); _trusted = null; _emit("withdrawn", {}); }

  // --- Block-036  What others ask

  // When the last one of a group came in, in the time of the server. Never the clock of the device.
  function _anchorTsFor(selected) {
    const set = (selected && Array.isArray(selected.group) && selected.group.length)
      ? selected.group : [selected && selected.floor];
    let best = null;
    for (const c of set) {
      if (!c || !c.h) continue;
      const e = _seen.find((x) => x.h === c.h);
      if (e && typeof e.ts === "number" && (best === null || e.ts > best)) best = e.ts;
    }
    return best;
  }

  function current() { return _trusted; }
  function anchorTs() { return _trusted ? (typeof _trusted.ts === "number" ? _trusted.ts : null) : null; }
  function position() { return _pos(_trusted); }
  function seed() { return _trusted ? _trusted.seed : null; }
  function grade() { return _trusted ? _trusted.grade : null; }

  // No floor. No event lies at -1 or below, so "skip all up to the floor" then skips nothing. Never null. Others write
  // -1 themselves, because this file may not be loaded there.
  const NO_FLOOR = -1;

  function earnsForget() { return TrustPolicy.earnsForget(grade()); }

  function reset() { _seen = []; _trusted = null; _refusedSig = null; }

  function _envProbe() {
    let logLen = -1, rank = null;
    try { logLen = (_env.log() || []).length; } catch (e) {}
    try { rank = _env.myRank(); } catch (e) {}
    return { logLen: logLen, myRank: rank };
  }

  function _setTrustedForTest(t) { _trusted = t || null; }

  // Copies, because their fields decide which floor is taken. seed is shared: only read it.
  function heldCheckpoints() {
    return _seen.map((e) => Object.assign({}, e));
  }

  return {
    attach, onChange, remember, select, adopt, revalidate, proves, standOn, standOnStart, reset, thinJoin, _quorumSpan, anchorTs,
    NO_FLOOR, current, position, seed, grade, earnsForget, heldCheckpoints,
    fingerprint, verify, chainVerifies, afterBoundary, boundaryOf, sigOf,
    _setTrustedForTest, _envProbe,
  };
})();

if (typeof module !== "undefined" && module.exports) module.exports = { Floor };
