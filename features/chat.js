// File-046  Chat
// Job:      sends and receives the messages of the room chats and of private chats, through the middle layer, and keeps the
//           list of private chats. The screen is ui/chat.js
// Rules:    Rule-050  Never store what someone wrote in chat
// Lessons:  -
// History:  History-045  Chat asks only the middle layer

// --- Block-276  Length limit and mentions
const Chat = (() => {
  // For sending and for receiving. Two checks would one day differ, and then we send what we do not show.
  const MAX_CHARS = 512;
  // Whole characters, so an emoji is one. Every app must count the same.
  function charCount(text) { return Array.from(text == null ? "" : String(text)).length; }
  function isTooLong(text) { return charCount(text) > MAX_CHARS; }
  const TOO_LONG = "chat.too-long";
  const EVENT_KINDS = Object.freeze({
    // Another Matrix app can send longer ones. Its text is thrown away. Only the fact can show in the chat.
    [TOO_LONG]: Object.freeze({ verb: "sent a message that was too long to show", shownByDefault: false }),
  });

  const _ID_CHAR = /[a-z0-9._=\-/+:@]/;
  // Only the full Matrix ID as a word of its own. Two people can have the same name, and names change.
  // A dot or colon behind it ends the sentence, but in "@me:hs.org" it is another person.
  function mentions(body, userId) {
    if (typeof body !== "string" || !body || typeof userId !== "string" || !userId) return false;
    const hay = body.toLowerCase(), id = userId.toLowerCase();
    for (let i = hay.indexOf(id); i >= 0; i = hay.indexOf(id, i + 1)) {
      const before = i > 0 ? hay[i - 1] : "", after = hay[i + id.length] || "", next = hay[i + id.length + 1] || "";
      const okBefore = !before || !_ID_CHAR.test(before);
      const okAfter = !after || !_ID_CHAR.test(after) || ((after === "." || after === ":") && (!next || !_ID_CHAR.test(next)));
      if (okBefore && okAfter) return true;
    }
    return false;
  }

  function mentionText(userId) {
    const id = (typeof userId === "string") ? userId.trim() : "";
    if (!/^@[^\s:]+:\S+$/.test(id)) return { ok: false, reason: "no-user" };
    return { ok: true, text: id };
  }

  // --- Block-277  Which chats, and who listens
  // Two questions: from which chats may I receive (_readable, all that I may read), and where does my next message go
  // (currentChatId, always one).
  let currentChatId = null;
  let _readable = [];
  // A list, because the screen, the activity record and the bot all listen.
  const _msgListeners = [];
  let _onRedaction = null;   // only the screen listens to deletions

  function onMessage(fn) {
    if (typeof fn !== "function") return;
    if (_msgListeners.indexOf(fn) < 0) _msgListeners.push(fn);
  }
  function onRedaction(fn) { _onRedaction = fn; }

  function init(chatId) {
    currentChatId = chatId;
    _readable = chatId ? [chatId] : [];
    MiddleLayer.on("chatMessages", _handleLine);
    Logger.debug("Chat: init for " + chatId);
  }

  function destroy() {
    MiddleLayer.off("chatMessages", _handleLine);
    currentChatId = null;
    _readable = [];
  }

  // Replaces the list. Adding to it would keep the chats of the last room.
  function setReadableTiers(ids) {
    _readable = (Array.isArray(ids) ? ids : []).filter((x) => typeof x === "string" && x);
  }
  function readableTiers() { return _readable.slice(); }

  // null: there is no chat left. Then sending is refused, or it would go to the room we just left.
  function setRoom(chatId) {
    if (!chatId) { if (currentChatId) Logger.debug("Chat: no chat to send to"); currentChatId = null; return; }
    if (chatId === currentChatId) return;
    currentChatId = chatId;
    if (_readable.indexOf(chatId) < 0) _readable = _readable.concat([chatId]);
    Logger.debug("Chat: switched to " + chatId);
  }

  // --- Block-278  Receive a room message
  // First the check if this chat is one of ours. A new kind of message goes behind that check too.
  function _handleLine(m) {
    if (!_readable.length) return;   // no room yet: take nothing
    if (_readable.indexOf(m.ref) < 0) return;

    if (m.kind === "deleted") {
      // Never guess which message was meant.
      if (!m.gone) { Logger.warn("Chat: redaction with no target id"); return; }
      if (_onRedaction) _onRedaction(m.gone, m.ref, m.from);
      return;
    }
    // Encrypted text comes when it can be read, or as sealed. Sealed can come again later, with the text.
    const body = _sanitize(m.says || "");
    const long = isTooLong(body);
    // One listener with an error may not stop the others. New values go at the end of the list.
    for (const fn of _msgListeners) {
      try { fn(m.id, m.from, long ? "" : body, m.sealed, m.at, m.ref, long); }
      catch (e) { Logger.warn("Chat: a message listener threw — " + ((e && e.message) || e)); }
    }
  }

  // --- Block-279  Delete a room message
  // No rank check here, on purpose: only the server decides. A refusal is told as a refusal.
  function mayRedactOthers() {
    try { return !!currentChatId && MiddleLayer.chatReach(currentChatId).mayDelete; } catch (e) { return false; }
  }

  async function redact(eventId) {
    if (!currentChatId) return { ok: false, reason: "no-room" };
    if (!eventId) return { ok: false, reason: "no-target" };
    try {
      await MiddleLayer.act("chat.redact", { ref: currentChatId, id: eventId });
      return { ok: true };
    } catch (e) {
      const msg = (e && e.message) || "";
      Logger.warn("Chat: redact failed — " + msg);
      const reason = /403|forbidden|not permitted/i.test(msg) ? "forbidden" : "redact-failed";
      return { ok: false, reason: reason, error: msg };
    }
  }

  // --- Block-280  Send to a room chat
  // Answers ok, or the reason why not, and never throws. The screen then keeps the text and says what is wrong.
  // Rules:    Rule-007  Bot messages go to the main chat

  // For everything that a machine sends. send follows the chat that is open on this device.
  async function sendTo(chatId, text) {
    if (!chatId) { Logger.warn("Chat: no chat room"); return { ok: false, reason: "no-room" }; }
    const safe = cleanLinks(_sanitize(String(text == null ? "" : text).trim()));
    if (!safe) return { ok: false, reason: "empty" };
    if (isTooLong(safe)) return { ok: false, reason: "too-long", count: charCount(safe), max: MAX_CHARS };
    if (!cryptoReady()) return { ok: false, reason: "no-crypto" };
    try {
      await MiddleLayer.act("chat.send", { ref: chatId, text: safe });
      return { ok: true };
    } catch (e) {
      const msg = (e && e.message) || "";
      Logger.warn("Chat: send failed — " + msg);
      const reason = /encryption/i.test(msg) ? "no-crypto" : "send-failed";
      return { ok: false, reason: reason, error: msg };
    }
  }

  async function send(text) {
    if (!currentChatId || _readable.indexOf(currentChatId) < 0) { Logger.warn("Chat: no chat to send to"); return { ok: false, reason: "no-room" }; }
    return sendTo(currentChatId, text);
  }

  // Also false when we could send but not receive.
  function cryptoReady() {
    try { return MiddleLayer.secureChat().ready; }
    catch (e) { return false; }
  }
  async function retryCrypto() {
    try { return !!(await MiddleLayer.act("chat.retrySecure")); }
    catch (e) { Logger.warn("Chat: retryCrypto failed — " + (e && e.message)); return false; }
  }

  // --- Block-281  The last messages of a chat
  // Once for each chat, when it opens. After that only new messages come: scrolling up fetches nothing.
  async function backfillRecent(count, chatId, opts) {
    const target = (typeof chatId === "string" && chatId) ? chatId : currentChatId;
    if (!target) return { messages: [] };
    if (_readable.indexOf(target) < 0) return { messages: [] };
    let res;
    try { res = await MiddleLayer.chatMessages(target, count, opts); }
    catch (e) { Logger.warn("Chat: backfill failed: " + (e && e.message)); return { messages: [] }; }
    return { messages: res.map(_asLine) };
  }

  function _asLine(m) {
    const b = _sanitize(m.says || ""), long = isTooLong(b);
    return { id: m.id, sender: m.from, body: long ? "" : b, failed: m.sealed, ts: m.at, tooLong: long };
  }

  // --- Block-282  Take tracking codes out of links
  // Only in what you send yourself. Nothing is looked up. Only what stands behind the "?" changes. Not sure? Leave
  // the link as it is: a broken link is worse than a code too many. So a new name comes in the list only after a real shared
  // link showed it.
  const LINK_TRACKING_ANY = ["fbclid", "gclid"];
  // Left in on purpose, because no real shared link proved that they track: YouTube pp, Rumble e9s sci mref, Twitch
  // tt_medium, Instagram igsi, TikTok language, Spotify nd, Bandcamp from, Steam curator_clanid, GOG as track_click, Epic
  // epic_affiliate, Ubisoft ucid maltcode.
  const LINK_TRACKING = {
    "youtube.com": ["si", "is", "feature"],
    "youtu.be": ["si", "is", "feature"],
    "tiktok.com": ["_t", "_r", "_d", "u_code", "preview_pb", "sharer_language", "share_app_id", "share_item_id", "share_link_id",
                   "share_iid", "source", "timestamp", "user_id", "sec_user_id", "item_author_type", "social_share_type", "ugbiz_name",
                   "ug_btm", "link_reflow_popup_iteration_sharer", "enable_checksum", "checksum", "tt_from", "is_from_webapp",
                   "sender_device", "sender_web_id", "web_id", "is_copy_url"],
    "instagram.com": ["igsh", "igshid"],
    "x.com": ["s", "t", "ref_src"],
    "twitter.com": ["s", "t", "ref_src"],
    "reddit.com": ["share_id"],
    "soundcloud.com": ["si"],
    "spotify.com": ["si"],
    "chess.com": ["ref_id"],
    "steampowered.com": ["snr"],
    "humblebundle.com": ["partner", "refc"],
    "gog.com": ["pp"],
  };
  // Short links: the code is the link itself.
  const LINK_OPAQUE_HOSTS = ["vm.tiktok.com", "vt.tiktok.com", "spotify.link", "on.soundcloud.com", "redd.it", "s.team"];
  function _linkOpaque(host, path) {
    if (LINK_OPAQUE_HOSTS.some((b) => host === b || host.endsWith("." + b))) return true;
    if ((host === "tiktok.com" || host.endsWith(".tiktok.com")) && /^\/t\//.test(path)) return true;
    if ((host === "reddit.com" || host.endsWith(".reddit.com")) && /^\/r\/[^/]+\/s\//.test(path)) return true;
    return false;
  }
  function _linkTable(host) {
    for (const base of Object.keys(LINK_TRACKING)) if (host === base || host.endsWith("." + base)) return LINK_TRACKING[base];
    return [];
  }
  // Cuts pieces out and leaves the rest letter for letter. Building the address again could change a link.
  function cleanLink(word) {
    const raw = String(word == null ? "" : word);
    let u;
    try { u = new URL(raw); } catch (e) { return raw; }
    if (u.protocol !== "https:") return raw;
    const host = (u.hostname || "").toLowerCase();
    if (_linkOpaque(host, u.pathname || "")) return raw;
    const hashAt = raw.indexOf("#");
    const head = hashAt < 0 ? raw : raw.slice(0, hashAt), frag = hashAt < 0 ? "" : raw.slice(hashAt);
    const qAt = head.indexOf("?");
    if (qAt < 0) return raw;
    const table = _linkTable(host);
    const drop = (seg) => { const k = seg.split("=")[0];
      return k.indexOf("utm_") === 0 || LINK_TRACKING_ANY.indexOf(k) >= 0 || table.indexOf(k) >= 0; };
    const segs = head.slice(qAt + 1).split("&");
    const kept = segs.filter((seg) => !drop(seg));
    if (kept.length === segs.length) return raw;
    return head.slice(0, qAt) + (kept.length ? "?" + kept.join("&") : "") + frag;
  }
  function cleanLinks(text) {
    return String(text == null ? "" : text).replace(/https:\/\/\S+/gi, (m) => {
      const trail = (m.match(/[.,)!?]+$/) || [""])[0];
      return cleanLink(m.slice(0, m.length - trail.length)) + trail;
    });
  }

  // Do not make text safe for HTML here. The screen shows it as text only, and "<3" would become "&lt;3".
  function _sanitize(text) {
    return text == null ? "" : String(text);
  }

  // --- Block-283  Private chats: which one is open
  // Rules:    Rule-001  A conversation is a person, not a room
  //           Rule-095  Read means: on the screen and at the end
  let _dmRoomId = null;   // where the last reply went. Chosen again for each message
  let _dmPerson = null;   // with whom the open chat is
  const _dmCreating = Object.create(null);   // person -> the room that is being made for them
  let _onDMNotify = null;
  let _dmVisible = true;   // is the open chat on the screen? The screen tells us
  let _dmLive = true;   // is it at the bottom?
  function setDMLive(v) { _dmLive = !!v; }
  function dmCaughtUp() {
    if (_dmPerson) _markPersonRead(_dmPerson); else if (_dmRoomId) { try { ChatPrefs.dmMarkRead(_dmRoomId, 0); } catch (e) {} }
    try { _dmChanged(); } catch (e) {}
  }
  function setDMVisible(v) {
    const was = _dmVisible;
    _dmVisible = !!v;
    if (_dmVisible && !was && _dmPerson) _markPersonRead(_dmPerson);
  }
  let _onDMMessage = null;
  let _onDMRedaction = null;
  let _onDMChange = null;

  function onDMMessage(fn) { _onDMMessage = fn; }
  function onDMRedaction(fn) { _onDMRedaction = fn; }

  // --- Block-284  Private chats: delete and start
  // dmInit runs at the login, so private chats work in the lobby too. A room calls it again, for new ones.
  async function dmRedact(eventId) {
    if (!_dmRoomId) return { ok: false, reason: "no-room" };
    if (!eventId) return { ok: false, reason: "no-target" };
    try { await MiddleLayer.act("chat.redact.own", { ref: _dmRoomId, id: eventId }); }
    catch (e) {
      const msg = (e && e.message) || "";
      Logger.warn("Chat: DM redact failed — " + msg);
      return { ok: false, reason: /403|forbidden/i.test(msg) ? "forbidden" : "redact-failed", error: msg };
    }
    return { ok: true };
  }
  function onDMChange(fn) { _onDMChange = fn; }
  function onDMNotify(fn) { _onDMNotify = fn; }
  function _dmChanged() { if (_onDMChange) { try { _onDMChange(); } catch (e) {} } }

  const _talks = () => MiddleLayer.conversations();
  let _dmBound = false;
  function dmInit() {
    let ids = [];
    try { ids = _talks().refs; } catch (e) { ids = []; }
    try { _talks().listenOnly(ids); } catch (e) {}
    if (_dmBound) return ids.length;
    _dmBound = true;
    MiddleLayer.on("conversations", _handlePrivate);
    const _inv0 = dmInvites();
    _seenInvites = new Set(_inv0.map((i) => i.roomId));
    _askSummaries(_inv0);
    try { MiddleLayer.on("rooms", _dmInvitesMaybeChanged); } catch (e) {}
    // Also writes down rooms that are missing in the list of Matrix, so Element shows the same chats.
    try { const p = _talks().rememberAll(); if (p && p.catch) p.catch(() => {}); } catch (e) {}
    Logger.debug("Chat: DM scope bound for " + ids.length + " conversation(s)");
    return ids.length;
  }

  // --- Block-285  Private chats: invites
  // Every invite that is not for a DDJP room. An invite is only shown. The room counts as a private chat after you
  // accept, or everyone could push a room in.
  // Rules:    Rule-064  Join and leave one room at a time
  function dmInvites() {
    let all = [];
    try { all = _talks().invites; } catch (e) { return []; }
    return all.map((v) => ({ roomId: v.ref, from: v.from, ts: v.at, name: v.name, direct: v.direct,
      warn: v.warn, people: v.people, summary: v.summary, needsConfirm: v.warn !== "two" }));
  }
  // How many people are in it: the server is asked once. No answer means that we cannot see it.
  function _askSummaries(list) {
    const ask = _talks().countIn;
    if (!ask) return;
    for (const inv of (list || [])) {
      if (inv.summary) continue;
      try { Promise.resolve(ask(inv.roomId, inv.from)).then(() => _dmChanged(), () => {}); } catch (e) {}
    }
  }

  const _dmAnswering = Object.create(null);
  function dmAnswering(roomId) { return !!(roomId && _dmAnswering[roomId]); }   // only to show it. _once is the rule
  function _once(roomId, fn) {
    if (_dmAnswering[roomId]) return _dmAnswering[roomId];
    _dmAnswering[roomId] = Promise.resolve().then(fn).finally(() => { delete _dmAnswering[roomId]; });
    return _dmAnswering[roomId];
  }
  // One click, one room. More people than two, or not to be seen? Then the second click is asked for here, not only by
  // the button.
  function acceptDMInvite(roomId, opts) {
    if (!roomId) return Promise.resolve({ ok: false, reason: "no-room" });
    if (_dmAnswering[roomId]) return _dmAnswering[roomId];
    const inv = dmInvites().find((i) => i.roomId === roomId);
    if (!inv) return Promise.resolve({ ok: false, reason: "no-invite" });
    if (inv.needsConfirm && !(opts && opts.confirmed)) return Promise.resolve({ ok: false, reason: "confirm", warn: inv.warn, people: inv.people });
    return _once(roomId, async () => {
      let res = null;
      try { res = await MiddleLayer.act("dm.accept", { ref: roomId }); }
      catch (e) {
        Logger.warn("Chat: could not accept the invite to " + roomId + " — " + ((e && e.message) || e) + "; it stays, try again");
        return { ok: false, reason: "join-failed", detail: (e && e.message) || null };
      }
      if (res && res.group) {
        Logger.info("Chat: accepted the invite to " + roomId + " from " + (inv.from || "?") + " — a group room of " + res.people +
          " people: joined, not a conversation here");
        _dmChanged();
        return { ok: true, roomId: roomId, group: true, people: res.people, recorded: false };
      }
      // Joined but not written down? Then we would not find this room again, and make a second one.
      const recorded = !!(res && res.recorded);
      if (recorded) {
        try { _talks().listenTo(roomId); } catch (e) {}
        Logger.info("Chat: accepted the invite to " + roomId + " from " + (res.userId || "?") + " — a conversation (recorded" +
          (res.unsure ? "; who else is in it could not be read, and the inviter's app marked it direct" : "") + ")");
      } else {
        Logger.warn("Chat: joined " + roomId + " but it is not recorded as a conversation — " +
          ((res && res.unknown) ? "who else is in it could not be read, and it was not marked direct" : "the inviter could not be identified"));
      }
      _dmChanged();
      return { ok: true, roomId: roomId, recorded: recorded, userId: (res && res.userId) || null };
    });
  }
  function declineDMInvite(roomId) {
    if (!roomId) return Promise.resolve({ ok: false, reason: "no-room" });
    return _once(roomId, async () => {
      try { await MiddleLayer.act("dm.decline", { ref: roomId }); }
      catch (e) {
        Logger.warn("Chat: could not refuse the invite to " + roomId + " — " + ((e && e.message) || e) + "; it stays, try again");
        return { ok: false, reason: "leave-failed", detail: (e && e.message) || null };
      }
      Logger.info("Chat: refused the invite to " + roomId);
      _dmChanged();
      return { ok: true, roomId: roomId };
    });
  }

  // Invites from before the start are known: they get a dot and no sound.
  let _seenInvites = null;
  function _dmInvitesMaybeChanged() {
    if (!_seenInvites) return;
    // A chat that was joined later, for example in Element.
    try { const t = _talks(); for (const id of t.refs) if (!t.listens(id)) t.listenTo(id); } catch (e) {}
    const now = dmInvites();
    _askSummaries(now);
    let moved = now.length !== _seenInvites.size;
    for (const inv of now) {
      if (_seenInvites.has(inv.roomId)) continue;
      _seenInvites.add(inv.roomId);
      moved = true;
      if (_onDMNotify) { try { _onDMNotify(inv.roomId, inv.from, inv.ts); } catch (e) {} }
    }
    for (const id of Array.from(_seenInvites)) if (!now.some((i) => i.roomId === id)) _seenInvites.delete(id);
    if (moved) _dmChanged();
  }

  // --- Block-286  Receive a private message
  // The room it came from decides, never what it says. A private room is never one of the rooms of a DDJP room.
  function _handlePrivate(m) {
    if (m.kind === "deleted") {
      if (!m.gone) { Logger.warn("Chat: DM redaction with no target id"); return; }
      if (_onDMRedaction) _onDMRedaction(m.gone, m.ref, m.from);
      return;
    }
    const b = _sanitize(m.says || ""), long = isTooLong(b);
    const body = long ? "" : b;
    let myId = null;
    try { myId = MiddleLayer.me(); } catch (e) {}
    let other = (m.from && m.from !== myId) ? m.from : _otherOf(m.ref);
    if (!other) { try { other = _talks().personIn(m.ref); } catch (e) { other = null; } }
    // New is: later than what this room had. Old messages that load make no sound.
    let prevTs = 0;
    try { const row = (ChatPrefs.dmList() || []).find((r) => r.roomId === m.ref); prevTs = row ? row.lastTs : 0; } catch (e) { prevTs = 0; }
    try { ChatPrefs.dmTouch(m.ref, other, m.at); } catch (e) {}
    if (_onDMNotify && m.from !== myId && !m.sealed && (Number(m.at) || 0) > prevTs) {
      try { _onDMNotify(m.ref, m.from, m.at); } catch (e) {}
    }
    // My own message is not news for me.
    if (m.from === myId) { try { ChatPrefs.dmMarkRead(m.ref, m.at); } catch (e) {} }
    // Any room of this person belongs to the open chat.
    if (m.ref === _dmRoomId || (_dmPerson && other === _dmPerson)) {
      if (_dmVisible && _dmLive) { try { ChatPrefs.dmMarkRead(m.ref, m.at); } catch (e) {} }
      if (_onDMMessage) _onDMMessage(m.id, m.from, body, m.sealed, m.at, m.ref, long);
    }
    _dmChanged();
  }

  function _otherOf(roomId) {
    try {
      const row = ChatPrefs.dmList().find((r) => r.roomId === roomId);
      return (row && row.userId) || "";
    } catch (e) { return ""; }
  }

  // --- Block-287  Open or start a private chat
  // A new room is made only when there is none that can be used, and only one at a time for each person.
  async function openDM(userId) {
    if (!userId) return { ok: false, reason: "no-user" };
    let me = null;
    try { me = MiddleLayer.me(); } catch (e) {}
    // Refused here: the button cannot know it.
    if (me && userId === me) return { ok: false, reason: "self" };
    let roomId = null;
    const before = _dmPerson;
    try { roomId = _talks().answerIn(userId); } catch (e) {}
    if (!roomId) {
      if (!_dmCreating[userId]) {
        _dmCreating[userId] = Promise.resolve()
          .then(() => MiddleLayer.act("chat.dm", { person: userId }))
          .finally(() => { delete _dmCreating[userId]; });
      }
      try { roomId = await _dmCreating[userId]; }
      catch (e) {
        Logger.warn("Chat: openDM failed — " + (e && e.message));
        return { ok: false, reason: "create-failed", error: (e && e.message) || "" };
      }
    }
    try { _talks().listenTo(roomId); } catch (e) {}
    try { ChatPrefs.dmTouch(roomId, userId, 0); } catch (e) {}
    // Making a chat takes a moment. Did they open or close another one meanwhile? Then that stays, and this one only stands in the list.
    if (_dmPerson !== before && _dmPerson !== userId) { _dmChanged(); return { ok: true, roomId: roomId, userId: userId, late: true }; }
    _dmPerson = userId;
    _dmRoomId = roomId;
    _markPersonRead(userId);
    _dmChanged();
    return { ok: true, roomId: roomId, userId: userId };
  }

  // A click in the list. Makes no room and invites nobody.
  function openDMRoom(roomId) {
    if (!roomId) return { ok: false, reason: "no-room" };
    let mine = false;
    try { mine = _talks().listens(roomId); } catch (e) {}
    // We do not know this room yet. It still opens when it is a chat with one person: Matrix says so, or it was in our
    // own list and one other person is in it. Then we write it down.
    if (!mine) {
      let who = null;
      try { who = _otherOf(roomId) || _talks().personIn(roomId); } catch (e) { who = null; }
      let theirs = [];
      try { theirs = who ? _talks().refsWith(who) : []; } catch (e) { theirs = []; }
      let why = "not-a-dm";
      if (theirs.indexOf(roomId) < 0) {
        let held = false;
        try { held = (ChatPrefs.dmList() || []).some((r) => r.roomId === roomId); } catch (e) { held = false; }
        let one = { person: null, reason: null };
        try { one = held ? _talks().onlyOther(roomId) : one; } catch (e) {}
        if (one.person && (!who || who === one.person)) {
          who = one.person;
          theirs = theirs.concat([roomId]);
          try { const p = _talks().remember(roomId, who); if (p && p.catch) p.catch(() => {}); } catch (e) {}
        } else if (one.reason) {
          why = one.reason;
        }
      }
      if (!theirs.length) {
        // The room is gone, but we know the person: your first message makes a new one. Not when the room only has not
        // loaded: then there would be two.
        if (who && (why === "gone" || why === "left" || why === "alone")) {
          _dmPerson = who;
          _dmRoomId = null;
          _markPersonRead(who);
          _dmChanged();
          return { ok: true, roomId: null, userId: who, fresh: true };
        }
        return { ok: false, reason: why };
      }
      for (const id of theirs) { try { _talks().listenTo(id); } catch (e) {} }
      if (theirs.indexOf(roomId) < 0) roomId = theirs[0];
    }
    let person = null;
    try { person = _otherOf(roomId) || _talks().personIn(roomId); } catch (e) { person = null; }
    if (!person) { try { person = _talks().onlyOther(roomId).person; } catch (e) { person = null; } }
    _dmPerson = person;
    let target = null;
    try { target = person ? _talks().answerIn(person) : null; } catch (e) { target = null; }
    _dmRoomId = target || roomId;
    if (person) _markPersonRead(person); else { try { ChatPrefs.dmMarkRead(roomId, 0); } catch (e) {} }
    _dmChanged();
    return { ok: true, roomId: _dmRoomId, userId: person };
  }

  // --- Block-288  Private chats: read, send, and load

  // Server time, never the clock of the device: a clock that is ahead would hide new messages.
  function _markPersonRead(person) {
    let rows = [];
    try { rows = ChatPrefs.dmList() || []; } catch (e) { rows = []; }
    for (const r of rows) if (r.userId === person) { try { ChatPrefs.dmMarkRead(r.roomId, r.lastTs); } catch (e) {} }
  }

  function closeDM() { _dmRoomId = null; _dmPerson = null; _dmChanged(); }
  function currentDM() { return _dmRoomId; }
  function currentDMPerson() { return _dmPerson; }

  async function sendDM(text) {
    // Choose the room now. Maybe they write from another one since your last message.
    let room = _dmRoomId;
    if (_dmPerson) {
      let t = null;
      try { t = _talks().answerIn(_dmPerson); } catch (e) { t = null; }
      if (t) room = _dmRoomId = t;
      else {
        const r = await openDM(_dmPerson);
        if (!r || !r.ok) return { ok: false, reason: (r && r.reason) || "no-room" };
        room = r.roomId;   // not the chat that is open now: that can be with somebody else
      }
    }
    if (!room) return { ok: false, reason: "no-room" };
    const safe = cleanLinks(_sanitize((text == null ? "" : String(text)).trim()));
    if (!safe) return { ok: false, reason: "empty" };
    if (isTooLong(safe)) return { ok: false, reason: "too-long", count: charCount(safe), max: MAX_CHARS };
    if (!cryptoReady()) return { ok: false, reason: "no-crypto" };
    try {
      await MiddleLayer.act("dm.send", { ref: room, text: safe });
      return { ok: true };
    } catch (e) {
      const msg = (e && e.message) || "";
      Logger.warn("Chat: DM send failed — " + msg);
      return { ok: false, reason: /encryption/i.test(msg) ? "no-crypto" : "send-failed", error: msg };
    }
  }

  async function backfillDM(count) {
    if (!_dmRoomId && !_dmPerson) return { messages: [] };
    let ids = [];
    // All rooms with this person together.
    try { ids = _dmPerson ? _talks().refsWith(_dmPerson) : []; } catch (e) { ids = []; }
    if (_dmRoomId && ids.indexOf(_dmRoomId) < 0) ids.push(_dmRoomId);
    const all = [];
    for (const id of ids) {
      try { for (const m of await MiddleLayer.chatMessages(id, count)) all.push(m); }
      catch (e) { Logger.warn("Chat: DM backfill failed for " + id + ": " + (e && e.message)); }
    }
    const seen = {};
    const res = all.filter((m) => m && m.id && !seen[m.id] && (seen[m.id] = true))
                   .sort((a, b) => ((a.at || 0) - (b.at || 0)) || (a.id < b.id ? -1 : 1));
    return { messages: res.map(_asLine) };
  }

  // --- Block-289  The list of private chats
  // One row for each person, the newest first. An invite stands in the row of that person.
  function conversations() {
    let rows = [];
    try { rows = ChatPrefs.dmList(); } catch (e) { rows = []; }
    const by = new Map();
    for (const r of rows) {
      const key = r.userId || ("room:" + r.roomId);
      const g = by.get(key) || { userId: r.userId || null, roomIds: [], roomId: r.roomId, lastTs: -1, unread: false };
      if (g.roomIds.indexOf(r.roomId) < 0) g.roomIds.push(r.roomId);
      if (r.lastTs > g.lastTs) { g.lastTs = r.lastTs; g.roomId = r.roomId; }
      if (r.lastTs > r.readTs) g.unread = true;
      by.set(key, g);
    }
    for (const inv of dmInvites()) {
      const key = inv.from || ("invite:" + inv.roomId);
      const g = by.get(key) || { userId: inv.from || null, roomIds: [], roomId: null, lastTs: -1, unread: false };
      g.request = true;
      g.requests = (g.requests || []).concat([inv.roomId]);
      g.invites = (g.invites || []).concat([inv]);
      g.unread = true;
      if ((Number(inv.ts) || 0) > g.lastTs) g.lastTs = Number(inv.ts) || 0;
      by.set(key, g);
    }
    return Array.from(by.values()).sort((a, b) => (b.lastTs - a.lastTs) || (String(a.userId) < String(b.userId) ? -1 : 1));
  }
  function dmUnreadCount() { try { return conversations().filter((c) => c.unread).length; } catch (e) { return 0; } }
  // Only this device forgets with whom and when. The row is back when you use the chat again.
  function clearConversations() { try { ChatPrefs.dmClear(); } catch (e) {} _dmChanged(); }
  function forgetConversation(roomIds) { try { ChatPrefs.dmForget(roomIds); } catch (e) {} _dmChanged(); }

  return { init, destroy, setDMLive, dmCaughtUp, setRoom, setReadableTiers, readableTiers, mayRedactOthers,
           MAX_CHARS, charCount, isTooLong, TOO_LONG, EVENT_KINDS, mentions, mentionText,
           onMessage, onRedaction, redact, send, sendTo, backfillRecent, cryptoReady, retryCrypto,
           dmInit, openDM, openDMRoom, closeDM, currentDM, sendDM, backfillDM,
           onDMMessage, onDMRedaction, dmRedact, onDMNotify, currentDMPerson,
           dmInvites, acceptDMInvite, declineDMInvite, dmAnswering, setDMVisible,
           onDMChange, conversations, dmUnreadCount, clearConversations, forgetConversation,
           cleanLinks };
})();
