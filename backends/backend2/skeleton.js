// File-025  Bot engine registration
// Job:      registers the engine for bot rooms and lists their channels. The file name is old: nothing here is unfinished
// Rules:    -
// Lessons:  -
// History:  History-029  Staff kick and ban without the bot

// --- Block-195  The channels of a bot room
// Made in one go, and a bot room is never upgraded. gates: from which level Matrix allows it. Staff (60) may ban and
// delete, so they can keep order without the bot. The app is stricter: only people below your own rank.
const B2_CHANNELS = [
  { kind: "events",   slug: "uncategorized", key: "events_uncategorized", level: 0,  batch: 1, gates: { ban: 60 } },
  { kind: "events",   slug: "owner",         key: "events_owner",         level: 99, batch: 1, gates: { ban: 60 } },
  { kind: "settings", slug: "owner",         key: "settings_owner",       level: 99, batch: 1, gates: { ban: 60 } },
  { kind: "chat",     slug: "uncategorized", key: "chat_uncategorized",   level: 0,  batch: 1, gates: { redact: 60, ban: 60 } },
  { kind: "chat",     slug: "guest",         key: "chat_guest",           level: 10, batch: 1, gates: { redact: 60, ban: 60 } },
  { kind: "chat",     slug: "staff",         key: "chat_staff",           level: 60, batch: 1, gates: { redact: 60, ban: 60 } },
  { kind: "presence", slug: "chat",          key: "presence_chat",        level: 0,  batch: 1, gates: { redact: 60, ban: 60 } },
  { kind: "history",  slug: "owner",         key: "history_owner",        level: 99, batch: 1, gates: { ban: 60 } },   // the bot's summaries of songs that played
];

// --- Block-196  Register the engine
// Account and permissions are the same as in a shared room. The other two parts are in streammanager.js and
// transport.js.
Backends.register("backend2", {
  MatrixAccount: B1MatrixAccount,
  Capabilities:  B1Capabilities,
}, { ready: true, channels: B2_CHANNELS,
     backups: false,   // nothing is deleted here, so nobody needs a backup
     peerSeals: false,   // only the bot makes save points
     // These settings do nothing in a bot room, so its settings panel leaves them out.
     idleSettings: ["vouchTable", "checkpointTable", "checkpointRankOffsetMs",
                    "selfWitnessCheckpoint", "receiptsPerMessage"],
     label: "Bot-run room",
     blurb: "A bot runs the room and decides what stands. Fewer channels, and it must be online." });
