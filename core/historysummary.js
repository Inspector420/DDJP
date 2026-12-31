// File-032  Song history summary
// Job:      writes and checks the messages in which the bot tells about old songs. The bot and every device use this same file
// Rules:    Rule-127  Song history never decides anything in the room
//           Rule-005  Believe a bot summary only from the owner level
// Lessons:  -
// History:  -

// --- Block-223  What such a message looks like
// v: the version. n: the number of this summary, each next one is higher. from, to: the part of the room it tells
// about, in positions. count: how many songs the room had up to there, never more than the history keeps. djs: each DJ once.
// rows: every song in that part, and all of them have ended. One row: [play, position, song, place in djs, started, ended,
// votes, saves, how it ended (0 normal, 1 skipped, 2 could not play), reason]. Empty values at the end are left off.
// In the code, pi is the play and l is the position. Do you change this form? Then VERSION must go up:
// devices skip every message that does not fit.
const HistorySummary = (() => {
  const VERSION = 1;
  const TYPE = "ddjp.side.history.summary";
  // Matrix allows 65,536 bytes. We stop earlier, because something is still put around it.
  // budgetBytes must be the same as in RepRules, maxRows and maxCount the same as in History.
  const LIMITS = Object.freeze({ budgetBytes: 60000, maxRows: 5000, maxCount: 5000, maxKey: 200, maxId: 300, maxWhy: 32 });
  const STAMPED = Object.freeze(["t", "l", "dv", "hv"]);   // what the transport adds to every message
  const TRUST = Object.freeze({ channel: "history_owner", minLevel: 99 });   // the channel it must come from, and the level of who sent it
  const ENDED = Object.freeze([false, "dj", "media"]);
  const DEFAULTS = [null, 0, 0, null, null];   // the last five values of a row, when they are left off

  const _own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const _isInt = (n) => typeof n === "number" && isFinite(n) && Math.floor(n) === n && n >= 0 && n <= Number.MAX_SAFE_INTEGER;
  const _isUser = (u) => typeof u === "string" && u.length >= 3 && u.length <= 255 && u.charAt(0) === "@" && u.indexOf(":") > 1;
  const _isId = (s) => typeof s === "string" && s.length > 0 && s.length <= LIMITS.maxId;
  const _isKey = (s) => s === null || (typeof s === "string" && s.length > 0 && s.length <= LIMITS.maxKey);
  const _isWhy = (s) => s === null || (typeof s === "string" && s.length > 0 && s.length <= LIMITS.maxWhy && /^[a-z][a-z0-9_-]*$/.test(s));
  const _stamp = (v) => v === null || (_isInt(v) && v > 0);
  function _cmp(a, b) { if (a.l !== b.l) return a.l - b.l; const x = String(a.pi), y = String(b.pi); return x < y ? -1 : (x > y ? 1 : 0); }

  // --- Block-224  Write one
  function _row(r, djs) {
    let dj = null;
    if (typeof r.dj === "string" && r.dj) { dj = djs.indexOf(r.dj); if (dj < 0) { djs.push(r.dj); dj = djs.length - 1; } }
    const c = r.counts || {};
    const ended = ENDED.indexOf(r.cutShortBy);
    const out = [r.pi, r.l, (typeof r.songKey === "string" && r.songKey) ? r.songKey : null, dj,
      (_isInt(r.at) && r.at > 0) ? r.at : null, (_isInt(r.endedAt) && r.endedAt > 0) ? r.endedAt : null,
      _isInt(c.votes) ? c.votes : 0, _isInt(c.saves) ? c.saves : 0, ended >= 0 ? ended : null,
      (typeof r.endedBy === "string" && r.endedBy) ? r.endedBy : null];
    while (out.length > 5 && out[out.length - 1] === DEFAULTS[out.length - 6]) out.pop();
    return out;
  }
  function summary(o) {
    const rows = (o.rows || []).slice().sort(_cmp);
    const djs = [];
    const enc = rows.map((r) => _row(r, djs));
    return { v: VERSION, n: o.n, from: o.from, to: o.to, count: o.count, djs: djs, rows: enc };
  }
  function utf8Bytes(s) {
    let n = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x80) n += 1; else if (c < 0x800) n += 2;
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) { n += 4; i++; } else n += 3;
    }
    return n;
  }
  function sentBytes(type, body) {
    const stamped = Object.assign({}, body, { t: type, l: Number.MAX_SAFE_INTEGER, dv: 2, hv: 99 });
    return utf8Bytes(JSON.stringify({ msgtype: "m.text", body: JSON.stringify(stamped) }));
  }
  // Takes the oldest rows that fit. The rest is for the next message, which begins at next. Songs on the same position
  // always stay together. Does not even one fit? Then body is null.
  function fit(o) {
    const rows = (o.rows || []).slice().sort(_cmp);
    const cap = _isInt(o.size) && o.size > 0 ? o.size : LIMITS.maxCount;
    const countAt = (typeof o.countAt === "function") ? o.countAt : ((k) => (o.count >= cap ? o.count : Math.max(k, o.count - (rows.length - k))));
    const make = (k) => summary({ n: o.n, from: o.from, to: k < rows.length ? rows[k].l - 1 : o.to, count: countAt(k), rows: rows.slice(0, k) });
    const ok = (k) => sentBytes(TYPE, make(k)) <= LIMITS.budgetBytes;
    if (ok(rows.length)) return { body: make(rows.length), kept: rows.length, rest: [], next: null };
    const cut = (k) => { while (k > 0 && k < rows.length && rows[k - 1].l === rows[k].l) k--; return k; };   // never cut through one position
    let lo = 0, hi = rows.length;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (ok(cut(mid))) lo = mid; else hi = mid - 1; }
    const k = cut(lo);
    if (k === 0) return { body: null, kept: 0, rest: rows, next: rows.length ? rows[0].l : null };
    return { body: make(k), kept: k, rest: rows.slice(k), next: rows[k].l };
  }

  // --- Block-225  Read one
  // One thing wrong, and the whole message is refused.
  function _noReserved(b, reserved) { for (const k of reserved) if (_own(b, k)) return false; return true; }
  function _decodeRow(a, djs) {
    if (!Array.isArray(a) || a.length < 5 || a.length > 10) return null;
    const x = a.concat(DEFAULTS.slice(a.length - 5));
    const [pi, l, songKey, dj, at, endedAt, votes, saves, ended, why] = x;
    if (!_isId(pi) || !_isInt(l) || !_isKey(songKey) || !_stamp(at) || !_stamp(endedAt)) return null;
    if (!(dj === null || (_isInt(dj) && dj < djs.length))) return null;
    if (!_isInt(votes) || !_isInt(saves) || !(ended === null || (_isInt(ended) && ended < ENDED.length)) || !_isWhy(why)) return null;
    const r = { pi: pi, l: l, songKey: songKey, dj: dj === null ? null : djs[dj], at: at, counts: { votes: votes, saves: saves } };
    if (endedAt !== null) r.endedAt = endedAt;
    if (ended !== null) r.cutShortBy = ENDED[ended];
    if (why !== null) r.endedBy = why;
    return r;
  }
  // Use unstamp first. reserved: the fields that such a message may not have. The transport gives that list, and
  // without it nothing is read.
  function read(body, reserved) {
    const b = body;
    if (!b || typeof b !== "object" || Array.isArray(b)) return { ok: false, why: "not an object" };
    if (!Array.isArray(reserved)) return { ok: false, why: "no reserved-field list" };
    if (b.v !== VERSION) return { ok: false, why: "unknown version" };
    if (!_noReserved(b, reserved)) return { ok: false, why: "a reserved field" };
    if (!_isInt(b.n)) return { ok: false, why: "no serial" };
    if (!_isInt(b.from) || !_isInt(b.to) || b.to < b.from) return { ok: false, why: "bad stretch" };
    if (!_isInt(b.count) || b.count > LIMITS.maxCount) return { ok: false, why: "bad count" };
    if (!Array.isArray(b.djs) || b.djs.length > LIMITS.maxRows || !b.djs.every(_isUser) || new Set(b.djs).size !== b.djs.length) return { ok: false, why: "bad DJ table" };
    if (!Array.isArray(b.rows) || b.rows.length > LIMITS.maxRows) return { ok: false, why: "bad rows" };
    const rows = [], pis = new Set();
    for (const a of b.rows) {
      const r = _decodeRow(a, b.djs);
      if (!r) return { ok: false, why: "a bad row" };
      if (r.l < b.from || r.l > b.to) return { ok: false, why: "a row outside the stretch" };
      if (pis.has(r.pi)) return { ok: false, why: "a play twice" };
      if (rows.length && _cmp(rows[rows.length - 1], r) >= 0) return { ok: false, why: "rows out of order" };
      pis.add(r.pi); rows.push(r);
    }
    if (rows.length > b.count) return { ok: false, why: "more rows than songs" };
    return { ok: true, why: null, value: { n: b.n, from: b.from, to: b.to, count: b.count, rows: rows } };
  }
  function unstamp(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) return body;
    const o = {};
    for (const k of Object.keys(body)) if (STAMPED.indexOf(k) < 0) o[k] = body[k];
    return o;
  }

  // --- Block-226  Which one to believe
  function trust(m) {
    const x = m || {};
    if (x.channel !== TRUST.channel) return { ok: false, why: "not the song history channel" };
    if (typeof x.id !== "string" || !x.id || x.id.indexOf("#") >= 0) return { ok: false, why: "not a top-level event (a batch member)" };   // with a # it came inside another message
    if (typeof x.level !== "number" || !(x.level >= TRUST.minLevel)) return { ok: false, why: "its sender is below level " + TRUST.minLevel };
    return { ok: true, why: null };
  }
  function newer(a, b) {
    if (!a) return b || null; if (!b) return a;
    if (a.n !== b.n) return a.n > b.n ? a : b;
    return (a.l || 0) >= (b.l || 0) ? a : b;
  }

  return { VERSION, TYPE, LIMITS, STAMPED, TRUST, summary, fit, read, unstamp, trust, newer, utf8Bytes, sentBytes };
})();
