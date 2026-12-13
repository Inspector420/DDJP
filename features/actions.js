// features/actions.js
// The adapter between backend capabilities and the UI. Two calls the UI uses:
//   Actions.describe(action, target?) -> { enabled, permitted, reason, retryAt?, label?, active? }
//     `permitted` is the RULE half alone (the capability, and the bot's offer below); `enabled` is that AND availability. A
//     surface that hides what is not permitted and greys what is permitted but not available now reads the two — the card's
//     rank picker does (J140: the Bot choice shown, greyed, with the availability's words). `avail` and `availReason` are
//     handed the target as well as the room's state, so availability can be about the act asked for.
//   Actions.perform(action, args?)    -> routes the click to the right feature; returns its promise
//
// `enabled`'s RULE half is ALWAYS `MiddleLayer.may(...)` — the act's own rule (`Capabilities.can`) with the rank of whoever
// ENFORCES it, the room's for the room's acts and the transport's for the transport's (3a; the owner's Q33) — the adapter never
// re-implements a rank/permission rule (check-actions proves it). The adapter only
// adds STATE-AVAILABILITY (is the action meaningful right now — e.g. something
// playing to skip) and PRESENTATION (dynamic label, toggle `active`). hide-vs-disable,
// in-flight spinners, and the 5s misclick locks stay in the UI, layered on `enabled`.
//
// Capabilities + StreamManager are the backend INTERFACE (ok for a feature); the UI
// must go through THIS module, never the backend directly (check-boundaries rule D).
//
// Depends on: StreamManager (state), MiddleLayer (the rule, `may`; my id), Room (the rank job), and the feature
// modules it routes to (Queue, Skip, Reactions, RoomUpgrade). Feature→feature only. It keeps composing availability,
// presentation and the bot's offer while their owners are features (J158: they move with them, and Actions is left routing).

