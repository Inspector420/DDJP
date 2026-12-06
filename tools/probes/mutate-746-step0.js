// tools/probes/mutate-746-step0.js
// SUBJECT: package 746, step 0's second part (the owner's plan, final draft 4) — two session roles, and the roadmap's §9
// list held against `journal/verify-s9-resolved.js`. `check-session-roles` holds the two roles (D10) on the front door's choice
// and in its own ruling; the verifier exits 1 when a `[RESOLVED]` marker in §9 has no check, a check has no marker, or a marker
// has two checks, its matcher driven at a fixture first. One row per way it could go wrong, each naming the failure it must
// cause (`check-break-verdict` asks the one rule: the exit code, then the named failure); the controls must stay green.
//
// JOURNALLED (`_journal.js`) and APPLIED-CHECKED TWICE, the runner of `mutate-745-step0`, unchanged but for one thing: a row's
// guard may be a path (`journal/verify-s9-resolved`), run as named, since the verifier is not in `tests/`. Every edit is
// recorded on disk before it is made and cleared only once the original bytes are back; each file must hold exactly its
// mutated bytes when the guard starts AND when its result is read, or the row is VOID. No row plants or deletes a file. Run
// only in a fresh copy (HOW-TO-WORK §4). The doc files are found beside this tree (`tests/_docs.js`).
//
//   node tools/probes/mutate-746-step0.js            every row
//   node tools/probes/mutate-746-step0.js R1 V2      named rows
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
const D = (rel) => path.relative(ROOT, path.join(DOCROOT, rel));
const SH = D("START-HERE.md"), RMAP = D("main/09-roadmap.md");
const SR = "check-session-roles", V = "journal/verify-s9-resolved", VJS = "journal/verify-s9-resolved.js";
const WORKER = "- **[Worker](session-roles/worker.md)** — building from one statement.\n";
// A row: [id, [[file, anchor, replacement], ...], guard, expected failure text, "RED" | "GREEN"].
const ROWS = [
  // ── the session roles (D10; three since his change at `ddjp_757`, so R1 names three and R2 anchors after the watcher) ──
  ["R1", [[SH, WORKER, WORKER + "- **[Planner](session-roles/planner.md)** — turning a goal into a plan before anything is built.\n"]],
    SR, "A: the front door's choice must name exactly the three session roles", "RED"],   // a retired role back on the choice
  ["R2", [["tests/check-session-roles.js", "  [\"Watcher\", FOLDER + \"/watcher.md\"],\n];", "  [\"Watcher\", FOLDER + \"/watcher.md\"],\n  [\"Milestone closer\", FOLDER + \"/closer.md\"],\n];"]],
    SR, "B: a ruled role has no page to read", "RED"],   // the old ruling put back in the guard, against the two-role tree
  // ── §9's list and the verifier's checks ──
  ["V1", [[RMAP, "**C `[OPEN]`.", "**A `[RESOLVED]`. An entry a session put back.\n\n**C `[OPEN]`."]],
    V, "a `[RESOLVED]` marker in §9 has no check here: A", "RED"],   // a marker nobody drives
  ["V2", [[RMAP, "**Q `[RESOLVED]`.", "**Q `[OPEN]`."]],
    V, "a check here has no `[RESOLVED]` marker in §9: Q", "RED"],   // a check that drives a claim nobody reads
  ["V3", [[VJS, "check(\"S\", \"J13 was built", "check(\"Q\", \"J13 was built"]],
    V, "a marker has more than one check here: Q", "RED"],   // two checks for one marker (S's then unchecked too)
  ["V4", [[VJS, "/^\\*\\*([A-Z]) `\\[RESOLVED\\]`/gm", "/^\\*\\*([A-Z]) `\\[RESOLVED-X\\]`/gm"]],
    V, "APPLIED — the marker matcher read the fixture as []", "RED"],   // a matcher that reads nothing
  // ── controls: nothing that matters changes ──
  ["N1", [[RMAP, "**C `[OPEN]`. Three functions describe", "**C `[OPEN]`. Three functions still describe"]],
    V, "", "GREEN"],   // a kept entry reworded
  ["N2", [[RMAP, "**C `[OPEN]`. Three functions describe", "**C `[OPEN]`. A quoted **A `[RESOLVED]`. in passing. Three functions describe"]],
    V, "", "GREEN"],   // a marker quoted mid-line is not an entry's marker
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
      const h = J.open("mutate-746-step0:" + id, file);   // journalled BEFORE the write
      handles.push(h);
      fs.writeFileSync(file, f.mutated);
    }
    landed = [...files].every(([file, f]) => fs.readFileSync(file, "utf8") === f.mutated);
    if (landed) {
      const env = Object.assign({}, process.env, parts ? { HB_PARTS: parts } : {});
      const r = spawnSync("node", [guard.indexOf("/") >= 0 ? guard + ".js" : path.join("tests", guard + ".js")], { cwd: ROOT, encoding: "utf8", timeout: 900000, env: env });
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
