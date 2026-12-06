// tools/probes/mutate-750-baseline.js
// SUBJECT: package `ddjp_750` — step 0b's first package (J155): the room format raised by hand for the skip fix (2 -> 3, the format a
// surface of its own), and the two button-vs-engine cases — the queue limit read from the engine by the rule table, the button and
// the personal queue (no copied number), and a skip with nothing playing refused by the engine as by the rule table and a bot room.
// Files: `backends/backend1/matrixbridge.js`, `backends/backend1/statederiver.js`, `backends/backend1/capabilities.js`,
// `features/actions.js`, `features/userqueue.js`. Held by `check-capabilities`, `check-actions`, `check-feature-flow`,
// `check-room-compat` and `check-history-channel`. One row per way it could go wrong, each naming the failure it must cause
// (`check-break-verdict` asks the one rule).
//
// JOURNALLED (`_journal.js`) and APPLIED-CHECKED TWICE, as `mutate-history-channel`: every edit is recorded on disk before it is made
// and cleared only once the original bytes are back; each file must hold exactly its mutated bytes when the guard starts AND when its
// result is read, or the row is VOID. Restored after every row and checked restored by hash. Run only in a fresh copy (HOW-TO-WORK §4).
//
//   node tools/probes/mutate-750-baseline.js            every row
//   node tools/probes/mutate-750-baseline.js Q1 S1      named rows
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const { redAsNamed, staysGreen } = require(path.join(__dirname, "_verdict.js"));   // the one rule for "red"
const J = require(path.join(__dirname, "_journal.js"));
const ROOT = path.join(__dirname, "..", "..");
const MB = "backends/backend1/matrixbridge.js", SD = "backends/backend1/statederiver.js", CA = "backends/backend1/capabilities.js";
const AC = "features/actions.js", UQ = "features/userqueue.js";
const CC = "check-capabilities", CT = "check-actions", FF = "check-feature-flow", RC = "check-room-compat", HC = "check-history-channel";
const DECLARE_ROW = "    \"dj.declare\":    { verb: \"dj.declare\",    run: (a) => Queue.submitSong(a.songKey, a.url) },";
// A row: [id, [[file, anchor, replacement], ...], guard, expected failure text, "RED" | "GREEN"].
const ROWS = [
  // ── the queue limit: the rule table, the button, the personal queue ──
  // Q1 RE-ANCHORED AT `ddjp_751`: the line it mutates became two (an unreadable limit refuses first, the owner's fallback), and
  // its old text occurs nowhere, so it would read VOID. The same mutation on the line that now holds the limit check.
  ["Q1", [[CA, "        return (me.pending || []).length < lim ? OK : no(\"Your queue is full\");", "        return OK;"]],
    CC, "[dj.declare] can.permitted=true but reducer acted=false", "RED"],   // 749's rule table: a declare into a full buffer permitted
  ["Q2", [[CA, "        const lim = _queueLimit();", "        const lim = 2;"], [SD, "  const BUFFER_MAX = 2;", "  const BUFFER_MAX = 3;"]],
    CC, "[dj.declare] can.permitted=false but reducer acted=true", "RED"],   // a copied number in the rule table, the engine's moved
  ["Q3", [[AC, DECLARE_ROW, "    \"dj.declare\":    { verb: \"dj.declare\",    run: (a) => Queue.submitSong(a.songKey, a.url),    avail: (s) => { const m = (s.rotation || []).find((r) => r.user === myId()); return !!m && (m.pending || []).length < 2; }, availReason: \"Your queue is full\" },"],
          [SD, "  const BUFFER_MAX = 2;", "  const BUFFER_MAX = 3;"]],
    CT, "[dj.declare] enabled must equal can().permitted one below the engine's limit", "RED"],   // the button's own `< 2` back
  ["Q4", [[CA, "    queueLimit: () => _queueLimit(),\n", ""]],
    CC, "[queueLimit] the slot answers the engine's limit", "RED"],   // the slot hands the personal queue no limit
  ["U1", [[UQ, "    return (Number.isSafeInteger(n) && n > 0) ? n : 0;", "    return 2;"]],
    FF, "THE WINDOW FOLLOWS THE SLOT", "RED"],   // the personal queue keeps its own copy (749's `const CAP = 2`)
  // ── a skip with nothing playing ──
  ["S1", [[SD, "        if (ev.type === \"ddjp.dj.skip\" && !nowPlaying) { _rej(ev, \"nothing-playing\"); continue; }\n", ""]],
    CC, "[dj.skip] can.permitted=false but reducer acted=true", "RED"],   // 749's fold: the skip starts the head DJ's song
  ["S2", [[SD, "        if (ev.type === \"ddjp.dj.skip\" && !nowPlaying) { _rej(ev, \"nothing-playing\"); continue; }", "        if (ev.type === \"ddjp.dj.skip\" && !nowPlaying && rank < 40) { _rej(ev, \"nothing-playing\"); continue; }"]],
    CC, "[dj.skip] can.permitted=false but reducer acted=true", "RED"],   // refused for the weak only: a VIP still starts the room
  // ── the room format, raised by hand ──
  ["F1", [[MB, "  const ROOM_FORMAT = 3;", "  const ROOM_FORMAT = 2;"]],
    RC, "roomFormat: 3 -> 2", "RED"],   // the rule changed and the format did not: 749's rooms would open
  ["F2", [[MB, "  const ROOM_FORMAT = 3;", "  const ROOM_FORMAT = 2;"]],
    HC, "C (750): A ROOM OF FORMAT 2, AS 749 MADE THEM, IS NOT A DDJP ROOM", "RED"],   // a room 749 made is listed and opened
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
      const h = J.open("mutate-750-baseline:" + id, file);   // journalled BEFORE the write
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
