// File-022  Bot judge and send queue
// Job:      decides for the bot which requests may stand, and sends what it accepted in order, through one gate
// Rules:    -
// Lessons:  -
// History:  -

// --- Block-182  What may be sent, and who decides
// Every event type that the app can send needs a row here, or it is refused. verb: ask this permission of
// Capabilities.
// open: everyone may send it. bot: only the bot itself. The verb is written out, because it is not always the event type.
const B2Authority = (() => {

  const JUDGE = {
    "ddjp.dj.join":       { verb: "dj.join" },
    "ddjp.dj.leave":      { verb: "dj.leave" },
    "ddjp.dj.declare":    { verb: "dj.declare" },
    "ddjp.dj.undeclare":  { verb: "dj.undeclare" },
    "ddjp.dj.order":      { verb: "dj.order" },
    "ddjp.dj.move":       { verb: "dj.move" },
    "ddjp.dj.remove":     { verb: "dj.remove" },
    "ddjp.dj.strike":     { verb: "dj.strike" },
    "ddjp.dj.reset":      { verb: "dj.reset" },
    "ddjp.dj.skip":       { verb: "dj.skip" },
    "ddjp.room.settings": { verb: "room.settings" },
    "ddjp.count.set":     { verb: "count.set" },

    "ddjp.dj.vote":       { verb: "react.vote" },

    "ddjp.dj.save":       { open: true, why: "a personal save carries no rank question" },

    // Reports about a song never need a rank. With one, people below it could not help to skip a song that does not play.
    "ddjp.play.len":      { open: true, why: "a length declaration is a report" },
    "ddjp.play.blocked":  { open: true, why: "'I cannot see this' is a report; refusing it hides the availability escape" },
    "ddjp.media.skip":    { open: true, why: "the derived availability escape, re-validated by the reducer rather than gated here" },

    "ddjp.dj.play":       { open: true, why: "any present client may propose an advance; the cascade orders them and the reducer settles duplicates" },

    "ddjp.room.upgrade.start": { bot: true, why: "a bot room has no upgrade path; built in one batch" },
    "ddjp.room.upgrade.done":  { bot: true, why: "as above" },

    // Never pass this on to the room: it would arrive there with the name and the rank of the bot.
    "ddjp.bot.request":   { open: true, relay: false, why: "a request to the runner, answered by authoring the settings blob" },

    "ddjp.bot.here":      { bot: true, why: "the runner's arrival marker; a client sending one claims to be the runner" },
    "ddjp.bot.refused":   { bot: true, why: "the runner's refusal of an act; a client sending one answers for the runner" },

  };

  // Side messages (ddjp.side.*) belong to the bot. Vouch knows what they look like.
  const SIDE = { bot: true, why: "a side message: only the runner sends one; a client sending one claims to be the runner" };
  // What only an older app still sends: taken without an answer, and never passed on. Vouch knows which.
  const OLD = { open: true, relay: false, why: "an older app sends it; nobody uses it any more" };
  function classify(type) {
    if (JUDGE[type]) return JUDGE[type];
    try { if (typeof Vouch !== "undefined" && typeof Vouch.isOld === "function" && Vouch.isOld(type)) return OLD; } catch (e) {}
    try { if (typeof Vouch !== "undefined" && typeof Vouch.isSide === "function" && Vouch.isSide(type)) return SIDE; } catch (e) {}
    return null;
  }
  function relays(type) { const j = classify(type); return !(j && j.relay === false); }
  function judged() { return Object.keys(JUDGE); }

  // --- Block-183  Judge one request
  // First the permission rules, then the reducer: it looks at the room as it will be after the acts that are accepted
  // but not back yet. So adding a song right after joining is not refused.
  // Rules:    Rule-071  Ask the same rule before you send
  function _targetOf(intent) {
    if (!intent || typeof intent !== "object") return {};
    return {
      userId: intent.x || null,
      songKey: intent.v || null,
      after: (intent.after !== undefined) ? intent.after : null,
      pi: intent.p || null,
    };
  }

  const COMMITTED_MS = 30000;
  let _committed = [];   // accepted, but not seen in the room yet
  function _noteCommitted(stamped) {
    _committed.push({ ev: stamped, at: _now() });
    if (_committed.length > 200) _committed = _committed.slice(-200);
  }
  function _committedFor(log) {
    const now = _now(), seen = new Set();
    for (const e of log) { const s = e && e.content && e.content.src; if (s) seen.add(s); }
    _committed = _committed.filter((c) => now - c.at < COMMITTED_MS && !(c.ev.src && seen.has(c.ev.src)));
    return _committed.map((c) => c.ev);
  }
  // Somebody reports the same song again only when no answer came. So the first report got lost after we took it, and this
  // one takes its place. Is the first one still on its way? Then the room refuses the second.
  function _forgetLostReport(intent) {
    _committed = _committed.filter((c) => !(c.ev.t === intent.t && c.ev.actor === intent.actor && c.ev.pi === intent.pi && !_q.some((x) => x.ev === c.ev)));
  }
  function _asEvent(ev, tag, l, ts) {
    const id = "~judge~" + tag;
    return { eventId: id, event_id: id, l: l, ts: ts, type: ev.t, content: ev, sender: ev.actor || null, senderRank: ev.rank };
  }
  function evaluate(intent, state, rank, ctx) {
    if (!ctx || !Array.isArray(ctx.log) || typeof StateDeriver === "undefined" || !intent || !intent.t) {
      return _permit(intent, state, rank);
    }
    const log = ctx.log;
    if (intent.t === "ddjp.play.blocked") _forgetLostReport(intent);
    let head = 0, ts = 0;
    for (const e of log) {
      if (e && typeof e.l === "number" && e.l > head) head = e.l;
      if (e && typeof e.ts === "number" && e.ts > ts) ts = e.ts;
    }
    const pending = _committedFor(log).map((ev, i) => _asEvent(ev, "c" + i, head + 1 + i, ts));
    // A second vote or save for the same playing.
    if ((intent.t === "ddjp.dj.vote" || intent.t === "ddjp.dj.save") && intent.actor && intent.p) {
      const same = (e) => e && (e.type === intent.t || (e.content && e.content.t === intent.t)) && e.content && e.content.p === intent.p && e.sender === intent.actor;
      const dup = log.some(same) || _committedFor(log).some((ev) => ev && ev.t === intent.t && ev.p === intent.p && ev.actor === intent.actor);
      if (dup) return { ok: false, reason: "already cast for this play", code: "duplicate", silent: true };
    }
    let judged = state;
    if (pending.length) { try { judged = StateDeriver.derive(log.concat(pending), ctx.seed); } catch (e) { judged = state; } }
    const v = _permit(intent, judged, rank);
    if (!v.ok || !relays(intent.t)) return v;
    const cand = _asEvent(stamp(intent, intent.actor, rank, null, null), "candidate", head + 1 + pending.length, ts);
    let refusals = null;
    try { refusals = StateDeriver.deriveRefusals(log.concat(pending, [cand]), ctx.seed); } catch (e) { return v; }
    let r = null;
    if (Array.isArray(refusals)) r = refusals.find((x) => x && (x.eventId === cand.eventId || x.id === cand.eventId)) || null;
    else if (refusals && typeof refusals === "object") r = refusals[cand.eventId] || null;
    if (!r) return v;
    const code = String((r && r.code) || r);
    // Too early is no reason to refuse, because the relay lands later. Only the next song may not come too early.
    if (code === "too-early") return (intent && intent.t === "ddjp.dj.play") ? { ok: false, reason: "a play before its time", code: code, silent: true } : v;
    // A vote that came just after the end of its song.
    if (code === "not-on-air" && intent && (intent.t === "ddjp.dj.vote" || intent.t === "ddjp.dj.save")) return { ok: false, reason: "that song had already ended", code: code, silent: true };
    let text = null;
    try { text = StateDeriver.refusalText ? StateDeriver.refusalText(code, r.detail) : null; } catch (e) { text = null; }
    return { ok: false, verb: v.verb, reason: text || code, code: code };
  }

  function _permit(intent, state, rank) {
    if (!intent || typeof intent !== "object" || !intent.t) {
      return { ok: false, reason: "not a protocol event" };
    }
    const spec = classify(intent.t);
    if (!spec) {
      return { ok: false, reason: "unclassified event type " + intent.t };
    }
    if (spec.bot) return { ok: false, reason: "only the runner may author " + intent.t };
    if (spec.open) return { ok: true, verb: null };

    const verdict = Capabilities.can(spec.verb, state || {}, {
      myId: intent.actor || null,
      myRank: rank,
      target: _targetOf(intent),
    });
    const ok = verdict && verdict.permitted === true;
    return {
      ok: !!ok,
      verb: spec.verb,
      reason: ok ? null : ((verdict && verdict.reason) || ("refused by " + spec.verb)),
      code: (!ok && verdict && typeof verdict.code === "string") ? verdict.code : null,   // the app of the asker decides by this code
    };
  }

  // --- Block-184  The send table
  // Every number about when the bot sends stands here. Never a setting of the room: a new setting breaks all rooms.
  // instant: goes at the next opening of the gate, together with everything before it. grouped: may wait for others.
  const POLICY = {
    answerWindowMs: 20000,   // the bot answers within this time, or not at all
    appMarginMs: 2000,   // the app of the asker waits this much longer
    maxPerMessage: 20,
    budget: { messages: 8, perMs: 4000 },   // a second limit, for everything together
    gate: { intervalMs: 500, messagesPerOpening: 1, bypass: false, bypassPerOpening: 1 },
    perActor: { acts: 12, perMs: 10000 },   // above this, dropped without an answer
    types: {
      // These three may never wait. Tabs take turns by rank and hold back when they see that someone was first.
      "ddjp.dj.play":       { lane: "instant" },
      "ddjp.dj.skip":       { lane: "instant" },
      "ddjp.media.skip":    { lane: "instant" },
      "ddjp.play.len":      { lane: "grouped", waitMs: 1000 },
      "ddjp.play.blocked":  { lane: "grouped", waitMs: 1000 },
      "ddjp.dj.join":       { lane: "grouped", waitMs: 1000 },
      "ddjp.dj.leave":      { lane: "grouped", waitMs: 1000 },
      "ddjp.dj.declare":    { lane: "grouped", waitMs: 1000 },
      "ddjp.dj.undeclare":  { lane: "grouped", waitMs: 1000 },
      "ddjp.dj.order":      { lane: "grouped", waitMs: 1000, merge: "latest-per-actor" },
      "ddjp.dj.move":       { lane: "grouped", waitMs: 1000 },
      "ddjp.dj.remove":     { lane: "grouped", waitMs: 1000 },
      "ddjp.dj.strike":     { lane: "grouped", waitMs: 1000 },
      "ddjp.dj.reset":      { lane: "grouped", waitMs: 1000 },
      "ddjp.room.settings": { lane: "grouped", waitMs: 1000 },
      "ddjp.count.set":     { lane: "grouped", waitMs: 1000 },
      "ddjp.dj.vote":       { lane: "grouped", waitMs: 5000, merge: "once-per-actor-target" },
      "ddjp.dj.save":       { lane: "grouped", waitMs: 5000, merge: "once-per-actor-target" },
      "ddjp.bot.refused":   { lane: "grouped", waitMs: 1000 },
    },
  };
  const URGENT = Object.keys(POLICY.types).filter((t) => POLICY.types[t].lane === "instant");
  function isUrgent(type) { return URGENT.indexOf(type) >= 0; }
  function policyOf(type) { return POLICY.types[type] || null; }

  // The runner does not start when this finds something.
  function validatePolicy() {
    const out = [];
    for (const t of Object.keys(JUDGE)) {
      const j = JUDGE[t];
      if (j.bot || j.relay === false) continue;
      if (!POLICY.types[t]) out.push(t + ": relayed but has no send row");
    }
    for (const t of Object.keys(POLICY.types)) {
      const r = POLICY.types[t];
      if (r.lane === "instant" && r.waitMs) out.push(t + ": an instant row may not wait");
      if (r.lane === "grouped" && !(typeof r.waitMs === "number" && r.waitMs > 0 && r.waitMs <= POLICY.answerWindowMs / 2)) {
        out.push(t + ": a grouped wait must be positive and at most half the answer window");
      }
      if (r.lane !== "instant" && r.lane !== "grouped") out.push(t + ": unknown lane " + r.lane);
    }
    if (!(POLICY.maxPerMessage >= 1 && POLICY.maxPerMessage <= 20)) out.push("maxPerMessage must be 1..20");
    if (!(POLICY.budget.messages >= 2 && POLICY.budget.perMs > 0)) out.push("budget must allow at least two messages");
    if (!(POLICY.perActor.acts >= 1 && POLICY.perActor.perMs > 0)) out.push("perActor must allow at least one act");
    const G = POLICY.gate || {};
    if (!(typeof G.intervalMs === "number" && G.intervalMs > 0 && G.intervalMs <= POLICY.answerWindowMs / 4)) out.push("gate.intervalMs must be positive and a small fraction of the answer window");
    if (!(Number.isInteger(G.messagesPerOpening) && G.messagesPerOpening >= 1 && G.messagesPerOpening <= POLICY.budget.messages)) out.push("gate.messagesPerOpening must be 1..budget.messages");
    if (typeof G.bypass !== "boolean") out.push("gate.bypass must be true or false");
    if (!(Number.isInteger(G.bypassPerOpening) && G.bypassPerOpening >= 0 && G.bypassPerOpening <= G.messagesPerOpening)) out.push("gate.bypassPerOpening must be 0..messagesPerOpening");
    if (!(Number.isInteger(POLICY.perActor.acts) && POLICY.perActor.acts <= 1000)) out.push("perActor.acts must be a whole number");
    if (!(Number.isInteger(POLICY.maxPerMessage))) out.push("maxPerMessage must be a whole number");
    return out;
  }

  // --- Block-185  One queue and one gate
  // Everything for events_owner goes through this queue, in the order it was accepted. The gate opens at most once per
  // half second and sends one message.
  // Rules:    Rule-099  An act counts from when the bot passed it on
  // Lessons:  Lesson-006  Never pass on the place of the asker
  const MAX_PENDING = 500;
  let _q = [];   // { ev or raw, due, actor, resolve }
  let _sentAt = [];
  let _send = null;
  let _now = () => Date.now();
  let _merged = 0;
  let _actorAt = new Map();
  let _lastOpenAt = -Infinity;
  let _bypassUsed = 0;

  function attach(sendFn, opts) {
    _send = (typeof sendFn === "function") ? sendFn : null;
    if (opts && typeof opts.now === "function") _now = opts.now;
    return true;
  }
  function pending() { return _q.length; }
  function unsent() { return _q.length; }
  function merged() { return _merged; }
  function reset() { _q = []; _sentAt = []; _merged = 0; _actorAt = new Map(); _bypassUsed = 0; _lastOpenAt = -Infinity; _committed = []; }

  // What the bot writes: the request, plus who asked, their rank now, and the id of the request (src).
  function stamp(intent, actor, rank, srcEventId, at) {
    const out = Object.assign({}, intent);
    delete out.l;
    out.actor = actor;
    out.rank = rank;
    out.src = srcEventId || null;
    out.at = (typeof at === "number") ? at : null;
    return out;
  }

  // Every refused request gets this answer, so the app of the asker does not wait for nothing.
  function refusal(intent, actor, rank, srcEventId, reason, code) {
    return { t: "ddjp.bot.refused", of: (intent && intent.t) || null, reason: String(reason || "refused"),
             code: typeof code === "string" ? code : null,
             actor: actor, rank: rank, src: srcEventId || null, at: null };
  }

  function _budgetLeft(now) {
    _sentAt = _sentAt.filter((t) => now - t < POLICY.budget.perMs);
    return POLICY.budget.messages - _sentAt.length;
  }
  function _emit(type, payload, now) {
    _sentAt.push(now);
    return _send(type, payload);
  }

  function _mergeInto(stamped) {
    const rule = (policyOf(stamped.t) || {}).merge;
    if (!rule) return false;
    for (let k = 0; k < _q.length; k++) {
      const item = _q[k], e = item.ev;
      if (!e || e.t !== stamped.t || e.actor !== stamped.actor) continue;
      if (rule === "once-per-actor-target" && e.p !== stamped.p) continue;
      if (rule === "latest-per-actor") {
        // The newer order takes its own place at the end. In the old place it could come before a song it names.
        const also = (e.also || []).concat(e.src ? [e.src] : []);
        _q.splice(k, 1);
        _committed = _committed.filter((c) => c.ev !== e);
        _merged++;
        return { replaced: Object.assign({}, stamped, { also: also.concat(stamped.also || []) }) };
      }
      // The app that sent the double one still gets its answer: its id travels along.
      e.also = (e.also || []).concat(stamped.src ? [stamped.src] : []);
      _merged++;
      return { dropped: true };
    }
    return false;
  }

  function submit(stamped) {
    if (!stamped || !stamped.t) return { sent: false, reason: "nothing to send" };
    const now = _now();
    if (stamped.actor) {
      const recent = (_actorAt.get(stamped.actor) || []).filter((t) => now - t < POLICY.perActor.perMs);
      if (recent.length >= POLICY.perActor.acts) { _actorAt.set(stamped.actor, recent); return { sent: false, tooFast: true }; }
      recent.push(now);
      _actorAt.set(stamped.actor, recent);
    }
    const m = _mergeInto(stamped);
    if (m && m.dropped) return { sent: false, batched: true, merged: true };
    const ev = (m && m.replaced) ? m.replaced : stamped;
    _noteCommitted(ev);
    const urgent = isUrgent(ev.t);
    const row = policyOf(ev.t);
    const wait = urgent ? 0 : ((row && typeof row.waitMs === "number") ? row.waitMs : 1000);
    let dropped = 0;
    let resolve = null;
    // Gives the id of the act, when it is sent.
    const promise = new Promise((res) => { resolve = res; });
    _q.push({ ev: ev, due: now + wait, actor: ev.actor || null, resolve: resolve });
    while (_q.length > MAX_PENDING) { _q.shift(); dropped++; }
    // Switched off (gate.bypass is false): an instant act would open the gate by itself.
    if (urgent && POLICY.gate.bypass === true && _bypassUsed < POLICY.gate.bypassPerOpening) { _bypassUsed++; _open(now, false); }
    return { sent: false, batched: !urgent, queued: true, merged: !!(m && m.replaced), dropped: dropped, promise: promise };
  }
  function submitRaw(type, payload) {
    if (!type) return { queued: false };
    _q.push({ raw: { type: type, payload: payload || {} }, due: _now(), actor: null });
    return { queued: true };
  }

  function tick() { _bypassUsed = 0; const now = _now(); const r = _open(now, false); if (r && r.sent > 0) _lastOpenAt = now; return r; }
  function _groupDueIn(now) {
    let earliest = Infinity, grouped = 0;
    for (const x of _q) if (!x.raw && !isUrgent(x.ev.t)) { grouped++; if (x.due < earliest) earliest = x.due; }
    if (!grouped) return null;
    return grouped >= POLICY.maxPerMessage ? 0 : Math.max(0, earliest - now);
  }
  function openIfDue() {
    const now = _now(), gap = now - _lastOpenAt;
    // Timers and arriving messages both ask. waitMs and dueInMs tell the runner when to come back.
    if (gap < POLICY.gate.intervalMs) return { sent: 0, reason: "between-openings", waitMs: POLICY.gate.intervalMs - gap,
      urgent: _q.some((x) => !x.raw && isUrgent(x.ev.t)), dueInMs: _groupDueIn(now) };
    return tick();
  }
  function _open(now, all) {
    if (!_q.length) return { sent: 0 };
    if (!_send) return { sent: 0, reason: "nothing attached to send through" };
    let earliest = Infinity, grouped = 0;
    for (const x of _q) if (!x.raw && !isUrgent(x.ev.t)) { grouped++; if (x.due < earliest) earliest = x.due; }
    const groupDue = all || earliest <= now || grouped >= POLICY.maxPerMessage;
    let last = -1;
    for (let i = 0; i < _q.length; i++) if (all || _q[i].raw || isUrgent(_q[i].ev.t) || groupDue) last = i;
    if (last < 0) return { sent: 0, waiting: _q.length, dueInMs: _groupDueIn(now) };
    let sent = 0, messages = 0;
    while (last >= 0 && (all || messages < POLICY.gate.messagesPerOpening)) {
      if (!all && _budgetLeft(now) < 1) return { sent: sent, waiting: _q.length, reason: "budget" };
      const items = [];
      if (_q[0].raw) items.push(_q[0]);
      else for (let i = 0; i <= last && items.length < POLICY.maxPerMessage && !_q[i].raw; i++) items.push(_q[i]);
      _q = _q.slice(items.length); last -= items.length;
      const requeue = function () { _q = items.concat(_q); };
      let out = null;
      try {
        if (items[0].raw) out = _emit(items[0].raw.type, items[0].raw.payload, now);
        else if (items.length === 1 && isUrgent(items[0].ev.t)) out = _emit(items[0].ev.t, items[0].ev, now);
        else out = _emit("ddjp.batch", { evs: items.map((x) => x.ev) }, now);
      } catch (e) { requeue(); return { sent: sent, failed: _q.length }; }
      const batch = !items[0].raw && !(items.length === 1 && isUrgent(items[0].ev.t));
      const named = function (res) {
        const id = (res && typeof res === "object") ? res.eventId : (typeof res === "string" ? res : null);
        if (!id) return;
        const nameOf = (k) => (typeof B2StreamManager !== "undefined" && B2StreamManager.memberId) ? B2StreamManager.memberId(id, k, items.length) : null;
        items.forEach(function (x, k) { if (x.resolve) x.resolve({ eventId: batch ? nameOf(k) : id, carrier: id, member: batch ? k : null }); });
      };
      const thenable = !!(out && typeof out.then === "function"), catchable = !!(out && typeof out.catch === "function");
      // Back to the front of the queue.
      if (catchable) out.catch(requeue);
      if (thenable) out.then(named, function () {});
      else if (!catchable) named(out);
      sent += items.length; messages++;
    }
    return { sent: sent, waiting: _q.length };
  }

  // When the bot stops: everything at once.
  function flush() { return _open(_now(), true); }

  return {
    classify, judged, evaluate, stamp, submit, submitRaw, flush, tick, openIfDue, attach, reset, relays, refusal,
    isUrgent, pending, unsent, merged, URGENT, POLICY, policyOf, validatePolicy,
  };
})();
