// File-028  Engine switch
// Job:      holds four names (StreamManager, MatrixBridge, MatrixAccount, Capabilities) that the whole app uses, and puts the
//           engine behind them that a room asks for
// Rules:    Rule-034  Never redeclare or replace the four interface names
// Lessons:  -
// History:  -

// --- Block-205  The four names
// Empty until an engine is connected. So look if the function is there, not only if the name is there.
// Do not move this file to backends/: the test on "who may use what" only looks at the folders in there.
const StreamManager = {};
const MatrixBridge  = {};
const MatrixAccount = {};
const Capabilities  = {};

// --- Block-206  The list of engines
const Backends = (() => {
  // Every engine must bring all four. If one is missing, bind stops at once, so it does not go wrong later somewhere
  // else.
  const SLOTS = ["StreamManager", "MatrixBridge", "MatrixAccount", "Capabilities"];

  const _shells = { StreamManager, MatrixBridge, MatrixAccount, Capabilities };
  const _reg = Object.create(null);
  let _active = null;

  // Each engine calls this itself while it loads. What it can tell about itself (opts):
  // channels: the Matrix rooms that one of our rooms is made of
  // label, blurb: how it is offered when someone makes a room. Without a label it is not offered
  // idleSettings: room settings that do nothing in this engine, so the settings panel leaves them out
  // backups, peerSeals: false when members do not send backups, or do not make save points
  // ready: false means that its rooms are refused. bootstrap: this is the engine for the lobby
  // Telling others about a room is not in here on purpose: that must not belong to one engine.
  function register(modeId, impl, opts) {
    if (!modeId || typeof modeId !== "string") throw new Error("Backends.register: modeId required");
    const o = opts || {};
    const entry = _reg[modeId] || (_reg[modeId] = { modeId, parts: {}, ready: false, bootstrap: false });
    for (const slot of SLOTS) {
      if (impl && impl[slot]) entry.parts[slot] = impl[slot];
    }
    if (o.ready !== undefined) entry.ready = !!o.ready;
    if (o.bootstrap) entry.bootstrap = true;
    if (Array.isArray(o.channels)) entry.channels = o.channels.slice();
    if (typeof o.label === "string") entry.label = o.label;
    if (Array.isArray(o.idleSettings)) entry.idleSettings = o.idleSettings.slice();
    if (typeof o.blurb === "string") entry.blurb = o.blurb;
    if (o.backups === false) entry.backups = false;
    if (o.peerSeals === false) entry.peerSeals = false;
    return entry;
  }

  function has(modeId) { return !!_reg[modeId]; }
  // Ready means that it is complete and says so itself, not that it works.
  function isReady(modeId) { return !!(_reg[modeId] && _reg[modeId].ready && _missing(modeId).length === 0); }
  function active() { return _active; }
  function modes() { return Object.keys(_reg); }

  // Works without connecting the engine, so you can make a room for an engine that is not running now. Do not
  // connect it first: if making the room fails, the lobby is left with the wrong engine.
  function planFor(modeId) {
    const e = _reg[modeId];
    return (e && e.channels) ? e.channels : null;
  }

  function describe(modeId) {
    const e = _reg[modeId];
    if (!e || !e.label) return null;
    return { id: e.modeId, label: e.label, blurb: e.blurb || "",
             idleSettings: (e.idleSettings || []).slice(), backups: e.backups !== false, peerSeals: e.peerSeals !== false };
  }

  function _missing(modeId) {
    const e = _reg[modeId];
    if (!e) return SLOTS.slice();
    return SLOTS.filter((s) => !e.parts[s]);
  }

  // --- Block-207  Choose and connect an engine
  // Rules:    Rule-052  A room names its engine when it is made
  function resolveMode(createContent) {
    if (!createContent || typeof createContent !== "object") return null;
    const m = createContent.ddjp_mode;
    return (typeof m === "string" && m) ? m : null;
  }

  // Everything of the old engine goes out first. If not, the old one still answers what the new one does not have,
  // and the room only seems to work.
  function bind(modeId) {
    const e = _reg[modeId];
    if (!e) throw new Error("Backends.bind: no engine registered for mode \"" + modeId + "\"");
    const missing = _missing(modeId);
    if (missing.length) {
      throw new Error("Backends.bind: engine \"" + modeId + "\" is missing " + missing.join(", "));
    }
    for (const slot of SLOTS) _fill(_shells[slot], e.parts[slot]);
    _active = modeId;
    try { if (typeof Logger !== "undefined" && Logger.info) Logger.info("Backends: bound " + modeId); } catch (err) {}
    return modeId;
  }

  // For the lobby: signing in and the list of rooms work before any room is open. When you leave a room, Room first
  // resets the engine of that room and then calls this.
  function bindBootstrap() {
    const id = Object.keys(_reg).find((k) => _reg[k].bootstrap);
    if (!id) throw new Error("Backends.bindBootstrap: no engine registered itself as bootstrap");
    return bind(id);
  }

  function _fill(shell, src) {
    for (const k of Object.keys(shell)) delete shell[k];
    Object.assign(shell, src);
  }

  return { register, has, isReady, bind, bindBootstrap, resolveMode, planFor, describe, active, modes, _missing };
})();
