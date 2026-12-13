// core/retry.js — THE ONE SPACING RULE FOR AUTOMATIC RETRIES, AND ITS TIMERS
//
// The owner's (his thirtieth message): "One spacing rule for all automatic retries, in one shared place, with its numbers in
// one spot, so I can change the behaviour later in one edit." A plain tool: it knows nothing of rooms, servers or what is
// being tried (his thirty-eighth: core stays plain tools). The caller hands it one try and is told when a try failed and
// when one worked.
//
// ── THE NUMBERS, THE ONE SPOT: `SPACING` ─────────────────────────────────────────────────────────────────────────────────
// The first wait is `firstMs`; each next one is `factor` times the last, up to `capMs`. Each wait is DRAWN between half and
// all of its step (`waitMs`), so tabs and accounts that failed together never try again together.
//
// ── THE LOOP: `loop({ name, attempt, … })` ───────────────────────────────────────────────────────────────────────────────
// The caller has already made its own first try and seen it fail; `start(reason)` waits the first step and tries again,
// and so on. It never stops by itself while the problem lasts (his "every problem tries to fix itself first"): it stops when
// a try works, or when the caller says `stop()` (the page closing, the account changing). `tryNow()` is a person asking:
// one try at once; if it fails, the spacing starts again from its first wait. One try at a time. A hidden tab's timers
// are slowed by the browser, which is left as it is.
// ITS LOG: the first failure and every change of reason (warn), each wait ("trying again in N s"), a try asked for
// ("trying now (asked)"), and "back after N tries".
//
// ── THIS MODULE WAKES ON ITS OWN, FOR ITS CALLER ─────────────────────────────────────────────────────────────────────────
// Its timers are the waits between tries and `within`'s time box, and they run only while a caller's loop or box is open.
// Its one caller so far is secure chat's retry (`backends/backend1/matrixaccount.js`). STEP 6 MOVES ONTO IT, by name, DDJP's
// own: the send pacer's rate-limit resends (`_evTry` / `_evDrain`, Scheduler's `RETRY_BACKOFF_RATELIMIT`), `_paced`,
// `JOIN_RETRY_MS`, `_createWithRetry`, `assignRank`'s resend, Skip's one resend (`features/skip.js` `skip`), the picture
// upload's rate limit (to add), and one more quiet try before "Signed out" (new). The library's own tries (its sync's
// keep-alives, its token refresher, its chat send tries) can only be started or stopped from here: moving them is a library
// change.
const Retry = (() => {
  const SPACING = Object.freeze({ firstMs: 2000, factor: 2, capMs: 5 * 60 * 1000 });

  // The step for try `n` (1 = the first try after the caller's own): firstMs, then ×factor each try, capped.
  function stepMs(n) {
    const k = Math.max(1, Math.floor(Number(n)) || 1);
    let s = SPACING.firstMs;
    for (let i = 1; i < k && s < SPACING.capMs; i++) s = s * SPACING.factor;
    return Math.min(SPACING.capMs, s);
  }
  // The wait before try `n`: drawn between half and all of its step. `rng` returns [0, 1]; Math.random when not given.
  function waitMs(n, rng) {
    const s = stepMs(n);
    let r = (typeof rng === "function") ? Number(rng()) : Math.random();
    if (!(r >= 0)) r = 0;
    if (r > 1) r = 1;
    return Math.round(s / 2 + r * (s / 2));
  }

  // The page's timer. Where the timer is an object that can let its process end (node: a guard), it does: a retry waits in
  // the background and must never keep a process alive by itself. A browser's timer is a number and skips this.
  function _later(fn, ms) { const h = setTimeout(fn, ms); try { if (h && typeof h.unref === "function") h.unref(); } catch (e) { /* a number */ } return h; }
  function _log(level, msg) { try { if (typeof Logger !== "undefined" && Logger[level]) Logger[level](msg); } catch (e) { /* a log is never worth a try */ } }
  function _secs(ms) { return Math.max(1, Math.round(ms / 1000)); }

  // o: { name, attempt: async () => ({ ok, reason }), onTrying({ waitMs, reason, tries }), onBack({ tries }), rng,
  //      later(fn, ms), unlater(handle) } — `later`/`unlater` default to the page's timers (a guard hands a fake clock).
  function loop(o) {
    const name = (o && o.name) || "retry";
    const later = (o && o.later) || _later;
    const unlater = (o && o.unlater) || ((h) => clearTimeout(h));
    let n = 0;              // tries since the spacing last started
    let tries = 0;          // every try this loop made, for "back after N tries"
    let timer = null, busy = null, stopped = false, started = false, lastReason;

    function _wait(reason) {
      n++;
      const ms = waitMs(n, o && o.rng);
      if (reason !== lastReason) _log("warn", name + ": not working — " + reason);
      lastReason = reason;
      _log("info", name + ": trying again in " + _secs(ms) + " s");
      try { if (o && o.onTrying) o.onTrying({ waitMs: ms, reason: reason, tries: tries }); } catch (e) { /* the caller's own */ }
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
          try { if (o.onBack) o.onBack({ tries: tries }); } catch (e) { /* the caller's own */ }
          return true;
        }
        if (asked) n = 0;   // a try asked for failed: the spacing starts again from its first wait
        _wait((r && r.reason) || "not working");
        return false;
      })();
      return busy.finally(() => { busy = null; });
    }
    return {
      // The caller's own first try failed with `reason`: wait the first step, then try again.
      start(reason) {
        if (stopped || started) return;
        started = true;
        _wait(reason || "not working");
      },
      // A person asked: one try now. Resolves true if it worked (or the loop had already ended), false if not.
      tryNow() {
        if (stopped) return Promise.resolve(true);
        started = true;
        if (timer !== null) { try { unlater(timer); } catch (e) { /* gone already */ } timer = null; }
        _log("info", name + ": trying now (asked)");
        return _run(true);
      },
      stop() { stopped = true; if (timer !== null) { try { unlater(timer); } catch (e) { /* gone already */ } } timer = null; },
      running() { return started && !stopped; },
      tries() { return tries; },
    };
  }

  // A TIME BOX: resolves `{ done: true, value }` (or `{ done: true, error }`) when `p` settles within `ms`, else
  // `{ done: false }` at `ms` — `p` itself is left to settle whenever it does. For a wait that must never be forever.
  function within(p, ms, o) {
    const later = (o && o.later) || _later;
    const unlater = (o && o.unlater) || ((h) => clearTimeout(h));
    return new Promise((resolve) => {
      let over = false;
      const t = later(() => { over = true; resolve({ done: false }); }, ms);
      Promise.resolve(p).then(
        (v) => { if (!over) { try { unlater(t); } catch (e) { /* gone */ } resolve({ done: true, value: v }); } },
        (e) => { if (!over) { try { unlater(t); } catch (e2) { /* gone */ } resolve({ done: true, error: e }); } });
    });
  }

  return { SPACING, stepMs, waitMs, loop, within };
})();
