// File-003  Capabilities
// Job:      answers before something is sent: may this person do this now, and why not. Asks the same lists as the
//           reducer. It is also the door for screens and features to ranks, turns and activity
// Rules:    Rule-071  Ask the same rule before you send
//           Rule-094  Ask for a rank by its name
// Lessons:  -
// History:  -

// --- Block-010  Refusals, and what it reads
// Can a limit or a rank not be read? Then the answer is no.
const B1Capabilities = (() => {

  const RANK = { UNCAT: Ranks.levelOf("uncategorized") };

  const OK = { permitted: true, reason: null };
  function no(reason) { return { permitted: false, reason: reason }; }

  // The rank that this room asks to join.
  function _minDjRank(state) {
    const v = state && state.settings && state.settings.minDjRank;
    const legal = (typeof StateDeriver !== "undefined" && StateDeriver.settingKindOf
      && StateDeriver.settingKindOf("minDjRank") === "values")
      ? (StateDeriver.SETTING_RANGES.minDjRank.values || []) : [];
    if (typeof v === "string" && legal.indexOf(v) >= 0) return v;
    try { return StateDeriver.defaultSettings().minDjRank; } catch (e) { return "uncategorized"; }
  }

  // The rank in the sentence comes from the table that refused. Written out, it is wrong after the first change.
  function _gate(act, myRank, doing) {
    const bar = Ranks.gateFor(act);
    if (bar === null) return no("Unknown action");
    if (myRank !== UNREADABLE && Ranks.permits(myRank, act)) return OK;
    return no(Ranks.labelOf(bar) + " rank required to " + doing);
  }

  let _limitUnreadSaid = false;
  // Bot rooms and the screens ask here too, so nobody has a number of their own.
  function _queueLimit() {
    const n = (typeof StateDeriver !== "undefined") ? StateDeriver.BUFFER_MAX : undefined;
    if (Number.isSafeInteger(n) && n > 0) return n;
    if (!_limitUnreadSaid) {
      _limitUnreadSaid = true;
      try {
        if (typeof Logger !== "undefined") Logger.warn("Capabilities: the engine's queue limit can't be read (StateDeriver.BUFFER_MAX: " +
          (typeof StateDeriver === "undefined" ? "no reducer" : String(n)) + ") — a declare is refused, and My queue declares nothing");
      } catch (e) {}
    }
    return null;
  }

  function inRotation(state, userId) {
    const rot = (state && state.rotation) || [];
    for (const r of rot) if (r.user === userId) return true;
    return false;
  }
  function rotationEntry(state, userId) {
    const rot = (state && state.rotation) || [];
    for (const r of rot) if (r.user === userId) return r;
    return null;
  }

  // The reason in the words of the reducer. In a bot room the bot asks here first, and people must get the same
  // answer.
  function _foldRefusal(code) {
    let words = null;
    try { words = StateDeriver.refusalText(code); } catch (e) { words = null; }
    return { permitted: false, reason: words || "Not available right now", code: code };
  }

  // A word for a rank that nobody can read. That is something else than no rank: then you count as without a rank.
  const UNREADABLE = Object.freeze({ unreadable: true });
  function _read(x) {
    if (typeof x !== "string") return x;
    const v = Ranks.levelOfWord(x);
    return (typeof v === "number") ? v : UNREADABLE;
  }

  // --- Block-011  May I: queue, songs and settings
  // state: the room now. ctx: { myId, myRank, now, target }.
  function can(verb, state, ctx) {
    state = state || {};
    ctx = ctx || {};
    const myId = ctx.myId;
    const myLv = _read(ctx.myRank);
    const myRank = (typeof myLv === "number" || myLv === UNREADABLE) ? myLv : RANK.UNCAT;
    const t = Object.assign({}, ctx.target || {});
    if (typeof t.targetRank === "string") t.targetRank = _read(t.targetRank);
    if (typeof t.newLevel === "string") t.newLevel = _read(t.newLevel);
    const np = state.nowPlaying || null;

    switch (verb) {

      case "dj.join": {
        // Only for a room that has no such setting yet: the reducer's own default.
        const bar = _minDjRank(state);
        if (myRank === UNREADABLE || !Ranks.atLeast(myRank, bar)) return no(Ranks.labelOf(bar) + " rank required to join the DJ queue");
        const me = rotationEntry(state, myId);
        if (!me) return OK;
        if (!t.songKey) return _foldRefusal("queue-full");   // target.songKey: does the join bring a song
        const lim = _queueLimit();
        if (lim === null) return no("The queue limit can't be read");
        return (me.pending || []).length < lim ? OK : _foldRefusal("queue-full");
      }

      case "dj.leave":
        return inRotation(state, myId) ? OK : no("You're not in the rotation");

      case "dj.declare": {
        const me = rotationEntry(state, myId);
        if (!me) return no("Join the rotation first");
        const lim = _queueLimit();
        if (lim === null) return no("The queue limit can't be read");
        return (me.pending || []).length < lim ? OK : no("Your queue is full");
      }

      case "dj.order":
        return inRotation(state, myId) ? OK : no("Join the rotation first");

      case "dj.undeclare": {
        const me = rotationEntry(state, myId);
        if (!me) return no("You're not in the rotation");
        const vid = t.songKey;
        const has = !!(me.pending || []).find(s => s.songKey === vid);
        return has ? OK : no("Not in your queue");
      }

      // For the skip by the room there is nothing here on purpose. No rank gives that right, only the reports of people.
      case "dj.skip":
        if (!np) return no("Nothing is playing");
        if (np.dj === myId) return OK;
        return _gate("dj.skip.others", myRank, "skip someone else's song");

      case "dj.move": {
        const g = _gate("dj.move", myRank, "move a DJ");
        if (!g.permitted) return g;
        const target = rotationEntry(state, t.userId);
        if (!target || (target.pending || []).length === 0) return no("Not a movable DJ");
        return OK;
      }

      case "dj.remove": {
        const g = _gate("dj.remove", myRank, "remove a DJ from the rotation");
        if (!g.permitted) return g;
        if (!inRotation(state, t.userId)) return no("Not in the rotation");
        return OK;
      }

      case "dj.strike": {
        const g = _gate("dj.strike", myRank, "remove someone else's song");
        if (!g.permitted) return g;
        const st = rotationEntry(state, t.userId);
        if (!st) return no("Not in the rotation");
        // Is the song still there? Otherwise the reducer refuses it.
        const has = !!(st.pending || []).find(s => s.songKey === t.songKey);
        return has ? OK : no("Not one of their songs");
      }

      case "dj.reset":
        return _gate("dj.reset", myRank, "reset the rotation");

      case "room.settings":
        return _gate("room.settings", myRank, "change room settings");

      case "bot.command":
        // Only the human owner. "owner" as a rank would let the bot in too.
        return Ranks.aboveLadder(myRank) ? OK : no("Only the room's owner can give the bot commands");

      case "react.vote": {
        if (myRank === UNREADABLE) return no("You can't vote on this");
        const ok = (typeof StateDeriver !== "undefined" && StateDeriver.voteEligible)
          ? StateDeriver.voteEligible(myId, t.djOfSong || null, myRank)   // djOfSong is never given today
          : true;
        return ok ? OK : no("You can't vote on this");
      }

      // --- Block-012  May I: ranks, kick, chat and upgrade
      // The reducer never sees these: Matrix decides. Only someone strictly below you, and that also keeps you from doing
      // it
      // to yourself. Rank of the other not given? Then yes, because Room reads both ranks again before it does something.
      case "rank.assign": {
        const g = _gate("rank.assign", myRank, "assign ranks");
        if (!g.permitted) return g;
        const newLevel = t.newLevel;
        const targetRank = t.targetRank;
        if (newLevel === UNREADABLE || (typeof newLevel === "number" && !(newLevel < myRank))) return no("Only ranks below your own");
        if (targetRank === UNREADABLE || (typeof targetRank === "number" && !(targetRank < myRank))) return no("Only ranks below your own");
        return OK;
      }

      case "chat.redact": {
        const g = _gate("chat.redact", myRank, "delete other people's messages");
        if (!g.permitted) return g;
        const tr = t.targetRank;
        if (typeof tr !== "number" || !(tr < myRank)) return no("Only messages from people ranked below you");   // an unknown rank is a no here
        return OK;
      }

      case "member.kick": {
        const g = _gate("member.kick", myRank, "remove someone from the room");
        if (!g.permitted) return g;
        const tk = t.targetRank;
        if (tk === UNREADABLE || (typeof tk === "number" && !(tk < myRank))) return no("Only people ranked below you");
        return OK;
      }
      case "member.ban": {
        const g = _gate("member.ban", myRank, "ban someone");
        if (!g.permitted) return g;
        const tb = t.targetRank;
        if (tb === UNREADABLE || (typeof tb === "number" && !(tb < myRank))) return no("Only people ranked below you");
        return OK;
      }

      case "room.invite":
        return OK;

      case "room.upgrade": {
        const g = _gate("room.upgrade", myRank, "upgrade the room");
        if (!g.permitted) return g;
        const retryAt = t.retryAt;
        const now = typeof ctx.now === "number" ? ctx.now : 0;
        if (typeof retryAt === "number" && retryAt > now) {
          return { permitted: false, reason: "Upgrade available soon", retryAt: retryAt };
        }
        return OK;
      }

    // count.set comes here too. It has no button.
    default:
        return no("Unknown action");
    }
  }

  // Acts without a target. For the others an answer without a target would mean nothing.
  const TARGET_FREE = ["dj.join", "dj.leave", "dj.declare", "dj.order", "dj.skip", "dj.reset", "room.settings", "room.invite", "bot.command"];
  const VERBS = TARGET_FREE.concat(["dj.undeclare", "dj.move", "dj.remove", "dj.strike", "react.vote", "rank.assign", "room.upgrade", "member.kick", "member.ban", "chat.redact"]);

  function snapshot(state, ctx) {
    const out = {};
    for (const v of TARGET_FREE) out[v] = can(v, state, ctx);
    return out;
  }

  // --- Block-013  Rows of the trust tables
  // The row without a rank is shown but locked: people without a rank are never enough, however many they are.
  const _TABLE_ROWS = Ranks.LADDER.map((r) => ({
    name: r.name, level: r.level, editable: r.name !== "uncategorized",
  }));
  function settingsRows() {
    return _TABLE_ROWS.map((r) => ({ name: r.name, level: r.level, editable: r.editable }));
  }
  // Always gives all seven rows, whatever came in. A table with a row missing would put a number in the wrong rank.
  function applyTableEdit(table, index, enough, withAlways, always) {
    if (typeof index !== "number" || index !== Math.floor(index)) return null;
    if (index < 0 || index >= _TABLE_ROWS.length) return null;
    if (!_TABLE_ROWS[index].editable) return null;
    const src = Array.isArray(table) ? table : [];
    const next = [];
    for (let k = 0; k < _TABLE_ROWS.length; k++) {
      const cur = src[k] || {};
      const row = { enough: (typeof cur.enough === "number" && isFinite(cur.enough)) ? cur.enough : null };
      if (withAlways) row.always = (cur.always === true);
      next.push(row);
    }
    next[index].enough = (typeof enough === "number" && isFinite(enough)) ? enough : null;
    if (withAlways) next[index].always = (always === true);
    return next;
  }

  // --- Block-014  What the app can ask
  return {
    can, snapshot, VERBS: VERBS.slice(), TARGET_FREE: TARGET_FREE.slice(), RANK,
    atLeast: (rank, name) => { const v = _read(rank); return v !== UNREADABLE && Ranks.atLeast(v, name); },
    // null: the rank cannot be read. Never take that for the last turn.
    staggerMs: (rank, spacingMs, rng, rung, floorMs) => {
      const v = _read(rank);
      return v === UNREADABLE ? null : Ranks.staggerMs(v, spacingMs, rng, rung, floorMs);
    },
    // Keep the functions around these. Written without, the other file is read at the start, when it may not be there
    // yet.
    gateFor: (act) => Ranks.gateFor(act),
    // A level of Matrix as a word. null: no level.
    wordOf: (level) => Ranks.wordOf(level),
    activityGroupOf: (type, body) =>
      (typeof StateDeriver !== "undefined" && StateDeriver.activityGroupOf)
        ? StateDeriver.activityGroupOf(type, body) : null,
    // The longest time that somebody can be away or not answer. Everyone who reads back uses this.
    activityWindowMs: (settings) => {
      const s = settings || {};
      const n = (v) => ((typeof v === "number" && isFinite(v) && v > 0) ? v : 0);
      return Math.max(n(s.botAfkMs), n(s.queueIdleMs)) + Math.max(n(s.botPingMs), n(s.botPresencePingMs));
    },
    // The longest that any settings can ask for. Older times nobody needs.
    activityLongestMs: () => ((typeof Activity !== "undefined" && Activity.maxWindowMs) ? Activity.maxWindowMs() : Infinity),
    queueLimit: () => _queueLimit(),
    rankNameOf: Ranks.nameOf,
    LADDER: Ranks.LADDER.map((r) => ({ name: r.name, level: r.level, label: r.label })),   // keep label, or the screens show high-staff
    settingsRows, applyTableEdit,
  };
})();

// Bot rooms use this same object. The screens never see which kind of room answers.
Backends.register("backend1", { Capabilities: B1Capabilities });
