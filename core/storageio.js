// File-039  Small storage
// Job:      saves small things right away in the browser's localStorage, apart for each account
// Rules:    -
// Lessons:  -
// History:  -

const StorageIO = (() => {
  const SCHEMA_VERSION = 1;
  const VERSION_KEY = "ddjp_schema_version";

  // The account that is active. Only Store sets it.
  let _ns = "";
  function prefixFor(ns) { return ns ? ("ddjp_" + ns + "_") : "ddjp_"; }
  function _p() { return prefixFor(_ns); }
  function setNamespace(userId) { _ns = userId || ""; }
  function currentNamespace() { return _ns; }

  function checkSchema() {
    try {
      const v = localStorage.getItem(VERSION_KEY);
      const current = v ? parseInt(v, 10) : 0;
      if (current < SCHEMA_VERSION) {
        migrate(current);
        localStorage.setItem(VERSION_KEY, String(SCHEMA_VERSION));
      }
    } catch (e) {}
  }

  function migrate(from) {
  }

  function clearNamespace(ns) {
    try {
      const pre = prefixFor(ns), kill = [];
      for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.indexOf(pre) === 0) kill.push(k); }
      kill.forEach((k) => localStorage.removeItem(k));
    } catch (e) {}
  }

  function save(key, value) {
    try {
      localStorage.setItem(_p() + key, JSON.stringify(value));
    } catch (e) {
      console.warn("StorageIO.save failed:", key, e);
    }
  }

  function load(key) {
    try {
      const val = localStorage.getItem(_p() + key);
      if (val === null) return null;
      return JSON.parse(val);
    } catch (e) {
      console.warn("StorageIO.load failed:", key, e);
      return null;
    }
  }

  function remove(key) {
    try { localStorage.removeItem(_p() + key); }
    catch (e) { console.warn("StorageIO.remove failed:", key, e); }
  }

  function saveRoom(room) {
    const rooms = load("rooms") || [];
    const idx = rooms.findIndex(r => r.spaceId === room.spaceId);
    if (idx >= 0) rooms[idx] = room;
    else rooms.unshift(room);
    save("rooms", rooms.slice(0, 20));
  }

  function loadRooms() { return load("rooms") || []; }

  // Two notes that let Room go on after a reload: a room that was only half made, and rooms that someone is leaving
  // for good. Each note goes away when the work is done.
  function savePendingCreate(rec) { save("pending_create", rec); }
  function loadPendingCreate() { return load("pending_create"); }
  function clearPendingCreate() { remove("pending_create"); }
  function saveLeaving(list) { if (Array.isArray(list) && list.length) save("leaving", list); else remove("leaving"); }
  function loadLeaving() { return load("leaving") || []; }

  checkSchema();
  return {
    save, load, remove, saveRoom, loadRooms, savePendingCreate, loadPendingCreate, clearPendingCreate, saveLeaving, loadLeaving,
    setNamespace, currentNamespace, prefixFor, clearNamespace,
  };
})();
