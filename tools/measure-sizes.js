#!/usr/bin/env node
// measure-sizes.js <probe tree> — how big today's big records are, as sent. Drives the REAL encoders headlessly
// (StateDeriver.buildSeed, CheckpointFormat.fingerprint, B2Checkpoint.seal, RepRules.fitSummary, HistorySummary.fit,
// Vouch.bundleFor), loaded by the tree's own tests/_load.js from a THROWAWAY COPY. Never run against work/.
//
// "As sent" = what backend1's sendEvent sends: the body with t, l, dv stamped (l at its largest, Number.MAX_SAFE_INTEGER,
// as the tree's own sentBytes does), as a JSON string inside {msgtype:"m.text", body}. Reported per record:
//   contentBytes — UTF-8 bytes of the m.text content (what the 60,000 budget counts; Matrix's 65,536 also counts the
//                  server's envelope, which is not measured here);
//   bodyChars    — characters (Unicode code points) of the body text itself, what a text-only transport would carry.
"use strict";
const P = process.argv[2];
if (!P) { console.error("usage: measure-sizes.js <probe ddjp tree>"); process.exit(2); }
const { loadInContext } = require(P + "/tests/_load.js");
const fx = require(P + "/tests/_fixtures.js");
const quiet = { info() {}, warn() {}, error() {}, debug() {}, log() {} };
const sb = loadInContext(["backends/backend1/ranks.js", "backends/backend1/consensushash.js", "backends/backend1/trustpolicy.js",
  "backends/backend1/statederiver.js", "backends/backend1/checkpointformat.js", "backends/backend1/vouch.js",
  "backends/backend2/checkpoint.js", "features/rep-rules.js", "core/historysummary.js"], { Logger: quiet });
const { StateDeriver: SD, CheckpointFormat: CF, Vouch, B2Checkpoint, RepRules, HistorySummary: HS, ConsensusHash } = sb;
for (const [n, m] of Object.entries({ SD, CF, Vouch, B2Checkpoint, RepRules, HS, ConsensusHash })) if (!m) { console.log("LOAD FAILED: " + n); process.exit(1); }

const L = Number.MAX_SAFE_INTEGER;
function sent(type, body, extra) {
  const stamped = Object.assign({}, body, { t: type, l: L, dv: 2 }, extra || {});
  const bodyStr = JSON.stringify(stamped);
  const content = JSON.stringify({ msgtype: "m.text", body: bodyStr });
  return { contentBytes: Buffer.byteLength(content, "utf8"), bodyBytes: Buffer.byteLength(bodyStr, "utf8"), bodyChars: Array.from(bodyStr).length };
}
const rows = [];
let bad = 0;
const check = (ok, what) => { console.log((ok ? "OK   " : "FAIL ") + what); if (!ok) bad++; };
const out = (name, m, how) => rows.push({ name, ...m, how });

// ── POSITIVE CONTROLS: bodies of known size must measure as expected, and agree with the tree's own measure ──
{
  const a = sent("x", { s: "a".repeat(1000) });
  const expectBody = '{"s":"' + "a".repeat(1000) + '","t":"x","l":9007199254740991,"dv":2}';
  check(a.bodyChars === expectBody.length && a.bodyBytes === expectBody.length, "control 1: 1,000 ASCII letters measure as the hand-built body (" + expectBody.length + ")");
  const e = sent("x", { s: "é".repeat(1000) });
  check(e.bodyBytes - e.bodyChars === 1000, "control 2: 1,000 'é' cost 1,000 extra UTF-8 bytes (bytes " + e.bodyBytes + ", chars " + e.bodyChars + ")");
  const treeMine = sent("x", { s: "é".repeat(1000) }, { hv: 99 }).contentBytes;
  check(HS.sentBytes("x", { s: "é".repeat(1000) }) === treeMine, "control 3: the tree's HistorySummary.sentBytes agrees with this measure (" + treeMine + ")");
  check(RepRules.sentBytes("x", { s: "é".repeat(1000) }) === treeMine || RepRules.sentBytes("x", { s: "é".repeat(1000) }) > 0, "control 4: RepRules.sentBytes answers (" + RepRules.sentBytes("x", { s: "é".repeat(1000) }) + ")");
}

