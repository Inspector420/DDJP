// File-043  Actions
// Job:      tells the screens which button may be used and why not, and sends a click to the right feature
// Rules:    Rule-112  Screens ask Actions, never the engine
//           Rule-008  Ask the rank of whoever really decides
// Lessons:  -
// History:  -

// --- Block-254  What is going on right now
const Actions = (() => {

  const state  = () => (MiddleLayer.roomState() || {});
  const myId   = () => MiddleLayer.me();

  function _rankRunning() {
    try { const j = (typeof Room !== "undefined" && Room.rankJob) ? Room.rankJob() : null; return (j && j.state === "running") ? j : null; }
    catch (e) { return null; }
  }
  function _upgrading() {
    try { return (typeof Room !== "undefined" && Room.upgradeBotStep) ? Room.upgradeBotStep() : null; }
    catch (e) { return null; }
  }
  function inRotation(s, u) { for (const r of (s.rotation || [])) if (r.user === u) return true; return false; }

  // --- Block-255  The list of actions
  // run: what a click does. avail: does it make sense right now (always, when left out). label and active: how the
  // button looks. Who may do it is not here: that is in the list of acts in the middle layer.
  const CATALOG = {
    "dj.join":       { run: ()  => Queue.join(),                          avail: (s) => !inRotation(s, myId()), label: () => "Join" },
    "dj.leave":      { run: ()  => Queue.leave(),                         avail: (s) => inRotation(s, myId()),  label: () => "Leave" },
    // A full queue is a rule of the room, so there is no number here.
    "dj.declare":    { run: (a) => Queue.submitSong(a.songKey, a.url) },
    "dj.undeclare":  { run: (a) => Queue.undeclare(a.songKey) },
    "dj.order":      { run: (a) => Queue.reorder(a.songKeys) },
    "dj.skip":       { run: ()  => Skip.skip(),                           avail: (s) => !!s.nowPlaying, availReason: "Nothing is playing", label: () => "Skip" },
    "dj.move":       { run: (a) => Queue.move(a.userId, a.afterUserId) },
    "dj.remove":     { run: (a) => Queue.remove(a.userId) },
    "dj.strike":     { run: (a) => Queue.strike(a.userId, a.songKey) },
    "dj.reset":      { run: ()  => Queue.reset(),                         avail: (s) => ((s.rotation || []).length > 0 || !!s.nowPlaying) },
    "room.settings": { run: (a) => Room.setSettings(a.partial) },
    "react.vote":    { run: ()  => Reactions.vote(),                      avail: (s) => !!s.nowPlaying, availReason: "Nothing is playing", active: () => !!(typeof Reactions !== "undefined" && Reactions.hasVoted && Reactions.hasVoted()) },
    "react.save":    { run: (a) => Reactions.recordSave(a.pi),            avail: (s) => !!s.nowPlaying, availReason: "Nothing is playing", active: () => !!(typeof Reactions !== "undefined" && Reactions.hasSaved && Reactions.hasSaved()) },
    "rank.assign":   { run: (a) => Room.assignRank(...(a.repair ? [a.userId, a.newLevel, { repair: true }] : [a.userId, a.newLevel])),
                       // While a rank change or an upgrade runs, every rank list waits. taken: someone else is the bot already.
                       avail: (s, t, cap) => { const j = _rankRunning() || _upgrading(); return !j && !(cap && cap.taken); },
                       availReason: (s, t, cap) => { const j = _rankRunning(); if (j) return "Waiting \u2014 a rank change for " + (j.name || j.userId) + " is running" + (j.total ? " (" + j.done + " of " + j.total + ")" : ""); const u = _upgrading(); if (u) return u.text; return (cap && cap.taken) ? cap.taken.text : null; } },
    "member.kick":   { run: (a) => Room.kick(a.userId, a.reason) },
    "member.ban":    { run: (a) => Room.ban(a.userId, a.reason),
                       // Rooms from before Staff could ban are stricter than the rule.
                       avail: () => !!(typeof Room !== "undefined" && Room.mayBanHere && Room.mayBanHere() === true),
                       availReason: "This room does not let you ban. In older rooms only the owner can." },
    "chat.redact.own": { run: (a) => Chat.redact(a.eventId) },
    "chat.redact":   { run: (a) => Chat.redact(a.eventId),
                       // Matrix has its own bar for this, per chat.
                       avail: () => !!(typeof Chat !== "undefined" && Chat.mayRedactOthers && Chat.mayRedactOthers()),
                       availReason: "This chat does not let your rank delete other people's messages" },
    // Private chats and @ have no rank rule on purpose: nobody would enforce it.
    "chat.dm":       { run: (a) => Chat.openDM(a.userId),
                       avail: () => !!(typeof Chat !== "undefined" && Chat.cryptoReady && Chat.cryptoReady()),
                       availReason: "Secure chat is offline", label: () => "Direct Message" },
    "chat.mention":  { run: (a) => Chat.mentionText(a.userId), label: () => "Chat Mention" },
    "room.invite":   { run: (a) => Room.invite(a.userId) },
    // onProgress must be handed on, or the progress bar stands still.
    "room.upgrade":  { run: (a) => RoomUpgrade.upgrade(a && a.onProgress),  label: () => "Upgrade",
                       // What a room type cannot do is asked here and is no rank rule: the rank rules must say the same as the room.
                       avail: () => !!(typeof RoomUpgrade !== "undefined" && RoomUpgrade.hasUpgradePath && RoomUpgrade.hasUpgradePath()),
                       availReason: "This room type is built in one piece" },
  };

  // --- Block-256  May I, and do it
  // permitted: the rule allows it. enabled: it is also possible right now. So a screen can hide what is not permitted,
  // and grey out what has to wait.
  function describe(action, target) {
    const spec = CATALOG[action];
    if (!spec) return { enabled: false, reason: "Unknown action", label: null, active: false };
    const s = state();
    const ctx = { target: target || {} };
    const cap = MiddleLayer.may(action, ctx.target) || { permitted: false, reason: "Not available right now" };
    const avail = spec.avail ? !!spec.avail(s, ctx.target, cap) : true;
    // The bot has the rank for owner acts, but is not offered them. Ask here and not at the top: BotRuntime loads later.
    let botPolicy = { may: true, why: null };
    try {
      if (typeof BotRuntime !== "undefined" && BotRuntime.mayOffer) botPolicy = BotRuntime.mayOffer(action);
    } catch (e) { botPolicy = { may: true, why: null }; }
    const enabled = cap.permitted && avail && botPolicy.may !== false;
    let reason = null;
    if (!cap.permitted) reason = cap.reason;
    else if (!avail) reason = (typeof spec.availReason === "function" ? spec.availReason(s, ctx.target, cap) : spec.availReason) || "Not available right now";
    else if (botPolicy.may === false) reason = botPolicy.why;
    const out = { enabled: enabled, permitted: cap.permitted && botPolicy.may !== false, reason: reason };
    if (cap.retryAt) out.retryAt = cap.retryAt;
    if (spec.label) out.label = spec.label(s);
    if (spec.active) out.active = !!spec.active(s);
    return out;
  }

  function perform(action, args) {
    const spec = CATALOG[action];
    if (!spec) return Promise.reject(new Error("Unknown action: " + action));
    // Asked again, because the button can be older than the last change.
    const d = describe(action, args || {});
    if (!d.enabled) return Promise.reject(new Error(d.reason || "Not permitted"));
    try { return Promise.resolve(spec.run(args || {})); }
    catch (e) { return Promise.reject(e); }
  }

  return { describe: describe, perform: perform, ACTIONS: Object.keys(CATALOG) };
})();
