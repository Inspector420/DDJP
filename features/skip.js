// File-066  Skip
// Job:      skips the song that plays, and says honestly if that worked
// Rules:    Rule-038  Go by the playing, not by the song
//           Rule-025  Three events change the song: listen to all
// Lessons:  -
// History:  -

const Skip = (() => {
  const CONFIRM_WINDOW_MS = 4000;   // enough for a slow server
  let eventsChannel = null;

  function init(channel) { eventsChannel = channel; }
  function destroy() {
    eventsChannel = null;
    for (const f of Array.from(_watches)) { try { f(false); } catch (e) {} }
    _watches.clear();
  }
  const _watches = new Set();   // skips that still watch if the song changes

  // reason: a fixed word, only from the bot. The history then shows that the song was cut off, so the repeat rule does
  // not count it as played.
  async function skip(reason) {
    if (!eventsChannel) return { ok: false, reason: "not connected" };
    const npAtClick = _nowPlaying();
    if (!npAtClick) { Logger.info("Skip: nothing is playing"); return { ok: false, reason: "nothing is playing" }; }
    // Your own song needs no rank, someone else's needs VIP. The rule is asked, not repeated here.
    const verdict = MiddleLayer.may("dj.skip");
    if (!verdict.permitted) {
      Logger.warn("Skip: " + verdict.reason);
      return { ok: false, reason: verdict.reason };
    }

    // Look again right before sending. When the song changed anyway, everyone ignores the skip, and that is right.
    const np = _nowPlaying();
    if (!np) return { ok: false, reason: "nothing is playing" };
    const targetPi = np.pi;

    const body = { p: targetPi };
    if (typeof reason === "string" && reason) body.k = reason;
    const sent = await MiddleLayer.act("dj.skip", body);

    // The room answers if it worked. No answer? Once more, if the same song still plays.
    const answer = (sent && sent.eventId) ? MiddleLayer.landed(sent.eventId) : null;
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

    // This engine gives no answers. So watch if the song changes.
    const advanced = await _waitForAdvance(targetPi);
    if (!advanced) {
      Logger.info("Skip: did not take effect — someone else's skip/play landed first");
      return { ok: false, reason: "missed — someone else's skip or play landed first, try again" };
    }
    return { ok: true };
  }

  function _waitForAdvance(beforePi) {
    // No song at all counts too: then the queue was empty.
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
      MiddleLayer.on("roomState", check);
      const timer = setTimeout(() => finish(false), CONFIRM_WINDOW_MS);
      _watches.add(finish);
    });
  }

  // Asks what the room plays, not if this device thinks the song is over. Not allowed? You hear that after the click.
  function canSkip(np) {
    return !!(np && np.song);
  }

  function _nowPlaying() { const s = MiddleLayer.roomState(); return (s && s.nowPlaying) || null; }

  return { init, destroy, skip, canSkip };
})();
