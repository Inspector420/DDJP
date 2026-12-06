// tools/probes/mutate-design-pointers.js
// SUBJECT: the signed-off design's pointers (`ddjp_757`, the owner's, for the fold-in package): each Phase 8 step from step
// 3 on names its design sections in a `**Design**` field (`main/09-roadmap.md` §The signed-off design), every pointer leads
// to a real section, row, item, text or question in `design/` beside the tree, and `tools/context-for.js` prints them
// whole. Held by `check-design-pointers`. One row per way it could go wrong, each naming the failure it must cause; the
// controls change nothing that matters and must stay green.
//
// Every row but DP9 edits text, in the doc tree (found the way the guards find it, `tests/_docs.js`) or in
// `tools/context-for.js`, journalled (`_journal.js`) and APPLIED-CHECKED TWICE, the runner of `mutate-session-roles.js`:
// each file must hold exactly its mutated bytes when the guard starts AND when its result is read, and is restored and
// checked by hash. DP9 moves `design/` aside for the length of one guard run and moves it back, checked by the hash of
// every paper; a run killed inside DP9 leaves `design/` at `design.dp-moved`: put it back, or discard the copy, as for any
// break file killed mid-row (`HOW-TO-WORK.md` §2).
//
//   node tools/probes/mutate-design-pointers.js            every row
//   node tools/probes/mutate-design-pointers.js DP1 DP9    named rows
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const { redAsNamed, staysGreen } = require(path.join(__dirname, "_verdict.js"));   // the one rule for "red"
const J = require(path.join(__dirname, "_journal.js"));
const ROOT = path.join(__dirname, "..", "..");
const DOCROOT = require(path.join(ROOT, "tests", "_docs.js")).docRoots()
  .filter((d) => fs.existsSync(path.join(d, "START-HERE.md")))[0];
if (!DOCROOT) { console.log("ABORT — no doc tree with START-HERE.md beside this one"); process.exit(2); }
const DESIGN = path.join(ROOT, "..", "design");
if (!fs.existsSync(DESIGN)) { console.log("ABORT — no design/ beside the tree: every row below needs it"); process.exit(2); }
const D = (rel) => path.relative(ROOT, path.join(DOCROOT, rel));
const RM = D("main/09-roadmap.md");
const CF = "tools/context-for.js";
const G = "check-design-pointers";
const MOVE = "@move-design";   // DP9's edit: `design/` moved aside

// J160's whole field, read from the roadmap, so the row deletes exactly what is there
const j160Field = (t) => {
  const s = t.indexOf("#### J160 \u2014 "), e = t.indexOf("\n---\n", s);
  const m = t.slice(s, e).match(/\n\*\*Design\*\*[\s\S]*?\n(?=\n)/);
  return m ? m[0] : "\u0000no J160 field\u0000";
};

const ROWS = [
  // ── C: a pointer that leads nowhere, one row per kind ──
  ["DP1", [[RM, "**Design** 756-SPEC-4-REST.md §3;", "**Design** 756-SPEC-4-REST.md §33;"]],
    G, "C: J158's pointer `756-SPEC-4-REST.md §33` leads nowhere", "RED"],   // a section the paper does not have
  ["DP2", [[RM, "756-SPEC-2-FEATURES.md §2 row P17", "756-SPEC-2-FEATURES.md §2 row P71"]],
    G, "C: J160's pointer `756-SPEC-2-FEATURES.md §2 row P71` leads nowhere", "RED"],   // a row the section does not have
  ["DP3", [[RM, "756-STEP2-QUESTIONS.md Q33", "756-STEP2-QUESTIONS.md Q31"]],
    G, "C: J158's pointer `756-STEP2-QUESTIONS.md Q31` leads nowhere", "RED"],   // a question never put (Q30 and Q31 were not used)
  ["DP4", [[RM, "756-STEP2-PLAN.md §7 item 1;", "756-STEP2-PLAN.md §7 item 11;"]],
    G, "C: J162's pointer `756-STEP2-PLAN.md §7 item 11` leads nowhere", "RED"],   // an item the section does not have
  ["DP5", [[RM, "\"The owner's words with his Q23 answer\"", "\"The owner's words with his Q24 answer\""]],
    G, "C: J159's pointer `756-STEP2-QUESTIONS.md §Sheet (d)'s questions", "RED"],   // a text the section does not hold
  ["DP6", [[RM, "756-SPEC-1-TRANSPORT.md §B6", "756-SPEC-1-TRANSPRT.md §B6"]],
    G, "C: J161's pointer `756-SPEC-1-TRANSPRT.md §B6` leads nowhere", "RED"],   // a paper that does not exist
  // ── B: a step with no field, and a field where no step reads it ──
  ["DP7", [[RM, j160Field, ""]],
    G, "B: J160 is a Phase 8 step from step 3 on and names no `**Design**` sections", "RED"],   // a step's field deleted
  ["DP8", [[RM, "A step's statement still names the exact sections each\nworker reads.\n",
    "A step's statement still names the exact sections each\nworker reads.\n\n**Design** 756-SPEC-4-REST.md §3.\n"]],
    G, "B: a `**Design**` field sits outside an entry's own text", "RED"],   // a field under a section that is no entry
  // ── A: the design is not beside the tree ──
  ["DP9", [[MOVE]],
    G, "A: the signed-off design is not beside the tree", "RED"],   // `design/` missing: FAIL, never skip
  // ── D: context-for prints the fields whole, and keeps the papers out of DOC_RE ──
  ["DP10", [[CF, "  const docText = dfield ? block.replace(dfield.raw, \"\") : block;", "  const docText = block;"]],
    G, "D: `context-for J158`'s DOC SECTIONS reads a paper's name through `DOC_RE`", "RED"],   // the field fed to DOC_RE: names broken
  ["DP11", [[CF, "  if (designLines) out.push(\"\\n\" + designLines.join(\"\\n\"));", ""]],
    G, "D: `context-for J158` prints no DESIGN SECTIONS block", "RED"],   // the block dropped from the report
  // ── controls: nothing that matters changes ──
  ["DP12", [[RM, "**Design** 756-SPEC-4-REST.md §3; 756-SPEC-4-REST.md §4; 756-SPEC-4-REST.md §5;",
    "**Design** 756-SPEC-4-REST.md §4; 756-SPEC-4-REST.md §3; 756-SPEC-4-REST.md §5;"]],
    G, "", "GREEN"],   // two pointers in a field swapped: the tool prints them in the field's order
  ["DP13", [[RM, "756-STEP2-QUESTIONS.md Q33", "756-STEP2-QUESTIONS.md\nQ33"]],
    G, "", "GREEN"],   // a pointer wrapped across two lines
  ["DP14", [[RM, "**Testing in a", "**When testing in a"]],
    G, "", "GREEN"],   // an entry's prose reworded, its field kept
];