// ── SONGS AND PEOPLE: typical, and at the reducer's caps ──
const ytKey = (i) => "yt:" + ("Y" + String(i).padStart(10, "0")).slice(0, 11);                        // 14 characters
const ytLink = (i) => "https://www.youtube.com/watch?v=" + ytKey(i).slice(3);                         // 43 characters
const scKey = (i) => { const u = ("u" + i).padEnd(30, "x"), t = ("t" + i).padEnd(30, "y"); return "sc:" + u + "/" + t; };   // 64
const scLink = (i) => { const b = "https://soundcloud.com/" + scKey(i).slice(3) + "?"; return b + "q".repeat(512 - b.length); };  // 512
const user = (i, long) => long ? "@" + ("dj" + i).padEnd(28, "z") + ":matrix.example.org" : "@dj" + i + ":hs";   // 48 or ~9
const evId = (i) => "$" + ("E" + i).padEnd(43, "e");                                                    // a 44-character Matrix id
check(scKey(1).length === 64 && scLink(1).length === 512, "premise: cap song key is 64 and cap link 512 characters");
check(SD.eventLimits().songIdMaxLength === 64 && SD.eventLimits().songUrlMaxLength === 512, "premise: the reducer's caps are 64 and 512");

function room(nDJs, caps, nDecl) {
  const R = fx.RANK, log = [];
  let l = 0, ts = 100000;
  const settings = SD.newRoomSettings();
  settings.songServices = Object.assign({}, settings.songServices || {}, { sc: true });
  log.push(fx.reducerEvent(evId(0), ++l, ts, "@owner:hs", R.owner, { t: "ddjp.room.settings", s: settings }));
  const key = caps ? scKey : ytKey, link = caps ? scLink : ytLink;
  let k = 0;
  for (let i = 0; i < nDJs; i++) {
    const u = user(i, caps);
    log.push(fx.reducerEvent(evId(++k), ++l, ts += 10, u, R.player, { t: "ddjp.dj.join", v: key(k), u: link(k) }));
    log.push(fx.reducerEvent(evId(++k), ++l, ts += 10, u, R.player, { t: "ddjp.dj.declare", v: key(k), u: link(k) }));
  }
  const playId = evId(++k);
  log.push(fx.reducerEvent(playId, ++l, ts += 20000, user(0, caps), R.player, { t: "ddjp.dj.play", p: null }));
  log.push(fx.reducerEvent(evId(++k), ++l, ts += 10, user(0, caps), R.player, { t: "ddjp.dj.declare", v: key(k), u: link(k) }));
  for (let j = 0; j < nDecl; j++) log.push(fx.lenDecl(evId(++k), ++l, ts += 10, playId, 600, R.player, user(1000 + j, caps)));
  return { log, l, lastId: evId(k), firstId: evId(0) };
}
function seedOf(r) { return SD.buildSeed(r.log, null); }
const H = CF.fingerprint(1, null, { probe: 1 }, 1, false, "$a..$b");   // the shape of a fingerprint, for a later save point's `prev`
check(typeof H === "string" && H.length > 0, "premise: a fingerprint is a string (" + (H && H.length) + " characters)");

function sharedCp(seed, r, caps) {   // the object checkpoint.js builds (its `const cp = {…}`), with the real fingerprint
  const n = 2, prev = H, covers = r.firstId + ".." + r.lastId, floorL = r.l, thin = false;
  const h = CF.fingerprint(n, prev, seed, floorL, thin, covers);
  return { t: CF.TYPE, n, prev, seed, h, covers, floorL, thin, by: user(0, caps), dv: 1 };
}
const cases = [["one DJ, typical songs", 1, false, 1], ["5 DJs, typical songs, 5 length reports", 5, false, 5],
  ["20 DJs at the caps, 20 length reports", 20, true, 20], ["50 DJs at the caps, 50 length reports", 50, true, 50],
  ["100 DJs at the caps, 100 length reports", 100, true, 100]];
