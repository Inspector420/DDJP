#!/usr/bin/env node
// tools/double-play.js — ON DEMAND, not a guard and not a break file: it reproduces a known bug, so nothing runs it but a person
// (`ddjp_752`, J155's job; the bug's root fix is step 7's, J162: the bot's claim). Usage, from the code folder:
//   node tools/double-play.js
//
// THE OWNER-PLUS-BOT DOUBLE PLAY, in a SHARED room. The owner (rank 100, writing on the owner channel, 99) and the room's bot
// (99) beside him are both owner-tier, and the five song acts take no rung (the owner's `ddjp_628`), so both take slot 0
// (`Capabilities.staggerMs(rank, jitter, null)`) and the same pre-send pause: at every song change both send the next
// `ddjp.dj.play` at once, at the same position. The fold keeps the one whose event id sorts first and refuses the other
// (`advance-locked`); a tab that receives the loser first says ACCEPTED, then `REVISED … was ACCEPTED, now REFUSED`, and its
// player is handed the song twice (once per play) — the owner's live report, "one revised away, the song loaded twice".
//
// THE WORLD: the tests' own bot-room world (`tests/_botroom.js`) per tab, with the real feature modules `tests/_tabworld.js`
// loads, three tabs (the owner, the bot's account, dj1 with two songs) over one homeserver; one clock and one time-ordered
// scheduler for every tab's timers; a send reaches every tab 300 ms later through the bridge's REAL live timeline handler
// (`MatrixBridge.start()`, the SDK client's `on` recorded), then the server's answer; a player double per tab that reports
// the song's length and end, and counts what the room's push hands it. It prints every next-play sent, each tab's verdicts,
// and the loads per tab, then one line: REPRODUCED (both owner-tier tabs sent each next play) or NOT REPRODUCED.
"use strict";
const path = require("path");
const ROOT = path.join(__dirname, "..");
const B = require(path.join(ROOT, "tests", "_botroom.js"));
const TW = require(path.join(ROOT, "tests", "_tabworld.js"));

const T0 = Date.UTC(2026, 10, 30, 12, 0, 0);
const clock = { now: T0 };
class FDate extends Date { constructor(...a) { if (!a.length) super(clock.now); else super(...a); } static now() { return clock.now; } }
const rel = (t) => ((t - T0) / 1000).toFixed(1) + "s";
const timers = [], devices = [], server = {};
let tseq = 0, evSeq = 0;
const flush = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r)); };
const REAL = { Queue: undefined, Skip: undefined, Playback: undefined, Chat: undefined, Reactions: undefined, MediaLength: undefined,
  MediaBlocked: undefined, ServerClock: undefined, UserQueue: undefined, RoomUpgrade: undefined, BotRuntime: undefined };

