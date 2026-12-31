// File-027  Bot room transport
// Job:      the few things that go over the network differently in a bot room. All the rest is backend1's transport, unchanged
// Rules:    -
// Lessons:  -
// History:  -

// --- Block-201  Rank and channels in a bot room
// Everyone writes requests in one channel. So a channel says nothing about your rank here: the Matrix level does.
let _spaceId = null;
let _channels = null;
const _rankedListeners = new Map();   // the function that was given -> our own around it

function _say(m) { try { Logger.info("backend2: " + m); } catch (e) {} }
function _loud(m, e) { try { Logger.error("backend2: " + m + " — " + ((e && e.message) || e)); } catch (x) {} }

const B2MatrixBridge = Object.assign({}, B1MatrixBridge, {

  getWriteChannelId: function (channels) {
    if (channels !== null && typeof channels === "object" && Object.isFrozen(channels)) return _actChannelOf(channels);
    return (channels && channels.events_uncategorized) || null;
  },

  getCheckpointChannelId: function (channels) {
    return (channels && channels.events_owner) || null;
  },

  sendSide: async function (channels, type, body, key) {
    // Another channel, so the order of the bot's channel does not matter for it.
    if (typeof key === "string" && key && key !== "events_owner") return B1MatrixBridge.sendSide(channels, type, body, key);
    const why = B1MatrixBridge.sideRefusal(type, body);
    if (why) return { ok: false, reason: why };
    if (channels !== null && typeof channels === "object" && Object.isFrozen(channels)) channels = (channels === B1MatrixBridge.roomHandle()) ? _channels : null;
    const owner = channels && channels.events_owner;
    if (!owner) return { ok: false, reason: "no owner-level channel" };
    let mine = false;
    try { const r = (typeof B2Runner !== "undefined" && B2Runner.running && B2Runner.running()) ? B2Runner.room() : null; mine = !!(r && r.log === owner); }
    catch (e) { mine = false; }
    if (!mine) return { ok: false, reason: "no runner is running for this room on this tab" };
    const q = B2Authority.submitRaw(type, body);
    return (q && q.queued) ? { ok: true, queued: true } : { ok: false, reason: "the gate did not queue it" };
  },

  // The same answer for every rank. Otherwise the list of ranks offers only two.
  eventsKeyForLevel: function () { return "events_uncategorized"; },

  getMyRank: function (channels) {
    // A frozen object is the handle of the open room; else it is a list of channels.
    if (channels !== null && typeof channels === "object" && Object.isFrozen(channels)) {
      if (channels !== B1MatrixBridge.roomHandle() || !_channels) return null;
      const me0 = B1MatrixBridge.getUserId();
      if (!me0) return null;
      return Ranks.wordOf(B1MatrixBridge.getUserEffectiveRank(null, _channels, me0));
    }
    const me = B1MatrixBridge.getUserId();
    if (!me) return 0;
    return B1MatrixBridge.getUserEffectiveRank(null, channels, me);
  },

  // --- Block-202  Enter and leave
  // Entering a room calls seedClock and then setRoomScope. Do not replace wireCheckpoints in this file: it sounds
  // like save
  // points only, but it also connects the loading of older song history.
  seedClock: function (roomId) {
    _spaceId = roomId || null;
    return B1MatrixBridge.seedClock(roomId);
  },
  _roomOfHandleForTest: function (h) {
    return (B1MatrixBridge._roomOfHandleForTest(h) !== null) ? _spaceId : null;
  },

  leaveRoom: function () {
    _spaceId = null; _channels = null;
    return B1MatrixBridge.leaveRoom();
  },
  setRoomScope: function (channels) {
    _channels = channels || null;
    const out = B1MatrixBridge.setRoomScope(channels);

    // Without this, nothing counts and the room stays empty.
    try { B2StreamManager.setFoldScope(channels); }
    catch (e) { _loud("could not scope the fold", e); }

    try {
      // On every tab but the bot's, this only answers no.
      const r = B2Runner.start({ channels: channels, spaceId: _spaceId });
      if (r && r.ok) _say("runner started");
      else _say("runner not started: " + ((r && r.reason) || "unknown"));
    } catch (e) { _loud("runner threw on start", e); }

    return out;
  },

  // --- Block-203  Receive and send
  onRawEvent: function (fn) {
    if (typeof fn !== "function" || _rankedListeners.has(fn)) return;
    const wrapped = function (raw, event, room) {
      let r = raw;
      try {
        // In the shared transport the channel gives the rank. Here that would make every asker the lowest.
        if (raw && _channels && raw.room_id === _channels.events_uncategorized && raw.sender) {
          r = Object.assign({}, raw, {
            senderRank: B1MatrixBridge.getUserEffectiveRank(_spaceId, _channels, raw.sender),
          });
        }
      } catch (e) { r = raw; }
      return fn(r, event, room);
    };
    _rankedListeners.set(fn, wrapped);
    return B1MatrixBridge.onRawEvent(wrapped);
  },
  offRawEvent: function (fn) {
    const wrapped = _rankedListeners.get(fn);
    if (!wrapped) return;
    _rankedListeners.delete(fn);
    return B1MatrixBridge.offRawEvent(wrapped);
  },

  sendEvent: function (roomId, type, content, opts) {
    if (roomId !== null && typeof roomId === "object" && Object.isFrozen(roomId)) {
      const key = opts && opts.key;
      content = B1MatrixBridge.withMyRank(type, content, function () { return B2MatrixBridge.getMyRank(_channels); });
      roomId = !key ? _actChannelOf(roomId) : (roomId === B1MatrixBridge.roomHandle() && _channels && _channels[key]) || null;
      if (!roomId) return Promise.resolve(null);
    }
    try {
      // The bot's own acts need no trip through the server.
      if (_channels && roomId === _channels.events_uncategorized &&
          typeof B2Runner !== "undefined" && B2Runner.takesOwn && B2Runner.takesOwn()) {
        return Promise.resolve(B2Runner.submitOwn(type, content));
      }
    } catch (e) {}
    return B1MatrixBridge.sendEvent(roomId, type, content);
  },
  // A tab waits this long for the bot before it asks for the next song. That helps when the bot is late, not when it
  // sleeps:
  // the bot still has to accept it.
  advanceBackupMs: function () { return 10000; },

  answerDeadlineMs: function () {
    try { return B2Authority.POLICY.answerWindowMs + B2Authority.POLICY.appMarginMs; }
    catch (e) { return B1MatrixBridge.answerDeadlineMs(); }
  },

  _actChannelForTest: function (h) { return _actChannelOf(h); },

  _engine: "backend2",
});
function _actChannelOf(h) {
  if (h === null || h === undefined || h !== B1MatrixBridge.roomHandle() || !_channels) return null;
  return B2MatrixBridge.getWriteChannelId(_channels) || _channels.events_player || _channels.events_uncategorized || null;
}

