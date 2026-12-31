// File-060  Reputation doors
// Job:      the only place where the REP files call the rest of the app (RepPorts), and where the app calls REP (Rep)
// Rules:    Rule-101  Reach REP and the history bot only through doors
// Lessons:  -
// History:  History-044  The bot asks only the middle layer

// --- Block-349  What REP reads from the room
// Every door makes one call, and gives a safe empty answer when that part is not there.
const RepPorts = (() => {
  // Asked at the moment it is needed, so the order of loading does not matter.
  const _m = (get) => { try { return get() || null; } catch (e) { return null; } };
  const ML = () => _m(() => MiddleLayer);
  const RM = () => _m(() => Room), CH = () => _m(() => Chat), SC = () => _m(() => ServerClock);
  const ST = () => _m(() => Store), BR = () => _m(() => BotRuntime), LG = () => _m(() => Logger);
  const CT = () => _m(() => Countries);
  const MS = () => _m(() => MetadataService), SK = () => _m(() => Skip), SO = () => _m(() => Songs);
  const QU = () => _m(() => Queue);
  const _has = (g, f) => !!g && typeof g[f] === "function";

  // Also refused ones: REP looks for itself if the room took it, also later again.
  const REACTIONS = { of: ["ddjp.dj.vote", "ddjp.dj.save"] };
  function onReactions(fn) { try { ML().on("arrivalStamp", fn, REACTIONS); } catch (e) {} }
  function offReactions(fn) { try { ML().off("arrivalStamp", fn, REACTIONS); } catch (e) {} }
  function heldLog() { try { return ML().heldLog() || []; } catch (e) { return []; } }
  // null: this tab does not hold it.
  function isLegal(id) { try { const v = ML().verdict(id).is; return v === "not-held" ? null : v === "in"; } catch (e) { return null; } }
  // null: the engine cannot say.
  function holdsWholeRoom() { try { const v = ML().reach().whole; return v === null ? null : v === true; } catch (e) { return null; } }
  // Where the log that this tab holds begins. null: it holds the whole room. undefined: the engine cannot say.
  function heldFrom() {
    try { const v = ML().reach().from; return (v === null || (typeof v === "number" && isFinite(v))) ? v : undefined; }
    catch (e) { return undefined; }
  }

  function playings(limit) {
    try {
      const rows = ML().songHistory({ limit: limit }).rows || [];
      return rows.filter((r) => r && r.pi).map((r) => ({ pi: r.pi, dj: r.dj || null, l: (typeof r.l === "number") ? r.l : null }));
    } catch (e) { return []; }
  }
  function nowPlaying() {
    try {
      const np = ML().roomState().nowPlaying;
      if (!(np && typeof np.pi === "string")) return null;
      return { pi: np.pi, dj: (typeof np.dj === "string") ? np.dj : null,
        songKey: (np.song && typeof np.song.songKey === "string") ? np.song.songKey : null,
        startedAt: (typeof np.startedAt === "number" && isFinite(np.startedAt)) ? np.startedAt : null };
    } catch (e) { return null; }
  }
  function queuedSongs() {
    try {
      const rot = ML().roomState().rotation;
      if (!Array.isArray(rot)) return [];
      return rot.filter((m) => m && typeof m.user === "string").map((m) => ({ dj: m.user,
        songKeys: (Array.isArray(m.pending) ? m.pending : []).map((x) => x && x.songKey).filter((k) => typeof k === "string") }));
    } catch (e) { return []; }
  }

  // Votes and saves from the server, for the part that this tab does not hold.
  function pageReactions(fromL, toL, notBeforeTs) {
    const r = ML() ? ML().reach() : null;
    return (r && r.read(fromL, toL, notBeforeTs)) || Promise.resolve([]);
  }

  // Messages of the bot: { kind: "rep.summary" or "rep.add", from, id, at, place, where, says }. Somebody can make one that only looks like it, so judge from and where.
  function onMessage(fn) { try { ML().on("botMessages", fn); } catch (e) {} }
  function offMessage(fn) { try { ML().off("botMessages", fn); } catch (e) {} }
  // Signs of life of this tab: something came in, or the server answered.
  function onAwake(fn) { try { ML().on("awake", fn); } catch (e) {} }
  function offAwake(fn) { try { ML().off("awake", fn); } catch (e) {} }
  function readOwnerChannelBack(sinceTs, stop) {   // stop: asked for each message, newest first; true ends the reading
    const r = ML() ? ML().reach() : null;
    return (r && r.readTop(sinceTs, stop)) || Promise.resolve([]);
  }

  // what: "rep.summary" or "rep.add".
  function send(what, body) {
    const none = { ok: false, reason: "no transport" };
    return ML() ? Promise.resolve(ML().act(what, body)).then((r) => r || none) : Promise.resolve(none);
  }
  // The fields that a side message may not have. REP keeps no list of its own.
  function sideReserved() {
    try { const v = ML().ACTS["rep.summary"].reserved; return Array.isArray(v) ? v.slice() : null; }
    catch (e) { return null; }
  }

  // --- Block-350  People, chat, time and saving
  // Lessons:  Rule-137  Take and send only whole, safe numbers
  function settings() { try { return ML().roomState().settings || null; } catch (e) { return null; } }
  function onSettingsChange(fn) { if (_has(RM(), "onSettingsChange")) RM().onSettingsChange(fn); }

  // The same answer that the People tab shows.
  function whoIsActive(now) { try { return _has(RM(), "presenceView") ? RM().presenceView(now) : null; } catch (e) { return null; } }
  function peopleChanged() { try { if (_has(RM(), "peopleViewChanged")) RM().peopleViewChanged(); } catch (e) {} }
  function cardChanged() { try { if (_has(RM(), "botCardChanged")) RM().botCardChanged(); } catch (e) {} }

  function onChat(fn) { if (_has(CH(), "onMessage")) CH().onMessage(fn); }
  function sendChat(tierId, text) {
    if (!_has(CH(), "sendTo")) return Promise.resolve({ ok: false, reason: "no chat" });
    return CH().sendTo(tierId, text);
  }
  function chatTiers() { try { return _has(RM(), "chatTiers") ? RM().chatTiers() : null; } catch (e) { return null; } }

  // Only who made the room may command the bot, and not the bot itself.
  function mayCommand(userId) { try { return ML().rankStanding(userId).commandsBot === true; } catch (e) { return false; } }
  function myId() { try { return ML().me(); } catch (e) { return null; } }
  function roomName() { try { const c = _has(RM(), "getCurrent") ? RM().getCurrent() : null; return (c && typeof c.name === "string" && c.name) ? c.name : null; } catch (e) { return null; } }

  // All REP files take the time here and never from the device. No time yet? Then they do nothing.
  // Whole milliseconds, because everyone refuses a message with half a one.
  function serverNow() {
    try {
      if (!_has(SC(), "serverNow")) return null;
      const t = SC().serverNow();
      return (typeof t === "number" && isFinite(t)) ? Math.floor(t) : null;
    } catch (e) { return null; }
  }
  function mayAuthor() { try { return (ML().mayAct() || {}).ok === true; } catch (e) { return false; } }
  function onCaughtUp(fn) { try { ML().on("mayAct", fn); } catch (e) {} }

  function storeLoad(spaceId) { return (ST() && ST().rep) ? ST().rep.load(spaceId) : Promise.resolve(null); }
  function storeSave(spaceId, table) { return (ST() && ST().rep) ? ST().rep.save(spaceId, table) : Promise.resolve(false); }
  function prefsLoad(spaceId) { return (ST() && ST().rep) ? ST().rep.loadPrefs(spaceId) : Promise.resolve(null); }
  function prefsSave(spaceId, prefs) { return (ST() && ST().rep) ? ST().rep.savePrefs(spaceId, prefs) : Promise.resolve(false); }
  function writerLock(spaceId, held) { return (ST() && ST().rep) ? ST().rep.writerLock(spaceId, held) : Promise.resolve(null); }
  function countriesLoad(spaceId) { return (ST() && ST().rep && typeof ST().rep.loadCountries === "function") ? ST().rep.loadCountries(spaceId) : Promise.resolve(null); }
  function countriesSave(spaceId, cc) { return (ST() && ST().rep && typeof ST().rep.saveCountries === "function") ? ST().rep.saveCountries(spaceId, cc) : Promise.resolve(false); }

  function country(text) { try { return _has(CT(), "read") ? (CT().read(text) || null) : null; } catch (e) { return null; } }
  function countryCodes() {
    try { if (!_has(CT(), "codes")) return null; const v = CT().codes(); return Array.isArray(v) ? v.slice() : null; }
    catch (e) { return null; }
  }
  // Not known? Then no.
  function rankAtLeast(userId, name) { try { return ML().rankStanding(userId).atLeast(name) === true; } catch (e) { return false; } }
  function rankLabel(name) {
    try { const r = ML().rankList().find((x) => x.name === name); return (r && typeof r.label === "string") ? r.label : null; }
    catch (e) { return null; }
  }

  // --- Block-351  What the bot needs for blocked songs
  function geoMany(songKeys, now, ask) {
    if (!_has(MS(), "fetchMany")) return Promise.resolve({ answers: {}, on: false, asked: 0, reached: 0 });
    return MS().fetchMany(songKeys, now, ask);
  }
  function geoStatus() { try { return _has(MS(), "geoStatus") ? (MS().geoStatus() || null) : null; } catch (e) { return null; } }
  function blockedFor(geo, cc) { try { return _has(CT(), "blockedView") ? (CT().blockedView(geo, cc) || null) : null; } catch (e) { return null; } }
  function roadTableMet(roads, guests, vips) { try { return ML().settingTables().met(roads, guests, vips) === true; } catch (e) { return false; } }
  function skip(token) {
    if (!_has(SK(), "skip")) return Promise.resolve({ ok: false, reason: "no skip" });
    return Promise.resolve().then(() => SK().skip(token));
  }
  function songName(songKey) {
    try { const n = _has(SO(), "shownAs") ? SO().shownAs(songKey) : null; return (typeof n === "string" && n) ? n : String(songKey); }
    catch (e) { return String(songKey); }
  }
  // true only when it was really sent. The room decides if it counts.
  function strike(userId, songKey) {
    if (!_has(QU(), "strike")) return Promise.resolve(false);
    let p = null;
    try { p = QU().strike(userId, songKey); } catch (e) { return Promise.resolve(false); }
    return Promise.resolve(p).then((r) => !!(r && typeof r === "object" && r.ok !== false), () => false);
  }

  // --- Block-352  Am I the bot, and the list of doors
  function actingAsBot() { try { return _has(BR(), "actingAsBot") ? BR().actingAsBot() === true : false; } catch (e) { return false; } }

  function log(level, msg) { try { const L = LG(); if (L && typeof L[level] === "function") L[level]("REP: " + msg); } catch (e) {} }

  // A new door goes in here too. A test compares this list with what REP really uses.
  const PORTS = ["onReactions", "offReactions", "heldLog", "isLegal", "holdsWholeRoom", "heldFrom",
    "playings", "nowPlaying", "queuedSongs", "pageReactions",
    "onMessage", "offMessage", "onAwake", "offAwake", "readOwnerChannelBack", "send", "sideReserved",
    "settings", "onSettingsChange", "whoIsActive", "peopleChanged", "cardChanged",
    "onChat", "sendChat", "chatTiers", "mayCommand", "myId", "roomName",
    "serverNow", "mayAuthor", "onCaughtUp", "storeLoad", "storeSave", "prefsLoad", "prefsSave", "writerLock",
    "countriesLoad", "countriesSave", "country", "countryCodes", "rankAtLeast", "rankLabel",
    "geoMany", "geoStatus", "blockedFor", "roadTableMet", "skip", "songName",
    "strike",
    "actingAsBot", "log"];

  return { PORTS, onReactions, offReactions, heldLog, isLegal, holdsWholeRoom, heldFrom,
    playings, nowPlaying, queuedSongs, pageReactions,
    onMessage, offMessage, onAwake, offAwake, readOwnerChannelBack, send, sideReserved,
    settings, onSettingsChange, whoIsActive, peopleChanged, cardChanged,
    onChat, sendChat, chatTiers, mayCommand, myId, roomName,
    serverNow, mayAuthor, onCaughtUp, storeLoad, storeSave, prefsLoad, prefsSave, writerLock,
    countriesLoad, countriesSave, country, countryCodes, rankAtLeast, rankLabel,
    geoMany, geoStatus, blockedFor, roadTableMet, skip, songName,
    strike,
    actingAsBot, log };
})();

