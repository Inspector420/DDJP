// File-062  Reputation rules
// Job:      says which votes and saves count for REP, adds them up, and writes and checks the messages of the bot. The bot and
//           every device use this same file. It uses nothing from outside: everything is handed in
// Rules:    Rule-005  Believe a bot summary only from the owner level
// Lessons:  -
// History:  History-021  Why REP is not in the save points

// --- Block-360  The fixed numbers
const RepRules = (() => {
  const VERSION = 1;
  const TYPES = Object.freeze({ summary: "ddjp.side.rep.summary", addition: "ddjp.side.rep.add" });
  const KIND = Object.freeze({ "ddjp.dj.vote": "v", "ddjp.dj.save": "s" });   // the old ddjp.count.set never counts
  // These are no room settings: one bot with other numbers would change the load for everyone.
  const LIMITS = Object.freeze({
    // What we send, with everything around it. Matrix allows 65,536. The same number stands in HistorySummary: change
    // both.
    budgetBytes: 60000,
    spacingMs: 5000,   // at least this long between two messages
    freshAfterPeople: 20,   // more people added than this: send a new summary
    refreshFactor: 1.5,   // after this many intervals, send it again, also when nothing changed
    lookbackFactor: 2,   // devices look back this many intervals
    minIntervalMs: 30 * 60 * 1000,
    heldUnknown: 500,   // votes that wait for their song
  });
  // What the transport adds to every message.
  const STAMPED = Object.freeze(["t", "l", "dv", "hv"]);
  const TRUST = Object.freeze({ channel: "events_owner", rank: "owner" });

  const _own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const _isInt = (n) => typeof n === "number" && isFinite(n) && Math.floor(n) === n && n >= 0 && n <= Number.MAX_SAFE_INTEGER;
  const _isUser = (u) => typeof u === "string" && u.length >= 3 && u.length <= 255 && u.charAt(0) === "@" && u.indexOf(":") > 1;
  const _isId = (s) => typeof s === "string" && s.length > 0 && s.length <= 300;

  // --- Block-361  Does this vote or save count?
  // One vote and one save per person for each time a song plays, not per song. The song must be on air when the vote
  // lands. The cut is the start of the song that played when the last summary was made: that song and later ones are counted
  // on, everything before it is in the summary. A vote that comes late for an earlier song is missed, and never counted twice.
  function kindOf(type) { return (typeof type === "string" && _own(KIND, type)) ? KIND[type] : null; }

  function compareAt(aL, aPi, bL, bPi) {
    if (aL !== bL) return aL < bL ? -1 : 1;
    return String(aPi) < String(bPi) ? -1 : (String(aPi) > String(bPi) ? 1 : 0);
  }
  // No cut means: counted from the start of the room.
  function atOrAfterCut(playing, cut) {
    if (!cut) return true;
    if (!playing || typeof playing.l !== "number" || typeof cut.pos !== "number") return false;
    return compareAt(playing.l, playing.pi, cut.pos, cut.pi) >= 0;
  }

  function receiptOf(voter, pi, kind) { return voter + "\u0000" + pi + "\u0000" + kind; }

  // For a vote that this device does not hold any more. ordered: the songs, oldest first. The answer is false only
  // when
  // the songs prove that it was not on air. null: they cannot tell, and then the vote counts. It never answers true.
  function onAirAmong(ordered, reaction) {
    const r = reaction || {};
    if (!Array.isArray(ordered) || !_isId(r.pi) || typeof r.l !== "number" || typeof r.id !== "string") return null;
    let at = -1;
    for (let i = 0; i < ordered.length; i++) if (ordered[i] && ordered[i].pi === r.pi) { at = i; break; }
    const p = (at >= 0) ? ordered[at] : null;
    if (!p || typeof p.l !== "number") return null;
    if (compareAt(r.l, r.id, p.l, p.pi) <= 0) return false;
    const next = ordered[at + 1];
    if (!next || typeof next.l !== "number") return null;
    if (compareAt(r.l, r.id, next.l, next.pi) >= 0) return false;
    return null;
  }

  function judge(reaction, playing, cut, eligible, onAir) {
    const r = reaction || {};
    const kind = kindOf(r.type);
    if (!kind) return { counts: false, why: "not a reaction" };
    if (!_isUser(r.voter)) return { counts: false, why: "no person" };
    if (!_isId(r.pi)) return { counts: false, why: "names no playing" };
    if (!playing || playing.pi !== r.pi) return { counts: false, why: "not a playing" };
    if (!atOrAfterCut(playing, cut)) return { counts: false, why: "before the cut" };
    if (eligible === false) return { counts: false, why: "not eligible" };
    if (onAir === false) return { counts: false, why: "not on air where it landed" };
    return { counts: true, why: null, kind: kind, self: !!playing.dj && playing.dj === r.voter, dj: playing.dj || null };
  }

  // --- Block-362  Add up
  // The names of who voted are kept for every song. So reading the same vote again changes nothing.
  // Six numbers per person: votes given and received, saves given and received, votes and saves on your own songs.
  function newAccumulator() { return { byPi: Object.create(null), held: [] }; }
  function add(acc, reaction, playing, cut, eligible, onAir) {
    const v = judge(reaction, playing, cut, eligible, onAir);
    if (!v.counts) return { added: false, why: v.why };
    const pi = reaction.pi;
    if (!acc.byPi[pi]) acc.byPi[pi] = { dj: playing.dj || null, l: playing.l, v: Object.create(null), s: Object.create(null) };
    const set = acc.byPi[pi][v.kind];
    if (set[reaction.voter]) return { added: false, why: "already counted" };
    set[reaction.voter] = 1;
    return { added: true, why: null, self: v.self };
  }
  function has(acc, voter, pi, kind) { const p = acc && acc.byPi[pi]; return !!(p && p[kind] && p[kind][voter]); }

  function zero() { return [0, 0, 0, 0, 0, 0]; }
  function plus(a, b) { const o = zero(); for (let i = 0; i < 6; i++) o[i] = (a && a[i] || 0) + (b && b[i] || 0); return o; }
  function contributions(acc) {
    const out = Object.create(null);
    const bump = (u, i) => { if (!out[u]) out[u] = zero(); out[u][i]++; };
    for (const pi of Object.keys(acc ? acc.byPi : {})) {
      const p = acc.byPi[pi];
      for (const k of ["v", "s"]) {
        for (const u of Object.keys(p[k])) {
          const given = k === "v" ? 0 : 2, received = k === "v" ? 1 : 3, self = k === "v" ? 4 : 5;
          if (p.dj && u === p.dj) bump(u, self);
          else { bump(u, given); if (p.dj) bump(p.dj, received); }
        }
      }
    }
    return out;
  }
  // For a rebuild: everyone has a cut of their own, and only what comes after it counts. cutOf(user) gives that cut.
  // Without one, that person gets nothing.
  function contributionsFrom(acc, cutOf) {
    const out = Object.create(null);
    const bump = (u, i, p, pi) => {
      const c = (typeof cutOf === "function") ? cutOf(u) : null;
      if (!c || !atOrAfterCut({ pi: pi, l: p.l }, c)) return;
      if (!out[u]) out[u] = zero();
      out[u][i]++;
    };
    for (const pi of Object.keys(acc ? acc.byPi : {})) {
      const p = acc.byPi[pi];
      for (const k of ["v", "s"]) {
        for (const u of Object.keys(p[k])) {
          const given = k === "v" ? 0 : 2, received = k === "v" ? 1 : 3, self = k === "v" ? 4 : 5;
          if (p.dj && u === p.dj) bump(u, self, p, pi);
          else { bump(u, given, p, pi); if (p.dj) bump(p.dj, received, p, pi); }
        }
      }
    }
    return out;
  }

  // Votes on your own songs are kept apart, so the two switches of the room work at once, also for old votes.
  function shown(split, settings) {
    const s = settings || {};
    const x = split || zero();
    const sv = s.repSelfVotes === true ? (x[4] || 0) : 0;
    const ss = s.repSelfSaves === true ? (x[5] || 0) : 0;
    const VG = (x[0] || 0) + sv, VR = (x[1] || 0) + sv, SG = (x[2] || 0) + ss, SR = (x[3] || 0) + ss;
    return { VG: VG, VR: VR, SG: SG, SR: SR, REP: VG + VR };
  }

  // --- Block-363  Write and read the messages of the bot
  // A summary has a number that goes up (n), the cut, and a row for each active person. An addition (of: which summary)
  // adds people who became active later, with their numbers at that same cut. The last row of a person counts.
  // A row is [user, six numbers], without the zeros at the end. A longer row is refused, so something new gets a field of its
  // own, like the countries (cc). since: how far back the bot counted. more: how many people did not fit.
  function encodeRow(user, split) {
    const n = (split || zero()).slice(0, 6).map((v) => (_isInt(v) ? v : 0));
    while (n.length && n[n.length - 1] === 0) n.pop();
    return [user].concat(n);
  }
  function decodeRow(row) {
    if (!Array.isArray(row) || row.length < 1 || row.length > 7 || !_isUser(row[0])) return null;
    const split = zero();
    for (let i = 1; i < row.length; i++) { if (!_isInt(row[i])) return null; split[i - 1] = row[i]; }
    return { user: row[0], split: split };
  }
  function _cutOk(c) { return !!c && typeof c === "object" && _isId(c.pi) && _isInt(c.pos); }
  function _noReserved(b, reserved) { for (const k of reserved) if (_own(b, k)) return false; return true; }
  function _rows(rows) {
    if (!Array.isArray(rows)) return null;
    const out = [], seen = Object.create(null);
    for (const r of rows) { const d = decodeRow(r); if (!d || seen[d.user]) return null; seen[d.user] = 1; out.push(d); }
    return out;
  }

  function _ccOf(cc, rows) {
    if (!cc || typeof cc !== "object") return null;
    const out = {};
    let n = 0;
    for (const r of rows) if (_own(cc, r[0]) && typeof cc[r[0]] === "string") { out[r[0]] = cc[r[0]]; n++; }
    return n ? out : null;
  }
  function summary(o) {
    const rows = (o.rows || []).map((r) => encodeRow(r.user, r.split));
    const body = { v: VERSION, n: o.n, cut: { pi: o.cut.pi, pos: o.cut.pos }, since: (typeof o.since === "number") ? o.since : null,
      rows: rows, more: o.more || 0 };
    const cc = _ccOf(o.cc, rows);
    if (cc) body.cc = cc;
    return body;
  }
  function addition(o) {
    const rows = (o.rows || []).map((r) => encodeRow(r.user, r.split));
    const body = { v: VERSION, of: o.of, n: o.n, k: o.k, rows: rows };
    const cc = _ccOf(o.cc, rows);
    if (cc) body.cc = cc;
    return body;
  }
  // codes: the codes that are a country. An entry that is wrong is left out, but the message stays good.
  function _readCc(cc, rows, codes) {
    const out = Object.create(null);
    if (!Array.isArray(codes) || !cc || typeof cc !== "object" || Array.isArray(cc)) return out;
    const named = Object.create(null);
    for (const r of rows) named[r.user] = 1;
    for (const u of Object.keys(cc)) if (named[u] && typeof cc[u] === "string" && codes.indexOf(cc[u]) >= 0) out[u] = cc[u];
    return out;
  }
  // Use unstamp first. reserved: the fields that such a message may not have. The transport gives that list, and
  // without it nothing is read.
  function readSummary(body, reserved, codes) {
    const b = body;
    if (!b || typeof b !== "object" || Array.isArray(b)) return { ok: false, why: "not an object" };
    if (!Array.isArray(reserved)) return { ok: false, why: "no reserved-field list" };
    if (b.v !== VERSION) return { ok: false, why: "unknown version" };
    if (!_noReserved(b, reserved)) return { ok: false, why: "a reserved field" };
    if (!_isInt(b.n)) return { ok: false, why: "no serial" };
    if (!_cutOk(b.cut)) return { ok: false, why: "no cut" };
    if (!(b.since === null || _isInt(b.since))) return { ok: false, why: "bad since" };
    if (!_isInt(b.more)) return { ok: false, why: "bad more" };
    const rows = _rows(b.rows);
    if (!rows) return { ok: false, why: "bad rows" };
    return { ok: true, why: null, value: { n: b.n, cut: { pi: b.cut.pi, pos: b.cut.pos }, since: b.since, rows: rows, more: b.more,
      cc: _readCc(b.cc, rows, codes) } };
  }
  function readAddition(body, reserved, codes) {
    const b = body;
    if (!b || typeof b !== "object" || Array.isArray(b)) return { ok: false, why: "not an object" };
    if (!Array.isArray(reserved)) return { ok: false, why: "no reserved-field list" };
    if (b.v !== VERSION) return { ok: false, why: "unknown version" };
    if (!_noReserved(b, reserved)) return { ok: false, why: "a reserved field" };
    if (!_isId(b.of) || !_isInt(b.n) || !_isInt(b.k) || b.k < 1) return { ok: false, why: "names no summary" };
    const rows = _rows(b.rows);
    if (!rows) return { ok: false, why: "bad rows" };
    return { ok: true, why: null, value: { of: b.of, n: b.n, k: b.k, rows: rows, cc: _readCc(b.cc, rows, codes) } };
  }

  function unstamp(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) return body;
    const o = {};
    for (const k of Object.keys(body)) if (STAMPED.indexOf(k) < 0) o[k] = body[k];
    return o;
  }
  function trust(m) {
    const x = m || {};
    if (x.channel !== TRUST.channel) return { ok: false, why: "not the owner-level channel" };
    if (typeof x.id !== "string" || !x.id || x.id.indexOf("#") >= 0) return { ok: false, why: "not a top-level event (a batch member)" };   // with a # it came inside another message
    // senderIs(rank): has the sender this rank or a higher one?
    if (typeof x.senderIs !== "function" || x.senderIs(TRUST.rank) !== true) return { ok: false, why: "its sender is below the rank " + TRUST.rank };
    return { ok: true, why: null };
  }
  function newer(a, b) {
    if (!a) return b || null; if (!b) return a;
    if (a.n !== b.n) return a.n > b.n ? a : b;
    return (a.l || 0) >= (b.l || 0) ? a : b;
  }
  function _mine(sum, additions) { return (additions || []).filter((a) => a && a.of === sum.id && a.n === sum.n).sort((x, y) => x.k - y.k); }
  function published(sum, additions) {
    const out = Object.create(null);
    if (!sum) return out;
    for (const r of sum.rows) out[r.user] = r.split.slice();
    for (const a of _mine(sum, additions)) for (const r of a.rows) out[r.user] = r.split.slice();
    return out;
  }
  // The last message that names a person decides. Named without a country means: this person has none.
  function publishedCountries(sum, additions) {
    const out = Object.create(null);
    if (!sum) return out;
    const take = (m) => { for (const r of m.rows) { const c = m.cc && _own(m.cc, r.user) ? m.cc[r.user] : null; if (c) out[r.user] = c; else delete out[r.user]; } };
    take(sum);
    for (const a of _mine(sum, additions)) take(a);
    return out;
  }

  // --- Block-364  Make it fit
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
  function byRep(rows, settings) {
    return rows.slice().sort((a, b) => {
      const d = shown(b.split, settings).REP - shown(a.split, settings).REP;
      return d !== 0 ? d : (a.user < b.user ? -1 : (a.user > b.user ? 1 : 0));
    });
  }
  // Too big? Then the people with the highest REP go in, and more says how many did not.
  function fitSummary(o, settings) {
    const ordered = byRep(o.rows || [], settings);
    const make = (k) => summary(Object.assign({}, o, { rows: ordered.slice(0, k), more: ordered.length - k }));
    if (sentBytes(TYPES.summary, make(ordered.length)) <= LIMITS.budgetBytes) return { body: make(ordered.length), kept: ordered.length, more: 0 };
    let lo = 0, hi = ordered.length;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (sentBytes(TYPES.summary, make(mid)) <= LIMITS.budgetBytes) lo = mid; else hi = mid - 1; }
    const body = make(lo);
    return { body: body, kept: lo, more: ordered.length - lo, lowestKept: lo ? shown(ordered[lo - 1].split, settings).REP : null };
  }

  // The room can ask for less than 30 minutes, but REP never goes faster. The bot and the devices must both use this,
  // or a device looks back too short.
  function intervalOf(settings) {
    const v = settings ? settings.repSummaryMs : null;
    if (!(typeof v === "number" && isFinite(v) && v > 0)) return null;
    return Math.max(v, LIMITS.minIntervalMs);
  }

  // --- Block-365  How many people is a song blocked for?
  // left: the people it is blocked for. bands: the rank of each person, "vip", "guest" or null.
  // A VIP counts as a guest too. The bot acts only for people with a rank (ranked).
  function geoCount(left, bands) {
    const seen = Object.create(null), all = [], ranked = [];
    let guests = 0, vips = 0;
    for (const p of (Array.isArray(left) ? left : [])) {
      if (!p || typeof p.user !== "string" || typeof p.code !== "string" || seen[p.user]) continue;
      seen[p.user] = true;
      all.push({ user: p.user, code: p.code });
      const b = (bands && typeof bands === "object") ? bands[p.user] : null;
      if (b === "guest" || b === "vip") { ranked.push({ user: p.user, code: p.code }); guests++; if (b === "vip") vips++; }
    }
    const codesOf = (xs) => xs.map((x) => x.code).filter((c, i, a) => a.indexOf(c) === i).sort();
    return { all: all, ranked: ranked, guests: guests, vips: vips, codes: { all: codesOf(all), ranked: codesOf(ranked) } };
  }

  return {
    VERSION, TYPES, KIND, LIMITS, STAMPED, TRUST, intervalOf, geoCount,
    kindOf, compareAt, atOrAfterCut, receiptOf, judge, onAirAmong,
    newAccumulator, add, has, zero, plus, contributions, contributionsFrom,
    shown, encodeRow, decodeRow, summary, addition, readSummary, readAddition, unstamp, trust, newer, published, publishedCountries,
    utf8Bytes, sentBytes, fitSummary,
  };
})();
