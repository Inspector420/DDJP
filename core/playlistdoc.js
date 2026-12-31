// File-035  Playlist rules
// Job:      everything about playlists that needs no saving and no screen: limits, names, order, and the file to share them
// Rules:    -
// Lessons:  -
// History:  -

// --- Block-230  Limits, and cleaning a song
const PlaylistDoc = (() => {

  // We chose these two ourselves. The second one stops someone who imports a file again and again from filling the
  // storage. The other limits of 5,000 in the app have nothing to do with this.
  const MAX_PLAYLIST_TRACKS = 5000;
  const MAX_PLAYLISTS       = 200;

  const MAX_TITLE  = 300;   // the same as in MetadataService
  const MAX_NAME   = 200;

  const LIBRARY_APP    = "ddjp";
  const LIBRARY_KIND   = "playlists";
  const LIBRARY_FORMAT = 1;
  const THUMB_DATAURL_RE = /^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/]+=*$/;   // a picture inside the file, never a web address
  const MAX_THUMB_CHARS  = 24000;

  function validId(v) { return Songs.isKey(v); }

  // Leaves out what is not a song, so nobody sees half a playlist. dropped: how many.
  function keptTracks(rec) {
    if (!rec || typeof rec !== "object") return { rec: rec || null, dropped: 0 };
    if (!Array.isArray(rec.tracks)) return { rec: rec, dropped: 0 };
    const tracks = rec.tracks.filter((t) => t && typeof t === "object" && validId(t.songKey));
    return { rec: Object.assign({}, rec, { tracks: tracks }), dropped: rec.tracks.length - tracks.length };
  }

  // MetadataService cleans in the same way. It stands here twice on purpose, because core may not use features.
  // Change both.
  function sanitizeMeta(raw) {
    if (!raw || typeof raw !== "object") return {};
    const out = {};
    if (typeof raw.title === "string") {
      const t = raw.title.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE);
      if (t) out.title = t;
    }
    if (typeof raw.durationSec === "number" && isFinite(raw.durationSec) &&
        raw.durationSec > 0 && raw.durationSec < 24 * 3600) {
      out.durationSec = Math.round(raw.durationSec);
    }
    if (raw.geo && typeof raw.geo === "object") {
      const list = (typeof Countries !== "undefined" && Countries.regionList) ? Countries.regionList(raw.geo) : null;
      if (list) {
        const e = raw.geo.embeddable;
        list.embeddable = (e === true || e === false) ? e : null;
        const ca = raw.geo.checkedAt;
        list.checkedAt = (typeof ca === "string" || typeof ca === "number") ? ca : "";
        out.geo = list;
      }
    }
    return out;
  }

  function sanitizeTrack(raw) {
    if (!raw || typeof raw !== "object" || !validId(raw.songKey)) return null;
    const t = { songKey: raw.songKey };
    const m = sanitizeMeta(raw);
    if (m.title !== undefined)       t.title = m.title;
    if (m.durationSec !== undefined) t.durationSec = m.durationSec;
    if (m.geo !== undefined)         t.geo = m.geo;
    return t;
  }

  function dedupTracks(tracks) {
    const seen = Object.create(null);
    const out = [];
    if (!Array.isArray(tracks)) return out;
    for (const t of tracks) {
      const id = t && t.songKey;
      if (!validId(id) || seen[id]) continue;
      seen[id] = 1;
      out.push(t);
    }
    return out;
  }

  // --- Block-231  Names, and the list of playlists
  // Rules:    Rule-088  Never lose silently what nothing can bring back
  function cleanName(name, fallback) {
    const f = (typeof fallback === "string" && fallback) ? fallback : "Playlist";
    if (typeof name !== "string") return f;
    const n = name.replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
    return n || f;
  }

  function disambiguateName(name, existing) {
    const base = cleanName(name);
    const taken = Object.create(null);
    if (Array.isArray(existing)) for (const e of existing) if (typeof e === "string") taken[e] = 1;
    if (!taken[base]) return base;
    for (let i = 2; i < 100000; i++) {
      const cand = base + " (" + i + ")";
      if (!taken[cand]) return cand;
    }
    return base + " (" + Date.now() + ")";
  }

  function makePlaylist(id, name, tracks, createdAt) {
    const clean = dedupTracks((Array.isArray(tracks) ? tracks : []).map(sanitizeTrack).filter(Boolean));
    return {
      id: String(id),
      name: cleanName(name),
      createdAt: (typeof createdAt === "number" || typeof createdAt === "string") ? createdAt : 0,
      tracks: clean.slice(0, MAX_PLAYLIST_TRACKS),
    };
  }

  function atPlaylistCap(count) { return typeof count === "number" && count >= MAX_PLAYLISTS; }
  function atTrackCap(len)      { return typeof len === "number" && len >= MAX_PLAYLIST_TRACKS; }

  function emptyIndex() { return { order: [], names: {} }; }

  function _normIndex(ix) {
    const order = (ix && Array.isArray(ix.order)) ? ix.order.slice() : [];
    const names = (ix && ix.names && typeof ix.names === "object") ? Object.assign({}, ix.names) : {};
    return { order: order, names: names };
  }

  function indexUpsert(ix, playlist) {
    const out = _normIndex(ix);
    const id = playlist && String(playlist.id);
    if (!id) return out;
    if (out.order.indexOf(id) < 0) out.order.push(id);
    out.names[id] = cleanName(playlist && playlist.name);
    return out;
  }

  function indexRemove(ix, id) {
    const out = _normIndex(ix);
    const k = String(id);
    out.order = out.order.filter((x) => x !== k);
    delete out.names[k];
    return out;
  }

  function indexReorder(ix, orderIds) {
    const out = _normIndex(ix);
    if (!Array.isArray(orderIds) || orderIds.length !== out.order.length) return out;
    const cur = out.order.slice().sort();
    const nxt = orderIds.map(String).slice().sort();
    for (let i = 0; i < cur.length; i++) if (cur[i] !== nxt[i]) return out;
    out.order = orderIds.map(String);
    return out;
  }

  // --- Block-232  Move a song
  // The screen and the saving both use this, so what you see is what is saved.
  const MOVES = { up: 1, down: 1, top: 1, bottom: 1 };
  function moveTrack(tracks, songKey, to) {
    if (!Object.prototype.hasOwnProperty.call(MOVES, to)) return { ok: false, reason: "not a move" };
    const list = Array.isArray(tracks) ? tracks : [];
    const i = list.findIndex((t) => !!t && t.songKey === songKey);
    if (i < 0) return { ok: false, reason: "not in playlist" };
    if ((to === "up" || to === "top") && i === 0) return { ok: false, reason: "already first" };
    if ((to === "down" || to === "bottom") && i === list.length - 1) return { ok: false, reason: "already last" };
    const out = list.slice();
    const moved = out.splice(i, 1)[0];
    out.splice(to === "up" ? i - 1 : to === "down" ? i + 1 : to === "top" ? 0 : out.length, 0, moved);
    return { ok: true, tracks: out };
  }

  // --- Block-233  The file to share playlists
  // Anyone can make such a file, so we trust nothing in it. Is the outside wrong? Then the whole file is refused. Is
  // a song
  // wrong? Then only that song is skipped. Titles are plain text: never show them as HTML.
  function sanitizeThumb(v) {
    if (typeof v !== "string") return undefined;
    if (v.length > MAX_THUMB_CHARS) return undefined;
    if (!THUMB_DATAURL_RE.test(v)) return undefined;
    return v;
  }

  // metaByVid: title, length and picture of each song, from the caller.
  function serializeLibrary(playlists, metaByVid, exportedAt) {
    const mm = (metaByVid && typeof metaByVid === "object") ? metaByVid : {};
    const lists = (Array.isArray(playlists) ? playlists : []).map((p) => {
      const src = (p && Array.isArray(p.tracks)) ? p.tracks : [];
      const tracks = src.filter((t) => t && validId(t.songKey)).map((t) => {
        const meta = mm[t.songKey] || {};
        const snap = sanitizeMeta({
          title:       t.title       !== undefined ? t.title       : meta.title,
          durationSec: t.durationSec !== undefined ? t.durationSec : meta.durationSec,
        });
        const out = { songKey: t.songKey };
        if (snap.title !== undefined)       out.title = snap.title;
        if (snap.durationSec !== undefined) out.durationSec = snap.durationSec;
        const th = sanitizeThumb(t.thumb !== undefined ? t.thumb : meta.thumb);
        if (th !== undefined) out.thumb = th;
        return out;
      });
      return { name: cleanName(p && p.name), tracks: tracks };
    });
    return {
      app: LIBRARY_APP,
      kind: LIBRARY_KIND,
      formatVersion: LIBRARY_FORMAT,
      exportedAt: (typeof exportedAt === "string" || typeof exportedAt === "number") ? exportedAt : 0,
      payload: { playlists: lists },
    };
  }

  function validateLibrary(obj) {
    const bad = (reason) => ({ ok: false, reason: reason, playlists: [], counts: { playlists: 0, imported: 0, skipped: 0 } });
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return bad("not an object");   // bad: a reason, never an error
    if (obj.app !== LIBRARY_APP)              return bad("not a ddjp file");
    if (obj.kind !== LIBRARY_KIND)            return bad("not a playlists file");
    if (obj.formatVersion !== LIBRARY_FORMAT) return bad("unknown formatVersion");
    const payload = obj.payload;
    if (!payload || typeof payload !== "object" || !Array.isArray(payload.playlists)) return bad("no playlists");
    let imported = 0, skipped = 0;
    const out = [];
    for (const rawPl of payload.playlists) {
      if (!rawPl || typeof rawPl !== "object") continue;
      const seen = Object.create(null);
      const tracks = [];
      const src = Array.isArray(rawPl.tracks) ? rawPl.tracks : [];
      for (const raw of src) {
        const t = sanitizeTrack(raw);
        if (!t) { skipped++; continue; }
        if (seen[t.songKey]) { skipped++; continue; }
        if (tracks.length >= MAX_PLAYLIST_TRACKS) { skipped++; continue; }
        const th = sanitizeThumb(raw && raw.thumb);
        if (th !== undefined) t.thumb = th;
        seen[t.songKey] = 1;
        tracks.push(t);
        imported++;
      }
      out.push({ name: cleanName(rawPl.name, "Imported playlist"), tracks: tracks });
    }
    return { ok: true, playlists: out, counts: { playlists: out.length, imported: imported, skipped: skipped } };
  }

  return {
    MAX_PLAYLIST_TRACKS, MAX_PLAYLISTS, MAX_TITLE, MAX_NAME, MAX_THUMB_CHARS,
    validId, keptTracks, sanitizeThumb, dedupTracks, cleanName, disambiguateName,
    makePlaylist, atPlaylistCap, atTrackCap,
    emptyIndex, indexUpsert, indexRemove, indexReorder, moveTrack,
    serializeLibrary, validateLibrary,
  };
})();
