// File-008  Dials
// Job:      reads the settings of the room, with the default of a setting that is missing or wrong
// Rules:    -
// Lessons:  -
// History:  -

// The defaults themselves stand only in StateDeriver.defaultSettings. Never write one again somewhere else: a room
// changes the setting, and that other place keeps the old number.
const Dials = (() => {

  // A song keeps these as they were when it started, so a change counts from the next song. Every song holds a copy of
  // all settings; these lists only say how to read them.
  const FROZEN = ["maxLen", "minLen", "minGate", "graceMs", "presendMs", "skipRoads", "skipBlockedForSome", "skipBlockedForSomeRoads"];

  // Read at the moment that someone acts. minDjRank too: a join is not a song, and it is judged by the settings of that
  // moment in the log.
  const LIVE = ["vouchTable", "checkpointTable", "vouchJitter", "receiptsPerMessage",
                "checkpointCooldownMs", "checkpointEvery", "checkpointRankOffsetMs",
                "selfWitnessCheckpoint", "minDjRank", "repUnrankedCountries", "repCountryOwnRank", "repCountryOthersRank",
                "botBlockedStrike", "botBlockedFixMs",
                "botBlockedWarn", "botBlockedSkip", "botBlockedRoads",
                "historySize", "historySummaryEvery"];

  let _defaults = null;
  function _def() {
    if (_defaults) return _defaults;
    try { _defaults = StateDeriver.defaultSettings(); } catch (e) { _defaults = {}; }
    return _defaults;
  }

  // Only for settings in these lists. Many settings of the bot are read straight from the room.
  function live(settings, name) {
    if (LIVE.indexOf(name) < 0 && FROZEN.indexOf(name) < 0) return undefined;
    const v = settings && settings[name];
    const d = _def()[name];
    if (typeof d === "number") return (typeof v === "number" && isFinite(v)) ? v : d;
    if (typeof d === "boolean") return (typeof v === "boolean") ? v : d;
    return (v === undefined || v === null) ? d : v;
  }

  function frozen(nowPlaying, settings, name) {
    if (FROZEN.indexOf(name) < 0) return undefined;
    const snap = nowPlaying && nowPlaying.settings;
    if (snap && snap[name] !== undefined) return snap[name];
    return live(settings, name);
  }

  function isFrozen(name) { return FROZEN.indexOf(name) >= 0; }
  function isLive(name) { return LIVE.indexOf(name) >= 0; }

  return { FROZEN: FROZEN.slice(), LIVE: LIVE.slice(), live, frozen, isFrozen, isLive };
})();

if (typeof module !== "undefined" && module.exports) module.exports = { Dials };
