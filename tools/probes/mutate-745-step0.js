// tools/probes/mutate-745-step0.js
// SUBJECT: package 745, step 0's first part (the owner's plan, final draft 4) — the freeze rule retired and the state
// index renamed. `check-roadmap-gate` keeps refusing an entry with no Kind or one it cannot classify, and its part E refuses a
// `##` heading that sets the freeze rule again (its matcher driven at a fixture first); `check-derived-counts` refuses a LIVE
// index that does not resolve, by name, instead of skipping it; `check-room-compat` reads the state index as `STATUS.md`. One row
// per way it could go wrong, each naming the failure it must cause (`check-break-verdict` asks the one rule).
//
// JOURNALLED (`_journal.js`) and APPLIED-CHECKED TWICE, as `mutate-743-space-tree`: every edit is recorded on disk before it is
// made and cleared only once the original bytes are back; each file must hold exactly its mutated bytes when the guard starts
// AND when its result is read, or the row is VOID. Restored after every row and checked restored by hash. Run only in a fresh
// copy (HOW-TO-WORK §4). The doc files are found beside this tree (`tests/_docs.js`), so the rows follow a renumbered package.
//
//   node tools/probes/mutate-745-step0.js            every row
//   node tools/probes/mutate-745-step0.js E1 L1      named rows
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const { redAsNamed, staysGreen } = require(path.join(__dirname, "_verdict.js"));   // the one rule for "red"
const J = require(path.join(__dirname, "_journal.js"));
const ROOT = path.join(__dirname, "..", "..");
const DOCROOT = require(path.join(ROOT, "tests", "_docs.js")).docRoots().filter((d) => fs.existsSync(path.join(d, "STATUS.md")))[0];
if (!DOCROOT) { console.log("ABORT — no doc tree with STATUS.md beside this one"); process.exit(2); }
const RMAP = path.relative(ROOT, path.join(DOCROOT, "main", "09-roadmap.md"));
const RG = "check-roadmap-gate", DC = "check-derived-counts", RC = "check-room-compat";
// A row: [id, [[file, anchor, replacement], ...], guard, expected failure text, "RED" | "GREEN"].
const ROWS = [
  // ── the freeze rule stays retired (part E, a structural marker) ──
  ["E1", [[RMAP, "## 2. Kind is a label, not an order\n", "## 2. The freeze rule — the one thing that decides the order\n"]],
    RG, "E: the freeze rule is retired", "RED"],                                // §2 sets it again
  ["E2", [[RMAP, "\n## 7. Decisions already made", "\n## 7. Decisions already made, and the freeze rule"]],
    RG, "E: the freeze rule is retired", "RED"],                                // another heading sets it
  ["E3", [["tests/check-roadmap-gate.js", "const FREEZE_HEAD = /^## .*\\bfreeze\\b.*$/gim;", "const FREEZE_HEAD = /^## .*\\bfrost\\b.*$/gim;"]],
    RG, "E: APPLIED", "RED"],                                                   // a matcher that catches nothing
  ["N1", [[RMAP, "## 2. Kind is a label, not an order\n", "## 2. Kind is a label, not an order \n"]],
    RG, "", "GREEN"],                                                           // the control: the same heading, unchanged in kind
  // ── Kind still refused when missing or unknown ──
  // A1: a kept entry with no Kind. J167's (re-anchored at `ddjp_749`, when step 0's entry was deleted: Kind `decision`,
  // heading-shaped, as that one was; Phase 9's plan stays open longest).
  ["A1", [[RMAP, "**Kind.** `decision`.\n\n**Done when.** The owner has approved Phase 9's plan.", "**Done when.** The owner has approved Phase 9's plan."]],
    RG, "A: every job entry must declare a **Kind.**", "RED"],                  // a kept entry with no Kind
  ["B1", [[RMAP, "**Kind.** `derivation` + `ui` + `transport`.", "**Kind.** `derivation` + `baseline` + `transport`."]],
    RG, "B: every Kind token must be one §2 defines", "RED"],                   // a token the vocabulary lacks
  // ── the renamed state index ──
  ["L1", [["tests/check-derived-counts.js", "const LIVE = [\"README.md\", \"STATUS.md\",", "const LIVE = [\"README.md\", \"STATUSX.md\","]],
    DC, "STATUSX.md is a LIVE index on this guard's list and is in no doc tree", "RED"],   // a missing index is refused, not skipped
  ["S1", [["tests/check-room-compat.js", "for (const p of docPaths(\"STATUS.md\"))", "for (const p of docPaths(\"HANDOFF.md\"))"]],
    RC, "the state index could not be read", "RED"],                            // the old name reads nothing
];
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const want = process.argv.slice(2);
const journalWasThere = fs.existsSync(J.JOURNAL);
process.on("exit", () => {
  try { if (!journalWasThere && JSON.parse(fs.readFileSync(J.JOURNAL, "utf8")).entries.length === 0) fs.unlinkSync(J.JOURNAL); } catch (e) { /* leave it */ }
});
const rec = J.recover();
if (!rec.clean) console.log("recovered a dirty journal from a previous run: " + JSON.stringify(rec.restored.map((r) => r.file)));
let good = 0, bad = 0;
for (const [id, edits, guard, expect, wantMark, parts] of ROWS) {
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
      const h = J.open("mutate-745-step0:" + id, file);   // journalled BEFORE the write
      handles.push(h);
      fs.writeFileSync(file, f.mutated);
    }
    landed = [...files].every(([file, f]) => fs.readFileSync(file, "utf8") === f.mutated);
    if (landed) {
      const env = Object.assign({}, process.env, parts ? { HB_PARTS: parts } : {});
      const r = spawnSync("node", [path.join("tests", guard + ".js")], { cwd: ROOT, encoding: "utf8", timeout: 900000, env: env });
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
    if (v.mark === "RED") { good++; console.log("RED   " + id + "  " + guard + (parts ? " [" + parts + "]" : "") + "  (" + expect + ")"); }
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