function device(name, me) {
  const dev = { name, me, inbox: [], nextAnswer: Infinity, sends: [], log: [], loads: [], entered: false, qs: {} };
  const add = (kind) => (fn, ms) => { const d = Math.max(0, +ms || 0); const t = { id: ++tseq, dev, kind, fn, ms: d, at: clock.now + d, dead: false }; timers.push(t); return t.id; };
  const clear = (id) => { for (const t of timers) if (t.id === id) t.dead = true; };
  dev.ta = { setTimeout: add("timeout"), setInterval: add("interval"), clearTimeout: clear, clearInterval: clear };
  const store = { history: { load: async () => null, persist() {} },
    queue: { load: async (sid) => dev.qs[sid] || null, save() {}, persist: (sid, v) => { dev.qs[sid] = JSON.parse(JSON.stringify(v)); } },
    config: { saveRoom() {} }, noteOldSongs() {} };
  const document = { visibilityState: "visible", hidden: false, addEventListener() {}, removeEventListener() {}, body: { appendChild() {} } };
  const w = B.world({ me, mode: "backend1", server, order: TW.ORDER, opened: false,
    extras: Object.assign({ sessionStorage: TW.tabStore(), Store: store, document, Date: FDate, URL }, REAL, dev.ta) });
  dev.w = w; dev.sb = w.sb;
  for (const k of ["info", "warn", "debug", "error"]) w.sb.Logger[k] = (m) => { dev.log.push([clock.now, String(m)]); };
  const handlers = {};
  w.client.on = (ev, fn) => { (handlers[ev] = handlers[ev] || []).push(fn); };
  w.client.removeListener = () => {};
  try { const p = w.sb.B1MatrixBridge.start(); if (p && p.catch) p.catch(() => {}); } catch (e) {}
  dev.handlers = handlers;
  w.client.sendMessage = async (roomId, content) => {
    const id = "$" + name + "-" + (++evSeq);
    const raw = { type: "m.room.message", event_id: id, room_id: roomId, sender: me, origin_server_ts: clock.now, content: JSON.parse(JSON.stringify(content)) };
    (server[roomId] = server[roomId] || []).push(raw);
    let body = null; try { body = JSON.parse(content.body); } catch (e) { body = null; }
    dev.sends.push({ at: clock.now, id, t: body && body.t, body });
    for (const d of devices) d.inbox.push({ raw, at: clock.now + 300 });
    return { event_id: id };
  };
  devices.push(dev);
  return dev;
}
function deliver(d, raw) {
  const room = d.w.rooms[raw.room_id];
  if (!room) return;
  const ev = Object.assign(B.mev(raw), { status: null, getAssociatedId: () => null });
  room.timeline.push(ev);
  for (const h of (d.handlers["Room.timeline"] || [])) h(ev, room, false, false, { liveEvent: true });
}
function player(dev) {
  const sb = dev.sb, pl = { pi: null, key: null, t: null };
  const viewOff = () => { try { return !!(sb.BotRuntime && sb.BotRuntime.viewOff && sb.BotRuntime.viewOff()); } catch (e) { return false; } };
  sb.Playback.setDurationProvider(() => (pl.key ? { songKey: pl.key, seconds: 60 } : null));
  sb.Playback.onStateChange((np) => {
    if (!np || !np.song || np.ended) { if (pl.t) dev.ta.clearTimeout(pl.t); pl.pi = null; pl.key = null; return; }
    if (pl.pi === np.pi || viewOff()) return;
    if (pl.t) dev.ta.clearTimeout(pl.t);
    pl.pi = np.pi; pl.key = np.song.songKey;
    dev.loads.push({ at: clock.now, pi: np.pi, key: np.song.songKey });
    sb.Playback.setDuration(np.song.songKey, 60);
    pl.t = dev.ta.setTimeout(() => { pl.t = null; sb.Playback.notifyEnded(pl.key, pl.pi); }, Math.max(500, (60 - sb.Playback.elapsedSec(np)) * 1000));
  });
}
async function enter(dev) {
  const sb = dev.sb;
  sb.Room.leave("the world's own entry", { reloading: true });
  player(dev);
  await sb.Room._enterForTest({ name: "the room", spaceId: B.SPACE, channels: dev.w.CH }, "backend1", { start: true, replay: async () => {
    await flush();
    await Promise.allSettled(Object.keys(dev.w.CH).map((k) => sb.MatrixBridge.replayRoom(dev.w.CH[k])));
  } });
  await flush();
  dev.entered = true; dev.nextAnswer = clock.now + 1000;
}
async function runTo(tEnd) {
  for (let g = 0; g < 500000; g++) {
    let best = null;
    for (const t of timers) if (!t.dead && t.at <= tEnd && (!best || t.at < best.at)) best = { at: t.at, kind: "timer", t };
    for (const d of devices) {
      for (const m of d.inbox) if (m.at <= tEnd && (!best || m.at < best.at)) best = { at: m.at, kind: "net", d };
      if (d.entered && d.nextAnswer <= tEnd && (!best || d.nextAnswer < best.at)) best = { at: d.nextAnswer, kind: "answer", d };
    }
    if (!best) break;
    if (best.at > clock.now) clock.now = best.at;
    try {
      if (best.kind === "timer") { const t = best.t; if (t.kind === "timeout") t.dead = true; else t.at = clock.now + Math.max(1, t.ms); t.fn(); }
      else if (best.kind === "net") {
        const d = best.d, batch = d.inbox.filter((m) => m.at <= clock.now);
        d.inbox = d.inbox.filter((m) => m.at > clock.now);
        if (d.entered) { for (const m of batch) deliver(d, m.raw); d.sb.Session.serverAnswered(); d.nextAnswer = clock.now + 30000; }
      } else { best.d.sb.Session.serverAnswered(); best.d.nextAnswer = clock.now + 30000; }
    } catch (e) { console.log("  a step threw: " + (e && e.message)); }
    await flush();
  }
  if (tEnd > clock.now) clock.now = tEnd;
}

