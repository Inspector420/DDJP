// File-053  Song data
// Job:      finds and keeps what we know of a song: title, length, picture, and the countries where it is blocked.
//           Everything about a music service itself is in core/songs.js
// Rules:    Rule-053  Clean outside text, and show it as text
// Lessons:  -
// History:  -

// --- Block-304  Clean it, and is it still fresh
// Title and length stay for ever. Blocked countries stay as many days as this device is set to.
const MetadataService = (function () {
  "use strict";

  const MAX_TITLE  = 300;
  const DAY_MS     = 24 * 60 * 60 * 1000;

  function validId(songKey) { return Songs.isKey(songKey); }

  // Gives back only what is good: { title, durationSec, geo }. Never throws. Who gave the answer is not read here:
  // _fetchField writes that itself.
  function sanitize(raw) {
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
        list.checkedAt = (typeof raw.geo.checkedAt === "number" && isFinite(raw.geo.checkedAt)) ? raw.geo.checkedAt : 0;
        out.geo = list;
      }
    }
    return out;
  }

  // Without ttlMs a list of countries is never fresh. So a caller who forgets it only asks too often.
  function isFresh(field, entry, nowMs, ttlMs) {
    if (!entry || typeof entry !== "object") return false;
    if (field === "title")       return typeof entry.title === "string" && entry.title.length > 0;
    if (field === "durationSec") return typeof entry.durationSec === "number";
    if (field === "geo") {
      if (!entry.geo || typeof entry.geo !== "object") return false;
      if (!(typeof ttlMs === "number" && ttlMs > 0)) return false;
      const at = (typeof entry.geo.checkedAt === "number") ? entry.geo.checkedAt : 0;
      return (typeof nowMs === "number") && (nowMs - at) < ttlMs;
    }
    return false;
  }

  const _providers = [];   // the first one is asked first
  // Something new goes in front, so it is asked before our own sources.
  function registerProvider(p) {
    if (p && typeof p.fetch === "function" && Array.isArray(p.fields)) _providers.unshift(p);
    return api;
  }
  function providersFor(field) {
    return _providers.filter((p) => p && Array.isArray(p.fields) && p.fields.indexOf(field) >= 0);
  }

  // --- Block-305  Ask the sources, one after another
  // The favourite of this device first, and the next one when there is no answer. Calls are counted for each hour,
  // because
  // a source can have a limit for one day.
  const GEO_LISTS = ["room", "mine", "playlist"];   // only these lists ask for countries: not History, and not the song that plays
  const HOUR_MS = 60 * 60 * 1000;
  let _firstGeoSaid = false;
  function _prefs() { return (typeof ChatPrefs !== "undefined") ? ChatPrefs : null; }
  // Cannot read the settings? Then ask nobody.
  function _geoOn() { try { const p = _prefs(); return !!(p && p.geoLookup && p.geoLookup() === true); } catch (e) { return false; } }
  function _geoTtlMs() {
    try { const p = _prefs(); const d = (p && p.geoRecheckDays) ? p.geoRecheckDays() : null; return (typeof d === "number" && d > 0) ? d * DAY_MS : null; }
    catch (e) { return null; }
  }
  function _geoName(p) { return (p && typeof p.name === "string" && p.name) ? p.name : String(p && p.id); }
  function _idsToday(p, nowMs) {
    const p2 = _prefs();
    if (!p2 || !p2.geoCountRows) return 0;
    const hour = Math.floor(nowMs / HOUR_MS);
    const span = (typeof p2.GEO_COUNT_HOURS === "number") ? p2.GEO_COUNT_HOURS : 25;
    let n = 0;
    for (const r of p2.geoCountRows()) if (r.source === p.id && r.hour > hour - span && r.hour <= hour) n += r.ids;
    return n;
  }
  function _count(p, list, ids, nowMs) {
    try { const p2 = _prefs(); if (p2 && p2.geoCountAdd) p2.geoCountAdd(p.id, list, ids, Math.floor(nowMs / HOUR_MS)); } catch (e) {}
  }
  function _sayFirst(songKey, tried) {
    if (_firstGeoSaid || !tried.length) return;
    _firstGeoSaid = true;
    try {
      if (typeof Logger !== "undefined") {
        Logger.info("Metadata: first lookup of where a song is blocked (" + songKey + ") — " + tried.join(", "));
      }
    } catch (e) {}
  }

  // Three failures in a row, and a source rests for ten minutes. "I have no answer for this song" is not a failure.
  const DOWN_AFTER = 3;
  const DOWN_MS = 10 * 60 * 1000;
  // Always the clock of this device. The callers use different ones, and mixing them goes wrong.
  let _clock = () => Date.now();
  const _health = Object.create(null);
  function _say(level, m) { try { if (typeof Logger !== "undefined" && Logger[level]) Logger[level]("Metadata: " + m); } catch (e) {} }
  function _isDown(p) {
    const h = _health[p.id];
    if (!h || !h.until) return false;
    if (_clock() < h.until) return true;
    h.until = 0; h.fails = 0;
    _say("info", _geoName(p) + " is asked again: its " + Math.round(DOWN_MS / 60000) + " minutes down are over");
    return false;
  }
  function _failed(p) {
    const h = _health[p.id] || (_health[p.id] = { fails: 0, until: 0 });
    if (h.until) return;
    if (++h.fails >= DOWN_AFTER) {
      h.until = _clock() + DOWN_MS;
      _say("warn", _geoName(p) + " is down — " + DOWN_AFTER + " failures in a row; not asked for " + Math.round(DOWN_MS / 60000) + " minutes");
    }
  }
  function _answered(p) { const h = _health[p.id]; if (h && !h.until) h.fails = 0; }
  function _downNames() { return providersFor("geo").filter((p) => _isDown(p)).map(_geoName); }
  function _geoChain(short) {
    const all = providersFor("geo");
    let choices = { favourite: "", fallback: true, keyHeld: false };
    try { const p2 = _prefs(); if (p2 && p2.geoChoices) choices = p2.geoChoices(short); } catch (e) {}
    const fallback = !(choices && choices.fallback === false);
    let plan = { ids: [] };
    try { plan = Songs.regionOrder(short, choices); } catch (e) { plan = { ids: [] }; }
    const byId = {};
    for (const p of all) if (p && p.short === short) byId[p.id] = p;
    const table = plan.ids.map((id) => byId[id]).filter(Boolean);
    // Sources from an extension have no service of their own, and go first.
    const ext = fallback ? all.filter((p) => p && typeof p.short !== "string") : [];
    return ext.concat(table);
  }

  function _fetchField(songKey, field, nowMs, list) {
    if (!validId(songKey)) return Promise.resolve({});
    const geo = field === "geo";
    const chain = geo ? _geoChain(Songs.serviceOf(songKey)) : providersFor(field);
    const tried = [];
    let i = 0;
    function next() {
      if (i >= chain.length) { if (geo) _sayFirst(songKey, tried); return Promise.resolve({}); }
      const p = chain[i++];
      if (geo) {
        let ready = true;
        try { ready = (typeof p.ready !== "function") || p.ready(songKey) === true; } catch (e) { ready = false; }
        if (!ready) return next();
        if (_isDown(p)) { tried.push(_geoName(p) + " down"); return next(); }
        if (typeof p.dailyIds === "number" && _idsToday(p, nowMs) >= p.dailyIds) { tried.push(_geoName(p) + " at its daily limit"); return next(); }
        _count(p, list, 1, nowMs);
      }
      return Promise.resolve().then(() => p.fetch(songKey, field)).then((raw) => {
        if (geo) _answered(p);
        const clean = sanitize(raw);
        if (clean[field] !== undefined) {
          if (geo) { clean.geo.checkedAt = nowMs; clean.geo.source = String(p.id); tried.push(_geoName(p) + " answered"); _sayFirst(songKey, tried); }
          return clean;
        }
        if (geo) tried.push(_geoName(p) + " gave no answer");
        return next();
      }).catch((e) => {
        // Only these known words go to the log. The error itself can hold the address, and in it the key of the person.
        if (geo) { tried.push(_geoName(p) + " refused (" + ((e && /^(HTTP \S{1,8}|timed out|network error)$/.test(e.message)) ? e.message : "failed") + ")"); _failed(p); }
        return next();
      });
    }
    return next();
  }

  // --- Block-306  Use what we have, ask for the rest
  // nowMs is handed in. ask: { list }, who wants the countries. Without a list they are not asked for.
  const _inflight = {};
  function get(songKey) {
    return (typeof Store !== "undefined" && Store.meta) ? Store.meta.load(songKey) : Promise.resolve(null);
  }
  function _merge(into, part) {
    if (part.title !== undefined)       into.title = part.title;
    if (part.durationSec !== undefined) into.durationSec = part.durationSec;
    if (part.geo !== undefined)         into.geo = part.geo;
    return into;
  }
  function _save(songKey, rec) { if (typeof Store !== "undefined" && Store.meta) Store.meta.persist(songKey, rec); }
  // At once, for code that cannot wait. null: not loaded since the page opened. That is not the same as "blocked
  // nowhere".
  function heldGeo(songKey) {
    if (!validId(songKey) || typeof Store === "undefined" || !Store.meta || typeof Store.meta.peek !== "function") return null;
    let rec = null;
    try { rec = Store.meta.peek(songKey); } catch (e) { rec = null; }
    if (!rec || !rec.geo || typeof rec.geo !== "object") return null;
    const geo = sanitize({ geo: rec.geo }).geo || null;
    if (geo && typeof rec.geo.source === "string") {
      const sh = Songs.serviceOf(songKey);
      if (_sources.some((x) => x.short === sh && x.id === rec.geo.source)) geo.source = rec.geo.source;
    }
    return geo;
  }

  function ensure(songKey, fields, nowMs, ask) {
    if (!validId(songKey)) return Promise.resolve({});
    let want = Array.isArray(fields) && fields.length ? fields : ["title"];
    const list = (ask && GEO_LISTS.indexOf(ask.list) >= 0) ? ask.list : null;
    if (want.indexOf("geo") >= 0 && !(list && typeof nowMs === "number" && _geoOn())) want = want.filter((f) => f !== "geo");
    const ttl = _geoTtlMs();
    return get(songKey).then((cached) => {
      const entry = cached || {};
      // The length is never asked for: only a player knows it.
      const stale = want.filter((f) => !isFresh(f, entry, nowMs, ttl) && providersFor(f).length > 0);
      if (!stale.length) return entry;
      return Promise.all(stale.map((f) => {
        const k = songKey + "|" + f;
        if (!_inflight[k]) {
          _inflight[k] = _fetchField(songKey, f, nowMs, list).then(
            (r) => { delete _inflight[k]; return r; },
            () => { delete _inflight[k]; return {}; }
          );
        }
        return _inflight[k];
      })).then((parts) => {
        const merged = Object.assign({}, entry);
        for (const part of parts) _merge(merged, part);
        _save(songKey, merged);
        return merged;
      });
    });
  }

  // --- Block-307  Ask for many songs at once
  // For the bot, that looks at the whole queue. The same rules as for one song, but one call can hold many songs.
  // answers: song -> countries. on: may this device ask at all. asked: songs that we had no answer for. reached: calls that
  // a source answered; 0 means that no source works.
  function fetchMany(songKeys, nowMs, ask) {
    const keys = [];
    for (const k of (Array.isArray(songKeys) ? songKeys : [])) if (validId(k) && keys.indexOf(k) < 0) keys.push(k);
    const list = (ask && GEO_LISTS.indexOf(ask.list) >= 0) ? ask.list : null;
    const on = !!(list && typeof nowMs === "number" && _geoOn());
    const ttl = _geoTtlMs();
    const out = { answers: {}, on: on, asked: 0, reached: 0 };
    return Promise.all(keys.map((k) => get(k).then((c) => [k, c || {}], () => [k, {}]))).then((rows) => {
      const entries = {}, want = [];
      for (const [k, entry] of rows) {
        entries[k] = entry;
        const held = (entry.geo && typeof entry.geo === "object") ? sanitize({ geo: entry.geo }).geo : null;
        if (held) out.answers[k] = held;
        if (on && !isFresh("geo", entry, nowMs, ttl) && !_inflight[k + "|geo"]) want.push(k);
      }
      if (!want.length) return out;
      out.asked = want.length;
      const tried = [];
      const keep = (k, clean, p) => {
        clean.geo.checkedAt = nowMs; clean.geo.source = String(p.id);
        out.answers[k] = clean.geo;
        _save(k, _merge(Object.assign({}, entries[k]), clean));
      };
      const shorts = [];
      for (const k of want) { const sh = Songs.serviceOf(k); if (shorts.indexOf(sh) < 0) shorts.push(sh); }
      let left = [], i = 0, chain = [];
      function nextService() {
        if (!shorts.length) { _sayFirst(want[0], tried); return Promise.resolve(out); }
        const sh = shorts.shift();
        left = want.filter((k) => Songs.serviceOf(k) === sh); i = 0; chain = _geoChain(sh);
        return nextSource();
      }
      function nextSource() {
        if (!left.length || i >= chain.length) return nextService();
        const p = chain[i++];
        let ready = [];
        try { ready = left.filter((k) => (typeof p.ready !== "function") || p.ready(k) === true); } catch (e) { ready = []; }
        if (!ready.length) return nextSource();
        let room = Infinity;
        if (typeof p.dailyIds === "number") room = p.dailyIds - _idsToday(p, nowMs);
        if (room <= 0) { tried.push(_geoName(p) + " at its daily limit"); return nextSource(); }
        const size = (typeof p.many === "number" && p.many > 1 && typeof p.fetchMany === "function") ? p.many : 1;
        const groups = [];
        for (let j = 0; j < ready.length && j < room; j += size) groups.push(ready.slice(j, Math.min(j + size, room)));
        let answered = 0, refused = 0, calls = 0, wentDown = false;
        return groups.reduce((chainP, g) => chainP.then(() => {
          // It can also stop working halfway. Then the next source gets the rest.
          if (_isDown(p)) { wentDown = true; return; }
          calls++;
          _count(p, list, g.length, nowMs);
          const call = (size > 1) ? Promise.resolve().then(() => p.fetchMany(g))
            : Promise.resolve().then(() => p.fetch(g[0], "geo")).then((raw) => ({ [g[0]]: raw }));
          return call.then((byKey) => {
            out.reached++;
            _answered(p);
            for (const k of g) {
              const clean = sanitize(byKey && byKey[k]);
              if (clean.geo !== undefined) { keep(k, clean, p); answered++; left = left.filter((x) => x !== k); }
            }
          }, () => { refused++; _failed(p); });
        }), Promise.resolve()).then(() => {
          tried.push(!calls ? _geoName(p) + " down"
            : _geoName(p) + " answered " + answered + " of " + ready.length + (refused ? " (" + refused + " call(s) refused)" : "") + (wentDown ? ", then down" : ""));
          return nextSource();
        });
      }
      return nextService();
    });
  }
  // Why there is no answer: switched off, a key is missing, or a source rests.
  function geoStatus() {
    const keyless = [];
    try { for (const p of providersFor("geo")) if (p && p.needsKey === true && !p.keyHeld()) keyless.push(_geoName(p)); } catch (e) {}
    let down = [];
    try { down = _downNames(); } catch (e) { down = []; }
    return { on: _geoOn(), keyless: keyless, down: down };
  }

  // --- Block-308  What the player told us
  // Lessons:  Lesson-039  Two changes at once: one gets lost
  function recordTitle(songKey, title) {
    const clean = sanitize({ title: title });
    if (clean.title === undefined || !validId(songKey)) return Promise.resolve(false);
    return get(songKey).then((c) => { const m = _merge(c || {}, clean); _save(songKey, m); return true; });
  }
  function recordDuration(songKey, durationSec) {
    const clean = sanitize({ durationSec: durationSec });
    if (clean.durationSec === undefined || !validId(songKey)) return Promise.resolve(false);
    return get(songKey).then((c) => { const m = _merge(c || {}, clean); _save(songKey, m); return true; });
  }
  // More than one thing to save? Then always this one.
  function recordMeta(songKey, fields) {
    if (!validId(songKey)) return Promise.resolve(false);
    const clean = sanitize(fields || {});
    if (clean.title === undefined && clean.durationSec === undefined && clean.geo === undefined) return Promise.resolve(false);
    return get(songKey).then((c) => { const m = _merge(c || {}, clean); _save(songKey, m); return true; });
  }

  // --- Block-309  The sources themselves
  let _cbSeq = 0;
  // Asks for the title with a script tag: that works without a key and without a server of our own.
  const oembedTitleProvider = {
    id: "oembed-jsonp",
    fields: ["title"],
    fetch: function (songKey) {
      return new Promise(function (resolve) {
        var lookup = Songs.titleLookupOf(songKey);
        if (!lookup) { resolve({}); return; }
        var cb = "_ddjpOE_" + (++_cbSeq);
        var url = lookup + "&callback=" + cb;
        var s = document.createElement("script");
        var done = false;
        function cleanup() { try { delete window[cb]; } catch (e) { window[cb] = undefined; } if (s.parentNode) s.parentNode.removeChild(s); }
        var timer = setTimeout(function () { if (!done) { done = true; cleanup(); resolve({}); } }, 6000);
        window[cb] = function (data) { if (done) return; done = true; clearTimeout(timer); cleanup(); resolve(data && data.title ? { title: data.title } : {}); };
        s.onerror = function () { if (done) return; done = true; clearTimeout(timer); cleanup(); resolve({}); };
        s.src = url;
        (document.head || document.documentElement).appendChild(s);
      });
    },
  };
  registerProvider(oembedTitleProvider);

  const GEO_TIMEOUT_MS = 8000;

  // A failure is only "HTTP 403", "timed out" or "network error", never the text of the browser: that can hold the
  // key.
  function _getJson(url, referrerPolicy) {
    if (typeof fetch !== "function") return Promise.reject(new Error("network error"));
    const ctl = (typeof AbortController === "function") ? new AbortController() : null;
    const timer = setTimeout(() => { if (ctl) ctl.abort(); }, GEO_TIMEOUT_MS);
    const opts = { credentials: "omit", signal: ctl ? ctl.signal : undefined };
    if (referrerPolicy) opts.referrerPolicy = referrerPolicy;
    return fetch(url, opts).then((res) => {
      if (!res || !res.ok) throw new Error("HTTP " + (res ? res.status : "?"));
      return res.json();
    }).then((j) => { clearTimeout(timer); return j; }, (e) => {
      clearTimeout(timer);
      const own = (e && typeof e.message === "string" && /^HTTP \S{1,8}$/.test(e.message)) ? e.message : null;
      throw new Error((e && e.name === "AbortError") ? "timed out" : (own || "network error"));
    });
  }
  function _apiKey(short) { try { return (typeof ChatPrefs !== "undefined" && ChatPrefs.apiKey) ? ChatPrefs.apiKey(short) : ""; } catch (e) { return ""; } }
  function _regionProvider(src) {
    const idOf = (songKey) => { try { return (Songs.serviceOf(songKey) === src.short) ? Songs.idOf(songKey) : null; } catch (e) { return null; } };
    return {
      id: src.id, name: src.name, fields: ["geo"], dailyIds: src.dailyIds, many: src.many,
      short: src.short,
      needsKey: !!src.key, keyHeld: () => !src.key || !!_apiKey(src.short),
      ready: (songKey) => !!idOf(songKey) && (!src.key || !!_apiKey(src.short)),
      fetchMany: (typeof src.many === "number" && src.many > 1 && !src.servers) ? function (songKeys) {
        const ids = songKeys.map(idOf), key = src.key ? _apiKey(src.short) : null;
        if (ids.some((x) => !x)) return Promise.reject(new Error("network error"));
        return _getJson(src.url(ids, key), src.referrer).then((j) => {
          const out = {};
          songKeys.forEach((k, n) => { out[k] = src.read(j, ids[n]) || {}; });
          return out;
        });
      } : undefined,
      fetch: function (songKey) {
        const id = idOf(songKey), key = src.key ? _apiKey(src.short) : null;
        if (!src.servers) return _getJson(src.url(id, key), src.referrer).then((j) => src.read(j, id) || {});
        // A server that answers "nothing known" did answer. Only when all servers fail, the source failed.
        let i = 0, came = false;
        function nextServer() {
          if (i >= src.servers.length) return came ? Promise.resolve({}) : Promise.reject(new Error("network error"));
          const server = src.servers[i++];
          return _getJson(src.url(id, key, server), src.referrer).then((j) => { came = true; return j; })
            .then((j) => src.read(j, id) || nextServer(), () => nextServer());
        }
        return nextServer();
      },
    };
  }
  // Backwards, because each one goes in front.
  const _sources = Songs.regionSources();
  for (let i = _sources.length - 1; i >= 0; i--) registerProvider(_regionProvider(_sources[i]));

  // --- Block-310  Small pictures
  // Loaded once, made small, and kept on this device. They are kept apart from the titles.
  const THUMB_PX = 120;
  // No PNG: that would be much too big.
  const THUMB_ENCODES = [
    { type: "image/webp", quality: 0.8 },
    { type: "image/jpeg", quality: 0.82 },
  ];

  function thumbUrl(songKey) {
    return validId(songKey) ? Songs.pictureOf(songKey) : null;
  }

  function thumbDrawRect(srcW, srcH) {
    const D = THUMB_PX;
    if (!(srcW > 0) || !(srcH > 0)) return { dw: D, dh: D, sx: 0, sy: 0, sw: D, sh: D };
    const side = Math.min(srcW, srcH);
    const sx = Math.max(0, Math.round((srcW - side) / 2));
    const sy = Math.max(0, Math.round((srcH - side) / 2));
    return { dw: D, dh: D, sx: sx, sy: sy, sw: side, sh: side };
  }

  function needsThumb(songKey, known) {
    if (!validId(songKey)) return false;
    return !known;
  }

  // null: the browser may not read this picture. The screen then uses the link itself.
  function ensureThumb(songKey, opts) {
    opts = opts || {};
    if (!validId(songKey)) return Promise.resolve(null);
    if (typeof document === "undefined" || typeof Image === "undefined") return Promise.resolve(null);
    const imagesOk = (typeof Store !== "undefined" && Store.images);
    const haveCheck = (opts.force || !imagesOk)
      ? Promise.resolve(false)
      : Promise.resolve(Store.images.has(songKey)).catch(() => false);
    return haveCheck.then((have) => {
      if (have) return Store.images.load(songKey).catch(() => null);
      return _downscaleAndStore(songKey);
    });
  }
  function _downscaleAndStore(songKey) {
    return new Promise(function (resolve) {
      var url = thumbUrl(songKey);
      if (!url) return resolve(null);
      var img = new Image();
      var done = false;
      function finish(v) { if (done) return; done = true; resolve(v); }
      img.crossOrigin = "anonymous";   // ask for this, or we may not read the picture
      var timer = setTimeout(function () { finish(null); }, 8000);
      img.onerror = function () { clearTimeout(timer); finish(null); };
      img.onload = function () {
        clearTimeout(timer);
        try {
          var rect = thumbDrawRect(img.naturalWidth || img.width, img.naturalHeight || img.height);
          var canvas = document.createElement("canvas");
          canvas.width = rect.dw; canvas.height = rect.dh;
          var ctx = canvas.getContext("2d");
          ctx.drawImage(img, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, rect.dw, rect.dh);
          _encodeFirst(canvas, 0, function (blob) {
            if (!blob) return finish(null);
            if (typeof Store !== "undefined" && Store.images) {
              Promise.resolve(Store.images.persist(songKey, blob)).catch(function () {});
            }
            finish(blob);
          });
        } catch (e) { finish(null); }
      };
      img.src = url;
    });
  }
  function _encodeFirst(canvas, i, cb) {
    if (i >= THUMB_ENCODES.length) return cb(null);
    var enc = THUMB_ENCODES[i];
    var handled = false;
    try {
      if (canvas.toBlob) {
        canvas.toBlob(function (blob) {
          if (handled) return; handled = true;
          if (blob) cb(blob); else _encodeFirst(canvas, i + 1, cb);
        }, enc.type, enc.quality);
        return;
      }
    } catch (e) {}
    cb(null);
  }

  var api = {
    registerProvider: registerProvider, get: get, ensure: ensure, heldGeo: heldGeo, fetchMany: fetchMany, geoStatus: geoStatus,
    recordTitle: recordTitle, recordDuration: recordDuration, recordMeta: recordMeta,
    ensureThumb: ensureThumb,
    sanitize: sanitize, isFresh: isFresh, providersFor: providersFor, validId: validId, GEO_LISTS: GEO_LISTS,
    thumbUrl: thumbUrl, thumbDrawRect: thumbDrawRect, needsThumb: needsThumb,
    THUMB_PX: THUMB_PX, THUMB_ENCODES: THUMB_ENCODES, DOWN_AFTER: DOWN_AFTER, DOWN_MS: DOWN_MS,
    _setClockForTest: function (fn) { _clock = (typeof fn === "function") ? fn : () => Date.now(); },
  };
  return api;
})();
