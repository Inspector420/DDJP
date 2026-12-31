// File-004  Checkpoint
// Job:      decides when this device may write a save point (checkpoint) of a shared room, and writes it. A save point says:
//           this is the room now, so nobody needs the older events. In a bot room the bot makes them
// Rules:    Rule-084  Take the owner's save point without checking it
//           Rule-058  Not connected means: I have nothing
// Lessons:  Lesson-023  Counting in the page broke the pace of saving
// History:  History-003  When the bot goes before the owner
// Protected: the fields of a save point and its fingerprint: devices that know another form refuse it

// --- Block-015  What it remembers of its own saves
const Checkpoint = (() => {

  const TYPE = CheckpointFormat.TYPE;   // checkpointformat.js must be loaded before this file

  let _seq = 0;   // my own count; it cannot be compared with that of others
  let _lastOwnSealAt = 0;
  let _lastSealHead = 0;
  let _sealedThroughL = null;   // how far it is saved, as a position. A count of events gets smaller when old ones are forgotten

  function _highestL(log) {
    let top = null;
    for (const e of (Array.isArray(log) ? log : [])) {
      if (e && typeof e.l === "number" && isFinite(e.l) && (top === null || e.l > top)) top = e.l;
    }
    return top;
  }
  let _sealedSinceArrival = false;
  let _sealing = false;
  let _gapFirstSeenAt = 0;   // when this device itself first saw that something is missing

  let _env = {
    now: () => Date.now(),
    log: () => [],
    thin: () => false,
    held: () => [],
    settings: () => ({}),
    myRank: () => null,
    myUserId: () => null,
    amOwner: () => false,
    isLegal: () => null,
    send: null,
    holdForWitness: () => ({ hold: false, remainingMs: 0, cycleMs: 0, capped: false }),
  };
  function attach(env) { _env = Object.assign({}, _env, env || {}); }

  // Always made by the reducer itself, so a save point and the room can never differ. It grows
  // with the people and songs of now, not with the age of the room.
  function build(segment, priorSeed) {
    return StateDeriver.buildSeed(segment, priorSeed);
  }

  // --- Block-016  May I save now
  // Every "no" has a name, for the app log. The pace is counted from the floor, in the time of the server: everybody
  // is due
  // at the same moment then, and the order by rank decides who goes first. Never mix in the clock of this device.
  function maySeal(now) {
    // My own sums say that the floor is wrong, or I cannot tell: do not save, someone else will.
    try { if (typeof _env.disagrees === "function" && _env.disagrees() === true) return { ok: false, reason: "my-view-disagrees" }; }
    catch (e) { return { ok: false, reason: "my-view-disagrees-unknown" }; }
    if (!_env.send) return { ok: false, reason: "nowhere-to-post" };

    // Still loading? Then "now" would be a moment in the past, and others would believe it.
    if (typeof Session !== "undefined" && Session.mayAuthor && !Session.mayAuthor()) {
      return { ok: false, reason: "not-live", phase: Session.phase ? Session.phase() : null };
    }

    const settings = _env.settings() || {};
    const cooldown = Dials.live(settings, "checkpointCooldownMs");

    const _log = _env.log();
    const anchorTs = _env.floorTs ? _env.floorTs() : null;
    const sinceFloor = (typeof anchorTs === "number") ? (_newestTs(_log) - anchorTs) : Infinity;

    // Only for the moments that my own save point is on its way back. This is no second pace.
    const sentAgo = _lastOwnSealAt ? (now - _lastOwnSealAt) : Infinity;
    const _step = Dials.live(settings, "checkpointRankOffsetMs");
    const reentrancyMs = Math.min(cooldown, Ranks.TIER_COUNT * _step);

    // Each rank waits a step longer, here too: in a quiet room every device looks at another moment.
    const ladderMs = Ranks.staggerMs(_env.myRank(), _step, () => 0, (typeof _env.rung === "function") ? _env.rung() : null);
    const cooldownDue = (sinceFloor >= cooldown + ladderMs) && (sentAgo >= reentrancyMs);

    // Only events that changed the room. Otherwise copies, half of all events, would ask for save points by themselves.
    const head = _countable(_log);
    const every = Dials.live(settings, "checkpointEvery");
    const floorPos = _env.floorPos ? _env.floorPos() : null;
    const floorHead = (typeof floorPos === "number" && floorPos >= 0)
      ? _countable(_log.filter((e) => typeof e.l === "number" && e.l <= floorPos)) : 0;

    const mark = (typeof floorPos === "number" && floorPos >= 0)
      ? (_sealedThroughL === null ? floorPos : Math.max(_sealedThroughL, floorPos))
      : _sealedThroughL;
    let changed;
    if (mark !== null) {
      changed = _countable(_log.filter((e) => typeof e.l === "number" && e.l > mark));
    } else {
      const raw = head - Math.max(floorHead, _lastSealHead);
      // Never make this 0. A stuck room would then look like a quiet one.
      if (raw < 0) {
        _sealedThroughL = _highestL(_log);
        Logger.error("Checkpoint: seal counter drifted (" + raw + " new events) — a banked TALLY " +
                     "was compared against a trimmed log. Re-basing onto log position " +
                     _sealedThroughL + "; sealing resumes from there.");
        return { ok: false, reason: "counter-drift", newEvents: raw, rebasedTo: _sealedThroughL };
      }
      changed = raw;
    }

    const countDue = changed >= every;

    if (changed < 0) {
      Logger.error("Checkpoint: seal counter went negative (" + changed + ") after the drift " +
                   "check — the position arithmetic is wrong, not the anchor");
      return { ok: false, reason: "counter-drift", newEvents: changed };
    }
    if (changed === 0) {   // a quiet room costs nothing
      return { ok: false, reason: "nothing-changed", newEvents: changed };
    }

    const ownerFirst = _env.amOwner() && !_sealedSinceArrival && cooldownDue;
    if (!ownerFirst && !cooldownDue && !countDue) {
      return { ok: false, reason: "not-due", sinceFloor: sinceFloor, newEvents: changed,
               ladderMs: ladderMs, cooldownMs: cooldown };
    }

    const hold0 = _env.holdForWitness(now);   // something was just deleted and may still come back
    if (hold0 && hold0.hold) return { ok: false, reason: "witness-hold", remainingMs: hold0.remainingMs };
    // We waited long enough, while more and more went missing.
    const cappedOver = (hold0 && hold0.capped) ? "hold-capped" : null;

    if (_env.amOwner()) {
      // The owner is asked something else, on purpose. Everybody takes the save point of the owner without checking, so
      // it may have no hole. For the others: is everything since the floor protected?
      const whole = _wholeView();
      if (!whole.ok) {
        // Wait one round of repair. This device starts counting itself, because it may have come in after the deletion.
        const cycle = (hold0 && typeof hold0.cycleMs === "number" && hold0.cycleMs > 0)
          ? hold0.cycleMs : 6000;
        if (_gapFirstSeenAt === 0) _gapFirstSeenAt = now;
        const waited = now - _gapFirstSeenAt;
        if (waited < cycle) {
          return { ok: false, reason: "waiting-for-repair",
                   remainingMs: cycle - waited, detail: whole.reason };
        }
        // Nobody could bring it back. The owner saves anyway, or the room could never go on.
        return { ok: true, mode: "owner-unstick", ownerFirst: ownerFirst, over: whole.reason, cappedOver: cappedOver };
      }
      _gapFirstSeenAt = 0;
      return { ok: true, mode: "owner-complete", ownerFirst: ownerFirst, cappedOver: cappedOver };
    }

    const cov = coverageVerdict();
    if (!cov.ok) return { ok: false, reason: cov.reason };

    return { ok: true, mode: cov.mode, ownerFirst: ownerFirst, cappedOver: cappedOver };
  }

  // --- Block-017  Is all protected, how much changed, is it complete
  // Rules:    Rule-016  Order is the position first, then the event ID

  // Only what came after my own floor, and enough for my own rank. Over the whole past the answer would always be no.
  function coverageVerdict() {
    const settings = _env.settings() || {};
    const me = _env.myUserId();
    const myRank = _env.myRank();
    const floorL = (typeof Floor !== "undefined" && Floor.position) ? Floor.position() : -1;
    const held = _env.held() || [];
    const isLegal = _env.isLegal();
    let _bidCov = "";
    try { const _b = (typeof Floor !== "undefined" && Floor.boundaryOf && Floor.current) ? Floor.boundaryOf(Floor.current()) : null;
          _bidCov = String((_b && _b.id) || ""); } catch (e) {}

    const span = [];
    for (const r of held) {
      const l = (typeof r.l === "number") ? r.l : 0;
      if (floorL >= 0 && (l !== floorL ? l < floorL : String(r.event_id) <= _bidCov)) continue;
      if (!Vouch.eligible(r, null, isLegal)) continue;
      span.push(r);
    }
    if (!span.length) return { ok: true, mode: "empty-span" };

    const cov = Vouch.coverage(held);
    let roomInSpec = true;
    for (const r of span) {
      const a = { u: r.sender || null, r: (typeof r.senderRank === "number") ? r.senderRank : null };
      if (!Vouch.protectedForMe(cov[r.event_id] || [], a, settings, myRank)) { roomInSpec = false; break; }
    }
    if (roomInSpec) return { ok: true, mode: "coverage" };

    // Others did not copy enough? Then it is also good when I copied every event myself.
    const selfOn = Dials.live(settings, "selfWitnessCheckpoint") !== false;
    if (!selfOn) return { ok: false, reason: "unwitnessed" };
    for (const r of span) {
      if (r.sender === me) continue;
      const vouchers = cov[r.event_id] || [];
      let byMe = false;
      for (const v of vouchers) { if (v && v.u === me) { byMe = true; break; } }
      if (!byMe) return { ok: false, reason: "unwitnessed" };
    }
    return { ok: true, mode: "self" };
  }

  function _newestTs(log) {
    const list = Array.isArray(log) ? log : [];
    let m = 0;
    for (const e of list) if (e && typeof e.ts === "number" && e.ts > m) m = e.ts;
    return m;
  }

  // Also used for counts from other files, because counts from two different ways cannot be compared. Without
  // isLegal every event counts: better too soon than never.
  function _countable(log) {
    const list = Array.isArray(log) ? log : [];
    try {
      if (typeof Vouch === "undefined" || typeof Vouch.isNonCritical !== "function") return list.length;
      let isLegal = null;
      try { isLegal = _env.isLegal ? _env.isLegal() : null; } catch (e) { isLegal = null; }
      let n = 0;
      for (const e of list) {
        const t = (e && e.content && e.content.t) || (e && e.type) || null;
        if (t && Vouch.isNonCritical(t)) continue;
        if (typeof isLegal === "function") {
          const id = e && (e.eventId || e.event_id);
          if (id && !isLegal(id)) continue;
        }
        n++;
      }
      return n;
    } catch (err) { return list.length; }
  }

  // Hand over the floor and its song, or the owner waits for an event that this device forgot itself.
  function _wholeView() {
    try {
      if (typeof Continuity === "undefined" || !Continuity.mayAdvance) return { ok: true };
      let _banked = null;
      try { const _sd = (typeof Floor !== "undefined" && Floor.seed) ? Floor.seed() : null;
            _banked = (_sd && _sd.nowPlaying && _sd.nowPlaying.pi) || null; } catch (e) {}
      let _fid = null;
      try { const _b = (typeof Floor !== "undefined" && Floor.boundaryOf && Floor.current) ? Floor.boundaryOf(Floor.current()) : null;
            _fid = (_b && _b.id) || null; } catch (e) {}
      const v = Continuity.mayAdvance(_env.held() || [], _env.settings() || {},
                                      (typeof Floor !== "undefined" && Floor.position) ? Floor.position() : -1,
                                      _banked, _fid);
      if (v.state === "short") return { ok: false, reason: "corroborated-gap" };
      return { ok: true };
    } catch (e) { return { ok: true }; }
  }

  // --- Block-018  Write it
  async function seal() {
    if (_sealing) return { ok: false, reason: "already-sealing" };
    const now = _env.now();
    const gate = maySeal(now);
    if (!gate.ok) return gate;

    if (gate.cappedOver || gate.mode === "owner-unstick") {
      try {
        if (typeof Logger !== "undefined" && Logger.warn) {
          Logger.warn("Checkpoint: sealing over an unrepaired hole — mode=" + gate.mode +
            (gate.over ? " over=" + gate.over : "") +
            (gate.cappedOver ? " (" + gate.cappedOver + ")" : ""));
        }
      } catch (e) {}
    }

    _sealing = true;
    try {
      const log = _env.log();
      const floor = (typeof Floor !== "undefined" && Floor.current) ? Floor.current() : null;
      const seg = _segmentSince(floor, log);
      if (!seg) {
        // The floor cannot be placed in what we hold. Then nobody could check this save point.
        return { ok: false, reason: "cannot-place-floor" };
      }
      if (!seg.events.length) return { ok: false, reason: "nothing-new" };

      const last = seg.events[seg.events.length - 1];
      const covers = CheckpointFormat.coversOf(seg.events[0].eventId, last.eventId);
      const seed = build(seg.events, seg.priorSeed);
      const floorL = (typeof last.l === "number") ? last.l : null;

      _seq += 1;
      const n = floor ? floor.n + 1 : _seq;
      const prev = floor ? floor.h : null;
      // thin: made without the oldest events. In the fingerprint, so nobody can take it out on the way.
      const thin = (typeof _env.thin === "function") ? !!_env.thin() : false;

      const h = CheckpointFormat.fingerprint(n, prev, seed, floorL, thin, covers);
      const cp = { t: TYPE, n: n, prev: prev, seed: seed, h: h,
                   covers: covers, floorL: floorL, thin: thin, by: _env.myUserId(), dv: 1 };

      // The device only goes in the app log, never in the save point. Two tabs of one person may both save.
      Logger && Logger.info && Logger.info("Checkpoint: sealing n=" + n + " floorL=" + floorL +
        " as " + _env.myUserId() +
        (typeof _env.myDeviceId === "function" ? " device=" + (_env.myDeviceId() || "?") : "") +
        " — two devices of one account seal independently and both are legitimate");
      await _env.send(TYPE, cp);

      _lastOwnSealAt = _env.now();
      _lastSealHead = _countable(log);
      _sealedThroughL = _highestL(log);
      _sealedSinceArrival = true;

      if (typeof Floor !== "undefined" && Floor.adopt) {
        // I worked it out myself, so it is my floor at once.
        Floor.adopt({ floor: Object.assign({ u: _env.myUserId() }, cp), tier: null }, true);
      }
      return { ok: true, checkpoint: cp, mode: gate.mode };
    } catch (e) {
      return { ok: false, reason: "threw", detail: (e && e.message) || "unknown" };
    } finally { _sealing = false; }
  }

  function _segmentSince(floor, log) {
    if (!floor) return { events: log, priorSeed: undefined };
    const b = Floor.boundaryOf(floor, log);
    if (!b) return null;
    return { events: Floor.afterBoundary(log, b.l, b.id), priorSeed: floor.seed };
  }

  // --- Block-019  Wait for my turn
  // The bot first, then the owner, then each rank a step later. A device that takes a new floor is not due any more. So
  // only the first one saves, and when that one is gone, the next goes by itself.
  function slotSpec(extra) {
    const s = _env.settings() || {};
    const step = Dials.live(s, "vouchJitter");
    return Object.assign({
      rank: () => _env.myRank(),
      spacing: () => Dials.live(s, "checkpointRankOffsetMs"),
      rung: () => (typeof _env.rung === "function" ? _env.rung() : null),
      minDelayMs: Math.floor(step / 2),   // also for the first in line: time to see that the room moves
    }, extra || {});
  }

  function planSeal() {
    if (typeof Scheduler === "undefined") return { ok: false, reason: "no-scheduler" };
    const headAtPlan = _env.log().length;
    return Scheduler.plan("checkpoint:seal", slotSpec({
      stillNeeded: () => {
        // Something came in while we waited, so this is not "now" any more. The next song or the timer asks again.
        if (_env.log().length !== headAtPlan) return false;
        return maySeal(_env.now()).ok;
      },
      run: () => { seal(); },
    }));
  }

  // Taking the floor of someone else is not a save of mine: never set _lastOwnSealAt here.
  function noteAdopted(now, floorHead, floorPos) {
    if (typeof floorHead === "number" && floorHead > _lastSealHead) _lastSealHead = floorHead;
    if (typeof floorPos === "number" && floorPos >= 0 &&
        (_sealedThroughL === null || floorPos > _sealedThroughL)) _sealedThroughL = floorPos;
    return { countedFrom: _lastSealHead, sealedThroughL: _sealedThroughL };
  }

  function noteArrival() { _sealedSinceArrival = false; }
  function reset() { _gapFirstSeenAt = 0; _seq = 0; _lastOwnSealAt = 0; _lastSealHead = 0; _sealedThroughL = null; _sealedSinceArrival = false; _sealing = false; }

  function _setStateForTest(s) {
    if (!s) return;
    if (typeof s.lastOwnSealAt === "number") _lastOwnSealAt = s.lastOwnSealAt;
    if (typeof s.lastSealHead === "number") _lastSealHead = s.lastSealHead;
    if (typeof s.sealedThroughL === "number") _sealedThroughL = s.sealedThroughL;
    if (typeof s.sealedSinceArrival === "boolean") _sealedSinceArrival = s.sealedSinceArrival;
  }

  return {
    TYPE, attach, build, maySeal, _countable, coverageVerdict, seal, planSeal, slotSpec,
    noteArrival, noteAdopted, reset, _setStateForTest,
  };
})();

if (typeof module !== "undefined" && module.exports) module.exports = { Checkpoint };
