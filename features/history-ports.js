// File-048  Song history doors
// Job:      the only place where the song history bot calls the rest of the app
// Rules:    Rule-101  Reach REP and the history bot only through doors
// Lessons:  Rule-137  Take and send only whole, safe numbers
// History:  History-044  The bot asks only the middle layer

const HistoryPorts = (() => {
  const _m = (get) => { try { return get() || null; } catch (e) { return null; } };
  const ML = () => _m(() => MiddleLayer), SC = () => _m(() => ServerClock);
  const ST = () => _m(() => Store), BR = () => _m(() => BotRuntime), LG = () => _m(() => Logger);
  const _has = (g, f) => !!g && typeof g[f] === "function";

  function rows() { try { return ML().songHistory().rows || []; } catch (e) { return []; } }   // newest first
  function coverage() { try { return ML().songHistory().reach || null; } catch (e) { return null; } }
  function marks() { try { return ML().historySummaries().list || []; } catch (e) { return []; } }   // the summaries that were read back
  function readingOf(from, to) { try { return ML().historySummaries().of(from, to) || []; } catch (e) { return []; } }
  // false: nothing is being read, or we cannot say.
  function busy() { try { const idle = ML().songHistory().idle; return idle === null ? false : idle !== true; } catch (e) { return false; } }
  function readBack() { if (!ML()) return Promise.resolve(null); return Promise.resolve().then(() => { const s = ML().historySummaries(); return s ? s.readBack() : null; }); }   // read the channel as every device does
  function rearm() { try { ML().songHistory().again(); } catch (e) {} }   // read the song history of the room again
  function onHistoryChange(fn) { try { ML().on("songHistory", fn); } catch (e) {} }
  function offHistoryChange(fn) { try { ML().off("songHistory", fn); } catch (e) {} }

  // Messages of the bot, also our own that came back: { kind: "history.summary", from, where, ... }.
  function onMessage(fn) { try { ML().on("botMessages", fn); } catch (e) {} }
  function offMessage(fn) { try { ML().off("botMessages", fn); } catch (e) {} }
  function sendSummary(body) {
    const none = { ok: false, reason: "no transport" };
    if (!ML()) return Promise.resolve(none);
    return Promise.resolve().then(() => ML().act("history.summary", body)).then((r) => r || none);
  }

  function playingPi() { try { const np = ML().roomState().nowPlaying; return (np && typeof np.pi === "string") ? np.pi : null; } catch (e) { return null; } }
  function settings() { try { return ML().roomState().settings || null; } catch (e) { return null; } }

  function mayAuthor() { try { return (ML().mayAct() || {}).ok === true; } catch (e) { return false; } }
  function onCaughtUp(fn) { try { ML().on("mayAct", fn); } catch (e) {} }
  function serverNow() {
    try { if (!_has(SC(), "serverNow")) return null; const t = SC().serverNow(); return (typeof t === "number" && isFinite(t)) ? Math.floor(t) : null; }
    catch (e) { return null; }
  }
  function myId() { try { return ML().me(); } catch (e) { return null; } }
  function actingAsBot() { try { return _has(BR(), "actingAsBot") ? BR().actingAsBot() === true : false; } catch (e) { return false; } }

  // null: this browser cannot say if another tab writes.
  function writerLock(spaceId, held) {
    try { return (ST() && ST().history && typeof ST().history.writerLock === "function") ? ST().history.writerLock(spaceId, held) : Promise.resolve(null); }
    catch (e) { return Promise.resolve(null); }
  }

  function log(level, msg) { try { const L = LG(); if (L && typeof L[level] === "function") L[level]("History bot: " + msg); } catch (e) {} }

  const PORTS = ["rows", "coverage", "marks", "readingOf", "busy", "readBack", "rearm", "onHistoryChange", "offHistoryChange",
    "onMessage", "offMessage", "sendSummary", "playingPi", "settings", "mayAuthor", "onCaughtUp", "serverNow", "myId", "actingAsBot", "writerLock", "log"];

  return { PORTS, rows, coverage, marks, readingOf, busy, readBack, rearm, onHistoryChange, offHistoryChange,
    onMessage, offMessage, sendSummary, playingPi, settings, mayAuthor, onCaughtUp, serverNow, myId, actingAsBot, writerLock, log };
})();
