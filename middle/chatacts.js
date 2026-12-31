// File-858  Chat acts
// Job:      does what is done in a chat: send, delete, start a private chat, accept or decline one, and try secure chat again
// Rules:    Rule-044  The middle layer asks the engine and keeps nothing
//           Rule-050  Never store what someone wrote in chat
// Lessons:  -
// History:  History-045  Chat asks only the middle layer

// --- Block-3396  Everything that is sent for a chat
// Nobody calls this part, it stands behind MiddleLayer.act. A chat is named by its ref, see ChatFacts. The answer of the engine goes on as it is, also an error: who asked says
// it to people. It never tries again by itself and never logs a text. No room has to be open, because private chats also work in the lobby.
const ChatActs = (() => {
  const send = (a) => MatrixBridge.sendMessage(a.ref, a.text), remove = (a) => MatrixBridge.redactEvent(a.ref, a.id);
  const DO = {
    "chat.send": send, "dm.send": send,
    // Only the server decides about these two. Your own always goes, the other needs the rank for it.
    "chat.redact.own": remove, "chat.redact": remove,
    // A new private chat with this person. Answers its ref.
    "chat.dm": (a) => MatrixAccount.createDM(a.person),
    // Answers { recorded, group, people, userId, unsure, unknown }: is it a conversation now, or a group.
    "dm.accept": (a) => MatrixAccount.acceptDMInvite(a.ref),
    "dm.decline": (a) => MatrixAccount.declineDMInvite(a.ref),
    // Answers if it works again. null: this engine cannot.
    "chat.retrySecure": () => (typeof MatrixAccount.retryCrypto === "function" ? MatrixAccount.retryCrypto() : null),
  };
  const has = (name) => Object.prototype.hasOwnProperty.call(DO, name);
  const run = (name, args) => DO[name](args || {});
  // The rows for the list ACTS that no button uses. The others have a button, so their rows stand there.
  const row = Object.freeze({ carrier: "transport", enforcer: null, rule: null, screens: false });
  const ROWS = Object.freeze({ "chat.send": row, "dm.send": row, "dm.accept": row, "dm.decline": row, "chat.retrySecure": row });

  return { has, run, ROWS };
})();

if (typeof module !== "undefined" && module.exports) module.exports = { ChatActs };
