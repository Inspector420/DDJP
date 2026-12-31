// File-045  Settings through the bot
// Job:      lets someone with a lower rank ask the bot to change a room setting that the owner opened for that rank
// Rules:    Rule-119  One set of settings, with one writer
// Lessons:  -
// History:  -

// --- Block-273  May this rank change this?
// Says yes, or no with a reason. It never breaks on a strange request: anyone in the room can send one.
const BotSettings = (() => {
  function decide(req, senderLevel, settings) {
    const s = settings || {};
    if (!req || typeof req !== "object") return no("malformed", "the request is not an object");
    const key = req.k;
    if (typeof key !== "string" || !key) return no("no-key", "the request names no setting");

    // The list of settings is read, never written here, so a new setting works at once. The table of who may change
    // what is
    // not in that list. Otherwise someone could give themselves everything.
    let domain = null, vocab = null;
    try {
      const entry = (MiddleLayer.settingRanges() || {}).botDelegation;
      domain = entry && Array.isArray(entry.keys) ? entry.keys : null;
      vocab = entry && Array.isArray(entry.values) ? entry.values : null;
    } catch (e) { domain = null; vocab = null; }
    if (!domain || !vocab) return no("no-domain", "the delegation domain could not be read");
    if (domain.indexOf(key) < 0) {
      return no("not-a-setting", "`" + key + "` is not a delegable setting");
    }

    const table = (s.botDelegation && typeof s.botDelegation === "object") ? s.botDelegation : {};
    const grantedTo = table[key];
    // Not in the table means: nobody may ask for it.
    if (typeof grantedTo !== "string" || !grantedTo) {
      return no("not-delegated", "nobody may change `" + key + "` by request");
    }
    // A broken table is something else than a rank that is too low, so it has its own reason.
    if (vocab.indexOf(grantedTo) < 0) return no("bad-grant", "`" + grantedTo + "` is not a rank");
    if (!MiddleLayer.may("bot.request", { rank: senderLevel, needs: grantedTo }).permitted) {
      return no("rank", "`" + key + "` needs " + grantedTo + " and the request came from below it");
    }
    // The value is not checked here. The rules of the room do that for every settings message.
    return { ok: true, key: key, value: req.v, reason: null, detail: null };
  }
  function no(reason, detail) { return { ok: false, key: null, value: undefined, reason, detail }; }

  function decideAll(req, senderLevel, settings) {
    const out = { ok: false, permitted: {}, refused: [], reason: null, detail: null };
    if (!req || typeof req !== "object") { out.reason = "malformed"; out.detail = "the request is not an object"; return out; }
    // The old form with one setting.
    if (Object.prototype.hasOwnProperty.call(req, "k")) {
      out.reason = "old-request-shape";
      out.detail = "one-key requests ({ k, v }) are no longer accepted; this client is on an older build";
      return out;
    }
    const batch = req.s;
    if (!batch || typeof batch !== "object" || Array.isArray(batch)) {
      out.reason = "malformed"; out.detail = "the request carries no settings object"; return out;
    }
    const keys = Object.keys(batch);
    if (!keys.length) { out.reason = "empty"; out.detail = "the request names no setting"; return out; }
    for (const key of keys) {
      const v = decide({ k: key, v: batch[key] }, senderLevel, settings);
      if (v.ok) out.permitted[v.key] = v.value;
      else out.refused.push({ key: key, reason: v.reason, detail: v.detail });
    }
    out.ok = Object.keys(out.permitted).length > 0;
    if (!out.ok) { out.reason = out.refused[0].reason; out.detail = out.refused[0].detail; }
    return out;
  }

  // --- Block-274  Ask the bot
  // All changes go in one message, on the events channel of your own rank. That one you can always write to, and it
  // shows the bot which rank you really have. The message itself changes nothing in the room.
  async function request(values) {
    if (!values || typeof values !== "object" || Array.isArray(values) || !Object.keys(values).length) {
      return { ok: false, reason: "empty" };
    }
    let sent = null;
    try {
      sent = await MiddleLayer.act("bot.request", { s: Object.assign({}, values) });
    } catch (e) {
      Logger.warn("BotSettings: request failed — " + (e && e.message));
      return { ok: false, reason: "send-failed" };
    }
    if (sent === null) {
      const mine = MiddleLayer.myRanks();
      Logger.warn("BotSettings: no events channel for level " + (mine ? mine.transport : null));
      return { ok: false, reason: "no-channel" };
    }
    return { ok: true };
  }

  // --- Block-275  The bot answers
  async function authorIfPermitted(req, senderLevel, settings, authorSettings) {
    const verdict = decideAll(req, senderLevel, settings);
    for (const r of verdict.refused) Logger.warn("BotSettings: dropped `" + r.key + "` (" + r.reason + ") — " + r.detail);
    // Not allowed? Then send nothing at all, also no "no". A refused settings message would still take a place in the
    // list
    // of messages of the room.
    if (!verdict.ok) {
      Logger.warn("BotSettings: refused (" + verdict.reason + ") — " + verdict.detail);
      return verdict;
    }
    if (typeof authorSettings !== "function") return no("no-writer", "no settings writer was provided");
    try {
      await authorSettings(Object.assign({}, verdict.permitted));   // one write for all of them
    } catch (e) {
      Logger.error("BotSettings: authoring failed — " + (e && e.message));
      return no("author-failed", e && e.message);
    }
    return verdict;
  }

  return { decide, request, authorIfPermitted };
})();
