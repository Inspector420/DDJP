// File-034  Log
// Job:      passes log lines on to who listens (the Logs tab), and takes secrets out of them and out of the browser's console
// Rules:    Rule-057  The log never shows a secret or chat text
// Lessons:  -
// History:  -

const Logger = (() => {
  const levels = { debug: 0, info: 1, warn: 2, error: 3 };
  let currentLevel = levels.debug;
  const subscribers = [];

  const R = "‹redacted›";
  // Only what stands here is taken out. A new kind of key or login? Add its form here.
  const _secretPatterns = [
    [/\b(?:sy[trl]|mat|mar|mct|mcr|mpt)_[A-Za-z0-9_=-]{10,}/g, R],   // a Matrix login: Synapse makes sy.., the newer sign-in server MAS makes m..
    [/(\bBearer\s+)[^\s"',)\\]+/gi, "$1" + R],   // a login in the head of a request
    [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, R],   // a login ticket (JWT)
    [/\b(?:[A-HJ-NP-Za-km-z1-9]{4}[ -]){6,}[A-HJ-NP-Za-km-z1-9]{1,4}\b/g, R],   // a recovery key
    [/\bAIza[0-9A-Za-z_-]{35}/g, R],   // a YouTube key
    [/([?&]key=)[^&#\s"')]+/g, "$1" + R],   // a key in a web address
    [/((?:(?:access|refresh|login)_?token|\btoken|recovery_?key|pickle_?key)[\\"']*\s*[:=]\s*[\\"']*)[^"',\s)\\]+/gi, "$1" + R],   // a name with its secret behind it
    // A password can have anything in it. Its closing quote mark is the one with a comma, a bracket or the end of the line behind it. No such mark? Then the rest of the line goes: too much is better than too little.
    // In a message that is packed inside another, a \ stands before each quote mark. Don't write this with (?<! ): Safari before 16.4 can't read that, and then the whole app doesn't start.
    [/(password[\\"']*\s*[:=]\s*)(\\*["'])(?:.*?[^\\\r\n])??\2(?=\s*(?:[,}\])]|$))/gim, "$1$2" + R + "$2"],
    [/(password[\\"']*\s*[:=]\s*)(?![\\"']*‹redacted›)\S.*/gi, "$1" + R],
  ];
  function _redact(text) {
    let out = text;
    for (const [re, to] of _secretPatterns) out = out.replace(re, to);
    return out;
  }

  function log(level, message) {
    if (levels[level] < currentLevel) return;
    const safe = typeof message === "string" ? _redact(message) : message;
    const entry = { level, message: safe, ts: Date.now() };
    for (const fn of subscribers) {
      try { fn(entry); } catch (e) {}
    }
  }

  function debug(msg) { log("debug", msg); }
  function info(msg)  { log("info",  msg); }
  function warn(msg)  { log("warn",  msg); }
  function error(msg) { log("error", msg); }

  function on(fn) { subscribers.push(fn); }
  function off(fn) { const i = subscribers.indexOf(fn); if (i >= 0) subscribers.splice(i, 1); }

  // Runs while this file loads. So this file must load before the Matrix library: that one writes to the console too.
  // Only text is cleaned. Objects go through as they are.
  function _installConsoleRedaction() {
    if (typeof console === "undefined" || console.__ddjpRedacted) return;
    for (const m of ["log", "info", "warn", "error", "debug"]) {
      if (typeof console[m] !== "function") continue;
      const orig = console[m].bind(console);
      console[m] = function (...args) {
        orig.apply(null, args.map((a) => (typeof a === "string" ? _redact(a) : a)));
      };
    }
    try { Object.defineProperty(console, "__ddjpRedacted", { value: true }); } catch (e) { console.__ddjpRedacted = true; }
  }
  _installConsoleRedaction();

  return { debug, info, warn, error, on, off };
})();
