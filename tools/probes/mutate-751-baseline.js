// tools/probes/mutate-751-baseline.js
// SUBJECT: package `ddjp_751` — step 0b's second package (J155): the request counter with speed, the queue limit's one fallback,
// and the page test's tool pinned. Files: `backends/backend1/matrixaccount.js` (the counter, one wrapper where the client is
// made), `features/matrixstatus.js` and `ui/panels.js` (Copy log's line), `app.js` and `ui/screens.js` (the two speed lines),
// `backends/backend1/capabilities.js` and `features/userqueue.js` (the fallback), `package.json` and `tests/page-test.js` (the
// pin). Held by `check-request-counter`, `check-speed-lines`, `check-feature-flow` and `check-vendor-build`. One row per way it
// could go wrong, each naming the failure it must cause (`check-break-verdict` asks the one rule). The page test's own boot
// faults are its `--faults` mode (`npm run test:page -- --faults`), not rows here: they need a built bundle and a browser.
//
// JOURNALLED (`_journal.js`) and APPLIED-CHECKED TWICE, as `mutate-750-baseline`: every edit is recorded on disk before it is made
// and cleared only once the original bytes are back; each file must hold exactly its mutated bytes when the guard starts AND when its
// result is read, or the row is VOID. Restored after every row and checked restored by hash. Run only in a fresh copy (HOW-TO-WORK §4).
//
//   node tools/probes/mutate-751-baseline.js            every row
//   node tools/probes/mutate-751-baseline.js R1 L1      named rows
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const { redAsNamed, staysGreen } = require(path.join(__dirname, "_verdict.js"));   // the one rule for "red"
const J = require(path.join(__dirname, "_journal.js"));
const ROOT = path.join(__dirname, "..", "..");
const MA = "backends/backend1/matrixaccount.js", CA = "backends/backend1/capabilities.js", UQ = "features/userqueue.js";
const MS = "features/matrixstatus.js", PN = "ui/panels.js", APP = "app.js", SC = "ui/screens.js", PK = "package.json", PT = "tests/page-test.js";
const RQ = "check-request-counter", SP = "check-speed-lines", FF = "check-feature-flow", VB = "check-vendor-build";
const FETCH_LINE = "        fetchFn: _countedFetch,   // the request counter (above)\n";
const SAVE = "      _setC(_newClient);\n      await _saveSession(homeserver, response.user_id, response.access_token, response.device_id,\n" +
  "                   response.refresh_token, response.expires_in_ms ? Date.now() + response.expires_in_ms : undefined);\n";
