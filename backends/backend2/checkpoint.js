// File-023  Bot room save points
// Job:      keeps the save points that the bot wrote, chooses the one that counts, and builds the next one
// Rules:    Rule-109  All devices must choose the same save point
// Lessons:  -
// History:  -

// --- Block-186  Which save point counts
// Simpler than in a shared room: only the bot (or the owner) can write them, and they stand between the events they
// cover. So nobody has to vote or compare.
const B2Checkpoint = (() => {
  const TYPE = "ddjp.checkpoint";

  let _floor = null;
  let _floorAt = null;   // server time, or null
  let _held = [];
  let _pos = 0;
  let _refused = [];
  let _floorLog = null;   // where it stands in the log: { l, id, pos }

  // Each one holds a whole room, so this list must stay short.
  const MAX_HELD = 24;
  const MAX_REFUSED = 50;

  function reset() {
    _floor = null; _floorAt = null; _held = []; _pos = 0; _refused = [];
    _floorLog = null;
  }
  function _laterInLog(a, b) {
    if (!b) return true;
    if (typeof a.l === "number" && typeof b.l === "number") return CheckpointFormat.laterInLog(a, b);
    return a.pos > b.pos;
  }
  function _compare(a, b) {
    if (a.cp.n !== b.cp.n) return { c: a.cp.n > b.cp.n ? 1 : -1, by: "n" };
    if (a.place.l === b.place.l && a.place.id === b.place.id && a.place.pos === b.place.pos) return { c: 0, by: "same" };
    return { c: _laterInLog(a.place, b.place) ? 1 : -1, by: "position" };
  }

  function _refuse(rec) {
    _refused.push(rec);
    while (_refused.length > MAX_REFUSED) _refused.shift();
  }

  function verify(cp) {
    try { return CheckpointFormat.verify(cp); } catch (e) { return false; }
  }

  function observe(cp, meta) {
    const pos = _pos++;
    const at = (meta && typeof meta.at === "number") ? meta.at : null;
    const id = (meta && meta.id) || null;

    if (!cp || typeof cp.n !== "number") {
      _refuse({ id, why: "not a checkpoint" });
      return { adopted: false, why: "not a checkpoint" };
    }
    // We trust who wrote it, but the text can still be damaged.
    if (!verify(cp)) {
      _refuse({ id, n: cp.n, why: "fingerprint does not verify" });
      return { adopted: false, why: "fingerprint does not verify" };
    }

    // Loading old messages can bring the same one again.
    if (_held.some((h) => (id !== null && h.id === id) || (h.cp && h.cp.h === cp.h))) {
      return { adopted: false, why: "already held", duplicate: true };
    }

    const place = { l: (meta && typeof meta.l === "number") ? meta.l : null, id: id, pos: pos };
    const entry = { id, n: cp.n, at, cp, l: place.l, place: place };
    _held.push(entry);
    while (_held.length > MAX_HELD) _held.shift();

    if (_floor) {
      const cmp = _compare({ cp: cp, place: place }, { cp: _floor, place: _floorLog });
      if (cmp.c <= 0) {
        if (cmp.by === "n") {
          _refuse({ id, n: cp.n, why: "older than the adopted floor" });
          return { adopted: false, why: "the floor only moves forward" };
        }
        _refuse({ id, n: cp.n, why: "same position, earlier in the log" });
        return { adopted: false, why: "later in the log wins a tie" };
      }
    }
    const chained = !_floor || !cp.prev || cp.prev === _floor.h;
    _floor = cp;
    _floorAt = at;
    _floorLog = place;
    return { adopted: true, n: cp.n, chained: chained };
  }

  function floor() { return _floor; }
  function floorAt() { return _floorAt; }
  function held() {
    return _held.map((h) => ({ id: h.id, n: h.n, at: h.at, l: (typeof h.l === "number") ? h.l : null,
      floorL: (h.cp && typeof h.cp.floorL === "number") ? h.cp.floorL : null,
      thin: !!(h.cp && h.cp.thin === true) }));
  }
  function refused() { return _refused.slice(); }

  function byId(id) {
    for (const h of _held) if (h.id === id) return h.cp;
    return null;
  }

  // --- Block-187  Make the next one
  function seal(state, opts) {
    const o = opts || {};
    if (!o.isRunner) return { ok: false, reason: "only the runner seals in this room type" };
    if (!state || typeof state !== "object") return { ok: false, reason: "nothing to seal" };

    const n = _floor ? _floor.n + 1 : 1;
    const prev = _floor ? _floor.h : null;
    const floorL = (typeof o.floorL === "number") ? o.floorL : null;
    const covers = (typeof o.covers === "string") ? o.covers : null;
    const h = CheckpointFormat.fingerprint(n, prev, state, floorL, false, covers);
    return { ok: true, cp: { t: TYPE, n: n, prev: prev, seed: state, floorL: floorL, thin: false, covers: covers, h: h } };
  }

  return { TYPE, reset, observe, verify, seal, floor, floorAt, held, refused, byId };
})();
