// File-067  My queue
// Job:      keeps your own list of songs on this device, and gives its first songs to the room
// Rules:    Rule-128  A song is one text: its service and its ID
//           Rule-045  A song leaves My queue for four reasons only
//           Rule-075  Only a tab that is up to date may send
//           Rule-110  Sign in, load, and only then save
// Lessons:  -
// History:  -

// --- Block-401  What it remembers
// intent is your list. The room holds only the first songs of it, now two. The "window" is those first songs.
const UserQueue = (() => {
  // The room says how many. We cannot tell? Then 0, so nothing is sent, and never a number of our own.
  function _cap() {
    let n = null;
    try { n = (typeof MiddleLayer !== "undefined") ? MiddleLayer.queueLimit() : null; } catch (e) { n = null; }
    return (Number.isSafeInteger(n) && n > 0) ? n : 0;
  }
  const QUEUE_MAX = 5000;

  let roomSpaceId = null;
  let _loadGen = 0;
  let intent = [];   // [{ eid, songKey, url, title }]
  let active = false;   // you pressed Join
  let _pressed = false;   // you pressed Join, and the room does not know it yet
  let _evicted = false;   // a moderator took you out, so only Join brings you back
  let inFlight = [];   // sent to the room, and not seen there yet
  let _pendingRemovals = [];   // taken back, and not gone there yet
  let _reconciling = false;
  let _live = false;   // false while the past of the room is read
  let _lastPi = null;   // the last playing we dealt with
  let _seen = null;   // how far we followed the room: { pi, at }, saved with the list
  let _savedSeen = null;   // the same, as it was saved last time
  let _boundHeadEid = null;   // the entry that is first in the room now
  let _joins = [];   // which entry each sent song was: { eid, v }
  let _lastDeclared = {};   // song -> how many the room held when we last looked
  const DEBOUNCE_MS = 5000;   // wait this long after your last change, then send once
  let _timer = null;
  let _lastTopSig = "";   // the window that the timer runs for
  let _settledSig = "";   // the window we already decided about
  let _orderInFlight = null;   // an order we sent and do not see yet: { keys, sig }
  let _owedMove = null;   // a move that the room does not show yet: { eids, keys, what }
  let _moveNote = null;   // the line under the box when a move failed
  let _twiceNote = null;
  let _loaded = false;
  let _noSave = false;   // the saved list could not be read, so nothing may be written over it
  let _saveOwed = false;   // someone wanted to save before the list was loaded
  let _resyncOwed = false;
  let _joinedEarly = null;   // Join (true) or Leave (false), pressed before the list was loaded
  let _loadLateSaid = false;
  let _base = null;   // song -> how many when we last loaded or saved
  let _released = {};   // song -> how many went away for a good reason since then
  let _lossSaid = false;
  let _clock = { set: (fn, ms) => setTimeout(fn, ms), clear: (id) => clearTimeout(id) };   // tests put their own clock here
  let _seq = 0;
  const _listeners = [];

  function _eid() { return "e" + Date.now().toString(36) + "_" + (++_seq); }

  // Strike, remove and reset are not here: they need more than "look again". Settings are, because they say which
  // music
  // services are allowed.
  const DJ_TYPES = [
    "ddjp.dj.join", "ddjp.dj.declare", "ddjp.dj.leave", "ddjp.dj.play",
    "ddjp.dj.skip", "ddjp.media.skip", "ddjp.dj.move", "ddjp.dj.order",
    "ddjp.dj.undeclare",
    "ddjp.room.settings"
  ];

  function _extractSongKey(url) { return Songs.fromLink(url); }
  function _songsOnly(list) {
    const kept = list.filter((e) => e && Songs.isKey(e.songKey));
    if (kept.length !== list.length) { try { Store.noteOldSongs("My queue"); } catch (e) {} }
    return kept;
  }

  function _me() { return MiddleLayer.me(); }
  function _rotEntry() { const s = MiddleLayer.roomState(); return s ? (s.rotation || []).find(r => r.user === _me()) : undefined; }
  function _declaredIds() { const e = _rotEntry(); return e ? e.pending.map(p => p.songKey) : []; }
  function declared() { const e = _rotEntry(); return e ? e.pending.slice() : []; }
  function amInRotation() { return !!_rotEntry(); }
  function _nowPlaying() { const s = MiddleLayer.roomState(); return s ? s.nowPlaying : null; }
  function _amNowPlaying() { const np = _nowPlaying(); return !!(np && np.dj === _me()); }

  function _countIn(arr, id) { let n = 0; for (const x of arr) if (x === id) n++; return n; }
  function _countBy(arr) { const m = {}; for (const x of arr) m[x] = (m[x] || 0) + 1; return m; }
  function _pull(arr, id) { const i = arr.indexOf(id); if (i >= 0) arr.splice(i, 1); }

  // --- Block-402  Which songs to offer
  // The first songs of the list that may be sent. Songs that the room holds already always count, also when their
  // service
  // is not allowed any more: those still play.
  function _serviceOk(songKey) {
    try { return typeof MiddleLayer === "undefined" || MiddleLayer.serviceAllowed(songKey) !== false; }
    catch (e) { return true; }
  }
  function _serviceRefusal(songKey) {
    if (_serviceOk(songKey)) return null;
    let name = null, svc = null;
    try { svc = Songs.serviceOf(songKey); const row = Songs.services().find((x) => x.short === svc); name = row ? row.name : null; } catch (e) {}
    return { ok: false, code: "service-not-allowed", reason: (name || "Those") + " songs aren't allowed in this room.", service: svc, songKey: songKey };
  }
  const _held = Object.create(null);   // songs that were refused and wait: song -> { code, sig }
  const _retried = Object.create(null);   // songs that got one more try after a refusal
  function _roomSig() {
    try {
      const st = MiddleLayer.roomState() || {}, set = st.settings || {};
      return JSON.stringify([set.songServices || null, set.minDjRank || null, (st.nowPlaying && st.nowPlaying.pi) || null, _declaredIds(), amInRotation()]);
    } catch (e) { return ""; }
  }
  // true or false: the reason is still there, or not. null: we cannot tell.
  function _causeHolds(code, v) {
    if (code === "service-not-allowed") return !_serviceOk(v);
    if (code === "queue-full" || code === "queue-unchanged") return _effectiveDeclaredCount() + inFlight.length >= _cap();
    return null;
  }
  function _onRefused(v, code, why) {
    const holds = _causeHolds(code, v);
    const again = holds === false && _retried[v] !== code;
    _say("the room refused " + v + " \u2014 " + (code || why || "no reason given") + (again ? "; sent once more, the room changed since" : "; not sent again until the room changes"));
    if (again) { _retried[v] = code; delete _held[v]; return true; }
    _held[v] = { code: code, sig: _roomSig() };
    return false;
  }
  function _say(msg) { try { Logger.info("My queue: " + msg); } catch (e) {} }
  function _releaseHolds() {
    const sig = _roomSig();
    for (const v of Object.keys(_held)) { const h = _held[v]; if (h.sig !== sig && _causeHolds(h.code, v) !== true) delete _held[v]; }
  }
  function _declaredPool() {
    const pool = _countBy(_declaredIds().concat(inFlight));
    for (const id of _pendingRemovals) if (pool[id] > 0) pool[id]--;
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
  // The owner wants it like this: songs that are not allowed go when their turn comes, all in one step, and the screen
  // says nothing.
  function _dropBarred() {
    if (!active || !_loaded) return 0;
    const gone = [];
    _walk((e) => gone.push(e));
    if (!gone.length) return 0;
    intent = intent.filter((e) => gone.indexOf(e) < 0);
    for (const e of gone) _release(e.songKey);
    _say("dropped " + gone.map((e) => e.songKey).join(", ") + " \u2014 not allowed in this room now, never sent");
    _persist();
    return gone.length;
  }
  function _dropRefused(v, code) {
    const i = intent.findIndex((e) => e.songKey === v);
    if (i >= 0) { intent.splice(i, 1); _release(v); }
    _say("the room refused " + v + " \u2014 " + code + "; dropped from My queue");
    _persist();
  }

  // --- Block-403  Did my sends arrive
  // Compares how many of each song the room holds now with last time. More: one was added. Less: one went. Counting is
  // needed because a song can be in the list twice.
  function _effectiveDeclaredCount() {
    const have = _declaredIds();
    if (!_pendingRemovals.length) return have.length;
    const pr = _pendingRemovals.slice(); let n = 0;
    for (const id of have) { const j = pr.indexOf(id); if (j >= 0) pr.splice(j, 1); else n++; }
    return n;
  }

  let _attempts = [];   // tries to join: { v, known }
  function _myJoinIds(v) {
    const ids = {};
    let me = null, log = [];
    try { me = _me(); log = MiddleLayer.heldLog() || []; } catch (e) { return ids; }
    for (const x of log) {
      if (x && x.sender === me && x.type === "ddjp.dj.join" && x.content && x.content.v === v) ids[String(x.eventId)] = 1;
    }
    return ids;
  }
  function _clearRefused(pull) {
    let refused = false;
    if (typeof MiddleLayer === "undefined" || typeof MiddleLayer.verdict !== "function") return false;
    const refusedHere = (id) => { const v = MiddleLayer.verdict(id); return !!(v && v.is === "refused"); };
    for (const a of _attempts) {
      if (inFlight.indexOf(a.v) < 0) { a.done = true; continue; }
      // Only events that were not there when we sent this one. An old refusal says nothing about a new try.
      const fresh = Object.keys(_myJoinIds(a.v)).filter((id) => !a.known[id]);
      if (pull && fresh.length && fresh.every(refusedHere)) {
        if (!_serviceOk(a.v)) { _pull(inFlight, a.v); a.done = true; _dropRefused(a.v, "service-not-allowed"); continue; }
        _pull(inFlight, a.v); a.done = true; refused = true;
      }
    }
    _attempts = _attempts.filter((a) => !a.done);
    return refused;
  }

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
    if (_orderInFlight && _declaredIds().slice(0, _orderInFlight.keys.length).join("\n") === _orderInFlight.sig) _orderInFlight = null;
    // Refused, and not in the queue? Then you are out, and the button says Join again.
    if (_clearRefused(active && !amInRotation()) && active && !amInRotation()) { active = false; _persist(); }
    return landed;
  }

  // A song that you moved down can still play. So remember which entry it was, and take exactly that one away.
  function _noteJoin(win, v) { const e = win.find((x) => x.songKey === v && !_joins.some((r) => r.eid === x.eid)); if (e) _joins.push({ eid: e.eid, v: v }); }
  function _settleJoins(playing) {
    if (!_joins.length) return;
    const allow = _countBy(_declaredIds().concat(inFlight));
    if (playing) allow[playing] = (allow[playing] || 0) + 1;
    const n = _countBy(_joins.map((r) => r.v));
    for (const v in n) {
      for (let extra = n[v] - (allow[v] || 0); extra > 0; extra--) {
        const inWin = {}; for (const x of _window()) inWin[x.eid] = 1;
        const rs = _joins.filter((r) => r.v === v), gone = rs.find((r) => !inWin[r.eid]) || rs[0];
        _joins.splice(_joins.indexOf(gone), 1);
      }
    }
  }

  // --- Block-404  Take away a song that played
  function _absorbPlays() {
    const np = _nowPlaying();
    _settleJoins((np && np.dj === _me() && np.pi !== _lastPi && np.song) ? np.song.songKey : null);
    if (!np || np.dj !== _me()) return false;
    if (np.pi === _lastPi) return false;
    const played = np.song ? np.song.songKey : null;
    // Songs from the past are only counted. What played while you were away is done in _absorbUnseen.
    if (!_live) { _lastPi = np.pi; return false; }
    let i = -1;
    const rec = played ? _joins.find((r) => r.v === played) : null;
    if (rec) { _joins.splice(_joins.indexOf(rec), 1); i = intent.findIndex((x) => x.eid === rec.eid); }
    // Sent by another tab, or before a reload. Then take the first one in the window.
    if (!rec && _boundHeadEid) {
      const bi = intent.findIndex(x => x.eid === _boundHeadEid);
      if (bi >= 0 && intent[bi].songKey === played) i = bi;
    }
    if (!rec && i < 0 && played) {
      const win = _window();
      for (let k = 0; k < win.length; k++) {
        if (win[k].songKey === played) { i = intent.indexOf(win[k]); break; }
      }
    }
    let dropped = false;
    if (i >= 0) { intent.splice(i, 1); dropped = true; _release(played); }
    _lastPi = np.pi; _boundHeadEid = null;
    if (_owedMove) { if (played && played === _owedMove.keys[0]) _owedMove = null; else _moveFailed("before", played); }
    _noteSeen(np);
    return dropped;
  }

  // --- Block-405  A move is sent, or you hear that it failed
  // The owner never wants a move to get lost without a word. So we remember it until the room shows it.
  function _what(e, how) { return "the move of " + (e ? e.songKey : "a song") + " " + how; }
  function _owe(before, what) {
    _moveNote = null;
    if (!active) { _owedMove = null; return; }
    if (_topSig() === before) return;
    if (!what && !_owedMove) return;
    const win = _window();
    _owedMove = { eids: win.map((e) => e.eid), keys: win.map((e) => e.songKey), what: what || _owedMove.what };
  }
  function _checkOwed() {
    if (!_owedMove) return;
    if (!active) { _owedMove = null; return; }
    if (_declaredIds().slice(0, _owedMove.keys.length).join("\n") === _owedMove.keys.join("\n")) _owedMove = null;
  }
  // Are all its songs still waiting?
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

  // --- Block-406  Songs that played while you were away
  // After a reload, from the lobby or after sleep. Every playing of yours after the saved mark takes its song away, the
  // oldest first. A list without a mark loses nothing.
  function _noteSeen(np) {
    if (!np || typeof np.pi !== "string" || !np.pi) return;
    const at = (typeof np.startedAt === "number") ? np.startedAt : 0;
    _seen = { pi: np.pi, at: Math.max(at, _seen ? _seen.at : 0) };
    _persist();
  }
  function _seenOf(v) { return (v && typeof v.at === "number" && (v.pi === null || typeof v.pi === "string")) ? { pi: v.pi, at: v.at } : null; }

  let _absorbedPis = Object.create(null);   // each playing counts once
  function _absorbUnseen() {
    const from = _savedSeen;
    if (!from || !roomSpaceId) return 0;
    const byPi = Object.create(null), rows = [];
    const take = (r) => { if (r && typeof r.pi === "string" && typeof r.at === "number" && !byPi[r.pi]) { byPi[r.pi] = 1; rows.push(r); } };
    try { const np = _nowPlaying(); if (np && np.song) take({ pi: np.pi, songKey: np.song.songKey, dj: np.dj, at: np.startedAt }); } catch (e) {}
    try { const h = (MiddleLayer.roomState() || {}).history; if (Array.isArray(h)) h.forEach(take); } catch (e) {}
    try { const sh = MiddleLayer.songHistory(), rs = sh ? sh.rows : null; if (Array.isArray(rs)) rs.forEach(take); } catch (e) {}
    rows.sort((x, y) => x.at - y.at);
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
  let _historyWired = false;
  // The history is sometimes written later, so look again then.
  function _onHistory() { if (roomSpaceId && _live && _savedSeen && _absorbUnseen()) _kick(); }

  function _mayDecide() {
    try {
      if (typeof MiddleLayer === "undefined") return true;
      const fit = MiddleLayer.mayAct();
      return !(fit && fit.ok === false);
    } catch (e) { return true; }
  }

  // --- Block-407  Make the room the same as my list
  // With as few events as possible: take back what is too much, add what is missing, and then the order.
  let _owed = false;   // you changed something that waits until this tab is up to date
  function _emitDiff() {
    if (!_mayDecide()) return;
    if (!_loaded) return;
    _owed = false;
    _releaseHolds();
    _dropBarred();
    const wantEntries = _window();
    const wantIds = wantEntries.map(e => e.songKey);
    // The songs look the same when the app sends them by itself. So a press goes first, as a join without a song: only
    // that one counts as something a person did. Is it lost? Then the songs still go.
    if (_pressed && active && wantIds.length && !amInRotation()) Promise.resolve(Queue.join()).catch((e) => Logger.warn("UserQueue: the press on Join did not arrive: " + ((e && e.message) || e)));
    _pressed = false;
    _settledSig = wantEntries.map((e) => e.eid + "|").join("");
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
    for (const e of wantEntries) {
      const have = _declaredIds();
      const need = _countIn(wantIds, e.songKey);
      const present = _countIn(have, e.songKey) + _countIn(inFlight, e.songKey);
      if (present >= need) continue;
      if (_effectiveDeclaredCount() + inFlight.length >= _cap()) break;
      inFlight.push(e.songKey);
      _noteJoin(wantEntries, e.songKey);
      _attempts.push({ v: e.songKey, known: _myJoinIds(e.songKey) });
      const v = e.songKey, u = e.url;
      Promise.resolve(Queue.submitSong(v, u))
        .then((r) => _follow(r, 1, () => Queue.submitSong(v, u), (why, status, code) => _giveUpJoin(v, why, status, code), () => inFlight.indexOf(v) >= 0,
                             () => { _pull(inFlight, v); _notify(); }))
        .catch(() => _pull(inFlight, v));
    }
    // Only order songs that the room already has. When a song on its way counted too, this sent an order for ever and
    // flooded the room.
    if (wantIds.length > 1) {
      const have = _declaredIds();
      const pool = _countBy(have);
      const wc = _countBy(wantIds);
      let covered = true;
      for (const id in wc) { if ((pool[id] || 0) < wc[id]) { covered = false; break; } }
      if (covered) {
        const seq = have.slice(0, wantIds.length);
        const same = seq.length === wantIds.length && seq.every((id, i) => id === wantIds[i]);
        const sig = wantIds.join("\n");
        // An order that is on its way is never sent twice.
        if (!same && !(_orderInFlight && _orderInFlight.sig === sig)) {
          const order = wantIds.slice();
          const mine = { keys: order, sig: sig };
          const drop = () => { if (_orderInFlight === mine) _orderInFlight = null; _notify(); };
          _orderInFlight = mine;
          Promise.resolve(Queue.reorder(order)).then((r) => _follow(r, 1, () => Queue.reorder(order), drop, () => _orderInFlight === mine, drop)).catch(drop);
        }
      }
    }
  }

  // --- Block-408  Follow each send to its answer
  // No answer: once more. Refused: the song stays in the list and waits until the room has changed. Is its service not
  // allowed? Then it goes.
  let _lastFailure = null;
  function lastFailure() { return _lastFailure; }
  function _follow(sent, attempt, resend, giveUp, stillWaiting, release) {
    if (sent && sent.ok === false) { if (stillWaiting()) giveUp(sent.reason || "not sent", "not-sent", sent.code || null); return; }
    if (!sent || !sent.eventId) return;
    const asked = MiddleLayer.landed(sent.eventId);
    if (!asked) return;
    return Promise.resolve(asked).then((a) => {
      if (!a || a.status === "yes" || !stillWaiting()) return;
      if (a.status === "none" && attempt < 2) {
        // This tab slept, and the answer is still to come. So do not send again: decide when we are up to date.
        if (typeof release === "function" && !_mayDecide()) { release(); return; }
        return Promise.resolve(resend()).then((r2) => _follow(r2, attempt + 1, resend, giveUp, stillWaiting, release));
      }
      giveUp(a.reason || a.status, a.status, a.code || null);
    });
  }
  function _giveUpJoin(v, why, status, code) {
    _pull(inFlight, v);
    // Forget the old tries, or the old refusal counts for the new send.
    _attempts = _attempts.filter((a) => a.v !== v);
    const songOnly = status === "no" && code === "service-not-allowed";
    // Refused twice because its place in the room was too old. It waits in the list, and a line tells you.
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
      // Stop the timer too, or it sends the same song again.
      active = false;
      if (_timer !== null) { _clock.clear(_timer); _timer = null; }
      _persist();
    }
    // Not at once but after this step, so that it can never go round without a pause.
    if (again) _clock.set(() => { if (active && roomSpaceId) _kick(); }, 0);
    else if (status === "no" && active && (amInRotation() || songOnly)) _kick();
    _notify();
  }

  // --- Block-409  Wait five seconds, then send once
  // Only for changes that a person makes in the first songs, so that five quick changes become one send. No wait when
  // the
  // room has no song of yours, or when the tab is hidden.
  // Lessons:  Lesson-010  A hidden tab slows its timers down
  function _rebindHead() {
    const have = _declaredIds(), head = _window()[0];
    _boundHeadEid = (head && have[0] === head.songKey) ? head.eid : null;
  }

  // Out of the queue. The list stays, and only Join brings you back.
  function _detectFallout() {
    if (_owed) return;
    if (active && inFlight.length === 0 && _pendingRemovals.length === 0 && !amInRotation()) {
      active = false; _persist();
    }
  }

  function _bufferStarving() { return active && _window().length > 0 && _declaredIds().length === 0; }

  function _reconcileNow() {
    if (_timer !== null) { _clock.clear(_timer); _timer = null; }
    if (_reconciling) return;
    _reconciling = true;
    try { if (active) _emitDiff(); _rebindHead(); _detectFallout(); }
    finally { _reconciling = false; }
  }

  function _topSig() {
    let s = "";
    for (const e of _window()) s += e.eid + "|";
    return s;
  }

  function _scheduleReconcile() {
    if (!active) {
      if (_timer !== null) { _clock.clear(_timer); _timer = null; }
      _lastTopSig = _topSig();
      return;
    }
    const sig = _topSig();
    // We decided about these songs already, so go on at once. Otherwise the bar runs a second time.
    if (_timer === null && _settledSig && sig === _settledSig) {
      if (_reconciling) return;
      _reconciling = true;
      try { _emitDiff(); _rebindHead(); _detectFallout(); _checkOwed(); } finally { _reconciling = false; }
      return;
    }
    if (_timer !== null && sig === _lastTopSig) return;
    if (_timer !== null) { _clock.clear(_timer); _timer = null; }
    _lastTopSig = sig;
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

  // --- Block-410  When something happens
  function _onChange() {
    const landed = _clearLanded();
    if (_reconciling) return;
    _reconciling = true;
    let changed = false;
    try {
      changed = _absorbPlays();
      if (_dropBarred()) changed = true;
      if (_bufferStarving()) _emitDiff();
      _rebindHead();
      _detectFallout();
      _checkOwed();
    } finally { _reconciling = false; }
    if (changed) _persist();
    // The first part of our send arrived, so send the rest now. This looks double with _scheduleReconcile: keep both.
    if (landed && active && _timer === null && _settledSig && _topSig() === _settledSig) {
      _reconciling = true;
      try { _emitDiff(); _rebindHead(); _detectFallout(); _checkOwed(); } finally { _reconciling = false; }
    } else _scheduleReconcile();
    _settleTwiceNote();
    _notify();
  }
  // Take the line "refused twice" away when that song is in the room, or out of the list.
  function _settleTwiceNote() {
    if (!_twiceNote) return;
    const v = _twiceNote.v;
    if (_moveNote !== _twiceNote.text) { _twiceNote = null; return; }
    if (_declaredIds().indexOf(v) >= 0 || !intent.some((e) => e.songKey === v)) { _moveNote = null; _twiceNote = null; }
  }

  function _kick() {
    if (_reconciling) return;
    if (!_mayDecide() || !_loaded) _owed = true;
    _reconciling = true;
    try { _dropBarred(); if (_bufferStarving()) _emitDiff(); _rebindHead(); _detectFallout(); }
    finally { _reconciling = false; }
    _scheduleReconcile();
    _notify();
  }

  // A song that a moderator takes out also leaves your list, or we would send it again.
  function _onStrike(e) {
    const c = (e && e.content) || {};
    if (c.x !== _me()) return;
    if (_reconciling) return;
    if (typeof c.v === "string" && c.v) {
      const i = intent.findIndex(s => s.songKey === c.v);
      if (i >= 0) { intent.splice(i, 1); _release(c.v); _persist(); }
    }
    _clearLanded();
    _detectFallout();
    if (active) _reconcileNow();
    _notify();
  }

  // Removed, or the queue was cleared. Your list stays, but only Join brings you back.
  function _onEvict(e) {
    const isReset = !!(e && e.type === "ddjp.dj.reset");
    const removedMe = !!(e && e.type === "ddjp.dj.remove" && e.content && e.content.x === _me());
    if (!isReset && !removedMe) return;
    if (_timer !== null) { _clock.clear(_timer); _timer = null; }
    inFlight = []; _pendingRemovals = []; _boundHeadEid = null;
    _joins = [];
    _orderInFlight = null; _owedMove = null;
    _lastDeclared = _countBy(_declaredIds());
    _evicted = true; _pressed = false;
    if (active) { active = false; _persist(); }
    _notify();
  }

  // --- Block-411  Save the list
  // A save that has fewer songs is only allowed when _release was called for each one that is gone. Otherwise nothing
  // is
  // saved, and the log says so.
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
    if (_noSave) return;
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

  // --- Block-412  Enter, load and leave a room
  // It also needs what the room refused, so it hears every event of these kinds as it comes in.
  // History:  History-041  Refused acts go through the middle layer too
  const _subs = [];
  function _hear(fn, of) { const kinds = { of: of }; MiddleLayer.on("arrivalStamp", fn, kinds); _subs.push({ fn: fn, kinds: kinds }); }
  // In this order: strike, remove and reset come after the others.
  function _wireRoom() { _hear(() => _onChange(), DJ_TYPES); }
  function _wireModeration() {
    _hear(_onStrike, ["ddjp.dj.strike"]);
    _hear(_onEvict, ["ddjp.dj.remove", "ddjp.dj.reset"]);
  }
  function _cleanup() { for (const s of _subs) MiddleLayer.off("arrivalStamp", s.fn, s.kinds); _subs.length = 0; }

  let _authorReadyWired = false;
  // Now this tab is up to date, so everything that waited is decided here.
  function _onAuthorReady() {
    if (!roomSpaceId) return;
    if (!_loaded && !_loadLateSaid) { _loadLateSaid = true; _say("its saved list has not loaded yet \u2014 nothing is saved or decided until it lands"); }
    _onChange();
    if (_owedMove && !_stillMakesSense()) { _moveFailed("gone"); _notify(); }
    if (active) { _reconcileNow(); _notify(); }
  }
  function init(spaceId) {
    _cleanup();
    for (const k of Object.keys(_held)) delete _held[k];
    for (const k of Object.keys(_retried)) delete _retried[k];
    roomSpaceId = spaceId;
    intent = []; active = false; _pressed = false; _evicted = false; _owed = false;
    inFlight = []; _pendingRemovals = []; _reconciling = false;
    _joins = [];
    _live = false; _lastPi = null; _boundHeadEid = null; _lastDeclared = {};
    _seen = null; _savedSeen = null; _absorbedPis = Object.create(null);
    _lastTopSig = ""; _settledSig = ""; _orderInFlight = null; _owedMove = null; _moveNote = null; _twiceNote = null;
    _loaded = false; _noSave = false; _saveOwed = false; _resyncOwed = false; _joinedEarly = null; _loadLateSaid = false;
    _base = null; _released = {}; _lossSaid = false;
    if (_timer !== null) { _clock.clear(_timer); _timer = null; }
    const gen = ++_loadGen;
    Promise.resolve(Store.queue.load(spaceId)).then((saved) => { if (gen === _loadGen && roomSpaceId) _onLoaded(saved); },
      () => { if (gen === _loadGen && roomSpaceId) { _noSave = true; _say("its saved list could not be read \u2014 it works without saving until the page is loaded again, and the saved list is kept"); _onLoaded(null); } }).catch(() => {});
    _wireRoom();
    // Once for the whole page, not once for each room.
    if (!_authorReadyWired) {
      try { MiddleLayer.on("mayAct", _onAuthorReady); _authorReadyWired = true; } catch (e) {}
    }
    if (!_historyWired) { try { MiddleLayer.on("songHistory", _onHistory); _historyWired = true; } catch (e) {} }
    _wireModeration();
    _notify();
  }

  function _onLoaded(saved) {
    let list = [];
    if (saved && Array.isArray(saved.intent)) {
      list = _songsOnly(saved.intent).map(e => ({ eid: e.eid || _eid(), songKey: e.songKey, url: e.url, title: e.title || Songs.shownAs(e.songKey) }));
      if (_joinedEarly === null) active = !!saved.active;
      _savedSeen = _seenOf(saved.seen);
    } else if (saved) {
      try { Store.noteOldSongs("My queue"); } catch (e) {}
    }
    // Songs that you added before the list was loaded come after it.
    const early = intent;
    intent = list.concat(early);
    _loaded = true;
    _base = _countBy(list.map((e) => e.songKey)); _released = {};
    if (_resyncOwed) { _resyncOwed = false; resync(); return; }
    if (_saveOwed || early.length) { _saveOwed = false; _persist(); }
    _notify();
  }

  // room.js calls this when the past of the room is read. Only now we know if you are in the queue.
  function resync() {
    if (!_loaded) { _resyncOwed = true; return; }
    inFlight = []; _pendingRemovals = []; _reconciling = false;
    _joins = [];
    if (_timer !== null) { _clock.clear(_timer); _timer = null; }
    _lastTopSig = ""; _settledSig = ""; _orderInFlight = null;
    _lastDeclared = _countBy(_declaredIds());
    active = amInRotation() || _joinedEarly === true;
    _joinedEarly = null;
    const np = _nowPlaying(); _lastPi = np ? np.pi : null;
    _absorbUnseen();
    { let at = _savedSeen ? _savedSeen.at : 0;
      try { for (const e of (MiddleLayer.heldLog() || [])) if (e && typeof e.ts === "number" && e.ts > at) at = e.ts; } catch (e) {}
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
    _reconciling = false; _live = false; _lastPi = null; _boundHeadEid = null; _lastDeclared = {}; active = false; _pressed = false; _evicted = false;
    _seen = null; _savedSeen = null; _absorbedPis = Object.create(null);
    _settledSig = ""; _orderInFlight = null; _owedMove = null; _moveNote = null; _twiceNote = null;
    _loaded = false; _saveOwed = false; _resyncOwed = false; _joinedEarly = null; _base = null; _released = {};
  }

  function setClock(c) { if (c && typeof c.set === "function" && typeof c.clear === "function") _clock = c; }

  // --- Block-413  What a person can do
  // Every way to add a song comes through add: a link, a playlist, "add all". So all refusals are here.

  // Only stops a song that cannot play now anyway. The bot does the real skipping. Does this tab not know enough of
  // the
  // past? Then it refuses nothing.
  function _repeatGate(songKey) {
    try {
      if (typeof MiddleLayer === "undefined") return null;
      let now = 0;
      try { if (typeof ServerClock !== "undefined" && ServerClock.serverNow) now = ServerClock.serverNow(); } catch (e) { now = 0; }
      const v = MiddleLayer.playedWithin(songKey, now);
      if (v && v.blocked) {
        return { ok: false, code: "repeat-cooldown", reason: "played too recently", detail: v, songKey: songKey };
      }
    } catch (e) {}
    return null;
  }

  function add(url) {
    const id = _extractSongKey(url);
    if (!id) { const why = Songs.readLink(url); return { ok: false, code: why.code || "bad-link", reason: why.reason || "not a song link" }; }
    const off = _serviceRefusal(id);
    if (off) return off;
    if (intent.length >= QUEUE_MAX) return { ok: false, code: "queue-full", reason: "queue is full (" + QUEUE_MAX + " max)" };
    const blocked = _repeatGate(id);
    if (blocked) return blocked;
    const before = _topSig();
    intent.push({ eid: _eid(), songKey: id, url: url, title: Songs.shownAs(id) });
    _owe(before, null);
    // Your own song plays now, so adding one puts you back in the queue. Not when a moderator took you out.
    if (!active && !_evicted && _amNowPlaying()) active = true;
    _persist(); _kick();
    return { ok: true, songKey: id };
  }

  function removeAt(i) { if (i >= 0 && i < intent.length) { const before = _topSig(); _release(intent[i].songKey); intent.splice(i, 1); _owe(before, null); _persist(); _kick(); } }
  function moveUp(i) { if (i > 0 && i < intent.length) { const before = _topSig(), t = intent[i]; intent[i] = intent[i - 1]; intent[i - 1] = t; _owe(before, _what(t, "up")); _persist(); _kick(); } }
  function moveDown(i) { if (i >= 0 && i < intent.length - 1) { const before = _topSig(), t = intent[i]; intent[i] = intent[i + 1]; intent[i + 1] = t; _owe(before, _what(t, "down")); _persist(); _kick(); } }
  function moveToTop(i) { if (i > 0 && i < intent.length) { const before = _topSig(), s = intent.splice(i, 1)[0]; intent.unshift(s); _owe(before, _what(s, "to the top")); _persist(); _kick(); } }
  function moveToBottom(i) { if (i >= 0 && i < intent.length - 1) { const before = _topSig(), s = intent.splice(i, 1)[0]; intent.push(s); _owe(before, _what(s, "to the bottom")); _persist(); _kick(); } }

  // Only for the button. Nothing that the app does by itself may come through here.
  function joinRoomQueue() { _evicted = false; if (!active) _pressed = true; active = true; if (!_loaded) _joinedEarly = true; _persist(); _kick(); }
  async function leaveRoomQueue() {
    active = false; _pressed = false; _owed = false; _owedMove = null; _orderInFlight = null;
    if (!_loaded) _joinedEarly = false;
    if (_timer !== null) { _clock.clear(_timer); _timer = null; }
    _persist(); _notify();
    try {
      const r = await Queue.leave();
      await _follow(r, 1, () => Queue.leave(), (why) => { _lastFailure = { songKey: null, reason: why || "leave not confirmed" }; _notify(); },
                    () => amInRotation());
    } catch (e) { Logger.warn("UserQueue: leave failed: " + e.message); }
  }
  function clearQueue() { for (const e of intent) _release(e.songKey); intent = []; _owedMove = null; _moveNote = null; _twiceNote = null; _persist(); _reconcileNow(); _notify(); }

  // --- Block-414  What the screen shows
  function items() { return intent.slice(); }
  function list() { return intent.slice(_cap()); }
  function isActive() { return active; }
  function count() { return intent.length; }
  function stackCount() {
    const have = _declaredIds().slice(); let declaredHere = 0;
    for (const e of _window()) {
      const j = have.indexOf(e.songKey);
      if (j >= 0) { have.splice(j, 1); declaredHere++; }
    }
    return intent.length - declaredHere;
  }
  // green: the room holds this song in this place. sent: on its way. pending: the bar still runs. not-allowed: a red
  // ring, and it goes when its turn comes. null: no bar.
  function slotState(i) {
    if (i < 0 || i >= intent.length) return null;
    const due = [];
    const w = _walk((e) => due.push(e)).indexOf(intent[i]);
    if (w < 0) {
      const k = intent[i].songKey;
      if (_serviceOk(k) || _declaredIds().indexOf(k) >= 0 || inFlight.indexOf(k) >= 0 || (active && due.indexOf(intent[i]) >= 0)) return null;
      return "not-allowed";
    }
    i = w;
    const dec = _declaredIds();
    const vid = intent[intent.indexOf(_window()[w])].songKey;
    if (dec[i] === vid) return "green";
    if (inFlight.indexOf(vid) >= 0) return "sent";
    // This and the next check look double. Keep both, or the bar can run twice.
    if (_orderInFlight && _orderInFlight.keys[i] === vid) return "sent";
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
