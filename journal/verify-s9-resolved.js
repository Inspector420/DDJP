#!/usr/bin/env node
// journal/verify-s9-resolved.js — DRIVE §9's `[RESOLVED]` MARKERS; AN ENTRY LEAVES §9 ONLY WITH ITS CHECK (the list below).
//
// §9 says in its own opening that the markers were assigned **by reading for language claiming a
// fix — a heuristic, never driven.** So cutting a `[RESOLVED]` entry means trusting a marker the
// file says not to trust, and an unverified cut is a deletion. This drives each one against the
// tree instead, and RECORDS THE VERDICT EITHER WAY: a marker that fails here is a finding, not a
// reason to stop.
//
// One check per contradiction. Each names what it ran, so a green is a reading rather than an
// unreached walk — and each carries the claim it is testing in its own text, because a check whose
// subject is only in a commit message is a check nobody can re-anchor.
"use strict";
const fs = require("fs");
const path = require("path");
const APP = path.join(__dirname, "..");
let DOCS = null;
try {
  const up = path.join(APP, "..");
  for (const d of fs.readdirSync(up)) {
    if (/^docs[_-]?\d*$/.test(d) && fs.existsSync(path.join(up, d, "main", "09-roadmap.md"))) DOCS = path.join(up, d);
  }
} catch (e) { /* fall through */ }
if (!DOCS) { console.error("no doc tree found as a sibling"); process.exit(2); }

const app = (f) => fs.readFileSync(path.join(APP, f), "utf8");
// ── UI IS A DIRECTORY NOW, NOT A FILE (repaired after `ddjp_397`) ───────────────────────────
// `ui/interface.js` was split into eleven files at `ddjp_397` and DELETED. Two checks below read
// it by name, so THIS WHOLE VERIFIER HAS THROWN ENOENT ON LINE 1 EVER SINCE — every check in it,
// including Q, which is the one that asserts STATUS's heading agrees with the tree's `?v=` tags.
// Q is exactly the instrument that would have caught the package whose heading said `?v=367` while
// the tree carried `?v=393`, and it was dead for the entire time that drift existed.
//
// It went unnoticed because `tests/run-all.js` discovers `tests/check-*.js` ONLY — this file lives
// in `journal/` and is run by hand. A guard that crashes outside the suite does not report a
// failure; it reports nothing at all, which is worse than red.
//
// REPAIRED BY DERIVING RATHER THAN RENAMING: these read the ui/ DIRECTORY, so the next split moves
// them with it instead of breaking them again. Naming a successor file would have bought exactly
// one split's worth of working.
const uiFiles = () => fs.readdirSync(path.join(APP, "ui"))
  .filter((f) => f.endsWith(".js")).sort();
const uiAll = () => uiFiles().map((f) => app("ui/" + f)).join("\n");
const uiAllCode = () => uiFiles().map((f) => code("ui/" + f)).join("\n");
// STRIP COMMENTS BEFORE SCANNING CODE. Four of this file's first five FAILs were the scan matching
// COMMENTARY — `_seenForTest` survives only in a comment recording that it was deleted, and
// `StateDeriver` appears in `ui/interface.js` only in a comment saying rule D forbids naming it.
// That is v267's own rule (**a scan that matches commentary is testing prose, not code**) arriving
// inside the instrument written to check §9. Reproduced four times in one pass, so it is stripped
// here rather than remembered.
const code = (f) => app(f).replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ");
// AND FOR DOCS, AN ENTRY QUOTING THE TEXT IT CORRECTED IS NOT THAT TEXT SURVIVING. §9's entries
// quote the stale strings they fixed — that is what makes them worked examples — so a live claim
// is an occurrence OUTSIDE a `*"..."*` quotation.
const liveClaim = (f, needle) => {
  const s = doc(f);
  let i = -1, live = 0;
  while ((i = s.indexOf(needle, i + 1)) >= 0) {
    const before = s.slice(Math.max(0, i - 400), i);
    const quoteOpen = (before.match(/\*"/g) || []).length > (before.match(/"\*/g) || []).length;
    if (!quoteOpen) live++;
  }
  return live;
};
const doc = (f) => fs.readFileSync(path.join(DOCS, f), "utf8");
const has = (f, re, where) => { try { return re.test((where === "doc" ? doc : app)(f)); } catch (e) { return null; } };

const results = [];
function check(id, claim, ran, verdict, detail) {
  results.push({ id, claim, ran, verdict, detail });
}