// --- Block-353  Rep: how the app calls REP
// Everything outside REP uses only these six. A file that is not loaded is skipped.
const Rep = (() => {
  const _p = (get) => { try { return get() || null; } catch (e) { return null; } };
  const PIECES = () => [_p(() => RepReader), _p(() => RepBot), _p(() => RepGeo)];
  function _each(f, arg) { for (const p of PIECES()) if (p && typeof p[f] === "function") { try { p[f](arg); } catch (e) {} } }
  // At every entry of a room and at every change of rank. Each part knows itself if it may run on this tab.
  function enter(ctx) { _each("enter", ctx || {}); }
  function leave(why) { _each("leave", why); }   // the one place where a room is left
  function badge(userId) {   // for the People tab: { rep, text }, or null to show nothing
    const r = _p(() => RepReader);
    if (!r || typeof r.badge !== "function") return null;
    try { return r.badge(userId) || null; } catch (e) { return null; }
  }
  function botCard() {   // the rows on the Bot card
    const b = _p(() => RepBot);
    if (!b || typeof b.card !== "function") return null;
    try { return b.card() || null; } catch (e) { return null; }
  }
  function countries() {   // for the globe on a song: { person: code }
    const r = _p(() => RepReader);
    if (!r || typeof r.countries !== "function") return {};
    try { const c = r.countries(); return (c && typeof c === "object") ? Object.assign({}, c) : {}; } catch (e) { return {}; }
  }
  function roomNote() {   // the grey line above the room settings
    const g = _p(() => RepGeo);
    if (!g || typeof g.roomNote !== "function") return null;
    try { const t = g.roomNote(); return (typeof t === "string" && t) ? t : null; } catch (e) { return null; }
  }
  return { enter, leave, badge, botCard, countries, roomNote };
})();
