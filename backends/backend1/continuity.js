// File-007  Continuity
// Job:      tells if this device misses a part of the history of the room. It only looks: Vouch repairs, Floor takes save
//           points, Playback starts songs
// Rules:    Rule-122  Missing something real? Start no song
//           Rule-058  Not connected means: I have nothing
// Lessons:  -
// History:  -

// --- Block-022  What it gets, and who hears of a gap
const Continuity = (() => {

  const STUCK_CYCLES = 6;   // checks that a real gap may last before it is called stuck

  let _env = {
    held: null,
    floorL: null,   // -1: no floor
    // The play that the state in the floor calls "now playing": the one missing parent that is not a gap.
    bankedPi: null,
    settings: () => ({}),
  };
  function attach(env) { _env = Object.assign({}, _env, env || {}); }

  let _gaps = Object.create(null);
  let _cycle = 0;
  const _listeners = [];
  function onChange(fn) { if (typeof fn === "function" && _listeners.indexOf(fn) < 0) _listeners.push(fn); }
  function _emit(ev) { for (const fn of _listeners) { try { fn(ev); } catch (e) {} } }

  function _body(raw) {
    try {
      if (!raw || !raw.content || typeof raw.content.body !== "string") return null;
      const b = JSON.parse(raw.content.body);
      return (b && typeof b === "object") ? b : null;
    } catch (e) { return null; }
  }

  // --- Block-023  Which event is missing, and was it real
  // Anyone can name a parent that never was. So a gap counts only with evidence: Matrix still has the empty shell of
  // it,
  // a copy fits what a later event says, two people name the same fingerprint, or, from ranks that count, one person made a
  // copy or two built on it.
  // Rules:    Rule-018  Trust a copy only when a later event confirms it

  // Only these need their parent. Votes and saves name one too, but losing it costs only that vote.
  const CHAIN_TYPES = ["ddjp.dj.play", "ddjp.dj.skip", "ddjp.media.skip"];

  // scan: the events that may ask for a parent. haveFrom: everything we hold, also below the floor. Never the same
  // list, or the event at the edge of the floor always looks missing.
  function missingParents(scan, haveFrom, bankedPi) {
    const have = new Set();
    const holdings = Array.isArray(haveFrom) ? haveFrom : (Array.isArray(scan) ? scan : []);
    for (const r of holdings) if (r && r.event_id) have.add(r.event_id);
    const out = [];
    for (const r of (Array.isArray(scan) ? scan : [])) {
      const b = _body(r);
      if (!b) continue;
      if (CHAIN_TYPES.indexOf(b.t) < 0) continue;
      if (bankedPi && b.p === bankedPi) continue;
      if (typeof b.p === "string" && b.p && !have.has(b.p)) {
        if (out.indexOf(b.p) < 0) out.push(b.p);
      }
    }
    return out;
  }

  const BUILDERS_NEEDED = 2;   // people who name the same parent; one could invent it alone

  // Softer than elsewhere on purpose: my own rank does not matter. Waiting for nothing costs a moment, a split room
  // never heals. Ranks that count for nobody do not count here either, so throwaway accounts cannot stop a room.
  function _counts(rank, settings) {
    const rows = (settings && Array.isArray(settings.vouchTable)) ? settings.vouchTable
               : Ranks.defaultVouchTable();
    const tier = TrustPolicy.tierOf(rank);
    const row = rows[tier];
    const n = row && row.enough;
    return (typeof n === "number" && isFinite(n) && n >= 1);
  }

  // Proof first, whoever brought it. Rank only decides when there is no proof. Nobody makes copies of the events of
  // the owner, so a missing one mostly has no evidence, and the music goes on.
  function corroboration(parentId, held, settings) {
    if (typeof Vouch !== "undefined" && Vouch.tombstoneFor && Vouch.tombstoneFor(parentId)) {
      return { vouchedBy: 0, builtOnBy: 0, ignoredBelowFloor: 0,
               proven: true, via: "matrix-tombstone", corroborated: true };
    }
    const proof = _chainProof(parentId, held);
    if (proof.proven) {
      return { vouchedBy: 0, builtOnBy: 0, ignoredBelowFloor: 0,
               proven: true, via: proof.via, corroborated: true };
    }

    let vouchedBy = 0, builtOnBy = 0, ignoredBelowFloor = 0;   // ignoredBelowFloor: by ranks that count for nobody. This is not the floor of the room
    const seenVouchers = Object.create(null), seenBuilders = Object.create(null);
    for (const r of (Array.isArray(held) ? held : [])) {
      const b = _body(r);
      if (!b) continue;
      const rank = (typeof r.senderRank === "number") ? r.senderRank : null;
      if (!_counts(rank, settings)) {
        if ((Array.isArray(b.w) && b.w.some((rec) => rec && rec.i === parentId)) || b.p === parentId) {
          ignoredBelowFloor++;
        }
        continue;
      }
      if (Array.isArray(b.w)) {
        for (const rec of b.w) {
          if (rec && rec.i === parentId && r.sender && !seenVouchers[r.sender]) {
            seenVouchers[r.sender] = 1; vouchedBy++;
          }
        }
      }
      if (b.p === parentId && r.sender && !seenBuilders[r.sender]) {
        seenBuilders[r.sender] = 1; builtOnBy++;
      }
    }
    return { vouchedBy: vouchedBy, builtOnBy: builtOnBy, ignoredBelowFloor: ignoredBelowFloor,
             proven: false, via: null,
             corroborated: (vouchedBy > 0 || builtOnBy >= BUILDERS_NEEDED) };
  }

  function _chainProof(parentId, held) {
    if (typeof Vouch === "undefined" || !Vouch.verifyAgainstChain) return { proven: false };
    for (const r of (Array.isArray(held) ? held : [])) {
      const b = _body(r);
      if (!b || !Array.isArray(b.w)) continue;
      for (const rec of b.w) {
        if (!rec || rec.i !== parentId) continue;
        if (Vouch.verifyAgainstChain(rec, held).ok) return { proven: true, via: "record-matches-anchor" };
      }
    }
    const a = Vouch.anchorsFor(parentId, held);
    if (a.agree && a.hash !== null && a.authors >= BUILDERS_NEEDED) {
      return { proven: true, via: "independent-anchors-agree" };
    }
    return { proven: false };
  }

  // --- Block-024  May I start the next song
  // whole: yes. suspect: a gap without evidence, go on. short: a real gap, wait. If everybody misses the same event,
  // they all wait, and nothing splits.
  // Rules:    Rule-016  Order is the position first, then the event ID

  // Up to the floor all is counted already, so nothing there can be a gap. Without floorId, the whole position counts
  // as above it.
  function aboveFloor(held, floorL, floorId) {
    const list = Array.isArray(held) ? held : [];
    if (typeof floorL !== "number" || floorL < 0) return list;
    const bid = String(floorId == null ? "" : floorId);
    return list.filter((r) => {
      const l = (typeof r.l === "number") ? r.l : 0;
      return l !== floorL ? l > floorL : String(r.event_id) > bid;
    });
  }

  // Tests look here: it must stay empty.
  let _unbounded = [];
  function unboundedCalls() { return _unbounded.slice(); }
  function _resetUnboundedForTest() { _unbounded = []; }

  // Always hand over the floor, its last event and bankedPi. A device that forgot old events otherwise waits for its
  // own forgotten song.
  function mayAdvance(held, settings, floorL, bankedPi, floorId) {
    // A caller forgot the floor. That is a fault in the code, and it may not stop the music.
    if (floorL === undefined) {
      _unbounded.push({ at: Date.now(), held: Array.isArray(held) ? held.length : null });
      const _msg = "Continuity: mayAdvance asked WITHOUT a floor bound — answering `unbounded`, " +
                   "which protects nothing. The caller did not state its floor.";
      try {
        if (typeof Logger !== "undefined" && Logger.warn) Logger.warn(_msg);
        else if (typeof console !== "undefined" && console.warn) console.warn(_msg);
      } catch (e) {
        try { console.warn(_msg); } catch (e2) {}
      }
      return { ok: true, state: "unbounded", reason: "floorL-not-stated" };
    }
    const all = Array.isArray(held) ? held : [];
    const bounded = aboveFloor(all, floorL, floorId);
    const missing = missingParents(bounded, all, bankedPi);
    if (!missing.length) return { ok: true, state: "whole" };
    const corroborated = [], suspect = [];
    for (const id of missing) {
      (corroboration(id, all, settings).corroborated ? corroborated : suspect).push(id);
    }
    if (corroborated.length) {
      return { ok: false, state: "short", corroborated: corroborated, suspect: suspect,
               reason: "corroborated-gap" };
    }
    return { ok: true, state: "suspect", suspect: suspect,
             reason: "uncorroborated-gap-ignored" };
  }

  // --- Block-025  Regular check
  // Worked out again every time, because a gap can open and close at any moment.
  function check() {
    if (typeof _env.held !== "function") {
      return { ok: false, state: "unattached", reason: "no-held-source" };
    }
    // Still loading: then everything is missing, and it says nothing.
    if (typeof Session !== "undefined" && Session.mayAuthor && !Session.mayAuthor()) {
      return { ok: false, state: "not-live", reason: "catching-up" };
    }
    _cycle++;
    const all = _env.held() || [];
    const floorL = (typeof _env.floorL === "function") ? _env.floorL() : -1;
    let bankedPi = null;
    try { if (typeof _env.bankedPi === "function") bankedPi = _env.bankedPi(); } catch (e) { bankedPi = null; }
    const v = mayAdvance(all, _env.settings(), floorL, bankedPi);

    const seen = Object.create(null);
    for (const id of (v.corroborated || []).concat(v.suspect || [])) {
      seen[id] = 1;
      if (!_gaps[id]) {
        _gaps[id] = { firstSeen: _cycle, cycles: 0, corroborated: (v.corroborated || []).indexOf(id) >= 0 };
        _emit({ kind: "gap-opened", id: id, corroborated: _gaps[id].corroborated });
      } else {
        _gaps[id].cycles = _cycle - _gaps[id].firstSeen;
        const nowCorr = (v.corroborated || []).indexOf(id) >= 0;
        if (nowCorr && !_gaps[id].corroborated) {
          _gaps[id].corroborated = true;
          _emit({ kind: "gap-corroborated", id: id });
        }
      }
    }
    for (const id in _gaps) {
      if (!seen[id]) { delete _gaps[id]; _emit({ kind: "gap-filled", id: id }); }
    }

    const stuck = stuckGaps();
    if (stuck.length) _emit({ kind: "stuck", ids: stuck, cycles: STUCK_CYCLES });
    return Object.assign({}, v, { stuck: stuck });
  }

  // Real gaps that stay open. Only told, nobody acts on it yet.
  function stuckGaps() {
    const out = [];
    for (const id in _gaps) {
      const g = _gaps[id];
      if (g.corroborated && g.cycles >= STUCK_CYCLES) out.push(id);
    }
    return out;
  }

  function gaps() {
    const out = {};
    for (const id in _gaps) out[id] = Object.assign({}, _gaps[id]);
    return out;
  }

  function reset() { _gaps = Object.create(null); _cycle = 0; _unbounded = []; }

  return {
    STUCK_CYCLES, attach, onChange, check, mayAdvance, missingParents, corroboration,
    stuckGaps, gaps, reset, unboundedCalls, _resetUnboundedForTest,};
})();

if (typeof module !== "undefined" && module.exports) module.exports = { Continuity };