// ── Q — STATUS's heading agrees with the tree's own `?v=` tags ────────────────────────────────
{
  const idx = app("index.html");
  const tags = [...new Set((idx.match(/\?v=(\d+)/g) || []).map((t) => t.slice(3)))];
  const h = doc("STATUS.md").split("\n")[0];
  const m = h.match(/\?v=(\d+)/);
  const agree = tags.length === 1 && m && m[1] === tags[0];
  check("Q", "The failure Q records — a package headed with one `?v=` while the tree carried another — is not present: STATUS's heading agrees with index.html.",
    "read every ?v= tag from index.html (expect one distinct value) and compare against STATUS.md's first line",
    agree ? "HOLDS" : "FAILS", "tree=" + JSON.stringify(tags) + " handoff-heading=" + (m ? m[1] : "none"));
}

// ── S — rule D holds: ui/ does not name the reducer, and the fold lives in features/room.js ────
{
  const ui = uiAllCode();
  const namesReducer = /StateDeriver/.test(ui);
  const foldInFeature = /foldActivity/.test(app("features/room.js"));
  check("S", "J13 was built against the corrected field and never went near rule D: the fold lives in `features/room.js` and `ui/` does not name `StateDeriver`.",
    "grep COMMENT-STRIPPED ui/*.js for StateDeriver; grep features/room.js for foldActivity",
    !namesReducer && foldInFeature ? "HOLDS" : "FAILS", "ui-names-StateDeriver=" + namesReducer + " fold-in-features/room.js=" + foldInFeature);
}

// ── T — CORRECTED IN THE DOCS, OWED IN THE CODE. Both halves are asserted, separately. ─────────
{
  const docsFixed = ["main/03-modules.md", "main/05-matrix.md"].every((f) => {
    const s = doc(f);
    return !/cannot send state events[^.]{0,120}move power levels[^.]{0,200}state_default/i.test(s);
  });
  const header = app("backends/backend1/ranks.js").slice(0, 4000);
  const codeStillOwed = /state_default/.test(header);
  check("T", "Corrected in the docs and OWED in the code — the entry says both, so both are checked: the doc claims are gone AND `ranks.js`'s header is expected to still carry the wrong mechanism.",
    "grep 03-modules.md and 05-matrix.md for the old state_default attribution; read the first 4k of ranks.js for it",
    docsFixed ? "HOLDS" : "FAILS",
    "docs-corrected=" + docsFixed + " ranks.js-header-still-owed=" + codeStillOwed +
    (codeStillOwed ? " (owed, as the entry states)" : " (the owed half appears DISCHARGED — the entry is now understating the tree)"));
}

// ── U — RULED 2A (ddjp_423): ui/ MAY read ServerClock; the two statements saying otherwise are gone.
{
  const claims = [app("ui/player.js"), app("tests/check-playhead.js")]
    .some((x) => /ServerClock is on ui\/'s forbidden list|ui\/ may not touch ServerClock/.test(x));
  const cb = app("tests/check-boundaries.js").match(/const UI_FORBIDDEN\s*=\s*\[[^\]]*\]/);
  const listed = !!cb && /ServerClock/.test(cb[0]);
  check("U", "Owner ruled ui/ may read ServerClock: neither ui/player.js nor check-playhead still claims rule D forbids it, and rule D's list does not name it.",
    "grep ui/player.js and tests/check-playhead.js for the claim; read UI_FORBIDDEN in check-boundaries.js",
    (!claims && !listed) ? "HOLDS" : "FAILS", "claim-still-present=" + claims + " ServerClock-in-UI_FORBIDDEN=" + listed);
}

// ── V — RULED 3B (ddjp_423): rule D is left as it is. The ruling stands while the list is unchanged.
{
  const cb = app("tests/check-boundaries.js").match(/const UI_FORBIDDEN\s*=\s*\[[^\]]*\]/);
  const unchanged = !!cb && !/\bRanks\b/.test(cb[0]) && /StreamManager/.test(cb[0]);
  check("V", "Owner ruled rule D stays as it is: its list still names the interface globals and still omits Ranks, the gap this entry records.",
    "read UI_FORBIDDEN in check-boundaries.js",
    unchanged ? "HOLDS" : "FAILS", "list-as-recorded=" + unchanged + (unchanged ? "" : " (rule D has changed; re-read this entry)"));
}