(async () => {
  const O = device("owner", B.OWNER), BOT = device("bot", B.BOT), D1 = device("dj1", "@dj1:hs");
  const s = O.sb.StateDeriver.defaultSettings();
  server[B.FULL_CH.settings_owner] = [{ type: "m.room.message", event_id: "$genesis", room_id: B.FULL_CH.settings_owner, sender: B.OWNER,
    origin_server_ts: T0 - 60000, content: { msgtype: "m.text", body: JSON.stringify({ t: "ddjp.room.settings", s, l: 1, dv: 2 }) } }];
  for (const d of devices) await enter(d);
  const bot = BOT.sb.BotRuntime && BOT.sb.BotRuntime.actingAsBot ? BOT.sb.BotRuntime.actingAsBot() : null;
  console.log("A shared room: the owner (100, channel 99), the bot's account (99; bot mode on its tab: " + bot + "), dj1 (A then B, 60 s each).");
  clock.now = Math.max(clock.now, T0 + 2000);
  for (const k of ["yt:AAAAAAAAAAA", "yt:BBBBBBBBBBB"]) D1.sb.UserQueue.add("https://www.youtube.com/watch?v=" + k.slice(3));
  D1.sb.UserQueue.joinRoomQueue();
  await runTo(T0 + 130000);
  const plays = [];
  for (const d of devices) for (const x of d.sends) if (x.t === "ddjp.dj.play") plays.push({ at: x.at, who: d.name, p: x.body.p, l: x.body.l, id: x.id });
  plays.sort((a, b) => a.at - b.at || (a.who < b.who ? -1 : 1));
  console.log("\nEvery next play sent (time, tab, the play it ends, its position, its id):");
  for (const x of plays) console.log("  " + rel(x.at) + "  " + x.who.padEnd(6) + " p=" + String(x.p).padEnd(10) + " l=" + x.l + "  " + x.id);
  for (const d of devices) {
    console.log("\n" + d.name + "'s verdicts:");
    for (const [t, m] of d.log) if (/StreamManager: (ORDER ddjp\.dj\.play|REVISED)/.test(m)) console.log("  " + rel(t) + "  " + m.replace(/^StreamManager: /, "").replace(/ ts=\d+/, "").slice(0, 170));
    const per = {};
    for (const x of d.loads) per[x.key.slice(3, 6)] = (per[x.key.slice(3, 6)] || 0) + 1;
    console.log("  its player was handed: " + JSON.stringify(per) + " (once per play it was told was on)");
  }
  // Both owner-tier tabs sent a next play ending the same song (or both the first song's), within a second of each other.
  const byP = {};
  for (const x of plays) (byP[String(x.p)] = byP[String(x.p)] || []).push(x);
  const doubles = Object.keys(byP).filter((p) => { const g = byP[p]; return g.some((x) => x.who === "owner") && g.some((x) => x.who === "bot") &&
    Math.abs(g.find((x) => x.who === "owner").at - g.find((x) => x.who === "bot").at) < 1000; });
  console.log("\n" + (doubles.length ? "REPRODUCED" : "NOT REPRODUCED") + " — at " + doubles.length + " of " + Object.keys(byP).length +
    " song change(s) both owner-tier tabs sent the next play (the root fix is the bot's claim, J162)");
  process.exit(0);
})();
