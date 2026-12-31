// File-069  Middle layer
// Job:      the one door through which features and screens ask about the open room and do something in it, in DDJP's own words
// Rules:    Rule-044  The middle layer asks the engine and keeps nothing
//           Rule-009  "I cannot tell" is a real answer
//           Rule-094  Ask for a rank by its name
// Lessons:  -
// History:  -

// --- Block-444  Hear what changes, and who am I
// on(name, fn) and off(name, fn). A name that is not in HEARD is logged and thrown, so a typing mistake never stays
// quiet.
const MiddleLayer = (() => {
  // For changes that the transport can start but not stop telling: one listener there, and our own list here.
  function _ownList(subscribe) {
    const fns = [];
    let wired = false;
    function tell() {
      const args = arguments;
      for (const fn of fns.slice()) { try { fn.apply(null, args); } catch (e) {} }
    }
    return {
      add(fn) {
        if (!wired) { try { wired = subscribe(tell) === true; } catch (e) { wired = false; } }
        if (typeof fn === "function" && fns.indexOf(fn) < 0) fns.push(fn);
      },
      remove(fn) { const i = fns.indexOf(fn); if (i >= 0) fns.splice(i, 1); },
    };
  }
  const _members = _ownList(function (tell) {
    if (typeof MatrixBridge === "undefined" || !MatrixBridge || typeof MatrixBridge.onMemberChange !== "function") return false;
    MatrixBridge.onMemberChange(tell);
    return true;
  });
  // Fires for every event that the room took in, also when nothing changed by it.
  const _roomState = _ownList(function (tell) {
    if (typeof StreamManager === "undefined" || !StreamManager || typeof StreamManager.on !== "function") return false;
    StreamManager.on("*", function (entry) {
      let took = null;
      try { took = (entry && typeof StreamManager.isLegal === "function") ? StreamManager.isLegal(entry.eventId) : null; } catch (e) { took = null; }
      if (took === true) tell(entry);
    });
    return true;
  });
  // An engine without it throws, so the caller knows that it cannot hear this.
  function _pair(onName, offName, part) {
    const call = (name) => (fn) => {
      const from = part ? part() : (_bound() ? MatrixBridge : null);
      if (!from || typeof from[name] !== "function") throw new Error("MiddleLayer: the bound engine has no " + name);
      return from[name](fn);
    };
    return { add: call(onName), remove: call(offName) };
  }
  // Says { sync } when the connection changed, and { pace } when the server slowed us down or a message waits.
  const _statusList = _ownList(function (tell) {
    MatrixBridge.onPace((e) => tell({ pace: e }));
    if (typeof MatrixBridge.onSyncState === "function") MatrixBridge.onSyncState((word) => tell({ sync: word }));
    return true;
  });
  const _status = {
    add(fn) {
      if (!_bound() || typeof MatrixBridge.onPace !== "function") throw new Error("MiddleLayer: the bound engine has no onPace");
      _statusList.add(fn);
    },
    remove: _statusList.remove,
  };

  // arrivalStamp: every event that comes in, also refused ones. members: someone came or left. mayAct: I may act
  // again.
  // report: how the connection is doing. status: see _statusList. picture: the picture of this person changed.
  // rankStanding: somebody's rank changed somewhere in Matrix.
  const _ranks = _ownList(function (tell) {
    if (!_bound() || typeof MatrixBridge.onRankChange !== "function") return false;
    MatrixBridge.onRankChange(tell);
    return true;
  });
  // room: something moved in how a room is built or in my place in it: { joined: a channel I am in now }, { listed: a room that names a channel }, or { settled: true }, my rank
  // changed and has been quiet since.
  const _room = _ownList(function (tell) {
    MatrixBridge.onChannelJoined((ref) => tell({ joined: ref }));
    MatrixBridge.onChildListed((ref) => tell({ listed: ref }));
    MatrixBridge.onRankSettled(() => tell({ settled: true }));
    return true;
  });
  // awake: signs of life of this tab. botMessages: a message for the bot, or from the bot, came in. Both see BotFacts.
  const _awake = BotFacts.awake(_ownList(function (tell) {
    if (typeof MatrixBridge.onSlept !== "function") return false;
    MatrixBridge.onSlept(tell);
    return true;
  }));
  const _botMessages = BotFacts.messages((act) => (act === "dj.declare" ? "ddjp.dj.declare" : _SENT_AS[act] || (_SIDE_AS[act] || {}).type));
  // chatMessages: a line of chat came in, or somebody deleted one, from anywhere. conversations: the same, only from private chats. See ChatFacts.
  const _chatMessages = ChatFacts.messages(BotFacts.each), _conversations = ChatFacts.privateMessages(BotFacts.each);
  // rooms: a room came, or I joined or left one. door: who has the turn to join or leave changed.
  const HEARD = { arrivalStamp: "*", rankStanding: _ranks, room: _room, rooms: _pair("onRoomsChanged", "offRoomsChanged"), door: _pair("onDoorChange", "offDoorChange"), members: _members, roomState: _roomState,
    awake: _awake, botMessages: _botMessages, chatMessages: _chatMessages, conversations: _conversations,
    mayAct: _pair("onAuthorReady", "offAuthorReady"), songHistory: _pair("onHistoryChange", "offHistoryChange"),
    report: _pair("onReport", "offReport"), status: _status, picture: _pair("onAvatarChange", "offAvatarChange", _account) };

  function _refuse(verb, fact) {
    const msg = "MiddleLayer." + verb + ": refused \"" + String(fact) + "\" — not a name this layer hears (it hears: "
      + Object.keys(HEARD).join(", ") + ")";
    try { Logger.error(msg); } catch (e) {}
    throw new Error(msg);
  }
  function _heard(verb, fact) {
    if (typeof fact !== "string" || !Object.prototype.hasOwnProperty.call(HEARD, fact)) _refuse(verb, fact);
    return HEARD[fact];
  }

  // May I act now: { ok, reason }.
  function mayAct() {
    if (typeof MatrixBridge === "undefined" || !MatrixBridge || typeof MatrixBridge.mayAuthor !== "function") return null;
    return MatrixBridge.mayAuthor();
  }
  // May I start the next song now: { ok, reason }. The engine decides, and also says no when a part of the past is missing.
  function mayAdvance() {
    if (_open === null || !_bound() || typeof MatrixBridge.mayAdvance !== "function") return null;
    return MatrixBridge.mayAdvance();
  }

  // The server time of the last event that came in. Old events set it too, so never use it as "now": that is
  // ServerClock.
  function arrivalStamp() {
    if (typeof StreamManager === "undefined" || !StreamManager || typeof StreamManager.arrivalStamp !== "function") return null;
    return StreamManager.arrivalStamp();
  }

  // sync: how the connection stands, in the word of the engine. What was heard before is not kept here.
  function status() {
    if (!_bound()) return null;
    return { sync: typeof MatrixBridge.syncState === "function" ? MatrixBridge.syncState() : null };
  }
  function logRequests() { const a = _account(); return (a && typeof a.logRequests === "function") ? a.logRequests() : null; }
  // A link that only this page can use, or null while it loads. on("picture") says when it is there.
  function picture(person) { const a = _account(); return (a && typeof a.getAvatarUrl === "function") ? a.getAvatarUrl(person) : null; }
  // Between which values each setting may stand. The same in every room of this engine, so no room has to be open.
  function settingRanges() {
    return (typeof StreamManager !== "undefined" && StreamManager && typeof StreamManager.settingRanges === "function") ? StreamManager.settingRanges() : null;
  }

  // Throws when it cannot read the ranks. An empty list would hide that.
  function rankList() { return Capabilities.LADDER.map((r) => ({ name: r.name, level: r.level, label: r.label })); }

  function me() {
    if (typeof MatrixBridge === "undefined" || !MatrixBridge || typeof MatrixBridge.getUserId !== "function") return null;
    return MatrixBridge.getUserId();
  }

  // opts.of: only these kinds of events, also refused ones. Only for arrivalStamp. Who names the kinds hears them before
  // everyone who hears all events, and that order matters: the clock of the room moves in the second group.
  function _kinds(verb, fact, how, opts) {
    if (!opts || opts.of === undefined) return [how];
    if (how === "*" && Array.isArray(opts.of)) return opts.of;
    return _refuse(verb, String(fact) + " of some kinds");
  }
  function on(fact, fn, opts) {
    const how = _heard("on", fact), kinds = _kinds("on", fact, how, opts);
    if (typeof how !== "string") return how.add(fn);
    for (const kind of kinds) StreamManager.on(kind, fn);
  }
  function off(fact, fn, opts) {
    const how = _heard("off", fact), kinds = _kinds("off", fact, how, opts);
    if (typeof how !== "string") return how.remove(fn);
    for (const kind of kinds) StreamManager.off(kind, fn);
  }

  // --- Block-445  Ask about the open room
  // nowIn: only the steps of opening and closing call this, see RoomRun. The handle is an empty object that only the engine
  // understands.
  let _open = null;
  function nowIn(handle) { _open = (handle === undefined || handle === null) ? null : handle; }

  const _sm = (name) => _open !== null && typeof StreamManager !== "undefined" && !!StreamManager && typeof StreamManager[name] === "function";
  function roomState() { return _sm("getState") ? StreamManager.getState() : null; }
  function heldLog() { return _sm("getLog") ? StreamManager.getLog() : null; }
  function onAir(pi) { return _sm("reactionOnAir") ? StreamManager.reactionOnAir(pi) : null; }
  // How far back this tab knows the room, and how to read further.
  // readActivity: read back who did something, as far as the settings ask for now.
  // seed: the save point that this tab started from. short: from where it misses old events and has no save point, or null.
  // whole: does it hold all events? null: it cannot say. from: the first place that it holds, null for everything, and undefined when
  // it cannot say. read: the acts between two places from the server, not older than notBefore. readTop: what the highest rank wrote,
  // back to a time; stop is asked for each message, the newest first, and true ends it.
  function reach() {
    if (_open === null) return null;
    const h = _open, out = { seed: _sm("floorSeed") ? StreamManager.floorSeed() : null };
    Object.defineProperty(out, "short", { enumerable: true, get: () => (_sm("shortWithoutFloor") ? StreamManager.shortWithoutFloor() : null) });
    Object.defineProperty(out, "whole", { enumerable: true, get: () => (_sm("holdsWholeRoom") ? StreamManager.holdsWholeRoom() : null) });
    Object.defineProperty(out, "from", { enumerable: true, get: () => (_sm("heldFrom") ? StreamManager.heldFrom() : undefined) });
    out.read = (from, to, notBefore) => (_bound() && typeof MatrixBridge.pageRange === "function"
      ? MatrixBridge.pageRange(from, to, { kinds: ["events"], notBeforeTs: notBefore }) : null);
    out.readTop = (since, stop) => (_bound() && typeof MatrixBridge.readChannelBack === "function"
      ? MatrixBridge.readChannelBack(h, "events_owner", since, stop) : null);
    out.readActivity = () => { if (_bound() && typeof MatrixBridge.extendActivityRead === "function") MatrixBridge.extendActivityRead(); };
    return out;
  }
  // backupMs: how long the others wait before they do the work of the bot. answerMs: the longest that an answer may take.
  // activityMs: how far back somebody has to look to know who is active and who is away. longestMs: the longest that any settings can ask for.
  function engineTimes() {
    if (_open === null) return null;
    const out = {}, ask = (name) => ((_bound() && typeof MatrixBridge[name] === "function") ? MatrixBridge[name]() : null);
    Object.defineProperty(out, "backupMs", { enumerable: true, get: () => ask("advanceBackupMs") });
    Object.defineProperty(out, "answerMs", { enumerable: true, get: () => ask("answerDeadlineMs") });
    Object.defineProperty(out, "activityMs", { enumerable: true, get: () => _facts.lookBackMs() });
    // How long a rank change may take. After that it stops.
    Object.defineProperty(out, "rankMs", { enumerable: true, get: () => ((_bound() && typeof MatrixBridge.RANK_LIMIT_MS === "number") ? MatrixBridge.RANK_LIMIT_MS : null) });
    Object.defineProperty(out, "longestMs", { enumerable: true, get: () => (_cap("activityLongestMs") ? Capabilities.activityLongestMs() : null) });
    return out;
  }
  // rows, reach and idle are read when you use them, not before. idle: nothing is being read back now. again: read it back once more.
  function songHistory(opts) {
    if (_open === null || !_bound()) return null;
    const limit = opts && opts.limit;
    const out = {};
    Object.defineProperty(out, "rows", { enumerable: true, get: () =>
      (_bound() && typeof MatrixBridge.roomHistory === "function") ? MatrixBridge.roomHistory(limit) : null });
    Object.defineProperty(out, "reach", { enumerable: true, get: () =>
      (_bound() && typeof MatrixBridge.historyCoverage === "function") ? MatrixBridge.historyCoverage() : null });
    Object.defineProperty(out, "idle", { enumerable: true, get: () =>
      (_bound() && typeof MatrixBridge.historyIdle === "function") ? MatrixBridge.historyIdle() : null });
    out.again = () => { if (_bound() && typeof MatrixBridge.rearmHistoryBackfill === "function") MatrixBridge.rearmHistoryBackfill(); };
    return out;
  }
  // The summaries that the bot wrote of old songs, as this tab read them back. of: the songs between two places. readBack: read them
  // again from the server.
  function historySummaries() {
    if (_open === null || !_bound() || typeof MatrixBridge.historySummaries !== "function") return null;
    return {
      get list() { return MatrixBridge.historySummaries(); },
      of: (from, to) => (typeof MatrixBridge.historyReadingOf === "function" ? MatrixBridge.historyReadingOf(from, to) : null),
      readBack: () => (typeof MatrixBridge.readHistorySummaries === "function" ? MatrixBridge.readHistorySummaries() : null),
    };
  }
  // When this person last added this song. opts.place: not the time but the place in the order of the room, and before is a place too.
  function addedAt(person, songKey, before, opts) {
    const ask = (opts && opts.place) ? "historyAddedAtL" : "historyAddedAt";
    if (_open === null || !_bound() || typeof MatrixBridge[ask] !== "function") return null;
    return MatrixBridge[ask](person, songKey, before);
  }
  // When each person in the queue came into it, as far as this tab can see: { person: time }.
  function rotationEntries() { return _sm("rotationEntries") ? StreamManager.rotationEntries() : null; }
  // How many acts the bot of this tab took on and did not send yet. null: this kind of room holds nothing back, everything goes at once.
  function unsent() { return _sm("unsentCount") ? StreamManager.unsentCount() : null; }
  // Did my act arrive: yes, no (with reason and code), none, or cancelled.
  function landed(actId) {
    if (_open === null || !_bound() || typeof MatrixBridge.awaitAnswer !== "function") return null;
    return MatrixBridge.awaitAnswer(actId);
  }

  // { is: "in" }, { is: "refused", why } or { is: "not-held" }.
  function verdict(eventId) {
    if (!_sm("isLegal")) return null;
    const legal = StreamManager.isLegal(eventId);
    if (legal === true) return { is: "in" };
    if (legal !== false) return { is: "not-held" };
    const out = { is: "refused" };
    Object.defineProperty(out, "why", { enumerable: true, get: () => (_sm("refusalOf") ? StreamManager.refusalOf(eventId) : null) });
    return out;
  }
  function queueLimit() {
    if (_open === null || typeof Capabilities === "undefined" || !Capabilities || typeof Capabilities.queueLimit !== "function") return null;
    return Capabilities.queueLimit();
  }
  // The settings that are a table with a row for each rank. rows: which rows, and which of them somebody may change. met: do so many people of
  // these ranks, who cannot play the song, reach one of the roads to skip it?
  function settingTables() {
    if (_open === null || (!_cap("settingsRows") && !_sm("roadTableMet"))) return null;
    const out = { rows: _cap("settingsRows") ? Capabilities.settingsRows() : null };
    if (_sm("roadTableMet")) out.met = (roads, guests, vips) => StreamManager.roadTableMet(roads, guests, vips);
    return out;
  }
  // The whole table with one row changed, ready to save. null: that row cannot be changed.
  function tableEdit(table, index, enough, withAlways, always) {
    return _cap("applyTableEdit") ? Capabilities.applyTableEdit(table, index, enough, withAlways, always) : null;
  }
  // Since when a setting has the value that it has now.
  function settingSince(name) { return _sm("settingSince") ? StreamManager.settingSince(name) : null; }
  // The settings that do nothing in this kind of room, so a screen leaves them out. The engine says it.
  function idleSettings() {
    const d = (typeof Backends !== "undefined" && Backends.describe && Backends.active) ? Backends.describe(Backends.active()) : null;
    return (d && Array.isArray(d.idleSettings)) ? d.idleSettings.slice() : null;
  }
  function serviceAllowed(songKey) { return _sm("serviceAllowed") ? StreamManager.serviceAllowed(songKey) : null; }

  function blockedReasons() { return _sm("blockedReasons") ? StreamManager.blockedReasons() : null; }
  const _TIMED = Object.freeze({ "play.blocked": true, "media.skip": true, "dj.play": true, "play.len": true });
  // How long I wait before I send this, by rank, so that one tab goes first. Never guesses when it cannot read the
  // rank. floorMs: the least wait, also for the owner. luck: instead of chance.
  function myTurnMs(act, opts) {
    if (typeof act !== "string" || !Object.prototype.hasOwnProperty.call(_TIMED, act)) {
      const msg = "MiddleLayer.myTurnMs: refused \"" + String(act) + "\" — not an act this layer times yet (it times: "
        + Object.keys(_TIMED).join(", ") + ")";
      try { Logger.error(msg); } catch (e) {}
      throw new Error(msg);
    }
    if (_open === null) return null;
    const s = roomState();
    const step = (s && s.settings) ? s.settings.vouchJitter : undefined;
    const r = myRanks();
    const word = r ? r.room : null;
    const door = typeof Capabilities !== "undefined" && !!Capabilities && typeof Capabilities.staggerMs === "function";
    const ms = door ? Capabilities.staggerMs(word, step, (opts && opts.luck) || null, null, opts ? opts.floorMs : undefined) : null;
    if (typeof ms === "number") return ms;
    try {
      Logger.warn("MiddleLayer.myTurnMs: refused " + act + " for my rank " + JSON.stringify(word) + " — "
        + (door ? "the backend can't read it back to its level" : "no rank door is loaded") + "; my turn can't be told");
    } catch (e) {}
    return null;
  }

  // --- Block-3360  Who is active, and what happened
  // Both are worked out in RoomFacts, from what the engine already decided. presence: who is active, with who spoke in chat added. chats comes
  // from Room, because Room hears the chat. FEED_KINDS: the names of the kinds of events that the Feed tells.
  const _cap = (name) => typeof Capabilities !== "undefined" && !!Capabilities && typeof Capabilities[name] === "function";
  const _facts = RoomFacts.of({ state: () => roomState(), log: () => heldLog(),
    older: () => (_sm("olderActivity") ? StreamManager.olderActivity() : null),
    legal: () => (_sm("isLegal") ? StreamManager.isLegal : null), refusal: () => (_sm("refusalOf") ? StreamManager.refusalOf : null),
    groupOf: () => (_cap("activityGroupOf") ? Capabilities.activityGroupOf : null),
    windowMs: (settings) => (_cap("activityWindowMs") ? Capabilities.activityWindowMs(settings) : 0) });
  const { active, presence, feed } = _facts, FEED_KINDS = RoomFacts.FEED_KINDS;

  // --- Block-446  Played too recently?
  // Looks in song history, because the room itself forgets old songs. Three answers: blocked, not blocked, or known:
  // false when
  // history does not go back far enough. Not knowing never blocks. nowTs is a server time, from the caller.
  function playedWithin(songKey, nowTs, opts) {
    if (_open === null) return null;
    const off = { blocked: false, known: true, reason: "off", cooldownMs: 0, at: null,
                  agoMs: null, allowedAt: null, waitMs: null, reach: null, complete: false };
    if (typeof songKey !== "string" || !songKey) return Object.assign({}, off, { reason: "no-song" });
    let cooldownMs = 0;
    try {
      const st = roomState();
      const v = (st && st.settings && typeof st.settings === "object") ? st.settings.repeatCooldownMs : undefined;
      if (typeof v === "number" && isFinite(v) && v > 0) cooldownMs = v;
    } catch (e) { cooldownMs = 0; }
    if (!cooldownMs) return off;
    const now = (typeof nowTs === "number" && isFinite(nowTs) && nowTs > 0) ? nowTs : 0;
    const base = { blocked: false, known: false, reason: null, cooldownMs: cooldownMs, at: null,
                   agoMs: null, allowedAt: null, waitMs: null, reach: null, complete: false };
    if (!now) return Object.assign({}, base, { reason: "no-clock" });
    let rows = [];
    try { const h = songHistory(); const r = h ? h.rows : null; rows = Array.isArray(r) ? r : []; } catch (e) { rows = []; }
    let cov = null;
    try { const h = songHistory(); cov = h ? h.reach : null; } catch (e) { cov = null; }
    const complete = !!(cov && (cov.complete || cov.fromStart));
    let livePi = null;
    try { const st = roomState(); const np = st ? st.nowPlaying : null; livePi = (np && np.pi) ? np.pi : null; } catch (e) { livePi = null; }
    const topFrom = (cov && !complete && typeof cov.topFromL === "number") ? cov.topFromL : null;
    // Below a hole in the history nothing counts.
    if (topFrom !== null) rows = rows.filter((r) => r && typeof r.l === "number" && r.l >= topFrom);
    let oldestAt = 0;
    for (const r of rows) { if (r && typeof r.at === "number" && r.at > 0) oldestAt = r.at; }
    let added = null;
    if (opts && opts.dj && typeof opts.beforeTs === "number") {
      try { added = addedAt(opts.dj, songKey, opts.beforeTs); } catch (e) { added = null; }
    }
    const reach = complete ? null : (oldestAt ? Math.max(0, now - oldestAt) : 0);
    for (const r of rows) {
      if (!r || r.songKey !== songKey) continue;
      if (livePi && r.pi === livePi) continue;
      // Cut short for this rule or for a blocked country. If it counted, the wait would start again each time.
      if (r.endedBy === "repeat" || r.endedBy === "region") continue;
      const at = (typeof r.at === "number" && r.at > 0) ? r.at : 0;
      if (!at) continue;
      const allowedAt = at + cooldownMs;
      return { blocked: now < allowedAt, known: true, reason: "played", cooldownMs: cooldownMs,
               at: at, agoMs: Math.max(0, now - at), allowedAt: allowedAt,
               waitMs: Math.max(0, allowedAt - now), reach: reach, complete: complete, addedAt: added };
    }
    // Not found only counts when we could look back far enough.
    if (complete || (reach !== null && reach >= cooldownMs)) {
      return Object.assign({}, base, { known: true, reason: "not-played", reach: reach, complete: complete });
    }
    return Object.assign({}, base, { reason: "short-reach", reach: reach, complete: complete });
  }

  // --- Block-447  People, ranks and acts
  // An act is one row in ACTS. enforcer: who really decides, so whose rank we ask. room: the engine. transport: Matrix.
  // null: nobody, everyone may. carrier: who brings it there. screens: false is for features only.
  // Rules:    Rule-008  Ask the rank of whoever really decides
  const _bound = () => typeof MatrixBridge !== "undefined" && !!MatrixBridge;
  function _account() { return (typeof MatrixAccount !== "undefined" && MatrixAccount) ? MatrixAccount : null; }
  // people is null while it loads. late: it takes longer than it should. bots: who has the rank of the bot, there should be at most one.
  // banned(): who is banned, asked of the server. null: it could not be read.
  // With a person: only that one, also when no room is open and when nobody knows them: { ref, short }, the short name that screens show.
  function members(person) {
    if (person !== undefined) return { ref: person, short: MatrixBridge.shortName(person) };
    const h = _open;
    if (h === null || !_bound() || typeof MatrixBridge.getRoster !== "function") return null;
    const people = MatrixBridge.getRoster(h);
    if (people !== null && !Array.isArray(people)) return null;
    const out = { people: people, loading: people === null };
    Object.defineProperty(out, "late", { enumerable: true, get: () =>
      (_bound() && typeof MatrixBridge.membersLate === "function") ? MatrixBridge.membersLate(h) : null });
    Object.defineProperty(out, "bots", { enumerable: true, get: () => _bots(h) });
    out.banned = () => ((_bound() && typeof MatrixBridge.banLog === "function") ? MatrixBridge.banLog(h) : Promise.resolve(null));
    return out;
  }
  // room: what I may write here. transport: my highest Matrix rank in the channels of this room.
  function myRanks() {
    const h = _open;
    if (h === null) return null;
    const out = {};
    Object.defineProperty(out, "room", { enumerable: true, get: () =>
      (_bound() && typeof MatrixBridge.getMyRank === "function") ? MatrixBridge.getMyRank(h) : null });
    Object.defineProperty(out, "transport", { enumerable: true, get: () => {
      const who = me();
      return (who && _bound() && typeof MatrixBridge.getUserEffectiveRank === "function") ? MatrixBridge.getUserEffectiveRank(h, who) : null;
    } });
    return out;
  }

  // Are all channels made that this rank needs?
  function rankReady(rank) {
    const h = _open;
    if (h === null || !_bound() || typeof MatrixBridge.rankAssignable !== "function") return null;
    const r = MatrixBridge.rankAssignable(h, rank);
    return (r && typeof r === "object") ? r.ok === true : null;
  }

  // A side message uses a channel of the room, and never changes the room. reserved: the words that its text may not use.
  const _side = () => Object.freeze({ carrier: "backend", enforcer: null, rule: null, screens: false,
    get reserved() { return (_bound() && typeof MatrixBridge.sideReserved === "function") ? MatrixBridge.sideReserved() : null; } });
  const _act = (carrier, enforcer, rule) => Object.freeze({ carrier: carrier, enforcer: enforcer, rule: rule, screens: true });
  const ACTS = Object.freeze({
    "dj.join": _act("backend", "room", "dj.join"),             "dj.leave": _act("backend", "room", "dj.leave"),
    "dj.declare": _act("backend", "room", "dj.declare"),       "dj.undeclare": _act("backend", "room", "dj.undeclare"),
    "dj.order": _act("backend", "room", "dj.order"),           "dj.skip": _act("backend", "room", "dj.skip"),
    "dj.move": _act("backend", "room", "dj.move"),             "dj.remove": _act("backend", "room", "dj.remove"),
    "dj.strike": _act("backend", "room", "dj.strike"),         "dj.reset": _act("backend", "room", "dj.reset"),
    "room.settings": _act("backend", "room", "room.settings"), "react.vote": _act("backend", "room", "react.vote"),
    "react.save": _act("backend", "room", null),
    "rank.assign": _act("transport", "transport", "rank.assign"), "member.kick": _act("transport", "transport", "member.kick"),
    "member.ban": _act("transport", "transport", "member.ban"), "chat.redact.own": _act("transport", null, null),
    "chat.redact": _act("transport", "transport", "chat.redact"), "chat.dm": _act("transport", null, null),
    "chat.mention": _act("device", null, null),                "room.invite": _act("transport", "transport", "room.invite"),
    "room.upgrade": _act("transport", "transport", "room.upgrade"),
    "history.saveNow": Object.freeze({ carrier: "backend", enforcer: null, rule: null, screens: false }),
    "play.blocked": Object.freeze({ carrier: "backend", enforcer: "room", rule: null, screens: false }),
    // Never give this one a rank rule. Everyone must be able to help skip a song that does not play.
    "media.skip": Object.freeze({ carrier: "backend", enforcer: "room", rule: null, screens: false }),
    // Also these: everyone keeps the music going.
    "dj.play": Object.freeze({ carrier: "backend", enforcer: "room", rule: null, screens: false }),
    "play.len": Object.freeze({ carrier: "backend", enforcer: "room", rule: null, screens: false }),
    // The owner opened a setting for a rank, and the bot decides. See may().
    "bot.request": Object.freeze({ carrier: "backend", enforcer: "room", rule: null, screens: false }),
    "history.summary": _side(), "rep.summary": _side(), "rep.add": _side(),
    "picture.upload": Object.freeze({ carrier: "transport", enforcer: null, rule: null, screens: false }),
    // With a whole room, see RoomActs.
    ...RoomActs.ROWS,
    // In a chat, see ChatActs.
    ...ChatActs.ROWS,
  });
  // Adding a song is a join with a song.
  const _SENT_AS = Object.freeze({
    "dj.join": "ddjp.dj.join", "dj.declare": "ddjp.dj.join", "dj.leave": "ddjp.dj.leave", "dj.undeclare": "ddjp.dj.undeclare",
    "dj.order": "ddjp.dj.order", "dj.skip": "ddjp.dj.skip", "dj.move": "ddjp.dj.move", "dj.remove": "ddjp.dj.remove",
    "dj.strike": "ddjp.dj.strike", "dj.reset": "ddjp.dj.reset", "react.vote": "ddjp.dj.vote", "react.save": "ddjp.dj.save",
    "play.blocked": "ddjp.play.blocked", "media.skip": "ddjp.media.skip", "dj.play": "ddjp.dj.play", "play.len": "ddjp.play.len",
    "bot.request": "ddjp.bot.request",
  });
  const _SIDE_AS = Object.freeze({ "history.summary": Object.freeze({ type: "ddjp.side.history.summary", key: "history_owner" }),
    "rep.summary": Object.freeze({ type: "ddjp.side.rep.summary" }), "rep.add": Object.freeze({ type: "ddjp.side.rep.add" }) });
  function act(name, args) {
    if (typeof name === "string" && RoomActs.has(name)) return RoomActs.run(name, args, _open);
    if (typeof name === "string" && ChatActs.has(name)) return ChatActs.run(name, args);
    const known = typeof name === "string" && Object.prototype.hasOwnProperty.call(ACTS, name), noRoom = name === "history.saveNow" || name === "picture.upload";
    if (!known || (!noRoom && !_SENT_AS[name] && !_SIDE_AS[name])) {
      const msg = "MiddleLayer.act: refused \"" + String(name) + "\" — " + (known ? "an act act() does not carry yet" : "not an act on ACTS");
      try { Logger.error(msg); } catch (e) {}
      throw new Error(msg);
    }
    if (name === "history.saveNow") return (_bound() && typeof MatrixBridge.persistHistoryNow === "function") ? MatrixBridge.persistHistoryNow() : null;
    // null: this engine has no pictures.
    if (name === "picture.upload") { const a = _account(); return (a && typeof a.uploadAvatar === "function") ? a.uploadAvatar(args) : null; }
    const h = _open, side = _SIDE_AS[name];
    if (h === null || !_bound() || typeof MatrixBridge[side ? "sendSide" : "sendEvent"] !== "function") return Promise.resolve(null);
    if (side) return MatrixBridge.sendSide(h, side.type, args, side.key);
    // The bot reads your rank from the channel that you ask in. So it must be the one of your rank in Matrix.
    if (name === "bot.request") return MatrixBridge.sendEvent(h, _SENT_AS[name], args, { from: myRanks().transport });
    return MatrixBridge.sendEvent(h, _SENT_AS[name], args);
  }
  const _TARGET_READ = { "chat.redact": true };
  function _lowestRung() {
    let low = null;
    for (const r of rankList()) if (r && typeof r.level === "number" && (low === null || r.level < low.level)) low = r;
    return low ? low.name : null;
  }
  function _rankOf(ref) {
    const m = members();
    const p = (m && Array.isArray(m.people)) ? m.people.find((x) => x && x.ref === ref) : null;
    return p ? p.rank : _lowestRung();
  }
  // needs, beside the answer: the lowest rank that the rule asks for, null when it asks none. Also for an act that nobody can do here yet.
  function may(act, target) {
    const out = _mayDo(act, target);
    return Object.defineProperty(out, "needs", { get: () => (_cap("gateFor") ? Capabilities.gateFor(act) : null) });
  }
  function _mayDo(act, target) {
    const row = (typeof act === "string" && Object.prototype.hasOwnProperty.call(ACTS, act)) ? ACTS[act] : null;
    if (!row) return { permitted: false, reason: "Unknown action" };
    // rank: of who asks, because the bot asks this about others. needs: the rank for which the owner opened the setting.
    if (act === "bot.request" && target) {
      const enough = Capabilities.atLeast(target.rank, target.needs) === true;
      return { permitted: enough, reason: enough ? null : "The owner did not open this setting for your rank" };
    }
    if (!row.rule) return { permitted: true, reason: null };
    const t = Object.assign({}, target || {});
    // The rank of the writer is read here, not taken from the screen.
    if (_TARGET_READ[row.rule]) { delete t.targetRank; if (typeof t.userId === "string") t.targetRank = _rankOf(t.userId); }
    const r = myRanks();
    const mine = r ? (row.enforcer === "room" ? r.room : r.transport) : null;
    const s = (typeof StreamManager !== "undefined" && StreamManager && StreamManager.getState()) || {};
    const out = Object.assign({}, Capabilities.can(row.rule, s, { myId: me(), myRank: mine, now: Date.now(), target: t }));
    // The rule allows it, but Matrix has a bar of its own, and an older room lets only the owner ban.
    if (row.rule === "member.ban") return Object.defineProperty(out, "here", { get: () =>
      ((_open !== null && _bound() && typeof MatrixBridge.mayBanIn === "function") ? MatrixBridge.mayBanIn(_open) : null) });
    // Allowed, but not possible now: someone else is the bot.
    if (row.rule === "rank.assign" && t.newLevel !== undefined && t.newLevel !== null) {
      const b = botTaken(t.userId, t.newLevel);
      if (b) return Object.assign({}, out, { taken: b });
    }
    return out;
  }

  // --- Block-448  One bot per room, and who can repair a rank
  function _topRung() {
    let top = null;
    for (const r of rankList()) if (r && typeof r.level === "number" && (top === null || r.level > top.level)) top = r;
    return top;
  }
  // who: the accounts with exactly that rank. defaultIsLevel: everybody without a rank has it, by mistake.
  function _bots(h) {
    if (!_bound() || typeof MatrixBridge.accountsAtLevel !== "function") return null;
    try { const at = MatrixBridge.accountsAtLevel(h, _topRung().name); return (at && Array.isArray(at.who)) ? { who: at.who.slice(), defaultIsLevel: at.defaultIsLevel === true } : null; }
    catch (e) { return null; }
  }
  // botTaken: someone else is the bot. The bot itself may get the rank again, to repair it.
  // Rules:    Rule-027  One bot in a room, at exactly 99
  function botTaken(person, level) {
    const h = _open;
    if (h === null) return null;
    let top = null;
    try { top = _topRung(); } catch (e) { return null; }
    if (top === null || !(level === top.name || level === top.level)) return null;
    const at = _bots(h);
    // Cannot read it? That is no reason to refuse.
    if (!at || at.who.indexOf(person) >= 0) return null;
    if (!at.who.length && at.defaultIsLevel !== true) return null;
    return { reason: "bot-already-assigned", text: "Bot already assigned", holders: at.who, defaultIsLevel: at.defaultIsLevel };
  }

  // The lowest rank that may repair this, or { owner: true }. A rank and not a name: the owner wants it that way.
  function rankRepair(person, levels) {
    const h = _open;
    if (h === null || !_bound() || typeof person !== "string" || !person || typeof MatrixBridge.getUserEffectiveRank !== "function") return null;
    let target = null;
    try { target = MatrixBridge.getUserEffectiveRank(h, person); } catch (e) { return null; }
    if (typeof target !== "string") return null;
    const rungs = rankList().filter((r) => r && typeof r.level === "number" && isFinite(r.level)).sort((a, b) => a.level - b.level);
    if (!rungs.length) return null;
    const lets = (rank, level) => { const d = Capabilities.can("rank.assign", {}, { myRank: rank, target: { targetRank: target, newLevel: level } });
      return !!(d && d.permitted); };
    let best = null;
    for (const level of (Array.isArray(levels) ? levels : [levels])) {
      if (!(typeof level === "string" || (typeof level === "number" && level >= 0)) || rankReady(level) !== true || botTaken(person, level)) continue;
      const r = rungs.find((a) => lets(a.name, level));
      if (r) { if (!best || best.owner || r.level < best.level) best = { rank: r.name, level: r.level }; continue; }
      if (!best && lets("above", level)) best = { owner: true };
    }
    return best ? (best.owner ? { owner: true } : { rank: best.rank }) : null;
  }

  // --- Block-3361  The rank of somebody, and is it the same everywhere
  // rank: the highest one that this person has anywhere in the room, that is what counts for what they may do. atLeast: is it this rank or higher.
  // commandsBot: only who made the room. everywhere: a rank stands in the room itself and in every channel, and they can differ when a change did
  // not finish. room: the rank in the room itself. count: how many channels there are, and byRank: in how many of them each rank. since: when the last change was. target: what a repair
  // should set, and by: how we know. Not sure? Then there is none.
  // History:  History-020  Repair uses the rank that was set last
  function rankStanding(person) {
    const h = _open;
    if (h === null || !person) return null;
    const out = {}, lazy = (name, get) => Object.defineProperty(out, name, { enumerable: true, get });
    lazy("rank", () => ((_bound() && typeof MatrixBridge.getUserEffectiveRank === "function") ? MatrixBridge.getUserEffectiveRank(h, person) : null));
    lazy("commandsBot", () => (_cap("can") ? Capabilities.can("bot.command", {}, { myRank: out.rank }).permitted === true : false));
    lazy("everywhere", () => { const rows = (_bound() && typeof MatrixBridge.rankReadings === "function") ? MatrixBridge.rankReadings(h, person) : null; return Array.isArray(rows) ? _everywhere(rows) : null; });
    out.atLeast = (name) => (_cap("atLeast") ? Capabilities.atLeast(out.rank, name) === true : false);
    return out;
  }
  function _everywhere(rows) {
    const room = rows.find((r) => r.key === "space") || null, chans = rows.filter((r) => r.key !== "space"), byRank = [];
    for (const r of chans) { let b = byRank.find((x) => x.step === r.step); if (!b) byRank.push(b = { rank: r.rank, n: 0, step: r.step }); b.n++; }
    byRank.sort((a, b) => (b.n - a.n) || (a.step - b.step));
    const out = { outOfStep: rows.some((r) => r.step !== rows[0].step), room: room ? room.rank : null, count: chans.length,
                  byRank: byRank.map((b) => ({ rank: b.rank, n: b.n })), target: null, by: null, since: null };
    if (!out.outOfStep) return out;
    for (const r of rows) {
      const t = (typeof r.at === "number") ? r.at : ((typeof r.before === "number") ? r.before : null);
      if (t !== null && (out.since === null || t > out.since)) out.since = t;
    }
    const found = (rank, by) => Object.assign(out, { target: rank, by: by }), oneOf = (list) => list.every((r) => r.step === list[0].step);
    // Leave out rooms that never named this person. They only show the default, and a repair to that would take the
    // rank away.
    const named = rows.filter((r) => !r.unnamed);
    if (named.length && oneOf(named)) return found(named[0].rank, "named");
    const exact = named.filter((r) => typeof r.at === "number");
    if (!exact.length) return found(null, "unknown");
    const newest = Math.max.apply(null, exact.map((r) => r.at));
    // Something may be set later than what we know: then we cannot tell.
    if (named.some((r) => typeof r.at !== "number" && !(typeof r.before === "number" && r.before <= newest))) return found(null, "unknown");
    const last = exact.filter((r) => r.at === newest);
    if (oneOf(last)) return found(last[0].rank, "newest");
    return (room && !room.unnamed) ? found(room.rank, "tie") : found(null, "unknown");
  }

  // --- Block-3362  Facts of one room
  // Without ref: of the open room, and then only the visibility: "public" when anyone can come in, "private" also when it could not be read.
  // With ref: of any room this account knows, see RoomList. run: the steps to open it and close it, only for Room, see RoomRun.
  // writeIn: the channel that I write in, the highest one that I may. null: there is none.
  function room(ref) {
    if (ref !== undefined && ref !== null) return Object.defineProperty(RoomList.one(ref), "run", { get: () => RoomRun.of(ref, nowIn) });
    const h = _open;
    if (h === null) return null;
    const out = {};
    Object.defineProperty(out, "visibility", { enumerable: true, get: () => ((_bound() && typeof MatrixBridge.getSpaceVisibility === "function") ? MatrixBridge.getSpaceVisibility(h) : null) });
    Object.defineProperty(out, "writeIn", { enumerable: true, get: () => MatrixBridge.getWriteChannelId(h) || null });
    return out;
  }
  const { rooms, attention, leaveNotice, leftovers, otherRooms, door, roomTypes, upgrade } = RoomList;
  const { presenceChat } = BotFacts;

  // --- Block-3400  Chats
  // chats(parts): the chats of the open room that I can read. chatReach(ref), chatMessages(ref, count): of one chat. secureChat(): can encrypted chat be used now. conversations(): the
  // private chats, also when no room is open. See ChatFacts.
  function chats(parts) { return ChatFacts.chats(parts, (level) => { try { return rankReady(level) === true; } catch (e) { return false; } }); }
  const { reach: chatReach, last: chatMessages, secure: secureChat, conversations } = ChatFacts;

  const api = { mayAct, mayAdvance, engineTimes, arrivalStamp, on, off, rankList, me, nowIn, members, myRanks, rankReady, ACTS, may, rankRepair,
    act, landed, roomState, heldLog, onAir, reach, songHistory, addedAt, verdict, queueLimit, serviceAllowed, playedWithin,
    blockedReasons, myTurnMs, status, logRequests, picture, settingRanges, settingTables, tableEdit, settingSince, idleSettings, historySummaries,
    active, presence, feed, FEED_KINDS, rankStanding, room, rooms, attention, leaveNotice, leftovers, otherRooms, door, roomTypes, upgrade,
    rotationEntries, unsent, presenceChat, chats, chatReach, chatMessages, secureChat, conversations,
    _openForTest: () => _open  };
  return api;
})();

if (typeof module !== "undefined" && module.exports) module.exports = { MiddleLayer };
