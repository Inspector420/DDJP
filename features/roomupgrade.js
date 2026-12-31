// File-064  Room upgrade
// Job:      adds the next batch of rank channels to a room, when the owner asks and two hours have passed
// Rules:    Rule-093  Give a rank only when its channels exist
//           Rule-125  Look again after you waited
//           Rule-070  One rank change at a time, until it is read back
// Lessons:  -
// History:  History-043  Room does everything through the middle layer

// --- Block-395  Where the upgrade of this room stands
const RoomUpgrade = (() => {
  const COOLDOWN_MS = 2 * 60 * 60 * 1000;
  // Ask every time: it depends on the room that is open. No answer means no upgrade, never a number of our own.
  function _topBatch() {
    try {
      const n = MiddleLayer.upgrade().top;
      if (typeof n === "number" && isFinite(n) && n >= 1) return n;
    } catch (e) {}
    return null;
  }

  let ownerChannelId = null;
  let _events = [];   // { kind: "start" | "done", n, ts, rank }
  const _subs = [];
  const _statusListeners = [];
  let _timer = null;
  let _lastCanUpgrade = null;
  let _running = false;

  function _computeStatus(events, now, batchFloor, maxBatch, madeAt) {
    const top = (typeof maxBatch === "number" && isFinite(maxBatch) && maxBatch >= 1) ? maxBatch : null;
    const hasPath = top !== null && top > 1;
    let maxDone = 0, lastDoneTs = null;
    const started = {}, doneSet = {};
    for (const e of events) {
      if (!e || typeof e.n !== "number") continue;
      // Only what came in through the owner channel counts.
      if (typeof e.rank === "number" && !MiddleLayer.upgrade().byOwner(e.rank)) continue;
      if (e.kind === "start") started[e.n] = true;
      if (e.kind === "done") {
        doneSet[e.n] = true;
        if (e.n > maxDone) { maxDone = e.n; lastDoneTs = e.ts || null; }
      }
    }
    // The channels are the truth: a batch that is there counts, also without its "done" event.
    const currentBatch = Math.max(1, maxDone, batchFloor || 0);
    const nextBatch = (hasPath && currentBatch < top) ? currentBatch + 1 : null;
    let inProgress = null;
    if (nextBatch !== null && started[nextBatch] && !doneSet[nextBatch]) inProgress = nextBatch;
    // A repair sends no event, so the newest channel can start the two hours too.
    const from = Math.max(lastDoneTs || 0, (typeof madeAt === "number" && isFinite(madeAt) && madeAt > 0) ? madeAt : 0);
    const nextAvailableAt = from ? from + COOLDOWN_MS : 0;
    const cooldownPassed = now >= nextAvailableAt;
    const canUpgradeNow = (inProgress !== null) || (nextBatch !== null && cooldownPassed);
    return { currentBatch, nextBatch, maxBatch: top, hasPath, inProgress, nextAvailableAt, canUpgradeNow };
  }

  function status() {
    let floor = 1, madeAt = null;
    try { floor = MiddleLayer.upgrade(null, Room.getChannels()).reached; } catch (e) {}
    try { madeAt = MiddleLayer.upgrade(null, Room.getChannels()).madeAt(floor); } catch (e) { madeAt = null; }
    return _computeStatus(_events, Date.now(), floor, _topBatch(), madeAt);
  }

  function hasUpgradePath() { return status().hasPath === true; }

  function onStatusChange(fn) { if (fn && !_statusListeners.includes(fn)) _statusListeners.push(fn); }
  function _notify() {
    const s = status();
    for (const fn of _statusListeners) { try { fn(s); } catch (e) {} }
  }

  // --- Block-396  Listen while a room is open
  function _record(kind, entry) {
    const n = entry && entry.content ? entry.content.n : undefined;
    if (typeof n !== "number") return;
    _events.push({ kind: kind, n: n, ts: entry.ts || 0, rank: entry.senderRank });
    _notify();
  }

  function _cleanup() {
    for (const s of _subs) MiddleLayer.off("arrivalStamp", s[1], { of: [s[0]] });
    _subs.length = 0;
    if (_timer) clearInterval(_timer);
    _timer = null;
  }

  function init(ownerEventsChannelId) {
    _cleanup();
    ownerChannelId = ownerEventsChannelId;
    _events = [];
    _lastCanUpgrade = null;
    const onStart = (e) => _record("start", e);
    const onDone = (e) => _record("done", e);
    MiddleLayer.on("arrivalStamp", onStart, { of: ["ddjp.room.upgrade.start"] });
    MiddleLayer.on("arrivalStamp", onDone, { of: ["ddjp.room.upgrade.done"] });
    _subs.push(["ddjp.room.upgrade.start", onStart], ["ddjp.room.upgrade.done", onDone]);
    // This only tells the screen that the wait is over. Only a person starts an upgrade.
    _timer = setInterval(() => {
      const can = status().canUpgradeNow;
      if (can !== _lastCanUpgrade) { _lastCanUpgrade = can; _notify(); }
    }, 30000);
  }

  function destroy() { _cleanup(); _events = []; ownerChannelId = null; }

  // Without that channel nobody would hear it.
  function _needsOwnerChannel() { if (!ownerChannelId) throw new Error("the room opened without the channel of its owner"); }

  // A new room has its first batch, so the two hours start now.
  async function recordCreation() {
    if (!ownerChannelId) return;
    try {
      await MiddleLayer.act("room.upgrade.done", { n: 1 });
    } catch (e) {
      Logger.warn("RoomUpgrade: could not record batch 1: " + e.message);
    }
  }

  function _hasStart(n) {
    for (const e of _events) if (e.kind === "start" && e.n === n) return true;
    return false;
  }

  // --- Block-397  Who may upgrade
  // The engine says it: { ok, reason, need, rank }. When something cannot be read, the answer is no.
  // Lessons:  Lesson-022  Owner and bot look the same in a room
  //           Lesson-036  Test the real code, with what the app hands it
  function _mayUpgrade() {
    let cur = null;
    try { cur = Room.getCurrent(); } catch (e) { cur = null; }
    return MiddleLayer.upgrade((cur && cur.spaceId) || null).allowed;
  }

  // --- Block-398  Do the upgrade
  // onProgress(done, total, label). When done is null, it waits and label says for what. A batch that stops halfway
  // can go on later: what was made is kept.
  async function upgrade(onProgress) {
    const may = _mayUpgrade();
    if (!may.ok) {
      if (may.reason === "below-space-write") {
        Logger.warn("RoomUpgrade: level " + may.rank + " is owner-tier but below the " + may.need +
                    " the homeserver requires to write space children — the upgrade would 403 " +
                    "partway through. This is the bot's level: the bot does not drive upgrades.");
      } else if (may.reason === "unreadable-requirement") {
        Logger.warn("RoomUpgrade: the space-child power requirement could not be read, so whether " +
                    "this account can complete an upgrade is unknown — refusing rather than " +
                    "starting a batch that may 403 halfway");
      } else {
        Logger.warn("RoomUpgrade: only the Owner can upgrade");
      }
      return;
    }
    // Two at once would make every channel twice.
    if (_running) { Logger.warn("RoomUpgrade: an upgrade is already in progress"); return; }
    _running = true;
    try {
      const st = status();
      if (!st.hasPath) { Logger.warn("RoomUpgrade: this room type is built in one piece — it has no upgrade path"); return; }
      const target = st.inProgress ? st.inProgress : st.nextBatch;
      if (target === null) { Logger.info("RoomUpgrade: room is fully upgraded"); return; }
      if (!st.inProgress && !st.canUpgradeNow) { Logger.warn("RoomUpgrade: next upgrade not unlocked yet"); return; }

      const spaceId = Room.getCurrent().spaceId;
      const r = await Room.upgradeTurn(spaceId, { what: "upgrade", onWait: (text) => { if (onProgress) onProgress(null, null, text); } },
        (turn) => _batch(target, spaceId, onProgress, turn));
      if (r && r.ok === false && !r.batch) { Logger.warn("RoomUpgrade: batch " + target + " not begun — " + (r.reason || "refused")); _notify(); return; }
      return r;
    } finally {
      _running = false;
    }
  }

  async function _batch(target, spaceId, onProgress, turn) {
    if (!_hasStart(target)) {
      try {
        _needsOwnerChannel();
        await MiddleLayer.act("room.upgrade.start", { n: target });
      } catch (e) { Logger.error("RoomUpgrade: start failed: " + e.message); return; }
    }

    let added;
    try {
      added = await MiddleLayer.act("room.upgrade", { room: spaceId, parts: Room.getChannels(), batch: target, onProgress: onProgress });
    } catch (e) {
      if (e && e.partial) Room.mergeChannels(e.partial, spaceId);
      Logger.error("RoomUpgrade: batch " + target + " creation failed (resumable, retry to finish): " + e.message);
      _notify();
      return;
    }

    // Another room is open now: nothing of this may go there, also no "done". The next opening finds the new channels.
    const nowIn = Room.getCurrent();
    if (!nowIn || nowIn.spaceId !== spaceId) {
      Logger.warn("RoomUpgrade: batch " + target + " of " + spaceId + " finished after the room was left — nothing of it " +
        "is recorded here; its channels are found by their mark when the room is next opened");
      _notify();
      return;
    }
    Room.mergeChannels(added, spaceId);

    try {
      _needsOwnerChannel();
      await MiddleLayer.act("room.upgrade.done", { n: target });
    } catch (e) { Logger.error("RoomUpgrade: done marker failed: " + e.message); }

    // The channels already know the bot. This only checks, and says what is missing.
    let bot = null;
    try {
      if (typeof Room.upgradeBotLevel === "function") {
        bot = await Room.upgradeBotLevel(spaceId, added, { turn: turn, onProgress: (n, t) => { if (onProgress) onProgress(n, t, "Bot's level"); } });
      }
    } catch (e) { bot = { ok: false, reason: "threw", failed: [(e && e.message) || String(e)] }; }

    Logger.info("RoomUpgrade: batch " + target + " complete");
    _notify();
    return { ok: true, batch: target, bot: bot };
  }

  function isRunning() { return _running; }

  return { init, destroy, status, hasUpgradePath, onStatusChange, upgrade, recordCreation, isRunning, _computeStatus };
})();
