// File-075  Panels to read
// Job:      draws the Logs, the History, the line above the People list and the Feed. Also holds the words for "how long ago",
//           and the timer that keeps an open panel fresh
// Rules:    Rule-115  The time of a song is a time of the server
//           Rule-073  Keep an open panel fresh with _whileVisible
// Lessons:  -
// History:  -

// --- Block-491  Logs: what you see
// The filters only hide. Everything is kept, and the copy has all of it.
// Rules:    Rule-041  Write log lines that help
const Panels = (() => {

  const { refs } = UIBase;
  const H = UIBase.host;

  // Joining a room writes most of the lines, because its whole past is read. The oldest lines go first.
  const _logCap = 2000;
  const _LOG_LEVELS = ["debug", "info", "warn", "error"];
  let _logLevel = "debug";
  function _lineLevel(line) {
    const m = /^\[(debug|info|warn|error)\]/.exec(line || "");
    return m ? m[1] : "info";
  }
  function _passesLevel(line) {
    return _LOG_LEVELS.indexOf(_lineLevel(line)) >= _LOG_LEVELS.indexOf(_logLevel);
  }
  const _LOG_CAT_ALL = "*";
  const _LOG_CAT_OTHER = "other";
  let _logCat = _LOG_CAT_ALL;
  // The time stands after the level. In front of it, both filters would stop working without an error.
  function _stamp(ts) {
    const d = new Date((typeof ts === "number" && isFinite(ts)) ? ts : Date.now());
    const p2 = (n) => (n < 10 ? "0" : "") + n;
    const p3 = (n) => (n < 100 ? (n < 10 ? "00" : "0") : "") + n;
    return p2(d.getHours()) + ":" + p2(d.getMinutes()) + ":" + p2(d.getSeconds()) + "." + p3(d.getMilliseconds());
  }
  function _lineCategory(line) {
    const t = String(line == null ? "" : line)
      .replace(/^\[(?:debug|info|warn|error)\]\s*/, "")
      .replace(/^\d{2}:\d{2}:\d{2}\.\d{3}\s+/, "");
    const m = /^([A-Za-z][A-Za-z0-9_]*):/.exec(t);
    return m ? m[1] : _LOG_CAT_OTHER;
  }
  function _passesCategory(line) {
    return _logCat === _LOG_CAT_ALL || _lineCategory(line) === _logCat;
  }
  function _logCategories(lines) {
    const seen = Object.create(null);
    for (const l of lines) seen[_lineCategory(l)] = true;
    return Object.keys(seen).sort();
  }

  // --- Block-492  Logs: copy, load, save
  // Each account has its own log. Lines of an earlier visit are read back when we know who signed in.
  let _priorLog = [];
  let _sessionLog = [];
  const _sessionStart = Date.now();
  function _logFullStamp(ts) {
    try { return new Date(ts).toLocaleString(); } catch (e) { return String(ts); }
  }
  function _logBuild() {
    try { const f = (typeof window !== "undefined" && window) ? window._runningVersion : null; return (typeof f === "function") ? String(f()) : "v?"; }
    catch (e) { return "v?"; }
  }
  // The lines with === are only for the copy. Saved, they would come back and pile up.
  function _logText() {
    // Puts the counts of requests to Matrix in the log first.
    try { if (typeof MatrixStatus !== "undefined" && typeof MatrixStatus.logRequests === "function") MatrixStatus.logRequests(); } catch (e) {}
    const out = [];
    out.push("=== DDJP " + _logBuild() + " log — copied " + _logFullStamp(Date.now()) +
             " — line times are this device's LOCAL clock ===");
    if (_priorLog.length) {
      out.push("=== " + _priorLog.length + " line(s) below are from an EARLIER SESSION, not from " +
               "the run that follows ===");
      for (const l of _priorLog) out.push(l);
    }
    out.push("=== " + _sessionLog.length + " line(s) below are THIS session, which began " +
             _logFullStamp(_sessionStart) + " ===");
    for (const l of _sessionLog) out.push(l);
    return out.join("\n");
  }
  let _logUser = null, _logRead = false, _logSaveOwed = false;
  if (Store.account && Store.account.onUser) Store.account.onUser((u) => {
    if (u === _logUser) return;
    _logUser = u;
    _logRead = false;
    Promise.resolve(Store.logs.load()).then((saved) => {
      _priorLog = Array.isArray(saved) ? saved.slice(-_logCap) : [];
    }).catch(() => {}).then(() => {
      _logRead = true;
      try { renderLogs(); } catch (e) {}
      if (_logSaveOwed) { _logSaveOwed = false; _saveLogSoon(); }
    });
  });
  let _logSaveTimer = null;
  function _saveLogSoon() {
    // Not before the old lines are read, or this visit is saved over them.
    if (!_logRead) { _logSaveOwed = true; return; }
    if (_logSaveTimer) return;
    _logSaveTimer = setTimeout(() => {
      _logSaveTimer = null;
      try { Store.logs.persist(_priorLog.concat(_sessionLog).slice(-_logCap)); } catch (e) {}
    }, 800);
  }

  // --- Block-493  Logs: draw
  function _appendLogRow(text, fresh) {
    if (!refs.logsBox) return;
    if (!_passesLevel(text) || !_passesCategory(text)) return;
    // Follow the end only when you are at the end.
    const box = refs.logsBox;
    const atBottom = (box.scrollHeight - box.scrollTop - box.clientHeight) < 24;
    box.appendChild(H.el("div", { class: "log-line " + (fresh ? "fresh" : "old") + " lvl-" + _lineLevel(text), text: text }));
    while (box.childNodes.length > _logCap) box.removeChild(box.firstChild);
    if (atBottom) box.scrollTop = box.scrollHeight;
  }
  // Not for every line: only when someone opens the tab or uses a filter.
  function _syncLogCatOptions() {
    const sel = refs.logsCat;
    if (!sel) return;
    const cats = _logCategories(_priorLog.concat(_sessionLog));
    if (_logCat !== _LOG_CAT_ALL && cats.indexOf(_logCat) < 0) _logCat = _LOG_CAT_ALL;
    H.clear(sel);
    const all = H.el("option", { value: _LOG_CAT_ALL, text: "all modules" });
    all.value = _LOG_CAT_ALL;
    sel.appendChild(all);
    for (const c of cats) {
      const o = H.el("option", { value: c, text: c });
      o.value = c;
      sel.appendChild(o);
    }
    sel.value = _logCat;
  }
  function renderLogs() {
    if (!refs.logsBox) return;
    _syncLogCatOptions();
    H.clear(refs.logsBox);
    for (const line of _priorLog) _appendLogRow(line, false);
    for (const line of _sessionLog) _appendLogRow(line, true);
    _updateLogCount();
  }
  Logger.on(entry => {
    const line = "[" + entry.level + "] " + _stamp(entry.ts) + " " + entry.message;
    _sessionLog.push(line);
    if (_sessionLog.length > _logCap) _sessionLog.shift();
    _saveLogSoon();
    _appendLogRow(line, true);
    _updateLogCount();
  });

  // Only the numbers. Drawing all again for each line is up to two thousand rows.
  function _updateLogCount() {
    if (!refs.logsCount) return;
    const shown = refs.logsBox ? refs.logsBox.childNodes.length : 0;
    const total = _priorLog.length + _sessionLog.length;
    refs.logsCount.textContent = (shown === total) ? (total + " lines")
                                                   : (shown + " of " + total + " lines");
  }

  // --- Block-494  Words for time, counts and skips
  const HISTORY_SHOW = 500;
  // No server time, no words. Never use the clock of the device here: that looks right and is wrong.
  function _fmtAgo(at, now) {
    if (typeof at !== "number" || at <= 0) return "";
    if (typeof now !== "number" || !isFinite(now) || now <= 0) return "";
    const s = Math.max(0, Math.floor((now - at) / 1000));
    if (s < 60) return "just now";
    const m = Math.floor(s / 60);
    if (m < 60) return m + (m === 1 ? " min ago" : " mins ago");
    const h = Math.floor(m / 60);
    if (h < 24) return h + (h === 1 ? " hr ago" : " hrs ago");
    const d = Math.floor(h / 24);
    if (d < 30) return d + (d === 1 ? " day ago" : " days ago");
    if (d < 365) { const mo = Math.min(11, Math.floor(d / 30)); return mo + (mo === 1 ? " month ago" : " months ago"); }
    const y = Math.floor(d / 365);
    return y + (y === 1 ? " year ago" : " years ago");
  }
  // The room forgets the counts of old plays, so an old row brings its own.
  function rowCounts(cs, h) { return (cs && cs[h.pi]) || (h && h.counts) || null; }
  // Only these words are shown. A row keeps a neutral word, so you can change them.
  const CUT_SHORT_WORDS = { dj: "skipped", media: "Sys Skip" };
  function cutShortWord(h) {
    const k = h && h.cutShortBy;
    return (typeof k === "string" && Object.prototype.hasOwnProperty.call(CUT_SHORT_WORDS, k)) ? CUT_SHORT_WORDS[k] : "";
  }
  // Only here. Other places show the real number.
  const HIST_COUNT_MAX = 99;
  function shownCounts(c) {
    const one = (n) => Math.min(HIST_COUNT_MAX, (typeof n === "number" && n > 0) ? n : 0);
    return [one(c && c.votes), one(c && c.saves)];
  }

  // --- Block-495  History
  // Made from the events of the room, so everyone sees the same, also the songs from before you came.
  // Rules:    Rule-097  A room event redraws only what it changed

  // Everything that a row shows, as one text. Something new in a row? Add it here, or the row stays old. The age is
  // not in it: it changes in place.
  function historyRecord() {
    const rows = (Queue.recentHistory ? Queue.recentHistory(HISTORY_SHOW) : []);
    let partial = 0;
    try { const cov = (Queue.historyReach ? Queue.historyReach() : null); if (cov && cov.entries && !cov.complete) partial = cov.entries; } catch (e) {}
    const counts = (typeof Queue !== "undefined" && Queue.getState) ? (Queue.getState().counts || {}) : {};
    return JSON.stringify([partial, rows.map((h) => {
      const c = rowCounts(counts, h);
      return [h.pi, h.songKey, h.dj, H.shortName(h.dj), H.rankColor(H._rosterLevel(h.dj)), h.at, cutShortWord(h), shownCounts(c)];
    })]);
  }
  function renderHistory() {
    const rows = (Queue.recentHistory ? Queue.recentHistory(HISTORY_SHOW) : []);
    if (!rows.length) {
      refs.queueBody.appendChild(H.el("p", { class: "muted", text: "Nothing has played yet" }));
      return;
    }
    try {
      const cov = (Queue.historyReach ? Queue.historyReach() : null);
      // Only when songs are missing.
      if (cov && cov.entries && !cov.complete) {
        refs.queueBody.appendChild(H.el("p", { class: "muted history-reach", text:
          cov.entries + " songs — as far back as this client can reach" }));
      }
    } catch (e) {}
    const now = _serverNow();
    const counts = (typeof Queue !== "undefined" && Queue.getState) ? (Queue.getState().counts || {}) : {};
    const histList = H.el("div", { class: "hist-list" });
    refs.queueBody.appendChild(histList);
    rows.forEach((h) => {
      const c = rowCounts(counts, h);
      const cut = cutShortWord(h);
      const row = PlaylistPanels.songRow(h.songKey, {
        // cacheOnly: being on the screen fetches nothing. Only opening the preview does. The globe shows only what this
        // device
        // knows already.
        thumbMode: "cacheOnly",
        geo: true,
        sub: _fmtAgo(h.at, now) + (cut ? " · " + cut : ""),
        actions: [PlaylistPanels._addToPlaylistBtn(h.songKey)],
      });
      const sub = row.querySelector(".sr-sub");
      if (sub) {
        const who = H.el("span", { class: "sr-who", text: H.shortName(h.dj) });
        who.style.color = H.rankColor(H._rosterLevel(h.dj));
        Roster._wireCardTrigger(who, h.dj);
        const age = H.el("span", { class: "hist-ago", text: _fmtAgo(h.at, now) });
        age.dataset.ts = String(h.at);
        // The line is made again here, so keep the place of the globe.
        const geoSpot = sub.querySelector(".sr-geo");
        H.clear(sub);
        if (geoSpot) sub.appendChild(geoSpot);
        sub.appendChild(who);
        sub.appendChild(age);
        if (cut) { sub.appendChild(document.createTextNode(" \u00b7 ")); sub.appendChild(H.el("span", { class: "hist-skip", text: cut })); }
      }
      const shown = shownCounts(c);
      const zero = (n) => (n === 0 ? " hist-zero" : "");
      const spot = H.el("span", { class: "hist-counts" }, [
        H.el("span", { class: "hist-votes" + zero(shown[0]), text: "\u25B2 " + shown[0] }),
        H.el("span", { class: "hist-saves" + zero(shown[1]), text: "\u2605 " + shown[1] }),
      ]);
      row.insertBefore(spot, row.querySelector(".uq-actions"));
      histList.appendChild(row);
    });
    if (_histFit.ro) { try { _histFit.ro.disconnect(); } catch (e) {} _histFit.ro = null; }
    if (typeof ResizeObserver !== "undefined") {
      _histFit.ro = new ResizeObserver(() => _fitHistory(refs.queueBody));
      _histFit.ro.observe(histList);
    } else if (!_histFit.onResize) {
      _histFit.onResize = () => _fitHistory(refs.queueBody);
      window.addEventListener("resize", _histFit.onResize);
    }
    _fitHistory(refs.queueBody);
    _whileVisible("history", () => (H.queueTab() === "history" && !!refs.queueBody),
      () => _fitHistory(refs.queueBody), HISTORY_AGE_TICK_MS);
  }
  const HISTORY_AGE_TICK_MS = 30000;

  // --- Block-496  History: make the line fit
  // First a shorter age (3 days ago, 3d ago, 3d), and only then the end of the name.
  const HIST_AGE_SHORT = { min: "min", mins: "min", hr: "h", hrs: "h", day: "d", days: "d", month: "mo", months: "mo", year: "y", years: "y" };
  function _histAge(long, form) {
    if (!form) return long;
    if (long === "just now") return "now";
    const m = /^(\d+) ([a-z]+) ago$/.exec(long || "");
    if (!m || !Object.prototype.hasOwnProperty.call(HIST_AGE_SHORT, m[2])) return long;
    return m[1] + HIST_AGE_SHORT[m[2]] + (form === 1 ? " ago" : "");
  }
  const HIST_FIT_STEPS = 3;
  const _histFit = { ro: null, onResize: null };
  function _histFitRow(row, step, now) {
    const age = row.querySelector(".hist-ago"), sub = row.querySelector(".sr-sub");
    if (age && age.dataset && age.dataset.ts) {
      const t = _histAge(_fmtAgo(Number(age.dataset.ts), now), Math.min(step, 2));
      if (age.textContent !== t) age.textContent = t;
    }
    if (sub) sub.classList.toggle("hist-name-cut", step >= HIST_FIT_STEPS);
  }
  function _histOverflows(row) {
    const sub = row.querySelector(".sr-sub"), last = sub ? sub.lastElementChild : null;
    // Exact, not with scrollWidth: that rounds, and the last letter was cut off.
    return !!last && last.getBoundingClientRect().right - sub.getBoundingClientRect().right > 0.01;
  }
  function _fitHistory(root) {
    if (!root || !root.querySelectorAll) return;
    const now = _serverNow();
    // First measure all rows, then change them. So the page is measured once for each step.
    let rows = Array.from(root.querySelectorAll(".hist-list .song-row"));
    for (const r of rows) _histFitRow(r, 0, now);
    for (let step = 1; step <= HIST_FIT_STEPS && rows.length; step++) {
      rows = rows.filter(_histOverflows);
      for (const r of rows) _histFitRow(r, step, now);
    }
  }

  // --- Block-497  People: the line above the list, and the timer
  // The line says how far back we really looked, never more. So it rounds down.
  function _spanText(ms) {
    const m = Math.floor((typeof ms === "number" && isFinite(ms) && ms > 0 ? ms : 0) / 60000);
    if (m < 1) return "just now";
    if (m < 60) return "in last " + m + " min";
    const n = (k, w) => "in last " + k + " " + w + (k === 1 ? "" : "s");
    const h = Math.floor(m / 60);
    if (h < 24) return n(h, "hour");
    const d = Math.floor(h / 24);
    return d < 30 ? n(d, "day") : n(Math.floor(d / 30), "month");
  }

  function _activityLabel(fold) {
    const f = fold || {};
    const people = Array.isArray(f.people) ? f.people : [];
    const n = people.length;
    const span = _spanText(f.effectiveWindowMs);
    return {
      count: n,
      heading: "People",
      active: n + " active",
      window: span,
    };
  }
  const _ticking = Object.create(null);
  // tick runs while visible() is true, and stops by itself.
  function _whileVisible(key, visible, tick, ms) {
    let on = false;
    try { on = !!visible(); } catch (e) { on = false; }
    if (on && !_ticking[key]) {
      _ticking[key] = setInterval(() => {
        let still = false;
        try { still = !!visible(); } catch (e) { still = false; }
        if (!still) { clearInterval(_ticking[key]); delete _ticking[key]; return; }
        try { tick(); } catch (e) {}
      }, ms);
    } else if (!on && _ticking[key]) {
      clearInterval(_ticking[key]);
      delete _ticking[key];
    }
  }
  // Changes only the words. Making the list again would lose your place in it, or what you type.
  function _refreshAges(root, cls) {
    const walk = (n) => {
      if (!n) return;
      if (n.classList && n.classList.contains(cls) && n.dataset && n.dataset.ts) n.textContent = agoFromServer(Number(n.dataset.ts));
      for (const c of Array.from(n.children || [])) walk(c);
    };
    walk(root);
  }

  // --- Block-498  People: keep it fresh
  const PEOPLE_REFRESH_MS = 30000;
  function _peopleVisible() {
    try { return !!(refs.roster && refs.roster.style && refs.roster.style.display !== "none"); } catch (e) { return false; }
  }
  function _peopleTabLive() {
    try { return !!(refs.tabPeople && typeof Room !== "undefined" && Room.getCurrent && Room.getCurrent()); } catch (e) { return false; }
  }
  // Someone uses the list with the keyboard: do not take it away.
  function _peopleBusy() {
    try { const a = document.activeElement; return !!(a && refs.rosterBox && refs.rosterBox.contains && refs.rosterBox.contains(a)); } catch (e) { return false; }
  }
  function _peopleTick() {
    if (!_peopleVisible()) { labelPeopleTab(); return; }
    renderActivePanel();
    if (!_peopleBusy()) { try { Roster.renderRoster(); } catch (e) {} }
  }
  const PEOPLE_TAB_CAP = 99;
  // The same number as in the line, also when People is closed.
  function peopleTabText(count) {
    if (typeof count !== "number" || !isFinite(count) || count < 0) return "People";
    return "People (" + (count > PEOPLE_TAB_CAP ? PEOPLE_TAB_CAP + "+" : String(Math.floor(count))) + ")";
  }
  function labelPeopleTab(fold) {
    if (!refs.tabPeople) return;
    let f = fold;
    if (f === undefined) {
      try {
        const now = (typeof ServerClock !== "undefined" && ServerClock.serverNow) ? ServerClock.serverNow() : 0;
        f = Room.presenceView ? Room.presenceView(now) : Room.recentlyActive(now);
      } catch (e) { f = null; }
    }
    const text = f ? peopleTabText(_activityLabel(f).count) : "People";
    if (refs.tabPeople.textContent !== text) refs.tabPeople.textContent = text;
  }
  const PEOPLE_SOON_MS = 500;
  let _peopleSoon = null;
  // Many changes at once are one redraw.
  function peopleViewChanged() {
    if (_peopleSoon) return;
    _peopleSoon = setTimeout(function due() {
      _peopleSoon = null;
      if (!_peopleVisible()) return;
      if (_peopleBusy()) { _peopleSoon = setTimeout(due, PEOPLE_SOON_MS); return; }
      _peopleTick();
    }, PEOPLE_SOON_MS);
  }

  function renderActivePanel() {
    if (!refs.activeBox) return;
    H.clear(refs.activeBox);
    const now = (typeof ServerClock !== "undefined" && ServerClock.serverNow) ? ServerClock.serverNow() : 0;
    let fold;
    try { fold = Room.presenceView ? Room.presenceView(now) : Room.recentlyActive(now); }
    catch (e) { return; }
    const lab = _activityLabel(fold);
    labelPeopleTab(fold);
    refs.activeBox.appendChild(H.el("div", { class: "active-top" }, [
      H.el("span", { class: "active-head", text: lab.heading }),
      H.el("span", { class: "active-count", text: lab.active }),
      H.el("span", { class: "muted active-window", text: lab.window }),
    ]));
    _whileVisible("people", _peopleTabLive, _peopleTick, PEOPLE_REFRESH_MS);
  }

  // --- Block-499  The Feed
  // Everything since the chat of this room started, whatever the chat itself hides. What the room refused is red, with
  // the reason.
  const FEED_TAB_LIMIT = 500;
  const FEED_AGE_TICK_MS = 15000;
  let _feedAges = [];

  function _feedTabVisible() {
    try { return H.rightTab() === "gear" && H.gearTab() === "feed"; } catch (e) { return false; }
  }
  function _serverNow() {
    try {
      const n = (typeof ServerClock !== "undefined" && ServerClock.serverNow) ? ServerClock.serverNow() : null;
      return (typeof n === "number" && isFinite(n) && n > 0) ? n : null;
    } catch (e) { return null; }
  }
  function agoFromServer(at) { return _fmtAgo(at, _serverNow()); }
  function _feedAgeText(ts) { return agoFromServer(ts); }
  function _tickFeedAges() {
    for (const n of _feedAges) n.textContent = _feedAgeText(Number(n.dataset.ts));
  }
  function _feedAgesVisible() { return _feedTabVisible() && !!refs.feedBox && _feedAges.length > 0; }
  function _setFeedHead(text) { if (refs.feedHead) refs.feedHead.textContent = text; }

  function renderFeedPanel() {
    const box = refs.feedBox;
    if (!box) return;
    // Closed: do nothing, and stop the timer.
    if (!_feedTabVisible()) { _whileVisible("feed", _feedAgesVisible, _tickFeedAges, FEED_AGE_TICK_MS); return; }
    const since = (typeof ChatPanels !== "undefined" && ChatPanels.feedSince) ? ChatPanels.feedSince() : null;
    const stick = (box.scrollHeight - box.scrollTop - box.clientHeight) < 24;
    H.clear(box);
    _feedAges = [];
    if (typeof since !== "number") {
      _setFeedHead("The feed starts when the room's chat starts, and shows what happens from then on.");
      _whileVisible("feed", _feedAgesVisible, _tickFeedAges, FEED_AGE_TICK_MS);
      return;
    }
    let f = null;
    try { f = Room.recentEvents({ limit: FEED_TAB_LIMIT, since: since, refused: true }); } catch (e) { f = null; }
    const rows = (f && Array.isArray(f.rows)) ? f.rows.slice().reverse() : [];
    for (const r of rows) {
      const ago = H.el("span", { class: "feed-ago", text: _feedAgeText(r.ts) });
      ago.dataset.ts = String(r.ts);
      _feedAges.push(ago);
      const time = H.el("span", { class: "feed-time" }, [ago]);
      const kids = [time, ChatPanels._feedRow(r)];
      if (r.refused) {
        const why = (r.reason && r.reason.text) ? r.reason.text : "the room didn't record why";
        kids.push(H.el("span", { class: "feed-reason", text: "\u2014 refused: " + why }));
      }
      box.appendChild(H.el("div", { class: "feed-line" + (r.refused ? " refused" : "") }, kids));
    }
    const parts = [];
    if (f && f.truncated) parts.push("showing the newest " + FEED_TAB_LIMIT);
    const head = parts.join(" \u00b7 ");
    _setFeedHead(head ? head.charAt(0).toUpperCase() + head.slice(1) + "." : "");
    if (stick) box.scrollTop = box.scrollHeight;
    _whileVisible("feed", _feedAgesVisible, _tickFeedAges, FEED_AGE_TICK_MS);
  }

  return {
    renderLogs, _logText, _fmtAgo, agoFromServer, renderHistory, historyRecord, renderActivePanel, renderFeedPanel, peopleViewChanged, _whileVisible, _refreshAges,
    labelPeopleTab, peopleTabText,
    logLevels: () => _LOG_LEVELS,
    logLevel: () => _logLevel,
    setLogLevel: (v) => { _logLevel = v; renderLogs(); },
    setLogCat: (v) => { _logCat = v; renderLogs(); },
  };
})();