// ── W — FIXED (ddjp_423): Room History's "ago" and the loader's fallback measure in SERVER time.
{
  const panels = code("ui/panels.js");
  // RE-POINTED AT ddjp_448, and the old matcher is the lesson: it pinned history's exact line
  // INCLUDING its `: Date.now()` fallback, so it held the device-clock fallback as part of the fixed
  // shape and read the stricter code as a regression. The PROPERTY is what is checked now: history's
  // `now` comes from `_serverNow()`, which reads `ServerClock.serverNow()` and never the device clock.
  const sn = panels.slice(panels.indexOf("function _serverNow()"), panels.indexOf("function agoFromServer("));
  const hist = /const now = _serverNow\(\);[\s\S]{0,4000}_fmtAgo\(h\.at, now\)/.test(panels)
    && /ServerClock\.serverNow\(\)/.test(sn) && !/Date\.now/.test(sn) && sn.length > 0;
  const player = /elapsed = \(\(\(typeof ServerClock !== "undefined" && ServerClock\.serverNow\) \? ServerClock\.serverNow\(\) : Date\.now\(\)\) - w\.startedAt\) \/ 1000/.test(code("ui/player.js"));
  check("W", "Room History hands _fmtAgo a ServerClock now (through `_serverNow`, no device-clock fallback), and the loader's fallback subtracts startedAt from ServerClock rather than the device clock.",
    "read ui/panels.js for the now assignment ahead of _fmtAgo(h.at, now); read ui/player.js's fallback",
    (hist && player) ? "HOLDS" : "FAILS", "history=" + hist + " loader-fallback=" + player);
}

// ── X — CORRECTED IN THE DOCS (ddjp_424): four live descriptions the tree contradicted. ────────
{
  const spec = !/Nothing sends it today/.test(doc("consensus/consensus-models.md"));
  const arch = doc("main/02-architecture.md");
  const layer = !/never reaches past the one directly/.test(arch);
  const map = !/backend2\/\s+empty stub/.test(arch) && !/interface, chatbuffer/.test(arch);
  const header = !/exposes TWO/.test(app("tests/check-boundaries.js").slice(0, 3000));
  const called = /BotSettings\.request\s*\(/.test(code("ui/settings.js"));
  check("X", "The four stale descriptions are gone: the spec no longer says no UI sends a bot request (ui/settings.js calls BotSettings.request), 02-architecture's layer sentence and code map match the tree, and check-boundaries' header no longer claims TWO interface globals.",
    "grep consensus-models.md, 02-architecture.md and check-boundaries.js's header for each old claim; read ui/settings.js for the call",
    (spec && layer && map && header && called) ? "HOLDS" : "FAILS",
    "spec=" + spec + " layer=" + layer + " map=" + map + " header=" + header + " request-still-called=" + called);
}

// ── L — RESOLVED (J05; the marker set at `ddjp_645`): no README names a module nobody wrote, and the contract counts no
// interface globals. The five pre-consolidation names have no definition in the code; backend1's README names them only in
// its record of their removal; `backends/README.md`'s enforcement sentence names the four interface globals and no number.
{
  const GONE = ["VouchVerify", "VouchPolicy", "CompactRecord", "CheckpointEngine", "Recovery"];
  const walk = (d) => fs.readdirSync(path.join(APP, d), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(d, e.name)) : (e.name.endsWith(".js") ? [path.join(d, e.name)] : []));
  const src = ["backends", "core", "features"].flatMap(walk).map((f) => code(f)).join("\n");
  const defined = GONE.filter((n) => new RegExp("\\b(?:const|let|var|function|class)\\s+" + n + "\\b").test(src));
  const b1 = app("backends/backend1/README.md"), cut = b1.indexOf("*(This list named");
  const listed = GONE.filter((n) => cut < 0 || b1.slice(0, cut).indexOf(n) >= 0);
  const recorded = cut >= 0 && /None of them exists/.test(b1.slice(cut));
  const contract = app("backends/README.md");
  const counted = /only the \*\*(?:two|three|four)\*\* interface globals/i.test(contract);
  const four = /may use \*\*only\*\*\s+the interface globals/.test(contract) &&
    ["StreamManager", "MatrixBridge", "MatrixAccount", "Capabilities"].every((n) => contract.indexOf("`" + n + "`") >= 0);
  check("L", "No README names a module nobody wrote, and the contract counts no interface globals: the five pre-consolidation names are defined nowhere, backend1's README names them only in its record of their removal (J05), and `backends/README.md` names the four interface globals with no number.",
    "grep backends/, core/ and features/ (comments stripped) for a definition of each name; read backend1's README before and after its J05 note; read backends/README.md's enforcement sentence",
    (defined.length === 0 && listed.length === 0 && recorded && !counted && four) ? "HOLDS" : "FAILS",
    "defined=" + JSON.stringify(defined) + " listed-as-modules=" + JSON.stringify(listed) + " removal-recorded=" + recorded +
    " counted=" + counted + " names-the-four=" + four);
}

