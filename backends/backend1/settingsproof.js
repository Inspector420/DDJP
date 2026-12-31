// File-017  Settings proof
// Job:      proves which settings were in force at a save point, or says that it cannot tell. Only with this proof may old
//           events be forgotten
// Rules:    -
// Lessons:  Lesson-008  A save point cannot prove itself
// History:  -

// --- Block-131  What was read
// Settings have their own quiet channel, so all changes can be read, further back than the rest of the room.
const SettingsProof = (() => {

  const TYPE = "ddjp.room.settings";

  let _events = [];
  let _readFromL = null;
  let _readToL = null;
  let _reachedGenesis = false;
  let _verdict = { status: "not-yet-run", reason: "nothing-read", at: 0 };

  let _env = {
    now: () => Date.now(),
    pageSettings: null,
  };
  function attach(env) { _env = Object.assign({}, _env, env || {}); }

  // The same order as the room: position first, then the event ID.
  function _before(a, b) {
    const la = a.l || 0, lb = b.l || 0;
    if (la !== lb) return la < lb;
    return String(a.id) < String(b.id);
  }
  function _sort(list) {
    return list.slice().sort((a, b) => (_before(a, b) ? -1 : (_before(b, a) ? 1 : 0)));
  }

  function ingest(events) {
    const list = Array.isArray(events) ? events : [];
    let added = 0;
    const have = Object.create(null);
    for (const e of _events) have[e.id] = 1;
    for (const ev of list) {
      if (!ev || ev.type !== TYPE) continue;
      const id = ev.eventId || ev.event_id;
      if (!id || have[id]) continue;
      // The channel is the proof, never what the message says about itself.
      if (!Ranks.atLeast(ev.senderRank, "owner")) continue;
      const blob = ev.content && ev.content.s;
      _events.push({ id: id, l: (typeof ev.l === "number") ? ev.l : 0,
                     sender: ev.sender || null, rank: ev.senderRank,
                     blob: (blob && typeof blob === "object") ? blob : null });
      have[id] = 1;
      added++;
    }
    if (added) _events = _sort(_events);
    for (const ev of list) {
      const l = (typeof ev.l === "number") ? ev.l : null;
      if (l === null) continue;
      if (_readFromL === null || l < _readFromL) _readFromL = l;
      if (_readToL === null || l > _readToL) _readToL = l;
    }
    return { added: added, total: _events.length };
  }

  // Only for who really read back to the start.
  function markGenesisReached() { _reachedGenesis = true; }

  // Say which part you read, also when nothing was in it. Settings change rarely, so that is normal.
  function markReadFrom(l) {
    if (typeof l !== "number") return;
    if (_readFromL === null || l < _readFromL) _readFromL = l;
    if (l <= 0) _reachedGenesis = true;
  }

  function coverage() {
    return { fromL: _readFromL, toL: _readToL, reachedGenesis: _reachedGenesis, events: _events.length };
  }

  // --- Block-132  Which settings were in force
  // Three answers: this change, the defaults (eventId null), or known: false. Never read that last one as "defaults".

  // Above a save point its own answer can fill in what we did not read. But then the caller must hand it in.
  function _canAnswerAt(l, floorL, floorNames) {
    if (_reachedGenesis) return true;
    if (typeof floorL === "number" && floorL >= 0 && l > floorL
        && _readFromL !== null && _readFromL <= floorL + 1
        && floorNames !== undefined) {
      return true;
    }
    return false;
  }

  function inForceAt(l, id, floorL, floorNames) {
    if (typeof l !== "number") return { known: false, reason: "no-position" };
    if (!_canAnswerAt(l, floorL, floorNames)) {
      return { known: false, reason: "incomplete-reading", coverage: coverage() };
    }
    const target = { l: l, id: (id == null ? "\uffff" : id) };
    let winner = null;
    for (const e of _events) {
      if (_before(e, target) || (e.l === l && String(e.id) === String(id))) winner = e;
      else break;
    }
    // Nothing changed above the save point, so what the save point names still counts. That can be older than we read.
    if (!winner && !_reachedGenesis) {
      return { known: true, eventId: (floorNames === undefined ? null : floorNames),
               blob: null, fromFloor: true };
    }
    return { known: true, eventId: winner ? winner.id : null, blob: winner ? winner.blob : null };
  }

  // exact is false when we did not read far enough. Then the value may hold for longer than this says.
  function heldSince(key) {
    let s = StateDeriver.defaultSettings(), prev = s[key], since = _reachedGenesis ? 0 : null, changed = false;
    for (const e of _events) {
      if (e.blob) s = StateDeriver.applySettingsEvent(s, e.blob);
      if (s[key] !== prev) { since = e.l; changed = true; prev = s[key]; }
    }
    if (since === null) since = _events.length ? _events[0].l : null;
    return { value: prev, l: since, exact: changed || !!_reachedGenesis };
  }
  function valuesAt(l, id, floorL, floorNames) {
    const who = inForceAt(l, id, floorL, floorNames);
    if (!who.known) return { known: false, reason: who.reason, coverage: who.coverage };
    // Always with the room's own functions. An own copy of the limits would slowly become different.
    let s = StateDeriver.defaultSettings();
    const target = { l: l, id: (id == null ? "\uffff" : id) };
    for (const e of _events) {
      if (!(_before(e, target) || (e.l === l && String(e.id) === String(id)))) break;
      if (e.blob) s = StateDeriver.applySettingsEvent(s, e.blob);
    }
    return { known: true, eventId: who.eventId, settings: s };
  }

  // --- Block-133  Check what a save point says
  // Two questions: was this change really the one in force there, and does it give these settings? A wrong answer is
  // only noted, and changes nothing in the room. It only keeps this tab from forgetting.
  function checkClaim(claimed, blob) {
    return StateDeriver.settingsClaimVerdict(claimed, blob);
  }

  function proveClaim(opts) {
    const o = opts || {};
    const claimed = o.claimed, namedId = o.settingsFrom, atL = o.atL, floorL = o.floorL;
    const floorNames = o.floorNames;

    // Every room starts with a settings event, so a save point can always name one. Do not compare with our own
    // defaults: another version of the app can have other ones.
    if (namedId == null) return _record("unverifiable", "names-no-settings-event");

    const who = inForceAt(atL, namedId, floorL, floorNames);
    if (!who.known) return _record("unverifiable", "cannot-establish-which-event-governed");
    if (String(who.eventId) !== String(namedId)) {
      // A real change, but a newer one was already in force.
      return _record("mismatched", "named-event-was-superseded",
        { named: namedId, governing: who.eventId });
    }

    const named = _events.find((e) => String(e.id) === String(namedId));
    if (!named) return _record("unverifiable", "named-event-not-read");
    const v = checkClaim(claimed, named.blob);
    if (v.verdict === "match") return _record("validated", null);
    if (v.verdict === "mismatch") return _record("mismatched", v.reason);
    return _record("unverifiable", v.reason);
  }

  function _record(status, reason, detail) {
    _verdict = { status: status, reason: reason || null, at: _env.now() };
    if (detail) _verdict.detail = detail;
    return Object.assign({}, _verdict);
  }

  function verdict() { return Object.assign({}, _override || _verdict); }

  let _override = null;
  function _setVerdictForTest(v) { _override = v || null; }
  // Everything that is not "validated" means no.
  function licensesForget() { return verdict().status === "validated"; }

  // --- Block-134  Read further back
  // Only two reasons mean that we did not read enough. "mismatched" is final: do not read on for a nicer answer.
  function needsDeeperRead() {
    if (_reachedGenesis) return false;
    const v = verdict();
    if (v.status !== "unverifiable") return false;
    return v.reason === "cannot-establish-which-event-governed" ||
           v.reason === "named-event-not-read";
  }

  // toL: how far back. The app always reads to the start, because the proof needs that.
  async function readBack(toL) {
    if (typeof _env.pageSettings !== "function") return { ok: false, reason: "no-pager" };
    const from = (typeof toL === "number") ? toL : 0;
    if (_reachedGenesis) return { ok: true, reason: "already-complete", added: 0 };
    if (_readFromL !== null && _readFromL <= from) return { ok: true, reason: "already-covered", added: 0 };
    let events = null;
    try { events = await _env.pageSettings(from, _readFromL === null ? Infinity : _readFromL); }
    catch (e) { return { ok: false, reason: "page-threw" }; }
    if (!Array.isArray(events)) return { ok: false, reason: "page-failed" };
    const r = ingest(events);
    markReadFrom(from);
    if (from <= 0) _reachedGenesis = true;
    return { ok: true, added: r.added, total: r.total };
  }

  function reset() {
    _events = []; _readFromL = null; _readToL = null; _reachedGenesis = false;
    _verdict = { status: "not-yet-run", reason: "nothing-read", at: 0 };
  }

  function known() { return _events.slice(); }

  return {
    TYPE, attach, ingest, markGenesisReached, markReadFrom, coverage, _setVerdictForTest,
    inForceAt, valuesAt, heldSince, checkClaim, proveClaim, verdict, licensesForget, needsDeeperRead,
    readBack, reset, known,
  };
})();

if (typeof module !== "undefined" && module.exports) module.exports = { SettingsProof };
