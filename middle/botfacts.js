// File-855  Bot facts
// Job:      what only the bot and its parts need: is this tab awake, which messages are for the bot or come from it, and who is in the presence chat
// Rules:    Rule-044  The middle layer asks the engine and keeps nothing
//           Rule-009  "I cannot tell" is a real answer
// Lessons:  Lesson-010  A hidden tab slows its timers down
// History:  History-044  The bot asks only the middle layer

// --- Block-3387  Is this tab awake
// Nobody calls this part, it stands behind MiddleLayer. Every listener gets a wrapper of its own, so each hears in the order in which it began to listen, and can stop.
const BotFacts = (() => {
  const bridge = () => MatrixBridge, can = (name) => typeof bridge()[name] === "function";
  // ChatFacts uses it too (each).
  function _wrapped(start, stop) {
    const own = new Map();
    return {
      add(fn) { if (typeof fn === "function" && !own.has(fn)) own.set(fn, start(fn)); },
      remove(fn) { const mine = own.get(fn); if (mine) { own.delete(fn); stop(mine); } },
    };
  }
  // Signs of life. { came: true, at, ours }: some message came in, from anywhere. at is its server time, and ours: DDJP wrote it, so it is no chat. What it says is not told
  // here. { answered: true }: the server answered, maybe with nothing new. { slept: { gapMs } }: this tab heard nothing for that long.
  // sleepers: the list of who hears that, kept by the middle layer, because the engine cannot stop telling it.
  const awake = (sleepers) => _wrapped((fn) => {
    const mine = { came: (raw) => { if (raw) { const m = bridge().inWords(raw); fn({ came: true, at: m.at, ours: m.type !== null }); } },
      answered: () => fn({ answered: true }), slept: (x) => fn({ slept: x || {} }) };
    bridge().onRawEvent(mine.came);
    if (can("onServerAnswer")) bridge().onServerAnswer(mine.answered);
    sleepers.add(mine.slept);
    return mine;
  }, (mine) => {
    sleepers.remove(mine.slept);
    bridge().offRawEvent(mine.came);
    if (can("offServerAnswer")) bridge().offServerAnswer(mine.answered);
  });

  // --- Block-3388  Messages for the bot, and from the bot
  // For the bot: a request to change a setting, and somebody who joins the queue or adds a song. The bot looks after the queue, so it waits before it calls that person away.
  // From the bot: REP and the summaries of old songs. kind is the name of the act, see ACTS.
  // Everybody can write a message that looks like one of the bot. So this says who wrote it and where, and who hears it decides if that is good. where: the kind of channel of
  // the open room, and null when it came from somewhere else. rank: what the writer may do there, as a word. says: the whole message. at: its server time. place: its place in
  // the order of the room. A message can come more than once, with the same id.
  const KINDS = ["bot.request", "dj.join", "dj.declare", "rep.summary", "rep.add", "history.summary"];
  // typeOf: how the engine calls an act.
  function messages(typeOf) {
    const kindOf = (type) => KINDS.find((kind) => typeOf(kind) === type) || null;
    return _wrapped((fn) => {
      const mine = (raw) => {
        const m = raw ? bridge().inWords(raw) : null, kind = m && m.type !== null ? kindOf(m.type) : null;
        if (kind) fn({ kind: kind, from: m.from, id: m.id, at: m.at, place: m.place, rank: m.rank, where: m.where, says: m.says });
      };
      bridge().onRawEvent(mine);
      return mine;
    }, (mine) => bridge().offRawEvent(mine));
  }

  // --- Block-3389  The presence chat
  // ref: that chat. people and invited: who is in it, and who was asked and did not come yet. null: cannot be read. removing: { rank, need }: my level in this chat, and the one
  // that it asks to take somebody out. They can differ from the room, when a rank change did not finish. The two numbers are only for the log. can: is mine enough.
  function presenceChat(ref) {
    const out = {}, lazy = (name, get) => Object.defineProperty(out, name, { enumerable: true, get });
    lazy("people", () => bridge().joinedMembersOf(ref));
    lazy("invited", () => (can("invitedMembersOf") ? bridge().invitedMembersOf(ref) : null));
    lazy("removing", () => {
      const ask = (name) => { try { return can(name) ? bridge()[name](ref) : null; } catch (e) { return null; } };
      const rank = ask("getMyPowerLevel"), need = ask("kickLevelOf");
      return { rank: rank, need: need, can: rank === null || need === null ? null : rank >= need };
    });
    return out;
  }

  return { awake, messages, presenceChat, each: _wrapped };
})();

if (typeof module !== "undefined" && module.exports) module.exports = { BotFacts };
