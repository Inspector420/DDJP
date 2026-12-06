// tools/probes/mutate-753-baseline.js
// SUBJECT: package `ddjp_753` — step 0b's fourth package (J155): the owner's bugs 2 and 3. Files: `features/userqueue.js` (what a
// settle leaves to do goes when the room answers; an order on its way never sent twice and read "sent"; a move owed until the room
// shows it, sent when the tab can act if it still makes sense, else told; nothing saved or decided before the list has loaded, and
// a save with fewer songs only for songs removed or played), `ui/queue.js` (the note on My queue's line), and
// `backends/backend2/runner.js` with `authority.js` (a waiting group's one timer, on the gate's beat). Held by
// `check-move-reaches-room`. One row per way it could go wrong, each naming the failure it must cause (`check-break-verdict` asks
// the one rule).
//
// JOURNALLED (`_journal.js`) and APPLIED-CHECKED TWICE, as `mutate-752-baseline`: every edit is recorded on disk before it is made
// and cleared only once the original bytes are back; each file must hold exactly its mutated bytes when the guard starts AND when its
// result is read, or the row is VOID. Restored after every row and checked restored by hash. Run only in a fresh copy (HOW-TO-WORK §4).
//
//   node tools/probes/mutate-753-baseline.js            every row
//   node tools/probes/mutate-753-baseline.js A1 L4      named rows
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const { redAsNamed, staysGreen } = require(path.join(__dirname, "_verdict.js"));   // the one rule for "red"
const J = require(path.join(__dirname, "_journal.js"));
const ROOT = path.join(__dirname, "..", "..");
const UQ = "features/userqueue.js", UI = "ui/queue.js", RU = "backends/backend2/runner.js", AU = "backends/backend2/authority.js";
const MR = "check-move-reaches-room";
// A row: [id, [[file, anchor, replacement], ...], guard, expected failure text, "RED" | "GREEN"].
const ROWS = [
  // ── what a settle leaves to do goes when the room answers (F1) ──
  ["A1", [[UQ, "    if (landed && active && _timer === null && _settledSig && _topSig() === _settledSig) {",
               "    if (false && landed && active && _timer === null && _settledSig && _topSig() === _settledSig) {"]],
    MR, "", "GREEN"],   // MEASURED GREEN since `ddjp_758` (FAILURE-SIGNATURES, the thirty-third): dominated by `_scheduleReconcile`'s decided-window rule, which decides a decided window at once too; the property is held by `mutate-758-baseline` L1 (both sites off: red)
  ["A2", [[UQ, "    return landed;\n", "    return false;\n"]],
    MR, "", "GREEN"],   // a landing of mine never reported — MEASURED GREEN since `ddjp_758` (FAILURE-SIGNATURES, the thirty-third): dominated by `_scheduleReconcile`'s decided-window rule, which decides a decided window at once too; the property is held by `mutate-758-baseline` L1 (both sites off: red)
  ["A3", [[UQ, "    _settledSig = wantEntries.map((e) => e.eid + \"|\").join(\"\");   // this window has had its decision", "    // (not recorded)"]],
    MR, "M1 (a shared room): THE ROOM SHOWS A MOVE TO THE TOP IN ONE SETTLE", "RED"],   // no window ever counts as decided
  // ── an order on its way (F1) ──
  // O1 RED AGAIN AT `ddjp_758`: declared green earlier in this package (dominated by the decided-window reading, which then read
  // "sent" for any decided window); since 758's later build that reading says "sent" only while something is on its way, and an
  // order on its way is `_orderInFlight` itself, so not remembering it reads "pending" once the joins have landed: load-bearing.
  ["O1", [[UQ, "          _orderInFlight = mine;\n", ""]],
    MR, "M1 (a shared room): AND THE BAR COUNTS DOWN ONCE", "RED"],   // not remembered: the bar counts down again
  ["O2", [[UQ, "    if (_orderInFlight && _orderInFlight.keys[i] === vid) return \"sent\";\n", ""]],
    MR, "", "GREEN"],   // remembered, not shown — MEASURED GREEN since `ddjp_758` (the thirty-third): dominated by `slotState`'s decided-window reading, which reads "sent" for any decided window; the property is held by `mutate-758-baseline` L2 (both sites off: red)
  ["O3", [[UQ, "_follow(r, 1, () => Queue.reorder(order), drop, () => _orderInFlight === mine, drop)",
               "_follow(r, 1, () => Queue.reorder(order), drop, () => _orderInFlight === mine, () => {})"]],
    MR, "M5 CONTROL (a bot room): THE ORDER TOO OLD FOR THE BOT, LONG SONGS", "RED"],   // a released order still "on its way": never sent again
  // ── a move is owed until the room shows it (F2) ──
  ["W1", [[UQ, "    _owedMove = { eids: win.map((e) => e.eid), keys: win.map((e) => e.songKey), what: what || _owedMove.what };", "    void win;"]],
    MR, "M4 (a shared room): FROZEN BEFORE THE SETTLE FOR 120 s", "RED"],   // nothing owed: a lost move says nothing
  ["W2", [[UQ, "      _moveNote = \"Your move didn't reach the room before \\u201C\" + _titleOf(k) + \"\\u201D played.\";", "      _moveNote = null;"]],
    MR, "M4 (a shared room): FROZEN BEFORE THE SETTLE FOR 120 s", "RED"],   // the log line alone, no note
  ["W3", [[UQ, "    if (_owedMove) { if (played && played === _owedMove.keys[0]) _owedMove = null; else _moveFailed(\"before\", played); }",
               "    if (_owedMove) { if (played && played === _owedMove.keys[0]) _owedMove = null; }"]],
    MR, "M4 (a shared room): FROZEN BEFORE THE SETTLE FOR 120 s", "RED"],   // a play overtaking it is not told
  ["W4", [[UQ, "    return _owedMove.eids.every((x) => ids[x]);", "    return !_owedMove.eids.every((x) => ids[x]);"]],
    MR, "M5 CONTROL (a bot room): THE ORDER TOO OLD FOR THE BOT, LONG SONGS", "RED"],   // "still makes sense" flipped: told, though it went
  ["W5", [[UQ, "    if (_declaredIds().slice(0, _owedMove.keys.length).join(\"\\n\") === _owedMove.keys.join(\"\\n\")) _owedMove = null;   // the room shows it", ""]],
    MR, null, "GREEN"],   // measured: dominated in every scene by "its first song played", which discharges it too
  // ── nothing saved or decided before the list has loaded; a save with fewer songs only for a removal or a play (F3) ──
  ["L1", [[UQ, "    if (!_loaded) { _saveOwed = true; return; }\n", ""]],
    MR, "M7b = S4 (a shared room): A LOSS THAT IS NEITHER A REMOVAL NOR A PLAY IS NOT SAVED", "RED"],   // an add before the load saves over it
  ["L2", [[UQ, "    if (!_loaded) return;        // nor before the list has loaded", "    if (false) return;        // nor before the list has loaded"]],
    MR, "M6d (a shared room): A JOIN PRESSED BEFORE A LATE LOAD, ALREADY IN THE ROTATION, DECIDES NOTHING ON THE EMPTY LIST", "RED"],   // decided on the empty list
  ["L3", [[UQ, "    if (!_loaded) { _resyncOwed = true; return; }\n", ""]],
    MR, "M6e (a shared room): THE LATE LOAD AFTER MY LAST SONG PLAYED WHILE I WAS AWAY", "RED"],   // resync ran on nothing: what played away stays
  ["L4", [[UQ, "    intent = list.concat(early);", "    intent = early.length ? early : list;"]],
    MR, "M7 = S4 (a shared room): A SONG ADDED BEFORE THE LOAD LANDS IS KEPT AFTER THE LOADED LIST", "RED"],   // 752's: the load discarded
  ["L5", [[UQ, "    intent = list.concat(early);", "    intent = early.length ? early : list;"], [UQ, "    if (!_base) return [];", "    return [];"]],
    MR, "M7b = S4 (a shared room): A LOSS THAT IS NEITHER A REMOVAL NOR A PLAY IS NOT SAVED", "RED"],   // and no save rule behind it: saved over
  ["L6", [[UQ, "    for (const k in _base) if (_base[k] - (cur[k] || 0) - (_released[k] || 0) > 0) out.push(k);",
               "    for (const k in _base) if (_base[k] - (cur[k] || 0) > 0) out.push(k);"]],
    MR, "S1 CONTROL (a shared room): A DELIBERATE REMOVAL IS SAVED", "RED"],   // "never fewer than loaded": a removal never saved (his correction)
  ["L7", [[UQ, "const before = _topSig(); _release(intent[i].songKey); intent.splice(i, 1);", "const before = _topSig(); intent.splice(i, 1);"]],
    MR, "S1 CONTROL (a shared room): A DELIBERATE REMOVAL IS SAVED", "RED"],   // a removal not counted as one
  ["L8", [[UQ, "    if (i >= 0) { intent.splice(i, 1); dropped = true; _release(played); }", "    if (i >= 0) { intent.splice(i, 1); dropped = true; }"]],
    MR, "S2 (a shared room): A PLAYED SONG LEAVING IS SAVED", "RED"],   // a play not counted as one
  ["L9", [[UQ, "    active = amInRotation() || _joinedEarly === true;", "    active = amInRotation();"]],
    MR, "M6c (a shared room): A JOIN PRESSED BEFORE THE LOAD LANDS STANDS", "RED"],   // the early Join undone by the late resync
  // ── a waiting group's one timer, on the gate's beat (F4) ──
  ["G1", [[RU, "    if (r && typeof r.dueInMs === \"number\" && typeof setTimeout === \"function\") {", "    if (false) {"]],
    MR, "M8 (a bot room): A HIDDEN BOT RELAYS A GROUPED ACT AT ITS DEADLINE", "RED"],   // no timer: the minute-throttled gate again
  ["G2", [[AU, "    if (last < 0) return { sent: 0, waiting: _q.length, dueInMs: _groupDueIn(now) };", "    if (last < 0) return { sent: 0, waiting: _q.length };"]],
    MR, "M8 (a bot room): A HIDDEN BOT RELAYS A GROUPED ACT AT ITS DEADLINE", "RED"],   // an opening with nothing due says nothing of when
  ["G3", [[RU, "      const at = _gateT0 + Math.max(1, Math.ceil((due - _gateT0) / I)) * I;   // the gate's first opening at or after it",
               "      const at = due;"]],
    MR, "M8b CONTROL (a bot room): AN AWAKE BOT'S GROUPED RELAYS GO WHERE THEY WENT", "RED"],   // off the beat: an awake tab's sends move
  // ── the note on My queue's line (ui/queue.js) ──
  ["U1", [[UI, "    H._renderUqClear();\n    _renderMyList();\n    _paintMoveNote();", "    H._renderUqClear();\n    _renderMyList();"]],
    MR, "U: MY QUEUE'S LINE SHOWS A MOVE'S NOTE", "RED"],   // the list's redraw does not paint it
  ["U2", [[UI, ", (UserQueue.moveNote && UserQueue.moveNote()) || null]);", "]);"]],
    MR, "U: MY QUEUE'S LINE SHOWS A MOVE'S NOTE", "RED"],   // not in the record: a note alone redraws nothing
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
      const h = J.open("mutate-753-baseline:" + id, file);   // journalled BEFORE the write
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
