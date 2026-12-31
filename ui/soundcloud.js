// File-084  SoundCloud player
// Job:      the only file that knows the player of SoundCloud, and turns it into the words of ui/songplayer.js
// Rules:    Rule-059  Report a song only when you are sure
// Lessons:  -
// History:  History-001  The room keeps one SoundCloud player

// --- Block-580  Script, look, and how long it can play
// Rules:    Rule-113  Keep the script tags plain, and in their order
const SoundCloudPlayer = (() => {
  "use strict";
  const SHORT = "sc";
  const API = "https://w.soundcloud.com/player/api.js";
  const WIDGET = "https://w.soundcloud.com/player/";
  const POLL_MS = 250;
  const INIT_RETRY_MS = 500;
  const READY_WAIT_MS = 5000;   // no "ready" this long after loading: make a new frame, once for each song
  const LOOK = { auto_play: true, hide_related: true, show_artwork: true, visual: true, buying: false, sharing: false, download: false };
  const EV = { READY: "ready", PLAY: "play", PAUSE: "pause", FINISH: "finish", SEEK: "seek", PLAY_PROGRESS: "playProgress", ERROR: "error" };
  function _ev(name) { try { return (SC.Widget.Events && SC.Widget.Events[name]) || EV[name]; } catch (e) { return EV[name]; } }

  function _loadScript() {
    try {
      if (typeof document === "undefined" || !document.createElement || !document.currentScript) return;
      const s = document.createElement("script");
      s.src = API;
      const at = document.currentScript;
      if (at && at.parentNode) at.parentNode.insertBefore(s, at.nextSibling);
    } catch (e) {}
  }
  function available() { return typeof SC !== "undefined" && !!SC && typeof SC.Widget === "function"; }
  function _link(id) { try { return Songs.linkOf(Songs.key(SHORT, id)); } catch (e) { return null; } }
  function _src(link) {
    return WIDGET + "?url=" + encodeURIComponent(link) + Object.keys(LOOK).map((k) => "&" + k + "=" + LOOK[k]).join("");
  }
  // Of a paid song SoundCloud may play only 30 seconds. Then those 30 seconds are its length.
  function playableMs(sound, durationMs) {
    let ms = (typeof durationMs === "number" && isFinite(durationMs) && durationMs > 0) ? durationMs : 0;
    try {
      if (!sound || typeof sound !== "object") return ms;
      const tr = (sound.media && Array.isArray(sound.media.transcodings)) ? sound.media.transcodings : [];
      const snips = tr.filter((t) => t && t.snipped === true && typeof t.duration === "number" && t.duration > 0).map((t) => t.duration);
      const shorter = (typeof sound.duration === "number" && typeof sound.full_duration === "number" && sound.duration > 0 &&
        sound.duration < sound.full_duration) ? sound.duration : null;
      if (snips.length) return Math.min.apply(null, snips.concat(ms > 0 ? [ms] : []));
      if (shorter !== null && (sound.policy === "SNIP" || snips.length || ms === 0 || ms > shorter)) return shorter;
    } catch (e) {}
    return ms;
  }

  // --- Block-581  A copy of its answers
  // SoundCloud answers every question later. So we ask four times a second and keep the answers in "copy". Milliseconds
  // in here, seconds outside.
  function make(box, opts, on) {
    const o = opts || {}, cb = on || {};
    const mountId = SHORT + "-" + ((box && box.id) || "player");
    const reuse = !o.preview;   // the room keeps one frame, a preview gets a new one each time
    let el = null, w = null, retry = null, poll = null, destroyed = false, toldReady = false;
    let visible = !!o.id;
    let gen = 0;   // the number of the frame: what an old frame still says does not count
    let reloading = false;   // the next song loads: do not believe what the old one says
    let halted = false;   // the box said stop: if it starts anyway, pause it again
    let volSeq = 0, playSeq = 0;   // the number of the last command. An answer to an older question does not count
    const copy = { ready: false, id: null, soundId: null, title: null, ms: 0, lengthMs: 0, state: "unstarted", volume: 100,
      muted: !!o.startMuted, applied: null };
    let loading = null;   // asked for, but we have not heard it play yet
    let wantStartMs = null;   // start here when it plays, in ms
    let waiting = null;
    let lastId = null;
    let loadSeq = 0;
    let readyWait = null;
    let freshFor = null;   // this song had its new frame already
    let startAsked = 0, startAt = 0;
    let heardPlay = false;

    function _say(m) { try { if (typeof Logger !== "undefined") Logger.debug("SoundCloud: " + m); } catch (e) {} }
    function _tell(m) { try { if (typeof Logger !== "undefined") Logger.info("SoundCloud: " + m); } catch (e) {} }
    function _report(word) { if (typeof cb.state === "function") cb.state(word); }
    let _errLoggedFor;
    // SoundCloud never says why a song fails, so nothing is reported. What it does tell goes in the log, once for each
    // song.
    function _errorFields() {
      const song = copy.id || loading || lastId || null;
      if (song === _errLoggedFor) return;
      _errLoggedFor = song;
      let key = "no song";
      try { if (song) key = Songs.key(SHORT, song) || song; } catch (e) { key = String(song); }
      const show = (v) => (v === undefined ? "absent" : JSON.stringify(v));
      try {
        w.getCurrentSound((x) => {
          if (!x || typeof x !== "object") { _tell("error on " + key + " — the widget holds no sound"); return; }
          _tell("error on " + key + " — policy " + show(x.policy) + ", access " + show(x.access) + ", embeddable_by " +
            show(x.embeddable_by) + ", sharing " + show(x.sharing) + ", streamable " + show(x.streamable));
        });
      } catch (e) { _tell("error on " + key + " — its sound could not be read: " + (e && e.message)); }
    }
    function _applyVolume() {
      volSeq++;
      const v = copy.muted ? 0 : copy.volume;
      try { if (w) { w.setVolume(v); copy.applied = v; } } catch (e) {}
    }
    // Really out of the page, or it can go on playing without anyone seeing it.
    function _remove() {
      gen++;
      if (retry) { clearTimeout(retry); retry = null; }
      if (readyWait) { clearTimeout(readyWait); readyWait = null; }
      if (poll) { clearTimeout(poll); poll = null; }
      waiting = null; wantStartMs = null; loading = null; reloading = false;
      try { if (w) for (const k of Object.keys(EV)) w.unbind(_ev(k)); } catch (e) {}
      w = null; copy.ready = false; copy.applied = null; copy.soundId = null;
      try { if (el && el.parentNode) el.parentNode.removeChild(el); } catch (e) {}
      el = null;
    }
    function refresh(then, fromPoll) {
      if (!w || reloading) return;
      const mine = gen, widget = w, vs = volSeq, ps = playSeq;
      let n = 5, sound = null, dur = 0, paused = null, vol = null;
      const done = () => {
        if (--n !== 0 || mine !== gen || reloading) return;
        copy.lengthMs = playableMs(sound, dur);
        copy.title = (sound && typeof sound.title === "string" && sound.title) ? sound.title : copy.title;
        // It plays another song by itself, for example a related one. We then name no song, and the check repairs it.
        if (sound && sound.id !== undefined && copy.soundId !== null && sound.id !== copy.soundId && copy.id) {
          _say("another track in the widget, by itself: " + (sound.title || sound.id));
          copy.id = null;
        }
        // Someone changed the volume inside SoundCloud's own window.
        if (typeof vol === "number" && vs === volSeq && copy.applied !== null && Math.abs(vol - copy.applied) > 1) {
          if (vol === 0) copy.muted = true; else { copy.volume = Math.round(vol); copy.muted = false; }
          copy.applied = vol;
        }
        if (fromPoll && typeof paused === "boolean" && ps === playSeq && copy.soundId !== null && loading === null) {
          if (!paused && copy.state !== "playing" && copy.state !== "buffering") { copy.state = "playing"; _report("playing"); }
          else if (paused && copy.state === "playing") { copy.state = "paused"; _report("paused"); }
        }
        if (typeof then === "function") then(sound);
      };
      try { widget.getCurrentSound((x) => { sound = x; done(); }); } catch (e) { done(); }
      try { widget.getDuration((ms) => { dur = ms; done(); }); } catch (e) { done(); }
      try { widget.getPosition((ms) => { if (mine === gen && !reloading && typeof ms === "number" && isFinite(ms)) copy.ms = ms; done(); }); } catch (e) { done(); }
      try { widget.isPaused((p) => { paused = p; done(); }); } catch (e) { done(); }
      try { widget.getVolume((v) => { vol = v; done(); }); } catch (e) { done(); }
    }
    function startPoll() {
      if (poll || destroyed) return;
      const mine = gen;
      const tick = () => { poll = null; if (destroyed || mine !== gen || !w) return; refresh(null, true); poll = setTimeout(tick, POLL_MS); };
      poll = setTimeout(tick, POLL_MS);
    }
    function _own(sound) {
      if (!loading) return;
      copy.id = loading;
      copy.soundId = (sound && sound.id !== undefined) ? sound.id : null;
    }

    // --- Block-582  Load a song
    function _ready() {
      if (readyWait) { clearTimeout(readyWait); readyWait = null; }
      freshFor = null;
      copy.ready = true;
      reloading = false;
      _applyVolume();
      startPoll();
      if (loading) refresh((sound) => {
        if (!copy.id) { _own(sound); }
        // Loaded but not playing: "cued". The check starts it.
        if (reuse && copy.id && copy.state === "buffering" && !heardPlay) { copy.state = "cued"; _report("cued"); }
      });
      if (!toldReady) { toldReady = true; if (typeof cb.ready === "function") cb.ready(); }
    }
    // SoundCloud stays silent? Make a new frame at the right place, once for each song. After that just wait.
    function _waitReady(id) {
      if (!reuse) return;
      if (readyWait) clearTimeout(readyWait);
      const mine = gen, seq = loadSeq;
      readyWait = setTimeout(() => {
        readyWait = null;
        if (destroyed || mine !== gen || seq !== loadSeq || copy.ready || loading !== id || freshFor === id) return;
        freshFor = id;
        const at = Math.max(0, startAsked + (Date.now() - startAt));
        _tell("no ready " + (READY_WAIT_MS / 1000) + " s after loading " + Songs.key(SHORT, id) + " — its frame replaced by a fresh one, at " +
          (at / 1000).toFixed(1) + " s (once for this song)");
        _remove();
        loading = id; lastId = id; wantStartMs = at > 0 ? at : null;
        _open(id);
      }, READY_WAIT_MS);
    }
    function _bind(widget, mine) {
      const on = (name, fn) => widget.bind(_ev(name), (e) => { if (mine === gen && widget === w && (name === "READY" || !reloading)) fn(e); });
      on("READY", _ready);
      on("PLAY", () => {
        if (halted) { try { w.pause(); } catch (e) {} return; }
        heardPlay = true;
        // Only now we can go to the right place in the song.
        if (wantStartMs !== null) { const s = wantStartMs; wantStartMs = null; try { w.seekTo(s); } catch (e) {} copy.ms = s; }
        refresh((sound) => {
          if (loading) { _own(sound); loading = null; }
          copy.state = "playing";
          _report("playing");
        });
      });
      on("PAUSE", () => { copy.state = "paused"; _report("paused"); });
      on("FINISH", () => {
        copy.state = "ended";
        _report("ended");
        // Only a preview throws its frame away at the end.
        if (!reuse && mine === gen) _remove();
      });
      on("SEEK", (e) => { if (e && typeof e.currentPosition === "number") copy.ms = e.currentPosition; });
      on("PLAY_PROGRESS", (e) => { if (e && typeof e.currentPosition === "number") copy.ms = e.currentPosition; });
      on("ERROR", () => {
        _errorFields();
        if (typeof cb.failed === "function") cb.failed(null, "SoundCloud gave no code");
      });
    }
    function _open(id) {
      if (destroyed || !box) return;
      const link = _link(id);
      if (!link) return;
      if (!available()) {
        waiting = id;
        retry = setTimeout(() => { retry = null; const q = waiting; waiting = null; if (q && !destroyed) _open(q); }, INIT_RETRY_MS);
        return;
      }
      try {
        el = document.createElement("iframe");
        el.id = mountId;
        el.setAttribute("allow", "autoplay");
        el.setAttribute("frameborder", "0");
        el.setAttribute("scrolling", "no");
        el.setAttribute("title", "SoundCloud");
        if (el.style) el.style.display = visible ? "" : "none";
        el.setAttribute("src", _src(link));
        box.appendChild(el);
      } catch (e) { el = null; _say("no frame made: " + (e && e.message)); return; }
      try { w = SC.Widget(el); _bind(w, gen); _waitReady(id); } catch (e) { _say("its widget refused: " + (e && e.message)); _remove(); }
    }
    // SoundCloud says "ready" only for the first song in a frame. For every later song, this callback is the only sign.
    // Without it the song keeps loading for ever.
    function _reload(id) {
      const link = _link(id);
      if (!link) return;
      reloading = true; copy.ready = false; copy.soundId = null;
      if (poll) { clearTimeout(poll); poll = null; }
      const mine = loadSeq, g = gen;
      const callback = () => { if (mine === loadSeq && g === gen && w && reloading) _ready(); };
      try { w.load(link, Object.assign({}, LOOK, { callback })); _waitReady(id); }
      catch (e) { _say("its widget refused the next track: " + (e && e.message)); _remove(); loading = id; lastId = id; _open(id); }
    }
    function _load(id, startSec) {
      const into = reuse && w && el && !waiting;
      if (!into) _remove();
      wantStartMs = (typeof startSec === "number" && startSec > 0) ? Math.round(startSec * 1000) : null;
      loadSeq++; startAsked = wantStartMs || 0; startAt = Date.now(); heardPlay = false;
      loading = id; lastId = id; copy.id = null; copy.ms = 0; copy.lengthMs = 0; copy.title = null;
      halted = false; playSeq++;
      copy.state = "buffering";
      if (into) _reload(id); else _open(id);
      _report("buffering");   // only after loading began, because whoever hears this looks at once
    }
    if (o.id) { loading = o.id; lastId = o.id; _open(o.id); }

    // --- Block-583  What the box may call
    return {
      load(id, startSec) { _load(id, startSec); },
      // A preview that ended opens again. The room does not: it loads its next song itself.
      play() {
        halted = false; playSeq++;
        try {
          if (w && copy.ready) w.play();
          else if (!w && !waiting && o.preview && lastId && !destroyed) _load(lastId, copy.ms / 1000);
        } catch (e) {}
      },
      pause() { halted = true; playSeq++; try { if (w && copy.ready) w.pause(); } catch (e) {} },
      // Not ready yet? Then this becomes the start of the song.
      seek(sec) {
        const ms = Math.round(sec * 1000);
        if (w && copy.ready) { try { w.seekTo(ms); } catch (e) {} copy.ms = ms; if (loading) wantStartMs = ms > 0 ? ms : null; }
        else if (loading) { wantStartMs = ms > 0 ? ms : null; startAsked = ms; startAt = Date.now(); }
      },
      stop() {
        halted = true; playSeq++;
        waiting = null;
        if (retry) { clearTimeout(retry); retry = null; }
        if (!reuse) _remove();
        else { try { if (w && copy.ready) w.pause(); } catch (e) {} }
        loading = null; wantStartMs = null;
        copy.ms = 0; if (copy.state !== "unstarted") copy.state = "paused";
      },
      setVolume(n) { copy.volume = n; if (!copy.muted) _applyVolume(); },
      mute() { copy.muted = true; _applyVolume(); },
      unmute() { copy.muted = false; _applyVolume(); },
      show(onOff) { visible = !!onOff; if (el && el.style) el.style.display = onOff ? "" : "none"; },
      shown() { return visible; },
      release() { halted = true; _remove(); copy.ms = 0; if (copy.state !== "unstarted") copy.state = "paused"; },
      // Always ready: a load waits here by itself.
      destroy() { destroyed = true; _remove(); },
      ready() { return !destroyed; },
      id() { return copy.id; },
      title() { return copy.title; },
      time() { return copy.ms / 1000; },
      length() { return copy.lengthMs / 1000; },
      state() { return copy.state; },
      volume() { return copy.volume; },
      muted() { return copy.muted; },
    };
  }

  _loadScript();
  const impl = { available, make };
  if (typeof SongPlayer !== "undefined") SongPlayer.register(SHORT, impl);
  return { SHORT, POLL_MS, LOOK, available, make, playableMs };
})();
