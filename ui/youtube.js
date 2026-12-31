// File-085  YouTube player
// Job:      the only file that knows the player of YouTube: it loads its script and turns its calls, states and errors into the
//           words of ui/songplayer.js
// Rules:    Rule-059  Report a song only when you are sure
// Lessons:  -
// History:  -

// --- Block-584  States, errors and script
// Rules:    Rule-113  Keep the script tags plain, and in their order
const YouTubePlayer = (() => {
  "use strict";
  const SHORT = "yt";
  const API = "https://www.youtube.com/iframe_api";
  const INIT_RETRY_MS = 500;
  const STATE_WORD = { "-1": "unstarted", "0": "ended", "1": "playing", "2": "paused", "3": "buffering", "5": "cued" };
  // 100: the video is gone. 101 and 150: it may not play here, but YouTube does not say why. Every other number is
  // the problem of this person, so it has no reason.
  const _REASON_FOR_CODE = {
    100: "not-allowed",
    101: "not-allowed",
    150: "not-allowed",
  };
  const _DATA_CODES = { 101: true, 150: true };
  const _DATA_REASON = { restricted: "blocked-for-me", other: "not-allowed" };
  // geo: where the song is blocked, as far as this device knows. That only chooses between the two reasons, and the
  // room
  // counts both the same. We never look at the country of the person.
  function reasonFor(code, geo) {
    const r = _REASON_FOR_CODE[code] || null;
    if (!r || !_DATA_CODES[code] || !geo || typeof geo !== "object") return r;
    if (geo.embeddable === false) return _DATA_REASON.other;
    const restricted = Array.isArray(geo.allowed) || (Array.isArray(geo.blocked) && geo.blocked.length > 0);
    return restricted ? _DATA_REASON.restricted : _DATA_REASON.other;
  }
  function _savedGeo(id) {
    try {
      if (!id || typeof MetadataService === "undefined" || !MetadataService.heldGeo) return null;
      return MetadataService.heldGeo(Songs.key(SHORT, id));
    } catch (e) { return null; }
  }
  function wordFor(n) { return STATE_WORD[String(n)] || null; }

  function _loadScript() {
    try {
      if (typeof document === "undefined" || !document.createElement || !document.currentScript) return;
      window.onYouTubeIframeAPIReady = function () { try { if (typeof Logger !== "undefined") Logger.debug("YouTube API ready"); } catch (e) {} };
      const s = document.createElement("script");
      s.src = API;
      // Next to our own script line, so it loads just as early.
      const at = document.currentScript;
      if (at && at.parentNode) at.parentNode.insertBefore(s, at.nextSibling);
    } catch (e) {}
  }
  function available() { return !!(typeof window !== "undefined" && window.YT && window.YT.Player); }

  // --- Block-585  The player
  // Every reading asks YouTube at that moment.
  function make(box, opts, on) {
    const o = opts || {}, cb = on || {};
    let p = null, isReady = false, retry = null, destroyed = false;
    let current = o.id || null;   // the last song we loaded: an error is about this one
    const mountId = SHORT + "-" + ((box && box.id) || "player");
    let mount = null;
    // YouTube puts its own frame in the place of this element, so never hand over the box itself.
    try { mount = document.createElement("div"); mount.id = mountId; box.appendChild(mount); } catch (e) { mount = null; }
    const cfg = o.preview
      ? { width: "100%", height: "100%", videoId: o.id || "", playerVars: { autoplay: 1, controls: 1, mute: o.startMuted ? 1 : 0, playsinline: 1, rel: 0 } }
      : { height: "300", width: "100%", videoId: o.id || "", playerVars: { autoplay: 1, controls: 1, mute: o.startMuted ? 1 : 0 } };
    cfg.events = {
      onReady: () => { isReady = true; if (typeof cb.ready === "function") cb.ready(); },
      onStateChange: (e) => { if (typeof cb.state === "function") cb.state(wordFor(e && e.data)); },
      onError: (e) => {
        const code = e && e.data;
        if (typeof cb.failed === "function") cb.failed(reasonFor(code, _savedGeo(current)), "YouTube error " + code);
      },
    };
    function _build() {
      retry = null;
      if (destroyed) return;
      if (!available()) { retry = setTimeout(_build, INIT_RETRY_MS); return; }
      p = new YT.Player(mountId, cfg);
    }
    _build();
    const fn = (name) => p && typeof p[name] === "function";
    return {
      load(id, startSec) { current = id || null; p.loadVideoById({ videoId: id, startSeconds: startSec }); },
      play() { p.playVideo(); },
      pause() { p.pauseVideo(); },
      seek(sec) { p.seekTo(sec, true); },
      stop() { p.stopVideo(); },
      setVolume(n) { p.setVolume(n); },
      mute() { p.mute(); },
      unmute() { p.unMute(); },
      show(onOff) { try { const f = document.getElementById(mountId); if (f) f.style.display = onOff ? "" : "none"; } catch (e) {} },
      destroy() { destroyed = true; if (retry) { clearTimeout(retry); retry = null; } if (p) p.destroy(); },
      ready() { return isReady && !!p; },
      id() { if (!fn("getVideoData")) return null; const vd = p.getVideoData(); return (vd && vd.video_id) ? vd.video_id : null; },
      title() { if (!fn("getVideoData")) return null; const vd = p.getVideoData(); return (vd && vd.title) ? vd.title : null; },
      time() { return fn("getCurrentTime") ? p.getCurrentTime() : null; },
      length() { if (!fn("getDuration")) return 0; return p.getDuration(); },
      state() { return fn("getPlayerState") ? wordFor(p.getPlayerState()) : null; },
      volume() { return fn("getVolume") ? p.getVolume() : null; },
      muted() { return fn("isMuted") ? p.isMuted() : null; },
    };
  }

  _loadScript();
  const impl = { available, make };
  if (typeof SongPlayer !== "undefined") SongPlayer.register(SHORT, impl);
  return { SHORT, available, make, reasonFor, wordFor, _REASON_FOR_CODE, _DATA_CODES, _DATA_REASON, STATE_WORD };
})();
