// File-026  Bot room event door
// Job:      turns what the bot wrote into normal events for the shared reducer, and opens a bot room from a save point
// Rules:    -
// Lessons:  -
// History:  -

// --- Block-197  Which channels count
const B2StreamManager = (() => {
  // Only the bot's channel and the settings. A request must never count: it would look granted before the bot judged
  // it.
  let _fold = null;

  // Who did something before the save point, read back in the background. It never changes the room.
  function noteActivity(raws, opts) {
    return Activity.noteRaws(raws, _fold && _fold.log, opts);
  }
  function olderActivity() { return Activity.read(); }
  function activityCovered(now) {
    if (typeof now !== "number") {
      now = null;
      try { for (const e of (B1StreamManager.getLog() || [])) if (e && typeof e.ts === "number" && (now === null || e.ts > now)) now = e.ts; }
      catch (e) { now = null; }
    }
    let w = 0;
    try { w = activityWindowMs((B1StreamManager.getState() || {}).settings); } catch (e) { w = 0; }
    return Activity.covered(now, w);
  }

  function setFoldScope(channels) {
    const ch = channels || {};
    Activity.reset();
    _opened = false; _lastMoveOn = null;
    _downloadStopped = false;
    _fold = {
      log: ch.events_owner || null,
      settings: ch.settings_owner || null,
    };
    // Channels arrive in a different order on every device, so "too old" is judged within one channel.
    try { B1StreamManager.setDoorScope("per-room"); } catch (e) {}
    return _fold;
  }
  function foldScope() { return _fold; }
  function _inScope(roomId) {
    if (!_fold) return false;   // nothing counts until the channels are known
    return roomId === _fold.log || roomId === _fold.settings;
  }

  // --- Block-198  Unpack what the bot wrote
  // The Matrix sender is always the bot, so the real person and rank stand in the message. Settings of the owner come
  // without them; then the sender and the rank of the channel count.
  // Rules:    Rule-099  An act counts from when the bot passed it on
  // Lessons:  Lesson-006  Never pass on the place of the asker
  function _shape(raw, parsed, id, carrierL) {
    return {
      eventId: id,
      event_id: id,
      room_id: raw.room_id,
      roomId: raw.room_id,
      type: parsed.t,
      content: parsed,
      l: typeof parsed.l === "number" ? parsed.l
       : (typeof carrierL === "number" ? carrierL : (typeof raw.l === "number" ? raw.l : 0)),
      ts: typeof parsed.at === "number" ? parsed.at : (raw.ts || raw.origin_server_ts || 0),
      sender: parsed.actor || raw.sender || null,
      senderRank: typeof parsed.rank === "number" ? parsed.rank
                : (typeof raw.senderRank === "number" ? raw.senderRank : undefined),
    };
  }

  // Ids are sorted as text, so more than ten need two digits. This is the only place that names them.
  function memberId(carrierId, k, n) { return carrierId + "#" + (n > 10 ? String(k).padStart(2, "0") : String(k)); }
  function _unpack(raw) {
    let parsed = null;
    try { parsed = JSON.parse(raw.content.body); } catch (e) { return []; }
    if (!parsed || !parsed.t || !String(parsed.t).startsWith("ddjp.")) return [];
    if (parsed.t === "ddjp.batch") {
      const evs = Array.isArray(parsed.evs) ? parsed.evs : [];
      const out = [];
      for (let i = 0; i < evs.length; i++) {
        const inner = evs[i];
        if (!inner || !inner.t || !String(inner.t).startsWith("ddjp.")) continue;
        out.push(_shape(raw, inner, memberId(raw.event_id, i, evs.length), parsed.l));
      }
      return out;
    }
    return [_shape(raw, parsed, raw.event_id)];
  }

  // Only the first act of a group. For stored messages use normaliseAll.
  function normalise(raw) {
    const all = normaliseAll(raw);
    return all.length ? all[0] : null;
  }
  function normaliseAll(raw) {
    if (!raw || typeof raw !== "object") return [];
    if (raw.eventId && raw.content && typeof raw.content === "object" && raw.content.t) return [raw];
    if (raw.type !== "m.room.message") return [];
    if (!_inScope(raw.room_id)) return [];
    return _unpack(raw);
  }

  // --- Block-199  Open from and move to save points
  // A room opens from the newest save point that is usable, and moves on to each newer one, so the log stays short.
  // Two that end at the same place? The later one in the log first. Never the one that came in first: that differs per tab.
  // Rules:    Rule-109  All devices must choose the same save point
  let _opened = false, _lastMoveOn = null;
  function _newestFirst(a, b) {
    return ((b.floorL || 0) - (a.floorL || 0)) || (CheckpointFormat.laterInLog(a, b) ? -1 : CheckpointFormat.laterInLog(b, a) ? 1 : 0);
  }
  function _moveOn() {
    const cur = (typeof B1StreamManager.adoptedFloor === "function") ? B1StreamManager.adoptedFloor() : null;
    const curL = (cur && typeof cur.floorL === "number") ? cur.floorL : -Infinity;
    const newer = B2Checkpoint.held().filter((h) => typeof h.floorL === "number" && h.floorL > curL)
      .sort(_newestFirst);
    for (const h of newer) {
      const cp = B2Checkpoint.byId(h.id);
      if (!_usableSavePoint(cp)) continue;
      const r = B1StreamManager.adoptFloor({ floorL: cp.floorL, seed: cp.seed, covers: cp.covers, id: h.id, at: h.at },
        { take: "all", prove: true });
      _lastMoveOn = Object.assign({ cp: h.id }, r);
      if (r && r.ok) return _lastMoveOn;
    }
    return _lastMoveOn;
  }
  function lastMoveOn() { return _lastMoveOn; }
  function _routeCheckpoint(shaped) {
    // The reducer does not know save points, so they stop here.
    if (!shaped || !shaped.content || shaped.content.t !== B2Checkpoint.TYPE) return false;
    B2Checkpoint.observe(shaped.content, { id: shaped.event_id, at: shaped.ts, l: shaped.l });
    if (_opened) { try { _moveOn(); } catch (e) {} }
    return true;
  }

  function ingest(raw) {
    if (!raw || typeof raw !== "object") return;
    if (raw.eventId && raw.content && typeof raw.content === "object" && raw.content.t) {
      if (_routeCheckpoint(raw)) return;
      return B1StreamManager.ingest(raw);
    }
    if (raw.type !== "m.room.message") return;
    if (!_inScope(raw.room_id)) return;
    for (const ev of _unpack(raw)) { if (!_routeCheckpoint(ev)) B1StreamManager.ingest(ev); }
  }

  function activityWindowMs(settings) { return Capabilities.activityWindowMs(settings); }
  // Loading and opening must use this same test, or loading stops at one that opening skips.
  function _usableSavePoint(cp) {
    if (!cp || typeof cp.floorL !== "number" || !isFinite(cp.floorL) || !StateDeriver.isSeed(cp.seed)) return false;
    try { return typeof CheckpointFormat !== "undefined" && CheckpointFormat.verify(cp) === true; } catch (e) { return false; }
  }
  let _downloadStopped = false;
  function openFromSavePoint() {
    const held = B2Checkpoint.held().slice().sort(_newestFirst);
    for (const h of held) {
      const cp = B2Checkpoint.byId(h.id);
      if (!_usableSavePoint(cp)) continue;
      const r = B1StreamManager.adoptFloor({ floorL: cp.floorL, seed: cp.seed, covers: cp.covers, id: h.id, at: h.at }, { take: "all" });
      _opened = true;
      return Object.assign({ cp: h.id, stopped: _downloadStopped }, r);
    }
    _opened = true;
    return { ok: false, reason: "no-usable-save-point", stopped: _downloadStopped };
  }

  // Asked before each older page. Stop only at the first save point of the room, or when the one before it is here
  // too.
  function replayHasEnough(roomId, events) {
    if (!_fold.log || roomId !== _fold.log || !Array.isArray(events)) return false;
    let _hs = null;
    const _have = (h) => {
      if (!_hs) {
        _hs = new Set();
        for (const e of events) {
          if (!e || !e.content || typeof e.content.body !== "string") continue;
          let c = null; try { c = JSON.parse(e.content.body); } catch (x) { continue; }
          if (c && c.t === "ddjp.checkpoint" && typeof c.h === "string") _hs.add(c.h);
        }
      }
      return _hs.has(h);
    };
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i];
      if (!ev || ev.type !== "m.room.message" || !ev.content || typeof ev.content.body !== "string") continue;
      let b = null;
      try { b = JSON.parse(ev.content.body); } catch (e) { continue; }
      if (!b || b.t !== "ddjp.checkpoint" || !_usableSavePoint(b)) continue;
      if (!(!b.prev || _have(b.prev))) continue;
      _downloadStopped = true;
      return true;
    }
    return false;
  }

  // The save points under the room, oldest first. Song history walks along them.
  function floorChain() {
    const fl = B2Checkpoint.floor();
    if (!fl || typeof fl.h !== "string") return [];
    const byH = new Map();
    for (const h of B2Checkpoint.held()) { const c = B2Checkpoint.byId(h.id); if (c && typeof c.h === "string") byH.set(c.h, c); }
    const out = []; const seen = new Set(); let f = fl;
    while (f && typeof f.h === "string" && !seen.has(f.h)) {
      seen.add(f.h);
      out.push({ h: f.h, l: f.floorL, seed: f.seed, prev: f.prev || null, prevNull: !f.prev });
      f = f.prev ? byH.get(f.prev) : null;
    }
    return out.reverse();
  }

  // --- Block-200  Leave, and what this engine offers
  // Everything that is not listed here is the shared room's own.
  function reset(why) {
    let runner = null;
    // First of all: the last messages of the bot still need the clock and the log of this room.
    try { if (typeof B2Runner !== "undefined") runner = B2Runner.stop(why || "the tab is opening a room; the room it ran stops here"); } catch (e) {}
    B2Checkpoint.reset();
    const out = B1StreamManager.reset();
    return (out && typeof out === "object") ? Object.assign({}, out, { runner: runner }) : { runner: runner };
  }

  return Object.assign({}, B1StreamManager, {
    foldsRoom: (roomId) => _inScope(roomId),

    lastMoveOn,
    memberId,
    unsentCount: () => { try { return (typeof B2Authority !== "undefined" && B2Authority.unsent) ? B2Authority.unsent() : 0; } catch (e) { return 1; } },
    ingest, normalise, normaliseAll, setFoldScope, foldScope, openFromSavePoint, activityWindowMs, replayHasEnough,
    floorChain,
    noteActivity, olderActivity, activityCovered,
    reset,
    _engine: "backend2",
  });
})();

Backends.register("backend2", { StreamManager: B2StreamManager });