// ── THE LIST ITSELF: every `[RESOLVED]` marker in §9 has exactly one check here, and every check names one ───────
// An entry leaves §9 only where its protection lives elsewhere (§9's opening), and its check leaves in the same change. A
// marker with no check is a claim nobody drives; a check with no marker drives a claim nobody reads. The count printed
// below is this file's own, so neither moved it: until `ddjp_746` both passed in silence. Now the disagreement exits 1 —
// a FAIL that exits 0 is the fourth signature. The markers' own verdicts are unchanged: each is recorded, either way, and
// stops nothing. This file is run by hand, not by the suite (a guard running it is proposed, not decided).
const markersIn = (text) => {
  const at = text.indexOf("\n## 9."), end = text.indexOf("\n## 10.", at + 1);
  if (at < 0) return null;
  const sec = text.slice(at, end < 0 ? undefined : end);
  return [...sec.matchAll(/^\*\*([A-Z]) `\[RESOLVED\]`/gm)].map((m) => m[1]).sort();
};
// The matcher, driven at a fixture first: a marker opening an entry is read; an `[OPEN]` one, a marker quoted mid-line and
// one outside §9 are not. Without this, "no marker found" and "no marker present" read the same.
const FIXTURE = "## 8. x\n\n**Y `[RESOLVED]`. outside\n\n## 9. Contradictions\n\n**Z `[RESOLVED]`. one\n\n**K `[OPEN]`. two\n\n" +
  "a quoted **W `[RESOLVED]`. mid-line\n\n**E `[RESOLVED]`. three\n\n## 10. next\n\n**V `[RESOLVED]`. after\n";
const fixtureRead = JSON.stringify(markersIn(FIXTURE));
const listProblems = [];
if (fixtureRead !== JSON.stringify(["E", "Z"])) listProblems.push("APPLIED — the marker matcher read the fixture as " + fixtureRead +
  ", not [\"E\",\"Z\"]: it would answer for a different list than §9's");
const markers = markersIn(doc("main/09-roadmap.md"));
if (!markers || markers.length === 0) listProblems.push("APPLIED — no `[RESOLVED]` marker was read from the roadmap's §9");
const checked = results.map((r) => r.id).sort();
const dupes = checked.filter((id, i) => checked.indexOf(id) !== i);
const unchecked = (markers || []).filter((id) => checked.indexOf(id) < 0);
const unmarked = checked.filter((id) => (markers || []).indexOf(id) < 0);
if (unchecked.length) listProblems.push("a `[RESOLVED]` marker in §9 has no check here: " + unchecked.join(", "));
if (unmarked.length) listProblems.push("a check here has no `[RESOLVED]` marker in §9: " + unmarked.join(", "));
if (dupes.length) listProblems.push("a marker has more than one check here: " + dupes.join(", "));

// ── Report ─────────────────────────────────────────────────────────────
let fails = 0;
for (const r of results) {
  if (r.verdict !== "HOLDS") fails++;
  console.log(`[${r.id}] ${r.verdict}`);
  console.log(`     claim: ${r.claim}`);
  console.log(`     ran  : ${r.ran}`);
  console.log(`     read : ${r.detail}`);
}
console.log("\n" + results.length + " `[RESOLVED]` markers driven against the tree — " +
  (results.length - fails) + " HOLD, " + fails + " FAIL.");
if (listProblems.length) {
  console.log("[s9-resolved] FAIL — §9's `[RESOLVED]` markers and this file's checks disagree:");
  for (const p of listProblems) console.log("  ✗ " + p);
  process.exit(1);
}
console.log("[s9-resolved] PASS — every `[RESOLVED]` marker in the roadmap's §9 has exactly one check here, and every check " +
  "names one (the matcher driven at a fixture first). Each marker's own verdict is recorded above, either way.");
process.exit(0);
