// core/sharedwords.js — THE ONE TABLE OF SHARED WORDS
//
// The owner's: a transport does its own trying "and tells the rest of the app only in shared words ("trying", "back",
// "needs me: sign in again"). Screens and notices never know which transport it is" (his thirtieth); "Q6: yes, one table
// of shared words, in one place" (his fortieth). Spec 3 §1 is the report's shape: seven fields, `kind`, `what`, `affects`,
// `helps`, `act`, `lasts`, `detail` (never shown). `detail` holds plain shared words or null, never a transport's code, a
// library's name or its text: the transport logs those itself, in its own log lines (his thirty-ninth, item 4;
// `check-report-words` PART G).
//
// WHY HERE. The transport takes its words from this table and the screens read only it, so it must sit where both may
// read: the backend may not depend on `features/`, `ui/` or `middle/` (`check-boundaries` rule G), and everything may read
// `core/`. It names no room, no server and no transport (his thirty-eighth: core knows nothing of rooms or servers);
// `check-report-words` holds that, and that no report word is written anywhere else.
//
// ── THE THREE STATES, onto the report's fields ───────────────────────────────────────────────────────────────────────
//   trying   helps "retry", lasts "until-ended": the transport is trying again by itself
//   back     helps "neither", lasts "ended": the end of a "trying" or a "needs me" (as "Offline" ends with "Online")
//   needsMe  helps "the person acts", lasts "until-ended": waiting and retrying never help
// A screen asks `stateOf(report)` and branches on that and on `kind`; never on `detail`.
//
// ── THE KINDS, and their words for each place they are shown ─────────────────────────────────────────────────────────
//   secure-chat-offline (spec 3 C6)  banner, its button, the button while pressed: today's words, unchanged
//   signed-out (spec 3 4b)           card: the status menu's connection line; signIn: the sign-in screen's line; button: the
//                                    card's button under that line (773-fix2), which does what a reload does
//                                    (not "Sign in": the accounts screen writes that word for its own button)
const SharedWords = (() => {
  const STATES = Object.freeze({
    trying: Object.freeze({ helps: "retry", lasts: "until-ended" }),
    back: Object.freeze({ helps: "neither", lasts: "ended" }),
    needsMe: Object.freeze({ helps: "the person acts", lasts: "until-ended" }),
  });
  const KINDS = Object.freeze({
    "secure-chat-offline": Object.freeze({ affects: "account", what: "Secure chat is offline — messages can't send.",
      words: Object.freeze({ banner: "🔒 Secure chat is offline — messages can't send.", button: "Reconnect", pressing: "Reconnecting…" }) }),
    "signed-out": Object.freeze({ affects: "account", what: "You were signed out. Sign in again.",
      words: Object.freeze({ card: "Signed out — sign in again", signIn: "You were signed out. Sign in again.", button: "Sign in again" }) }),
  });

  // ONE REPORT, in the seven fields: `kind` and `state` from the two tables above (anything else throws: a misspelled kind
  // must never become a report nobody can read); `detail` is plain shared words ("next try in 8 s"), or null.
  function report(kind, state, detail) {
    const k = Object.prototype.hasOwnProperty.call(KINDS, kind) ? KINDS[kind] : null;
    const s = Object.prototype.hasOwnProperty.call(STATES, state) ? STATES[state] : null;
    if (!k || !s) throw new Error("SharedWords.report: no kind \"" + String(kind) + "\" or state \"" + String(state) + "\" in the table");
    return Object.freeze({ kind: kind, what: k.what, affects: k.affects, helps: s.helps, act: null, lasts: s.lasts,
      detail: (detail === undefined || detail === null) ? null : String(detail) });
  }
  // Which of the three a report is, read from its fields only: "trying", "back", "needsMe", or null.
  function stateOf(r) {
    if (!r || typeof r !== "object") return null;
    for (const name of Object.keys(STATES)) if (STATES[name].helps === r.helps && STATES[name].lasts === r.lasts) return name;
    return null;
  }
  // A kind's words for one place, or null where the table has none.
  function words(kind, place) {
    const k = Object.prototype.hasOwnProperty.call(KINDS, kind) ? KINDS[kind] : null;
    return (k && Object.prototype.hasOwnProperty.call(k.words, place)) ? k.words[place] : null;
  }
  return { STATES, KINDS, report, stateOf, words };
})();