// A row: [id, [[file, anchor, replacement], ...], guard, expected failure text, "RED" | "GREEN"].
const ROWS = [
  // ── the wrapper: where the signed-in client is made ──
  ["R1", [[MA, FETCH_LINE + "      });\n      _setC(_newClient);\n      Logger.info(\"MatrixBridge: restored session as \"", "      });\n      _setC(_newClient);\n      Logger.info(\"MatrixBridge: restored session as \""]],
    RQ, "A PREMISE — THE SIGNED-IN CLIENT IS HANDED A COUNTED FETCH", "RED"],   // a saved session's client uncounted (750's)
  ["R2", [[MA, FETCH_LINE + "      });\n" + SAVE + "      Logger.info(\"MatrixBridge: logged in as \"", "      });\n" + SAVE + "      Logger.info(\"MatrixBridge: logged in as \""]],
    RQ, "C: A TYPED LOGIN'S CLIENT is made with the counter", "RED"],   // a typed login's client uncounted
  ["R3", [[MA, FETCH_LINE + "      });\n" + SAVE + "      Logger.info(\"MatrixBridge: logged in via SSO as \"", "      });\n" + SAVE + "      Logger.info(\"MatrixBridge: logged in via SSO as \""]],
    RQ, "C: SSO'S RETURN makes its client with the counter", "RED"],   // SSO's client uncounted
  ["R4", [[MA, "        const res = await _countedFetch(authUrl, {", "        const res = await fetch(authUrl, {"]],
    RQ, "C: and is counted, as `GET media/thumbnail/*/*`", "RED"],   // a picture's thumbnail around the counter
  ["R5", [[MA, "      const temp = matrixcs.createClient({ baseUrl: homeserver });\n      const response = await temp.login(\"m.login.password\"",
           "      const temp = matrixcs.createClient({ baseUrl: homeserver, fetchFn: _countedFetch });\n      const response = await temp.login(\"m.login.password\""]],
    RQ, "C: THE SHORT-LIVED CLIENTS A SIGN-IN MAKES ARE NOT COUNTED", "RED"],   // the owed gap closed and STATUS left saying it
  ["R6", [[MA, "    const p = globalThis.fetch(resource, init);", "    const p = globalThis.fetch(resource, Object.assign({}, init));"]],
    RQ, "A: THE VERY SAME `resource` AND `init` REACH `fetch`", "RED"],   // the request changed (a copy of its options)
  ["R7", [[MA, "    const p = globalThis.fetch(resource, init);", "    globalThis.fetch(resource, init); const p = globalThis.fetch(resource, init);"]],
    RQ, "A: ONE REQUEST IN, ONE REQUEST OUT", "RED"],   // a request added
  ["R8", [[MA, "    if (mark > _req.marks) { _req.marks = mark; logRequests(); }\n    return p;", "    if (mark > _req.marks) { _req.marks = mark; logRequests(); }\n    return p.then((r) => r);"]],
    RQ, "A: THE PROMISE HANDED BACK IS THE ONE `fetch` RETURNED", "RED"],   // the answer re-wrapped: delayed by a turn
  ["R9", [[MA, "      Promise.resolve(p).then((res) => { if (!res || !res.ok) _noteNotOk(", "      Promise.resolve(p).then((res) => { if (false) _noteNotOk("]],
    RQ, "A: AN ANSWER THAT IS NOT OK IS HANDED BACK UNCHANGED, AND COUNTED BY KIND AND STATUS", "RED"],   // a 429 uncounted
  ["R10", [[MA, "segs.map((s) => (word(s) ? s : \"*\"))", "segs.map((s) => s)"]],
    RQ, "B: THE KINDS", "RED"],   // the ids kept: every room its own kind
  ["R11", [[MA, "segs = segs.slice(/^(v\\d+|r\\d+|unstable)$/.test(segs[2] || \"\") ? 3 : 2);", "segs = segs.slice(2);"]],
    RQ, "B: THE KINDS", "RED"],   // the version kept: `GET v3/sync` beside `GET sync`
  ["R12", [[MA, "    if (mark > _req.marks) { _req.marks = mark; logRequests(); }", "    if (mark > _req.marks) { _req.marks = mark; }"]],
    RQ, "E: ONE LINE AT THE FIRST REQUEST AFTER THE MARK", "RED"],   // no line at the mark
  ["R13", [[MA, "    if (mark > _req.marks) { _req.marks = mark; logRequests(); }", "    { _req.marks = mark; logRequests(); }"]],
    RQ, "E: NO LINE BEFORE THE FIRST 5-MINUTE MARK", "RED"],   // a line on every request
  ["R14", [[PN, "    try { if (typeof MatrixStatus !== \"undefined\" && typeof MatrixStatus.logRequests === \"function\") MatrixStatus.logRequests(); } catch (e) {}\n", ""]],
    RQ, "E: COPY LOG WRITES ONE `Requests:` LINE AT THE COPY", "RED"],   // Copy log no longer asks
  ["R15", [[MS, "MatrixAccount.logRequests();", "void 0;"]],
    RQ, "E: COPY LOG WRITES ONE `Requests:` LINE AT THE COPY", "RED"],   // the status piece no longer passes it on
  // ── the two speed lines ──
  ["T1", [[APP, "    _signInSay();\n", ""]],
    SP, "S: A TYPED LOGIN WRITES ONE `Speed: sign-in to the room list …` LINE", "RED"],   // the sign-in line gone
  ["T2", [[APP, "    if (!_signIn || _signIn.said) return;", "    if (!_signIn) return;"], [APP, "  function _enterLobby() {\n", "  function _enterLobby() {\n    _signInSay();\n"]],
    SP, "S: A TYPED LOGIN WRITES ONE `Speed: sign-in to the room list …` LINE", "RED"],   // written twice
  ["T3", [[APP, "      await MatrixBridge.waitForSync(); _signInAt(\"synced\");\n      await ensureEncryption(); _signInAt(\"checked\");\n      _enterLobby();\n    } catch (err) {\n      Logger.error(\"Login failed: \"",
            "      await MatrixBridge.waitForSync();\n      await ensureEncryption(); _signInAt(\"checked\");\n      _enterLobby();\n    } catch (err) {\n      Logger.error(\"Login failed: \""]],
    SP, "S: A TYPED LOGIN WRITES ONE `Speed: sign-in to the room list …` LINE", "RED"],   // a part missing (the first sync's)
  ["T4", [[APP, "    _signInFrom();\n    const session = await MatrixAccount.restoreSession();", "    const session = await MatrixAccount.restoreSession();"]],
    SP, "S: A LOAD WITH A SAVED SESSION WRITES ONE", "RED"],   // the reload's sign-in never started
  ["T5", [[SC, "    if (_pendingJoinId !== room.spaceId) return;\n    _pendingJoinId = null;\n    Logger.info(\"Speed: \"",
            "    _pendingJoinId = null;\n    Logger.info(\"Speed: \""]],
    SP, "O: AN OPENING THE PERSON LEFT FOR ANOTHER WRITES NO TIME", "RED"],   // a left opening reports a time
  ["T6", [[SC, "      if (p && p.step === \"loading\" && joinedAt === null) joinedAt = Date.now() - t0;\n", ""]],
    SP, "O: ONE OPENING WRITES ONE LINE", "RED"],   // the channels-joined part gone
  // ── the queue limit's one fallback (the owner's) ──
  ["L1", [[CA, "        if (lim === null) return no(\"The queue limit can't be read\");\n        return (me.pending || []).length < lim ? OK : no(\"Your queue is full\");",
           "        return (lim === null || (me.pending || []).length < lim) ? OK : no(\"Your queue is full\");"]],
    FF, "THE RULE TABLE AND MY QUEUE FALL BACK THE SAME WAY", "RED"],   // 750's rule table: permitted with no limit
  ["L1b", [[CA, "        if (lim === null) return no(\"The queue limit can't be read\");\n", ""]],
    FF, "the rule table's refusal names why", "RED"],   // the refusal line alone gone: `n < null` is false, so it still refuses, for the wrong reason
  ["L2", [[UQ, "    return (Number.isSafeInteger(n) && n > 0) ? n : 0;", "    return (Number.isSafeInteger(n) && n > 0) ? n : 2;"]],
    FF, "THE RULE TABLE AND MY QUEUE FALL BACK THE SAME WAY", "RED"],   // My queue falls back to a number of its own
  ["L3", [[CA, "        if (lim === null) return no(\"The queue limit can't be read\");", "        if (lim === null) return no(\"Your queue is full\");"]],
    FF, "the rule table's refusal names why", "RED"],   // refused, but for a reason that is not the one
  ["L4", [[CA, "        if (typeof Logger !== \"undefined\") Logger.warn(\"Capabilities: the engine's queue limit can't be read", "        if (false) Logger.warn(\"Capabilities: the engine's queue limit can't be read"]],
    FF, "ONE LOG LINE NAMES THE UNREADABLE LIMIT", "RED"],   // said nowhere
  ["L5", [[CA, "    if (!_limitUnreadSaid) {", "    if (true) {"]],
    FF, "ONE LOG LINE NAMES THE UNREADABLE LIMIT", "RED"],   // said at every read
  // ── the page test's tool ──
  ["P1", [[PK, "\"playwright-core\": \"1.65.1\"", "\"playwright-core\": \"^1.65.1\""]],
    VB, "E: `playwright-core` is a devDependency pinned to ONE EXACT version", "RED"],   // a range: another install, another tool
  ["P2", [[PT, "executablePath: browser.path, headless: true", "headless: true"]],
    VB, "E: the page test DRIVES THE INSTALLED BROWSER", "RED"],   // playwright's own browser asked for (a download)
  ["P3", [[APP, "// app.js — DDJP bootstrap", "// app.js — DDJP bootstrap (see playwright-core)"]],
    VB, "E: NEVER SHIPPED", "RED"],   // a page file naming the developer tool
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
      const h = J.open("mutate-751-baseline:" + id, file);   // journalled BEFORE the write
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
