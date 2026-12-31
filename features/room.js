// File-063  Room
// Job:      makes, opens and leaves rooms, connects all other parts to the open room, and runs its ranks, chats and
//           settings, and the room list
// Rules:    Rule-066  What starts in a room stops in leave
//           Rule-125  Look again after you waited
// Lessons:  -
// History:  History-043  Room does everything through the middle layer

// --- Block-366  Basics and signals
// The signals only say that something changed, never what. Who hears one looks for itself.
const Room = (() => {
  let current = null;
  const _rankChangeListeners = [];
  let _rankWired = false;
  let _channelWired = false;
  let _settingsWired = false;
  const _settingsListeners = [];
  let _hasEventsChannel = false;
  let _replayed = false;
  // A room that was made halfway. Also kept on the device, so it can be finished after a reload.
  let _pendingCreate = null;
  let _creatingRoom = false;

  function getCurrent() { return current; }
  function getChannels() { return current ? current.channels : null; }
  // What I may write in the room, as a word. For who stands above whom: myRankInMatrix.
  function myRank() { const r = MiddleLayer.myRanks(); return r ? r.room : null; }
  // My highest rank in Matrix: "above" for who made the room, "owner" for the bot.
  function myRankInMatrix() { const r = MiddleLayer.myRanks(); return r ? r.transport : null; }
  function onRankChange(fn) { if (fn && !_rankChangeListeners.includes(fn)) _rankChangeListeners.push(fn); }
  const _peopleViewListeners = [];
  function onPeopleViewChange(fn) { if (typeof fn === "function" && _peopleViewListeners.indexOf(fn) < 0) _peopleViewListeners.push(fn); }
  function peopleViewChanged() { for (const fn of _peopleViewListeners.slice()) { try { fn(); } catch (e) {} } }
  const _botCardListeners = [];
  function onBotCardChange(fn) { if (typeof fn === "function" && _botCardListeners.indexOf(fn) < 0) _botCardListeners.push(fn); }
  function botCardChanged() { for (const fn of _botCardListeners.slice()) { try { fn(); } catch (e) {} } }
  const _chatTiersListeners = [];
  function onChatTiersChanged(fn) { if (typeof fn === "function" && _chatTiersListeners.indexOf(fn) < 0) _chatTiersListeners.push(fn); }
  let _chatWired = false;

  // --- Block-3359  Who is active, and what happened
  // The middle layer works these out, for the bot and for the screens the same.
  function recentlyActive(nowTs) { return MiddleLayer.active(nowTs); }
  function idleFor(userId, nowTs) { return MiddleLayer.active(nowTs, { person: userId }); }
  function recentEvents(opts) { return MiddleLayer.feed(opts); }

  // --- Block-369  Who spoke when
  // Chat may never go into the events of the room: those are kept on the device, and chat is secret. So we keep who
  // spoke and when, never what, for each chat this person can read. Who is active then follows in the middle layer.
  // Rules:    Rule-076  Active means: a person did something
  const _vc = { key: null, tiers: Object.create(null), gen: 0, wired: false };
  function _vcKey() { try { const c = (api && typeof api.getCurrent === "function") ? api.getCurrent() : current; return (c && c.channels) ? JSON.stringify(c.channels) : null; } catch (e) { return null; } }
  function _vcWire() {
    if (_vc.wired) return;
    _vc.wired = true;
    MiddleLayer.on("chatMessages", function (m) {
      const t = (m.kind === "line" && m.from) ? _vc.tiers[m.ref] : null;
      if (t && typeof m.at === "number" && !(t.people[m.from] >= m.at)) t.people[m.from] = m.at;
    });
  }
  function _vcRead(id, since) {
    const t = _vc.tiers[id], gen = _vc.gen;
    const spoke = (t && !t.reading) ? MiddleLayer.chatReach(id).spoke : null;
    if (!spoke) return;
    t.reading = true;
    Promise.resolve(spoke(since)).then(function (r) {
      if (gen !== _vc.gen || _vc.tiers[id] !== t) return;
      t.reading = false;
      if (!r || r.ok !== true) return;
      for (const u of Object.keys(r.people || {})) { const ts = r.people[u]; if (typeof ts === "number" && !(t.people[u] >= ts)) t.people[u] = ts; }
      const reached = r.complete ? -Infinity : r.reachedTs;
      if (typeof reached === "number") t.coveredFrom = (t.coveredFrom === null) ? reached : Math.min(t.coveredFrom, reached);
    }, function () { if (gen === _vc.gen) t.reading = false; });
  }
  function _vcSync(now, windowMs) {
    _vcWire();
    const key = _vcKey();
    if (key !== _vc.key) { _vc.key = key; _vc.tiers = Object.create(null); _vc.gen++; }
    let tiers = [];
    try { tiers = (((api && typeof api.chatTiers === "function") ? api.chatTiers() : chatTiers()).tiers || []).filter((x) => x && x.id); } catch (e) { tiers = []; }
    const want = Object.create(null);
    for (const x of tiers) want[x.id] = x.tier;
    // A chat you may not read any more is forgotten at once.
    for (const id of Object.keys(_vc.tiers)) if (!(id in want)) delete _vc.tiers[id];
    for (const id of Object.keys(want)) if (!_vc.tiers[id]) _vc.tiers[id] = { name: want[id], people: Object.create(null), coveredFrom: now, reading: false };   // known from now on; reading back can make it earlier
    const since = now - Math.max(0, windowMs || 0);
    for (const id of Object.keys(_vc.tiers)) {
      const t = _vc.tiers[id];
      if (t.coveredFrom === null || t.coveredFrom > since) _vcRead(id, since);
    }
    let longest = null;
    try { longest = MiddleLayer.engineTimes().longestMs; } catch (e) { longest = null; }
    // Not known? Then keep everything.
    if (typeof longest === "number" && isFinite(longest)) for (const id of Object.keys(_vc.tiers)) {
      const t = _vc.tiers[id];
      for (const u of Object.keys(t.people)) if (t.people[u] < now - longest) delete t.people[u];
    }
  }
  function presenceView(nowTs) {
    let now = nowTs, backMs = 0;
    if (typeof now !== "number") { try { now = ServerClock.serverNow(); } catch (e) { now = 0; } }
    try { backMs = MiddleLayer.engineTimes().activityMs; } catch (e) { backMs = 0; }
    _vcSync(now, backMs);
    return MiddleLayer.presence(now, Object.keys(_vc.tiers).map((id) => _vc.tiers[id]));
  }
  function _viewerChatForTest() { return { key: _vc.key, tiers: JSON.parse(JSON.stringify(_vc.tiers)) }; }

  // --- Block-370  The order of the People tab
  // First who is active, then rank, then the REP number, then the name. The screen only draws it.
  function peopleOrder(view, roster, numberOf) {
    const act = Object.create(null), seen = Object.create(null), rows = [];
    const list = Array.isArray(roster) ? roster : [];
    for (const p of ((view && Array.isArray(view.people)) ? view.people : [])) if (p && typeof p.userId === "string" && !act[p.userId]) act[p.userId] = p;
    const firstAt = Object.create(null);
    list.forEach((m, i) => { if (m && typeof m.rank === "string" && !(m.rank in firstAt)) firstAt[m.rank] = i; });
    for (const m of list) {
      if (!m || typeof m.ref !== "string" || seen[m.ref]) continue;
      seen[m.ref] = true;
      let n = null;
      if (typeof numberOf === "function") { try { const v = numberOf(m.ref); n = (typeof v === "number" && isFinite(v)) ? v : null; } catch (e) { n = null; } }
      rows.push({ member: m, active: act[m.ref] || null, number: n,
        at: (typeof m.rank === "string" && m.rank in firstAt) ? firstAt[m.rank] : list.length,
        // "above" is one word for everyone above the ladder. behind says who of them stands lower.
        lv: (typeof m.behind === "number") ? m.behind : 0,
        nm: String(m.name || m.ref).toLowerCase() });
    }
    rows.sort((a, b) => {
      if (!a.active !== !b.active) return a.active ? -1 : 1;
      if (a.at !== b.at) return a.at - b.at;
      if (a.lv !== b.lv) return a.lv - b.lv;
      if ((a.number === null) !== (b.number === null)) return a.number === null ? 1 : -1;
      if (a.number !== b.number) return b.number - a.number;
      if (a.nm !== b.nm) return a.nm < b.nm ? -1 : 1;
      return a.member.ref < b.member.ref ? -1 : (a.member.ref > b.member.ref ? 1 : 0);
    });
    return rows.map((x) => ({ member: x.member, active: x.active, number: x.number }));
  }
  // --- Block-372  Hand-offs for the repeat rule
  function playedWithin(songKey, nowTs, opts) {
    let now = (typeof nowTs === "number" && isFinite(nowTs) && nowTs > 0) ? nowTs : 0;
    if (!now) {
      try { if (typeof ServerClock !== "undefined" && ServerClock.serverNow) now = ServerClock.serverNow(); }
      catch (e) { now = 0; }
    }
    return MiddleLayer.playedWithin(songKey, now, opts);
  }

  function serviceAllowed(songKey) {
    try { return MiddleLayer.serviceAllowed(songKey) !== false; } catch (e) { return true; }
  }

  function canQueue(songKey, nowTs) {
    const v = playedWithin(songKey, nowTs);
    if (!v || !v.blocked) return { ok: true, code: null, reason: null, detail: v };
    return {
      ok: false,
      code: "repeat-cooldown",
      reason: "played too recently",
      detail: v,
    };
  }

  // --- Block-373  Who may rank, kick and ban
  // Only people below you, only ranks below your own, and never yourself.
  // Rules:    Rule-093  Give a rank only when its channels exist
  // Lessons:  Lesson-022  Owner and bot look the same in a room
  // The rules stand in the engine, and the middle layer asks them. The rule allows Staff to ban, but Matrix decides, and an older room lets
  // only the owner.
  function mayBanHere() { try { return MiddleLayer.may("member.ban").here === true; } catch (e) { return false; } }
  // May I do this to this person: { ok, mine, theirs }. Both ranks are read again now, because a button can be older.
  function _mayTo(act, userId, more) {
    const st = MiddleLayer.rankStanding(userId), theirs = st ? st.rank : null, mine = myRankInMatrix();
    const d = (typeof mine === "string" && typeof theirs === "string") ? MiddleLayer.may(act, Object.assign({ userId: userId, targetRank: theirs }, more)) : null;
    return { ok: !!(d && d.permitted), mine: mine, theirs: theirs, taken: (d && d.taken) || null };
  }

  async function _moderate(verb, userId, reason) {
    if (!current) return { ok: false, reason: "no-room" };
    if (userId === MiddleLayer.me()) {
      Logger.warn("Room: you can't remove yourself from the room");
      return { ok: false, reason: "self" };
    }
    // Nothing after this would stop a wrong kick.
    const may = _mayTo(verb, userId);
    if (!may.ok) {
      Logger.warn("Room: " + verb + " denied (you=" + may.mine + ", them=" + may.theirs + ")");
      return { ok: false, reason: "denied" };
    }
    if (verb === "member.ban" && !mayBanHere()) {
      Logger.warn("Room: member.ban denied — this room does not let this account ban everywhere");
      return { ok: false, reason: "not-in-this-room" };
    }
    const who = { person: userId, reason: reason };
    const res = await (verb === "member.ban" ? MiddleLayer.act("member.ban", who) : MiddleLayer.act("member.kick", who));
    Logger.info("Room: " + verb + " of " + userId + " -> " +
      (res && res.ok ? "complete" : "INCOMPLETE (" + ((res && res.closed) || 0) + "/" + ((res && res.total) || 0) + ")"));
    return res;
  }

  async function kick(userId, reason) {
    const res = await _moderate("member.kick", userId, reason);
    if (!res || !res.ok) return res;
    let vis = null;
    try { vis = MiddleLayer.room().visibility; } catch (e) { vis = null; }
    // "gated" also means that we could not read it. Only "open" is sure: this person can come back in.
    return Object.assign({}, res, { reentry: (vis === "public") ? "open" : "gated" });
  }
  async function ban(userId, reason) { return _moderate("member.ban", userId, reason); }

  // Only for the owner. The bot has the same rank. null: not for you, or it could not be read.
  async function banLog() {
    if (!current || !MiddleLayer.may("room.settings").permitted) return null;
    const rows = await MiddleLayer.members().banned();
    return rows && rows.map((r) => Object.assign({}, r, { only: r.only && r.only.map(_channelLabel) }));
  }

  // Are the channels made that this rank needs?
  function isRankUnlocked(rank) { try { return MiddleLayer.rankReady(rank) === true; } catch (e) { return false; } }

  // --- Block-374  Change a rank
  // A rank change, an upgrade and a repair share one turn. New channels copy the ranks when they are made, so a change
  // in between would leave channels behind.
  // Rules:    Rule-070  One rank change at a time, until it is read back
  //           Rule-027  One bot in a room, at exactly 99
  let _rankJob = null;
  const _rankJobListeners = [];
  function rankJob() { return _rankJob ? Object.assign({}, _rankJob, { failed: (_rankJob.failed || []).slice() }) : null; }
  function onRankJob(fn) { if (typeof fn === "function" && _rankJobListeners.indexOf(fn) < 0) _rankJobListeners.push(fn); }
  // The ring first, because the others read it.
  function _rankJobTold() { _ringOnJob(); _upTurn(); for (const fn of _rankJobListeners.slice()) { try { fn(rankJob()); } catch (e) {} } }
  const UPGRADING = "Waiting — the room is upgrading";
  let _upStep = null;   // who has the turn: { state, room, what, done, total, stopped, wake }
  let _upLeft = false;
  function upgradeBotStep() { return _upStep ? { state: _upStep.state, done: _upStep.done, total: _upStep.total, text: UPGRADING } : null; }
  function _upTurn() {
    const s = _upStep;
    if (!s || s.state !== "waiting" || typeof s.wake !== "function" || (_rankJob && _rankJob.state === "running")) return;
    const w = s.wake; s.wake = null; w();
  }
  // Waits for a rank change that is running. A rank change does not wait: it is refused.
  async function _takeTurn(spaceId, what, o) {
    if (_upStep) return { reason: "upgrade-running" };
    const step = { state: "waiting", room: spaceId, what: what, done: 0, total: 0, stopped: false, wake: null };
    _upStep = step;
    _rankJobTold();
    const j = (_rankJob && _rankJob.state === "running") ? _rankJob : null;
    if (j) {
      Logger.info("Room: the " + (what === "bot step" ? "upgrade" : what) + " waits for the rank change for " + j.name + " (" + j.done + " of " + j.total + ") before " +
        (what === "bot step" ? "giving the bot its level in the batch's channels" : (what === "repair" ? "making the room's missing channels" : "making the batch's channels")));
      try { if (typeof o.onWait === "function") o.onWait("Waiting — a rank change for " + j.name + " is running"); } catch (e) {}
      await new Promise((resolve) => { step.wake = resolve; });
    }
    if (step.stopped || _upStep !== step) return { reason: "stopped" };
    step.state = "running";
    _rankJobTold();
    return { step: step };
  }
  function _giveTurn(step) { if (_upStep === step) { _upStep = null; _rankJobTold(); } }
  async function upgradeTurn(spaceId, opts, fn) {
    const o = opts || {}, what = o.what === "repair" ? "repair" : "upgrade";
    if (what === "upgrade" && (!current || current.spaceId !== spaceId)) return { ok: false, reason: "no-room" };
    const t = await _takeTurn(spaceId, what, o);
    if (!t.step) {
      if (t.reason === "stopped") Logger.info("Room: the " + what + " stopped when the room was left, before it began — nothing sent");
      return { ok: false, reason: t.reason };
    }
    try { return await fn(t.step); } finally { _giveTurn(t.step); }
  }
  async function upgradeBotLevel(spaceId, added, opts) {
    const o = opts || {};
    const none = (reason) => ({ ok: false, reason: reason, who: [], done: 0, total: 0, failed: [] });
    // An upgrade or repair already has the turn, so do not ask for it again.
    const inTurn = !!(o.turn && o.turn === _upStep && o.turn.room === spaceId);
    if (!inTurn && (!current || current.spaceId !== spaceId)) return none("no-room");
    let step = inTurn ? o.turn : null;
    if (!step) {
      const t = await _takeTurn(spaceId, "bot step", o);
      if (!t.step) {
        if (t.reason === "stopped") Logger.info("Room: the upgrade's step for the bot's level stopped when the room was left — nothing sent");
        return none(t.reason);
      }
      step = t.step;
    }
    let r = null;
    try {
      r = await MiddleLayer.upgrade(spaceId).giveBotRank(added, { onProgress: (n, t) => {
        if (_upStep !== step) return;
        step.done = n; step.total = t;
        try { if (typeof o.onProgress === "function") o.onProgress(n, t); } catch (e) {}
      } });
    } catch (e) { r = { ok: false, reason: "threw", failed: [(e && e.message) || String(e)] }; }
    if (!inTurn) _giveTurn(step);
    return r;
  }
  function _rankWho(userId) {
    try { const r = (MiddleLayer.members().people || []).find((x) => x && x.ref === userId); if (r && r.name) return r.name; } catch (e) {}
    return userId;
  }
  // rank: a word, like "staff", or "L50" for one between two ranks.
  async function assignRank(userId, rank, opts) {
    const repair = !!(opts && opts.repair);
    if (_rankJob && _rankJob.state === "running") {
      const j = _rankJob;
      Logger.warn("Room: a rank change for " + _rankWho(j.userId) + " is running (" + j.done + " of " + j.total + ") — this one, " +
        userId + " to " + rank + ", was not started");
      return { ok: false, reason: "rank-change-running", running: { userId: j.userId, rank: j.rank, done: j.done, total: j.total } };
    }
    if (_upStep) {
      const s = _upStep, waiting = s.state === "waiting";
      Logger.warn("Room: the room is upgrading — " + (s.what === "repair" ? "a repair of a room's missing channels " + (waiting ? "waits its turn" : "is running")
        : (s.what === "upgrade" ? "an upgrade batch " + (waiting ? "waits its turn" : "is running")
          : "the bot's level in its new channels " + (waiting ? "waits its turn" : "is being set"))) +
        " — this rank change, " + userId + " to " + rank + ", was not started");
      return { ok: false, reason: "room-upgrading", text: UPGRADING };
    }
    if (!current) return { ok: false, reason: "no-room" };
    if (!isRankUnlocked(rank)) { Logger.warn("Room: the rank " + rank + " cannot be given yet — upgrade the room first"); return { ok: false, reason: "upgrade-first" }; }
    if (userId === MiddleLayer.me()) { Logger.warn("Room: you can't change your own rank"); return { ok: false, reason: "self" }; }
    const may = _mayTo("rank.assign", userId, { newLevel: rank });
    if (!may.ok) {
      Logger.warn("Room: rank change denied (you=" + may.mine + ", them=" + may.theirs + ", requested=" + rank + ")");
      return { ok: false, reason: "denied" };
    }
    { const b = may.taken;
      if (b) {
        Logger.warn("Room: " + _rankWho(userId) + " was not given the rank of the bot (" + rank + ") — " + (b.defaultIsLevel ? "this room's default level is the bot's" : b.holders.join(", ") + " already holds it") + "; one bot per room");
        return { ok: false, reason: "bot-already-assigned", text: b.text };
      } }
    const job = { state: "running", userId: userId, name: _rankWho(userId), rank: rank, done: 0, total: 0, failed: [], room: current.spaceId, repair: repair };
    _rankJob = job;
    _rankJobTold();
    let r = null;
    try {
      r = await MiddleLayer.act("rank.assign", { person: userId, rank: rank,
        onProgress: (n, t) => { if (_rankJob !== job) return; job.done = n; job.total = t; _rankJobTold(); },
      });
    } catch (e) { r = { ok: false, reason: "threw", failed: [{ label: "the change itself", error: (e && e.message) || String(e) }] }; }
    if (_rankJob !== job) return { ok: false, reason: "stopped", done: job.done, total: job.total, failed: [] };
    if (r && typeof r.done === "number") job.done = r.done;
    if (r && typeof r.total === "number") job.total = r.total;
    if (r && r.ok) {
      job.state = "done";
      Logger.info("Room: " + job.name + " is now " + rank + " — all " + job.total + " steps confirmed");
      _rankJobTold();
      return { ok: true, done: job.done, total: job.total };
    }
    job.state = "failed";
    job.failed = ((r && r.failed) || []).map((f) => (f.label || f.key || "a step") + (f.error === "No answer from Matrix" ? " (No answer from Matrix)" : ""));
    if (!job.failed.length) job.failed = [(r && r.reason === "upgrade-first") ? "the room needs upgrading first" : ((r && r.reason) || "the change itself")];
    Logger.warn("Room: the rank change for " + job.name + " to " + rank + " did not finish (" + job.done + " of " + job.total +
      " steps confirmed) — not confirmed: " + (job.failed.join(", ") || ((r && r.reason) || "unknown")));
    _rankJobTold();
    return { ok: false, reason: (r && r.reason) || "failed", done: job.done, total: job.total, failed: job.failed.slice() };
  }

  // --- Block-375  Is a rank the same everywhere
  // A rank stands in the space and in every channel. They can differ when a change did not finish. target is what a
  // repair should set. Not sure? Then there is none, and the card lets a person choose.
  // History:  History-020  Repair uses the rank that was set last
  function rankStanding(userId) {
    const out = _standing(userId);
    if (out) _ringSeen.set(userId, out.ring);
    return out;
  }
  // outOfStep, room, count, byRank, target, by and since come from the middle layer. rank is the highest one. ring: warn about it now.
  function _standing(userId) {
    if (!current || !userId) return null;
    let st = null, all = null;
    try { st = MiddleLayer.rankStanding(userId); all = st ? st.everywhere : null; } catch (e) { all = null; }
    if (!all) return null;
    const out = Object.assign({ userId: userId }, all, { rank: null, ring: false });
    if (!out.outOfStep) return out;
    out.ring = _ringFor(userId, out.since);
    try { out.rank = st.rank; } catch (e) { out.rank = null; }
    return out;
  }
  const RING_SLACK_MS = 250;
  let _ringTimer = null, _ringDue = null, _ringJob = null;
  const _ringSeen = new Map();
  let _ringLater = (fn, ms) => setTimeout(fn, ms), _ringUnlater = (h) => clearTimeout(h);
  function _serverNowOrNull() {
    try { const v = (typeof ServerClock !== "undefined" && ServerClock.serverNow) ? ServerClock.serverNow() : null; return (typeof v === "number" && isFinite(v)) ? v : null; }
    catch (e) { return null; }
  }
  // Every normal change makes the rooms differ for some seconds. So the ring waits a minute, in the time of the
  // server.
  function _ringFor(userId, since) {
    if (_rankJob && _rankJob.state === "running" && _rankJob.userId === userId && current && _rankJob.room === current.spaceId) return false;
    const limit = MiddleLayer.engineTimes().rankMs, now = _serverNowOrNull();
    if (typeof limit !== "number" || !isFinite(limit) || now === null || typeof since !== "number") return true;
    if (now - since > limit) return true;
    _ringAt(since + limit, now);
    return false;
  }
  function _ringAt(due, now) {
    if (_ringTimer !== null && _ringDue !== null && _ringDue <= due) return;
    _ringStop();
    _ringDue = due;
    _ringTimer = _ringLater(() => { _ringTimer = null; _ringDue = null; _ringTold(); }, Math.max(0, due - now) + RING_SLACK_MS);
  }
  function _ringStop() {
    if (_ringTimer !== null) { try { _ringUnlater(_ringTimer); } catch (e) {} }
    _ringTimer = null; _ringDue = null;
  }
  function _ringTold() { for (const fn of _rankChangeListeners) { try { fn(myRank()); } catch (e) {} } }
  function _ringOnJob() {
    const j = _rankJob, k = j ? j.userId + "|" + j.state : null;
    if (k === _ringJob) return;
    _ringJob = k;
    if (!j || !current) return;
    const was = _ringSeen.get(j.userId);
    let now = null;
    try { const st = rankStanding(j.userId); now = st ? st.ring : null; } catch (e) { now = null; }
    if (typeof was === "boolean" && typeof now === "boolean" && was !== now) _ringTold();
  }

  // --- Block-376  Is this tab the bot
  // There is no switch. The level of this account decides, at the opening and at every rank change.
  // Rules:    Rule-027  One bot in a room, at exactly 99
  function _historyBotEnter() {
    try { if (typeof HistoryBot !== "undefined" && HistoryBot.enter) HistoryBot.enter({ spaceId: current && current.spaceId, channels: current && current.channels }); }
    catch (e) { Logger.warn("Room: the history bot could not be told the room changed — " + ((e && e.message) || e)); }
  }
  function _evaluateBot() {
    // The bot first: the two after it ask whether this tab is the bot.
    _evaluateBotRuntime();
    _historyBotEnter();
    if (typeof Rep === "undefined" || typeof Rep.enter !== "function") return;
    try { Rep.enter({ spaceId: current && current.spaceId, channels: current && current.channels }); }
    catch (e) { Logger.warn("Room: REP could not be told the room changed — " + ((e && e.message) || e)); }
  }
  function _evaluateBotRuntime() {
    if (typeof BotRuntime === "undefined") return;
    // Always stop first, or it goes on working for the room we just left.
    try { BotRuntime.stop(); } catch (e) {}
    if (!current || !current.spaceId) return;

    let r = null;
    try {
      // The bot reads its rank itself. Do not hand it over.
      r = BotRuntime.start({
        roomId: current.spaceId,
        channels: current.channels,
        replayPending: !_replayed,
        // setSettings answers ok: false and does not throw. The bot needs the error, or it counts the save as done.
        authorSettings: async (partial) => {
          const r = await setSettings(partial);
          if (!r || !r.ok) {
            throw new Error("settings write did not land" + (r && r.reason ? " (" + r.reason + ")" : ""));
          }
          return r;
        },
      });
    } catch (e) { Logger.warn("Room: bot evaluation failed — " + (e && e.message)); return; }

    if (r && r.ok) {
      Logger.info("Room: bot mode ON with rank " + r.rank + " (" + r.mode + ")");
      _warnIfSecondBot(r.rank);
      return;
    }
    // Normal for almost everybody, so not a word. Only the owner gets to hear why there is no bot.
    if (r && r.reason && r.reason !== "too-low") {
      Logger.info("Room: bot mode off (" + r.reason + ") — " + (r.detail || ""));
    }
    else if (r && r.reason === "too-low") {
      let owner = false;
      try { owner = MiddleLayer.may("room.settings").permitted; } catch (e) { owner = false; }
      if (owner) {
        Logger.info("Room: bot mode off (too-low) — this account is the owner here but its POWER "
          + "LEVEL in the space is below what the bot needs. Rank in the room and power level in "
          + "the space are different things; the bot reads the second");
      }
    }
  }

  // Another Matrix app can make a second bot. We cannot stop that, only say it.
  function _warnIfSecondBot(rank) {
    let seen = null;
    try { seen = MiddleLayer.members().bots; } catch (e) { return; }
    if (!seen) return;
    if (seen.defaultIsLevel) {
      Logger.warn("Room: this room's DEFAULT power level is the bot's (" + rank + "), so every " +
                  "member is eligible to run as the owner bot. Settings writes will overwrite each " +
                  "other silently. The default should be lowered.");
      return;
    }
    if (seen.who.length > 1) {
      Logger.warn("Room: " + seen.who.length + " accounts hold the bot's rank (" + rank + "): " +
                  seen.who.join(", ") + ". Settings are last-write-wins over the whole blob, so two " +
                  "bots will overwrite each other with nothing reporting the loss. Demote all but one.");
    }
  }

  function botStatus() {
    if (typeof BotRuntime === "undefined") return { running: false, mode: null, rank: null, seen: 0, acted: 0, refused: 0 };
    try { return BotRuntime.status(); }
    catch (e) { return { running: false, mode: null, rank: null, seen: 0, acted: 0, refused: 0 }; }
  }

  function _wireRankChange() {
    if (_rankWired) return;
    MiddleLayer.on("rankStanding", _rewireWriteChannel);
    _rankWired = true;
  }

  // --- Block-377  Join channels and read invites
  // runningRoom is the only answer to "which room is open". Channels are only joined for that room, or for the one that
  // is opening. Invites for other rooms wait.
  // Rules:    Rule-064  Join and leave one room at a time
  function runningRoom() { return (current && current.spaceId) ? current.spaceId : null; }

  function _runJoinStep(why, o) {
    const sid = runningRoom();
    if (!sid) return null;
    try { return MiddleLayer.room(sid).run.joinParts(why, { wanted: () => runningRoom() === sid && (_opening === null || _opening === sid), ifWouldJoin: !!(o && o.ifWouldJoin) }); }
    catch (e) { Logger.warn("Room: the join step could not start — " + ((e && e.message) || e)); return null; }
  }
  const JOIN_COALESCE_MS = 250;
  let _joinLater = (fn, ms) => setTimeout(fn, ms);
  let _joinSoonTimer = null;
  // Opening a room gives many changes at once. They become one try.
  function _joinSoon(why) {
    if (_joinSoonTimer) return;
    _joinSoonTimer = _joinLater(() => { _joinSoonTimer = null; _runJoinStep(why, { ifWouldJoin: true }); }, JOIN_COALESCE_MS);
  }
  function _joinSoonCancel() { if (_joinSoonTimer) { try { clearTimeout(_joinSoonTimer); } catch (e) {} _joinSoonTimer = null; } }

  const _inviteLogged = Object.create(null);
  function _short(id) { return (typeof id === "string" && id.length > 12) ? id.slice(0, 10) + "…" : String(id); }
  function inviteVerdictText(v, running) {
    if (!v) return "";
    const cr = v.create;
    const pre = "invite " + _short(v.ref) + " from " + (v.from || "?") + " — " + (cr
      ? "create{type:" + (cr.type || "-") + ", ddjp_mode:" + (cr.ddjp_mode || "-") + ", ddjp_room:" + (cr.ddjp_room ? _short(cr.ddjp_room) : "-") +
        ", ddjp_kind:" + (cr.ddjp_kind || "-") + ", sender:" + (cr.sender || "-") + "}"
      : "no creation record") +
      "; name " + JSON.stringify(v.name || "") + "; members shown join=" + v.people.joined + " invite=" + v.people.invited +
      "; is_direct=" + !!v.direct + " → ";
    if (v.verdict === "room") return pre + "ROOM (the lobby's room invitations)";
    if (v.verdict === "unreadable") return pre + "UNREADABLE — " + v.why + " (never accepted, never a DM)";
    if (v.verdict === "other") {
      const s = v.summary;
      return pre + "NOT DDJP (DM panel; " + (v.warn === "group" ? "warn: more people than the two of you" : v.warn === "two" ? "just the two of you" : "warn: can't see who else is in it") +
        "; summary: " + (s ? (s.state === "ok" ? s.joined + " joined" : s.state) : "not asked") + ")";
    }
    if (v.verified) return pre + "CHANNEL " + v.kind + " of " + _short(v.room) + " (verified) — " +
      (running === v.room ? "taken by the join step" : "waits: " + _short(v.room) + " is not running on this tab");
    if (v.waitsUnder) return pre + "CHANNEL " + v.kind + " of " + _short(v.room) + " — waits under its room's invitation (joined when you open the room)";
    return pre + "CHANNEL not confirmed: " + v.why + " (never accepted, never a DM; Decline in the lobby)";
  }
  // Every invite is in the log with what we do with it, and again when that changes.
  function _logInviteVerdicts() {
    const running = runningRoom(), known = MiddleLayer.rooms();
    // Not readable is not the same as no invites. What was said before stays known, or it all comes again.
    if (known && !known.invites) throw new Error(known.why);
    const seen = Object.create(null);
    for (const v of ((known && known.invites) || [])) {
      seen[v.ref] = 1;
      const t = inviteVerdictText(v, running);
      if (_inviteLogged[v.ref] === t) continue;
      _inviteLogged[v.ref] = t;
      Logger.info("Room: " + t);
    }
    for (const id in _inviteLogged) if (!seen[id]) delete _inviteLogged[id];
  }
  function _onRoomsChangedInvites() {
    // Kicked, banned, or left in another app.
    if (_removedFromRunningRoom()) leave("you are no longer in this room", { removed: true });
    try { _logInviteVerdicts(); } catch (e) { Logger.warn("Room: could not read the pending invites — " + ((e && e.message) || e)); }
    _joinSoon("an invite or membership changed");
  }
  function _removedFromRunningRoom() {
    const sid = runningRoom();
    if (!sid) return false;
    try {
      const m = MiddleLayer.room(sid).mine;
      if (m === undefined) return false;
      if (m === null) return true;
      return m === "leave" || m === "ban";
    } catch (e) { return false; }
  }

  // --- Block-378  A channel joined later
  // Rules:    Rule-012  Make every channel with the mark of its room
  function _channelKeyFor(roomId) {
    if (current && current.channels) {
      for (const k in current.channels) if (current.channels[k] === roomId) return k;
    }
    let m = null;
    try { m = MiddleLayer.room(roomId).kind; } catch (e) { m = null; }
    return (m && current && m.partOf === current.spaceId && m.part) ? m.part : null;
  }

  function _adoptJoinedChannel(roomId) {
    if (!current || !current.channels || !roomId) return;
    if (Object.values(current.channels).indexOf(roomId) >= 0) { _onMembershipChats(); return; }
    const key = _channelKeyFor(roomId);
    if (!key) {
      // The mark may not be here yet. Then the bridge tells us again later.
      let unread = false;
      try { unread = !MiddleLayer.room(roomId).kind; } catch (e) { unread = false; }
      Logger.debug("Room: joined " + roomId + (unread ? ", whose mark is not readable yet (its state has not synced) — mapped when it is"
        : ", which is not a channel of the room running here (its mark names another room) — not mapped"));
      return;
    }
    let isChatShaped = key.indexOf("chat_") === 0;
    try {
      isChatShaped = isChatShaped || MiddleLayer.roomTypes().parts.some((c) => c && c.kind === "presence" && c.key === key);
    } catch (e) {}
    const add = {}; add[key] = roomId;
    // A chat may not go this way: mergeChannels starts the queue and the player again, and people join chats all the
    // time.
    if (!isChatShaped) { mergeChannels(add, current.spaceId); Logger.info("Room: joined channel " + key + " — mapped and replayed"); return; }
    Object.assign(current.channels, add);
    try { MiddleLayer.room(current.spaceId).run.takeIn(roomId); } catch (e) {}
    Store.config.saveRoom({ name: current.name, spaceId: current.spaceId, channels: current.channels });
    if (!_chatWired) {
      const cc = current.channels.chat_uncategorized || current.channels.chat_guest || roomId;
      try { Chat.init(cc); _chatWired = true; Logger.info("Room: chat wired — " + key + " was joined after the room opened"); }
      catch (e) { Logger.warn("Room: " + key + " is mapped but chat could not be wired — " + ((e && e.message) || e)); }
    }
    try { applyChatTiers(); }
    catch (e) { Logger.warn("Room: " + key + " is mapped but the chat tiers were not re-resolved — "
      + ((e && e.message) || e)); }
    for (const fn of _chatTiersListeners.slice()) { try { fn(); } catch (e) {} }
    Logger.info("Room: " + key + " is mapped and readable — it is offered as a chat tier now");
  }

  function _wireChannelAdded() {
    if (_channelWired) return;
    MiddleLayer.on("room", (e) => { if (e.joined) _onChannelJoined(e.joined); else if (e.listed) _onChildListed(e.listed); else if (e.settled) _onRankSettled(); });
    _wireRoomsChanged();
    _channelWired = true;
  }
  function _onChannelJoined(roomId) { try { _adoptJoinedChannel(roomId); } catch (e) { Logger.warn("Room: joined " + roomId + " but could not map it — " + ((e && e.message) || e)); } }
  function _onChildListed(spaceId) { if (spaceId && spaceId === runningRoom()) _runJoinStep("the room listed a new channel"); }
  let _myRankSeen = null;
  function _onRankSettled() {
    const sid = runningRoom();
    if (!sid) return;
    let now = null;
    try { now = myRankInMatrix(); } catch (e) { now = null; }
    const was = (_myRankSeen && _myRankSeen.room === sid) ? _myRankSeen.rank : null;
    _myRankSeen = { room: sid, rank: now };
    if (typeof now !== "string" || now === was) return;
    _runJoinStep("this account's rank changed (" + (typeof was === "string" ? was : "unread") + " \u2192 " + now + ")");
  }

  // --- Block-379  Read and apply room settings
  // No list of settings here: whatever the room has is handed on.
  // Rules:    Rule-120  Always send all settings, and whole tables
  function getSettings() {
    let s = null;
    // No room is open: then what a new room begins with. The hidden screen of the last room can still be drawn again, and an empty list breaks it.
    if (current) { const st = MiddleLayer.roomState(); s = st ? st.settings : null; } else { try { s = MiddleLayer.roomTypes().settings; } catch (e) { s = null; } }
    if (!s || typeof s !== "object") return {};
    return Object.assign({}, s);
  }
  function getSettingRanges() {
    try { return MiddleLayer.settingRanges() || {}; } catch (e) { return {}; }
  }
  function onSettingsChange(fn) { if (fn && !_settingsListeners.includes(fn)) _settingsListeners.push(fn); }

  function _applySettings() {
    if (!current) return;
    const s = getSettings();
    applyChatTiers();
    for (const fn of _settingsListeners) { try { fn(s); } catch (e) {} }
    try { MiddleLayer.reach().readActivity(); } catch (e) {}
  }

  // --- Block-380  Which chats can be read
  // The setting chat is the main chat of the room. ChatPrefs.chatTier is what this device looks at, null means: the
  // main
  // chat. Only this block turns them into a channel.
  function chatTiers() {
    if (!current || !current.channels) return { tiers: [], activeTier: null, activeId: null, mainTier: null };
    const s = getSettings();
    const mainTier = (typeof s.chat === "string" && s.chat) ? s.chat : "uncategorized";
    // Which ones can be read, and in which order, says the middle layer. Not sure? Then it is not in the list.
    const tiers = MiddleLayer.chats(current.channels).map((c) => Object.assign({ tier: c.tier, id: c.ref, main: c.past && c.tier === mainTier }, c.past ? {} : { pastMessages: false }));
    let want = null;
    try { want = ChatPrefs.chatTier(); } catch (e) { want = null; }
    let active = tiers.find((t) => t.tier === want) || tiers.find((t) => t.tier === mainTier) || tiers[0] || null;
    // For the bot: its messages go to the main chat, whatever this device looks at.
    const mainRow = tiers.filter((t) => t.tier === mainTier)[0] || null;
    const gone = !active && !!(_chatSeen && _chatSeen.room === current.spaceId && _chatSeen.offered);
    return { tiers: tiers, activeTier: active ? active.tier : null,
             activeId: active ? active.id : null, mainTier: mainTier,
             mainId: mainRow ? mainRow.id : null, chatGone: gone };
  }

  // Reading and sending always go together: you send to the chat you see. No chat left means nowhere to send.
  function applyChatTiers() {
    const r = _followChatAccess(chatTiers());
    try { Chat.setReadableTiers(r.tiers.map((t) => t.id)); } catch (e) {}
    try { Chat.setRoom(r.activeId || null); } catch (e) {}
    return r;
  }

  // --- Block-381  When the chat view moves
  // It goes back to the main chat when you lose the one you were reading, and to Present when that opens for you.
  // Rules:    Rule-014  A chat opens with its last 20 messages
  let _chatSeen = null;   // { room, tiers, opened: { channel: time }, noPast, offered }
  function _followChatAccess(r) {
    const room = current ? current.spaceId : null;
    if (!room) return r;
    if (!_chatSeen || _chatSeen.room !== room) _chatSeen = { room: room, tiers: {}, opened: {}, noPast: {}, offered: false };
    const was = _chatSeen.tiers, now = {};
    for (const t of (r.tiers || [])) {
      now[t.tier] = true;
      _chatSeen.offered = true;
      if (!t.id) continue;
      if (t.pastMessages === false) _chatSeen.noPast[t.id] = true;
      if (typeof _chatSeen.opened[t.id] !== "number") {
        let s = null;
        try { s = MiddleLayer.chatReach(t.id).newest; } catch (e) { s = null; }
        _chatSeen.opened[t.id] = (typeof s === "number" && isFinite(s)) ? s : null;
        if (_chatSeen.noPast[t.id]) {
          Logger.info("Room: the " + t.tier + " chat is shown from " + (typeof s === "number" ? "server time " + s : "a stamp not yet read") +
            " — nothing said before this tab had it");
        }
      }
    }
    _chatSeen.tiers = now;
    let want = null;
    try { want = ChatPrefs.chatTier(); } catch (e) { want = null; }
    let moved = false;
    // Only when you had it and lost it. A chat that is not joined yet stays your choice.
    if (want && was[want] && !now[want]) {
      try { ChatPrefs.setChatTier(null); moved = true; } catch (e) {}
      Logger.info("Room: the " + want + " chat is no longer readable — the view follows the room's main chat");
    }
    let go = true;
    try { go = ChatPrefs.goToPresent() !== false; } catch (e) { go = true; }
    if (go && now.presence && !was.presence) {
      try { ChatPrefs.setChatTier("presence"); moved = true; } catch (e) {}
      Logger.info("Room: the Present chat opened — the view goes to it (Go to Present)");
    }
    return moved ? chatTiers() : r;
  }
  function chatFloor(channelId) {
    if (!channelId || !_chatSeen || !current || _chatSeen.room !== current.spaceId || !_chatSeen.noPast) return null;
    if (!Object.prototype.hasOwnProperty.call(_chatSeen.noPast, channelId)) return null;
    const f = _chatSeen.opened[channelId];
    // The time could not be read: show nothing older.
    return typeof f === "number" ? f : Infinity;
  }
  function chatOpenedAt(channelId) {
    if (!channelId || !_chatSeen || !current || _chatSeen.room !== current.spaceId || !_chatSeen.opened) return null;
    const f = _chatSeen.opened[channelId];
    return typeof f === "number" ? f : null;
  }

  // Also on every kick or invite of a chat, so look at what is true now.
  function _onMembershipChats() {
    if (!current || !current.channels) return;
    const before = _chatSeen && _chatSeen.room === current.spaceId ? Object.keys(_chatSeen.tiers).sort().join(",") : null;
    let r;
    try { r = applyChatTiers(); } catch (e) { Logger.warn("Room: chat tiers not re-resolved after a membership change — " + ((e && e.message) || e)); return; }
    const after = (r.tiers || []).map((t) => t.tier).sort().join(",");
    if (after === before) return;
    Logger.info("Room: this account's chats changed — now " + (after || "none") + ", showing " + (r.activeTier || "none"));
    for (const fn of _chatTiersListeners.slice()) { try { fn(); } catch (e) {} }
  }

  function selectChatTier(tier) {
    try { ChatPrefs.setChatTier(tier); } catch (e) {}
    return applyChatTiers();
  }

  // --- Block-382  Save room settings
  // Rules:    Rule-120  Always send all settings, and whole tables
  // Lessons:  Lesson-007  Something that sends must say if it failed
  function _wireSettings() {
    if (_settingsWired) return;
    MiddleLayer.on("arrivalStamp", _applySettings, { of: ["ddjp.room.settings"] });
    _settingsWired = true;
  }

  function getSettingRows() { return (MiddleLayer.settingTables() || {}).rows || []; }
  function editSettingTable(table, index, enough, withAlways, always) {
    return MiddleLayer.tableEdit(table, index, enough, withAlways, always);
  }

  async function setSettings(partial) {
    if (!current) return { ok: false, reason: "no-room" };
    if (!MiddleLayer.may("room.settings").permitted) {
      Logger.warn("Room: only the owner can change settings");
      return { ok: false, reason: "not-owner" };
    }
    const cur = getSettings();
    const next = Object.assign({}, cur, partial || {});
    // An empty link means: take the background away.
    if (partial && Object.prototype.hasOwnProperty.call(partial, "bg")) {
      next.bg = (typeof partial.bg === "string" && partial.bg) ? partial.bg : null;
    }
    const ch = current.channels.settings_owner;
    if (!ch) { Logger.warn("Room: no settings-owner channel"); return { ok: false, reason: "no-channel" }; }
    try {
      await MiddleLayer.act("room.settings", { s: next });
    } catch (e) {
      Logger.error("Room: settings write failed: " + e.message);
      return { ok: false, reason: "send-failed", detail: e && e.message };
    }
    if (partial && partial.vis && partial.vis !== cur.vis) {
      try { await MiddleLayer.room(current.spaceId).run.openTo(next.vis === "public"); }
      catch (e) { Logger.error("Room: visibility change failed: " + e.message); }
    }
    // The settings are saved, also when changing public or private failed. A "no" here would make the bot save again.
    return { ok: true, reason: null };
  }

  // --- Block-383  Add new channels to the open room
  // Rules:    Rule-080  Let nothing in from another room
  function mergeChannels(newChannels, spaceId) {
    if (!current || !newChannels) return;
    if (spaceId !== current.spaceId) {
      Logger.warn("Room: " + Object.keys(newChannels).length + " channel(s) of " + spaceId + " not merged — the room running " +
        "here is " + current.spaceId);
      return;
    }
    Object.assign(current.channels, newChannels);
    const run = MiddleLayer.room(spaceId).run;
    // Before the replay, or its events are refused.
    for (const key in newChannels) {
      try { if (newChannels[key]) run.takeIn(newChannels[key]); } catch (e) {}
    }
    Store.config.saveRoom({ name: current.name, spaceId: current.spaceId, channels: current.channels });
    for (const key in newChannels) {
      if (key.indexOf("events_") === 0 && newChannels[key]) {
        run.readPast(newChannels[key])
          .catch((e) => Logger.warn("Room: replay of a new channel failed: " + (e && e.message)));
      }
    }
    // Connect everything again, also when my own channel and rank stay the same.
    _wiredFor = null;
    _rewireWriteChannel();
  }

  // --- Block-384  Make a room
  // When it stops halfway, nothing is thrown away. The same name again makes only what is missing.
  function availableTypes() {
    return MiddleLayer.roomTypes().list;
  }

  async function create(name, modeId) {
    const _createMode = modeId || MiddleLayer.roomTypes().now;
    if (_creatingRoom) { Logger.warn("Room: a create is already in progress"); throw new Error("a room creation is already in progress"); }
    _creatingRoom = true;
    try {
      const resuming = (_pendingCreate && _pendingCreate.name === name) ? _pendingCreate.partial : null;
      Logger.info("Room: " + (resuming ? "resuming creation of " : "creating ") + name);

      let result;
      try {
        result = await MiddleLayer.act("room.create", { name: name, made: resuming, type: _createMode });
      } catch (e) {
        if (e && e.partial && e.partial.spaceId) {
          _pendingCreate = { name: name, partial: e.partial };
          try { Store.config.savePendingCreate({ name: name, spaceId: e.partial.spaceId, channels: e.partial.channels || {} }); }
          catch (_) {}
        }
        throw e;
      }

      _pendingCreate = null;
      try { Store.config.clearPendingCreate(); } catch (_) {}
      const { spaceId, channels } = result, run = MiddleLayer.room(spaceId).run;
      try { await run.loadPeople(channels, "the new room"); } catch (e) {}
      // Only now switch to its engine. Earlier, a failure would leave the lobby with the wrong one.
      _enter({ name, spaceId, channels }, _createMode);
      // The first event of a room is its settings, so that every version of the app starts from the same. Not with
      // setSettings: that may not see our rank yet.
      try {
        const ch = current.channels.settings_owner;
        if (!ch) throw new Error("no settings-owner channel");
        await MiddleLayer.act("room.settings", { s: MiddleLayer.roomTypes().settings });
        Logger.info("Room: genesis settings posted");
      } catch (e) {
        // The room exists already, so do not throw. It only cannot forget old events until a setting is changed.
        Logger.error("Room: genesis settings NOT posted (" + e.message +
          ") — room is usable but cannot forget until an owner changes a setting once");
      }
      _startModules(run);
      await RoomUpgrade.recordCreation();
      return current;
    } finally {
      _creatingRoom = false;
    }
  }

  function _resolvePending() {
    if (_pendingCreate) return _pendingCreate;
    let p = null;
    try { p = Store.config.loadPendingCreate(); } catch (_) { p = null; }
    if (p && p.name && p.spaceId) {
      _pendingCreate = { name: p.name, partial: { spaceId: p.spaceId, channels: p.channels || {} } };
      return _pendingCreate;
    }
    return null;
  }

  function pendingCreate() {
    const rec = _resolvePending();
    if (!rec) return null;
    const ch = rec.partial && rec.partial.channels ? rec.partial.channels : {};
    let total = 6;
    try { total = MiddleLayer.roomTypes().toMake; } catch (e) {}
    return { name: rec.name, spaceId: rec.partial ? rec.partial.spaceId : null, built: Object.keys(ch).length, total: total };
  }

  async function resumeCreate() {
    const rec = _resolvePending();
    if (!rec) { Logger.warn("Room: nothing to resume"); return null; }
    return create(rec.name);
  }

  async function discardPendingCreate() {
    const rec = _resolvePending();
    if (!rec) { Logger.warn("Room: nothing to discard"); return false; }
    const sid = rec.partial ? rec.partial.spaceId : null;
    const ch = rec.partial ? rec.partial.channels : {};
    try { await MiddleLayer.act("room.discardCreate", { room: sid, parts: ch }); }
    catch (e) { Logger.warn("Room: discard leave failed (clearing locally anyway): " + e.message); }
    _pendingCreate = null;
    try { Store.config.clearPendingCreate(); } catch (_) {}
    Logger.info("Room: discarded interrupted creation of " + rec.name);
    return true;
  }

  // --- Block-385  Open a room
  // Look at everything that can go wrong before the open room is left. Otherwise you end up in no room.
  // Rules:    Rule-052  A room names its engine when it is made
  //           Rule-012  Make every channel with the mark of its room
  //           Rule-118  Connect, replay, then start
  // Lessons:  Lesson-029  The words of an opening error are searched
  let _opening = null;   // the room that is opening now; cancel makes it null, and that is checked after every wait
  async function join(spaceId, opts) {
    _wiredFor = null;
    Logger.info("Room: joining " + spaceId);
    _opening = spaceId;
    _recheckTurns("another room is opening");
    if (_refused[spaceId]) { delete _refused[spaceId]; }
    try {
      return await _openRoom(spaceId, opts || {});
    } catch (e) {
      if (!(e && e.cancelled)) {
        const why = (e && e.message) || String(e);
        _refused[spaceId] = { words: _refusalWords(why), why: why };
        Logger.info("Room: the opening of " + spaceId + " was refused — the room list says why until it is next opened: " + _refused[spaceId].words);
      }
      throw e;
    } finally { if (_opening === spaceId) _opening = null; }
  }
  function _recheckTurns(why) { try { MiddleLayer.door({ recheck: why }); } catch (e) {} }
  function _stillOpening(spaceId) {
    if (_opening === spaceId) return;
    const e = new Error("the opening of " + spaceId + " was cancelled");
    e.cancelled = true;
    throw e;
  }
  async function _openRoom(spaceId, o) {
    let loading = false;
    const say = (p) => { if (loading && p.step !== "loading") return; try { if (o && typeof o.onProgress === "function") o.onProgress(p); } catch (e) {} };
    const run = MiddleLayer.room(spaceId).run;
    await run.comeIn({ wanted: () => _opening === spaceId, onWait: (h) => say({ step: "waiting", what: h }) });
    _stillOpening(spaceId);

    const known = MiddleLayer.room(spaceId), held = known.name, kind = known.kind;
    const name = held === null ? spaceId : held;

    // A newer room comes first: reloading the page also helps when the engine is unknown.
    if (kind && kind.newer) throw new Error(NEWER_OPENING_WORDS);
    if (!kind || !kind.mode || kind.older) throw new Error(NOT_DDJP_OPENING_WORDS);
    const _mode = kind.mode, type = known.type;
    if (!type.known) {
      throw new Error("This room runs an engine this build does not have (\"" + _mode + "\").");
    }
    if (!type.ready) {
      throw new Error("This room runs \"" + _mode + "\", which is registered but not finished " +
        "in this build, so it cannot be opened yet.");
    }

    // Listen before joining, or a channel that comes late is lost.
    _wireChannelAdded();
    const notYet = new Set();
    let started = null;
    const turnCame = new Promise((r) => { started = r; });
    run.joinParts("opening", { opening: true, wanted: () => _opening === spaceId || runningRoom() === spaceId,
      onProgress: (p) => {
        if (!p) return;
        if (p.waiting) { say({ step: "waiting", what: p.waiting }); return; }
        started();
        say({ step: "joining", done: p.answered, total: p.total });
        // A channel that needs another try is not waited for. It is added when it comes.
        if (p.retrying) for (const id of (p.notYet || [])) notYet.add(id);
      } }).then(() => started(), () => started());
    await turnCame;
    _stillOpening(spaceId);
    await run.partsHere(notYet);
    _stillOpening(spaceId);
    say({ step: "loading" });
    loading = true;

    const channels = {};
    for (const roomId of run.parts()) {
      const part = MiddleLayer.room(roomId);
      if (part.mine !== "join") continue;
      const m = part.kind;
      if (!m || !m.partOf || !m.part) {
        throw new Error("This room was made before its channels carried their room's mark, so this build cannot open it. " +
          "It needs to be created again.");
      }
      if (m.partOf !== spaceId) {
        throw new Error("A channel this room lists belongs to another room (its mark names " + m.partOf + "), so this build " +
          "will not open it.");
      }
      if (!type.parts.some((c) => c && c.key === m.part)) {
        throw new Error("A channel this room lists is a kind this build does not have (\"" + m.part + "\"), so it cannot open " +
          "it. It needs to be created again.");
      }
      if (!channels[m.part]) channels[m.part] = roomId;
    }

    // Needed before anything reads people or ranks.
    await run.loadPeople(channels, "opening the room");
    _stillOpening(spaceId);

    _enter({ name, spaceId, channels }, _mode);

    await _replayAllChannels(channels);
    if (!current || current.spaceId !== spaceId) {
      const e = new Error("the opening of " + spaceId + " was cancelled");
      e.cancelled = true;
      throw e;
    }

    _startModules(run);

    return current;
  }

  // The one way in, for a new room too.
  function _enter(room, modeId) {
    leave("opening another room");
    _wiredFor = null;
    _replayed = false;
    current = { name: room.name, spaceId: room.spaceId, channels: room.channels };
    _rememberRoom(current.spaceId);
    try { Store.config.saveRoom({ name: current.name, spaceId: current.spaceId, channels: current.channels }); } catch (e) {}
    _initModules(current, modeId);
    _wireRankChange();
    _wireChannelAdded();
    try { _myRankSeen = { room: current.spaceId, rank: myRankInMatrix() }; } catch (e) { _myRankSeen = null; }
  }

  // --- Block-386  Leave the open room
  // Only stops what runs on this tab. You stay a member, and nothing is sent for you. For good is leaveForGood.
  const _leftListeners = [];
  function onLeft(fn) { if (typeof fn === "function" && !_leftListeners.includes(fn)) _leftListeners.push(fn); }
  function leave(why, opts) {
    const o = opts || {};
    const c = current;
    if (!c) return { ok: true, left: null };
    const name = c.name || c.spaceId, reason = why || "asked to leave";
    Logger.info("Room: leaving " + name + " (" + reason + ") — stopping its processes");
    const run = MiddleLayer.room(c.spaceId).run;
    let rs = null;
    // The bot first, while its room is still connected: what it promised is still sent to the right room.
    try { if (typeof BotRuntime !== "undefined" && BotRuntime.stop) BotRuntime.stop("the tab left the room"); } catch (e) {}
    try { if (typeof Rep !== "undefined" && Rep.leave) Rep.leave("the tab left the room (" + reason + ")"); } catch (e) {}
    try { if (typeof HistoryBot !== "undefined" && HistoryBot.leave) HistoryBot.leave("the tab left the room (" + reason + ")"); } catch (e) {}
    try { rs = run.forget("the tab left the room (" + reason + ")"); }
    catch (e) { Logger.warn("Room: the engine did not reset cleanly — " + ((e && e.message) || e)); }
    // Every part that starts in _initModules stops here.
    const stops = [
      ["Playback", () => { if (typeof Playback !== "undefined") { Playback.stop(); Playback.destroy(); } }],
      ["Queue", () => { if (typeof Queue !== "undefined" && Queue.destroy) Queue.destroy(); }],
      ["Skip", () => { if (typeof Skip !== "undefined" && Skip.destroy) Skip.destroy(); }],
      ["Reactions", () => { if (typeof Reactions !== "undefined" && Reactions.destroy) Reactions.destroy(); }],
      ["MediaBlocked", () => { if (typeof MediaBlocked !== "undefined" && MediaBlocked.destroy) MediaBlocked.destroy(); }],
      ["UserQueue", () => { if (typeof UserQueue !== "undefined" && UserQueue.destroy) UserQueue.destroy(); }],
      ["RoomUpgrade", () => { if (typeof RoomUpgrade !== "undefined" && RoomUpgrade.destroy) RoomUpgrade.destroy(); }],
      ["Chat", () => { _chatWired = false; _chatSeen = null; if (typeof Chat !== "undefined" && Chat.destroy) Chat.destroy(); }],
      // A repair of another room goes on.
      ["Upgrade's bot step", () => { const s = _upStep; if (!s || s.room !== c.spaceId) return; _upStep = null; s.stopped = true; _upLeft = true; if (typeof s.wake === "function") { const w = s.wake; s.wake = null; w(); } _rankJobTold(); }],
      ["Rank change", () => { const had = !!_rankJob; _rankJob = null; _myRankSeen = null; const mine = had || _upLeft || !_upStep; _upLeft = false; if (mine) run.stopRanks(); if (had) _rankJobTold(); }],
      ["Rank ring", () => { _ringStop(); _ringSeen.clear(); _ringJob = null; }],
    ];
    for (const [n, fn] of stops) {
      try { fn(); } catch (e) { Logger.warn("Room: " + n + " did not stop cleanly — " + ((e && e.message) || e)); }
    }
    _vc.gen++; _vc.key = null; _vc.tiers = Object.create(null);
    try { if (typeof ServerClock !== "undefined" && ServerClock.destroy) ServerClock.destroy(); } catch (e) {}
    const tr = run.disconnect();
    // Only now no room is open. The bot and the last saves above still needed it.
    current = null;
    _wiredFor = null;
    _hasEventsChannel = false;
    _joinSoonCancel();
    _recheckTurns("the room was left");
    // After a reload this tab opens its room again.
    if (!o.reloading) _forgetRoom();
    try { run.lobby(); } catch (e) {}
    const runner = rs && rs.runner;
    const sent = (runner && runner.sent) || 0, dropped = (runner && runner.dropped) || 0;
    Logger.info("Room: left " + name + " — nothing of it runs on this tab (the bot: " + sent + " promised act(s) sent, " +
      dropped + " held intent(s) dropped)");
    const info = { ok: true, left: c.spaceId, name: name, why: reason, sent: sent, dropped: dropped,
      answers: (tr && tr.answers) || 0, reloading: !!o.reloading, removed: !!o.removed };
    for (const fn of _leftListeners.slice()) { try { fn(info); } catch (e) {} }
    return info;
  }
  function cancelOpening(why) {
    const sid = _opening;
    if (!sid) return { ok: true, cancelled: null };
    _opening = null;
    Logger.info("Room: the opening of " + sid + " was cancelled (" + (why || "asked") + ") — nothing of it runs");
    _recheckTurns("its opening was cancelled");
    if (current && current.spaceId === sid) leave(why || "the opening was cancelled");
    return { ok: true, cancelled: sid };
  }

  function _tabKey() { let u = null; try { u = MiddleLayer.me(); } catch (e) { u = null; } return u ? "ddjp_room:" + u : null; }
  function _tabStore() { try { return (typeof sessionStorage !== "undefined") ? sessionStorage : null; } catch (e) { return null; } }
  function _rememberRoom(spaceId) { const k = _tabKey(), st = _tabStore(); if (!k || !st || !spaceId) return; try { st.setItem(k, spaceId); } catch (e) {} }
  function _forgetRoom() { const k = _tabKey(), st = _tabStore(); if (!k || !st) return; try { st.removeItem(k); } catch (e) {} }
  function rememberedRoom() { const k = _tabKey(), st = _tabStore(); if (!k || !st) return null; try { return st.getItem(k) || null; } catch (e) { return null; } }
  async function reopen(spaceId, opts) {
    const sid = spaceId || rememberedRoom();
    if (!sid) return null;
    Logger.info("Room: reopening " + sid + " after a reload — this tab was in it");
    try { return await join(sid, opts); }
    catch (e) {
      if (e && e.cancelled) throw e;
      Logger.info("Room: reopen refused — " + ((e && e.message) || e) + "; the lobby");
      _forgetRoom();
      throw e;
    }
  }

  // --- Block-387  Invite, and replay the past
  // Rules:    Rule-118  Connect, replay, then start
  async function invite(userId) {
    if (!current) return;
    await MiddleLayer.act("room.invite", { person: userId });
    Logger.info("Room: invited " + userId);
  }

  async function promote(userId, level) { return assignRank(userId, level); }

  async function _replayAllChannels(channels) {
    const jobs = [], run = MiddleLayer.room(current.spaceId).run;
    for (const key in channels) {
      // Save points change nothing in the room, but someone new needs them to check the newest one.
      if ((key.indexOf("events_") === 0 || key.indexOf("settings_") === 0 || key.indexOf("checkpoints_") === 0) && channels[key]) {
        jobs.push(run.readPast(channels[key]));
      }
    }
    // One channel that fails may not stop the others.
    await Promise.allSettled(jobs);
    try {
      // Only the bot room has this. A shared room keeps everything it read.
      const r = run.fromSavePoint();
      if (r && r.ok) {
        Logger.info("Room: opened from the bot's save point — dropped " + r.dropped + " covered event(s) below l=" + r.floorL);
      } else if (r && r.stopped) {
        Logger.warn("Room: the download stopped at a save point but none could be opened from (" +
          (r.reason || "unknown") + ") — this room's log is INCOMPLETE; reload");
      } else if (r) {
        Logger.info("Room: no save point to open from (" + (r.reason || "unknown") + ") — the full download is kept");
      }
    } catch (e) { Logger.warn("Room: opening from a save point failed — " + (e && e.message) + "; nothing was dropped"); }
  }

  // --- Block-388  Connect the parts of the room
  // Rules:    Rule-118  Connect, replay, then start
  //           Rule-080  Let nothing in from another room
  function _initModules(room, modeId) {
    const ch = room.channels, run = MiddleLayer.room(room.spaceId).run;
    // Before the parts below, because they ask the middle layer which room is open.
    run.connect(ch, modeId);

    // I write in the highest channel I may. That channel is my rank.
    const eventsChannel = _writeIn();

    const chatChannel = ch.chat_uncategorized || ch.chat_guest;

    if (eventsChannel) {
      Queue.init(eventsChannel);
      Skip.init(eventsChannel);
      Playback.initWiring(eventsChannel, { replayFollows: true });
      // From here on every part has its own try: an extra that fails may never stop the music.
      try { if (typeof Reactions !== "undefined" && Reactions.init) Reactions.init(eventsChannel); }
      catch (e) { Logger.warn("Room: Reactions.init failed (reactions disabled): " + (e && e.message)); }
      try { if (typeof ServerClock !== "undefined" && ServerClock.init) ServerClock.init(); }
      catch (e) { Logger.warn("Room: ServerClock.init failed (playback falls back to local clock): " + (e && e.message)); }
      try { run.savePoints(current.channels); }
      catch (e) { Logger.warn("Room: wireCheckpoints failed (checkpoints disabled): " + (e && e.message)); }
      try {
        // Not just for show: the room counts these to skip a song nobody can play.
        if (typeof MediaBlocked !== "undefined" && MediaBlocked.init) MediaBlocked.init(eventsChannel);
      } catch (e) { Logger.warn("Room: MediaBlocked.init failed (blocked reports disabled): " + (e && e.message)); }
    } else {
      Logger.warn("Room: no writable events channel — queue/skip/playback not wired");
    }

    _chatWired = !!chatChannel;
    if (chatChannel) {
      Chat.init(chatChannel);
      try { applyChatTiers(); } catch (e) { Logger.warn("Room: chat tiers not applied — " + (e && e.message)); }
    } else {
      Logger.warn("Room: no chat channel available — chat not wired yet (it is wired when one is joined)");
    }

    // Private chats belong to people, not to this room.
    try { if (Chat.dmInit) Chat.dmInit(); }
    catch (e) { Logger.warn("Room: Chat.dmInit failed (DMs disabled): " + (e && e.message)); }

    _runJoinStep("the room is open", { ifWouldJoin: true });

    RoomUpgrade.init(ch.events_owner);

    UserQueue.init(room.spaceId);

    _wireSettings();
    _applySettings();

    _hasEventsChannel = !!eventsChannel;

    // The bot last: it saves settings, and that needs everything above.
    _evaluateBot();

    Logger.info("Room: modules wired" +
      " events=" + (eventsChannel || "none") +
      " rank=" + myRank() +
      " chat=" + (chatChannel || "none"));
  }

  function _startModules(run) {
    UserQueue.resync();
    // The bot started before the replay. Only now it can read who joined the queue when.
    _replayed = true;
    try { if (typeof BotRuntime !== "undefined" && typeof BotRuntime.reseed === "function") BotRuntime.reseed(); }
    catch (e) { Logger.warn("Room: the bot could not re-read join times after the replay — " + ((e && e.message) || e)); }
    // Only now may this tab save a point: before, it does not know where the room is.
    try { run.live(); } catch (e) {}
    if (_hasEventsChannel) Playback.start();
    Logger.info("Room: modules started (live)");
  }

  // "channel|rank". A rank change of someone else must not start everything again.
  let _wiredFor = null;
  function _writeIn() { const here = MiddleLayer.room(); return here ? here.writeIn : null; }
  function _rewireWriteChannel() {
    if (!current) return;
    const eventsChannel = _writeIn();
    if (!eventsChannel) return;
    const key = eventsChannel + "|" + myRank();
    if (key !== _wiredFor) {
      _wiredFor = key;
      Queue.init(eventsChannel);
      Skip.init(eventsChannel);
      Playback.init(eventsChannel);
      try { if (typeof Reactions !== "undefined" && Reactions.init) Reactions.init(eventsChannel); }
      catch (e) { Logger.warn("Room: Reactions.init (rewire) failed: " + (e && e.message)); }
      try {
        if (typeof MediaBlocked !== "undefined" && MediaBlocked.init) MediaBlocked.init(eventsChannel);
      } catch (e) { Logger.warn("Room: MediaBlocked.init (rewire) failed: " + (e && e.message)); }
      try { MiddleLayer.room(current.spaceId).run.savePoints(current.channels); }
      catch (e) { Logger.warn("Room: wireCheckpoints (rewire) failed: " + (e && e.message)); }
      _evaluateBot();
      Logger.info("Room: rank changed — now writing to " + eventsChannel +
        " (rank " + myRank() + ")");
    }
    for (const fn of _rankChangeListeners) { try { fn(myRank()); } catch (e) {} }
  }

  // --- Block-389  The list of DDJP rooms
  function _channelLabel(kind) {
    try {
      const row = (MiddleLayer.roomTypes().parts || []).find((c) => c.key === kind);
      if (row) return row.kind === "presence" ? "presence chat" : (row.kind === "history" ? "song history channel" : row.slug.replace(/_/g, " ") + " " + row.kind);
    } catch (e) {}
    return String(kind);
  }
  // For joining by ID: made is the record that a room was made with. Is it one of ours?
  function isDDJPRoom(made) { const kind = made ? MiddleLayer.room(made).kind : null; return !!(kind && kind.ddjp); }
  // The screens call a room by its spaceId. Everywhere below it is the ref of the middle layer.
  function scanDDJPRooms() {
    const owned = [], joined = [];
    let known = null;
    try { known = MiddleLayer.rooms({ open: runningRoom() }); } catch (e) { Logger.warn("Room.scan: the rooms could not be read — " + ((e && e.message) || e)); }
    if (!known) return { owned: [], joined: [], invited: [], unconfirmed: [] };
    if (!known.invites) Logger.warn("Room.scan: the pending invites could not be read — " + known.why);
    const invited = known.invited.map((r) => ({ name: r.name, spaceId: r.ref, from: r.from, ts: r.ts, waiting: r.waiting.map(_channelLabel) }));
    const unconfirmed = known.unconfirmed.map((r) => ({ roomId: r.ref, name: r.name, from: r.from, ts: r.ts, why: r.why }));
    for (const r of known.rooms) {
      (r.owner ? owned : joined).push({ name: r.name, spaceId: r.ref, waiting: r.waiting });
      Logger.debug("Room.scan: " + r.name + " isOwner=" + r.owner);
    }
    Logger.info("Room.scan: owned=" + owned.length + " joined=" + joined.length + " invited=" + invited.length + " not-confirmed=" + unconfirmed.length);
    return { owned, joined, invited, unconfirmed };
  }
  function _heldName(ref) {
    try { const n = ref ? MiddleLayer.room(ref).name : null; if (n) return n; } catch (e) {}
    return ref || "a room";
  }

  // --- Block-390  Accept, join by ID, decline
  // Joins only the space. Its channels are joined when you open the room. The open room goes on.
  // Rules:    Rule-064  Join and leave one room at a time
  async function acceptInvite(spaceId) {
    await MiddleLayer.act("room.accept", { room: spaceId });
    Logger.info("Room: accepted the invitation to " + spaceId + " — its channels are joined when you open it");
  }

  const _joinJobs = Object.create(null);   // the ID that was typed: { state, waitsFor, why, ... }
  const _joinJobListeners = [];
  function onJoinJob(fn) { if (typeof fn === "function" && !_joinJobListeners.includes(fn)) _joinJobListeners.push(fn); }
  function _joinJobTold() { for (const fn of _joinJobListeners.slice()) { try { fn(); } catch (e) {} } }
  function joinJobs() { return Object.keys(_joinJobs).map((k) => Object.assign({}, _joinJobs[k])); }
  function _joinWhy(e) {
    if (e && e.cancelled) return "stopped";
    if (e && e.refused) return "refused" + (e.code ? ": " + e.code : "");
    if (e && e.code) return "gave up after a minute of retries: " + e.code;
    return (e && e.message) || String(e);
  }
  async function joinById(spaceId) {
    const id = String(spaceId || "").trim();
    if (!id) return { ok: false, reason: "empty" };
    for (const k of Object.keys(_joinJobs)) if (_joinJobs[k].state === "failed") delete _joinJobs[k];
    if (_joinJobs[id]) { _joinJobTold(); return { ok: false, reason: "already-joining" }; }
    const job = _joinJobs[id] = { spaceId: id, state: "joining", waitsFor: null, why: null, rejected: false, unreadable: false, leftAgain: null, name: null };
    Logger.info("Room: joining " + id + " by its ID — the room only; its channels are joined when it is opened");
    _joinJobTold();
    const door = (s) => { if (job.state === "waiting" && s && s.key === id) { job.state = "joining"; job.waitsFor = null; _joinJobTold(); } };
    try { MiddleLayer.on("door", door); } catch (e) {}
    try {
      // Not a DDJP room? Then it is left again in the same turn.
      await MiddleLayer.act("room.joinById", { room: id, keep: isDDJPRoom, onWait: (h) => { job.state = "waiting"; job.waitsFor = h; _joinJobTold(); } });
    } catch (e) {
      job.state = "failed"; job.waitsFor = null;
      if (e && e.rejected) {
        job.rejected = true; job.unreadable = !!e.unreadable; job.leftAgain = (e.leftAgain === undefined) ? null : e.leftAgain;
        job.name = e.roomName || id; job.why = (e.leftAgain === false) ? (e.leaveWhy || "failed") : null;
        Logger.warn("Room: " + id + " is not a DDJP room" + (job.unreadable ? " (its creation record could not be read)" : "") + " — " +
          (job.leftAgain === false ? "leaving it again failed (" + job.why + "); " + job.name + " stays joined" : (job.leftAgain === null ? "this account was in it before; nothing was sent" : "left again; nothing stays joined")));
        _joinJobTold();
        return { ok: false, reason: "not-ddjp", leftAgain: job.leftAgain };
      }
      job.why = _joinWhy(e);
      Logger.warn("Room: could not join " + id + " by its ID — " + job.why + "; it stays in the box");
      _joinJobTold();
      return { ok: false, reason: "failed", why: job.why };
    } finally { try { MiddleLayer.off("door", door); } catch (e) {} }
    const scan = scanDDJPRooms();
    const hit = [].concat(scan.owned || [], scan.joined || []).find((r) => r && r.spaceId === id);
    delete _joinJobs[id];
    const nm = (hit && hit.name) || id;
    Logger.info("Room: joined " + nm + " by its ID — it is in the room list; its channels are joined when it is opened");
    _joinJobTold();
    _fireRoomsChanged();
    return { ok: true, spaceId: id, name: nm };
  }
  async function declineInvite(roomId) {
    const also = [];
    try {
      // The invites for its channels are declined with it.
      for (const v of MiddleLayer.rooms().invites) if (v.verdict === "channel" && v.waitsUnder === roomId) also.push(v.ref);
    } catch (e) {}
    const failed = [], onFail = (ref, why) => { failed.push(ref + " (" + why + ")"); };
    try { await MiddleLayer.act("room.decline", { room: roomId, also: also, name: _heldName(roomId), onFail: onFail }); }
    catch (e) { onFail(roomId, (e && e.message) || "failed"); }
    if (failed.length) {
      Logger.warn("Room: could not decline " + failed.join(", ") + " — it stays; try again");
      return { ok: false, failed: failed };
    }
    Logger.info("Room: declined the invitation to " + roomId + (also.length ? " and the " + also.length + " channel invitation(s) waiting under it" : ""));
    return { ok: true, declined: 1 + also.length };
  }

  // --- Block-391  Leave a room for good
  // Channels first, then the space. Kept on the device until it is done, so the next start finishes it.
  // Rules:    Rule-129  Leave a space only after all its rooms
  const LEAVING_CAP = 20;
  const _leaveJobs = Object.create(null);
  const _leaveJobListeners = [];
  function onLeaveJob(fn) { if (typeof fn === "function" && !_leaveJobListeners.includes(fn)) _leaveJobListeners.push(fn); }
  function _leaveJobTold(spaceId) { for (const fn of _leaveJobListeners.slice()) { try { fn(spaceId); } catch (e) {} } }
  function leaveJob(spaceId) { const j = _leaveJobs[spaceId]; return j ? Object.assign({}, j, { failed: j.failed.slice() }) : null; }
  function _leavingKept() {
    try { const l = (Store.config && Store.config.loadLeaving) ? Store.config.loadLeaving() : []; return Array.isArray(l) ? l.filter((x) => x && x.spaceId) : []; }
    catch (e) { return []; }
  }
  function _keepLeaving(list) { try { if (Store.config && Store.config.saveLeaving) Store.config.saveLeaving(list.slice(0, LEAVING_CAP)); } catch (e) {} }
  function leaveNotice(spaceId) { return MiddleLayer.leaveNotice(spaceId); }
  function _leaveWhy(f) {
    if (f.refused) return "refused" + (f.code ? ": " + f.code : "");
    if (f.still) return "still in";
    if (f.late) return "found after the leave began";
    if (f.notTried) return f.why || "not tried";
    if (/^stopped/.test(f.why || "")) return "stopped";
    return "server busy";
  }
  const LEFTOVERS = "leftovers";
  async function _leaveRun(key, name, o, call, w) {
    const had = _leaveJobs[key];
    if (had && (had.state === "running" || had.state === "waiting")) return { ok: false, reason: "already-leaving" };
    const job = _leaveJobs[key] = { spaceId: key, name: name, state: "waiting", done: 0, total: 0, left: 0, failed: [], resumed: !!o.resumed, waitsFor: null };
    if (w.kept) _keepLeaving([{ spaceId: key, name: name }].concat(_leavingKept().filter((x) => x.spaceId !== key)));
    Logger.info("Room: leaving " + w.what + (job.resumed ? " — finishing the leave from last time" : ""));
    _leaveJobTold(key);
    let r = null;
    try {
      r = await call((p) => {
        if (!p) return;
        if (p.waiting) { job.state = "waiting"; job.waitsFor = p.waiting; }
        else { job.state = "running"; job.waitsFor = null; job.done = p.done; job.total = p.total; }
        _leaveJobTold(key);
      });
    } catch (e) { r = { ok: false, total: job.total, left: 0, failed: [], reason: (e && e.message) || "threw" }; }
    if (r && r.ok) {
      delete _leaveJobs[key];
      if (w.kept) _keepLeaving(_leavingKept().filter((x) => x.spaceId !== key));
      if (w.kept && rememberedRoom() === key) _forgetRoom();
      Logger.info("Room: left " + w.what + " — " + r.left + " of " + r.total + " " + (w.unit || "channel(s)") + w.done +
        ((r.leftovers && r.leftovers.length) ? "; " + r.leftovers.length + " channel(s) found only after the room itself was left are leftovers now — the room list's leftover line leaves them" : ""));
      _leaveJobTold(key);
      _fireRoomsChanged();
      return { ok: true, left: r.left, total: r.total };
    }
    job.state = "failed"; job.waitsFor = null;
    job.total = (r && typeof r.total === "number") ? r.total : job.total;
    job.left = (r && typeof r.left === "number") ? r.left : 0;
    job.failed = ((r && r.failed) || []).map((f) => ({ label: f.room ? "the room itself" : w.label(f), why: _leaveWhy(f) }));
    if (!job.failed.length) job.failed = [{ label: w.nothing, why: (r && r.reason) || "not sent" }];
    Logger.warn("Room: the leave of " + w.of + " did not finish — left " + job.left + " of " + job.total + "; couldn't leave: " +
      job.failed.map((f) => f.label + " (" + f.why + ")").join(", ") + (w.kept ? " — kept on this device" : "") + "; Leave again finishes it");
    _leaveJobTold(key);
    return { ok: false, left: job.left, total: job.total, failed: job.failed.slice() };
  }
  async function leaveForGood(spaceId, opts) {
    const o = opts || {};
    if (!spaceId) return { ok: false, reason: "no-room" };
    const name = _heldName(spaceId);
    return _leaveRun(spaceId, name, o, (onProgress) => MiddleLayer.act("room.leaveForGood", { room: spaceId, onProgress }),
      { kept: true, what: name + " for good", of: name, done: " and the room itself; it leaves the list", nothing: "the room itself",
        label: (f) => (f.kind ? _channelLabel(f.kind) : String(f.name || f.id)) });
  }
  function _leftoverExclude() { let p = null; try { p = pendingCreate(); } catch (e) { p = null; } return (p && p.spaceId) ? [p.spaceId] : []; }
  // Channels you are still in, but not in their room any more: you were kicked, or left in another app. They are
  // left without asking.
  function leftovers() { try { return MiddleLayer.leftovers({ exclude: _leftoverExclude() }); } catch (e) { return null; } }
  async function leaveLeftovers() {
    const r = await _leaveRun(LEFTOVERS, "Leftover channels", {}, (onProgress) => MiddleLayer.act("room.leaveLeftovers", { exclude: _busyExclude, onProgress }),
      { kept: false, what: "the leftover channels", of: "the leftover channels", done: "", nothing: "the leftover channels", label: (f) => String(f.name || f.id) });
    if (r && r.ok) _autoLeave.failed.clear();
    return r;
  }
  // What failed is not tried again by itself, or it would never stop.
  const _autoLeave = { failed: new Set() };
  // Never touch a room that is being made, joined or left right now.
  function _busyExclude() {
    const ex = _leftoverExclude();
    try { const p = _resolvePending(); if (p && p.partial) { ex.push(p.partial.spaceId); for (const k of Object.keys(p.partial.channels || {})) ex.push(p.partial.channels[k]); } } catch (e) {}
    for (const k of Object.keys(_joinJobs)) { const j = _joinJobs[k]; if (!j || j.state === "failed") continue; ex.push(k); if (j.spaceId) ex.push(j.spaceId); }
    for (const k of Object.keys(_leaveJobs)) { const j = _leaveJobs[k]; if (k === LEFTOVERS || k.indexOf(OTHERS) === 0 || !j || j.state === "failed") continue; ex.push(k); }
    return ex.filter(Boolean);
  }
  function autoLeaveLeftovers() {
    const job = _leaveJobs[LEFTOVERS];
    if (job && (job.state === "running" || job.state === "waiting")) return null;
    let ids = null;
    try { const l = MiddleLayer.leftovers({ exclude: _busyExclude() }); ids = l ? l.ids : null; } catch (e) { ids = null; }
    if (!ids || !ids.length || ids.every((id) => _autoLeave.failed.has(id))) return null;
    const by = new Map();
    for (const id of ids) {
      let room = null;
      try { const kind = MiddleLayer.room(id).kind; room = (kind && kind.partOf) || null; } catch (e) { room = null; }
      by.set(room, (by.get(room) || 0) + 1);
    }
    for (const [room, n] of by) Logger.info("Room: removed from " + _heldName(room) + ": leaving its " + n + " channel" + (n === 1 ? "" : "s"));
    return leaveLeftovers().then((r) => { if (!(r && r.ok)) for (const id of ids) _autoLeave.failed.add(id); return r; });
  }

  // --- Block-392  Rooms that need attention
  // Only from what we already have, without asking Matrix.
  // Rules:    Rule-070  One rank change at a time, until it is read back
  // Lessons:  Lesson-029  The words of an opening error are searched
  const _refused = Object.create(null);
  function _refusalWords(msg) {
    const m = String(msg || "");
    if (/^That isn't a DDJP room/.test(m)) return NOT_DDJP_WORDS;
    if (/newer version of DDJP/.test(m)) return NEWER_WORDS;
    if (/engine this build does not have/.test(m)) return "It runs a room type this app doesn't have, so it can't open.";
    if (/registered but not finished/.test(m)) return "Its room type isn't finished in this app yet, so it can't open.";
    if (/before its channels carried their room's mark/.test(m)) return "Its channels were made before they carried their room's mark, so it can't open.";
    if (/belongs to another room/.test(m)) return "One of its channels belongs to another room, so it can't open.";
    if (/kind this build does not have/.test(m)) return "One of its channels is a kind this app doesn't have, so it can't open.";
    if (/could not join the room/.test(m)) return "Couldn't join it: " + m.replace(/^could not join the room:\s*/, "") + ".";
    return "It couldn't open: " + m.replace(/\.$/, "") + ".";
  }
  const NEWER_OPENING_WORDS = "This room was made by a newer version of DDJP. Reload the page to open it.";
  const NEWER_WORDS = "It was made by a newer version of DDJP. Reload the page to open it.";
  const NOT_DDJP_OPENING_WORDS = "That isn't a DDJP room, so this build cannot open it.";
  const NOT_DDJP_WORDS = "It isn't a DDJP room, so it can't open.";
  function refusedOpening(spaceId) { const r = spaceId ? _refused[spaceId] : null; return r ? { words: r.words, why: r.why } : null; }

  function _attnLabel(key) {
    try {
      const row = (MiddleLayer.roomTypes().parts || []).find((c) => c && c.key === key);
      if (row && row.kind === "settings") return "settings channel";
      if (row && row.kind === "presence") return "presence chat";
      if (row && row.kind === "history") return "song history channel";
      if (row && row.kind === "chat") return row.slug.replace(/[_-]/g, " ") + " chat";
      if (row) return row.slug.replace(/[_-]/g, " ") + " " + row.kind + " channel";
    } catch (e) {}
    return String(key).replace(/_/g, " ");
  }
  function needsAttention(scanned) {
    const out = [];
    let pend = null;
    try { pend = pendingCreate(); } catch (e) { pend = null; }
    const rooms = [].concat(((scanned && scanned.owned) || []).map((r) => [r, true]), ((scanned && scanned.joined) || []).map((r) => [r, false]));
    for (const [room, owned] of rooms) {
      const sid = room && room.spaceId;
      if (!sid || (pend && pend.spaceId === sid)) continue;
      const notice = MiddleLayer.attention(sid);
      let a = null;
      try { a = notice.found; } catch (e) { a = null; }
      const job = _repairJobs[sid] || null;
      const base = { spaceId: sid, name: room.name || sid, owned: owned, repair: null, missing: 0, waiting: room.waiting || 0 };
      const r = _refused[sid];
      const fixable = !!(a && a.readable && a.missing.length && !a.wrong.length);
      if (a && a.newer) { out.push(Object.assign(base, { kind: "refused", words: NEWER_WORDS })); continue; }
      // Missing channels can be repaired, so say that before the reason why it did not open.
      if (r && !fixable && !job) { out.push(Object.assign(base, { kind: "refused", words: r.words })); continue; }
      if (a && a.wrong.length) {
        const w = a.wrong[0];
        const words = w.why === "another-room" ? "One of its channels belongs to another room." :
          (w.why === "unknown-kind" ? "One of its channels is a kind this app doesn't have." : "One of its channels carries no room's mark.");
        out.push(Object.assign(base, { kind: "wrong", words: words }));
        continue;
      }
      if ((a && a.readable && a.missing.length) || (job && job.state !== "done")) {
        const miss = (a && a.missing) || [];
        const n = miss.length, upgrades = miss.every((m) => m.batch > 1);
        const words = !n ? "Its channels are all there now." :
          (n === 1 && !upgrades ? "Its " + _attnLabel(miss[0].key) + " is missing." :
          (n + " of its channels " + (n === 1 ? "is" : "are") + " missing" + (upgrades ? " — an upgrade didn't finish." : ".")));
        let mine = false;
        try { mine = notice.mayRepair; } catch (e) { mine = false; }
        out.push(Object.assign(base, { kind: "missing", words: words, missing: n, repair: mine ? "yes" : "owner" }));
        continue;
      }
      if (r) out.push(Object.assign(base, { kind: "refused", words: r.words }));
    }
    return out;
  }
  const _repairJobs = Object.create(null);
  const _repairListeners = [];
  function onRepairJob(fn) { if (typeof fn === "function" && _repairListeners.indexOf(fn) < 0) _repairListeners.push(fn); }
  function _repairTold(spaceId) { for (const fn of _repairListeners.slice()) { try { fn(spaceId); } catch (e) {} } }
  function repairJob(spaceId) { const j = _repairJobs[spaceId]; return j ? Object.assign({}, j, { failed: j.failed.slice() }) : null; }
  function repairRunning() { for (const k of Object.keys(_repairJobs)) { const j = _repairJobs[k]; if (j.state === "running" || j.state === "waiting") return { spaceId: k, name: j.name }; } return null; }
  async function repairRoom(spaceId) {
    if (!spaceId) return { ok: false, reason: "no-room" };
    const busy = repairRunning();
    if (busy) return { ok: false, reason: busy.spaceId === spaceId ? "already-repairing" : "repair-running", running: busy };
    const name = _heldName(spaceId);
    const job = _repairJobs[spaceId] = { spaceId: spaceId, name: name, state: "waiting", done: 0, total: 0, failed: [], waitsFor: null };
    Logger.info("Room: repairing " + name + " — making the channels it should already have");
    _repairTold(spaceId);
    const r = await upgradeTurn(spaceId, { what: "repair", onWait: (text) => { job.waitsFor = text; _repairTold(spaceId); } }, async (turn) => {
      job.state = "running"; job.waitsFor = null; _repairTold(spaceId);
      const made = await MiddleLayer.act("room.repair", { room: spaceId, onProgress: (n, t) => { job.done = n; job.total = t; _repairTold(spaceId); } });
      let bot = null;
      if (made && made.added && Object.keys(made.added).length) bot = await upgradeBotLevel(spaceId, made.added, { turn: turn });
      return { made: made, bot: bot };
    });
    const made = r && r.made, bot = r && r.bot;
    const failed = [];
    if (!made) failed.push({ label: "the repair", why: (r && r.reason) === "upgrade-running" ? "the room is upgrading" : ((r && r.reason) || "not run") });
    else if (!made.ok) {
      if (!made.failed.length) failed.push({ label: "the repair", why: made.reason === "not-owner" ? "only its owner can repair it" : (made.reason || "not run") });
      for (const f of made.failed) failed.push({ label: _attnLabel(f.key), why: f.error || "failed" });
    }
    if (bot && bot.ok === false) for (const f of (bot.failed || [])) failed.push({ label: "the bot's level in " + _attnLabel(String(f).replace(/^level in /, "").replace(/-/g, "_")), why: bot.reason || "not confirmed" });
    if (made) { job.done = made.made; job.total = made.total; }
    if (!failed.length) {
      delete _repairJobs[spaceId];
      Logger.info("Room: repaired " + name + " — " + job.done + " of " + job.total + " missing channel(s) made" + (bot ? (bot.total ? ", the bot's level confirmed in them" : "") : ""));
      _repairTold(spaceId);
      _fireRoomsChanged();
      return { ok: true, made: job.done, total: job.total };
    }
    job.state = "failed"; job.failed = failed; job.waitsFor = null;
    Logger.warn("Room: the repair of " + name + " did not finish — made " + job.done + " of " + job.total + "; " +
      failed.map((f) => f.label + " (" + f.why + ")").join(", ") + "; Repair again finishes it");
    _repairTold(spaceId);
    return { ok: false, made: job.done, total: job.total, failed: failed.slice() };
  }

  // --- Block-393  Other Matrix rooms
  // Rooms of this account that are not from DDJP, so that a person can clean up. The quietest first.
  // Rules:    Rule-129  Leave a space only after all its rooms
  const _olderSaid = new Set();
  function _otherExclude() {
    const ex = new Set();
    const add = (id) => { if (typeof id === "string" && id) ex.add(id); };
    try { if (typeof Chat !== "undefined" && Chat.conversations) for (const c of (Chat.conversations() || [])) { for (const id of (c.roomIds || [])) add(id); add(c.roomId); for (const id of (c.requests || [])) add(id); } } catch (e) {}
    try { const p = _resolvePending(); if (p && p.partial) { add(p.partial.spaceId); for (const k of Object.keys(p.partial.channels || {})) add(p.partial.channels[k]); } } catch (e) {}
    for (const k of Object.keys(_joinJobs)) add(k);
    for (const k of Object.keys(_leaveJobs)) if (k.indexOf(OTHERS) !== 0) add(k);
    return ex;
  }
  // A row of the screens. The middle layer leaves out private chats by itself, and Room what it is busy with.
  function _otherKnown() {
    let known = null;
    try { known = MiddleLayer.otherRooms({ exclude: _otherExclude() }); } catch (e) { known = null; }
    for (const o of (known ? known.older : [])) {
      if (_olderSaid.has(o.ref)) continue;
      _olderSaid.add(o.ref);
      Logger.info("Room: " + o.name + " (" + o.ref + ") is from an older version of DDJP (format " + o.format + "; this build opens format " +
        o.opens + ") — counted with the other Matrix rooms (not DDJP)");
    }
    return known;
  }
  function otherRooms() {
    const known = _otherKnown();
    return known && { count: known.count, rooms: known.rooms.map((r) => { const row = Object.assign({ roomId: r.ref }, r); delete row.ref; return row; }), now: known.now };
  }
  const DAY_MS = 86400000;
  function otherRoomWords(r, now) {
    const out = [];
    if (r && r.space) out.push("Space");
    if (r && r.space && typeof r.inside === "number" && r.inside > 0) out.push(r.inside + " of your rooms inside");
    if (r && typeof r.people === "number") out.push(r.people <= 1 ? "Just you" : r.people + " people");
    const q = quietWords(r && r.last, now);
    if (q) out.push(q);
    return out;
  }
  function quietWords(last, now) {
    if (typeof last !== "number" || typeof now !== "number" || !isFinite(last) || !isFinite(now)) return null;
    const days = Math.floor(Math.max(0, now - last) / DAY_MS);
    const n = (k, w) => k + " " + w + (k === 1 ? "" : "s");
    if (days >= 365) return "quiet for " + n(Math.floor(days / 365), "year");
    if (days >= 30) return "quiet for " + n(Math.floor(days / 30), "month");
    if (days >= 7) return "last activity " + n(Math.floor(days / 7), "week") + " ago";
    if (days >= 1) return "last activity " + n(days, "day") + " ago";
    return "last activity today";
  }
  const OTHERS = "others";
  async function leaveOtherRooms(ids, opts) {
    const list = (ids || []).filter(Boolean);
    const one = list.length === 1 && !(opts && opts.all);
    const key = one ? OTHERS + ":" + list[0] : OTHERS;
    const nm = one ? _heldName(list[0]) : (list[0] || "");
    const what = one ? nm : "the other Matrix rooms";
    const known = _otherKnown(), groups = known ? known.plan(list, one) : [{ room: null, ids: list, after: [] }];
    return _leaveRun(key, one ? nm : "Other Matrix rooms", {}, (onProgress) => MiddleLayer.act("room.leaveOthers", { groups: groups, key: key, onProgress }),
      { kept: false, what: what, of: what, done: "", nothing: what, unit: "room(s)", label: (f) => f.name || String(f.id) });
  }

  // --- Block-394  Start-up, live list and exports
  function resumeLeaves() {
    const out = [];
    for (const k of _leavingKept()) {
      let inIt = false;
      try { inIt = MiddleLayer.room(k.spaceId).mine === "join" || MiddleLayer.room(k.spaceId).stillIn > 0; } catch (e) { inIt = false; }
      if (inIt) { out.push(k.spaceId); leaveForGood(k.spaceId, { resumed: true }); continue; }
      _keepLeaving(_leavingKept().filter((x) => x.spaceId !== k.spaceId));
      Logger.info("Room: the leave of " + (k.name || k.spaceId) + " from last time had finished — this account is not in it");
    }
    try { autoLeaveLeftovers(); } catch (e) { Logger.warn("Room: the leftover channels were not left at start — " + ((e && e.message) || e)); }
    return out;
  }
  function doorState() { let d = null; try { d = MiddleLayer.door(); } catch (e) { d = null; } return d || { busy: false, what: null, waiting: [] }; }
  function onDoorChange(fn) { try { MiddleLayer.on("door", fn); } catch (e) {} }

  const _roomsChangedListeners = [];
  let _roomsWired = false;
  let _roomsDebounce = null;
  function onRoomsChanged(fn) {
    if (fn && !_roomsChangedListeners.includes(fn)) _roomsChangedListeners.push(fn);
    _wireRoomsChanged();
  }
  function _fireRoomsChanged() {
    // One change gives many events, so wait a moment and look once.
    if (_roomsDebounce) clearTimeout(_roomsDebounce);
    _roomsDebounce = setTimeout(() => {
      _roomsDebounce = null;
      const scanned = scanDDJPRooms();
      for (const fn of _roomsChangedListeners) { try { fn(scanned); } catch (e) {} }
      try { autoLeaveLeftovers(); } catch (e) {}
    }, 400);
  }
  function _wireRoomsChanged() {
    if (_roomsWired) return;
    // Not signed in yet: then it is asked again later.
    if (MiddleLayer.me() === null) return;
    MiddleLayer.on("rooms", _fireRoomsChanged);
    // A named function, or it can never be taken off again.
    MiddleLayer.on("rooms", _onRoomsChangedInvites);
    MiddleLayer.on("rooms", _onMembershipChats);
    _roomsWired = true;
    try { _logInviteVerdicts(); } catch (e) {}
  }

  // The engine says it. The settings screen has no list of its own.
  function idleSettings() {
    try { return MiddleLayer.idleSettings() || []; } catch (e) { return []; }
  }

  const api = {
    create, pendingCreate, resumeCreate, discardPendingCreate, join, invite, acceptInvite, promote, assignRank, mergeChannels,
    kick, ban, mayBanHere, banLog,
    playedWithin, canQueue, serviceAllowed,
    botStatus,
    // Everything with ForTest is only for the tests: a real opening needs Matrix.
    _setCurrentForTest: function (c) { current = c; },
    _setJoinLaterForTest: function (fn) { _joinLater = fn; },
    _enterForTest: function (room, modeId, o) { if (o && o.opening) _opening = room.spaceId; _enter(room, modeId); const r = (o && typeof o.replay === "function") ? o.replay() : null; if (o && o.start) { if (r && typeof r.then === "function") return r.then(() => _startModules(MiddleLayer.room(room.spaceId).run)); _startModules(MiddleLayer.room(room.spaceId).run); } },
    getCurrent, getChannels, scanDDJPRooms, onRoomsChanged,
    getSettings, getSettingRanges, setSettings, onSettingsChange, getSettingRows, editSettingTable,
    presenceView, _viewerChatForTest,
    onChatTiersChanged,
    peopleOrder,
    onRankChange, onPeopleViewChange, peopleViewChanged,
    onBotCardChange, botCardChanged,
    recentlyActive, idleFor, recentEvents, get FEED_KINDS() { return MiddleLayer.FEED_KINDS; },
    chatTiers, applyChatTiers, selectChatTier, chatFloor, chatOpenedAt,
    rankJob, onRankJob,
    upgradeBotLevel, upgradeBotStep,
    upgradeTurn,
    rankStanding,
    _setRingLaterForTest: function (later, unlater) { _ringStop(); if (later) _ringLater = later; if (unlater) _ringUnlater = unlater; },
    _onChatMembershipForTest: _onMembershipChats,
    runningRoom, declineInvite,
    leave, cancelOpening, onLeft, rememberedRoom, reopen,
    leaveForGood, leaveJob, onLeaveJob, leaveNotice, resumeLeaves, doorState, onDoorChange,
    joinById, joinJobs, onJoinJob,
    leftovers, leaveLeftovers, isDDJPRoom, LEFTOVERS,
    autoLeaveLeftovers,
    refusedOpening, needsAttention, repairRoom, repairJob, repairRunning, onRepairJob,
    otherRooms, otherRoomWords, quietWords, leaveOtherRooms, OTHERS,
    availableTypes,
    idleSettings
  };
  function historyAudit() { return MiddleLayer.act("history.audit"); }
  api.historyAudit = historyAudit;
  return api;
})();
