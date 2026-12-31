// File-859  Chat facts
// Job:      tells about chats: which ones of the open room this account can read, what was written, and the private chats with other people
// Rules:    Rule-044  The middle layer asks the engine and keeps nothing
//           Rule-009  "I cannot tell" is a real answer
//           Rule-028  Keep a message with the room it came from
//           Rule-050  Never store what someone wrote in chat
// Lessons:  -
// History:  History-045  Chat asks only the middle layer

// --- Block-3397  Hear what is written
// Nobody calls this part, it stands behind MiddleLayer. A chat is named by its ref, that only the engine understands. Nothing of a chat is kept or logged here: what
// somebody wrote only goes on to who listens.
const ChatFacts = (() => {
  const bridge = () => MatrixBridge, account = () => MatrixAccount, has = (from, name) => typeof from[name] === "function";
  const lazy = (out, name, get) => Object.defineProperty(out, name, { enumerable: true, get });
  // { kind, ref, from, at, id, says, sealed, gone }. kind: "line" is a message, "deleted" means that somebody deleted one, and gone is its id, null when nobody can say
  // which. sealed: it cannot be read now. The same message can come again later, and then it can. at: the time of the server. ref: the chat it came in on, always.
  function _told(raw, event) {
    const m = bridge().inWords(raw, event);
    return m.chat ? { kind: m.chat, ref: m.ref, from: m.from, at: m.at, id: m.id, says: m.text, sealed: m.sealed, gone: m.gone } : null;
  }
  // each: gives every listener a place of its own, in the order in which they began, see BotFacts.
  const _hear = (each, wanted) => each((fn) => {
    const mine = (raw, event) => { const m = _told(raw, event); if (m && wanted(m.ref)) fn(m); };
    bridge().onRawEvent(mine);
    return mine;
  }, (mine) => bridge().offRawEvent(mine));
  // Every line from everywhere, also from channels that are no chat. Who listens takes only what came in on a chat of its own (ref).
  const messages = (each) => _hear(each, () => true);
  // Only from private chats, see conversations: listenTo.
  const privateMessages = (each) => _hear(each, (ref) => !!account().inDMScope(ref));

  // --- Block-3398  The chats of a room
  // parts: the channels of that room, { kind: ref }. The chats that this account can read, the lowest rank first and Present last: { tier, ref, past }. past false: what was
  // said before you came in is not shown, because there your activity decides if you are in it, and not your rank. A chat is left out when its rank is not unlocked, when it
  // is not joined, and also when that is not known.
  function chats(parts, unlocked) {
    const out = [], b = bridge(), joined = (ref) => { try { return !!ref && has(b, "amJoined") && !!b.amJoined(ref); } catch (e) { return false; } };
    let kinds = [];
    try { kinds = b.channelTaxonomy().filter(Boolean); } catch (e) { kinds = []; }
    const rows = kinds.filter((k) => k.kind === "chat" && typeof k.level === "number").sort((x, y) => (x.level - y.level) || (x.slug < y.slug ? -1 : 1));
    for (const k of rows) if (parts[k.key] && unlocked(k.level) && joined(parts[k.key])) out.push({ tier: k.slug, ref: parts[k.key], past: true });
    for (const k of kinds) if (k.kind === "presence" && joined(parts[k.key])) out.push({ tier: "presence", ref: parts[k.key], past: false });
    return out;
  }
  // How far this tab reaches in one chat. newest: the time of the newest thing that it holds, null when it cannot be read. mayDelete: does Matrix let me delete what others
  // wrote here. Not sure is a no. DDJP itself asks for more, see may("chat.redact"). spoke(since): reads back who wrote when, and never what: { ok, people, reachedTs, complete }.
  function reach(ref) {
    const out = {}, b = bridge();
    lazy(out, "newest", () => (has(b, "newestStampIn") ? b.newestStampIn(ref) : null));
    lazy(out, "mayDelete", () => b.mayRedactIn(ref) === true);
    out.spoke = has(b, "readBackActivity") ? (since) => b.readBackActivity(ref, since) : null;
    return out;
  }
  // The last messages of one chat, the oldest first: { id, from, at, says, sealed }. opts.window: only look among that many events, so everybody sees the same.
  async function last(ref, count, opts) {
    const r = await bridge().recentChatMessages(ref, count, opts);
    return ((r && r.messages) || []).map((m) => m && { id: m.event_id, from: m.sender, at: m.ts, says: m.body, sealed: !!m.failed });
  }
  // ready: can encrypted messages be sent and read now.
  function secure() { const a = account(); return { ready: has(a, "cryptoAvailable") && !!a.cryptoAvailable() }; }

  // --- Block-3399  Private chats
  // A conversation is with a person, and can have several refs. refs: all of them, as Matrix knows them. listenOnly(refs), listenTo(ref) and listens(ref): of which ones
  // on("conversations") tells. personIn(ref): with whom it is, or null. onlyOther(ref): { person, reason }: who is the only other one in it, or why nobody can say. refsWith(person)
  // and answerIn(person): where you can write to them now, null when there is no place. invites: who asks to talk, and rooms of other apps. countIn(ref, from): asks the
  // server how many people are in it, for the warning beside an invite. remember(ref, person) and rememberAll(): write in the list of Matrix that this is a private chat,
  // so other apps show it too.
  // Rules:    Rule-001  A conversation is a person, not a room
  function conversations() {
    const out = {}, a = account();
    lazy(out, "refs", () => a.dmRoomIds() || []);
    lazy(out, "invites", () => (has(a, "invites") ? (a.invites() || []) : []).filter((v) => v && v.verdict === "other").map((v) => ({ ref: v.ref, from: v.from || null, at: v.ts || 0, name: v.name || null,
      direct: !!v.direct, warn: v.warn || "unknown", people: v.people || { joined: 0, invited: 0 }, summary: v.summary || null })));
    out.listenOnly = (refs) => a.setDMScope(refs);
    out.listenTo = (ref) => a.addDMScope(ref);
    out.listens = (ref) => !!a.inDMScope(ref);
    out.personIn = (ref) => (has(a, "dmPeerOf") ? a.dmPeerOf(ref) : null);
    out.onlyOther = (ref) => { const one = (has(a, "oneToOnePeer") ? a.oneToOnePeer(ref) : null) || {}; return { person: one.peer || null, reason: one.reason || null }; };
    out.refsWith = (person) => (a.dmRoomsWith(person) || []).map((r) => r.ref);
    out.answerIn = (person) => a.findDMRoom(person);
    out.countIn = has(a, "requestInviteSummary") ? (ref, from) => a.requestInviteSummary(ref, from) : null;
    out.remember = (ref, person) => (has(a, "recordDirect") ? a.recordDirect(person, ref) : null);
    out.rememberAll = () => (has(a, "repairDirect") ? a.repairDirect() : null);
    return out;
  }

  return { messages, privateMessages, chats, reach, last, secure, conversations };
})();

if (typeof module !== "undefined" && module.exports) module.exports = { ChatFacts };
