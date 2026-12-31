// File-015  Scheduler
// Job:      lets work that several tabs could do wait for its turn, look again, and only then run
// Rules:    Rule-074  Anyone with the rank can do it, in turns
// Lessons:  -
// History:  -

// --- Block-123  Turns and waiting times
const Scheduler = (() => {

  const STALE_GRACE_MS = 5000;

  // Far too late means: the computer slept, and the reason may be gone. Late by more than the wait itself, and by more
  // than 5 seconds.
  function isStale(plannedDelayMs, actualElapsedMs) {
    const d = (typeof plannedDelayMs === "number" && plannedDelayMs >= 0) ? plannedDelayMs : 0;
    const e = (typeof actualElapsedMs === "number" && actualElapsedMs >= 0) ? actualElapsedMs : 0;
    return e > d + Math.max(STALE_GRACE_MS, d);
  }

  // Counts events and not seconds. Everyone sees the same events, so nobody can disagree about whose turn it is. The
  // caller says which events count.
  function turnsPassed(positions, afterL) {
    const ls = [];
    for (const p of (Array.isArray(positions) ? positions : [])) if (typeof p === "number") ls.push(p);
    ls.sort((a, b) => a - b);
    let lo = 0, hi = ls.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (ls[m] <= afterL) lo = m + 1; else hi = m; }
    return ls.length - lo;
  }

  // Handed in, so tests can run this without a browser.
  let _env = {
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h),
    random: () => Math.random(),
  };
  function attach(env) { _env = Object.assign({}, _env, env || {}); }

  const _plans = Object.create(null);

  // Ranks decides the order. The least wait goes into its sum, and is not compared afterwards: then the bot and the
  // owner would act at the same moment.
  function slotMs(spec, floorMs) {
    const rank = _read(spec.rank, null);
    const spacing = _read(spec.spacing, 1000);
    const floor = (typeof floorMs === "number" && floorMs > 0) ? floorMs : 0;
    // Only for a message of the room that was found deleted: no line, just a small random wait.
    if (spec.urgent) return Math.max(floor, Math.floor(_env.random() * (spacing / 2)));
    const rung = _read(spec.rung, null);
    try {
      if (typeof Ranks !== "undefined" && Ranks.staggerMs) {
        return Ranks.staggerMs(rank, spacing, _env.random, rung, floor);
      }
    } catch (e) {}
    return floor;
  }

  function _read(v, dflt) {
    try { const r = (typeof v === "function") ? v() : v; return (r === undefined || r === null) ? dflt : r; }
    catch (e) { return dflt; }
  }

  function _mayAuthor() {
    try { if (typeof Session !== "undefined" && Session.mayAuthor) return Session.mayAuthor(); }
    catch (e) {}
    return true;   // no Session here, as in some tests: do not stop the work
  }

  // --- Block-124  Plan and run
  // spec: rank, spacing and rung are functions that are asked when needed. stillNeeded(ctx) and run(ctx) must be there.
  // Free: urgent, minDelayMs, maxReplans. A name that already waits is not planned twice.
  // Before it runs: is it not far too late, may this tab send, is it still needed? In this order.
  function plan(name, spec) {
    if (typeof name !== "string" || !name) return { ok: false, reason: "no-name" };
    if (!spec || typeof spec.run !== "function") return { ok: false, reason: "no-run" };
    if (typeof spec.stillNeeded !== "function") return { ok: false, reason: "no-stillNeeded" };
    if (_plans[name]) return { ok: true, coalesced: true };

    return _arm(name, spec, 0);
  }

  function _arm(name, spec, replans) {
    // The highest rank waits 0. Then stillNeeded would look too soon to see anything, so a job can ask for a least wait.
    const floor = Math.max(0, _read(spec.minDelayMs, 0));
    const delay = Math.max(0, slotMs(spec, floor));
    const plannedAt = _env.now();
    const handle = _env.setTimeout(() => _fire(name), delay);
    _plans[name] = { handle: handle, plannedAt: plannedAt, delay: delay, spec: spec, replans: replans };
    return { ok: true, delay: delay, replans: replans };
  }

  function _fire(name) {
    const p = _plans[name];
    if (!p) return;
    delete _plans[name];

    const elapsed = _env.now() - p.plannedAt;

    // Plan it again, a few times at most. Giving up is safe: these jobs are also started by what happens in the room.
    if (isStale(p.delay, elapsed)) {
      if (p.replans < _maxReplans(p.spec)) {
        _arm(name, p.spec, p.replans + 1);
        return { fired: false, reason: "stale-replanned" };
      }
      return { fired: false, reason: "stale-gave-up" };
    }

    // Not planned again, or it would go round and round while suspended. Who plans it does that when the tab is live.
    if (!_mayAuthor()) return { fired: false, reason: "not-live" };

    // Read now and handed over, so a job cannot use a rank from when it was planned.
    const ctx = {
      rank: _read(p.spec.rank, null),
      spacing: _read(p.spec.spacing, 1000),
      plannedDelay: p.delay,
      lateBy: elapsed - p.delay,
    };

    let needed = false;
    try { needed = !!p.spec.stillNeeded(ctx); } catch (e) { needed = false; }
    if (!needed) return { fired: false, reason: "no-longer-needed" };

    try { p.spec.run(ctx); } catch (e) {
      try { if (typeof Logger !== "undefined" && Logger.warn) Logger.warn("Scheduler: " + name + " threw: " + (e && e.message)); }
      catch (_) {}
    }
    return { fired: true };
  }

  function _maxReplans(spec) {
    const n = spec && spec.maxReplans;
    return (typeof n === "number" && n >= 0) ? n : 3;
  }

  // --- Block-125  Cancel and plan again
  function cancel(name) {
    const p = _plans[name];
    if (!p) return false;
    try { _env.clearTimeout(p.handle); } catch (e) {}
    delete _plans[name];
    return true;
  }

  // At every change of room. No other part keeps timers of its own for this.
  function cancelAll() {
    let n = 0;
    for (const name in _plans) { if (cancel(name)) n++; }
    return n;
  }

  function pending() { return Object.keys(_plans); }
  function isPending(name) { return !!_plans[name]; }

  // When ranks change, everyone's turn is worked out again. The owner often gives and takes the rank of the bot.
  function rearmAll() {
    const out = [];
    for (const name of Object.keys(_plans)) {
      const p = _plans[name];
      try { _env.clearTimeout(p.handle); } catch (e) {}
      delete _plans[name];
      const r = _arm(name, p.spec, p.replans);
      out.push({ name: name, delay: r && r.delay });
    }
    return out;
  }

  function _fireNowForTest(name) { return _fire(name); }

  return {
    attach, plan, cancel, cancelAll, pending, isPending, rearmAll,
    isStale, turnsPassed, slotMs,
    _fireNowForTest,
  };
})();

if (typeof module !== "undefined" && module.exports) module.exports = { Scheduler };
