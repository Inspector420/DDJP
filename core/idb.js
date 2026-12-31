// File-033  Big storage
// Job:      saves large things in the browser's big storage (IndexedDB), in a separate database for each account
// Rules:    -
// Lessons:  -
// History:  -

// --- Block-227  One database for each account
const IDB = (() => {
  const DB_NAME = "ddjp";
  // A new name in STORES? Then DB_VERSION must go up too, or the browser does not make it.
  const DB_VERSION = 1;
  const STORES = ["kv", "blobs", "events"];   // records, pictures, and the room messages we keep
  let _dbPromise = null;
  let _db = null;
  let _ns = null;

  function supported() {
    try { return typeof indexedDB !== "undefined" && indexedDB !== null; }
    catch (e) { return false; }
  }

  function dbNameFor(ns) { return ns ? (DB_NAME + ":" + ns) : DB_NAME; }
  function currentNamespace() { return _ns; }

  // Only Store calls this. The next time something is read or saved, the other database opens.
  function setNamespace(ns) {
    ns = ns || null;
    if (ns === _ns) return;
    _ns = ns;
    if (_db) { try { _db.close(); } catch (e) {} }
    _db = null;
    _dbPromise = null;
  }

  // --- Block-228  Names, and throwing out the oldest
  function keyFor(scope, domain, id) {
    const s = (scope && scope.room) ? ("r:" + scope.room) : "u";
    return s + ":" + String(domain) + ":" + String(id);
  }

  // Which ones must go, so that at most cap stay. order can be any number that only goes up.
  function evictionPlan(entries, cap) {
    if (!Array.isArray(entries) || typeof cap !== "number" || cap < 0) return [];
    if (entries.length <= cap) return [];
    const sorted = entries.slice().sort((a, b) => ((a && a.order) || 0) - ((b && b.order) || 0));
    return sorted.slice(0, entries.length - cap).map((e) => e && e.key).filter((k) => k != null);
  }

  // Puts one in the list, and tells which old ones must go. The caller deletes those.
  // Only for things that we can fetch again, so never for playlists.
  function indexUpsertEvict(index, key, meta, cap) {
    const ix = Object.assign({}, (index && typeof index === "object") ? index : {});
    ix[String(key)] = meta;
    const entries = Object.keys(ix).map((k) => ({ key: k, order: (ix[k] && ix[k].order) || 0 }));
    const evicted = evictionPlan(entries, cap);
    for (const k of evicted) delete ix[k];
    return { index: ix, evicted: evicted };
  }

  // --- Block-229  Open, read, save and delete
  // Lessons:  Lesson-039  Two changes at once: one gets lost
  function _openNamed(name) {
    return new Promise((resolve, reject) => {
      let req;
      try { req = indexedDB.open(name, DB_VERSION); }
      catch (e) { return reject(e); }
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const s of STORES) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      // Another tab still has the old form open. This goes on by itself when that tab closes.
      req.onblocked = () => {};
    });
  }

  // Said once for each time that it goes wrong. The log is saved here too, so a line for every try would never end.
  let _failSaid = false;
  function _open() {
    if (_dbPromise) return _dbPromise;
    const asked = _dbPromise = _openNamed(dbNameFor(_ns)).then((db) => {
      if (_dbPromise !== asked) return db;
      _db = db; _failSaid = false;
      // The browser closed it, for example because somebody cleared the data of the site.
      db.onclose = () => { if (_db === db) { _db = null; _dbPromise = null; } };
      return db;
    });
    // Never keep a failure: the next one who saves or loads opens it again.
    asked.catch((e) => {
      if (_dbPromise === asked) _dbPromise = null;
      if (_failSaid) return;
      _failSaid = true;
      try { Logger.warn("IDB: the storage of this browser did not open — tried again at the next save or load: " + ((e && e.message) || e)); } catch (x) {}
    });
    return asked;
  }

  function _req(store, mode, make) {
    return _open().then((db) => new Promise((resolve, reject) => {
      let out;
      const tx = db.transaction(store, mode);
      const r = make(tx.objectStore(store));
      if (r) { r.onsuccess = () => { out = r.result; }; r.onerror = () => reject(r.error); }
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    }));
  }

  // Reads one record and writes what how makes of it, as one step: nobody else can save in between, also no other tab.
  // Does how give undefined? Then nothing is written.
  function change(store, key, how) {
    return _open().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(store, "readwrite"), os = tx.objectStore(store), r = os.get(key);
      r.onsuccess = () => {
        try { const to = how(r.result); if (to !== undefined) os.put(to, key); }
        catch (e) { reject(e); try { tx.abort(); } catch (x) {} }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    }));
  }
  function get(store, key)        { return _req(store, "readonly",  (os) => os.get(key)); }
  function set(store, key, value) { return _req(store, "readwrite", (os) => os.put(value, key)); }
  function del(store, key)        { return _req(store, "readwrite", (os) => os.delete(key)); }
  function keys(store)            { return _req(store, "readonly",  (os) => os.getAllKeys()); }
  function values(store)          { return _req(store, "readonly",  (os) => os.getAll()); }
  function clear(store)           { return _req(store, "readwrite", (os) => os.clear()); }

  // false: it failed, or another tab still has it open. Then the browser deletes it when that tab closes.
  function deleteNamespace(ns) {
    return new Promise((resolve) => {
      if (!supported()) return resolve(false);
      if (ns === _ns) { if (_db) { try { _db.close(); } catch (e) {} } _db = null; _dbPromise = null; }
      let req;
      try { req = indexedDB.deleteDatabase(dbNameFor(ns)); }
      catch (e) { return resolve(false); }
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
      req.onblocked = () => resolve(false);
    });
  }

  return {
    supported, keyFor, evictionPlan, indexUpsertEvict, dbNameFor,
    setNamespace, currentNamespace, deleteNamespace,
    get, set, del, change, keys, values, clear,
  };
})();
