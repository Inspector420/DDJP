// File-038  Song services
// Job:      the one table of music sites (YouTube, SoundCloud): links, IDs, pictures, players, and where a song is blocked
// Rules:    Rule-128  A song is one text: its service and its ID
//           Rule-116  Name a music service only in the song table
// Lessons:  -
// History:  -

// --- Block-237  What an ID looks like
const Songs = (() => {
  "use strict";

  const SEP = ":";

  const YT_ID = /^[A-Za-z0-9_-]{11}$/;
  // Cuts off what came along by accident when someone copied the link.
  function _ytClean(s) {
    if (!s) return null;
    const clean = String(s).replace(/[^A-Za-z0-9_-].*$/, "");
    return YT_ID.test(clean) ? clean : null;
  }
  function _ytLink(id) { return "https://www.youtube.com/watch?v=" + id; }
  function _idParam(id) { return [].concat(id).map((x) => encodeURIComponent(x)).join(","); }
  const SC_PART = /^[a-z0-9_-]+$/;
  const SC_ID = /^[a-z0-9_-]+\/[a-z0-9_-]+$/;
  const SC_HOSTS = ["soundcloud.com", "www.soundcloud.com", "m.soundcloud.com"];
  // Pages of SoundCloud itself. Does one of them pass as a song? Add it here.
  const SC_PAGES = ["you", "discover", "search", "stream", "upload", "charts", "settings", "messages", "notifications", "pages",
    "jobs", "terms-of-use", "pro", "people", "tags", "groups", "popular", "feed", "home", "signin", "signup", "logout", "mobile"];
  const SC_USER_PAGES = ["sets", "tracks", "albums", "likes", "reposts", "followers", "following", "comments", "popular-tracks",
    "spotlight", "playlists", "toptracks"];
  function _scLink(id) { return "https://soundcloud.com/" + id; }

  // --- Block-238  The table, with YouTube
  // What a row can hold:
  // short: the front part of a song key. idRule: how an ID looks. example: an ID for tests
  // always: on in every room. Without it the owner of the room must turn the service on, and allowInfo explains why
  // reads: from link to ID. link, picture: from ID to web address. title: where to ask the title
  // refuses: words for a link that is not a song. hosts: the web addresses the player needs, the same as in
  // the allowed list of index.html. player: the file that plays it. regions: who can tell where a song is blocked
  const SERVICES = [
    {
      short: "yt",
      name: "YouTube",
      always: true,
      idRule: YT_ID,
      example: "AAAAAAAAAAA",
      reads: function (u) {
        if (u.hostname.indexOf("youtu.be") >= 0) return _ytClean(u.pathname.slice(1).split("/")[0]);
        if (u.hostname.indexOf("youtube.com") >= 0) {
          const v = u.searchParams.get("v");
          if (v) return _ytClean(v);
          const parts = u.pathname.split("/").filter(Boolean);
          const si = parts.indexOf("shorts"); if (si >= 0 && parts[si + 1]) return _ytClean(parts[si + 1]);
          const ei = parts.indexOf("embed");  if (ei >= 0 && parts[ei + 1]) return _ytClean(parts[ei + 1]);
        }
        return null;
      },
      link: _ytLink,
      // Almost every video has this size. The bigger ones are often missing.
      picture: function (id) { return "https://i.ytimg.com/vi/" + id + "/hqdefault.jpg"; },
      title: function (id) { return "https://www.youtube.com/oembed?format=json&url=" + encodeURIComponent(_ytLink(id)); },
      hosts: { frame: ["https://www.youtube.com", "https://www.youtube-nocookie.com"], script: ["https://www.youtube.com", "https://s.ytimg.com"] },
      player: "ui/youtube.js",
      regions: {
        apiKey: {
          // The Log looks for this same form, to take it out. Do you change it? Change it there too.
          rule: /^AIza[0-9A-Za-z_-]{35}$/,
          label: "YouTube key",
          placeholder: "paste a YouTube Data API key",
          refused: "That isn’t a YouTube key: a key starts with AIza and is 39 characters long.",
          note: "Optional. A YouTube Data API key lets this device ask YouTube first. It stays on this device: it is never sent to the room and never written in the log. In Google's console, restrict it to this app's address (HTTP referrer) — the browser's own developer console can still show a failed request's address, key included, which the app cannot hide.",
        },
        // In the order of the owner. read gives null when the answer looks different: then there is no answer.
        sources: [
          {
            id: "youtube", name: "YouTube", key: true, many: 50,
            url: function (id, key) {
              return "https://www.googleapis.com/youtube/v3/videos?part=contentDetails,status&id=" + _idParam(id) + "&key=" + encodeURIComponent(key);
            },
            read: function (body, id) {
              if (!body || typeof body !== "object" || !Array.isArray(body.items)) return null;
              let it = null;
              for (const x of body.items) if (x && typeof x === "object" && x.id === id) { it = x; break; }
              if (!it || !it.contentDetails || typeof it.contentDetails !== "object") return null;
              const rr = it.contentDetails.regionRestriction;
              const list = (rr && Array.isArray(rr.allowed)) ? { allowed: rr.allowed }
                : (rr && Array.isArray(rr.blocked)) ? { blocked: rr.blocked }
                : { blocked: [] };   // nothing said: it plays everywhere
              list.embeddable = (it.status && typeof it.status.embeddable === "boolean") ? it.status.embeddable : null;
              return { geo: list };
            },
          },
          {
            // They allow 1,000 songs a day for one internet address. Others at home may use it too, so we stop at 900.
            id: "proxynova", name: "ProxyNova", referrer: "no-referrer", dailyIds: 900, many: 10,
            url: function (id) { return "https://api.proxynova.com/youtube_restrictions?id=" + _idParam(id); },
            read: function (body, id) {
              if (!Array.isArray(body)) return null;
              for (const x of body) {
                if (x && typeof x === "object" && x.id === id) return Array.isArray(x.blocked) ? { geo: { blocked: x.blocked, embeddable: null } } : null;
              }
              return null;
            },
          },
          {
            id: "invidious", name: "Invidious", referrer: "no-referrer",
            servers: ["invidious.nerdvpn.de", "yt.chocolatemoo53.com", "invidious.tiekoetter.com"],
            url: function (id, key, server) { return "https://" + server + "/api/v1/videos/" + encodeURIComponent(id); },
            read: function (body) {
              if (!body || typeof body !== "object" || !Array.isArray(body.allowedRegions)) return null;
              return { geo: { allowed: body.allowedRegions, embeddable: null } };
            },
          },
        ],
      },
    },

    // --- Block-239  SoundCloud
    // The ID is the path in the link: user/song. SoundCloud has a number for each song too, but to ask for it you need a
    // secret, and an app in the browser cannot keep one. A short link does not show the path, so we refuse it.
    {
      short: "sc",
      name: "SoundCloud",
      allowInfo: "Off by default. Browsers hold each new SoundCloud song while this room\u2019s tab is hidden, so it plays only with " +
        "the tab in front, and phones may ask for a tap. YouTube keeps playing in the background. When it is off, new SoundCloud " +
        "songs can\u2019t be queued; songs already waiting still play.",
      idRule: SC_ID,
      example: "artist-name/track-name",
      reads: function (u) {
        if (SC_HOSTS.indexOf(u.hostname) < 0) return null;
        const parts = u.pathname.split("/").filter(Boolean);
        if (parts.length !== 2 || SC_PAGES.indexOf(parts[0]) >= 0 || SC_USER_PAGES.indexOf(parts[1]) >= 0) return null;
        return SC_PART.test(parts[0]) && SC_PART.test(parts[1]) ? parts[0] + "/" + parts[1] : null;
      },
      link: _scLink,
      picture: function () { return null; },   // the page draws a music note
      title: function (id) { return "https://soundcloud.com/oembed?format=js&url=" + encodeURIComponent(_scLink(id)); },
      refuses: function (u) {
        if (u.hostname === "on.soundcloud.com") return { code: "short-link", reason: "Short SoundCloud links can't be read \u2014 open it and copy the full link" };
        if (SC_HOSTS.indexOf(u.hostname) >= 0 && u.pathname.split("/").filter(Boolean)[1] === "sets") return { code: "playlist-link", reason: "That's a SoundCloud playlist, not a song" };
        return null;
      },
      hosts: { frame: ["https://w.soundcloud.com"], script: ["https://w.soundcloud.com", "https://soundcloud.com"] },
      player: "ui/soundcloud.js",
    },
  ];

  // --- Block-240  Song keys
  const _byShort = Object.create(null);
  for (const s of SERVICES) _byShort[s.short] = s;

  const KEY_MAX = 64;   // the same as songIdMaxLength in the rules of the room
  function _validId(svc, id) { return !!svc && typeof id === "string" && svc.idRule.test(id) && (svc.short + SEP + id).length <= KEY_MAX; }

  function key(short, id) {
    const svc = (typeof short === "string") ? _byShort[short] : null;
    return _validId(svc, id) ? svc.short + SEP + id : null;
  }
  function parts(k) {
    if (typeof k !== "string") return null;
    const i = k.indexOf(SEP);
    if (i <= 0) return null;
    const svc = _byShort[k.slice(0, i)];
    const id = k.slice(i + 1);
    return _validId(svc, id) ? { service: svc.short, id: id } : null;
  }
  function isKey(k) { return parts(k) !== null; }
  function idOf(k) { const p = parts(k); return p ? p.id : null; }
  function serviceOf(k) { const p = parts(k); return p ? p.service : null; }

  // --- Block-241  From link to song, and back
  const NOT_A_SONG = { code: "bad-link", reason: "not a song link" };
  function readLink(text) {
    let u;
    try { u = new URL(String(text)); } catch (e) { return { key: null, code: NOT_A_SONG.code, reason: NOT_A_SONG.reason }; }
    for (const s of SERVICES) {
      let id = null;
      try { id = s.reads(u); } catch (e) { id = null; }
      if (!id) continue;
      const k = key(s.short, id);
      if (k) return { key: k };
      if (typeof id === "string" && s.idRule.test(id)) return { key: null, code: "too-long", reason: "This link is too long to play" };
    }
    for (const s of SERVICES) {
      let r = null;
      try { r = typeof s.refuses === "function" ? s.refuses(u) : null; } catch (e) { r = null; }
      if (r && r.code && r.reason) return { key: null, code: r.code, reason: r.reason };
    }
    return { key: null, code: NOT_A_SONG.code, reason: NOT_A_SONG.reason };
  }
  function fromLink(text) { return readLink(text).key; }

  function _with(k, f) { const p = parts(k); return p ? _byShort[p.service][f](p.id) : null; }
  function linkOf(k) { return _with(k, "link"); }
  function pictureOf(k) { return _with(k, "picture"); }
  function titleLookupOf(k) { return _with(k, "title"); }

  // What people see while there is no title yet. Never show them the key itself.
  function shownAs(k) {
    const p = parts(k);
    return p ? p.id : "";
  }

  function services() {
    return SERVICES.map((s) => ({ short: s.short, name: s.name, always: !!s.always, allowInfo: s.allowInfo || null,
      idRule: String(s.idRule), example: s.example,
      hosts: { frame: s.hosts.frame.slice(), script: s.hosts.script.slice() }, player: s.player }));
  }

  // --- Block-242  Who can tell where a song is blocked
  function regionSources() {
    const out = [];
    for (const s of SERVICES) {
      const r = s.regions;
      if (!r || !Array.isArray(r.sources)) continue;
      for (const x of r.sources) {
        out.push({ short: s.short, id: x.id, name: x.name, key: !!x.key, referrer: x.referrer || null,
          dailyIds: (typeof x.dailyIds === "number") ? x.dailyIds : null, servers: Array.isArray(x.servers) ? x.servers.slice() : null,
          many: (typeof x.many === "number") ? x.many : null, url: x.url, read: x.read });
      }
    }
    return out;
  }
  // In which order this device asks. A source is ready when it needs no key, or when the key is there. The favourite
  // goes
  // first if it is ready, and else the first one that is. With fallback off, only that one is asked.
  // MetadataService skips a source that does not answer, this does not.
  function regionOrder(short, opts) {
    const o = opts || {};
    const mine = regionSources().filter((x) => x.short === short);
    const ready = (x) => !x.key || o.keyHeld === true;
    const chosen = (typeof o.favourite === "string" && o.favourite) ? (mine.find((x) => x.id === o.favourite) || null) : null;
    const fav = (chosen && ready(chosen)) ? chosen : (mine.find(ready) || null);
    const fallback = o.fallback !== false;
    const ids = !fav ? [] : (fallback ? [fav.id].concat(mine.filter((x) => x.id !== fav.id).map((x) => x.id)) : [fav.id]);
    return { ids: ids, favourite: fav ? fav.id : null, chosen: chosen ? chosen.id : null, chosenReady: !!(chosen && ready(chosen)), fallback: fallback };
  }
  function _apiKeyRow(short) { const s = (typeof short === "string") ? _byShort[short] : null; return (s && s.regions && s.regions.apiKey) || null; }
  function apiKeyOf(short) {
    const k = _apiKeyRow(short);
    return k ? { label: k.label, placeholder: k.placeholder, refused: k.refused, note: k.note } : null;
  }
  function isApiKey(short, text) { const k = _apiKeyRow(short); return !!k && typeof text === "string" && k.rule.test(text); }

  return {
    SEP, KEY_MAX, services,
    key, parts, isKey, idOf, serviceOf,
    fromLink, readLink,
    linkOf, pictureOf, titleLookupOf, shownAs,
    regionOrder,
    regionSources, apiKeyOf, isApiKey,
  };
})();
