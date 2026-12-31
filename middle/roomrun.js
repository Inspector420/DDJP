// File-852  Room run
// Job:      the steps that open a room on this tab, run it and close it again. Room decides when each step comes
// Rules:    Rule-044  The middle layer asks the engine and keeps nothing
//           Rule-118  Connect, replay, then start
//           Rule-066  What starts in a room stops in leave
// Lessons:  -
// History:  History-043  Room does everything through the middle layer

// --- Block-3376  The steps, in their order
// Only Room uses this part, as MiddleLayer.room(ref).run. What a step throws, Room gets. ref: the room, or a channel of it. parts: { its kind: its ref }, all channels of
// this room that this account is in. It stays one object as long as the room is open: Room adds to it, and the engine reads it there.
const RoomRun = (() => {
  // nowIn: tells the middle layer which room is open.
  function of(ref, nowIn) {
    return {
      // Join the room itself, when this account is not in it yet. wanted: is it still the room that somebody wants? onWait: who has the turn now.
      comeIn: (how) => MatrixBridge.joinSpace(ref, { verb: "opening", wanted: how.wanted, onWait: how.onWait }),
      // Join its channels, one by one. how: { opening, wanted, onProgress, ifWouldJoin: only when there is one to join }. null: this engine cannot.
      joinParts: (why, how) => (typeof MatrixBridge.joinRoomChannels === "function" ? MatrixBridge.joinRoomChannels(ref, why, how) : null),
      // Wait until its channels are here. notYet: those that need another try, nobody waits for them.
      partsHere: (notYet) => MatrixBridge.waitForSpaceChildren(ref, { needJoined: true, notWaitedFor: notYet }),
      // The channels that the room lists. Ask room(ref) about each.
      parts: () => MatrixBridge.roomsInside(ref),
      // Load who is in the room and in these channels. Needed before anything reads people or ranks.
      loadPeople: (parts, why) => MatrixBridge.loadMembers([ref].concat(Object.values(parts || {})), why),
      connect: (parts, type) => connect(ref, parts, type, nowIn),
      savePoints, takeIn, readPast, fromSavePoint, live, forget, stopRanks,
      disconnect: () => disconnect(nowIn),
      lobby,
      // all: true, everybody can come in. false: only who is invited.
      openTo: (all) => MatrixBridge.setSpaceJoinRule(ref, all),
    };
  }

  // --- Block-3377  Connect, read the past, and go live
  // Rules:    Rule-118  Connect, replay, then start
  //           Rule-080  Let nothing in from another room
  // The engine of this kind of room first, and at the end which channels are ours. Until then every event is refused, and that keeps other rooms out.
  function connect(ref, parts, type, nowIn) {
    if (type) Backends.bind(type);
    MatrixBridge.seedClock(ref);
    try { nowIn(typeof MatrixBridge.roomHandle === "function" ? MatrixBridge.roomHandle() : null); } catch (e) {}
    try { if (typeof MatrixBridge.setRoomScope === "function") MatrixBridge.setRoomScope(parts); } catch (e) {}
  }
  function savePoints(parts) { if (MatrixBridge.wireCheckpoints) MatrixBridge.wireCheckpoints(parts); }
  // One more channel is ours. This comes before its past is read, or its events are refused.
  function takeIn(part) { if (typeof MatrixBridge.addToRoomScope === "function") MatrixBridge.addToRoomScope(part); }
  function readPast(part) { return MatrixBridge.replayRoom(part); }
  // Only a bot room has save points to open from. null: this engine has none.
  function fromSavePoint() { return (typeof StreamManager !== "undefined" && typeof StreamManager.openFromSavePoint === "function") ? StreamManager.openFromSavePoint() : null; }
  // Only when the past is read. From here on this tab may save a point.
  function live() { MatrixBridge.setRoomLive(true); }

  // --- Block-3378  Close it
  // Rules:    Rule-066  What starts in a room stops in leave
  // In this order, and Room stops its own parts in between: forget, stopRanks, disconnect, lobby. forget answers what the bot of this tab still sent.
  function forget(why) { return StreamManager.reset(why); }
  function stopRanks() { if (typeof MatrixBridge.stopRankChange === "function") MatrixBridge.stopRankChange(); }
  // Answers how many people still waited for the answer of the room.
  function disconnect(nowIn) {
    let out = null;
    try { if (typeof MatrixBridge.resetCheckpoints === "function") MatrixBridge.resetCheckpoints(); } catch (e) {}
    try { if (typeof MatrixBridge.leaveRoom === "function") out = MatrixBridge.leaveRoom(); } catch (e) {}
    nowIn(null);
    return out;
  }
  // The engine for when no room is open: signing in, and the list of rooms.
  function lobby() { if (typeof Backends !== "undefined" && Backends.bindBootstrap) Backends.bindBootstrap(); }

  return { of };
})();

if (typeof module !== "undefined" && module.exports) module.exports = { RoomRun };