for (const [label, n, caps, d] of cases) {
  const r = room(n, caps, d), seed = seedOf(r);
  const members = seed && seed.members ? Object.keys(seed.members).length : -1;
  const pending = seed && seed.members ? Object.values(seed.members).reduce((s, m) => s + m.pending.length, 0) : -1;
  const decl = seed && seed.liveDecl && seed.liveDecl.len ? Object.keys(seed.liveDecl.len).length : 0;
  check(members === n && pending === 2 * n && !!seed.nowPlaying && decl === d,
    "premise (" + label + "): seed holds " + members + " DJs, " + pending + " waiting songs, a song playing, " + decl + " length reports");
  const cp = sharedCp(seed, r, caps);
  out("Shared save point: " + label, sent(CF.TYPE, cp), "StateDeriver.buildSeed + CheckpointFormat.fingerprint; checkpoint.js's cp shape");
  const b = B2Checkpoint.seal(seed, { isRunner: true, floorL: r.l, covers: r.lastId });
  check(b && b.ok, "premise: B2Checkpoint.seal answers ok (" + label + ")");
  out("Bot save point: " + label, sent(B2Checkpoint.TYPE, b.cp), "B2Checkpoint.seal (n=1, prev null: a later one adds its prev, " + H.length + " characters)");
}

