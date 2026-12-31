// File-018  Reducer
// Job:      works out the room from its ordered list of events: who is in the queue, what plays, the settings and the votes.
//           It uses only Ranks and the list of song services: no clock, no network, no saved data and no chance
// Rules:    Rule-115  The time of a song is a time of the server
//           Rule-106  Change what a room accepts? New room format
// Lessons:  -
// History:  -
// Protected: every device must work out the same room. Never change what it accepts or gives without the owner

// --- Block-135  Ranks, event types and kinds of activity
// An event of a type that is not in the list is never accepted, so nobody can make work for the room with it.
const StateDeriver = (() => {

  const RANK = { OWNER: Ranks.levelOf("owner"), HIGH_STAFF: Ranks.levelOf("high-staff"), STAFF: Ranks.levelOf("staff"), VIP: Ranks.levelOf("vip"), PLAYER: Ranks.levelOf("player"), GUEST: Ranks.levelOf("guest"), UNCAT: Ranks.levelOf("uncategorized") };

  // A new branch further down needs its type here too. Without it the event works, but nobody protects it.
  const HANDLED_TYPES = [
    "ddjp.dj.join", "ddjp.dj.leave", "ddjp.dj.declare", "ddjp.dj.undeclare", "ddjp.dj.order",   // declare: add a song. undeclare: take your own song back
    "ddjp.dj.move", "ddjp.dj.remove", "ddjp.dj.strike", "ddjp.dj.reset",   // strike: take one song of someone else away
    "ddjp.dj.play", "ddjp.dj.skip", "ddjp.media.skip",   // dj.skip: by a person. media.skip: by the room, for a song that cannot play
    "ddjp.room.settings", "ddjp.dj.vote", "ddjp.dj.save", "ddjp.count.set",
    // About this one playing (pi), not about the song.
    "ddjp.play.len", "ddjp.play.blocked",
  ];

  // What a room can choose to count as being active. Which act belongs to which kind: ACTIVE_TYPES.
  const ACTIVITY_GROUPS = ["rotation", "moderation", "skip", "vote", "save", "settings"];

  // --- Block-136  Why an event was refused, in words
  // Only for people to read. Nothing is decided with these words.
  // Rules:    Rule-026  Every refusal gives its own reason
  const REFUSAL_TEXT = {
    "not-permitted":                "their rank isn't allowed to do that",
    "not-a-member":                 "they weren't in the DJ queue",
    "no-sender":                    "it had no sender",
    "no-song-key":                  "it named no song",
    "unhandled-shape":              "the room didn't recognise it",
    "target-not-a-member":          "the person it was aimed at isn't in the DJ queue",
    "vote-not-eligible":            "that vote wasn't allowed on this song",
    "unreadable-length":            "the song's length couldn't be read",
    "unknown-play-instance":        "it was about a song the room doesn't know",
    "unknown-block-reason":         "it gave a reason the room doesn't know",
    "no-block-reason":              "it didn't say why the song can't play",
    "too-early":                    "too early",
    "target-queue-empty":           "their queue was empty",
    "settings-not-self-sufficient": "the settings it sent were incomplete",
    "settings-not-an-object":       "the settings it sent couldn't be read",
    "selection-unchanged":          "nothing would have changed",
    "rank-below-min-dj":            "their rank is below the room's minimum to DJ",
    "service-not-allowed":          "songs from that service aren't allowed in this room",
    "queue-unchanged":              "the queue would not have changed",
    "queue-full":                   "the DJ queue is full",
    "order-unchanged":              "the order would not have changed",
    "nothing-playing":              "nothing was playing",
    "not-the-live-play":            "it was about a song that had already ended",
    "not-on-air":                   "that song had already ended",
    "not-in-their-queue":           "that song isn't in their queue",
    "not-in-my-queue":              "that song isn't in their own queue",
    "not-a-count":                  "the number it sent wasn't valid",
    "no-road-met":                  "not enough votes to skip yet",
    "skip-held-by-length":          "someone ranked can play it",
    "length-already-declared":      "the song's length was already set",
    "empty-selection":              "it selected nothing",
    "count-unchanged":              "the number would not have changed",
    "block-already-declared":       "that song was already reported",
    "advance-locked":               "the song can't be changed right now",
    "uncoded":                      "the room didn't record why",
  };
  function refusalText(code, detail) {
    const base = REFUSAL_TEXT[code];
    if (!base) return code ? ("refused (" + String(code).replace(/-/g, " ") + ")") : "refused";
    if (code === "too-early" && detail && typeof detail.shortBySec === "number" && detail.shortBySec > 0) {
      return "too early \u2014 " + detail.shortBySec + " s before it was allowed";
    }
    return base;
  }

  // --- Block-137  Which acts show that a person was there
  // A type that is not here never counts, whatever a room sets. Not here, because the app sends them by itself: play,
  // play.len, play.blocked, media.skip, undeclare and order. Look at what the app really sends, not at the name.
  // Rules:    Rule-076  Active means: a person did something
  const ACTIVE_TYPES = {
    "ddjp.dj.join":       "rotation",
    "ddjp.dj.declare":    "rotation",
    "ddjp.dj.leave":      "rotation",
    "ddjp.dj.move":       "moderation",
    "ddjp.dj.remove":     "moderation",
    "ddjp.dj.strike":     "moderation",
    "ddjp.dj.reset":      "moderation",
    "ddjp.dj.skip":       "skip",
    "ddjp.dj.vote":       "vote",
    "ddjp.dj.save":       "save",
    "ddjp.room.settings": "settings",
    "ddjp.count.set":     "settings",
  };
  // Sorted, just like applySettingsEvent does it. Otherwise two rooms that agree get different fingerprints.
  function _flagsOn(on) {
    const out = {};
    for (const g of ACTIVITY_GROUPS.slice().sort()) { if (on.indexOf(g) >= 0) out[g] = true; }
    return out;
  }
  function activityGroupOf(type, body) {
    const g = ACTIVE_TYPES[type];
    if (typeof g !== "string") return null;
    // A join with a song is also sent by the app, to fill up the queue. An empty join is someone who pressed Join.
    if (type === "ddjp.dj.join" && body && typeof body === "object"
        && typeof body.v === "string" && body.v) return null;
    return g;
  }

  // --- Block-138  Queue limit, turn lock and agreed length
  // History:  History-027  When lengths are tied, the longest wins

  // Only for events without a rank, in tests.
  const DEFAULT_RANK = RANK.PLAYER;

  // How many songs one person can have waiting. Everyone else asks for it here.
  const BUFFER_MAX = 2;

  const HISTORY_MAX = 5000;

  // Every next song names the one before it. So when two come at once, only the first one counts.
  function canAdvance(currentHead, claimedPrev) {
    return currentHead === claimedPrev;
  }

  // entries: [{ sec, tier }], one for each person. The highest rank that reported decides, and in it the length that
  // most people gave. A tie goes on to the next rank down. All tied? Then the longest one of the highest rank, so no song
  // is cut short. Always between minLen and maxLen. This way a lie does not help, not a short one and not a long one.
  function gateLengthSec(entries, minLenSec, maxLenSec) {
    if (!Array.isArray(entries) || !entries.length) return null;
    const valid = entries.filter((e) => e && typeof e.sec === "number" && isFinite(e.sec) && e.sec > 0);
    if (!valid.length) return null;
    const clamp = (v) => {
      let out = v;
      if (typeof minLenSec === "number" && minLenSec > 0 && out < minLenSec) out = minLenSec;
      if (typeof maxLenSec === "number" && maxLenSec > 0 && out > maxLenSec) out = maxLenSec;
      return out;
    };
    const tiers = Array.from(new Set(valid.map((e) => e.tier))).sort((a, b) => a - b);
    let strongestTied = null;
    for (const t of tiers) {
      const at = valid.filter((e) => e.tier === t).map((e) => e.sec);
      const tally = Object.create(null);
      for (const s of at) tally[s] = (tally[s] || 0) + 1;
      let top = null, topN = 0, tied = false;
      // In the order of the numbers, never in the order they came in.
      for (const k of Object.keys(tally).map(Number).sort((a, b) => a - b)) {
        const n = tally[k];
        if (n > topN) { top = k; topN = n; tied = false; }
        else if (n === topN) { tied = true; }
      }
      if (top !== null && !tied) return clamp(top);
      if (strongestTied === null) strongestTied = Object.keys(tally).map(Number).filter((k) => tally[k] === topN);
    }
    return clamp(Math.max.apply(null, strongestTied));
  }

  // Quiet time after a song. The owner wants it to be possible, but zero for now. The screens and the bot read it
  // here.
  const END_WAIT_MS = 0;

  // --- Block-139  When the room may skip, and which votes count
  // Rules:    Rule-071  Ask the same rule before you send

  // d: the reports on this playing, { len, blocked }. set: the settings it started with. There are two ways to a skip.
  // skipRoads: for a song that nobody can play. One guest or higher who reports a length closes it, because it plays there.
  // skipBlockedForSome: also when others can play it, if the room wants that.
  function skipVerdict(d, set, startedAt) {
    const gTier = Ranks.tierOf("guest"), vTier = Ranks.tierOf("vip");
    let guests = 0, vips = 0, rankedLen = false;
    if (d) {
      for (const u in d.blocked) {
        const b = d.blocked[u];
        if (!blockedReasonCounts(b.k)) continue;
        if (b.tier <= gTier) guests++;   // a lower tier number is a higher rank
        if (b.tier <= vTier) vips++;
      }
      for (const u in d.len) { if (d.len[u].tier <= gTier) { rankedLen = true; break; } }
    }
    const met = (roads) => roadTableMet(roads, guests, vips);
    const s = set || {};
    const forSome = s.skipBlockedForSome === true && met(s.skipBlockedForSomeRoads);
    const roadsMet = met(s.skipRoads);
    const forAll = roadsMet && !rankedLen;
    // Never earlier than this, whatever the length is.
    const minGate = (typeof s.minGate === "number") ? s.minGate : 8000;
    return {
      warranted: forSome || forAll,
      heldByLength: roadsMet && rankedLen && !forSome,
      guests: guests, vips: vips,
      at: (startedAt || 0) + minGate,
    };
  }

  // One road is enough, but then all of it. guests and vips: different people of that rank or higher, so a VIP is
  // in both.
  function roadTableMet(roads, guests, vips) {
    if (!Array.isArray(roads)) return false;
    for (const r of roads) if (guests >= (r.guestPlus || 0) && vips >= (r.vipPlus || 0)) return true;
    return false;
  }

  // Everyone may vote, also for their own song. A limit would come here, and that is a change of the rules.
  function voteEligible(voter, djOfSong, rank) {
    return true;
  }

  // Too late is too late, also in the last second, and nothing is put right afterwards. The one who sends asks this
  // too.
  function reactionOnAir(nowPlaying, pi) {
    return typeof pi === "string" && pi !== "" && !!nowPlaying && nowPlaying.pi === pi;
  }

  // --- Block-140  Default settings, and those of a new room
  // What counts until the owner changes it. A new value counts for later events only, and a song keeps the
  // settings that it started with. Times are in milliseconds, maxLen and minLen in seconds.
  // Rules:    Rule-049  Add new settings all at once
  function _defaultRoads() {
    return [
      { guestPlus: 5, vipPlus: 0 },
      { guestPlus: 0, vipPlus: 4 },
      { guestPlus: 3, vipPlus: 2 },
    ];
  }

  function defaultSettings() {
    return {
      // chat: the lowest rank of the main chat. bg: the link of the background picture.
      chat: "uncategorized", vis: "private", bg: null,
      // Falls back to everyone, on purpose. The strict end would give a room where only the owner can play.
      minDjRank: "uncategorized",
      // Services besides YouTube, which is always allowed. Not in the list means off.
      songServices: {},
      maxLen: 600, minLen: 10,   // a song ends after maxLen at the latest
      // The next song never comes by itself before this. It must be longer than all turns together, or the ranks do not
      // act in their order: 7 ranks x vouchJitter, and half a step more. Add a rank? Then raise this too.
      minGate: 8000,
      // The next song may come this much before the agreed length, because devices measure a little differently.
      graceMs: 1000,
      // A device waits this long with its own next song, to see if somebody was first.
      presendMs: 300,
      // How many people must report that they cannot play the song. See roadTableMet.
      skipRoads: _defaultRoads(),
      // Also skip when others can play it. Its own numbers, so an owner can be stricter here.
      skipBlockedForSome: false,
      skipBlockedForSomeRoads: _defaultRoads(),
      // What the bot may do with a song that will be blocked for someone here. Only the bot reads these five.
      botBlockedWarn: true,
      botBlockedSkip: false,
      botBlockedStrike: false,
      botBlockedFixMs: 600000,   // to choose another song, before a strike
      botBlockedRoads: _defaultRoads(),

      // One row for each rank, the owner first. See the default trust tables in Ranks.
      vouchTable: Ranks.defaultVouchTable(),
      checkpointTable: Ranks.defaultCheckpointTable(),

      // Name of a setting: the lowest rank that may ask the bot to change it.
      botDelegation: {},
      // The bot counts chat messages that it gets anyway. Nothing of it is kept.
      botPresenceChat: true,
      botAfkMs: 3600000,   // after this a person is away from the room
      botPingMs: 600000,   // to answer the bot, for a place in the queue
      // Two lists, because there are two questions. Someone away in the queue keeps others waiting, someone away in a chat
      // does not. All kinds are on at the start: count more, and you remove fewer people by mistake.
      activityQueue:    _flagsOn(ACTIVITY_GROUPS.slice()),
      botQueueChat:     true,
      activityPresence: _flagsOn(ACTIVITY_GROUPS),
      queueIdleMs: 900000,   // after this a place in the queue is lost

      // The queue and the chat Present, each with the same switches. Warn off means: removed at once when the time is
      // over.
      botQueueRemove:      true,
      botQueueWarn:        true,
      botQueueThanks:      true,
      botQueueAnnounce:    true,
      botPresenceRemove:   true,
      botPresenceWarn:     true,
      botPresencePingMs:   600000,
      botPresenceThanks:   true,
      botPresenceAnnounce: true,

      // 0 is off. Never judge a song with it here: devices remember different amounts of history, so they would not agree.
      // The bot skips a repeat, and everyone sees that skip.
      repeatCooldownMs: 0,

      // For REP and the countries of people. This file only carries them.
      repSummaryMs: 60 * 60 * 1000,
      repSelfVotes: false,
      repSelfSaves: false,
      repUnrankedCountries: true,
      // From which rank you may set your own country, and that of someone else.
      repCountryOwnRank: "guest",
      repCountryOthersRank: "high-staff",
      historySize: 5000,   // songs that song history keeps
      historySummaryEvery: 15,   // songs in one summary of the bot

      // A save point is due after this time, or after this many new events. For the owner too.
      checkpointCooldownMs: 20 * 60 * 1000,
      checkpointEvery: 40,
      // Each lower rank waits this much longer. Keep it well above a trip to the server, or two ranks save at once.
      checkpointRankOffsetMs: 5000,
      selfWitnessCheckpoint: true,   // may I save when only my own vouches cover it
      vouchJitter: 1000,   // one step of taking turns
      receiptsPerMessage: 10,   // how many vouches go along with one message
    };
  }

  // Only for new rooms. An older room falls back to the values above, and its save points were made with them.
  const NEW_ROOM_VALUES = {
    queueIdleMs: 120 * 60 * 1000, botPingMs: 1800 * 1000, botAfkMs: 120 * 60 * 1000, botPresencePingMs: 1800 * 1000,
    checkpointCooldownMs: 30 * 60 * 1000, checkpointEvery: 200, repSummaryMs: 60 * 60 * 1000,
    botDelegation: { bg: "high-staff", repeatCooldownMs: "high-staff", maxLen: "high-staff" },
  };
  function newRoomSettings() {
    // Read like every device will read it, so nothing goes out that would be refused.
    return applySettingsEvent(defaultSettings(), JSON.parse(JSON.stringify(NEW_ROOM_VALUES)));
  }

    // --- Block-141  Reasons for skips and blocked songs
    // The same words in all rooms. A room only sets how many people are needed.

    // A song that was cut short for one of these does not count as played. An unknown word is ignored: refusing the skip
    // could stop the music, and the word is only for history.
    const SKIP_REASONS = { repeat: true, region: true };
    function isSkipReason(k) {
      return typeof k === "string" && Object.prototype.hasOwnProperty.call(SKIP_REASONS, k);
    }

  // Here an unknown or missing word is refused. It goes into the save point, and there free text could be anything.
  // People only report when the song is at fault, not their own connection.
  const BLOCKED_REASONS = {
    "blocked-for-me": { counts: true },
    "not-allowed":    { counts: true },
  };
  function blockedReasonCounts(k) {
    const r = (typeof k === "string") ? BLOCKED_REASONS[k] : null;
    return !!(r && r.counts);
  }
  function isBlockedReason(k) {
    return typeof k === "string" && Object.prototype.hasOwnProperty.call(BLOCKED_REASONS, k);
  }

  // --- Block-142  Allowed values of settings
  // The settings panel reads this table too, so it only offers what the room takes. Ranks, services and kinds of
  // activity
  // come from their own list and are never typed here. scale is for the panel: 1000 means that people type seconds.
  const TIER_ENOUGH = { min: 1, max: 50 };
  const ROAD_LIST = { minItems: 1, maxItems: 8, itemMin: 0, itemMax: 200 };
  const SETTING_RANGES = {
    // Only the two lowest ranks. A higher bar looks like a small choice, but shuts most people out.
    minDjRank:            { values: Ranks.NAMES.filter((n) => n === "uncategorized" || n === "guest"),
                            scale: 1 },
    // keys is a function, so it looks when it is asked. A new service is in it at once.
    songServices:         { keys: () => _optionalServices(), flags: true, scale: 1 },
    maxLen:               { min: 10,  max: 24 * 3600, scale: 1 },
    minLen:               { min: 5,   max: 20,        scale: 1 },
    minGate:              { min: 0,   max: 60000,     scale: 1000 },
    graceMs:              { min: 0,   max: 10000,     scale: 1000 },
    presendMs:            { min: 0,   max: 5000,      scale: 1 },
    vouchJitter:          { min: 500, max: 5000,      scale: 1 },
    receiptsPerMessage:   { min: 10,  max: 50,        scale: 1 },
    checkpointCooldownMs: { min: 0,   max: 24 * 60 * 60 * 1000, scale: 60000 },
    checkpointEvery:      { min: 5,   max: 1000,      scale: 1 },
    checkpointRankOffsetMs:     { min: 0, max: 120000, scale: 1000 },
    queueIdleMs:          { min: 60000, max: 24 * 60 * 60 * 1000, scale: 60000 },   // not 0, or people are removed the moment they stop
    repeatCooldownMs:     { min: 0, max: 30 * 24 * 60 * 60 * 1000, scale: 60000 },   // 0 is off
    repSummaryMs:         { min: 10 * 60 * 1000, max: 24 * 60 * 60 * 1000, scale: 60000 },
    historySize:          { min: 500, max: 5000,      scale: 1 },
    historySummaryEvery:  { min: 5,   max: 100,       scale: 1 },
    repCountryOwnRank:    { values: Ranks.NAMES.slice(), scale: 1 },
    repCountryOthersRank: { values: Ranks.NAMES.filter((n) => n === "staff" || n === "high-staff" || n === "owner"), scale: 1 },
    activityQueue:        { keys: () => ACTIVITY_GROUPS.slice(), flags: true, scale: 1 },
    activityPresence:     { keys: () => ACTIVITY_GROUPS.slice(), flags: true, scale: 1 },
    botAfkMs:             { min: 60000, max: 24 * 60 * 60 * 1000, scale: 60000 },
    botPingMs:            { min: 15000, max: 60 * 60 * 1000,      scale: 1000 },
    botPresencePingMs:    { min: 15000, max: 60 * 60 * 1000,      scale: 1000 },
    botBlockedFixMs:      { min: 60000, max: 24 * 60 * 60 * 1000, scale: 60000 },
    // Without itself. Who may change this table could give themselves everything.
    botDelegation:        { keys: () => Object.keys(defaultSettings()).filter((k) => k !== "botDelegation"),
                            values: Ranks.NAMES, scale: 1 },
    skipRoads:            Object.assign({}, ROAD_LIST),
    skipBlockedForSomeRoads: Object.assign({}, ROAD_LIST),
    botBlockedRoads:      Object.assign({}, ROAD_LIST),
    vouchTable:           { enoughMin: TIER_ENOUGH.min, enoughMax: TIER_ENOUGH.max },
    checkpointTable:      { enoughMin: TIER_ENOUGH.min, enoughMax: TIER_ENOUGH.max },
  };

  // --- Block-143  Checks on setting values and song services
  // Rules:    Rule-137  Take and send only whole, safe numbers
  function _inRange(key, v) {
    const r = SETTING_RANGES[key];
    if (!r || !_isNumericRange(r)) return false;
    return Number.isSafeInteger(v) && v >= r.min && v <= r.max;
  }

  function _isNumericRange(r) { return !!r && typeof r.min === "number" && typeof r.max === "number"; }
  function _isValueSet(r) { return !!r && Array.isArray(r.values); }
  function _isListRange(r) {
    return !!r && typeof r.minItems === "number" && typeof r.maxItems === "number" &&
      typeof r.itemMin === "number" && typeof r.itemMax === "number";
  }
  function _isTierTable(r) { return !!r && typeof r.enoughMin === "number" && typeof r.enoughMax === "number"; }
  // Ask this before _isValueSet, because a map has values too.
  function _isMapOf(r) {
    return !!r && typeof r.keys === "function" && Array.isArray(r.values);
  }
  function _isFlagMapOf(r) {
    return !!r && typeof r.keys === "function" && r.flags === true;
  }
  // All or nothing. A flag that is missing is false, so a new one can come later. Only true and false: these go into
  // the fingerprint.
  function _isValidFlagMap(key, v) {
    const r = SETTING_RANGES[key];
    if (!_isFlagMapOf(r)) return false;
    if (!v || typeof v !== "object" || Array.isArray(v)) return false;
    const domain = r.keys();
    for (const k of Object.keys(v)) {
      if (domain.indexOf(k) < 0) return false;
      if (typeof v[k] !== "boolean") return false;
    }
    return true;
  }
  function _optionalServices() {
    try { return Songs.services().filter((x) => !x.always).map((x) => x.short); } catch (e) { return []; }
  }
  // An unknown service or a broken id does not exist for a room. Only join and declare bring songs in, so only they
  // ask.
  function serviceAllowed(songKey, settings) {
    let p = null, svc = null;
    try { p = Songs.parts(songKey); svc = p ? Songs.services().find((x) => x.short === p.service) : null; } catch (e) { svc = null; }
    if (!svc) return false;
    if (svc.always) return true;
    const on = settings && settings.songServices;
    return !!(on && typeof on === "object" && on[svc.short] === true);
  }
  function settingKindOf(key) {
    const r = SETTING_RANGES[key];
    if (_isMapOf(r)) return "map";
    if (_isFlagMapOf(r)) return "flags";
    if (_isNumericRange(r)) return "range";
    if (_isValueSet(r)) return "values";
    if (_isListRange(r)) return "list";
    if (_isTierTable(r)) return "tiers";
    return null;
  }
  function _isValidMap(key, v) {
    const r = SETTING_RANGES[key];
    if (!_isMapOf(r)) return false;
    if (!v || typeof v !== "object" || Array.isArray(v)) return false;
    const domain = r.keys();
    for (const k of Object.keys(v)) {
      if (domain.indexOf(k) < 0) return false;
      if (typeof v[k] !== "string" || r.values.indexOf(v[k]) < 0) return false;
    }
    return true;
  }
  function _roadList(key, v) {
    const R = SETTING_RANGES[key];
    if (!_isListRange(R) || !Array.isArray(v) || v.length < R.minItems || v.length > R.maxItems) return null;
    const out = [];
    for (const r of v) {
      if (!r || typeof r !== "object") return null;
      const g = r.guestPlus, p = r.vipPlus;
      const gOk = Number.isSafeInteger(g) && g >= R.itemMin && g <= R.itemMax;
      const pOk = Number.isSafeInteger(p) && p >= R.itemMin && p <= R.itemMax;
      if (!gOk || !pOk || (g === 0 && p === 0)) return null;   // a road that asks for nobody
      out.push({ guestPlus: g, vipPlus: p });
    }
    return out;
  }
  function _inValues(key, v) {
    const r = SETTING_RANGES[key];
    if (!_isValueSet(r)) return false;
    return typeof v === "string" && r.values.indexOf(v) >= 0;
  }

  // --- Block-144  What an event may carry
  // Too long is refused, never cut: a cut id is another song. The queue goes into every save point, so it must stay
  // small.
  // These are no settings, so never offer them in the panel. Is it a real song? That is for core/songs.js.
  const EVENT_LIMITS = {
    songIdMaxLength:  64,
    songUrlMaxLength: 512,
    countMin:         0,
  };
  function eventLimits() { return Object.assign({}, EVENT_LIMITS); }
  const MAX_ID = EVENT_LIMITS.songIdMaxLength;
  const MAX_URL = EVENT_LIMITS.songUrlMaxLength;
  function songOf(c) {
    if (!c || typeof c.v !== "string" || !c.v || c.v.length > MAX_ID) return null;
    const u = (typeof c.u === "string" && c.u && c.u.length <= MAX_URL) ? c.u : null;
    return { songKey: c.v, songLink: u };
  }

  // The rank of the channel that the event came in on.
  function rankOf(ev) {
    return typeof ev.senderRank === "number" ? ev.senderRank : DEFAULT_RANK;
  }

  // --- Block-145  Work out the room: the start
  // seed is a save point to go on from. That must give the same room as starting at the first event. Only history
  // then starts empty. The seed is copied and never changed.
  // Rules:    Rule-114  Save only what the next event needs
  //           Rule-026  Every refusal gives its own reason
  //           Rule-043  Use Object.create(null) for names from others
  // Lessons:  Lesson-011  A refused event changed the save points
  function _deriveFull(orderedEvents, seed) {
    // Matrix writes event_id, the app eventId. With only one of them, nothing is accepted any more and no error shows
    // it.
    const _idOf = (ev) => (ev && (ev.eventId || ev.event_id)) || null;
    const _rejected = Object.create(null);
    const _refusals = Object.create(null);
    // What does not come through here counts as accepted. Reasons stay beside the state, never in it or in the seed.
    function _rej(ev, code, detail) {
      const id = _idOf(ev);
      if (!id) return;
      _rejected[String(id)] = true;
      _refusals[String(id)] = { code: (typeof code === "string" && code) ? code : "uncoded",
                                detail: (detail && typeof detail === "object") ? detail : null };
    }
    // { user: { pending: songs, orderKey: place in the queue } }
    const members = Object.create(null);
    let nowPlaying = null;
    // Goes up when someone gets a place at the back of the queue. It is in the seed: started at zero again, a newcomer
    // would come first.
    let tick = 0;
    const history = [];
    // How each playing ended: "dj" by a person, "media" by the room, false when it ran out. endedBy is the word of the
    // skip. Only to show, so not in the seed.
    const cutShortBy = Object.create(null);
    const endedBy = Object.create(null);
    let _endedCount = 0;
    function _noteEnded(pi, kind, reason) {
      if (!Object.prototype.hasOwnProperty.call(cutShortBy, pi)) _endedCount++;
      cutShortBy[pi] = kind;
      endedBy[pi] = (typeof reason === "string" && reason) ? reason : null;
      if (_endedCount > HISTORY_MAX) { for (const k in cutShortBy) { delete cutShortBy[k]; delete endedBy[k]; _endedCount--; break; } }   // the oldest goes
    }
    const piToVid = Object.create(null);
    const piToDj = Object.create(null);
    let settings = defaultSettings();
    // The event that the settings came from, so that others can check them.
    let settingsFrom = null;
    // The reports on the song on air: { pi, len: { user: { sec, tier } }, blocked: { user: { tier, k } } }.
    // Only those that came before the event that is judged now, or a late report could change the past.
    let decl = null;
    function _freshDecl(pi) { return { pi: pi, len: Object.create(null), blocked: Object.create(null) }; }

    if (seed && typeof seed === "object") {
      if (typeof seed.settingsFrom === "string" || seed.settingsFrom === null) settingsFrom = seed.settingsFrom;
      if (seed.members && typeof seed.members === "object") {
        for (const u in seed.members) {
          const m = seed.members[u];
          if (!m) continue;
          const pending = Array.isArray(m.pending) ? m.pending.map((s) => ({ songKey: s.songKey, songLink: s.songLink != null ? s.songLink : null })) : [];
          members[u] = { pending: pending, orderKey: typeof m.orderKey === "number" ? m.orderKey : 0 };
        }
      }
      if (seed.settings && typeof seed.settings === "object") settings = Object.assign(defaultSettings(), seed.settings);
      if (typeof seed.tick === "number") tick = seed.tick;
      if (seed.nowPlaying && typeof seed.nowPlaying === "object") {
        const n = seed.nowPlaying;
        nowPlaying = {
          dj: n.dj, pi: n.pi, startedAt: typeof n.startedAt === "number" ? n.startedAt : 0,
          song: n.song ? { songKey: n.song.songKey, songLink: n.song.songLink != null ? n.song.songLink : null } : null,
          settings: n.settings ? Object.assign({}, n.settings) : Object.assign({}, settings),
          settingsFrom: n.settingsFrom != null ? n.settingsFrom : null,
        };
        if (n.pi && nowPlaying.song && nowPlaying.song.songKey) piToVid[n.pi] = nowPlaying.song.songKey;
        if (n.pi && nowPlaying.dj) piToDj[n.pi] = nowPlaying.dj;
        decl = _freshDecl(n.pi);
        const sd = seed.liveDecl;
        if (sd && typeof sd === "object" && sd.pi === n.pi) {
          if (sd.len && typeof sd.len === "object") {
            for (const u in sd.len) {
              const r = sd.len[u];
              if (r && typeof r.sec === "number" && typeof r.tier === "number") decl.len[u] = { sec: r.sec, tier: r.tier };
            }
          }
          if (sd.blocked && typeof sd.blocked === "object") {
            for (const u in sd.blocked) {
              const b = sd.blocked[u];
              if (!b || typeof b !== "object" || typeof b.tier !== "number") continue;
              decl.blocked[u] = { tier: b.tier, k: (typeof b.k === "string") ? b.k : null };
            }
          }
        }
      }
    }

    function pushHistory(np) {
      if (!np || !np.song || !np.song.songKey) return;
      history.push({ songKey: np.song.songKey, dj: np.dj, at: np.startedAt || 0, pi: np.pi });
      if (history.length > HISTORY_MAX) history.shift();
    }

    function pushSong(m, s) {
      if (!s) return;
      if (m.pending.length >= BUFFER_MAX) return;
      const wasEmpty = m.pending.length === 0;
      m.pending.push(s);
      if (wasEmpty) m.orderKey = ++tick;   // the first song: a place at the back
    }

    function visible() {
      const ids = [];
      for (const u in members) if (members[u].pending.length > 0) ids.push(u);
      ids.sort((a, b) => members[a].orderKey - members[b].orderKey);
      return ids;
    }

    // For each playing, not for each song: when a song comes again, it starts at zero.
    const _cnt = Object.create(null);
    function _bucket(vid) {
      if (!_cnt[vid]) _cnt[vid] = { v: { base: 0, set: false, users: new Set() }, s: { base: 0, set: false, users: new Set() } };
      return _cnt[vid];
    }
    if (seed && seed.ledger && seed.ledger.counts && typeof seed.ledger.counts === "object") {
      for (const vid in seed.ledger.counts) {
        const src = seed.ledger.counts[vid]; if (!src) continue;
        const b = _bucket(vid);
        if (src.v) { b.v.base = src.v.base || 0; b.v.set = !!src.v.set; b.v.users = new Set(Array.isArray(src.v.users) ? src.v.users : []); }
        if (src.s) { b.s.base = src.s.base || 0; b.s.set = !!src.s.set; b.s.users = new Set(Array.isArray(src.s.users) ? src.s.users : []); }
      }
    }

    const list = Array.isArray(orderedEvents) ? orderedEvents : [];

    // --- Block-146  Work out the room: queue events
    // Remove, strike and move work on everyone, also on a higher rank. It takes a place in the queue, not a rank.
    // Rules:    Rule-061  Accept what changes the room, refuse the rest
    for (const ev of list) {
      if (!ev || typeof ev.type !== "string") { _rej(ev, "unhandled-shape"); continue; }
      const c = ev.content || {};
      const user = ev.sender || (c.sender ? c.sender : null);
      const rank = rankOf(ev);

      if (ev.type === "ddjp.dj.join") {
        // The bar of this moment. Raise it later, and nobody who is in has to go.
        if (!user || !Ranks.atLeast(rank, settings.minDjRank)) { _rej(ev, "rank-below-min-dj"); continue; }
        { const _s = songOf(c); if (_s && !serviceAllowed(_s.songKey, settings)) { _rej(ev, "service-not-allowed"); continue; } }
        const _joining = !members[user];
        if (_joining) members[user] = { pending: [], orderKey: 0 };
        const _hadSongs = members[user].pending.length;
        pushSong(members[user], songOf(c));
        if (!_joining && members[user].pending.length === _hadSongs) { _rej(ev, "queue-full"); continue; }

      } else if (ev.type === "ddjp.dj.declare") {
        if (!user) { _rej(ev, "no-sender"); continue; }
        const m = members[user];
        if (!m) { _rej(ev, "not-a-member"); continue; }
        { const _s = songOf(c); if (_s && !serviceAllowed(_s.songKey, settings)) { _rej(ev, "service-not-allowed"); continue; } }
        const _before = m.pending.length;
        pushSong(m, songOf(c));
        if (m.pending.length === _before) { _rej(ev, "queue-unchanged"); continue; }

      } else if (ev.type === "ddjp.dj.leave") {
        if (!user || !members[user]) { _rej(ev, "not-a-member"); continue; }
        delete members[user];

      } else if (ev.type === "ddjp.dj.remove") {
        const target = c.x;
        if (!target || !members[target]) { _rej(ev, "target-not-a-member"); continue; }
        if (!Ranks.permits(rank, "dj.remove")) { _rej(ev, "not-permitted"); continue; }
        delete members[target];

      } else if (ev.type === "ddjp.dj.strike") {
        if (!Ranks.permits(rank, "dj.strike")) { _rej(ev, "not-permitted"); continue; }
        const target = c.x;
        if (!target || !members[target]) { _rej(ev, "target-not-a-member"); continue; }
        const vid = c.v;
        if (typeof vid !== "string" || !vid) { _rej(ev, "no-song-key"); continue; }
        const idx = members[target].pending.findIndex(s => s.songKey === vid);
        if (idx < 0) { _rej(ev, "not-in-their-queue"); continue; }
        members[target].pending.splice(idx, 1);
        // No songs left: out of the queue.
        if (members[target].pending.length === 0) delete members[target];

      } else if (ev.type === "ddjp.dj.move") {
        if (!Ranks.permits(rank, "dj.move")) { _rej(ev, "not-permitted"); continue; }
        const x = c.x;
        if (!x || !members[x] || members[x].pending.length === 0) { _rej(ev, "target-queue-empty"); continue; }
        // Do not sort everyone here. With many moves in a row that froze every device. Look for the neighbours once, and
        // take
        // a number in between.
        const _keyBefore = members[x].orderKey;
        // To the front.
        if (!c.after) {
          let minK = null;
          for (const u in members) { if (u === x || members[u].pending.length === 0) continue; const k = members[u].orderKey; if (minK === null || k < minK) minK = k; }
          members[x].orderKey = (minK === null) ? 0 : minK - 1;
        } else if (!members[c.after] || members[c.after].pending.length === 0) {
          // The neighbour is not in the queue: to the back.
          let maxK = null;
          for (const u in members) { if (u === x || members[u].pending.length === 0) continue; const k = members[u].orderKey; if (maxK === null || k > maxK) maxK = k; }
          members[x].orderKey = (maxK === null) ? 0 : maxK + 1;
        } else {
          const afterK = members[c.after].orderKey;
          let nextK = null;
          for (const u in members) {
            if (u === x || members[u].pending.length === 0) continue;
            const k = members[u].orderKey;
            if (k > afterK && (nextK === null || k < nextK)) nextK = k;
          }
          if (nextK === null) members[x].orderKey = afterK + 1;
          else if (nextK - afterK > 1) members[x].orderKey = Math.floor((afterK + nextK) / 2);
          else {
            // No number free in between: give everyone a new one, once.
            const ids = [];
            for (const u in members) if (members[u].pending.length > 0 && u !== x) ids.push(u);
            ids.sort((a, b) => members[a].orderKey - members[b].orderKey);
            const pos = ids.indexOf(c.after);
            const seq = ids.slice(0, pos + 1).concat([x], ids.slice(pos + 1));
            let kk = 0; for (const u of seq) members[u].orderKey = kk++;
          }
        }

        if (members[x].orderKey === _keyBefore) { _rej(ev, "order-unchanged"); continue; }

      } else if (ev.type === "ddjp.dj.reset") {
        if (!Ranks.permits(rank, "dj.reset")) { _rej(ev, "not-permitted"); continue; }
        for (const u in members) delete members[u];
        nowPlaying = null;

      } else if (ev.type === "ddjp.dj.order") {
        if (!user) { _rej(ev, "no-sender"); continue; }
        const m = members[user];
        if (!m) { _rej(ev, "not-a-member"); continue; }
        // The songs in the order you want. Those you do not name come after them.
        const want = Array.isArray(c.o) ? c.o : null;
        if (!want || want.length === 0) { _rej(ev, "empty-selection"); continue; }
        const pool = m.pending.slice();
        const reordered = [];
        for (const vid of want) {
          const idx = pool.findIndex(s => s.songKey === vid);
          if (idx >= 0) reordered.push(pool.splice(idx, 1)[0]);
        }
        for (const s of pool) reordered.push(s);
        let _same = reordered.length === m.pending.length;
        if (_same) for (let i = 0; i < reordered.length; i++) {
          if (reordered[i].songKey !== m.pending[i].songKey) { _same = false; break; }
        }
        if (_same) { _rej(ev, "selection-unchanged"); continue; }
        m.pending = reordered;

      } else if (ev.type === "ddjp.dj.undeclare") {
        if (!user) { _rej(ev, "no-sender"); continue; }
        const m = members[user];
        if (!m) { _rej(ev, "not-a-member"); continue; }
        const vid = c.v;
        if (typeof vid !== "string" || !vid) { _rej(ev, "no-song-key"); continue; }
        const idx = m.pending.findIndex(s => s.songKey === vid);
        if (idx < 0) { _rej(ev, "not-in-my-queue"); continue; }
        m.pending.splice(idx, 1);
        if (m.pending.length === 0) delete members[user];

      // --- Block-147  Work out the room: song reports and settings
      // A report counts for the song on air at that place, once for each person. It stays accepted when the song is over:
      // who works out the room again needs it to judge the end of that song.
      // Rules:    Rule-121  Take a settings event whole or not at all
      //           Rule-137  Take and send only whole, safe numbers
      } else if (ev.type === "ddjp.play.len" || ev.type === "ddjp.play.blocked") {
        const cc = ev.content || {};
        const who = ev.sender || null;
        if (!who) { _rej(ev, "no-sender"); continue; }
        if (!nowPlaying || !nowPlaying.pi) { _rej(ev, "nothing-playing"); continue; }
        if (cc.pi !== nowPlaying.pi) { _rej(ev, "not-the-live-play"); continue; }
        if (!decl || decl.pi !== nowPlaying.pi) decl = _freshDecl(nowPlaying.pi);
        const dTier = Ranks.tierOf(rank);
        if (ev.type === "ddjp.play.len") {
          const sec = (Number.isSafeInteger(cc.sec) && cc.sec > 0) ? cc.sec : null;
          if (sec === null) { _rej(ev, "unreadable-length"); continue; }
          if (decl.len[who]) { _rej(ev, "length-already-declared"); continue; }
          decl.len[who] = { sec: sec, tier: dTier };
        } else {
          if (cc.k === undefined || cc.k === null) { _rej(ev, "no-block-reason"); continue; }
          if (!isBlockedReason(cc.k)) { _rej(ev, "unknown-block-reason"); continue; }
          if (decl.blocked[who] !== undefined) { _rej(ev, "block-already-declared"); continue; }
          decl.blocked[who] = { tier: dTier, k: cc.k };
        }

      } else if (ev.type === "ddjp.room.settings") {
        if (!Ranks.permits(rank, "room.settings")) { _rej(ev, "not-permitted"); continue; }
        const s = c.s;
        if (!s || typeof s !== "object") { _rej(ev, "settings-not-an-object"); continue; }
        const _merged = applySettingsEvent(settings, s);
        // Alone, on top of the defaults, it must give the same settings. Others check a save point with only this event,
        // and
        // would think that someone cheated. The owner does not hear of the refusal.
        if (_canonSettings(applySettingsEvent(defaultSettings(), s)) !== _canonSettings(_merged)) {
          _rej(ev, "settings-not-self-sufficient"); continue;
        }
        settingsFrom = ev.eventId || null;
        settings = _merged;

      // --- Block-148  Work out the room: play and skip
      // Everyone may send the next song, but not too early. A person may skip at any time: their own song, or with the rank
      // for it. A skip by the room needs no rank, but enough reports.
      // Rules:    Rule-071  Ask the same rule before you send
      } else if (ev.type === "ddjp.dj.play" || ev.type === "ddjp.dj.skip" || ev.type === "ddjp.media.skip") {
        const prev = c.p ? c.p : null;
        const cur = nowPlaying ? nowPlaying.pi : null;
        if (!canAdvance(cur, prev)) { _rej(ev, "advance-locked"); continue; }
        // After the lock, so that a skip that came too late keeps that reason. A skip by the room can still pass here. Bot
        // rooms do the same, so never change only one of them.
        if (ev.type === "ddjp.dj.skip" && !nowPlaying) { _rej(ev, "nothing-playing"); continue; }
        const isSkip = ev.type === "ddjp.dj.skip" || ev.type === "ddjp.media.skip";
        const manualSkip = ev.type === "ddjp.dj.skip";
        if (nowPlaying && !manualSkip) {
          const set = nowPlaying.settings || settings;
          const started = nowPlaying.startedAt || 0;
          const nowTs = (typeof ev.ts === "number") ? ev.ts : 0;   // the time the server gave it, never the time now
          const minGate = (typeof set.minGate === "number") ? set.minGate : 8000;
          const grace = (typeof set.graceMs === "number") ? set.graceMs : 1000;
          const maxLenGate = (typeof set.maxLen === "number") ? set.maxLen : 0;
          const minLenGate = (typeof set.minLen === "number") ? set.minLen : 0;
          const gEntries = [];
          if (decl && decl.pi === nowPlaying.pi) {
            for (const u in decl.len) gEntries.push({ sec: decl.len[u].sec, tier: decl.len[u].tier });
          }
          const gl = gateLengthSec(gEntries, minLenGate, maxLenGate);
          const lenFloor = gl ? (started + gl * 1000 - grace) : 0;
          const gate = (ev.type === "ddjp.media.skip")
            ? skipVerdict((decl && decl.pi === nowPlaying.pi) ? decl : null, set, started).at
            : Math.max(started + minGate, lenFloor);
          if (started > 0 && nowTs > 0 && nowTs < gate) {
        _rej(ev, "too-early", { earliestAt: gate, atTs: nowTs, shortBySec: Math.round((gate - nowTs) / 1000) });
        continue;
      }

        }
        if (ev.type === "ddjp.media.skip" && nowPlaying) {
          const setR = nowPlaying.settings || settings;
          const roads = Array.isArray(setR.skipRoads) ? setR.skipRoads : [];
          const someRoads = Array.isArray(setR.skipBlockedForSomeRoads) ? setR.skipBlockedForSomeRoads : [];
          const sv = skipVerdict((decl && decl.pi === nowPlaying.pi) ? decl : null, setR, nowPlaying.startedAt || 0);
          // Its own reason. "no-road-met" would not be true here.
          if (!sv.warranted && sv.heldByLength) {
            _rej(ev, "skip-held-by-length", { roads: roads.slice(), guests: sv.guests, vips: sv.vips });
            continue;
          }
          if (!sv.warranted) {
            _rej(ev, "no-road-met", { roads: roads.slice(), forSome: setR.skipBlockedForSome === true, forSomeRoads: someRoads.slice(), guests: sv.guests, vips: sv.vips });
            continue;
          }
        }
        if (manualSkip && nowPlaying && user !== nowPlaying.dj && !Ranks.permits(rank, "dj.skip.others")) { _rej(ev, "not-permitted"); continue; }
        const order = visible();
        // First mark the song that ends, then look for the next one. A skip that empties the room has to mark it too.
        if (isSkip && nowPlaying && nowPlaying.pi && isSkipReason(c.k)) {
          for (let hi = history.length - 1; hi >= 0; hi--) {
            if (history[hi] && history[hi].pi === nowPlaying.pi) { history[hi].endedBy = c.k; break; }   // found by its playing, not because it is the last one
          }
        }
        if (nowPlaying && nowPlaying.pi) _noteEnded(nowPlaying.pi, manualSkip ? "dj" : (isSkip ? "media" : false), (isSkip && isSkipReason(c.k)) ? c.k : null);
        const head = order.length > 0 ? order[0] : null;
        // No _rej here! The music stops, so the room did change. If this event gets lost, nobody can see it: the next song
        // names no song before it, just like in a new room. So others must be able to vouch for it.
        if (!head) { nowPlaying = null; continue; }
        // The event does not name the song. It is what the first person in the queue has waiting.
        const song = members[head].pending.shift();
        // The rules for this song until it ends. A flat copy is enough, because settings are only replaced whole.
        const settingsAtStart = Object.assign({}, settings);
        nowPlaying = { dj: head, song: song, pi: ev.eventId, startedAt: ev.ts ? ev.ts : 0,
                       settings: settingsAtStart, settingsFrom: settingsFrom };
        decl = _freshDecl(ev.eventId);   // the reports on the old song are not needed any more
        if (song && song.songKey && ev.eventId) piToVid[ev.eventId] = song.songKey;
        if (ev.eventId) piToDj[ev.eventId] = head;
        pushHistory(nowPlaying);
        if (members[head].pending.length === 0) {
          delete members[head];   // no songs left: out of the queue
        } else {
          members[head].orderKey = ++tick;   // still a song: to the back
        }

      // --- Block-149  Work out the room: votes, saves and counts
      // One vote and one save for each person. A count that the owner sets replaces them all, and new votes come on top.
      } else if (ev.type === "ddjp.dj.vote" || ev.type === "ddjp.dj.save") {
        const pi = c.p;
        if (!user || typeof pi !== "string" || !piToVid[pi]) { _rej(ev, "unknown-play-instance"); continue; }
        if (!reactionOnAir(nowPlaying, pi)) { _rej(ev, "not-on-air"); continue; }
        if (!voteEligible(user, piToDj[pi] || null, rank)) { _rej(ev, "vote-not-eligible"); continue; }
        _bucket(pi)[ev.type === "ddjp.dj.vote" ? "v" : "s"].users.add(user);
      } else if (ev.type === "ddjp.count.set") {
        if (!Ranks.permits(rank, "count.set")) { _rej(ev, "not-permitted"); continue; }
        const vid = c.id;   // a playing, not a song
        const kind = c.k === "vote" ? "v" : (c.k === "save" ? "s" : null);
        if (typeof vid !== "string" || !vid || !kind) { _rej(ev, "no-song-key"); continue; }
        const n = (typeof c.n === "number" && isFinite(c.n) && c.n >= EVENT_LIMITS.countMin && Math.floor(c.n) === c.n) ? c.n : null;
        if (n === null) { _rej(ev, "not-a-count"); continue; }
        if (!piToVid[vid]) { _rej(ev, "unknown-play-instance"); continue; }
        if (!reactionOnAir(nowPlaying, vid)) { _rej(ev, "not-on-air"); continue; }
        const b = _bucket(vid)[kind];
        if (b.set && b.base === n && b.users.size === 0) { _rej(ev, "count-unchanged"); continue; }
        b.base = n; b.set = true; b.users = new Set();
      }
    }

    const counts = Object.create(null);
    for (const vid in _cnt) {
      const c = _cnt[vid];
      // Not on the rows of history. Want them there? Look them up with the pi of the row.
      counts[vid] = {
        votes: c.v.base + c.v.users.size,
        saves: c.s.base + c.s.users.size,
        votesAdjusted: c.v.set,
        savesAdjusted: c.s.set,
      };
    }

    // --- Block-150  Work out the room: what comes out
    const rotation = visible().map(u => ({ user: u, pending: members[u].pending.slice() }));

    // Only a help for who wants to send the next song. The real answer comes when that event is judged.
    let advance = null;
    if (nowPlaying && nowPlaying.pi) {
      const pi = nowPlaying.pi;
      const live = (decl && decl.pi === pi) ? decl : _freshDecl(pi);

      const lenList = [];
      for (const u in live.len) lenList.push(live.len[u]);
      let gateLen = null, displayLen = null;
      if (lenList.length) {
        const maxLenSec = (nowPlaying.settings && typeof nowPlaying.settings.maxLen === "number")
          ? nowPlaying.settings.maxLen : (typeof settings.maxLen === "number" ? settings.maxLen : 0);
        const minLenSec = (nowPlaying.settings && typeof nowPlaying.settings.minLen === "number")
          ? nowPlaying.settings.minLen : (typeof settings.minLen === "number" ? settings.minLen : 0);
        gateLen = gateLengthSec(lenList, minLenSec, maxLenSec);
        displayLen = gateLen;
      }

      const started = nowPlaying.startedAt || 0;
      const set = nowPlaying.settings || settings;
      const sv = skipVerdict(live, set, started);
      const minGate = (typeof set.minGate === "number") ? set.minGate : 8000;
      const grace = (typeof set.graceMs === "number") ? set.graceMs : 1000;
      const maxLen = (typeof set.maxLen === "number") ? set.maxLen : 600;
      const lenFloor = gateLen ? (started + gateLen * 1000 - grace) : 0;
      advance = {
        pi: pi,
        startedAt: started,
        gateLenSec: gateLen,
        displayLenSec: displayLen,
        earliestAt: Math.max(started + minGate, lenFloor),   // for the next song
        endsAt: gateLen ? started + gateLen * 1000 + END_WAIT_MS : null,   // the end of the song. No length known: then ceilingAt
        ceilingAt: started + maxLen * 1000,
        blockedGuestPlus: sv.guests,
        blockedVipPlus: sv.vips,
        skipWarranted: sv.warranted,   // can become false again, when someone with a rank reports a length
        skipAt: sv.at,   // for a skip by the room
      };
    }

    // The seed. Change its shape, and the fingerprint of every save point changes.
    const seedOut = {
      members: (() => { const o = {}; for (const u in members) o[u] = { pending: members[u].pending.map((s) => ({ songKey: s.songKey, songLink: s.songLink != null ? s.songLink : null })), orderKey: members[u].orderKey }; return o; })(),
      settings: Object.assign({}, settings),
      settingsFrom: settingsFrom,
      tick: tick,
      nowPlaying: nowPlaying ? {
        dj: nowPlaying.dj, pi: nowPlaying.pi, startedAt: nowPlaying.startedAt,
        song: nowPlaying.song ? { songKey: nowPlaying.song.songKey, songLink: nowPlaying.song.songLink != null ? nowPlaying.song.songLink : null } : null,
        settings: nowPlaying.settings ? Object.assign({}, nowPlaying.settings) : null,
        settingsFrom: nowPlaying.settingsFrom != null ? nowPlaying.settingsFrom : null,
      } : null,
      liveDecl: (nowPlaying && nowPlaying.pi && decl && decl.pi === nowPlaying.pi) ? (() => {
        const L = {}, B = {};
        for (const u in decl.len) L[u] = { sec: decl.len[u].sec, tier: decl.len[u].tier };
        for (const u in decl.blocked) B[u] = { tier: decl.blocked[u].tier, k: decl.blocked[u].k };
        return { pi: decl.pi, len: L, blocked: B };
      })() : null,
      // Only for the song on air. Nobody can vote for older ones, and the save point stays small. With the names, so that
      // nobody counts twice.
      ledger: {
        counts: (() => {
          const o = {};
          const live = (nowPlaying && nowPlaying.pi) ? nowPlaying.pi : null;
          const c = live ? _cnt[live] : null;
          if (c) {
            o[live] = {
              v: { base: c.v.base, set: c.v.set, users: Array.from(c.v.users) },
              s: { base: c.s.base, set: c.s.set, users: Array.from(c.s.users) },
            };
          }
          return o;
        })(),
      },
    };
    // Accepted: a type we know, and not refused.
    const acceptedIds = [];
    for (const ev of list) {
      const id = _idOf(ev);
      if (!id) continue;
      if (HANDLED_TYPES.indexOf(ev.type) < 0) continue;
      if (_rejected[String(id)]) continue;
      acceptedIds.push(String(id));
    }
    return { state: { nowPlaying, rotation, settings, history, counts, advance, cutShortBy, endedBy }, seed: seedOut,
             accepted: acceptedIds, refusals: _refusals };
  }

  // --- Block-151  Ways to ask
  // Need more than one of them? deriveBoth does the work only once.
  function derive(orderedEvents, seed) { return _deriveFull(orderedEvents, seed).state; }

  function deriveAccepted(orderedEvents, seed) { return _deriveFull(orderedEvents, seed).accepted; }
  function deriveRefusals(orderedEvents, seed) { return _deriveFull(orderedEvents, seed).refusals; }
  function deriveBoth(orderedEvents, seed) {
    const r = _deriveFull(orderedEvents, seed);
    return { state: r.state, accepted: r.accepted, refusals: r.refusals };
  }

  // --- Block-152  Read a settings event
  // Puts the settings of one event (s) on top of base. A wrong or missing value keeps the old one. It does not look
  // at the
  // rank of the sender.
  // Rules:    Rule-121  Take a settings event whole or not at all
  //           Rule-137  Take and send only whole, safe numbers
  function applySettingsEvent(base, s) {
    const settings = Object.assign({}, (base && typeof base === "object") ? base : defaultSettings());
    if (!s || typeof s !== "object") return settings;
    if (s.chat === "uncategorized" || s.chat === "guest" || s.chat === "staff") settings.chat = s.chat;
    if (s.vis === "public" || s.vis === "private") settings.vis = s.vis;
    if (_inValues("minDjRank", s.minDjRank)) settings.minDjRank = s.minDjRank;
    // Any text the owner typed. The app looks at the link again before it loads something.
    if (typeof s.bg === "string") settings.bg = s.bg ? s.bg : null;
    else if (s.bg === null) settings.bg = null;
    {
      // These two belong together: both change, or none.
      let _minLen = settings.minLen, _maxLen = settings.maxLen;
      if (_inRange("minLen", s.minLen)) {
        _minLen = s.minLen;
      }
      if (_inRange("maxLen", s.maxLen)) {
        _maxLen = s.maxLen;
      }
      if (_maxLen >= _minLen) { settings.minLen = _minLen; settings.maxLen = _maxLen; }
    }
    {
      // Together too. minGate must stay longer than all turns together.
      let _minGate = settings.minGate, _jitter = settings.vouchJitter;
      if (_inRange("minGate", s.minGate)) _minGate = s.minGate;
      if (_inRange("vouchJitter", s.vouchJitter)) _jitter = s.vouchJitter;
      const ladderMs = (Ranks.LADDER.length * _jitter) + Math.floor(_jitter / 2);
      if (_minGate >= ladderMs) { settings.minGate = _minGate; settings.vouchJitter = _jitter; }
    }
    if (_inRange("graceMs", s.graceMs)) {
      settings.graceMs = s.graceMs;
    }
    if (_inRange("presendMs", s.presendMs)) {
      settings.presendMs = s.presendMs;
    }
    const roads = _roadList("skipRoads", s.skipRoads);
    if (roads) settings.skipRoads = roads;
    const someRoads = _roadList("skipBlockedForSomeRoads", s.skipBlockedForSomeRoads);
    if (someRoads) settings.skipBlockedForSomeRoads = someRoads;
    if (typeof s.skipBlockedForSome === "boolean") settings.skipBlockedForSome = s.skipBlockedForSome;
    const botRoads = _roadList("botBlockedRoads", s.botBlockedRoads);
    if (botRoads) settings.botBlockedRoads = botRoads;
    if (typeof s.botBlockedWarn === "boolean") settings.botBlockedWarn = s.botBlockedWarn;
    if (typeof s.botBlockedSkip === "boolean") settings.botBlockedSkip = s.botBlockedSkip;
    if (typeof s.botBlockedStrike === "boolean") settings.botBlockedStrike = s.botBlockedStrike;
    if (_inRange("botBlockedFixMs", s.botBlockedFixMs)) settings.botBlockedFixMs = s.botBlockedFixMs;
    if (_inRange("receiptsPerMessage", s.receiptsPerMessage)) {
      settings.receiptsPerMessage = s.receiptsPerMessage;
    }
    if (_inRange("checkpointCooldownMs", s.checkpointCooldownMs)) {
      settings.checkpointCooldownMs = s.checkpointCooldownMs;
    }
    if (_inRange("checkpointEvery", s.checkpointEvery)) {
      settings.checkpointEvery = s.checkpointEvery;
    }
    if (_inRange("checkpointRankOffsetMs", s.checkpointRankOffsetMs)) {
      settings.checkpointRankOffsetMs = s.checkpointRankOffsetMs;
    }
    if (typeof s.selfWitnessCheckpoint === "boolean") {
      settings.selfWitnessCheckpoint = s.selfWitnessCheckpoint;
    }
    // Seven rows or nothing. Never fill up a short table: that once made people without a rank count.
    function _rows(v, withAlways) {
      if (!Array.isArray(v)) return null;
      if (v.length !== Ranks.TIER_COUNT) return null;
      const out = [];
      for (const row of v) {
        if (!row || typeof row !== "object") return null;
        const e = row.enough;
        const okEnough = (e === null) || (Number.isSafeInteger(e) && e >= TIER_ENOUGH.min && e <= TIER_ENOUGH.max);
        if (!okEnough) return null;
        const r = { enough: e };
        if (withAlways) r.always = (row.always === true);
        out.push(r);
      }
      return out;
    }
    // Sorted, so that two rooms that agree get the same fingerprint.
    function _delegationMap(v) {
      if (!_isValidMap("botDelegation", v)) return null;
      const out = {};
      for (const k of Object.keys(v).sort()) out[k] = v[k];
      return out;
    }
    const vt = _rows(s.vouchTable, true);
    if (vt) settings.vouchTable = vt;
    const ct = _rows(s.checkpointTable, false);
    if (ct) settings.checkpointTable = ct;

    if (typeof s.botPresenceChat === "boolean") settings.botPresenceChat = s.botPresenceChat;
    if (typeof s.botQueueChat === "boolean") settings.botQueueChat = s.botQueueChat;
    for (const k of ["botQueueRemove", "botQueueWarn", "botQueueThanks", "botQueueAnnounce",
                     "botPresenceRemove", "botPresenceWarn", "botPresenceThanks", "botPresenceAnnounce"]) {
      if (typeof s[k] === "boolean") settings[k] = s[k];
    }
    if (_inRange("botAfkMs", s.botAfkMs)) settings.botAfkMs = s.botAfkMs;
    if (_inRange("botPingMs", s.botPingMs)) settings.botPingMs = s.botPingMs;
    if (_inRange("botPresencePingMs", s.botPresencePingMs)) settings.botPresencePingMs = s.botPresencePingMs;
    if (_inRange("queueIdleMs", s.queueIdleMs)) settings.queueIdleMs = s.queueIdleMs;
    if (_inRange("repeatCooldownMs", s.repeatCooldownMs)) settings.repeatCooldownMs = s.repeatCooldownMs;
    if (_inRange("repSummaryMs", s.repSummaryMs)) settings.repSummaryMs = s.repSummaryMs;
    if (typeof s.repSelfVotes === "boolean") settings.repSelfVotes = s.repSelfVotes;
    if (typeof s.repSelfSaves === "boolean") settings.repSelfSaves = s.repSelfSaves;
    if (_inRange("historySize", s.historySize)) settings.historySize = s.historySize;
    if (_inRange("historySummaryEvery", s.historySummaryEvery)) settings.historySummaryEvery = s.historySummaryEvery;
    if (typeof s.repUnrankedCountries === "boolean") settings.repUnrankedCountries = s.repUnrankedCountries;
    if (_inValues("repCountryOwnRank", s.repCountryOwnRank)) settings.repCountryOwnRank = s.repCountryOwnRank;
    if (_inValues("repCountryOthersRank", s.repCountryOthersRank)) settings.repCountryOthersRank = s.repCountryOthersRank;

    const _flagMap = (key, v) => {
      if (!_isValidFlagMap(key, v)) return null;
      const out = {};
      for (const k of Object.keys(v).sort()) out[k] = v[k];
      return out;
    };
    const aq = _flagMap("activityQueue", s.activityQueue);
    if (aq) settings.activityQueue = aq;
    const ap = _flagMap("activityPresence", s.activityPresence);
    if (ap) settings.activityPresence = ap;
    const ss = _flagMap("songServices", s.songServices);
    if (ss) settings.songServices = ss;

    const dg = _delegationMap(s.botDelegation);
    if (dg) settings.botDelegation = dg;

    return settings;
  }

  // --- Block-153  Check the settings of a save point
  // Does the event that it names really give these settings? "unverifiable" means that we cannot tell. Never turn that
  // into yes or no.
  function settingsBlobComplete(blob) {
    if (!blob || typeof blob !== "object") return false;
    const ref = defaultSettings();
    for (const k in ref) if (!(k in blob)) return false;
    return true;
  }

  function _canonSettings(x) {
    const ref = defaultSettings();
    const o = {};
    for (const k of Object.keys(ref).sort()) o[k] = (x && k in x) ? x[k] : ref[k];
    return JSON.stringify(o);
  }

  function settingsClaimVerdict(claimed, blob) {
    if (!claimed || typeof claimed !== "object") return { verdict: "unverifiable", reason: "no-claim" };
    if (!blob || typeof blob !== "object") return { verdict: "unverifiable", reason: "no-settings-in-event" };
    if (!settingsBlobComplete(blob)) return { verdict: "unverifiable", reason: "partial-event" };
    const produced = applySettingsEvent(defaultSettings(), blob);
    return (_canonSettings(produced) === _canonSettings(claimed))
      ? { verdict: "match", reason: null }
      : { verdict: "mismatch", reason: "differs-from-named-event" };
  }

  // --- Block-154  Seed, history list and exports
  function buildSeed(orderedEvents, seed) { return _deriveFull(orderedEvents, seed).seed; }

  // A seed looks like the state on the screen, but only from a seed you can go on.
  function isSeed(obj) {
    return !!(obj && typeof obj === "object" && !Array.isArray(obj) &&
      obj.members && typeof obj.members === "object" && !Array.isArray(obj.members) &&
      obj.settings && typeof obj.settings === "object" &&
      Object.prototype.hasOwnProperty.call(obj, "tick"));
  }

  function projectHistory(history, opts) {
    if (!Array.isArray(history)) return [];
    opts = opts || {};
    const out = history.slice().reverse();   // newest first
    if (typeof opts.limit === "number" && opts.limit >= 0 && out.length > opts.limit) {
      return out.slice(0, opts.limit);
    }
    return out;
  }

  return { derive, deriveAccepted, deriveRefusals, deriveBoth, refusalText, buildSeed, isSeed, defaultSettings, newRoomSettings, SETTING_RANGES, settingKindOf, serviceAllowed, projectHistory, canAdvance,
    ACTIVITY_GROUPS: ACTIVITY_GROUPS.slice(), activityGroupOf,
    BLOCKED_REASONS, blockedReasonCounts, isBlockedReason, roadTableMet,
    applySettingsEvent, settingsBlobComplete, settingsClaimVerdict, voteEligible, reactionOnAir, HANDLED_TYPES: HANDLED_TYPES.slice(), eventLimits,
    gateLengthSec, END_WAIT_MS, BUFFER_MAX };
})();
