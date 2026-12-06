// features/userqueue.js
// A personal, client-only list of songs (persisted locally) — your "intent". Add by
// pasting a song's link. `intent` is ONE ordered list of ALL your songs; its top
// CAP entries are the ones that should be declared to the room. While you're active,
// _reconcile keeps the room's declared buffer matching intent's top CAP: it declares
// what's missing, undeclares what you removed, and reorders when the arrangement
// changed. Movement/remove are pure-local reorders of intent that then poke reconcile.
//
// SAFE-DROP INVARIANT (the rule that stops songs vanishing): a song leaves `intent`
// ONLY when (a) you explicitly remove it, or (b) that exact entry actually played. NOT
// on a kick, a mod remove, a self-leave, a network blip, or a reconcile — in all those
// the song just goes back to un-declared and STAYS in intent. Drop is keyed on a local
// entry-id (`eid`) — NEVER "a song with this songKey played" — so duplicates and
// recently-played repeats can't drop the wrong one: the entry whose own join this tab sent
// for that copy, wherever it now stands, and one he removed drops nothing else (`ddjp_758`'s
// follow-up, C6); a play no join of this tab's accounts for, the entry bound to the
// declared head that advanced, or the window's.
// ONE EXCEPTION, THE OWNER'S (`ddjp_717`): (c) a song NOT yet declared whose service the room does not allow now is dropped
// when it reaches the declare window — as many as it takes to reach the next allowed song — or when the room refuses its
// declare for that reason (`_dropBarred`, `_giveUpJoin`). A song already declared is never dropped for it: it plays.
// (b) INCLUDES A PLAY THIS DEVICE DID NOT SEE (`ddjp_752`, J155: the owner's bugs 1 and 4): a tab closed, reloaded, sent to the
// lobby or asleep while its songs played learns of them when it comes back — every play of mine after the last one this device
// accounted for (`seen`, kept with the list), read from what the room can tell at `resync` and as song history writes, and
// dropped by the same window rule as a play seen live (`_absorbUnseen`). Without it the played song stayed on top and was
// declared again, and played again.
//
// IT DECIDES ONLY ON THE PRESENT (`ddjp_752`): nothing is declared, undeclared or ordered while this client may not author —
// during an opening's replay, a catch-up, or a sleep it has just noticed. Its stream handler hears the replay's past states,
// and a buffer emptied in the past read as "starving"; Queue's write gate then held that decision and sent it at LIVE,
// unchanged. Now the decision itself waits, and the transition to LIVE decides again from the room as it is (`_emitDiff`).
//
// A MOVE REACHES THE ROOM, OR MY QUEUE SAYS IT DID NOT (`ddjp_753`, J155: the owner's bugs 2 and 3; his words: "A reorder of My
// queue must never be silently lost"). What a settle leaves to do goes as soon as the room answers its sends — the order after
// the join it waited for — never after a second countdown (`_settledSig`); an order on its way is never sent twice
// (`_orderInFlight`); and a move the room has not shown is owed (`_owedMove`) until it does, sent when the tab can act again if
// it still makes sense, or told on My queue's line and in one log line (`moveNote`). NOTHING IS SAVED OR DECIDED BEFORE THE LIST
// HAS LOADED (`_loaded`): an opening's `resync` used to save an empty list over a load still on its way; and after it, a save
// with fewer songs than the list held is made only for songs removed or played (`_persist`, his correction).
//
// UNDER FAST CHANGES, THE BAR RUNS ONCE AND A REFUSED SEND IS HANDLED (`ddjp_758`, J155: his sitting, "nothing lost, the bar runs
// once, refused or late sends handled"; driven on the real modules under an account's rate limit, where a settle's sends land
// seconds apart). The countdown is the PERSON's: it batches his edits. A window the last reconcile decided never counts down
// again — a room event, a landing or a refusal's answer decides what it still needs at once (`_scheduleReconcile`) — and its
// slots read "sent" until the room holds them (`slotState`); a second countdown read as a second submit. A join given up
// retires its attempt records (`_giveUpJoin`), so a later send of that song is never judged by the old refusal: one was, and
// turned Join off with songs still in the list. A send refused at the door is answered as one that did not land (the
// transport's `awaitAnswer`), so `_follow` sends it once more with a fresh position.
//
// Nothing here touches Matrix except via Queue.submitSong/undeclare/reorder/leave.
// Depends on: StreamManager, Queue, MatrixBridge, Capabilities (the queue limit), Store, Songs, Logger