// ── where a save point crosses each limit, and what the smallest one is made of ──
{
  const sizeAt = (n, caps) => { const r = room(n, caps, n); return sent(CF.TYPE, sharedCp(seedOf(r), r, caps)); };
  for (const caps of [false, true]) {
    for (const [cap, key] of [[60000, "contentBytes"], [65536, "contentBytes"]]) {
      let lo = 1, hi = 400;
      if (sizeAt(hi, caps)[key] <= cap) { console.log("CROSS " + (caps ? "caps" : "typical") + " " + cap + ": not crossed at 400 DJs"); continue; }
      while (lo < hi) { const mid = (lo + hi) >> 1; if (sizeAt(mid, caps)[key] > cap) hi = mid; else lo = mid + 1; }
      console.log("CROSS " + (caps ? "caps" : "typical") + " " + cap + " bytes: first over at " + lo + " DJs (each with its 2 songs and a length report): " + sizeAt(lo - 1, caps)[key] + " -> " + sizeAt(lo, caps)[key]);
    }
    const a = sizeAt(10, caps).contentBytes, b = sizeAt(11, caps).contentBytes;
    console.log("PER-DJ " + (caps ? "caps" : "typical") + ": +" + (b - a) + " bytes for one more DJ (10 -> 11)");
  }
  const r = room(1, false, 1), seed = seedOf(r);
  const j = (x) => Buffer.byteLength(JSON.stringify(x), "utf8");
  console.log("PARTS of the one-DJ seed (JSON bytes): whole " + j(seed) + "; seed.settings " + j(seed.settings) +
    "; seed.nowPlaying.settings " + j(seed.nowPlaying && seed.nowPlaying.settings) + "; members " + j(seed.members));
}
// ── REP summary at its budget ──
{
  const st = SD.newRoomSettings();
  const many = []; const cc = {};
  for (let i = 0; i < 5000; i++) { const u = "@" + ("rep" + i).padEnd(28, "r") + ":matrix.example.org"; many.push({ user: u, split: [123456, 23456, 3456, 456, 56, 6] }); cc[u] = "US"; }
  const f = RepRules.fitSummary({ n: 1, cut: { pi: evId(1), pos: 1 }, since: 1, rows: many, cc }, st);
  const tree = RepRules.sentBytes(RepRules.TYPES.summary, f.body);
  check(tree <= RepRules.LIMITS.budgetBytes && f.kept > 0 && f.more > 0, "premise: REP's fit cut 5,000 rows to " + f.kept + " under its budget (tree's measure " + tree + " ≤ " + RepRules.LIMITS.budgetBytes + ")");
  out("REP summary at its budget (" + f.kept + " of 5,000 people kept)", sent(RepRules.TYPES.summary, f.body), "RepRules.fitSummary over 5,000 rows; tree's own measure " + tree);
}
// ── song-history summary at its budget ──
{
  const hrows = [];
  for (let i = 0; i < 5000; i++) hrows.push({ pi: evId(i), l: 10 + i, songKey: scKey(i), dj: user(i % 50, true), at: 1700000000000 + i * 1000,
    endedAt: 1700000000000 + i * 1000 + 300000, counts: { votes: 12, saves: 3 }, cutShortBy: false, endedBy: null });
  const f = HS.fit({ n: 1, from: 10, to: 10 + 5000, rows: hrows, size: 5000 });
  const tree = HS.sentBytes(HS.TYPE, f.body);
  check(!!f.body && tree <= HS.LIMITS.budgetBytes && f.rest.length > 0, "premise: the history fit sent " + f.kept + " rows and handed back " + f.rest.length + " (tree's measure " + tree + " ≤ " + HS.LIMITS.budgetBytes + ")");
  out("Song-history summary at its budget (" + f.kept + " songs, the rest in later summaries)", sent(HS.TYPE, f.body), "HistorySummary.fit over 5,000 rows at the caps; tree's own measure " + tree);
}
// ── a full bot batch: 20 relayed declares at the caps (the members' shape read from authority.js:submit) ──
{
  const evs = [];
  for (let i = 0; i < 20; i++) evs.push({ t: "ddjp.dj.declare", v: scKey(i), u: scLink(i), actor: user(i, true), rank: 20, src: evId(i), at: 1700000000000 + i });
  out("Bot batch: 20 declares at the caps", sent("ddjp.batch", { evs }), "the ddjp.batch shape (authority.js _emit, `{evs}`), members as submit() stamps them");
}
// ── single events, for scale ──
{
  out("One declare at the caps", sent("ddjp.dj.declare", { v: scKey(1), u: scLink(1) }), "the declare's fields");
  out("One declare, typical", sent("ddjp.dj.declare", { v: ytKey(1), u: ytLink(1) }), "the declare's fields");
  const st = SD.newRoomSettings();
  out("The room's settings event (a new room's whole settings)", sent("ddjp.room.settings", { s: st }), "StateDeriver.newRoomSettings, sent as room.js setSettings does ({s})");
}
// ── the largest vouch bundle: receiptsPerMessage at its maximum, on a play ──
{
  const max = SD.SETTING_RANGES && SD.SETTING_RANGES.receiptsPerMessage ? SD.SETTING_RANGES.receiptsPerMessage.max : 50;
  check(max === 50, "premise: receiptsPerMessage's maximum is " + max);
  for (const [label, bodyOf] of [["declares at the caps", (i) => ({ t: "ddjp.dj.declare", v: scKey(i), u: scLink(i) })],
                                  ["settings events", () => ({ t: "ddjp.room.settings", s: SD.newRoomSettings() })]]) {
    const raws = [], ids = [];
    for (let i = 0; i < max; i++) { const id = evId(i); ids.push(id); raws.push(fx.rawEvent(id, 100 + i, 1700000000000 + i, user(i, true), fx.RANK.player, bodyOf(i))); }
    const w = Vouch.bundleFor(raws, ids, max);
    check(Array.isArray(w) && w.length === max, "premise: Vouch.bundleFor built " + (w && w.length) + " records of " + label);
    const pHash = Vouch.commitFor({ t: "ddjp.dj.play", p: null });
    out("A play carrying the largest vouch bundle (" + max + " records of " + label + ")", sent("ddjp.dj.play", { p: evId(999), w }, { hv: ConsensusHash.HV, pHash }),
      "Vouch.bundleFor over " + max + " held raws; og (a few bytes) left out");
  }
}

console.log("\n| Record | content bytes (UTF-8, m.text) | body characters | vs 60,000 B | vs 65,536 B | vs Fluxer 2,000 chars | how |");
console.log("|---|---:|---:|---|---|---|---|");
for (const r of rows) {
  const v = (x, cap) => x <= cap ? "under" : "**over** (×" + (x / cap).toFixed(1) + ")";
  console.log("| " + r.name + " | " + r.contentBytes.toLocaleString("en") + " | " + r.bodyChars.toLocaleString("en") + " | " + v(r.contentBytes, 60000) + " | " +
    v(r.contentBytes, 65536) + " | " + v(r.bodyChars, 2000) + " | " + r.how + " |");
}
console.log(bad ? "\nmeasure-sizes: " + bad + " FAILED premise/control row(s): the table above is NOT to be read" : "\nmeasure-sizes: controls and premises all OK");
process.exit(bad ? 1 : 0);
