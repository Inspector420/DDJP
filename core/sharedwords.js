// File-037  Shared words
// Job:      the one table of words for connection problems, so that a screen never has to know what is behind it
// Rules:    Rule-089  The engine reports problems only in shared words
// Lessons:  -
// History:  -

const SharedWords = (() => {
  // trying: it tries again by itself. back: it works again. needsMe: only the person can solve it.
  const STATES = Object.freeze({
    trying: Object.freeze({ helps: "retry", lasts: "until-ended" }),
    back: Object.freeze({ helps: "neither", lasts: "ended" }),
    needsMe: Object.freeze({ helps: "the person acts", lasts: "until-ended" }),
  });
  // what: the problem in one line. words: the text for each place on the screen. card is the status menu, signIn is
  // the sign-in screen, pressing is the button while it is busy.
  const KINDS = Object.freeze({
    "secure-chat-offline": Object.freeze({ affects: "account", what: "Secure chat is offline — messages can't send.",
      words: Object.freeze({ banner: "🔒 Secure chat is offline — messages can't send.", button: "Reconnect", pressing: "Reconnecting…" }) }),
    "signed-out": Object.freeze({ affects: "account", what: "You were signed out. Sign in again.",
      words: Object.freeze({ card: "Signed out — sign in again", signIn: "You were signed out. Sign in again.", button: "Sign in again" }) }),
  });

  // A kind or state that is not in the tables stops with an error, so a typing mistake shows at once.
  // detail: more about it in plain words, for the log. Screens never show it.
  function report(kind, state, detail) {
    const k = Object.prototype.hasOwnProperty.call(KINDS, kind) ? KINDS[kind] : null;
    const s = Object.prototype.hasOwnProperty.call(STATES, state) ? STATES[state] : null;
    if (!k || !s) throw new Error("SharedWords.report: no kind \"" + String(kind) + "\" or state \"" + String(state) + "\" in the table");
    return Object.freeze({ kind: kind, what: k.what, affects: k.affects, helps: s.helps, act: null, lasts: s.lasts,
      detail: (detail === undefined || detail === null) ? null : String(detail) });
  }
  function stateOf(r) {
    if (!r || typeof r !== "object") return null;
    for (const name of Object.keys(STATES)) if (STATES[name].helps === r.helps && STATES[name].lasts === r.lasts) return name;
    return null;
  }
  function words(kind, place) {
    const k = Object.prototype.hasOwnProperty.call(KINDS, kind) ? KINDS[kind] : null;
    return (k && Object.prototype.hasOwnProperty.call(k.words, place)) ? k.words[place] : null;
  }
  return { STATES, KINDS, report, stateOf, words };
})();
