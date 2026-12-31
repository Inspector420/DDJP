// File-013  Matrix bridge
// Job:      all contact with Matrix about rooms: what comes in and goes out, channels, ranks, joining and leaving, reading
//           back,
//           repairing. Both engines use it. Signing in, keys and private chats are in matrixaccount.js
// Rules:    Rule-009  "I cannot tell" is a real answer
//           Rule-080  Let nothing in from another room
//           Rule-132  Listen once per page, start timers per room
// Lessons:  -
// History:  -

// --- Block-065  The client and the account half
// Only this file keeps the client. The account half makes it, hands it over, and asks for it again each time. It also
// fills the slots of _account(), so nothing here has to name that file.
const B1MatrixBridge = (() => {
  let client = null;
  function _setClient(c) {
    const fresh = !!c && c !== client;
    client = c || null;
    // A new sign-in ends "signed out". Everyone who heard it hears that it is over.
    if (fresh && _signedOut) {
      try { _tellReport(SharedWords.report("signed-out", "back", "signed in again")); }
      catch (e) { _signedOut = null; Logger.warn("MatrixBridge: a report failed — " + (e && e.message)); }
    }
    return client;
  }

  let _accountHost = null;
  function _setAccountHost(h) { _accountHost = h || null; }

  const _reportListeners = [];
  let _signedOut = null;
  function onReport(fn) { if (typeof fn === "function" && _reportListeners.indexOf(fn) < 0) _reportListeners.push(fn); }
  function offReport(fn) { const i = _reportListeners.indexOf(fn); if (i >= 0) _reportListeners.splice(i, 1); }
  function _tellReport(r) {
    if (!r || typeof r !== "object") return;
    if (r.kind === "signed-out") {
      const back = typeof SharedWords !== "undefined" && SharedWords.stateOf(r) === "back";
      _signedOut = back ? null : r;
      // The stopped client gives no error any more, so the open room only hears it here.
      if (!back) { try { if (typeof Session !== "undefined" && Session.connectionLost) Session.connectionLost("signed-out"); } catch (e) {} }
    }
    for (const fn of _reportListeners.slice()) { try { fn(r); } catch (e) {} }
  }
  function _account() {
    if (!_accountHost) {
      Logger.error("MatrixBridge: account host not wired — backends/backend1/matrixaccount.js did not load");
      throw new Error("MatrixBridge: account host not wired");
    }
    return _accountHost;
  }

  // --- Block-066  Order numbers and the room handle
  // l is the place of an event in the order of its room. Every room counts for itself. The handle stands for the open
  // room, so that others need no IDs. The handle of an earlier room gets null everywhere.
  const _clocks = {};
  let _activeClockRoom = null;
  let _currentSpaceId = null;
  let _roomHandle = null;

  // The first thing that happens when a room opens.
  function seedClock(roomId) {
    if (!roomId) return;
    try { _wireSession(); _wireScheduler(); if (typeof Session !== "undefined") Session.enterRoom(roomId); } catch (e) {}
    try { if (typeof Scheduler !== "undefined") Scheduler.cancelAll(); } catch (e) {}
    // Leave _sealWired as it is: that one guards listeners, and they stay as long as the page.
    try { _stopSealTick(); } catch (e) {}
    if (typeof _clocks[roomId] !== "number") _clocks[roomId] = 0;
    _activeClockRoom = roomId;
    _currentSpaceId = roomId;
    _roomHandle = Object.freeze({});
  }

  function roomHandle() { return _roomHandle; }

  let _scopeChannels = null;
  // null: the older way, with IDs and a list of channels. That still works.
  function _formOf(x) {
    if (x !== null && x !== undefined && x === _roomHandle) {
      return _currentSpaceId ? { spaceId: _currentSpaceId, channels: _scopeChannels } : "stale";
    }
    if (x !== null && typeof x === "object" && Object.isFrozen(x)) return "stale";
    return null;
  }
  // The channels behind the handle of the open room. A list of channels stays what it is.
  function _channelsBehind(x) { const f = _formOf(x); return f === "stale" ? null : (f ? f.channels : x); }
  const _rankWord = (level) => Ranks.wordOf(level);
  const _levelOfWord = (w) => Ranks.levelOfWord(w);

  // From the events we hold, so it is right at once after a reload. A number that is only in memory starts too low,
  // and then other people refuse our songs.
  function _maxHeldL() {
    let m = 0;
    try {
      const log = (typeof StreamManager !== "undefined" && StreamManager.getLog) ? StreamManager.getLog() : [];
      for (const e of log) if (e && typeof e.l === "number" && e.l > m) m = e.l;
    } catch (e) {}
    try {
      if (_activeScope) {
        for (const raw of _heldHere()) {
          for (const ev of _normaliseAll(raw)) {
            if (ev && typeof ev.l === "number" && ev.l > m) m = ev.l;
          }
        }
      }
    } catch (e) {}
    return m;
  }

  function tickOutbound() {
    if (!_activeClockRoom) return 1;
    // What we hold can only make the number higher, never lower.
    const floor = Math.max(_clocks[_activeClockRoom] || 0, _maxHeldL());
    _clocks[_activeClockRoom] = floor + 1;
    return _clocks[_activeClockRoom];
  }

  function updateInbound(l) {
    if (!_activeClockRoom) return;
    if (typeof l === "number") {
      _clocks[_activeClockRoom] = Math.max(_clocks[_activeClockRoom] || 0, l);
    }
  }

  // --- Block-067  Changes in how a room is set up
  function _onStateEvent(stateEvent) {
    try {
      if (!stateEvent || !stateEvent.getType) return;
      const t = stateEvent.getType();
      if (t === "m.room.create") { _markReadable(stateEvent.getRoomId ? stateEvent.getRoomId() : null); return; }
      if (t === "m.room.power_levels") {
        for (const fn of _rankListeners) { try { fn(); } catch (e) {} }
        _rearmTurnsFor(stateEvent.getRoomId ? stateEvent.getRoomId() : null);
        return;
      }
      if (t === "m.room.join_rules") return;
      if (t === "m.space.child") {
        const spaceId = stateEvent.getRoomId ? stateEvent.getRoomId() : null;
        const childId = stateEvent.getStateKey ? stateEvent.getStateKey() : null;
        const content = stateEvent.getContent ? stateEvent.getContent() : {};
        // Only tell it: the room decides if it is the open one, and joins. No via means that the channel was taken off the
        // list.
        if (spaceId && childId && content && Array.isArray(content.via) && content.via.length > 0) {
          for (const fn of _childListedListeners) { try { fn(spaceId, childId); } catch (e) {} }
        }
        return;
      }
      if (t === "m.room.member") {
        const userId = stateEvent.getStateKey ? stateEvent.getStateKey() : null;
        const content = stateEvent.getContent ? stateEvent.getContent() : {};
        if (userId) _account().refetchAvatar(userId, content && content.avatar_url ? content.avatar_url : null);
        for (const fn of _memberListeners) { try { fn(userId); } catch (e) {} }
        return;
      }
    } catch (e) {}
  }

  // --- Block-068  Start the sync, and sort what comes in
  // Rules:    Rule-081  Use own events only when the server confirms them
  //           Rule-050  Never store what someone wrote in chat
  async function start() {
    if (!client) throw new Error("MatrixBridge: not logged in");

    // Stopping the client does not work while startClient still runs: the library goes on after it. So a session that
    // ends
    // in that time is remembered, and really stopped after it.
    let _endedHere = false, _starting = false, _endOwed = null;
    const c0 = client;
    const _tellEnded = (how) => { try { _account().sessionEnded(how); } catch (e) { Logger.warn("MatrixBridge: ending the session failed — " + (e && e.message)); } };
    const _ended = (err) => {
      if (client !== c0) { Logger.info("MatrixBridge: a replaced client's session ended — nothing of the running one is touched"); return; }
      _endedHere = true;
      const soft = !!(err && err.data && err.data.soft_logout);
      if (_starting) { _endOwed = { soft: soft }; _tellEnded({ soft: soft, owed: true }); return; }
      _tellEnded({ soft: soft });
    };
    client.on("Session.logged_out", (err) => _ended(err));
    client.on("sync", (state, prev, data) => {
      const err = data && data.error;
      if (state === "ERROR" && err && err.errcode === "M_UNKNOWN_TOKEN") _ended(err);
    });

    function _routeEvent(event, room) {
      // First of all: did the computer sleep? Nobody may act on this event before that is known.
      try { if (typeof Session !== "undefined" && Session.arrived) Session.arrived(); } catch (e) {}
      if (!room) return;

      const eid = event.getId ? event.getId() : null;
      const _d = deliveryState(event.status, eid);
      if (!_d.fold) {
        if (_d.defer && eid) _noteDeferred(eid, room);
        return;
      }
      if (eid) _clearDeferred(eid);

      if (_isSpineChannel(room)) {
        _ingestSpineEvent(event, room, true);
        return;
      }

      const content = event.getContent();
      const _hist = _isHistoryChannel(room);

      let parsedL = 0;
      let parsedType = null;
      let parsedBody = null;
      if (event.getType() === "m.room.message" && content.body) {
        try {
          const parsed = JSON.parse(content.body);
          if (typeof parsed.l === "number") parsedL = parsed.l;
          if (typeof parsed.t === "string") parsedType = parsed.t;
          if (parsed && typeof parsed === "object") parsedBody = parsed;
        } catch (e) {}
      }
      // Song history stands outside the room. It is not kept, has no place in the order, and only listeners get it.
      if (!_hist) updateInbound(parsedL);

      const raw = {
        event_id: event.getId(),
        type: event.getType(),
        sender: event.getSender(),
        room_id: room.roomId,
        ts: event.getTs(),
        content: content,
        l: parsedL,
        // type is the type of Matrix, nearly always m.room.message. What kind of DDJP event it is, stands here.
        ddjpType: parsedType,
        ddjpBody: parsedBody,
        senderRank: _channelRank(room),
        unsigned: event.getUnsigned ? event.getUnsigned() : null,
        // The message that a deletion removes. Nothing else in here names it. It stands here only from Matrix version 11.
        redacts: (function () {
          try {
            if (event.getAssociatedId) { const a = event.getAssociatedId(); if (a) return a; }
          } catch (e) {}
          if (content && typeof content.redacts === "string") return content.redacts;
          return null;
        })(),
      };
      if (_hist) {
        if (inScope(room.roomId)) for (const fn of _rawListeners) { try { fn(raw, event, room); } catch (e) {} }
        return;
      }
      if (!_isChatChannel(room) && inScope(room.roomId)) {
        // A copy for someone who misses an event. Keeping it would push out the originals.
        const _isRecoveryTransport = (parsedType === "ddjp.voucher");
        if (!_isRecoveryTransport) EventCache.store(raw);
        StreamManager.ingest(raw);
      }

      for (const fn of _rawListeners) {
        try { fn(raw, event, room); } catch (e) {}
      }
    }

    client.on("RoomState.events", _onStateEvent);
    client.on("Room", _onRoomArrived);
    client.on("sync", (state, prev) => { for (const fn of _syncListeners.slice()) { try { fn(state, prev); } catch (e) {} } });

    client.on("Room.timeline", (event, room, toStartOfTimeline, removed, data) => {
      // Older pages come by here too. They have their own readers. Without this line old chat lands below new chat.
      if (toStartOfTimeline) return;
      if (data && data.liveEvent === false) return;
      _routeEvent(event, room);
    });

    // Here the library says that the server has our own event. Without this you never see what you sent yourself.
    client.on("Room.localEchoUpdated", (event, room) => {
      _routeEvent(event, room);
    });

    client.on("Event.decrypted", (event) => {
      const room = client.getRoom(event.getRoomId());
      _routeEvent(event, room);
    });

    // Needs an access token that still works. If it fails, the app goes on without chat.
    await _account().initCrypto();
    if (_endedHere) { Logger.info("MatrixBridge: the session ended during start-up — the sync is not started"); return; }

    const filter = _buildSyncFilter();
    if (!filter) Logger.warn("MatrixBridge: the sync's filter could not be built — syncing as before, every room's members included");
    if (CONNECTION !== "classic") Logger.warn("MatrixBridge: the connection \"" + CONNECTION + "\" is not built here — the classic sync instead");
    _starting = true;
    try {
    // One event per room is enough: a room is read when it opens. With more, old chat of every room is decrypted here.
    await client.startClient(filter ? { initialSyncLimit: 1, filter: filter, lazyLoadMembers: true } : { initialSyncLimit: 1 });
    } finally { _starting = false; }
    if (_endedHere) {
      const owed = _endOwed;
      _endOwed = null;
      if (owed) _tellEnded(owed);
      Logger.info("MatrixBridge: the session ended during start-up — the sync is stopped");
      return;
    }
    _account().watchAvatarChanges();
    Logger.info("MatrixBridge: sync started" + (filter ? " — asking for no typing, no read receipts and no presence, members on request" : ""));
  }

  // --- Block-069  What we read of rooms that are not open
  // This table is all that the room list, invites and private chats may read. Need more? Then add it to the table.
  // The open room is read completely.
  const CONNECTION = "classic";   // the only way there is today

  const ROOM_FACTS = Object.freeze({
    create: Object.freeze({ type: "m.room.create", key: "", for: "a DDJP room or not (its engine, `ddjp_mode`) — the room list, " +
      "Join Room, an invite's verdict; a channel's mark (`ddjp_room`, `ddjp_kind`) and its maker; when it was made; who made " +
      "the room (a creator's level, room version 12)" }),
    levels: Object.freeze({ type: "m.room.power_levels", key: "", for: "owner or joined on the room list, and the leave warning " +
      "(this account's level); a person's level in a room of a space (`userLevelIn`)" }),
    children: Object.freeze({ type: "m.space.child", key: "*", for: "a space's channels — leaving a room for good, a space's rooms " +
      "among the other Matrix rooms, an invite's verdict (a room listing a channel), adopting a channel" }),
    me: Object.freeze({ type: "m.room.member", key: "$ME", for: "this account's membership (joined, invited, left, banned) — every " +
      "list; an invite's sender, time and `is_direct`; its last activity; its own picture" }),
    name: Object.freeze({ type: "m.room.name", key: "", for: "the room's name in every list and line (the SDK's `room.name`, " +
      "computed from this, else the room's canonical alias, else its heroes in the summary)" }),
    joinRules: Object.freeze({ type: "m.room.join_rules", key: "", for: "public or private — the leave warning's middle sentence " +
      "(`getSpaceVisibility`)" }),
    encryption: Object.freeze({ type: "m.room.encryption", key: "", for: "which rooms are encrypted — secure chat's hand-over " +
      "(`matrixaccount.js` `_sdkHandOver`): a crypto started after the sync is given each encrypted room the client holds, " +
      "through `encryptionEventIn`; a sliding sync would ask it in `required_state` too" }),
    members: Object.freeze({ type: "m.room.member", key: "*", onRequest: true, for: "the other people of a room of two or fewer " +
      "(the DM scan) and a person's picture through a shared room — loaded ON REQUEST, `/members` (`ddjp_699`): never asked " +
      "with the room; read only through the member door (`membersOf`, `memberIn`, `memberEventIn`)" }),
    joined: Object.freeze({ type: null, from: "the room's summary, `m.joined_member_count` (`room.getJoinedMemberCount()`)",
      for: "a room's people on the other-rooms line; a DM's size" }),
    invited: Object.freeze({ type: null, from: "the room's summary, `m.invited_member_count` (`room.getInvitedMemberCount()`)",
      for: "a DM's size, with the joined" }),
    last: Object.freeze({ type: null, from: "the newest event the sync brought (`room.timeline`, the one event a room's first " +
      "sync carries) and this account's own member event (`newestStampIn`)", for: "the other rooms' quiet time and order" }),
  });
  // These read the open room, so they are not in the table.
  const ROOM_FACTS_OPEN = Object.freeze(["memberEventIn", "waitForSpaceChildren", "mayRedactIn", "levelNeededIn",
    "_reconcileAfterUpgrade", "_rankSend", "_levelSetAt", "_levelSetAtMemo", "_creatorsOf", "_userLevelInRoom", "_messageSendLevel",
    "allPowerLevels", "_copiedUsers", "_liveChannelMap"]);
  const _factRefusals = new Set();
  function _roomOf(roomId) {
    if (!client || !roomId || typeof client.getRoom !== "function") return null;
    try { return client.getRoom(roomId) || null; } catch (e) { return null; }
  }
  function _fact(roomId, entry, stateKey) {
    const f = Object.prototype.hasOwnProperty.call(ROOM_FACTS, entry) ? ROOM_FACTS[entry] : null;
    if (!f || !f.type || f.onRequest) {
      if (!_factRefusals.has(String(entry))) {
        _factRefusals.add(String(entry));
        Logger.warn("MatrixBridge: a room fact the table does not list was asked for (" + entry + ") — not read; a room not open is " +
          "read only for what ROOM_FACTS names");
      }
      return null;
    }
    const room = _roomOf(roomId);
    if (!room) return null;
    if (f.key === "*") return room.currentState.getStateEvents(f.type);
    const key = stateKey !== undefined ? stateKey : (f.key === "$ME" ? getUserId() : f.key);
    return room.currentState.getStateEvents(f.type, key);
  }
  const ROOM_FACT_READS = Object.freeze({
    roomIds: [], roomName: ["name"], getCreateContent: ["create"], channelMarkOf: ["create"], spaceChildIds: ["children"], roomKind: ["create"], roomsInside: ["children"], mayAddTo: ["create", "levels"],
    myMembershipIn: ["me"], getMyPowerLevel: ["create", "levels"], userLevelIn: ["create", "levels"], joinedCount: ["joined"],
    invitedCount: ["invited"], newestStampIn: ["last", "me"], roomStateEvent: ["create", "levels", "name", "joinRules"],
    getSpaceVisibility: ["joinRules"], _createdAt: ["create"], _createSenderOf: ["create"],
    encryptionEventIn: ["encryption"],
  });
  function roomIds() {
    if (!client || typeof client.getRooms !== "function") return [];
    let rooms = [];
    try { rooms = client.getRooms() || []; } catch (e) { rooms = []; }
    return rooms.map((r) => r && r.roomId).filter(Boolean);
  }
  function roomName(roomId) {
    const r = _roomOf(roomId);
    return r ? r.name : null;
  }
  function hasClient() { return !!client; }
  function myMembershipIn(roomId) {
    if (!client || typeof client.getRoom !== "function") return undefined;
    const r = _roomOf(roomId);
    if (!r) return null;
    try { return typeof r.getMyMembership === "function" ? r.getMyMembership() : undefined; } catch (e) { return undefined; }
  }
  function userLevelIn(roomId, userId) {
    if (!_roomOf(roomId)) return null;
    try {
      let cr = null;
      try { cr = _fact(roomId, "create"); } catch (e) { cr = null; }
      if (_creatorsOfEvent(cr)[userId]) return CREATOR_LEVEL;
      const pl = _fact(roomId, "levels");
      const c = pl ? pl.getContent() : {};
      const users = c.users || {};
      if (users[userId] !== undefined) return users[userId];
      return typeof c.users_default === "number" ? c.users_default : 0;
    } catch (e) { return 0; }
  }
  function joinedCount(roomId) {
    const r = _roomOf(roomId);
    if (!r || typeof r.getJoinedMemberCount !== "function") return null;
    try { return Number(r.getJoinedMemberCount()); } catch (e) { return null; }
  }
  function invitedCount(roomId) {
    const r = _roomOf(roomId);
    if (!r || typeof r.getInvitedMemberCount !== "function") return null;
    try { return Number(r.getInvitedMemberCount()); } catch (e) { return null; }
  }
  function roomStateEvent(roomId, type, stateKey) {
    const entry = ["create", "levels", "name", "joinRules"].find((k) => ROOM_FACTS[k].type === type) || ("type " + type);
    try { return _fact(roomId, entry, stateKey) || null; } catch (e) { return null; }
  }
  function encryptionEventIn(roomId) {
    const r = _roomOf(roomId);
    return (r && r.currentState) ? (_fact(roomId, "encryption") || null) : null;
  }

  // --- Block-070  Members, and what we do not ask for
  // Nothing uses typing, read receipts or who is online, so we do not ask for them. The members of a room only come
  // when we ask. A new picture of someone still comes by itself, through the rooms.
  // Rules:    Rule-039  Load the members before you read them
  const SYNC_EPHEMERAL_DROPPED = Object.freeze(["m.typing", "m.receipt"]);
  const SYNC_PRESENCE_DROPPED = Object.freeze(["m.presence"]);
  function syncFilterDefinition() {
    return { presence: { not_types: SYNC_PRESENCE_DROPPED.slice() },
      room: { ephemeral: { not_types: SYNC_EPHEMERAL_DROPPED.slice() }, state: { lazy_load_members: true } } };
  }
  function _buildSyncFilter() {
    try {
      if (typeof matrixcs === "undefined" || !matrixcs || typeof matrixcs.Filter !== "function") return null;
      const f = new matrixcs.Filter(getUserId());
      f.setDefinition(syncFilterDefinition());
      return f;
    } catch (e) { return null; }
  }

  const MEMBERS_WAIT_MS = 10000;
  let _membersLater = (fn, ms) => setTimeout(fn, ms), _membersUnlater = (h) => clearTimeout(h), _membersNow = () => Date.now();
  const _membersLoading = new Map();
  const _membersAskedAt = new Map(), _membersLimit = new Map(), _membersCool = new Map();
  const _earlyReads = [];
  const _earlyNamed = new Set();
  function _membersPartial(room) {
    if (!room) return false;
    let mine = null;
    try { mine = room.getMyMembership ? room.getMyMembership() : null; } catch (e) { mine = null; }
    // Only invited, or left: then there is no list to load.
    if (mine !== "join") return false;
    try { return typeof room.membersLoaded === "function" && !room.membersLoaded(); } catch (e) { return false; }
  }
  function _smallRoom(room) {
    try {
      const n = (Number(room.getJoinedMemberCount ? room.getJoinedMemberCount() : NaN) || 0) + (room.getInvitedMemberCount ? (Number(room.getInvitedMemberCount()) || 0) : 0);
      return n > 0 && n <= 2;
    } catch (e) { return false; }
  }
  const _tellMembers = () => { for (const fn of _memberListeners.slice()) { try { fn(null); } catch (e) {} } };
  function _loadRoomMembers(room) {
    if (!room || !_membersPartial(room) || typeof room.loadMembersIfNeeded !== "function") return Promise.resolve(true);
    const id = room.roomId;
    if (_membersLoading.has(id)) return _membersLoading.get(id);
    // It just failed. Wait the 10 seconds, or a server with trouble is asked without end.
    if (_membersCool.has(id)) return Promise.resolve(false);
    if (!_membersAskedAt.has(id)) {
      _membersAskedAt.set(id, _membersNow());
      _membersLimit.set(id, _membersLater(() => { _membersLimit.delete(id); if (_membersPartial(room)) _tellMembers(); }, MEMBERS_WAIT_MS));
    }
    let asked;
    try { asked = room.loadMembersIfNeeded(); } catch (e) { asked = Promise.reject(e); }
    const p = Promise.resolve(asked).then(() => {
      _membersLoading.delete(id);
      _membersAskedAt.delete(id);
      if (_membersLimit.has(id)) { try { _membersUnlater(_membersLimit.get(id)); } catch (e) {} _membersLimit.delete(id); }
      _tellMembers();
      if (_smallRoom(room)) for (const fn of _roomsListeners.slice()) { try { fn(); } catch (e) {} }
      return true;
    }, (e) => {
      _membersLoading.delete(id);
      Logger.warn("MatrixBridge: the members of " + _short(id) + " could not be loaded — " + ((e && (e.errcode || e.message)) || e) +
        "; asked again in " + Math.round(MEMBERS_WAIT_MS / 1000) + " s, when something reads them");
      _membersCool.set(id, _membersLater(() => { _membersCool.delete(id); if (_membersPartial(room)) _tellMembers(); }, MEMBERS_WAIT_MS));
      return false;
    });
    _membersLoading.set(id, p);
    return p;
  }
  // Someone read too early. Say it once, and load now, so that the next one can tell.
  function _earlyRead(room, why) {
    _earlyReads.push({ roomId: room.roomId, why: why || null });
    if (!_earlyNamed.has(room.roomId)) {
      _earlyNamed.add(room.roomId);
      Logger.warn("MatrixBridge: the members of " + _short(room.roomId) + " were read before they were loaded (" + (why || "a read") +
        ") — this read cannot tell; their load is asked for now");
    }
    _loadRoomMembers(room);
  }
  function _partialRooms(roomIds) {
    const rooms = [];
    for (const id of (roomIds || [])) {
      let r = null;
      try { r = (client && id) ? client.getRoom(id) : null; } catch (e) { r = null; }
      if (r && _membersPartial(r) && rooms.indexOf(r) < 0) rooms.push(r);
    }
    return rooms;
  }
  function _membersToLoad(roomIds) { return _partialRooms(roomIds).length > 0; }
  async function loadMembers(roomIds, why) {
    const rooms = _partialRooms(roomIds);
    const out = { asked: rooms.length, loaded: 0, failed: 0, waiting: 0 };
    if (!rooms.length) return out;
    let timer = null;
    const all = Promise.all(rooms.map((r) => _loadRoomMembers(r).then((ok) => { if (ok) out.loaded++; else out.failed++; })));
    const bound = new Promise((resolve) => { timer = _membersLater(() => resolve(), MEMBERS_WAIT_MS); });
    await Promise.race([all, bound]);
    if (timer !== null) { try { _membersUnlater(timer); } catch (e) {} }
    out.waiting = rooms.length - out.loaded - out.failed;
    if (out.waiting || out.failed) {
      Logger.warn("MatrixBridge: members for " + (why || "a read") + " — " + out.loaded + " of " + rooms.length + " room(s) loaded" +
        (out.waiting ? ", " + out.waiting + " not within " + Math.round(MEMBERS_WAIT_MS / 1000) + " s (still loading; a read of one cannot tell until it lands)" : "") +
        (out.failed ? ", " + out.failed + " could not be loaded" : ""));
    } else Logger.info("MatrixBridge: members loaded for " + (why || "a read") + " — " + out.loaded + " room(s)");
    return out;
  }
  // Loads nothing. membersReady does.
  function membersHeld(room) { return !!room && !_membersPartial(room); }
  function membersLate(roomId) {
    const f = _formOf(roomId);
    if (f === "stale") return null;
    if (f) return membersLate(f.spaceId);
    let room = null;
    try { room = (client && roomId) ? client.getRoom(roomId) : null; } catch (e) { room = null; }
    if (!room || !_membersPartial(room) || !_membersAskedAt.has(roomId)) return false;
    return (_membersNow() - _membersAskedAt.get(roomId)) >= MEMBERS_WAIT_MS;
  }
  function membersReady(room) {
    if (!room) return false;
    if (!_membersPartial(room)) return true;
    _loadRoomMembers(room);
    return false;
  }
  function membersOf(room, how, why) {
    if (!room) return null;
    if (_membersPartial(room)) { _earlyRead(room, why); return null; }
    try {
      const list = how === "joined" ? (room.getJoinedMembers ? room.getJoinedMembers() : null)
        : how === "all" ? (room.getMembers ? room.getMembers() : null)
        : (room.getMembersWithMembership ? room.getMembersWithMembership(how) : null);
      return Array.isArray(list) ? list : null;
    } catch (e) { return null; }
  }
  function memberIn(room, userId, why) {
    if (!room || !userId) return null;
    // Our own membership always comes with the sync.
    if (userId !== getUserId() && _membersPartial(room)) { _earlyRead(room, why); return undefined; }
    try { return (room.getMember ? room.getMember(userId) : null) || null; } catch (e) { return null; }
  }
  function memberEventIn(room, userId, why) {
    if (!room || !userId) return null;
    if (userId !== getUserId() && _membersPartial(room)) { _earlyRead(room, why); return undefined; }
    try { return (room.currentState && room.currentState.getStateEvents) ? (room.currentState.getStateEvents("m.room.member", userId) || null) : null; }
    catch (e) { return null; }
  }
  function _smallRoomIds() {
    let rooms = [];
    try { rooms = (client && client.getRooms) ? (client.getRooms() || []) : []; } catch (e) { rooms = []; }
    return rooms.filter((r) => r && r.roomId && _membersPartial(r) && _smallRoom(r)).map((r) => r.roomId);
  }

  // --- Block-071  Wait for the sync, the channels and the members
  const _syncListeners = [];
  function onSyncState(fn) { if (typeof fn === "function" && _syncListeners.indexOf(fn) < 0) _syncListeners.push(fn); }
  function syncState() { return (client && client.getSyncState) ? client.getSyncState() : null; }
  function isSynced() {
    const st = (client && client.getSyncState) ? client.getSyncState() : null;
    return st === "PREPARED" || st === "SYNCING";
  }

  async function waitForSync() {
    await _firstSync();
    const small = _smallRoomIds();
    if (small.length) await loadMembers(small, "direct messages (rooms of two or fewer)");
  }
  function _signedOutError(r) { const e = new Error("MatrixBridge: signed out before the first sync"); e.report = r; return e; }
  function _firstSync() {
    return new Promise((resolve, reject) => {
      // Signed out: say so now, and do not wait for ever.
      if (_signedOut) { reject(_signedOutError(_signedOut)); return; }
      if (!client) { resolve(); return; }
      const currentState = client.getSyncState ? client.getSyncState() : null;
      if (currentState === "PREPARED" || currentState === "SYNCING") {
        resolve();
        return;
      }
      const c = client;
      function done() { try { c.removeListener("sync", onSync); } catch (e) {} offReport(onEnded); }
      function onSync(state) {
        if (state === "PREPARED" || state === "SYNCING") { done(); resolve(); }
      }
      function onEnded(r) { if (r && r.kind === "signed-out" && r === _signedOut) { done(); reject(_signedOutError(r)); } }
      c.on("sync", onSync);
      onReport(onEnded);
    });
  }

  // The library does not tell when all channels are here. So look until the list stays the same, for at most 8
  // seconds.
  async function waitForSpaceChildren(spaceId, opts) {
    const o = opts || {};
    const needJoined  = !!o.needJoined;
    const timeoutMs   = typeof o.timeoutMs   === "number" ? o.timeoutMs   : 8000;
    const intervalMs  = typeof o.intervalMs  === "number" ? o.intervalMs  : 150;
    const settlePolls = typeof o.settlePolls === "number" ? o.settlePolls : 2;
    const notYet = (o.notWaitedFor && typeof o.notWaitedFor.has === "function") ? o.notWaitedFor : null;
    const deadline = Date.now() + timeoutMs;
    let last = -1, stable = 0;
    while (Date.now() < deadline) {
      let ready = false, metric = 0;
      const space = client ? client.getRoom(spaceId) : null;
      if (space) {
        const children = space.currentState.getStateEvents("m.space.child") || [];
        const total = children.length;
        if (total > 0) {
          if (needJoined) {
            let resolved = 0;
            for (const ch of children) {
              const rid = ch.getStateKey();
              if (rid && notYet && notYet.has(rid)) { resolved++; continue; }
              // A channel that refused us does not come by waiting.
              if (rid && (client.getRoom(rid) || _joinWaiting.has(rid))) resolved++;
            }
            metric = resolved;
            ready = resolved === total;
          } else {
            metric = total;
            ready = true;
          }
        }
      }
      if (ready && metric === last) {
        if (++stable >= settlePolls) return { ready: true, children: metric };
      } else {
        stable = ready ? 1 : 0;
      }
      last = metric;
      await new Promise(r => setTimeout(r, intervalMs));
    }
    Logger.warn("MatrixBridge: waitForSpaceChildren timed out for " + spaceId + " (needJoined=" + needJoined + ")");
    return { ready: false, children: last < 0 ? 0 : last };
  }

  async function waitForJoinedCount(roomId) {
    for (let k = 0; k < 20; k++) {
      const ms = myMembershipIn(roomId);
      if (ms === "join") {
        const j = joinedCount(roomId), i = invitedCount(roomId);
        const n = j === null ? -1 : (j || 0) + (i || 0);
        if (n > 2) return { state: "group", count: n };
        if (n === 2) return { state: "one-to-one", count: n };
      }
      await _joinSleep(250);
    }
    return { state: "unknown", count: null };
  }

  // --- Block-072  Listen to events and changes
  // No other file listens to the client itself, except the account half. Who is told something looks for itself what
  // changed.
  const _rawListeners = [];
  function onRawEvent(fn) { if (fn && !_rawListeners.includes(fn)) _rawListeners.push(fn); }
  function offRawEvent(fn) { const i = _rawListeners.indexOf(fn); if (i >= 0) _rawListeners.splice(i, 1); }
  // Such an event without anything of Matrix in it, for the middle layer. type: its DDJP kind, null when DDJP did not write it. where: the kind of channel
  // of the open room, null for any other place. For a chat: ref, where it came in. chat: "line" for a message, "deleted" for a deletion, else null. text: what stands in it.
  // sealed: it cannot be read now. gone: the message that was deleted, null when nobody can say.
  function inWords(raw, event) {
    const ch = _scopeChannels || {}, where = Object.keys(ch).find((k) => ch[k] === raw.room_id);
    return { type: raw.ddjpType || null, from: raw.sender, id: raw.event_id, at: raw.ts, place: raw.l, rank: _rankWord(raw.senderRank), where: where || null, says: raw.ddjpBody,
      ref: raw.room_id, chat: raw.type === "m.room.message" ? "line" : (raw.type === "m.room.redaction" ? "deleted" : null), text: (raw.content || {}).body,
      sealed: !!(event && event.isDecryptionFailure && event.isDecryptionFailure()), gone: raw.redacts || null };
  }

  function _rearmTurnsFor(roomId) {
    if (!roomId || !(roomId === _currentSpaceId || inScope(roomId))) return;
    try {
      if (typeof Scheduler === "undefined" || !Scheduler.rearmAll) return;
      // Who goes first depends on rank. So everything that waits for its turn gets a new turn.
      const r = Scheduler.rearmAll() || [];
      if (r.length) Logger.info("MatrixBridge: the room's ranks moved — re-armed " + r.map((x) => x.name + " in " + x.delay + "ms").join(", "));
    } catch (e) {}
  }

  const _rankListeners = [];
  const _memberListeners = [];
  function onMemberChange(fn) { if (fn && !_memberListeners.includes(fn)) _memberListeners.push(fn); }
  function onRankChange(fn) { if (fn && !_rankListeners.includes(fn)) _rankListeners.push(fn); }

  const _childListedListeners = [];
  function onChildListed(fn) { if (fn && !_childListedListeners.includes(fn)) _childListedListeners.push(fn); }
  const _channelJoinedListeners = [];
  function onChannelJoined(fn) { if (fn && !_channelJoinedListeners.includes(fn)) _channelJoinedListeners.push(fn); }

  const _roomsListeners = [];
  let _roomsWired = false;
  function _wireRoomsListeners() {
    if (_roomsWired || !client) return;
    const fire = () => { for (const fn of _roomsListeners) { try { fn(); } catch (e) {} } };
    client.on("Room", fire);
    client.on("Room.myMembership", fire);
    _roomsWired = true;
  }
  function onRoomsChanged(fn) {
    if (fn && !_roomsListeners.includes(fn)) _roomsListeners.push(fn);
    _wireRoomsListeners();
  }
  function offRoomsChanged(fn) { const i = _roomsListeners.indexOf(fn); if (i >= 0) _roomsListeners.splice(i, 1); }

  // --- Block-073  My rank, and where I write
  // My rank is the highest events channel that I can write in, and there my events go. So the owner and the bot both
  // have
  // 99 here. The real level in Matrix: getMyPowerLevel.
  function _bestWritable(channels, prefix) {
    if (!client || !channels) return { rank: -1, channelId: null, key: null };
    const me = getUserId();
    let best = { rank: -1, channelId: null, key: null };
    for (const key in channels) {
      if (key.indexOf(prefix) !== 0) continue;
      const room = client.getRoom(channels[key]);
      if (!room) continue;
      const rank = _rankFromKey(key);
      const myLevel = _userLevelInRoom(room, me);
      const sendLevel = _messageSendLevel(room);
      if (myLevel >= sendLevel && rank > best.rank) {
        best = { rank: rank, channelId: channels[key], key: key };
      }
    }
    return best;
  }

  function getRankInfo(channels) {
    const best = _bestWritable(channels, "events_");
    if (best.rank < 0) return { rank: 0, channelId: (channels && (channels.events_uncategorized || channels.events_player)) || null, key: null };
    return best;
  }

  // Every room has its own bar for deleting messages of others. The app is stricter: only of people below you.
  function mayRedactIn(roomId) {
    try {
      const room = client.getRoom(roomId);
      const ev = room && room.currentState.getStateEvents("m.room.power_levels", "");
      const pl = ev ? ev.getContent() : null;
      if (!pl) return false;
      const bar = (typeof pl.redact === "number") ? pl.redact : 50;
      return getMyPowerLevel(roomId) >= bar;
    } catch (e) { return false; }
  }

  function getCheckpointChannelId(channels) {
    return _bestWritable(channels, "checkpoints_").channelId;
  }

  function getMyRank(channels) {
    const f = _formOf(channels);
    if (f === "stale") return null;
    if (f) return f.channels ? _rankWord(getRankInfo(f.channels).rank) : null;
    return getRankInfo(channels).rank;
  }

  let _cacheRetireWired = false;
  let _bankedSweep = null;
  function _wireCacheRetire() {
    if (_cacheRetireWired || typeof StreamManager === "undefined" || !StreamManager.on) return false;
    // The engine says what it forgot. Here that also goes out of the store.
    StreamManager.on("ddjp.local.forgot", (e) => {
      try { if (typeof EventCache !== "undefined" && EventCache.retireBanked) EventCache.retireBanked(new Set((e && e.rooms) || [])); } catch (x) {}
    });
    try { if (StreamManager.setRawReader) StreamManager.setRawReader((id) => ((typeof EventCache !== "undefined" && EventCache.get) ? EventCache.get(id) : null)); } catch (x) {}
    StreamManager.on("ddjp.local.banked", () => {
      if (_bankedSweep) return;
      // Reading a room brings hundreds at once. Clean up once for all of them.
      _bankedSweep = setTimeout(() => {
        _bankedSweep = null;
        try { if (StreamManager.settleBanked) StreamManager.settleBanked(); } catch (x) {}
      }, 0);
    });
    _cacheRetireWired = true;
    return true;
  }
  function getMyPowerLevel(roomId) {
    if (!client || !roomId) return null;
    if (!_roomOf(roomId)) return null;
    const me = getUserId();
    if (!me) return null;
    let cr = null;
    try { cr = _fact(roomId, "create"); } catch (e) { cr = null; }
    if (_creatorsOfEvent(cr)[me]) return CREATOR_LEVEL;
    try {
      const pl = _fact(roomId, "levels");
      if (!pl) return null;
      const c = pl.getContent() || {};
      const users = c.users || {};
      if (users[me] !== undefined) return users[me];
      return typeof c.users_default === "number" ? c.users_default : null;
    } catch (e) { return null; }
  }
  // With the handle of the open room: where an act goes, also when no channel says that it is open to me.
  function getWriteChannelId(channels) {
    const f = _formOf(channels);
    if (f) return f === "stale" ? null : _actChannel(f.channels);
    return getRankInfo(channels).channelId;
  }

  // A name can hold anything. Some signs you cannot see turn the text around, and a very long name fills the screen.
  function _sanitizeName(name, most = 64) {
    if (typeof name !== "string" || !name) return "";
    const cleaned = name
      .replace(/[\u0000-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    return cleaned.length > most ? cleaned.slice(0, most) + "…" : cleaned;
  }

  // --- Block-074  People, and who is in Present
  // Present is the presence chat. The bot decides who is in it, by who is active. Rank does not count there.
  // Rules:    Rule-037  Ask amJoined, not whether the library has the room
  // The first part of an ID of Matrix, without the @. Screens show it. The only place where such an ID is taken apart for people to read.
  function shortName(userId) { return String(userId || "").split(":")[0].replace("@", ""); }

  function getRoster(spaceId) {
    const f = _formOf(spaceId);
    if (f === "stale") return null;
    if (f) {
      const rows = getRoster(f.spaceId);
      if (!Array.isArray(rows)) return rows;
      // "above" is one word for everybody above the ladder. behind: how many higher levels there are, only when they are not all the same.
      const over = [...new Set(rows.map((r) => r.level).filter((lv) => _rankWord(lv) === "above"))].sort((a, b) => b - a);
      return rows.map((r) => Object.assign({ ref: r.userId, name: r.name, short: shortName(r.userId), rank: _rankWord(r.level) },
        over.length > 1 && over.indexOf(r.level) >= 0 ? { behind: over.indexOf(r.level) } : {}));
    }
    const room = client ? client.getRoom(spaceId) : null;
    if (!room) return [];
    const out = [];
    const members = membersOf(room, "joined", "People (the room's members)");
    if (!members) return null;
    for (const m of members) {
      out.push({ userId: m.userId, name: _sanitizeName(m.name) || m.userId, level: _userLevelInRoom(room, m.userId) });
    }
    out.sort((a, b) => b.level - a.level);
    return out;
  }

  // The highest level that someone has anywhere in the room. A change that stopped halfway cannot make them look
  // lower.
  function getUserEffectiveRank(spaceId, channels, userId) {
    const f = _formOf(spaceId);
    if (f === "stale") return null;
    if (f) return (client && f.channels) ? _rankWord(getUserEffectiveRank(f.spaceId, f.channels, channels)) : null;
    if (!client) return 0;
    let max = 0;
    const ids = [spaceId].concat(Object.values(channels || {})).filter(Boolean);
    for (const roomId of ids) {
      const room = client.getRoom(roomId);
      if (!room) continue;
      const lvl = _userLevelInRoom(room, userId);
      if (lvl > max) max = lvl;
    }
    return max;
  }

  function _presenceChatKey() {
    const row = _channels().filter((c) => c.kind === "presence")[0];
    return row ? row.key : null;
  }

  function _desiredMembership(channelKey, level) {
    if (channelKey.indexOf("chat_") === 0) return _rankFromKey(channelKey) <= level;
    // null: rank does not decide this. With true or false, every rank change would undo what the bot did.
    if (channelKey === _presenceChatKey()) return null;
    return true;
  }

  function amJoined(roomId) {
    if (!client || !roomId) return false;
    try {
      const r = client.getRoom(roomId);
      if (!r) return false;
      if (!r.getMyMembership) return false;
      return r.getMyMembership() === "join";
    } catch (e) { return false; }
  }

  // what: "kick" or "ban".
  function levelNeededIn(roomId, what) {
    if (!client || !roomId) return null;
    try {
      const room = client.getRoom(roomId);
      if (!room) return null;
      const pl = room.currentState.getStateEvents("m.room.power_levels", "");
      if (!pl) return null;
      const c = pl.getContent() || {};
      // 50 is what Matrix takes when a room says nothing.
      return (typeof c[what] === "number") ? c[what] : 50;
    } catch (e) { return null; }
  }
  function kickLevelOf(roomId) { return levelNeededIn(roomId, "kick"); }

  function joinedMembersOf(roomId) {
    if (!client || !roomId) return null;
    const room = client.getRoom(roomId);
    if (!room) return null;
    try {
      const m = membersOf(room, "joined", "the presence chat's members");
      if (!Array.isArray(m)) return null;
      return m.map((x) => (x && x.userId) ? x.userId : null).filter(Boolean).sort();
    } catch (e) { return null; }
  }

  // Someone with an open invite was asked already. Without this they get a new invite every minute.
  function invitedMembersOf(roomId) {
    if (!client || !roomId) return null;
    const room = client.getRoom(roomId);
    if (!room) return null;
    try {
      const m = membersOf(room, "invite", "the presence chat's invites");
      if (!Array.isArray(m)) return null;
      return m.map((x) => (x && x.userId) ? x.userId : null).filter(Boolean).sort();
    } catch (e) { return null; }
  }

  async function inviteToPresence(roomId, userId) {
    if (!client || !roomId || !userId) return { ok: false, reason: "no-target" };
    try { await _paced("ranks", () => client.invite(roomId, userId)); return { ok: true }; }
    catch (e) { return { ok: false, reason: "invite-failed", detail: e && e.message }; }
  }
  async function removeFromPresence(roomId, userId) {
    if (!client || !roomId || !userId) return { ok: false, reason: "no-target" };
    // Never a ban: they come back as soon as they do something.
    try { await _paced("ranks", () => client.kick(roomId, userId, "not currently active in this room")); return { ok: true }; }
    catch (e) { return { ok: false, reason: "remove-failed", detail: e && e.message }; }
  }

  // --- Block-075  Which ranks can be given, and invites for new channels
  // Rules:    Rule-093  Give a rank only when its channels exist
  function ownChannelKeys(level) {
    try { return _channels().filter((c) => c.level === level && _desiredMembership(c.key, level) !== null).map((c) => c.key); } catch (e) { return []; }
  }
  function rankAssignable(spaceId, channels, level) {
    const f = _formOf(spaceId);
    if (f === "stale") return null;
    if (f) {
      if (!f.channels) return null;
      const lv = (typeof channels === "number") ? channels : _levelOfWord(channels);
      return (lv === null) ? { ok: false, missing: [] } : rankAssignable(f.spaceId, f.channels, lv);
    }
    const live = (spaceId && client) ? _liveChannelMap(spaceId) : {};
    const need = ownChannelKeys(level);
    try {
      let top = null;
      for (const r of Ranks.LADDER) if (r && typeof r.level === "number" && (top === null || r.level > top)) top = r.level;
      const d = _derived();
      // The bot must be able to write in every channel, so its rank waits for the last upgrade.
      if (top !== null && level === top && d && d.maxBatch > 1 && d.batches) {
        for (const n of Object.keys(d.batches)) for (const c of (d.batches[n] || [])) if (c && c.key && need.indexOf(c.key) < 0) need.push(c.key);
      }
    } catch (e) {}
    const missing = need.filter((k) => !((channels && channels[k]) || live[k]));
    return { ok: missing.length === 0, missing: missing };
  }
  // Only invites, it removes nobody. Not sure about someone? Then the next repair does it.
  async function _reconcileAfterUpgrade(spaceId, batchChannels) {
    const out = { invited: [], skipped: [] };
    const space = client && client.getRoom(spaceId); if (!space) return out;
    let pl = null;
    try { const ev = space.currentState.getStateEvents("m.room.power_levels", ""); pl = ev && ev.getContent ? ev.getContent() : null; } catch (e) { pl = null; }
    if (!pl || typeof pl !== "object") { Logger.warn("MatrixBridge: upgrade reconcile — the space's power levels cannot be read; nobody invited"); out.skipped.push("*"); return out; }
    const why = "the reconcile after an upgrade or Repair";
    const memberRooms = [spaceId].concat(Object.values(batchChannels || {}));
    if (_membersToLoad(memberRooms)) await loadMembers(memberRooms, why);
    const members = membersOf(space, "join", why);
    if (!members) { Logger.warn("MatrixBridge: upgrade reconcile — the space's members are not loaded yet; nobody invited (the next Repair invites)"); out.unloaded = ["*"]; return out; }
    for (const m of members) {
      const uid = m && m.userId; if (!uid) continue;
      const v = (pl.users && Object.prototype.hasOwnProperty.call(pl.users, uid)) ? pl.users[uid] : pl.users_default;
      if (typeof v !== "number" || !isFinite(v)) { out.skipped.push(uid); continue; }
      for (const key of Object.keys(batchChannels || {})) {
        const roomId = batchChannels[key];
        if (!roomId || !(_desiredMembership(key, v) === true || (key === _presenceChatKey() && _presenceManager(v)))) continue;
        const r = client.getRoom(roomId), mem = r ? memberIn(r, uid, why) : null, ms = mem && mem.membership;
        if (mem === undefined) { (out.unloaded = out.unloaded || []).push([uid, key]); continue; }
        if (ms === "join" || ms === "invite") continue;
        try { await _paced("ranks", () => client.invite(roomId, uid)); out.invited.push([uid, key]); } catch (e) {}
      }
    }
    if (out.invited.length || out.skipped.length) Logger.info("MatrixBridge: upgrade reconcile — invited " + out.invited.length + ", skipped " + out.skipped.length + " (level unreadable)");
    if (out.unloaded && out.unloaded.length) Logger.warn("MatrixBridge: upgrade reconcile — " + out.unloaded.length + " invite(s) not decided: the channel's members were not loaded (the next Repair decides them)");
    return out;
  }

  // --- Block-076  How fast we send
  // One pace for the whole tab, because Matrix limits an account and not a room.
  // Rules:    Rule-086  Leave a second between automatic changes
  const RANK_LIMIT_MS = 60000;   // then a rank change stops
  const RANK_POLL_MS = 250;   // how often we look if it worked
  const RANK_RESEND_MS = 10000;   // still not to be seen: send it again
  const RANK_BACKOFF_MS = [1000, 2000, 4000, 8000];   // the waits after a failure
  const PACE_MIN_MS = 1000;
  const PACE_MAX_MS = 4000;
  const _pace = { gap: PACE_MIN_MS, lastAt: null, slept: 0, until: Object.create(null) };
  let _paceNow = () => Date.now();
  const _paceListeners = [];
  function onPace(fn) { if (typeof fn === "function" && _paceListeners.indexOf(fn) < 0) _paceListeners.push(fn); }
  function _paceTell(ev) { const e = Object.assign({ at: _paceNow() }, ev); for (const fn of _paceListeners.slice()) { try { fn(e); } catch (x) {} } }
  const _sendPace = {
    wait() {
      return (_pace.lastAt === null) ? 0 : Math.max(0, _pace.gap - Math.max(_paceNow() - _pace.lastAt, _pace.slept));
    },
    waitingFor(kind) { const u = kind ? _pace.until[kind] : null; return (typeof u === "number") ? Math.max(0, u - _paceNow()) : 0; },
    sent() { _pace.lastAt = _paceNow(); _pace.slept = 0; },
    landed(kind) {
      _pace.gap = Math.max(PACE_MIN_MS, Math.floor(_pace.gap / 2));
      _paceTell({ what: "landed", kind: kind || "ranks" });
    },
    pushedBack(kind, retryAfterMs) {
      _pace.gap = Math.min(PACE_MAX_MS, _pace.gap * 2);
      const ra = (typeof retryAfterMs === "number" && isFinite(retryAfterMs) && retryAfterMs > 0) ? retryAfterMs : 0;
      const k = kind || "ranks";
      _pace.until[k] = Math.max(_pace.until[k] || 0, _paceNow() + ra);
      _paceTell({ what: "pushed", kind: k, retryAfterMs: ra });
    },
    gap() { return _pace.gap; },
  };
  const _paceCounted = (sleep) => (ms) => { _pace.slept += (typeof ms === "number" && ms > 0) ? ms : 0; return sleep(ms); };
  let _paceSleep = _paceCounted((ms) => new Promise((r) => setTimeout(r, ms)));
  const PACED_ANSWER_MS = 60000;
  let _answerLater = (fn, ms) => setTimeout(fn, ms), _answerUnlater = (h) => clearTimeout(h);
  const NO_ANSWER = "No answer from Matrix";
  function _noAnswerError(what) { return Object.assign(new Error(NO_ANSWER), { errcode: "DDJP_NO_ANSWER", noAnswer: true, what: what }); }
  // No answer after a minute counts as failed, and the next one goes. It may still have worked, so never just send it
  // again: look first.
  function _answerLimited(p, what) {
    return new Promise((resolve, reject) => {
      let over = false;
      const h = _answerLater(() => {
        if (over) return;
        over = true;
        Logger.warn("MatrixBridge: no answer from Matrix within a minute to " + what + " — what waited behind it goes on; a late answer is read back, never sent again");
        reject(_noAnswerError(what));
      }, PACED_ANSWER_MS);
      Promise.resolve(p).then((v) => {
        if (over) { Logger.info("MatrixBridge: " + what + " answered after its minute — read back like any other state"); return; }
        over = true; try { _answerUnlater(h); } catch (x) {} resolve(v);
      }, (e) => {
        if (over) return;
        over = true; try { _answerUnlater(h); } catch (x) {} reject(e);
      });
    });
  }
  let _pacedChain = Promise.resolve();
  function _paced(kind, fn) {
    const run = async () => {
      const gap = _sendPace.wait();
      if (gap > 0) await _paceSleep(gap);
      _sendPace.sent();
      try { const r = await _answerLimited(fn(), "a paced send (" + kind + ")"); _sendPace.landed(kind); return r; }
      catch (e) { if (_is429(e)) _sendPace.pushedBack(kind, _retryAfterMs(e)); throw e; }
    };
    const p = _pacedChain.then(run, run);
    _pacedChain = p.then(() => {}, () => {});
    return p;
  }
  const _evq = [];
  let _evBusy = 0;
  let _evIdle = [];
  let _evDraining = false;
  // Songs and chat go at once. Only when the server says "wait" they wait, in order, and none gets lost.
  function _eventOut(fn, kind) {
    const k = kind || "actions";
    if (!_evq.length && !_evDraining && _sendPace.waitingFor(k) <= 0) return _evTry(fn, k);
    return new Promise((resolve, reject) => {
      _evq.push({ fn: fn, kind: k, resolve: resolve, reject: reject });
      _paceTell({ what: "held", kind: k, n: _evq.length });
      _evDrain();
    });
  }
  async function _evTry(fn, kind) {
    _evBusy++;
    try {
      for (;;) {
        try { const r = await fn(); _sendPace.landed(kind); return r; }
        catch (e) {
          if (!_is429(e)) throw e;
          _sendPace.pushedBack(kind, _retryAfterMs(e));
          await _paceSleep(Math.max(_sendPace.waitingFor(kind), PACE_MIN_MS));
        }
      }
    } finally {
      _evBusy--;
      if (!_evBusy && _evIdle.length) { const w = _evIdle; _evIdle = []; for (const r of w) r(); }
    }
  }
  async function _evDrain() {
    if (_evDraining) return;
    _evDraining = true;
    try {
      while (_evq.length) {
        const it = _evq[0];
        if (_evBusy > 0) { await new Promise((r) => _evIdle.push(r)); continue; }
        const w = _sendPace.waitingFor(it.kind);
        if (w > 0) { await _paceSleep(w); continue; }
        try { it.resolve(await _evTry(it.fn, it.kind)); } catch (e) { it.reject(e); }
        _evq.shift();
        _paceTell({ what: "held", kind: it.kind, n: _evq.length });
      }
    } finally { _evDraining = false; }
  }
  // Everything that is sent from another file goes through this.
  function sendThrough(kind, fn, opts) { return (opts && opts.paced) ? _paced(kind, fn) : _eventOut(fn, kind); }

  // --- Block-077  Change a rank
  // First the level, in the space and in every channel. Then who may be in which channel. What is right already is not
  // sent. So doing it again is also the repair.
  // Rules:    Rule-070  One rank change at a time, until it is read back
  //           Rule-037  Ask amJoined, not whether the library has the room
  let _rankSleep = _paceCounted((ms) => new Promise((r) => setTimeout(r, ms)));
  let _rankLater = (fn, ms) => setTimeout(fn, ms);
  let _rankUnlater = (h) => clearTimeout(h);
  let _rankRun = null;
  function _is429(e) { return !!e && (e.httpStatus === 429 || e.errcode === "M_LIMIT_EXCEEDED" || !!(e.data && e.data.errcode === "M_LIMIT_EXCEEDED")); }
  // The server says no and means it. Do not ask again.
  function _rankRefused(e) { return !!e && typeof e.httpStatus === "number" && e.httpStatus >= 400 && e.httpStatus < 500 && !_is429(e); }
  function _retryAfterMs(e) {
    const v = (e && e.data && typeof e.data.retry_after_ms === "number") ? e.data.retry_after_ms : (e && typeof e.retry_after_ms === "number" ? e.retry_after_ms : null);
    return (typeof v === "number" && isFinite(v) && v >= 0) ? v : null;
  }
  function _rankAlready(kind, e) {
    const t = String((e && (e.message || (e.data && e.data.error))) || "");
    if (kind === "in") return /already (in|joined|invited|a member)/i.test(t);
    if (kind === "out") return /not (in|a member of) (the|this) room|is not in the room|not joined/i.test(t);
    return false;
  }
  function _rankStepLabel(s) {
    const where = s.key === "space" ? "the room" : String(s.key).replace(/_/g, "-");
    return (s.kind === "level" ? "level in " : (s.kind === "in" ? "invite to " : "removal from ")) + where;
  }
  function _rankLevelRooms(spaceId, channels) {
    const out = [{ roomId: spaceId, key: "space" }];
    for (const key of Object.keys(channels || {}).filter((k) => channels[k])) {
      // Are we not in Present ourselves? Then we cannot set a level there, and do not have to.
      if (key === _presenceChatKey() && !amJoined(channels[key])) continue;
      out.push({ roomId: channels[key], key: key });
    }
    return out;
  }
  function _rankSteps(spaceId, channels, level) {
    const keys = Object.keys(channels || {}).filter((k) => channels[k]);
    const steps = _rankLevelRooms(spaceId, channels).map((r) => ({ kind: "level", roomId: r.roomId, key: r.key }));
    steps.push({ kind: "in", roomId: spaceId, key: "space" });
    for (const key of keys) {
      const want = _desiredMembership(key, level);
      if (want === null) { if (key === _presenceChatKey() && _presenceManager(level)) steps.push({ kind: "in", roomId: channels[key], key: key }); continue; }
      steps.push({ kind: want ? "in" : "out", roomId: channels[key], key: key });
    }
    return steps;
  }
  function _rankInPlace(s, userId, level) {
    if (!amJoined(s.roomId)) return false;
    const room = client.getRoom(s.roomId);
    if (!room) return false;
    if (s.kind === "level") return _userLevelInRoom(room, userId) === level;
    let ms = null;
    const m = memberIn(room, userId, "a rank change");
    if (m === undefined) return false;
    ms = m && m.membership ? m.membership : null;
    if (s.kind === "in") return ms === "join" || ms === "invite";
    return !ms || ms === "leave" || ms === "ban";
  }
  function _rankSend(s, userId, level) {
    if (s.kind === "level") {
      const room = client.getRoom(s.roomId);
      const plEvent = room.currentState.getStateEvents("m.room.power_levels", "");
      const pl = plEvent ? Object.assign({}, plEvent.getContent()) : {};
      pl.users = Object.assign({}, pl.users);
      pl.users[userId] = level;
      return client.sendStateEvent(s.roomId, "m.room.power_levels", pl, "");
    }
    if (s.kind === "in") return client.invite(s.roomId, userId);
    return client.kick(s.roomId, userId, "rank below this channel");
  }
  function stopRankChange() {
    const run = _rankRun;
    if (!run) return false;
    run.stopped = true;
    if (run.wake) run.wake();
    return true;
  }
  function _presenceManager(level) { return typeof level === "number" && level >= Ranks.levelOf("owner"); }
  async function _runRankSteps(list, userId, level, o) {
    const run = { stopped: false, cut: false, wake: null };
    _rankRun = run;
    const cutTimer = _rankLater(() => { run.cut = true; if (run.wake) run.wake(); }, RANK_LIMIT_MS);
    const over = () => run.stopped || run.cut;
    // Ends with an answer, when the minute is over, or when the room is left.
    const until = (p) => new Promise((resolve) => {
      let fin = false;
      const end = (r) => { if (!fin) { fin = true; if (run.wake === wake) run.wake = null; resolve(r); } };
      const wake = () => end({ cut: true });
      run.wake = wake;
      if (over()) { end({ cut: true }); return; }
      Promise.resolve(p).then((v) => end({ ok: true, v: v }), (e) => end({ ok: false, e: e }));
    });
    const steps = list.map((s) => Object.assign(s, { done: false, accepted: false, acceptedAt: 0, tries: 0, error: null, refused: false }));
    const total = steps.length;
    const memberRooms = steps.filter((s) => s.kind !== "level").map((s) => s.roomId);
    if (_membersToLoad(memberRooms)) await until(loadMembers(memberRooms, "a rank change"));
    let shown = -1, polls = 0;
    const report = () => {
      let n = 0;
      for (const s of steps) { if (!s.done && _rankInPlace(s, userId, level)) s.done = true; if (s.done) n++; }
      if (n !== shown) { shown = n; try { if (typeof o.onProgress === "function") o.onProgress(n, total); } catch (e) {} }
      return n;
    };
    const attempt = async (s) => {
      if (over()) return;
      if (!amJoined(s.roomId)) { s.error = "this account is not in that room"; return; }
      { const gap = _sendPace.wait(); if (gap > 0 && (await until(_rankSleep(gap))).cut) return; }
      s.tries++;
      _sendPace.sent();
      let r;
      try { r = await until(_rankSend(s, userId, level)); } catch (e) { r = { ok: false, e: e }; }
      if (r.cut) { s.error = run.stopped ? "in flight when stopped" : NO_ANSWER; return; }
      if (r.ok || _rankAlready(s.kind, r.e)) { _sendPace.landed("ranks"); s.accepted = true; s.acceptedAt = polls; s.error = null; return; }
      const e = r.e;
      s.error = (e && (e.errcode || e.message)) || "failed";
      if (_rankRefused(e)) { s.refused = true; return; }
      if (_is429(e)) _sendPace.pushedBack("ranks", _retryAfterMs(e));
      const ra = _is429(e) ? _retryAfterMs(e) : null;
      await until(_rankSleep(ra !== null ? ra : RANK_BACKOFF_MS[Math.min(s.tries - 1, RANK_BACKOFF_MS.length - 1)]));
    };
    report();
    for (const s of steps) {
      if (over()) break;
      if (s.done) continue;
      await attempt(s);
      report();
    }
    while (!over()) {
      if (report() === total) break;
      const live = steps.filter((s) => !s.done && !s.refused && amJoined(s.roomId));
      if (!live.length) break;
      await until(_rankSleep(RANK_POLL_MS));
      polls++;
      for (const s of live) {
        if (over()) break;
        if (s.done || _rankInPlace(s, userId, level)) continue;
        // Accepted, but nothing to see of it: send it again.
        if (!s.accepted || polls - s.acceptedAt >= RANK_RESEND_MS / RANK_POLL_MS) { s.accepted = false; await attempt(s); }
      }
    }
    try { _rankUnlater(cutTimer); } catch (e) {}
    if (_rankRun === run) _rankRun = null;
    const done = report();
    const missing = steps.filter((s) => !s.done);
    return { run: run, steps: steps, total: total, done: done, missing: missing };
  }
  async function assignRank(spaceId, channels, userId, level, opts) {
    const f = _formOf(spaceId);
    if (f) return f === "stale" ? null : assignRank(f.spaceId, f.channels, channels, userId, level);
    if (typeof level === "string") level = _levelOfWord(level);
    const o = opts || {};
    const gate = rankAssignable(spaceId, channels, level);
    if (!gate.ok) {
      Logger.warn("MatrixBridge: refused to assign level " + level + " — its channels do not all exist yet (" + gate.missing.join(", ") + "); upgrade the room first");
      return { ok: false, reason: "upgrade-first", missing: gate.missing, done: 0, total: 0, failed: [] };
    }
    const { run, steps, total, done, missing } = await _runRankSteps(_rankSteps(spaceId, channels, level), userId, level, o);
    if (!missing.length) {
      const pk = _presenceChatKey(), outside = !!(pk && channels && channels[pk] && !steps.some((s) => s.key === pk && s.kind === "level"));
      Logger.info("MatrixBridge: assigned " + userId + " to level " + level + " (all channels reconciled — " + total + " of " + total + " steps confirmed)" +
        (outside ? " — the presence chat is the bot's and this account is not in it: its level there is not set" : ""));
      return { ok: true, done: done, total: total, failed: [] };
    }
    const unreachable = missing.some((s) => !s.refused && !amJoined(s.roomId));
    const reason = run.stopped ? "stopped" : (run.cut ? "limit" : (unreachable ? "unreachable" : "refused"));
    const why = run.stopped ? "stopped when the room was left" : (run.cut ? "stopped at the 1-minute limit"
      : (unreachable ? "stopped: this account cannot reach every room it needs" : "stopped: the server refused a step"));
    const failed = missing.map((s) => ({ key: s.key, kind: s.kind, label: _rankStepLabel(s), error: s.error }));
    Logger.warn("MatrixBridge: rank change for " + userId + " to level " + level + " " + why + " — " + done + " of " + total +
      " steps confirmed; not confirmed: " + failed.map((f) => f.label + (f.error ? " (" + f.error + ")" : "")).join(", "));
    return { ok: false, reason: reason, done: done, total: total, failed: failed };
  }

  // --- Block-078  What every channel says about someone's rank
  // For the red ring. at: when it was set, by the clock of the server. before: we only know that it was before this
  // time.
  // unnamed: this channel does not name the person, so it says nothing.
  function _levelIn(c, userId) {
    if (!c || typeof c !== "object") return null;
    if (c.users && typeof c.users === "object" && typeof c.users[userId] === "number") return c.users[userId];
    return (typeof c.users_default === "number") ? c.users_default : 0;
  }
  const FIRST_PL_MS = 60000;
  function _named(c, userId) { return !!(c && typeof c === "object" && c.users && typeof c.users === "object" && typeof c.users[userId] === "number"); }
  function _levelSetAt(room, userId) {
    const held = [], seen = Object.create(null);
    let made = null;
    try { const c = room.currentState.getStateEvents("m.room.create", ""); made = (c && typeof c.getTs === "function") ? c.getTs() : null; } catch (e) { made = null; }
    let cur = null;
    try { const p = room.currentState.getStateEvents("m.room.power_levels", ""); cur = p && typeof p.getContent === "function" ? p.getContent() : null; } catch (e) { cur = null; }
    if (!_named(cur, userId)) return { at: (typeof made === "number") ? made : null, before: null, unnamed: true, made: made };
    const add = (e) => {
      try {
        if (!e || typeof e.getTs !== "function" || typeof e.getContent !== "function") return;
        if (typeof e.getType === "function" && e.getType() !== "m.room.power_levels") return;
        if (typeof e.getStateKey === "function" && e.getStateKey() !== "") return;
        const id = typeof e.getId === "function" ? e.getId() : null;
        if (id && seen[id]) return;
        if (id) seen[id] = true;
        held.push(e);
      } catch (x) {}
    };
    try { add(room.currentState.getStateEvents("m.room.power_levels", "")); } catch (e) {}
    try { const tl = (room.getLiveTimeline && room.getLiveTimeline()) ? room.getLiveTimeline().getEvents() : []; for (const e of (tl || [])) add(e); } catch (e) {}
    held.sort((a, b) => b.getTs() - a.getTs());
    for (const e of held) {
      const un = (typeof e.getUnsigned === "function" && e.getUnsigned()) || {};
      if (!un.prev_content || typeof un.prev_content !== "object") {
        // The first list of levels, made together with the room. So this is when it was set.
        const first = !un.replaces_state && typeof made === "number" && Math.abs(e.getTs() - made) <= FIRST_PL_MS;
        if (first) return { at: e.getTs(), before: null, unnamed: false, made: made };
        return { at: null, before: e.getTs(), unnamed: false, made: made };
      }
      if (_levelIn(e.getContent(), userId) !== _levelIn(un.prev_content, userId)) return { at: e.getTs(), before: null, unnamed: false, made: made };
    }
    return { at: null, before: held.length ? held[held.length - 1].getTs() : null, unnamed: false, made: made };
  }
  const _setAtMemo = new Map();
  // Every picture on the screen asks this, so keep the answer.
  function _levelSetAtMemo(room, roomId, userId) {
    let k = null;
    try {
      const p = room.currentState.getStateEvents("m.room.power_levels", "");
      const tl = (room.getLiveTimeline && room.getLiveTimeline()) ? room.getLiveTimeline().getEvents() : [];
      const last = (tl && tl.length && typeof tl[tl.length - 1].getId === "function") ? tl[tl.length - 1].getId() : "";
      k = roomId + "|" + userId + "|" + ((p && typeof p.getId === "function") ? p.getId() : "") + "|" + (tl ? tl.length : 0) + "|" + last;
    } catch (e) { k = null; }
    if (k !== null && _setAtMemo.has(k)) return _setAtMemo.get(k);
    const v = _levelSetAt(room, userId);
    if (k !== null) { if (_setAtMemo.size > 500) _setAtMemo.clear(); _setAtMemo.set(k, v); }
    return v;
  }
  function rankReadings(spaceId, channels, userId) {
    const f = _formOf(spaceId);
    if (f === "stale") return null;
    if (f) {
      const rows = f.channels ? rankReadings(f.spaceId, f.channels, channels) : null;
      if (!rows) return null;
      // step: 0 for the highest level among these, 1 for the next. A word alone does not tell which of two is higher.
      const levels = [...new Set(rows.map((r) => r.level))].sort((a, b) => b - a);
      return rows.map((r) => ({ key: r.key, rank: _rankWord(r.level), step: levels.indexOf(r.level), at: r.at, before: r.before, unnamed: r.unnamed, made: r.made }));
    }
    if (!client || !spaceId || !userId) return null;
    const read = [];
    for (const r of _rankLevelRooms(spaceId, channels)) {
      if (!amJoined(r.roomId)) continue;
      const room = client.getRoom(r.roomId);
      // The maker of a room stands in no list of levels, so nothing can be wrong there.
      if (!room || _creatorsOf(room)[userId]) continue;
      read.push({ key: r.key, roomId: r.roomId, room: room, level: _userLevelInRoom(room, userId) });
    }
    const same = read.every((r) => r.level === (read[0] && read[0].level));
    return read.map((r) => {
      // All the same, as nearly always? Then nobody needs to know when.
      const set = same ? { at: null, before: null, unnamed: null, made: null } : _levelSetAtMemo(r.room, r.roomId, userId);
      return { key: r.key, level: r.level, at: set.at, before: set.before, unnamed: set.unnamed, made: set.made };
    });
  }

  // --- Block-079  Kick or ban from every channel
  // One channel that stays open looks like a success, but this person can still write there. So it only counts when
  // all are
  // read back as closed, and the open ones are named. Finish it by doing it again. Never undo it: that lets the person in.
  function _membershipIn(roomId, userId) {
    try {
      const room = client ? client.getRoom(roomId) : null;
      if (!room) return null;
      const m = memberIn(room, userId, "a kick or ban's read-back");
      if (!m) return null;
      return m.membership || null;
    } catch (e) { return null; }
  }

  function _memberActionRooms(spaceId, channels) {
    const out = [];
    // The space first. As long as it is open, this person can join its channels again.
    if (spaceId) out.push({ key: "space", roomId: spaceId });
    for (const key in (channels || {})) {
      if (channels[key]) out.push({ key: key, roomId: channels[key] });
    }
    return out;
  }

  const NO_BAN_REASON = "banned from this room";   // what Matrix gets when nobody gave a reason
  async function _memberAction(op, spaceId, channels, userId, reason) {
    const rooms = _memberActionRooms(spaceId, channels);
    const done = [], failed = [], unverified = [];
    const wanted = (op === "ban") ? "ban" : "leave";
    if (_membersToLoad(rooms.map((r) => r.roomId))) await loadMembers(rooms.map((r) => r.roomId), "a kick or ban");

    for (const r of rooms) {
      try {
        if (op === "ban") await _paced("membership", () => client.ban(r.roomId, userId, reason || NO_BAN_REASON));
        else await _paced("membership", () => client.kick(r.roomId, userId, reason || "removed from this room"));
      } catch (e) {
        // Go on with the others. An error can also mean that this person was out already.
        Logger.warn("MatrixBridge: " + op + " failed for " + r.roomId + ": " + e.message);
      }
      const m = _membershipIn(r.roomId, userId);
      if (m === null) unverified.push(r.roomId);
      else if (m === wanted || m === "ban") done.push(r.roomId);
      else failed.push(r.roomId);
    }

    const ok = (done.length === rooms.length);
    if (!ok) {
      Logger.warn("MatrixBridge: " + op + " of " + userId + " is INCOMPLETE — " + done.length +
        " of " + rooms.length + " rooms closed; still open: " +
        failed.concat(unverified).join(", "));
    } else {
      Logger.info("MatrixBridge: " + op + "ned " + userId + " across all " + rooms.length + " rooms");
    }
    return {
      ok: ok, op: op, total: rooms.length, closed: done.length,
      failed: failed, unverified: unverified,
      reason: ok ? null : (op + "-incomplete"),
    };
  }

  // With the handle of the open room: (handle, person, reason).
  async function banFromRoom(spaceId, channels, userId, reason) {
    const f = _formOf(spaceId);
    if (f) return f === "stale" ? null : _memberAction("ban", f.spaceId, f.channels, channels, userId);
    return _memberAction("ban", spaceId, channels, userId, reason);
  }
  async function kickFromRoom(spaceId, channels, userId, reason) {
    const f = _formOf(spaceId);
    if (f) return f === "stale" ? null : _memberAction("kick", f.spaceId, f.channels, channels, userId);
    return _memberAction("kick", spaceId, channels, userId, reason);
  }

  // --- Block-3301  Does Matrix let me ban in this room
  // A ban goes to the room itself and to every channel, so one that says no is a no. They can differ: a channel keeps the
  // level it was made with. A channel that I am not in says nothing.
  function mayBanIn(spaceId, channels) {
    const f = _formOf(spaceId);
    if (f) return f === "stale" || !f.channels ? null : mayBanIn(f.spaceId, f.channels);
    if (!amJoined(spaceId)) return false;
    return _memberActionRooms(spaceId, channels).filter((r) => amJoined(r.roomId)).every((r) => {
      const need = levelNeededIn(r.roomId, "ban");
      return need !== null && _userLevelInRoom(client.getRoom(r.roomId), getUserId()) >= need;
    });
  }

  // --- Block-3302  Who is banned
  // Matrix keeps this by itself: the last event about a banned person says who did it, when and why. So nothing is saved
  // here, and it is asked only when somebody wants to see it. null: it could not be read. That is not an empty list.
  // only: null, or the channels of somebody who is banned there and not in the room itself. This tab knows those already.
  // Rules:    Rule-009  "I cannot tell" is a real answer
  async function banLog(spaceId, channels) {
    const f = _formOf(spaceId);
    if (f) return f === "stale" ? null : banLog(f.spaceId, f.channels);
    if (!client || !spaceId || typeof client.members !== "function") return null;
    let list = null;
    try { const answer = await _answerLimited(client.members(spaceId, "ban"), "the list of banned people"); list = answer ? answer.chunk : null; }
    catch (e) { Logger.warn("MatrixBridge: the list of banned people could not be read — " + ((e && (e.errcode || e.message)) || e)); return null; }
    if (!Array.isArray(list)) { Logger.warn("MatrixBridge: the list of banned people came without a list in it"); return null; }
    const row = (who, by, at, reason, only) => {
      const why = (typeof reason === "string" && reason !== NO_BAN_REASON) ? _sanitizeName(reason.replace(/\s+/g, " "), 300) : "";
      return { who: who, by: (typeof by === "string" && by) ? by : null, at: (typeof at === "number" && isFinite(at) && at > 0) ? at : null, reason: why || null, only: only };
    };
    const rows = new Map();
    for (const e of list) {
      if (!e || typeof e.state_key !== "string" || !e.content || e.content.membership !== "ban") continue;
      rows.set(e.state_key, row(e.state_key, e.sender, e.origin_server_ts, e.content.reason, null));
    }
    for (const key in (channels || {})) {
      const room = _roomOf(channels[key]);
      if (!room || !membersHeld(room)) continue;
      for (const m of (membersOf(room, "ban", "the list of banned people") || [])) {
        const had = rows.get(m.userId), e = memberEventIn(room, m.userId, "the list of banned people");
        if (!e || (had && !had.only)) continue;
        const one = row(m.userId, e.getSender(), e.getTs(), e.getContent().reason, (had ? had.only : []).concat(key));
        // The last channel that was closed tells it best.
        rows.set(m.userId, (had && had.at > one.at) ? Object.assign(had, { only: one.only }) : one);
      }
    }
    return [...rows.values()].sort((a, b) => (b.at || 0) - (a.at || 0));
  }

  // --- Block-080  The table of channels
  // level: what you need to write there. Batch 1 is made with the room, 2 and 3 are the upgrades. gates: a bar that
  // differs
  // from the normal one.
  // Rules:    Rule-011  Channels stand only in the channel table
  //           Rule-106  Change what a room accepts? New room format
  // History:  History-011  Staff have no settings channel
  const CREATION_DELAY_MS = 20000;   // a pause between two channels, or Matrix stops us

  // Matrix lets an account make about ten rooms at once. So keep a batch below that, with the space counted in
  // batch 1.
  // A room that has a batch already does not get what you add to it later. So a change here needs a new ROOM_FORMAT.
  const B1_CHANNELS = [
    { kind: "events",      slug: "uncategorized", key: "events_uncategorized",    level: 0,   batch: 1 },
    { kind: "events",      slug: "owner",         key: "events_owner",            level: 99,  batch: 1 },
    { kind: "checkpoints", slug: "uncategorized", key: "checkpoints_uncategorized", level: 0, batch: 1 },
    { kind: "checkpoints", slug: "owner",         key: "checkpoints_owner",       level: 99,  batch: 1 },
    { kind: "chat",        slug: "uncategorized", key: "chat_uncategorized",      level: 0,   batch: 1, gates: { redact: 60 } },
    { kind: "settings",    slug: "owner",         key: "settings_owner",          level: 99,  batch: 1 },
    // The list of played songs. It is no part of the room.
    { kind: "history",     slug: "owner",         key: "history_owner",           level: 99,  batch: 1 },
    { kind: "events",      slug: "guest",         key: "events_guest",            level: 10,  batch: 2 },
    { kind: "checkpoints", slug: "guest",         key: "checkpoints_guest",       level: 10,  batch: 2 },
    { kind: "chat",        slug: "guest",         key: "chat_guest",              level: 10,  batch: 2, gates: { redact: 60 } },
    { kind: "events",      slug: "player",        key: "events_player",           level: 20,  batch: 2 },
    { kind: "checkpoints", slug: "player",        key: "checkpoints_player",      level: 20,  batch: 2 },
    { kind: "events",      slug: "vip",           key: "events_vip",              level: 40,  batch: 2 },
    { kind: "checkpoints", slug: "vip",           key: "checkpoints_vip",         level: 40,  batch: 2 },
    { kind: "events",      slug: "staff",         key: "events_staff",            level: 60,  batch: 3 },
    { kind: "checkpoints", slug: "staff",         key: "checkpoints_staff",       level: 60,  batch: 3 },
    { kind: "events",      slug: "high-staff",    key: "events_high_staff",       level: 80,  batch: 3 },
    { kind: "checkpoints", slug: "high-staff",    key: "checkpoints_high_staff",  level: 80,  batch: 3 },
    { kind: "chat",        slug: "staff",         key: "chat_staff",              level: 60,  batch: 3, gates: { redact: 60 } },
    // Present: everyone who is in may write.
    { kind: "presence",    slug: "chat",          key: "presence_chat",           level: 0,   batch: 3, gates: { redact: 60 } },
  ];

  function channelName(kind, slug) { return kind + "-" + slug; }
  function channelKey(kind, slug)  { return kind + "_" + String(slug).replace(/-/g, "_"); }
  function channelKeyFromName(name) { return String(name || "").replace(/-/g, "_"); }

  // Each engine has its own table, and a room can also be made for an engine that does not run now. So ask here every
  // time, and never keep the answer.
  function _channels(modeId) {
    try {
      if (typeof Backends !== "undefined" && Backends.planFor) {
        const p = Backends.planFor(modeId || Backends.active());
        if (p && p.length) return p;
      }
    } catch (e) {}
    return B1_CHANNELS;
  }
  const _derivedCache = new WeakMap();
  function _derived(modeId) {
    const rows = _channels(modeId);
    let d = _derivedCache.get(rows);
    if (d) return d;
    const levelBySlug = {};
    for (const c of rows) levelBySlug[c.slug] = c.level;
    const eventsKeyByLevel = {};
    for (const c of rows) if (c.kind === "events") eventsKeyByLevel[c.level] = c.key;
    const creation = rows.filter((c) => c.batch === 1);
    const batches = {};
    for (const c of rows) {
      if (typeof c.batch === "number" && c.batch > 1) (batches[c.batch] = batches[c.batch] || []).push(c);
    }
    let maxBatch = 1;
    for (const c of rows) if (typeof c.batch === "number" && c.batch > maxBatch) maxBatch = c.batch;
    d = { rows, levelBySlug, eventsKeyByLevel, creation, total: creation.length, batches, maxBatch };
    _derivedCache.set(rows, d);
    return d;
  }

  function eventsKeyForLevel(level) {
    const lv = (typeof level === "string" && level) ? Ranks.levelOfWord(level) : level;
    return _derived().eventsKeyByLevel[lv] || null;
  }
  // New rooms are made from this copy. A field that you forget here is missing in all of them.
  function channelTaxonomy() {
    return _channels().map(c => Object.assign({ kind: c.kind, slug: c.slug, key: c.key, level: c.level, batch: c.batch },
      c.gates ? { gates: Object.assign({}, c.gates) } : {}));
  }

  function CREATION_CHANNELS(modeId) { return _derived(modeId).creation; }
  function TOTAL_CHANNELS(modeId) { return _derived(modeId).total; }

  function creationPlan(existingChannels, modeId) {
    const have = (existingChannels && typeof existingChannels === "object") ? existingChannels : {};
    const todo = CREATION_CHANNELS(modeId).filter(it => !have[it.key]);
    const done = TOTAL_CHANNELS(modeId) - todo.length;
    return { todo, total: TOTAL_CHANNELS(modeId), done, complete: todo.length === 0 };
  }

  // --- Block-081  Progress, and waiting while making a room
  let _creating = false;   // also when repairing: one at a time
  let _createMode = null;   // the engine of the room that is being made
  let _onProgress = null;

  function onProgress(fn) { _onProgress = fn; }

  function _reportProgress(completed, label, modeId) {
    if (_onProgress) _onProgress(completed, TOTAL_CHANNELS(modeId), label);
  }

  async function _delay() {
    await new Promise(resolve => setTimeout(resolve, CREATION_DELAY_MS));
  }

  async function _createWithRetry(createFn, label) {
    const waits = [30000, 60000];
    let attempt = 0;
    for (;;) {
      try {
        return await createFn();
      } catch (e) {
        const isRateLimit =
          e.errcode === "M_LIMIT_EXCEEDED" ||
          e.httpStatus === 429 ||
          (e.message && e.message.includes("429")) ||
          (e.message && e.message.toLowerCase().includes("too many requests"));
        if (isRateLimit && attempt < waits.length) {
          const serverWait = e.retryAfterMs || (e.data && e.data.retry_after_ms);
          const waitMs = serverWait ? serverWait + 2000 : waits[attempt];
          const waitUntil = Date.now() + waitMs;
          Logger.warn("MatrixBridge: rate limited on " + label +
            " (attempt " + (attempt + 1) + ") — waiting " + Math.round(waitMs / 1000) + "s");
          if (_onProgress) _onProgress(null, TOTAL_CHANNELS(_createMode), "Rate limited — retrying in ", waitUntil);
          await new Promise(resolve => setTimeout(resolve, waitMs));
          attempt++;
        } else {
          throw e;
        }
      }
    }
  }

  // --- Block-082  Which channel is this
  // The level of the channel where an event comes in is the rank of who sent it. A message cannot say its own rank.
  function _rankFromName(name) {
    if (!name) return 0;
    const dash = name.indexOf("-");
    if (dash < 0) return 0;
    const slug = name.slice(dash + 1);
    const _lbs = _derived().levelBySlug;
    return _lbs[slug] !== undefined ? _lbs[slug] : 0;
  }
  function _rankFromKey(key) {
    const us = key.indexOf("_");
    if (us < 0) return 0;
    const slug = key.slice(us + 1).replace(/_/g, "-");
    const _lbs = _derived().levelBySlug;
    return _lbs[slug] !== undefined ? _lbs[slug] : 0;
  }
  function _channelRank(room) {
    return room ? _rankFromName(room.name) : 0;
  }

  function _isSpineChannel(room) {
    const n = room && room.name ? room.name : "";
    return n.indexOf("events-") === 0 || n.indexOf("checkpoints-") === 0 || n.indexOf("settings-") === 0;
  }

  function _isChatChannel(room) {
    const n = room && room.name ? room.name : "";
    if (n.indexOf("chat-") === 0) return true;
    // The name of Present does not start with chat-. Without this its text is kept on the device.
    const pKey = _presenceChatKey();
    return !!(n && pKey && channelKeyFromName(n) === pKey);
  }

  function _isHistoryChannel(room) {
    const n = room && room.name ? room.name : "";
    if (!n) return false;
    const k = channelKeyFromName(n);
    try { return _channels().some((c) => c && c.kind === "history" && c.key === k); } catch (e) { return false; }
  }

  // --- Block-083  Own events wait for the server
  // fold: it may go into the room. defer: not yet, but it comes again.
  // Rules:    Rule-081  Use own events only when the server confirms them
  const PENDING_STATUSES = { sending: 1, queued: 1, encrypting: 1, not_sent: 1, cancelled: 1 };
  function deliveryState(status, eventId) {
    if (typeof eventId === "string" && eventId.indexOf("~") === 0) return { fold: false, defer: false, why: "placeholder-id" };
    if (status && PENDING_STATUSES[status]) return { fold: false, defer: false, why: "pending" };
    if (status === "sent") return { fold: false, defer: true, why: "sent-but-our-stamp" };
    if (status) return { fold: false, defer: true, why: "unknown-status:" + status };
    return { fold: true, defer: false, why: "confirmed" };
  }

  const DEFER_MAX_MS = 4000;   // must stay shorter than the shortest time a song can play
  function deferralExpired(deferredAt, now, maxMs) {
    if (!deferredAt) return false;
    const cap = (typeof maxMs === "number" && maxMs > 0) ? maxMs : DEFER_MAX_MS;
    return (now - deferredAt) > cap;
  }
  const _deferred = Object.create(null);
  let _deferSweep = null;
  function _noteDeferred(eventId, room) {
    if (_deferred[eventId]) return;
    _deferred[eventId] = { at: Date.now(), room: room };
    if (_deferSweep) return;
    _deferSweep = setInterval(_sweepDeferred, 1000);
  }
  function _clearDeferred(eventId) {
    if (!_deferred[eventId]) return;
    delete _deferred[eventId];
    if (!Object.keys(_deferred).length && _deferSweep) { clearInterval(_deferSweep); _deferSweep = null; }
  }
  function _sweepDeferred() {
    const now = Date.now();
    for (const id in _deferred) {
      const d = _deferred[id];
      if (!deferralExpired(d.at, now, DEFER_MAX_MS)) continue;
      delete _deferred[id];
      // The server never confirmed it. A time that is a little wrong is better than losing the event.
      Logger.warn("MatrixBridge: admitting " + id + " without a confirmed server stamp — the sync " +
        "echo never came back within " + DEFER_MAX_MS + "ms. Its timestamp is this device's clock, " +
        "so anything this client seals over it may not match what the room derives");
      try {
        const room = d.room;
        const client_ = client;
        const ev = (room && client_ && room.findEventById) ? room.findEventById(id) : null;
        // false: the bot may not act on something this late.
        if (ev && room) _ingestSpineEvent(ev, room, false);
      } catch (e) {}
    }
    if (!Object.keys(_deferred).length && _deferSweep) { clearInterval(_deferSweep); _deferSweep = null; }
  }

  // --- Block-084  Get back what was deleted
  // Rules:    Rule-020  Deleting or editing never changes a room
  function spineRestoreDecision(isRedacted, hasVerifiedOriginal) {
    if (!isRedacted) return "ingest";
    return hasVerifiedOriginal ? "restore" : "gap";
  }

  const _vouchers = {};
  // A copy that someone else had. It can come before we are able to check it, so it is kept anyway.
  function submitVoucher(eventId, candidateBody, from) {
    if (!eventId || !candidateBody || typeof candidateBody !== "object") return false;
    (_vouchers[eventId] = _vouchers[eventId] || []).push(candidateBody);
    try {
      if (typeof Vouch !== "undefined") {
        const expected = Vouch.expectedHashFor(eventId, _heldHere());
        if (expected && Vouch.acceptOriginal(eventId, candidateBody, _heldHere())) {
          const og = candidateBody.og;
          const rec = _addVoucherRecord(_integrity[eventId], {
            eventId: eventId,
            from: from || null,
            rank: (og && typeof og.rk === "number") ? og.rk : null,
            ts: (typeof candidateBody.l === "number") ? candidateBody.l : 0,
          });
          _flagIntegrity(Object.assign({ status: "recoverable" }, rec));
        }
      }
    } catch (e) {}
    return true;
  }

  function _verifiedOriginalFor(eventId) {
    // Our own copy, from before anyone could delete it.
    const c = EventCache.get(eventId);
    if (c && c.event_id === eventId && c.content && typeof c.content.body === "string") return c;
    const cands = _vouchers[eventId];
    if (cands && cands.length && typeof Vouch !== "undefined") {
      // The fingerprint that other events of the room name. None, or two that differ? Then no copy is good. So a liar can
      // stop a repair, but never bring in something false.
      const expected = Vouch.expectedHashFor(eventId, _heldHere());
      if (expected) {
        for (const body of cands) {
          if (Vouch.acceptOriginal(eventId, body, _heldHere())) {
            const l = (body && typeof body.l === "number") ? body.l : 0;
            return { event_id: eventId, content: { body: JSON.stringify(body) }, l: l, __voucher: true };
          }
        }
      }
    }
    return null;
  }

  const _integrity = {};

  // --- Block-085  Remember a hole
  // A hole is an event that we miss. It starts the wait before the next save point.

  // A copy that comes in is the repair, not a new hole.
  function startsSealHold(status) { return status === "integrity-gap" || status === "redaction-refused"; }

  function startsNewHoldRun(lastHoleAt, now, cycleMs) {
    if (!lastHoleAt) return true;
    // Do not ask "were we waiting?". Someone who deletes again right after each wait then never reaches the limit.
    return now > (lastHoleAt + cycleMs + cycleMs);
  }

  function holeStampAt(currentAt, holeAt, now, cycleMs, runSince, maxHoldMs) {
    // A new hole during the wait does not make it longer.
    return sealHoldDecision(currentAt, now, cycleMs, runSince, maxHoldMs).hold ? currentAt : holeAt;
  }
  // Only after a save point is made.
  function noteSealed() { _lastHoleAt = 0; }

  function _flagIntegrity(rec) {
    try { _holeSeen = true; _scheduleProactiveWitness(); } catch (e) {}
    if (rec && startsSealHold(rec.status)) {
      const at = (typeof rec.at === "number") ? rec.at : Date.now();
      const nowMs = Date.now();
      const fresh = startsNewHoldRun(_lastHoleAt, nowMs, witnessCycleMs());
      _lastHoleAt = holeStampAt(_lastHoleAt, at, nowMs, witnessCycleMs(),
                                _holdRunSince, maxSealHoldMs());
      if (fresh) _holdRunSince = _lastHoleAt;
    }
    _integrity[rec.eventId] = Object.assign(_integrity[rec.eventId] || {}, rec);
  }

  // Deleting takes only the content. Who, when and which channel stay. A copy cannot prove those, so both are needed.
  function _recordTombstone(event, room) {
    try {
      if (typeof Vouch === "undefined" || !Vouch.rememberTombstone) return false;
      return Vouch.rememberTombstone({
        id: event.getId ? event.getId() : null,
        sender: event.getSender ? event.getSender() : null,
        rank: _channelRank(room),
        roomId: room ? room.roomId : null,
        ts: event.getTs ? event.getTs() : 0,
      });
    } catch (e) { return false; }
  }

  // --- Block-086  Take in an event of the room
  // The one door, for what comes in now and for the past.
  // Rules:    Rule-020  Deleting or editing never changes a room
  //           Rule-102  Only live events may cause an action
  function _ingestSpineEvent(event, room, isLive) {
    const _rid = room && (room.roomId || room.room_id);
    if (!inScope(_rid)) return;
    const eid = event.getId();
    const unsigned = event.getUnsigned ? event.getUnsigned() : null;
    const isRedacted = (event.isRedacted && event.isRedacted()) || !!(unsigned && unsigned.redacted_because);
    if (isRedacted) _recordTombstone(event, room);
    const decision = spineRestoreDecision(isRedacted, !!_verifiedOriginalFor(eid));

    if (decision === "restore") {
      const orig = _verifiedOriginalFor(eid);
      // The copy does not decide who sent it or with what rank. That comes from the deleted event and its channel.
      if (orig && orig.__voucher) {
        orig.type = event.getType();
        orig.sender = event.getSender();
        orig.room_id = room.roomId;
        orig.ts = event.getTs ? event.getTs() : 0;
        orig.senderRank = _channelRank(room);
        delete orig.__voucher;
      }
      Logger.warn("MatrixBridge: ignoring redaction of " + eid + " in " + (room.name || "?") +
        " — restoring verified original (Spine is immutable)");
      updateInbound(orig.l || 0);
      StreamManager.ingest(orig);
      _flagIntegrity({ eventId: eid, l: orig.l || 0, sender: orig.sender || null,
        channel: room.name || null, status: "redaction-refused", at: Date.now() });
      return true;
    }
    if (decision === "gap") {
      Logger.warn("MatrixBridge: redacted Spine event " + eid + " in " + (room.name || "?") +
        " has no cached original — integrity GAP (cannot restore without a voucher)");
      _flagIntegrity({ eventId: eid, l: (unsigned && unsigned.redacted_because && 0) || 0, sender: event.getSender(),
        channel: room.name || null, status: "integrity-gap", at: Date.now() });
      return false;
    }

    // The first text. An edit does not count.
    const content = event.getOriginalContent ? event.getOriginalContent() : event.getContent();
    let parsedL = 0;
    let parsedType = null;
    let parsedBody = null;
    if (event.getType() === "m.room.message" && content && content.body) {
      try { const p = JSON.parse(content.body); if (typeof p.l === "number") parsedL = p.l; if (typeof p.t === "string") parsedType = p.t; if (p && typeof p === "object") parsedBody = p; } catch (e) {}
    }
    updateInbound(parsedL);
    const raw = {
      event_id: eid,
      type: event.getType(),
      sender: event.getSender(),
      room_id: room.roomId,
      ts: event.getTs(),
      content: content,
      l: parsedL,
      ddjpType: parsedType,
      ddjpBody: parsedBody,
      senderRank: _channelRank(room),
      unsigned: unsigned,
    };
    const _isRecoveryTransport = (parsedType === "ddjp.voucher");
    if (!_isRecoveryTransport) EventCache.store(raw);
    StreamManager.ingest(raw);
    _settleAnswers(raw);

    // The bot listens here too. This comes last, so that the room knows the event before someone acts on it.
    if (isLive === true) {
      for (const fn of _rawListeners) {
        try { fn(raw, event, room); } catch (e) {}
      }
    }
    return true;
  }

  // --- Block-087  Room version, room format and levels
  // From Matrix version 12, the maker of a room may not stand in its list of levels, or the server refuses the list.
  // Here the maker is always 100. Versions without that are listed, so a newer one works by itself. When we once go to a
  // newer Matrix version, the owner wants this: rooms of the version just before go on, with the warning "This room was made
  // on an older Matrix version: make a new room." Anything older stops. Our own room format is stricter: an older one never
  // opens.
  // Rules:    Rule-106  Change what a room accepts? New room format
  const ROOM_VERSION = "12";   // a server that does not know this version cannot make our rooms. Never below 11: older ones name a deleted message elsewhere
  // Goes into every new room and stays. Raise it also when new rooms get other channels, or channels that are set
  // up in
  // another way. A room with a lower number is not a DDJP room any more. A higher one asks people to reload the page.
  const ROOM_FORMAT = 3;
  function roomFormatOf(spaceId) { return formatOf(getCreateContent(spaceId)); }
  function formatOf(c) {
    if (!c || typeof c !== "object") return null;
    return (Number.isSafeInteger(c.ddjp_format) && c.ddjp_format >= 1) ? c.ddjp_format : 1;
  }
  const CREATOR_LEVEL = 100;
  const PRE_CREATOR_VERSIONS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11"];
  function _versionHasCreators(v) { return PRE_CREATOR_VERSIONS.indexOf(String(v)) < 0; }
  function _creatorsOf(room) {
    let ev = null;
    try { ev = room && room.currentState ? room.currentState.getStateEvents("m.room.create", "") : null; } catch (e) { ev = null; }
    return _creatorsOfEvent(ev);
  }
  function _creatorsOfEvent(ev) {
    const out = Object.create(null);
    try {
      if (!ev || typeof ev.getContent !== "function") return out;
      const c = ev.getContent() || {};
      const v = (typeof c.room_version === "string" && c.room_version) ? c.room_version : "1";
      if (!_versionHasCreators(v)) return out;
      const sender = typeof ev.getSender === "function" ? ev.getSender() : null;
      if (sender) out[sender] = true;
      if (Array.isArray(c.additional_creators)) for (const u of c.additional_creators) if (typeof u === "string" && u) out[u] = true;
    } catch (e) {}
    return out;
  }
  function _listedCreator(creatorId) { return _versionHasCreators(ROOM_VERSION) ? null : creatorId; }

  function _userLevelInRoom(room, userId) {
    try {
      if (_creatorsOf(room)[userId]) return CREATOR_LEVEL;
      const pl = room.currentState.getStateEvents("m.room.power_levels", "");
      const c = pl ? pl.getContent() : {};
      const users = c.users || {};
      if (users[userId] !== undefined) return users[userId];
      return typeof c.users_default === "number" ? c.users_default : 0;
    } catch (e) { return 0; }
  }
  function _messageSendLevel(room) {
    try {
      const pl = room.currentState.getStateEvents("m.room.power_levels", "");
      const c = pl ? pl.getContent() : {};
      if (c.events && typeof c.events["m.room.message"] === "number") return c.events["m.room.message"];
      return typeof c.events_default === "number" ? c.events_default : 0;
    } catch (e) { return 0; }
  }

  function allPowerLevels(roomId) {
    if (!client || !roomId) return null;
    const room = client.getRoom(roomId);
    if (!room) return null;
    try {
      const pl = room.currentState.getStateEvents("m.room.power_levels", "");
      if (!pl) return null;
      const c = pl.getContent();
      if (!c || typeof c !== "object") return null;
      const users = (c.users && typeof c.users === "object") ? c.users : {};
      const out = Object.create(null);
      for (const id in users) {
        if (typeof users[id] === "number" && isFinite(users[id])) out[id] = users[id];
      }
      const creators = _creatorsOf(room);
      for (const id in creators) out[id] = CREATOR_LEVEL;
      // usersDefault is the level of everyone who is not named. Those people cannot be counted here.
      return { users: out, usersDefault: (typeof c.users_default === "number") ? c.users_default : null };
    } catch (e) { return null; }
  }

  function accountsAtLevel(roomId, level) {
    const f = _formOf(roomId);
    if (f === "stale") return null;
    if (f) return accountsAtLevel(f.spaceId, (typeof level === "string") ? _levelOfWord(level) : level);
    const pl = allPowerLevels(roomId);
    if (!pl || typeof level !== "number" || !isFinite(level)) return null;
    const who = [];
    for (const id in pl.users) { if (pl.users[id] === level) who.push(id); }
    who.sort();
    return { level: level, who: who, defaultIsLevel: pl.usersDefault === level };
  }

  // The bot is the account with exactly the highest rank of the ladder. Matrix guards that, so it needs no setting.
  function botRung() {
    try {
      if (!_currentSpaceId || typeof Ranks === "undefined" || !Array.isArray(Ranks.LADDER)) return null;
      let top = null;
      for (const r of Ranks.LADDER) if (r && typeof r.level === "number" && (top === null || r.level > top)) top = r.level;
      const at = (top === null) ? null : accountsAtLevel(_currentSpaceId, top);
      if (!at) return null;
      const botRoom = at.who.length > 0 || at.defaultIsLevel === true;
      return { botRoom: botRoom, iAmBot: botRoom && getMyPowerLevel(_currentSpaceId) === top };
    } catch (e) { return null; }
  }

  const SPACE_CHILD_LEVEL = 100;   // only the maker of the room, so the bot (99) can never upgrade it
  function spaceChildLevel() { return SPACE_CHILD_LEVEL; }

  // What Matrix itself allows. It is less strict than the app, which adds: only people below you. A change here is
  // only for
  // rooms that are made from now on.
  function _powerLevels(sendLevel, creatorId, isSpace, gates, users) {
    const g = gates || {};
    const pl = {
      ban: (typeof g.ban === "number") ? g.ban : 60,
      kick: (typeof g.kick === "number") ? g.kick : 60,
      redact: (typeof g.redact === "number") ? g.redact : 100,
      invite: 60,
      state_default: 100,
      users_default: 0,
      events_default: 0,
      events: {
        "m.room.message": sendLevel,
        "m.room.power_levels": 60
      }
    };
    if (isSpace) {
      pl.events["m.space.child"] = SPACE_CHILD_LEVEL;
      pl.events["m.space.parent"] = SPACE_CHILD_LEVEL;
    }
    if (users && typeof users === "object") pl.users = Object.assign({}, users);
    if (creatorId) pl.users = Object.assign(pl.users || {}, { [creatorId]: 100 });
    return pl;
  }

  // --- Block-088  Make one channel
  // Rules:    Rule-012  Make every channel with the mark of its room

  // A new channel knows no ranks. So it gets everyone that the space names, with their level, read at that moment.
  function _copiedUsers(spaceId, creatorId) {
    const out = {};
    try {
      const space = (client && spaceId) ? client.getRoom(spaceId) : null;
      const ev = space && space.currentState ? space.currentState.getStateEvents("m.room.power_levels", "") : null;
      const c = (ev && typeof ev.getContent === "function") ? ev.getContent() : null;
      const users = (c && c.users && typeof c.users === "object") ? c.users : {};
      for (const id of Object.keys(users)) {
        if (typeof users[id] !== "number" || !isFinite(users[id])) continue;
        if (id === creatorId && _versionHasCreators(ROOM_VERSION)) continue;
        out[id] = users[id];
      }
    } catch (e) {}
    return out;
  }

  // For new rooms, upgrades and repairs. A kind that has no line here becomes a channel that everyone can join.
  function _builderFor(kind) {
    if (kind === "chat") return _createChatChannel;
    if (kind === "presence") return _createPresenceChannel;
    return _createOpenChannel;
  }

  // Present. People only see what is said while they are in.
  async function _createPresenceChannel(name, sendLevel, creatorId, spaceId, gates, key, users) {
    const initial_state = [
      { type: "m.room.history_visibility", state_key: "", content: { history_visibility: "joined" }},
      { type: "m.room.guest_access",       state_key: "", content: { guest_access: "forbidden" }},
      { type: "m.room.power_levels",       state_key: "", content: _powerLevels(sendLevel, _listedCreator(creatorId), false, gates, users) },
      { type: "m.room.encryption",         state_key: "", content: { algorithm: "m.megolm.v1.aes-sha2" }},
      // Never "restricted": then someone the bot just removed walks in again.
      { type: "m.room.join_rules",         state_key: "", content: { join_rule: "invite" }},
    ];
    return _createMarkedChannel({ name, preset: "private_chat", room_version: ROOM_VERSION, initial_state }, spaceId, key);
  }

  // Everyone in the room can join it and read all of it. Only writing needs a rank.
  async function _createOpenChannel(name, sendLevel, creatorId, spaceId, gates, key, users) {
    const initial_state = [
      { type: "m.room.history_visibility", state_key: "", content: { history_visibility: "shared" }},
      { type: "m.room.guest_access",       state_key: "", content: { guest_access: "forbidden" }},
      { type: "m.room.power_levels",       state_key: "", content: _powerLevels(sendLevel, _listedCreator(creatorId), false, gates, users) }
    ];
    const opts = { name, preset: "private_chat", room_version: ROOM_VERSION, initial_state };
    initial_state.push({
      type: "m.room.join_rules", state_key: "",
      content: { join_rule: "restricted", allow: [{ type: "m.room_membership", room_id: spaceId }] }
    });
    return _createMarkedChannel(opts, spaceId, key);
  }

  // You only see what is said after you joined. The chats with a level need an invite, because being in them is the
  // rank.
  async function _createChatChannel(name, sendLevel, creatorId, spaceId, gates, key, users) {
    const initial_state = [
      { type: "m.room.history_visibility", state_key: "", content: { history_visibility: "joined" }},
      { type: "m.room.guest_access",       state_key: "", content: { guest_access: "forbidden" }},
      { type: "m.room.power_levels",       state_key: "", content: _powerLevels(sendLevel, _listedCreator(creatorId), false, gates, users) },
      { type: "m.room.encryption",         state_key: "", content: { algorithm: "m.megolm.v1.aes-sha2" }}
    ];
    const opts = { name, preset: "private_chat", room_version: ROOM_VERSION, initial_state };
    // The chat for everyone.
    if (sendLevel === 0) {
      initial_state.push({
        type: "m.room.join_rules", state_key: "",
        content: { join_rule: "restricted", allow: [{ type: "m.room_membership", room_id: spaceId }] }
      });
    }
    return _createMarkedChannel(opts, spaceId, key);
  }

  function _isPlanKey(key, modeId) {
    if (typeof key !== "string" || !key) return false;
    try { return _channels(modeId || null).some((c) => c && c.key === key); } catch (e) { return false; }
  }
  function markedOptions(opts, spaceId, key) {
    const o = Object.assign({}, opts);
    o.creation_content = Object.assign({}, opts.creation_content, { ddjp_room: spaceId, ddjp_kind: key });
    o.initial_state = (opts.initial_state || []).concat([
      { type: "m.space.parent", state_key: spaceId, content: { via: _viaFor(spaceId), canonical: true } },
    ]);
    return o;
  }
  async function _createMarkedChannel(opts, spaceId, key) {
    if (!spaceId) throw new Error("MatrixBridge: a channel is never made without its room — no space id for \"" + (opts && opts.name) + "\"");
    if (!_isPlanKey(key, _createMode)) throw new Error("MatrixBridge: a channel is never made without its kind — \"" + key + "\" is not a channel of this room's plan");
    const room = await _paced("build", () => client.createRoom(markedOptions(opts, spaceId, key)));
    return room.room_id;
  }

  function channelMarkOf(roomId) {
    if (!client || !roomId) return null;
    try {
      const ev = _fact(roomId, "create");
      if (!ev || typeof ev.getContent !== "function") return null;
      const c = ev.getContent() || {};
      return {
        room: (typeof c.ddjp_room === "string" && c.ddjp_room) ? c.ddjp_room : null,
        kind: (typeof c.ddjp_kind === "string" && c.ddjp_kind) ? c.ddjp_kind : null,
        creator: (typeof ev.getSender === "function") ? ev.getSender() : null,
      };
    } catch (e) { return null; }
  }

  function _serverOf(id) {
    const i = (typeof id === "string") ? id.indexOf(":") : -1;
    return (i > 0) ? id.slice(i + 1) : null;
  }
  // The servers that can help someone to join: the one of the room, and ours. Never write a fixed server here.
  function _viaFor(roomId) {
    const out = [];
    const home = _serverOf(roomId);
    if (home) out.push(home);
    const mine = _serverOf(getUserId());
    if (mine && out.indexOf(mine) < 0) out.push(mine);
    return out;
  }
  async function _addToSpace(spaceId, roomId) {
    await _paced("build", () => client.sendStateEvent(spaceId, "m.space.child", { via: _viaFor(roomId) }, roomId));
  }

  // --- Block-089  Make a room, or throw away a half-made one
  // Does it stop halfway? Then nothing is removed. The error says what is there (partial), and the next try makes the
  // rest.
  async function createDDJPSpace(name, existing, modeId) {
    const _mode = modeId || (typeof Backends !== "undefined" && Backends.active ? Backends.active() : null);
    if (_creating) throw new Error("MatrixBridge: room creation already in progress");
    _creating = true;
    _createMode = _mode;
    const creatorId = client.getUserId();
    let spaceId = (existing && existing.spaceId) ? existing.spaceId : null;
    const channels = (existing && existing.channels && typeof existing.channels === "object")
      ? Object.assign({}, existing.channels) : {};

    try {
      if (!spaceId) {
        const space = await _paced("build", () => client.createRoom({
          name,
          preset: "private_chat",
          room_version: ROOM_VERSION,
          // Nobody can change this later. The room list reads it before any engine runs, so it cannot be a setting.
          creation_content: { type: "m.space", ddjp_mode: _mode, ddjp_format: ROOM_FORMAT },
          initial_state: [
            { type: "m.room.history_visibility", state_key: "", content: { history_visibility: "shared" }},
            { type: "m.room.guest_access",       state_key: "", content: { guest_access: "forbidden" }},
            { type: "m.room.power_levels",       state_key: "", content: _powerLevels(100, _listedCreator(creatorId), true) }
          ]
        }));
        spaceId = space.room_id;
        Logger.info("MatrixBridge: space created " + spaceId);
      }

      const live = _liveChannelMap(spaceId);
      for (const key in live) if (!channels[key]) channels[key] = live[key];

      const plan = creationPlan(channels, _mode);
      let completed = plan.done;
      if (completed > 0) _reportProgress(completed, "resuming", _mode);

      for (const it of plan.todo) {
        const label = channelName(it.kind, it.slug);
        await _delay();
        const _build = _builderFor(it.kind);
        const create = () => _build(label, it.level, creatorId, spaceId, it.gates, it.key);
        const id = await _createWithRetry(create, label);
        await _addToSpace(spaceId, id);
        channels[it.key] = id;
        completed++;
        _reportProgress(completed, label, _mode);
        Logger.info("MatrixBridge: created " + label + " (" + completed + "/" + TOTAL_CHANNELS(_mode) + ")");
      }

      Logger.info("MatrixBridge: room creation complete — " + TOTAL_CHANNELS(_mode) + " channels");
      return { spaceId, channels };

    } catch (e) {
      Logger.error("MatrixBridge: room creation failed — " + e.message);
      const wrapped = new Error("Room creation interrupted (resumable — retry to finish). " + e.message);
      wrapped.partial = { spaceId, channels };
      throw wrapped;
    } finally {
      _creating = false;
      _createMode = null;
    }
  }

  // Only when the user asks. After a failure the next try goes on with it.
  async function discardCreation(spaceId, channels) {
    const ids = [spaceId, ...Object.values(channels || {})].filter(Boolean);
    let left = 0;
    try {
      await inTurn("discarding the half-built " + _roomName(spaceId), { key: spaceId }, async (t) => {
        for (const roomId of ids) {
          try { await sendMembership("leave", roomId, t); left++; }
          catch (e) { Logger.warn("MatrixBridge: discard — could not leave " + roomId + ": " + e.message); }
        }
      });
    } catch (e) { Logger.warn("MatrixBridge: discard — " + ((e && e.message) || e)); }
    Logger.info("MatrixBridge: discarded interrupted creation (" + left + "/" + ids.length + " rooms left)");
    return { attempted: ids.length, left };
  }

  // --- Block-090  Upgrade a room
  // The channels that exist decide how far a room is, and which ones are still needed.
  function UPGRADE_BATCHES() { return _derived().batches; }

  // All channels that the space lists, also those we are not in. The library knows nothing about those.
  function spaceChildIds(spaceId) {
    const out = [];
    let children = [];
    try { children = _fact(spaceId, "children") || []; }
    catch (e) { return out; }
    for (const child of children) {
      const roomId = child && child.getStateKey ? child.getStateKey() : null;
      if (!roomId) continue;
      const content = child.getContent ? child.getContent() : null;
      if (!content || !Array.isArray(content.via) || content.via.length === 0) continue;
      if (out.indexOf(roomId) < 0) out.push(roomId);
    }
    return out;
  }

  // Only the channels that we can read, by their mark.
  function _liveChannelMap(spaceId) {
    const out = {};
    const space = client ? client.getRoom(spaceId) : null;
    if (!space) return out;
    const children = space.currentState.getStateEvents("m.space.child");
    for (const child of children) {
      const roomId = child.getStateKey();
      const m = channelMarkOf(roomId);
      if (!m || m.room !== spaceId || !m.kind) continue;
      if (!out[m.kind]) out[m.kind] = roomId;
    }
    return out;
  }

  function maxUpgradeBatch() {
    return _derived().maxBatch;
  }

  function _createdAt(roomId) {
    try {
      const ev = _fact(roomId, "create");
      const t = ev && typeof ev.getTs === "function" ? ev.getTs() : null;
      return (typeof t === "number" && isFinite(t) && t > 0) ? t : null;
    } catch (e) { return null; }
  }
  // The wait before the next upgrade counts from here, by the clock of the server. So a repair starts it again too.
  function batchMadeAt(channels, n) {
    if (!client || !channels || typeof n !== "number") return null;
    let best = null;
    for (const c of _channels()) {
      if ((c.batch || 1) !== n || !channels[c.key]) continue;
      const t = _createdAt(channels[c.key]);
      if (t !== null && (best === null || t > best)) best = t;
    }
    return best;
  }
  function highestPresentBatch(channels) {
    if (!channels) return 1;
    let highest = 1;
    const batchNums = Object.keys(UPGRADE_BATCHES()).map(Number)
      .filter((n) => isFinite(n)).sort((a, b) => a - b);
    for (const n of batchNums) {
      const items = UPGRADE_BATCHES()[n];
      if (!items || !items.length) continue;
      const allPresent = items.every(it => !!channels[it.key]);
      // Stop at the first batch that is not complete.
      if (allPresent) highest = n; else break;
    }
    return highest;
  }

  async function createUpgradeBatch(spaceId, channels, batchN, opts) {
    const o = opts || {};
    const items = (o.mode ? _derived(o.mode).batches : UPGRADE_BATCHES())[batchN];
    if (!items) return {};
    const creatorId = client.getUserId();
    const added = {};
    const total = items.length;
    let completed = 0;
    const live = _liveChannelMap(spaceId);
    const own = _adoptable(spaceId);
    try {
      for (const it of items) {
        const key = it.key;
        const label = channelName(it.kind, it.slug);
        const existingId = channels[key] || added[key] || live[key];
        if (existingId) {
          added[key] = existingId;
          completed++;
          if (_onProgress) _onProgress(completed, total, label + " (exists)");
          Logger.info("MatrixBridge: upgrade skip " + label + " — already exists (" + completed + "/" + total + ")");
          continue;
        }
        if (own[key]) {
          // We made it before, but the tab closed before it was listed. List it, or there will be two.
          await _addToSpace(spaceId, own[key]);
          added[key] = own[key];
          completed++;
          if (_onProgress) _onProgress(completed, total, label + " (adopted)");
          try { if (typeof o.onAdopted === "function") o.onAdopted(label, key); } catch (e) {}
          Logger.info("MatrixBridge: upgrade adopted " + label + " — this account made it and the room did not list it; listed now, not made again (" + completed + "/" + total + ")");
          continue;
        }
        await _delay();
        const _build = _builderFor(it.kind);
        const create = () => _build(label, it.level, creatorId, spaceId, it.gates, it.key, _copiedUsers(spaceId, creatorId));
        const id = await _createWithRetry(create, label);
        await _addToSpace(spaceId, id);
        added[key] = id;
        completed++;
        if (_onProgress) _onProgress(completed, total, label);
        try { if (typeof o.onCreated === "function") o.onCreated(label, key); } catch (e) {}
        Logger.info("MatrixBridge: upgrade created " + label + " (" + completed + "/" + total + ")");
      }
    } catch (e) {
      // So that the caller knows them, and the next try does not make them again.
      e.partial = added;
      throw e;
    }
    try { await _reconcileAfterUpgrade(spaceId, added); } catch (e) { Logger.warn("MatrixBridge: upgrade reconcile failed — " + ((e && e.message) || e)); }
    return added;
  }

  function _createSenderOf(roomId) {
    try {
      const ev = _fact(roomId, "create");
      return ev && typeof ev.getSender === "function" ? ev.getSender() : null;
    } catch (e) { return null; }
  }
  function _adoptable(spaceId) {
    const out = Object.create(null);
    if (!client || !spaceId) return out;
    const listed = new Set(spaceChildIds(spaceId) || []), me = getUserId();
    for (const id of markedFor(spaceId)) {
      // Only what this account made. Anyone can put our mark on a channel.
      if (listed.has(id) || _membershipOf(id) !== "join" || _createSenderOf(id) !== me) continue;
      const m = channelMarkOf(id);
      if (m && m.kind && !out[m.kind]) out[m.kind] = id;
    }
    return out;
  }

  // --- Block-091  Find what is missing, and repair it
  // Asks Matrix nothing. It only says "missing" when we can read every channel on the list, so mostly only the owner
  // sees it.
  // A repair makes what the room should have already, never the next upgrade.
  // Rules:    Rule-012  Make every channel with the mark of its room
  function roomAttention(spaceId) {
    if (!client || !spaceId || !_joinedNow(spaceId)) return null;
    const c = getCreateContent(spaceId);
    const mode = (c && typeof c.ddjp_mode === "string" && c.ddjp_mode) ? c.ddjp_mode : null;
    let plan = null;
    try { plan = (mode && typeof Backends !== "undefined" && Backends.planFor) ? Backends.planFor(mode) : null; } catch (e) { plan = null; }
    if (!plan || !plan.length) return null;
    const fmt = roomFormatOf(spaceId);
    if (fmt !== null && fmt < ROOM_FORMAT) return null;
    // Made by a newer app. Nothing is missing, the page must be loaded again.
    if (fmt !== null && fmt > ROOM_FORMAT) return { mode: mode, readable: true, unreadable: 0, started: 1, missing: [], wrong: [], newer: true, format: fmt };
    const present = Object.create(null), wrong = [];
    let unreadable = 0;
    for (const id of (spaceChildIds(spaceId) || [])) {
      const ms = _membershipOf(id);
      const m = (ms === "join" || ms === "invite") ? channelMarkOf(id) : null;
      if (!m) { unreadable++; continue; }
      const why = (!m.room || !m.kind) ? "unmarked" : (m.room !== spaceId ? "another-room" : (!plan.some((p) => p && p.key === m.kind) ? "unknown-kind" : null));
      if (why && ms === "join") { wrong.push({ id: id, why: why, room: m.room, kind: m.kind }); continue; }
      if (why) { unreadable++; continue; }
      present[m.kind] = true;
    }
    let started = 1;
    for (const p of plan) if (p && present[p.key] && typeof p.batch === "number" && p.batch > started) started = p.batch;
    const missing = unreadable ? [] : plan.filter((p) => p && (p.batch || 1) <= started && !present[p.key]).map((p) => ({ key: p.key, batch: p.batch || 1 }));
    return { mode: mode, readable: unreadable === 0, unreadable: unreadable, started: started, missing: missing, wrong: wrong, newer: false, format: fmt };
  }
  async function repairRoomChannels(spaceId, opts) {
    const o = opts || {};
    const no = (reason) => ({ ok: false, reason: reason, made: 0, adopted: 0, total: 0, added: {}, failed: [] });
    const f0 = roomFormatOf(spaceId);
    if (f0 !== null && f0 < ROOM_FORMAT) return no("not-ddjp");
    const a = roomAttention(spaceId);
    if (!a) return no("unreadable");
    if (a.newer) return no("newer-room");
    if (a.wrong.length) return no("wrong-mark");
    if (!a.readable) return no("unreadable");
    if (!a.missing.length) return { ok: true, reason: null, made: 0, adopted: 0, total: 0, added: {}, failed: [] };
    const lv = getMyPowerLevel(spaceId);
    if (typeof lv !== "number" || lv < SPACE_CHILD_LEVEL) return no("not-owner");
    if (_creating) return no("creating");
    _creating = true;
    _createMode = a.mode;
    const total = a.missing.length, added = {}, failed = [];
    let made = 0, adopted = 0;
    const tell = () => { try { if (typeof o.onProgress === "function") o.onProgress(made, total); } catch (e) {} };
    const labelOf = (key) => { const r = _channels(a.mode).find((c) => c.key === key); return r ? channelName(r.kind, r.slug) : String(key); };
    const why = (e) => (e && (e.errcode || e.message)) || "failed";
    tell();
    try {
      const creatorId = client.getUserId();
      const own = _adoptable(spaceId);
      for (const m of a.missing.filter((x) => x.batch === 1)) {
        const it = CREATION_CHANNELS(a.mode).find((c) => c.key === m.key);
        const label = labelOf(m.key);
        try {
          if (own[m.key]) {
            await _addToSpace(spaceId, own[m.key]);
            added[it.key] = own[m.key]; made++; adopted++; tell();
            Logger.info("MatrixBridge: repair adopted " + label + " — this account made it and the room did not list it; listed now, not made again (" + made + "/" + total + ")");
            continue;
          }
          await _delay();
          const _build = _builderFor(it.kind);
          const id = await _createWithRetry(() => _build(label, it.level, creatorId, spaceId, it.gates, it.key, _copiedUsers(spaceId, creatorId)), label);
          await _addToSpace(spaceId, id);
          added[it.key] = id; made++; tell();
          Logger.info("MatrixBridge: repair made " + label + " (" + made + "/" + total + ")");
        } catch (e) { failed.push({ key: m.key, label: label, error: why(e) }); break; }
      }
      if (Object.keys(added).length) {
        try { await _reconcileAfterUpgrade(spaceId, Object.assign({}, added)); } catch (e) { Logger.warn("MatrixBridge: repair reconcile failed — " + ((e && e.message) || e)); }
      }
      const batches = [];
      for (const m of a.missing) if (m.batch > 1 && batches.indexOf(m.batch) < 0) batches.push(m.batch);
      batches.sort((x, y) => x - y);
      for (const n of (failed.length ? [] : batches)) {
        try {
          const got = await createUpgradeBatch(spaceId, _liveChannelMap(spaceId), n, { mode: a.mode,
            onCreated: (label, key) => { made++; added[key] = true; tell(); },
            onAdopted: (label, key) => { made++; adopted++; added[key] = true; tell(); } });
          for (const k of Object.keys(added)) if (added[k] === true) added[k] = got[k] || null;
        } catch (e) {
          const part = (e && e.partial) || {};
          for (const k of Object.keys(added)) if (added[k] === true) added[k] = part[k] || null;
          for (const m of a.missing.filter((x) => x.batch === n)) if (!part[m.key]) failed.push({ key: m.key, label: labelOf(m.key), error: why(e) });
          break;
        }
      }
      for (const k of Object.keys(added)) if (typeof added[k] !== "string") delete added[k];
    } finally {
      _creating = false;
      _createMode = null;
    }
    Logger.info("MatrixBridge: repair of " + _roomName(spaceId) + " — " + made + " of " + total + " missing channel(s) made" +
      (adopted ? " (" + adopted + " adopted: made by this account before, listed now)" : "") +
      (failed.length ? "; not made: " + failed.map((f) => f.label + " (" + f.error + ")").join(", ") : ""));
    return { ok: !failed.length, reason: failed.length ? "failed" : null, made: made, adopted: adopted, total: total, added: added, failed: failed };
  }

  // New channels already have the level of the bot in them. This only looks if that is so, and sets it if not.
  async function botLevelAfterUpgrade(spaceId, added, opts) {
    const o = opts || {};
    let top = null;
    try { for (const r of Ranks.LADDER) if (r && typeof r.level === "number" && (top === null || r.level > top)) top = r.level; } catch (e) { top = null; }
    const at = (top === null || !spaceId) ? null : accountsAtLevel(spaceId, top);
    const me = getUserId();
    const who = (at && Array.isArray(at.who)) ? at.who.filter((u) => u !== me) : [];
    if (who.length && !_rankRun) {
      const ids = Object.keys(added || {}).map((k) => added[k]).filter(Boolean);
      let waited = 0;
      // A channel that was just made is not here at once.
      while (ids.some((id) => !amJoined(id)) && waited < CREATE_WAIT_MS) { await _rankSleep(CREATE_POLL_MS); waited += CREATE_POLL_MS; }
      if (waited) {
        const late = ids.filter((id) => !amJoined(id));
        Logger.info("MatrixBridge: upgrade — the bot step waited " + waited + " ms for the batch's new channels to sync" +
          (late.length ? "; " + late.length + " still not seen: " + late.map(_roomName).join(", ") : ""));
      }
    }
    const keys = Object.keys(added || {}).filter((k) => added[k] && !(k === _presenceChatKey() && !amJoined(added[k])));
    if (!who.length || !keys.length) return { ok: true, who: who, done: 0, total: 0, failed: [] };
    const grand = who.length * keys.length;
    if (_rankRun) {
      Logger.warn("MatrixBridge: upgrade — the bot's level (" + top + ") was not set in the batch's " + keys.length + " channel(s): a rank change is running on this tab");
      return { ok: false, reason: "rank-change-running", who: who, done: 0, total: grand, failed: keys.map((k) => _rankStepLabel({ kind: "level", key: k })) };
    }
    let base = 0;
    const failed = [];
    let reason = null;
    for (const u of who) {
      const steps = keys.map((k) => ({ kind: "level", roomId: added[k], key: k }));
      const r = await _runRankSteps(steps, u, top, { onProgress: (n) => { try { if (typeof o.onProgress === "function") o.onProgress(base + n, grand); } catch (e) {} } });
      base += r.done;
      if (!r.missing.length) {
        Logger.info("MatrixBridge: upgrade — the bot " + u + " holds level " + top + " in the batch's " + r.total + " channel(s) (" + r.total + " of " + r.total + " steps confirmed)");
        continue;
      }
      const unreachable = r.missing.some((s) => !s.refused && !amJoined(s.roomId));
      reason = r.run.stopped ? "stopped" : (r.run.cut ? "limit" : (unreachable ? "unreachable" : "refused"));
      const why = r.run.stopped ? "stopped when the room was left" : (r.run.cut ? "stopped at the 1-minute limit"
        : (unreachable ? "stopped: this account cannot reach every room it needs" : "stopped: the server refused a step"));
      for (const s of r.missing) failed.push(_rankStepLabel(s));
      Logger.warn("MatrixBridge: upgrade — the bot " + u + " was not given level " + top + " everywhere in the batch: " + why + " — " + r.done + " of " +
        r.total + " steps confirmed; not confirmed: " + r.missing.map((s) => _rankStepLabel(s) + (s.error ? " (" + s.error + ")" : "")).join(", "));
      if (r.run.stopped) break;
    }
    return failed.length ? { ok: false, reason: reason, who: who, done: base, total: grand, failed: failed } : { ok: true, who: who, done: base, total: grand, failed: [] };
  }

  // --- Block-092  One join or leave at a time
  // wanted is asked again before the turn comes, and by recheckTurns. Nobody wants it any more? Then the next one
  // goes at once.
  // Rules:    Rule-064  Join and leave one room at a time
  const _door = { held: null, queue: [] };
  const _doorListeners = [];
  function onDoorChange(fn) { if (typeof fn === "function" && !_doorListeners.includes(fn)) _doorListeners.push(fn); }
  function offDoorChange(fn) { const i = _doorListeners.indexOf(fn); if (i >= 0) _doorListeners.splice(i, 1); }
  function doorState() {
    const h = _door.held;
    return { busy: !!h, what: h ? h.what : null, key: h ? h.key : null, waiting: _door.queue.map((t) => ({ what: t.what, key: t.key })) };
  }
  function _roomName(id) {
    return roomName(id) || _short(id);
  }
  function _stillWanted(t) { try { return !t.wanted || t.wanted() === true; } catch (e) { return false; } }
  function _doorPump() {
    while (!_door.held && _door.queue.length) {
      const t = _door.queue.shift();
      if (!t.live) continue;
      if (!_stillWanted(t)) { t.live = false; t.over = true; t.grant(false); continue; }
      _door.held = t; t.held = true;
      if (t.waitedFor) Logger.info("MatrixBridge: one at a time — " + t.what + " goes");
      t.grant(true);
    }
    for (const t of _door.queue) if (t.onWait && _door.held) { try { t.onWait(_door.held.what); } catch (e) {} }
    const s = doorState();
    for (const fn of _doorListeners.slice()) { try { fn(s); } catch (e) {} }
  }
  function _turnAsk(what, o) {
    const x = o || {};
    const t = { what: String(what || "a join or leave"), key: x.key || null, wanted: (typeof x.wanted === "function") ? x.wanted : null,
      onWait: (typeof x.onWait === "function") ? x.onWait : null, live: true, held: false, over: false, waitedFor: null, grant: null, stops: [] };
    t.ready = new Promise((r) => { t.grant = r; });
    t.sleep = (ms, why) => !t.live ? Promise.resolve() : new Promise((r) => { let done = false; const end = () => { if (!done) { done = true; r(); } }; t.stops.push(end); Promise.resolve(_joinSleep(ms, why)).then(end, end); });
    if (_door.held) { t.waitedFor = _door.held.what; Logger.info("MatrixBridge: one at a time — " + t.what + " waits for " + _door.held.what); }
    _door.queue.push(t);
    _doorPump();
    return t;
  }
  function _turnDone(t) {
    if (!t || t.over) return;
    t.over = true; t.live = false;
    if (_door.held === t) _door.held = null;
    else { const i = _door.queue.indexOf(t); if (i >= 0) _door.queue.splice(i, 1); t.grant(false); }
    for (const end of t.stops.splice(0)) end();
    _doorPump();
  }
  function recheckTurns(why) {
    const drop = [];
    if (_door.held && !_stillWanted(_door.held)) drop.push(_door.held);
    for (const t of _door.queue) if (!_stillWanted(t)) drop.push(t);
    for (const t of drop) {
      Logger.info("MatrixBridge: one at a time — " + t.what + " given up (" + (why || "no longer wanted") + ")" + (t.held ? "; its turn is free" : ""));
      _turnDone(t);
    }
    return drop.length;
  }
  async function inTurn(what, o, fn) {
    const t = _turnAsk(what, o);
    const go = await t.ready;
    if (!go) { const e = new Error(t.what + " was given up before its turn"); e.notWanted = true; throw e; }
    try { return await fn(t); } finally { _turnDone(t); }
  }
  // The only place that sends a join or a leave.
  async function sendMembership(kind, roomId, turn) {
    const outside = () => !turn || !turn.live || _door.held !== turn;
    if (!client || !roomId) throw new Error("no room");
    if (outside()) {
      Logger.error("MatrixBridge: one at a time — a " + (kind === "leave" ? "leave" : "join") + " of " + _short(roomId) + " was asked for outside its turn; not sent");
      throw Object.assign(new Error("not sent: a join or leave goes only in its turn"), { errcode: "DDJP_NO_TURN" });
    }
    const gap = _sendPace.wait();
    if (gap > 0) await _paceCounted((ms) => turn.sleep(ms, "pace"))(gap);
    if (outside()) throw Object.assign(new Error("not sent: its turn was given up while it waited"), { errcode: "DDJP_NO_TURN", stopped: true });
    _sendPace.sent();
    try {
      const r = await _answerLimited(kind === "leave" ? client.leave(roomId) : client.joinRoom(roomId), "the " + kind + " of " + _short(roomId));
      _sendPace.landed("membership");
      return r;
    } catch (e) {
      if (_is429(e)) _sendPace.pushedBack("membership", _retryAfterMs(e));
      throw e;
    }
  }

  // --- Block-093  Join the channels of a room
  // Goes through the list of the space and writes one line in the log. Asked again while it runs? Then it runs once
  // more.
  // Rules:    Rule-064  Join and leave one room at a time
  const JOIN_RETRY_MS = [1000, 2000, 4000, 8000, 15000, 30000];   // only for failures that can pass, never for a refusal
  let _joinSleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const _joinWaiting = new Map();
  const _joinInFlight = new Set();
  const _joinPass = Object.create(null);
  function _membershipOf(id) {
    const m = myMembershipIn(id);
    return m === undefined ? null : m;
  }
  function _joinedNow(id) { return _membershipOf(id) === "join"; }
  function _joinErr(e) {
    const code = (e && (e.errcode || e.name)) || null, st = e && (e.httpStatus || e.status || (e.data && e.data.status));
    const refused = code === "M_FORBIDDEN" || code === "M_NOT_FOUND" || st === 403 || st === 404;
    return { refused: refused, code: code || (st ? String(st) : ((e && e.message) || "failed")) };
  }
  function _announceJoined(id) {
    _joinWaiting.delete(id);
    if (channelMarkOf(id)) _markPending.delete(id); else _markPending.add(id);
    for (const fn of _channelJoinedListeners) { try { fn(id); } catch (e) {} }
  }
  // The server says yes before the channel and its mark are here. So it is told again later. Without that, someone
  // new
  // has no chat until a reload.
  const _markPending = new Set();
  function _onRoomArrived(room) {
    try { _markReadable(room && room.roomId); } catch (e) {}
    try { const id = room && room.roomId; if (id && (id === _currentSpaceId || inScope(id))) _loadRoomMembers(room); } catch (e) {}
  }
  function _markReadable(roomId) {
    if (!roomId || !_markPending.has(roomId) || !channelMarkOf(roomId)) return;
    _markPending.delete(roomId);
    Logger.info("MatrixBridge: " + _short(roomId) + " was joined before its state synced; its mark is readable now — announced again");
    for (const fn of _channelJoinedListeners) { try { fn(roomId); } catch (e) {} }
  }
  function _short(id) { return (typeof id === "string" && id.length > 12) ? id.slice(0, 10) + "…" : String(id); }
  function _labelOf(id, spaceId) { const m = channelMarkOf(id); return (m && m.room === spaceId && m.kind) ? m.kind : _short(id); }
  async function _joinWithRetry(id, wanted, invited, o) {
    const x0 = o || {}, leaving = x0.kind === "leave", turn = x0.turn || null;
    if (_joinInFlight.has(id)) return { joined: false, result: "in flight (already being " + (leaving ? "left" : "joined") + ")" };
    _joinInFlight.add(id);
    const t0 = Date.now();
    const took = () => { const s = (Date.now() - t0) / 1000; return s >= 2 ? " in " + Math.round(s) + " s" : ""; };
    try {
      for (let round = 0; ; round++) {
        if (wanted && !wanted()) return { joined: false, result: "stopped (the room no longer runs on this tab)" };
        if (!turn || !turn.live) return { joined: false, result: "stopped (its turn was given up)" };
        try {
          await sendMembership(leaving ? "leave" : "join", id, turn);
          const done = leaving ? "left" : "joined";
          return { joined: !leaving, left: leaving, result: (round ? done + " after " + round + " retr" + (round === 1 ? "y" : "ies") : done) + took() };
        } catch (e) {
          if (e && e.stopped) return { joined: false, result: "stopped (its turn was given up)" };
          if (e && e.noAnswer) {
            // No answer: look if it worked, and do not send it again.
            const now = _membershipOf(id);
            if (leaving ? (now !== "join" && now !== "invite") : now === "join") {
              const done = leaving ? "left" : "joined";
              return { joined: !leaving, left: leaving, result: done + " (its answer came late; read back)" + took() };
            }
            return { joined: false, noAnswer: true, code: NO_ANSWER, result: NO_ANSWER };
          }
          const x = _joinErr(e);
          if (x.refused) return { joined: false, refused: true, code: x.code, result: leaving ? "refused (" + x.code + ")" : "waits (" + (invited ? "refused" : "no invite") + ": " + x.code + ")" };
          if (round >= JOIN_RETRY_MS.length) return { joined: false, code: x.code, result: "gave up after " + round + " retries (" + x.code + ")" + (leaving ? "" : " — waits for the next change") };
          try { if (typeof x0.onRetry === "function") x0.onRetry(id, x.code); } catch (er) {}
          await turn.sleep(JOIN_RETRY_MS[round]);
        }
      }
    } finally { _joinInFlight.delete(id); }
  }
  async function _joinChannelOf(id, spaceId, wanted, invited, o) {
    const r = await _joinWithRetry(id, wanted, invited, o);
    if (r.joined) { _announceJoined(id); return r; }
    if (r.refused) { const lv = getMyPowerLevel(spaceId); _joinWaiting.set(id, { errcode: r.code, refusedAtLevel: (typeof lv === "number") ? lv : null }); }
    else if (r.code) _joinWaiting.set(id, { errcode: r.code, refusedAtLevel: null });
    return r;
  }
  function _classify(id) { try { return _account().classifyInvite(id); } catch (e) { return null; } }
  async function _joinPassOnce(spaceId, reasons, opening, wanted, dry, cx) {
    const parts = [], why = reasons.join("; "), c = cx || {};
    let joinedNow = 0, ids = [], would = 0, answered = 0, at = 0;
    const line = (tail) => { if (!dry) Logger.info("MatrixBridge: join step for " + _short(spaceId) + " (" + why + ") — " + parts.join("; ") + (tail ? " — " + tail : "")); };
    const tell = (x) => { if (dry || typeof c.onProgress !== "function") return; try { c.onProgress(Object.assign({ total: ids.length, answered: answered }, x || {})); } catch (e) {} };
    const jo = { turn: c.turn, onRetry: () => tell({ retrying: _labelOf(ids[at], spaceId), notYet: ids.slice(at + 1) }) };
    const joinOne = (id, invited) => {
      if (!dry) return _joinChannelOf(id, spaceId, wanted, invited, jo);
      if (!_joinInFlight.has(id)) would++;
      return Promise.resolve({ joined: false, result: "would be tried" });
    };
    if (!_joinedNow(spaceId)) {
      if (!opening) { parts.push("space not joined"); line("nothing joined: a room is joined only by opening it"); return { ok: false, reason: "space-not-joined", channels: [] }; }
      const r = await _joinWithRetry(spaceId, wanted, true, { turn: c.turn });
      if (!r.joined) { parts.push("space " + r.result); line("no channel tried"); return { ok: false, reason: "space-not-joined", detail: r.result, channels: [] }; }
      parts.push("space joined");
    } else parts.push("space in");
    try { ids = spaceChildIds(spaceId); } catch (e) { ids = []; }
    const lv = getMyPowerLevel(spaceId);
    tell();
    const one = async (id) => {
      const label = _labelOf(id, spaceId), ms = _membershipOf(id);
      if (ms === "join") { _joinWaiting.delete(id); return label + " in"; }
      if (ms === "invite") {
        const v = _classify(id);
        // Only when the account half proved the invite, and only for this room.
        if (!v || v.verdict !== "channel" || !v.verified || v.room !== spaceId) {
          return label + " not taken: " + ((v && v.verified) ? "a channel of another room (" + _short(v.room) + ")" : ((v && v.why) || "the invite could not be read"));
        }
        const r = await joinOne(id, true);
        if (r.joined) { joinedNow++; return _labelOf(id, spaceId) + " " + r.result + " (invite)"; }
        return label + " " + r.result;
      }
      const w = _joinWaiting.get(id);
      // Refused before. Try again with a higher level or with an invite, not by itself.
      if (w && typeof w.refusedAtLevel === "number" && typeof lv === "number" && lv <= w.refusedAtLevel) return label + " waits (no invite; refused at level " + w.refusedAtLevel + ")";
      const r = await joinOne(id, false);
      if (r.joined) { joinedNow++; return _labelOf(id, spaceId) + " " + r.result; }
      return label + " " + r.result;
    };
    const results = [];
    for (at = 0; at < ids.length; at++) { results.push(await one(ids[at])); answered++; tell(); }
    for (const x of results) parts.push(x);
    line(ids.length + " channel" + (ids.length === 1 ? "" : "s") + ", " + joinedNow + " joined now");
    return { ok: true, spaceId: spaceId, channels: results, joinedNow: joinedNow, would: would };
  }
  let _joinSkips = 0;
  function joinRoomChannels(spaceId, why, opts) {
    if (!client || !spaceId) return Promise.resolve({ ok: false, reason: "no-room", channels: [] });
    const o = opts || {};
    const st = _joinPass[spaceId];
    if (st) {
      if (!st.more) { let res = null; const p = new Promise((r) => { res = r; }); st.more = { reasons: [], opening: false, wanted: null, promise: p, resolve: res, ifWouldJoin: true }; }
      if (st.more.reasons.indexOf(why || "something changed") < 0) st.more.reasons.push(why || "something changed");
      if (!o.ifWouldJoin) st.more.ifWouldJoin = false;
      if (o.opening) st.more.opening = true;
      if (o.wanted) st.more.wanted = o.wanted;
      if (o.onProgress) st.more.onProgress = o.onProgress;
      return st.more.promise;
    }
    const me = _joinPass[spaceId] = { more: null };
    const drive = async (reasons, opening, wanted, ifWouldJoin, onProgress) => {
      try {
        if (ifWouldJoin && !opening) {
          const d = await _joinPassOnce(spaceId, reasons, false, wanted, true);
          // Nothing to join, so also no line in the log.
          if (!d.would) { _joinSkips++; return { ok: true, skipped: "nothing to join", spaceId: spaceId, channels: [], joinedNow: 0 }; }
        }
        const what = (opening ? "opening " : "joining the channels of ") + _roomName(spaceId);
        const onWait = (h) => { try { if (typeof onProgress === "function") onProgress({ waiting: h }); } catch (e) {} };
        return await inTurn(what, { key: spaceId, wanted: wanted, onWait: onWait },
          (t) => _joinPassOnce(spaceId, reasons, opening, wanted, false, { turn: t, onProgress: onProgress }));
      }
      catch (e) {
        if (e && e.notWanted) { Logger.info("MatrixBridge: join step for " + _short(spaceId) + " (" + reasons.join("; ") + ") — not run: given up while it waited its turn"); return { ok: false, reason: "not-wanted", channels: [] }; }
        Logger.warn("MatrixBridge: join step for " + _short(spaceId) + " failed — " + ((e && e.message) || e)); return { ok: false, reason: "threw", channels: [] };
      }
    };
    let resolveFirst = null;
    const first = new Promise((r) => { resolveFirst = r; });
    (async () => {
      resolveFirst(await drive([why || "asked"], !!o.opening, o.wanted || null, !!o.ifWouldJoin, o.onProgress || null));
      while (me.more) { const m = me.more; me.more = null; m.resolve(await drive(m.reasons, m.opening, m.wanted || o.wanted || null, m.ifWouldJoin, m.onProgress || null)); }
      delete _joinPass[spaceId];
    })();
    return first;
  }
  const RANK_RETRY_DEBOUNCE_MS = 2000;
  let _rankRetryTimer = null;
  let _rankRetryLater = (fn, ms) => setTimeout(fn, ms);
  const _rankSettledListeners = [];
  function onRankSettled(fn) { if (fn && !_rankSettledListeners.includes(fn)) _rankSettledListeners.push(fn); }
  // One rank change is many events. Wait two seconds after the last one.
  onRankChange(() => { try { if (_rankRetryTimer) clearTimeout(_rankRetryTimer); _rankRetryTimer = _rankRetryLater(() => { _rankRetryTimer = null; for (const fn of _rankSettledListeners) { try { fn("this account's rank changed"); } catch (e) {} } }, RANK_RETRY_DEBOUNCE_MS); } catch (e) {} });

  // --- Block-094  Join a room, or say no to an invite
  // This joins only the space. Its channels are joined when the room opens. keep is for joining by ID: it says if
  // this is a
  // room we want.
  const CREATE_WAIT_MS = 8000, CREATE_POLL_MS = 150;
  async function _createRecordIn(id, t) {
    for (let i = 0; i <= Math.ceil(CREATE_WAIT_MS / CREATE_POLL_MS); i++) {
      const c = getCreateContent(id);
      if (c) return c;
      if (!t || !t.live) return null;
      await t.sleep(CREATE_POLL_MS);
    }
    return null;
  }
  function _keeps(o, c) { try { return c !== null && o.keep(c) === true; } catch (e) { return false; } }
  function _rejected(spaceId, r) {
    const name = _roomName(spaceId);
    const why = r.unreadable ? "its creation record did not arrive within " + Math.round(CREATE_WAIT_MS / 1000) + " s" : "its creation record is not a DDJP room's";
    const tail = r.leftAgain === null ? "joined before, so nothing was sent" : (r.leftAgain ? "left again" : "leaving it again failed — " + r.leaveResult);
    Logger.warn("MatrixBridge: joined " + name + " (" + _short(spaceId) + ") and did not keep it — " + why + "; " + tail);
    const err = new Error("not kept: " + why);
    err.rejected = true; err.unreadable = !!r.unreadable; err.leftAgain = r.leftAgain; err.roomName = name;
    if (r.leftAgain === false) err.leaveWhy = r.leaveRefused ? "refused: " + (r.leaveCode || "") : "server busy";
    return err;
  }
  async function joinSpace(spaceId, opts) {
    if (!client || !spaceId) throw new Error("no room to join");
    const o = opts || {};
    const keepOf = typeof o.keep === "function";
    if (_joinedNow(spaceId) && keepOf) {
      const c = getCreateContent(spaceId);
      // We were in it already, so it is never left.
      if (!_keeps(o, c)) throw _rejected(spaceId, { unreadable: c === null, leftAgain: null });
    }
    if (!_joinedNow(spaceId)) {
      let r = null;
      try {
        r = await inTurn((o.verb || "joining") + " " + _roomName(spaceId), { key: spaceId, wanted: o.wanted, onWait: o.onWait },
          async (t) => {
            const j = await _joinWithRetry(spaceId, o.wanted || null, true, { turn: t });
            if (!j.joined || !keepOf) return j;
            const c = await _createRecordIn(spaceId, t);
            if (_keeps(o, c)) return j;
            // You cannot see what a room is before you are in. Not wanted? Then leave it in the same turn.
            const l = await _joinWithRetry(spaceId, null, false, { kind: "leave", turn: t });
            return Object.assign({}, j, { rejected: true, unreadable: c === null, leftAgain: !!l.left, leaveResult: l.result, leaveCode: l.code || null, leaveRefused: !!l.refused });
          });
      } catch (e) { r = { joined: false, stopped: true, result: (e && e.notWanted) ? "stopped (given up while it waited its turn)" : String((e && e.message) || e) }; }
      if (r.rejected) throw _rejected(spaceId, r);
      if (!r.joined) {
        Logger.warn("MatrixBridge: could not join the room " + spaceId + " — " + r.result);
        const err = new Error("could not join the room: " + r.result);
        if (/^stopped/.test(r.result || "")) err.cancelled = true;
        if (r.refused) err.refused = true;
        if (r.code) err.code = r.code;
        throw err;
      }
      Logger.info("MatrixBridge: joined the room " + spaceId);
    }
    await waitForSpaceChildren(spaceId, { needJoined: false });
    return spaceId;
  }
  async function declineInvite(roomId, opts) {
    if (!client || !roomId) return { ok: false, reason: "no-room" };
    const go = async (t) => {
      try { await sendMembership("leave", roomId, t); _joinWaiting.delete(roomId); return { ok: true }; }
      catch (e) { const x = _joinErr(e); Logger.warn("MatrixBridge: could not decline the invite to " + roomId + " — " + x.code + "; it stays"); return { ok: false, reason: "decline-failed", detail: x.code }; }
    };
    if (opts && opts.turn) return go(opts.turn);
    try { return await inTurn("declining " + _roomName(roomId), { key: roomId }, go); }
    catch (e) { return { ok: false, reason: "decline-failed", detail: (e && e.message) || "given up" }; }
  }

  // --- Block-095  Leave rooms for good
  // Leave them one by one, look if we are really out, and look again for new ones. What stays is named.
  // Rules:    Rule-129  Leave a space only after all its rooms
  function _inOrInvited(id) { const m = _membershipOf(id); return m === "join" || m === "invite"; }
  function markedFor(spaceId) {
    const out = [];
    if (!client || !spaceId) return out;
    for (const id of roomIds()) {
      if (!id || id === spaceId || !_inOrInvited(id)) continue;
      const m = channelMarkOf(id);
      if (m && m.room === spaceId) out.push(id);
    }
    return out.sort();
  }
  // What the room lists, and everything else with its mark.
  function leaveSetOf(spaceId) {
    const listed = (spaceChildIds(spaceId) || []).filter(_inOrInvited);
    const marked = markedFor(spaceId).filter((id) => listed.indexOf(id) < 0);
    return listed.concat(marked);
  }
  // Channels of a room that we are not in any more. null: our rooms are not loaded yet.
  function leftoverChannels(opts) {
    if (!client || !isSynced()) return null;
    let exl = opts && opts.exclude;
    try { if (typeof exl === "function") exl = exl(); } catch (e) { exl = []; }
    const ex = new Set((Array.isArray(exl) ? exl : []).filter(Boolean));
    const out = [];
    for (const id of roomIds()) {
      if (!id || !_inOrInvited(id)) continue;
      const m = channelMarkOf(id);
      if (!m || !m.room || !m.kind || ex.has(m.room) || ex.has(id) || m.room === id || _inOrInvited(m.room)) continue;
      out.push(id);
    }
    return out.sort();
  }
  const LEAVE_READBACK_MS = 8000, LEAVE_POLL_MS = 250;
  async function _readBackOut(ids, t) {
    let still = ids.filter(_inOrInvited);
    for (let i = 0; still.length && i < Math.ceil(LEAVE_READBACK_MS / LEAVE_POLL_MS); i++) {
      if (!t || !t.live) break;
      await t.sleep(LEAVE_POLL_MS);
      still = still.filter(_inOrInvited);
    }
    return still;
  }
  async function _leaveAll(what, key, collect, room, o) {
    const tell = (p) => { try { if (typeof o.onProgress === "function") o.onProgress(p); } catch (e) {} };
    return inTurn(what, { key: key, onWait: (h) => tell({ waiting: h }) }, async (t) => {
      const ids = collect();
      const total = ids.length, parts = [], failed = [];
      let left = 0, done = 0;
      const about = (id) => { const m = channelMarkOf(id); return { kind: (m && m.kind) ? m.kind : null, name: _roomName(id), of: (m && m.room) || null }; };
      const label = (id) => (room && !o.byName ? _labelOf(id, room) : _roomName(id));
      tell({ done: 0, total: total });
      for (const id of ids) {
        const r = await _joinWithRetry(id, null, false, { kind: "leave", turn: t });
        if (r.left) { left++; _joinWaiting.delete(id); }
        else failed.push(Object.assign({ id: id, code: r.code || null, refused: !!r.refused, why: r.result }, about(id)));
        parts.push(label(id) + " " + r.result);
        done++;
        tell({ done: done, total: total });
      }
      const answered = ids.filter((id) => !failed.some((f) => f.id === id));
      for (const id of await _readBackOut(answered, t)) {
        left--;
        failed.push(Object.assign({ id: id, code: null, refused: false, still: true, why: "still in after its leave was answered" }, about(id)));
        parts.push(label(id) + " still in");
      }
      for (const id of collect()) {
        if (ids.indexOf(id) >= 0) continue;
        failed.push(Object.assign({ id: id, code: null, refused: false, late: true, why: "found after the leave began" }, about(id)));
        parts.push(label(id) + " found after the leave began, not left");
      }
      let roomLeft = false, leftovers = [];
      if (room) {
        if (!failed.length) {
          const r = _inOrInvited(room) ? await _joinWithRetry(room, null, false, { kind: "leave", turn: t }) : { left: true, result: "already out" };
          if (r.left && (await _readBackOut([room], t)).length === 0) roomLeft = true;
          else failed.push({ id: room, kind: null, name: _roomName(room), room: true, code: r.code || null, refused: !!r.refused, still: !!r.left, why: r.left ? "still in after its leave was answered" : r.result });
          parts.push("the room itself " + (roomLeft ? r.result : (r.left ? "still in" : r.result)));
          if (roomLeft) {
            leftovers = collect();
            if (leftovers.length) parts.push("found after the room itself was left, a leftover now: " + leftovers.map(label).join(", "));
          }
        } else parts.push("the room itself not tried: a channel is still in");
      }
      const unit = (o && o.unit) || "channel";
      Logger.info("MatrixBridge: " + what + " — " + (parts.join("; ") || "nothing to leave") + " — " + left + " of " + total +
        " " + unit + (total === 1 ? "" : "s") + " left" + (room ? ", the room itself " + (roomLeft ? "left" : "not left") : ""));
      return { ok: room ? roomLeft : failed.length === 0, total: total, left: left, failed: failed, roomLeft: roomLeft, leftovers: leftovers };
    });
  }
  async function leaveRoomForGood(spaceId, opts) {
    const o = opts || {};
    if (!client || !spaceId) return { ok: false, reason: "no-room", total: 0, left: 0, failed: [], roomLeft: false, leftovers: [] };
    const name = _roomName(spaceId);
    try { return await _leaveAll("leaving " + name + " for good", spaceId, () => leaveSetOf(spaceId), spaceId, o); }
    catch (e) {
      Logger.warn("MatrixBridge: leaving " + name + " for good did not run — " + ((e && e.message) || e));
      return { ok: false, reason: (e && e.notWanted) ? "given-up" : "threw", total: 0, left: 0, failed: [], roomLeft: false, leftovers: [] };
    }
  }
  async function leaveLeftovers(opts) {
    const o = opts || {};
    if (!client) return { ok: false, reason: "no-client", total: 0, left: 0, failed: [] };
    try { return await _leaveAll("leaving leftover channels", "leftovers", () => leftoverChannels(o) || [], null, o); }
    catch (e) {
      Logger.warn("MatrixBridge: leaving leftover channels did not run — " + ((e && e.message) || e));
      return { ok: false, reason: (e && e.notWanted) ? "given-up" : "threw", total: 0, left: 0, failed: [] };
    }
  }
  async function leaveRoomGroups(groups, opts) {
    const o = opts || {};
    if (!client) return { ok: false, reason: "no-client", total: 0, left: 0, failed: [] };
    const gs = (groups || []).filter((g) => g && ((Array.isArray(g.ids) && g.ids.length) || g.room));
    const total = gs.reduce((n, g) => n + (g.ids || []).length + (g.room ? 1 : 0), 0);
    const tell = (p) => { try { if (typeof o.onProgress === "function") o.onProgress(p); } catch (e) {} };
    const out = new Set(), failed = [];
    let base = 0, left = 0;
    try {
      for (const g of gs) {
        const ids = (g.ids || []).filter((id, i, a) => typeof id === "string" && id && a.indexOf(id) === i);
        const n = ids.length + (g.room ? 1 : 0);
        const inside = (g.after || []).filter((sp) => !out.has(sp));
        const blocked = !!(g.room && inside.length);
        if (blocked) {
          failed.push({ id: g.room, kind: null, name: _roomName(g.room), space: true, notTried: true, why: "not tried: a space inside it is still in" });
          Logger.warn("MatrixBridge: leaving " + _roomName(g.room) + " not tried — a space inside it is still in: " + inside.map(_roomName).join(", ") + "; its own rooms are left");
          if (!ids.length) { base += n; tell({ done: base, total: total }); continue; }
        }
        const what = g.room ? "leaving " + _roomName(g.room) + " and the rooms inside it" : (ids.length === 1 ? "leaving " + _roomName(ids[0]) : "leaving " + ids.length + " other Matrix rooms");
        const r = await _leaveAll(what, o.key || "others", () => ids.filter(_inOrInvited), blocked ? null : (g.room || null),
          Object.assign({}, o, { unit: "room", byName: true, onProgress: (p) => { if (!p) return; if (p.waiting) tell(p); else tell({ done: base + (p.done || 0), total: total }); } }));
        left += r.left + (r.roomLeft ? 1 : 0);
        for (const f of r.failed) failed.push(f.room ? Object.assign({}, f, { room: false, space: true }) : f);
        if (g.room && !blocked && !r.roomLeft && !r.failed.some((f) => f.room)) {
          failed.push({ id: g.room, kind: null, name: _roomName(g.room), space: true, notTried: true, why: "not tried: a room inside it is still in" });
        }
        if (g.room && r.roomLeft) out.add(g.room);
        base += n; tell({ done: base, total: total });
      }
    } catch (e) {
      Logger.warn("MatrixBridge: leaving other Matrix rooms did not run — " + ((e && e.message) || e));
      return { ok: false, reason: (e && e.notWanted) ? "given-up" : "threw", total: total, left: left, failed: failed };
    }
    return { ok: failed.length === 0, total: total, left: left, failed: failed };
  }
  async function leaveRooms(ids, opts) {
    const set = (ids || []).filter((id, i, a) => typeof id === "string" && id && a.indexOf(id) === i);
    return leaveRoomGroups([{ room: null, ids: set }], opts);
  }
  function newestStampHeld() {
    if (!client) return null;
    let best = null;
    for (const id of roomIds()) { const t = newestStampIn(id); if (typeof t === "number" && (best === null || t > best)) best = t; }
    return best;
  }

  // --- Block-3412  A text waits until this tab knows its chat
  // The Matrix library makes a text secret only when it knows the chat. A chat that was made or accepted a moment ago is not known here yet, and then the
  // library sends the text readable, without a word. So we wait until the chat is here. Not here after a while? Then nothing is sent, and who asked says so.
  // One wait for each chat, so that two texts keep their order.
  // Lessons:  Lesson-042  The library sends readable text to a chat it does not know
  const TEXT_WAIT_TRIES = 50, TEXT_WAIT_MS = 100;
  const _madeSecret = new Set(), _textWaits = Object.create(null);
  // For a private chat that this tab made itself. It was made secret, so it has to look secret here too. And somebody was invited: a text that goes out before
  // this tab knows them is made secret without them, and they can never read it.
  function expectSecret(roomId) { if (roomId) _madeSecret.add(roomId); }
  function _knowsChat(roomId) {
    const mine = myMembershipIn(roomId);
    if (mine === null || mine === "invite") return false;
    if (!_madeSecret.has(roomId)) return true;
    if (!encryptionEventIn(roomId) || (joinedCount(roomId) || 0) + (invitedCount(roomId) || 0) < 2) return false;
    _madeSecret.delete(roomId);
    return true;
  }
  function readyForText(roomId) {
    if (_textWaits[roomId]) return _textWaits[roomId];
    if (_knowsChat(roomId)) return Promise.resolve(true);
    const asked = client;
    return (_textWaits[roomId] = (async () => {
      try {
        for (let k = 0; k < TEXT_WAIT_TRIES; k++) {
          await _joinSleep(TEXT_WAIT_MS);
          if (client !== asked) return false;   // somebody else is signed in now
          if (_knowsChat(roomId)) return true;
        }
        return false;
      } finally { delete _textWaits[roomId]; }
    })());
  }

  // --- Block-096  Invites, messages and the last chat
  // Lessons:  Lesson-013  The message list changes while you wait

  // Only to the space. The app of that person joins the channels. Inviting to all of them would let people into
  // Present.
  async function inviteToSpace(spaceId, channels, userId) {
    const f = _formOf(spaceId);
    if (f) return f === "stale" ? null : inviteToSpace(f.spaceId, f.channels, channels);
    await _paced("ranks", () => client.invite(spaceId, userId));
    Logger.info("MatrixBridge: invited " + userId + " to the room (its channels are joined when they first open it)");
  }

  async function sendMessage(roomId, text) {
    if ((_textWaits[roomId] || !_knowsChat(roomId)) && !(await readyForText(roomId))) throw new Error("this tab does not know the chat yet, so nothing was sent");
    await _eventOut(() => client.sendMessage(roomId, { msgtype: "m.text", body: text }), "actions");
  }

  // No check of ranks here. Matrix decides, and we tell it when that is a no.
  async function redactEvent(roomId, eventId, reason) {
    if (!roomId || !eventId) throw new Error("redactEvent: roomId and eventId are required");
    await _eventOut(() => client.redactEvent(roomId, eventId, undefined,
      (typeof reason === "string" && reason) ? { reason: reason } : undefined), "actions");
  }

  // With a window: the last messages that can be read, among that many events. Never further back, so that everyone
  // sees
  // the same. Without a window (private chats) it loads once.
  async function recentChatMessages(roomId, count, opts) {
    if (!client) return { messages: [] };
    const room = client.getRoom(roomId);
    if (!room || !room.timeline) return { messages: [] };
    const want = count || 10;
    const win = (opts && typeof opts.window === "number" && opts.window > 0) ? Math.floor(opts.window) : 0;
    const readTail = async (readableOnly) => {
      const tl = room.timeline.slice();
      const from = win ? Math.max(0, tl.length - win) : 0;
      const out = [];
      for (let i = tl.length - 1; i >= from && out.length < want; i--) {
        const ev = tl[i];
        try { if (client.decryptEventIfNeeded) await client.decryptEventIfNeeded(ev); } catch (e) {}
        if (!(ev.getType && ev.getType() === "m.room.message")) continue;
        const c = ev.getContent ? ev.getContent() : {};
        if (!c || typeof c.body !== "string") continue;
        const failed = !!(ev.isDecryptionFailure && ev.isDecryptionFailure()) || (c.msgtype === "m.bad.encrypted");
        if (failed && readableOnly) continue;
        out.push({
          event_id: ev.getId ? ev.getId() : null,
          sender: ev.getSender ? ev.getSender() : null,
          body: c.body,
          ts: ev.getTs ? ev.getTs() : 0,
          failed: failed,
        });
      }
      return { out: out, held: tl.length };
    };
    let out;
    if (win) {
      let asked = false;
      for (;;) {
        const read = await readTail(true);
        out = read.out;
        const held = read.held;
        if (out.length >= want || held >= win) break;
        // Another part is loading this chat now. Wait for that. If it fails, that is not the start of the chat: go on.
        const riding = _olderFetch[roomId];
        if (riding) {
          let failed = false;
          try { await riding; } catch (e) { failed = true;  }
          if (!failed && room.timeline.length <= held) break;
          continue;
        }
        if (asked) break;
        asked = true;
        try { await _noteOlder(roomId, client.scrollback(room, win - held)); }
        catch (e) { Logger.warn("MatrixBridge: chat backfill scrollback failed for " + roomId + ": " + (e && e.message)); }
        if (room.timeline.length <= held) break;
      }
    } else {
      try {
        if (room.timeline.length <= want) await client.scrollback(room, want * 2 + 10);
      } catch (e) {
        Logger.warn("MatrixBridge: chat backfill scrollback failed for " + roomId + ": " + (e && e.message));
      }
      out = (await readTail(false)).out;
    }
    out.sort((a, b) => (a.ts || 0) - (b.ts || 0));
    return { messages: out };
  }
  // The newest time of the server that we hold for this room, our own join counted in.
  function newestStampIn(roomId) {
    if (!client || !roomId) return null;
    try {
      const r = client.getRoom(roomId);
      if (!r) return null;
      let best = null;
      for (const ev of (r.timeline || [])) {
        // Not confirmed yet, so that is the time of this device.
        if (!ev || ev.status) continue;
        const ts = _tsOfItem(ev);
        if (typeof ts === "number" && isFinite(ts) && (best === null || ts > best)) best = ts;
      }
      const me = client.getUserId ? client.getUserId() : null;
      const mine = me ? memberEventIn(r, me, "this account's join") : null;
      const ts = mine && !mine.status ? _tsOfItem(mine) : null;
      if (typeof ts === "number" && isFinite(ts) && (best === null || ts > best)) best = ts;
      return best;
    } catch (e) { return null; }
  }

  // --- Block-097  Send an event of the room
  // With the handle of the room it finds the channel itself. The handle of an earlier room sends nothing.
  const MAX_WITNESSES_PER_BUNDLE = 10;
  function _isLegal() {
    try { return (typeof StreamManager !== "undefined" && StreamManager.isLegal) ? StreamManager.isLegal : null; }
    catch (e) { return null; }
  }

  // An engine can say that its rooms do not use copies. Not sure? Then yes: that only costs some bytes.
  function _engineCarriesBackups() {
    try {
      if (typeof Backends === "undefined" || !Backends.active || !Backends.describe) return true;
      const d = Backends.describe(Backends.active());
      return !(d && d.backups === false);
    } catch (e) { return true; }
  }
  // The same for save points: in a bot room only the bot makes them.
  function _enginePeerSeals() {
    try {
      if (typeof Backends === "undefined" || !Backends.active || !Backends.describe) return true;
      const d = Backends.describe(Backends.active());
      return !(d && d.peerSeals === false);
    } catch (e) { return true; }
  }

  function _bundleCap() {
    try { const s = _mySettings(); return (s && typeof s.receiptsPerMessage === "number") ? s.receiptsPerMessage : MAX_WITNESSES_PER_BUNDLE; }
    catch (e) { return MAX_WITNESSES_PER_BUNDLE; }
  }

  function _actChannel(ch) {
    return (ch && (getWriteChannelId(ch) || ch.events_player || ch.events_uncategorized)) || null;
  }
  // opts.from: in the channel of this rank, and not in the highest one where I may write. opts.key: in this channel.
  async function sendEvent(roomId, type, content, opts) {
    const form = _formOf(roomId);
    if (form === "stale") return null;
    if (form) {
      const o = opts || {}, all = form.channels || {};
      content = _withMyRank(type, content, () => getMyRank(form.channels));
      roomId = o.key ? (all[o.key] || null) : ("from" in o) ? (all[eventsKeyForLevel(o.from)] || null) : _actChannel(form.channels);
      if (!roomId) return null;
    }
    const stamped = Object.assign({}, content, { t: type, l: tickOutbound(), dv: 2 });
    // All of this is extra. If it fails, the event is still sent.
    try {
      const room = client.getRoom(roomId);
      if (room && typeof ConsensusHash !== "undefined") {
        stamped.hv = ConsensusHash.HV;
        if ("p" in content) {
          let pHash = null;
          const pid = content.p;
          if (typeof pid === "string" && pid) {
            const parent = EventCache.get(pid);
            if (parent && parent.content && typeof parent.content.body === "string") {
              // The fingerprint of what was done, not of the whole message. Copies can only prove what was done. With the whole
              // message, every repair would look like a forgery.
              pHash = (typeof Vouch !== "undefined" && Vouch.commitFor)
                ? Vouch.commitFor(JSON.parse(parent.content.body))
                : ConsensusHash.contentHash(JSON.parse(parent.content.body));
            }
          }
          stamped.pHash = pHash;
          if (type === "ddjp.dj.play" || type === "ddjp.dj.skip") {
            Logger.info("MatrixBridge: hashref " + type +
              " p=" + (typeof pid === "string" && pid ? pid.slice(0, 10) + "…" : "null") +
              " pHash=" + (pHash ? pHash.slice(0, 12) + "…" : "null"));
          }
        }
        if (typeof Vouch !== "undefined" && Vouch.carries(type) && _engineCarriesBackups()) {
          try {
            // Copies of events that too few people have, so that they survive a deletion. Nothing below the save point, or the
            // work grows with the age of the room.
            const _held = _heldHere();
            const _owed = Vouch.owed(_held, {
              myRank: _channelRank(room), myUserId: getUserId(), settings: _mySettings(),
              isLegal: _isLegal(),
              floorL: (typeof Floor !== "undefined" && Floor.position) ? Floor.position() : -1,
              floorId: _floorBoundaryId(),
            });
            stamped.w = Vouch.bundleFor(_held, _owed.targets, _bundleCap());
            _lastCarrierSentAt = Date.now();
            stamped.og = { ch: room.roomId, rk: _channelRank(room) };
          } catch (e) {}
        }
      }
    } catch (e) {}
    const res = await _eventOut(() => client.sendMessage(roomId, {
      msgtype: "m.text",
      body: JSON.stringify(stamped)
    }), "actions");
    try { if ((type === "ddjp.dj.play" || type === "ddjp.dj.skip")) _scheduleSilentRepair(); }
    catch (e) {}

    return { eventId: (res && res.event_id) ? res.event_id : null, l: stamped.l };
  }

  // Who skips a song that nobody can play says the rank it has. Only the engine knows that number.
  function _withMyRank(type, content, rank) { return type === "ddjp.media.skip" ? Object.assign({}, content, { by: rank() }) : content; }

  function _mySettings() {
    try { const st = StreamManager.getState(); return (st && st.settings) ? st.settings : {}; } catch (e) { return {}; }
  }
  function _myRecoveryRank() {
    try { return getMyRank(_recoveryChannels || null); } catch (e) { return 0; }
  }

  // --- Block-098  Song history: read, save and catch up
  function roomHistory(limit) {
    try {
      if (typeof History === "undefined") return [];
      // Newest first already. Do not turn it around.
      return History.recent(limit);
    } catch (e) { return []; }
  }
  // For the rule about playing a song again. null: we do not know, and then it may play.
  function historyAddedAtL(user, songKey, beforeL) {
    let best = null;
    try {
      const log = (typeof StreamManager !== "undefined" && StreamManager.getLog) ? (StreamManager.getLog() || []) : [];
      for (const e of log) {
        const t = e && (e.type || (e.content && e.content.t));
        if ((t === "ddjp.dj.join" || t === "ddjp.dj.declare") && e.sender === user && e.content && e.content.v === songKey &&
            typeof e.l === "number" && (typeof beforeL !== "number" || e.l <= beforeL) && (best === null || e.l > best)) best = e.l;
      }
    } catch (e) {}
    try { const h = (typeof History !== "undefined" && History.addedAtL) ? History.addedAtL(user, songKey, beforeL) : null; if (typeof h === "number" && (best === null || h > best)) best = h; } catch (e) {}
    return best;
  }
  function historyAddedAt(user, songKey, beforeTs) {
    try { return (typeof History !== "undefined" && History.addedAt) ? History.addedAt(user, songKey, beforeTs) : null; }
    catch (e) { return null; }
  }
  function historyCoverage() {
    try { return (typeof History !== "undefined") ? History.coverage() : null; }
    catch (e) { return null; }
  }
  function onHistoryChange(fn) { try { if (typeof History !== "undefined" && History.onChange) History.onChange(fn); } catch (e) {} }
  function offHistoryChange(fn) { try { if (typeof History !== "undefined" && History.offChange) History.offChange(fn); } catch (e) {} }
  function historySummaries() { try { return (typeof History !== "undefined" && History.summaries) ? History.summaries() : []; } catch (e) { return []; } }
  function historyReadingOf(from, to) { try { return (typeof History !== "undefined" && History.readingOf) ? History.readingOf(from, to) : []; } catch (e) { return []; } }
  async function readHistorySummaries() { try { return await _readSummaries(); } catch (e) { Logger.warn("MatrixBridge: history — the song history channel was not read (" + ((e && e.message) || "unknown") + ")"); return null; } }
  function historyIdle() { return _backfillBusy === 0; }

  let _historyBackfilled = false;
  let _historyRestoredFor = null;
  let _lastHistCount = -1;

  const PERSIST_DEBOUNCE_MS = 2000;
  let _persistTimer = null;
  let _persistSid = null;
  // Saved for the room that asked for it. If another room is open by then, nothing is saved.
  function _persistSoon() {
    if (_persistTimer !== null) return;
    _persistSid = _currentSpaceId;
    try {
      _persistTimer = setTimeout(() => {
        const sid = _persistSid;
        _persistTimer = null; _persistSid = null;
        if (sid && sid === _currentSpaceId) _persistHistory(sid);
      }, PERSIST_DEBOUNCE_MS);
    } catch (e) { _persistTimer = null; _persistSid = null; }
  }
  function _flushPendingPersist() {
    if (_persistTimer === null) return;
    try { clearTimeout(_persistTimer); } catch (e) {}
    const sid = _persistSid;
    _persistTimer = null; _persistSid = null;
    if (sid) _persistHistory(sid);
  }
  function persistHistoryNow() {
    if (_persistTimer !== null) { try { clearTimeout(_persistTimer); } catch (e) {} _persistTimer = null; _persistSid = null; }
    _persistHistory();
  }
  let _historyOwed = false, _historyOwedWired = false;
  // History writes nothing while this tab is offline or catching up. This does it as soon as the tab is live.
  function _oweHistory() {
    _historyOwed = true;
    if (_historyOwedWired) return;
    _historyOwedWired = true;
    onAuthorReady(_payHistory);
  }
  let _backfillOwed = false;
  function oweHistoryBackfill() { _backfillOwed = true; _oweHistory(); }
  let _historySizeSeen = null, _historySizeWired = false;
  function _historySizeChanged() {
    try {
      if (typeof History === "undefined" || !History.size) return;
      const k = History.size(), was = _historySizeSeen;
      _historySizeSeen = k;
      if (was === null || was === k) return;
      let live = true;
      try { live = typeof Session === "undefined" || !Session.phase || Session.phase() === Session.LIVE; } catch (e) { live = true; }
      if (!live) return;
      const r = History.resize();
      Logger.info("MatrixBridge: history — the room's window is now " + k + " songs (was " + was + ")" +
        (r && r.dropped ? "; " + r.dropped + " older song(s) let go" : "") + (k > was ? "; the songs below are read back" : ""));
      _persistHistory();
      if (k > was) rearmHistoryBackfill();
    } catch (e) { Logger.warn("MatrixBridge: history — the window's change was not applied (" + ((e && e.message) || e) + ")"); }
  }
  function _payHistory() { if (!_historyOwed) return; _historyOwed = false; _refreshHistory();
    if (_backfillOwed && !_historyOwed) { _backfillOwed = false; rearmHistoryBackfill(); } }
  function _refreshHistory() {
    try {
      const before = (typeof History !== "undefined") ? History.count() : 0;
      const r = History.refresh();
      if (r && r.deferred === "not-settled") _oweHistory();
      const after = History.count();
      _persistSoon();
      for (const x of (r && Array.isArray(r.removed)) ? r.removed : []) Logger.info("MatrixBridge: HISTORY — " + x.pi + " at l=" + x.l + " left song history: the room's fold no longer has its play" +
        (typeof x.settledAt === "number" ? " (the save point at l=" + x.settledAt + " counted the other play at l=" + x.l + ", the one that reached it first; history follows the save point)"
          : (x.samePos ? " (another play at l=" + x.l + " comes first in the room's order)" : "")));
      if (after === _lastHistCount && !(r && r.refused)) return;
      const _lastLoggedHist = (typeof _lastHistCount === "number" && _lastHistCount >= 0) ? _lastHistCount : null;
      _lastHistCount = after;
      const cov = History.coverage();
      _tellFoldAboutCoverage(cov);
      const logLen = (StreamManager.getLog() || []).length;
      Logger.info("MatrixBridge: HISTORY " + after + " songs (+" + (after - before) + " this refresh, " +
        (_lastLoggedHist === null ? "no earlier line)" : ((after - _lastLoggedHist) >= 0 ? "+" : "") + (after - _lastLoggedHist) + " since the last line)") +
        (r && r.refused ? " REFUSED=" + r.refused : "") +
        " | live log " + logLen + " events | covers " + cov.fromL + ".." + cov.toL +
        (cov.complete ? " (reaches the beginning)" : ""));
    } catch (e) { Logger.warn("MatrixBridge: history refresh: " + (e && e.message)); }
  }

  let _rearmTimer = null;
  let _rearmLater = (fn) => setTimeout(fn, 0);
  // After forgetting events, some songs are only on the server. A lot of these at once become one run.
  function rearmHistoryBackfill() {
    _historyBackfilled = false;
    if (_rearmTimer) return;
    _rearmTimer = _rearmLater(() => { _rearmTimer = null; try { backfillHistory(); } catch (e) {} });
  }

  let _backfillGen = 0;   // goes up when a room is left: an old run then stops and writes nothing
  let _backfillBusy = 0;   // while this is not 0, the bot sends no lists
  async function backfillHistory() {
    if (_historyBackfilled || typeof History === "undefined") return;
    _historyBackfilled = true;
    _backfillBusy++;
    try { await _backfillRun(); } finally { _backfillBusy--; }
  }

  // --- Block-099  Fill song history
  // In this order: what this device saved, the lists of the bot, the events we hold, a check of the closed parts, and
  // then
  // only the gaps from the server. Back to the start of the room, or to the number of songs in the settings.
  async function _backfillRun() {
    const gen = _backfillGen;
    const left = () => { if (gen === _backfillGen) return false; try { Logger.info("MatrixBridge: history backfill stopped — the room was left"); } catch (e) {} return true; };
    try {
      const r0 = History.refresh();
      if (r0 && r0.refused) Logger.info("MatrixBridge: history — the live log gave nothing (" + r0.refused + ")");

      try {
        const sid = _currentSpaceId;
        if (sid && typeof Store !== "undefined" && Store.history) {
          const snap = await Store.history.load(sid);
          if (left()) return;
          // Once per visit. A second time would bring back rows that were just corrected.
          const first = _historyRestoredFor !== sid;
          if (first) _historyRestoredFor = sid;
          if (first && snap) {
            const rr = History.restore(snap);
            try { const _f = (typeof Floor !== "undefined" && Floor.current) ? Floor.current() : null; if (_f && Floor.sigOf) History.reconcileFloor(Floor.sigOf(_f), _f.floorL); } catch (e) {}
            if (rr && rr.ok && rr.skipped > 0) { try { Store.noteOldSongs("song history"); } catch (e) {} }
            if (rr && rr.ok) {
              Logger.info("MatrixBridge: history — restored " + rr.restored +
                " stored song(s); nothing re-folded for them");
              if (rr.olderMarks > 0) Logger.info("MatrixBridge: history — " + rr.olderMarks + " stored segment check(s) were made before the " +
                "room's order was the engine's (?v=540); those segments are checked against the room again, once");
              if (rr.doubled > 0) Logger.info("MatrixBridge: history — " + rr.doubled + " stored segment check(s) hold two songs at one " +
                "position; those segments are checked against the room again, once");
            }
          }
        }
      } catch (e) {
        Logger.warn("MatrixBridge: history — stored table not read (" + ((e && e.message) || "unknown") +
          "); rebuilding from held events instead");
      }
      try { if (History.markOpened) { History.markOpened(); History.refresh(); } } catch (e) {}

      try { await _readSummaries(); } catch (e) { Logger.warn("MatrixBridge: history — the song history channel was not read (" + ((e && e.message) || "unknown") + "); read as before"); }
      if (left()) return;

      try {
        const held = [];
        for (const raw of _heldHere()) {
          for (const norm of _normaliseAll(raw)) {
            if (norm && typeof norm.l === "number") held.push(norm);
          }
        }
        if (held.length) {
          const _chainR = await _resolvedChain();
          if (left()) return;
          // In parts, each from a save point. A play does not name its song, so in one run from the start, one broken link
          // loses
          // every song after it.
          const _rb = History.rebuildAnchored ? History.rebuildAnchored(held, _chainR) : { segments: 0, added: 0 };
          Logger.info("MatrixBridge: history — rebuilt from " + held.length + " locally held event(s) across " + _rb.segments +
            " floor-anchored segment(s) (the closed ones as verify folds them), " + _rb.added + " song(s) added; the server is asked only for the gap");
        }
      } catch (e) {
        Logger.warn("MatrixBridge: history — local rebuild skipped (" + ((e && e.message) || "unknown") +
          "); falling back to paging the server");
      }

      if (left()) return;
      try { const _chainV = await _resolvedChain(); if (left()) return;
            const _v = History.verifyIncremental ? await History.verifyIncremental(_chainV, { older: _olderFloors }) : null;
            if (left()) return;
            if (_v && _v.ok) Logger.info("MatrixBridge: history — verified " + _v.verified + " segment(s) against the room in " + _v.pages + " page request(s); " + _v.skipped + " already verified; " + _v.changed + " row(s) corrected" +
              (_v.summarised ? "; " + _v.summarised + " held by the bot's summaries (nothing read)" : "") + (_v.walked ? "; " + _v.walked + " older floor(s) walked to" : ""));
            else if (_v) Logger.info("MatrixBridge: history — not verified (" + _v.reason + ")"); } catch (e) { Logger.warn("MatrixBridge: history — verify skipped (" + ((e && e.message) || "unknown") + ")"); }
      if (left()) return;
      let cov = History.coverage();
      if (cov && cov.summaries && !cov.complete && cov.eventsFrom === 1 && typeof History.confirmStart === "function") {
        await History.confirmStart(); if (left()) return;
        cov = History.coverage(); _tellFoldAboutCoverage(cov);
      }
      if (cov && cov.complete) {
        Logger.info("MatrixBridge: history already reaches the room's beginning — " + cov.entries + " songs");
        return;
      }
      if (cov && cov.full) {
        Logger.info("MatrixBridge: history holds " + (cov.windowFrom !== null ? "the room's newest " + cov.entries + " songs, from position " + cov.windowFrom
          : "the room from its start (" + cov.entries + " songs, by the bot's count)") + "; nothing below is read");
        return;
      }
      let ceiling = (cov && cov.fromL !== null) ? cov.fromL : null;
      if (ceiling === null) {
        try {
          const live = StreamManager.getLog() || [];
          ceiling = live.reduce((m, e) => (typeof e.l === "number" && (m === null || e.l < m)) ? e.l : m, null);
        } catch (e) { ceiling = null; }
      }
      if (cov && cov.fromL === null && ceiling !== null && ceiling > 0) {
        await History.backfill(0, undefined, ceiling);
        if (left()) return;
      }
      const r = await History.fillGaps();
      if (left()) return;
      const after = History.coverage();
      _tellFoldAboutCoverage(after);
      _persistHistory();
      Logger.info("MatrixBridge: history backfill " + (r && r.ok ? "ok" : "failed (" + (r && r.reason) + ")") +
        " — " + after.entries + " songs, " +
        (after.complete ? "back to the room's beginning" : after.full ? (after.windowFrom !== null ? "the room's newest, from position " + after.windowFrom : "the room from its start, by the bot's count") + " (nothing below is read)" : "from position " + after.fromL +
         (after.ranges && after.ranges.length > 1 ? " with " + (after.ranges.length - 1) + " gap(s) it could not fill" : "")));
    } catch (e) { Logger.warn("MatrixBridge: history backfill: " + (e && e.message)); }
  }

  const _summaryIgnored = new Set();
  // Newest first. Stops at a list we have, at the number of songs that the bot names, or at the start. Only from
  // owner level or higher.
  async function _readSummaries() {
    const HS = (typeof HistorySummary !== "undefined") ? HistorySummary : null;
    if (!HS || typeof History === "undefined" || typeof History.takeSummaries !== "function") return null;
    const ch = _recoveryChannels;
    if (!ch || !ch.history_owner) { Logger.info("MatrixBridge: history — no song history channel in this room's map; read as before"); return null; }
    const top = (typeof History.summaryTop === "function") ? History.summaryTop() : null;
    const size = (typeof History.size === "function") ? History.size() : 5000;
    const reserved = SIDE_RESERVED.slice();
    const judged = new Map();
    const ignore = (m, why) => {
      if (_summaryIgnored.has(m.id)) return;
      if (_summaryIgnored.size > 5000) _summaryIgnored.clear();
      _summaryIgnored.add(m.id);
      Logger.info("MatrixBridge: history — a message on the song history channel was ignored (" + m.id + ", " + (m.type || "no type") + ", from " + m.sender + ") — " + why);
    };
    const judge = (m) => {
      if (judged.has(m.id)) return judged.get(m.id);
      let v = null;
      if (m.type !== HS.TYPE) ignore(m, "not a summary");
      else {
        const t = HS.trust({ channel: "history_owner", id: m.id, level: m.senderLevel });
        if (!t.ok) ignore(m, t.why);
        else { const r = HS.read(HS.unstamp(m.body), reserved); if (!r.ok) ignore(m, r.why); else v = Object.assign({}, r.value, { id: m.id, l: m.l, sender: m.sender }); }
      }
      judged.set(m.id, v);
      return v;
    };
    const taken = [], ids = new Set();
    const plays = new Set();
    let need = null, newestTo = -1, rows = 0, metHeld = false, metCount = false;
    const stop = (m) => {
      if (metHeld || metCount) return true;
      const v = judge(m);
      if (!v || ids.has(m.id)) return false;
      if (top !== null && v.n <= top) { metHeld = true; return true; }
      // Count the plays, because the bot can send a part twice.
      taken.push(v); ids.add(m.id); for (const r of v.rows) plays.add(r.pi); rows = plays.size;
      if (v.to > newestTo) { newestTo = v.to; need = Math.min(v.count, size); }
      if (need !== null && rows >= need) { metCount = true; return true; }
      return false;
    };
    const back = await readChannelBack(ch, "history_owner", 0, stop);
    if (!back || !back.ok) { Logger.info("MatrixBridge: history — the song history channel could not be read back (" + ((back && back.pages) || 0) + " request(s)); read as before"); return null; }
    if (!taken.length) {
      Logger.info("MatrixBridge: history — the song history channel holds " + (metHeld ? "nothing newer than the summary already held (n=" + top + ")" : "no summary from the bot") +
        " (" + back.pages + " request(s)); " + (metHeld ? "nothing taken" : "song history is read as before"));
      return { pages: back.pages, taken: 0 };
    }
    const r = History.takeSummaries(taken);
    _persistSoon();
    const nw = r.newest || {};
    const why = metHeld ? "; stopped at the summary already held (n=" + top + ")" : (metCount ? (nw.count < size ? " — the room's start reached" : " — the history size reached")
      : (back.complete ? "; the channel's start reached short of the count" : "; stopped at the read-back's limit, short of the count"));
    Logger.info("MatrixBridge: history — read the song history channel back in " + back.pages + " request(s): " + r.taken + " summar" + (r.taken === 1 ? "y" : "ies") +
      " from the bot taken (newest n=" + nw.n + ", l=" + nw.from + ".." + nw.to + "; the room has had " + nw.count + " song(s)" + why + "); " + r.rows +
      " song(s) taken, nothing computed for them" + (r.differ ? "; " + r.differ + " differ from this device's own rows (the bot's kept)" : "") +
      (r.left ? "; " + r.left + " row(s) of this device not in them left" : ""));
    return { pages: back.pages, taken: r.taken, rows: r.rows };
  }

  function _persistHistory(forSid) {
    try {
      const sid = (typeof forSid === "string" && forSid) ? forSid : _currentSpaceId;
      if (!sid || typeof Store === "undefined" || !Store.history) return;
      const snap = History.snapshot();
      if (snap && Array.isArray(snap.rows)) Store.history.persist(sid, snap);
    } catch (e) {}
  }

  // The engine cannot see if we have the whole past. We can. Not sure? Then say nothing.
  function _tellFoldAboutCoverage(cov) {
    try {
      if (!cov || typeof cov.complete !== "boolean") return;
      if (StreamManager.setHistoryComplete) StreamManager.setHistoryComplete(cov.complete);
    } catch (e) {}
  }

  // --- Block-100  Did my act land
  // yes. no: refused, with a code for the next step and words for people. none: no answer in time, or it came too
  // late, so
  // send it again. cancelled: the room was left, so do not send it again.
  const DEFAULT_ANSWER_DEADLINE_MS = 22000;
  const _answers = new Map();
  function answerDeadlineMs() { return DEFAULT_ANSWER_DEADLINE_MS; }
  function advanceBackupMs() { return 0; }   // 0: in a shared room every tab starts the next song itself
  // In a shared room the event itself is the answer. In a bot room it is the message of the bot, which names the
  // event in
  // src or also.
  function _answersIn(ev, refusalOf) {
    const out = [];
    if (!ev || !ev.content || typeof ev.content !== "object") return out;
    const c = ev.content;
    if (ev.type === "ddjp.bot.refused") {
      if (c.src) out.push({ id: String(c.src), status: "no", reason: String(c.reason || "refused"), code: typeof c.code === "string" ? c.code : null });
      return out;
    }
    let r = null;
    try { r = (typeof refusalOf === "function") ? refusalOf(ev.eventId) : null; } catch (e) { r = null; }
    const status = r ? "no" : "yes";
    const reason = r ? String(r.text || r.code || "refused") : null;
    const code = r && typeof r.code === "string" ? r.code : null;
    const ids = [ev.eventId].concat(c.src ? [c.src] : []).concat(Array.isArray(c.also) ? c.also : []);
    for (const id of ids) if (id) out.push({ id: String(id), status: status, reason: reason, code: code });
    return out;
  }
  function _doorAnswer(eventId) {
    try {
      const dr = (typeof StreamManager !== "undefined" && StreamManager.doorRefusalOf) ? StreamManager.doorRefusalOf(eventId) : null;
      return dr ? { status: "none", reason: "refused at the door: " + dr.text, code: dr.code || null } : null;
    } catch (e) { return null; }
  }
  function _settleAnswers(raw) {
    if (!_answers.size) return;
    {
      const id = raw && raw.event_id ? String(raw.event_id) : null;
      const da = id ? _doorAnswer(id) : null;
      const w0 = da ? _answers.get(id) : null;
      if (w0) { _answers.delete(id); clearTimeout(w0.timer); try { w0.resolve(da); } catch (e) {} return; }
    }
    const rf = (typeof StreamManager !== "undefined" && StreamManager.refusalOf) ? StreamManager.refusalOf : null;
    for (const ev of _normaliseAll(raw)) {
      for (const a of _answersIn(ev, rf)) {
        const w = _answers.get(a.id);
        if (!w) continue;
        _answers.delete(a.id);
        clearTimeout(w.timer);
        try { w.resolve({ status: a.status, reason: a.reason, code: a.code || null }); } catch (e) {}
      }
    }
  }
  function cancelAnswers(why) {
    let n = 0;
    for (const [id, w] of Array.from(_answers.entries())) {
      _answers.delete(id);
      try { clearTimeout(w.timer); } catch (e) {}
      try { w.resolve({ status: "cancelled", reason: why || "the room was left" }); } catch (e) {}
      n++;
    }
    return n;
  }
  function awaitAnswer(eventId, opts) {
    return new Promise((resolve) => {
      if (!eventId) { resolve({ status: "none", reason: "not-sent" }); return; }
      const id = String(eventId);
      { const da = _doorAnswer(id); if (da) { resolve(da); return; } }
      try {
        const rf = (typeof StreamManager !== "undefined" && StreamManager.refusalOf) ? StreamManager.refusalOf : null;
        const log = (typeof StreamManager !== "undefined" && StreamManager.getLog) ? (StreamManager.getLog() || []) : [];
        for (const ev of log) {
          for (const a of _answersIn(ev, rf)) {
            if (a.id === id) { resolve({ status: a.status, reason: a.reason }); return; }
          }
        }
      } catch (e) {}
      let ms = DEFAULT_ANSWER_DEADLINE_MS;
      try {
        if (opts && typeof opts.windowMs === "number") ms = opts.windowMs;
        else if (typeof MatrixBridge !== "undefined" && typeof MatrixBridge.answerDeadlineMs === "function") ms = MatrixBridge.answerDeadlineMs();
      } catch (e) {}
      const prior = _answers.get(id);
      if (prior) { clearTimeout(prior.timer); try { prior.resolve({ status: "none", reason: "asked-again" }); } catch (e) {} }
      const timer = setTimeout(() => {
        const w = _answers.get(id);
        if (w && w.resolve === resolve) _answers.delete(id);
        resolve({ status: "none", reason: "no-answer" });
      }, ms);
      _answers.set(id, { resolve: resolve, timer: timer });
    });
  }

  // --- Block-101  Read older messages from the server
  // Rules:    Rule-016  Order is the position first, then the event ID
  // Lessons:  Lesson-013  The message list changes while you wait

  // Only a save point with a real start of the room in it can begin a part of history.
  function _isHistoryAnchor(e) {
    if (!(e && e.type === "ddjp.checkpoint" && e.content && e.content.seed &&
          typeof e.content.floorL === "number")) return false;
    if (typeof StateDeriver === "undefined" || typeof StateDeriver.isSeed !== "function") return true;
    return StateDeriver.isSeed(e.content.seed);
  }

  // One message in a bot room can hold several events. So always read messages with this.
  function _normaliseAll(r) {
    try {
      if (typeof StreamManager === "undefined") return [];
      if (typeof StreamManager.normaliseAll === "function") return StreamManager.normaliseAll(r) || [];
      const one = (typeof StreamManager.normalise === "function") ? StreamManager.normalise(r) : null;
      return one ? [one] : [];
    } catch (e) { return []; }
  }

  // An event with the same number as the save point can be before or after it. Then this ID decides.
  function _floorBoundaryId() {
    try {
      if (typeof Floor === "undefined" || !Floor.current || !Floor.boundaryOf) return null;
      const b = Floor.boundaryOf(Floor.current());
      return (b && b.id) || null;
    } catch (e) { return null; }
  }

  // All channels of the room, back to a number or a time. reachedFrom says how far it really came.
  async function pageRange(fromL, toL, opts) {
    const o = (opts && typeof opts === "object") ? opts : {};
    const kinds = Array.isArray(o.kinds) && o.kinds.length ? o.kinds : null;
    const notBeforeTs = (typeof o.notBeforeTs === "number" && isFinite(o.notBeforeTs)) ? o.notBeforeTs : null;
    const out = [];
    let _reachedFrom = fromL;
    try {
      if (!client || typeof client.getRooms !== "function") return out;
      const rooms = client.getRooms().filter((r) => {
        try { return _isSpineChannel(r) && inScope(r.roomId); } catch (e) { return false; }
      }).filter((r) => {
        try { return !(typeof StreamManager !== "undefined" && typeof StreamManager.foldsRoom === "function") || StreamManager.foldsRoom(r.roomId); }
        catch (e) { return true; }
      }).filter((r) => !kinds || kinds.indexOf(_spineKindOf(r)) >= 0);
      for (const room of rooms) {
        const cap = (typeof History !== "undefined" && History.size) ? History.size() : ((typeof History !== "undefined" && History.MAX) ? History.MAX : 5000);
        const maxPages = Math.max(40, Math.ceil(cap / 20));
        let prev = -1, guard = 0;
        let _stoppedByTime = false;
        while (guard < maxPages) {
          const oldest = _oldestL(room);
          if (oldest !== null && oldest <= fromL) break;
          if (notBeforeTs !== null && room.timeline.length && _tsOfItem(room.timeline[0]) < notBeforeTs) {
            _stoppedByTime = true; break;
          }
          if (room.timeline.length === prev) break;
          prev = room.timeline.length;
          try { await client.scrollback(room, 100); } catch (e) { break; }
          guard++;
        }
        const _atEnd = room.timeline.length === prev;
        let _roomMin = null;
        const rank = _channelRank(room);
        for (const ev of room.timeline) {
          let raw = null;
          try { raw = ev.event || ev; } catch (e) { continue; }
          if (notBeforeTs !== null) { const ts = raw && (raw.origin_server_ts || raw.ts); if (typeof ts === "number" && ts < notBeforeTs) continue; }
          for (const norm of _normaliseAll(raw)) {
            if (norm && typeof norm.l === "number" && (_roomMin === null || norm.l < _roomMin)) _roomMin = norm.l;
            if (!norm || typeof norm.l !== "number" || norm.l < fromL || norm.l > toL) continue;
            if (typeof norm.senderRank !== "number") norm.senderRank = rank;
            out.push(norm);
          }
        }
        { const r = (_atEnd || (_roomMin !== null && _roomMin <= fromL)) ? fromL : (_roomMin !== null ? _roomMin : toL + 1);
          if (r > _reachedFrom) _reachedFrom = r; }
        if (_stoppedByTime) out.stoppedByTime = true;
      }
    } catch (e) {
      Logger.warn("MatrixBridge.pageRange: " + (e && e.message));
      // Nothing at all is better than a part that looks complete.
      return [];
    }
    out.sort((a, b) => (a.l - b.l) || (String(a.eventId) < String(b.eventId) ? -1 : (String(a.eventId) > String(b.eventId) ? 1 : 0)));
    out.reachedFrom = _reachedFrom;
    return out;
  }
  function _tsOfItem(it) {
    try { if (it && typeof it.getTs === "function") return it.getTs(); const r = (it && it.event) || it; return (r && typeof r.origin_server_ts === "number") ? r.origin_server_ts : null; }
    catch (e) { return null; }
  }

  const _olderFetch = Object.create(null);
  function _noteOlder(roomId, p) {
    if (!roomId || !p || typeof p.then !== "function") return p;
    _olderFetch[roomId] = p;
    const done = () => { if (_olderFetch[roomId] === p) delete _olderFetch[roomId]; };
    p.then(done, done);
    return p;
  }

  const PAGE_BACK_MAX = 250;
  // One channel, back to a time. enough can stop it earlier.
  async function _pageBackTo(roomId, sinceTs, enough) {
    const out = { ok: false, complete: false, reachedTs: null, pages: 0, stopped: false };
    const room = (roomId && client && client.getRoom) ? client.getRoom(roomId) : null;
    if (!room || typeof sinceTs !== "number" || !inScope(roomId)) return out;
    const oldestTs = () => (room.timeline.length ? _tsOfItem(room.timeline[0]) : null);
    const had = (fresh) => typeof enough === "function" && enough(room, fresh) === true;
    let prev = -1;
    out.stopped = had(room.timeline.length);
    while (out.pages < PAGE_BACK_MAX) {
      if (out.stopped) break;
      const o = oldestTs();
      if (o !== null && o < sinceTs) break;
      if (room.timeline.length === prev) { out.complete = true; break; }
      prev = room.timeline.length;
      try { await _noteOlder(roomId, client.scrollback(room, 100)); } catch (e) { out.reachedTs = oldestTs(); return out; }
      out.pages++;
      out.stopped = had(room.timeline.length - prev);
    }
    out.reachedTs = oldestTs();
    out.ok = true;
    return out;
  }
  function _spineKindOf(room) {
    const n = room && room.name ? room.name : "";
    for (const k of ["events", "checkpoints", "settings"]) if (n.indexOf(k + "-") === 0) return k;
    return null;
  }

  // A message of the bot with several events stays one message here. So nothing in it can pass as something it said
  // itself.
  async function readChannelBack(channels, key, sinceTs, stop) {
    const out = [];
    out.ok = false; out.complete = false; out.stopped = false; out.pages = 0; out.reachedTs = null;
    try {
      channels = _channelsBehind(channels);
      const id = channels && key ? channels[key] : null;
      const itemOf = (room, ev) => {
        let raw = null;
        try { raw = ev.event || ev; } catch (e) { return null; }
        const ts = raw && raw.origin_server_ts;
        if (!raw || raw.type !== "m.room.message" || typeof ts !== "number" || ts < sinceTs) return null;
        let body = null;
        try { body = JSON.parse(raw.content && raw.content.body); } catch (e) { body = null; }
        if (!body || typeof body !== "object" || typeof body.t !== "string") return null;
        return { id: raw.event_id, sender: raw.sender || null, senderLevel: _userLevelInRoom(room, raw.sender), ts: ts,
          l: (typeof body.l === "number") ? body.l : null, type: body.t, body: body };
      };
      const enough = (typeof stop !== "function") ? null : (room, fresh) => {
        for (let i = Math.min(fresh, room.timeline.length) - 1; i >= 0; i--) { const m = itemOf(room, room.timeline[i]); if (m && stop(m) === true) return true; }
        return false;
      };
      const back = await _pageBackTo(id, sinceTs, enough);
      out.pages = back.pages; out.reachedTs = back.reachedTs;
      if (!back.ok) return out;
      out.complete = back.complete; out.stopped = back.stopped;
      const room = client.getRoom(id);
      for (const ev of room.timeline) { const m = itemOf(room, ev); if (m) out.push(m); }
      out.ok = true;
      return out;
    } catch (e) {
      Logger.warn("MatrixBridge: reading a channel back failed — " + ((e && e.message) || e));
      return out;
    }
  }

  // --- Block-102  Side messages
  // Messages that change nothing in the room, for REP and song history. Only on the events channel of the owner or the
  // history channel.

  // Sending fills these in, or a bot room reads them as an act of someone. Who reads side messages uses the same
  // list.
  const SIDE_RESERVED = ["t", "l", "dv", "hv", "p", "pHash", "w", "og", "actor", "rank", "src", "at", "also", "evs"];
  function sideReserved() { return SIDE_RESERVED.slice(); }
  function sideRefusal(type, body) {
    if (typeof Vouch === "undefined" || typeof Vouch.isSide !== "function" || !Vouch.isSide(type)) return "not a side type";
    if (!body || typeof body !== "object" || Array.isArray(body)) return "no body";
    for (const k of SIDE_RESERVED) if (Object.prototype.hasOwnProperty.call(body, k)) return "reserved field " + k;
    return null;
  }
  async function sendSide(channels, type, body, key) {
    const why = sideRefusal(type, body);
    if (why) return { ok: false, reason: why };
    channels = _channelsBehind(channels);
    if (typeof key === "string" && key && key !== "events_owner") return _sendSideOn(channels, key, type, body);
    const owner = channels && channels.events_owner;
    if (!owner) return { ok: false, reason: "no owner-level channel" };
    if (getWriteChannelId(channels) !== owner) return { ok: false, reason: "this account cannot write the owner-level channel" };
    try { const sent = await sendEvent(owner, type, body); return { ok: true, eventId: (sent && typeof sent.eventId === "string" && sent.eventId) ? sent.eventId : null }; }
    catch (e) { return { ok: false, reason: "send failed — " + ((e && e.message) || e) }; }
  }
  async function _sendSideOn(channels, k, type, body) {
    let row = null;
    try { row = _channels().find((c) => c && c.key === k) || null; } catch (e) { row = null; }
    if (!row || row.kind !== "history") return { ok: false, reason: "not a channel a side message goes on (" + k + ")" };
    const target = channels && channels[k];
    if (!target) return { ok: false, reason: "no " + k + " channel" };
    const lv = getMyPowerLevel(target);
    if (typeof lv !== "number" || lv < row.level) return { ok: false, reason: "this account cannot write the " + k + " channel" };
    try { const sent = await sendEvent(target, type, body); return { ok: true, eventId: (sent && typeof sent.eventId === "string" && sent.eventId) ? sent.eventId : null }; }
    catch (e) { return { ok: false, reason: "send failed — " + ((e && e.message) || e) }; }
  }

  function _oldestL(room) {
    let lo = null;
    try {
      for (const ev of room.timeline) {
        for (const norm of _normaliseAll(ev.event || ev)) {
          if (norm && typeof norm.l === "number" && (lo === null || norm.l < lo)) lo = norm.l;
        }
      }
    } catch (e) {}
    return lo;
  }

  // --- Block-103  Connection, sleep and going live
  // A hidden tab is not a sleeping tab. Its timers are slow but its network is not, so the bot also keeps time by the
  // answers of the server (onServerAnswer).
  let _sessionWired = false;
  const _answerListeners = [];
  let _historyFeedWired = false;
  let _floorTrimWired = false;
  let _repageWired = false;
  function _wireSession() {
    if (_sessionWired || typeof Session === "undefined") return;
    Session.attach({
      now: () => Date.now(),
      setInterval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (h) => clearInterval(h),
      headCount: () => { try { return StreamManager.getLog().length; } catch (e) { return 0; } },
      settleMs: () => {
        try { return Math.floor(Dials.live(_mySettings(), "vouchJitter") / 2); }
        catch (e) { return 500; }
      },
      onConnectivity: (fn) => {
        try { window.addEventListener("online", () => fn(true)); window.addEventListener("offline", () => fn(false)); } catch (e) {}
      },
    });
    try {
      if (client && client.on) {
        client.on("sync", (state, prev, data) => {
          // The session ended, which is not the same as a lost connection.
          const out = !!_signedOut || !!(data && data.error && data.error.errcode === "M_UNKNOWN_TOKEN");
          if (state === "ERROR" || state === "RECONNECTING") { Session.connectionLost(out ? "signed-out" : undefined); return; }
          if (state !== "SYNCING" && state !== "PREPARED") return;
          // SYNCING comes after every answer, also an empty one. Only after an error it means that we are back.
          if (prev === "ERROR" || prev === "RECONNECTING" || prev === "CATCHUP") Session.connectionBack();
          Session.serverAnswered();
          for (const fn of _answerListeners.slice()) { try { fn(); } catch (e) {} }
        });
      }
    } catch (e) {}
    Session.start();
    _sessionWired = true;
  }
  function onServerAnswer(fn) { if (typeof fn === "function" && _answerListeners.indexOf(fn) < 0) _answerListeners.push(fn); }
  function offServerAnswer(fn) { const i = _answerListeners.indexOf(fn); if (i >= 0) _answerListeners.splice(i, 1); }
  function onSlept(fn) { try { if (typeof Session !== "undefined" && Session.onSlept) Session.onSlept(fn); } catch (e) {} }

  let _schedulerWired = false;
  function _wireScheduler() {
    if (_schedulerWired || typeof Scheduler === "undefined") return;
    Scheduler.attach({
      now: () => Date.now(),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h),
      random: () => Math.random(),
    });
    _schedulerWired = true;
  }

  function setRoomLive(v) {
    if (v === true) {
      // The past is read. Session decides when this tab is up to date.
      try { if (typeof Session !== "undefined") Session.replayFinished(); } catch (e) {}
      try { backfillHistory(); } catch (e) {}
    }
  }

  // --- Block-104  Which channels are ours

  // First from what we hold, and only then from the server.
  function _localPager() {
    return async function (fromL, toL) {
      try {
        const out = [];
        for (const raw of _heldHere()) {
          for (const ev of _normaliseAll(raw)) {
            if (!ev || typeof ev.l !== "number" || ev.l < fromL || ev.l > toL) continue;
            out.push(ev);
          }
        }
        out.sort((a, b) => (a.l - b.l) || (String(a.eventId) < String(b.eventId) ? -1 : (String(a.eventId) > String(b.eventId) ? 1 : 0)));
        if (!out.length || out[0].l > fromL) {
          try {
            const fetched = await pageRange(fromL, toL);
            if (Array.isArray(fetched) && fetched.length > out.length) return fetched;
          } catch (e) {}
        }
        return out;
      } catch (e) { return []; }
    };
  }

  // Only to show a name. Nothing depends on it.
  function _selectVoucher(vouchers) {
    const list = Array.isArray(vouchers) ? vouchers.filter(Boolean) : [];
    let best = null;
    for (const v of list) {
      if (best === null) { best = v; continue; }
      const vr = typeof v.rank === "number" ? v.rank : 0;
      const br = typeof best.rank === "number" ? best.rank : 0;
      if (vr > br) { best = v; continue; }
      if (vr === br && (typeof v.ts === "number" ? v.ts : 0) > (typeof best.ts === "number" ? best.ts : 0)) best = v;
    }
    return best;
  }

  function _addVoucherRecord(rec, v) {
    const out = Object.assign({ eventId: v && v.eventId, vouchers: [] }, rec || {});
    out.vouchers = Array.isArray(out.vouchers) ? out.vouchers.slice() : [];
    if (v && v.from !== undefined && out.vouchers.some((x) => x.from === v.from)) return out;
    if (v) out.vouchers.push({ from: v.from, rank: v.rank, ts: v.ts });
    out.representative = _selectVoucher(out.vouchers);
    return out;
  }

  let _activeScope = null;

  function setRoomScope(channels) {
    const s = Object.create(null);
    let n = 0;
    if (channels) {
      for (const k in channels) {
        const id = channels[k];
        if (id && typeof id === "string" && !s[id]) { s[id] = 1; n++; }
      }
    }
    // Replace the list. When you add to it, the last room stays in it.
    _activeScope = n ? s : null;
    _scopeChannels = channels || null;
    return n;
  }
  function clearRoomScope() { _activeScope = null; _scopeChannels = null; }
  // For a chat that you got later. setRoomScope also starts the engine of a bot room, so do not call that again.
  function addToRoomScope(roomId) {
    if (!_activeScope || !roomId || typeof roomId !== "string") return false;
    _activeScope[roomId] = 1;
    try { const r = client ? client.getRoom(roomId) : null; if (r) _loadRoomMembers(r); } catch (e) {}
    return true;
  }
  function inScope(roomId) {
    return !!(_activeScope && roomId && _activeScope[roomId]);
  }

  // The store holds every room that this device was ever in. Read it only through this.
  function _heldHere() {
    if (!_activeScope) return [];
    const all = (typeof EventCache !== "undefined") ? EventCache.values() : [];
    return all.filter((r) => r && r.room_id && _activeScope[r.room_id]);
  }

  // --- Block-105  Repair, and send copies
  // Nobody asks for a missing event: that costs messages, and an answer can be a lie. Copies come along with other
  // events, and we rebuild from those. A message with only copies is for a hole, or when I owe many and sent nothing for a while.
  // Lessons:  Lesson-004  Before you remove or rename code
  function _silentRepair(roomId) {
    if (typeof Vouch === "undefined" || typeof EventCache === "undefined") return 0;
    try {
      const held = _heldHere();
      const rebuilt = Vouch.repairFrom(held);
      let n = 0;
      for (const raw of rebuilt) {
        if (EventCache.has && EventCache.has(raw.event_id)) continue;
        try {
          // The content from the copy, the sender from the deleted event. Only with both it may go back into the room.
          const whole = Vouch.reconstruct(raw.event_id, held);
          if (whole.ok) {
            EventCache.store(Object.assign({}, whole.event, { room_id: whole.event.room_id || roomId || null }));
            StreamManager.ingest(whole.event);
            n++;
            continue;
          }
        } catch (e) {}
        try {
          EventCache.store(Object.assign({}, raw, { room_id: raw.room_id || roomId || null }));
          submitVoucher(raw.event_id, JSON.parse(raw.content.body), "repair");
          n++;
        } catch (e) {}
      }
      if (n) Logger && Logger.debug && Logger.debug("recovery: silently repaired " + n + " event(s) from held records");
      return n;
    } catch (e) { return 0; }
  }

  let _recoveryWired = false;
  let _recoveryRoom = null;
  let _recoveryChannels = null;
  let _repairTimer = null;
  const _REPAIR_DEBOUNCE_MS = 4000;
  function _scheduleSilentRepair() {
    if (_repairTimer) return;
    _repairTimer = setTimeout(() => {
      _repairTimer = null;
      try { _silentRepair(_recoveryRoom); } catch (e) {}
    }, _REPAIR_DEBOUNCE_MS);
  }
  let _holeSeen = false;
  let _lastCarrierSentAt = 0;
  const _CARRIER_QUIET_MS = 30000;
  const _STANDALONE_BACKLOG = 20;

  function _owedNow(held, myRank, settings) {
    return Vouch.owed(held, {
      myRank: myRank, myUserId: getUserId(), settings: settings, isLegal: _isLegal(),
      floorL: (typeof Floor !== "undefined" && Floor.position) ? Floor.position() : -1,
      floorId: _floorBoundaryId(),
    });
  }

  // preStaggered: Scheduler waited for our turn already. Do not wait again.
  function _proactiveWitness(roomId, urgent, preStaggered) {
    if (!_engineCarriesBackups()) return;
    if (typeof Vouch === "undefined" || !roomId) return;
    try {
      const settings = _mySettings();
      const myRank = _myRecoveryRank();
      const og = { ch: roomId, rk: myRank };
      const held = _heldHere();
      const hole = urgent || _holeSeen;
      if (!hole) {
        const quiet = (Date.now() - _lastCarrierSentAt) > _CARRIER_QUIET_MS;
        const owed = _owedNow(held, myRank, settings).targets.length;
        if (!(quiet && owed >= _STANDALONE_BACKLOG)) return;
      }
      const plan = { w: Vouch.bundleFor(held, _owedNow(held, myRank, settings).targets, _bundleCap()), og: og };
      if (!plan.w.length) return;
      const _wt = setTimeout(() => {
        _witnessTimers.delete(_wt);
        try {
          const held2 = _heldHere();
          // Others may have sent them while we waited. Then we send nothing.
          const fresh = Vouch.bundleFor(held2, _owedNow(held2, myRank, settings).targets, _bundleCap());
          if (!fresh.length) return;
          sendEvent(roomId, Vouch.BUNDLE_TYPE, { w: fresh, og: og })
            .catch((e) => Logger && Logger.warn && Logger.warn("Vouch bundle send failed: " + (e && e.message)));
        } catch (e) {}
      }, preStaggered ? 0 : (hole
           ? Math.floor(Math.random() * ((settings && settings.vouchJitter) || 1000) / 2)
           : Scheduler.slotMs({
               rank: () => myRank,
               spacing: () => Dials.live(settings, "vouchJitter"),
               rung: () => botRung(),
             })));
      _witnessTimers.add(_wt);
      _holeSeen = false;
    } catch (e) {}
  }
  const _witnessTimers = new Set();
  let _proactiveTimer = null;
  const _PROACTIVE_DEBOUNCE_MS = 4000;
  let _proactivePlannedUrgent = false;
  function _scheduleProactiveWitness() {
    if (!_recoveryRoom) return;
    if (typeof Scheduler === "undefined" || !Scheduler.plan) {
      if (_proactiveTimer) return;
      _proactiveTimer = setTimeout(() => {
        _proactiveTimer = null;
        try { _proactiveWitness(_recoveryRoom); } catch (e) {}
      }, _PROACTIVE_DEBOUNCE_MS);
      return;
    }
    const urgent = _holeSeen === true;
    if (Scheduler.isPending && Scheduler.isPending("vouch:proactive")) {
      // Something urgent does not wait behind normal work. If it is not marked as urgent, a hole waits for its turn.
      if (!urgent || _proactivePlannedUrgent) return;
      Scheduler.cancel("vouch:proactive");
    }
    _proactivePlannedUrgent = urgent;
    Scheduler.plan("vouch:proactive", {
      urgent: urgent,
      rank: () => getMyRank(_recoveryChannels),
      spacing: () => { try { return Dials.live(_mySettings(), "vouchJitter"); } catch (e) { return 1000; } },
      rung: () => botRung(),
      minDelayMs: _PROACTIVE_DEBOUNCE_MS,
      stillNeeded: () => {
        if (!_recoveryRoom) return false;
        try {
          const r = Vouch.owed(_heldHere(), {
            myRank: getMyRank(_recoveryChannels), myUserId: getUserId(),
            settings: _mySettings(), floorL: Floor.position(), floorId: _floorBoundaryId(), isLegal: _isLegal(),
          });
          return !!(r && r.targets && r.targets.length);
        } catch (e) { return true; }
      },
      run: () => { try { _proactiveWitness(_recoveryRoom, false, true); } catch (e) {} },
    });
  }

  // --- Block-106  Get one event back by its ID
  // We forget only on this device, the server keeps everything. unavailable: we could not ask. That says nothing
  // about the
  // event, so it is not remembered.
  function fetchOutcome(raw, err) {
    if (err) {
      const code = (err && (err.errcode || err.name)) || "";
      if (code === "M_NOT_FOUND") return { status: "missing", retryable: false, raw: null };
      return { status: "unavailable", retryable: true, raw: null };
    }
    if (!raw || typeof raw !== "object") return { status: "missing", retryable: false, raw: null };
    const un = raw.unsigned;
    if (un && un.redacted_because) return { status: "redacted", retryable: false, raw: null };
    const c = raw.content;
    const body = (c && typeof c.body === "string") ? c.body : null;
    if (!body) return { status: "redacted", retryable: false, raw: null };
    return { status: "found", retryable: false, raw: raw };
  }

  const _FETCH_CACHE_MAX = 64;
  const _fetchCache = new Map();
  const _fetchInFlight = new Map();

  async function fetchSpineEvent(eventId, roomId) {
    if (typeof eventId !== "string" || !eventId) return { status: "missing", retryable: false, raw: null };
    try {
      if (typeof EventCache !== "undefined" && EventCache.get) {
        const local = EventCache.get(eventId);
        if (local) return { status: "found", retryable: false, raw: local, local: true };
      }
    } catch (e) {}
    if (_fetchCache.has(eventId)) return _fetchCache.get(eventId);
    if (_fetchInFlight.has(eventId)) return _fetchInFlight.get(eventId);

    const room = roomId || (_recoveryChannels && (_recoveryChannels.settings_owner ||
                            _recoveryChannels.events_owner || _recoveryChannels.events_uncategorized)) || null;
    const p = (async () => {
      let raw = null, err = null;
      try {
        if (!client || typeof client.fetchRoomEvent !== "function") throw new Error("no client");
        raw = await client.fetchRoomEvent(room, eventId);
      } catch (e) { err = e; }
      const out = fetchOutcome(raw, err);
      if (!out.retryable) {
        _fetchCache.set(eventId, out);
        if (_fetchCache.size > _FETCH_CACHE_MAX) _fetchCache.delete(_fetchCache.keys().next().value);
      }
      _fetchInFlight.delete(eventId);
      return out;
    })();
    _fetchInFlight.set(eventId, p);
    return p;
  }

  // --- Block-107  Wait with a save point after a hole
  // The others need a moment to send what was deleted. A save point made in that moment would keep the wrong state.
  // But never without end: anyone may delete their own events, so one person could stop all save points. A new hole does not
  // make the wait longer, and many holes together stop it only for maxSealHoldMs. Rather lose an event than the room.
  const _SETTLE_MARGIN_MS = 1500;
  let _lastHoleAt = 0;
  // The whole way: someone sees the hole, waits, sends a copy, and we repair with it.
  function witnessCycleMs() {
    let jitter = 1000;
    try {
      const s = _mySettings();
      if (s && typeof s.vouchJitter === "number" && isFinite(s.vouchJitter)) jitter = s.vouchJitter;
    } catch (e) {}
    return _PROACTIVE_DEBOUNCE_MS + Math.floor(jitter / 2) + _REPAIR_DEBOUNCE_MS + _SETTLE_MARGIN_MS;
  }
  function sealHoldDecision(lastHoleAt, now, cycleMs, runSince, maxHoldMs) {
    if (!lastHoleAt) return { hold: false, remainingMs: 0, cycleMs: cycleMs, capped: false };
    const remainingMs = (lastHoleAt + cycleMs) - now;
    if (remainingMs <= 0) return { hold: false, remainingMs: 0, cycleMs: cycleMs, capped: false };
    if (typeof maxHoldMs === "number" && maxHoldMs > 0 && runSince && (now - runSince) >= maxHoldMs) {
      return { hold: false, remainingMs: 0, cycleMs: cycleMs, capped: true };
    }
    return { hold: true, remainingMs: remainingMs, cycleMs: cycleMs, capped: false };
  }
  function maxSealHoldMs() {
    const cycles = (typeof Continuity !== "undefined" && typeof Continuity.STUCK_CYCLES === "number")
      ? Continuity.STUCK_CYCLES : 6;
    return cycles * witnessCycleMs();
  }
  let _holdRunSince = 0;
  // This only asks. Do not reset the time here, or the second question gets through.
  function sealHoldForWitness(now) {
    return sealHoldDecision(_lastHoleAt, (typeof now === "number") ? now : Date.now(),
                            witnessCycleMs(), _holdRunSince, maxSealHoldMs());
  }

  function _onSpineForGaps() { _scheduleSilentRepair(); _scheduleProactiveWitness(); }
  function wireRecovery() {
    if (_recoveryWired) return;
    if (typeof StreamManager !== "undefined" && StreamManager.on) {
      StreamManager.on(Vouch.BUNDLE_TYPE, _onSpineForGaps);
      StreamManager.on("ddjp.dj.play", _onSpineForGaps);
      StreamManager.on("ddjp.dj.skip", _onSpineForGaps);
      _recoveryWired = true;
    }
  }

  // --- Block-108  Leave the open room
  // All that belongs to one room is emptied here. What belongs to the account goes on: the sync, the room list,
  // invites and
  // private chats.
  // Rules:    Rule-066  What starts in a room stops in leave
  function resetCheckpoints() {
    _activityReadAt = null;
    _releaseActivityRead();
    // Before History is emptied.
    _flushPendingPersist();
    try { if (typeof Floor !== "undefined") Floor.reset(); } catch (e) {}
    try { if (typeof Checkpoint !== "undefined") Checkpoint.reset(); } catch (e) {}
    try { if (typeof Continuity !== "undefined") Continuity.reset(); } catch (e) {}
    try { if (typeof History !== "undefined") History.reset(); } catch (e) {}
    try { if (typeof Activity !== "undefined") Activity.reset(); } catch (e) {}
    _historyBackfilled = false;
    _historyRestoredFor = null;
    try { if (typeof SettingsProof !== "undefined") SettingsProof.reset(); } catch (e) {}
    _deepeningSettings = false;
    try { if (typeof Vouch !== "undefined") Vouch.forgetTombstones(); } catch (e) {}
    _recoveryRoom = null;
    _recoveryChannels = null;
    clearRoomScope();
    _lastHoleAt = 0;
    _holdRunSince = 0;
    if (_proactiveTimer) { try { clearTimeout(_proactiveTimer); } catch (e) {} _proactiveTimer = null; }
    for (const k in _deferred) delete _deferred[k];
    if (_deferSweep) { try { clearInterval(_deferSweep); } catch (e) {} _deferSweep = null; }
    _lastHistCount = -1;
    _lastSealNote = "";
    _historyOwed = false;
    _backfillOwed = false;
    _historySizeSeen = null;
  }

  // Comes after resetCheckpoints. Stops everything that waits or still runs.
  function leaveRoom() {
    const out = { answers: 0, timers: 0 };
    try { if (typeof Scheduler !== "undefined" && Scheduler.cancelAll) Scheduler.cancelAll(); } catch (e) {}
    try { _stopSealTick(); } catch (e) {}
    if (_repairTimer) { try { clearTimeout(_repairTimer); } catch (e) {} _repairTimer = null; out.timers++; }
    for (const t of Array.from(_witnessTimers)) { try { clearTimeout(t); } catch (e) {} out.timers++; }
    _witnessTimers.clear();
    if (_rearmTimer) { try { clearTimeout(_rearmTimer); } catch (e) {} _rearmTimer = null; out.timers++; }
    _markPending.clear();
    if (_bankedSweep) { try { clearTimeout(_bankedSweep); } catch (e) {} _bankedSweep = null; out.timers++; }
    out.answers = cancelAnswers("the room was left");
    _backfillGen++;
    _historyBackfilled = false;
    try { setRoomLive(false); } catch (e) {}
    try { if (typeof Session !== "undefined" && Session.leaveRoom) Session.leaveRoom(); } catch (e) {}
    _activeClockRoom = null;
    _currentSpaceId = null;
    _roomHandle = null;
    return out;
  }

  // --- Block-109  Read a room when it opens
  // A shared room is read back to its start. With less, songs that were played come back in the queue. A bot room is
  // read
  // back to its newest save point.
  // Rules:    Rule-102  Only live events may cause an action
  //           Rule-079  Say "read everything" only when it is true
  // Lessons:  Lesson-013  The message list changes while you wait
  function _replayHasEnough(roomId, room) {
    try {
      if (typeof StreamManager === "undefined" || typeof StreamManager.replayHasEnough !== "function") return false;
      return !!StreamManager.replayHasEnough(roomId,
        room.timeline.map((ev) => ({ type: ev.getType(), content: ev.getContent(), sender: ev.getSender ? ev.getSender() : null })));
    } catch (e) { return false; }
  }

  // Only who wrote and when, so nothing has to be decrypted. The bot counts like everyone else.
  async function readBackActivity(roomId, sinceTs) {
    const out = { ok: false, people: {}, reachedTs: null, complete: false };
    try {
      const back = await _pageBackTo(roomId, sinceTs);
      if (!back.ok) return out;
      const room = client.getRoom(roomId);
      for (const ev of room.timeline) {
        const ty = ev.getType(), who = ev.getSender(), ts = ev.getTs();
        if ((ty !== "m.room.message" && ty !== "m.room.encrypted") || !who || typeof ts !== "number") continue;
        if (!(who in out.people) || ts > out.people[who]) out.people[who] = ts;
      }
      out.reachedTs = back.reachedTs;
      out.complete = back.complete;
      out.ok = true;
      return out;
    } catch (e) {
      Logger.warn("MatrixBridge: reading " + roomId + " back failed — " + (e && e.message));
      return out;
    }
  }

  let _activityReadAt = null, _activityReadBusy = false;
  let _activityReadGen = 0;
  function _releaseActivityRead() { _activityReadGen++; _activityReadBusy = false; }
  // Goes on after a bot room is open, until it knows who was active in the time that counts.
  async function _readActivityBack(roomId, room) {
    if (typeof StreamManager === "undefined" || typeof StreamManager.noteActivity !== "function") return;
    if (_activityReadAt && _activityReadAt.roomId !== roomId) _releaseActivityRead();
    _activityReadAt = { roomId: roomId, room: room };
    if (_activityReadBusy) return;
    _activityReadBusy = true;
    const gen = _activityReadGen, live = () => gen === _activityReadGen;
    const asRaw = (ev) => ({ event_id: ev.getId(), room_id: roomId, sender: ev.getSender(), ts: ev.getTs(),
                             type: ev.getType(), content: ev.getContent() });
    let guard = 0;
    try {
      StreamManager.noteActivity(room.timeline.map(asRaw));
      while (guard < 200 && live() && !StreamManager.activityCovered()) {
        const before = room.timeline.length;
        await client.scrollback(room, 100);
        if (!live()) break;
        guard++;
        const added = room.timeline.length - before;
        // Nothing new came, so this is the start. Did the list get shorter? Then the library began it again: not the start.
        if (added === 0) { StreamManager.noteActivity([], { complete: true }); break; }
        if (added < 0) break;
        StreamManager.noteActivity(room.timeline.slice(0, added).map(asRaw));
      }
      Logger.info("MatrixBridge: activity read back for " + roomId + " — " +
        (StreamManager.activityCovered() ? "the activity window is covered" : "stopped short; AFK keeps saying can't tell"));
    } catch (e) {
      Logger.warn("MatrixBridge: reading activity back failed for " + roomId + " — " + (e && e.message) + "; AFK keeps saying can't tell");
    } finally { if (live()) _activityReadBusy = false; }
  }
  function extendActivityRead() {
    try {
      if (!_activityReadAt || _activityReadBusy) return false;
      if (typeof StreamManager === "undefined" || typeof StreamManager.activityCovered !== "function") return false;
      if (StreamManager.activityCovered()) return false;
      _readActivityBack(_activityReadAt.roomId, _activityReadAt.room);
      return true;
    } catch (e) { return false; }
  }

  let _heldChatSwept = false;
  // Older versions kept the text of Present on the device.
  function _sweepHeldChat() {
    if (_heldChatSwept) return null;
    _heldChatSwept = true;
    const chatRooms = new Set();
    for (const id of (EventCache.roomIds ? EventCache.roomIds() : [])) {
      let r = null;
      try { r = (client && client.getRoom) ? client.getRoom(id) : null; } catch (e) { r = null; }
      if (r && _isChatChannel(r)) chatRooms.add(id);
    }
    if (!chatRooms.size) return { dropped: 0, rooms: 0 };
    const out = EventCache.dropRooms(chatRooms);
    Logger.info("MatrixBridge: removed " + out.dropped + " chat message(s) earlier builds kept on disk, from " +
      chatRooms.size + " chat room(s) — chat is never kept at rest");
    return { dropped: out.dropped, rooms: chatRooms.size };
  }

  async function replayRoom(roomId) {
    const room = client.getRoom(roomId);
    if (!room) return;
    Logger.info("MatrixBridge: replaying " + roomId);
    // First load what this device holds, so that deleted events can be put back.
    await EventCache.ensureLoaded();
    _sweepHeldChat();
    let reachedStart = false;
    let stoppedAtSavePoint = false;
    try {
      let prevLen = -1, guard = 0;
      while (room.timeline.length !== prevLen && guard < 200) {
        if (_replayHasEnough(roomId, room)) { stoppedAtSavePoint = true; break; }
        prevLen = room.timeline.length;
        await client.scrollback(room, 100);
        guard++;
      }
      if (!stoppedAtSavePoint && _replayHasEnough(roomId, room)) stoppedAtSavePoint = true;
      reachedStart = (guard < 200) && !stoppedAtSavePoint;
      if (stoppedAtSavePoint) Logger.info("MatrixBridge: download of " + roomId + " stopped at the bot's newest save point");
    } catch (e) {
      Logger.warn("MatrixBridge: scrollback failed for " + roomId + ": " + (e && e.message));
    }
    if (roomId === _settingsChannelId && reachedStart && typeof SettingsProof !== "undefined") {
      try { SettingsProof.markGenesisReached(); } catch (e) {}
    }
    if (stoppedAtSavePoint) _readActivityBack(roomId, room);
    const channelRank = _channelRank(room);
    const spine = _isSpineChannel(room);
    room.timeline.forEach(event => {
      if (spine) { _ingestSpineEvent(event, room, false); return; }

      const content = event.getContent();
      let parsedL = 0;
      let parsedType = null;
      if (event.getType() === "m.room.message" && content.body) {
        try {
          const parsed = JSON.parse(content.body);
          if (typeof parsed.l === "number") parsedL = parsed.l;
          if (typeof parsed.t === "string") parsedType = parsed.t;
        } catch (e) {}
      }
      updateInbound(parsedL);
      const raw = {
        event_id: event.getId(),
        type: event.getType(),
        sender: event.getSender(),
        room_id: room.roomId,
        ts: event.getTs(),
        content,
        l: parsedL,
        senderRank: channelRank,
        unsigned: event.getUnsigned ? event.getUnsigned() : null,
      };
      if (parsedType !== "ddjp.voucher") EventCache.store(raw);
      StreamManager.ingest(raw);
    });
  }

  // --- Block-110  The client, and public or private
  // The rule of the space in Matrix is the only place that says if a room is public.
  function getClient() { return client; }
  function getUserId() { return client ? client.getUserId() : null; }

  async function setSpaceJoinRule(spaceId, isPublic) {
    if (!client || !spaceId) return;
    const content = isPublic ? { join_rule: "public" } : { join_rule: "invite" };
    await _eventOut(() => client.sendStateEvent(spaceId, "m.room.join_rules", content, ""), "actions");
  }

  function getSpaceVisibility(spaceId) {
    const f = _formOf(spaceId);
    if (f) return f === "stale" ? null : getSpaceVisibility(f.spaceId);
    if (!_roomOf(spaceId)) return "private";
    const jr = _fact(spaceId, "joinRules");
    const rule = jr ? jr.getContent().join_rule : null;
    return rule === "public" ? "public" : "private";
  }

  // --- Block-111  Prove the settings before forgetting
  // Old events may only go when we are sure which settings counted at the save point.
  // Rules:    Rule-079  Say "read everything" only when it is true
  let _settingsProofWired = false;
  let _settingsChannelId = null;

  function _feedSettingsProofFromLog() {
    try {
      if (typeof StreamManager === "undefined" || typeof SettingsProof === "undefined") return;
      const log = StreamManager.getLog() || [];
      const settings = log.filter((e) => e && e.type === "ddjp.room.settings");
      if (settings.length) SettingsProof.ingest(settings);
      const fl = (typeof Floor !== "undefined" && Floor.position) ? Floor.position() : -1;
      if (fl >= 0) SettingsProof.markReadFrom(fl);
    } catch (e) {}
  }

  function _proveFloorSettings() {
    try {
      if (typeof Floor === "undefined" || !Floor.seed) return null;
      const seed = Floor.seed();
      if (!seed) return null;
      if (typeof SettingsProof === "undefined" || !SettingsProof.proveClaim) return null;
      // The place of the save point itself. At a later place, a wrong claim can look right.
      const at = Floor.position();
      return SettingsProof.proveClaim({
        claimed: seed.settings,
        settingsFrom: seed.settingsFrom,
        atL: at,
        floorL: at,
        floorNames: seed.settingsFrom,
      });
    } catch (e) { return null; }
  }

  let _deepeningSettings = false;
  function _deepenSettingsRead() {
    try {
      if (_deepeningSettings) return;
      if (typeof SettingsProof === "undefined" || !SettingsProof.needsDeeperRead) return;
      // Not proven because we read too little? Then read all settings, once, and ask again. A wrong claim is final.
      if (!SettingsProof.needsDeeperRead()) return;
      const forSpace = _currentSpaceId;
      _deepeningSettings = true;
      Promise.resolve()
        .then(() => SettingsProof.readBack(0))
        .then((r) => {
          _deepeningSettings = false;
          if (_currentSpaceId !== forSpace) return;
          if (!r || !r.ok) {
            Logger && Logger.debug && Logger.debug(
              "MatrixBridge: settings read-back did not complete (" + ((r && r.reason) || "no-answer") +
              ") — the forget licence stays withheld, and the next floor change will ask again");
            return;
          }
          const v = _proveFloorSettings();
          Logger && Logger.debug && Logger.debug(
            "MatrixBridge: settings read-back reached genesis (+" + (r.added || 0) +
            " event(s)); the floor's settings claim is now " + ((v && v.status) || "unproven"));
          if (typeof StreamManager !== "undefined" && StreamManager.trimToFloor) StreamManager.trimToFloor();
        })
        .catch((e) => {
          _deepeningSettings = false;
          Logger && Logger.warn && Logger.warn(
            "MatrixBridge: settings read-back threw: " + (e && e.message) +
            " — licence withheld, which is the safe direction");
        });
    } catch (e) { _deepeningSettings = false; }
  }

  function _settingsPager() {
    return async function (fromL, toL) {
      const forSpace = _currentSpaceId;
      try {
        if (!_settingsChannelId) return null;
        const room = client.getRoom(_settingsChannelId);
        if (!room) return null;
        let prevLen = -1, guard = 0;
        while (room.timeline.length !== prevLen && guard < 200) {
          prevLen = room.timeline.length;
          await client.scrollback(room, 100);
          guard++;
        }
        // We stopped, not the channel. So null: an empty list means that we looked and there was nothing.
        if (guard >= 200) return null;
        if (_currentSpaceId !== forSpace) return null;
        const rank = _channelRank(room);
        const out = [];
        room.timeline.forEach((event) => {
          try {
            if (!event.getType || event.getType() !== "m.room.message") return;
            const content = event.getOriginalContent ? event.getOriginalContent() : event.getContent();
            const ev = StreamManager.normalise({
              event_id: event.getId(), type: event.getType(), sender: event.getSender(),
              room_id: room.roomId, ts: event.getTs(), content: content, senderRank: rank,
            });
            if (!ev || ev.type !== "ddjp.room.settings") return;
            if (typeof toL === "number" && isFinite(toL) && ev.l > toL) return;
            if (typeof fromL === "number" && ev.l < fromL) return;
            out.push(ev);
          } catch (e) {}
        });
        out.sort((a, b) => (a.l - b.l) || (String(a.eventId) < String(b.eventId) ? -1 : (String(a.eventId) > String(b.eventId) ? 1 : 0)));
        return out;
      } catch (e) { return null; }
    };
  }

  // --- Block-112  Connect save points, history and proof
  // Floor is the save point that we stand on. It only says that it changed. What has to happen then stands here: let
  // old messages go, and start the pace of saving again. Without that, forgetting stops and nothing shows it.
  function _wireConcepts(channels) {
    try {
      if (channels && channels.settings_owner) _settingsChannelId = channels.settings_owner;
      // Not saved on the device: at every start it is found again from the save points in the room.
      if (typeof Floor !== "undefined") Floor.attach({
        log: () => { try { return StreamManager.proofLog ? StreamManager.proofLog() : StreamManager.getLog(); } catch (e) { return []; } },
        settings: () => _mySettings(),
        myRank: () => getMyRank(channels),
        trimmed: () => { try { return StreamManager._trimState() !== null; } catch (e) { return false; } },
        canProve: (f) => { try { return StreamManager.canProve(f); } catch (e) { return { ok: false, needsFetch: true }; } },
      });
      if (typeof Continuity !== "undefined") Continuity.attach({
        held: () => _heldHere(),
        floorL: () => { try { return Floor.position(); } catch (e) { return -1; } },
        // The song before the first one we hold was forgotten on purpose. This names it, or we would wait for it for ever.
        bankedPi: () => {
          try { const sd = Floor.seed(); return (sd && sd.nowPlaying && sd.nowPlaying.pi) || null; }
          catch (e) { return null; }
        },
        settings: () => _mySettings(),
      });
      if (typeof History !== "undefined") {
        History.attach({
          anchorOf: (e) => (_isHistoryAnchor(e) ? { l: e.content.floorL, seed: e.content.seed } : null),
          log: () => { try { return StreamManager.getLog(); } catch (e) { return []; } },
          awaitOpen: true,
          settled: () => { try { return typeof Session === "undefined" || !Session.phase ? true : Session.phase() === Session.LIVE; } catch (e) { return true; } },
          heldComplete: () => { try { return StreamManager.holdsWholeRoom ? StreamManager.holdsWholeRoom() : true; } catch (e) { return true; } },
          cut: () => { try { const f = (typeof Floor !== "undefined" && Floor.current) ? Floor.current() : null; return f && typeof f.floorL === "number" ? f.floorL : null; } catch (e) { return null; } },
          heldFrom: () => { try { return StreamManager.heldFrom ? StreamManager.heldFrom() : null; } catch (e) { return null; } },
          seed: () => { try { return (StreamManager.floorSeed && StreamManager.floorSeed()) || Floor.seed() || undefined; } catch (e) { return undefined; } },
          pageRange: pageRange,
          size: () => { try { const st = StreamManager.getState(); return (st && st.settings) ? st.settings.historySize : null; } catch (e) { return null; } },
          say: (line) => { try { Logger.info("MatrixBridge: history — " + line); } catch (e) {} },
        });
        if (!_historyFeedWired) {
          for (const t of ["ddjp.dj.play", "ddjp.dj.skip", "ddjp.media.skip"]) {
            StreamManager.on(t, _refreshHistory);
          }
          _historyFeedWired = true;
        }
        if (!_historySizeWired) { StreamManager.on("ddjp.room.settings", _historySizeChanged); _historySizeWired = true; }
      }
      _wireCacheRetire();
      if (typeof Floor !== "undefined" && Floor.onChange && !_floorTrimWired) {
        // Broken, and we forgot the events for it: get them back.
        Floor.onChange(function (ev) {
          if (!ev || ev.kind !== "needs-fetch") return;
          StreamManager.fetchBack({ fetch: (fromL, toL) => pageRange(fromL, toL), myRank: () => getMyRank(channels), settings: () => _mySettings(),
                                    heldRaws: () => { try { return _heldHere(); } catch (e) { return []; } } })
            .then((r) => Logger.info("MatrixBridge: fetch-back — " + (r && r.reason)), (e) => Logger.warn("MatrixBridge: fetch-back failed — " + ((e && e.message) || e)));
        });
        Floor.onChange(function (ev) {
          if (ev.kind !== "adopted" && ev.kind !== "moved") return;
          try {
            // Rows that were made under another save point go, and are read again.
            if (typeof History !== "undefined" && History.reconcileFloor && Floor.sigOf) {
              const f = Floor.current ? Floor.current() : null;
              if (f) {
                const rc = History.reconcileFloor(Floor.sigOf(f), f.floorL);
                if (rc && rc.dropped > 0) {
                  Logger.info("MatrixBridge: history — dropped " + rc.dropped + " row(s) settled " +
                    "under a floor the room has replaced; they will be re-read from the room");
                  try { History.refresh(); } catch (e) {}
                  Promise.resolve(History.fillGaps ? History.fillGaps() : null).then(() => _persistHistory(), () => _persistHistory());
                }
              }
            }
          } catch (e) {}
          // First prove, then forget. Forgetting takes the proof away.
          _proveFloorSettings();
          try { if (typeof StreamManager !== "undefined" && StreamManager.trimToFloor) StreamManager.trimToFloor(); }
          catch (e) {}
          _deepenSettingsRead();
          try {
            if (typeof Checkpoint !== "undefined" && Checkpoint.noteAdopted) {
              const fl = Floor.position();
              // Count both sides with _countable. Otherwise the next save point comes far too late, and nothing shows why.
              const below = (fl >= 0) ? StreamManager.getLog().filter(function (e) { return e.l <= fl; }) : [];
              const banked = Checkpoint._countable ? Checkpoint._countable(below) : below.length;
              Checkpoint.noteAdopted(null, banked, fl);
            }
          }
          catch (e) {}
        });
        _floorTrimWired = true;
      }
      if (typeof Floor !== "undefined" && Floor.onChange && !_repageWired) {
        Floor.onChange(function (ev) {
          // Weaker or gone: look for an older one.
          if (ev.kind !== "demoted" && ev.kind !== "withdrawn") return;
          try { Floor.thinJoin(_localPager()); } catch (e) {}
        });
        _repageWired = true;
      }
      if (typeof SettingsProof !== "undefined" && !_settingsProofWired) {
        SettingsProof.attach({
          now: () => Date.now(),
          pageSettings: _settingsPager(),
        });
        _feedSettingsProofFromLog();
        if (typeof StreamManager !== "undefined") {
          StreamManager.on("ddjp.room.settings", function (entry) {
            try { SettingsProof.ingest([entry]); } catch (e) {}
          });
        }
        _settingsProofWired = true;
      }
    } catch (e) { Logger && Logger.warn && Logger.warn("MatrixBridge: _wireConcepts: " + (e && e.message)); }
  }

  // --- Block-113  When to make a save point
  // We ask after every song change and with a timer. Checkpoint decides, and says no when nothing changed. In a bot
  // room only
  // the bot makes them.
  let _sealWired = false;
  function _onCheckpointArrived(entry) {
    try {
      const cp = entry && entry.content;
      const rank = (entry && typeof entry.senderRank === "number") ? entry.senderRank : 0;
      const author = (cp && cp.by) || (entry && entry.sender) || null;
      // The time of the server. The pause between save points counts from it.
      if (!Floor.remember(cp, rank, author, entry && entry.ts, entry && { l: entry.l, id: entry.eventId })) return;
      // One from the owner counts at once. One from others only when enough of them agree.
      if (TrustPolicy.tierOf(rank) === 0) {
        Floor.adopt({ floor: Object.assign({ u: author }, cp), tier: 0 });
      } else if (!Continuity.check().corroborated) {
        const sel = Floor.select(Floor._envProbe().myRank, _mySettings(),
          (q) => Floor.chainVerifies(q, StreamManager.proofLog ? StreamManager.proofLog() : StreamManager.getLog()));
        if (sel) Floor.adopt(sel);
      }
    } catch (e) {}
  }
  let _lastSealNote = "";
  function _onSpineForSeal(why) {
    if (!_enginePeerSeals()) return;
    const _why = (typeof why === "string" && why) ? why : "a room event";
    try { Floor.revalidate(); } catch (e) {}
    try {
      const v = Checkpoint.maySeal(Date.now());
      const note = (v && v.ok) ? "DUE" : ("not yet — " + ((v && v.reason) || "?"));
      if (note !== _lastSealNote) {
        _lastSealNote = note;
        Logger.info("MatrixBridge: SEAL asked by " + _why + " — " + note +
          (v && v.sinceFloor !== undefined ? " | since my floor " + Math.round(v.sinceFloor / 1000) + "s" : "") +
          (v && v.cooldownMs !== undefined ? " of " + Math.round(v.cooldownMs / 1000) + "s" : "") +
          (v && v.ladderMs ? " + " + Math.round(v.ladderMs / 1000) + "s for my rung" : "") +
          (v && v.newEvents !== undefined ? " | " + v.newEvents + " new events" : ""));
      }
    } catch (e) {}
    try { Checkpoint.planSeal(); } catch (e) {}
  }

  let _sealTick = null;
  // Four times in every pause, so that a quiet room gets its save point too.
  function _sealTickPeriod() {
    try {
      const cd = Dials.live(_mySettings() || {}, "checkpointCooldownMs");
      if (typeof cd === "number" && isFinite(cd) && cd > 0) return Math.max(30 * 1000, Math.floor(cd / 4));
    } catch (e) {}
    return 5 * 60 * 1000;
  }
  function _armSealTick() {
    _sealTick = setTimeout(function () {
      _sealTick = null;
      try { _onSpineForSeal("cadence tick"); } catch (e) {}
      _armSealTick();
    }, _sealTickPeriod());
  }
  function _startSealTick() { if (!_sealTick) _armSealTick(); }
  function _stopSealTick() { if (_sealTick) { clearTimeout(_sealTick); _sealTick = null; } }

  function wireCheckpoints(channels) {
    _wireConcepts(channels);
    if (typeof Checkpoint === "undefined") return;
    try {
      const cpCh = getCheckpointChannelId(channels);
      const amOwner = TrustPolicy.tierOf(getMyRank(channels)) === 0;
      const sendFn = cpCh ? (async (type, content) => {
        const r = await sendEvent(cpCh, type, content);
        // Only when it was really sent.
        try { noteSealed(); } catch (e) {}
        return r;
      }) : null;
      Checkpoint.attach({
        now: () => Date.now(),
        log: () => { try { return StreamManager.getLog(); } catch (e) { return []; } },
        held: () => _heldHere(),
        settings: () => _mySettings(),
        myRank: () => getMyRank(channels),
        myUserId: () => getUserId(),
        myDeviceId: () => { try { return client && client.getDeviceId ? client.getDeviceId() : null; } catch (e) { return null; } },
        amOwner: () => amOwner,
        isLegal: () => _isLegal(),
        disagrees: () => { try { return StreamManager.disagreesWithFloor ? StreamManager.disagreesWithFloor() : false; } catch (e) { return false; } },
        holdForWitness: (now) => sealHoldForWitness(now),
        thin: () => { try { return StreamManager._trimState() !== null; } catch (e) { return false; } },
        floorTs: () => { try { return Floor.anchorTs(); } catch (e) { return null; } },
        floorPos: () => { try { return Floor.position(); } catch (e) { return null; } },
        rung: () => botRung(),
        send: sendFn,
      });
      Checkpoint.noteArrival();
      if (!_sealWired) {
        StreamManager.on("ddjp.dj.play", _onSpineForSeal);
        StreamManager.on("ddjp.dj.skip", _onSpineForSeal);
        StreamManager.on("ddjp.media.skip", _onSpineForSeal);
        StreamManager.on("ddjp.checkpoint", _onCheckpointArrived);
        _sealWired = true;
      }
      if (_enginePeerSeals()) _startSealTick(); else _stopSealTick();
    } catch (e) { Logger && Logger.warn && Logger.warn("MatrixBridge.wireCheckpoints failed: " + (e && e.message)); }
    try {
      _recoveryRoom = (channels && (getWriteChannelId(channels) || channels.events_uncategorized || channels.events_owner)) || _recoveryRoom;
      _recoveryChannels = channels || _recoveryChannels;
      wireRecovery();
    } catch (e) {}
  }

  // --- Block-114  May this tab send
  // Not while it is offline, catches up, or just woke up. What is refused here must try again later, with
  // onAuthorReady. In
  // a quiet room nothing else would start it again.
  function mayAuthor() {
    try {
      if (typeof Session !== "undefined" && Session.mayAuthor && !Session.mayAuthor()) {
        const out = { ok: false, reason: "not-live", state: (Session.phase ? Session.phase() : null) };
        try { if (Session.suspendedBecause) out.because = Session.suspendedBecause(); } catch (e) {}
        try { if (Session.awaitingSignal) out.awaiting = Session.awaitingSignal(); } catch (e) {}
        return out;
      }
    } catch (e) {}
    return { ok: true };
  }

  function onAuthorReady(fn) {
    if (typeof fn !== "function") return;
    try {
      if (typeof Session === "undefined" || !Session.onChange) return;
      // Session gives one object with from and to, not two values.
      const _w = function (ev) {
        if (ev && ev.to === Session.LIVE) { try { fn(); } catch (e) {} }
      };
      _authorReadyWrappers.set(fn, _w);
      Session.onChange(_w);
    } catch (e) {}
  }
  const _authorReadyWrappers = new Map();

  // --- Block-115  The chain of save points, and the history check
  // Only the save points count that you reach from the one we stand on, by going back through prev.
  function _acceptedChain() {
    try { if (typeof StreamManager !== "undefined" && typeof StreamManager.floorChain === "function") return StreamManager.floorChain() || []; } catch (e) { return []; }
    try { const held = (Floor.heldCheckpoints ? Floor.heldCheckpoints() : []).filter((c) => c && c.h);
          const byH = new Map(held.map((c) => [c.h, c])); const out = []; const seen = new Set();
          let f = Floor.current ? Floor.current() : null;
          while (f && f.h && !seen.has(f.h)) { seen.add(f.h); out.push({ h: f.h, l: f.floorL, seed: f.seed, prev: f.prev || null,
            prevNull: !f.prev }); f = f.prev ? byH.get(f.prev) : null; }
          return out.reverse(); } catch (e) { return []; }
  }
  function _acceptedAnchors(events) {
    const cps = (events || []).filter((e) => _isHistoryAnchor(e)).map((e) => ({ l: e.content.floorL, seed: e.content.seed, h: e.content.h, prev: e.content.prev }));
    const byH = new Map(cps.filter((c) => c.h).map((c) => [c.h, c]));
    let h = null; try { const f = (typeof Floor !== "undefined" && Floor.current) ? Floor.current() : null; h = f ? f.h : null; } catch (e) { h = null; }
    try { if (typeof StreamManager !== "undefined" && typeof StreamManager.floorChain === "function") { const ec = StreamManager.floorChain() || []; h = ec.length ? ec[ec.length - 1].h : null; } } catch (e) {}
    const chain = []; const seen = new Set();
    while (h && byH.has(h) && !seen.has(h)) { seen.add(h); const c = byH.get(h); chain.push({ l: c.l, seed: c.seed }); h = c.prev; }
    return chain.length ? chain.sort((x, y) => x.l - y.l) : cps.map((c) => ({ l: c.l, seed: c.seed }));
  }
  async function _resolvedChain() { return _acceptedChain(); }
  // Looks further back on the server, a bit more each time, until it finds the save point before this one.
  async function _olderFloors(c0, need) {
    if (!c0 || !c0.prev || typeof c0.l !== "number") return [];
    let span = Math.max(1, Math.ceil((typeof need === "number" && isFinite(need)) ? need : 1));
    for (let t = 0; t < 24; t++) {
      const from = Math.max(0, c0.l - span);
      let ev = []; try { ev = await pageRange(from, c0.l); } catch (e) { ev = []; }
      const byH = new Map(); for (const e of ev || []) if (_isHistoryAnchor(e) && e.content.h) byH.set(e.content.h, e.content);
      if (byH.has(c0.prev)) {
        const out = []; let h = c0.prev; const seen = new Set([c0.h]);
        while (h && byH.has(h) && !seen.has(h)) { seen.add(h); const k = byH.get(h);
          out.push({ h: k.h, l: k.floorL, seed: k.seed, prev: k.prev || null, prevNull: !k.prev }); h = k.prev || null; }
        if (out.length && out[out.length - 1].prevNull) Logger.info("MatrixBridge: history — chain resolved from the room: " + out.length + " older floor(s), ending at the room's first floor");
        return out.reverse();
      }
      const reached = (ev && typeof ev.reachedFrom === "number") ? ev.reachedFrom : from;
      if (from <= 0 || reached > from) return [];
      span *= 2;
    }
    return [];
  }
  // To find mistakes: reads the room again and says what this device misses or has too many. It changes nothing.
  async function historyAudit() {
    const head = (StreamManager.getLog() || []).reduce((mx, e) => (typeof e.l === "number" && e.l > mx) ? e.l : mx, 0);
    const w = (History.windowFrom ? History.windowFrom() : null);
    let fromL = 0, floorW = null, anch = null;
    if (w !== null) {
      let ch = _acceptedChain();
      for (let k = 0; k < 10000 && ch.length && ch[0].l > w && ch[0].prev; k++) { const ext = await _olderFloors(ch[0], ch[0].l - w + 1); if (!ext.length) break; ch = ext.filter((c) => c.l < ch[0].l).concat(ch); }
      const at = ch.filter((c) => c.l <= w);
      floorW = at.length ? at[at.length - 1] : null;
      if (floorW) { fromL = floorW.l + 1; anch = ch.filter((c) => c.l >= floorW.l).map((c) => ({ l: c.l, seed: c.seed })); }
    }
    let events = []; try { events = await pageRange(fromL, Math.max(head, 1) + 100000); } catch (e) { events = []; }
    const reached = (events && typeof events.reachedFrom === "number") ? events.reachedFrom : null;
    const rep = History.auditAgainst(events, floorW ? { reachedFrom: reached, anchors: anch, from: w } : { reachedFrom: reached, anchors: _acceptedAnchors(events) });
    const startOk = (events || []).some((e) => typeof e.l === "number" && e.l <= 1);
    Logger.info("MatrixBridge: HISTORY AUDIT — truth " + rep.truthCount + " song(s), this device " + rep.deviceCount + "; " + rep.missing.length + " missing, " + rep.extra.length + " extra; " +
      rep.eventsRead + " event(s) read" + (floorW ? ", from the save point at l=" + floorW.l + " that anchors the window (its oldest song at l=" + w + "; nothing below it is kept or compared)"
        : (startOk ? ", from the room's start" : " — DID NOT REACH THE ROOM'S START (truth is partial)")) +
      "; coverage " + JSON.stringify(rep.coverage.ranges) + "; stored table " + (rep.stored ? JSON.stringify(rep.stored) : "none restored"));
    for (const r of rep.missing) Logger.info("MatrixBridge: HISTORY AUDIT — missing " + r.pi + " at l=" + r.l + " " + r.songKey + " by " + r.dj + " — " + r.why);
    for (const r of rep.extra) Logger.info("MatrixBridge: HISTORY AUDIT — extra " + r.pi + " at l=" + r.l + " " + r.songKey + " by " + r.dj + " — from " + r.src + (r.floorSig ? " under " + String(r.floorSig).slice(0, 12) : ""));
    for (const r of rep.differs || []) Logger.info("MatrixBridge: HISTORY AUDIT — differs " + r.pi + " at l=" + r.l + ": the room says " + r.songKey + ", this device " + r.deviceSongKey + " (from " + r.src + ")");
    for (const r of rep.rawVsFloors || []) Logger.info("MatrixBridge: HISTORY AUDIT — the raw fold from the start disagrees with the floors at " + r.pi + " l=" + r.l + " (" + r.songKey + "): " + r.raw);
    for (const c of rep.rawHeadsDisagree || []) Logger.info("MatrixBridge: HISTORY AUDIT — at the floor l=" + c.floorL + " the raw fold's head is " + c.rawHead + ", the floor's " + c.floorHead);
    for (const c of rep.floorChecks || []) Logger.info("MatrixBridge: HISTORY AUDIT — the segment before the floor l=" + c.floorL + " reaches head " + c.segmentHead + ", but the floor banks " + c.floorHead);
    for (const c of rep.settled || []) for (const d of c.dropped) Logger.info("MatrixBridge: HISTORY AUDIT — a save point settled a same-position race at l=" + d.l +
      " by first arrival; history follows the save point (the save point at l=" + c.floorL + " did not count " + d.pi + ")");
    rep.reachedStart = startOk; rep.fromL = fromL;
    return rep;
  }
  function offAuthorReady(fn) {
    const w = _authorReadyWrappers.get(fn); if (!w) return;
    _authorReadyWrappers.delete(fn);
    try { if (typeof Session !== "undefined" && Session.offChange) Session.offChange(w); } catch (e) {}
  }

  // --- Block-116  May this tab start the next song
  // Also not when we surely miss a part of the past. Not sure is a yes: everyone refuses a wrong next song, but a
  // wrong no
  // stops the music.
  function mayAdvance() {
    const fit = mayAuthor();
    if (!fit.ok) return fit;
    try {
      if (typeof Continuity !== "undefined" && Continuity.mayAdvance) {
        let _banked = null;
        try { const _sd = (typeof Floor !== "undefined" && Floor.seed) ? Floor.seed() : null;
              _banked = (_sd && _sd.nowPlaying && _sd.nowPlaying.pi) || null; } catch (e) {}
        const v = Continuity.mayAdvance(_heldHere() || [], _mySettings() || {},
                                       (typeof Floor !== "undefined" && Floor.position) ? Floor.position() : -1,
                                       _banked, _floorBoundaryId());
        // Only a gap that others confirm. Otherwise one made-up event stops the whole room.
        if (v && v.state === "short") return { ok: false, reason: "missing-history", state: "short" };
      }
    } catch (e) {}
    return { ok: true };
  }

  function getCreateContent(spaceId) {
    try {
      const ev = _fact(spaceId, "create");
      return ev ? ev.getContent() : null;
    } catch (e) { return null; }
  }

  // --- Block-3358  What sort of room it is
  // For the room list, joining by ID and opening. x: a room, or the record that it was made with. null: there is no record yet.
  // ddjp: a room of DDJP that this app can open. Names and channels do not count. space: it holds other rooms. mode: which engine runs it. older, newer: made by
  // another version. format: its number, and opens: the number this app opens. marked: made by DDJP, also when it is only a channel. partOf: the room it says it is
  // a channel of.
  // Rules:    Rule-106  Change what a room accepts? New room format
  function roomKind(x) {
    const c = typeof x === "string" ? getCreateContent(x) : x;
    if (!c || typeof c !== "object") return null;
    let mode = null;
    try { mode = Backends.resolveMode(c); } catch (e) { mode = null; }
    const format = formatOf(c), older = typeof format === "number" && format < ROOM_FORMAT, space = c.type === "m.space";
    return { ddjp: space && !!mode && !older, space: space, mode: mode, older: older, newer: typeof format === "number" && format > ROOM_FORMAT, format: format, opens: ROOM_FORMAT,
      marked: ["ddjp_mode", "ddjp_room", "ddjp_kind"].some((k) => Object.prototype.hasOwnProperty.call(c, k)), partOf: typeof c.ddjp_room === "string" ? c.ddjp_room : null,
      part: typeof c.ddjp_kind === "string" ? c.ddjp_kind : null };
  }
  // The rooms that a space holds, in the order of Matrix.
  function roomsInside(roomId) { try { return spaceChildIds(roomId) || []; } catch (e) { return []; } }
  // May I put a new channel in it?
  function mayAddTo(spaceId) { const mine = getMyPowerLevel(spaceId); return typeof mine === "number" && mine >= SPACE_CHILD_LEVEL; }

  // --- Block-117  What this file gives to others
  // Names with ForTest are only for tests. _setClient, _setAccountHost and _tellReport are only for matrixaccount.js.
  if (typeof Ranks !== "undefined" && Ranks && typeof Ranks.setCreatorLevel === "function") Ranks.setCreatorLevel(CREATOR_LEVEL);

  return {
    mayAdvance, mayAuthor, withMyRank: _withMyRank, onAuthorReady, offAuthorReady, onServerAnswer, offServerAnswer, onSlept, historyAudit,
    start, waitForSync, isSynced, waitForSpaceChildren, waitForJoinedCount, onRawEvent, offRawEvent, inWords, onProgress,
    createDDJPSpace, ROOM_FORMAT, roomFormatOf, formatOf, discardCreation, joinSpace, joinRoomChannels, declineInvite, inviteToSpace, assignRank, createUpgradeBatch, highestPresentBatch, creationPlan,
    botLevelAfterUpgrade,
    RANK_LIMIT_MS,
    leaveRoomForGood,
    inTurn, sendMembership, recheckTurns, doorState, onDoorChange, offDoorChange,
    roomKind, roomsInside, mayAddTo,
    markedFor, leaveSetOf, leftoverChannels, leaveLeftovers,
    roomAttention, repairRoomChannels, leaveRooms, newestStampHeld,
    leaveRoomGroups, batchMadeAt,
    onPace, onSyncState, syncState, sendThrough,
    onReport, offReport,
    banFromRoom, kickFromRoom, mayBanIn, banLog,
    sendMessage, readyForText, expectSecret, sendEvent, sendSide, sideRefusal, sideReserved, readChannelBack, redactEvent, recentChatMessages, replayRoom, readBackActivity, spineRestoreDecision,
    wireCheckpoints, resetCheckpoints, leaveRoom, cancelAnswers, heldHere: _heldHere,
    setRoomScope, clearRoomScope, addToRoomScope, inScope,
    holeStampAt, startsNewHoldRun, pageRange, setRoomLive, sealHoldDecision, startsSealHold,
    deliveryState, deferralExpired, roomHistory, historyCoverage, historyAddedAt, historyAddedAtL, rankAssignable, ownChannelKeys, persistHistoryNow, extendActivityRead, backfillHistory, rearmHistoryBackfill, oweHistoryBackfill,
    awaitAnswer, answerDeadlineMs, advanceBackupMs,
    onHistoryChange, offHistoryChange,
    historySummaries, historyReadingOf, readHistorySummaries, historyIdle,
    fetchSpineEvent, fetchOutcome,
    _setClientForTest: function (c) { client = c; },
    _setJoinSleepForTest: function (fn) { _joinSleep = fn; },
    _joinSkipsForTest: function () { return _joinSkips; },
    _onStateEventForTest: function (ev) { _onStateEvent(ev); },
    _actChannelForTest: function (h) { const f = _formOf(h); return (f && f !== "stale") ? _actChannel(f.channels) : null; },
    _onRoomForTest: function (room) { _onRoomArrived(room); },
    _sweepHeldChatForTest: function () { _heldChatSwept = false; return _sweepHeldChat(); },
    _setRankLaterForTest: function (fn) { _rankRetryLater = fn; },
    _setRankClockForTest: function (sleep, later, unlater, now) { if (sleep) _rankSleep = _paceCounted(sleep); if (later) _rankLater = later; if (unlater) _rankUnlater = unlater; if (now) _paceNow = now; },
    _paceForTest: function () { return { gap: _pace.gap, min: PACE_MIN_MS, max: PACE_MAX_MS, lastAt: _pace.lastAt, held: _evq.length }; },
    _setPaceSleepForTest: function (fn) { _paceSleep = _paceCounted(fn); },
    _setAnswerClockForTest: function (later, unlater) { if (later) _answerLater = later; if (unlater) _answerUnlater = unlater; },
    ROOM_VERSION,
    _setClient, _setAccountHost, _tellReport,
    _isChatChannel, _isSpineChannel, _isHistoryChannel, _recordTombstone, _wireConcepts, _viaFor,
    getRankInfo, getMyRank, getWriteChannelId, getCheckpointChannelId, botRung, getRoster, shortName, getUserEffectiveRank, desiredMembership: _desiredMembership,
    channelName, channelKey, channelKeyFromName, eventsKeyForLevel, channelTaxonomy, spaceChildIds, channelMarkOf, markedOptions,
    onRankChange, onRankSettled, onRoomsChanged, offRoomsChanged,
    onChildListed, onChannelJoined, setSpaceJoinRule,
    getSpaceVisibility,
    getClient, getUserId, seedClock, roomHandle, getCreateContent, mayRedactIn, onMemberChange,
    _roomOfHandleForTest: function (h) { return (h && h === _roomHandle) ? _currentSpaceId : null; },
    getMyPowerLevel, accountsAtLevel, spaceChildLevel, maxUpgradeBatch,
    rankReadings,
    joinedMembersOf, invitedMembersOf, amJoined, newestStampIn, kickLevelOf, presenceChatKey: _presenceChatKey, stopRankChange,
    inviteToPresence, removeFromPresence,
    syncFilterDefinition, loadMembers, membersReady, membersHeld, membersLate, membersOf, memberIn, memberEventIn, MEMBERS_WAIT_MS,
    roomIds, roomName, myMembershipIn, userLevelIn, joinedCount, invitedCount, roomStateEvent, hasClient,
    encryptionEventIn,
    roomFacts: function () { return { facts: ROOM_FACTS, open: ROOM_FACTS_OPEN, reads: ROOM_FACT_READS }; },
    _earlyReadsForTest: function () { return _earlyReads.slice(); },
    _setMembersClockForTest: function (later, unlater, now) { if (later) _membersLater = later; if (unlater) _membersUnlater = unlater; if (now) _membersNow = now; },
  };
})();

// bootstrap: signing in and the room list run on this engine, before any room is open.
Backends.register("backend1", { MatrixBridge: B1MatrixBridge },
  { ready: true, bootstrap: true, channels: B1MatrixBridge.channelTaxonomy(),
    label: "Shared room",
    blurb: "Everyone's client agrees on what happened. No one runs it." });