const UserQueue = (() => {
  // THE DECLARE WINDOW IS THE ENGINE'S QUEUE LIMIT (`ddjp_750`; the owner's: no copied numbers). This was `const CAP = 2`,
  // "matches the rotation's per-DJ buffer depth" — a copy. Read through the interface (`Capabilities.queueLimit`, the engine's
  // `BUFFER_MAX`; a bot room's slot is the same object), when called, never at load. No answer reads as 0: nothing is
  // declared, which shows at once, rather than a number of this file's own.
  function _cap() {
    let n = null;
    try { n = (typeof Capabilities !== "undefined" && typeof Capabilities.queueLimit === "function") ? Capabilities.queueLimit() : null; } catch (e) { n = null; }
    return (Number.isSafeInteger(n) && n > 0) ? n : 0;
  }
  const QUEUE_MAX = 5000;   // fill-then-refuse ceiling — a full add is rejected, never dropping what's already queued (mirrors the playlist cap)

  let roomSpaceId = null;   // the space this personal queue belongs to (Store.queue key owner)
  let _loadGen = 0;         // bumped each init; a late async hydrate for a stale room is ignored
  let intent = [];          // [{ eid, songKey, url, title }] — the ONE local list
  let active = false;       // are we participating (feeding the room queue)?
  let _evicted = false;     // a mod removed me / reset the room since my last deliberate Join —
                            // suppresses the "still now-playing" auto-rejoin until I choose to Join
  let inFlight = [];        // songKeys we've submitted (declare) but not yet seen land
  let _pendingRemovals = [];// songKeys we've undeclared but not yet seen leave declared()
  let _reconciling = false; // guards absorb/emit/fallout against synchronous re-entrancy
  let _live = false;        // false until resync() (post history-replay): don't absorb historical plays
  let _lastPi = null;       // play-index we've already accounted for (dedupe a play)
  let _seen = null;         // { pi, at }: how far this device's account of the room reaches — a room stamp (the server's) and
                            // the play it belongs to — kept with the list (`ddjp_752`, `_noteSeen`)
  let _savedSeen = null;    // the `seen` read from disk at this room's entry: where `resync` starts reading what it missed
  let _boundHeadEid = null; // the eid currently bound to declared[0] — what safe-drop drops on a play
  let _joins = [];          // [{ eid, v }]: each entry whose own join this tab sent, oldest first, while the room may hold that copy
  let _lastDeclared = {};   // songKey -> count last seen declared; a rise = a declare landed, a fall = an undeclare landed (duplicate-safe by delta)
  const DEBOUNCE_MS = 5000; // settle window: after your last top-2 edit, wait this long, then send ONE reconcile
  let _timer = null;        // the pending settle timer (via _clock), or null
  let _lastTopSig = "";     // identity (eids) of the top-CAP window the current timer is settling; an edit BELOW the window leaves this unchanged, so it won't restart the countdown
  let _settledSig = "";     // identity of the window the last reconcile decided for (`ddjp_753`): a send of its landing finishes it at once
  let _orderInFlight = null;// { keys, sig }: the order sent and not yet shown by the room \u2014 never sent twice (`ddjp_753`)
  let _owedMove = null;     // { eids, keys, what }: a person's move the room has not shown yet (`ddjp_753`, `_checkOwed`)
  let _moveNote = null;     // My queue's line when a move could not reach the room; cleared by the person's next edit
  let _twiceNote = null;    // { v, text }: the line for a song refused twice at the door, until that song is decided (`_settleTwiceNote`)
  // ── NOTHING SAVED OR DECIDED BEFORE THE LIST HAS LOADED (`ddjp_753`) ──
  let _loaded = false;      // the saved list has answered (a failed load counts as nothing saved)
  let _saveOwed = false;    // a save asked before it did
  let _resyncOwed = false;  // the opening's resync, asked before it did: run when it lands
  let _joinedEarly = null;  // Join (true) or Leave (false) pressed before it did: kept through that resync
  let _loadLateSaid = false;
  let _base = null;         // songKey -> count of the list as last loaded or saved: a save may lose only what `_released` holds
  let _released = {};       // songKey -> count removed by the person, played, or removed by the room's own rule since `_base`
  let _lossSaid = false;
  // Injectable clock so the settle timer is deterministic in tests (the guard fast-
  // forwards instead of really sleeping). Production uses real timers.
  // TIMERS ONLY. It carried a `now` as well, read by exactly one function — `settleElapsedMs`,
  // which nothing ever called (J05). The UI resumes its commit bar from its own per-song
  // `_commitAnchors`, which survive a re-render where a single module-level deadline would not.
  // The clock itself stays: `set`/`clear` are the debounce timer and guards inject them.
  let _clock = { set: (fn, ms) => setTimeout(fn, ms), clear: (id) => clearTimeout(id) };
  let _seq = 0;             // entry-id counter
  const _listeners = [];
  const _subs = [];

  function _eid() { return "e" + Date.now().toString(36) + "_" + (++_seq); }

  const DJ_TYPES = [
    "ddjp.dj.join", "ddjp.dj.declare", "ddjp.dj.leave", "ddjp.dj.play",
    // ddjp.media.skip is an ADVANCE. It plays a song out of a buffer exactly as a play or a
    // manual skip does — and when that song is MINE, _absorbPlays is what drops it from my intent
    // and frees the slot for a refill. Without it here the availability escape moved the room and
    // my private stack did not notice: the played song sat in my intent, the freed slot went
    // unfilled, and nothing corrected it until some unrelated dj.* event happened along. In a
    // quiet room — which is the worst case for everything reactive here — that could be a long
    // time. The fourth instance of an omission this codebase had already found three times.
    "ddjp.dj.skip", "ddjp.media.skip", "ddjp.dj.move", "ddjp.dj.order",
    "ddjp.dj.undeclare",
    // THE ROOM'S SETTINGS (`ddjp_716`; `ddjp_717`, the owner's): which song services it allows decides which of my waiting songs
    // can be declared, so a change works the window out again — a declared song stays and plays whatever the room allows later;
    // an undeclared one the room does not allow is dropped when its turn comes (`_dropBarred`) and the next allowed one declared.
    "ddjp.room.settings"
  ];
  // ddjp.dj.remove (targeting me) and ddjp.dj.reset are EVICTIONS — handled by _onEvict, NOT
  // the generic reconcile. Through _onChange they'd read my now-empty declared buffer as
  // "starving" and instantly re-declare (auto-rejoin) me; _onEvict falls me out cleanly so I
  // get the offer-to-join state and return only with a deliberate Join. (A voluntary leave is
  // already safe: leaveRoomQueue sets active=false BEFORE the event, so no rejoin.)

  // A link -> the song's KEY (`yt:` + YouTube's id). The parser is the pure, shared one in `Songs`
  // (core), the one home of every service's link forms, so the queue and playlists accept links the
  // SAME way. A bare id is not a link and names no service: refused here by name (`bad-link`), as it always was. (The key
  // is the only truth we carry downstream; it rides in the field still called `songKey`.)
  function _extractSongKey(url) { return Songs.fromLink(url); }
  // A saved list's entries whose song is not a key (a list saved before keys named a song by a bare id) are skipped — never
  // shown half-read — and the store says so once in the log (the owner's, `ddjp_706`: nothing saved before keys carries over).
  function _songsOnly(list) {
    const kept = list.filter((e) => e && Songs.isKey(e.songKey));
    if (kept.length !== list.length) { try { Store.noteOldSongs("My queue"); } catch (e) {} }
    return kept;
  }

  // --- derived reads (shared, stream-derived truth) ---
  function _me() { return MatrixBridge.getUserId(); }
  function _rotEntry() { const s = StreamManager.getState(); return (s.rotation || []).find(r => r.user === _me()); }
  function _declaredIds() { const e = _rotEntry(); return e ? e.pending.map(p => p.songKey) : []; }
  function declared() { const e = _rotEntry(); return e ? e.pending.slice() : []; }   // [{ songKey, songLink }]
  function amInRotation() { return !!_rotEntry(); }
  function _nowPlaying() { return StreamManager.getState().nowPlaying; }
  function _amNowPlaying() { const np = _nowPlaying(); return !!(np && np.dj === _me()); }

  // --- small multiset helpers (duplicates are allowed in intent now) ---
  function _countIn(arr, id) { let n = 0; for (const x of arr) if (x === id) n++; return n; }
  function _countBy(arr) { const m = {}; for (const x of arr) m[x] = (m[x] || 0) + 1; return m; }
  function _pull(arr, id) { const i = arr.indexOf(id); if (i >= 0) arr.splice(i, 1); }

  // ── THE ROOM'S SONG SERVICES (`ddjp_716`; `ddjp_717`, the owner's) ── ONE predicate, the reducer's own
  // (`StateDeriver.serviceAllowed`), read through the interface (`Room.serviceAllowed`): the add door refuses a song whose service
  // the room does not allow now; a song already declared stays and plays whatever the room allows later (the room never re-judges
  // it); an undeclared one is dropped when it reaches the declare window (`_dropBarred`), ringed on screen until then. A room
  // whose reducer throws answers "not allowed" (J153: fail closed, `StreamManager.serviceAllowed`) and that is passed on; only a
  // missing interface (a guard's sandbox) is not asked.
  function _serviceOk(songKey) {
    try { return typeof Room === "undefined" || typeof Room.serviceAllowed !== "function" || Room.serviceAllowed(songKey) !== false; }
    catch (e) { return true; }
  }
  function _serviceRefusal(songKey) {
    if (_serviceOk(songKey)) return null;
    let name = null, svc = null;
    try { svc = Songs.serviceOf(songKey); const row = Songs.services().find((x) => x.short === svc); name = row ? row.name : null; } catch (e) {}
    return { ok: false, code: "service-not-allowed", reason: (name || "Those") + " songs aren't allowed in this room.", service: svc, songKey: songKey };
  }
  // ── A REFUSAL IS RELEASED AT ONCE, AND NOT SENT AGAIN WHILE ITS CAUSE HOLDS (`ddjp_716`, the owner's: "A refusal gets
  // released, never stuck") ── A join the room answers "no" leaves flight at once (`_giveUpJoin`). Its code says why, and the
  // next step is worked out from the room as it is now, with the room's own checks: a cause that still holds (the service off,
  // the buffer full, …) HOLDS the song — it is not sent while the check says no; a cause already gone at the answer (the room
  // changed in between: staff skipped, a song played) lets it be sent ONCE more; a cause this app cannot check holds it until
  // the room changes. A held song is released when the room has changed since its refusal and the check no longer says no. No
  // answer at all keeps the old rule (`_follow`: sent once more). No timer: the stream's own changes drive every release.
  const _held = Object.create(null);     // songKey -> { code, sig }
  const _retried = Object.create(null);  // songKey -> the code it was sent again for once
  function _roomSig() {
    try {
      const st = StreamManager.getState() || {}, set = st.settings || {};
      return JSON.stringify([set.songServices || null, set.minDjRank || null, (st.nowPlaying && st.nowPlaying.pi) || null, _declaredIds(), amInRotation()]);
    } catch (e) { return ""; }
  }
  // Does the room's own check still say no? true / false, or null where this app cannot tell.
  function _causeHolds(code, v) {
    if (code === "service-not-allowed") return !_serviceOk(v);
    if (code === "queue-full" || code === "queue-unchanged") return _effectiveDeclaredCount() + inFlight.length >= _cap();
    return null;
  }
  function _onRefused(v, code, why) {
    const holds = _causeHolds(code, v);
    const again = holds === false && _retried[v] !== code;   // the room changed in between: once more
    _say("the room refused " + v + " \u2014 " + (code || why || "no reason given") + (again ? "; sent once more, the room changed since" : "; not sent again until the room changes"));
    if (again) { _retried[v] = code; delete _held[v]; return true; }
    _held[v] = { code: code, sig: _roomSig() };
    return false;
  }
  // ONE LINE PER DECISION THE OWNER CHECKS LIVE (`LIVE-CHECKS.md` §11w): a refusal heard, a song dropped.
  function _say(msg) { try { Logger.info("My queue: " + msg); } catch (e) {} }
  function _releaseHolds() {
    const sig = _roomSig();
    for (const v of Object.keys(_held)) { const h = _held[v]; if (h.sig !== sig && _causeHolds(h.code, v) !== true) delete _held[v]; }
  }
  // THE WINDOW (`ddjp_717`): the first CAP songs of my list holding no refusal — a song declared (or on its way) counts whatever
  // the room allows now; an undeclared one counts only if the room allows it. Pure: `slotState` reads it.
  function _declaredPool() {
    const pool = _countBy(_declaredIds().concat(inFlight));
    for (const id of _pendingRemovals) if (pool[id] > 0) pool[id]--;   // a copy on its way out is not declared
    return pool;
  }
  function _walk(onBarred) {
    const out = [], pool = _declaredPool(), cap = _cap();
    for (let i = 0; i < intent.length && out.length < cap; i++) {
      const e = intent[i];
      if (_held[e.songKey]) continue;
      if (pool[e.songKey] > 0) { pool[e.songKey]--; out.push(e); continue; }
      if (_serviceOk(e.songKey)) out.push(e);
      else if (onBarred) onBarred(e);
    }
    return out;
  }
  function _window() { return _walk(null); }
  // THE DROP (`ddjp_717`, the owner's: "other songs who are not yet declared get removed silently when its their turn to get
  // decalred from my queue and it can remove many in a single actions to reach next legal song, or empties the my queue if non"):
  // while I am in the queue, every undeclared song the room does not allow now that stands in the window's way goes, in one step.
  // Silent on screen; one log line.
  function _dropBarred() {
    if (!active || !_loaded) return 0;   // nothing decided before the list has loaded (`ddjp_753`)
    const gone = [];
    _walk((e) => gone.push(e));
    if (!gone.length) return 0;
    intent = intent.filter((e) => gone.indexOf(e) < 0);
    for (const e of gone) _release(e.songKey);
    _say("dropped " + gone.map((e) => e.songKey).join(", ") + " \u2014 not allowed in this room now, never sent");
    _persist();
    return gone.length;
  }
  // One entry of a song the room refused for its service while on its way: dropped, the next allowed song sent in its place.
  function _dropRefused(v, code) {
    const i = intent.findIndex((e) => e.songKey === v);
    if (i >= 0) { intent.splice(i, 1); _release(v); }
    _say("the room refused " + v + " \u2014 " + code + "; dropped from My queue");
    _persist();
  }

  // Declared count for capacity, discounting copies we've undeclared but not yet seen leave.
  function _effectiveDeclaredCount() {
    const have = _declaredIds();
    if (!_pendingRemovals.length) return have.length;
    const pr = _pendingRemovals.slice(); let n = 0;
    for (const id of have) { const j = pr.indexOf(id); if (j >= 0) pr.splice(j, 1); else n++; }
    return n;
  }

  // Reconcile in-flight bookkeeping against reality. Attribute each per-songKey change
  // in the declared buffer to a landed operation: a COUNT RISE means a declare landed
  // (clear that many from inFlight), a FALL means an undeclare (or a play) landed (clear
  // that many from pendingRemovals). Delta-based, so duplicate songKeys never leave a
  // stale token — the flaw that a membership test has once two copies of one id exist.
  // Runs on EVERY change (even re-entrant), so a synchronous ingest frees capacity for
  // the rest of an in-progress reconcile.
  // ── A JOIN THE ROOM REFUSED IS NOT "IN FLIGHT" FOREVER (the owner's ruling, ddjp_423) ──────────
  // `submitSong` resolves once the SEND succeeds; the fold may still refuse the join (below the room's
  // `minDjRank`, say). `_clearLanded` releases a song only when it shows up in my declared buffer,
  // which a refused join never does — so the song stayed in flight, `_detectFallout` (which needs
  // nothing in flight) never fired, and Join read "Leave" for someone the room had turned away.
  //
  // Each attempt therefore remembers which of MY joins for that video already existed when it was
  // sent — log identity, never a clock — and a NEW one the fold refused (`StreamManager.isLegal`
  // false) ends it. Only when I am NOT in the rotation: that is a refused JOIN, and I fall out AT
  // ONCE, before `_onChange` reaches `_bufferStarving` and re-sends the same song into the same
  // refusal. A refused top-up while I am in the rotation is left as it was — in flight, silent,
  // never re-sent — which is a different question. The reason is not read here: back in Join mode
  // the button asks the rules and shows it (`check-min-dj-rank` PART H); this is `check-refused-join`.
  let _attempts = [];
  function _myJoinIds(v) {
    const ids = {};
    let me = null, log = [];
    try { me = _me(); log = StreamManager.getLog() || []; } catch (e) { return ids; }
    for (const x of log) {
      if (x && x.sender === me && x.type === "ddjp.dj.join" && x.content && x.content.v === v) ids[String(x.eventId)] = 1;
    }
    return ids;
  }
  function _clearRefused(pull) {
    let refused = false;
    if (typeof StreamManager === "undefined" || typeof StreamManager.isLegal !== "function") return false;
    for (const a of _attempts) {
      if (inFlight.indexOf(a.v) < 0) { a.done = true; continue; }
      const fresh = Object.keys(_myJoinIds(a.v)).filter((id) => !a.known[id]);
      if (pull && fresh.length && fresh.every((id) => StreamManager.isLegal(id) === false)) {
        // A join refused for its SONG'S service (`ddjp_717`) is released and dropped, and Join stays: the next allowed song goes.
        if (!_serviceOk(a.v)) { _pull(inFlight, a.v); a.done = true; _dropRefused(a.v, "service-not-allowed"); continue; }
        _pull(inFlight, a.v); a.done = true; refused = true;
      }
    }
    _attempts = _attempts.filter((a) => !a.done);
    return refused;
  }

  // Answers whether a send of MINE landed (a join or an undeclare this queue made), which is what lets the rest of a settle go
  // at once (`_onChange`, `ddjp_753`); a play or another's act lands nothing of mine.
  function _clearLanded() {
    const cur = _countBy(_declaredIds());
    const seen = {};
    let landed = false;
    for (const v in cur) seen[v] = 1;
    for (const v in _lastDeclared) seen[v] = 1;
    for (const v in seen) {
      const delta = (cur[v] || 0) - (_lastDeclared[v] || 0);
      if (delta > 0) { for (let k = 0; k < delta; k++) { if (inFlight.indexOf(v) >= 0) landed = true; _pull(inFlight, v); } delete _retried[v]; delete _held[v]; }
      else if (delta < 0) { for (let k = 0; k < -delta; k++) { if (_pendingRemovals.indexOf(v) >= 0) landed = true; _pull(_pendingRemovals, v); } }
    }
    _lastDeclared = cur;
    // An order on its way is done once the room holds it (`ddjp_753`).
    if (_orderInFlight && _declaredIds().slice(0, _orderInFlight.keys.length).join("\n") === _orderInFlight.sig) _orderInFlight = null;
    // Refused JOINS end here, and so does "active" — see the note above `_myJoinIds`.
    if (_clearRefused(active && !amInRotation()) && active && !amInRotation()) { active = false; _persist(); }
    return landed;
  }

  // ── A PLAY DROPS THE ENTRY WHOSE OWN JOIN PUT IT THERE (`ddjp_758`'s follow-up, J155: C6; his words: "The song played twice
  // (C6): (a), fix it in 758. It showed in a third of the runs with no rate limit, so it is normal use") ── A declared song he
  // moves out of the top two can still play before its undeclare lands (or before the countdown sends it). The play was looked
  // for in the window only, so the song stayed in his list, was declared again and played again. Now each join this tab sends is
  // remembered by its entry (`_noteJoin`) while the room may hold that copy, and a play of the song takes the oldest record of
  // it: that entry leaves, wherever it stands; an entry he removed leaves nothing else in its place (SAFE-DROP's "that exact entry
  // actually played"). A record goes with its copy (`_settleJoins`): never more records of a song than the copies the room holds
  // or has on their way, so an undeclare, a refusal or a reset retires one, an entry no longer in the window first.
  // The copy on its way is the window's first entry of that song not already counted (the reconcile sends a song's deficit by
  // count, so with two entries of one song the join it sends is the one still lacking).
  function _noteJoin(win, v) { const e = win.find((x) => x.songKey === v && !_joins.some((r) => r.eid === x.eid)); if (e) _joins.push({ eid: e.eid, v: v }); }
  function _settleJoins(playing) {
    if (!_joins.length) return;
    const allow = _countBy(_declaredIds().concat(inFlight));
    if (playing) allow[playing] = (allow[playing] || 0) + 1;   // a play not yet absorbed: its copy just left the buffer
    const n = _countBy(_joins.map((r) => r.v));
    for (const v in n) {
      for (let extra = n[v] - (allow[v] || 0); extra > 0; extra--) {
        const inWin = {}; for (const x of _window()) inWin[x.eid] = 1;
        const rs = _joins.filter((r) => r.v === v), gone = rs.find((r) => !inWin[r.eid]) || rs[0];
        _joins.splice(_joins.indexOf(gone), 1);
      }
    }
  }

  // SAFE-DROP. When MY declared head genuinely plays (a new nowPlaying.pi, dj===me,
  // and the played songKey matches the entry currently bound to the head), drop THAT
  // entry from intent — by eid, so a duplicate or a recent repeat can't be mistaken
  // for it. When anything is uncertain, keep the song (never lose one). Returns true
  // if it dropped an entry. Before _live (history replay), it only advances _lastPi.
  function _absorbPlays() {
    const np = _nowPlaying();
    _settleJoins((np && np.dj === _me() && np.pi !== _lastPi && np.song) ? np.song.songKey : null);
    if (!np || np.dj !== _me()) return false;
    if (np.pi === _lastPi) return false;                 // already accounted for this play
    const played = np.song ? np.song.songKey : null;
    if (!_live) { _lastPi = np.pi; return false; }        // replay: track, don't drop
    let i = -1;
    // THE ENTRY WHOSE OWN JOIN WAS SENT, WHEREVER IT NOW STANDS (above); -1 when he removed it, and then nothing else leaves.
    const rec = played ? _joins.find((r) => r.v === played) : null;
    if (rec) { _joins.splice(_joins.indexOf(rec), 1); i = intent.findIndex((x) => x.eid === rec.eid); }
    // A play no join of this tab's accounts for (one sent before a reload, or by another tab of mine) is read as before:
    // Fast path: the confirmed head (intent[0] bound to the declared head) played.
    if (!rec && _boundHeadEid) {
      const bi = intent.findIndex(x => x.eid === _boundHeadEid);
      if (bi >= 0 && intent[bi].songKey === played) i = bi;
    }
    // Fallback: a play can land while our order is still settling, so the song that
    // actually played is the declared head — which may be a DIFFERENT top-CAP entry than
    // intent[0]. Drop that exact song by identity so we lose precisely what played (even
    // if it wasn't at the top), keep the other submitted song, and let the reconciler
    // refill the freed slot.
    if (!rec && i < 0 && played) {
      // The declared songs are the WINDOW's (`ddjp_716`): a held song above them was never sent.
      const win = _window();
      for (let k = 0; k < win.length; k++) {
        if (win[k].songKey === played) { i = intent.indexOf(win[k]); break; }
      }
    }
    let dropped = false;
    if (i >= 0) { intent.splice(i, 1); dropped = true; _release(played); }
    _lastPi = np.pi; _boundHeadEid = null;
    // A MOVE THE ROOM HAD NOT SHOWN, OVERTAKEN BY A PLAY OF MINE (`ddjp_753`): its first song played, it held; another, it did not.
    if (_owedMove) { if (played && played === _owedMove.keys[0]) _owedMove = null; else _moveFailed("before", played); }
    _noteSeen(np);   // accounted for: kept with the list, so a reload knows where to start reading what it missed
    return dropped;
  }

  // ── A MOVE IS OWED UNTIL THE ROOM SHOWS IT (`ddjp_753`, J155: the owner's bug 2; his words: "A reorder of My queue must never be
  // silently lost. … a reorder made just before a sleep or a tab change is either sent once the tab can act again (if it still
  // makes sense), or I see a clear note. Never dropped silently.") ── A person's move that changes the window's arrangement while
  // I am in the queue makes the window's songs, by entry, an owed order; a later edit while it is owed makes the new window the
  // owed one. It is done when the room's declared buffer begins with it, when its first song plays, or when I leave the queue.
  // When the tab can act again (`_onAuthorReady`) it is sent if it STILL MAKES SENSE — every song it orders is still mine and
  // waiting: the reconcile sends it — and otherwise it is told. A play of mine that starts any other song first tells it too
  // (`_absorbPlays`). Told: one line under My queue's add box until the person's next edit there (`moveNote`), and one log line.
  function _what(e, how) { return "the move of " + (e ? e.songKey : "a song") + " " + how; }
  function _owe(before, what) {
    _moveNote = null;   // the person's next edit clears the note
    if (!active) { _owedMove = null; return; }
    if (_topSig() === before) return;   // the window's arrangement did not change: nothing new for the room
    if (!what && !_owedMove) return;    // an add or a removal, with no move owed: not a move
    const win = _window();
    _owedMove = { eids: win.map((e) => e.eid), keys: win.map((e) => e.songKey), what: what || _owedMove.what };
  }
  function _checkOwed() {
    if (!_owedMove) return;
    if (!active) { _owedMove = null; return; }
    if (_declaredIds().slice(0, _owedMove.keys.length).join("\n") === _owedMove.keys.join("\n")) _owedMove = null;   // the room shows it
  }
  function _stillMakesSense() {
    if (!_owedMove) return true;
    const ids = {}; for (const e of intent) ids[e.eid] = 1;
    return _owedMove.eids.every((x) => ids[x]);
  }
  function _titleOf(k) {
    let held = null;
    try { held = (typeof Store !== "undefined" && Store.meta && Store.meta.peek) ? Store.meta.peek(k) : null; } catch (e) { held = null; }
    return (held && typeof held.title === "string" && held.title) ? held.title : Songs.shownAs(k);
  }
  function _moveFailed(kind, k) {
    const m = _owedMove; _owedMove = null;
    if (!m) return;
    _orderInFlight = null;
    if (kind === "before") {
      _moveNote = "Your move didn't reach the room before \u201C" + _titleOf(k) + "\u201D played.";
      _say(m.what + " did not reach the room before " + k + " played \u2014 the room had not shown its order yet; told on My queue's line");
    } else {
      _moveNote = "Your move couldn't be sent: a song in it is no longer waiting in your queue.";
      _say(m.what + " was not sent \u2014 a song it orders is no longer mine and waiting; told on My queue's line");
    }
  }
  function moveNote() { return _moveNote; }

  // ── HOW FAR THIS DEVICE'S ACCOUNT OF THE ROOM REACHES (`ddjp_752`) ── A room stamp (the server's, as a history row's `at` is —
  // stamp against stamp) and the play it belongs to: set at `resync` to the newest stamp the room's log holds, and moved by every
  // play of mine this device sees live, which always saves the list. So every play of mine after the saved stamp is one this
  // device never accounted for.
  function _noteSeen(np) {
    if (!np || typeof np.pi !== "string" || !np.pi) return;
    const at = (typeof np.startedAt === "number") ? np.startedAt : 0;
    _seen = { pi: np.pi, at: Math.max(at, _seen ? _seen.at : 0) };
    _persist();
  }
  function _seenOf(v) { return (v && typeof v.at === "number" && (v.pi === null || typeof v.pi === "string")) ? { pi: v.pi, at: v.at } : null; }

  // ── WHAT PLAYED WHILE THIS DEVICE WAS AWAY (`ddjp_752`, J155: the owner's bugs 1 and 4) ──────────────────────────────────
  // `_absorbPlays` drops a song only for a play it SEES, and a replay is not seeing one ("replay: track, don't drop"), so a tab
  // closed, reloaded, sent to the lobby or asleep while its songs played came back with them on top of My queue — and declared
  // them again: the room played them again (the rotation's last song, played over a room that had finished; a song of mine
  // playing as I reloaded, twice in a row). Now every play of mine after the marker this device saved with its list
  // (`_savedSeen`, from disk) is absorbed, oldest first, by the live path's own rule: the first entry of the window with that
  // song (never "any song with this key"), each play once (`_absorbedPis`). Read from all the room can tell: the play on now
  // (a save point carries it), the fold's own list, and song history (which pages back past the floor, but is written only as
  // the room settles) — so it is asked at `resync` and whenever song history writes (`_onHistory`); between them they cover a
  // history written during the replay and one paid at LIVE (measured: a third ask at the transition to LIVE changed nothing).
  // A list saved without the marker absorbs nothing: the old reading, once. A play no reader reaches leaves its song in place —
  // the old behaviour, never a lost song. Returns how many.
  let _absorbedPis = Object.create(null);
  function _absorbUnseen() {
    const from = _savedSeen;
    if (!from || !roomSpaceId) return 0;
    const byPi = Object.create(null), rows = [];
    const take = (r) => { if (r && typeof r.pi === "string" && typeof r.at === "number" && !byPi[r.pi]) { byPi[r.pi] = 1; rows.push(r); } };
    try { const np = _nowPlaying(); if (np && np.song) take({ pi: np.pi, songKey: np.song.songKey, dj: np.dj, at: np.startedAt }); } catch (e) {}
    try { const h = (StreamManager.getState() || {}).history; if (Array.isArray(h)) h.forEach(take); } catch (e) {}
    try { if (typeof Queue !== "undefined" && typeof Queue.recentHistory === "function") (Queue.recentHistory() || []).forEach(take); } catch (e) {}
    rows.sort((x, y) => x.at - y.at);                        // oldest first
    const me = _me();
    let n = 0;
    for (const r of rows) {
      if (r.at <= from.at || r.pi === from.pi || r.dj !== me || typeof r.songKey !== "string" || _absorbedPis[r.pi]) continue;
      _absorbedPis[r.pi] = 1;
      const e = _window().find((x) => x.songKey === r.songKey);
      if (e) { intent.splice(intent.indexOf(e), 1); _release(e.songKey); n++; }
    }
    if (n) { _say("dropped " + n + " song(s) that played while this tab was away (the room's history after its last account)"); _persist(); }
    return n;
  }
  // Song history wrote: what it now reaches may name a play of mine this device missed. Once per page; acts while a room is
  // wired and its list came with a marker.
  let _historyWired = false;
  function _onHistory() { if (roomSpaceId && _live && _savedSeen && _absorbUnseen()) _kick(); }

  // ── MAY THIS QUEUE DECIDE NOW? (`ddjp_752`) ── Only while this client may author: the one gate (`MatrixBridge.mayAuthor`, which
  // since `ddjp_752` first asks whether the tab has just slept). Not live, it is bookkeeping only, and the transition to LIVE
  // (`_onAuthorReady`) decides again from the room as it is. A transport without the question (a guard's sandbox) is not asked.
  function _mayDecide() {
    try {
      if (typeof MatrixBridge === "undefined" || typeof MatrixBridge.mayAuthor !== "function") return true;
      const fit = MatrixBridge.mayAuthor();
      return !(fit && fit.ok === false);
    } catch (e) { return true; }   // unknown is not a no, as everywhere the gate is read
  }

  // THE reconciler. Make the room's declared buffer equal intent's top CAP, minimal
  // emits: undeclare surplus copies, declare the deficit (respecting capacity), and
  // spend an `order` only when the arrangement actually differs from the natural
  // post-declare order. Count-based throughout, so duplicate songKeys are handled.
  // A PERSON'S EDIT THAT COULD NOT BE DECIDED YET IS OWED (`ddjp_752`): pressed while this client may not author (a Join during a
  // catch-up), nothing is in flight, and the fall-out reading below would turn the Join off before LIVE could decide it.
  let _owed = false;
  function _emitDiff() {
    if (!_mayDecide()) return;   // the present only (`ddjp_752`): never a decision Queue's gate would send later
    if (!_loaded) return;        // nor before the list has loaded (`ddjp_753`): decided when it lands
    _owed = false;
    _releaseHolds();
    _dropBarred();
    const wantEntries = _window();
    const wantIds = wantEntries.map(e => e.songKey);
    _settledSig = wantEntries.map((e) => e.eid + "|").join("");   // this window has had its decision (`_onChange`, `ddjp_753`)
    // 1) undeclare surplus copies I no longer want
    {
      const have = _declaredIds();
      const wc = _countBy(wantIds), hc = _countBy(have);
      for (const id in hc) {
        let surplus = hc[id] - (wc[id] || 0) - _countIn(_pendingRemovals, id);
        while (surplus-- > 0) {
          _pendingRemovals.push(id);
          Promise.resolve(Queue.undeclare(id))
            .then((r) => _follow(r, 1, () => Queue.undeclare(id),
                                 () => { _pull(_pendingRemovals, id); _notify(); }, () => _pendingRemovals.indexOf(id) >= 0,
                                 () => { _pull(_pendingRemovals, id); _notify(); }))
            .catch(() => _pull(_pendingRemovals, id));
        }
      }
    }
    // 2) declare the deficit, respecting buffer capacity
    for (const e of wantEntries) {
      const have = _declaredIds();
      const need = _countIn(wantIds, e.songKey);
      const present = _countIn(have, e.songKey) + _countIn(inFlight, e.songKey);
      if (present >= need) continue;
      if (_effectiveDeclaredCount() + inFlight.length >= _cap()) break;
      inFlight.push(e.songKey);
      _noteJoin(wantEntries, e.songKey);   // the entry this copy is (`_absorbPlays`)
      _attempts.push({ v: e.songKey, known: _myJoinIds(e.songKey) });   // which joins existed BEFORE this one
      const v = e.songKey, u = e.url;
      Promise.resolve(Queue.submitSong(v, u))
        .then((r) => _follow(r, 1, () => Queue.submitSong(v, u), (why, status, code) => _giveUpJoin(v, why, status, code), () => inFlight.indexOf(v) >= 0,
                             () => { _pull(inFlight, v); _notify(); }))
        .catch(() => _pull(inFlight, v));
    }
    // 3) pin the order only if it differs from the natural arrangement — and ONLY over
    // songs actually PRESENT IN THE BUFFER. `covered` is checked against `have` (the
    // declared/pending buffer), NOT have+inFlight: an `order` event can only reorder songs
    // that are in the buffer, so a wanted song still in flight (submitted, not yet landed)
    // must be waited on, not "ordered". Using inFlight here caused a catastrophic loop —
    // covered would be true via a stuck in-flight song while `seq` (read from the buffer)
    // could never match it, so step 3 emitted `order` forever; with a starving buffer
    // _onChange re-fired _emitDiff on every echo, flooding the room. Ordering only what's in
    // the buffer converges in one event and can never loop; songs order when they land.
    if (wantIds.length > 1) {
      const have = _declaredIds();
      const pool = _countBy(have);
      const wc = _countBy(wantIds);
      let covered = true;
      for (const id in wc) { if ((pool[id] || 0) < wc[id]) { covered = false; break; } }
      if (covered) {
        const seq = have.slice(0, wantIds.length);
        const same = seq.length === wantIds.length && seq.every((id, i) => id === wantIds[i]);
        // Its answer read too (`ddjp_716`): no answer, sent once more; a "no" (the order already in force, or I am no longer
        // in the queue) needs nothing — the next reconcile works the order out again from the room.
        // AN ORDER ON ITS WAY IS NEVER SENT TWICE (`ddjp_753`): a reconcile now follows each landing at once, so the same order
        // is remembered until the room shows it, its answer is "no", it is given up or released, or a newer one replaces it.
        // RELEASED, IT STAYS OWED (`ddjp_753`; it was let go at `ddjp_752`): a tab that may not author lets the send go, and the
        // move it carries is sent or told when the tab can act again (`_owedMove`).
        const sig = wantIds.join("\n");
        if (!same && !(_orderInFlight && _orderInFlight.sig === sig)) {
          const order = wantIds.slice();
          const mine = { keys: order, sig: sig };
          const drop = () => { if (_orderInFlight === mine) _orderInFlight = null; _notify(); };
          // REMEMBERED, AND IT CARRIES WEIGHT (`ddjp_758`): `slotState` reads a decided window "sent" only while something of it is
          // on its way, and this is the order's part of that; not remembered, the window reads "pending" once its joins have
          // landed and the bar counts down again (`mutate-753-baseline` O1).
          _orderInFlight = mine;
          Promise.resolve(Queue.reorder(order)).then((r) => _follow(r, 1, () => Queue.reorder(order), drop, () => _orderInFlight === mine, drop)).catch(drop);
        }
      }
    }
  }

  // ── EVERY SEND IS FOLLOWED TO ITS ANSWER (J65) ──────────────────────────────────────────────
  // A song was "in flight" until it appeared in my buffer, and a join that never appeared — refused
  // at the door, refused by a bot that published nothing, sent while the bot was away — stayed in
  // flight FOREVER: nothing re-sent it, and Join read "Leave" for a queue I was not in. Bot-501's
  // room went silent that way. Now each send asks the transport for its one answer:
  //   yes   -> nothing to do; the buffer shows it and `_clearLanded` releases it as before
  //   none  -> retry ONCE (harmless: a doubled song is undeclared by the reconcile)
  //   no, or none twice -> stop waiting on it, and if I am not in the rotation, Join comes back
  // A send refused BEFORE it went out (`{ ok: false }`, the client not live in time) is released at
  // once — it is the same wedge by a quieter road. The song always stays in my list.
  let _lastFailure = null;
  function lastFailure() { return _lastFailure; }
  // AN ANSWER THAT DID NOT COME, WHILE THIS CLIENT MAY NOT AUTHOR (`ddjp_752`): a tab asleep past the answer's deadline wakes to
  // "none" for a send whose answer is in its backlog. Sent again then, Queue's gate held it and sent it at LIVE — decided on the
  // world before the sleep (driven: a bot room played the song again). With `release` (My queue's own sends), it is let go
  // instead, and the transition to LIVE decides from the room as it is: landed, nothing; still wanted, declared then.
  function _follow(sent, attempt, resend, giveUp, stillWaiting, release) {
    if (sent && sent.ok === false) { if (stillWaiting()) giveUp(sent.reason || "not sent", "not-sent", sent.code || null); return; }
    if (!sent || !sent.eventId || typeof MatrixBridge.awaitAnswer !== "function") return;
    return MatrixBridge.awaitAnswer(sent.eventId).then((a) => {
      if (!a || a.status === "yes" || !stillWaiting()) return;
      if (a.status === "none" && attempt < 2) {
        if (typeof release === "function" && !_mayDecide()) { release(); return; }
        return Promise.resolve(resend()).then((r2) => _follow(r2, attempt + 1, resend, giveUp, stillWaiting, release));
      }
      giveUp(a.reason || a.status, a.status, a.code || null);   // the words for people, the code for the next step
    });
  }
  function _giveUpJoin(v, why, status, code) {
    _pull(inFlight, v);
    // ITS ATTEMPT RECORDS GO WITH IT (`ddjp_758`): left alive, the first attempt outlived its refusal, a resend put the song back
    // in flight, and `_clearRefused` then read that OLD refusal as the new send's — pulling it and turning Join off.
    _attempts = _attempts.filter((a) => a.v !== v);
    const songOnly = status === "no" && code === "service-not-allowed";   // a cause about this song, not about me
    // A REFUSAL WITH ITS CODE (`ddjp_716`): released (above), and held or let go once by what the room's check says now; then
    // the window is worked out again, so the next allowed song is sent in its place. Refused for its service while the room
    // still does not allow it (`ddjp_717`): dropped, as the window drops it.
    // HIS CONDITIONS FOR THE RESEND (`ddjp_758`, his words: "It is My queue sending a new act with a fresh position, never the
    // transport resending the refused event … And if the resend is refused too, My queue's line says so and the song goes back
    // to waiting: never stuck at "sent", never silent."). A send refused at the door is answered as one that did not land, and
    // `_follow` sends a NEW join once (`Queue.submitSong`: a fresh position and id). Refused at the door again, it goes back to
    // waiting in the list: its window is no longer decided (so its bar is not "sent"), Join stays on, nothing is sent now, and the
    // line and one log line say so; the room's next event or his next edit decides it again, and the line goes once the song is
    // decided (`_settleTwiceNote`).
    const twiceAtDoor = status === "none" && code === "backdated";
    let again = false;
    if (songOnly && !_serviceOk(v)) _dropRefused(v, code);
    else if (status === "no") again = _onRefused(v, code || null, why);
    else if (twiceAtDoor) {
      _settledSig = "";
      _moveNote = "\u201C" + _titleOf(v) + "\u201D didn't reach the room: refused twice, it waits in your queue.";
      _twiceNote = { v: v, text: _moveNote };
      _say("the room refused " + v + " twice at the door (" + (why || code) + ") \u2014 it waits in My queue; told on My queue's line");
    }
    _lastFailure = { songKey: v, reason: why || "no answer" };
    if (!again && !twiceAtDoor && active && !amInRotation() && inFlight.length === 0) {
      // OUT EXACTLY AS LEAVE TAKES ME OUT: the settle timer armed while I was in would otherwise fire
      // after this and re-send the join it just gave up on — its callback does not re-check `active`.
      // Driven: without this line a failing join went round twice (four sends, not two).
      active = false;
      if (_timer !== null) { _clock.clear(_timer); _timer = null; }
      _persist();
    }
    // Still joining after a refusal — in the queue, or refused for this song's service with another still in flight — the window
    // again, now: the next allowed song in its place. Never for any other refusal outside the queue (a rank refusal would only be
    // sent again down the list).
    // A CAUSE GONE AT THE ANSWER IS SENT ONCE MORE NOW (`ddjp_758`), in or out of the queue: its line says "sent once more", and the
    // countdown that used to send it (armed by the first send) is gone with the decided-window rule. One refused twice at the door is
    // NOT sent now: it waits, and the room's next event or his next edit decides it (above).
    // On the next tick of this file's clock (`_clock`), not inside this answer: at once for a person, and a loop could not starve the page.
    if (again) _clock.set(() => { if (active && roomSpaceId) _kick(); }, 0);
    else if (status === "no" && active && (amInRotation() || songOnly)) _kick();
    _notify();
  }

  // Bind the eid of intent[0] to the declared head when they match — this is what a
  // later play drops. Null when the head isn't (yet) confirmed as our intent[0].
  function _rebindHead() {
    const have = _declaredIds(), head = _window()[0];
    _boundHeadEid = (head && have[0] === head.songKey) ? head.eid : null;
  }

  // Fall-out: our buffer emptied and nothing is in flight and we're not in the
  // rotation — either we ran dry or a staff action removed us. Turn participation OFF
  // (re-entry is a deliberate Join) but LEAVE intent intact, so the songs survive.
  function _detectFallout() {
    if (_owed) return;   // a person's edit waits for LIVE to be decided; it is not a fall-out (`ddjp_752`)
    if (active && inFlight.length === 0 && _pendingRemovals.length === 0 && !amInRotation()) {
      active = false; _persist();
    }
  }

  // Would filling the buffer right now be URGENT — i.e. the room has nothing of mine to
  // play and I have a song to give? That's the one case the settle timer must NOT delay
  // (never starve the rotation; keep Join instant). Everything else can wait to settle.
  function _bufferStarving() { return active && _window().length > 0 && _declaredIds().length === 0; }

  // Run the full reconcile now (declare/undeclare/order to match intent's top two).
  function _reconcileNow() {
    if (_timer !== null) { _clock.clear(_timer); _timer = null; }
    if (_reconciling) return;
    _reconciling = true;
    try { if (active) _emitDiff(); _rebindHead(); _detectFallout(); }
    finally { _reconciling = false; }
  }

  // Identity of the top-CAP window, by eid in order. Adding / removing / reordering
  // entries BELOW the window leaves this string unchanged, so such an edit must not
  // restart the settle countdown; a change to a top-CAP slot does.
  function _topSig() {
    let s = "";
    for (const e of _window()) s += e.eid + "|";
    return s;
  }

  // Debounce: after the last TOP-CAP edit, wait DEBOUNCE_MS then reconcile ONCE. A
  // below-CAP edit (add/remove/reorder outside the top two) leaves the top-CAP identity
  // unchanged and must NOT restart a countdown already in flight — otherwise queuing a
  // song at the bottom would visibly reset the plays-next slot's progress bar. No-op
  // when inactive. (We always schedule on a real top-CAP change even if it looks
  // already-settled: shrinking intent leaves a SURPLUS the settle must undeclare, which
  // a "nothing pending" shortcut would miss — the emit is what falls you out.)
  function _scheduleReconcile() {
    if (!active) {
      if (_timer !== null) { _clock.clear(_timer); _timer = null; }
      _lastTopSig = _topSig();
      return;
    }
    const sig = _topSig();
    // A WINDOW ALREADY DECIDED NEVER COUNTS DOWN AGAIN (`ddjp_758`): the countdown batches the PERSON's edits, and this window has
    // had its decision. Whatever it still needs — the rest of its sends as the room answers, a refused song's one resend — is
    // decided now. A room event, a landing or a refusal's answer used to arm a fresh 5 s countdown here, and the bar ran again.
    // Dominated by `_onChange`'s landed branch for a landing, which it covers; both stay (`mutate-758-baseline` L1, both off: red).
    if (_timer === null && _settledSig && sig === _settledSig) {
      if (_reconciling) return;
      _reconciling = true;
      try { _emitDiff(); _rebindHead(); _detectFallout(); _checkOwed(); } finally { _reconciling = false; }
      return;
    }
    // Same top-CAP window as the running timer → leave its countdown alone.
    if (_timer !== null && sig === _lastTopSig) return;
    if (_timer !== null) { _clock.clear(_timer); _timer = null; }
    _lastTopSig = sig;
    // A HIDDEN PAGE SETTLES AT ONCE (`ddjp_717`; the owner: "it needs to declare songs as these changes happen as if the user
    // was looking at the pannel, so no weird background behavior for it"): the settle is a timer, and a hidden, silent tab's
    // timers may be woken only once a minute — so while the page is hidden there is no wait. The callers notify after.
    if (_hidden()) {
      if (_reconciling) return;
      _reconciling = true;
      try { _emitDiff(); _rebindHead(); _detectFallout(); } finally { _reconciling = false; }
      return;
    }
    _timer = _clock.set(() => {
      _timer = null;
      if (_reconciling) return;
      _reconciling = true;
      try { _emitDiff(); _rebindHead(); _detectFallout(); } finally { _reconciling = false; }
      _notify();
    }, DEBOUNCE_MS);
  }

  function _hidden() {
    try { return typeof document !== "undefined" && !!document && document.visibilityState === "hidden"; }
    catch (e) { return false; }
  }

  // Stream-driven change (an event landed). Always reconcile bookkeeping; then, guarded,
  // absorb a play and rebind/detect-fallout. A play's slot-2 REFILL is debounced (the new
  // song counts down) — except when the buffer is starving, which fills immediately.
  // WHAT A SETTLE LEFT TO DO GOES WHEN THE ROOM ANSWERS (`ddjp_753`, J155: the owner's bug 3, "Sometimes, even after submit, the
  // view is slow to show the change"). A move from below the window to the top takes two steps: the undeclare and the join, then
  // the order over the songs the room holds (only those: the loop step 3 warns of). The order waited for the join to land, and
  // the landing started a SECOND 5 s countdown — the bar counted down twice and the room showed the move about 10 s after the
  // press (14 s in a bot room), and a play, a sleep or a tab change in that second gap lost it. So when a send of mine lands for
  // the window the last reconcile decided (`_settledSig`), the rest is decided at once. A new window still counts down: a
  // person's edit, and a play's refill ("the new song counts down").
  function _onChange() {
    const landed = _clearLanded();
    if (_reconciling) return;         // a re-entrant landing during our own reconcile — bookkeeping only, no re-render (the outer call notifies once at the end; avoids a flash storm)
    _reconciling = true;
    let changed = false;
    try {
      changed = _absorbPlays();       // may shrink intent (a genuine play)
      if (_dropBarred()) changed = true;   // a song the room no longer allows, reaching the window, goes now (`ddjp_717`)
      if (_bufferStarving()) _emitDiff();   // urgent: never leave the room with nothing to play
      _rebindHead();
      _detectFallout();
      _checkOwed();
    } finally { _reconciling = false; }
    if (changed) _persist();          // only a play mutated intent — persist that
    // DOMINATED SINCE `ddjp_758`, AND KEPT: `_scheduleReconcile`'s decided-window rule decides this window at once too, so either
    // alone holds "one settle"; with both off `check-move-reaches-room` M1 goes red (`mutate-758-baseline` L1). Not dead code.
    if (landed && active && _timer === null && _settledSig && _topSig() === _settledSig) {
      _reconciling = true;            // the settled window's remainder, now
      try { _emitDiff(); _rebindHead(); _detectFallout(); _checkOwed(); } finally { _reconciling = false; }
    } else _scheduleReconcile();      // settle the non-urgent remainder (slot-2 refill, etc.)
    _settleTwiceNote();
    _notify();
  }
  // THE "REFUSED TWICE" LINE GOES WHEN ITS SONG IS DECIDED (`ddjp_758`): it says the song waits in his queue, so it may not
  // outlive the waiting — once the room holds the song (the room's next event or his edit sent it again and it landed) or it
  // has left his list (dropped, played), whatever decided it. Only that line: a move's note in its place is left alone, and his
  // next edit clears any line as before (`_owe`). Asked at every room change, after the plays are absorbed.
  function _settleTwiceNote() {
    if (!_twiceNote) return;
    const v = _twiceNote.v;
    if (_moveNote !== _twiceNote.text) { _twiceNote = null; return; }   // already replaced or cleared
    if (_declaredIds().indexOf(v) >= 0 || !intent.some((e) => e.songKey === v)) { _moveNote = null; _twiceNote = null; }
  }

  // A local intent edit (add/remove/reorder/join). Fill immediately only if that would
  // otherwise starve the room; otherwise start the settle timer so rapid edits batch.
  function _kick() {
    if (_reconciling) return;
    if (!_mayDecide() || !_loaded) _owed = true;   // decided at LIVE (`_onAuthorReady`) or at the load, not read as a fall-out meanwhile
    _reconciling = true;
    try { _dropBarred(); if (_bufferStarving()) _emitDiff(); _rebindHead(); _detectFallout(); }
    finally { _reconciling = false; }
    _scheduleReconcile();
    _notify();
  }

  // A moderator struck ONE of my declared songs (ddjp.dj.strike { x, v }). Only my own
  // struck songs matter here — a strike on another DJ leaves my buffer untouched (the room
  // queue repaints via Queue, not us). Semantics, mirroring the reducer and undeclare:
  //   • The struck song leaves MY intent too (a targeted SAFE-DROP, exactly like ✕'ing it
  //     myself — so it does NOT bounce back on the next reconcile). No-op if it isn't mine.
  //   • If that emptied my buffer I've fallen OUT of the rotation (the reducer removed me):
  //     honor it (active off, no auto-rejoin), the SAME hard fall-out as undeclare.
  //   • Otherwise I kept ≥1 song, so reconcile IMMEDIATELY to declare my next queued song
  //     into the freed slot — a fresh 2nd song, never waiting the settle timer (never-starve).
  // Purely client-local: the reducer already removed the song from the room; "resubmit" is
  // just my client re-declaring my own next intent song.
  function _onStrike(e) {
    const c = (e && e.content) || {};
    if (c.x !== _me()) return;                 // not my queue — ignore
    if (_reconciling) return;                  // never re-enter mid-reconcile
    if (typeof c.v === "string" && c.v) {
      const i = intent.findIndex(s => s.songKey === c.v);
      if (i >= 0) { intent.splice(i, 1); _release(c.v); _persist(); }   // the struck song leaves my queue
    }
    _clearLanded();
    _detectFallout();                          // emptied buffer -> fall out, no auto-rejoin
    if (active) _reconcileNow();               // still in -> instant fresh-song refill
    _notify();
  }

  // A moderator removed ME (ddjp.dj.remove with x === me) or cleared the whole rotation
  // (ddjp.dj.reset). Either way I've been evicted: FALL OUT — stop participating, with NO
  // auto-rejoin — and keep my intent (SAFE-DROP; the personal queue is never truth). I show
  // the "offer to join" state and re-enter only with a deliberate Join, exactly like a
  // voluntary leave. A remove of someone ELSE leaves my queue untouched. Mirrors
  // leaveRoomQueue (active off + timer cleared) so the generic reconcile can't re-declare me.
  function _onEvict(e) {
    const isReset = !!(e && e.type === "ddjp.dj.reset");
    const removedMe = !!(e && e.type === "ddjp.dj.remove" && e.content && e.content.x === _me());
    if (!isReset && !removedMe) return;               // a remove of someone else — not my queue
    if (_timer !== null) { _clock.clear(_timer); _timer = null; }
    inFlight = []; _pendingRemovals = []; _boundHeadEid = null;   // drop optimistic state so a late echo can't re-add me
    _joins = [];
    _orderInFlight = null; _owedMove = null;          // out of the queue: no order is owed (`ddjp_753`)
    _lastDeclared = _countBy(_declaredIds());         // resync count bookkeeping to the now-empty buffer
    _evicted = true;                                  // block the on-the-decks auto-rejoin until a deliberate Join
    if (active) { active = false; _persist(); }
    _notify();
  }

  // ── WHAT IS SAVED (`ddjp_753`, J155; the owner's correction, his words: "it saves nothing before its list has loaded, and a
  // save with fewer songs is allowed only for songs I deliberately removed or that already played") ── Before the load answers,
  // the list on disk is unknown, so nothing is written (it is owed, and written when the load lands): an opening's `resync` used to
  // save an empty list over a load still on its way, and the list was lost in memory and on disk. After it, a save that would
  // hold fewer copies of a song than the list as last loaded or saved (`_base`) is made only when each missing copy left by a
  // removal (✕, Clear my queue), a play (seen, or one this device missed: `_absorbUnseen`), or the room's own rule that this file
  // already treats as one (a strike, as ✕; a song whose service the room does not allow, `ddjp_717`); any other loss is not saved,
  // and the log says so once.
  function _release(k) { _released[k] = (_released[k] || 0) + 1; }
  function _lostUnaccounted() {
    if (!_base) return [];
    const cur = _countBy(intent.map((e) => e.songKey)), out = [];
    for (const k in _base) if (_base[k] - (cur[k] || 0) - (_released[k] || 0) > 0) out.push(k);
    return out;
  }
  function _persist() {
    if (!roomSpaceId) return;
    if (!_loaded) { _saveOwed = true; return; }
    const lost = _lostUnaccounted();
    if (lost.length) {
      if (!_lossSaid) _say("not saved \u2014 it would lose " + lost.join(", ") + ", neither removed nor played; the list as saved is kept");
      _lossSaid = true;
      return;
    }
    Store.queue.persist(roomSpaceId, { intent: intent, active: active, seen: _seen });
    _base = _countBy(intent.map((e) => e.songKey)); _released = {}; _lossSaid = false;
  }
  function _notify() {
    const snap = { items: intent.slice(), active: active };
    for (const fn of _listeners) { try { fn(snap); } catch (e) {} }
  }
  function onChange(fn) { if (fn && !_listeners.includes(fn)) _listeners.push(fn); }

  function _cleanup() { for (const s of _subs) StreamManager.off(s[0], s[1]); _subs.length = 0; }

  let _authorReadyWired = false;
  // AT THE TRANSITION TO LIVE THE WHOLE QUEUE IS DECIDED, from the room as it is now (`ddjp_752`): nothing was decided while
  // this client could not author (`_mayDecide`), so what an opening's `resync`, a catch-up or a wake left undecided is decided
  // here — at the moment the old code's held sends went out, but on the present.
  // A MOVE OWED ACROSS IT (`ddjp_753`) is sent by that reconcile if it still makes sense, and told otherwise. A list still not
  // loaded by then says so once: nothing is saved or decided until it lands.
  function _onAuthorReady() {
    if (!roomSpaceId) return;
    if (!_loaded && !_loadLateSaid) { _loadLateSaid = true; _say("its saved list has not loaded yet \u2014 nothing is saved or decided until it lands"); }
    _onChange();
    if (_owedMove && !_stillMakesSense()) { _moveFailed("gone"); _notify(); }
    if (active) { _reconcileNow(); _notify(); }
  }
  function init(spaceId) {
    _cleanup();
    for (const k of Object.keys(_held)) delete _held[k];       // a room's refusals are that room's (`ddjp_716`)
    for (const k of Object.keys(_retried)) delete _retried[k];
    roomSpaceId = spaceId;
    intent = []; active = false; _evicted = false; _owed = false;
    inFlight = []; _pendingRemovals = []; _reconciling = false;
    _joins = [];
    _live = false; _lastPi = null; _boundHeadEid = null; _lastDeclared = {};
    _seen = null; _savedSeen = null; _absorbedPis = Object.create(null);
    _lastTopSig = ""; _settledSig = ""; _orderInFlight = null; _owedMove = null; _moveNote = null; _twiceNote = null;
    _loaded = false; _saveOwed = false; _resyncOwed = false; _joinedEarly = null; _loadLateSaid = false;
    _base = null; _released = {}; _lossSaid = false;
    if (_timer !== null) { _clock.clear(_timer); _timer = null; }
    const gen = ++_loadGen;
    // Hydrate the saved list asynchronously, for the current room only. A list saved in another shape (the `{ stack }` of long
    // ago) is not read: it is skipped and the log says so once, as for any song saved before keys (`ddjp_707`).
    // IT IS NEVER OVERWRITTEN, AND IT OVERWRITES NOTHING (`ddjp_753`): until it lands nothing is saved or decided (`_loaded`), so
    // a late load is never saved over; a song added before it lands is kept and goes after the loaded list (it used to be the
    // only song left, saved over the list). A failed load counts as nothing saved.
    Promise.resolve(Store.queue.load(spaceId)).then((saved) => { if (gen === _loadGen && roomSpaceId) _onLoaded(saved); },
      () => { if (gen === _loadGen && roomSpaceId) _onLoaded(null); }).catch(() => {});
    const handler = () => _onChange();
    for (const t of DJ_TYPES) { StreamManager.on(t, handler); _subs.push([t, handler]); }
    // AND WHEN THIS CLIENT BECOMES ABLE TO SPEAK. Queue.submitSong refuses while the client is
    // still catching up — correctly, since a send then carries a position below the room's head.
    // But the reconcile above is woken only by INCOMING dj.* events, so in a quiet room a song
    // refused during catch-up would wait for somebody else to act. Reconciling on the transition to
    // live is what makes the refusal a deferral rather than a drop.
    // ONCE PER PAGE (J83): a fresh handler per room entry piled up one live-listener per room visited, each reconciling
    // whatever room was open when the client next went live. One stable listener, which acts only while a room is wired.
    if (!_authorReadyWired) {
      try { if (MatrixBridge.onAuthorReady) { MatrixBridge.onAuthorReady(_onAuthorReady); _authorReadyWired = true; } } catch (e) {}
    }
    if (!_historyWired) { try { if (typeof Queue !== "undefined" && Queue.onHistoryChange) { Queue.onHistoryChange(_onHistory); _historyWired = true; } } catch (e) {} }
    // Strike gets its OWN handler (not the generic _onChange): a strike on my song must
    // drop it from my intent and instantly refill, which the plain reconcile won't do.
    StreamManager.on("ddjp.dj.strike", _onStrike); _subs.push(["ddjp.dj.strike", _onStrike]);
    // Evictions (a mod removing me, or a reset) fall me out cleanly instead of auto-rejoining.
    StreamManager.on("ddjp.dj.remove", _onEvict); _subs.push(["ddjp.dj.remove", _onEvict]);
    StreamManager.on("ddjp.dj.reset", _onEvict); _subs.push(["ddjp.dj.reset", _onEvict]);
    // Don't reconcile here: init runs pre-replay with an empty rotation. resync() reads membership once replay is done, and
    // the transition to LIVE decides (`_onAuthorReady`, `ddjp_752`): nothing is decided before it.
    _notify();
  }

  // THE LOAD LANDS (`ddjp_753`): the list as saved, then anything added before it; the saved Join state unless the person pressed
  // Join or Leave meanwhile. What waited on it goes now: the opening's resync if it already asked, else a save owed by an edit.
  function _onLoaded(saved) {
    let list = [];
    if (saved && Array.isArray(saved.intent)) {
      list = _songsOnly(saved.intent).map(e => ({ eid: e.eid || _eid(), songKey: e.songKey, url: e.url, title: e.title || Songs.shownAs(e.songKey) }));
      if (_joinedEarly === null) active = !!saved.active;
      _savedSeen = _seenOf(saved.seen);   // a list saved without it (before `ddjp_752`) reads as before and absorbs nothing
    } else if (saved) {
      try { Store.noteOldSongs("My queue"); } catch (e) {}
    }
    const early = intent;
    intent = list.concat(early);
    _loaded = true;
    _base = _countBy(list.map((e) => e.songKey)); _released = {};
    if (_resyncOwed) { _resyncOwed = false; resync(); return; }   // it saves, decides and notifies
    if (_saveOwed || early.length) { _saveOwed = false; _persist(); }
    _notify();
  }

  // Called by room.js once history replay is complete. Trust the derived rotation now:
  // resume participation iff we're actually in it, sync the play cursor so the current
  // song isn't mistaken for a fresh play, go _live, and reconcile.
  // BEFORE THE LIST HAS LOADED IT WAITS (`ddjp_753`) and runs when the load lands, on the room as it is then: its save would have
  // written an empty list over the one on its way, and its reconcile would have undeclared every song of mine.
  function resync() {
    if (!_loaded) { _resyncOwed = true; return; }
    inFlight = []; _pendingRemovals = []; _reconciling = false;
    _joins = [];
    if (_timer !== null) { _clock.clear(_timer); _timer = null; }
    _lastTopSig = ""; _settledSig = ""; _orderInFlight = null;
    _lastDeclared = _countBy(_declaredIds());
    active = amInRotation() || _joinedEarly === true;   // a Join pressed before a late load stands (`ddjp_753`)
    _joinedEarly = null;
    const np = _nowPlaying(); _lastPi = np ? np.pi : null;
    // WHAT PLAYED WHILE THIS DEVICE WAS AWAY leaves the list first (`ddjp_752`), and its account then reaches the present: the
    // newest stamp the room's log holds, and the play on now.
    _absorbUnseen();
    { let at = _savedSeen ? _savedSeen.at : 0;
      try { for (const e of (StreamManager.getLog() || [])) if (e && typeof e.ts === "number" && e.ts > at) at = e.ts; } catch (e) {}
      _seen = (at > 0 || np) ? { pi: (np && np.pi) || (_savedSeen ? _savedSeen.pi : null), at: at } : _savedSeen; }
    _live = true;
    _persist();
    _reconciling = true;
    try { if (active) _emitDiff(); _rebindHead(); } finally { _reconciling = false; }
    _notify();
  }

  function destroy() {
    _cleanup(); roomSpaceId = null;
    if (_timer !== null) { _clock.clear(_timer); _timer = null; }
    _lastTopSig = "";
    intent = []; inFlight = []; _pendingRemovals = []; _joins = [];
    _reconciling = false; _live = false; _lastPi = null; _boundHeadEid = null; _lastDeclared = {}; active = false; _evicted = false;
    _seen = null; _savedSeen = null; _absorbedPis = Object.create(null);
    _settledSig = ""; _orderInFlight = null; _owedMove = null; _moveNote = null; _twiceNote = null;
    _loaded = false; _saveOwed = false; _resyncOwed = false; _joinedEarly = null; _base = null; _released = {};
  }

  // Test hook: swap in a deterministic clock so the settle timer can be fast-forwarded.
  function setClock(c) { if (c && typeof c.set === "function" && typeof c.clear === "function") _clock = c; }

  // --- user actions ---
  // ── THE ROOM'S REPLAY COOLDOWN, ENFORCED AT THE ONE DOOR EVERY ADD GOES THROUGH ──────────────
  // Typing a link, cloning one song from a playlist and "add all" ALL arrive here — `Playlists`
  // reaches the queue only by handing `add` a canonical watch URL, which is its own stated
  // submit-path invariant. So one refusal covers every route, and a new route inherits it.
  //
  // THIS IS PREVENTION, NEVER THE RULE. It answers "is this blocked RIGHT NOW", not "will it still
  // be blocked when your turn comes" — a song fifty-nine minutes into an hour-long cooldown passes
  // here and is skipped a minute later. That is inherent rather than a defect: nothing can know
  // when a queued song will reach the front. The bot is the enforcement; this only stops the adds
  // that are already doomed.
  //
  // AND IT NEVER BLOCKS ON IGNORANCE. `Room.canQueue` answers `known: false` when this client's
  // play-log does not reach back a full cooldown, and a `known: false` is not a refusal — see the
  // reasoning on `playedWithin`.
  // Held by `check-repeat-cooldown` PART F, which drives the refusal through the real `UserQueue`
  // with `Room` stubbed at the seam — including that an unparseable link never reaches the reader,
  // and that the pre-existing refusals kept the sentence today's two panels render.
  function _repeatGate(songKey) {
    try {
      if (typeof Room === "undefined" || typeof Room.canQueue !== "function") return null;
      const v = Room.canQueue(songKey);
      if (v && v.ok === false) {
        return { ok: false, code: v.code, reason: v.reason, detail: v.detail, songKey: songKey };
      }
    } catch (e) { /* an unreadable room never blocks an add */ }
    return null;
  }

  function add(url) {
    const id = _extractSongKey(url);
    // A refusal says why in the words the song table gives (`Songs.readLink`, `ddjp_709`): a short link, a set and a link too
    // long for the room each by name; anything else, a bare id among them, "not a song link" (`bad-link`) as it always was.
    if (!id) { const why = Songs.readLink(url); return { ok: false, code: why.code || "bad-link", reason: why.reason || "not a song link" }; }
    // Fill, then refuse — a full queue rejects new songs and keeps everything it has.
    // A service this room does not allow now is refused here, by its own name (`ddjp_716`).
    const off = _serviceRefusal(id);
    if (off) return off;
    if (intent.length >= QUEUE_MAX) return { ok: false, code: "queue-full", reason: "queue is full (" + QUEUE_MAX + " max)" };
    const blocked = _repeatGate(id);
    if (blocked) return blocked;
    // Duplicates are allowed now (each is its own entry with its own eid).
    const before = _topSig();
    intent.push({ eid: _eid(), songKey: id, url: url, title: Songs.shownAs(id) });
    _owe(before, null);   // an edit: it clears a move's note, and a move still owed takes the new window (`ddjp_753`)
    // Auto-rejoin: if participation went off but MY song is the one currently playing,
    // adding puts us back in (as if Join were pressed) — local flag only. BUT if a mod
    // removed me (or reset the room), suppress it: an eviction requires a deliberate Join,
    // even mid-song. _evicted clears the instant I press Join.
    if (!active && !_evicted && _amNowPlaying()) active = true;
    _persist(); _kick();
    return { ok: true, songKey: id };
  }

  // All movement/remove are pure-local reorders of intent by ABSOLUTE index, then a
  // reconcile. Crossing into or out of the top-CAP window simply changes what's wanted.
  // A move that changes the window's arrangement is owed until the room shows it (`_owe`, `ddjp_753`).
  function removeAt(i) { if (i >= 0 && i < intent.length) { const before = _topSig(); _release(intent[i].songKey); intent.splice(i, 1); _owe(before, null); _persist(); _kick(); } }
  function moveUp(i) { if (i > 0 && i < intent.length) { const before = _topSig(), t = intent[i]; intent[i] = intent[i - 1]; intent[i - 1] = t; _owe(before, _what(t, "up")); _persist(); _kick(); } }
  function moveDown(i) { if (i >= 0 && i < intent.length - 1) { const before = _topSig(), t = intent[i]; intent[i] = intent[i + 1]; intent[i + 1] = t; _owe(before, _what(t, "down")); _persist(); _kick(); } }
  function moveToTop(i) { if (i > 0 && i < intent.length) { const before = _topSig(), s = intent.splice(i, 1)[0]; intent.unshift(s); _owe(before, _what(s, "to the top")); _persist(); _kick(); } }
  function moveToBottom(i) { if (i >= 0 && i < intent.length - 1) { const before = _topSig(), s = intent.splice(i, 1)[0]; intent.push(s); _owe(before, _what(s, "to the bottom")); _persist(); _kick(); } }

  function joinRoomQueue() { _evicted = false; active = true; if (!_loaded) _joinedEarly = true; _persist(); _kick(); }
  async function leaveRoomQueue() {
    active = false; _owed = false; _owedMove = null; _orderInFlight = null;   // leaving: no move is owed (`ddjp_753`)
    if (!_loaded) _joinedEarly = false;
    if (_timer !== null) { _clock.clear(_timer); _timer = null; }
    _persist(); _notify();                       // intent is kept — leaving never loses songs
    try {
      const r = await Queue.leave();
      // A LEAVE THAT NEVER LANDS leaves my song playing while I am gone, so it is retried once (J65).
      await _follow(r, 1, () => Queue.leave(), (why) => { _lastFailure = { songKey: null, reason: why || "leave not confirmed" }; _notify(); },
                    () => amInRotation());
    } catch (e) { Logger.warn("UserQueue: leave failed: " + e.message); }
  }
  // Empty the WHOLE list in one go (the "Clear my queue" button, behind a confirm in
  // the UI). A deliberate wipe: reconcile IMMEDIATELY (don't sit on the settle timer)
  // so everything undeclares and we fall out at once. Intent is the only thing cleared.
  function clearQueue() { for (const e of intent) _release(e.songKey); intent = []; _owedMove = null; _moveNote = null; _twiceNote = null; _persist(); _reconcileNow(); _notify(); }

  // --- reads for the UI ---
  function items() { return intent.slice(); }                 // the whole list [{ eid, songKey, url, title }]
  function list() { return intent.slice(_cap()); }            // compat: entries below the declared window
  function isActive() { return active; }
  function count() { return intent.length; }
  // Songs not currently confirmed-declared (drives the Join button's "have something to play").
  function stackCount() {
    const have = _declaredIds().slice(); let declaredHere = 0;
    for (const e of _window()) {
      const j = have.indexOf(e.songKey);
      if (j >= 0) { have.splice(j, 1); declaredHere++; }
    }
    return intent.length - declaredHere;
  }
  // The commit-bar state for row i (top CAP only). POSITION-based (see below): 'green' only
  // when the room's declared buffer holds this song at this slot; otherwise 'sent' while its
  // declare is in flight, else 'pending'.
  function slotState(i) {
    if (i < 0 || i >= intent.length) return null;
    const due = [];
    const w = _walk((e) => due.push(e)).indexOf(intent[i]);   // its slot among the songs that are declared
    // NOT ALLOWED IN THIS ROOM NOW, NOT DECLARED (`ddjp_716`; `ddjp_717`, the owner's): "not-allowed" — ringed on screen until
    // its turn comes, when it is dropped. A song declared or on its way is never ringed, whatever the room allows now: it plays.
    // One whose turn has come (in the queue, at the window) is being dropped, so it is not ringed either.
    if (w < 0) {
      const k = intent[i].songKey;
      if (_serviceOk(k) || _declaredIds().indexOf(k) >= 0 || inFlight.indexOf(k) >= 0 || (active && due.indexOf(intent[i]) >= 0)) return null;
      return "not-allowed";
    }
    i = w;
    const dec = _declaredIds();          // the room's declared buffer, IN ORDER
    const vid = intent[intent.indexOf(_window()[w])].songKey;   // the song at that slot
    // Committed AT THIS POSITION: the room holds this exact song at this slot. Position
    // matters — a song that's declared but at the wrong slot (a reorder still in flight)
    // is NOT green; its bar loads until the order lands. This is what makes moving a
    // submitted song show loading at its new position instead of staying green.
    if (dec[i] === vid) return "green";
    // Not (yet) committed here: submitted-but-not-landed shows 'sent' (solid); otherwise
    // 'pending' (the animated loading bar) — covers both a fresh declare and a pending
    // reorder of an already-declared song.
    // AN ORDER ON ITS WAY IS SENT TOO (`ddjp_753`): the songs it names at their places read "sent", so nothing counts down
    // again after the press and nothing is green before the room holds it.
    if (inFlight.indexOf(vid) >= 0) return "sent";
    // DOMINATED SINCE `ddjp_758` by the decided-window reading below (an order goes out of a decided window), AND KEPT: either alone
    // holds "the bar counts down once"; with both off M1 goes red (`mutate-758-baseline` L2). Not dead code.
    if (_orderInFlight && _orderInFlight.keys[i] === vid) return "sent";
    // A WINDOW ALREADY DECIDED IS SENT (`ddjp_758`): no countdown runs, its decision is made and the rest goes as the room answers
    // (an undeclare ahead of it still on its way, a join the order waits for). Read "pending" here, it counted down a second time.
    // Dominated by the order-in-flight line above for an order on its way; both stay (`mutate-758-baseline` L2, both off: red).
    if (_timer === null && _settledSig && _settledSig === _topSig() && (inFlight.length || _pendingRemovals.length || _orderInFlight)) return "sent";
    return "pending";
  }
  return { lastFailure,
    init, destroy, onChange, resync, setClock,
    add, removeAt, moveUp, moveDown, moveToTop, moveToBottom,
    joinRoomQueue, leaveRoomQueue, clearQueue,
    items, list, isActive, count, stackCount, declared, slotState, moveNote
  };
})();
