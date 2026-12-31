// File-021  Vouch
// Job:      makes copies (vouches) of the events of other people, checks them, and rebuilds an event that was deleted.
//           Anyone can delete their own message, and that would change the room for people who had not read it yet
// Rules:    Rule-018  Trust a copy only when a later event confirms it
//           Rule-016  Order is the position first, then the event ID
// Lessons:  -
// History:  -
// Protected: the form of a copy and what its fingerprint covers: another form cannot be read by the others in the room

// --- Block-176  What is worth protecting
// In the list: types that change nothing when they get lost. All others are protected.
// Rules:    Rule-090  Votes may get lost, decisions may not
const Vouch = (() => {

  // play.len and play.blocked look like something for the screen only, but they decide when a song may end.
  const NON_CRITICAL_TYPES = [
    "ddjp.dj.vote", "ddjp.dj.save", "ddjp.count.set",
    "ddjp.witness.bundle", "ddjp.checkpoint",
    "ddjp.bot.request",
  ];

  // Messages of a feature that use the channels of the room, but are not part of the room. Which feature, we do not
  // know.
  const SIDE_PREFIX = "ddjp.side.";
  function isSide(type) { return typeof type === "string" && type.indexOf(SIDE_PREFIX) === 0; }

  // Not sent since version 678, but older rooms hold it, and an older app in the room still sends it. It never changed
  // the room. Without this line, everyone would keep it longer, and the bot would answer each one with a no.
  // History:  History-040  The extra message about the song length is gone
  const OLD_TYPES = ["ddjp.media.len"];
  function isOld(type) { return OLD_TYPES.indexOf(type) >= 0; }

  function isNonCritical(type) { return NON_CRITICAL_TYPES.indexOf(type) >= 0 || isSide(type) || isOld(type); }   // always ask this, never the list itself

  const BUNDLE_TYPE = "ddjp.witness.bundle";   // the old word for a copy; another name would break rooms that exist

  // Not part of the event itself. l stands apart in a copy, see _committed.
  const ENVELOPE_KEYS = ["l", "dv", "hv", "pHash", "w", "og"];

  const RECORD_DEFAULT_RANK = 20;

  function _has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  function _body(raw) {
    try {
      if (!raw || !raw.content || typeof raw.content.body !== "string") return null;
      const b = JSON.parse(raw.content.body);
      return (b && typeof b === "object") ? b : null;
    } catch (e) { return null; }
  }

  // --- Block-177  Make a copy
  // { i: event ID, l: position, d: what it says, h: fingerprint, r: its rank }. r is only what the person who made
  // the copy
  // saw, so never decide with it.
  function actionPayload(body) {
    const out = {};
    if (!body || typeof body !== "object") return out;
    for (const k in body) {
      if (!_has(body, k)) continue;
      if (ENVELOPE_KEYS.indexOf(k) >= 0) continue;
      out[k] = body[k];
    }
    return out;
  }

  // The position counts too. Otherwise a true copy could be handed on with a false position, and change the order.
  function _committed(body) {
    const a = actionPayload(body);
    if (body && typeof body.l === "number") a.l = body.l;
    return a;
  }

  function fingerprint(body) { return ConsensusHash.contentHash(_committed(body)); }

  // Leaves out the link of a song when it can be made again from its key. cu: 1 says so.
  function _uDerivable(a) {
    if (typeof Songs === "undefined" || !Songs.linkOf) return false;
    const link = (typeof a.v === "string") ? Songs.linkOf(a.v) : null;
    return !!link && typeof a.u === "string" && a.u === link;
  }

  function compact(body) {
    const a = actionPayload(body);
    if (_uDerivable(a)) {
      const d = {};
      for (const k in a) if (_has(a, k) && k !== "u") d[k] = a[k];
      d.cu = 1;
      return d;
    }
    return a;
  }

  function rebuild(delta) {
    const a = {};
    if (!delta || typeof delta !== "object") return a;
    if (delta.cu === 1 && typeof delta.v === "string") {
      for (const k in delta) if (_has(delta, k) && k !== "cu") a[k] = delta[k];
      a.u = Songs.linkOf(a.v);
      return a;
    }
    for (const k in delta) if (_has(delta, k)) a[k] = delta[k];
    return a;
  }

  // One event that cannot be copied may not stop the others.
  function record(raw) {
    const b = _body(raw);
    if (!b || !raw || !raw.event_id) return null;
    const l = (typeof raw.l === "number") ? raw.l : (typeof b.l === "number" ? b.l : 0);
    const r = (typeof raw.senderRank === "number" && isFinite(raw.senderRank))
      ? Math.floor(raw.senderRank) : RECORD_DEFAULT_RANK;
    try { return { i: raw.event_id, l: l, d: compact(b), h: fingerprint(b), r: r }; }
    catch (e) { return null; }
  }

  // --- Block-178  Check a copy, and what may be copied
  // A copy that fits its own fingerprint proves nothing. A later event that names the same fingerprint does.
  function verifyRecord(rec) {
    if (!rec || typeof rec.h !== "string") return false;
    const body = rebuild(rec.d);
    if (typeof rec.l === "number") body.l = rec.l;
    return ConsensusHash.verify(body, rec.h);
  }

  // What a new event says about its parent. The same function as the check, so the two can never differ.
  function commitFor(parentBody) {
    if (parentBody === null || parentBody === undefined) return null;
    return fingerprint(parentBody);
  }

  // Do later events disagree? Then null: I cannot tell. Someone can block a repair that way, but never bring in a lie.
  function expectedHashFor(eventId, heldRaws) {
    let hash = null, conflict = false;
    for (const r of (Array.isArray(heldRaws) ? heldRaws : [])) {
      const b = _body(r);
      if (!b || b.p !== eventId || typeof b.pHash !== "string") continue;
      if (hash === null) hash = b.pHash;
      else if (b.pHash !== hash) conflict = true;
    }
    return conflict ? null : hash;
  }

  function anchorsFor(eventId, heldRaws) {
    const seen = Object.create(null);
    let authors = 0, agree = true, hash = null;
    for (const r of (Array.isArray(heldRaws) ? heldRaws : [])) {
      const b = _body(r);
      if (!b || b.p !== eventId || typeof b.pHash !== "string") continue;
      if (hash === null) hash = b.pHash; else if (b.pHash !== hash) agree = false;
      if (r.sender && !seen[r.sender]) { seen[r.sender] = 1; authors++; }
    }
    return { hash: agree ? hash : null, authors: authors, agree: agree };
  }

  // "no-anchor" is not "wrong": the proof can still come.
  function verifyAgainstChain(rec, heldRaws) {
    if (!rec || typeof rec.i !== "string") return { ok: false, why: "malformed" };
    if (!verifyRecord(rec)) return { ok: false, why: "self-inconsistent" };
    const expected = expectedHashFor(rec.i, heldRaws);
    if (expected === null) return { ok: false, why: "no-anchor" };
    if (expected !== rec.h) return { ok: false, why: "hash-mismatch" };
    return { ok: true, why: "chain-anchored" };
  }

  function acceptOriginal(eventId, candidateBody, heldRaws) {
    const expected = expectedHashFor(eventId, heldRaws);
    if (expected === null) return false;
    return ConsensusHash.verify(_committed(candidateBody), expected);
  }

  function eligible(raw, selfSender, isLegal) {
    if (!raw || !raw.event_id) return false;
    // Rebuilt without its sender. It could be my own, so it does not count.
    if (!raw.sender) return false;
    // My own copy disappears when I delete my event. And nobody can delete an event of the owner, so it needs none.
    if (selfSender && raw.sender === selfSender) return false;
    const b = _body(raw);
    if (!b) return false;
    if (isNonCritical(b.t)) return false;
    if (Ranks.atLeast(raw.senderRank, "owner")) return false;
    if (typeof isLegal === "function" && !isLegal(raw.event_id)) return false;
    return true;
  }

  // --- Block-179  Rebuild a deleted event
  // Matrix keeps an empty shell: who sent it, when, and in which channel. A proven copy says what it was and where it
  // stood. Is the shell gone too? Then it never counts for the room again. A copy may never name the sender: that would
  // only be the word of the person who made it.
  const _tombs = Object.create(null);   // event ID: { id, sender, rank, roomId, ts }

  function rememberTombstone(t) {
    if (!t || typeof t.id !== "string" || !t.id) return false;
    if (!t.sender) return false;
    _tombs[t.id] = { id: t.id, sender: t.sender,
                     rank: (typeof t.rank === "number") ? t.rank : null,
                     roomId: t.roomId || null,
                     ts: (typeof t.ts === "number") ? t.ts : 0 };
    return true;
  }

  function tombstoneFor(id) { return _tombs[id] || null; }
  function forgetTombstones() { for (const k in _tombs) delete _tombs[k]; }

  function reconstruct(id, heldRaws) {
    const tomb = _tombs[id];
    if (!tomb) return { ok: false, why: "no-tombstone" };
    if (tomb.rank === null) return { ok: false, why: "no-rank" };
    let best = null;
    for (const r of (Array.isArray(heldRaws) ? heldRaws : [])) {
      const b = _body(r);
      if (!b || !Array.isArray(b.w)) continue;
      for (const rec of b.w) {
        if (!rec || rec.i !== id) continue;
        if (verifyAgainstChain(rec, heldRaws).ok) { best = rec; break; }
      }
      if (best) break;
    }
    if (!best) return { ok: false, why: "no-record" };
    const action = rebuild(best.d);
    // d may never hold a position: it would win from best.l, and pass every check with a false one. actionPayload takes
    // it out. Do not turn this line around.
    const body = (typeof best.l === "number") ? Object.assign({ l: best.l }, action) : action;
    return { ok: true, event: {
      event_id: id, type: "m.room.message",
      sender: tomb.sender,
      senderRank: tomb.rank,
      room_id: tomb.roomId, ts: tomb.ts,
      l: (typeof best.l === "number") ? best.l : 0,
      content: { body: JSON.stringify(body) },
      _reconstructed: true,
    } };
  }

  // --- Block-180  What do I still have to copy
  // Worked out again each time, because copies can be deleted too. Copies of lower ranks do not count for you, so the
  // same event can be safe for one person and not for another. TrustPolicy decides that.
  function coverage(heldRaws) {
    const cov = Object.create(null);
    for (const r of (Array.isArray(heldRaws) ? heldRaws : [])) {
      const b = _body(r);
      if (!b || !Array.isArray(b.w)) continue;
      const who = (r && r.sender) ? r.sender : ((b.og && b.og.ch) || "?");   // a person counts once for each event
      const rank = (r && typeof r.senderRank === "number") ? r.senderRank
                 : ((b.og && typeof b.og.rk === "number") ? b.og.rk : 0);
      for (const rec of b.w) {
        if (!rec || typeof rec.i !== "string") continue;
        (cov[rec.i] || (cov[rec.i] = Object.create(null)))[who] = rank;
      }
    }
    const out = Object.create(null);
    for (const id in cov) out[id] = Object.keys(cov[id]).map((u) => ({ u: u, r: cov[id][u] }));
    return out;
  }

  function protectedForMe(vouchers, author, settings, myRank) {
    return TrustPolicy.protectedFor(vouchers, author, settings, myRank);
  }

  // 0: nobody copied it. 1: only lower ranks. 2: not enough people of my rank or higher. null: safe for me.
  function bandOf(vouchers, author, myRank, settings) {
    const myTier = TrustPolicy.tierOf(myRank);
    const sat = TrustPolicy.satisfiedTier(vouchers, author, settings);
    if (sat !== null && sat <= myTier) return null;
    const list = Array.isArray(vouchers) ? vouchers : [];
    if (!list.length) return 0;
    const seen = Object.create(null);
    let atOrAbove = 0;
    for (const v of list) {
      if (!v || !v.u || seen[v.u]) continue;
      seen[v.u] = 1;
      if (TrustPolicy.tierOf(v.r) <= myTier) atOrAbove++;
    }
    return atOrAbove === 0 ? 1 : 2;
  }

  // By chance, or the same device would always do all the work.
  function _shuffle(arr, rng) {
    const r = (typeof rng === "function") ? rng : Math.random;
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const k = Math.floor(r() * (i + 1));
      const t = a[i]; a[i] = a[k]; a[k] = t;
    }
    return a;
  }

  const HEAD_EVENTS = 3;   // the newest ones, copied by everyone at once: who sends and deletes does it fast

  function _headBoundary(positions) {
    if (!positions.length) return -Infinity;
    const sorted = positions.slice().sort((a, z) => a - z);
    const idx = Math.max(0, sorted.length - HEAD_EVENTS);
    return sorted[idx];
  }

  const BACKLOG_TRIGGER = 100;   // so far behind that waiting for a turn makes no sense

  function _bankedAt(l, id, floorL, floorId) {
    return l !== floorL ? l < floorL : String(id) <= String(floorId == null ? "" : floorId);
  }

  // floorL is needed (null: no floor yet). Up to the floor nothing needs a copy, and that keeps the work small.
  function owed(heldRaws, opts) {
    if (opts === null || typeof opts !== "object") {
      return { error: "opts-object-required", targets: [], owedTotal: 0 };
    }
    const o = opts;
    const myRank = o.myRank, myUserId = o.myUserId, settings = o.settings || {};
    const isLegal = o.isLegal, rng = o.rng;
    if (!("floorL" in o)) return { error: "floorL-required", targets: [] };
    const floorL = (typeof o.floorL === "number") ? o.floorL : null;
    const floorId = (typeof o.floorId === "string" && o.floorId) ? o.floorId : null;

    const cov = coverage(heldRaws);
    const seen = Object.create(null);
    const bands = [[], [], []];
    let bankedSkipped = 0;

    for (const r of (Array.isArray(heldRaws) ? heldRaws : [])) {
      if (!r || !r.event_id || seen[r.event_id]) continue;
      const l = (typeof r.l === "number") ? r.l : 0;
      if (floorL !== null && _bankedAt(l, r.event_id, floorL, floorId)) { bankedSkipped++; continue; }
      if (!eligible(r, myUserId, isLegal)) continue;
      seen[r.event_id] = 1;
      const vouchers = cov[r.event_id] || [];
      const myTierNow = TrustPolicy.tierOf(myRank);
      // My old copies count with the rank I had then. So after a promotion I owe those events again, on purpose.
      if (myUserId && vouchers.some((v) => v && v.u === myUserId && TrustPolicy.tierOf(v.r) <= myTierNow)) continue;
      const author = { u: r.sender || null, r: (typeof r.senderRank === "number") ? r.senderRank : null };
      if (!TrustPolicy.owesVouch(myRank, myUserId, author, vouchers, settings)) continue;
      const b = bandOf(vouchers, author, myRank, settings);
      if (b === null) continue;
      bands[b].push({ id: r.event_id, l: l, band: b });
    }

    const total = bands[0].length + bands[1].length + bands[2].length;
    const late = total >= BACKLOG_TRIGGER;
    const myTurns = TrustPolicy.tierOf(myRank);
    const positions = _criticalPositions(heldRaws, floorL, floorId);
    const headFloor = _headBoundary(positions);

    let targets = [];
    for (const band of bands) {
      const ready = band.filter((e) => {
        if (late) return true;
        if (e.l >= headFloor) return true;
        // A turn is counted in events and not in time, so every device counts the same.
        return Scheduler.turnsPassed(positions, e.l) >= myTurns;
      });
      targets = targets.concat(_shuffle(ready.map((e) => e.id), rng));
    }
    return { targets: targets, owedTotal: total, late: late, bankedSkipped: bankedSkipped,
             headFloor: headFloor, bands: bands.map((b) => b.length) };
  }

  function _criticalPositions(heldRaws, floorL, floorId) {
    const out = [];
    for (const r of (Array.isArray(heldRaws) ? heldRaws : [])) {
      if (!r || typeof r.l !== "number") continue;
      if (floorL !== null && floorL !== undefined && _bankedAt(r.l, r.event_id, floorL, floorId)) continue;
      const b = _body(r);
      if (!b || isNonCritical(b.t)) continue;
      out.push(r.l);
    }
    return out;
  }

  // --- Block-181  Send copies, and use them
  function bundleFor(heldRaws, ids, cap) {
    const n = (typeof cap === "number" && isFinite(cap) && cap > 0) ? Math.floor(cap) : 0;
    if (n <= 0 || !Array.isArray(ids) || !ids.length) return [];
    const byId = Object.create(null);
    for (const r of (Array.isArray(heldRaws) ? heldRaws : [])) {
      if (r && r.event_id && !byId[r.event_id]) byId[r.event_id] = r;
    }
    const out = [];
    for (const id of ids) {
      if (out.length >= n) break;
      const rec = byId[id] ? record(byId[id]) : null;
      if (rec) out.push(rec);
    }
    return out;
  }

  // Copies ride along with every event that is protected itself.
  function carries(type) {
    if (typeof type !== "string" || type.indexOf("ddjp.") !== 0) return false;
    return !isNonCritical(type);
  }

  const STANDALONE_BACKLOG = 20;
  const CARRIER_QUIET_MS = 30000;
  // Only then a message of its own: a deletion was seen, or much is waiting and nothing went out for a while.
  function needsStandalone(owedTotal, msSinceMyLastCarrier, holeDetected) {
    if (holeDetected) return true;
    return (owedTotal >= STANDALONE_BACKLOG) && (msSinceMyLastCarrier > CARRIER_QUIET_MS);
  }

  // Only from copies we have. Never ask others for a missing event: the answer could be a lie.
  function repairFrom(heldRaws) {
    const have = new Set();
    for (const r of (Array.isArray(heldRaws) ? heldRaws : [])) if (r && r.event_id) have.add(r.event_id);
    const out = [], seen = Object.create(null), anchored = Object.create(null);
    for (const r of (Array.isArray(heldRaws) ? heldRaws : [])) {
      const b = _body(r);
      if (!b || !Array.isArray(b.w)) continue;
      const carrierL = (typeof r.l === "number") ? r.l : (typeof b.l === "number" ? b.l : null);
      for (const rec of b.w) {
        if (!rec || typeof rec.i !== "string") continue;
        if (have.has(rec.i) || seen[rec.i]) continue;
        const v = verifyAgainstChain(rec, heldRaws);
        // Without proof it is kept, but it cannot count for the room yet. Against the proof: thrown away.
        if (!v.ok && v.why !== "no-anchor") continue;
        anchored[rec.i] = (v.why === "chain-anchored");
        // Nobody can copy what came after their own message. This one comes from another room.
        if (typeof rec.l === "number" && typeof carrierL === "number" && rec.l > carrierL) continue;
        const action = rebuild(rec.d);
        if (!action) continue;
        const body = (typeof rec.l === "number") ? Object.assign({ l: rec.l }, action) : action;
        seen[rec.i] = 1;
        out.push({
          event_id: rec.i,
          room_id: r.room_id || null,
          l: (typeof rec.l === "number") ? rec.l : undefined,
          senderRank: (typeof rec.r === "number") ? rec.r : 0,
          content: { body: JSON.stringify(body) },
          _repaired: true,
          _anchored: !!anchored[rec.i],
        });
      }
    }
    return out;
  }

  // May the device drop its stored event? Do not ask "do I still owe a copy" here: you never owe one of your own
  // events, and of those you may be the last holder.
  function mayRetire(eventL, vouchers, author, floorL, settings, myRank, eventId, floorId) {
    if (typeof floorL === "number" && typeof eventL === "number" && _bankedAt(eventL, eventId, floorL, floorId)) return true;
    return protectedForMe(vouchers, author, settings, myRank);
  }

  return {
    NON_CRITICAL_TYPES: NON_CRITICAL_TYPES.slice(), SIDE_PREFIX, isSide, isOld, isNonCritical, BUNDLE_TYPE, ENVELOPE_KEYS: ENVELOPE_KEYS.slice(),
    actionPayload, fingerprint, compact, rebuild, record, verifyRecord,
    commitFor, expectedHashFor, anchorsFor, verifyAgainstChain, acceptOriginal,
    rememberTombstone, tombstoneFor, forgetTombstones, reconstruct,
    eligible, coverage, protectedForMe, bandOf, owed, bundleFor, carries,
    needsStandalone, repairFrom, mayRetire,
    _criticalPositions,
  };
})();

if (typeof module !== "undefined" && module.exports) module.exports = { Vouch };
