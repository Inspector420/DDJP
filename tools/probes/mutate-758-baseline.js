// tools/probes/mutate-758-baseline.js
// SUBJECT: package `ddjp_758` — the small fix package before step 3 (J155): My queue under fast changes. Files:
// `backends/backend1/streammanager.js` (the door remembers what it refused, by id, bounded, cleared with the room),
// `backends/backend1/matrixbridge.js` (a send refused at the door is answered "none", at once and in the door's words, so the
// caller's one resend runs) and `features/userqueue.js` (a decided window never counts down again and reads "sent"; a join
// given up retires its attempt records; his two conditions for the resend: refused at the door again, the song waits and My
// queue's line says so, until the song is decided; a refusal whose cause has gone is sent once more on My queue's next tick; a play
// of his drops the entry whose own join was sent, wherever it stands, and one he removed drops nothing else: C6, the follow-up's),
// `features/playback.js` and
// `ui/player.js` (a screen never starts a song the room's clock has already ended: `Playback.endedByClock`, asked by `_followRoom`
// on the way to a load). Held by `check-queue-under-load` (its PART D for the resend, E for C6), `check-room-services` (F, the cause gone),
// `check-late-joiner`; and L1, L2, the keep-one lattice with `ddjp_753`'s sites that 758's rule dominates, by
// `check-move-reaches-room`. One row per way it could go wrong, each naming the failure it must cause (`check-break-verdict` asks
// the one rule).
//
// JOURNALLED (`_journal.js`) and APPLIED-CHECKED TWICE, as `mutate-753-baseline`: every edit is recorded on disk before it is made
// and cleared only once the original bytes are back; each file must hold exactly its mutated bytes when the guard starts AND when its
// result is read, or the row is VOID. Restored after every row and checked restored by hash. Run only in a fresh copy (HOW-TO-WORK §4).
//
//   node tools/probes/mutate-758-baseline.js            every row
//   node tools/probes/mutate-758-baseline.js D1 B2      named rows
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const { redAsNamed, staysGreen } = require(path.join(__dirname, "_verdict.js"));   // the one rule for "red"
const J = require(path.join(__dirname, "_journal.js"));
const ROOT = path.join(__dirname, "..", "..");
const SM = "backends/backend1/streammanager.js", MB = "backends/backend1/matrixbridge.js", UQ = "features/userqueue.js";
const PB = "features/playback.js", PL = "ui/player.js";
const QL = "check-queue-under-load", MR = "check-move-reaches-room", RS = "check-room-services", LJ = "check-late-joiner";
// A row: [id, [[file, anchor, replacement], ...], guard, expected failure text, "RED" | "GREEN"].
const ROWS = [
  // ── a send refused at the door is answered as one that did not land (C1) ──
  ["D1", [[SM, "      _doorRefused.set(String(raw.event_id), err);\n", ""]],
    QL, "NO SEND OF HIS REFUSED AT THE DOOR IS ANSWERED \"yes\"", "RED"],   // the door forgets: its refusal reads as accepted again
  ["D2", [[MB, "      if (w0) { _answers.delete(id); clearTimeout(w0.timer); try { w0.resolve(da); } catch (e) {} return; }\n", ""]],
    QL, "NO SEND OF HIS REFUSED AT THE DOOR IS ANSWERED \"yes\"", "RED"],   // the echo settles it as an accepted act
  ["D3", [[MB, "      { const da = _doorAnswer(id); if (da) { resolve(da); return; } }\n", ""]],
    QL, "A2 (his sitting", "RED"],   // asked after the refusal came back: waits the whole deadline
  ["D4", [[SM, "    return r ? { code: /^backdated/.test(r) ? \"backdated\" : \"malformed\", text: r } : null;", "    return null;"]],
    QL, "NO SONG OF HIS STANDS IN THE TOP TWO READING \"sent\" TO THE END", "RED"],   // nothing reads the door: the join stays in flight
  // ── a decided window never counts down again (C4) ──
  ["B1", [[UQ, "    if (_timer === null && _settledSig && _settledSig === _topSig() && (inFlight.length || _pendingRemovals.length || _orderInFlight)) return \"sent\";\n", ""]],
    QL, "THE BAR RUNS ONCE", "RED"],   // pending again while the rest of its sends land
  ["B2", [[UQ, "    if (_timer === null && _settledSig && sig === _settledSig) {\n      if (_reconciling) return;",
               "    if (false && _timer === null && _settledSig && sig === _settledSig) {\n      if (_reconciling) return;"]],
    QL, "THE BAR RUNS ONCE", "RED"],   // a room event or a refusal's answer arms a fresh countdown
  // ── a join given up retires its attempt records (C5) ──
  ["C1", [[UQ, "    _attempts = _attempts.filter((a) => a.v !== v);\n", ""]],
    QL, "JOIN STAYS ON", "RED"],   // a resend judged by the old refusal turns Join off
  // ── THE KEEP-ONE LATTICE OF 753's AND 758's SITES (FAILURE-SIGNATURES, the thirty-third; `roles.md` §9's method): since 758, two
  //    sites hold each property and either alone suffices, so `mutate-753-baseline` A1, A2, O1, O2 and this file's B1, B2 are each
  //    green on `check-move-reaches-room` alone; with BOTH of a pair off it must go red, or the property is no longer held ──
  ["L1", [[UQ, "    if (landed && active && _timer === null && _settledSig && _topSig() === _settledSig) {",
               "    if (false && landed && active && _timer === null && _settledSig && _topSig() === _settledSig) {"],
          [UQ, "    if (_timer === null && _settledSig && sig === _settledSig) {\n      if (_reconciling) return;",
               "    if (false && _timer === null && _settledSig && sig === _settledSig) {\n      if (_reconciling) return;"]],
    MR, "M1 (a shared room): THE ROOM SHOWS A MOVE TO THE TOP IN ONE SETTLE", "RED"],   // no window is decided at once: one settle is lost
  ["L2", [[UQ, "    if (_orderInFlight && _orderInFlight.keys[i] === vid) return \"sent\";\n", ""],
          [UQ, "    if (_timer === null && _settledSig && _settledSig === _topSig() && (inFlight.length || _pendingRemovals.length || _orderInFlight)) return \"sent\";\n", ""]],
    MR, "M1 (a shared room): AND THE BAR COUNTS DOWN ONCE", "RED"],   // a decided window reads pending: the bar runs twice
  // ── his conditions for the resend: refused at the door again, the song waits and the line says so (`check-queue-under-load` D) ──
  ["T1", [[UQ, "    const twiceAtDoor = status === \"none\" && code === \"backdated\";", "    const twiceAtDoor = false;"]],
    QL, "D (b): REFUSED TWICE, MY QUEUE'S LINE SAYS SO", "RED"],   // a second door refusal read as any other: silent, Join off
  ["T2", [[UQ, "      _moveNote = \"\\u201C\" + _titleOf(v) + \"\\u201D didn't reach the room: refused twice, it waits in your queue.\";\n", ""]],
    QL, "D (b): REFUSED TWICE, MY QUEUE'S LINE SAYS SO", "RED"],   // no line on My queue
  ["T3", [[UQ, "      _say(\"the room refused \" + v + \" twice at the door (\" + (why || code) + \") \\u2014 it waits in My queue; told on My queue's line\");\n", ""]],
    QL, "D (b): REFUSED TWICE, MY QUEUE'S LINE SAYS SO", "RED"],   // no log line
  // ── the "refused twice" line goes once its song is decided (`check-queue-under-load` D, `check-room-services` F) ──
  ["T5", [[UQ, "    _settleTwiceNote();\n    _notify();\n", "    _notify();\n"]],
    QL, "D (b): AND THE LINE GOES ONCE ITS SONG IS DECIDED", "RED"],   // never asked: the line outlives the waiting
  ["T6", [[UQ, "    if (_declaredIds().indexOf(v) >= 0 || !intent.some((e) => e.songKey === v)) {", "    if (!intent.some((e) => e.songKey === v)) {"]],
    QL, "D (b): AND THE LINE GOES ONCE ITS SONG IS DECIDED", "RED"],   // a song the room now holds is still said to wait
  ["T7", [[UQ, "    if (_declaredIds().indexOf(v) >= 0 || !intent.some((e) => e.songKey === v)) {", "    if (_declaredIds().indexOf(v) >= 0) {"]],
    RS, "F — refused at the door twice, then dropped as the room turned its service off", "RED"],   // a dropped song is still said to wait
  // ── measured: the clear of the decided window in that branch changes nothing a guard or a drive reads. The bar reads "sent" only
  //    while something is on its way, and with the window still decided the next room event decides it at once instead of after a
  //    countdown: either way the song waits, then is sent on the room's next event or his edit (driven both ways at 758) ──
  ["T4", [[UQ, "      _settledSig = \"\";\n      _moveNote = \"\\u201C\"", "      _moveNote = \"\\u201C\""]],
    QL, "", "GREEN"],
  // ── a refusal whose cause has gone is sent once more, on My queue's next tick (RS27 at 758; `check-room-services` F) ──
  ["K1", [[UQ, "    if (again) _clock.set(() => { if (active && roomSpaceId) _kick(); }, 0);", "    if (again) { /* not sent once more */ }"]],
    RS, "F — service-not-allowed: the refused song is dropped (one line) and the next allowed one sent; with the room allowing it again", "RED"],   // never sent once more (nothing else sends it there)
  ["K2", [[UQ, "    if (again) { _retried[v] = code; delete _held[v]; return true; }", "    if (again) { _retried[v] = code; delete _held[v]; return false; }"]],
    RS, "F — queue-full gone by the answer: sent ONCE more (two sends), at once", "RED"],   // out of the rotation it waits for the room's next event
  // ── a screen never starts a song the room's clock has already ended (F2; `check-late-joiner`) ──
  ["J1", [[PL, "      if (over) {", "      if (false) {"]],
    LJ, "A — A SCREEN OPENED 38.3 s INTO A 15 s SONG", "RED"],   // the room player never asks: the finished song starts
  ["J2", [[PB, "    return !!(adv && typeof adv.endsAt === \"number\" && _nowMs() >= adv.endsAt);", "    return false;"]],
    LJ, "A — A SCREEN OPENED 38.3 s INTO A 15 s SONG", "RED"],   // the clock end never counts
  ["J3", [[PB, "    if (maxLen > 0 && _elapsedSec(np) >= maxLen) return true;\n", ""]],
    LJ, "D — NO AGREED LENGTH, A JOINER PAST THE CEILING", "RED"],   // the ceiling never counts
  ["J4", [[PB, "    if (maxLen > 0 && _elapsedSec(np) >= maxLen) return true;\n    let s = null;", "    return true;\n    let s = null;"]],
    LJ, "C — THE CONTROL: A JOINER 5 s INTO THE SONG LOADS IT ONCE", "RED"],   // the other way: every song counts as ended
  ["J5", [[PL, "        _followRoom(Object.assign({}, np, { ended: true }));\n", ""]],
    LJ, "A — IT SHOWS THE ROOM'S WAITING COVER", "RED"],   // nothing loads and nothing covers the player
  ["J6", [[PL, "        Logger.info(\"Player: not starting \"", "        void (\"Player: not starting \""]],
    LJ, "A — ONE LINE IN THE LOG", "RED"],   // said nowhere
  ["J7", [[PL, "over = !_botViewOff() && typeof Playback.endedByClock", "over = typeof Playback.endedByClock"]],
    LJ, "E — THE BOT'S TAB, ITS VIEW OFF, OPENED AFTER THE CLOCK END", "RED"],   // the bot's tab shows the room's waiting cover
  // ── a play of his drops the entry whose own join was sent, wherever it stands (C6, the follow-up's; `check-queue-under-load` E) ──
  ["F1", [[UQ, "    const rec = played ? _joins.find((r) => r.v === played) : null;", "    const rec = null;"]],
    QL, "H, MOVED BELOW THE TOP TWO AND PLAYED WHEN HE SKIPPED, PLAYS ONCE", "RED"],   // looked for in the top two only: it plays again
  ["F2", [[UQ, "      _noteJoin(wantEntries, e.songKey);   // the entry this copy is (`_absorbPlays`)\n", ""]],
    QL, "H, MOVED BELOW THE TOP TWO AND PLAYED WHEN HE SKIPPED, PLAYS ONCE", "RED"],   // no join remembered: the same
  ["F3", [[UQ, "    if (!rec && i < 0 && played) {", "    if (i < 0 && played) {"]],
    QL, "A SONG HE REMOVED THAT PLAYS ANYWAY TAKES NOTHING ELSE WITH IT", "RED"],   // his other entry of it is looked for in the top two and taken
  ["F4", [[UQ, "    if (!rec && _boundHeadEid) {", "    if (_boundHeadEid) {"]],
    QL, "A SONG HE REMOVED THAT PLAYS ANYWAY TAKES NOTHING ELSE WITH IT", "RED"],   // the entry bound to the head is taken instead
  ["F5", [[UQ, "    _settleJoins((np && np.dj === _me() && np.pi !== _lastPi && np.song) ? np.song.songKey : null);\n", ""]],
    QL, "AN ENTRY WHOSE COPY WAS UNDECLARED IS NOT TAKEN FOR A LATER ENTRY'S PLAY", "RED"],   // a record outlives its copy
  ["F6", [[UQ, "    if (playing) allow[playing] = (allow[playing] || 0) + 1;", ""]],
    QL, "H, MOVED BELOW THE TOP TWO AND PLAYED WHEN HE SKIPPED, PLAYS ONCE", "RED"],   // the play's own record retired before it is read
  ["F7", [[UQ, "gone = rs.find((r) => !inWin[r.eid]) || rs[0];", "gone = rs[0];"]],
    QL, "OF TWO ENTRIES OF ONE SONG, THE ONE HE KEPT IN THE TOP TWO IS THE ONE THAT PLAYED", "RED"],   // the kept entry's record retired
  ["F8", [[UQ, "const e = win.find((x) => x.songKey === v && !_joins.some((r) => r.eid === x.eid));", "const e = win.find((x) => x.songKey === v);"]],
    QL, "AND WHEN HE MOVED THE FIRST ONE OUT, THE SECOND IS THE ONE THAT PLAYED", "RED"],   // a second copy counted to the first entry
  // ── measured: the four clears (an eviction, a room's init, resync, destroy) are dominated by `_settleJoins`, which retires every
  //    record of a copy the room no longer holds at the next room change, before any play is read; and a record names an entry of
  //    this room's list, so another room's entries never match one (driven at the follow-up: `check-queue-under-load`,
  //    `check-feature-flow`, `check-move-reaches-room` all pass with the four gone) ──
  ["F9", [[UQ, "    inFlight = []; _pendingRemovals = []; _boundHeadEid = null;   // drop optimistic state so a late echo can't re-add me\n    _joins = [];\n",
               "    inFlight = []; _pendingRemovals = []; _boundHeadEid = null;   // drop optimistic state so a late echo can't re-add me\n"],
          [UQ, "    _joins = [];\n    _live = false;", "    _live = false;"],
          [UQ, "    _joins = [];\n    if (_timer !== null) { _clock.clear(_timer); _timer = null; }\n    _lastTopSig = \"\"; _settledSig = \"\"; _orderInFlight = null;\n    _lastDeclared",
               "    if (_timer !== null) { _clock.clear(_timer); _timer = null; }\n    _lastTopSig = \"\"; _settledSig = \"\"; _orderInFlight = null;\n    _lastDeclared"],
          [UQ, "_pendingRemovals = []; _joins = [];\n", "_pendingRemovals = [];\n"]],
    QL, "", "GREEN"],
  // ── measured: the door's memory need not be cleared for correctness — its keys are event ids, unique across rooms (safe by
  //    construction, `roles.md` §6); the clear only bounds what one room's leave leaves behind ──
  ["R1", [[SM, "    _doorRefused.clear();     // a door's refusals are its room's (`ddjp_758`)\n", ""]],
    QL, "", "GREEN"],
];
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const want = process.argv.slice(2);
// The journal file is the run's own; one this run created and left empty is removed at the end, so a copy the file ran
// in comes back byte for byte (HOW-TO-WORK §4). A journal still holding entries is never removed.
const journalWasThere = fs.existsSync(J.JOURNAL);
process.on("exit", () => {
  try { if (!journalWasThere && JSON.parse(fs.readFileSync(J.JOURNAL, "utf8")).entries.length === 0) fs.unlinkSync(J.JOURNAL); } catch (e) { /* leave it */ }
});
const rec = J.recover();
if (!rec.clean) console.log("recovered a dirty journal from a previous run: " + JSON.stringify(rec.restored.map((r) => r.file)));
let good = 0, bad = 0;
for (const [id, edits, guard, expect, wantMark] of ROWS) {
  if (want.length && want.indexOf(id) < 0) continue;
  // PLANNED IN MEMORY FIRST: every anchor must occur exactly once in the bytes it will be applied to, or nothing is written.
  const files = new Map();
  let voided = null;
  for (const [rel, oldS, newS] of edits) {
    const file = path.join(ROOT, rel);
    if (!files.has(file)) { const o = fs.readFileSync(file, "utf8"); files.set(file, { rel, original: o, mutated: o }); }
    const f = files.get(file);
    const n = f.mutated.split(oldS).length - 1;
    if (n !== 1) { voided = "anchor occurs " + n + " times in " + rel + ": " + JSON.stringify(oldS.slice(0, 60)); break; }
    const next = f.mutated.replace(oldS, () => newS);
    if (next === f.mutated) { voided = "the edit changed nothing in " + rel; break; }
    f.mutated = next;
  }
  if (voided) { console.log("VOID  " + id + " — " + voided); bad++; continue; }
  const handles = [];
  let out = "", code = 0, landed = true, held = true;
  try {
    for (const [file, f] of files) {
      const h = J.open("mutate-758-baseline:" + id, file);   // journalled BEFORE the write
      handles.push(h);
      fs.writeFileSync(file, f.mutated);
    }
    landed = [...files].every(([file, f]) => fs.readFileSync(file, "utf8") === f.mutated);
    if (landed) {
      const r = spawnSync("node", [path.join("tests", guard + ".js")], { cwd: ROOT, encoding: "utf8", timeout: 900000 });
      out = (r.stdout || "") + (r.stderr || ""); code = r.status === null ? 1 : r.status;
      held = [...files].every(([file, f]) => fs.readFileSync(file, "utf8") === f.mutated);   // still there as the result is read
    }
  } finally { for (const h of handles) h.restore(); }
  const restored = [...files].every(([file, f]) => sha(fs.readFileSync(file, "utf8")) === sha(f.original));
  if (!restored) { console.log("ABORT — a file of row " + id + " was not restored"); process.exit(2); }
  if (!landed) { console.log("VOID  " + id + " — an edit did not reach disk"); bad++; continue; }
  if (!held) { console.log("VOID  " + id + " — an edit was gone by the time the result was read"); bad++; continue; }
  if (wantMark === "RED") {
    const v = redAsNamed(code, out, expect);
    if (v.mark === "RED") { good++; console.log("RED   " + id + "  " + guard + "  (" + expect + ")"); }
    else {
      bad++;
      const first = (out.match(/\] FAIL[^\n]*/) || [""])[0].slice(0, 160);
      console.log((v.mark === "WRONG" ? "WRONG " : "GREEN ") + id + "  " + guard + " — expected " + expect + (first ? " — got " + first : "") + (v.why ? " (" + v.why + ")" : ""));
    }
  } else {
    if (staysGreen(code, out)) { good++; console.log("MEASURED " + id + "  " + guard + " stays green"); }
    else { bad++; console.log("RED?  " + id + "  " + guard + " — expected green: " + ((out.match(/\] FAIL[^\n]*/) || [""])[0].slice(0, 160))); }
  }
}
console.log((bad ? "FAIL" : "PASS") + " — " + good + " as expected, " + bad + " not");
process.exit(bad ? 1 : 0);
