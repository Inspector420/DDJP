// File-014  Ranks
// Job:      holds the only list of ranks, says which rank an act needs, and in which order people take turns
// Rules:    Rule-094  Ask for a rank by its name
//           Rule-106  Change what a room accepts? New room format
// Lessons:  -
// History:  -
// Protected: these numbers and tables decide what every device accepts

// --- Block-118  The ranks and their names
// level is the number in Matrix.
// Rules:    Rule-027  One bot in a room, at exactly 99
const Ranks = (() => {

  // Strongest first. The place in this list is called the tier: 0 is the owner. It is also the row in the trust tables.
  const LADDER = [
    { name: "owner",         level: 99  },   // the bot. The human owner has 100 and counts as this rank too
    { name: "high-staff",    level: 80  },
    { name: "staff",         level: 60  },
    { name: "vip",           level: 40  },
    { name: "player",        level: 20  },
    { name: "guest",         level: 10  },
    { name: "uncategorized", level: 0   },
  ];

  const NAMES = LADDER.map((r) => r.name);
  const TIER_COUNT = LADDER.length;

  // What people read. A list, because no trick makes VIP out of vip. The colours are in the screens.
  const _LABELS = {
    "owner": "Owner", "high-staff": "High Staff", "staff": "Staff", "vip": "VIP",
    "player": "Player", "guest": "Guest", "uncategorized": "Uncategorized",
  };
  function labelOf(name) {
    const l = _LABELS[String(name)];
    return (typeof l === "string") ? l : String(name);
  }

  const _levelByName = Object.create(null);
  const _tierByName = Object.create(null);
  for (let i = 0; i < LADDER.length; i++) {
    _levelByName[LADDER[i].name] = LADDER[i].level;
    _tierByName[LADDER[i].name] = i;
  }

  // Unknown is null, not 0. Zero is a real rank.
  function levelOf(name) {
    const v = _levelByName[String(name)];
    return (typeof v === "number") ? v : null;
  }

  // In between two ranks counts as the lower one.
  function nameOf(level) {
    const n = (typeof level === "number" && isFinite(level)) ? level : -1;
    for (const r of LADDER) if (n >= r.level) return r.name;
    return "uncategorized";
  }

  // --- Block-119  Default trust tables
  // One row for each rank, the owner first. enough: so many different people of that rank or higher are enough, null:
  // never.
  // always: vouch when nobody above did, also if it is never enough.

  // How many people must vouch for an event.
  const _DEFAULT_VOUCH_TABLE = [
    { enough: 1,    always: false },   // not used: an event of the owner needs no vouch
    { enough: 2,    always: false },
    { enough: 3,    always: false },
    { enough: 4,    always: false },
    // Players and guests vouch for themselves only. Then their own device can save a point and forget. However many
    // they are,
    // they are never enough for others, or fake accounts would be.
    { enough: null, always: true },
    { enough: null, always: true },
    { enough: null, always: false },   // never, and the owner cannot change this row
  ];
  // How many save points of different people can stand in for one of the owner.
  const _DEFAULT_CHECKPOINT_TABLE = [
    { enough: 1 },
    { enough: 3 },
    { enough: 4 },
    { enough: 5 },
    { enough: null },
    { enough: null },
    { enough: null },
  ];
  // A new copy each time, or one caller could change the rules for every room.
  function defaultVouchTable() { return _DEFAULT_VOUCH_TABLE.map((r) => ({ enough: r.enough, always: r.always })); }
  function defaultCheckpointTable() { return _DEFAULT_CHECKPOINT_TABLE.map((r) => ({ enough: r.enough })); }

  // --- Block-120  Compare ranks, and ranks as words

  // Takes a name or a number. Unknown gives the weakest rank.
  function tierOf(rank) {
    if (typeof rank === "string") {
      const t = _tierByName[rank];
      return (typeof t === "number") ? t : TIER_COUNT - 1;
    }
    return _tierByName[nameOf(rank)];
  }

  function atLeast(rank, name) {
    const need = _tierByName[String(name)];
    if (typeof need !== "number") return false;
    return tierOf(rank) <= need;
  }

  // Only the human owner, never the bot. Every other question here answers "owner" for both.
  function aboveLadder(level) {
    return typeof level === "number" && isFinite(level) && level > LADDER[0].level;
  }

  // Set once by MatrixBridge, when it starts. Before that, "above" cannot be read.
  let _creatorLevel = null;
  function setCreatorLevel(level) { if (typeof level === "number" && isFinite(level) && aboveLadder(level)) _creatorLevel = level; }
  // For the screens: the name of the rank, "above" for the human owner, or "L50" for a number in between.
  function wordOf(level) {
    if (typeof level !== "number" || !isFinite(level)) return null;
    for (const r of LADDER) if (r.level === level) return r.name;
    if (aboveLadder(level)) return "above";
    return "L" + level;
  }
  // The other way: exactly the same number again, or null.
  function levelOfWord(word) {
    if (typeof word !== "string") return null;
    const v = _levelByName[word];
    if (typeof v === "number") return v;
    if (word === "above") return _creatorLevel;
    const m = /^L(-?\d+)$/.exec(word);
    return m ? Number(m[1]) : null;
  }

  // --- Block-121  Which rank an act needs
  // The same in every room, so never make it a setting. Join, leave and your own songs are not here: for those you only
  // have to be in the queue.
  // History:  History-036  Staff may ban too
  const GATES = {
    "dj.skip.others": "vip",
    "dj.move":        "staff",
    "dj.remove":      "staff",
    "dj.strike":      "staff",
    "dj.reset":       "high-staff",
    "room.settings":  "owner",
    "count.set":      "owner",   // a new number of votes or saves
    "rank.assign":    "staff",   // and only below your own rank
    "room.upgrade":   "owner",
    // Both only for people below you. Matrix decides about these two, with the numbers MatrixBridge gives to new channels
    // (60 for both). Change one side only, and the button says yes while Matrix says no. Older rooms are stricter about
    // banning, so for that the app also asks the room itself: mayBanIn.
    "member.kick":    "staff",
    "member.ban":     "staff",
    // The owner chose: only messages of people below you. Matrix knows only the staff part, so another app can get
    // around
    // the rest.
    "chat.redact":    "staff",
  };

  function gateFor(act) {
    const g = GATES[String(act)];
    return (typeof g === "string") ? g : null;
  }

  // An act that is not in the table: no.
  function permits(rank, act) {
    const need = gateFor(act);
    if (need === null) return false;
    return atLeast(rank, need);
  }

  // --- Block-122  Taking turns
  // How long this rank waits before it does a job that others can do too. rung: { botRoom, iAmBot }, only for save
  // points
  // and vouches. floorMs: the least that anyone waits.
  // Rules:    Rule-074  Anyone with the rank can do it, in turns
  // History:  History-003  When the bot goes before the owner
  function staggerMs(rank, spacingMs, rng, rung, floorMs) {
    // 0 is a real value: no waiting.
    const s = (typeof spacingMs === "number" && isFinite(spacingMs) && spacingMs >= 0) ? spacingMs : 1000;
    const tier = tierOf(rank);
    const botRoom = !!(rung && typeof rung === "object" && rung.botRoom === true);
    const lead = (botRoom && !(rung.iAmBot === true && tier === 0)) ? s : 0;
    const floor = (typeof floorMs === "number" && isFinite(floorMs) && floorMs >= 0) ? floorMs : 0;
    let slot = lead;
    if (tier !== 0) {
      const r = (typeof rng === "function") ? rng : Math.random;
      // By chance at most half a step. In the other half the next rank can see that the job is done, and stay quiet.
      slot = lead + tier * s + Math.floor(r() * (s / 2));
    }
    // Give the least wait to this function and do not add it outside. If it is longer than a step, everyone would act at
    // the same moment.
    return Math.max(floor + lead, Math.round(slot));
  }

  return {
    LADDER: LADDER.map((r) => ({ name: r.name, level: r.level, label: labelOf(r.name) })),
    NAMES: NAMES.slice(),
    TIER_COUNT,
    levelOf, nameOf, tierOf, atLeast, aboveLadder, wordOf, levelOfWord, setCreatorLevel, staggerMs, labelOf,
    defaultVouchTable, defaultCheckpointTable,
    GATES: Object.assign(Object.create(null), GATES),
    gateFor, permits,
  };
})();
