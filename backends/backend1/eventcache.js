// File-009  Event store
// Job:      keeps every event of a room as it first came, so that a deleted or changed event can be put back. Only
//           MatrixBridge reads and writes it
// Rules:    Rule-030  Forget events only under a proven save point
// Lessons:  -
// History:  -

// --- Block-026  Limits, and what this device knows
// Reading is always from memory. IndexedDB is a copy, for after a reload. Without it everything works until the
// reload.
const EventCache = (() => {
  const STORE = "events";
  // In bytes, because events differ a lot in size. The number below only stops a flood of tiny ones.
  const BYTE_CAP = 200 * 1024 * 1024;
  const HARD_COUNT_CAP = 200000;
  function _sizeOf(raw) {
    try {
      const b = raw && raw.content && typeof raw.content.body === "string" ? raw.content.body.length : 0;
      return b + 200;
    } catch (e) { return 200; }
  }

  const _mem = new Map();
  let _loadPromise = null;

  function _idbOk() {
    try { return typeof IDB !== "undefined" && IDB.supported(); }
    catch (e) { return false; }
  }

  // Not known is null. Then we keep more, because dropping is the only thing here that loses something.
  function _myRank() {
    try { if (typeof Floor !== "undefined" && Floor._envProbe) return Floor._envProbe().myRank; }
    catch (e) {}
    return null;
  }
  // A bot room has no floor in Floor. There it is the save point that the engine took over.
  function _adoptedCut() {
    try { return (typeof StreamManager !== "undefined" && typeof StreamManager.adoptedFloor === "function") ? StreamManager.adoptedFloor() : null; }
    catch (e) { return null; }
  }

  // --- Block-027  Plan what may be dropped
  // Drops nothing, only makes the list, and says why. force: also when there is still room.
  function _plan(force) {
    let bytes = 0;
    const all = [];
    for (const [id, raw] of _mem) {
      const sz = _sizeOf(raw);
      bytes += sz;
      all.push({ key: id, order: (raw && raw.l) || 0, raw: raw, size: sz });
    }
    const overCap = bytes > BYTE_CAP || _mem.size > HARD_COUNT_CAP;   // almost always false: then stop here
    const plan = { bytes: bytes, count: _mem.size, overCap: overCap,
                   floorL: null, floorResolved: null, floorWithheld: false,
                   floorReason: null, grade: null, licence: null,
                   tiers: null, wouldDrop: null };
    if (!overCap && !force) return plan;

    let cov = null, settings = null, floorL = null, floorReason = null, grade = null, floorId = null;
    try { if (typeof Vouch !== "undefined" && Vouch.coverage) cov = Vouch.coverage(Array.from(_mem.values())); } catch (e) {}
    try { if (typeof StreamManager !== "undefined" && StreamManager.getState) settings = StreamManager.getState().settings; } catch (e) {}
    // The whole answer, not yes or no: "not looked yet" is something else than "wrong".
    try {
      if (typeof StreamManager !== "undefined" && StreamManager.seedValidation) plan.licence = StreamManager.seedValidation();
      else if (typeof StreamManager !== "undefined" && StreamManager.seedLicensesForget) plan.licence = { status: StreamManager.seedLicensesForget() ? "validated" : "unknown", reason: "no-detail-available" };
    } catch (e) { plan.licence = { status: "unknown", reason: "threw" }; }
    // In a bot room, taking over the save point is the permission.
    const _fromAdopted = !((typeof Floor !== "undefined" && Floor.current) ? Floor.current() : null) && !!_adoptedCut();
    const licensed = _fromAdopted || !!(typeof StreamManager !== "undefined" && typeof StreamManager.forgettingLicensed === "function" && StreamManager.forgettingLicensed());
    try {
      if ((typeof Floor === "undefined" || !Floor.current) && !_adoptedCut()) floorReason = "no-engine";
      else {
        const t = ((typeof Floor !== "undefined" && Floor.current) ? Floor.current() : null) || _adoptedCut();
        grade = (t && t.grade) || null;
        const proved = (typeof TrustPolicy !== "undefined" && TrustPolicy.earnsForget)
          ? TrustPolicy.earnsForget(t && t.grade) : false;
        // Always say why. "0 dropped" alone tells nothing.
        if (!t) floorReason = "no-checkpoint";
        else if (!proved) floorReason = "not-proved";
        else {
          // Two events can have one position. So the ID of the last event counts too.
          try { const _b = Floor.boundaryOf ? Floor.boundaryOf(t) : null; floorId = (_b && _b.id) || null; } catch (e) {}
          if (typeof t.floorL === "number") { floorL = t.floorL; floorReason = "resolved-floorL"; }
          // Older save points do not say the position. Then the event itself must still be here.
          else if (typeof t.covers === "string" && t.covers.indexOf("..") > 0) {
            const lastId = t.covers.split("..")[1];
            const raw = lastId ? _mem.get(lastId) : null;
            if (raw && typeof raw.l === "number") { floorL = raw.l; floorReason = "resolved-covers"; }
            else floorReason = "boundary-not-held";
          } else floorReason = "no-covers";
        }
      }
    } catch (e) { floorReason = "threw:" + ((e && e.message) || "unknown"); }
    // Found is not the same as allowed. Both are told, but only the allowed one is used.
    plan.floorResolved = floorL;
    plan.floorReason = floorReason;
    plan.grade = grade;
    if (floorL !== null && !licensed) { plan.floorWithheld = true; floorL = null; }
    plan.floorL = floorL;

    // The event that the settings came from never goes, or nobody can check them any more.
    const neverForget = Object.create(null);
    try {
      const t = ((typeof Floor !== "undefined" && Floor.current) ? Floor.current() : null) || _adoptedCut();
      const sd = t && t.seed;
      if (sd && typeof sd.settingsFrom === "string") neverForget[sd.settingsFrom] = true;
    } catch (e) {}
    plan.neverForget = Object.keys(neverForget);

    // Dropped in this order: only for show, safe with others or under a save point, and only then the events that
    // perhaps
    // nobody else has.
    const nonCritical = [], retirable = [], lastHolder = [], pinned = [];
    for (const it of all) {
      if (neverForget[it.key]) { pinned.push(it); continue; }
      // critical: the room would change without it.
      let critical = true, ok = false;
      try {
        const b = it.raw && it.raw.content && typeof it.raw.content.body === "string" ? JSON.parse(it.raw.content.body) : null;
        critical = !!b && !Vouch.isNonCritical(b.t);
      } catch (e) {}
      if (!critical) {
        if (cov && typeof Vouch !== "undefined" && Vouch.mayRetire) {
          try { it.retire = Vouch.mayRetire(it.order, cov[it.key] || [], { u: (it.raw && it.raw.sender) || null, r: (it.raw && typeof it.raw.senderRank === "number") ? it.raw.senderRank : null }, floorL, settings, _myRank(), it.key, floorId) === true; }
          catch (e) { it.retire = false; }
        }
        nonCritical.push(it); continue;
      }
      if (cov && typeof Vouch !== "undefined" && Vouch.mayRetire) {
        try {
          // With the rank, or the events of the owner look unprotected. My own ID is not asked: I never vouch for my own
          // events,
          // but I can be the last one who has them.
          const author = { u: (it.raw && it.raw.sender) || null,
                           r: (it.raw && typeof it.raw.senderRank === "number") ? it.raw.senderRank : null };
          ok = Vouch.mayRetire(it.order, cov[it.key] || [], author, floorL, settings, _myRank(), it.key, floorId);
        } catch (e) { ok = false; }
      }
      it.retire = ok === true;
      (ok ? retirable : lastHolder).push(it);
    }

    const byOldest = (x, y) => x.order - y.order;   // the oldest first, also inside each group
    nonCritical.sort(byOldest); retirable.sort(byOldest); lastHolder.sort(byOldest);

    const tierOf = new Map();
    for (const it of nonCritical) tierOf.set(it, "non-critical");
    for (const it of retirable) tierOf.set(it, "banked-or-satisfied");
    for (const it of lastHolder) tierOf.set(it, "last-holder");

    const order = nonCritical.concat(retirable, lastHolder);
    const drop = [];
    let simBytes = bytes, simCount = _mem.size, stoppedAt = "under-cap";
    for (const it of order) {
      if (simBytes <= BYTE_CAP && simCount <= HARD_COUNT_CAP) { stoppedAt = drop.length ? tierOf.get(it) : "under-cap"; break; }
      drop.push(it); simBytes -= it.size; simCount -= 1;
      stoppedAt = "exhausted-all-tiers";
    }
    if (drop.length && simBytes <= BYTE_CAP && simCount <= HARD_COUNT_CAP && stoppedAt === "exhausted-all-tiers") {
      stoppedAt = tierOf.get(drop[drop.length - 1]);
    }

    plan.tiers = {
      pinned:      { n: pinned.length,      bytes: pinned.reduce((s, i) => s + i.size, 0) },
      nonCritical: { n: nonCritical.length, bytes: nonCritical.reduce((s, i) => s + i.size, 0) },
      retirable:   { n: retirable.length,   bytes: retirable.reduce((s, i) => s + i.size, 0) },
      lastHolder:  { n: lastHolder.length,  bytes: lastHolder.reduce((s, i) => s + i.size, 0) },
    };
    plan.wouldDrop = { n: drop.length, bytes: drop.reduce((s, i) => s + i.size, 0), stoppedAt: stoppedAt };
    plan._order = drop;
    // The engine still needs these events to prove its floor again.
    const proofKept = Object.create(null);
    try { if (typeof StreamManager !== "undefined" && typeof StreamManager.proofKept === "function") for (const id of StreamManager.proofKept()) proofKept[id] = true; } catch (e) {}
    plan._retire = all.filter((it) => it.retire === true && !neverForget[it.key] && !proofKept[it.key]);
    return plan;
  }

  // --- Block-028  Drop events

  // Only to look at by hand, in the console. No code calls it.
  function dryRunEviction() {
    const p = _plan(true);
    const out = Object.assign({}, p);
    delete out._order;
    return out;
  }

  function _evict() {
    const plan = _plan(false);
    if (!plan.overCap || !plan._order) return;
    for (const it of plan._order) {
      _mem.delete(it.key);
      if (_idbOk()) IDB.del(STORE, it.key).catch(() => {});
    }
  }

  // Every engine calls this right after it forgets. Only for its own room: the floor says nothing about other rooms.
  function retireBanked(roomIds) {
    // Not with instanceof Set: that says no to a Set from another window or a test.
    const rooms = new Set((roomIds && typeof roomIds[Symbol.iterator] === "function" && typeof roomIds !== "string") ? roomIds : []);
    if (!rooms.size) return { dropped: 0, reason: "no-room" };
    const plan = _plan(true);
    if (plan.floorL === null) return { dropped: 0, reason: plan.floorReason || "no-floor", withheld: plan.floorWithheld };
    let dropped = 0;
    for (const it of plan._retire || []) {
      if (!it.raw || !rooms.has(it.raw.room_id)) continue;
      _mem.delete(it.key); dropped++;
      if (_idbOk()) { try { IDB.del(STORE, it.key).catch(() => {}); } catch (e) {} }
    }
    return { dropped: dropped, floorL: plan.floorL };
  }
  function roomIds() {
    const out = new Set();
    for (const raw of _mem.values()) if (raw && raw.room_id) out.add(raw.room_id);
    return Array.from(out);
  }
  // Everything of these rooms goes, without looking at a floor. For chats, that should never be in here.
  function dropRooms(roomIds) {
    const rooms = new Set();
    if (roomIds && typeof roomIds !== "string" && typeof roomIds[Symbol.iterator] === "function") for (const id of roomIds) rooms.add(id);
    if (!rooms.size) return { dropped: 0 };
    let dropped = 0;
    for (const [key, raw] of Array.from(_mem.entries())) {
      if (!raw || !rooms.has(raw.room_id)) continue;
      _mem.delete(key); dropped++;
      if (_idbOk()) { try { IDB.del(STORE, key).catch(() => {}); } catch (e) {} }
    }
    return { dropped: dropped };
  }

  // --- Block-029  Store, read and load
  function store(raw) {
    if (!raw || !raw.event_id) return;
    _mem.set(raw.event_id, raw);
    _evict();
    if (_idbOk()) {
      try { IDB.set(STORE, raw.event_id, raw).catch((e) => console.warn("EventCache.store IDB:", raw.event_id, e)); }
      catch (e) { console.warn("EventCache.store failed:", raw.event_id, e); }
    }
  }

  function get(eventId) {
    return _mem.has(eventId) ? _mem.get(eventId) : null;
  }

  function has(eventId) {
    return _mem.has(eventId);
  }

  function values() {
    return Array.from(_mem.values());
  }

  // Once, and before a room is read back: without the old events a deleted one cannot be put back.
  function ensureLoaded() {
    if (_loadPromise) return _loadPromise;
    _loadPromise = (async () => {
      if (!_idbOk()) return;
      try {
        const all = await IDB.values(STORE);
        if (Array.isArray(all)) {
          for (const raw of all) if (raw && raw.event_id) _mem.set(raw.event_id, raw);
          _evict();
        }
      } catch (e) {
        console.warn("EventCache.ensureLoaded failed:", e);
      }
    })();
    return _loadPromise;
  }

  return { store, get, has, values, ensureLoaded, dryRunEviction, retireBanked, roomIds, dropRooms };
})();
