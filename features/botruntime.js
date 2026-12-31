// File-044  Bot runtime
// Job:      the housekeeping on the bot's own tab, in both kinds of room: people who are away, the presence chat, repeated
//           songs,
//           requests for settings, and a daily reload. Judging acts and running songs in a bot room is not here but in backend2
// Rules:    Rule-119  One set of settings, with one writer
//           Rule-004  Only people ban, and in doubt nobody goes
//           Rule-075  Only a tab that is up to date may send
// Lessons:  Rule-041  Write log lines that help
// History:  History-044  The bot asks only the middle layer

// --- Block-257  Mode, and the rank of the bot
// "consensus" is an old name. This one mode is for both kinds of room.
const BotRuntime = (() => {

  const MODES = {
    consensus: {
      why: "the bot is a peer holding owner-tier power; this half is shared across both room types, unchanged",
      handles: ["bot.request"],
    },
  };
  const DEFAULT_MODE = "consensus";

  // The bot has the highest rank of the list of ranks. Never write its name or its number here, and never guess it.
  function botRank() {
    let ladder = null;
    try { ladder = MiddleLayer.rankList(); } catch (e) { return null; }
    if (!Array.isArray(ladder) || !ladder.length) return null;
    let top = null;
    for (const r of ladder) {
      if (!r || typeof r.level !== "number" || !isFinite(r.level)) continue;
      if (top === null || r.level > top.level) top = r;
    }
    return top ? top.name : null;
  }
  // Is this rank that of the bot, or "above"? All others stand below it, also one between two ranks, like "L50".
  const _notBelowBot = (rank, bot) => rank === bot || rank === "above";

  // --- Block-258  What the bot's own screen offers
  // To the rank rules, the bot looks like an owner. So its screen hides every act for owners, a new one too, and every act
  // in this list. This only hides buttons and never gives a right. The sentence tells the person at the screen that nothing is broken.
  const BOT_MAY_NOT = {
    "room.upgrade":
      "The bot never upgrades the room. `room.upgrade` is a permission-gated act rather than a "
      + "settings key, so it cannot even be requested of the bot — and the homeserver requires a "
      + "higher level than the bot holds, so the act would fail partway through.",
    "room.settings":
      "The bot changes settings only when asked, through `ddjp.bot.request`. Editing them here "
      + "would be the bot acting on its own initiative, which is the one thing its design rules out.",
    "member.ban":
      "The bot never bans. Its only removal is the AFK sweep's kick, because being away is not "
      + "misconduct and a ban would turn a reversible reading into a permanent one on a schedule.",
    "count.set":
      "The bot never sets the vote or save baseline. It is a permission-gated act rather than a "
      + "settings key, so it cannot be requested of the bot — and an absolute count written by "
      + "anything other than a person is a number the room cannot account for.",
  };

  function actingAsBot() { return !!_running; }

  function mayOffer(act) {
    if (!actingAsBot()) return { may: true, why: null };
    let needs = null;
    try { needs = MiddleLayer.may(act).needs; } catch (e) { needs = null; }
    const why = BOT_MAY_NOT[String(act)];
    if (needs !== "owner" && !why) return { may: true, why: null };
    return { may: false, why: why || "This account is the room's bot and may not take owner acts." };
  }

  // The bot loads no video, unless someone turns that on here. So it never reports that a song does not play, which
  // could
  // help to skip a song that all others can see.
  function viewOff() {
    if (!actingAsBot()) return false;
    try {
      if (typeof ChatPrefs === "undefined" || typeof ChatPrefs.botView !== "function") return false;
      return ChatPrefs.botView() !== true;
    } catch (e) { return false; }
  }

  // --- Block-259  Alarm when the tab slept
  // When the bot sleeps, the room waits. This only decides; the sound, the banner and the title are in ui/chat.js.
  function alarmNow(s) {
    const o = s || {};
    const none = { sound: false, flash: false, banner: false };
    if (o.bot !== true || o.mode === "off") return none;
    const armed = o.armed === true;   // someone clicked, so the browser allows sound
    const woke = o.slept === true && o.inView !== true;
    if (o.mode === "always") return { sound: armed, flash: !armed && woke, banner: !armed };
    return { sound: woke && armed, flash: woke && !armed, banner: !armed };
  }
  let _alarmSlept = false;
  const _alarmListeners = [];
  function onAlarmChange(fn) { if (typeof fn === "function" && _alarmListeners.indexOf(fn) < 0) _alarmListeners.push(fn); }
  function _alarmSay() { for (const fn of _alarmListeners.slice()) { try { fn(); } catch (e) {} } }
  function alarmSlept() { return _alarmSlept === true && actingAsBot(); }
  function alarmWoken() { if (!_alarmSlept) return; _alarmSlept = false; _alarmSay(); }
  // Only the running bot hears this, see start and stop.
  function _onSlept(x) {
    _alarmSlept = true;
    const gap = (typeof x.gapMs === "number" && isFinite(x.gapMs)) ? Math.round(x.gapMs / 1000) + " s" : "a while";
    try { Logger.warn("BotRuntime: this tab slept — nothing from its heartbeat or the server for " + gap); } catch (e) {}
    _alarmSay();
  }

  // --- Block-260  Start the bot
  // room.js calls start on entering a room, and again after each change of rank.
  // Rules:    Rule-027  One bot in a room, at exactly 99
  // rank: a word, see Rule-094.
  function eligible(rank) {
    const bot = botRank();
    if (bot === null) {
      return { ok: false, reason: "no-ladder", detail: "the rank ladder could not be read, so " +
               "there is no rank of the bot to compare against" };
    }
    if (rank === null || rank === undefined) {
      return { ok: false, reason: "unreadable", detail: "the power level could not be read from the room" };
    }
    if (typeof rank !== "string" || !rank) {
      return { ok: false, reason: "unreadable", detail: "the rank is not a word" };
    }
    if (rank === bot) return { ok: true, reason: null, detail: null, rank: rank };
    if (_notBelowBot(rank, bot)) {
      return { ok: false, reason: "not-the-bot",
               detail: "the rank " + rank + " is above that of the bot — bot mode is for " +
                       "the bot account only, so a room never has two authorities writing settings" };
    }
    return { ok: false, reason: "too-low",
             detail: "the rank " + rank + " is below that of the bot" };
  }

  let _running = null;   // { mode, roomId, rank, off } or null
  let _sweepTimer = null;
  let _heldRequests = [];
  const MAX_HELD_REQUESTS = 50;
  // How late the bot can notice something. Not how long people get: those times are settings of the room.
  const SWEEP_EVERY_MS = 15000;
  let _lastTickAt = 0;
  // A hidden tab runs its timer only once a minute, so an arriving message starts a check too when it is time.
  function _tickIfDue() {
    if (!_running) return;
    const now = Date.now();
    if (now - _lastTickAt < SWEEP_EVERY_MS) return;
    _lastTickAt = now;
    Promise.resolve().then(() => { if (_running) { try { tick(); } catch (e) {} } });
  }
  // Every sign of life that the middle layer tells, in the order in which it comes.
  function _onAwake(sign) {
    if (sign.slept) return _onSlept(sign.slept);
    if (sign.answered) return _tickIfDue();
    if (sign.came) _onCame(sign);
  }

  let _authorReadyWired = false;
  function _onAuthorReady() {
    if (!_running) return;
    try { sweepRepeat(); } catch (e) {}
    try { _drainHeldRequests(); } catch (e) {}
  }
  // No rank here on purpose: a caller could say that it is the bot. The bot asks the server.
  function start(opts) {
    const o = opts || {};
    if (_running) return { ok: false, reason: "already-running", detail: "bot mode is already on" };
    const roomId = o.roomId;
    if (!roomId) return { ok: false, reason: "no-room", detail: "no room to run in" };

    let rank = null;
    try { rank = MiddleLayer.room(roomId).rank; }
    catch (e) { rank = null; }
    const gate = eligible(rank);
    if (!gate.ok) {
      Logger.warn("BotRuntime: refused (" + gate.reason + ") — " + gate.detail);
      return gate;
    }

    const mode = MODES[o.mode || DEFAULT_MODE];
    if (!mode) return { ok: false, reason: "no-such-mode", detail: "unknown mode " + o.mode };

    try {
      let t0 = 0;
      try { t0 = (typeof ServerClock !== "undefined" && ServerClock.serverNow) ? ServerClock.serverNow() : 0; } catch (e) { t0 = 0; }
      if (t0 && typeof Room !== "undefined" && Room.presenceView) _noteView(Room.presenceView(t0));
    } catch (e) {}

    // awake first: a message is counted before it is answered.
    try { MiddleLayer.on("awake", _onAwake); MiddleLayer.on("botMessages", _onMessage); }
    catch (e) { return { ok: false, reason: "no-transport", detail: e && e.message }; }

    // Once per page. Connecting it at every start left old listeners that all acted.
    try {
      if (!_authorReadyWired) { MiddleLayer.on("mayAct", _onAuthorReady); _authorReadyWired = true; }
    } catch (e) {}

    _running = { mode: o.mode || DEFAULT_MODE, roomId: roomId, rank: rank,
                 channels: o.channels || null, authorSettings: o.authorSettings || null,
                 seen: 0, acted: 0, refused: 0, noType: 0, ours: 0 };
    _lastTickAt = Date.now();
    _alarmSay();
    if (typeof setInterval === "function") {
      _sweepTimer = setInterval(tick, SWEEP_EVERY_MS);
    } else {
      Logger.warn("BotRuntime: no timer available — request handling is live, the idle sweep is not");
    }
    // The past is not read yet. Read now, and everyone seems to have joined this minute. room.js calls reseed later.
    if (o.replayPending === true) {
      Logger.info("BotRuntime: join times are read once the room is replayed");
    } else {
      _seedAndSay();
    }
    try { _reportCapabilities(_capabilities()); } catch (e) {
      Logger.warn("BotRuntime: capability check failed — " + ((e && e.message) || e)
        + "; the line below says the bot started, not that it can do anything");
    }
    Logger.info("BotRuntime: bot mode on (" + _running.mode + ", rank " + rank + ")");
    return { ok: true, reason: null, detail: null, rank: rank, mode: _running.mode };
  }

  // --- Block-261  Skip a song that played too recently
  // The owner decided: skip a repeat in its first 10 seconds, or let it play to the end. A song that was added before
  // the present waiting time was set may still play. Not sure which came first? Then it plays. The shared calculation of the
  // room never judges repeats: how far back a device sees differs, so devices would disagree about the song that plays. Only
  // the bot does it, with an ordinary skip that all follow.
  let _repeatActedPi = null;   // the song that we already skipped. One is enough: an ended playing never comes back

  function sweepRepeat() {
    const out = _sweepRepeat();
    try { _reportRepeat(out); } catch (e) {}
    return out;
  }
  const REPEAT_DECIDE_MS = 10000;
  let _repeatFirst = null;   // what we knew when this song was new
  // Was the song added before the present waiting time was set? Compares places in the room, not times.
  function _addedBeforeChange(np) {
    let playL = null;
    try { const play = (MiddleLayer.heldLog() || []).find((e) => e && e.eventId === np.pi); playL = play ? play.l : null; } catch (e) { playL = null; }
    let addL = null;
    try { addL = MiddleLayer.addedAt(np.dj, np.song.songKey, playL === null ? undefined : playL, { place: true }); } catch (e) { addL = null; }
    let since = null;
    try { since = MiddleLayer.settingSince("repeatCooldownMs"); } catch (e) { since = null; }
    if (typeof addL !== "number") return { before: null, addL: null, since: since, why: "add-unknown" };
    if (!since || typeof since.l !== "number") return { before: null, addL: addL, since: since, why: "since-unknown" };
    if (since.exact) return { before: addL < since.l, addL: addL, since: since, why: "by-position" };
    if (addL >= since.l) return { before: false, addL: addL, since: since, why: "after-the-bound" };
    return { before: null, addL: addL, since: since, why: "change-may-be-earlier" };
  }
  function _sweepRepeat() {
    if (!_running) return { ok: false, reason: "not-running", skipped: null, verdict: null };
    let np = null;
    try { np = MiddleLayer.roomState().nowPlaying; } catch (e) { np = null; }
    if (!np || !np.pi || !np.song || !np.song.songKey) {
      return { ok: false, reason: "nothing-playing", skipped: null, verdict: null };
    }
    if (_repeatActedPi === np.pi) return { ok: true, reason: "already-acted", skipped: null, verdict: null };

    if (!_mayAct()) return { ok: false, reason: "not-live", skipped: null, verdict: null };

    let v = null;
    try { v = Room.playedWithin(np.song.songKey, undefined, { dj: np.dj, beforeTs: np.startedAt }); } catch (e) { v = null; }
    if (!v) return { ok: false, reason: "no-reader", skipped: null, verdict: null };
    if (!_repeatFirst || _repeatFirst.pi !== np.pi) {
      let late = false;
      try {
        const now = (typeof ServerClock !== "undefined" && ServerClock.serverNow) ? ServerClock.serverNow() : 0;
        late = !!(now && typeof np.startedAt === "number" && now - np.startedAt > REPEAT_DECIDE_MS);
      } catch (e) { late = false; }
      _repeatFirst = { pi: np.pi, decidable: !late && v.known === true };
    }
    if (v.blocked && !_repeatFirst.decidable) {
      return { ok: true, reason: "let-play", skipped: null, verdict: v };
    }
    if (v.blocked) {
      const o = _addedBeforeChange(np);
      if (o.before === true) return { ok: true, reason: "added-before-change", skipped: null, verdict: v, order: o };
      if (o.before === null) return { ok: true, reason: "cannot-tell-order", skipped: null, verdict: v, order: o };
    }
    if (!v.blocked) {
      return { ok: true, reason: v.known ? "allowed" : "cannot-tell", skipped: null, verdict: v };
    }

    if (typeof Skip === "undefined" || typeof Skip.skip !== "function") {
      return { ok: false, reason: "no-skip-feature", skipped: null, verdict: v };
    }
    _repeatActedPi = np.pi;
    const who = np.song.songKey;
    const agoMin = Math.max(1, Math.round((v.agoMs || 0) / 60000));
    Logger.info("BotRuntime: repeat — " + who + " played " + agoMin + " minute(s) ago and the room's "
      + "cooldown is " + Math.round(v.cooldownMs / 60000) + " minute(s); skipping");
    // "repeat" says why. Without it this skip counts as a playing, and the song could never play again.
    Promise.resolve(Skip.skip("repeat")).then((r) => {
      if (!r || !r.ok) {
        Logger.info("BotRuntime: the repeat skip of " + who + " did not take — "
          + ((r && r.reason) || "no reason given") + "; the playing has moved on either way");
        return;
      }
      _announceRepeat(who, agoMin);
    }, () => {});
    return { ok: true, reason: "skipping", skipped: who, verdict: v };
  }

  // Always to the main chat, see "Messages and removals".
  function _announceRepeat(songKey, agoMin) {
    if (typeof Chat === "undefined" || typeof Chat.sendTo !== "function") return;
    let mainId = null;
    try {
      const t = (typeof Room !== "undefined" && Room.chatTiers) ? Room.chatTiers() : null;
      mainId = t ? t.mainId : null;
    } catch (e) { mainId = null; }
    if (!mainId) return;
    try {
      Chat.sendTo(mainId, "Skipped " + Songs.shownAs(songKey) + " — it played " + agoMin + " minute(s) ago, and "
        + "this room does not replay a song that soon.");
    } catch (e) {}
  }

  let _lastRepeatReason = null;
  // Only when the answer is another one than before.
  function _reportRepeat(r) {
    if (!r) return;
    const why = r.reason || null;
    if (why === _lastRepeatReason) return;
    _lastRepeatReason = why;
    if (why === "cannot-tell") {
      Logger.warn("BotRuntime: the replay cooldown is set and this bot cannot enforce it yet — its "
        + "play history does not reach back a full window, so it refuses to guess. It will start "
        + "acting once the history covers the window, and says so when it does");
      return;
    }
    if (why === "no-skip-feature") {
      Logger.warn("BotRuntime: the replay cooldown is set and the skip feature is not wired, so "
        + "nothing can act on it");
      return;
    }
    if (why === "allowed") {
      Logger.debug("BotRuntime: replay cooldown — this playing is inside no cooldown");
    }
  }

  // --- Block-262  What the bot remembers, and may it judge now
  let _pending = Object.create(null);   // person -> when we warned them about the queue
  const JOIN_IN_FLIGHT_MS = 30000;   // in a bot room a join counts only after the bot passed it on. Someone who just joined is not away
  const _joinSeenAt = Object.create(null);
  let _presRefusedSaid = null;
  let _sweepRefusedSaid = null;
  let _presPending = Object.create(null);   // person -> when we warned them about the presence chat. Its own time to answer
  let _presAdopted = Object.create(null);   // this warning was the one for the queue, so the queue says thanks
  let _thankedAt = Object.create(null);

  function _sweepEnv() {
    if (!_running) return null;
    if (typeof Room === "undefined" || typeof Room.idleFor !== "function") return null;
    let st = null;
    try { st = MiddleLayer.roomState(); } catch (e) { return null; }
    if (!st || !Array.isArray(st.rotation) || !st.settings) return null;
    let now = 0;
    try { now = (typeof ServerClock !== "undefined" && ServerClock.serverNow) ? ServerClock.serverNow() : 0; }
    catch (e) { now = 0; }
    if (!now) return null;
    return { st: st, now: now };
  }

  // null: this engine has no such question.
  function _mayAct() { try { const v = MiddleLayer.mayAct(); return v === null || v.ok === true; } catch (e) { return false; } }
  // null when the bot may judge. With an unknown server time, everyone could look away.
  function _mayJudge() {
    if (!_mayAct()) return "not-live";
    let learned = true;
    try {
      if (typeof ServerClock !== "undefined" && typeof ServerClock.hasOffset === "function") {
        learned = !!ServerClock.hasOffset();
      }
    } catch (e) { learned = false; }
    if (!learned) return "no-clock";
    return null;
  }

  // --- Block-263  Reload once a day
  // The Matrix library never lets go of old messages. A new start takes seconds and opens the same room again.
  const RELOAD_AFTER_MS = 24 * 60 * 60 * 1000;
  const QUIET = Object.freeze({ settledMs: 30000, beforeChangeMs: 60000 });
  let _pageStartedAt = null, _reloading = false;
  let _reloadPage = () => { try { if (typeof location !== "undefined" && location.reload) location.reload(); } catch (e) {} };
  function quietMoment(now) {
    if (typeof now !== "number" || !now) return { quiet: false, reason: "no-clock" };
    let st = null;
    try { st = MiddleLayer.roomState(); } catch (e) { st = null; }
    if (!st) return { quiet: false, reason: "no-state" };
    const np = st.nowPlaying;
    if (np) {
      const adv = st.advance || {};
      if (typeof np.startedAt !== "number" || now - np.startedAt < QUIET.settledMs) return { quiet: false, reason: "song-just-changed" };
      if (typeof adv.earliestAt !== "number" || now >= adv.earliestAt - QUIET.beforeChangeMs) return { quiet: false, reason: "song-about-to-change" };
    }
    let unsent = 0;
    try { unsent = MiddleLayer.unsent() || 0; } catch (e) { unsent = 1; }
    if (unsent > 0) return { quiet: false, reason: "unsent-acts" };
    if (Object.keys(_pending).length > 0) return { quiet: false, reason: "queue-warning-outstanding" };
    if (Object.keys(_presPending).length > 0) return { quiet: false, reason: "presence-warning-outstanding" };
    return { quiet: true, reason: null };
  }
  function maybeDailyReload(now) {
    if (_reloading) return { reloaded: false, reason: "already-reloading" };
    if (typeof now !== "number" || !now) return { reloaded: false, reason: "no-clock" };
    if (_pageStartedAt === null) { _pageStartedAt = now; return { reloaded: false, reason: "not-a-day" }; }
    if (now - _pageStartedAt < RELOAD_AFTER_MS) return { reloaded: false, reason: "not-a-day" };
    const q = quietMoment(now);
    if (!q.quiet) return { reloaded: false, reason: q.reason };
    _reloading = true;
    try { Logger.info("BotRuntime: a quiet moment after a day up — reloading the tab to let the library start fresh"); } catch (e) {}
    try { MiddleLayer.act("history.saveNow"); } catch (e) {}
    // Leave first: that sends what the bot still had to send, and the tab remembers the room.
    try { if (typeof Room !== "undefined" && Room.leave) Room.leave("the daily reload", { reloading: true }); } catch (e) {}
    _reloadPage();
    return { reloaded: true, reason: null };
  }
  function _setReloadForTest(fn) { _reloadPage = fn; _reloading = false; _pageStartedAt = null; }

  // --- Block-264  One round of checks
  // First do everything, then wait for the answers, and only then say what happened.
  function tick() {
    _lastTickAt = Date.now();
    let idleReport = null, presReport = null;
    try { idleReport = sweepIdle(); } catch (e) { idleReport = null; }
    try { presReport = reconcilePresence(); } catch (e) { presReport = null; }
    let _rl = null;
    try { _rl = maybeDailyReload((typeof ServerClock !== "undefined" && ServerClock.serverNow) ? ServerClock.serverNow() : 0); } catch (e) {}
    if (_rl && _rl.reloaded) return Promise.resolve(null);
    try { sweepRepeat(); } catch (e) {}
    return Promise.all([
      Promise.resolve(idleReport && idleReport.settled).catch(() => null),
      Promise.resolve(presReport && presReport.settled).catch(() => null),
    ]).then(() => {
      try { _reportSweep(idleReport); } catch (e) {}
      try { _reportPresence(presReport); } catch (e) {}
      try {
        // Together, so one person gets one line.
        _announceRemovals(idleReport && idleReport.removed, presReport && presReport.removed);
      } catch (e) {}
    }).catch(() => {});
  }

  // --- Block-265  People in the queue who are away
  // Warn, wait botPingMs, look again, and remove when still nothing happened. The owner is no exception: a place that
  // nobody uses
  // holds up the room. The bot never judges itself.
  function sweepIdle() {
    const env = _sweepEnv();
    if (!env) return { ok: false, reason: "no-state", warned: [], removed: [], skipped: [], settled: Promise.resolve([]) };
    const blocked = _mayJudge();
    if (blocked) return { ok: false, reason: blocked, warned: [], removed: [], skipped: [], settled: Promise.resolve([]) };
    const { st, now } = env;
    const pingMs = st.settings.botPingMs;
    if (typeof pingMs !== "number" || !isFinite(pingMs)) {
      return { ok: false, reason: "no-ping-window", warned: [], removed: [], skipped: [], settled: Promise.resolve([]) };
    }
    const sw = st.settings;
    // Not readable means: remove nobody, but keep saying what we always said.
    if (sw.botQueueRemove !== true) {
      for (const u in _pending) delete _pending[u];
      return { ok: true, reason: null, off: true, warned: [], removed: [], skipped: [],
               looked: st.rotation.length, pending: 0, settled: Promise.resolve([]) };
    }
    const warnOn = sw.botQueueWarn !== false, thanksOn = sw.botQueueThanks !== false;
    const warned = [], removed = [], skipped = [], settling = [];
    let view;
    for (const entry of st.rotation) {
      const who = entry && entry.user;
      if (typeof who !== "string" || !who) continue;
      if (who === _myId()) continue;
      const justJoined = _joinSeenAt[who];
      if (typeof justJoined === "number" && Math.abs(now - justJoined) < JOIN_IN_FLIGHT_MS) {
        delete _pending[who];
        continue;
      }
      let idle = null;
      try { idle = Room.idleFor(who, now); } catch (e) { idle = null; }
      const ent = enteredAt(who);
      // A press on Join can get lost, while the songs arrive. So the bot also adds the moment that someone came in.
      if (ent !== null && st.settings.activityQueue && st.settings.activityQueue.rotation === true) {
        const sinceJoin = Math.max(0, now - ent);
        if (!idle || idle.known !== true || sinceJoin < idle.idleMs) {
          const w = (idle && typeof idle.windowMs === "number")
            ? idle.windowMs : st.settings.queueIdleMs;
          idle = { known: true, idleMs: sinceJoin, overdue: sinceJoin >= w, windowMs: w,
                   lastTs: ent, reachMs: (idle && typeof idle.reachMs === "number") ? idle.reachMs : 0 };
        }
      }
      if (!idle || idle.known !== true) { skipped.push(who); delete _pending[who]; continue; }

      if (st.settings.botQueueChat === true) {
        const w = idle.windowMs;
        // Two questions: did they say something, and did we listen long enough to say that they did not?
        if (view === undefined) { try { view = _noteView(Room.presenceView(now)); } catch (e) { view = null; } }
        if (_chatActiveWithin(view, who, now, w)) { delete _pending[who]; continue; }
        if (!_chatCanAnswer(view, now, w)) { skipped.push(who); delete _pending[who]; continue; }
      }

      if (!idle.overdue) {
        if (typeof _pending[who] === "number" && thanksOn) { _unwarn(who, "queue", now); }
        delete _pending[who];
        continue;
      }

      const warnedAt = _pending[who];
      // Without warnings: removed as soon as the time is over. A failed one is tried again in the next round.
      if (!warnOn) {
        removed.push(who);
        settling.push(_remove(who).then((okd) => {
          if (okd) { delete _pending[who]; return; }
          const k = removed.indexOf(who); if (k >= 0) removed.splice(k, 1);
        }));
        continue;
      }
      if (typeof warnedAt !== "number") {
        _pending[who] = now;
        warned.push(who);
        settling.push(Promise.resolve(_warn(who, idle, pingMs)).then((okd) => {
          if (!okd) { const k = warned.indexOf(who); if (k >= 0) warned.splice(k, 1); }
        }));
        continue;
      }
      // Keep the mark until the removal worked. Without it they count as new, and are warned again, on and on.
      if (now - warnedAt >= pingMs) {
        removed.push(who);
        settling.push(_remove(who).then((okd) => {
          if (okd) { delete _pending[who]; return; }
          const k = removed.indexOf(who); if (k >= 0) removed.splice(k, 1);
        }));
      }
    }
    let stillPending = 0;
    for (const entry of st.rotation) {
      const u = entry && entry.user;
      if (typeof u === "string" && typeof _pending[u] === "number") stillPending++;
    }
    return { ok: true, reason: null, warned: warned, removed: removed, skipped: skipped,
             looked: st.rotation.length, pending: stillPending,
             settled: Promise.all(settling) };
  }

  // --- Block-266  Keep the presence chat right
  // Active people are invited. People who are away are warned and then taken out: always a kick, never a ban.
  function reconcilePresence() {
    const blockedP = _mayJudge();
    if (blockedP) {
      return { ok: false, reason: blockedP, added: [], removed: [], warned: [], refused: [],
               inChannelCount: 0, pending: 0, awaiting: 0, settled: Promise.resolve([]),
               active: 0, inChannel: 0, chatBlind: false };
    }
    if (!_running) return { ok: false, reason: "not-running", added: [], removed: [], warned: [], refused: [],
               settled: Promise.resolve([]) };
    const ch = _running.channels && _running.channels.presence_chat;
    if (!ch) return { ok: false, reason: "no-presence-channel", added: [], removed: [], warned: [], refused: [],
               settled: Promise.resolve([]) };
    if (typeof Room === "undefined" || typeof Room.presenceView !== "function") {
      return { ok: false, reason: "no-reader", added: [], removed: [], warned: [], refused: [],
               settled: Promise.resolve([]) };
    }
    let now = 0;
    try { now = (typeof ServerClock !== "undefined" && ServerClock.serverNow) ? ServerClock.serverNow() : 0; }
    catch (e) { now = 0; }
    if (!now) return { ok: false, reason: "no-clock", added: [], removed: [], warned: [], refused: [],
               settled: Promise.resolve([]) };

    let fold = null;
    try { fold = _noteView(Room.presenceView(now)); } catch (e) { fold = null; }
    if (!fold || !Array.isArray(fold.people)) {
      return { ok: false, reason: "no-fold", added: [], removed: [], warned: [], refused: [],
               settled: Promise.resolve([]) };
    }

    let present = null, members = null;
    // null is "cannot read". Read as "nobody is in", it would invite the whole room.
    try { present = MiddleLayer.presenceChat(ch); members = present.people; } catch (e) { members = null; }
    if (members === null) {
      return { ok: false, reason: "membership-unreadable", added: [], removed: [], warned: [], refused: [],
               settled: Promise.resolve([]) };
    }

    const me = _myId();
    const want = Object.create(null);
    for (const p of fold.people) { if (p && p.userId && p.userId !== me) want[p.userId] = true; }

    let chatBlind = false;   // we did not listen long enough, so nobody is taken out
    try {
      const s2 = MiddleLayer.roomState().settings;
      if (s2 && s2.botPresenceChat === true && !_chatCanAnswer(fold, now, s2.botAfkMs)) chatBlind = true;
    } catch (e) { chatBlind = true; }
    const have = Object.create(null);
    for (const u of members) { if (u !== me) have[u] = true; }

    let invitedList = null;
    try { invitedList = present.invited; } catch (e) { invitedList = null; }
    const offered = Object.create(null);
    for (const u in have) offered[u] = true;
    // Asked already? Then not again, or they get an invite every round.
    if (Array.isArray(invitedList)) for (const u of invitedList) { if (u !== me) offered[u] = true; }
    let pingMs = null, removeOn = false, warnOn = true, thanksOn = true;
    try {
      const sw = MiddleLayer.roomState().settings;
      const g = sw.botPresencePingMs;
      if (typeof g === "number" && isFinite(g)) pingMs = g;
      removeOn = sw.botPresenceRemove === true;
      warnOn = sw.botPresenceWarn !== false;
      thanksOn = sw.botPresenceThanks !== false;
    } catch (e) { pingMs = null; removeOn = false; }

    let ownerIds = null;   // null: we cannot tell who the owner is, so nobody is taken out
    let inRoom = null;   // null: we cannot tell who is in the room, so nobody is invited
    try {
      const people = (MiddleLayer.members() || {}).people;
      if (Array.isArray(people)) {
        inRoom = Object.create(null);
        for (const p of people) { if (p && p.ref) inRoom[p.ref] = true; }
        const bot = botRank();
        if (bot !== null) {
          ownerIds = Object.create(null);
          // The same rank is enough: Matrix lets nobody kick someone of their own rank.
          for (const p of people) if (p && p.ref && _notBelowBot(p.rank, bot)) ownerIds[p.ref] = true;
        }
      }
    } catch (e) { ownerIds = null; }

    const added = [], removed = [], pending = [], toWarn = [], refused = [];
    const notInRoom = [];
    for (const u in want) {
      if (offered[u]) continue;
      // Staff may just have removed this person from the room.
      if (!inRoom || !inRoom[u]) { notInRoom.push(u); continue; }
      added.push(u); _addPresence(ch, u);
    }
    for (const u in have) {
      if (want[u]) {
        const at0 = _presPending[u];
        // The one who warned says thanks, once.
        if (typeof at0 === "number" && !_presAdopted[u] && thanksOn
            && !(typeof _thankedAt[u] === "number" && _thankedAt[u] >= at0)) _unwarn(u, "presence", now);
        delete _presPending[u]; delete _presAdopted[u];
        continue;
      }
      if (chatBlind) continue;
      // The log is too short to say who is away.
      if (fold.bounded === true) continue;
      if (ownerIds === null || ownerIds[u]) continue;
      if (!removeOn) { delete _presPending[u]; delete _presAdopted[u]; continue; }

      if (warnOn) {
        if (pingMs === null) continue;
        const at = _presPending[u];
        if (typeof at !== "number") {
          const q = _pending[u];
          // The queue warned them already. Use that warning and its time, and send no second one.
          if (typeof q === "number" && (now - q) < pingMs) { _presPending[u] = q; _presAdopted[u] = true; continue; }
          _presPending[u] = now; delete _presAdopted[u];
          toWarn.push(u);
          // A warning that did not arrive starts no countdown.
          pending.push(Promise.resolve(_warnPresence(u, pingMs)).then((okd) => {
            if (okd) return;
            delete _presPending[u];
            const k = toWarn.indexOf(u); if (k >= 0) toWarn.splice(k, 1);
          }));
          continue;
        }
        if (now - at < pingMs) continue;
      }
      removed.push(u);
      pending.push(_dropPresence(ch, u).then((res) => {
        // Here too: the mark stays until it worked.
        if (res && res.ok) { delete _presPending[u]; delete _presAdopted[u]; return; }
        const k = removed.indexOf(u); if (k >= 0) removed.splice(k, 1);
        const why = u + " (" + ((res && res.reason) || "refused")
          + ((res && res.detail) ? ": " + res.detail : "") + ")";
        refused.push(why);
        Logger.warn("BotRuntime: presence removal REFUSED — " + why
          + ". The mark is kept, so this retries every pass without re-warning; it will keep "
          + "failing until this client can kick in that channel");
      }));
    }
    added.sort(); removed.sort(); toWarn.sort();
    let stillPending = 0;
    for (const u in have) { if (typeof _presPending[u] === "number") stillPending++; }
    let awaiting = 0;
    for (const u in want) { if (!have[u] && offered[u]) awaiting++; }
    return { ok: true, reason: null, added: added, removed: removed, warned: toWarn,
             refused: refused, inChannelCount: Object.keys(have).length, pending: stillPending,
             awaiting: awaiting,
             settled: Promise.all(pending),
             active: Object.keys(want).length, inChannel: Object.keys(have).length,
             chatBlind: chatBlind, off: !removeOn, notInRoom: notInRoom.sort() };
  }

  function _addPresence(ch, who) {
    try { Promise.resolve(MiddleLayer.act("presence.invite", { ref: ch, person: who })).catch(() => {}); } catch (e) {}
  }
  function _dropPresence(ch, who) {
    try {
      return Promise.resolve(MiddleLayer.act("presence.remove", { ref: ch, person: who }))
        .then((r) => {
          if (r && r.ok !== false) return { ok: true, reason: null };
          return { ok: false, reason: ((r && r.reason) || "refused"),
                   detail: (r && r.detail) || null };
        })
        .catch((e) => ({ ok: false, reason: "threw", detail: (e && e.message) || null }));
    } catch (e) { return Promise.resolve({ ok: false, reason: "threw", detail: (e && e.message) || null }); }
  }

  // --- Block-267  Who spoke, and what the log says
  // Chat is not part of the room's events. The bot hears all chats, and shares one record of who spoke with the
  // People tab.
  let _chatTiersSeen = 0;
  function _noteView(v) { try { _chatTiersSeen = (v && typeof v.chatTierCount === "number") ? v.chatTierCount : 0; } catch (e) {} return v; }
  function _chatCanAnswer(view, now, windowMs) {
    if (!view || typeof view.chatKnownFrom !== "number" || typeof windowMs !== "number" || !(windowMs > 0)) return false;
    return view.chatKnownFrom <= now - windowMs;
  }

  function _chatActiveWithin(view, who, now, windowMs) {
    const last = view && view.chatLast ? view.chatLast[who] : undefined;
    return typeof last === "number" && last >= now - windowMs && last <= now;
  }

  function _myId() {
    try { return MiddleLayer.me(); } catch (e) { return null; }
  }

  // Always rounded down. Rounded up, it promises time that nobody gets.
  function _humanSpan(ms) {
    const n = (typeof ms === "number" && isFinite(ms) && ms > 0) ? ms : 0;
    if (n < 60000) return Math.max(1, Math.floor(n / 1000)) + " seconds";
    const m = Math.floor(n / 60000);
    return m + (m === 1 ? " minute" : " minutes");
  }

  // Names, not numbers: the question is always who.
  function _reportSweep(r) {
    if (!r) return;
    if (r.ok === false) {
      if (r.reason !== _sweepRefusedSaid) { Logger.warn("BotRuntime: idle sweep refused — " + r.reason); _sweepRefusedSaid = r.reason; }
      return;
    }
    if (_sweepRefusedSaid) {
      Logger.info("BotRuntime: idle sweep is running again (it was refused — " + _sweepRefusedSaid + ")");
      _sweepRefusedSaid = null;
    }
    if (r.off) { Logger.debug("BotRuntime: idle sweep — off: this room does not remove idle DJs"); return; }
    if (r.warned.length || r.removed.length || (r.skipped && r.skipped.length)) {
      Logger.info("BotRuntime: idle sweep — warned [" + _names(r.warned)
        + "], removed [" + _names(r.removed)
        + "], skipped-unknowable [" + _names(r.skipped) + "]");
      return;
    }
    // Say what was looked at, not "nobody was away": someone can be warned and still have time.
    Logger.debug("BotRuntime: idle sweep — ran, looked at " + (r.looked || 0)
      + " in rotation, " + (r.pending || 0) + " already warned and waiting");
  }
  function _reportPresence(r) {
    if (!r) return;
    if (r.ok === false) { if (r.reason !== _presRefusedSaid) { Logger.warn("BotRuntime: presence reconcile refused — " + r.reason); _presRefusedSaid = r.reason; } return; }
    _presRefusedSaid = null;
    if (r.added.length || r.removed.length || (r.warned && r.warned.length)) {
      Logger.info("BotRuntime: presence — added [" + _names(r.added)
        + "], warned [" + _names(r.warned || []) + "], removed [" + _names(r.removed) + "]");
      return;
    }
    if (r.refused && r.refused.length) return;
    Logger.debug("BotRuntime: presence — ran" + (r.off ? " (removal is off in this room)" : "") + ", "
      + (r.inChannelCount || 0) + " in the channel, "
      + (r.pending || 0) + " already warned and waiting, "
      + (r.awaiting || 0) + " invited and not yet in");
  }

  // --- Block-268  Messages and removals
  // A warning answers whether it arrived, because the removal waits for that. Thanks and announcements may fail.
  // Rules:    Rule-007  Bot messages go to the main chat
  function _warnPresence(who, graceMs) {
    if (typeof Chat === "undefined" || typeof Chat.sendTo !== "function") return Promise.resolve(false);
    let mainId = null;
    try {
      const t = (typeof Room !== "undefined" && Room.chatTiers) ? Room.chatTiers() : null;
      mainId = t ? t.mainId : null;
    } catch (e) { mainId = null; }
    if (!mainId) return Promise.resolve(false);
    let p = null;
    // Call it inside the try. Inside Promise.resolve( ) an error of the call itself would get away and end the whole
    // round.
    try {
      p = Chat.sendTo(mainId, who + " — AFK check. Do something in the next "
        + _humanSpan(graceMs) + " to stay in the presence chat.");
    } catch (e) { return Promise.resolve(false); }
    return Promise.resolve(p).then((r) => !(r && r.ok === false), () => false);
  }

  function _warn(who, idle, graceMs) {
    if (typeof Chat === "undefined" || typeof Chat.sendTo !== "function") { delete _pending[who]; return Promise.resolve(false); }
    let mainId = null;
    try {
      const t = (typeof Room !== "undefined" && Room.chatTiers) ? Room.chatTiers() : null;
      mainId = t ? t.mainId : null;
    } catch (e) { mainId = null; }
    if (!mainId) { delete _pending[who]; return Promise.resolve(false); }
    const grace = _humanSpan(graceMs);
    let p = null;
    try {
      p = Chat.sendTo(mainId,
        who + " — AFK check. Do something in the next " + grace + " to keep your place."
      );
    } catch (e) { delete _pending[who]; return Promise.resolve(false); }
    return Promise.resolve(p).then((r) => {
      const okd = !(r && r.ok === false);
      if (!okd) delete _pending[who];
      return okd;
    }, () => { delete _pending[who]; return false; });
  }

  function _unwarn(who, kind, now) {
    if (typeof Chat === "undefined" || typeof Chat.sendTo !== "function") return;
    let mainId = null;
    try {
      const t = (typeof Room !== "undefined" && Room.chatTiers) ? Room.chatTiers() : null;
      mainId = t ? t.mainId : null;
    } catch (e) { mainId = null; }
    if (!mainId) return;
    if (typeof now === "number") _thankedAt[who] = now;
    try {
      Promise.resolve(Chat.sendTo(mainId,
        // Only the queue can say that a place was kept.
        who + (kind === "presence" ? " — thanks, you're back." : " — thanks, you're back. Place kept.")
      )).catch(() => {});
    } catch (e) {}
  }

  function _announceRemovals(queueRemoved, presenceRemoved) {
    if (typeof Chat === "undefined" || typeof Chat.sendTo !== "function") return [];
    let qSay = true, pSay = true;
    try {
      const sw = MiddleLayer.roomState().settings;
      qSay = sw.botQueueAnnounce !== false; pSay = sw.botPresenceAnnounce !== false;
    } catch (e) {}
    const q = (qSay && Array.isArray(queueRemoved)) ? queueRemoved : [];
    const pr = (pSay && Array.isArray(presenceRemoved)) ? presenceRemoved : [];
    if (!q.length && !pr.length) return [];
    let mainId = null;
    try {
      const t = (typeof Room !== "undefined" && Room.chatTiers) ? Room.chatTiers() : null;
      mainId = t ? t.mainId : null;
    } catch (e) { mainId = null; }
    if (!mainId) return [];

    const seen = Object.create(null);
    for (const u of q) { if (u) (seen[u] = seen[u] || {}).queue = true; }
    for (const u of pr) { if (u) (seen[u] = seen[u] || {}).presence = true; }

    const said = [];
    for (const who of Object.keys(seen).sort()) {
      const f = seen[who];
      const what = (f.queue && f.presence) ? "the queue and the presence chat"
                 : (f.queue ? "the queue" : "the presence chat");
      const line = who + " was removed from " + what + " — away too long.";
      said.push(line);
      try { Promise.resolve(Chat.sendTo(mainId, line)).catch(() => {}); } catch (e) {}
    }
    return said;
  }

  function _remove(who) {
    if (typeof Queue === "undefined" || typeof Queue.remove !== "function") return Promise.resolve(false);
    let p = null;
    try { p = Queue.remove(who); } catch (e) { return Promise.resolve(false); }
    // Nothing back means that nothing was sent, so it is no removal.
    return Promise.resolve(p).then((r) => !!(r && typeof r === "object" && r.ok !== false), () => false);
  }

  // --- Block-269  Stop
  // Clears what belongs to this room, or someone could be removed here for a warning they got in another room.
  function stop(why) {
    if (!_running) return { ok: false, reason: "not-running" };
    const dropped = { requests: _heldRequests.length, warnings: Object.keys(_pending).length + Object.keys(_presPending).length };
    try { MiddleLayer.off("awake", _onAwake); } catch (e) {}
    try { MiddleLayer.off("botMessages", _onMessage); } catch (e) {}
    _sweepRefusedSaid = null;
    if (_sweepTimer !== null && typeof clearInterval === "function") {
      try { clearInterval(_sweepTimer); } catch (e) {}
    }
    _sweepTimer = null;
    _heldRequests = [];
    _pending = Object.create(null);
    _presPending = Object.create(null);
    _presAdopted = Object.create(null);
    _thankedAt = Object.create(null);
    _repeatActedPi = null;
    for (const u in _entries) delete _entries[u];
    _lastRotation = null;
    _running = null;
    _alarmSlept = false; _alarmSay();
    if (why) {
      try {
        Logger.info("BotRuntime: stopped — " + why + (dropped.requests || dropped.warnings ? " (" + dropped.requests +
          " held settings request(s) and " + dropped.warnings + " outstanding warning(s) dropped)" : ""));
      } catch (e) {}
    }
    return { ok: true, dropped: dropped };
  }

  // --- Block-270  What the bot did, and what it cannot do
  // seen counts only requests for settings, so 0 is normal. noType and notHandled show that messages reach the bot at
  // all.
  function status() {
    if (!_running) return { running: false, mode: null, rank: null, seen: 0, acted: 0, refused: 0,
                            noType: 0, notHandled: 0 };
    return { running: true, mode: _running.mode, rank: _running.rank,
             seen: _running.seen, acted: _running.acted, refused: _running.refused,
             noType: _running.noType, notHandled: _running.ours - _running.seen };
  }

  function _names(list, cap) {
    const a = Array.isArray(list) ? list.filter(Boolean) : [];
    if (!a.length) return "none";
    const n = (typeof cap === "number" && cap > 0) ? cap : 6;
    return a.slice(0, n).join(", ") + (a.length > n ? " (+" + (a.length - n) + " more)" : "");
  }
  function _brief(v) {
    if (v === null || v === undefined) return String(v);
    if (Array.isArray(v)) return "[" + v.length + " rows]";
    if (typeof v === "object") {
      const ks = Object.keys(v);
      if (!ks.length) return "{}";
      if (ks.length > 8) return "{" + ks.length + " keys}";
      return "{" + ks.map((k) => k + ":" + _brief(v[k])).join(",") + "}";
    }
    return String(v);
  }
  function _settingsLine() {
    let s = null;
    try { s = MiddleLayer.roomState().settings; } catch (e) { s = null; }
    if (!s || typeof s !== "object") {
      return "settings UNREADABLE — nothing here can say which rules the bot is applying";
    }
    // All settings, not a chosen list: a list would miss the new ones.
    return Object.keys(s).sort().map((k) => k + "=" + _brief(s[k])).join(" ");
  }

  function _capabilities() {
    const cap = { events: null, chatChannels: null, presenceChannel: null,
                  presencePower: null, presenceKickAt: null, presenceCanKick: null, presenceJoined: null,
                  roster: null, chatFeed: false, chatTiers: null, timer: false, notes: [] };
    const ch = (_running && _running.channels) || null;
    let tax = null;
    try { tax = MiddleLayer.roomTypes().parts; }
    catch (e) { tax = null; }

    if (!Array.isArray(tax)) {
      cap.notes.push("channel table UNREADABLE — cannot say which channels are missing");
    } else if (!ch) {
      cap.notes.push("no channel map was handed to start() — the bot was given nothing to work with");
    } else {
      // A channel of a later upgrade is not made yet. That is not the same as missing.
      const reach = tax.reduce((m, r) => (r && typeof r.batch === "number" && ch[r.key] && r.batch > m) ? r.batch : m, 0);
      const count = (kind) => {
        const rows = tax.filter((r) => r && r.kind === kind && typeof r.key === "string");
        const absent = rows.filter((r) => !ch[r.key]);
        const notYet = absent.filter((r) => reach > 0 && typeof r.batch === "number" && r.batch > reach);
        const missing = absent.filter((r) => notYet.indexOf(r) < 0).map((r) => r.slug || r.key);
        return { have: rows.length - absent.length, want: rows.length - notYet.length, missing: missing,
                 notYet: notYet.map((r) => r.slug || r.key), reach: reach };
      };
      cap.events = count("events");
      cap.chatChannels = count("chat");
      const pRow = tax.filter((r) => r && r.kind === "presence")[0] || null;
      const pId = (pRow && pRow.key) ? ch[pRow.key] : null;
      cap.presenceChannel = !!pId;
      if (pId) {
        try { cap.presenceJoined = MiddleLayer.room(pId).mine === "join"; }
        catch (e) { cap.presenceJoined = null; }
        // Rank counts per channel. The bot once had 99 in the room and 0 in this channel, and could remove nobody.
        try {
          const kick = MiddleLayer.presenceChat(pId).removing;
          cap.presencePower = kick.rank; cap.presenceKickAt = kick.need; cap.presenceCanKick = kick.can;
        } catch (e) {}
      }
    }

    try {
      const roster = (MiddleLayer.members() || {}).people;
      cap.roster = Array.isArray(roster) ? roster.length : null;
    } catch (e) { cap.roster = null; }

    cap.chatFeed = _chatTiersSeen > 0;
    try { cap.chatTiers = (typeof Chat !== "undefined" && Chat.readableTiers)
                            ? Chat.readableTiers().length : null; }
    catch (e) { cap.chatTiers = null; }
    cap.timer = _sweepTimer !== null;
    return cap;
  }

  function _reportCapabilities(cap) {
    const bit = (c) => (c ? c.have + "/" + c.want + (c.missing.length ? " (not joined: " + c.missing.join(", ") + ")" : "") +
      ((c.notYet && c.notYet.length) ? " · not created yet: " + c.notYet.join(", ") + " (room at upgrade batch " + c.reach + ")" : "") : "unreadable");
    const parts = [];
    parts.push("events " + bit(cap.events));
    parts.push("chat " + bit(cap.chatChannels));
    let pres = (cap.presenceChannel === null) ? "unreadable"
      : !cap.presenceChannel ? "MISSING" : (cap.presenceJoined ? "joined" : "not joined");
    if (cap.presenceChannel) {
      if (cap.presenceCanKick === null) {
        pres += ", power UNREADABLE";
      } else if (cap.presenceCanKick) {
        pres += ", can kick (" + cap.presencePower + " of " + cap.presenceKickAt + ")";
      } else {
        pres += ", CANNOT KICK (" + cap.presencePower + " of " + cap.presenceKickAt + " needed)";
      }
    }
    parts.push("presence channel " + pres);
    parts.push("roster " + (cap.roster === null ? "UNREADABLE" : cap.roster + " rows"));
    parts.push("chat feed " + (cap.chatFeed ? "observing" : "NOT observing")
      + (cap.chatTiers === null ? "" : " (" + cap.chatTiers + " tier(s) readable)"));
    parts.push("sweep timer " + (cap.timer ? "on" : "OFF"));
    Logger.info("BotRuntime: capabilities — " + parts.join(" · "));

    const off = [];
    if (cap.roster === null) {
      off.push("presence removals (cannot identify the owner, so every drop is unsafe)");
    }
    if (cap.presenceChannel === false) off.push("presence entirely (no channel in this room)");
    else if (cap.presenceJoined === false) off.push("presence entirely (this client has not joined it)");
    else if (cap.presenceCanKick === false) {
      off.push("presence REMOVALS (power " + cap.presencePower + " in that channel, "
        + cap.presenceKickAt + " needed to kick — re-assign this account's rank so it is written "
        + "into every channel, or grant it there directly)");
    }
    if (!cap.timer) off.push("the idle sweep and the presence pass (no timer)");
    if (!cap.chatFeed) {
      Logger.info("BotRuntime: not observing chat — nobody will be judged silent on chat "
        + "evidence, so removals are FEWER rather than wrong");
    }
    if (cap.chatChannels && cap.chatChannels.missing.length) {
      Logger.warn("BotRuntime: chat tiers missing from this room (" + cap.chatChannels.missing.join(", ")
        + ") — anything said in them is invisible to the bot");
    }
    for (const note of cap.notes) Logger.warn("BotRuntime: " + note);
    if (off.length) {
      Logger.warn("BotRuntime: DISABLED — " + off.join("; "));
    }
    return cap;
  }

  function report() {
    const s = status();
    if (!s.running) {
      Logger.info("BotRuntime: NOT running on this client — nothing here acts as the bot");
      return s;
    }
    Logger.info("BotRuntime: running (" + s.mode + ", rank " + s.rank + ") — " +
      "handled " + s.seen + ", granted " + s.acted + ", refused " + s.refused + "; " +
      "skipped " + s.notHandled + " (not this mode's type), " + s.noType + " (no ddjp type)");
    Logger.info("BotRuntime: room settings — " + _settingsLine());
    // Asked again now. What was true at the start can have changed.
    try { _reportCapabilities(_capabilities()); } catch (e) {
      Logger.warn("BotRuntime: capability re-check failed — " + ((e && e.message) || e));
    }
    let q = 0, pz = 0;
    for (const u in _pending) { if (typeof _pending[u] === "number") q++; }
    for (const u in _presPending) { if (typeof _presPending[u] === "number") pz++; }
    Logger.info("BotRuntime: clocks — " + Object.keys(_entries).length + " known join time(s); "
      + q + " warned about the queue, " + pz + " about the presence chat");
    return s;
  }

  // --- Block-271  When did someone join the queue
  // The bot works it out from the queue itself: who is in it now, and was not before. Only the bot knows this, and
  // that is fine.
  // History:  History-014  Ways to know who joined that did not work
  const _entries = Object.create(null);
  let _lastRotation = null;

  function _rotationSet(rot) {
    const out = new Set();
    if (Array.isArray(rot)) for (const m of rot) { if (m && typeof m.user === "string") out.add(m.user); }
    return out;
  }
  function _applyRotation(now, ts) {
    if (_lastRotation !== null) {
      // Without a time we remember nothing. "Now" would make someone look active who came an hour ago.
      if (ts !== null) { for (const u of now) { if (!_lastRotation.has(u)) _entries[u] = ts; } }
      for (const u of _lastRotation) { if (!now.has(u)) delete _entries[u]; }
    }
    _lastRotation = now;
  }

  function _seedEntries() {
    let map = null;
    try { map = MiddleLayer.rotationEntries(); } catch (e) { map = null; }
    let n = 0;
    if (map && typeof map === "object") {
      for (const u in map) { if (typeof map[u] === "number") { _entries[u] = map[u]; n++; } }
    }
    try { _lastRotation = _rotationSet(MiddleLayer.roomState().rotation); }
    catch (e) { _lastRotation = new Set(); }
    return n;
  }

  function _seedAndSay() {
    try {
      const known = _seedEntries();
      Logger.info("BotRuntime: replayed the queue — " + known + " member(s) with a known join time"
        + ". Anyone missing joined before the log reaches, and reads as "
        + "cannot-say rather than as idle");
      return known;
    } catch (e) {
      Logger.warn("BotRuntime: queue replay failed — " + ((e && e.message) || e)
        + "; join times are unknown, so nobody will be credited for joining");
      return null;
    }
  }
  // room.js calls this when the past is read.
  function reseed() {
    if (!_running) return { ok: false, reason: "not-running" };
    for (const u in _entries) delete _entries[u];
    const known = _seedAndSay();
    return { ok: known !== null, known: known };
  }

  function _watchRotation(at) {
    let st = null;
    try { st = MiddleLayer.roomState(); } catch (e) { return; }
    if (!st) return;
    const ts = (typeof at === "number" && isFinite(at)) ? at : null;
    _applyRotation(_rotationSet(st.rotation), ts);
  }

  function enteredAt(who) {
    const t = _entries[who];
    return (typeof t === "number") ? t : null;
  }

  // --- Block-272  Messages, and requests for settings
  // People may ask for the settings that the owner opened for their rank. BotSettings alone decides about it, and
  // never hears
  // who asks, only the rank. Here we log who it was.
  // Something came in, whatever it is. Every message counts here, because everything can change the queue or the song.
  function _onCame(sign) {
    if (!_running) return;
    _tickIfDue();
    _watchRotation(sign.at);
    try { sweepRepeat(); } catch (e) {}
    if (sign.ours) _running.ours++; else _running.noType++;
  }
  // m: a message for the bot. Those that it wrote itself come here too, and it leaves them.
  function _onMessage(m) {
    if (!_running) return;
    if ((m.kind === "dj.join" || m.kind === "dj.declare") && m.from && typeof m.at === "number") {
      if (!(m.from in _joinSeenAt) || m.at > _joinSeenAt[m.from]) _joinSeenAt[m.from] = m.at;
    }
    if (MODES[_running.mode].handles.indexOf(m.kind) < 0) return;
    _running.seen++;
    if (m.kind === "bot.request") _handleRequest(m);
  }

  function _mayAnswer() {
    try { const v = MiddleLayer.mayAct(); return !(v && v.ok === false); } catch (e) { return false; }
  }
  function _drainHeldRequests() {
    if (!_running || !_heldRequests.length || !_mayAnswer()) return 0;
    const batch = _heldRequests; _heldRequests = [];
    for (const m of batch) { try { _handleRequest(m); } catch (e) {} }
    return batch.length;
  }
  function _handleRequest(m) {
    // Settings are always sent all together. A bot that is behind would put the old ones back.
    if (!_mayAnswer()) {
      _heldRequests.push(m);
      while (_heldRequests.length > MAX_HELD_REQUESTS) {
        const gone = _heldRequests.shift();
        _running.droppedHeld = (_running.droppedHeld || 0) + 1;
        Logger.warn("BotRuntime: a settings request from " + ((gone && gone.from) || "?") + " was DROPPED unanswered — more than " +
          MAX_HELD_REQUESTS + " waited while this tab caught up (" + _running.droppedHeld + " dropped so far)");
      }
      _running.heldForLive = (_running.heldForLive || 0) + 1;
      return;
    }
    let settings = null;
    try { settings = MiddleLayer.roomState().settings; } catch (e) { settings = null; }
    if (!settings) { _running.refused++; return; }
    // The rank that the engine found, never one in the message. null: it found none, and then it counts as the lowest rank.
    const p = BotSettings.authorIfPermitted(m.says || {}, m.rank, settings, _running.authorSettings);
    Promise.resolve(p).then((v) => {
      if (!_running) return;
      const who = m.from || "?", rank = m.rank || "unknown";
      const granted = (v && v.permitted) ? Object.keys(v.permitted) : [];
      const dropped = (v && Array.isArray(v.refused)) ? v.refused.map((r) => r.key + " (" + r.reason + ")") : [];
      if (v && v.ok) {
        _running.acted++;
        Logger.info("BotRuntime: request GRANTED — " + granted.map((k) => "`" + k + "`").join(", ") +
          " from " + who + " (rank " + rank + ")" + (dropped.length ? "; dropped " + dropped.join(", ") : ""));
      } else {
        _running.refused++;
        Logger.info("BotRuntime: request REFUSED — from " + who + " (rank " + rank + ") — " +
          ((v && v.reason) || "no verdict") + (dropped.length ? ": " + dropped.join(", ") : ""));
      }
    }, (e) => {
      if (!_running) return;
      _running.refused++;
      Logger.error("BotRuntime: request THREW — " + ((e && e.message) || e));
    });
  }

  // The settings of the bot show only when there is one.
  function botInRoom() {
    const name = botRank();
    let people = [];
    try { const m = MiddleLayer.members(); people = (m && m.people) || []; } catch (e) { return false; }
    return name !== null && people.some((p) => p && p.rank === name);
  }

  return {
    quietMoment, maybeDailyReload, _setReloadForTest,
    MODES, DEFAULT_MODE, botRank, botInRoom, eligible, start, reseed, stop, status, report, enteredAt, sweepIdle,
           sweepRepeat,
           reconcilePresence, tick, SWEEP_EVERY_MS, actingAsBot, mayOffer, BOT_MAY_NOT, viewOff,
           alarmNow, alarmSlept, alarmWoken, onAlarmChange };
})();
