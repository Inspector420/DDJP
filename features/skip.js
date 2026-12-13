// features/skip.js
// Skip the currently-playing song. Emits ddjp.dj.skip with p = the current
// play-instance id (the advance lock). Self-skip is any rank; skipping someone
// else's song needs VIP. The reducer enforces the same rule on receipt — every
// client (including the sender's own) only accepts the advance if p still
// matches nowPlaying.pi at the moment the event is processed.
//
// Race note: p is read from local stream state at click time. If another
// client's play/skip lands first, our event arrives with a stale p and is
// silently dropped by the (correctly deterministic) reducer everywhere — that
// is the protocol working as designed, not a bug, but it used to look like
// "skip did nothing" with zero feedback. Two things narrow that gap here:
//   1. Re-read np.pi immediately before sending (not just at click time) to
//      shrink the window where it can go stale between click and send.
//   2. After sending, watch whether nowPlaying.pi actually changed; if it
//      didn't within a short window, tell the caller so the UI can show
//      something honest instead of a click that silently did nothing. This
//      observes the outcome — it does not gate or pre-judge the event, so it
//      doesn't duplicate StateDeriver's accept/reject decision.
// Depends on: MiddleLayer (the room's state, `act`, `landed`, `on("roomState")`: 3b), Logger

const Skip = (() => {
  const CONFIRM_WINDOW_MS = 4000;   // generous: covers federation + jitter
  let eventsChannel = null;

  function init(channel) { eventsChannel = channel; }
  // THE ROOM'S LEAVE (J83): a skip still watching for the room to move answers `false` at once, its timer and listeners gone —
  // the room it watched is no longer here to move.
  function destroy() {
    eventsChannel = null;
    for (const f of Array.from(_watches)) { try { f(false); } catch (e) {} }
    _watches.clear();
  }
  const _watches = new Set();   // each pending `_waitForAdvance`'s finish

  // Resolves { ok: true } if the skip was sent and the room's now-playing
  // actually changed shortly after, or { ok: false, reason } otherwise —
  // including the case where it sent but never took effect (lost the race).
  // ── AN OPTIONAL REASON TOKEN ─────────────────────────────────────────────────────────────
  // `reason` is a token from the reducer's small closed list, not free text and not a sentence.
  // Passed only by a caller that has one — the bot's replay-cooldown sweep today. Absent is the
  // ordinary case and is what a person clicking Skip sends, so the button's behaviour is unchanged
  // by this parameter existing.
  //
  // WHY THE REDUCER NEEDS IT: a skip pushes nothing, but the playing it ENDS already has a history
  // row, and `k` is what marks that row as "cut short by the replay rule" so the rule does not
  // measure its own skip as a fresh play.
  async function skip(reason) {
    if (!eventsChannel) return { ok: false, reason: "not connected" };
    const npAtClick = _nowPlaying();
    if (!npAtClick) { Logger.info("Skip: nothing is playing"); return { ok: false, reason: "nothing is playing" }; }
    // The rule lives in Capabilities, not here — Skip asks, it does not decide. It asks as the button does (3a): the middle
    // layer's `may`, with the rank of the act's enforcer, the room's (one rule, one reader).
    const verdict = MiddleLayer.may("dj.skip");
    if (!verdict.permitted) {
      Logger.warn("Skip: " + verdict.reason);
      return { ok: false, reason: verdict.reason };
    }

    // Re-read right before sending — narrows, doesn't eliminate, the race.
    const np = _nowPlaying();
    if (!np) return { ok: false, reason: "nothing is playing" };
    const targetPi = np.pi;

    const body = { p: targetPi };
    if (typeof reason === "string" && reason) body.k = reason;
    const sent = await MiddleLayer.act("dj.skip", body);

    // ── THE ROOM'S OWN ANSWER, NOT A FIXED 4-SECOND WATCH (J65) ─────────────────────────────────
    // The watch below was sized for a shared room, where an act's echo returns in well under a
    // second. Through a bot it takes a relay, and a slow one landed after the button had already
    // said "missed". Where the transport can answer, its answer decides: a refusal carries the
    // room's reason; no answer is retried ONCE, and only while the same song is still playing.
    const answer = (sent && sent.eventId) ? MiddleLayer.landed(sent.eventId) : null;   // null: no answer to wait for
    if (answer !== null) {
      let a = await answer;
      const still = () => { const s2 = _nowPlaying(); return !!(s2 && s2.pi === targetPi); };
      if (a && a.status === "none" && still()) {
        const again = await MiddleLayer.act("dj.skip", body);
        const a2 = (again && again.eventId) ? MiddleLayer.landed(again.eventId) : null;
        a = (a2 !== null) ? await a2 : a;
      }
      if (a && a.status === "yes") return { ok: true };
      if (!still()) return { ok: true, reason: "the song had already changed" };
      const why = (a && a.status === "no") ? (a.reason || "refused") : "the room did not answer — try again";
      Logger.info("Skip: did not take effect — " + why);
      return { ok: false, reason: why };
    }

    const advanced = await _waitForAdvance(targetPi);
    if (!advanced) {
      Logger.info("Skip: did not take effect — someone else's skip/play landed first");
      return { ok: false, reason: "missed — someone else's skip or play landed first, try again" };
    }
    return { ok: true };
  }

  // Resolves true as soon as nowPlaying's pi differs from beforePi — including
  // a transition to null, which means the skip was accepted but the rotation
  // is now empty (a real, successful outcome, not a miss). Resolves false only
  // if nothing changed at all within CONFIRM_WINDOW_MS. Pure observation of
  // the room's state as the middle layer hands it on — no new accept/reject logic,
  // just watching what the fold already decided. It wakes on `on("roomState")`: an
  // entry the room took (3b), which every advance is — the play, a person's skip,
  // the availability escape (`ddjp.media.skip`), a reset; a refused one moves nothing.
  function _waitForAdvance(beforePi) {
    function changed() {
      const s = _nowPlaying();
      const curPi = s ? s.pi : null;
      return curPi !== beforePi;
    }
    return new Promise((resolve) => {
      if (changed()) { resolve(true); return; }

      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        _watches.delete(finish);
        MiddleLayer.off("roomState", check);
        clearTimeout(timer);
        resolve(result);
      };
      const check = () => { if (changed()) finish(true); };
      // EVERY ADVANCE WAKES IT, ddjp.media.skip INCLUDED — THE AVAILABILITY ESCAPE MOVES THE ROOM TOO. This watcher asks
      // one question: did now-playing actually move? When it listened by type, the escape was once left off its list:
      // nothing woke the check, the 4s window expired, and skip() reported { ok:false, "missed — someone else's skip or
      // play landed first" } about a room that HAD advanced. A legal answer that is wrong, which is this codebase's whole
      // failure signature. `on("roomState")` names no type, so no advance can be left off.
      MiddleLayer.on("roomState", check);
      const timer = setTimeout(() => finish(false), CONFIRM_WINDOW_MS);
      _watches.add(finish);
    });
  }

  // Pure UI gate: is there a real current song to skip? Mirrors the
  // "nothing is playing" guard skip() enforces at click time, so the Skip
  // button's enabled state tracks CONSENSUS now-playing — not any client-local
  // "this looks over" estimate (which is what used to grey it mid-song).
  // Whether a non-VIP may skip someone else's song is surfaced as an honest
  // reason on click, not by pre-greying the button.
  function canSkip(np) {
    return !!(np && np.song);
  }

  // The room's now-playing, or null — nothing playing, or no room open (the room's state: cannot tell).
  function _nowPlaying() { const s = MiddleLayer.roomState(); return (s && s.nowPlaying) || null; }

  return { init, destroy, skip, canSkip };
})();
