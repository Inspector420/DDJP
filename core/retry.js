// File-036  Retry
// Job:      waits longer after every failed try, for anything that keeps trying by itself. It knows nothing about rooms or
//           servers
// Rules:    Rule-072  A problem tries again by itself, by one rule
// Lessons:  -
// History:  -

// --- Block-234  How long to wait
// All the numbers are in SPACING. The first wait is 2 seconds, each next one is twice as long, up to 5 minutes.
const Retry = (() => {
  const SPACING = Object.freeze({ firstMs: 2000, factor: 2, capMs: 5 * 60 * 1000 });

  function stepMs(n) {
    const k = Math.max(1, Math.floor(Number(n)) || 1);
    let s = SPACING.firstMs;
    for (let i = 1; i < k && s < SPACING.capMs; i++) s = s * SPACING.factor;
    return Math.min(SPACING.capMs, s);
  }
  function waitMs(n, rng) {
    // The wait is picked at random between half and all of the step, so tabs that failed together do not try together.
    const s = stepMs(n);
    let r = (typeof rng === "function") ? Number(rng()) : Math.random();
    if (!(r >= 0)) r = 0;
    if (r > 1) r = 1;
    return Math.round(s / 2 + r * (s / 2));
  }

  // In Node, a waiting retry must not keep the program alive. A browser timer is only a number, so there nothing
  // happens.
  function _later(fn, ms) { const h = setTimeout(fn, ms); try { if (h && typeof h.unref === "function") h.unref(); } catch (e) {} return h; }
  function _log(level, msg) { try { if (typeof Logger !== "undefined" && Logger[level]) Logger[level](msg); } catch (e) {} }
  function _secs(ms) { return Math.max(1, Math.round(ms / 1000)); }

  // --- Block-235  Keep trying until it works
  // The caller made the first try itself and saw it fail. This never gives up by itself: it stops when a try works, or
  // when the caller says stop. tryNow is a person who asks: one try at once, and after that the waits start small again.

  // o: { name, attempt: async () => ({ ok, reason }), onTrying({ waitMs, reason, tries }), onBack({ tries }), rng,
  // later, unlater }
  function loop(o) {
    const name = (o && o.name) || "retry";
    const later = (o && o.later) || _later;
    const unlater = (o && o.unlater) || ((h) => clearTimeout(h));
    let n = 0;   // tries since the waits last started
    let tries = 0;   // all tries, for the log
    let timer = null, busy = null, stopped = false, started = false, lastReason;

    function _wait(reason) {
      n++;
      const ms = waitMs(n, o && o.rng);
      if (reason !== lastReason) _log("warn", name + ": not working — " + reason);
      lastReason = reason;
      _log("info", name + ": trying again in " + _secs(ms) + " s");
      try { if (o && o.onTrying) o.onTrying({ waitMs: ms, reason: reason, tries: tries }); } catch (e) {}
      timer = later(() => { timer = null; _run(false); }, ms);
    }
    function _run(asked) {
      if (stopped) return Promise.resolve(true);
      if (busy) return busy;
      busy = (async () => {
        tries++;
        let r;
        try { r = await o.attempt(); } catch (e) { r = { ok: false, reason: (e && e.message) || "threw" }; }
        if (stopped) return true;
        if (r && r.ok) {
          stopped = true;
          _log("info", name + ": back after " + tries + (tries === 1 ? " try" : " tries"));
          try { if (o.onBack) o.onBack({ tries: tries }); } catch (e) {}
          return true;
        }
        if (asked) n = 0;
        _wait((r && r.reason) || "not working");
        return false;
      })();
      return busy.finally(() => { busy = null; });
    }
    return {
      start(reason) {
        if (stopped || started) return;
        started = true;
        _wait(reason || "not working");
      },
      // Resolves true if it worked, or if the loop had already ended
      tryNow() {
        if (stopped) return Promise.resolve(true);
        started = true;
        if (timer !== null) { try { unlater(timer); } catch (e) {} timer = null; }
        _log("info", name + ": trying now (asked)");
        return _run(true);
      },
      stop() { stopped = true; if (timer !== null) { try { unlater(timer); } catch (e) {} } timer = null; },
      running() { return started && !stopped; },
      tries() { return tries; },
    };
  }

  // --- Block-236  Never wait forever
  // Gives { done: true, value } or { done: true, error } when the promise settles in time, and else { done: false }.
  // The promise itself goes on.
  function within(p, ms, o) {
    const later = (o && o.later) || _later;
    const unlater = (o && o.unlater) || ((h) => clearTimeout(h));
    return new Promise((resolve) => {
      let over = false;
      const t = later(() => { over = true; resolve({ done: false }); }, ms);
      Promise.resolve(p).then(
        (v) => { if (!over) { try { unlater(t); } catch (e) {} resolve({ done: true, value: v }); } },
        (e) => { if (!over) { try { unlater(t); } catch (e2) {} resolve({ done: true, error: e }); } });
    });
  }

  return { SPACING, stepMs, waitMs, loop, within };
})();
