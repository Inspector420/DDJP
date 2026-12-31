// File-848  Room list facts
// Job:      tells which rooms this account knows, and what stands beside each: the invites, what is missing in a room, channels that are left over, and rooms of
//           other apps
// Rules:    Rule-044  The middle layer asks the engine and keeps nothing
//           Rule-009  "I cannot tell" is a real answer
// Lessons:  -
// History:  History-042  Room asks the middle layer who is active, who has which rank, and which rooms there are

// --- Block-3365  One room
// A room is named by its ref. Only the engine knows what is in it, everybody else only hands it back. What Room itself is doing with rooms (making, joining, leaving,
// repairing) is not known here: Room adds that, or hands it in.
const RoomList = (() => {
  const bridge = () => ((typeof MatrixBridge !== "undefined" && MatrixBridge) ? MatrixBridge : null);
  const account = () => ((typeof MatrixAccount !== "undefined" && MatrixAccount) ? MatrixAccount : null);
  const has = (from, name) => !!from && typeof from[name] === "function";
  const askOr = (none, name, ...what) => { const b = bridge(); return has(b, name) ? b[name](...what) : none; };
  const lazy = (out, name, get) => Object.defineProperty(out, name, { enumerable: true, get });

  // kind: what sort of room it is, see roomKind of the engine. It also takes the record a room was made with, for a room that is not known yet.
  // mine: my membership: "join", "invite", "leave" or "ban", null when I do not know the room, undefined when it cannot be read.
  // rank: my rank in this one room, as a word, null when it cannot be read. In its channels it can be another one. owner: may I do here what only the owner may. last: the time of the newest thing in it.
  function one(ref) {
    const out = {};
    lazy(out, "kind", () => askOr(null, "roomKind", ref));
    lazy(out, "name", () => askOr(null, "roomName", ref));
    lazy(out, "mine", () => askOr(undefined, "myMembershipIn", ref));
    lazy(out, "owner", () => { const rank = askOr(null, "getMyPowerLevel", ref); return rank !== null && rank !== undefined && typeof Capabilities.atLeast === "function" && Capabilities.atLeast(rank, "owner") === true; });
    lazy(out, "rank", () => Capabilities.wordOf(askOr(null, "getMyPowerLevel", ref)));
    lazy(out, "visibility", () => askOr(null, "getSpaceVisibility", ref));
    lazy(out, "last", () => askOr(null, "newestStampIn", ref));
    // stillIn: how many channels made for this room this account is in, also when it left the room itself.
    lazy(out, "stillIn", () => askOr([], "markedFor", ref).length);
    // type: the kind of room that it is. known: this app has it. ready: it is finished. parts: the channels that such a room can have.
    lazy(out, "type", () => { const id = (out.kind || {}).mode; return { known: Backends.has(id), ready: Backends.isReady(id), parts: (Backends.planFor && Backends.planFor(id)) || [] }; });
    return out;
  }

  // --- Block-3366  Kinds of rooms, and names of channels
  // list: what somebody can make. parts: the channels that a room of this kind is made of. now: the kind that runs now. toMake: how many channels a new room gets.
  // settings: what a new room begins with.
  function roomTypes() {
    const engines = (typeof Backends !== "undefined" && Backends.modes) ? Backends : null, out = {};
    lazy(out, "list", () => (engines ? engines.modes().filter((id) => engines.isReady(id)).map((id) => engines.describe(id)).filter(Boolean) : []));
    lazy(out, "parts", () => askOr(null, "channelTaxonomy"));
    lazy(out, "now", () => ((engines && engines.active) ? engines.active() : null));
    lazy(out, "toMake", () => MatrixBridge.creationPlan({}).total);
    lazy(out, "settings", () => StreamManager.newRoomSettings());
    return out;
  }
  // How far a room is with its upgrades. parts: its channels, { kind: ref }. top: the last batch that there is. reached: the highest batch that is complete. madeAt(n): when the
  // newest channel of that batch was made. byOwner(rank): did this come from the owner. giveBotRank: only looks if the bot has its rank in new channels, and gives it if not.
  // allowed: { ok, reason, need, rank }. With half an upgrade a room is worse off than with none, so what cannot be read is a no. The bot is just below what Matrix needs,
  // and would fail halfway. need and rank are only for the log.
  function upgrade(ref, parts) {
    const out = {};
    lazy(out, "top", () => askOr(null, "maxUpgradeBatch"));
    lazy(out, "reached", () => MatrixBridge.highestPresentBatch(parts));
    out.madeAt = (n) => askOr(null, "batchMadeAt", parts, n);
    out.byOwner = (rank) => Capabilities.atLeast(rank, "owner");
    out.giveBotRank = (added, how) => MatrixBridge.botLevelAfterUpgrade(ref, added, how);
    lazy(out, "allowed", () => {
      let level = null, need = null;
      try { level = ref ? MatrixBridge.getMyPowerLevel(ref) : null; } catch (e) { level = null; }
      if (typeof level !== "number" || !isFinite(level)) return { ok: false, reason: "unreadable-rank" };
      if (!Capabilities.atLeast(level, "owner")) return { ok: false, reason: "not-owner" };
      try { need = MatrixBridge.spaceChildLevel(); } catch (e) { need = null; }
      if (typeof need !== "number" || !isFinite(need)) return { ok: false, reason: "unreadable-requirement" };
      return level < need ? { ok: false, reason: "below-space-write", need: need, rank: level } : { ok: true };
    });
    return out;
  }

  // --- Block-3367  The list, and what is not right in a room
  // opts.open: the room that is open now. An invite for one of its channels waits for nobody.
  // rooms: { ref, name, owner, waiting: how many of its channels wait }. invited: { ref, name, from, ts, waiting: which channels wait with it }. unconfirmed: invites
  // that nobody can trust, with why. invites: every invite as the engine sees it, null when they cannot be read, and then why says what went wrong. Only the invites are read at once: going through all
  // rooms takes longer, and while an account loads this is asked for every room that comes.
  function rooms(opts) {
    if (askOr(false, "hasClient") !== true) return null;
    const a = account(), out = { invites: null };
    try { out.invites = has(a, "invites") ? (a.invites() || []) : []; } catch (e) { out.invites = null; out.why = (e && e.message) || String(e); }
    let all = null;
    const read = () => (all = all || _all(out.invites || [], (opts && opts.open) || null));
    for (const name of ["rooms", "invited", "unconfirmed"]) lazy(out, name, () => read()[name]);
    return out;
  }
  function _all(invites, open) {
    const out = { rooms: [], invited: [], unconfirmed: [] }, waits = Object.create(null), under = Object.create(null), put = (list, key, what) => { (list[key] = list[key] || []).push(what); };
    for (const v of invites) {
      if (v.verdict === "room") out.invited.push({ ref: v.ref, name: v.name || v.ref, from: v.from, ts: v.ts, waiting: [] });
      else if (v.verdict === "channel" && v.verified) { if (v.room !== open) put(waits, v.room, v.kind); }
      else if (v.verdict === "channel" && v.waitsUnder) put(under, v.waitsUnder, v.kind);
      else if (v.verdict === "channel" || v.verdict === "unreadable") out.unconfirmed.push({ ref: v.ref, name: v.name || v.ref, from: v.from, ts: v.ts, why: v.why });
    }
    for (const r of out.invited) r.waiting = under[r.ref] || [];
    for (const ref of askOr([], "roomIds")) {
      const r = one(ref), kind = r.kind, mine = kind && kind.ddjp ? r.mine : null;
      if (mine === "join" || mine === undefined) out.rooms.push({ ref: ref, name: r.name, owner: r.owner, waiting: (waits[ref] || []).length });
    }
    return out;
  }
  // Only from what we already have, without asking Matrix. found: null when it cannot be read. mayRepair: a repair adds channels, so it needs the right for that.
  function attention(ref) {
    const out = {};
    lazy(out, "found", () => askOr(null, "roomAttention", ref));
    lazy(out, "mayRepair", () => { const b = bridge(); return has(b, "mayAddTo") ? b.mayAddTo(ref) === true : false; });
    return out;
  }
  function leaveNotice(ref) {
    let owner = false, open = false;
    try { owner = one(ref).owner; } catch (e) { owner = false; }
    try { open = one(ref).visibility === "public"; } catch (e) { open = false; }
    return { owner: owner, visibility: open ? "public" : "private" };
  }

  // --- Block-3368  Channels without their room, and rooms of other apps
  // Channels you are still in, but not in their room any more. exclude: rooms that are being made, joined or left right now. null: not known yet.
  function leftovers(opts) {
    const ids = askOr(null, "leftoverChannels", { exclude: (opts && opts.exclude) || [] });
    return Array.isArray(ids) ? { count: ids.length, ids: ids.slice() } : null;
  }
  // Rooms of this account that are not from DDJP, the quietest first. exclude: more refs to leave out. older: rooms of an older version of DDJP, they are in the
  // list too. plan(refs, alone): in which groups and order to leave these, a space after what is in it.
  function otherRooms(opts) {
    if (askOr(false, "hasClient") !== true || askOr(false, "isSynced") !== true) return null;
    const ex = new Set((opts && opts.exclude) || []), a = account(), rows = [], older = [], sayOlder = (ref, kind) => { if (!older.some((o) => o.ref === ref)) older.push({ ref: ref, name: one(ref).name || ref, format: kind.format, opens: kind.opens }); return true; };
    try { if (has(a, "dmRoomIds")) for (const id of (a.dmRoomIds() || [])) ex.add(id); } catch (e) {}
    const isOlder = (kind) => !!(kind && kind.space && kind.mode && kind.older);
    const ofOlder = (ref, kind) => {
      if (isOlder(kind)) return sayOlder(ref, kind);
      if (!kind.partOf || kind.partOf === ref || one(kind.partOf).mine !== "join") return false;
      const above = one(kind.partOf).kind;
      return isOlder(above) ? sayOlder(kind.partOf, above) : false;
    };
    for (const ref of askOr([], "roomIds")) {
      if (!ref || ex.has(ref)) continue;
      const r = one(ref);
      if (r.mine !== "join") continue;
      const kind = r.kind;
      if (!kind || kind.ddjp || (kind.marked && !ofOlder(ref, kind))) continue;
      const people = askOr(null, "joinedCount", ref), last = r.last;
      rows.push({ ref: ref, name: r.name || ref, space: kind.space, people: (typeof people === "number" && isFinite(people) && people > 0) ? people : null,
        last: (typeof last === "number" && isFinite(last) && last > 0) ? last : null, inside: 0 });
    }
    const listed = new Set(rows.map((r) => r.ref)), spaces = new Set(rows.filter((r) => r.space).map((r) => r.ref));
    for (const r of rows) if (r.space) r.inside = _insideOf(r.ref, listed, spaces).length;
    rows.sort((x, y) => ((x.last === null) - (y.last === null)) || ((x.last || 0) - (y.last || 0)) || (x.name < y.name ? -1 : (x.name > y.name ? 1 : 0)));
    // What stands under what. Everything stands somewhere, also when two spaces hold each other.
    const at = new Map(rows.map((r, i) => [r.ref, i])), inSome = new Set();
    for (const r of rows) {
      if (!r.space) continue;
      const own = _groups(r.ref, listed, spaces, new Set(), []).pop();
      r.kids = own.after.concat(own.ids).sort((x, y) => at.get(x) - at.get(y));
      for (const k of r.kids) inSome.add(k);
    }
    for (const r of rows) r.top = !inSome.has(r.ref);
    const reached = new Set();
    const walk = (ref) => { if (reached.has(ref)) return; reached.add(ref); const r = rows[at.get(ref)]; if (r && r.kids) r.kids.forEach(walk); };
    for (const r of rows) if (r.top) walk(r.ref);
    for (const r of rows) if (!reached.has(r.ref)) { r.top = true; walk(r.ref); }
    return { count: rows.length, rooms: rows, now: askOr(null, "newestStampHeld"), older: older, plan: (refs, alone) => _plan(refs, alone, listed, spaces) };
  }
  // The list and the leaving both use this, so what you see is what is left. Never leave anything else.
  function _groups(ref, listed, spaces, seen, groups) {
    seen.add(ref);
    const kids = (askOr([], "roomsInside", ref) || []).filter((id) => listed.has(id) && !seen.has(id));
    for (const k of kids) seen.add(k);
    const subs = kids.filter((k) => spaces.has(k)), plain = kids.filter((k) => !spaces.has(k));
    for (const sp of subs) _groups(sp, listed, spaces, seen, groups);
    groups.push({ room: ref, ids: plain, after: subs });
    return groups;
  }
  function _insideOf(ref, listed, spaces) {
    const out = [];
    for (const g of _groups(ref, listed, spaces, new Set(), [])) for (const id of g.ids.concat(g.room === ref ? [] : [g.room])) out.push(id);
    return out;
  }
  function _plan(refs, alone, all, spaces) {
    if (alone) return spaces.has(refs[0]) ? _groups(refs[0], all, spaces, new Set(), []) : [{ room: null, ids: refs.slice(), after: [] }];
    const listed = new Set([...all].filter((ref) => refs.indexOf(ref) >= 0)), inside = new Set(), seen = new Set();
    for (const ref of refs) if (spaces.has(ref)) for (const x of _insideOf(ref, listed, spaces)) inside.add(x);
    const groups = [{ room: null, ids: refs.filter((ref) => !spaces.has(ref) && !inside.has(ref)), after: [] }];
    for (const ref of refs) if (spaces.has(ref) && !inside.has(ref) && !seen.has(ref)) _groups(ref, listed, spaces, seen, groups);
    return groups;
  }

  // --- Block-3369  Who has the turn
  // Joining and leaving go one at a time. busy: something has the turn, what: its words. waiting: who comes after it.
  // recheck: ask everyone who waits, or has the turn, if they still want it. Who does not, goes out of the way. The words say why.
  function door(opts) {
    if (opts && opts.recheck) return askOr(null, "recheckTurns", opts.recheck);
    return askOr(null, "doorState");
  }

  return { one, roomTypes, upgrade, rooms, attention, leaveNotice, leftovers, otherRooms, door };
})();

if (typeof module !== "undefined" && module.exports) module.exports = { RoomList };
