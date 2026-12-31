// File-055  Playlists
// Job:      keeps your playlists on this device, for all rooms, and gives their songs to My queue. What is allowed is
//           decided in core/playlistdoc.js
// Rules:    -
// Lessons:  Lesson-039  Two changes at once: one gets lost
// History:  -

// --- Block-319  The list of playlists
// Only the names and their order are in memory. A playlist itself is loaded when it is opened.
// Rules:    Rule-110  Sign in, load, and only then save
const Playlists = (() => {

  let _index = { order: [], names: {} };
  let _loadGen = 0;
  let _dirty = false;
  const _listeners = [];

  // Everything that reads, changes or deletes one playlist waits here for its turn. Something new must do that too. But
  // never call one of these from inside another for the same playlist: it would wait for itself for ever.
  const _turns = {};
  function _inTurn(id, fn) {
    const k = String(id);
    const run = (_turns[k] || Promise.resolve()).then(() => fn(), () => fn());
    const tail = run.then(() => {}, () => {});
    _turns[k] = tail;
    tail.then(() => { if (_turns[k] === tail) delete _turns[k]; });
    return run;
  }

  function _watchUrl(songKey) { return Songs.linkOf(songKey); }
  function _newId() { return "pl_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8); }

  function _notify() {
    const snap = { order: _index.order.slice(), names: Object.assign({}, _index.names) };
    for (const fn of _listeners) { try { fn(snap); } catch (e) {} }
  }
  function onChange(fn) { if (fn && !_listeners.includes(fn)) _listeners.push(fn); }
  function offChange(fn) { const i = _listeners.indexOf(fn); if (i >= 0) _listeners.splice(i, 1); }

  function init() {
    _index = { order: [], names: {} };
    _dirty = false;
    const gen = ++_loadGen;
    // Did somebody make or change one while this was loading? What is saved has that too, so read it once more.
    const read = () => Promise.resolve(Store.playlists.loadIndex());
    read().then((ix) => (gen === _loadGen && _dirty ? read() : ix)).then((ix) => {
      if (gen !== _loadGen) return;
      if (ix && Array.isArray(ix.order)) { _index = { order: ix.order.slice(), names: Object.assign({}, ix.names) }; _notify(); }
    }).catch(() => {});
    _notify();
  }

  function destroy() { _index = { order: [], names: {} }; _dirty = false; }

  function list() { return _index.order.map((id) => ({ id: id, name: _index.names[id] })); }
  function count() { return _index.order.length; }
  function get(id) { return _inTurn(id, () => Store.playlists.loadOne(id)); }

  // --- Block-320  Change playlists and songs
  async function create(name) {
    if (PlaylistDoc.atPlaylistCap(_index.order.length)) return { ok: false, reason: "max playlists reached" };
    const finalName = PlaylistDoc.disambiguateName(name, _index.order.map((id) => _index.names[id]));
    const pl = PlaylistDoc.makePlaylist(_newId(), finalName, [], Date.now());
    const okd = await Store.playlists.persist(pl);
    if (!okd) return { ok: false, reason: "storage unavailable" };
    _dirty = true;
    _index = PlaylistDoc.indexUpsert(_index, pl);
    _notify();
    return { ok: true, id: pl.id, name: pl.name };
  }

  function rename(id, name) {
    return _inTurn(id, async () => {
      if (_index.order.indexOf(id) < 0) return { ok: false, reason: "no such playlist" };
      const rec = await Store.playlists.loadOne(id);
      if (!rec) return { ok: false, reason: "unavailable" };
      const others = _index.order.filter((x) => x !== id).map((x) => _index.names[x]);
      rec.name = PlaylistDoc.disambiguateName(name, others);
      const okd = await Store.playlists.persist(rec);
      if (!okd) return { ok: false, reason: "storage unavailable" };
      _dirty = true;
      _index = PlaylistDoc.indexUpsert(_index, rec);
      _notify();
      return { ok: true, name: rec.name };
    });
  }

  function remove(id) {
    return _inTurn(id, async () => {
      await Store.playlists.remove(id);
      _dirty = true;
      _index = PlaylistDoc.indexRemove(_index, id);
      _notify();
      return { ok: true };
    });
  }

  async function reorder(orderIds) {
    await Store.playlists.reorder(orderIds);
    _dirty = true;
    _index = PlaylistDoc.indexReorder(_index, orderIds);
    _notify();
    return { ok: true };
  }

  async function addTrack(id, songKey) {
    if (!PlaylistDoc.validId(songKey)) return { ok: false, reason: "not a valid song" };
    return _inTurn(id, async () => {
      const rec = await Store.playlists.loadOne(id);
      if (!rec) return { ok: false, reason: "no such playlist" };
      if (rec.tracks.some((t) => t.songKey === songKey)) return { ok: false, reason: "already in playlist" };
      if (PlaylistDoc.atTrackCap(rec.tracks.length)) return { ok: false, reason: "playlist is full" };
      rec.tracks.push({ songKey: songKey });
      const okd = await Store.playlists.persist(rec);
      return okd ? { ok: true } : { ok: false, reason: "storage unavailable" };
    });
  }

  async function addTrackByUrl(id, url) {
    const raw = url == null ? "" : String(url).trim();
    const songKey = Songs.fromLink(raw);
    if (!songKey) {
      const why = Songs.readLink(raw);
      return { ok: false, code: why.code || "bad-link", reason: why.reason || "not a song link" };
    }
    return addTrack(id, songKey);
  }

  function removeTrack(id, songKey) {
    return _inTurn(id, async () => {
      const rec = await Store.playlists.loadOne(id);
      if (!rec) return { ok: false, reason: "no such playlist" };
      const before = rec.tracks.length;
      rec.tracks = rec.tracks.filter((t) => t.songKey !== songKey);
      if (rec.tracks.length === before) return { ok: false, reason: "not in playlist" };
      const okd = await Store.playlists.persist(rec);
      return okd ? { ok: true } : { ok: false, reason: "storage unavailable" };
    });
  }

  function moveTrack(id, songKey, to) {
    return _inTurn(id, async () => {
      const rec = await Store.playlists.loadOne(id);
      if (!rec) return { ok: false, reason: "no such playlist" };
      const m = PlaylistDoc.moveTrack(rec.tracks, songKey, to);
      if (!m.ok) return { ok: false, reason: m.reason };
      rec.tracks = m.tracks;
      const okd = await Store.playlists.persist(rec);
      return okd ? { ok: true } : { ok: false, reason: "storage unavailable" };
    });
  }
  // The same move, but not saved. So the screen can show it at once.
  function previewMove(rec, songKey, to) {
    if (!rec || !Array.isArray(rec.tracks)) return { ok: false, reason: "no such playlist" };
    const m = PlaylistDoc.moveTrack(rec.tracks, songKey, to);
    return m.ok ? { ok: true, rec: Object.assign({}, rec, { tracks: m.tracks }) } : { ok: false, reason: m.reason };
  }

  // --- Block-321  Give songs to My queue
  // Always as a link through UserQueue.add, just like a link that you paste. So the same songs are refused.
  function cloneToQueue(songKey) {
    if (!PlaylistDoc.validId(songKey)) return { ok: false, code: "bad-id", reason: "not a valid song" };
    return UserQueue.add(_watchUrl(songKey));
  }

  // refused: each song that was left out, with the reason.
  async function addWholeToQueue(id) {
    const rec = await get(id);
    if (!rec) return { ok: false, reason: "no such playlist", added: 0, skipped: 0, refused: [] };
    let added = 0, skipped = 0;
    const refused = [];
    for (const t of rec.tracks) {
      const r = cloneToQueue(t.songKey);
      if (r && r.ok) { added++; continue; }
      skipped++;
      refused.push({ songKey: t.songKey, code: (r && r.code) || null,
                     reason: (r && r.reason) || null, detail: (r && r.detail) || null });
    }
    return { ok: true, added: added, skipped: skipped, refused: refused };
  }

  // --- Block-322  Save to a file, and read a file
  // Reading only adds: each list becomes a new one, with another name if the name is taken. Someone else may have made
  // the file, so PlaylistDoc checks it first. When you stop halfway, what was added stays.
  function _yield() { return new Promise((r) => setTimeout(r, 0)); }

  function _blobToDataUrl(blob) {
    return new Promise((resolve) => {
      try {
        const r = new FileReader();
        r.onload = () => resolve(typeof r.result === "string" ? r.result : null);
        r.onerror = () => resolve(null);
        r.readAsDataURL(blob);
      } catch (e) { resolve(null); }
    });
  }
  function _dataUrlToBlob(dataUrl) {
    try {
      const comma = dataUrl.indexOf(",");
      if (comma < 0) return null;
      const mime = (dataUrl.slice(5, comma).split(";")[0]) || "image/webp";
      const bin = atob(dataUrl.slice(comma + 1));
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      return new Blob([arr], { type: mime });
    } catch (e) { return null; }
  }

  async function exportPrepare() {
    const lists = [];
    for (const { id } of list()) {
      const rec = await get(id);
      if (rec) lists.push({ id: rec.id, name: rec.name, tracks: (rec.tracks || []).map((t) => ({ songKey: t.songKey })) });
    }
    let thumbSizes = {};
    try { thumbSizes = await Store.images.sizes(); } catch (e) { thumbSizes = {}; }
    return { lists: lists, thumbSizes: thumbSizes };
  }

  async function exportBuild(ids, opts) {
    opts = opts || {};
    const includeThumbs = opts.includeThumbs !== false;
    const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : function () {};
    const isCancelled = typeof opts.isCancelled === "function" ? opts.isCancelled : function () { return false; };

    const recs = [];
    for (const id of (Array.isArray(ids) ? ids : [])) { const r = await get(id); if (r) recs.push(r); }
    let total = 0; for (const r of recs) total += (r.tracks || []).length;
    let done = 0;

    const metaByVid = {};
    const seen = Object.create(null);
    const plainLists = [];
    for (const r of recs) {
      const tracks = [];
      for (const t of (r.tracks || [])) {
        if (isCancelled()) return { ok: false, reason: "cancelled" };
        const vid = t.songKey;
        tracks.push({ songKey: vid });
        if (!seen[vid]) {
          seen[vid] = 1;
          const m = {};
          try { const mrec = await Store.meta.load(vid); if (mrec) { if (mrec.title) m.title = mrec.title; if (mrec.durationSec) m.durationSec = mrec.durationSec; } } catch (e) {}
          if (includeThumbs) {
            try { const blob = await Store.images.load(vid); if (blob) { const d = await _blobToDataUrl(blob); if (d) m.thumb = d; } } catch (e) {}
          }
          metaByVid[vid] = m;
        }
        done++; onProgress(done, total);
        if ((done & 15) === 0) await _yield();   // so the bar moves and Cancel works
      }
      plainLists.push({ id: r.id, name: r.name, tracks: tracks });
    }
    if (isCancelled()) return { ok: false, reason: "cancelled" };
    const file = PlaylistDoc.serializeLibrary(plainLists, metaByVid, Date.now());
    return { ok: true, file: file };
  }

  async function importLibrary(fileObj, opts) {
    opts = opts || {};
    const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : function () {};
    const isCancelled = typeof opts.isCancelled === "function" ? opts.isCancelled : function () { return false; };

    const v = PlaylistDoc.validateLibrary(fileObj);
    if (!v.ok) return { ok: false, reason: v.reason };

    let total0 = 0; for (const p of v.playlists) total0 += p.tracks.length;
    let total = total0;
    let done = 0, added = 0, skipped = v.counts.skipped, listsMade = 0, cancelled = false;

    for (const pl of v.playlists) {
      if (isCancelled()) { cancelled = true; break; }
      const created = await create(pl.name);
      if (!created || !created.id) { skipped += pl.tracks.length; continue; }
      listsMade++;
      for (const t of pl.tracks) {
        if (isCancelled()) { cancelled = true; break; }
        const r = await addTrack(created.id, t.songKey);
        if (r && r.ok) added++; else skipped++;
        // What we already know of a song stays. The file only fills what is missing.
        try {
          if (t.title !== undefined || t.durationSec !== undefined) {
            const cur = await Store.meta.load(t.songKey);
            if (!cur) { const rec = {}; if (t.title !== undefined) rec.title = t.title; if (t.durationSec !== undefined) rec.durationSec = t.durationSec; await Store.meta.persist(t.songKey, rec); }
          }
          if (t.thumb) { const have = await Store.images.has(t.songKey); if (!have) { const blob = _dataUrlToBlob(t.thumb); if (blob) await Store.images.persist(t.songKey, blob); } }
        } catch (e) {}
        done++; onProgress(done, total);
        if ((done & 15) === 0) await _yield();
      }
      if (cancelled) break;
    }
    return { ok: true, cancelled: cancelled, playlists: listsMade, added: added, skipped: skipped };
  }

  // Uses the same check as the real import, so both always say the same.
  function inspectLibrary(fileObj) {
    const v = PlaylistDoc.validateLibrary(fileObj);
    if (!v.ok) return { ok: false, reason: v.reason };
    return { ok: true, playlists: v.counts.playlists, songs: v.counts.imported, skipped: v.counts.skipped };
  }

  return {
    init, destroy, onChange, offChange,
    list, count, get,
    create, rename, remove, reorder,
    addTrack, addTrackByUrl, removeTrack, moveTrack, previewMove,
    cloneToQueue, addWholeToQueue,
    exportPrepare, exportBuild, importLibrary, inspectLibrary,
  };
})();