const Actions = (() => {

  const state  = () => ((typeof StreamManager !== "undefined" && StreamManager.getState()) || {});
  const myId   = () => MiddleLayer.me();
  // WHOSE RANK: `MiddleLayer.may` reads the enforcer's (3a). The transport's acts keep the transport's rank, which separates a
  // human owner ("above") from the bot (the top rung): the room's rank caps at the top rung for both, so an owner asking "may I
  // grant Owner?" was once compared as 99, `99 < 99` was false, and the option vanished.

  function _rankRunning() {
    try { const j = (typeof Room !== "undefined" && Room.rankJob) ? Room.rankJob() : null; return (j && j.state === "running") ? j : null; }
    catch (e) { return null; }
  }
  // ONE BOT PER ROOM (J140): its one home is the middle layer since 3a; `may("rank.assign", …)` answers it as `taken` for a change
  // naming its person and level. A target with no level (the card asking whether it may change a rank at all) asks nothing.
  // AN UPGRADE'S BOT STEP HOLDS THE RANK TURN TOO (`ddjp_694`): while it waits or runs every rank picker waits, in the room's words.
  function _upgrading() {
    try { return (typeof Room !== "undefined" && Room.upgradeBotStep) ? Room.upgradeBotStep() : null; }
    catch (e) { return null; }
  }
  function inRotation(s, u) { for (const r of (s.rotation || [])) if (r.user === u) return true; return false; }

  // action -> { run(args), avail(s, t), availReason, label(s), active(s) }; its rule is the middle layer's ACTS row
  // (`rule: null` => no backend rule: `enabled` is pure state-availability). avail absent => always available.
  const CATALOG = {
    "dj.join":       { run: ()  => Queue.join(),                          avail: (s) => !inRotation(s, myId()), label: () => "Join" },
    "dj.leave":      { run: ()  => Queue.leave(),                         avail: (s) => inRotation(s, myId()),  label: () => "Leave" },
    // A FULL BUFFER IS THE RULE'S ANSWER, NOT AVAILABILITY (`ddjp_750`, J155): the engine refuses it, so `Capabilities.can` does,
    // reading the engine's limit — this row held its own `< 2` and no number now ("Your queue is full" is the rule's reason).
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
    // ONE RANK CHANGE AT A TIME (J129, the owner's): while one runs, every card's picker WAITS — not available, with the
    // running change's progress as the reason. State, not a rule: `Room.rankJob()` says whether one runs, and `Room.assignRank`
    // refuses a second by name whatever asks. ONE BOT PER ROOM (J140, the owner's): the bot's level is not available while
    // another account holds it — "Bot already assigned", the room's words (the middle layer's `may` answers it as `taken`), and `Room.assignRank` refuses by it.
    // `repair` (the owner's plan, part 1): the card's Repair — the same change, said as a repair (`Room.assignRank`).
    "rank.assign":   { run: (a) => Room.assignRank(...(a.repair ? [a.userId, a.newLevel, { repair: true }] : [a.userId, a.newLevel])),
                       avail: (s, t, cap) => { const j = _rankRunning() || _upgrading(); return !j && !(cap && cap.taken); },
                       availReason: (s, t, cap) => { const j = _rankRunning(); if (j) return "Waiting \u2014 a rank change for " + (j.name || j.userId) + " is running" + (j.total ? " (" + j.done + " of " + j.total + ")" : ""); const u = _upgrading(); if (u) return u.text; return (cap && cap.taken) ? cap.taken.text : null; } },
    // The two membership acts (J14). Like `rank.assign` beside them these are feature/transport
    // verbs rather than reducer events, so `perform`'s re-check is not the last word — `Room.kick`
    // and `Room.ban` re-read both ranks live and refuse again, because a descriptor rendered
    // before a promotion must not authorise an act after one.
    "member.kick":   { run: (a) => Room.kick(a.userId, a.reason) },
    "member.ban":    { run: (a) => Room.ban(a.userId, a.reason) },
    // Deleting someone else's chat message (ddjp_469): the rule is Capabilities' (staff+, below you);
    // AVAILABLE only where this chat room's Matrix bar lets you — the homeserver's own floor.
    // Deleting YOUR OWN chat message: no rank rule and no bar — anyone may (J11), like the DM row.
    "chat.redact.own": { run: (a) => Chat.redact(a.eventId) },
    "chat.redact":   { run: (a) => Chat.redact(a.eventId),
                       avail: () => !!(typeof Chat !== "undefined" && Chat.mayRedactOthers && Chat.mayRedactOthers()),
                       availReason: "This chat does not let your rank delete other people's messages" },
    // THE DM ENTRY POINT (J15), AND ITS `rule: null` (the middle layer's ACTS) IS THE DECISION RATHER THAN AN OMISSION.
    // J14 declared this row's SLOT on the user card and left it dark until the adapter knew the
    // action; this is that one entry. It carries no capability verb and no `Ranks.GATES` row, for
    // the reason `features/chat.js` states at the DM block: a DM has no reducer to fold it AND no
    // homeserver rule a DDJP rank could stand for, so a rank gate would report permitted against
    // nothing — the failure J14 hit from the other side. Its `enabled` is pure state-availability
    // (is secure chat up), which is the same shape `react.save` has and the same bucket
    // `reference/UI_WORKLIST.md` already puts chat send in: Transport, not Capability.
    // Messaging YOURSELF is refused by `Chat.openDM` rather than by `avail` — so the rule lives where
    // it is driven, instead of in a button that is merely hidden (`avail` is handed the target too
    // since J140; the rule stays where it is).
    "chat.dm":       { run: (a) => Chat.openDM(a.userId),
                       avail: () => !!(typeof Chat !== "undefined" && Chat.cryptoReady && Chat.cryptoReady()),
                       availReason: "Secure chat is offline", label: () => "Direct Message" },   // ddjp_466
    // THE @ BUTTON (ddjp_431), AND `rule: null` IS A DECISION, as for `chat.dm` above. Putting somebody's
    // Matrix ID in your OWN chat box is not an act anybody adjudicates — no reducer folds it and no
    // homeserver rule applies — so a rank gate would report permitted against nothing. `Chat.mentionText`
    // hands back the ID (or refuses a non-ID); the card closes and the chat panel inserts it
    // (`ChatPanels.insertMention`).
    "chat.mention":  { run: (a) => Chat.mentionText(a.userId), label: () => "Chat Mention" },   // ddjp_466; the @ is its icon since ddjp_479
    "room.invite":   { run: (a) => Room.invite(a.userId) },
    // `onProgress` IS A FEATURE PARAM AND HAS TO SURVIVE THE ADAPTER (J31). This row read
    // `run: () => RoomUpgrade.upgrade()` while the UI called `RoomUpgrade.upgrade(cb)` directly
    // with a progress callback — so routing the button through `perform` without fixing the row
    // would have silently dropped the callback and frozen the upgrade progress bar at "Starting…"
    // for the whole batch. Nothing would throw; the rooms would still be created. **That is a
    // behaviour change hiding inside a change filed as "uniformity only, no behaviour change"**,
    // and it is the reason a routing job has to check each row against its call site rather than
    // assume the row was written for one. The header already says `args` doubles as the capability
    // target and the feature-call params; a callback is the second of those, and `Capabilities.can`
    // ignores target fields it does not name.
    // ── A ROOM BUILT IN ONE PIECE HAS NOTHING TO UPGRADE — AVAILABILITY, NOT RANK ──────────────
    // `consensus/bot-backend.md` §9: every room-type difference reaches the UI as a descriptor, and
    // this is the upgrade's. It lives in `avail` rather than in `Capabilities` for the reason the bot
    // clause in `describe` gives: `Capabilities` answers from the table the reducer is checked
    // against, and a room-TYPE clause there would make that rulebook disagree with its enforcement.
    // Whether a room has an upgrade path is read from the BOUND engine's plan via `RoomUpgrade`, so
    // no mode is named here, and `perform` re-asks the same row — the offer and the act cannot
    // disagree. Fails closed: no answer means no offer. The owner's ruling is that the header then
    // shows NOTHING; `ui/roster.js` already renders nothing for a descriptor that is not enabled.
    "room.upgrade":  { run: (a) => RoomUpgrade.upgrade(a && a.onProgress),  label: () => "Upgrade",
                       avail: () => !!(typeof RoomUpgrade !== "undefined" && RoomUpgrade.hasUpgradePath && RoomUpgrade.hasUpgradePath()),
                       availReason: "This room type is built in one piece" },
  };

  function describe(action, target) {
    const spec = CATALOG[action];
    if (!spec) return { enabled: false, reason: "Unknown action", label: null, active: false };
    const s = state();
    const ctx = { target: target || {} };
    const cap = MiddleLayer.may(action, ctx.target) || { permitted: false, reason: "Not available right now" };
    const avail = spec.avail ? !!spec.avail(s, ctx.target, cap) : true;
    // ── THE BOT IS NOT OFFERED OWNER ACTS (J52, extended) ────────────────────────────────────
    // The bot holds the ladder's top rung, so `Capabilities` answers "permitted" for every owner
    // act and this whole catalogue reads identically for it and for a human owner — measured, all
    // 19 rows it had then. This asks the one question `Capabilities` structurally cannot: not *does this
    // rank allow it*, but *is this account the room's bot*.
    //
    // IT LIVES HERE RATHER THAN IN `Capabilities` ON PURPOSE. `Capabilities` answers from the same
    // table the REDUCER enforces, and `check-capabilities` proves the two agree — a bot clause in
    // there would make the rulebook disagree with the enforcement it is checked against, which is
    // the drift that guard exists to catch. This is a DISPLAY rule, so it belongs on the display
    // seam, and it can only ever subtract: `mayOffer` returns `{ may: true }` for every caller
    // that is not the bot.
    //
    // RESOLVED AT CALL TIME, NOT AT CONSTRUCTION. `botruntime.js` loads AFTER this file in
    // `index.html`, so a top-level reference would be `undefined` forever — the same shape as
    // `_desiredMembership` reading `CHANNELS` before it existed.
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

  // Route a click. `args` doubles as the capability target and the feature-call params.
  // Re-checks `enabled` (defense in depth): the UI already hid/disabled it, but a stale
  // click must not slip a rejected intent onto the wire. Returns the feature's promise
  // so the UI can drive its own spinner / My-Queue loading bar.
  function perform(action, args) {
    const spec = CATALOG[action];
    if (!spec) return Promise.reject(new Error("Unknown action: " + action));
    const d = describe(action, args || {});
    if (!d.enabled) return Promise.reject(new Error(d.reason || "Not permitted"));
    try { return Promise.resolve(spec.run(args || {})); }
    catch (e) { return Promise.reject(e); }
  }

  return { describe: describe, perform: perform, ACTIONS: Object.keys(CATALOG) };
})();
