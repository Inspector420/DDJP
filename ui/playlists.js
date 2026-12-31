// File-077  Playlist panels, song rows and preview
// Job:      draws the Playlists tab, and holds what every list of songs uses: the song row, its picture, the globe
//           with Region Blocks, and the preview. The saved playlists themselves are Playlists, in features
// Rules:    -
// Lessons:  -
// History:  -

// --- Block-514  What this file remembers
const PlaylistPanels = (() => {

  const { refs } = UIBase;
  const H = UIBase.host;

  let _previewActive = false, _previewPlayer = null, _previewOverlay = null, _previewKeyHandler = null;
  let _previewColumn = null, _previewResizeHandler = null;
  let _pv = null;
  let _plView = "list";   // "list", or the ID of the open playlist
  let _plInited = false;
  let _plConfirmDelete = null;
  let _plConfirmAll = null;
  // Takes back both waiting check marks: delete a playlist, and +All. Everything that closes a lock calls it.
  function _plDisarm() { _plConfirmDelete = null; _plConfirmAll = null; }
  let _plRenaming = null;
  const _plCounts = {};
  let _plLibScrollTop = 0;
  let _plHeld = null;   // the open playlist as we last read it: { id, rec }
  let _plMoveTurn = 0;   // only the newest move may draw after reading
  let _plOpen = null;

  // --- Block-515  Song pictures
  // A picture is only asked for when its row stays in view for a moment, and only a few at a time. fetch: our small
  // saved picture, else make one, else the direct link, and also the title and where the song is blocked. cacheOnly:
  // only what this device already has.
  // Lessons:  Lesson-019  One picture address per song
  const THUMB_DEBOUNCE_MS = 250;
  const THUMB_CONCURRENCY = 3;
  const THUMB_BACKOFF_MS  = 30000;
  const THUMB_BACKOFF_HITS = 4;
  const THUMB_LRU = 60;   // pictures on rows at the same time

  let _thumb = null;
  const _thumbSeen = new Set();   // songs whose picture was shown once: no fading in again
  const _thumbBlobs = new Map();
  const THUMB_BLOB_CACHE = 200;
  const _thumbUrls = new Map();
  // Keeps the picture we had: its address is on other rows.
  function _thumbCacheBlob(vid, blob) {
    if (!vid || !blob) return;
    if (_thumbBlobs.has(vid)) { const held = _thumbBlobs.get(vid); _thumbBlobs.delete(vid); _thumbBlobs.set(vid, held); }
    else _thumbBlobs.set(vid, blob);
    while (_thumbBlobs.size > THUMB_BLOB_CACHE) { const k = _thumbBlobs.keys().next().value; _thumbBlobs.delete(k); _thumbUrlRelease(k); }
  }
  function _thumbUrl(vid) {
    const had = _thumbUrls.get(vid);
    if (had) return had;
    const blob = _thumbBlobs.get(vid);
    if (!blob) return null;
    let url = null;
    try { url = URL.createObjectURL(blob); } catch (e) { return null; }
    _thumbUrls.set(vid, url);
    return url;
  }
  function _thumbUrlRelease(vid) {
    const url = _thumbUrls.get(vid);
    if (!url) return;
    _thumbUrls.delete(vid);
    try { URL.revokeObjectURL(url); } catch (e) {}
  }
  function _newThumbState(root) {
    return { io: null, root: root, pending: new Map(), inflight: new Set(), queue: [], running: 0, lru: [], fails: 0, backoffUntil: 0 };
  }
  function _thumbReset() {
    if (_thumb && _thumb.io) { try { _thumb.io.disconnect(); } catch (e) {} }
    if (_thumb) for (const t of _thumb.pending.values()) clearTimeout(t);
    _thumb = null;
  }
  function _thumbObserver(root) {
    if (_thumb && _thumb.root === root) return _thumb;
    _thumbReset();
    _thumb = _newThumbState(root);
    if (typeof IntersectionObserver === "undefined") return _thumb;
    _thumb.io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const img = e.target;
        const vid = img.dataset ? img.dataset.vid : null;
        if (!vid) continue;
        if (e.isIntersecting) {
          if (_thumb.pending.has(vid)) continue;
          const t = setTimeout(() => { _thumb.pending.delete(vid); _thumbEnqueue(vid); }, THUMB_DEBOUNCE_MS);
          _thumb.pending.set(vid, t);
        } else {
          const t = _thumb.pending.get(vid);
          if (t) { clearTimeout(t); _thumb.pending.delete(vid); }
        }
      }
    }, { root: root, rootMargin: "150px 0px" });
    return _thumb;
  }
  function _thumbSel(vid) {
    return '[data-vid="' + (typeof CSS !== "undefined" && CSS.escape ? CSS.escape(vid) : vid) + '"]';
  }
  function _thumbNode(vid) {
    if (!_thumb || !_thumb.root) return null;
    return _thumb.root.querySelector('img.thumb' + _thumbSel(vid));
  }
  // All rows, not only the first: History has a row for every time a song was played.
  function _thumbNodes(vid) {
    if (!_thumb || !_thumb.root) return [];
    return Array.prototype.slice.call(_thumb.root.querySelectorAll('img.thumb' + _thumbSel(vid)));
  }
  function _thumbRows(vid) {
    if (!_thumb || !_thumb.root) return [];
    return Array.prototype.slice.call(_thumb.root.querySelectorAll('.song-row' + _thumbSel(vid)));
  }
  function _thumbTouch(vid) {
    const i = _thumb.lru.indexOf(vid);
    if (i >= 0) _thumb.lru.splice(i, 1);
    _thumb.lru.push(vid);
    while (_thumb.lru.length > THUMB_LRU) {
      const old = _thumb.lru.shift();
      for (const node of _thumbNodes(old)) {
        // Do not release the address here, other rows can use it.
        if (!node.getAttribute("src")) continue;
        node.removeAttribute("src");
      }
    }
  }
  function _thumbEnqueue(vid) {
    if (!_thumb) return;
    if (_thumb.inflight.has(vid) || _thumb.queue.indexOf(vid) >= 0) return;
    _thumb.queue.push(vid);
    _thumbPump();
  }
  function _thumbPump() {
    if (!_thumb) return;
    if (Date.now() < _thumb.backoffUntil) return;
    while (_thumb.running < THUMB_CONCURRENCY && _thumb.queue.length) {
      const vid = _thumb.queue.shift();
      if (_thumb.inflight.has(vid)) continue;
      _thumb.inflight.add(vid);
      _thumb.running++;
      _thumbProcess(vid).then(
        () => { _thumb && (_thumb.fails = 0); },
        () => {
          if (!_thumb) return;
          if (++_thumb.fails >= THUMB_BACKOFF_HITS) { _thumb.backoffUntil = Date.now() + THUMB_BACKOFF_MS; setTimeout(() => { if (_thumb) { _thumb.fails = 0; _thumbPump(); } }, THUMB_BACKOFF_MS); }
        }
      ).then(() => {
        if (!_thumb) return;
        _thumb.inflight.delete(vid);
        _thumb.running--;
        _thumbPump();
      });
    }
  }
  function _thumbShowBlob(vid, blob) {
    if (!blob) return false;
    _thumbCacheBlob(vid, blob);
    const nodes = _thumbNodes(vid);
    if (!nodes.length) return false;
    const url = _thumbUrl(vid);
    if (!url) return false;
    let any = false;
    for (const node of nodes) {
      // Leave a picture that shows. The small one is cut differently, so a change looks like a sudden zoom.
      if (node.classList.contains("loaded") && node.getAttribute("src")) { any = true; continue; }
      if (node.getAttribute("src") !== url) node.setAttribute("src", url);
      any = true;
    }
    if (any) _thumbTouch(vid);
    return any;
  }
  function _thumbShowUrl(vid) {
    const nodes = _thumbNodes(vid);
    if (!nodes.length) return;
    let any = false;
    for (const node of nodes) {
      if (node.classList.contains("loaded") && node.getAttribute("src")) { any = true; continue; }
      const url = node.dataset ? node.dataset.url : null;
      if (url && node.getAttribute("src") !== url) { node.setAttribute("src", url); any = true; }
    }
    if (any) _thumbTouch(vid);
  }
  function _thumbDecorateMeta(vid, m) {
    if (!m) return;
    for (const rowEl of _thumbRows(vid)) {
      if (m.title) { const t = rowEl.querySelector(".sr-title"); if (t) { t.textContent = m.title; t.title = m.title; } }
      if (typeof m.durationSec === "number") { const d = rowEl.querySelector(".sr-dur"); if (d) d.textContent = _fmtDur(m.durationSec); }
      const g = rowEl.querySelector(".sr-geo"); if (g) _geoDraw(g, vid);
    }
    _geoRefill(vid);
  }
  function _thumbProcess(vid) {
    const node = _thumbNode(vid);
    if (!node) return Promise.resolve();
    const mode = node.dataset ? node.dataset.thumbMode : "cacheOnly";
    const imagesOk = (typeof Store !== "undefined" && Store.images);

    if (mode === "cacheOnly") {
      if (!imagesOk) return Promise.resolve();
      return Promise.resolve(Store.images.load(vid)).then((blob) => { if (blob) _thumbShowBlob(vid, blob); }).catch(() => {});
    }

    const thumbWork = (imagesOk ? Promise.resolve(Store.images.load(vid)).catch(() => null) : Promise.resolve(null))
      .then((blob) => {
        if (blob) { _thumbShowBlob(vid, blob); return; }
        if (typeof MetadataService === "undefined" || !MetadataService.ensureThumb) { _thumbShowUrl(vid); return; }
        return Promise.resolve(MetadataService.ensureThumb(vid)).then((b) => {
          if (b) _thumbShowBlob(vid, b); else _thumbShowUrl(vid);
        }, () => { _thumbShowUrl(vid); });
      });
    const list = (node.dataset && node.dataset.list) ? node.dataset.list : null;
    const metaWork = (typeof MetadataService !== "undefined" && MetadataService.ensure)
      ? Promise.resolve(MetadataService.ensure(vid, ["title", "geo"], Date.now(), { list: list })).then((m) => _thumbDecorateMeta(vid, m)).catch(() => {})
      : Promise.resolve();
    return Promise.all([thumbWork, metaWork]);
  }

  function _observeThumb(img) {
    if (!refs.queueBody) return;
    const st = _thumbObserver(refs.queueBody);
    if (st && st.io) st.io.observe(img); else if (img.dataset && img.dataset.thumbMode === "fetch") {
      _thumbShowUrlImmediate(img);
    }
  }
  function _thumbShowUrlImmediate(img) {
    const url = img.dataset ? img.dataset.url : null;
    if (url) img.setAttribute("src", url);
  }

  // A click on the picture is a clear wish for this one song, so here cacheOnly does not count.
  function _previewFetch(vid, thumbImg, rowEl) {
    if (typeof MetadataService === "undefined" || !thumbImg) return;
    const imagesOk = (typeof Store !== "undefined" && Store.images);
    const showBlob = (blob) => {
      _thumbCacheBlob(vid, blob);
      const u = _thumbUrl(vid);
      if (u && thumbImg.getAttribute("src") !== u) thumbImg.setAttribute("src", u);
    };
    const showUrl = () => { const url = thumbImg.dataset ? thumbImg.dataset.url : null; if (url && thumbImg.getAttribute("src") !== url) thumbImg.setAttribute("src", url); };
    (imagesOk ? Promise.resolve(Store.images.load(vid)).catch(() => null) : Promise.resolve(null)).then((blob) => {
      if (blob) { showBlob(blob); return; }
      if (!MetadataService.ensureThumb) { showUrl(); return; }
      return Promise.resolve(MetadataService.ensureThumb(vid)).then((b) => { if (b) showBlob(b); else showUrl(); }, () => showUrl());
    }).catch(() => {});
    if (MetadataService.ensure && rowEl) {
      Promise.resolve(MetadataService.ensure(vid, ["title"], Date.now())).then((m) => {
        if (!m) return;
        if (m.title) { const t = rowEl.querySelector(".sr-title"); if (t) { t.textContent = m.title; t.title = m.title; } }
        if (typeof m.durationSec === "number") { const d = rowEl.querySelector(".sr-dur"); if (d) d.textContent = _fmtDur(m.durationSec); }
      }).catch(() => {});
    }
  }

  // --- Block-516  The song row
  // The picture is the button for the preview. list says which list this is: only those rows look up where a song is
  // blocked. geo draws the globe. Every row is exactly SONG_ROW_H high: 48 pixels, chosen by the owner. Long lists count
  // with it, and .song-row in index.html holds the same number. So always change both, or scrolling jumps.
  const SONG_ROW_H = 48;
  function _fmtDur(sec) {
    if (typeof sec !== "number" || !isFinite(sec) || sec <= 0) return "";
    const s = Math.round(sec), m = Math.floor(s / 60), r = s % 60;
    return m + ":" + (r < 10 ? "0" : "") + r;
  }
  function songRow(songKey, opts) {
    opts = opts || {};
    // History and the playing song are cacheOnly on purpose: old songs of other people must not make this device ask
    // a music service. Their globe shows when the answer is already here.
    const mode = opts.thumbMode === "fetch" ? "fetch" : "cacheOnly";
    const row = H.el("div", { class: "song-row" });
    row.dataset.vid = songKey;

    const thumb = H.el("img", { class: "thumb", alt: "" });
    thumb.dataset.vid = songKey;
    thumb.dataset.thumbMode = mode;
    if (mode === "fetch" && typeof opts.list === "string" && opts.list) thumb.dataset.list = opts.list;
    const fb = (typeof MetadataService !== "undefined") ? MetadataService.thumbUrl(songKey) : null;
    if (fb) thumb.dataset.url = fb;
    thumb.addEventListener("load", () => { if (thumb.getAttribute("src")) { thumb.classList.add("loaded"); _thumbSeen.add(songKey); } });
    // Rows are built again all the time. So show at once what we have, or every change is a flash.
    const _cachedUrl = _thumbBlobs.has(songKey) ? _thumbUrl(songKey) : null;
    if (_cachedUrl) {
      thumb.classList.add("instant", "loaded");
      thumb.setAttribute("src", _cachedUrl);
      _thumbSeen.add(songKey);
    } else if (mode === "fetch" && fb && _thumbSeen.has(songKey)) {
      thumb.classList.add("instant", "loaded");
      thumb.setAttribute("src", fb);
    }
    const slot = H.el("span", { class: "thumb-slot", title: "Preview this song" }, [
      thumb, H.el("span", { class: "thumb-play", text: "\u25B6", "aria-hidden": "true" }),
    ]);
    slot.setAttribute("role", "button");
    slot.setAttribute("tabindex", "0");
    slot.setAttribute("aria-label", "Preview this song");
    try { const svc = (typeof Songs !== "undefined" && Songs.serviceOf) ? Songs.serviceOf(songKey) : null; if (svc) slot.dataset.service = svc; } catch (e) {}
    const _openFromSlot = () => {
      _previewFetch(songKey, thumb, row);
      _openPreview(songKey, slot.closest ? slot.closest(".column") : null);
    };
    slot.onclick = _openFromSlot;
    slot.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); _openFromSlot(); } };
    row.appendChild(slot);
    _observeThumb(thumb);

    const held = (typeof Store !== "undefined" && Store.meta && Store.meta.peek) ? Store.meta.peek(songKey) : null;
    // peek reads memory without waiting. The rest is read below, only when it is missing.
    const heldTitle = (held && typeof held.title === "string" && held.title) ? held.title : null;
    const shown = heldTitle || Songs.shownAs(songKey);
    const titleEl = H.el("div", { class: "sr-title", text: shown });
    titleEl.title = shown;
    const durEl = H.el("span", { class: "sr-dur" });
    if (held && typeof held.durationSec === "number") durEl.textContent = _fmtDur(held.durationSec);
    const geoEl = H.el("span", { class: "sr-geo" });
    if (opts.geo === true) { geoEl.dataset.geo = "1"; _geoDraw(geoEl, songKey); }
    const subKids = [geoEl, durEl];
    if (opts.sub) subKids.push(H.el("span", { class: "sr-when", text: opts.sub }));
    const subEl = H.el("div", { class: "sr-sub" }, subKids);
    const main = H.el("div", { class: "sr-main" }, [titleEl, subEl]);
    if (opts.pos != null) row.appendChild(H.el("span", { class: "sr-pos", text: String(opts.pos) }));
    row.appendChild(main);

    if (!heldTitle && typeof MetadataService !== "undefined" && MetadataService.get) {
      Promise.resolve(MetadataService.get(songKey)).then((m) => {
        if (!m) return;
        if (m.title) { titleEl.textContent = m.title; titleEl.title = m.title; }
        if (typeof m.durationSec === "number") durEl.textContent = _fmtDur(m.durationSec);
        if (opts.geo === true) _geoDraw(geoEl, songKey);
      }).catch(() => {});
    }

    const acts = [];
    if (opts.actions && opts.actions.length) for (const a of opts.actions) acts.push(a);
    row.appendChild(H.el("span", { class: "uq-actions" }, acts));
    return row;
  }

  // --- Block-517  The globe and Region Blocks
  // Grey: blocked somewhere, but for nobody here. Red: for someone here, or the song cannot play outside its service
  // at all. This only reads saved answers, and the countries that people gave with REP.
  const GEO_NS = "http://www.w3.org/2000/svg";
  const RB_MAX_H = 480;
  let _geoMenu = null;   // the open window: { overlay, el, icon, vid, column, frame, onKey, onResize }
  let _geoSig = null;
  let _geoAZ = null;
  function _geoCountries() {
    try { return (typeof Rep !== "undefined" && Rep.countries) ? (Rep.countries() || {}) : {}; } catch (e) { return {}; }
  }
  function _geoHeld(vid) {
    try { return (typeof MetadataService !== "undefined" && MetadataService.heldGeo) ? MetadataService.heldGeo(vid) : null; } catch (e) { return null; }
  }
  // The one answer for the globe, the map and the lists. Never work it out again somewhere else.
  function _geoView(vid) {
    const geo = _geoHeld(vid);
    try { return Countries.blockedView(geo, _geoCountries()); } catch (e) { return { tone: null, people: [], kind: null, codes: [], limited: false, blocked: [], embeddable: null }; }
  }
  function _geoService(vid) {
    try { const sh = Songs.serviceOf(vid); const r = Songs.services().find((y) => y.short === sh); return r ? r.name : ""; } catch (e) { return ""; }
  }
  function _geoTitle(v, vid) {
    if (v.tone === "grey") return "Blocked in some countries — nobody here";
    return v.people.length ? "Blocked for someone here" : "Not allowed outside " + _geoService(vid);
  }
  function _globe() {
    const svg = document.createElementNS(GEO_NS, "svg");
    const at = (n, o) => { for (const k of Object.keys(o)) n.setAttribute(k, o[k]); return n; };
    at(svg, { class: "geo-ico", viewBox: "0 0 16 16", "aria-hidden": "true", focusable: "false", fill: "none", stroke: "currentColor", "stroke-width": "1.5" });
    svg.appendChild(at(document.createElementNS(GEO_NS, "circle"), { cx: "8", cy: "8", r: "6.75" }));
    svg.appendChild(at(document.createElementNS(GEO_NS, "ellipse"), { cx: "8", cy: "8", rx: "2.9", ry: "6.75" }));
    svg.appendChild(at(document.createElementNS(GEO_NS, "path"), { d: "M1.25 8h13.5" }));
    return svg;
  }
  function _geoDraw(el, vid) {
    if (!el) return;
    const v = _geoView(vid);
    const open = !!(_geoMenu && _geoMenu.icon === el);
    if (!v.tone) {
      if (open) _geoClose();
      el.className = "sr-geo";
      for (const a of ["role", "tabindex", "aria-haspopup", "aria-expanded", "title", "aria-label"]) el.removeAttribute(a);
      el.onclick = null; el.onkeydown = null;
      if (el.replaceChildren) el.replaceChildren(); else H.clear(el);
      return;
    }
    el.className = "sr-geo geo-on geo-" + v.tone + (open ? " geo-open" : "");
    const t = _geoTitle(v, vid);
    el.setAttribute("role", "button");
    el.setAttribute("tabindex", "0");
    el.setAttribute("aria-haspopup", "dialog");
    el.setAttribute("aria-expanded", open ? "true" : "false");
    el.setAttribute("title", t);
    el.setAttribute("aria-label", t);
    if (!el.querySelector(".geo-ico")) el.appendChild(_globe());
    el.onclick = (e) => { if (e && e.stopPropagation) e.stopPropagation(); if (_geoMenu && _geoMenu.icon === el) _geoClose(); else _geoOpen(el, vid); };
    el.onkeydown = (e) => { if (e && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); el.onclick(e); } };
  }
  // This also comes when only the REP numbers changed, so first look if a country did.
  function geoChanged() {
    const cc = _geoCountries();
    const sig = Object.keys(cc).sort().map((u) => u + "=" + cc[u]).join(",");
    if (sig === _geoSig) return;
    _geoSig = sig;
    const root = refs.queueBody;
    if (root && root.querySelectorAll) {
      for (const g of Array.prototype.slice.call(root.querySelectorAll(".sr-geo[data-geo]"))) {
        const row = g.closest ? g.closest(".song-row") : null;
        const vid = row && row.dataset ? row.dataset.vid : null;
        if (vid) _geoDraw(g, vid);
      }
    }
    if (_geoMenu) _geoRefill(_geoMenu.vid);
  }
  function _geoCountryName(code) { const c = Countries.byCode(code); return c ? c.name : code; }
  function _geoSorted() {
    if (_geoAZ) return _geoAZ;
    const rows = Countries.codes().map((c) => ({ code: c, name: _geoCountryName(c), key: Countries.fold(_geoCountryName(c)) }));
    rows.sort((a, b) => (a.key < b.key ? -1 : (a.key > b.key ? 1 : (a.name < b.name ? -1 : (a.name > b.name ? 1 : 0)))));
    _geoAZ = rows;
    return rows;
  }
  function _geoSongTitle(vid) {
    let held = null;
    try { held = (typeof Store !== "undefined" && Store.meta && Store.meta.peek) ? Store.meta.peek(vid) : null; } catch (e) { held = null; }
    return (held && typeof held.title === "string" && held.title) ? held.title : Songs.shownAs(vid);
  }
  function _geoChecked(geo, vid) {
    let ago = "";
    try { ago = (geo && typeof Panels !== "undefined" && Panels._fmtAgo) ? Panels._fmtAgo(geo.checkedAt, Date.now()) : ""; } catch (e) { ago = ""; }
    if (!ago) return "";
    let src = "";
    try { const sh = Songs.serviceOf(vid); const s = Songs.regionSources().find((x) => x.short === sh && x.id === geo.source); src = s ? s.name : ""; } catch (e) { src = ""; }
    return " · checked " + ago + (src ? " (" + src + ")" : "");
  }
  function _geoFill(el, vid) {
    const v = _geoView(vid), geo = _geoHeld(vid), svc = _geoService(vid);
    const n = v.people.length, everyone = v.embeddable === false;
    const whoIn = {};
    for (const p of v.people) (whoIn[p.code] = whoIn[p.code] || []).push(H.shortName(p.user));
    const kicker = H.el("div", { class: "rb-kicker" }, [H.el("b", { text: "Region Blocks" }), _geoChecked(geo, vid)]);
    const song = H.el("div", { class: "rb-song", text: _geoSongTitle(vid) });
    const x = H.el("button", { class: "preview-x", text: "✕", "aria-label": "Close", onclick: _geoClose });
    const top = H.el("div", { class: "rb-top" }, [H.el("div", { class: "rb-titles" }, [kicker, song]), x]);
    const head = H.el("div", { class: "rb-head" + ((n || everyone) ? " rb-bad" : ""),
      text: everyone ? "Blocked for everyone here" : (n ? "Blocked for " + n + (n === 1 ? " person here" : " people here") : "Not blocked for anyone here") });
    // A click on a name closes this window first, then opens the card.
    const people = H.el("div", { class: "rb-people" });
    if (n) {
      for (const p of v.people) {
        const name = H.el("span", { text: H.shortName(p.user) });
        name.style.color = H.rankColor(H._rosterLevel(p.user));
        if (typeof Roster !== "undefined" && Roster._wireCardTrigger) {
          Roster._wireCardTrigger(name, p.user);
          const card = name.onclick;
          name.onclick = () => { _geoClose(); if (typeof card === "function") card(); };
        }
        people.appendChild(H.el("div", { class: "rb-person" }, [name, H.el("span", { class: "rb-dot", text: "·" }),
          H.el("span", { text: _geoCountryName(p.code) + " (" + p.code + ")" })]));
      }
    } else people.appendChild(H.el("div", { class: "rb-none", text: "Nobody here is in a blocked country." }));
    const legend = H.el("div", { class: "rb-legend" }, [["ok", "Allowed"], ["bad", "Blocked"], ["none", "No data"], ["here", "Someone here"]]
      .map((k) => H.el("span", null, [H.el("i", { class: "rb-key " + k[0] }), k[1]])));
    const sites = H.el("div", { class: "rb-sites" + (everyone ? " rb-bad" : ""),
      text: everyone ? "Not allowed outside " + svc + ", so it can’t play in this app"
        : (v.embeddable === true ? "Allowed outside " + svc : "Outside " + svc + ": not known (this source doesn’t say)") });
    const bad = {};
    for (const c of v.blocked) bad[c] = true;
    const allowed = [], blocked = [];
    if (everyone) blocked.push(H.el("div", { class: "pin", text: "Outside " + svc }));
    for (const r of _geoSorted()) {
      const label = r.name + " (" + r.code + ")";
      if (!bad[r.code]) allowed.push(H.el("div", { text: label }));
      else if (whoIn[r.code]) blocked.push(H.el("div", { class: "here", text: label + " · " + whoIn[r.code].join(", ") }));
      else blocked.push(H.el("div", { text: label }));
    }
    const col = (cls, word, rows) => H.el("div", { class: "rb-col" }, [H.el("div", { class: "rb-col-h " + cls, text: word + " · " + rows.length }),
      H.el("div", { class: "rb-box" }, rows)]);
    const lists = H.el("div", { class: "rb-lists" }, [col("ok", "Allowed", allowed), col("bad", "Blocked", blocked)]);
    el.replaceChildren(top, head, people, _geoMap(bad, whoIn), legend, sites, lists);
  }
  function _geoMap(bad, whoIn) {
    const map = H.el("div", { class: "rb-map" }), tip = H.el("div", { class: "rb-tip" });
    const svg = document.createElementNS(GEO_NS, "svg");
    svg.setAttribute("viewBox", "0 0 " + WorldMap.W + " " + WorldMap.H);
    svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "World map: green where this song is allowed, red where it is blocked, grey where nothing is known");
    const shapes = WorldMap.paths(), rings = [];
    shapes.forEach((s, i) => {
      const p = document.createElementNS(GEO_NS, "path");
      p.setAttribute("d", s.d);
      p.setAttribute("data-i", String(i));
      s.tone = !s.code ? "none" : (bad[s.code] ? "bad" : "ok");
      s.here = !!(s.code && whoIn[s.code]);
      p.setAttribute("class", s.tone + (s.here ? " here" : ""));
      if (s.here) rings.push(p); else svg.appendChild(p);
    });
    for (const p of rings) svg.appendChild(p);
    let hovered = null;
    const hide = () => { tip.style.display = "none"; if (hovered) hovered.classList.remove("hover"); hovered = null; };
    const show = (e) => {
      const t = e && e.target;
      const i = (t && t.getAttribute) ? t.getAttribute("data-i") : null;
      const s = (i !== null) ? shapes[Number(i)] : null;
      if (!s) { hide(); return; }
      if (hovered !== t) { if (hovered) hovered.classList.remove("hover"); hovered = t; t.classList.add("hover"); svg.appendChild(t); }
      const kids = [H.el("b", { text: s.code ? _geoCountryName(s.code) : (s.name || "") }),
        H.el("div", { class: s.tone, text: s.tone === "none" ? "No data for this country" : (s.tone === "bad" ? "Blocked" : "Allowed") })];
      if (s.here) kids.push(H.el("div", { class: "who", text: "Blocked for " + whoIn[s.code].join(", ") }));
      tip.replaceChildren(...kids);
      tip.style.display = "block";
      const r = map.getBoundingClientRect();
      const mx = e.clientX - r.left, my = e.clientY - r.top;
      tip.style.left = Math.max(4, Math.min(mx + 12, r.width - 174)) + "px";
      tip.style.top = (my > r.height * 0.55 ? Math.max(4, my - 64) : my + 14) + "px";
    };
    svg.addEventListener("mousemove", show);
    svg.addEventListener("click", show);
    map.addEventListener("mouseleave", hide);
    map.appendChild(svg); map.appendChild(tip);
    return map;
  }
  function _geoPlace() {
    const m = _geoMenu;
    if (!m) return;
    const a = _columnArea(m.column);
    const w = Math.max(0, Math.round(a.width - 2 * PV_EDGE)), h = Math.max(0, Math.round(Math.min(RB_MAX_H, a.height - 2 * PV_EDGE)));
    m.el.style.width = w + "px";
    m.el.style.height = h + "px";
    m.el.style.left = Math.round(a.left + (a.width - w) / 2) + "px";
    m.el.style.top = Math.round(a.top + (a.height - h) / 2) + "px";
    m.el.classList.remove("rb-scrolls");
    if (m.el.scrollHeight > m.el.clientHeight + 1) m.el.classList.add("rb-scrolls");
  }
  function _geoOpen(icon, vid) {
    _geoClose();
    const v = _geoView(vid);
    if (!v.tone) return;
    const el = H.el("div", { class: "preview-card rb-card", role: "dialog", "aria-label": "Region Blocks" });
    _geoMenu = { overlay: _backdrop(el, _geoClose), el: el, icon: icon, vid: vid, column: icon.closest ? icon.closest(".column") : null,
      frame: null, onKey: null, onResize: null };
    _geoFill(el, vid);
    document.body.appendChild(_geoMenu.overlay);
    icon.classList.add("geo-open");
    icon.setAttribute("aria-expanded", "true");
    const onKey = (e) => {
      if (!_geoMenu || !e || e.key !== "Escape") return;
      const icon = _geoMenu.icon;
      _geoClose();
      try { icon.focus(); } catch (x) {}
    };
    _geoMenu.onKey = onKey;
    _geoMenu.onResize = () => _geoPlace();
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", _geoMenu.onResize);
    _geoPlace();
    const m = _geoMenu;
    // Was the list built again? Then the globe is gone, and this window closes.
    const watch = () => {
      m.frame = null;
      if (_geoMenu !== m) return;
      if (icon.isConnected === false) { _geoClose(); return; }
      if (typeof requestAnimationFrame === "function") m.frame = requestAnimationFrame(watch);
    };
    if (typeof requestAnimationFrame === "function") m.frame = requestAnimationFrame(watch);
  }
  function _geoRefill(vid) {
    if (!_geoMenu || _geoMenu.vid !== vid) return;
    const v = _geoView(vid);
    if (!v.tone) { _geoClose(); return; }
    _geoFill(_geoMenu.el, vid);
    _geoPlace();
  }
  function _geoClose() {
    const m = _geoMenu;
    if (!m) return;
    _geoMenu = null;
    if (m.frame !== null && typeof cancelAnimationFrame === "function") { try { cancelAnimationFrame(m.frame); } catch (e) {} }
    if (m.onKey) document.removeEventListener("keydown", m.onKey);
    if (m.onResize) window.removeEventListener("resize", m.onResize);
    try { m.overlay.remove(); } catch (e) {}
    try { m.icon.classList.remove("geo-open"); m.icon.setAttribute("aria-expanded", "false"); } catch (e) {}
  }
  function regionBlocksOpen() { return !!_geoMenu; }

  // --- Block-518  A card over its column
  // For the preview and Region Blocks. The dark layer catches every click beside the card and closes it.
  const PV_EDGE = 14;
  function _columnArea(col) {
    const r = col ? col.getBoundingClientRect() : null;
    const vw = window.innerWidth || document.documentElement.clientWidth;
    const vh = window.innerHeight || document.documentElement.clientHeight;
    return (r && r.width > 40 && r.height > 40)
      ? { left: r.left, top: r.top, width: r.width, height: r.height }
      : { left: 0, top: 0, width: vw, height: vh };
  }
  function _backdrop(card, close) {
    const overlay = H.el("div", { class: "preview-overlay" }, [card]);
    // Drag the time bar and let go outside the card: for the browser that is a click outside too. So the press must
    // have started there as well.
    let pressedOutside = false;
    overlay.addEventListener("pointerdown", (e) => { pressedOutside = !!e && e.target === overlay; });
    overlay.addEventListener("click", (e) => {
      const outside = !!e && e.target === overlay && pressedOutside;
      pressedOutside = false;
      if (!outside) return;
      if (e.preventDefault) e.preventDefault();
      if (e.stopPropagation) e.stopPropagation();
      close();
    });
    return overlay;
  }

  // --- Block-519  Preview: its own controls
  // All of this belongs to one opening, _pv. Everything that comes later first checks that it is still the same one,
  // or an old preview moves or mutes the next.
  const PV_NO_LENGTH = "\u2013:\u2013\u2013";
  const PV_DEFAULT_VOLUME = 50;
  const PV_PAUSE = "\u275A\u275A", PV_PLAY = "\u25B6";
  const PV_SEEK_SETTLE_S = 1.5, PV_SEEK_HOLD_MS = 2000;
  const PV_VOLUME_POLL_MS = 400, PV_RELOAD_VOLUME_MS = 1000;
  const PV_RELOAD_TITLE = H.RELOAD_TITLE();
  function _pvRemembered() {
    let v = null, m = false;
    try { v = ChatPrefs.previewVolume(); m = ChatPrefs.previewMuted(); } catch (e) {}
    return { level: (typeof v === "number") ? v : PV_DEFAULT_VOLUME, muted: m === true };
  }
  function _pvApplyVolume(pv) {
    if (!pv) return;
    const muted = pv.muted || pv.level === 0;
    try {
      pv.player.setVolume(pv.level);
      if (muted) pv.player.mute(); else pv.player.unmute();
      pv.pushed = { level: pv.level, muted: muted };
    } catch (e) {}
    pv.muteBtn.textContent = muted ? "\uD83D\uDD07" : "\uD83D\uDD0A";
    if (parseInt(pv.vol.value, 10) !== pv.level) pv.vol.value = String(pv.level);
  }
  function _pvRemember(pv) {
    try { ChatPrefs.setPreviewMuted(pv.muted); if (pv.levelChosen) ChatPrefs.setPreviewVolume(pv.level); } catch (e) {}
  }
  // Someone can also change the volume inside the video, so look at it now and then.
  function _pvPollVolume(pv) {
    if (!pv || pv !== _pv || !pv.pushed) return;
    let lvl, muted;
    try { lvl = pv.player.volume(); muted = pv.player.muted(); } catch (e) { return; }
    if (typeof lvl !== "number") return;
    if (Math.abs(lvl - pv.pushed.level) > 1 || !!muted !== pv.pushed.muted) {
      pv.level = Math.round(lvl); pv.muted = !!muted; pv.levelChosen = true;
      pv.pushed = { level: pv.level, muted: pv.muted || pv.level === 0 };
      pv.muteBtn.textContent = (pv.muted || pv.level === 0) ? "\uD83D\uDD07" : "\uD83D\uDD0A";
      pv.vol.value = String(pv.level);
      _pvRemember(pv);
    }
  }
  function _pvDraw(pv, t, d) {
    const len = (typeof d === "number" && isFinite(d) && d > 0) ? d : 0;
    const at = Math.max(0, Math.min(len || 0, (typeof t === "number" && isFinite(t)) ? t : 0));
    pv.len = len;
    const ts = Math.floor(at), ds = Math.floor(len);
    if (ts !== pv.shownT || ds !== pv.shownD) {
      pv.shownT = ts;
      if (ds !== pv.shownD) { pv.shownD = ds; pv.bar.classList.toggle("pv-ready", len > 0); }
      pv.times.textContent = H.fmt(at) + " / " + (len > 0 ? H.fmt(len) : PV_NO_LENGTH);
    }
    const pct = len > 0 ? Math.round((at / len) * 1000) / 10 : 0;
    if (pct !== pv.shownP) { pv.shownP = pct; pv.fill.style.width = pct + "%"; pv.knob.style.left = pct + "%"; }
  }
  function _pvTick() {
    const pv = _pv;
    if (!pv) return;
    pv.raf = requestAnimationFrame(_pvTick);
    _pvDrawPlay(pv);
    if (pv.drag) return;
    let t = 0, d = 0;
    try { t = pv.player.time(); d = pv.player.length(); } catch (e) {}
    // After a jump the player still tells the old time for a moment. Wait, or the knob jumps back.
    if (pv.pending) {
      if (Math.abs((t || 0) - pv.pending.t) <= PV_SEEK_SETTLE_S || Date.now() - pv.pending.at > PV_SEEK_HOLD_MS) pv.pending = null;
      else t = pv.pending.t;
    }
    _pvDraw(pv, t, d);
  }
  function _pvPlayState(pv) {
    if (!pv.ready || !pv.player) return "loading";
    let st = null;
    try { st = pv.player.state(); } catch (e) { return "loading"; }
    return (st === "playing" || st === "buffering") ? "playing" : (st === "ended" ? "ended" : "paused");
  }
  function _pvDrawPlay(pv) {
    const st = _pvPlayState(pv);
    if (st === pv.shownPlay) return;
    pv.shownPlay = st;
    const playing = (st === "playing" || st === "loading");
    pv.playBtn.textContent = playing ? PV_PAUSE : PV_PLAY;
    pv.playBtn.disabled = (st === "loading");
    pv.playBtn.setAttribute("aria-label", playing ? "Pause the preview" : "Play the preview");
    pv.playBtn.setAttribute("title", playing ? "Pause" : (st === "ended" ? "Play again from the start" : "Play"));
  }
  function _pvPlayPress(pv) {
    if (pv !== _pv || !pv.player || !pv.ready) return;
    const st = _pvPlayState(pv);
    try {
      if (st === "playing") pv.player.pause();
      else { if (st === "ended") pv.player.seek(0); pv.player.play(); }
    } catch (e) { return; }
    _pvDrawPlay(pv);
  }
  function _pvTimeAt(pv, clientX) {
    const r = pv.bar.getBoundingClientRect();
    const f = r.width > 0 ? Math.max(0, Math.min(1, (clientX - r.left) / r.width)) : 0;
    return f * pv.len;
  }
  function _pvBuild(songKey) {
    const rem = _pvRemembered();
    const pv = { songKey: songKey, player: null, mount: null, level: rem.level, muted: rem.muted, levelChosen: false,
      len: 0, shownT: null, shownD: null, shownP: null, shownPlay: null, ready: false, raf: null, drag: false, dragT: 0, pending: null, poll: null, pushed: null };
    pv.fill = H.el("div", { class: "preview-fill" });
    pv.knob = H.el("div", { class: "preview-knob" });
    pv.bar = H.el("div", { class: "preview-bar", title: "Click or drag to move the song" }, [H.el("div", { class: "preview-track" }, [pv.fill]), pv.knob]);
    pv.timeline = H.el("div", { class: "preview-timeline" }, [pv.bar]);
    pv.times = H.el("span", { class: "preview-time pv-times", text: H.fmt(0) + " / " + PV_NO_LENGTH });
    pv.playBtn = H.el("button", { class: "reset-btn pv-play", text: PV_PAUSE });
    pv.playBtn.disabled = true;
    pv.muteBtn = H.el("button", { class: "mute-btn pv-mute", text: (rem.muted || rem.level === 0) ? "\uD83D\uDD07" : "\uD83D\uDD0A", title: "Mute the preview" });
    pv.vol = H.el("input", { class: "volume-slider pv-vol", type: "range", min: "0", max: "100", value: String(rem.level), "aria-label": "The preview's volume" });
    pv.reloadBtn = H.el("button", { class: "reset-btn pv-reload", text: "\u21BB", title: PV_RELOAD_TITLE, "aria-label": PV_RELOAD_TITLE });
    pv.controls = H.el("div", { class: "preview-controls" }, [pv.playBtn, pv.muteBtn, pv.vol, pv.times, pv.reloadBtn]);
    pv.playBtn.onclick = () => _pvPlayPress(pv);
    pv.muteBtn.onclick = () => { pv.muted = !pv.muted; _pvApplyVolume(pv); _pvRemember(pv); };
    pv.vol.oninput = () => { pv.level = parseInt(pv.vol.value, 10) || 0; if (pv.level > 0) pv.muted = false; pv.levelChosen = true; _pvApplyVolume(pv); _pvRemember(pv); };
    H.holdButton(pv.reloadBtn, () => _pvReload(pv), () => _pvRebuild(pv));
    pv.onMove = (e) => { if (!pv.drag) return; pv.dragT = _pvTimeAt(pv, e.clientX); _pvDraw(pv, pv.dragT, pv.len); };
    pv.onUp = (e) => {
      if (!pv.drag) return;
      pv.drag = false;
      document.removeEventListener("pointermove", pv.onMove);
      document.removeEventListener("pointerup", pv.onUp);
      document.removeEventListener("pointercancel", pv.onCancel);
      if (e && typeof e.clientX === "number") pv.dragT = _pvTimeAt(pv, e.clientX);
      if (pv !== _pv) return;
      try { pv.player.seek(pv.dragT); } catch (e2) { return; }
      pv.pending = { t: pv.dragT, at: Date.now() };
      _pvDraw(pv, pv.dragT, pv.len);
    };
    // On a phone the browser can take over a drag to scroll. Without this the bar stays stuck, and the next tap moves
    // the song.
    pv.onCancel = () => {
      if (!pv.drag) return;
      pv.drag = false;
      document.removeEventListener("pointermove", pv.onMove);
      document.removeEventListener("pointerup", pv.onUp);
      document.removeEventListener("pointercancel", pv.onCancel);
    };
    pv.bar.onpointerdown = (e) => {
      if (!(pv.len > 0) || pv !== _pv) return;
      if (e.preventDefault) e.preventDefault();
      pv.drag = true;
      pv.dragT = _pvTimeAt(pv, e.clientX);
      _pvDraw(pv, pv.dragT, pv.len);
      document.addEventListener("pointermove", pv.onMove);
      document.addEventListener("pointerup", pv.onUp);
      document.addEventListener("pointercancel", pv.onCancel);
    };
    return pv;
  }

  // --- Block-520  Preview: open, reload, place, close
  // Tap the reload button: the song again, from the same point. Hold it: a new player. The preview is only for you.
  // It sends nothing, and never calls Playback.notifyEnded or setDuration: those decide the song for the whole room.
  // History:  History-017  The preview keeps YouTube's own bar
  function _pvPoint(pv) {
    let t = 0, d = 0;
    try { t = pv.player.time() || 0; d = pv.player.length() || 0; } catch (e) {}
    if (_pvPlayState(pv) === "ended" || (d > 0 && t >= d - 1)) return 0;
    return Math.max(0, t);
  }
  function _pvReload(pv) {
    if (pv !== _pv || !pv.player) return;
    try { pv.player.load(pv.songKey, _pvPoint(pv)); } catch (e) { return; }
    setTimeout(() => { if (pv === _pv) _pvApplyVolume(pv); }, PV_RELOAD_VOLUME_MS);
  }
  function _pvRebuild(pv) {
    if (pv !== _pv || !pv.mount) return;
    const at = pv.player ? _pvPoint(pv) : 0;
    const old = pv.player;
    pv.player = null; _previewPlayer = null; pv.ready = false;
    try { if (old) old.destroy(); } catch (e) {}
    try { pv.mount.replaceChildren(); } catch (e) {}
    _pvMake(pv, at);
    Logger.info("Player: rebuilt by hand (the song preview)");
  }
  function _pvMake(pv, at) {
    let bp = null;
    try {
      bp = SongPlayer.make(pv.mount, { song: pv.songKey, preview: true, startMuted: false }, {
        ready: () => {
          if (pv !== _pv || pv.player !== bp) return;
          pv.ready = true; _pvApplyVolume(pv);
          try { if (at > 0) bp.load(pv.songKey, at); else bp.play(); } catch (e) {}
        },
        state: (w) => { if (pv.player === bp && w === "playing") _previewRecordMeta(pv.songKey); },
      });
    } catch (e) { bp = null; }
    pv.player = bp;
    _previewPlayer = bp;
  }
  function _pvTeardown() {
    const pv = _pv;
    _pv = null;
    if (!pv) return;
    if (pv.raf !== null && typeof cancelAnimationFrame === "function") { try { cancelAnimationFrame(pv.raf); } catch (e) {} }
    if (pv.poll) clearInterval(pv.poll);
    pv.drag = false;
    document.removeEventListener("pointermove", pv.onMove);
    document.removeEventListener("pointerup", pv.onUp);
    document.removeEventListener("pointercancel", pv.onCancel);
  }
  // Title and length only go to the store of this device, never to Playback.
  function _previewRecordMeta(songKey) {
    if (!_previewPlayer) return;
    let title = null, dur = null;
    try { const tt = _previewPlayer.title(); if (tt) title = tt; } catch (e) {}
    try { const d = _previewPlayer.length(); if (typeof d === "number" && isFinite(d) && d > 0) dur = Math.round(d); } catch (e) {}
    if (typeof MetadataService !== "undefined" && MetadataService.recordMeta && (title || dur)) {
      const fields = {};
      if (title) fields.title = title;
      if (dur) fields.durationSec = dur;
      Promise.resolve(MetadataService.recordMeta(songKey, fields))
        .then(() => { Player._applyMetaToRows(songKey, title, dur); })
        .catch(() => {});
    }
    if (typeof MetadataService !== "undefined" && MetadataService.ensureThumb) {
      Promise.resolve(MetadataService.ensureThumb(songKey)).catch(() => {});
    }
  }
  function _openPreview(songKey, columnEl) {
    if (_previewActive || !songKey) return;
    if (!SongPlayer.plays(songKey)) return;
    if (!SongPlayer.available(songKey)) return;
    _previewActive = true;
    _previewColumn = (columnEl && columnEl.getBoundingClientRect) ? columnEl : null;
    try { if (Player.instance() && Player.isReady()) Player.instance().pause(); } catch (e) {}

    const mount   = H.el("div", { id: "preview-player" });
    const closeBtn = H.el("button", { class: "preview-x", text: "\u2715", "aria-label": "Close preview", onclick: _closePreview });
    const pv = _pvBuild(songKey);
    pv.frame = H.el("div", { class: "preview-frame" }, [mount]);
    const card = H.el("div", { class: "preview-card" }, [closeBtn, pv.frame, pv.timeline, pv.controls]);
    _pv = pv;
    _previewOverlay = _backdrop(card, _closePreview);
    // Not inside the main screen: a style rule there would put the card back in the page.
    document.body.appendChild(_previewOverlay);
    _positionPreview();

    _previewKeyHandler = (e) => { if (e.key === "Escape") _closePreview(); };
    document.addEventListener("keydown", _previewKeyHandler);
    _previewResizeHandler = () => _positionPreview();
    window.addEventListener("resize", _previewResizeHandler);

    pv.mount = mount;
    _pvMake(pv, 0);
    if (pv.player) {
      if (typeof requestAnimationFrame === "function") pv.raf = requestAnimationFrame(_pvTick);
      pv.poll = setInterval(() => _pvPollVolume(pv), PV_VOLUME_POLL_MS);
    }
  }
  function _positionPreview() {
    if (!_previewOverlay) return;
    const card = _previewOverlay.querySelector(".preview-card");
    const frame = _previewOverlay.querySelector(".preview-frame");
    if (!card || !frame) return;
    const area = _columnArea(_previewColumn);
    const gap = PV_EDGE;
    const st = getComputedStyle(card);
    const px = (v) => parseFloat(v) || 0;
    const addW = px(st.paddingLeft) + px(st.paddingRight) + px(st.borderLeftWidth) + px(st.borderRightWidth);
    const availW = Math.max(80, area.width - 2 * gap - addW);
    // First a known height, to see how much room the bar and the buttons take. Then the biggest video that fits with
    // them.
    frame.style.width = Math.round(availW) + "px"; frame.style.height = "90px";
    card.style.width = Math.round(availW + addW) + "px";
    const addH = Math.max(0, card.getBoundingClientRect().height - frame.getBoundingClientRect().height);
    const availH = Math.max(45, area.height - 2 * gap - addH);
    let fw = availW, fh = fw * 9 / 16;
    if (fh > availH) { fh = availH; fw = fh * 16 / 9; }
    frame.style.width = Math.round(fw) + "px";
    frame.style.height = Math.round(fh) + "px";
    card.style.width = (Math.round(fw) + addW) + "px";
    const cr = card.getBoundingClientRect();
    card.style.left = Math.round(area.left + (area.width - cr.width) / 2) + "px";
    card.style.top  = Math.round(area.top + (area.height - cr.height) / 2) + "px";
  }
  function _closePreview() {
    if (!_previewActive) return;
    _previewActive = false;
    if (_previewKeyHandler) { document.removeEventListener("keydown", _previewKeyHandler); _previewKeyHandler = null; }
    if (_previewResizeHandler) { window.removeEventListener("resize", _previewResizeHandler); _previewResizeHandler = null; }
    _pvTeardown();
    if (_previewPlayer) { try { _previewPlayer.destroy(); } catch (e) {} _previewPlayer = null; }
    if (_previewOverlay && _previewOverlay.parentNode) _previewOverlay.parentNode.removeChild(_previewOverlay);
    _previewOverlay = null; _previewColumn = null;
    // The room went on, so go to where it is now.
    Player._driveNowPlaying(Player.lastNp());
    try { if (Player.instance() && Player.isReady() && Player.lastNp() && Player.lastNp().song && !Player.lastNp().ended) Player.instance().play(); } catch (e) {}
  }

  // --- Block-521  Playlists: the library
  // Playlists belong to a person and not to a room, so they are loaded once, the first time someone needs them.
  function _ensurePlaylistsInit() {
    if (_plInited || typeof Playlists === "undefined") return;
    _plInited = true;
    try { Playlists.init(); } catch (e) {}
    if (Playlists.onChange) Playlists.onChange(() => {
      if (H.queueTab() === "playlists" && _plView === "list") QueuePanels.renderQueuePanel();
    });
  }

  function _plSort(list) {
    return list.slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
  }

  function renderPlaylists() {
    _ensurePlaylistsInit();
    if (typeof Playlists === "undefined") {
      refs.queueBody.appendChild(H.el("p", { class: "muted", text: "Playlists are unavailable." }));
      return;
    }
    if (_plView !== "list" && !Playlists.list().some((p) => p.id === _plView)) _plView = "list";
    if (_plView === "list") _renderPlaylistLibrary();
    else _renderPlaylistDetail(_plView);
  }

  function _renderPlaylistLibrary() {
    const input = H.el("input", { class: "uq-input chat-tint", placeholder: "New playlist name…" });
    const note = H.el("div", { class: "uq-note muted" });
    const create = async () => {
      const name = input.value.trim();
      if (!name) return;
      const r = await Playlists.create(name);
      if (r && r.ok) { input.value = ""; note.textContent = "Created “" + r.name + "”."; }
      else { note.textContent = "Couldn't create: " + ((r && r.reason) || "unknown"); }
    };
    input.onkeydown = (e) => { if (e.key === "Enter") create(); };
    const plLock = H._panelLockBtn(H.plLocked(),
      H.plLocked() ? "Locked — click to unlock editing" : "Unlocked — click to lock",
      () => { H.setPlLocked(!H.plLocked()); _plDisarm(); QueuePanels.renderQueuePanel(); });
    const io = H.el("button", { class: "pl-io-open", text: "Imp / Exp",
      title: "Import or export playlists to a file", onclick: () => _openLibraryIO("export") });
    refs.queueBody.appendChild(H.el("div", { class: "pl-lib-head" }, [
      H.el("div", { class: "uq-add" }, [input, H.el("button", { text: "Create", onclick: create }), io, plLock]),
      note,
    ]));

    const scroll = H.el("div", { class: "pl-scroll" });
    refs.queueBody.appendChild(scroll);
    for (const p of _plSort(Playlists.list())) scroll.appendChild(_playlistRow(p));
    scroll.scrollTop = _plLibScrollTop;
    scroll.addEventListener("scroll", () => { if (scroll.isConnected) _plLibScrollTop = scroll.scrollTop; });
  }

  function _playlistRow(p) {
    const row = H.el("div", { class: "pl-row" });

    if (_plRenaming === p.id) {
      const edit = H.el("input", { class: "uq-input pl-rename", value: p.name });
      // Enter saves and redraws, and that also gives a blur. Save only once.
      let done = false;
      const commit = async () => {
        if (done) return;
        done = true;
        const v = edit.value.trim();
        _plRenaming = null;
        if (v && v !== p.name) { await Playlists.rename(p.id, v); }
        else QueuePanels.renderQueuePanel();
      };
      edit.onkeydown = (e) => {
        if (e.key === "Enter") commit();
        else if (e.key === "Escape") { done = true; _plRenaming = null; QueuePanels.renderQueuePanel(); }
      };
      edit.onblur = commit;
      row.appendChild(edit);
      setTimeout(() => { try { edit.focus(); edit.select(); } catch (e) {} }, 0);
      return row;
    }

    const name = H.el("button", { class: "pl-name", text: p.name, title: "Open" });
    name.onclick = () => { _plView = p.id; _plDisarm(); QueuePanels.renderQueuePanel(); };
    row.appendChild(name);

    const count = H.el("span", { class: "pl-count" });
    if (typeof _plCounts[p.id] === "number") count.textContent = _plCounts[p.id] + (_plCounts[p.id] === 1 ? " song" : " songs");
    else {
      Promise.resolve(Playlists.get(p.id)).then((rec) => {
        const n = rec && rec.tracks ? rec.tracks.length : 0;
        _plCounts[p.id] = n;
        count.textContent = n + (n === 1 ? " song" : " songs");
      }).catch(() => {});
    }
    row.appendChild(count);

    const acts = [];
    if (_plConfirmDelete === p.id) {
      // Not the class danger: that is the big button, and it makes the row higher.
      acts.push(H.el("button", { class: "mini ico dconfirm", text: "\u2714\uFE0E", title: "Confirm delete",
        onclick: async () => { _plDisarm(); delete _plCounts[p.id]; await Playlists.remove(p.id); } }));
      acts.push(H.el("span", { class: "q-sep", "aria-hidden": "true" }));
      acts.push(H.el("button", { class: "mini ico", text: "\u2718\uFE0E", title: "Cancel",
        onclick: () => { _plDisarm(); QueuePanels.renderQueuePanel(); } }));
    } else {
      const renameBtn = H.el("button", { class: "mini ico", text: "✎",
        title: H.plLocked() ? "Locked — unlock (top) to rename" : "Rename",
        onclick: () => { if (H.plLocked()) return; _plRenaming = p.id; _plDisarm(); QueuePanels.renderQueuePanel(); } });
      renameBtn.disabled = H.plLocked();
      const delBtn = H.el("button", { class: "mini ico", text: "✕",
        title: H.plLocked() ? "Locked — unlock (top) to delete" : "Delete playlist",
        onclick: () => { if (H.plLocked()) return; _plDisarm(); _plConfirmDelete = p.id; QueuePanels.renderQueuePanel(); } });
      delBtn.disabled = H.plLocked();
      acts.push(renameBtn, delBtn);
    }
    row.appendChild(H.el("span", { class: "uq-actions" }, acts));
    return row;
  }

  // --- Block-522  Playlists: inside one playlist
  // Lessons:  Lesson-027  A redraw must not take anything away
  function _addAllNote(r) {
    const off = {}; let other = 0;
    for (const x of (r.refused || [])) {
      if (x && x.code === "service-not-allowed") { const sv = Songs.serviceOf(x.songKey) || "?"; off[sv] = (off[sv] || 0) + 1; } else other++;
    }
    const svcs = Object.keys(off);
    if (!svcs.length) return "Added " + r.added + ", skipped " + r.skipped + ".";
    const songs = (n) => n + (n === 1 ? " song" : " songs");
    const nameOf = (sv) => { try { const row = Songs.services().find((x) => x.short === sv); return row && row.name ? row.name : sv; } catch (e) { return sv; } };
    let t = "Added " + songs(r.added) + ".";
    for (const sv of svcs) t += " " + off[sv] + " " + nameOf(sv) + (off[sv] === 1 ? " song" : " songs") + " left out: not allowed in this room.";
    if (other) t += " Skipped " + other + ".";
    return t;
  }

  function _renderPlaylistDetail(id) {
    const back = H.el("button", { class: "mini pl-back", text: "\u2190", title: "Back to playlists", "aria-label": "Back to playlists" });
    back.onclick = () => { _plView = "list"; _plDisarm(); QueuePanels.renderQueuePanel(); };
    const listed = Playlists.list().find((p) => p.id === id) || null;
    const armedAll = (_plConfirmAll === id);
    const addAll = H.el("button", { class: "mini pl-all", text: "+All",
      title: armedAll ? "Cancel — don't add" : "Add every song to my queue" });
    const addAllOk = armedAll ? H.el("button", { class: "mini ico dconfirm pl-all-ok", text: "\u2714\uFE0E", title: "Add every song to my queue" }) : null;
    const detailLock = H._panelLockBtn(H.plLocked(),
      H.plLocked() ? "Locked — click to unlock removing" : "Unlocked — click to lock",
      () => { H.setPlLocked(!H.plLocked()); _plDisarm(); QueuePanels.renderQueuePanel(); });
    const note = H.el("div", { class: "uq-note muted" });

    const linkInput = H.el("input", { class: "uq-input chat-tint pl-link",
      placeholder: (listed ? listed.name : "") + " - paste a song link..." });
    const addByLink = async () => {
      const v = linkInput.value.trim();
      if (!v) return;
      const r = await Playlists.addTrackByUrl(id, v);
      if (r && r.ok) {
        linkInput.value = "";
        delete _plCounts[id];
        QueuePanels.renderQueuePanel();
      } else {
        note.textContent = "Couldn't add: " + ((r && r.reason) || "unknown") + ".";
      }
    };
    linkInput.onkeydown = (e) => { if (e.key === "Enter") addByLink(); };
    const header = H.el("div", { class: "pl-detail-head" }, [back, linkInput,
      H.el("button", { class: "pl-link-add", text: "+", title: "Add to this playlist", "aria-label": "Add to this playlist", onclick: addByLink }),
      H.el("span", { class: "uq-actions" }, [addAllOk, addAll, detailLock])]);
    refs.queueBody.appendChild(header);

    refs.queueBody.appendChild(note);
    const body = H.el("div", { class: "pl-detail-body" + (H.plLocked() ? " pl-locked" : "") });
    refs.queueBody.appendChild(body);

    addAll.onclick = () => { _plConfirmAll = armedAll ? null : id; QueuePanels.renderQueuePanel(); };
    if (addAllOk) addAllOk.onclick = async () => {
      _plConfirmAll = null;
      addAllOk.remove();
      addAll.title = "Add every song to my queue";
      addAll.onclick = () => { _plConfirmAll = id; QueuePanels.renderQueuePanel(); };
      const r = await Playlists.addWholeToQueue(id);
      if (r && r.ok) { note.textContent = _addAllNote(r); Roster.renderJoinBtn(); }
      else { note.textContent = "Couldn't add: " + ((r && r.reason) || "unknown"); }
    };

    // What we know is drawn at once. The store is read behind it, and the list is drawn again only when that differs.
    const draw = (rec) => {
      if (!rec) { body.appendChild(H.el("p", { class: "muted", text: "This playlist is gone." })); return; }
      _plCounts[id] = rec.tracks.length;
      if (!rec.tracks.length) return;
      QueuePanels._renderWindowedStack(body, () => rec.tracks, (t, i) =>
        _playlistTrackRow(id, t.songKey, i, rec.tracks.length, move, (text) => { note.textContent = text; }), SONG_ROW_H);
    };
    const sameRec = (a, b) => !!a && !!b && a.name === b.name && a.tracks.length === b.tracks.length &&
      a.tracks.every((t, k) => t.songKey === b.tracks[k].songKey);
    const move = (songKey, to) => {
      if (H.plLocked()) return;
      const cur = (_plHeld && _plHeld.id === id) ? _plHeld.rec : null;
      const m = cur ? Playlists.previewMove(cur, songKey, to) : null;
      if (!m || !m.ok) return;
      _plHeld = { id, rec: m.rec };
      const turn = ++_plMoveTurn;
      H.clear(body);
      draw(m.rec);
      Promise.resolve(Playlists.moveTrack(id, songKey, to)).catch(() => null)
        .then(() => Playlists.get(id))
        .then((rec) => {
          // An older move would put the old order back for a moment.
          if (turn !== _plMoveTurn || !body.isConnected) return;
          _plHeld = rec ? { id, rec } : null;
          if (sameRec(m.rec, rec)) return;
          H.clear(body);
          draw(rec);
        }).catch(() => {});
    };
    const held = (_plHeld && _plHeld.id === id) ? _plHeld.rec : null;
    const turn0 = _plMoveTurn;
    if (held) draw(held);
    const reconcile = (held, turn0) => Promise.resolve(Playlists.get(id)).then((rec) => {
      if (!body.isConnected) return;
      if (turn0 !== _plMoveTurn) return;
      _plHeld = rec ? { id, rec } : null;
      if (held && sameRec(held, rec)) return;
      H.clear(body);
      draw(rec);
    });
    // For a song that is saved into this playlist from outside.
    _plOpen = { id, reread: () => reconcile((_plHeld && _plHeld.id === id) ? _plHeld.rec : null, _plMoveTurn) };
    reconcile(held, turn0)
    .catch(() => { if (!held && body.isConnected) body.appendChild(H.el("p", { class: "muted", text: "(error)" })); });
  }

  // Playlists.onChange does not tell about songs, only about playlists. Does something new add songs from outside?
  // Then call this.
  function _plSaved(pid) {
    if (H.queueTab() !== "playlists") return;
    if (_plView === "list") { QueuePanels.renderQueuePanel(); return; }
    if (_plView === pid && _plOpen && _plOpen.id === pid) _plOpen.reread().catch(() => {});
  }

  function _playlistTrackRow(playlistId, songKey, i, n, move, say) {
    // Locked shows the button to queue a song, unlocked shows the moves: only the class pl-locked changes. Removing
    // one song is one click, because the lock already guards it.
    const acts = [];
    acts.push(H.el("button", { class: "mini ico pl-add", text: "＋", title: "Add to my queue",
      onclick: () => { const r = Playlists.cloneToQueue(songKey); Roster.renderJoinBtn();
        // Always say why a song was refused, in the words of the queue.
        if (r && !r.ok && r.reason) { Logger.info("My queue: " + r.reason); if (say) say("Couldn't add: " + r.reason); }
        else if (r && r.ok && say) say(""); } }));
    acts.push(H.el("span", { class: "q-sep pl-add", "aria-hidden": "true" }));
    const mv = (glyph, title, to, on) => {
      const b = H.el("button", { class: "mini pl-ctl", text: glyph, title: title, "aria-label": title });
      if (on && move) b.onclick = () => { if (H.plLocked()) return; move(songKey, to); }; else b.disabled = true;
      return b;
    };
    const sep = () => H.el("span", { class: "q-sep pl-ctl", "aria-hidden": "true" });
    const isFirst = (i === 0), isLast = (i === n - 1);
    acts.push(mv("\u25B2", "Move up", "up", !isFirst), mv("\u25BC", "Move down", "down", !isLast), sep(),
              mv("\u23EB\uFE0E", "Move to top", "top", !isFirst), mv("\u23EC\uFE0E", "Move to bottom", "bottom", !isLast), sep());
    const rmBtn = H.el("button", { class: "mini ico", text: "✕",
      title: H.plLocked() ? "Locked — unlock (top) to remove" : "Remove from playlist",
      onclick: async () => {
        if (H.plLocked()) return;
        delete _plCounts[playlistId];
        await Playlists.removeTrack(playlistId, songKey);
        QueuePanels.renderQueuePanel();
      } });
    rmBtn.disabled = H.plLocked();
    acts.push(rmBtn);
    return songRow(songKey, { pos: (i + 1) + ".", thumbMode: "fetch", list: "playlist", geo: true, actions: acts });
  }

  // --- Block-523  Save a song to a playlist
  // onAdded runs only when the song was really added. The star uses it to tell the room. History does not: that is no
  // answer to the playing song.
  function _openAddToPlaylist(songKey, onAdded) {
    _ensurePlaylistsInit();
    if (typeof Playlists === "undefined") return;
    const prior = document.querySelector(".pl-pick-overlay");
    if (prior) prior.remove();

    const result = H.el("div", { class: "uq-note muted pl-pick-note" });
    const listWrap = H.el("div", { class: "pl-pick-list" });

    const close = () => { if (Playlists.offChange) Playlists.offChange(repaint); overlay.remove(); };
    const addTo = async (pid, pname) => {
      const r = await Playlists.addTrack(pid, songKey);
      delete _plCounts[pid];
      const added = !!(r && r.ok);
      result.textContent = added ? "Added to “" + pname + "”."
        : "Not added: " + ((r && r.reason) || "unknown") + ".";
      close();
      if (added) _plSaved(pid);
      if (added && typeof onAdded === "function") { try { await onAdded(); } catch (e) {} }
    };

    const paint = () => {
      H.clear(listWrap);
      const lists = _plSort(Playlists.list());
      if (!lists.length) { listWrap.appendChild(H.el("p", { class: "muted", text: "No playlists yet — make one above." })); return; }
      for (const p of lists) {
        const b = H.el("button", { class: "pl-pick-item", text: p.name });
        b.onclick = () => addTo(p.id, p.name);
        listWrap.appendChild(b);
      }
    };
    const repaint = () => {
      if (!listWrap.isConnected) { if (Playlists.offChange) Playlists.offChange(repaint); return; }
      paint();
    };

    const newInput = H.el("input", { class: "uq-input", placeholder: "New playlist…" });
    const newAdd = async () => {
      const name = newInput.value.trim();
      if (!name) return;
      const c = await Playlists.create(name);
      if (c && c.ok) { newInput.value = ""; await addTo(c.id, c.name); }
      else { result.textContent = "Couldn't create: " + ((c && c.reason) || "unknown") + "."; }
    };
    newInput.onkeydown = (e) => { if (e.key === "Enter") newAdd(); };
    paint();
    // The first time, the playlists are still loading. Without this it says that you have none.
    if (Playlists.onChange) Playlists.onChange(repaint);

    const closeBtn = H.el("button", { class: "mini", text: "Done", onclick: close });
    const head = H.el("div", { class: "pl-pick-head" }, [
      H.el("span", { class: "pl-pick-title", text: "Add to a playlist" }),
      H.el("span", { class: "uq-actions" }, [closeBtn]),
    ]);
    const newRow = H.el("div", { class: "uq-add pl-pick-new" }, [newInput, H.el("button", { text: "Create + add", onclick: newAdd })]);

    const card = H.el("div", { class: "pl-pick-card" }, [head, newRow, result, listWrap]);
    const overlay = H.el("div", { class: "pl-pick-overlay" }, [card]);
    overlay.onclick = (e) => { if (e.target === overlay) close(); };
    document.body.appendChild(overlay);
    setTimeout(() => { try { newInput.focus(); } catch (e) {} }, 0);
  }

  // --- Block-524  Import and export playlists
  // While it runs, the window can only be cancelled. A cancelled export saves nothing, a cancelled import keeps what
  // is in.
  function _ioTab(label, active, onclick) {
    return H.el("button", { class: "pl-io-tab" + (active ? " active" : ""), text: label, onclick: onclick });
  }

  function _openLibraryIO(startMode) {
    _ensurePlaylistsInit();
    if (typeof Playlists === "undefined" || typeof Playlists.exportPrepare !== "function") return;
    const prior = document.querySelector(".pl-io-overlay");
    if (prior) prior.remove();

    const S = {
      mode: startMode === "import" ? "import" : "export",
      phase: "pick",
      prep: null, selected: null, includeThumbs: true,
      run: null, prog: { done: 0, total: 0 }, note: "",
      file: null, fileName: "", inspect: null, summary: null,
    };

    const bodyEl = H.el("div", { class: "pl-io-body" });
    const card = H.el("div", { class: "pl-pick-card pl-io-card" });
    const overlay = H.el("div", { class: "pl-pick-overlay pl-io-overlay" }, [card]);
    const locked = () => S.phase === "running";
    const close = () => { overlay.remove(); };
    overlay.onclick = (e) => { if (e.target === overlay && !locked()) close(); };

    function _fmtBytes(n) {
      if (n < 1024) return n + " B";
      if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + " KB";
      return (n / 1024 / 1024).toFixed(1) + " MB";
    }
    function _estimate() {
      const sizes = (S.prep && S.prep.thumbSizes) || {};
      let lists = 0, songs = 0, withThumb = 0, thumbChars = 0, textChars = 0;
      for (const l of (S.prep ? S.prep.lists : [])) {
        if (!S.selected.has(l.id)) continue;
        lists++; textChars += (l.name || "").length + 24;
        for (const t of l.tracks) {
          songs++; textChars += (t.songKey || "").length + 40;
          const s = sizes[t.songKey];
          if (typeof s === "number") { withThumb++; thumbChars += Math.ceil(s * 4 / 3) + 30; }
        }
      }
      const base = 80;
      return { lists, songs, withThumb, without: base + textChars, withT: base + textChars + thumbChars };
    }
    function _filename() {
      const d = new Date(), p = (n) => String(n).padStart(2, "0");
      return "ddjp-playlists-" + d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + ".json";
    }
    function _download(obj) {
      const blob = new Blob([JSON.stringify(obj)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = H.el("a", { href: url, download: _filename() });
      document.body.appendChild(a); a.click();
      setTimeout(() => { try { URL.revokeObjectURL(url); a.remove(); } catch (e) {} }, 4000);
    }

    function head() {
      const doneBtn = H.el("button", { class: "mini", text: "Close", onclick: () => { if (!locked()) close(); } });
      doneBtn.disabled = locked();
      const tabs = H.el("span", { class: "pl-io-tabs" }, [
        _ioTab("Export", S.mode === "export", () => { if (!locked()) { S.mode = "export"; S.phase = "pick"; S.note = ""; render(); } }),
        _ioTab("Import", S.mode === "import", () => { if (!locked()) { S.mode = "import"; S.phase = "pick"; S.note = ""; render(); } }),
      ]);
      return H.el("div", { class: "pl-pick-head" }, [
        H.el("span", { class: "pl-pick-title", text: "Playlists" }), tabs,
        H.el("span", { class: "uq-actions" }, [doneBtn]),
      ]);
    }

    function progressView() {
      const pct = S.prog.total ? Math.round(S.prog.done / S.prog.total * 100) : 0;
      const fill = H.el("div", { class: "pl-io-bar-fill" }); fill.setAttribute("style", "width:" + pct + "%");
      S._fill = fill;
      S._label = H.el("div", { class: "pl-io-prog-label", text: (S.mode === "export" ? "Exporting…" : "Importing…") + " " + S.prog.done + " / " + S.prog.total + " songs" });
      const cancel = H.el("button", { class: "mini danger", text: "Cancel", onclick: () => { if (S.run) S.run.cancelled = true; } });
      return H.el("div", { class: "pl-io-prog" }, [S._label, H.el("div", { class: "pl-io-bar" }, [fill]), H.el("div", { class: "pl-io-prog-actions" }, [cancel])]);
    }
    function _tick(done, total) {
      S.prog.done = done; S.prog.total = total;
      if (S._fill) S._fill.setAttribute("style", "width:" + (total ? Math.round(done / total * 100) : 0) + "%");
      if (S._label) S._label.textContent = (S.mode === "export" ? "Exporting…" : "Importing…") + " " + done + " / " + total + " songs";
    }

    function exportPick() {
      const wrap = H.el("div", { class: "pl-io-export" });
      if (!S.prep) {
        wrap.appendChild(H.el("p", { class: "muted", text: "Loading your playlists…" }));
        Playlists.exportPrepare().then((prep) => {
          S.prep = prep || { lists: [], thumbSizes: {} };
          S.selected = new Set(S.prep.lists.map((l) => l.id));
          render();
        }).catch(() => { S.prep = { lists: [], thumbSizes: {} }; S.selected = new Set(); render(); });
        return wrap;
      }
      if (!S.prep.lists.length) { wrap.appendChild(H.el("p", { class: "muted", text: "No playlists to export yet." })); return wrap; }

      wrap.appendChild(H.el("div", { class: "pl-io-selrow" }, [
        H.el("button", { class: "mini", text: "Select all", onclick: () => { S.selected = new Set(S.prep.lists.map((l) => l.id)); render(); } }),
        H.el("button", { class: "mini", text: "Deselect all", onclick: () => { S.selected = new Set(); render(); } }),
      ]));

      const listWrap = H.el("div", { class: "pl-io-list" });
      for (const l of S.prep.lists) {
        const cb = H.el("input", { type: "checkbox" }); cb.checked = S.selected.has(l.id);
        cb.onchange = () => { if (cb.checked) S.selected.add(l.id); else S.selected.delete(l.id); _repaintEst(); };
        listWrap.appendChild(H.el("label", { class: "pl-io-item" }, [cb,
          H.el("span", { class: "pl-io-item-name", text: l.name }),
          H.el("span", { class: "pl-io-item-count", text: String(l.tracks.length) })]));
      }
      wrap.appendChild(listWrap);

      const thumbCb = H.el("input", { type: "checkbox" }); thumbCb.checked = S.includeThumbs;
      thumbCb.onchange = () => { S.includeThumbs = thumbCb.checked; _repaintEst(); };
      wrap.appendChild(H.el("label", { class: "pl-io-thumbs" }, [thumbCb, H.el("span", { text: "Include thumbnails" })]));

      S._est = H.el("div", { class: "pl-io-est muted" });
      S._cov = H.el("div", { class: "pl-io-cov muted" });
      wrap.appendChild(S._est); wrap.appendChild(S._cov);
      _repaintEst();

      const btn = H.el("button", { class: "pl-io-go", text: "Export to file", onclick: () => _runExport() });
      wrap.appendChild(H.el("div", { class: "pl-io-go-row" }, [btn]));
      if (S.note) wrap.appendChild(H.el("div", { class: "uq-note muted", text: S.note }));
      return wrap;
    }
    function _repaintEst() {
      if (!S._est) return;
      const e = _estimate();
      let txt = e.lists + (e.lists === 1 ? " playlist · " : " playlists · ") + e.songs + (e.songs === 1 ? " song — " : " songs — ");
      txt += S.includeThumbs ? ("~" + _fmtBytes(e.withT) + " with thumbnails") : (_fmtBytes(e.without) + " without thumbnails");
      S._est.textContent = txt;
      if (S._cov) S._cov.textContent = S.includeThumbs ? ("thumbnails for " + e.withThumb + " of " + e.songs + " songs (the rest re-fetch on import)") : "";
    }
    async function _runExport() {
      const ids = S.prep.lists.filter((l) => S.selected.has(l.id)).map((l) => l.id);
      if (!ids.length) { S.note = "Select at least one playlist to export."; render(); return; }
      S.phase = "running"; S.run = { cancelled: false }; S.prog = { done: 0, total: 0 }; render();
      const res = await Playlists.exportBuild(ids, { includeThumbs: S.includeThumbs, onProgress: _tick, isCancelled: () => S.run.cancelled });
      S.phase = "pick";
      if (res && res.ok) { _download(res.file); S.note = "Exported " + ids.length + (ids.length === 1 ? " playlist." : " playlists."); }
      else if (res && res.reason === "cancelled") { S.note = "Export cancelled — no file saved."; }
      else { S.note = "Export failed."; }
      render();
    }

    function importPick() {
      const wrap = H.el("div", { class: "pl-io-import" });
      const fileInput = H.el("input", { type: "file", accept: ".json,application/json" });
      fileInput.setAttribute("style", "display:none");
      fileInput.onchange = () => {
        const f = fileInput.files && fileInput.files[0];
        if (!f) return;
        S.fileName = f.name || "file"; S.summary = null;
        const rd = new FileReader();
        rd.onload = () => {
          let obj = null; try { obj = JSON.parse(String(rd.result)); } catch (e) { obj = null; }
          S.file = obj;
          S.inspect = obj ? Playlists.inspectLibrary(obj) : { ok: false, reason: "not valid JSON" };
          render();
        };
        rd.onerror = () => { S.file = null; S.inspect = { ok: false, reason: "couldn't read the file" }; render(); };
        rd.readAsText(f);
      };
      wrap.appendChild(H.el("div", { class: "pl-io-choose" }, [
        H.el("button", { class: "mini", text: "Choose file…", onclick: () => fileInput.click() }),
        H.el("span", { class: "muted", text: S.fileName ? (" " + S.fileName) : " no file chosen" }),
      ]));
      wrap.appendChild(fileInput);

      if (S.summary) {
        const su = S.summary;
        const t = su.err ? ("Import failed: " + su.err)
          : su.cancelled ? ("Cancelled — kept " + su.playlists + (su.playlists === 1 ? " playlist (" : " playlists (") + su.added + " songs) already imported.")
          : ("Imported " + su.playlists + (su.playlists === 1 ? " playlist · " : " playlists · ") + su.added + (su.added === 1 ? " song added · " : " songs added · ") + su.skipped + " skipped.");
        wrap.appendChild(H.el("div", { class: "uq-note", text: t }));
        return wrap;
      }
      if (S.inspect) {
        if (S.inspect.ok) {
          wrap.appendChild(H.el("div", { class: "pl-io-est muted", text: S.inspect.playlists + (S.inspect.playlists === 1 ? " playlist · " : " playlists · ") + S.inspect.songs + (S.inspect.songs === 1 ? " song in this file." : " songs in this file.") }));
          wrap.appendChild(H.el("div", { class: "pl-io-cov muted", text: "Added as new playlists (a repeated name gets a number). Nothing you already have is changed." }));
          wrap.appendChild(H.el("div", { class: "pl-io-go-row" }, [H.el("button", { class: "pl-io-go", text: "Import", onclick: () => _runImport() })]));
        } else {
          wrap.appendChild(H.el("div", { class: "uq-note muted", text: "This doesn't look like a DDJP playlists file (" + (S.inspect.reason || "unrecognized") + ")." }));
        }
      } else {
        wrap.appendChild(H.el("p", { class: "muted", text: "Choose a DDJP playlists file to import." }));
      }
      return wrap;
    }
    async function _runImport() {
      if (!S.file) return;
      S.phase = "running"; S.run = { cancelled: false }; S.prog = { done: 0, total: 0 }; render();
      const res = await Playlists.importLibrary(S.file, { onProgress: _tick, isCancelled: () => S.run.cancelled });
      S.phase = "pick";
      S.summary = (res && res.ok) ? res : { playlists: 0, added: 0, skipped: 0, err: (res && res.reason) || "unknown" };
      render();
    }

    function render() {
      H.clear(card); card.appendChild(head());
      H.clear(bodyEl);
      if (S.phase === "running") bodyEl.appendChild(progressView());
      else if (S.mode === "export") bodyEl.appendChild(exportPick());
      else bodyEl.appendChild(importPick());
      card.appendChild(bodyEl);
    }
    render();
    document.body.appendChild(overlay);
  }

  function _addToPlaylistBtn(songKey) {
    return H.el("button", { class: "mini ico", text: "＋", title: "Add to a playlist",
      onclick: () => _openAddToPlaylist(songKey) });
  }

  return {
    renderPlaylists, _openAddToPlaylist, _addToPlaylistBtn,
    songRow, _fmtDur, _positionPreview, _closePreview, _thumbReset,
    geoChanged,
    regionBlocksOpen, _geoPlace, _geoClose,
    SONG_ROW_H: () => SONG_ROW_H,
    previewActive: () => _previewActive,
    armed: () => !!(_plConfirmDelete || _plConfirmAll),
    setView: (v) => { _plView = v; },
    resetLibraryScroll: () => { _plLibScrollTop = 0; },
    disarm: _plDisarm,
  };
})();