// --- Block-204  Follow a change of rank
// Someone made bot while in the room starts at once, and stops when the rank is taken. A change goes channel by
// channel,
// so this asks again each time; only the level in events_owner counts.
function _runnerFollowsRank() {
  if (!_channels || !_channels.events_owner || typeof B2Runner === "undefined") return;
  let mode = null;
  try { mode = (typeof Backends !== "undefined" && Backends.active) ? Backends.active() : null; } catch (e) { mode = null; }
  if (mode !== "backend2") return;
  const log = _channels.events_owner;
  let mine = false;
  try { const r = B2Runner.running() ? B2Runner.room() : null; mine = !!(r && r.log === log); } catch (e) { mine = false; }
  if (mine) {
    let still = false;
    try { still = B2Runner.isRunner(log) === true; } catch (e) { still = false; }
    if (still) return;
    let level = null;
    try { level = B1MatrixBridge.getMyPowerLevel(log); } catch (e) { level = null; }
    try { B2Runner.stop("this account's level on the log channel is now " + level + ", not the runner's " + B2Runner.runnerLevel()); }
    catch (e) { _loud("runner threw on stop after a rank change", e); }
    return;
  }
  let r = null;
  try { r = B2Runner.start({ channels: _channels, spaceId: _spaceId }); }
  catch (e) { _loud("runner threw on start after a rank change", e); return; }
  if (r && r.ok && !r.already) _say("runner started — this account's level on the log channel reached the runner's rung after the room opened");
}
try { B1MatrixBridge.onRankChange(_runnerFollowsRank); }
catch (e) { _loud("the runner cannot follow this account's rank: the transport gave no rank signal", e); }

Backends.register("backend2", { MatrixBridge: B2MatrixBridge });
