// File-040  Store
// Job:      the one door to everything that is saved on this device, apart for each account
// Rules:    -
// Lessons:  -
// History:  -

// --- Block-243  Small things, and the log
const Store = (() => {

  function _idbOk() {
    try { return typeof IDB !== "undefined" && IDB.supported(); }
    catch (e) { return false; }
  }
  // For what nothing can bring back. A read that failed never means "there is nothing", or the next save would write over
  // the good one. So this tries again for some seconds, and then it throws. Whoever asked goes on without saving.
  // Rules:    Rule-009  "I cannot tell" is a real answer
  //           Rule-072  A problem tries again by itself, by one rule
  const TRIES = 4;
  function _readSurely(what, key) {
    const whose = IDB.currentNamespace ? IDB.currentNamespace() : null;
    return IDB.get("kv", key).catch((first) => new Promise((resolve, reject) => {
      if (typeof Retry === "undefined") return reject(first);
      let value = null, n = 1;
      const loop = Retry.loop({ name: "Reading " + what, onBack: () => resolve(value), attempt: async () => {
        if (IDB.currentNamespace && IDB.currentNamespace() !== whose) { loop.stop(); return { ok: false }; }      // another account now
        try { value = await IDB.get("kv", key); return { ok: true }; }
        catch (e) {
          if (++n >= TRIES) { loop.stop(); reject(e); }
          return { ok: false, reason: (e && e.message) || "the storage did not answer" };
        }
      } });
      loop.start((first && first.message) || "the storage did not answer");
    }));
  }
  function _fallbackLoad(key) { try { return StorageIO.load(key); } catch (e) { return null; } }

  const config = {
    saveRoom(room)        { return StorageIO.saveRoom(room); },
    loadRooms()           { return StorageIO.loadRooms(); },
    savePendingCreate(r)  { return StorageIO.savePendingCreate(r); },
    loadPendingCreate()   { return StorageIO.loadPendingCreate(); },
    clearPendingCreate()  { return StorageIO.clearPendingCreate(); },
    saveLeaving(list)     { return StorageIO.saveLeaving(list); },
    loadLeaving()         { return StorageIO.loadLeaving(); },
  };

  const logs = {
    load() {
      if (_idbOk()) {
        return IDB.get("kv", IDB.keyFor(null, "logs", "main")).then((v) => (v != null ? v : null)).catch(() => null);
      }
      return Promise.resolve(_fallbackLoad("log"));
    },
    persist(arr) {
      if (_idbOk()) IDB.set("kv", IDB.keyFor(null, "logs", "main"), arr).catch(() => {});
      else StorageIO.save("log", arr);
    },
  };

  // --- Block-244  My queue and song history
  // Lessons:  Lesson-034  The store silently refused song history
  const queue = {
    load(spaceId) {
      if (!spaceId) return Promise.resolve(null);
      if (_idbOk()) {
        return _readSurely("My queue", IDB.keyFor({ room: spaceId }, "queue", "stack")).then((v) => (v != null ? v : null));
      }
      return Promise.resolve(_fallbackLoad("uq_" + spaceId));
    },
    persist(spaceId, rec) {
      if (!spaceId) return;
      if (_idbOk()) IDB.set("kv", IDB.keyFor({ room: spaceId }, "queue", "stack"), rec).catch(() => {});
      else StorageIO.save("uq_" + spaceId, rec);
    },
    clear(spaceId) {
      if (!spaceId) return;
      if (_idbOk()) IDB.del("kv", IDB.keyFor({ room: spaceId }, "queue", "stack")).catch(() => {});
      else StorageIO.remove("uq_" + spaceId);
    },
  };

  // This must fit what History saves.
  function _historyTable(v) { return Array.isArray(v) || (!!v && typeof v === "object" && Array.isArray(v.rows)); }
  const history = {
    load(spaceId) {
      if (!spaceId || !_idbOk()) return Promise.resolve(null);
      return IDB.get("kv", IDB.keyFor({ room: spaceId }, "history", "rows"))
        .then((v) => (_historyTable(v) ? v : null))
        .catch(() => null);
    },
    persist(spaceId, table) {
      if (!spaceId || !_idbOk() || !_historyTable(table)) return;
      IDB.set("kv", IDB.keyFor({ room: spaceId }, "history", "rows"), table).catch(() => {});
    },
    clear(spaceId) {
      if (!spaceId || !_idbOk()) return;
      IDB.del("kv", IDB.keyFor({ room: spaceId }, "history", "rows")).catch(() => {});
    },
    // A lock of its own, so the bot's song history and its reputation never wait for each other.
    writerLock(spaceId, held) {
      if (!spaceId) return Promise.resolve(null);
      return _writer.writerLock((ns) => "ddjp:" + ns + ":history-writer:" + spaceId, held);
    },
  };

  // --- Block-245  What only the bot saves
  // table: the reputation of everyone. prefs: settings that only the bot has. countries: what people set with
  // !setcountry. That one is apart, so a new table does not lose it.
  // Rules:    Rule-088  Never lose silently what nothing can bring back
  function _repObj(v) { return !!v && typeof v === "object" && !Array.isArray(v); }
  const rep = {
    load(spaceId) {
      if (!spaceId || !_idbOk()) return Promise.resolve(null);
      return _readSurely("the reputation table", IDB.keyFor({ room: spaceId }, "rep", "table")).then((v) => (_repObj(v) ? v : null));
    },
    save(spaceId, table) {
      if (!spaceId || !_idbOk() || !_repObj(table)) return Promise.resolve(false);
      return IDB.set("kv", IDB.keyFor({ room: spaceId }, "rep", "table"), table).then(() => true).catch(() => false);
    },
    loadPrefs(spaceId) {
      if (!spaceId || !_idbOk()) return Promise.resolve(null);
      return _readSurely("the settings of the bot", IDB.keyFor({ room: spaceId }, "rep", "prefs")).then((v) => (_repObj(v) ? v : null));
    },
    savePrefs(spaceId, prefs) {
      if (!spaceId || !_idbOk() || !_repObj(prefs)) return Promise.resolve(false);
      return IDB.set("kv", IDB.keyFor({ room: spaceId }, "rep", "prefs"), prefs).then(() => true).catch(() => false);
    },
    loadCountries(spaceId) {
      if (!spaceId || !_idbOk()) return Promise.resolve(null);
      return _readSurely("the countries of people", IDB.keyFor({ room: spaceId }, "rep", "countries")).then((v) => (_repObj(v) ? v : null));
    },
    saveCountries(spaceId, cc) {
      if (!spaceId || !_idbOk() || !_repObj(cc)) return Promise.resolve(false);
      return IDB.set("kv", IDB.keyFor({ room: spaceId }, "rep", "countries"), cc).then(() => true).catch(() => false);
    },
    clear(spaceId) {
      if (!spaceId || !_idbOk()) return;
      IDB.del("kv", IDB.keyFor({ room: spaceId }, "rep", "table")).catch(() => {});
    },
    writerLock(spaceId, held) {
      if (!spaceId) return Promise.resolve(null);
      return _writer.writerLock((ns) => "ddjp:" + ns + ":rep-writer:" + spaceId, held);
    },
  };
  // Lets only one tab write, for one account in one room. true: you are the writer, until the promise from held is
  // done.
  // false: another tab is. null: this browser cannot tell. It does not see other devices: two devices with the bot both write.
  const _writer = {
    writerLock(nameOf, held) {
      let locks = null;
      try { locks = (typeof navigator !== "undefined" && navigator.locks && typeof navigator.locks.request === "function") ? navigator.locks : null; }
      catch (e) { locks = null; }
      if (typeof nameOf !== "function" || !locks || typeof held !== "function") return Promise.resolve(null);
      let ns = "";
      try { ns = (typeof IDB !== "undefined" && IDB.currentNamespace) ? String(IDB.currentNamespace() || "") : ""; } catch (e) { ns = ""; }
      return new Promise((resolve) => {
        locks.request(nameOf(ns), { ifAvailable: true }, (lock) => {
          if (!lock) { resolve(false); return undefined; }
          resolve(true);
          try { return Promise.resolve(held(lock)); } catch (e) { return undefined; }
        }).catch(() => resolve(null));
      });
    },
  };

  // --- Block-246  Background picture
  // The room setting has the web address. Here is the picture, with the address it came from. Are the two not the
  // same? Then the caller fetches it again.
  const background = {
    load(spaceId) {
      if (!spaceId || !_idbOk()) return Promise.resolve(null);
      const key = IDB.keyFor({ room: spaceId }, "background", "current");
      return IDB.get("blobs", key).then((v) => (v && v.url && v.blob) ? v : null).catch(() => null);
    },
    persist(spaceId, url, blob) {
      if (!spaceId || !url || !blob || !_idbOk()) return Promise.resolve(false);
      const key = IDB.keyFor({ room: spaceId }, "background", "current");
      return IDB.set("blobs", key, { url: String(url), blob: blob }).then(() => true).catch(() => false);
    },
    clear(spaceId) {
      if (!spaceId || !_idbOk()) return Promise.resolve();
      const key = IDB.keyFor({ room: spaceId }, "background", "current");
      return IDB.del("blobs", key).catch(() => {});
    },
  };

  // --- Block-247  Small song pictures
  // Only copies: they can be fetched again. Is it full? Then the picture that was not shown for the longest time goes.
  const IMG_CACHE_CAP = 300;
  // Counts up, to know what is oldest without a clock. After a reload it goes on from the highest saved number.
  let _imgSeq = 0, _imgSeqReady = false;
  function _imgIndexKey() { return IDB.keyFor(null, "img", "_index"); }
  function _imgBlobKey(songKey) { return IDB.keyFor(null, "img", String(songKey)); }
  function _imgLoadIndex() {
    return IDB.get("kv", _imgIndexKey()).then((v) => (v && typeof v === "object") ? v : {}).catch(() => ({}));
  }
  function _imgSeedSeq(ix) {
    if (_imgSeqReady) return;
    let mx = 0; for (const k in ix) if (ix[k] && ix[k].order > mx) mx = ix[k].order;
    if (mx > _imgSeq) _imgSeq = mx;
    _imgSeqReady = true;
  }
  // Songs from before the first release are left out on purpose. The log says so once, and how to remove them.
  let _oldSaid = false;
  function noteOldSongs(where) {
    if (_oldSaid) return;
    _oldSaid = true;
    try {
      Logger.warn("Store: songs saved on this device by an earlier build (" + (where || "somewhere") + ") are in a form this " +
        "build does not read and are skipped — to remove them, clear this site's data in the browser");
    } catch (e) {}
  }
  // A list of what is saved is changed in one step. Else two saves at once both start from the old list, and one is lost.
  function _changeIndex(key, how) { return IDB.change("kv", key, (v) => how((v && typeof v === "object") ? v : {})); }
  const images = {
    load(songKey) {
      if (!songKey || !_idbOk()) return Promise.resolve(null);
      return IDB.get("blobs", _imgBlobKey(songKey)).then((v) => {
        if (!v || !v.blob) return null;
        images._touch(String(songKey));
        return v.blob;
      }).catch(() => null);
    },
    has(songKey) {
      if (!songKey || !_idbOk()) return Promise.resolve(false);
      return IDB.get("blobs", _imgBlobKey(songKey)).then((v) => !!(v && v.blob)).catch(() => false);
    },
    persist(songKey, blob) {
      if (!songKey || !blob || !_idbOk()) return Promise.resolve(false);
      const id = String(songKey);
      const size = (blob && typeof blob.size === "number") ? blob.size : 0;
      let gone = [];
      return IDB.set("blobs", _imgBlobKey(id), { blob: blob, size: size })
        .then(() => _changeIndex(_imgIndexKey(), (ix) => {
          _imgSeedSeq(ix);
          const r = IDB.indexUpsertEvict(ix, id, { order: ++_imgSeq, size: size }, IMG_CACHE_CAP);
          gone = r.evicted;
          return r.index;
        }))
        .then(() => Promise.all(gone.map((k) => IDB.del("blobs", _imgBlobKey(k)))))
        .then(() => true).catch(() => false);
    },
    sizes() {
      if (!_idbOk()) return Promise.resolve({});
      return _imgLoadIndex().then((ix) => {
        const out = {};
        for (const k in ix) if (ix[k] && typeof ix[k].size === "number") out[k] = ix[k].size;
        return out;
      }).catch(() => ({}));
    },
    _touch(id) {
      _changeIndex(_imgIndexKey(), (ix) => {
        if (!ix[id]) return undefined;
        _imgSeedSeq(ix);
        ix[id].order = ++_imgSeq;
        return ix;
      }).catch(() => {});
    },
    clear() {
      if (!_idbOk()) return Promise.resolve();
      const prefix = IDB.keyFor(null, "img", "");
      return IDB.keys("blobs").then((ks) => {
        const mine = (ks || []).filter((k) => typeof k === "string" && k.indexOf(prefix) === 0);
        return Promise.all(mine.map((k) => IDB.del("blobs", k)));
      }).then(() => IDB.del("kv", _imgIndexKey())).catch(() => {});
    },
  };

  // --- Block-248  Titles, lengths and blocked countries
  // Also only copies. What was loaded or saved since the page opened is in memory too, because a screen cannot wait.
  // peek reads that. null there means "not loaded yet", never "there is nothing".
  const META_CACHE_CAP = 2000;
  const _metaRam = Object.create(null);   // not {}: the key comes from outside, and {} has names of its own
  let _metaSeq = 0, _metaSeqReady = false;
  function _metaIndexKey() { return IDB.keyFor(null, "meta", "_index"); }
  function _metaRecKey(songKey) { return IDB.keyFor(null, "meta", String(songKey)); }
  function _metaSeedSeq(ix) {
    if (_metaSeqReady) return;
    let mx = 0; for (const k in ix) if (ix[k] && ix[k].order > mx) mx = ix[k].order;
    if (mx > _metaSeq) _metaSeq = mx;
    _metaSeqReady = true;
  }
  const meta = {
    peek(songKey) {
      if (!songKey) return null;
      const v = _metaRam[String(songKey)];
      return (v && typeof v === "object") ? v : null;
    },
    load(songKey) {
      if (!songKey || !_idbOk()) return Promise.resolve(null);
      const id = String(songKey);
      return IDB.get("kv", _metaRecKey(id))
        .then((v) => {
          if (v && typeof v === "object") { _metaRam[id] = v; return v; }
          return null;
        })
        .catch(() => null);
    },
    persist(songKey, rec) {
      if (!songKey || !rec || !_idbOk()) return Promise.resolve(false);
      const id = String(songKey);
      _metaRam[id] = rec;
      let gone = [];
      return IDB.set("kv", _metaRecKey(id), rec)
        .then(() => _changeIndex(_metaIndexKey(), (ix) => {
          _metaSeedSeq(ix);
          const r = IDB.indexUpsertEvict(ix, id, { order: ++_metaSeq }, META_CACHE_CAP);
          gone = r.evicted;
          return r.index;
        }))
        .then(() => { for (const k of gone) delete _metaRam[k]; return Promise.all(gone.map((k) => IDB.del("kv", _metaRecKey(k)))); })
        .then(() => true).catch(() => false);
    },
    clear(songKey) {
      if (!songKey || !_idbOk()) return Promise.resolve();
      const id = String(songKey);
      delete _metaRam[id];
      return IDB.del("kv", _metaRecKey(id))
        .then(() => _changeIndex(_metaIndexKey(), (ix) => { if (!(id in ix)) return undefined; delete ix[id]; return ix; }))
        .catch(() => {});
    },
  };

  // --- Block-249  Playlists
  // Rules:    Rule-088  Never lose silently what nothing can bring back
  function _plIndexKey()   { return IDB.keyFor(null, "playlists", "_index"); }
  function _plRecKey(id)   { return IDB.keyFor(null, "playlists", String(id)); }
  const _plIndexOf = (v) => (v && Array.isArray(v.order)) ? v : PlaylistDoc.emptyIndex();
  // In one step, so two playlists that are saved at once both stay in the list. A list that cannot be read stays as it was.
  function _plChange(how) { return IDB.change("kv", _plIndexKey(), (v) => how(_plIndexOf(v))); }
  const playlists = {
    loadIndex() {
      if (!_idbOk()) return Promise.resolve(PlaylistDoc.emptyIndex());
      return _readSurely("the list of playlists", _plIndexKey())
        .then(_plIndexOf)
        .catch(() => PlaylistDoc.emptyIndex());
    },
    loadOne(id) {
      if (!id || !_idbOk()) return Promise.resolve(null);
      return IDB.get("kv", _plRecKey(id)).then((v) => {
        if (!v) return null;
        const k = PlaylistDoc.keptTracks(v);
        if (k.dropped > 0) noteOldSongs("a playlist");
        return k.rec;
      }).catch(() => null);
    },
    persist(playlist) {
      if (!playlist || !playlist.id || !_idbOk()) return Promise.resolve(false);
      return IDB.set("kv", _plRecKey(playlist.id), playlist)
        .then(() => _plChange((ix) => PlaylistDoc.indexUpsert(ix, playlist)))
        .then(() => true).catch(() => false);
    },
    remove(id) {
      if (!id || !_idbOk()) return Promise.resolve(false);
      return IDB.del("kv", _plRecKey(id))
        .then(() => _plChange((ix) => PlaylistDoc.indexRemove(ix, id)))
        .then(() => true).catch(() => false);
    },
    reorder(orderIds) {
      if (!_idbOk()) return Promise.resolve(false);
      return _plChange((ix) => PlaylistDoc.indexReorder(ix, orderIds))
        .then(() => true).catch(() => false);
    },
    clear() {
      if (!_idbOk()) return Promise.resolve();
      const prefix = IDB.keyFor(null, "playlists", "");
      return IDB.keys("kv").then((ks) => {
        const mine = (ks || []).filter((k) => typeof k === "string" && k.indexOf(prefix) === 0);
        return Promise.all(mine.map((k) => IDB.del("kv", k)));
      }).catch(() => {});
    },
  };

  // --- Block-250  How safe the saved data is
  function _durabilityMode(idbSupported, persisted) {
    if (!idbSupported)
      return { mode: "ram-only", durable: false, warn: true,
               reason: "IndexedDB unavailable — running without cross-reload persistence" };
    if (!persisted)
      return { mode: "idb-best-effort", durable: true, warn: true,
               reason: "persistent storage not granted — data may be evicted under storage pressure" };
    return { mode: "idb-persisted", durable: true, warn: false, reason: "" };
  }

  function _nav() { try { return (typeof navigator !== "undefined" && navigator.storage) ? navigator.storage : null; } catch (e) { return null; } }

  const durability = {
    classify: _durabilityMode,
    supported() { return _idbOk(); },
    async persisted() { const s = _nav(); try { return s && s.persisted ? await s.persisted() : false; } catch (e) { return false; } },
    async request()   { const s = _nav(); try { return s && s.persist   ? await s.persist()   : false; } catch (e) { return false; } },
    async estimate()  { const s = _nav(); try { const e = s && s.estimate ? await s.estimate() : null; return { usage: (e && e.usage) || 0, quota: (e && e.quota) || 0 }; } catch (e) { return { usage: 0, quota: 0 }; } },
    async lockIn() {
      const idb = this.supported();
      let persisted = false;
      if (idb) { persisted = await this.persisted(); if (!persisted) persisted = await this.request(); }
      const est = await this.estimate();
      return Object.assign(_durabilityMode(idb, persisted), { persisted, usage: est.usage, quota: est.quota });
    },
  };

  // --- Block-251  Choices of this device, and who is signed in
  // Rules:    Rule-110  Sign in, load, and only then save
  const prefs = {
    load()    { return StorageIO.load("chatprefs"); },
    save(obj) { StorageIO.save("chatprefs", obj); },
  };

  let _user = null;
  const _userListeners = [];
  const account = {
    // The only place that points the storages to an account. Is there ever another kind of storage? Add it here and in
    // forgetUser, or things of one account stay behind.
    async setUser(userId) {
      if (!userId) return;
      StorageIO.setNamespace(userId);
      if (_idbOk()) IDB.setNamespace(userId);
      _user = userId;
      for (const fn of _userListeners.slice()) { try { fn(userId); } catch (e) {} }
    },
    onUser(fn) {
      if (typeof fn !== "function" || _userListeners.indexOf(fn) >= 0) return;
      _userListeners.push(fn);
      if (_user) { try { fn(_user); } catch (e) {} }
    },
    async forgetUser(userId) {
      if (!userId) return;
      try { StorageIO.clearNamespace(userId); } catch (e) {}
      if (_idbOk()) { try { await IDB.deleteNamespace(userId); } catch (e) {} }
    },
  };

  return { config, logs, queue, history, rep, background, images, meta, playlists, durability, account, prefs, noteOldSongs };
})();
