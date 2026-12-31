// File-019  Stream manager
// Job:      the one door for all events of a room: checks them, keeps them in order, has the reducer work out the room
//           again, and tells the rest of the app
// Rules:    Rule-016  Order is the position first, then the event ID
//           Rule-040  What only this device knows never decides
// Lessons:  -
// History:  History-007  A device forgets when it accepts a save point
// Protected: the order of the events, and which events the door refuses: every device must decide the same

// --- Block-155  The log, and the check of a save point
// While a device holds the room from its start, it compares its own sums with every new save point. "mismatched":
// this
// device does not save on that floor, but still follows it. "not-yet-run": it could not tell.
const B1StreamManager = (() => {
  let eventLog = [];
  let _derivedLogTrimmed = 0;
  let derivedState = { nowPlaying: null, rotation: [], settings: StateDeriver.defaultSettings() };
  // The events that the room accepted, and all events it was given. Both are needed, see isLegal.
  let legalIds = null, heldIds = null;
  // For the app log only: refused songs from different people, while the song that plays does not change.
  let _lastStaleRefusal = null;
  let _forkSuspected = false;
  let _lastValidatedCp = null;
  let _cannotTellOn = null;   // the last "cannot tell", so we do not ask again when nothing changed
  const _sigOf = (f) => {
    try { if (typeof Floor !== "undefined" && Floor.sigOf) return Floor.sigOf(f); } catch (e) {}
    return f ? (f.n + ":" + (f.h || "")) : null;
  };
  let _lastFoldedFloor = null;   // the floor of the last sums, so each floor is worked out once
  let _seedValidation = { status: "not-yet-run", reason: "no-checkpoint", sig: null, at: 0 };

  function _recordValidation(status, reason, sig, settled) {
    _seedValidation = { status: status, reason: reason || null, sig: sig || null, at: Date.now() };
    // Only a real answer is remembered as done. An error or half a log is no answer, so it is tried again.
    if (status === "validated" || status === "mismatched" || settled === true) _lastValidatedCp = sig || null;
    if (reason !== "log-not-from-start") _cannotTellOn = null;
  }

  function _reachOf(ordered) {
    const first = (ordered && ordered.length) ? ordered[0] : null;
    return (first ? first.l + ":" + first.eventId : "none") + "|" + _derivedLogTrimmed + "|" + (_trimmedBelow === null ? "-" : _trimmedBelow);
  }

  function seedValidation() { return Object.assign({}, _licenceOverride || _seedValidation); }
  // Not used by the app any more: forgettingLicensed decides about forgetting.
  function seedLicensesForget() {
    const v = seedValidation();
    if (v.status !== "validated") return false;
    if (!_licenceOverride) {
      const f = _trustedFloor();
      const sig = _sigOf(f);
      if (!sig || v.sig !== sig) return false;
    }
    try {
      if (typeof SettingsProof === "undefined" || !SettingsProof.verdict) return true;
      return SettingsProof.licensesForget();
    } catch (e) { return false; }
  }
  const subscribers = {};
  let _arrivalTs = null;

  // --- Block-156  Why an event was refused
  // An event that the door stops never reaches the reducer, so it has its own list. The sender needs both, or silence
  // looks like a yes.

  // From the same sums as the room itself, never from sums made for this.
  let _foldRefusals = null;

  function _refusalFor(eventId) {
    try { return (_foldRefusals && _foldRefusals[String(eventId)]) || null; } catch (e) { return null; }
  }

  const DOOR_REFUSALS_KEPT = 500;
  const _doorRefused = new Map();

  function doorRefusalOf(eventId) {
    const r = _doorRefused.get(String(eventId));
    return r ? { code: /^backdated/.test(r) ? "backdated" : "malformed", text: r } : null;
  }

  function refusalOf(eventId) {
    const r = _refusalFor(eventId);
    if (!r) return null;
    let text = null;
    try { text = StateDeriver.refusalText ? StateDeriver.refusalText(r.code, r.detail) : null; } catch (e) { text = null; }
    return { code: r.code, detail: r.detail || null, text: text || String(r.code || "refused") };
  }

  // --- Block-157  Check an event and unpack it
  // The sender chooses the position l, the server gives the time. An event with an old position that was written later
  // is refused, or anyone could change songs that already played.
  // Rules:    Rule-016  Order is the position first, then the event ID

  // Only for the app log and for rotationEntries. This list does not decide what counts.
  const _ADVANCE_TYPES = ["ddjp.dj.play", "ddjp.dj.skip", "ddjp.media.skip"];

  function orderEvents(events) {
    return events.slice().sort((a, b) => {
      if (a.l !== b.l) return a.l - b.l;
      return a.eventId < b.eventId ? -1 : 1;
    });
  }

  let _headL = null, _headTs = 0;
  // Bot rooms: each channel has one writer, and its own newest position. With one for all, it would matter which
  // channel loads first.
  let _doorPerRoom = false;
  const _roomHeads = new Map();

  function setDoorScope(scope) {
    _doorPerRoom = (scope === "per-room");
    _roomHeads.clear();
    return _doorPerRoom ? "per-room" : "global";
  }

  function doorScope() { return _doorPerRoom ? "per-room" : "global"; }

  function validate(raw, l) {
    if (!raw.event_id) return "missing event_id";
    if (!raw.room_id) return "missing room_id";
    if (typeof l !== "number") return "missing or invalid l";

    if (!Number.isSafeInteger(l)) return "l is not a safe integer: " + l;

    // Equal times are fine: two people can send at the same moment.
    const ts = (typeof raw.ts === "number") ? raw.ts
             : (typeof raw.origin_server_ts === "number") ? raw.origin_server_ts : 0;
    const head = _doorPerRoom ? (_roomHeads.get(raw.room_id) || null)
                              : (_headL === null ? null : { l: _headL, ts: _headTs });
    if (head && l < head.l && ts > head.ts) {
      return "backdated: claims l=" + l + " (head is l=" + head.l + ") but was minted later";
    }
    return null;
  }

  // The reducer skips a raw Matrix event without an error, and gives an empty room. So always unpack.
  function normalise(raw) {
    if (!raw || typeof raw !== "object") return null;
    if (raw.eventId && raw.content && typeof raw.content === "object" && raw.content.t) return raw;
    if (raw.type !== "m.room.message") return null;
    let parsed = null;
    try { parsed = JSON.parse(raw.content.body); } catch (e) { return null; }
    if (!parsed || !parsed.t || !String(parsed.t).startsWith("ddjp.")) return null;
    return {
      eventId: raw.event_id,
      type: parsed.t,
      content: parsed,
      l: typeof parsed.l === "number" ? parsed.l : 0,
      ts: raw.ts || raw.origin_server_ts || 0,
      roomId: raw.room_id,
      sender: raw.sender || null,
      senderRank: typeof raw.senderRank === "number" ? raw.senderRank : undefined,
    };
  }

  // Use this one: a message of the bot can hold several events.
  function normaliseAll(raw) {
    const n = normalise(raw);
    return n ? [n] : [];
  }

  // --- Block-158  Say it when a printed answer changed
  // An event that comes later but stands earlier can change what the app log already said. While a tab loads, all
  // changes become one line. Only for the app log, nothing in the room depends on it.
  const _said = new Map();
  const _revisedLoading = new Map();
  let _liveWatched = false;
  const _REVISED_FIRST = 3;

  function _verdictNow(id) {
    if (!legalIds) return null;
    const took = isLegal(id);
    if (took === null) return null;
    if (took) return "ACCEPTED";
    const r = _refusalFor(id);
    return "REFUSED (" + ((r && r.code) || "no reason recorded") + ")";
  }

  function _noteSaid(entry) {
    try { const v = _verdictNow(entry.eventId); if (v) _said.set(String(entry.eventId), { type: entry.type, l: entry.l, v: v }); } catch (e) {}
  }

  function _loadingRoom() {
    try {
      if (typeof Session === "undefined" || !Session.phase) return false;
      const p = Session.phase();
      return p !== Session.LIVE && p !== Session.COLD;
    } catch (e) { return false; }
  }

  function _watchLive() {
    if (_liveWatched) return;
    try {
      if (typeof Session === "undefined" || !Session.onChange) return;
      Session.onChange((ch) => { if (ch && ch.to === Session.LIVE) _sayRevisedWhileLoading(); });
      _liveWatched = true;
    } catch (e) {}
  }
  const _playingWords = (np) => (np && np.song ? np.song.songKey : "nothing") + " pi=" + (np ? np.pi : "-");

  function _reviseSaid(cause, npBefore) {
    if (!_said.size) return;
    try {
      const held = new Set(eventLog.map((e) => e && e.eventId));
      const loading = _loadingRoom();
      const npNow = derivedState && derivedState.nowPlaying;
      const moved = (npBefore ? npBefore.pi : null) !== (npNow ? npNow.pi : null);
      const a = cause && cause.arrival;
      const why = a ? "after " + a.type + " l=" + a.l + " id=" + a.eventId + " arrived"
                    : "after " + ((cause && cause.why) || "a re-derive") + ", not an arrival";
      for (const [id, s] of _said) {
        if (!held.has(id)) { _said.delete(id); _revisedLoading.delete(id); continue; }
        const v = _verdictNow(id);
        if (!v || v === s.v) continue;
        if (loading) {
          const p = _revisedLoading.get(id);
          _revisedLoading.set(id, { id: id, type: s.type, l: s.l, was: p ? p.was : s.v, now: v });
          _watchLive();
        } else {
          try {
            Logger.info("StreamManager: REVISED " + s.type + " l=" + s.l + " id=" + id + " — was " + s.v + ", now " + v +
              " (" + why + ")" + (moved ? " | now playing " + _playingWords(npNow) : ""));
          } catch (e) {}
        }
        s.v = v;
      }
    } catch (e) {}
  }

  function _sayRevisedWhileLoading() {
    try {
      const all = Array.from(_revisedLoading.values()).filter((x) => x.was !== x.now);
      _revisedLoading.clear();
      if (!all.length) return;
      all.sort((x, y) => (x.l - y.l) || (x.id < y.id ? -1 : 1));
      const n = all.length;
      Logger.info("StreamManager: REVISED while this tab was loading or catching up with the room — " + n +
        (n === 1 ? " verdict printed on an ORDER line" : " verdicts printed on ORDER lines") + " changed as later events arrived: " +
        all.slice(0, _REVISED_FIRST).map((x) => x.type + " l=" + x.l + " id=" + x.id + " was " + x.was + ", now " + x.now).join("; ") +
        (n > _REVISED_FIRST ? "; and " + (n - _REVISED_FIRST) + " more" : "") +
        ". Each ORDER line is the verdict at ingest; these are the verdicts now");
    } catch (e) {}
  }

  function _revisedForTest() { return { said: Array.from(_said.keys()), pending: _revisedLoading.size }; }

  // --- Block-159  Take in one event
  // In this order: is it ours, may it stand there, do we have it, is it in the floor already. Then the whole room is
  // worked out again.
  function ingest(raw) {
    if (!raw || typeof raw !== "object") return;
    const _n = normalise(raw);
    if (!_n) return;
    if (raw.room_id) _roomsSeen.add(raw.room_id);
    const protocolType = _n.type, protocolL = _n.l;

    const err = validate(raw, protocolL);
    if (err) {
      // The sender believes that the room moved on, and nobody else does. So say it loudly.
      const _adv = _ADVANCE_TYPES.indexOf(protocolType) >= 0;
      const _msg = "StreamManager: REFUSED AT THE DOOR " + protocolType + " id=" + raw.event_id +
        " from=" + (raw.sender || "?") + " — " + err;
      if (_adv) Logger.warn(_msg + " | this was an ADVANCE: the sender will believe the room moved " +
        "on and every other client will not");
      else Logger.warn(_msg);
      _doorRefused.set(String(raw.event_id), err);
      if (_doorRefused.size > DOOR_REFUSALS_KEPT) _doorRefused.delete(_doorRefused.keys().next().value);
      return;
    }

    if (eventLog.some(e => e.eventId === raw.event_id)) return;

    const _adoptedSettings = !!(_adopted && protocolType === "ddjp.room.settings");
    if (_adoptedSettings && _settingsCovered(_adopted, { eventId: raw.event_id, l: protocolL, type: protocolType })) {
      _derivedLogTrimmed++;
      Logger.debug("StreamManager: ignoring ddjp.room.settings " + raw.event_id + " — covered by the adopted save point");
      return;
    }
    // It does not go in the log, but nothing is lost: the bridge stored the event (EventCache) before it called us. No
    // second store here.
    const _bank = _bankedArrival(protocolL, raw.event_id, _adoptedSettings);
    if (_bank) {
      _derivedLogTrimmed++;
      if (!_adopted) _noteSetAside(raw.event_id, protocolL);
      Logger.debug("StreamManager: ignoring " + protocolType + " l=" +
        ((typeof protocolL === "number") ? protocolL : 0) + " — already banked below the " +
        _bank.kind + " boundary at l=" + _bank.at +
        (_bank.kind === "accepted" ? " (held, and still servable for repair)" : ""));
      if (_bank.kind === "trimmed") _bankedLate();
      if (_bank.kind === "accepted" && !_adopted) _setAsideLate();
      return;
    }

    const entry = _n;

    // Only messages for a repair. They are told, and never kept.
    if (protocolType === "ddjp.voucher") {
      notify(entry);
      return;
    }

    eventLog.push(entry);

    // Only here, so an event that was refused can never move it.
    if (_headL === null || entry.l > _headL) { _headL = entry.l; _headTs = entry.ts || 0; }
    if (raw && raw.room_id) {
      const rh = _roomHeads.get(raw.room_id);
      if (!rh || entry.l > rh.l) _roomHeads.set(raw.room_id, { l: entry.l, ts: entry.ts || 0 });
    }

    _refold({ arrival: entry });

    if (_ADVANCE_TYPES.indexOf(entry.type) >= 0) {
      const took = isLegal(entry.eventId);
      const np = derivedState.nowPlaying;
      let why = "";
      if (!took) {
        const adv = derivedState.advance;
        const ts = entry.ts || 0;
        const roomSkip = entry.type === "ddjp.media.skip";
        // A skip by the room itself has its own earliest moment, not the length of the song.
        const opensAt = adv ? (roomSkip ? adv.skipAt : adv.earliestAt) : null;
        if (typeof opensAt === "number" && ts > 0 && ts < opensAt) {
          why = " — TOO EARLY: the gate opens " + Math.round((opensAt - ts) / 1000) +
            "s later, because " + (roomSkip ? "the room skips nothing before its minimum time"
              : "the room's agreed length for this song is " + (adv.gateLenSec != null ? adv.gateLenSec + "s" : "unset")) +
            ". Every client refuses this identically";
        } else if (np && entry.content && entry.content.p !== np.pi) {
          const who = entry.sender || "?";
          // One refusal is somebody who was too late. Different people refused at the same song: maybe this device is wrong.
          // Working it out again cannot repair that, only a save point can.
          if (_lastStaleRefusal && _lastStaleRefusal.pi === np.pi &&
              _lastStaleRefusal.sender !== who) {
            _forkSuspected = true;
          }
          _lastStaleRefusal = { pi: np.pi, sender: who };
          why = " — stale parent: it names " + (entry.content.p || "null") + " but the head is " +
            np.pi + (_forkSuspected
              ? ". THE HEAD HAS NOT MOVED across refusals from different senders, so this " +
                "client MAY HAVE DIVERGED rather than lost a race. Re-folding cannot repair " +
                "it — a diverged client's own arithmetic is the thing that is wrong, so " +
                "recomputing only reproduces it, and the single exit is adopting somebody " +
                "else's checkpoint, which needs an owner or a quorum (CONCEPTS.md Part 6 §16)"
              : ". A lost race, not a fault");
        } else {
          const rf = _refusalFor(entry.eventId);
          why = rf
            ? " — " + rf.code + (rf.detail ? " " + JSON.stringify(rf.detail) : "")
            : " — refused by the fold, and it did not say which rule. That is a defect in the " +
              "reducer's reporting rather than a fact about this event";
        }
      } else {
        _lastStaleRefusal = null;
        _forkSuspected = false;
      }
      _noteSaid(entry);
      // "finalAtIngest": the answer at this moment. An event that comes later can still change it.
      Logger.info("StreamManager: ORDER " + entry.type +
        " l=" + entry.l + " id=" + entry.eventId +
        " p=" + ((entry.content && entry.content.p) || "null") +
        " ts=" + (entry.ts || 0) + " by=" + (entry.sender || "?") + " finalAtIngest" +
        " -> " + (took ? "ACCEPTED" : "REFUSED") + why +
        " | now playing " + (np && np.song ? np.song.songKey : "nothing") +
        " pi=" + (np ? np.pi : "-"));
    }

    Logger.debug("StreamManager: ingested " + entry.type +
      " l=" + entry.l +
      " id=" + entry.eventId +
      " p=" + (entry.content && entry.content.p !== undefined ? entry.content.p : "-") +
      " rotation=" + derivedState.rotation.length +
      " pi=" + (derivedState.nowPlaying ? derivedState.nowPlaying.pi : "-") +
      " playing=" + (derivedState.nowPlaying && derivedState.nowPlaying.song ? derivedState.nowPlaying.song.songKey : "none"));

    // While catching up, every event keeps it waiting a little longer.
    try { if (typeof Session !== "undefined" && Session.sawEvent) Session.sawEvent(); } catch (e) {}

    notify(entry);
  }

  // --- Block-160  Tell the others, and give out the room

  // The server time of the event that is told now. In the order they come in, so it is not the newest.
  function arrivalStamp() { return _arrivalTs; }

  function notify(entry) {
    _arrivalTs = (entry && typeof entry.ts === "number" && entry.ts > 0) ? entry.ts : null;
    const handlers = [
      ...(subscribers[entry.type] || []),
      ...(subscribers["*"] || [])
    ];
    for (const fn of handlers) {
      try { fn(entry); }
      catch (e) { Logger.warn("StreamManager: subscriber error for " + entry.type + ": " + e.message); }
    }
  }

  function on(type, fn) {
    if (!subscribers[type]) subscribers[type] = [];
    subscribers[type].push(fn);
  }

  function off(type, fn) {
    if (!subscribers[type]) return;
    subscribers[type] = subscribers[type].filter(f => f !== fn);
  }

  function getState() { return derivedState; }
  function getLog() { return orderEvents(eventLog); }

  // --- Block-161  Since when each DJ is in the rotation
  // For the bot, that removes who is away. A join by a person and a queue that fills itself look the same, so only the
  // reducer can tell who really came in. This is what one device sees. It may never go in a save point.
  const AFFECTS_ROTATION = {
    "ddjp.dj.join": 1, "ddjp.dj.leave": 1, "ddjp.dj.remove": 1, "ddjp.dj.reset": 1,
    "ddjp.dj.undeclare": 1, "ddjp.dj.strike": 1,
  };
  for (const t of _ADVANCE_TYPES) AFFECTS_ROTATION[t] = 1;

  function rotationEntries() {
    const out = {};
    const _sb = _shortBase(null), _base = _sb ? _sb.from.seed : _heldBase;
    const log = _sb ? _aboveCut(orderEvents(eventLog), _sb.from) : orderEvents(eventLog);
    if (!Array.isArray(log) || !log.length) return out;
    let prev = [];
    const has = (arr, u) => arr.indexOf(u) >= 0;
    for (let i = 0; i < log.length; i++) {
      const e = log[i];
      if (e && e.type === "ddjp.dj.declare") { if (has(prev, e.sender)) continue; }
      else if (!e || !AFFECTS_ROTATION[e.type]) continue;
      let st = null;
      try { st = StateDeriver.derive(log.slice(0, i + 1), _base); } catch (err) { continue; }
      const now = [];
      if (st && Array.isArray(st.rotation)) {
        for (const m of st.rotation) { if (m && typeof m.user === "string") now.push(m.user); }
      }
      const ts = (typeof e.ts === "number" && isFinite(e.ts)) ? e.ts : null;
      if (ts !== null) { for (const u of now) { if (!has(prev, u)) out[u] = ts; } }
      for (const u of prev) { if (!has(now, u)) delete out[u]; }
      prev = now;
    }
    return out;
  }

  // --- Block-162  Does the floor already hold this event
  // Two limits, never mix them. Forgotten (_trimmedBelow): really gone here, so it only goes up. Accepted: in the floor
  // I trust, but still held. That one is read from Floor every time, so it goes away with the floor.
  let _trimmedBelow = null;
  let _trimmedBoundaryId = null;

  // The position and its event ID always change together. Only a fetch of old events may set them lower.
  function _raiseBoundary(l, id) {
    if (typeof l !== "number") return false;
    if (_trimmedBelow !== null && l <= _trimmedBelow) return false;
    _trimmedBelow = l;
    _trimmedBoundaryId = id;
    return true;
  }

  function _acceptedBoundary() {
    const t = _trustedFloor();
    if (!t || typeof t.floorL !== "number") return null;
    return { l: t.floorL, id: (typeof t.covers === "string") ? String(t.covers).split("..")[1] : null };
  }

  function _bankedArrival(l, rawId, judgedBySettings) {
    if (judgedBySettings) return null;
    const el = (typeof l === "number") ? l : 0;
    const at = (b, bid) => (el < b) || (el === b && (!bid || String(rawId) <= String(bid)));
    if (_trimmedBelow !== null && at(_trimmedBelow, _trimmedBoundaryId)) {
      return { kind: "trimmed", at: _trimmedBelow };
    }
    const acc = _acceptedBoundary();
    if (acc && at(acc.l, acc.id)) {
      if (!_ignoredArrivals || _ignoredArrivals.at !== acc.l) {
        _ignoredArrivals = { at: acc.l, count: 0, ids: [] };
      }
      if (rawId && _ignoredArrivals.ids.indexOf(rawId) < 0) {
        _ignoredArrivals.ids.push(rawId);
        _ignoredArrivals.count = _ignoredArrivals.ids.length;
      }
      return { kind: "accepted", at: acc.l };
    }
    return null;
  }

  // --- Block-163  Start from the save point of the bot
  // Bot rooms only. Taking the next one while the room runs: first prove that it says the same as the events we hold.
  // Rules:    Rule-133  Take what others need before you forget
  let _adopted = null;

  function _atOrBeforeBoundary(f, e) {
    const el = (e && typeof e.l === "number") ? e.l : 0;
    const bid = (typeof f.covers === "string") ? String(f.covers).split("..")[1] : null;
    return el < f.floorL || (el === f.floorL && (!bid || String(e.eventId) <= String(bid)));
  }

  // The settings count by the change that the save point names, not by position: the owner numbers them by another
  // clock.
  function _settingsCovered(f, e) {
    const el = (typeof e.l === "number") ? e.l : 0;
    const sf = f.seed && f.seed.settingsFrom;
    if (!sf) return _atOrBeforeBoundary(f, e);
    if (e.eventId === sf) { f._sfPos = { l: el, id: e.eventId }; return true; }
    const pos = f._sfPos;
    if (!pos) return _atOrBeforeBoundary(f, e);
    return el < pos.l || (el === pos.l && String(e.eventId) <= String(pos.id));
  }

  function _coveredBy(f, e) {
    if (e && e.type === "ddjp.room.settings") return _settingsCovered(f, e);
    return _atOrBeforeBoundary(f, e);
  }

  function adoptFloor(f, opts) {
    if (!f || typeof f.floorL !== "number" || !f.seed ||
        typeof StateDeriver === "undefined" || !StateDeriver.isSeed || !StateDeriver.isSeed(f.seed)) {
      return { ok: false, reason: "not-a-starting-state" };
    }
    if (_adopted && f.floorL <= _adopted.floorL) return { ok: false, reason: "not-newer" };
    const fl = Object.assign({}, f, { grade: "real" });
    if (typeof fl.covers === "string" && fl.covers.indexOf("..") < 0) fl.covers = ".." + fl.covers;
    const sf = fl.seed.settingsFrom;
    for (const e of eventLog) {
      if (sf && e && e.type === "ddjp.room.settings" && e.eventId === sf) fl._sfPos = { l: e.l, id: e.eventId };
    }
    if (opts && opts.prove) {
      const _p = reproduces(fl);
      if (!_p.ok) return { ok: false, reason: "does-not-reproduce", field: _p.field || null, detail: _p.reason || null };
    }
    const _prevCut = (_adopted && typeof _adopted.floorL === "number") ? _adopted.floorL : null;
    _adopted = fl;
    const before = eventLog.length;
    if (opts && opts.take && typeof Activity !== "undefined") {
      const _drop = eventLog.filter((e) => _coveredBy(fl, e)), _legal = opts.take === "all" ? null : _heldAccepted();
      Activity.take(_drop, _legal);
      if (typeof History !== "undefined" && History.noteAdds) History.noteAdds(_drop, _legal);
      // Song history also learns where the gap begins and ends, or a save point between two cuts looks like a hole.
      if (typeof History !== "undefined" && History.ingest && _drop.length) { try { const _h = History.ingest(_drop, _heldBase, Object.assign({ src: "trim", settle: { at: fl.floorL, seed: fl.seed } }, _droppedReach(_prevCut, fl.floorL) || {}));
        if (_h && _h.deferred === "not-settled" && opts.prove && typeof MatrixBridge !== "undefined" && MatrixBridge.oweHistoryBackfill) MatrixBridge.oweHistoryBackfill();
      } catch (e) {} }
    }
    const kept = eventLog.filter((e) => !_coveredBy(fl, e));
    eventLog.length = 0;
    for (const e of kept) eventLog.push(e);
    _heldBase = fl.seed;
    _retireCached();
    _derivedLogTrimmed += (before - kept.length) || 1;
    _raiseBoundary(fl.floorL, String(fl.covers).split("..")[1] || null);
    _refold({ why: "adopting the save point at l=" + fl.floorL });
    return { ok: true, floorL: fl.floorL, dropped: before - kept.length };
  }

  function floorSeed() { const f = _trustedFloor(); return (f && f.seed) || null; }
  function olderActivity() { return (typeof Activity !== "undefined") ? Activity.read() : null; }

  // Not song history: no save point holds it.
  const REPRODUCE_FIELDS = ["nowPlaying", "rotation", "settings", "counts", "advance"];

  function reproduces(f, from) {
    if (!f || !f.seed || typeof f.floorL !== "number") return { ok: false, reason: "no-seed" };
    let held = null, seeded = null;
    try {
      const upTo = orderEvents(eventLog).filter((e) => _coveredBy(f, e));
      held = from ? StateDeriver.derive(_aboveCut(upTo, from), from.seed) : StateDeriver.derive(upTo, _heldBase);
      seeded = StateDeriver.derive([], f.seed);
    } catch (e) { return { ok: false, reason: "fold-threw" }; }
    const k = _firstDiffering(held, seeded);
    return k ? { ok: false, reason: "differs", field: k, held: _field(held, k), seeded: _field(seeded, k) } : { ok: true };
  }

  function _firstDiffering(a, b) {
    for (const k of REPRODUCE_FIELDS) if (_canonAny(_field(a, k)) !== _canonAny(_field(b, k))) return k;
    return null;
  }

  // Only the votes for the song that plays. Older votes are history.
  function _field(st, k) {
    if (k !== "counts") return (st && st[k] !== undefined) ? st[k] : null;
    const pi = st && st.nowPlaying && st.nowPlaying.pi;
    return (pi && st.counts && st.counts[pi]) ? st.counts[pi] : null;
  }

  function adoptedFloor() {
    return _adopted ? { floorL: _adopted.floorL, covers: _adopted.covers, seed: _adopted.seed, grade: "verified" } : null;
  }

  // --- Block-164  Events we hold no longer in the log
  // A tab that opens again can follow save points that it could not forget under. Their events were not taken in, so
  // sums from the older start miss them. For what it keeps (who was active, songs), it then starts from the save point it
  // follows, and gets the missing events from the store.
  let _heldBase;   // the state that the log starts from; undefined: the start of the room
  let _heldBaseCut = null;
  const _setAside = new Map();   // event ID: position
  let _foldFloor = null;
  let _priorFoldFloor = null;

  function _aboveHeldCut(l, id) {
    if (!_heldBaseCut) return true;
    return l > _heldBaseCut.l || (l === _heldBaseCut.l && (!_heldBaseCut.id || String(id) > String(_heldBaseCut.id)));
  }

  function _noteSetAside(id, l) { if (id && typeof l === "number" && _aboveHeldCut(l, id)) _setAside.set(String(id), l); }

  function _moveHeldBase(f) {
    _heldBaseCut = (f && typeof f.floorL === "number") ? { l: f.floorL, id: (typeof f.covers === "string") ? String(f.covers).split("..")[1] || null : null } : null;
    for (const [id, l] of Array.from(_setAside.entries())) if (!_aboveHeldCut(l, id)) _setAside.delete(id);
  }

  function _setAsideUpTo(f) {
    let n = 0, lo = null, hi = null;
    const held = new Set(eventLog.map((e) => e && e.eventId));
    for (const [id, l] of _setAside) {
      if (held.has(id) || (f && !_atOrBeforeBoundary(f, { l: l, eventId: id }))) continue;
      n++; lo = (lo === null || l < lo) ? l : lo; hi = (hi === null || l > hi) ? l : hi;
    }
    return n ? { n: n, lo: lo, hi: hi } : null;
  }

  function setAside() {
    const r = _setAsideUpTo(null);
    return r ? { base: _heldBaseCut ? _heldBaseCut.l : null, n: r.n, lo: r.lo, hi: r.hi } : null;
  }

  function _shortBase(t) {
    const short = _setAsideUpTo(t || null);
    if (!short) return null;
    const ff = !t ? _foldFloor : (_foldFloor && _sigOf(_foldFloor) !== _sigOf(t)) ? _foldFloor : _priorFoldFloor;
    if (!ff || !ff.seed || typeof ff.floorL !== "number" || ff.floorL < short.hi || (t && _sigOf(ff) === _sigOf(t))) return null;
    return { from: ff, short: short };
  }
  // Set by the bridge. This file never reads the store by itself.
  let _rawReader = null;
  function setRawReader(fn) { _rawReader = (typeof fn === "function") ? fn : null; }

  function _setAsideFromCache(t) {
    const out = [];
    if (!_rawReader) return out;
    const held = new Set(eventLog.map((e) => e && e.eventId));
    for (const [id, l] of _setAside) {
      if (held.has(id) || !_atOrBeforeBoundary(t, { l: l, eventId: id })) continue;
      let e = null;
      try { e = normalise(_rawReader(id)); } catch (x) { e = null; }
      if (e) out.push(e);
    }
    return out;
  }

  function _judgedPast(sb, aside) {
    const ordered = orderEvents(eventLog), above = _aboveCut(ordered, sb.from), mine = new Set(above.map((e) => e.eventId));
    const hi = _acceptedBy(above, sb.from.seed);
    const lo = _acceptedBy(orderEvents(ordered.filter((e) => !mine.has(e.eventId)).concat(aside || [])), _heldBase);
    return (id) => (mine.has(id) ? hi(id) : lo(id));
  }

  function _handHistory(events, t, src, sb, aside) {
    if (!sb) return History.ingest(events, _heldBase, Object.assign({ src: src, settle: { at: t.floorL, seed: t.seed } }, _droppedReach(_trimmedBelow, t.floorL) || {}));
    const ordered = orderEvents(events), above = _aboveCut(ordered, sb.from), mine = new Set(above);
    if (aside && aside.length && aside.length === sb.short.n) {
      const below = orderEvents(ordered.filter((e) => !mine.has(e)).concat(aside));
      History.ingest(below, _heldBase, Object.assign({ src: src, settle: { at: sb.from.floorL, seed: sb.from.seed } }, _droppedReach(_trimmedBelow, sb.from.floorL) || {}));
    }
    return above.length ? History.ingest(above, sb.from.seed, Object.assign({ src: src, settle: { at: t.floorL, seed: t.seed } }, _droppedReach(sb.from.floorL, t.floorL) || {})) : null;
  }
  // The last event of a floor from a group: needed to prove it again. Kept beside the log, never counted.
  let _proofKeep = [];
  let _moveOnLogged = null;
  let _heldBaseH = null;
  function _heldAccepted() { return _acceptedBy(orderEvents(eventLog), _heldBase); }

  function _acceptedBy(list, seed) {
    try {
      const acc = StateDeriver.deriveAccepted(list, seed);
      if (acc instanceof Set) return (id) => acc.has(id);
      if (Array.isArray(acc)) { const s = new Set(acc); return (id) => s.has(id); }
      if (acc && typeof acc === "object") return (id) => !!acc[id];
    } catch (e) {}
    return isLegal;
  }

  // --- Block-165  Work out the room again, and fetch old events
  // fetchBack: the floor does not hold any more and the old events are gone. Fetch only as far as needed until an older
  // floor proves itself. Else use copies, else the whole room from its start, else stay and forget nothing more.

  // The only place that says which floor counts. _trustedSeed must look in the same order.
  function _trustedFloor() {
    if (_adopted) return _adopted;
    try { if (typeof Floor !== "undefined" && Floor.current) return Floor.current(); }
    catch (e) {}
    return null;
  }

  function _refold(cause) {
    const _npBefore = derivedState && derivedState.nowPlaying;
    const ordered = orderEvents(eventLog);
    const _full = _deriveBest(ordered);
    derivedState = _full.state;
    _foldRefusals = _full.refusals || null;
    legalIds = Object.create(null);
    try { for (const id of _full.accepted) legalIds[id] = true; }
    catch (e) { legalIds = null; }
    heldIds = Object.create(null);
    for (const e of (Array.isArray(_full.given) ? _full.given : [])) { const id = e && (e.eventId || e.event_id); if (id) heldIds[String(id)] = true; }
    _reviseSaid(cause, _npBefore);
    return _full;
  }

  function canProve(f) {
    if (!f || !f.seed || typeof f.floorL !== "number") return { ok: false, reason: "no-floor" };
    if (_heldBaseH && f.h === _heldBaseH) return { ok: true, reason: "trimmed-under" };
    if (typeof Floor === "undefined" || typeof Floor.proves !== "function") return { ok: _trimmedBelow === null, needsFetch: _trimmedBelow !== null };
    const r = Floor.proves(f, orderEvents(eventLog));
    if (r.ok) return { ok: true };
    if (r.reason === "does-not-rebuild" || r.reason === "no-predecessor" || r.reason === "no-floor") return { ok: false, reason: r.reason };
    return { ok: false, needsFetch: true, reason: r.reason, needFrom: r.needFrom };
  }

  function restoreBelow(f, entries, quorum) {
    const have = new Set(eventLog.map((e) => e.eventId)); let n = 0;
    for (const e of (entries || [])) { if (!e || have.has(e.eventId) || _atOrBeforeBoundary(f, e)) continue; eventLog.push(e); have.add(e.eventId); n++; }
    _trimmedBelow = f.floorL; _trimmedBoundaryId = (typeof f.covers === "string") ? f.covers.split("..")[1] : null;
    _heldBase = f.seed; _heldBaseH = f.h || null; _lastFoldedFloor = null;
    _moveHeldBase(f);
    if (quorum) { const b = (entries || []).find((e) => e && e.eventId === _trimmedBoundaryId); _proofKeep = b ? [b] : []; } else _proofKeep = [];
    _refold({ why: "a fetch-back to the save point at l=" + f.floorL });
    return n;
  }

  function proofLog() {
    const ids = new Set(eventLog.map((e) => e.eventId));
    return orderEvents(_proofKeep.filter((e) => !ids.has(e.eventId)).concat(eventLog));
  }

  function proofKept() { return _proofKeep.map((e) => e && e.eventId).filter(Boolean); }

  function restoreFromStart(entries) {
    const have = new Set(eventLog.map((e) => e.eventId)); let n = 0;
    for (const e of (entries || [])) { if (!e || have.has(e.eventId)) continue; eventLog.push(e); have.add(e.eventId); n++; }
    _trimmedBelow = null; _trimmedBoundaryId = null; _heldBase = undefined; _heldBaseH = null; _proofKeep = []; _lastFoldedFloor = null;
    _moveHeldBase(null);
    _refold({ why: "a fetch-back to the room's start" });
    return n;
  }

  async function fetchBack(env) {
    const out = { ok: false, reason: null, fetchedFrom: null, tried: 0 };
    if (!env || typeof env.fetch !== "function" || typeof Floor === "undefined") { out.reason = "no-fetch"; return out; }
    const heldStart = (_trimmedBelow !== null) ? _trimmedBelow : 1;
    const got = new Map();
    const add = (list) => { for (const e of (list || [])) if (e && e.eventId && !got.has(e.eventId)) got.set(e.eventId, e); };
    const fetchFrom = async (fromL) => {
      if (out.fetchedFrom !== null && fromL >= out.fetchedFrom) return true;
      const to = (out.fetchedFrom !== null) ? out.fetchedFrom - 1 : heldStart;
      let list = [];
      try { list = (await env.fetch(fromL, to)) || []; } catch (e) { list = []; }
      if (!list.length) return false;
      add(list); out.fetchedFrom = fromL; return true;
    };
    const tried = new Set(), all = () => orderEvents(Array.from(got.values()).concat(_proofKeep, eventLog).filter((e, i, a) => a.findIndex((x) => x.eventId === e.eventId) === i));
    let starved = false;
    for (let guard = 0; guard < 64; guard++) {
      let sel = null;
      try { sel = Floor.select(env.myRank(), env.settings(), (q) => Floor.chainVerifies(q, all()), tried); } catch (e) { sel = null; }
      if (!sel || !sel.floor) break;
      const c = sel.floor; out.tried++;
      let pr = Floor.proves(c, all());
      if (!pr.ok && typeof pr.needFrom === "number") { if (!(await fetchFrom(pr.needFrom))) { starved = true; break; } pr = Floor.proves(c, all()); }
      if (pr.ok) {
        restoreBelow(c, all(), sel.tier > 0); Floor.standOn(c, sel.tier);
        Logger.info("StreamManager: fetched back to l=" + out.fetchedFrom + " — floor n=" + c.n + " (l=" + c.floorL + ") proved itself; standing on it");
        out.ok = true; out.reason = "proved"; out.floorL = c.floorL; return out;
      }
      tried.add(c.h);
    }
    if (starved && typeof Vouch !== "undefined" && typeof Vouch.repairFrom === "function" && typeof env.heldRaws === "function") {
      try { const rep = Vouch.repairFrom(env.heldRaws()); if (rep && rep.length) add(rep.map((r) => r.event || r).filter(Boolean)); } catch (e) {}
    }
    if (await fetchFrom(1)) {
      const a = all();
      if (a.length && typeof a[0].l === "number" && a[0].l <= 1) {
        restoreFromStart(a); Floor.standOnStart();
        Logger.info("StreamManager: fetched back to the room's start — folding from the beginning");
        out.ok = true; out.reason = "room-start"; return out;
      }
    }
    Logger.warn("StreamManager: fetch-back found no floor that proves itself and could not reach the room's start — staying, not forgetting");
    out.reason = "stay"; return out;
  }

  // --- Block-166  Forget what is before the floor
  // Only when the floor proves itself, its settings are proved, and its last event is still here. In a bot room this
  // always says no: there adoptFloor does it.
  // Rules:    Rule-133  Take what others need before you forget
  function _provesForForgetting(t) { return _floorProves(t) && _settingsProofAllows(); }

  function _settingsProofAllows() {
    try { if (typeof SettingsProof === "undefined" || !SettingsProof.verdict) return true; return SettingsProof.licensesForget(); } catch (e) { return false; }
  }

  function _floorProves(t) {
    // We forgot under this one before, so it is proved.
    if (_heldBaseH && t && t.h === _heldBaseH) return true;
    const bid = (t && typeof t.covers === "string") ? t.covers.split("..")[1] : null;
    if (!bid || !(eventLog.some((e) => e && e.eventId === bid) || _proofKeep.some((e) => e && e.eventId === bid))) return false;
    try { return typeof Floor !== "undefined" && typeof Floor.proves === "function" && Floor.proves(t, proofLog(), { byPosition: true }).ok === true; }
    catch (e) { return false; }
  }

  function forgettingLicensed() {
    if (_adopted) return false;
    const t = _trustedFloor();
    if (!t || typeof TrustPolicy === "undefined" || !TrustPolicy.earnsForget(t.grade)) return false;
    return _provesForForgetting(t);
  }

  // With only a part of the room, a difference says nothing.
  function _checkHadCompleteData() {
    if (_trimmedBelow !== null || _derivedLogTrimmed !== 0) return false;
    const ord = orderEvents(eventLog);
    return ord.length > 0 && typeof ord[0].l === "number" && ord[0].l <= 1;
  }

  function holdsWholeRoom() { return _checkHadCompleteData(); }

  function disagreesWithFloor() {
    const t = _trustedFloor(), sig = t ? _sigOf(t) : null, v = seedValidation();
    return !!(sig && v && v.sig === sig && v.status === "mismatched" && _checkHadCompleteData());
  }

  // Also when we may not forget yet: the songs that are shown follow the save point.
  function _settleHistory(t) {
    if (typeof History === "undefined" || !History.ingest || !t || !t.seed || typeof t.floorL !== "number") return;
    const keep = new Set(_aboveCut(orderEvents(eventLog), t));
    const below = eventLog.filter((e) => !keep.has(e));
    if (!below.length) return;
    let r = null;
    try { r = _handHistory(below, t, "settle", _shortBase(t), null); } catch (e) { r = null; }
    for (const x of (r && Array.isArray(r.removed)) ? r.removed : []) Logger.info("StreamManager: song history follows save point n=" + t.n + " at l=" + t.floorL +
      " — " + x.pi + " at l=" + x.l + " left it" + (typeof x.settledAt === "number" ? " (the save point counted the other play at l=" + x.l + ", the one that reached its sealer first)" : ""));
  }

  function trimToFloor() {
    const t = _trustedFloor();
    if (!t || typeof t.floorL !== "number") return 0;
    const _sig = _sigOf(t);
    // Work out the room for a new floor first. In a quiet room no event comes that would do it.
    if (_sig !== _lastFoldedFloor) { _lastFoldedFloor = _sig; _refold({ why: "following the save point at l=" + t.floorL }); _settleHistory(t); }
    if (typeof TrustPolicy === "undefined" || !TrustPolicy.earnsForget || !TrustPolicy.earnsForget(t.grade)) return 0;
    if (_adopted || !_provesForForgetting(t)) return 0;
    const before = eventLog.length;
    const _keep = new Set(_aboveCut(orderEvents(eventLog), t));
    const kept = eventLog.filter((e) => _keep.has(e));
    const _bid = (typeof t.covers === "string") ? String(t.covers).split("..")[1] : null;
    if (t.grade === "quorum") { const _b = eventLog.find((e) => e.eventId === _bid) || _proofKeep.find((e) => e.eventId === _bid); _proofKeep = _b ? [_b] : []; }
    else _proofKeep = [];
    // Nothing to forget here, but the store can still hold old events.
    if (kept.length === before) { _raiseBoundary(t.floorL, _bid); _retireCached(); return 0; }
    if (typeof Activity !== "undefined") {
      const _drop = eventLog.filter((e) => !_keep.has(e));
      const _first = orderEvents(eventLog)[0];
      const _fromStart = _trimmedBelow === null && !!_first && typeof _first.l === "number" && _first.l <= 1;
      const _sb = _shortBase(t), _aside = _sb ? _setAsideFromCache(t) : [];
      // The sums from the start of these events, not the newest: those do not know them any more.
      const _legal = _sb ? _judgedPast(_sb, _aside) : _heldAccepted();
      const _taken = _aside.length ? _drop.concat(_aside) : _drop;
      Activity.take(_taken, _legal, { complete: _fromStart });
      if (typeof History !== "undefined" && History.noteAdds) History.noteAdds(_taken, _legal);
      if (typeof History !== "undefined" && History.ingest && _drop.length) { try { _handHistory(_drop, t, "trim", _sb, _aside); } catch (e) {} }
    }
    eventLog.length = 0;
    for (const e of kept) eventLog.push(e);
    _heldBase = t.seed;
    _moveHeldBase(t);
    _heldBaseH = t.h || null;
    _retireCached();
    _raiseBoundary(t.floorL, _bid);
    _refold({ why: "trimming to the save point at l=" + t.floorL });
    try {
      if (typeof MatrixBridge !== "undefined" && MatrixBridge.rearmHistoryBackfill) {
        MatrixBridge.rearmHistoryBackfill();
      }
    } catch (e) {}

    Logger && Logger.debug && Logger.debug("StreamManager: derived log trimmed to floor l=" + t.floorL +
      " (" + (before - kept.length) + " dropped, " + kept.length + " held)");
    return before - kept.length;
  }
  let _licenceOverride = null;
  function _setLicenceForTest(v) { _licenceOverride = v || null; }
  function _setLogForTest(l) { eventLog.length = 0; for (const e of (l || [])) eventLog.push(e); _refold(); }
  function _trimState() { return _trimmedBelow; }

  function _trustedSeed() {
    if (_adopted) return _adopted.seed || null;
    try { if (typeof Floor !== "undefined" && Floor.seed) return Floor.seed(); }
    catch (e) {}
    return null;
  }

  // Everything after the floor.
  function _aboveCut(ordered, f) {
    if (!f || typeof f.floorL !== "number") return ordered;
    if (f === _adopted) return ordered.filter((e) => !_coveredBy(f, e));
    const bid = (typeof f.covers === "string") ? String(f.covers).split("..")[1] : null;
    try {
      if (typeof Floor !== "undefined" && Floor.afterBoundary) {
        return Floor.afterBoundary(ordered, f.floorL, bid);
      }
    } catch (e) {}
    const _bidF = String(bid == null ? "" : bid);
    return ordered.filter((e) => {
      const el = (typeof e.l === "number") ? e.l : 0;
      return el !== f.floorL ? el > f.floorL : String(e.eventId) > _bidF;
    });
  }

  // --- Block-167  When the floor and the log do not fit
  // Between them is a piece that is gone for good. Working on would give a room that looks right and is false.
  // _deriveBest checks this where both come together, so it holds for every way to get here.
  // Rules:    Rule-098  Rather an old or empty room than an invented one
  let _lastGoodFold = null;   // the last sums that did fit
  let _pairingFault = null;
  // In these records null means: nobody looked. 0 means: looked, and found nothing. Keep them apart.
  let _ignoredArrivals = null;
  let _shortWithoutFloor = null;
  // true, false, or null when nobody said it.
  let _historyComplete = null;

  function setHistoryComplete(v) {
    const next = (typeof v === "boolean") ? v : null;
    if (next === _historyComplete) return;
    _historyComplete = next;
    try { _refold({ why: "this tab's history reported " + (next === true ? "complete" : next === false ? "short" : "unknown") }); }
    catch (e) {}
  }

  // given: the events that went in. Without it isLegal cannot tell refused from unknown.
  function _remember(out, given) { if (out && typeof out === "object") out.given = given; _lastGoodFold = out; return out; }

  function _refuseUnpaired(ordered, f) {
    _pairingFault = { seedAt: f ? f.floorL : null, boundary: _trimmedBelow, held: ordered.length,
                      reason: f ? "seed-below-boundary" : "trimmed-without-floor" };
    Logger.warn("StreamManager: REFUSING TO FOLD — " + (f
      ? ("the floor's seed sits at l=" + f.floorL +
         " but this client has already forgotten everything at or below l=" + _trimmedBelow +
         ", so the seed cannot chain onto what is held (" + ordered.length + " events). ")
      : ("this client has forgotten below a floor it no longer holds, so there is no seed to " +
         "fold from and its own log does not reach the room's beginning (" + ordered.length +
         " events held). ")) +
      (_lastGoodFold ? "Holding the last state that did pair." : "No paired fold to hold: answering empty.") +
      " A floor must be re-earned.");
    return _lastGoodFold || StateDeriver.deriveBoth([]);
  }

  function pairingFault() { return _pairingFault; }

  function shortWithoutFloor() {
    return _shortWithoutFloor ? Object.assign({}, _shortWithoutFloor) : null;
  }

  function ignoredArrivals() {
    return _ignoredArrivals
      ? { at: _ignoredArrivals.at, count: _ignoredArrivals.count, ids: _ignoredArrivals.ids.slice() }
      : null;
  }

  // Only a line in the app log. It decides nothing.
  function _recordMoveOnVerdict(f) {
    const sig = _sigOf(f);
    if (!sig || sig === _lastValidatedCp || sig === _moveOnLogged) return;
    _moveOnLogged = sig;
    const bid = (f && typeof f.covers === "string" && f.covers.indexOf("..") >= 0) ? f.covers.split("..")[1] : null;
    if (!bid || !eventLog.some((e) => e && e.eventId === bid)) { Logger.info("StreamManager: move-on check — floor n=" + f.n + " boundary not held"); return; }
    const _sb = _shortBase(f), short = _sb ? _sb.short : null, from = _sb ? _sb.from : null;
    const r = reproduces(f, from);
    const heldBase = "its held base (" + (_heldBaseCut ? "the save point at l=" + _heldBaseCut.l : "the room's start") + ")";
    const base = from ? "save point n=" + from.n + " at l=" + from.floorL : "the held base";
    if (r.ok) Logger.info("StreamManager: move-on check — floor n=" + f.n + " reproduces from " + base + (from ? ", the one this tab's fold stood on — not from " +
      heldBase + ", which is short: " + short.n + " event(s) from l=" + short.lo + " to l=" + short.hi + " were set aside as already banked under a save " +
      "point this tab follows but could not trim to" : ""));
    else if (r.field === "nowPlaying") {
      const _pi = (x) => (x && x.pi) || "nothing";
      const at = (x) => { const e = x && x.pi ? eventLog.find((ev) => ev && ev.eventId === x.pi) : null; return e && e.l === f.floorL && e.type === "ddjp.dj.play"; };
      Logger.warn("StreamManager: move-on check — save point n=" + f.n + " at l=" + f.floorL + " records " + _pi(r.seeded) + " as playing; this tab's own " +
        "events up to it, folded from " + (from ? base + " (the one this tab's fold stood on)" : heldBase) + ", give " + _pi(r.held) + ". " +
        ((at(r.seeded) && at(r.held)) ? "Both are plays at l=" + f.floorL + ", the save point's own position, and it counted " + _pi(r.seeded) + "." : "This check does not say why.") +
        " The room follows the save point; so does song history.");
    }
    else Logger.warn("StreamManager: move-on check — floor n=" + f.n + " does not reproduce from " + base + " (" + (r.field || r.reason || "unknown") + ")");
  }

  // --- Block-168  Choose the room that we show
  // Forgot old events: from the floor. Loader says that history is short: from the floor. Else work it out from the
  // start as well and compare, and then still show the one from the floor.
  // Rules:    Rule-029  Always show the room of the floor
  //           Rule-098  Rather an old or empty room than an invented one
  //           Rule-079  Say "read everything" only when it is true
  function _deriveBest(ordered) {
    const f = _trustedFloor();
    // Only what is really gone counts here. Events that are held can still be counted.
    if (_trimmedBelow !== null) {
      if (!f || !f.seed) {
        return _refuseUnpaired(ordered, null);
      }
      if (typeof f.floorL === "number" && f.floorL < _trimmedBelow) {
        return _refuseUnpaired(ordered, f);
      }
      _pairingFault = null;
      if (!_adopted) _recordMoveOnVerdict(f);
      if (!_adopted && _foldFloor && _sigOf(_foldFloor) !== _sigOf(f)) _priorFoldFloor = _foldFloor;
      if (!_adopted) _foldFloor = f;
      const given = _aboveCut(ordered, f);
      return _remember(StateDeriver.deriveBoth(given, f.seed), given);
    }
    const f0 = _trustedFloor();
    const s0 = _trustedSeed();
    if (f0 && s0 && typeof f0.floorL === "number" && _historyComplete === false) {
      const given0 = _aboveCut(ordered, f0);
      return _remember(StateDeriver.deriveBoth(given0, s0), given0);
    }
    // The floor went away after events were refused because of it. We only say it: the store may not repair the log
    // here.
    if (!_trustedFloor() && _ignoredArrivals && _ignoredArrivals.count > 0 && ordered.length) {
      let low = Infinity;
      for (const e of ordered) { const l = (typeof e.l === "number") ? e.l : 0; if (l < low) low = l; }
      if (low > _ignoredArrivals.at) {
        _shortWithoutFloor = { at: _ignoredArrivals.at, lowestHeld: low, count: _ignoredArrivals.count };
        Logger.warn("StreamManager: the floor was withdrawn while arrivals below l=" +
          _ignoredArrivals.at + " had already been refused, so this log is short with nothing to " +
          "seed from — lowest held l=" + low + ". The events were declined, not destroyed; the " +
          "layer holding the bytes has to re-feed them.");
      } else {
        _shortWithoutFloor = null;
      }
    } else if (_trustedFloor()) {
      _shortWithoutFloor = null;
    }
    const genesis = _remember(StateDeriver.deriveBoth(ordered), ordered);
    const seed = _trustedSeed();
    if (!seed) return genesis;
    try {
      const tr = (typeof Floor !== "undefined" && Floor.current) ? Floor.current() : null;
      const sig = _sigOf(tr);
      const _reach = _reachOf(ordered);
      if (sig && sig !== _lastValidatedCp && !(_cannotTellOn && _cannotTellOn.sig === sig && _cannotTellOn.reach === _reach)) {
        // No Session at all is not the same as loading.
        let _replaying = false;
        try {
          _replaying = (typeof Session !== "undefined" && Session.phase &&
                        Session.phase() === (Session.REPLAYING || "replaying"));
        } catch (e) { _replaying = false; }
        const after = _replaying ? null : _eventsAfterCheckpoint(ordered);
        if (_replaying) {
          _recordValidation("not-yet-run", "still-replaying", sig);
        } else if (!after) {
          _recordValidation("not-yet-run", "no-boundary", sig);
        } else {
          const seeded = StateDeriver.derive(after, seed);
          if (_canon(seeded) !== _canon(genesis.state) && !_checkHadCompleteData()) {
            // Part of the room is missing here, so a difference is no fault of the save point.
            const _gap = (_derivedLogTrimmed !== 0) ? "set-aside-below-floor" : "log-not-from-start";
            _recordValidation("not-yet-run", _gap, sig, _gap === "set-aside-below-floor");
            if (_gap === "log-not-from-start") _cannotTellOn = { sig: sig, reach: _reach };
          } else if (_canon(seeded) !== _canon(genesis.state)) {
            _recordValidation("mismatched", "diverges-from-genesis", sig);
            let _what = "";
            try { _what = _comparedWords(tr, ordered, genesis.state, seeded); } catch (eW) { _what = " (what it compared could not be said)"; }
            Logger && Logger.warn && Logger.warn("StreamManager: this tab's fold of the room from its start differs from save point n=" +
              ((tr && tr.n !== undefined) ? tr.n : "?") + _what + " — most often a race the save point settled by first arrival; recorded " +
              "mismatched, and while this tab holds the room from its start it does not seal on that save point");
          } else {
            _recordValidation("validated", null, sig);
          }
        }
      }
    } catch (e) {
      _recordValidation("not-yet-run", "threw:" + ((e && e.message) || "unknown"), null);
    }

    // Do not return before this: the check above must have run, because saving depends on it.
    const _floorNow = _trustedFloor();
    const _seedNow = _trustedSeed();
    const _chains = _floorNow && typeof _floorNow.floorL === "number"
      && (_trimmedBelow === null || _floorNow.floorL >= _trimmedBelow);
    if (_floorNow && _seedNow && _chains) {
      try {
        const _givenSeeded = _aboveCut(ordered, _floorNow);
        const seededOut = StateDeriver.deriveBoth(_givenSeeded, _seedNow);
        // Not with _remember: this room may never be the one we fall back on.
        if (seededOut && typeof seededOut === "object") seededOut.given = _givenSeeded;
        if (seededOut && seededOut.state) {
          try {
            const a = genesis && genesis.state && genesis.state.nowPlaying;
            const b = seededOut.state.nowPlaying;
            const pa = a ? a.pi : null, pb = b ? b.pi : null;
            // Only when nothing was left out. Otherwise this would warn at every event in every older room.
            if (pa !== pb && _derivedLogTrimmed === 0) {
              const _rec = (_seedNow && _seedNow.nowPlaying && _seedNow.nowPlaying.pi) || null;
              let _loading = false;
              try { _loading = typeof Session !== "undefined" && !!Session.phase && Session.phase() !== Session.LIVE; } catch (e3) { _loading = false; }
              if (_loading) {
                Logger.info("StreamManager: still loading the room — so far, folded from the room's start, this tab has " +
                  (pa || "nothing") + " playing, and folded from the save point at l=" + _floorNow.floorL + ", " + (pb || "nothing") +
                  ". Following the save point. This is the tab still reading the room, not a disagreement.");
              } else {
                Logger.warn("StreamManager: MY OWN VIEW DISAGREES WITH THE ROOM'S SETTLED ACCOUNT — playing now, folded from the " +
                  "room's start: " + (pa || "nothing") + "; folded from the save point at l=" + _floorNow.floorL + ": " + (pb || "nothing") +
                  " (that save point recorded " + (_rec || "nothing") + " as playing). Following the save point. Either a save point " +
                  "settled a same-position race by first arrival (song history follows the save point), or this tab is missing an " +
                  "event below it.");
              }
            }
          } catch (e2) {}
          return seededOut;
        }
      } catch (e) {
        Logger.warn("StreamManager: the seeded fold threw (" + ((e && e.message) || "unknown") +
          ") — using genesis for live state; the floor should be re-examined.");
      }
    }
    return genesis;
  }

  // --- Block-169  Words for a difference
  function _comparedWords(f, ordered, fromStart, fromSeed) {
    const cp = (f && f.h) ? (ordered || []).find((e) => e && e.type === "ddjp.checkpoint" && e.content && e.content.h === f.h) : null;
    const tier = (cp && typeof cp.senderRank === "number" && typeof Ranks !== "undefined") ? Ranks.nameOf(cp.senderRank) : null;
    const k = _firstDiffering(fromStart, fromSeed);
    return " (sealed by " + ((f && f.by) || "?") + "; " +
      (cp ? "its event " + cp.eventId + " arrived on the " + (tier || "unknown") + " channel" : "its event is not in this tab's log") + ")" +
      (k ? " first at " + k + _keysThatDiffer(_field(fromStart, k), _field(fromSeed, k)) : "");
  }

  // now playing alone is over 3 KB, so show only the parts that differ.
  function _keysThatDiffer(a, b) {
    const plain = (x) => !!x && typeof x === "object" && !Array.isArray(x);
    if (!plain(a) || !plain(b)) return " — from the start: " + _canonAny(a) + "; from the save point: " + _canonAny(b);
    const has = (o, x) => Object.prototype.hasOwnProperty.call(o, x);
    const shown = (o, x) => has(o, x) ? _canonAny(o[x]) : "(absent)";
    const keys = Array.from(new Set(Object.keys(a).concat(Object.keys(b)))).sort();
    const diff = keys.filter((x) => has(a, x) !== has(b, x) || _canonAny(a[x]) !== _canonAny(b[x]));
    return " — " + diff.length + " of its " + keys.length + " keys " + (diff.length === 1 ? "differs" : "differ") + " (" + (keys.length - diff.length) + " equal): " +
      diff.map((x) => x + " from the start: " + shown(a, x) + ", from the save point: " + shown(b, x)).join("; ");
  }

  // The order of the fields does not matter, only the values.
  function _canonAny(x) {
    if (Array.isArray(x)) return "[" + x.map(_canonAny).join(",") + "]";
    if (x && typeof x === "object") return "{" + Object.keys(x).sort().map((k) => JSON.stringify(k) + ":" + _canonAny(x[k])).join(",") + "}";
    return JSON.stringify(x);
  }

  function _canon(s) { const o = {}; for (const k of REPRODUCE_FIELDS) o[k] = _field(s, k); return _canonAny(o); }

  function _eventsAfterCheckpoint(ordered) {
    let tr = null;
    try { if (typeof Floor !== "undefined" && Floor.current) tr = Floor.current(); }
    catch (e) {}
    if (!tr || typeof tr.covers !== "string") return null;
    const lastId = tr.covers.split("..")[1];
    if (!lastId) return null;
    const idx = ordered.findIndex((e) => e.eventId === lastId);
    if (idx < 0) return null;
    return ordered.slice(idx + 1);
  }

  function projectHistory(history, opts) { return StateDeriver.projectHistory(history, opts); }

  // --- Block-170  Let the store clean up
  // This file only says what may go. The bridge owns the store and clears it, once for many events.
  const _roomsSeen = new Set();
  let _bankedOwed = false;

  function _retireCached() {
    _bankedOwed = false;
    for (const fn of (subscribers["ddjp.local.forgot"] || [])) { try { fn({ rooms: Array.from(_roomsSeen) }); } catch (e) {} }
  }

  // The bridge stored it before the door judged it, so it must go again.
  function _bankedLate() {
    _bankedOwed = true;
    for (const fn of (subscribers["ddjp.local.banked"] || [])) { try { fn({}); } catch (e) {} }
  }

  function settleBanked() {
    const aside = _asideOwed;
    _asideOwed = false;
    if (aside) _takeSetAside();
    if (!_bankedOwed) return aside;
    _retireCached();
    return true;
  }
  let _asideOwed = false;

  function _setAsideLate() {
    _asideOwed = true;
    for (const fn of (subscribers["ddjp.local.banked"] || [])) { try { fn({}); } catch (e) {} }
  }

  // Only when the whole stretch is there and fits the save point. Else it waits for the next events, or for the
  // moment that we forget.
  function _takeSetAside() {
    const sb = _shortBase(null);
    if (!sb) return false;
    const aside = _setAsideFromCache(sb.from);
    if (!aside.length) return false;
    const ordered = orderEvents(eventLog), above = new Set(_aboveCut(ordered, sb.from));
    const stretch = orderEvents(ordered.filter((e) => !above.has(e)).concat(aside));
    let st = null;
    try { st = StateDeriver.derive(stretch, _heldBase); } catch (e) { return false; }
    if (_firstDiffering(st, StateDeriver.derive([], sb.from.seed))) return false;
    const judge = _acceptedBy(stretch, _heldBase);
    if (typeof Activity !== "undefined" && Activity.take) Activity.take(aside, judge, {});
    if (typeof History !== "undefined" && History.noteAdds) History.noteAdds(aside, judge);
    return true;
  }

  function settingSince(key) {
    try { return (typeof SettingsProof !== "undefined" && SettingsProof.heldSince) ? SettingsProof.heldSince(key) : null; } catch (e) { return null; }
  }

  // From here on this device holds everything. null: from the start of the room.
  function heldFrom() {
    if (_adopted && typeof _adopted.floorL === "number") return _adopted.floorL + 1;
    if (typeof _trimmedBelow === "number") return _trimmedBelow + 1;
    return null;
  }

  function _droppedReach(prevCut, cut) {
    if (typeof cut !== "number") return undefined;
    return (typeof prevCut === "number" && cut > prevCut) ? { from: prevCut + 1, to: cut } : { to: cut };
  }

  // --- Block-171  Start clean for the next room
  // Everything of one room is cleared here. Something is left behind? No error, only a next room that looks right and
  // is not. The accepted limit comes from Floor, so leaving a room must reset that too.
  function reset() {
    _proofKeep = [];
    eventLog = [];
    _doorRefused.clear();
    _roomsSeen.clear();
    if (typeof Activity !== "undefined") Activity.reset();
    _heldBase = undefined;
    // Or a floor of the last visit counts as proved.
    _heldBaseH = null;
    _moveOnLogged = null;
    _bankedOwed = false;
    _asideOwed = false;
    _derivedLogTrimmed = 0;
    _setAside.clear(); _heldBaseCut = null; _foldFloor = null; _priorFoldFloor = null;
    derivedState = { nowPlaying: null, rotation: [], settings: StateDeriver.defaultSettings() };
    _trimmedBelow = null; _trimmedBoundaryId = null; _headL = null; _headTs = 0;
    _roomHeads.clear(); _doorPerRoom = false;
    _adopted = null;
    _lastGoodFold = null; _pairingFault = null; _ignoredArrivals = null; _shortWithoutFloor = null;
    _historyComplete = null;
    _lastFoldedFloor = null;
    _arrivalTs = null;
    legalIds = null; heldIds = null;
    _lastValidatedCp = null;
    _cannotTellOn = null;
    _seedValidation = { status: "not-yet-run", reason: "no-checkpoint", sig: null, at: 0 };
    _lastStaleRefusal = null; _forkSuspected = false;
    _said.clear(); _revisedLoading.clear();
    Logger.debug("StreamManager: reset");
  }

  // --- Block-172  Answers for the rest of the app
  // Features and screens may not ask the reducer themselves. Lists go out as copies, or a screen could change what the
  // room accepts.

  // true: accepted. false: refused. null: not in this log, so we cannot tell. Never read null as refused.
  function isLegal(eventId) {
    if (!legalIds) return true;
    const id = String(eventId);
    if (legalIds[id]) return true;
    return (heldIds && heldIds[id]) ? false : null;
  }

  function settingRanges() {
    try {
      const out = {};
      const src = StateDeriver.SETTING_RANGES || {};
      for (const k in src) {
        const r = src[k] || {};
        const copy = {};
        for (const f in r) {
          if (typeof r[f] === "function") { try { copy[f] = r[f]().slice(); } catch (e) { copy[f] = []; } }
          else copy[f] = Array.isArray(r[f]) ? r[f].slice() : r[f];
        }
        out[k] = copy;
      }
      return out;
    } catch (e) { return {}; }
  }

  function defaultSettings() {
    try { return StateDeriver.defaultSettings(); } catch (e) { return {}; }
  }

  // No try here on purpose: a new room may not start with empty settings.
  function newRoomSettings() { return StateDeriver.newRoomSettings(); }

  function blockedReasons() {
    try {
      const out = {};
      const src = StateDeriver.BLOCKED_REASONS || {};
      for (const k in src) out[k] = { counts: !!src[k].counts };
      return out;
    } catch (e) { return {}; }
  }

  function serviceAllowed(songKey) {
    // Cannot tell? Then no.
    try { return StateDeriver.serviceAllowed(songKey, (getState() || {}).settings || {}); } catch (e) { return false; }
  }

  function roadTableMet(roads, guests, vips) {
    try { return StateDeriver.roadTableMet(roads, guests, vips) === true; } catch (e) { return false; }
  }

  function reactionOnAir(pi) {
    try { return StateDeriver.reactionOnAir((getState() || {}).nowPlaying || null, pi) === true; } catch (e) { return false; }
  }

  return {
    refusalOf, doorRefusalOf, ingest, normalise, normaliseAll, setDoorScope, doorScope, adoptFloor, floorSeed, on, off, arrivalStamp, getState, getLog, rotationEntries, projectHistory, reset, isLegal, settingRanges,
    defaultSettings, newRoomSettings, blockedReasons,
    serviceAllowed, roadTableMet,
    reactionOnAir,
    trimToFloor, canProve, restoreBelow, fetchBack, proofLog, proofKept, settleBanked, forgettingLicensed, disagreesWithFloor, holdsWholeRoom, heldFrom, settingSince, olderActivity, reproduces, adoptedFloor, _trimState, pairingFault, ignoredArrivals, setAside, setRawReader, shortWithoutFloor, setHistoryComplete, _setLicenceForTest, _setLogForTest, _revisedForTest,
    seedValidation, seedLicensesForget };
})();

Backends.register("backend1", { StreamManager: B1StreamManager });