const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const designHash = () => fs.existsSync(DESIGN) ? sha(fs.readdirSync(DESIGN).sort()
  .map((f) => f + ":" + sha(fs.readFileSync(path.join(DESIGN, f)))).join("\n")) : null;
const want = process.argv.slice(2);
const journalWasThere = fs.existsSync(J.JOURNAL);
process.on("exit", () => {
  try { if (!journalWasThere && JSON.parse(fs.readFileSync(J.JOURNAL, "utf8")).entries.length === 0) fs.unlinkSync(J.JOURNAL); } catch (e) { /* leave it */ }
});
const rec = J.recover();
if (!rec.clean) console.log("recovered a dirty journal from a previous run: " + JSON.stringify(rec.restored.map((r) => r.file)));
const MOVED = DESIGN + ".dp-moved";
if (fs.existsSync(MOVED)) { console.log("ABORT — " + MOVED + " is here: a run was killed inside DP9; put it back as design/ first"); process.exit(2); }
const design0 = designHash();
let good = 0, bad = 0;
for (const [id, edits, guard, expect, wantMark] of ROWS) {
  if (want.length && want.indexOf(id) < 0) continue;
  const move = edits.length === 1 && edits[0][0] === MOVE;
  // PLANNED IN MEMORY FIRST: every anchor must occur exactly once in the bytes it will be applied to, or nothing is written.
  const files = new Map();
  let voided = null;
  for (const e of move ? [] : edits) {
    const [rel, oldA, newS] = e;
    const file = path.join(ROOT, rel);
    if (!files.has(file)) { const o = fs.readFileSync(file, "utf8"); files.set(file, { rel, original: o, mutated: o }); }
    const f = files.get(file);
    const oldS = typeof oldA === "function" ? oldA(f.mutated) : oldA;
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
    if (move) { fs.renameSync(DESIGN, MOVED); landed = !fs.existsSync(DESIGN) && fs.existsSync(MOVED); }
    for (const [file, f] of files) {
      const h = J.open("mutate-design-pointers:" + id, file);   // journalled BEFORE the write
      handles.push(h);
      fs.writeFileSync(file, f.mutated);
    }
    landed = landed && [...files].every(([file, f]) => fs.readFileSync(file, "utf8") === f.mutated);
    if (landed) {
      const r = spawnSync("node", [path.join("tests", guard + ".js")], { cwd: ROOT, encoding: "utf8", timeout: 240000 });
      out = (r.stdout || "") + (r.stderr || ""); code = r.status === null ? 1 : r.status;
      held = [...files].every(([file, f]) => fs.readFileSync(file, "utf8") === f.mutated) && (!move || !fs.existsSync(DESIGN));
    }
  } finally {
    for (const h of handles) h.restore();
    if (move && fs.existsSync(MOVED) && !fs.existsSync(DESIGN)) fs.renameSync(MOVED, DESIGN);
  }
  const restored = [...files].every(([file, f]) => sha(fs.readFileSync(file, "utf8")) === sha(f.original)) && designHash() === design0;
  if (!restored) { console.log("ABORT — a file of row " + id + " was not restored"); process.exit(2); }
  if (!landed) { console.log("VOID  " + id + " — an edit did not reach disk"); bad++; continue; }
  if (!held) { console.log("VOID  " + id + " — an edit was gone by the time the result was read"); bad++; continue; }
  if (wantMark === "RED") {
    const v = redAsNamed(code, out, expect);
    if (v.mark === "RED") { good++; console.log("RED   " + id + "  " + guard + "  (" + expect + ")"); }
    else {
      bad++;
      const first = (out.match(/✗[^\n]*/) || [""])[0].slice(0, 160);
      console.log((v.mark === "WRONG" ? "WRONG " : "GREEN ") + id + "  " + guard + " — expected " + expect + (first ? " — got " + first : "") + (v.why ? " (" + v.why + ")" : ""));
    }
  } else {
    if (staysGreen(code, out)) { good++; console.log("MEASURED " + id + "  " + guard + " stays green"); }
    else { bad++; console.log("RED?  " + id + "  " + guard + " — expected green: " + ((out.match(/✗[^\n]*/) || [""])[0].slice(0, 160))); }
  }
}
console.log((bad ? "FAIL" : "PASS") + " — " + good + " as expected, " + bad + " not");
process.exit(bad ? 1 : 0);
