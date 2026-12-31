// File-047  Song history bot
// Job:      writes short messages with the finished songs of the room, so that a device can read old history fast. Only on one
//           tab of the bot
// Rules:    Rule-101  Reach REP and the history bot only through doors
//           Rule-075  Only a tab that is up to date may send
//           Rule-033  Never correct a history summary that was sent
// Lessons:  -
// History:  -

// --- Block-290  The fixed times, and our own message coming back
// The bot keeps no list of what it sent. A song is done only when its summary is read back from the room, the way
// every device reads it (marks). A finished song without that is sent again. So a restart or a failed send needs nothing extra.
const HistoryBot = (() => {
  const TICK_MS = 15000;   // look at least this often
  const SOON_MS = 1000;
  const SPACING_MS = 10000;   // at least this long between two summaries
  const FAIL_MAX_MS = 300000;   // after failures the wait doubles, up to this
  const ECHO_READ_MS = 5000;   // not back after this: read the channel once
  const ECHO_MS = 30000;   // not back after this: its songs must be sent again
  const REARM_MS = 300000;   // song history is not complete: ask to read it again, at most this often

  let _s = null, _gen = 0, _caughtUpHeard = false;
  const _log = (m) => HistoryPorts.log("info", m);
  const _warn = (m) => HistoryPorts.log("warn", m);
  const _short = (id) => (typeof id === "string" && id.length > 14) ? id.slice(0, 12) + "…" : String(id);
  function _onCaughtUp() { if (_s) _soon(_s); }
  function _onHistory() { if (_s) _soon(_s); }
  function _onMessage(m) {
    const s = _s;
    if (!s || s.writer !== true) return;
    if (m.where === "history_owner" && m.from === s.me && m.kind === "history.summary") _readBack(s);
  }
  function _readBack(s) {
    if (!s || s.reading || _s !== s) return;
    s.reading = true;
    Promise.resolve(HistoryPorts.readBack()).catch(() => null).then(() => { s.reading = false; if (_s === s) _soon(s); });
  }
  function _soon(s) { _later(s, SOON_MS); }
  function _later(s, ms) {
    if (!s || s.soon || _s !== s) return;
    s.soon = setTimeout(() => { s.soon = null; _step(); }, Math.max(SOON_MS, ms || 0));
  }
  function _spacing(s) { return Math.min(FAIL_MAX_MS, SPACING_MS * Math.pow(2, Math.min(Math.max(0, s.fails - 1), 5))); }
  function _notReady(s, why) { if (s.waiting === why) return; s.waiting = why; _log("not ready — " + why); }

  // --- Block-291  Look what must be done
  // One summary at a time. The next one waits until this one is read back.
  function _step() { try { _stepNow(); } catch (e) { _warn("a look failed — " + ((e && e.message) || e)); } }
  function _stepNow() {
    const s = _s;
    if (!s || s.writer !== true || s.sending) return;
    const now = HistoryPorts.serverNow();
    if (now === null) return;
    if (!HistoryPorts.mayAuthor()) return;
    // First the history itself must be read and checked.
    if (HistoryPorts.busy()) return;
    const cov = HistoryPorts.coverage();
    if (!cov || cov.full !== true) {
      _notReady(s, "song history holds neither the room's start nor its window yet — its holes are read back first");
      if (s.rearmAt === null || now - s.rearmAt >= REARM_MS) { s.rearmAt = now; HistoryPorts.rearm(); }
      return;
    }
    const N = (HistoryPorts.settings() || {}).historySummaryEvery;
    if (!Number.isSafeInteger(N) || N < 1) { _notReady(s, "the room's songs per summary cannot be read"); return; }
    if (s.waiting !== null) { s.waiting = null; _log("ready — song history holds " + (cov.windowFrom !== null ? "the room's newest " + cov.entries + " songs" : "the room from its start") + "; a summary every " + N + " finished songs"); }
    let marks = HistoryPorts.marks();
    // Our last summary is on its way.
    if (s.flight) {
      const f = s.flight;
      if (marks.some((m) => m.n === f.n)) { s.flight = null; _log("summary n=" + f.n + " read back — marked (l=" + f.from + ".." + f.to + ")"); }
      else if (!f.ok) return;
      else {
        const age = now - f.at;
        if (age < ECHO_MS) { if (age >= ECHO_READ_MS && !f.read) { f.read = true; _readBack(s); } _later(s, Math.min(ECHO_MS - age, ECHO_READ_MS)); return; }
        if (!f.reread) { f.reread = true; _readBack(s); return; }
        s.flight = null;
        _warn("summary n=" + f.n + " was sent and is not on the channel " + Math.round(ECHO_MS / 1000) + " s later — its songs are owed again");
      }
    }
    const gap = (s.lastAt === null) ? Infinity : now - s.lastAt, wait = _spacing(s);
    if (gap < wait) { _later(s, wait - gap); return; }
    const work = _owed(cov, marks, N);
    if (!work) return;
    _send(s, work, now, marks, cov);
  }

  // --- Block-292  Which songs have no summary yet
  // Gives the oldest part. A hole between two summaries goes at once. The newest songs wait until there are N of them.
  // A part begins right after the summary before it, and ends right before the next summary or the song that plays: no holes and
  // no overlap.
  function _owed(cov, marks, N) {
    const all = (HistoryPorts.rows() || []).filter((r) => r && typeof r.pi === "string" && typeof r.l === "number").slice().reverse();
    const playing = HistoryPorts.playingPi();
    const at = playing ? all.findIndex((r) => r.pi === playing) : -1;
    const ended = (at >= 0) ? all.slice(0, at) : all;
    const cand = ended;
    const size = cov.cap;
    // The count for a summary that ends at this position.
    const countAt = (to) => (cov.windowFrom !== null ? size : Math.min(size, all.filter((r) => r.l <= to).length));
    const ms = marks.slice().sort((a, b) => a.from - b.from);
    const spans = [];
    for (const m of ms) { const last = spans[spans.length - 1]; if (last && m.from <= last[1] + 1) last[1] = Math.max(last[1], m.to); else spans.push([m.from, m.to]); }
    let j = 0;
    const marked = (l) => { while (j < spans.length && spans[j][1] < l) j++; return j < spans.length && spans[j][0] <= l; };
    const items = [];
    const runs = [];
    let cur = null;
    for (const r of cand) { if (marked(r.l)) { cur = null; continue; } if (!cur) { cur = []; runs.push(cur); } cur.push(r); }
    for (const run of runs) {
      const first = run[0], last = run[run.length - 1];
      let prevTo = null, nextFrom = null;
      for (const m of ms) { if (m.to < first.l && (prevTo === null || m.to > prevTo)) prevTo = m.to; if (m.from > last.l && (nextFrom === null || m.from < nextFrom)) nextFrom = m.from; }
      const from = (prevTo !== null) ? prevTo + 1 : (cov.fromStart ? 0 : (cov.windowFrom !== null ? cov.windowFrom : first.l));
      const after = all[all.indexOf(last) + 1];
      let to = Math.min(nextFrom !== null ? nextFrom - 1 : Infinity, after ? after.l - 1 : Infinity);
      if (!isFinite(to)) to = last.l;
      // Two songs on one position always stay together.
      if (to < last.l || from > first.l) continue;
      const hole = nextFrom !== null;
      if (!hole && run.length < N) continue;
      items.push({ kind: "new", from: from, to: to, rows: run, countAt: countAt, why: hole ? "a stretch no summary holds" : "every " + N + " songs" });
    }
    // No correction, but the count: the history of the room was made longer. With the old count a device stops reading
    // too early, so the newest summary goes once more.
    let newest = null;
    for (const m of ms) if (!newest || m.to > newest.to || (m.to === newest.to && m.n > newest.n)) newest = m;
    const below = newest ? all.filter((r) => r.l <= newest.to).length : 0;
    if (newest && below > newest.count && countAt(newest.to) !== newest.count) {
      items.push({ kind: "count", from: newest.from, to: newest.to, countAt: countAt, why: "the count is now " + countAt(newest.to) + " (n=" + newest.n + " said " + newest.count + ")" });
    }
    if (!items.length) return null;
    items.sort((a, b) => a.from - b.from);
    return items[0];
  }

  // --- Block-293  Send one summary
  function _send(s, work, now, marks, cov) {
    const rows = (work.kind === "new") ? work.rows : (HistoryPorts.readingOf(work.from, work.to) || []);
    if (!rows.length) return;
    const top = marks.reduce((x, m) => Math.max(x, m.n), 0);
    // Always higher than every number before, because the highest wins.
    const n = Math.max(now, top + 1, s.lastN + 1);
    const f = HistorySummary.fit({ n: n, from: work.from, to: work.to, rows: rows, size: cov.cap,
      countAt: (k) => work.countAt(k < rows.length ? rows[k].l - 1 : work.to) });
    if (!f.body) { _warn("summary n=" + n + " not sent — not even its oldest song fits the budget (l=" + work.from + ")"); return; }
    const b = f.body, bytes = HistorySummary.sentBytes(HistorySummary.TYPE, b);
    s.sending = true;
    s.flight = { n: n, from: b.from, to: b.to, kind: work.kind, ok: false, at: now, read: false, reread: false };
    Promise.resolve(HistoryPorts.sendSummary(b)).then((res) => {
      s.sending = false;
      if (_s !== s) return;   // the room was left. Its songs go at the next visit
      const t = HistoryPorts.serverNow(), at = (t !== null && t > now) ? t : now;
      s.lastAt = at;
      if (!res || res.ok !== true) { _failed(s, n, (res && res.reason) || "refused"); return; }
      s.fails = 0; s.lastN = n; s.sent++; if (work.kind !== "new") s.resent++;
      s.flight.ok = true; s.flight.at = at;
      _log("summary n=" + n + " sent — l=" + b.from + ".." + b.to + ", " + f.kept + " song(s), the room's count " + b.count + ", " + bytes + " bytes (" + work.why + ")" +
        (f.rest.length ? "; " + f.rest.length + " more go in the next (the budget)" : ""));
      _later(s, ECHO_READ_MS);
    }, (e) => { s.sending = false; if (_s !== s) return; const t = HistoryPorts.serverNow(); s.lastAt = (t !== null && t > now) ? t : now; _failed(s, n, (e && e.message) || String(e)); });
  }
  function _failed(s, n, why) {
    s.flight = null; s.fails++;
    _warn("summary n=" + n + " not sent — " + why + "; its songs are owed, tried again in " + Math.round(_spacing(s) / 1000) + " s");
    _later(s, _spacing(s));
  }

  function enter(ctx) {
    const c = ctx || {};
    const bot = HistoryPorts.actingAsBot();
    if (!bot || typeof c.spaceId !== "string" || !c.channels || !c.channels.history_owner) {
      if (_s) _stop(!bot ? "this tab is not the room's bot here" : "this room has no song history channel");
      return;
    }
    if (_s && _s.spaceId === c.spaceId) return;
    if (_s) _stop("another room");
    _start(c.spaceId);
  }
  function leave(why) { if (_s) _stop(why || "the tab left the room"); }
  function _start(spaceId) {
    const s = { gen: ++_gen, spaceId: spaceId, me: HistoryPorts.myId(), writer: null, release: null, tick: null, soon: null,
      sending: false, flight: null, lastAt: null, lastN: 0, fails: 0, reading: false, sent: 0, resent: 0, waiting: "", rearmAt: null };
    _s = s;
    HistoryPorts.onMessage(_onMessage);
    HistoryPorts.onHistoryChange(_onHistory);
    if (!_caughtUpHeard) { _caughtUpHeard = true; HistoryPorts.onCaughtUp(_onCaughtUp); }
    s.tick = setInterval(() => { if (_s === s) _step(); }, TICK_MS);
    Promise.resolve(HistoryPorts.writerLock(spaceId, () => new Promise((release) => { s.release = release; }))).then((got) => {
      if (_s !== s) { if (s.release) s.release(); return; }
      if (got === false) { s.writer = false; _detach(s); _log("another tab of this account sends this room's history summaries — this tab sends none"); return; }
      if (got !== true) _log("this browser has no single-writer lock (no Web Locks) — this tab sends this room's history summaries");
      s.writer = true;
      _log("started for " + _short(spaceId) + " — it sends the room's song history summaries on its song history channel");
      _step();
    }).catch((e) => { _warn("could not start — " + ((e && e.message) || e)); });
  }
  function _detach(s) {
    HistoryPorts.offMessage(_onMessage);
    HistoryPorts.offHistoryChange(_onHistory);
    if (s.tick) { clearInterval(s.tick); s.tick = null; }
    if (s.soon) { clearTimeout(s.soon); s.soon = null; }
  }
  function _stop(why) {
    const s = _s;
    if (!s) return;
    _s = null;
    _detach(s);
    if (s.release) { try { s.release(); } catch (e) {} }
    _log("stopped — " + why + "; " + s.sent + " summar" + (s.sent === 1 ? "y" : "ies") + " sent this visit (" + s.resent + " re-sent with a new count)" +
      (s.flight ? "; summary n=" + s.flight.n + " not read back is owed at the next visit" : ""));
  }

  function _stateForTest() {
    const s = _s;
    if (!s) return null;
    return { gen: s.gen, spaceId: s.spaceId, writer: s.writer, sending: s.sending, flight: s.flight ? Object.assign({}, s.flight) : null, lastAt: s.lastAt,
      lastN: s.lastN, fails: s.fails, sent: s.sent, resent: s.resent, timers: { tick: !!s.tick, soon: !!s.soon } };
  }
  function _stepForTest() { _step(); }

  return { enter, leave, TICK_MS, SOON_MS, SPACING_MS, ECHO_MS, ECHO_READ_MS, FAIL_MAX_MS, _stateForTest, _stepForTest };
})();
