// middle/middlelayer.js
//
// THE MIDDLE LAYER: the one surface the features and the screens read the room through, in DDJP words. Step 3 of the
// owner's plan builds it a package at a time; each member arrives with the first feature or screen that uses it, so
// nothing here is reached by nothing. Its approved names, and the three ceilings that may only go down, are the owner's (step 3's
// surface page, OK'd on 7 December); `tests/check-middle-ceiling.js` holds them and counts what this module hands out
// against them.
//
// ── WHAT IT HANDS OUT TODAY ────────────────────────────────────────────────────────────────────────────────────────
//   mayAct()            may I act now: the bound engine's `MatrixBridge.mayAuthor()`, answer for answer, from ONE call —
//                       `{ ok: true }`, or `{ ok: false, reason: "not-live", state, because?, awaiting? }`. `null` when no
//                       engine answers (none bound, or one without the member): CANNOT TELL, neither yes nor no. Each
//                       caller keeps its own direction for that `null` and states it where it reads.
//   arrivalStamp()      the server stamp of the event the room took in most recently, in arrival order, or `null` when it
//                       cannot tell (no arrival in this room yet, or that event carried no usable stamp). The fact's
//                       owner is the backend's one door (the owner's words: "Its owner is the backend's one door"): the
//                       door keeps it and clears it on every room change (its `reset`, step 1 of the one leave step);
//                       this layer passes it on and holds nothing of its own.
//                       IT IS NOT THE SERVER'S TIME NOW. Replayed history sets it too: every event the room takes in
//                       moves it, an hours-old one included, so whoever first reads it must never compare it with the
//                       device's own clock; for "now", there is `ServerClock`. That comparison is the mistake
//                       `features/serverclock.js` records in its LIVE TRAFFIC ONLY note (replay taught the clock the
//                       server was minutes in the past), and the rules index's second trap (`README.md`: never mix a
//                       local clock with a server stamp).
//   rankList()          the rank ladder's rungs, `[{ name, level, label }]`, from `Capabilities.LADDER`, a fresh copy per
//                       call: DDJP's rung names, each with the transport's value. The ONLY route by which a screen reads a
//                       rank's name and written form (`ui/` may not reach `Capabilities`: `check-boundaries` rule D), so the
//                       screens keep no copy of the strings — they once did, and it disagreed about "VIP". Read at LOAD by
//                       `ui/base.js` (its colour table), after the bind. AN UNREADABLE LADDER THROWS, never `[]` and never
//                       `null`: a plausible empty ladder would hide the fault, and the bot's gate refuses on it rather than
//                       defaulting (`roles.md` §9).
//   me()                who I am on this transport: the bound engine's `MatrixBridge.getUserId()`, passed on; `null` when no
//                       engine answers (none bound, or one without the member) — the same `null` the transport gives with no
//                       client: CANNOT TELL.
//   on(fact, fn)        hear a fact's own change. These names today:
//   off(fact, fn)       · "arrivalStamp": the engine's `StreamManager.on("*", fn)` / `off("*", fn)` passed on, the SAME
//                       `fn`: it fires exactly where "*" fires — once per entry the door takes in, as it arrives, older
//                       stamps and refused entries and vouchers included — and hands over the same entry object `{ eventId,
//                       type, content, l, ts, sender, senderRank, roomId }`. It is NOT "the newest stamp": nothing here
//                       compares stamps.
//                       · "members": someone joined, left or was removed — the transport's `onMemberChange`, deciding
//                       nothing, each `fn` called with what the transport hands over (a user id, or `null`). The transport
//                       has no `off` for it, so this layer keeps its listeners in a list of its own behind ONE transport
//                       subscription, made at the first `on("members")` (the moment a pass-through would have subscribed),
//                       and `off("members", fn)` takes `fn` off that list. A function is listed once; one listener's throw
//                       stops none of the others, as the transport's own list does.
//                       · "roomState": the room's state moved — an entry the room TOOK, handed over as "*" hands it, and
//                       only that: a refused entry, a voucher, anything not held fires nothing (the owner's Q2; spec 4 §3:
//                       "fires only when the fact moved"). The layer's own list behind ONE `StreamManager.on("*")`, which
//                       asks the door's `isLegal(id) === true` (current then: the door re-folds before it tells anyone).
//                       Heard by Skip and Reactions (3b); Queue keeps its own typed listener for refused acts (below).
//                       · "mayAct": I may act again — the transport's `onAuthorReady` / `offAuthorReady`, the same `fn`.
//                       · "songHistory": song history wrote — the transport's `onHistoryChange` / `offHistoryChange`.
//                       · "report": the transport's report, in shared words (773; spec 3 §1's seven fields, made by
//                       `core/sharedwords.js`) — its `onReport` / `offReport`, the same `fn`. A screen reads which of
//                       "trying", "back" and "needs me" it is with `SharedWords.stateOf`, and its `kind`; never `detail`.
//                       An engine without the pair throws on `on`/`off`, and the caller keeps its own "cannot hear".
//   roomState()  heldLog()  onAir(pi)  reach()  songHistory(opts)  addedAt(person, songKey, before)  landed(actId)
//                       ONE ROOM'S FACTS (3b), each `null` with no room open (the owner's answer 4: cannot tell; where that
//                       would change what a person sees, the feature's pass-through keeps today's: Queue's `getState`):
//                       the folded room (`StreamManager.getState`, whole: the page's one row); the log this tab holds
//                       (`getLog`); is this play on air (`reactionOnAir`); how much of the room this tab holds — today its
//                       one read, `{ seed }`, the save point's seed with the vote record below it (the owner's Q6; the
//                       page's other reach fields arrive with their readers); song history, `{ rows, reach }`, each a getter
//                       making its one transport read when read (`roomHistory(opts.limit)`, `historyCoverage`); when a person
//                       last added a song (`historyAddedAt`); did my act land (`awaitAnswer`, its four answers as they are:
//                       `yes`, `no` with `reason` and `code`, `none`, `cancelled`).
//   act(name, args)     do one act (below, at `act`); answers the transport's `{ eventId, l }`. `verdict` waits for 3c, with
//                       My queue, its first reader (the owner's 33rd).
//   nowIn(handle)      Room's room life tells the layer which room this tab is now in: the open room's handle when a room
//                       is entered, `null` when it is left (`undefined` is read as `null`: no handle, cannot tell). The layer
//                       keeps it as the ONE answer to "which room is open". It returns nothing, and nothing listens for it.
//                       The handle is the backend's (`MatrixBridge.roomHandle()`): it carries no id, and only the backend
//                       turns it into one. Only `features/room.js` calls this — in `_initModules`, right after `seedClock`, and
//                       in `leave` — and `check-room-scope` holds that, and that the handle and Room's own copy agree after
//                       every room-life step until Room's copy retires (the page's package 5). The members below read it.
//   members()           the open room's people: `null` with no room open (CANNOT TELL, never "nobody"); in a room
//                       `{ people, loading, late }`. `people` is the transport's list, strongest first, each `{ ref, name,
//                       short, rank }`, or `null` while the transport has not loaded them (`loading` true). `late` is read
//                       only when asked: whether that load has waited past the transport's limit. `ref` is the transport's
//                       own id for the person — A SHORTCUT, until step 5 names the person's account with it as a room's
//                       reference names its account (the owner's point 1; J158 names it). `rank` is the transport's rank for
//                       the person (the Space's), in DDJP's words (below). The room's own rank per person is not here.
//   myRanks()           my two ranks in the open room: `{ room, transport }`, each in DDJP's words, each a getter that makes
//                       its one transport read when it is read, and only then (J158's traffic rule: the calls stay those of
//                       before). `room` is what this account may author here (the room's rank); `transport` the highest
//                       level the transport gives this account across the room's rooms. `null` with no room open.
//   rankReady(rank)     may a rank be given in the open room yet — every channel it belongs in made (the transport's one
//                       rule, `rankAssignable`): `true` or `false`; `null` with no room open, or where the transport cannot
//                       tell. The rank is a word, as everywhere here (the user card's repair offers still hand over Room's
//                       levels until the owner's package 5; the backend reads either).
//   ACTS                the acts the screens ask about (3a: Actions' names, the page's §2b), frozen, keyed by name: each
//                       `{ carrier, enforcer, rule, screens }`. `enforcer` is whose rank decides it: "room" (the room's
//                       engine folds it: the queue, Skip, votes, settings), "transport" (the transport refuses it: ranks,
//                       kick, ban, deleting others' chat, invite, upgrade) or `null` (nobody: anyone may). `rule` is the
//                       engine's rule name, `null` where there is none. The other acts arrive with their packages.
//   may(act, target)    may I, by the act's own rule: `Capabilities.can(rule)` with the ENFORCER's rank (`myRanks()`'s `room`
//                       or `transport`; the owner's Q33: "a button never says yes where the enforcer says no"), the room's
//                       state and the target; `{ permitted, reason, code?, retryAt? }`, the rule's answer as it gives it.
//                       An act not on ACTS: refused, "Unknown action"; one with no rule: permitted. Deleting someone's chat
//                       message (`chat.redact`) takes no target rank from the caller: the author's is read here, from
//                       `members()`, by the person's `ref` (`target.userId`), the lowest rung where the list has no such
//                       person, as the screens read it (765a's shortcut gone). The user card still hands its target's rank
//                       for ranks, kick and ban: its picker hands the Space's, its repair line the person's highest, and one
//                       path would change what it offers a person whose ranks differ (owed, J158). A RANK THE BACKEND CANNOT
//                       READ IS REFUSED, mine or a target's, in the act's own
//                       words: the rule reads words back strictly (`Capabilities.can`). Availability (is it meaningful
//                       now), presentation and the bot's offer are not here: `Actions.describe` adds them, while their owners
//                       are features (J158), but for one the layer reads itself: a rank change for a person to the bot's
//                       level while another account holds it answers `taken: { text: "Bot already assigned", … }` beside the
//                       rule's answer (J140's one bot per room, its one home since 3a). It folds nothing and holds nothing.
//   rankRepair(person, levels)  who may give `person` one of `levels` (Room's numbers, the card's repair offers, until the
//                       owner's package 5) in the open room: the lowest rung that may, by the rank change's own rule
//                       (`Capabilities.can("rank.assign")` on the person's transport rank), for a level whose channels are
//                       all made (`rankReady`) and not the bot's while another holds it (`botTaken`, below); `{ rank }` in a
//                       word, `{ owner: true }` where only the room's owner may, or `null` (nobody now, or no room open).
//                       Said by rank, the owner's (`ddjp_693`): "i feel like maybe it could just say what rank and + can repair them? / or nothing since owner always can so if everyone present cant, its a given the own or someone eventually will". Room's
//                       `rankRepairRank` until 3a (his 765 answer 1).
//
// RANKS CROSS THIS LAYER AS WORDS, NEVER NUMBERS (the owner's R5): a rung's name ("staff"); "above" for the room's own
// owner, above the ladder; and between rungs the transport's own word, which the backend makes (Matrix: "L50"). Each
// source translates its own value; this layer compares none of them, and the screens show the word they are given.
//
// ── THE RULES IT KEEPS ─────────────────────────────────────────────────────────────────────────────────────────────
// · A NAME NOT ON ITS LIST IS REFUSED LOUDLY (the owner's answer 2: "a misspelled name must never silently not fire").
//   `on`, `off` and `act` log the refused name with `Logger.error`, then throw.
// · THE ENGINE IS RESOLVED WHEN CALLED, NEVER AT LOAD. `StreamManager`, `MatrixBridge` and `Capabilities` are the seam's
//   stable shells (`core/backends.js`), refilled by every `Backends.bind`; a value taken from them at load would answer for
//   whichever engine was bound then. Both engines answer every member (the owner's Q17: (a)).
// · IT HOLDS ONE THING PER ROOM, THE OPEN ROOM'S HANDLE, AND NOTHING ELSE. `nowIn` sets it, and the one leave step clears it
//   (`check-room-scope` reads `middle/` and drives both). No Matrix id is held here: the handle is an object with nothing in
//   it, and this module's code names no room or space id (`check-middle-layer` PART I). The members' and the room state's
//   listener lists are the page's, like every listener list here (a function added once per page); no member keeps a room's value.
// · IT REACHES A BACKEND ONLY THROUGH THE INTERFACE, AND NAMES NO FEATURE OR SCREEN (`check-boundaries` rules F and I).
//   It folds nothing: a fold here would be a second reducer (the owner's Q16).
//
// ── KNOWN, AND OWED ────────────────────────────────────────────────────────────────────────────────────────────────
// `mayAct()` inherits what `mayAuthor()` does beside answering: it asks Session, whose `mayAuthor` first notes the time
// (`arrived()`), and after a long gap that announces a sleep. The same call is made as many times as before, so nothing
// changes. Q17's option (a), which the owner chose ("No member starts anything its name does not say", the option's words
// in the questions file, not his), is met for it when step 9 re-cuts the backend (J164).

