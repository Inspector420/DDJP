// File-847  Room facts
// Job:      works out who is active, how long somebody is away, and what the Feed tells, from the events of the open room. It only filters and
//           counts what the engine already decided
// Rules:    Rule-044  The middle layer asks the engine and keeps nothing
//           Rule-009  "I cannot tell" is a real answer
//           Rule-076  Active means: a person did something
// Lessons:  -
// History:  History-042  Room asks the middle layer who is active, who has which rank, and which rooms there are

// --- Block-367  Who did something lately
// Counted again each time from the events we hold, so nobody stays in the list when the proof is gone. Never work out here what the room
// looks like: the engine did that, and a second answer would drift away from the first.
const RoomFacts = (() => {
  // The names of the settings that say how long, and which acts count.
  const SETTINGS = { window: "botAfkMs", groups: "activityPresence", chat: "botPresenceChat" };
  // log: the events. sources: { spine, chat }. groupsWanted: { kind of act: true }. legalFn(id): false when the room refused it. groupOfFn(type, content):
  // which kind of act it is, null when the app did it by itself. older: what the engine kept of events that are forgotten.
  function activeIn(log, nowTs, windowMs, sources, legalFn, groupsWanted, groupOfFn, older) {
    const now = (typeof nowTs === "number" && isFinite(nowTs)) ? nowTs : 0;
    const want = (typeof windowMs === "number" && isFinite(windowMs) && windowMs > 0) ? Math.floor(windowMs) : 0;
    const src = (sources && typeof sources === "object") ? sources : { spine: false, chat: false };
    const wantSpine = src.spine === true;
    const wantChat = src.chat === true;
    // Without the rules of the room, nobody counts.
    const legal = (typeof legalFn === "function") ? legalFn : function () { return true; };
    const groupOf = (typeof groupOfFn === "function") ? groupOfFn : function () { return null; };
    const wantGroups = (groupsWanted && typeof groupsWanted === "object" && !Array.isArray(groupsWanted))
      ? groupsWanted : {};
    const by = Object.create(null);
    let oldest = null, newest = null, counted = 0, refused = 0;
    for (const e of (Array.isArray(log) ? log : [])) {
      if (!e || !e.sender) continue;
      const ts = (typeof e.ts === "number" && isFinite(e.ts)) ? e.ts : 0;
      if (ts <= 0) continue;
      if (!wantSpine) continue;
      // Hand over the content too: a join by a person and a queue that fills itself have the same type.
      const grp = groupOf(e.type, e.content);
      if (grp === null) continue;
      if (wantGroups[grp] !== true) continue;
      if (legal(e.eventId) === false) { refused++; continue; }
      counted++;
      if (oldest === null || ts < oldest) oldest = ts;
      if (newest === null || ts > newest) newest = ts;
      const row = by[e.sender] || (by[e.sender] = { userId: e.sender, lastTs: 0, acts: 0 });
      row.acts++;
      if (ts > row.lastTs) row.lastTs = ts;
    }
    if (older && typeof older === "object" && wantSpine) {
      for (const u in (older.by || {})) {
        const row = older.by[u];
        for (const g in row) {
          if (wantGroups[g] !== true || typeof row[g] !== "number") continue;
          const t2 = row[g];
          if (oldest === null || t2 < oldest) oldest = t2;
          if (newest === null || t2 > newest) newest = t2;
          const r2 = by[u] || (by[u] = { userId: u, lastTs: 0, acts: 0 });
          if (t2 > r2.lastTs) r2.lastTs = t2;
        }
      }
      if (typeof older.since === "number" && (oldest === null || older.since < oldest)) oldest = older.since;
    }
    // From now back to the oldest event. The answer may never claim to know more than that (bounded).
    const reach = (oldest === null) ? 0 : Math.max(0, now - oldest);
    const effectiveWindowMs = Math.min(want, reach);
    const bounded = want > reach;
    const since = now - effectiveWindowMs;
    const people = Object.keys(by).map((k) => by[k])
      .filter((r) => r.lastTs >= since)
      .sort((a, b) => (b.lastTs - a.lastTs) || (a.userId < b.userId ? -1 : 1));
    return { people: people, since: since, reach: reach, oldestTs: oldest, newestTs: newest,
             counted: counted, refused: refused, requestedWindowMs: want,
             effectiveWindowMs: effectiveWindowMs, bounded: bounded,
             sources: { spine: wantSpine, chat: wantChat },
             groups: wantGroups,
             // This list holds no chat, so the screen must say that it may miss people.
             unobservable: wantChat ? ["chat"] : [] };
  }

  // --- Block-368  How long someone has been away
  // For the queue. The bot removes people because of this answer. So "I cannot tell" is null or known: false, never
  // 0 or a big number.
  // Rules:    Rule-004  Only people ban, and in doubt nobody goes
  function awayIn(log, settings, userId, nowTs, legalFn, groupOfFn, older) {
    if (typeof userId !== "string" || !userId) return null;
    const now = (typeof nowTs === "number" && isFinite(nowTs)) ? nowTs : 0;
    if (now <= 0) return null;
    if (!settings) return null;
    const groups = settings.activityQueue;
    if (!groups || typeof groups !== "object" || Array.isArray(groups)) return null;
    const windowMs = settings.queueIdleMs;
    if (typeof windowMs !== "number" || !isFinite(windowMs)) return null;

    let last = null, reachOldest = null;
    for (const e of log) {
      const ts = (e && typeof e.ts === "number" && isFinite(e.ts)) ? e.ts : 0;
      if (ts <= 0) continue;
      if (reachOldest === null || ts < reachOldest) reachOldest = ts;
      if (!e.sender || e.sender !== userId) continue;
      const grp = (typeof groupOfFn === "function") ? groupOfFn(e.type, e.content) : null;
      if (grp === null || groups[grp] !== true) continue;
      try { if (typeof legalFn === "function" && legalFn(e.eventId) === false) continue; }
      catch (err) {}
      if (last === null || ts > last) last = ts;
    }
    if (older) {
      const row = older.by ? older.by[userId] : null;
      if (row) {
        for (const g in row) {
          if (groups[g] === true && typeof row[g] === "number" && (last === null || row[g] > last)) last = row[g];
        }
      }
      if (typeof older.since === "number" && (reachOldest === null || older.since < reachOldest)) reachOldest = older.since;
    }
    if (last === null) {
      const reachMs = (reachOldest === null) ? 0 : Math.max(0, now - reachOldest);
      // We can see back far enough and there is nothing: then this person is away for at least that long.
      if (reachMs >= windowMs) {
        return { known: true, idleMs: reachMs, overdue: true, windowMs: windowMs,
                 lastTs: null, reachMs: reachMs, bounded: true };
      }
      return { known: false, idleMs: null, overdue: false, windowMs: windowMs,
               reachMs: reachMs };
    }
    const idleMs = Math.max(0, now - last);
    return { known: true, idleMs: idleMs, overdue: idleMs >= windowMs, windowMs: windowMs,
             lastTs: last, reachMs: (reachOldest === null) ? 0 : Math.max(0, now - reachOldest) };
  }

  // --- Block-3363  Who spoke, added to who did something
  // chats: for each chat that this person can read { name, people: { person: time }, coveredFrom: from when we know it }. Chat is never among
  // the events of the room, so it comes from outside.
  function withChat(f, chats, nowTs, windowMs, chatCounts) {
    const list = Array.isArray(chats) ? chats : [], last = Object.create(null);
    // chatKnownFrom: from when we know all chats. Did someone say nothing? Only sure for the time after that.
    let knownFrom = -Infinity;
    for (const t of list) {
      const from = (typeof t.coveredFrom === "number") ? t.coveredFrom : Infinity;
      if (from > knownFrom) knownFrom = from;
      for (const u of Object.keys(t.people)) if (!(last[u] >= t.people[u])) last[u] = t.people[u];
    }
    const rec = { chatLast: last, chatKnownFrom: list.length ? knownFrom : null, chatTierCount: list.length };
    if (!chatCounts) return Object.assign({}, f, { source: "own", chatSeen: false, unknownTiers: [] }, rec);
    const now = nowTs, since = now - windowMs, byId = Object.create(null), unknown = [];
    const people = ((f && f.people) || []).map((p) => { const q = Object.assign({}, p); if (q.userId) byId[q.userId] = q; return q; });
    for (const t of list) {
      if (t.coveredFrom === null || t.coveredFrom > since) unknown.push(t.name);
      for (const u of Object.keys(t.people)) {
        const ts = t.people[u];
        if (!(ts >= since && ts <= now)) continue;
        if (byId[u]) { if (!(byId[u].lastTs >= ts)) byId[u].lastTs = ts; }
        else { byId[u] = { userId: u, lastTs: ts, acts: 0, chat: true }; people.push(byId[u]); }
      }
    }
    return Object.assign({}, f, { people: people, unobservable: [], chatSeen: true, unknownTiers: unknown.sort(), source: "own" }, rec);
  }

  // --- Block-371  What happened in the room
  // Every type of event stands in one of these two lists, so a new one is always a choice. shownByDefault: in the
  // chat. moderation: gets the colour.
  // History:  History-006  Which events the chat shows and colours
  const FEED_KINDS = {
    "ddjp.dj.join":       { verb: "joined the DJ queue",        group: "rotation", shownByDefault: false, moderation: false },
    "ddjp.dj.leave":      { verb: "left the DJ queue",          group: "rotation", shownByDefault: false, moderation: false },
    "ddjp.dj.play":       { verb: "started a song",             group: "playback", shownByDefault: false, moderation: false },
    "ddjp.dj.skip":       { verb: "skipped a song",             group: "playback", shownByDefault: true,  moderation: true  },
    "ddjp.media.skip":    { verb: "skipped an unplayable song", group: "playback", shownByDefault: true,  moderation: false },
    "ddjp.dj.vote":       { verb: "upvoted the song",           group: "reaction", shownByDefault: false, moderation: false },
    "ddjp.dj.save":       { verb: "saved the song",             group: "reaction", shownByDefault: true,  moderation: false },
    "ddjp.room.settings": { verb: "changed the room settings",  group: "settings", shownByDefault: true,  moderation: true  },
    "ddjp.dj.strike":     { verb: "struck a song",              group: "moderation", shownByDefault: true, moderation: true  },
    "ddjp.dj.remove":     { verb: "removed a DJ",               group: "moderation", shownByDefault: true, moderation: true  },
    "ddjp.dj.reset":      { verb: "reset the rotation",         group: "moderation", shownByDefault: true, moderation: true  },
    "ddjp.dj.move":       { verb: "moved a DJ",                 group: "moderation", shownByDefault: true, moderation: true  },
    "ddjp.bot.here":      { verb: "came online as the room's bot", group: "settings", shownByDefault: false, moderation: false },
  };
  // Not told, and why.
  const FEED_UNNAMED = {
    "ddjp.dj.declare":   "your own buffer, not a room act — a feed of these is a feed of typing",
    "ddjp.dj.undeclare": "same: the private buffer, not the room",
    "ddjp.dj.order":     "same: reordering your own buffer changes nothing anybody else sees",
    "ddjp.play.len":     "a per-client measurement of the SAME song, one per person per playing — " +
                         "narrating them would bury every real act under a length declaration",
    "ddjp.play.blocked": "same shape: a report about one person's player, not a room act",
    "ddjp.count.set":    "an owner correction to a display tally; the tally is display-level (P5)",
  };

  function feedOf(log, legalFn, opts) {
    const o = opts || {};
    const limit = (typeof o.limit === "number" && isFinite(o.limit) && o.limit > 0)
      ? Math.floor(o.limit) : 200;
    const legal = (typeof legalFn === "function") ? legalFn : function () { return true; };
    // Only what came after this moment. How far back we see is still counted over everything.
    const since = (typeof o.since === "number" && isFinite(o.since)) ? o.since : null;
    const rows = [];
    let refused = 0, unnamed = 0, counted = 0;
    let oldestTs = null, newestTs = null, oldestL = null;
    for (const e of (Array.isArray(log) ? log : [])) {
      if (!e || !e.eventId || !e.type) continue;
      const ts = (typeof e.ts === "number" && isFinite(e.ts)) ? e.ts : 0;
      const l = (typeof e.l === "number" && isFinite(e.l)) ? e.l : null;
      counted++;
      if (ts > 0) {
        if (oldestTs === null || ts < oldestTs) oldestTs = ts;
        if (newestTs === null || ts > newestTs) newestTs = ts;
      }
      if (l !== null && (oldestL === null || l < oldestL)) oldestL = l;
      if (since !== null && !(ts > since)) continue;
      // The events also hold what the room refused. That may never look as if it happened.
      let ok = true;
      try { ok = legal(e.eventId) !== false; } catch (err) { ok = true; }
      // In a bot room the "no" is an event of its own. It is told about the person who asked.
      if (e.type === "ddjp.bot.refused") {
        refused++;
        if (o.refused === true) {
          const c = e.content || {};
          const rk = FEED_KINDS[c.of];
          rows.push({ eventId: e.eventId, type: c.of || e.type, verb: rk ? rk.verb : "sent something",
                      group: rk ? rk.group : null, moderation: !!(rk && rk.moderation), sender: e.sender || null, ts: ts, l: l, refused: true,
                      reason: { code: "bot-refused", detail: null, text: String(c.reason || "refused") } });
        }
        continue;
      }
      // Not every type is judged. Without a reason for a no, it was not refused.
      if (!ok && typeof o.judgedOf === "function") {
        let judged = true;
        try { judged = !!o.judgedOf(e.eventId); } catch (err) { judged = true; }
        if (!judged) ok = true;
      }
      if (!ok) {
        refused++;
        if (o.refused === true) {
          const rk = FEED_KINDS[e.type];
          let reason = null;
          try { reason = (typeof o.reasonOf === "function") ? o.reasonOf(e.eventId) : null; } catch (err) { reason = null; }
          rows.push({ eventId: e.eventId, type: e.type, verb: rk ? rk.verb : "sent something", group: rk ? rk.group : null,
                      moderation: !!(rk && rk.moderation), sender: e.sender || null, ts: ts, l: l, refused: true, reason: reason });
        }
        continue;
      }
      const k = FEED_KINDS[e.type];
      // A join with a song is My queue at work. Only the press on Join, without a song, is somebody who joined.
      const isOnlySong = e.type === "ddjp.dj.join" && !!(e.content && e.content.v);
      if (!k || isOnlySong) { unnamed++; continue; }
      rows.push({ eventId: e.eventId, type: e.type, verb: k.verb, group: k.group, moderation: !!k.moderation,
                  sender: e.sender || null, ts: ts, l: l });
    }
    rows.sort((a, b) => (b.ts - a.ts) || ((a.eventId < b.eventId) ? 1 : (a.eventId > b.eventId ? -1 : 0)));
    const total = rows.length;
    const shown = rows.slice(0, limit);
    return {
      rows: shown, total: total, truncated: total > limit, limit: limit,
      counted: counted, refused: refused, unnamed: unnamed,
      oldestTs: oldestTs, newestTs: newestTs, oldestL: oldestL,
      held: counted, roomExists: !!o.roomExists,
      // An empty list can mean: nothing happened yet, or it was forgotten while the room goes on.
      origin: counted > 0 ? "held" : (o.roomExists ? "forgotten" : "nothing-yet"),
    };
  }

  // --- Block-3364  The same, asked of the open room
  // ask: how to reach the engine. state, log and older are read each time. legal, groupOf and refusal give the function to ask, or null when this engine has none.
  function of(ask) {
    const settings = () => { const s = ask.state(); return (s && s.settings) || null; };
    const read = (fn, none) => { try { const v = fn(); return v === undefined ? none : v; } catch (e) { return none; } };
    const windowOf = (s) => ((s && typeof s[SETTINGS.window] === "number" && isFinite(s[SETTINGS.window])) ? s[SETTINGS.window] : 0);
    // No time window to hand in, on purpose: the settings of the room decide.
    // opts.person: how long this one is away, instead of who is active.
    function active(nowTs, opts) {
      const s = read(settings, null), log = read(ask.log, null), older = read(ask.older, null), legal = ask.legal(), groupOf = ask.groupOf();
      if (opts && opts.person !== undefined) return log === null ? null : awayIn(log, s, opts.person, nowTs, legal, groupOf, older);
      const g = s ? s[SETTINGS.groups] : null;
      return activeIn(log || [], nowTs, windowOf(s), { spine: true, chat: !!s && s[SETTINGS.chat] === true }, legal,
        (g && typeof g === "object" && !Array.isArray(g)) ? g : null, groupOf, older);
    }
    function presence(nowTs, chats) {
      const s = read(settings, null);
      return withChat(active(nowTs), chats, nowTs, windowOf(s), !!s && s[SETTINGS.chat] === true);
    }
    // Also the time of the warning, because the bot looks that far back.
    function lookBackMs() { const s = read(settings, null) || {}, w = read(() => ask.windowMs(s), 0); return Math.max(windowOf(s), (typeof w === "number" && isFinite(w)) ? w : 0); }
    // opts: limit, since (only what came after this time), refused (true: also what the room refused, with the reason).
    function feed(opts) {
      const st = read(ask.state, null), refusal = ask.refusal();
      const whyOf = refusal ? (id) => { try { return refusal(id); } catch (e) { return null; } } : null;
      return feedOf(read(ask.log, null) || [], ask.legal(), Object.assign({}, opts, {
        roomExists: !!(st && (st.nowPlaying || (st.rotation && st.rotation.length > 0))),
        reasonOf: (opts && opts.refused === true) ? (whyOf || (() => null)) : null,
        judgedOf: refusal ? (id) => { try { return !!refusal(id); } catch (e) { return true; } } : null }));
    }
    return { active, presence, lookBackMs, feed };
  }

  // Only `of` and FEED_KINDS are for the app, and only MiddleLayer uses them. The rest is for the tests.
  return { of, activeIn, feedOf, FEED_KINDS, FEED_UNNAMED, SETTINGS };
})();

if (typeof module !== "undefined" && module.exports) module.exports = { RoomFacts };
