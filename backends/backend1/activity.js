// File-002  Activity
// Job:      remembers when each person last did something, also after the events themselves are dropped. For the People tab
//           and for the bot
// Rules:    Rule-133  Take what others need before you forget
// Lessons:  -
// History:  -

// --- Block-008  The latest time for each person
// Only the time for each kind of act, never the act itself. Which kinds count is decided by who reads it. In no save
// point.
const Activity = (function () {
  let _by = Object.create(null);
  let _since = null, _complete = false, _read = 0, _newest = null;   // the oldest and newest time we looked at, and whether that reaches the first event of the room

  function reset() { _by = Object.create(null); _since = null; _complete = false; _read = 0; _newest = null; }

  // The longest time any settings could ask for. Older times go. Not known? Then keep everything.
  function maxWindowMs() {
    try {
      const R = StateDeriver.SETTING_RANGES;
      const top = {};
      for (const k of ["botAfkMs", "queueIdleMs", "botPingMs", "botPresencePingMs"]) top[k] = R[k].max;
      const w = Capabilities.activityWindowMs(top);
      return (typeof w === "number" && isFinite(w) && w > 0) ? w : Infinity;
    } catch (e) { return Infinity; }
  }
  function _groupOf(type, content) {
    try { return (typeof Capabilities !== "undefined" && Capabilities.activityGroupOf) ? Capabilities.activityGroupOf(type, content) : null; }
    catch (e) { return null; }
  }
  function _note(actor, grp, when) {
    if (!actor || grp === null || grp === undefined || typeof when !== "number" || !isFinite(when)) return;
    const row = _by[actor] || (_by[actor] = Object.create(null));
    if (!(grp in row) || when > row[grp]) row[grp] = when;
  }
  function _reach(ts) {
    if (typeof ts !== "number" || !isFinite(ts)) return;
    if (_since === null || ts < _since) _since = ts;
    if (_newest === null || ts > _newest) _newest = ts;
  }
  function prune(nowTs) {
    const now = (typeof nowTs === "number") ? nowTs : _newest;
    const max = maxWindowMs();
    if (typeof now !== "number" || !isFinite(max)) return 0;
    let n = 0;
    for (const a of Object.keys(_by)) {
      const row = _by[a];
      for (const g of Object.keys(row)) if (row[g] < now - max) { delete row[g]; n++; }
      if (!Object.keys(row).length) delete _by[a];
    }
    return n;
  }

  // --- Block-009  Take in, and read

  // isLegal: a refused act counts for nobody. null in a bot room, because there the bot already refused it.
  function take(events, isLegal, opts) {
    for (const e of (Array.isArray(events) ? events : [])) {
      if (!e || typeof e.ts !== "number") continue;
      _reach(e.ts); _read++;
      if (typeof isLegal === "function" && isLegal(e.eventId) === false) continue;
      _note(e.sender, _groupOf(e.type, e.content), e.ts);
    }
    if (opts && opts.complete === true) _complete = true;
    prune();
    return { since: _since, complete: _complete };
  }

  // For a bot room, that reads back past its save point. Every message counts for how far we looked, chat too.
  function noteRaws(raws, logRoomId, opts) {
    for (const raw of (raws || [])) {
      if (!raw || typeof raw.ts !== "number" || !isFinite(raw.ts)) continue;
      _reach(raw.ts); _read++;
      if (!logRoomId || raw.room_id !== logRoomId || !raw.content || typeof raw.content.body !== "string") continue;
      let parsed = null;
      try { parsed = JSON.parse(raw.content.body); } catch (e) { continue; }
      if (!parsed || typeof parsed.t !== "string") continue;
      const acts = (parsed.t === "ddjp.batch") ? (Array.isArray(parsed.evs) ? parsed.evs : []) : [parsed];
      for (const a of acts) {
        if (!a || typeof a.t !== "string" || typeof a.actor !== "string" || !a.actor) continue;
        _note(a.actor, _groupOf(a.t, a), (typeof a.at === "number" && isFinite(a.at)) ? a.at : raw.ts);
      }
    }
    if (opts && opts.complete === true) _complete = true;
    prune();
    return { since: _since, complete: _complete };
  }

  // null: we never looked. That is not the same as nobody.
  function read() {
    if (!_read && !_complete) return null;
    return { by: _by, since: _since, complete: _complete };
  }
  function covered(nowTs, windowMs) {
    if (_complete) return true;
    if (_since === null || typeof nowTs !== "number" || typeof windowMs !== "number") return false;
    return (nowTs - _since) >= windowMs;
  }
  function size() { let n = 0; for (const a of Object.keys(_by)) n += Object.keys(_by[a]).length; return n; }

  return { reset, take, noteRaws, read, covered, maxWindowMs, size };
})();
if (typeof module !== "undefined" && module.exports) module.exports = { Activity };