const MiddleLayer = (() => {
  // A LIST OF THIS LAYER'S OWN, behind ONE subscription to the transport, made at the first `add`: for a change the
  // transport hears with no `off` (`on("members")`). Each listener once; one listener's throw stops none of the others.
  function _ownList(subscribe) {
    const fns = [];
    let wired = false;
    function tell() {
      const args = arguments;
      for (const fn of fns.slice()) { try { fn.apply(null, args); } catch (e) { /* the transport's own list does the same */ } }
    }
    return {
      add(fn) {
        if (!wired) { try { wired = subscribe(tell) === true; } catch (e) { wired = false; } }
        if (typeof fn === "function" && fns.indexOf(fn) < 0) fns.push(fn);
      },
      remove(fn) { const i = fns.indexOf(fn); if (i >= 0) fns.splice(i, 1); },
    };
  }
  const _members = _ownList(function (tell) {
    if (typeof MatrixBridge === "undefined" || !MatrixBridge || typeof MatrixBridge.onMemberChange !== "function") return false;
    MatrixBridge.onMemberChange(tell);
    return true;
  });
  // THE ROOM'S STATE MOVED (3b): ONE `StreamManager.on("*")`, passing an entry on only where the room took it —
  // `isLegal(id) === true`, the door's own verdict, current when the door tells its listeners (it re-folds first). A refused
  // entry, a voucher and anything not held move no state and fire nothing (the owner's Q2; spec 4 §3). Both engines: a bot
  // room's entries come through the same door and the same list.
  const _roomState = _ownList(function (tell) {
    if (typeof StreamManager === "undefined" || !StreamManager || typeof StreamManager.on !== "function") return false;
    StreamManager.on("*", function (entry) {
      let took = null;
      try { took = (entry && typeof StreamManager.isLegal === "function") ? StreamManager.isLegal(entry.eventId) : null; } catch (e) { took = null; }
      if (took === true) tell(entry);
    });
    return true;
  });
  // A TRANSPORT PAIR, PASSED ON with the same `fn`: `on` and `off` call the bound engine's own (resolved when called). An
  // engine without them throws, so the caller's own catch keeps the direction it always had for "cannot hear".
  function _pair(onName, offName) {
    const call = (name) => (fn) => {
      if (!_bound() || typeof MatrixBridge[name] !== "function") throw new Error("MiddleLayer: the bound engine has no " + name);
      return MatrixBridge[name](fn);
    };
    return { add: call(onName), remove: call(offName) };
  }

  // The names `on` and `off` accept, each with how it is heard: a string is the engine's `StreamManager` subscription,
  // passed on with the same `fn`; an object is this layer's own list or a transport pair (above). A name absent here is
  // refused.
  const HEARD = { arrivalStamp: "*", members: _members, roomState: _roomState,
    mayAct: _pair("onAuthorReady", "offAuthorReady"), songHistory: _pair("onHistoryChange", "offHistoryChange"),
    report: _pair("onReport", "offReport") };

  function _refuse(verb, fact) {
    const msg = "MiddleLayer." + verb + ": refused \"" + String(fact) + "\" — not a name this layer hears (it hears: "
      + Object.keys(HEARD).join(", ") + ")";
    try { Logger.error(msg); } catch (e) { /* no logger: the throw below still says it */ }
    throw new Error(msg);
  }
  function _heard(verb, fact) {
    if (typeof fact !== "string" || !Object.prototype.hasOwnProperty.call(HEARD, fact)) _refuse(verb, fact);
    return HEARD[fact];
  }

  function mayAct() {
    if (typeof MatrixBridge === "undefined" || !MatrixBridge || typeof MatrixBridge.mayAuthor !== "function") return null;
    return MatrixBridge.mayAuthor();
  }

  function arrivalStamp() {
    if (typeof StreamManager === "undefined" || !StreamManager || typeof StreamManager.arrivalStamp !== "function") return null;
    return StreamManager.arrivalStamp();
  }

  function rankList() { return Capabilities.LADDER.map((r) => ({ name: r.name, level: r.level, label: r.label })); }

  function me() {
    if (typeof MatrixBridge === "undefined" || !MatrixBridge || typeof MatrixBridge.getUserId !== "function") return null;
    return MatrixBridge.getUserId();
  }

  function on(fact, fn) {
    const how = _heard("on", fact);
    if (typeof how !== "string") return how.add(fn);
    return StreamManager.on(how, fn);
  }
  function off(fact, fn) {
    const how = _heard("off", fact);
    if (typeof how !== "string") return how.remove(fn);
    return StreamManager.off(how, fn);
  }

  // THE OPEN ROOM (above): the handle Room's room life told this layer last, or null.
  let _open = null;
  function nowIn(handle) { _open = (handle === undefined || handle === null) ? null : handle; }

  // THE ROOM'S FACTS (3b): each `null` with no room open (the owner's answer 4: cannot tell), else the bound engine's answer,
  // asked when called and kept nowhere.
  const _sm = (name) => _open !== null && typeof StreamManager !== "undefined" && !!StreamManager && typeof StreamManager[name] === "function";
  function roomState() { return _sm("getState") ? StreamManager.getState() : null; }
  function heldLog() { return _sm("getLog") ? StreamManager.getLog() : null; }
  function onAir(pi) { return _sm("reactionOnAir") ? StreamManager.reactionOnAir(pi) : null; }
  function reach() { return (_open !== null) ? { seed: _sm("floorSeed") ? StreamManager.floorSeed() : null } : null; }
  function songHistory(opts) {
    if (_open === null || !_bound()) return null;
    const limit = opts && opts.limit;
    const out = {};
    Object.defineProperty(out, "rows", { enumerable: true, get: () =>
      (_bound() && typeof MatrixBridge.roomHistory === "function") ? MatrixBridge.roomHistory(limit) : null });
    Object.defineProperty(out, "reach", { enumerable: true, get: () =>
      (_bound() && typeof MatrixBridge.historyCoverage === "function") ? MatrixBridge.historyCoverage() : null });
    return out;
  }
  function addedAt(person, songKey, before) {
    if (_open === null || !_bound() || typeof MatrixBridge.historyAddedAt !== "function") return null;
    return MatrixBridge.historyAddedAt(person, songKey, before);
  }
  function landed(actId) {
    if (_open === null || !_bound() || typeof MatrixBridge.awaitAnswer !== "function") return null;
    return MatrixBridge.awaitAnswer(actId);
  }

  // Each member below asks the bound engine with the handle, when called (never at load), and keeps nothing.
  const _bound = () => typeof MatrixBridge !== "undefined" && !!MatrixBridge;
  function members() {
    const h = _open;
    if (h === null || !_bound() || typeof MatrixBridge.getRoster !== "function") return null;
    const people = MatrixBridge.getRoster(h);
    if (people !== null && !Array.isArray(people)) return null;
    const out = { people: people, loading: people === null };
    Object.defineProperty(out, "late", { enumerable: true, get: () =>
      (_bound() && typeof MatrixBridge.membersLate === "function") ? MatrixBridge.membersLate(h) : null });
    return out;
  }
  function myRanks() {
    const h = _open;
    if (h === null) return null;
    const out = {};
    Object.defineProperty(out, "room", { enumerable: true, get: () =>
      (_bound() && typeof MatrixBridge.getMyRank === "function") ? MatrixBridge.getMyRank(h) : null });
    Object.defineProperty(out, "transport", { enumerable: true, get: () => {
      const who = me();
      return (who && _bound() && typeof MatrixBridge.getUserEffectiveRank === "function") ? MatrixBridge.getUserEffectiveRank(h, who) : null;
    } });
    return out;
  }

  function rankReady(rank) {
    const h = _open;
    if (h === null || !_bound() || typeof MatrixBridge.rankAssignable !== "function") return null;
    const r = MatrixBridge.rankAssignable(h, rank);
    return (r && typeof r === "object") ? r.ok === true : null;
  }

  // THE ACTS (above), from step 3's surface page §2b, the owner's: each act's carrier, whose rank decides it, and its rule.
  const _act = (carrier, enforcer, rule) => Object.freeze({ carrier: carrier, enforcer: enforcer, rule: rule, screens: true });
  const ACTS = Object.freeze({
    "dj.join": _act("backend", "room", "dj.join"),             "dj.leave": _act("backend", "room", "dj.leave"),
    "dj.declare": _act("backend", "room", "dj.declare"),       "dj.undeclare": _act("backend", "room", "dj.undeclare"),
    "dj.order": _act("backend", "room", "dj.order"),           "dj.skip": _act("backend", "room", "dj.skip"),
    "dj.move": _act("backend", "room", "dj.move"),             "dj.remove": _act("backend", "room", "dj.remove"),
    "dj.strike": _act("backend", "room", "dj.strike"),         "dj.reset": _act("backend", "room", "dj.reset"),
    "room.settings": _act("backend", "room", "room.settings"), "react.vote": _act("backend", "room", "react.vote"),
    "react.save": _act("backend", "room", null),               // votes, no rank bar: no rule
    "rank.assign": _act("transport", "transport", "rank.assign"), "member.kick": _act("transport", "transport", "member.kick"),
    "member.ban": _act("transport", "transport", "member.ban"), "chat.redact.own": _act("transport", null, null),
    "chat.redact": _act("transport", "transport", "chat.redact"), "chat.dm": _act("transport", null, null),
    "chat.mention": _act("device", null, null),                "room.invite": _act("transport", "transport", "room.invite"),
    "room.upgrade": _act("transport", "transport", "room.upgrade"),
    // A feature's act, never a screen's (3b): song history kept on this device now (a tab hiding). Nobody's rank decides it.
    "history.saveNow": Object.freeze({ carrier: "backend", enforcer: null, rule: null, screens: false }),
  });
  // THE ACTS act() CARRIES (3b): each room act's wire type, as the features sent it. `dj.declare` is a join with a song.
  const _SENT_AS = Object.freeze({
    "dj.join": "ddjp.dj.join", "dj.declare": "ddjp.dj.join", "dj.leave": "ddjp.dj.leave", "dj.undeclare": "ddjp.dj.undeclare",
    "dj.order": "ddjp.dj.order", "dj.skip": "ddjp.dj.skip", "dj.move": "ddjp.dj.move", "dj.remove": "ddjp.dj.remove",
    "dj.strike": "ddjp.dj.strike", "dj.reset": "ddjp.dj.reset", "react.vote": "ddjp.dj.vote", "react.save": "ddjp.dj.save",
  });
  // DO ONE ACT, AND ANSWER ITS ID: what the transport answers, `{ eventId, l }`, unchanged (UserQueue's `_follow` reads it).
  // The room's acts go to the bound engine's `sendEvent` with the OPEN ROOM'S HANDLE, and the engine chooses the channel
  // (`backends/backend1/matrixbridge.js` `sendEvent`: two choosers, a shortcut until packages 4 and 5); the body is the
  // caller's, untouched. No room open: nothing is sent, `null`. `history.saveNow` is this device's, and is done room or no
  // room, as before. A name not on ACTS, or on ACTS and not carried here yet, is refused loudly: logged, then thrown.
  function act(name, args) {
    const known = typeof name === "string" && Object.prototype.hasOwnProperty.call(ACTS, name);
    if (!known || (name !== "history.saveNow" && !_SENT_AS[name])) {
      const msg = "MiddleLayer.act: refused \"" + String(name) + "\" — " + (known ? "an act act() does not carry yet" : "not an act on ACTS");
      try { Logger.error(msg); } catch (e) { /* no logger: the throw below still says it */ }
      throw new Error(msg);
    }
    if (name === "history.saveNow") return (_bound() && typeof MatrixBridge.persistHistoryNow === "function") ? MatrixBridge.persistHistoryNow() : null;
    const h = _open;
    if (h === null || !_bound() || typeof MatrixBridge.sendEvent !== "function") return Promise.resolve(null);
    return MatrixBridge.sendEvent(h, _SENT_AS[name], args);
  }
  // The rule whose target's rank is read here (above), never taken from the caller.
  const _TARGET_READ = { "chat.redact": true };
  function _lowestRung() {
    let low = null;
    for (const r of rankList()) if (r && typeof r.level === "number" && (low === null || r.level < low.level)) low = r;
    return low ? low.name : null;
  }
  function _rankOf(ref) {
    const m = members();
    const p = (m && Array.isArray(m.people)) ? m.people.find((x) => x && x.ref === ref) : null;
    return p ? p.rank : _lowestRung();
  }
  function may(act, target) {
    const row = (typeof act === "string" && Object.prototype.hasOwnProperty.call(ACTS, act)) ? ACTS[act] : null;
    if (!row) return { permitted: false, reason: "Unknown action" };
    if (!row.rule) return { permitted: true, reason: null };
    const t = Object.assign({}, target || {});
    if (_TARGET_READ[row.rule]) { delete t.targetRank; if (typeof t.userId === "string") t.targetRank = _rankOf(t.userId); }
    const r = myRanks();
    const mine = r ? (row.enforcer === "room" ? r.room : r.transport) : null;   // one read: the enforcer's
    const s = (typeof StreamManager !== "undefined" && StreamManager && StreamManager.getState()) || {};
    const out = Capabilities.can(row.rule, s, { myId: me(), myRank: mine, now: Date.now(), target: t });
    // The one availability this layer reads itself: ONE BOT PER ROOM, for a rank change naming its level, for its person (below;
    // a change naming nobody is for nobody, who holds nothing).
    // Availability, not the rule: `permitted` stands, and `taken` says why it cannot be done now.
    if (row.rule === "rank.assign" && t.newLevel !== undefined && t.newLevel !== null) {   // a change naming its level (as before 3a)
      const b = botTaken(t.userId, t.newLevel);
      if (b) return Object.assign({}, out, { taken: b });
    }
    return out;
  }

  // ONE BOT PER ROOM (J140, the owner's; 3a moves its one home here from Room): the bot is the account at EXACTLY the ladder's
  // top rung. Giving that rung to `person` is not available while ANOTHER account holds it, or while the room's default level
  // is it (everyone holds it): "Bot already assigned", the room's words, with no name (his). The person who holds it is not
  // refused (a re-apply that repairs). Read from the transport with the rung's word (`accountsAtLevel`'s handle form); a list
  // it cannot read refuses nothing (no reading is not a bot). `null`, or `{ text, holders, defaultIsLevel }`. Asked by
  // `Actions.describe` (availability: the card's Bot choice greyed), by `rankRepair` and by `Room.assignRank` (its refusal).
  function botTaken(person, level) {
    const h = _open;
    if (h === null || !_bound() || typeof MatrixBridge.accountsAtLevel !== "function") return null;
    let top = null;
    try { for (const r of rankList()) if (r && typeof r.level === "number" && (top === null || r.level > top.level)) top = r; }
    catch (e) { return null; }
    if (top === null || !(level === top.name || level === top.level)) return null;
    let at = null;
    try { at = MatrixBridge.accountsAtLevel(h, top.name); } catch (e) { at = null; }
    if (!at || !Array.isArray(at.who) || at.who.indexOf(person) >= 0) return null;
    if (!at.who.length && at.defaultIsLevel !== true) return null;
    return { reason: "bot-already-assigned", text: "Bot already assigned", holders: at.who.slice(), defaultIsLevel: at.defaultIsLevel === true };
  }

  function rankRepair(person, levels) {
    const h = _open;
    if (h === null || !_bound() || typeof person !== "string" || !person || typeof MatrixBridge.getUserEffectiveRank !== "function") return null;
    let target = null;
    try { target = MatrixBridge.getUserEffectiveRank(h, person); } catch (e) { return null; }
    if (typeof target !== "string") return null;
    const rungs = rankList().filter((r) => r && typeof r.level === "number" && isFinite(r.level)).sort((a, b) => a.level - b.level);
    if (!rungs.length) return null;
    const lets = (rank, level) => { const d = Capabilities.can("rank.assign", {}, { myRank: rank, target: { targetRank: target, newLevel: level } });
      return !!(d && d.permitted); };
    let best = null;
    for (const level of (Array.isArray(levels) ? levels : [levels])) {
      if (typeof level !== "number" || level < 0 || rankReady(level) !== true || botTaken(person, level)) continue;
      const r = rungs.find((a) => lets(a.name, level));
      if (r) { if (!best || best.owner || r.level < best.level) best = { rank: r.name, level: r.level }; continue; }
      // THE ROOM'S OWNER STANDS ABOVE THE LADDER ("above"): where no rung may, they may.
      if (!best && lets("above", level)) best = { owner: true };
    }
    return best ? (best.owner ? { owner: true } : { rank: best.rank }) : null;
  }

  const api = { mayAct, arrivalStamp, on, off, rankList, me, nowIn, members, myRanks, rankReady, ACTS, may, rankRepair,
    act, landed, roomState, heldLog, onAir, reach, songHistory, addedAt,
    _openForTest: () => _open /* exposed for the guard: what the layer holds; no app file names it (`check-room-scope`) */ };
  return api;
})();

if (typeof module !== "undefined" && module.exports) module.exports = { MiddleLayer };
