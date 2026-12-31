// File-851  Room acts
// Job:      does what is done with a whole room or with its people: join, decline, leave, throw a half-made one away, kick, ban, invite, give a rank
// Rules:    Rule-044  The middle layer asks the engine and keeps nothing
//           Rule-064  Join and leave one room at a time
// Lessons:  -
// History:  History-043  Room does everything through the middle layer

// --- Block-3375  Acts on people, and acts on rooms
// Nobody calls this part, it stands behind MiddleLayer.act. A room is named by its ref, see RoomList. It hands the answer of the engine on as it is, also an error. Who runs
// it, how far it is and what it says to people stays in Room.
// onProgress and onWait: called while it runs, onWait with what has the turn now.
const RoomActs = (() => {
  // In the open room. h is its handle.
  const HERE = {
    "member.kick": (h, a) => MatrixBridge.kickFromRoom(h, a.person, a.reason),
    "member.ban": (h, a) => MatrixBridge.banFromRoom(h, a.person, a.reason),
    // rank: a word.
    "rank.assign": (h, a) => MatrixBridge.assignRank(h, a.person, a.rank, { onProgress: a.onProgress }),
    "room.invite": (h, a) => MatrixBridge.inviteToSpace(h, a.person),
    "room.settings": roomSettings, "room.upgrade.start": upgradeBegins, "room.upgrade.done": upgradeDone,
  };
  // a.s: all settings of the room.
  function roomSettings(h, a) { return MatrixBridge.sendEvent(h, "ddjp.room.settings", a, { key: "settings_owner" }); }
  // These two tell everybody that an upgrade began, and that it is finished. a.n: which batch of channels. A new room has its first batch, and tells that too.
  function upgradeBegins(h, a) { return MatrixBridge.sendEvent(h, "ddjp.room.upgrade.start", a, { key: "events_owner" }); }
  function upgradeDone(h, a) { return MatrixBridge.sendEvent(h, "ddjp.room.upgrade.done", a, { key: "events_owner" }); }
  // Of any room, also when no room is open.
  const ANY = {
    "room.accept": (a) => MatrixBridge.joinSpace(a.room, { verb: "accepting" }),
    // keep: is this a room that I want? It gets the record the room was made with. No? Then it is left again in the same turn.
    "room.joinById": (a) => MatrixBridge.joinSpace(a.room, { verb: "joining", keep: a.keep, onWait: a.onWait }),
    // One turn for the invite and for those of its channels (also). onFail(ref, why): this one stays.
    "room.decline": (a) => MatrixBridge.inTurn("declining " + a.name, { key: a.room }, async (turn) => {
      for (const ref of [a.room].concat(a.also || [])) {
        const r = await MatrixBridge.declineInvite(ref, { turn });
        if (!r || !r.ok) a.onFail(ref, (r && (r.detail || r.reason)) || "failed");
      }
    }),
    "room.leaveForGood": (a) => MatrixBridge.leaveRoomForGood(a.room, { onProgress: a.onProgress }),
    // exclude: gives the rooms that are being made, joined or left right now. It is asked again while this runs.
    "room.leaveLeftovers": (a) => MatrixBridge.leaveLeftovers({ exclude: a.exclude, onProgress: a.onProgress }),
    // groups: from otherRooms().plan. key: names this leave for the one who has the turn.
    "room.leaveOthers": (a) => MatrixBridge.leaveRoomGroups(a.groups, { key: a.key, onProgress: a.onProgress }),
    // type: which kind of room, see roomTypes. made: what an earlier try made, as the error of that try said it (partial).
    "room.create": (a) => MatrixBridge.createDDJPSpace(a.name, a.made, a.type),
    "room.discardCreate": (a) => MatrixBridge.discardCreation(a.room, a.parts),
    // Makes the channels that a room should have already.
    "room.repair": (a) => MatrixBridge.repairRoomChannels(a.room, { onProgress: a.onProgress }),
    // Makes the channels of the next batch. Answers which there are now, also when they were made before. An error says in partial what is there.
    "room.upgrade": async (a) => {
      if (a.onProgress) MatrixBridge.onProgress(a.onProgress);
      try { return await MatrixBridge.createUpgradeBatch(a.room, a.parts, a.batch); }
      finally { if (a.onProgress) MatrixBridge.onProgress(null); }
    },
    // Into the presence chat, and out of it. Out is never a ban: they come back as soon as they do something. ref: that chat.
    "presence.invite": (a) => MatrixBridge.inviteToPresence(a.ref, a.person),
    "presence.remove": (a) => MatrixBridge.removeFromPresence(a.ref, a.person),
    "history.audit": () => ((typeof MatrixBridge !== "undefined" && MatrixBridge.historyAudit) ? MatrixBridge.historyAudit() : Promise.resolve(null)),
  };
  const has = (name) => _own(HERE, name) || _own(ANY, name);
  function _own(list, name) { return Object.prototype.hasOwnProperty.call(list, name); }
  // h: the handle of the open room, or null.
  function run(name, args, h) {
    if (_own(ANY, name)) return ANY[name](args || {});
    return h === null ? Promise.resolve(null) : HERE[name](h, args || {});
  }
  // The rows for the list ACTS that no button uses. room.upgrade has a button, so its row stands there.
  const row = Object.freeze({ carrier: "transport", enforcer: null, rule: null, screens: false }), sent = Object.freeze(Object.assign({}, row, { carrier: "backend", enforcer: "room" }));
  const ROWS = Object.freeze(Object.assign(Object.fromEntries(Object.keys(ANY).filter((name) => name !== "room.upgrade").map((name) => [name, row])), { "room.upgrade.start": sent, "room.upgrade.done": sent }));

  return { has, run, ROWS };
})();

if (typeof module !== "undefined" && module.exports) module.exports = { RoomActs };
