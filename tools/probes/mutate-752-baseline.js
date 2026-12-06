// tools/probes/mutate-752-baseline.js
// SUBJECT: package `ddjp_752` — step 0b's third package (J155): the owner's bugs 1 and 4, one bug — a tab that comes back
// played again what played while it was away. Files: `features/userqueue.js` (My queue decides only while this client may
// author and is never sent a stale decision; a person's edit owed meanwhile; the plays it did not see, absorbed after the marker
// kept with its list), `backends/backend1/session.js` ("may I author?" first asks whether the tab has just slept),
// `features/playback.js` and `features/room.js` (nothing reaches the room's player before the room has started). Held by
// `check-come-back` and `check-session-awake` PART H. One row per way it could go wrong, each naming the failure it must cause
// (`check-break-verdict` asks the one rule).
//
// JOURNALLED (`_journal.js`) and APPLIED-CHECKED TWICE, as `mutate-751-baseline`: every edit is recorded on disk before it is made
// and cleared only once the original bytes are back; each file must hold exactly its mutated bytes when the guard starts AND when its
// result is read, or the row is VOID. Restored after every row and checked restored by hash. Run only in a fresh copy (HOW-TO-WORK §4).
//
//   node tools/probes/mutate-752-baseline.js            every row
//   node tools/probes/mutate-752-baseline.js U1 S1      named rows
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const { redAsNamed, staysGreen } = require(path.join(__dirname, "_verdict.js"));   // the one rule for "red"
const J = require(path.join(__dirname, "_journal.js"));
const ROOT = path.join(__dirname, "..", "..");
const UQ = "features/userqueue.js", SE = "backends/backend1/session.js", PB = "features/playback.js", RM = "features/room.js";
const CB = "check-come-back", SA = "check-session-awake";
// A row: [id, [[file, anchor, replacement], ...], guard, expected failure text, "RED" | "GREEN"].
const ROWS = [
  // ── My queue decides only while this client may author (F1) ──
  ["U1", [[UQ, "    if (!_mayDecide()) return;   // the present only", "    if (false) return;   // the present only"]],
    CB, "R1 (a shared room): A RELOAD AFTER MY LAST SONG PLAYED SENDS NO JOIN OF IT", "RED"],   // the replay's past states decide again
  ["U2", [[UQ, "      return !(fit && fit.ok === false);\n    } catch (e) { return true; }   // unknown is not a no, as everywhere the gate is read",
           "      return true;\n    } catch (e) { return true; }   // unknown is not a no, as everywhere the gate is read"]],
    CB, "R1 (a shared room): A RELOAD AFTER MY LAST SONG PLAYED SENDS NO JOIN OF IT", "RED"],   // the gate always open
  ["U3", [[UQ, "        if (typeof release === \"function\" && !_mayDecide()) { release(); return; }\n", ""]],
    CB, "R4 (a bot room): A SLEEP WHILE MY SONGS PLAY", "RED"],   // a "none" that came due asleep is sent again, stale
  ["U4", [[UQ, "    if (_owed) return;   // a person's edit waits for LIVE to be decided; it is not a fall-out (`ddjp_752`)\n", ""]],
    CB, "A JOIN PRESSED WHILE THE TAB IS STILL CATCHING UP IS DECLARED ONCE IT IS LIVE", "RED"],   // the Join read as a fall-out
  // U5 RE-ANCHORED AT `ddjp_753`: its line also owes an edit made before the list has loaded; the same line, the same mutation.
  ["U5", [[UQ, "    if (!_mayDecide() || !_loaded) _owed = true;   // decided at LIVE (`_onAuthorReady`) or at the load, not read as a fall-out meanwhile\n", ""]],
    CB, "A JOIN PRESSED WHILE THE TAB IS STILL CATCHING UP IS DECLARED ONCE IT IS LIVE", "RED"],   // nothing owed: the same
  // ── the plays it did not see (F2) ──
  ["S1", [[UQ, "    if (!from || !roomSpaceId) return 0;", "    if (true) return 0;"]],
    CB, "R1 (a shared room): and A leaves My queue, and the log says so", "RED"],   // nothing absorbed: the played song stays on top
  ["S2", [[UQ, "  function _onHistory() { if (roomSpaceId && _live && _savedSeen && _absorbUnseen()) _kick(); }", "  function _onHistory() { }"]],
    CB, "R1 (a shared room): and A leaves My queue, and the log says so", "RED"],   // not asked when song history writes, which is when it has the play
  ["S3", [[UQ, "{ intent: intent, active: active, seen: _seen }", "{ intent: intent, active: active }"]],
    CB, "R1 (a shared room): THE LIST IS SAVED WITH ITS MARKER", "RED"],   // the marker never saved
  ["S4", [[UQ, "      if (r.at <= from.at || r.pi === from.pi ||", "      if (r.at > from.at || r.pi === from.pi ||"]],
    CB, "R1 (a shared room): and A leaves My queue, and the log says so", "RED"],   // the comparison flipped: what was missed is kept, what was seen goes
  ["S5", [[UQ, "      _absorbedPis[r.pi] = 1;\n", ""], [UQ, " || _absorbedPis[r.pi]) continue;", ") continue;"]],
    CB, "R3 (a shared room): EACH PLAY IS ABSORBED ONCE", "RED"],   // one play absorbed twice: a second copy dropped
  // ── "may I author?" first asks whether the tab has just slept (F1b) ──
  ["B1", [[SE, "  function mayAuthor() { arrived(); return phaseMayAuthor(_phase); }", "  function mayAuthor() { return phaseMayAuthor(_phase); }"]],
    SA, "H1: THE FIRST QUESTION AFTER A SLEEP IS ANSWERED NOT LIVE", "RED"],   // 751's gate: told LIVE after a sleep
  ["B2", [[SE, "  function mayAuthor() { arrived(); return phaseMayAuthor(_phase); }", "  function mayAuthor() { return phaseMayAuthor(_phase); }"]],
    CB, "R4 (a shared room): THE FIRST QUESTION AFTER A WAKE IS ANSWERED", "RED"],   // the same, seen by a room
  // ── nothing reaches the room's player before the room has started (F3) ──
  ["P1", [[PB, "    if (_pushAfterStart) return;\n", ""]],
    CB, "R6 (a shared room): A ROOM OPENED AGAIN IN THE SAME PAGE PUSHES NO REPLAYED PLAY", "RED"],   // the replay's plays pushed again
  ["P2", [[RM, "Playback.initWiring(eventsChannel, { replayFollows: true });", "Playback.initWiring(eventsChannel);"]],
    CB, "R6 (a shared room): A ROOM OPENED AGAIN IN THE SAME PAGE PUSHES NO REPLAYED PLAY", "RED"],   // the opening does not say so
  ["P3", [[PB, "if (_pushAfterStart) { _pushAfterStart = false; _notifyUI(); }", "if (_pushAfterStart) { _pushAfterStart = false; }"]],
    CB, "R6 (a shared room): A ROOM OPENED AGAIN IN THE SAME PAGE PUSHES NO REPLAYED PLAY", "RED"],   // the present never pushed at the start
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
      const h = J.open("mutate-752-baseline:" + id, file);   // journalled BEFORE the write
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
