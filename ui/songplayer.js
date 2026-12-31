// File-083  Song player
// Job:      gives a screen one box that plays songs of every music service, and keeps the player in it right
// Rules:    Rule-116  Name a music service only in the song table
//           Rule-068  Only the check corrects a player
// Lessons:  -
// History:  -

// --- Block-575  Which services there are
// The player file of a service signs in here with { available(), make(box, opts, on) }.
// opts: { id, startMuted, preview }. on: ready(), state(word), failed(reason, detail). detail is only for the log.
// make gives back load(id, startSec), play, pause, seek(sec), stop, setVolume(0 to 100), mute, unmute, show(on), destroy, and
// the readings ready, id, title, time, length, state, volume, muted. Times are in seconds. A reading answers at once, never
// later. If it needs them: shown(), when it stays hidden until its first song, and release(), to clean up on leaving the room.
const SongPlayer = (() => {
  "use strict";
  const _impl = Object.create(null);
  const _order = [];
  const WORDS = ["unstarted", "buffering", "playing", "paused", "ended", "cued"];   // the only words for a state

  function register(short, impl) {
    if (typeof short !== "string" || !short || !impl || typeof impl.make !== "function") return false;
    if (!_impl[short]) _order.push(short);
    _impl[short] = impl;
    return true;
  }
  function registered() { return _order.slice(); }
  function _partsOf(key) { try { return (typeof Songs !== "undefined" && Songs.parts) ? Songs.parts(key) : null; } catch (e) { return null; } }
  function plays(key) {
    const p = _partsOf(key);
    return !!(p && _impl[p.service]);
  }
  function available(key) {
    const p = _partsOf(key);
    const impl = p ? _impl[p.service] : null;
    try { return !!(impl && (typeof impl.available !== "function" || impl.available())); } catch (e) { return false; }
  }

  const LOAD_WAIT_MS = 30000;   // a load gets this long before we call it the wrong song
  const RETRY_MS = 4000;   // do not give the same play or place again within this time
  const DRIFT_S = 10;   // so many seconds from the place of the room is too far

  // --- Block-576  One box and its players
  // With opts.song (a preview) it makes only the player for that song. Without it (the room) it makes one of every
  // service,
  // still empty.
  function make(box, opts, on) {
    const o = opts || {}, cb = on || {};
    const handles = Object.create(null);
    let showing = null;   // the service that you see now; null: nothing was loaded yet
    const bp = {};
    const dev = { level: null, muted: !!o.startMuted };   // the volume of this device
    const exp = Object.create(null);   // what we last asked of each player. Something else? Then the player did it, or the person in the window of the player
    const held0 = Object.create(null);   // players that we keep silent
    const pending = Object.create(null);   // the song that we asked for and do not see yet
    const said = Object.create(null);   // already in the log, until it is right again
    const gave = Object.create(null);   // when we last gave a play or a place
    const loaded = Object.create(null);
    let last = null, lastAct = null;   // what the screen wants, the last time it told us. null: a preview
    function _exp(s) { return exp[s] || (exp[s] = { play: null, level: null, muted: !!o.startMuted }); }
    function _made() { return _order.filter((s) => !!handles[s]); }
    function _make(short, id) {
      const impl = _impl[short];
      if (!impl) return null;
      if (handles[short]) return handles[short];
      // Only listen to the player that you see. The one we just stopped can still say "ended", and that is not about
      // this song.
      const heard = () => showing === null || showing === short;
      // A word counts as a reading: some players tell something before you can read it.
      const after = (w) => { if (last || (!heard() && (w === "playing" || w === "buffering"))) bp.check(undefined, undefined, { short, word: w }); };
      _exp(short);
      const h = impl.make(box, { id: id || null, startMuted: !!o.startMuted, preview: !!o.preview }, {
        ready: () => { if (typeof cb.ready === "function") cb.ready(bp, short); if (last) bp.check(); },
        state: (w) => {
          if (w === "playing" && loaded[short]) loaded[short].played = true;
          if (heard() && typeof cb.state === "function") cb.state(WORDS.indexOf(w) >= 0 ? w : null, bp, short);
          after(w);
        },
        failed: (reason, detail) => {
          if (heard() && typeof cb.failed === "function") cb.failed(typeof reason === "string" && reason ? reason : null, bp, short, typeof detail === "string" ? detail : null);
          if (last) bp.check();
        },
      });
      if (h) handles[short] = h;
      return h || null;
    }
    function _shown(s) {
      if (showing !== null) return showing === s;
      const h = handles[s];
      try { return !!h && (typeof h.shown !== "function" || h.shown()); } catch (e) { return false; }
    }
    function _held() { return !!(last && last.held); }
    function _acting() { return showing && handles[showing] ? [handles[showing]] : _made().map((s) => handles[s]); }
    function _live() { return _made().filter((s) => _shown(s) && !_held()); }
    function _read(f, none) {
      const hs = _acting();
      let v = none;
      for (const h of hs) { v = f(h); if (v !== null && v !== undefined && v !== none) return v; }
      return v;
    }
    function _toSilent(s) {
      const h = handles[s], e = _exp(s);
      held0[s] = true;
      if (e.muted !== true) { try { h.mute(); } catch (x) {} e.muted = true; }
    }
    // Back on the screen: give it the volume of this device again.
    function _toLive(s) {
      const h = handles[s], e = _exp(s);
      held0[s] = false;
      if (dev.level !== null && e.level !== dev.level) { try { h.setVolume(dev.level); } catch (x) {} e.level = dev.level; }
      if (dev.muted) { if (e.muted !== true) { try { h.mute(); } catch (x) {} e.muted = true; } }
      else { try { h.unmute(); } catch (x) {} e.muted = false; }
    }
    function _say(s, kind, what) {
      const k = s + ":" + kind;
      if (said[k]) return;
      said[k] = true;
      try { if (typeof Logger !== "undefined") Logger.info("Player: corrected " + s + " — " + what); } catch (x) {}
    }
    function _right(s, kind) { said[s + ":" + kind] = false; }
    function _mayGive(s, kind) { const k = s + ":" + kind, t = Date.now(); if (gave[k] && t - gave[k] < RETRY_MS) return false; gave[k] = t; return true; }
    const _num = (x) => (typeof x === "number" && isFinite(x) ? x : null);
    const _f1 = (x) => Number(x).toFixed(1);

    if (o.song) {
      const p = _partsOf(o.song);
      if (p && _make(p.service, p.id)) showing = p.service;
    } else {
      for (const s of _order) _make(s, null);
    }

    // --- Block-577  Load, play and volume
    // Loading a song of another service switches: the old player stops, hides and goes silent.
    bp.plays = plays;
    bp.ready = function (key) {
      if (key) { const p = _partsOf(key); const h = p ? handles[p.service] : null; return !!(h && h.ready()); }
      const hs = _acting();
      return hs.length > 0 && hs.every((h) => h.ready());
    };
    bp.load = function (key, startSec) {
      const p = _partsOf(key);
      const h = p ? (handles[p.service] || _make(p.service, null)) : null;
      if (!h) return false;
      if (showing !== p.service) {
        for (const s of _made()) {
          if (s === p.service) continue;
          try { if (s === showing) { handles[s].stop(); _exp(s).play = false; } handles[s].show(false); } catch (e) {}
          try { _toSilent(s); } catch (e) {}
        }
        // A player that you see already gets no show(): it must notice nothing.
        try { if (showing || (typeof h.shown === "function" && !h.shown())) h.show(true); } catch (e) {}
      }
      showing = p.service;
      // The new song starts here. Players already report while they load, and what we wanted before, like "it is over",
      // does
      // not count for this song.
      if (last) last = Object.assign({}, last, { song: key, held: false });
      _right(p.service, "play");
      pending[p.service] = { id: p.id, at: Date.now() };
      loaded[p.service] = { at: Date.now(), played: false };
      gave[p.service + ":start"] = Date.now();   // so the check does not start it a second time
      h.load(p.id, startSec);
      _exp(p.service).play = true;
      const e0 = _exp(p.service);
      if (held0[p.service] || e0.level !== dev.level || e0.muted !== dev.muted) { try { _toLive(p.service); } catch (e) {} }
      return true;
    };
    bp.play = function () { for (const s of (showing ? [showing] : _made())) { if (!handles[s]) continue; handles[s].play(); _exp(s).play = true; } };
    bp.pause = function () { for (const s of (showing ? [showing] : _made())) { if (!handles[s]) continue; handles[s].pause(); _exp(s).play = false; } };
    bp.stop = function () { for (const s of (showing ? [showing] : _made())) { if (!handles[s]) continue; handles[s].stop(); _exp(s).play = false; } };
    bp.seek = function (sec) { for (const h of _acting()) h.seek(sec); };
    bp.setVolume = function (n) { dev.level = n; for (const s of _live()) { handles[s].setVolume(n); _exp(s).level = n; } };
    bp.mute = function () { dev.muted = true; for (const s of _live()) { handles[s].mute(); _exp(s).muted = true; } };
    bp.unmute = function () { dev.muted = false; for (const s of _live()) { handles[s].unmute(); _exp(s).muted = false; } };
    bp.destroy = function () { last = null; for (const s of _made()) { try { handles[s].destroy(); } catch (e) {} } };
    // The room is left.
    bp.release = function () {
      last = null; lastAct = null;
      for (const s of _made()) {
        const h = handles[s];
        try { if (typeof h.release === "function") h.release(); else h.stop(); } catch (e) {}
        _exp(s).play = false; pending[s] = null;
      }
    };
    // The person changed the volume in the window of the player itself. Then that is the volume of this device now.
    function _chosen() {
      let got = null;
      for (const s of _made()) {
        if (!_shown(s)) continue;
        const h = handles[s], e = _exp(s);
        let lv, m;
        try { lv = h.volume(); m = h.muted(); } catch (x) { continue; }
        if (typeof lv !== "number" || typeof e.level !== "number" || _held() || held0[s]) continue;
        if (loaded[s] && !loaded[s].played) continue;   // a browser can start a player muted. That is not a choice of the person
        const moved = Math.abs(lv - e.level) > 1 || (typeof e.muted === "boolean" && !!m !== e.muted);
        if (!moved) continue;
        dev.level = Math.round(lv); dev.muted = !!m;
        e.level = dev.level; e.muted = dev.muted;
        got = { level: dev.level, muted: dev.muted, service: s };
        try { if (typeof Logger !== "undefined") Logger.info("Player: volume from " + s + " — " + dev.level + (dev.muted ? ", muted" : "") + ", set inside its own player: now this device's"); } catch (x) {}
      }
      return got;
    }
    bp.chosenVolume = function () { return _chosen(); };

    // --- Block-578  The check
    // want: { song, at, held, aside, len }, from ui/player.js. at: the place in the song now, as a function. held: the
    // song is
    // over here. aside: a preview has paused this player. act: load(key, why) and chose(level, muted). Every repair writes one
    // line in the log: "Player: corrected".
    bp.check = function (want, act, said0) {
      if (want) last = want;
      if (act) lastAct = act;
      const w = last || {};
      const a = lastAct || {};
      const wp = w.song ? _partsOf(w.song) : null;
      const at = (() => { try { return _num(typeof w.at === "function" ? w.at() : w.at); } catch (e) { return null; } })();
      const got = last ? _chosen() : null;
      if (got && typeof a.chose === "function") { try { a.chose(got.level, got.muted, got.service); } catch (e) {} }
      for (const s of _made()) {
        const h = handles[s], e = _exp(s);
        try { if (typeof h.ready === "function" && !h.ready()) continue; } catch (x) { continue; }
        const shown = _shown(s), silent = !shown || !!w.held;
        let st = null;
        try { st = h.state(); } catch (x) {}
        if (said0 && said0.short === s && (said0.word === "playing" || said0.word === "buffering")) st = said0.word;
        // You do not see it, or its song is over: then paused and silent.
        if (silent) {
          const why = shown ? "its song is over (held)" : "not shown (the box shows " + (showing || "nothing") + ")";
          if (st === "playing" || st === "buffering") { try { h.pause(); } catch (x) {} e.play = false; _say(s, "play", "playing while " + why); }
          else _right(s, "play");
          let m = null;
          try { m = h.muted(); } catch (x) {}
          if (!held0[s]) { try { _toSilent(s); } catch (x) {} }
          else if (m === false) { try { h.mute(); } catch (x) {} e.muted = true; _say(s, "sound", "its sound on while " + why); }
          else _right(s, "sound");
          continue;
        }
        if (!last) continue;   // a preview: only the part above
        if (held0[s]) { try { _toLive(s); } catch (x) {} }
        if (w.aside) {
          if (e.play === false && st === "playing") { try { h.pause(); } catch (x) {} _say(s, "play", "playing while the song preview holds it"); }
          continue;
        }
        // The wrong song.
        if (wp) {
          let id = null;
          try { id = h.id(); } catch (x) {}
          const pend = pending[s];
          const coming = !!(pend && pend.id === wp.id && wp.service === s && Date.now() - pend.at < LOAD_WAIT_MS);
          if (wp.service === s && id === wp.id) { pending[s] = null; _right(s, "song"); }
          else if (!coming) {
            let ttl = null;
            try { ttl = id ? null : h.title(); } catch (x) {}
            const shows = id ? Songs.key(s, id) : (ttl ? "another track (\"" + ttl + "\")" : "nothing");
            if (typeof a.load === "function" && _mayGive(s, "song")) {
              let asked = true;
              try { asked = a.load(w.song, "it shows " + shows); } catch (x) {}
              if (asked !== false) _say(s, "song", "it shows " + shows + ", the room plays " + w.song);
            }
            continue;
          }
          if (coming && id !== wp.id) continue;
        } else if (e.play === false && st === "playing") {   // nothing should play
          try { h.pause(); } catch (x) {}
          _say(s, "play", "playing while nothing should");
          continue;
        }
        // It paused by itself.
        if (wp && e.play === true && st === "paused") {
          if (_mayGive(s, "pause")) { try { h.play(); } catch (x) {} _say(s, "pause", "paused while shown, the room playing " + w.song); }
        } else _right(s, "pause");
        // Loaded, but it never started.
        if (wp && e.play === true && st === "cued") {
          if (_mayGive(s, "start")) {
            if (at !== null) { try { h.seek(at); } catch (x) {} }
            try { h.play(); } catch (x) {}
            _say(s, "start", "loaded and not started while shown, the room playing " + w.song);
          }
          continue;
        } else _right(s, "start");
        if (wp && at !== null) {
          let t = null;
          try { t = _num(h.time()); } catch (x) {}
          // Too far from the place of the room. But never go past the end of the song: then it ends again and again.
          if (t !== null && Math.abs(t - at) > DRIFT_S) {
            let cap = _num(w.len);
            if (!(cap > 0)) { try { cap = _num(h.length()); } catch (x) { cap = null; } }
            if (!(cap > 0) || at <= cap - 1) {
              if (_mayGive(s, "seek")) {
                said[s + ":seek"] = false;
                const ld = loaded[s];
                _say(s, "seek", "the player at " + _f1(t) + " s, the room at " + _f1(at) + " s: more than " + DRIFT_S + " s apart (sought to " + _f1(at) + " s" +
                  (ld ? "; " + (Date.now() - ld.at) + " ms after its load" + (ld.played ? "" : ", before it first played") : "") + ")");
                try { h.seek(at); } catch (x) {}
              }
            }
          }
        }
        if (dev.level !== null) {
          let lv = null, m = null;
          try { lv = h.volume(); m = h.muted(); } catch (x) {}
          const wrongLevel = dev.level !== null && typeof lv === "number" && Math.abs(lv - dev.level) > 1;
          const wrongMute = typeof m === "boolean" && m !== dev.muted;
          if (wrongLevel || wrongMute) {
            _say(s, "volume", "the volume " + lv + (m ? " (muted)" : "") + ", this device's " + dev.level + (dev.muted ? " (muted)" : ""));
            e.level = null; e.muted = null;
            try { _toLive(s); } catch (x) {}
          } else _right(s, "volume");
        }
      }
    };

    // --- Block-579  What the player says
    bp.song = function () {
      if (showing && handles[showing]) { const id = handles[showing].id(); return id ? Songs.key(showing, id) : null; }
      for (const s of _made()) { const id = handles[s].id(); if (id) return Songs.key(s, id); }
      return null;
    };
    bp.title = function () { return _read((h) => h.title(), null); };
    bp.time = function () { return _read((h) => h.time(), null); };
    bp.length = function () { return _read((h) => h.length(), 0); };
    bp.state = function () { return _read((h) => h.state(), null); };
    bp.volume = function () { return _read((h) => h.volume(), null); };
    bp.muted = function () { return _read((h) => h.muted(), null); };
    // The song and its length, read together. No name? Then null, never something without a name.
    bp.reading = function () {
      if (!bp.ready()) return null;
      try {
        const k = bp.song();
        const d = bp.length();
        if (!k) return null;
        return { songKey: k, seconds: (typeof d === "number" && isFinite(d)) ? d : 0 };
      } catch (e) { return null; }
    };
    bp.service = function () { return showing; };
    return bp;
  }

  const PLAYER_FILE = /^ui\/[a-z0-9-]+\.js$/;

  return { register, registered, plays, available, make, WORDS, PLAYER_FILE };
})();
