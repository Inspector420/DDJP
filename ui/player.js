// File-076  Player
// Job:      plays the song of the room on this screen, and draws what belongs to it: the line under the video, the cover
//           and the volume. It also paints the background of the room
// Rules:    Rule-068  Only the check corrects a player
//           Rule-038  Go by the playing, not by the song
//           Rule-115  The time of a song is a time of the server
// Lessons:  Lesson-031  Same song, another second: it is the clock
// History:  -

// --- Block-500  Waits and state
const Player = (() => {

  const { refs, volumeState, _playerVol, _bg } = UIBase;
  const H = UIBase.host;

  const SONG_META_POLL_MS      = 500;
  const SONG_META_MAX_POLLS    = 10;
  const PLAYER_LOAD_RETRY_MS    = 500;
  const VOLUME_APPLY_DELAY_MS   = 1000;
  const PLAYER_VOLUME_POLL_MS       = 400;

  let player = null;   // the box of the room, from ui/songplayer.js. Others get it through instance(), and keep no copy
  let _lastNp = null;   // the last thing that Playback told us
  let _lastNpAt = 0;   // when that was
  let _marqueeSeq = 0;

  // --- Block-501  Background of the room
  // The owner of the room sets a link. We check it, load the picture, keep it on this device and paint it. When it
  // cannot be
  // loaded, there is no picture, on purpose.
  // Rules:    Rule-087  Load pictures only from trusted sites
  function _bgLayer() { return document.getElementById("screen-main"); }

  function _applyDisplayDims() {
    const layer = _bgLayer();
    if (!layer) return;
    layer.style.setProperty("--bg-dim", (ChatPrefs.bgDim() / 100).toFixed(2));
    layer.style.setProperty("--panel-dim", (ChatPrefs.panelDim() / 100).toFixed(2));
  }

  // While you drag the slider: show it, but do not save it yet.
  function _setDimVar(varName, percent) {
    const layer = _bgLayer();
    if (layer) layer.style.setProperty(varName, (percent / 100).toFixed(2));
  }

  function _bgUnpaint() {
    const layer = _bgLayer();
    if (layer) { layer.style.backgroundImage = ""; layer.classList.remove("has-bg"); }
    if (_bg.objectUrl) { try { URL.revokeObjectURL(_bg.objectUrl); } catch (e) {} _bg.objectUrl = null; }
    _bg.paintedUrl = null;
  }

  // First paint the new one and then let the old one go, so nothing flashes.
  function _bgPaintBlob(blob, settingUrl) {
    const layer = _bgLayer();
    if (!layer) return;
    let next;
    try { next = URL.createObjectURL(blob); } catch (e) { return; }
    const prev = _bg.objectUrl;
    layer.style.backgroundImage = "url(\"" + next + "\")";
    layer.classList.add("has-bg");
    _bg.objectUrl = next;
    _bg.paintedUrl = settingUrl;
    if (prev) { try { URL.revokeObjectURL(prev); } catch (e) {} }
  }

  function _bgApplyToggle() {
    if (!_bg.roomId) return;
    const on = ChatPrefs.bgOpts().bgOn;
    if (!on) { _bgUnpaint(); return; }
    const cur = (Room.getSettings() || {}).bg || null;
    _bgOnSetting(_bg.roomId, cur, true);
  }

  function _bgResolve(spaceId, safeUrl, mySeq) {
    Promise.resolve(Store.background.load(spaceId)).then((cached) => {
      if (mySeq !== _bg.seq || _bg.roomId !== spaceId) return;   // a newer link came in the meantime
      if (!ChatPrefs.bgOpts().bgOn) return;
      if (cached && cached.url === safeUrl && cached.blob) { _bgPaintBlob(cached.blob, safeUrl); return; }
      fetch(safeUrl).then((res) => {
        if (!res.ok) throw new Error("bg http " + res.status);
        return res.blob();
      }).then((blob) => {
        if (mySeq !== _bg.seq || _bg.roomId !== spaceId) return;
        if (!ChatPrefs.bgOpts().bgOn) return;
        Store.background.persist(spaceId, safeUrl, blob);
        _bgPaintBlob(blob, safeUrl);
      }).catch((e) => { Logger.warn("background: load failed — showing none"); });
    }).catch(() => {});
  }

  // immediate: you came in, or switched backgrounds on. When the owner changes the link we wait 5 seconds, so that
  // five quick
  // changes load one picture.
  function _bgOnSetting(spaceId, rawUrl, immediate) {
    if (_bg.roomId !== spaceId) return;
    _bg.seq++;
    if (_bg.timer) { clearTimeout(_bg.timer); _bg.timer = null; }

    const safeUrl = rawUrl ? Media.safeBgUrl(rawUrl, ChatPrefs.bgOpts().hostAllowed) : null;

    if (!safeUrl) { _bgUnpaint(); return; }
    if (!ChatPrefs.bgOpts().bgOn) { _bgUnpaint(); return; }
    if (safeUrl === _bg.paintedUrl && _bg.objectUrl) return;

    const mySeq = _bg.seq;
    if (immediate) { _bgResolve(spaceId, safeUrl, mySeq); return; }
    _bg.timer = setTimeout(() => {
      _bg.timer = null;
      if (mySeq !== _bg.seq || _bg.roomId !== spaceId) return;
      const live = (Room.getSettings() || {}).bg || null;
      const liveSafe = live ? Media.safeBgUrl(live, ChatPrefs.bgOpts().hostAllowed) : null;
      if (liveSafe !== safeUrl) return;
      _bgResolve(spaceId, safeUrl, mySeq);
    }, 5000);
  }

  function _bgEnterRoom(spaceId) {
    _bg.roomId = spaceId;
    _bg.seq++;
    _bgUnpaint();
    const cur = (Room.getSettings() || {}).bg || null;
    _bgOnSetting(spaceId, cur, true);
  }

  // --- Block-502  The line under the video
  function _setNpLabel(djId, middle) {
    if (!refs.npLabel) return;
    const color = H.rankColor(H._rosterLevel(djId));
    // Only build it when the DJ changes. This runs every 2 seconds, and the picture would flicker.
    if (!refs.npAvatar || refs.npAvatar.dataset.avatarFor !== djId) {
      const nameEl = H.el("span", { text: H.shortName(djId) });
      nameEl.style.color = color;
      nameEl.style.fontWeight = "bold";
      Roster._wireCardTrigger(nameEl, djId);
      refs.npAvatar = H.avatarEl(djId, 22);
      refs.npAvatar.style.marginRight = "6px";
      refs.npAvatar.style.verticalAlign = "middle";
      refs.npAvatar.dataset.avatarFor = djId;
      // The click is on a box around the picture, because the picture itself gets replaced.
      const avBox = H.el("span", {}, [refs.npAvatar]);
      Roster._wireCardTrigger(avBox, djId);
      refs.npAvBox = avBox;
      refs.npMiddle = document.createTextNode(middle);
      refs.npLabel.replaceChildren(
        avBox,
        nameEl,
        refs.npMiddle
      );
    } else {
      if (refs.npMiddle) refs.npMiddle.textContent = middle;
      const url = Media.getAvatarUrl ? Media.getAvatarUrl(djId) : null;
      if (url && refs.npAvatar.tagName === "IMG" && refs.npAvatar.src !== url) refs.npAvatar.src = url;
    }
    // Every time, so a changed rank shows here soon.
    if (refs.npAvBox && H.rankRing) H.rankRing(refs.npAvBox, djId);
  }

  function renderNowPlaying() {
    const np = Queue.getNowPlaying();
    ChatPanels._syncNpButtons();
    if (refs.skipBtn) refs.skipBtn.disabled = !Actions.describe("dj.skip").enabled;
    // Nothing plays: the line stays empty, because the cover says it already.
    if ((np && np.pi && np.pi === _endedPi) || !np || !np.song) {
      if (refs.npLabel) refs.npLabel.textContent = "";
      refs.npAvatar = null;
      clearProgress();
      _currentSong = null;
      updateSongTitle();
      return;
    }
    let mid = "";
    if (np.startedAt) {
      const nowMs = (typeof ServerClock !== "undefined" && ServerClock.serverNow) ? ServerClock.serverNow() : Date.now();
      const elapsed = Math.max(0, Math.floor((nowMs - np.startedAt) / 1000));
      mid = " · " + H.fmt(elapsed);
    }
    _setNpLabel(np.dj, mid);
    if (!_currentSong || _currentSong.songKey !== np.song.songKey) {
      _currentSong = { songKey: np.song.songKey, dj: np.dj, startedAt: np.startedAt };
      updateSongTitle();
    }
  }

  // --- Block-503  The bar and the time
  // Both come from the player itself, at the same moment, so they always agree. The time of the room is only shown
  // until the
  // player has one.
  let _currentSong = null;   // { songKey, dj, startedAt, pi } of the song we loaded

  let _notPlayablePi;
  let _endedPi = null;   // the playing that is over on this screen. So we clean up once, and do not load it again

  let _progRaf = null;
  function _readPlayerDuration() {
    if (!player || !player.ready()) return 0;
    try { const d = player.length(); return (typeof d === "number" && isFinite(d)) ? d : 0; }
    catch (e) { return 0; }
  }
  function _npTimeText(cur, dur) {
    return " \u00b7 " + H.fmt(Math.floor(cur)) + (dur ? " / " + H.fmt(Math.floor(dur)) : "");
  }
  function _npWriteTime(cur, dur) {
    if (!refs.npMiddle) return;
    const t = _npTimeText(cur, dur);
    if (refs.npMiddle.textContent !== t) refs.npMiddle.textContent = t;
  }
  function _progTick() {
    if (!refs.progressFill) { _progRaf = null; return; }
    const dur = _readPlayerDuration();
    const cur = getPlayerTime();
    if (dur > 0 && cur !== null && isFinite(cur)) {   // no answer yet? Then keep the bar as it is, or it jumps to empty
      const pct = Math.max(0, Math.min(100, (cur / dur) * 100));
      refs.progressFill.style.width = pct + "%";
      if (refs.progressBar) refs.progressBar.style.visibility = "visible";
      let preview = false;   // a preview plays something else, so its time does not belong in this line
      try { preview = !!(typeof PlaylistPanels !== "undefined" && PlaylistPanels.previewActive && PlaylistPanels.previewActive()); } catch (e) { preview = false; }
      if (!preview) _npWriteTime(cur, dur);
    }
    _progRaf = requestAnimationFrame(_progTick);
  }
  function startProgress() {
    if (refs.progressBar) refs.progressBar.style.visibility = "visible";
    if (!_progRaf) _progRaf = requestAnimationFrame(_progTick);
  }
  function clearProgress() {
    if (_progRaf) { cancelAnimationFrame(_progRaf); _progRaf = null; }
    if (refs.progressFill) refs.progressFill.style.width = "0%";
    if (refs.progressBar) refs.progressBar.style.visibility = "hidden";
  }

  // --- Block-504  The cover over the player
  // One cover, for the first of these reasons: nothing plays, you hid the player, or you blocked the mouse. In the last
  // case you see through it.
  // Rules:    Rule-047  Never move, rebuild or display:none the player
  function onPlaybackStateChange(np) {
    _lastNp = np;
    _lastNpAt = Date.now();
    if (PlaylistPanels.previewActive()) return;
    _driveNowPlaying(np);
  }
  const COVER_HIDDEN_LABEL = "Player hidden";
  const COVER_BOT_OFF_LABEL = "Playback is off on this tab (the bot's)";
  let _idleLabel = null;   // why the room wants a cover: words, "" (nothing plays, no words), or null (a song plays)

  function _coverFor(idleLabel, hidden, blocked) {
    if (typeof idleLabel === "string" && idleLabel) return { show: true, label: idleLabel };
    if (hidden) return { show: true, label: COVER_HIDDEN_LABEL };
    if (typeof idleLabel === "string" || blocked) return { show: true, label: null };
    return { show: false, label: null };
  }
  function _prefOn(name) {
    try { return !!(typeof ChatPrefs !== "undefined" && ChatPrefs[name] && ChatPrefs[name]()); } catch (e) { return false; }
  }
  function _renderCoverToggles() {
    const set = (btn, on, onTitle, offTitle) => {
      if (!btn) return;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
      btn.setAttribute("title", on ? onTitle : offTitle);
    };
    set(refs.coverBlockBtn, _prefOn("overlayBlocked"),
      "The player's overlay is blocked \u2014 click to let the mouse reach it again",
      "Block the player's overlay: keep the mouse off it");
    set(refs.coverHideBtn, _prefOn("playerHidden"),
      "The player is hidden \u2014 click to show it",
      "Hide the player: the sound keeps playing");
  }
  function _renderCover() {
    const c = _coverFor(_idleLabel, _prefOn("playerHidden"), _prefOn("overlayBlocked"));
    const sh = refs.playerShield;
    if (sh) {
      sh.style.display = c.show ? "block" : "none";
      sh.classList.toggle("waiting", !!c.label);
      H.clear(sh);
      if (c.label) sh.appendChild(H.el("span", { class: "shield-note", text: c.label }));
    }
    // This class makes the video see-through. Otherwise you see it behind the words.
    if (refs.playerFrame) refs.playerFrame.classList.toggle("cover-words", !!c.label);
    _renderCoverToggles();
  }
  function _showPlayerShield(show, label) {
    _idleLabel = show ? ((typeof label === "string") ? label : "") : null;
    _renderCover();
  }
  function togglePlayerHidden()    { try { ChatPrefs.setPlayerHidden(!_prefOn("playerHidden")); } catch (e) {} _renderCover(); }
  function toggleOverlayBlocked() { try { ChatPrefs.setOverlayBlocked(!_prefOn("overlayBlocked")); } catch (e) {} _renderCover(); }
  function applyCover() { _renderCover(); }

  // --- Block-505  Follow the room
  // Decides if a song has to be loaded, or if we wait or stop. After that the check looks at the player.
  function _driveNowPlaying(np) {
    try { _followRoom(np); }
    finally { _checkPlayer(np); }   // also when something above goes wrong
  }
  function _followRoom(np) {
    if (!np) {
      _endedPi = null;
      _wake(false);
      _showPlayerShield(true, "Nothing playing");
      clearPlayer(); clearProgress(); renderNowPlaying(); _currentSong = null; updateSongTitle();
      return;
    }
    if (np.ended) {
      // Only once. When this ran every time, the ended song was loaded again and again.
      if (_endedPi === np.pi) return;
      _endedPi = np.pi;
      _wake(false);
      clearPlayer();
      _showPlayerShield(true, "Waiting for the next song…");
      clearProgress();
      _currentSong = null;
      updateSongTitle();
      renderNowPlaying();
      return;
    }
    if (np.pi && np.pi === _endedPi) return;
    _endedPi = null;
    let currentId = null;
    if (player) {
      // A player can throw here while it changes songs. Without this try the new song was never loaded.
      try {
        currentId = player.song();
      } catch (e) {}
    }
    if (np.pi && np.pi !== _lastPlayPi) {
      if (_lastPlayPi) _plog("play " + _lastPlayPi + " had " + (_loadsByPi[_lastPlayPi] || 0) + " load(s)");
      _lastPlayPi = np.pi;
    }
    let _why = _loadReason(np, currentId, _currentSong);
    // The player took another song by itself. That is for the check, which also writes it in the log.
    if (_why === "song-changed" && currentId && _currentSong && np.pi && _currentSong.pi === np.pi && _currentSong.songKey === np.song.songKey &&
        typeof player.check === "function") _why = null;
    if (_why && !SongPlayer.plays(np.song.songKey)) {
      // A name without a service that we know. Say it once for each playing.
      if (_notPlayablePi !== np.pi) {
        _notPlayablePi = np.pi;
        _currentSong = null;
        clearPlayer(); clearProgress(); updateSongTitle();
        Logger.warn("Player: not loading " + JSON.stringify(np.song.songKey) + " pi=" + np.pi + " — no song player plays it: a " +
          "song is named by its service and its id, and this name holds no service the page has");
      }
      return;
    }
    if (_why) {
      // The room is done with this song already. Then do not start it, but wait for the next one.
      let over = false;
      try { over = !_botViewOff() && typeof Playback.endedByClock === "function" && Playback.endedByClock(np); } catch (e) { over = false; }
      if (over) {
        let at = null;
        try { at = Playback.elapsedSec(np); } catch (e) { at = null; }
        Logger.info("Player: not starting " + JSON.stringify(np.song.songKey) + " pi=" + np.pi + " — the room's clock has ended it" +
          ((typeof at === "number" && isFinite(at)) ? " (the room " + at.toFixed(1) + "s in)" : "") + "; waiting for the next song");
        _followRoom(Object.assign({}, np, { ended: true }));
        return;
      }
      _currentSong = { songKey: np.song.songKey, dj: np.dj, startedAt: np.startedAt, pi: np.pi || null };
      // The tab of the bot, with "Play songs on this device" off, loads nothing. Asked every time, because it can change.
      if (_botViewOff()) {
        _currentSong = null;
        updateSongTitle();
        if (refs.progressFill) refs.progressFill.style.width = "0%";
        if (_idleLabel !== COVER_BOT_OFF_LABEL) _showPlayerShield(true, COVER_BOT_OFF_LABEL);
        return;
      }
      loadSong(np.song.songKey, np.startedAt, () => Playback.elapsedSec(np), np.pi || null, _why);
      updateSongTitle();
      if (refs.progressFill) refs.progressFill.style.width = "0%";
    }
    if (np.song) { startProgress(); _showPlayerShield(false); _wake(true); }
    if (refs.npLabel && np.elapsed !== undefined) {
      const pt = getPlayerTime(), pd = _readPlayerDuration();
      const live = pt !== null && isFinite(pt) && pd > 0;
      _setNpLabel(np.dj, live ? _npTimeText(pt, pd) : _npTimeText(np.elapsed, np.duration));
    }
  }

  // --- Block-506  Title and length from the player
  // A song that plays here tells its title and length. We keep them, and put them in every row that shows this song.
  function _applyMetaToRows(songKey, title, durationSec) {
    if (!refs.queueBody || !songKey) return;
    const esc = (typeof CSS !== "undefined" && CSS.escape) ? CSS.escape(songKey) : songKey;
    refs.queueBody.querySelectorAll('.song-row[data-vid="' + esc + '"]').forEach((row) => {
      if (title) { const t = row.querySelector(".sr-title"); if (t) { t.textContent = title; t.title = title; } }
      if (typeof durationSec === "number" && durationSec > 0) {
        const d = row.querySelector(".sr-dur"); if (d) d.textContent = PlaylistPanels._fmtDur(durationSec);
      }
    });
  }

  function _pushPlayerMeta(songKey) {
    if (typeof MetadataService === "undefined" || !songKey) return;
    try {
      const title = player ? player.title() : null;
      const dn = player ? player.length() : 0;
      const dur = (typeof dn === "number" && isFinite(dn) && dn > 0) ? dn : null;
      // Both in one save, or one of them gets lost.
      if ((title || dur) && MetadataService.recordMeta) {
        const fields = {};
        if (title) fields.title = title;
        if (dur) fields.durationSec = dur;
        Promise.resolve(MetadataService.recordMeta(songKey, fields))
          .then(() => { _applyMetaToRows(songKey, title, dur); })
          .catch(() => { _applyMetaToRows(songKey, title, dur); });
      } else {
        _applyMetaToRows(songKey, title, dur);
      }
    } catch (e) {}
  }

  function updateSongTitle() {
    if (!refs.songTitle || !refs.songTitleText) return;
    if (!_currentSong) { refs.songTitleText.textContent = ""; _fitMarquee(); return; }
    const realTitle = player ? player.title() : null;
    // Until the title is there: the short name of the song at its service.
    refs.songTitleText.textContent = realTitle || Songs.shownAs(_currentSong.songKey);
    _fitMarquee();
    if (realTitle) _pushPlayerMeta(_currentSong.songKey);
    // The title often comes a little later, so look again for 5 seconds.
    if (!realTitle) {
      const want = _currentSong.songKey;
      let n = 0;
      const poll = () => {
        if (!_currentSong || _currentSong.songKey !== want) return;
        const vt = player ? player.title() : null;
        if (vt) {
          refs.songTitleText.textContent = vt;
          _fitMarquee();
          _pushPlayerMeta(want);
          return;
        }
        if (++n < SONG_META_MAX_POLLS) setTimeout(poll, SONG_META_POLL_MS);
      };
      setTimeout(poll, SONG_META_POLL_MS);
    }
  }

  // --- Block-507  Titles that scroll
  // For the title of the song and the name of the room. Each one keeps its own waiting frame, or the second stops the
  // first.
  function _ensureMarqueeStyleEl() {
    if (refs.marqueeStyleEl) return refs.marqueeStyleEl;
    const s = document.createElement("style");
    s.id = "ddjp-marquee-style";
    document.head.appendChild(s);
    refs.marqueeStyleEl = s;
    return s;
  }
  function _fitMarquee(boxEl, txtEl) {
    const box = boxEl || refs.songTitle, txt = txtEl || refs.songTitleText;
    if (!box || !txt) return;

    if (box._marqueeRaf) { cancelAnimationFrame(box._marqueeRaf); box._marqueeRaf = 0; }

    txt.style.animation = "";
    txt.style.transform = "";

    let tries = 0;
    const apply = () => {
      if (!box.isConnected && box.isConnected !== undefined) return true;
      const boxW = box.clientWidth;
      if (boxW <= 0) return false;   // not on the screen yet: try again
      const overflow = txt.scrollWidth - boxW;
      if (overflow > 4) {
        const dist = Math.round(overflow);
        const travelSec = Math.max(3, dist / 30);
        const total = (travelSec * 2) + 3;
        // A new name every time. With the same name the browser keeps the old distance after a change of size.
        const name = "ddjp-marquee-" + (++_marqueeSeq);
        _ensureMarqueeStyleEl().textContent =
          "@keyframes " + name + " {" +
          "  0%,18% { transform: translateX(0); }" +
          "  50%,68% { transform: translateX(-" + dist + "px); }" +
          "  100% { transform: translateX(0); }" +
          "}";
        // Reading this makes the browser really start again.
        void txt.offsetWidth;
        txt.style.animation = name + " " + total.toFixed(1) + "s ease-in-out infinite";
      }
      return true;
    };
    const tick = () => {
      box._marqueeRaf = 0;
      if (apply()) return;
      if (++tries < 10) box._marqueeRaf = requestAnimationFrame(tick);
    };
    box._marqueeRaf = requestAnimationFrame(tick);
  }

  function _fitAllMarquees() {
    _fitMarquee();
    if (refs.roomTitle && refs.roomTitleText) _fitMarquee(refs.roomTitle, refs.roomTitleText);
  }

  // --- Block-508  Make the player, and hear it
  // Made again every time you enter a room. It starts without sound, because browsers ask that.
  function initSongPlayer() {
    player = null;
    Playback.setDurationProvider(() => (player ? player.reading() : null));
    player = SongPlayer.make(refs.player, { startMuted: true }, { ready: _onPlayerReady, state: _onPlayerState, failed: _onPlayerFailed });
    _startChecks();
  }
  // You held the reload button: throw the player away and make a new one. What the old one still says does not count.
  function rebuildPlayer() {
    const old = player;
    _wantSong = null;
    if (_loadTimer) { clearTimeout(_loadTimer); _loadTimer = null; }
    player = null;
    try { if (old) old.destroy(); } catch (e) {}
    try { if (refs.player) refs.player.replaceChildren(); } catch (e) {}
    _currentSong = null; _endedPi = null; _heldPi = null; _notPlayablePi = undefined; _loadAsk = null;
    initSongPlayer();
    Logger.info("Player: rebuilt by hand");
    if (_lastNp) _driveNowPlaying(_lastNp);
    else updateSongTitle();
  }
  function _onPlayerReady(bp) {
    if (bp && player && bp !== player) return;
    Logger.debug("Interface: player ready");
    applyVolumeState();
    _startPlayerVolumePoll();
  }
  function _onPlayerState(word, bp) {
    if (bp && player && bp !== player) return;
    const t = bp || player;
    try { _plog(word + " " + (t && t.song()) + " loading=" + (t && t._ddjpLoadingPi) + " playing=" + (t && t._ddjpPlayingPi)); } catch (x) {}
    try { _noteLoadState(word, t); } catch (x) {}
    if (word === "playing") { try { t._ddjpPlayingPi = t._ddjpLoadingPi || null; } catch (x) {} }
    // "cued": the song is there and waits for a click. Its length is known already, so share it now.
    let firstCued = false;
    try { firstCued = word === "cued" && !!t._ddjpLoadingPi && t._ddjpPlayingPi !== t._ddjpLoadingPi; } catch (x) { firstCued = false; }
    if (firstCued) {
      const d = player.length(), k = player.song();
      if (d && k) Playback.setDuration(k, d);
    }
    if (word === "playing") {
      const d = player.length(), k = player.song();
      if (d && k) Playback.setDuration(k, d);
      updateSongTitle();
      applyVolumeState();
    } else if (word === "ended") {
      // We only pass on that it ended, and which song and playing it was. Playback decides.
      let endedId = null;
      try { endedId = player.song(); } catch (e2) {}
      let endedPi = null;
      try { endedPi = (t && t._ddjpPlayingPi) || null; } catch (x) {}
      const verdict = Playback.notifyEnded(endedId, endedPi);
      if (verdict === "reload") _reloadAtRoomPoint(endedId, endedPi);
      else if (verdict === "hold" && endedPi) _heldPi = endedPi;
    }
  }

  // --- Block-509  What the player should do now
  // The check in ui/songplayer.js compares this with the player: at every update, at every word of the player, and
  // every 2
  // seconds.
  let _heldPi = null;   // ended here, and Playback said: wait
  function _wantOf(np) {
    let aside = false;
    try { aside = !!(typeof PlaylistPanels !== "undefined" && PlaylistPanels.previewActive && PlaylistPanels.previewActive()); } catch (e) { aside = false; }
    if (!np || !np.song) return { song: null, held: false, aside: aside, at: null, len: null };
    const key = np.song.songKey;
    const held = !!np.ended || (!!np.pi && (np.pi === _endedPi || np.pi === _heldPi));
    const plays = SongPlayer.plays(key) && !_botViewOff();
    let len = null;
    try { if (typeof Playback.knownDurationFor === "function") len = Playback.knownDurationFor(key); } catch (e) { len = null; }
    // Playback told us a place some time ago, so add the time since then.
    const t0 = (np === _lastNp && typeof _lastNpAt === "number" && _lastNpAt > 0) ? _lastNpAt : Date.now();
    const at = (np.elapsed !== undefined && np.duration) ? () => np.elapsed + Math.max(0, Date.now() - t0) / 1000 : null;
    return { song: plays ? key : null, held: held, aside: aside, at: at, len: (typeof len === "number" && len > 0) ? len : null };
  }
  const _act = {
    load: (key, why) => {
      const np = _lastNp;
      if (!np || !np.song || np.song.songKey !== key) return false;
      // It waits here to be loaded already, so nothing was wrong.
      if (_wantSong && _wantSong.songKey === key && _loadTimer) { _doLoad(); return false; }
      loadSong(key, np.startedAt, () => Playback.elapsedSec(np), np.pi || null, "corrected");
      return true;
    },
    chose: (level, muted) => _adoptVolume(level, muted),
  };
  function _checkPlayer(np) {
    if (!player || typeof player.check !== "function") return;
    try { player.check(_wantOf(np), _act); } catch (e) {}
  }
  const CHECK_MS = 2000;
  let _checkTimer = null;
  function _startChecks() {
    if (_checkTimer) clearInterval(_checkTimer);
    _checkTimer = setInterval(() => { if (player) _checkPlayer(_lastNp); }, CHECK_MS);
    _watchTab(true);
  }

  // --- Block-510  Hidden tab, screen light, leaving
  let _hiddenAt = null, _tabWatched = false;
  function _span(ms) {
    const all = Math.max(0, Math.round(ms / 1000)), m = Math.floor(all / 60), sec = all % 60, h = Math.floor(m / 60);
    const two = (n) => (n < 10 ? "0" : "") + n;
    return h > 0 ? h + "h" + two(m % 60) + "m" : (m > 0 ? m + "m" + two(sec) + "s" : sec + "s");
  }
  // A hidden tab explains a lot, so it stands in the log.
  function _onTab() {
    if (!_tabWatched) return;
    let hidden = false;
    try { hidden = document.visibilityState === "hidden"; } catch (e) { return; }
    if (hidden && _hiddenAt === null) { _hiddenAt = Date.now(); Logger.info("Player: tab hidden"); }
    else if (!hidden && _hiddenAt !== null) { const ms = Date.now() - _hiddenAt; _hiddenAt = null; Logger.info("Player: tab shown (hidden " + _span(ms) + ")"); }
    if (!hidden && _wakeWanted) _wake(true);
  }
  let _wakeWanted = false, _wakeLock = null, _wakeAsking = false;
  // Keeps the screen of a phone on while a song plays. The browser stops this when the page is hidden, so ask again
  // later.
  function _wake(on) {
    _wakeWanted = !!on;
    try {
      if (!on) { if (_wakeLock) { const l = _wakeLock; _wakeLock = null; Promise.resolve(l.release()).catch(() => {}); } return; }
      if (_wakeLock || _wakeAsking) return;
      if (typeof navigator === "undefined" || !navigator || !navigator.wakeLock || typeof navigator.wakeLock.request !== "function") return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      _wakeAsking = true;
      Promise.resolve(navigator.wakeLock.request("screen")).then((l) => {
        _wakeAsking = false;
        if (!l) return;
        if (!_wakeWanted) { Promise.resolve(l.release()).catch(() => {}); return; }
        _wakeLock = l;
        Logger.info("Player: screen kept on while the song plays (wake lock taken)");
        try { l.addEventListener("release", () => { if (_wakeLock === l) _wakeLock = null; Logger.info("Player: screen wake lock released"); }); } catch (e) {}
      }).catch(() => { _wakeAsking = false; });
    } catch (e) { _wakeAsking = false; }
  }
  function _watchTab(on) {
    try {
      if (typeof document === "undefined" || typeof document.addEventListener !== "function") return;
      if (on && !_tabWatched) { document.addEventListener("visibilitychange", _onTab); _tabWatched = true; _onTab(); }
      else if (!on && _tabWatched) { document.removeEventListener("visibilitychange", _onTab); _tabWatched = false; _hiddenAt = null; }
    } catch (e) {}
  }
  function releasePlayer() {
    if (_checkTimer) { clearInterval(_checkTimer); _checkTimer = null; }
    _watchTab(false);
    _wake(false);
    try { if (player && typeof player.release === "function") player.release(); } catch (e) {}
  }

  // --- Block-511  Load a song
  // A black screen, or the wrong song? Look in the log for "Player: load" (which song, why, from where), "Player:
  // playing" (how
  // long it took) and "Player: corrected".
  // Rules:    Rule-002  Read a time or length at the moment you use it
  function _reloadAtRoomPoint(songKey, pi) {
    const np = _lastNp;
    if (!np || !np.song || np.song.songKey !== songKey || (pi && np.pi !== pi)) return;
    loadSong(np.song.songKey, np.startedAt, () => Playback.elapsedSec(np), np.pi || null, "ended-early");
  }
  // Only pass it on. MediaBlocked decides if the room should hear it.
  function _onPlayerFailed(reason, bp, short, detail) {
    if (bp && player && bp !== player) return;
    let erroredId = null;
    try { erroredId = player.song(); } catch (e2) {}
    try { _plog("failed: " + (reason || "no reason the app knows") + " " + erroredId + (detail ? " (" + detail + ")" : "")); } catch (x) {}
    MediaBlocked.notifyPlayerFailed(reason, erroredId);
  }

  let _wantSong = null;   // what should play. Not ready yet? Then only the newest one is loaded, never one from before
  let _loadTimer = null;
  function _botViewOff() {
    try { return !!(typeof BotRuntime !== "undefined" && BotRuntime.viewOff && BotRuntime.viewOff()); }
    catch (e) { return false; }
  }

  function _loadReason(np, currentId, cur) {
    if (!(np && np.song)) return null;
    try {
      // While it loads, the player still names the old song. That is not wrong: loading again each time would never end.
      if (player && np.pi && player._ddjpLoadingPi === np.pi && player._ddjpLoadingVid === np.song.songKey &&
          player._ddjpPlayingPi !== np.pi) return null;
    } catch (e) {}
    if (np.song.songKey !== currentId) return "song-changed";
    if (!cur) return "no-current";
    if (np.pi && cur.pi !== np.pi) return "pi-changed";
    return null;
  }
  let _plogWin = 0, _plogN = 0, _plogHeld = 0;
  const _loadsByPi = Object.create(null);
  let _lastPlayPi = null;
  // At most 30 lines in 10 seconds, the rest is only counted.
  function _plog(m) {
    try {
      const now = Date.now();
      if (now - _plogWin > 10000) { if (_plogHeld) Logger.info("Player: " + _plogHeld + " diagnostic line(s) held back"); _plogWin = now; _plogN = 0; _plogHeld = 0; }
      if (_plogN++ < 30) Logger.info("Player: " + m); else _plogHeld++;
    } catch (e) {}
  }
  let _loadAsk = null;   // for the line in the log that tells how long a load took
  function _noteLoadState(word, t) {
    if (!_loadAsk || _loadAsk.done) return;
    _loadAsk.states.push(word);
    if (word !== "playing") return;
    _loadAsk.done = true;
    let at = null;
    try { const p = t || player; at = p ? p.time() : null; } catch (x) { at = null; }
    _plog("playing pi=" + _loadAsk.pi + " " + _loadAsk.vid + " " + (Date.now() - _loadAsk.at) + " ms after its load (asked start=" +
      _loadAsk.start.toFixed(1) + "s, playing from " + ((typeof at === "number" && isFinite(at)) ? at.toFixed(1) + "s" : "?") +
      "; states since: " + _loadAsk.states.join(",") + ")");
  }
  function loadSong(songKey, startedAt, elapsedAt, pi, reason) {
    _wantSong = { songKey: songKey, startedAt: startedAt, elapsedAt: elapsedAt, pi: pi || null, reason: reason || null };
    _doLoad();
  }
  function _doLoad() {
    if (!_wantSong) return;
    if (!player || !player.ready(_wantSong.songKey)) {
      if (!_loadTimer) _loadTimer = setTimeout(() => { _loadTimer = null; _doLoad(); }, PLAYER_LOAD_RETRY_MS);
      return;
    }
    const w = _wantSong;
    if (_loadTimer) { clearTimeout(_loadTimer); _loadTimer = null; }
    let elapsed = null;
    try { if (typeof w.elapsedAt === "function") elapsed = w.elapsedAt(); } catch (e) { elapsed = null; }
    if (typeof elapsed !== "number" || !isFinite(elapsed)) {
      elapsed = (((typeof ServerClock !== "undefined" && ServerClock.serverNow) ? ServerClock.serverNow() : Date.now()) - w.startedAt) / 1000;
    }
    try { player._ddjpLoadingPi = w.pi || null; player._ddjpLoadingVid = w.songKey; } catch (e) {}
    if (w.pi) _loadsByPi[w.pi] = (_loadsByPi[w.pi] || 0) + 1;
    _plog("load " + w.songKey + " pi=" + w.pi + " reason=" + (w.reason || "?") + " start=" + Math.max(0, elapsed).toFixed(1) + "s (#" + (w.pi ? _loadsByPi[w.pi] : "?") + " for this play)");
    _loadAsk = { pi: w.pi || null, vid: w.songKey, at: Date.now(), start: Math.max(0, elapsed), states: [], done: false };
    player.load(w.songKey, Math.max(0, elapsed));
    setTimeout(() => applyVolumeState(), VOLUME_APPLY_DELAY_MS);
  }

  // You tapped the reload button. Only on this device, the room hears nothing.
  function reloadCurrentSong() {
    const np = _lastNp;
    if (!_currentSong || !player || !np || !np.song || np.song.songKey !== _currentSong.songKey || !SongPlayer.plays(np.song.songKey)) return;
    loadSong(np.song.songKey, np.startedAt, () => Playback.elapsedSec(np), np.pi || null, "reload-by-hand");
  }

  // --- Block-512  Volume
  function applyVolumeState() {
    if (!player || !player.ready()) return;
    try {
      player.setVolume(volumeState.level);
      if (volumeState.muted || volumeState.level === 0) player.mute();
      else player.unmute();
    } catch (e) {}
    _syncVolumeUI();
  }

  function _syncVolumeUI() {
    if (refs.muteBtn) refs.muteBtn.textContent = (volumeState.muted || volumeState.level === 0) ? "🔇" : "🔊";
    if (refs.volumeSlider && parseInt(refs.volumeSlider.value, 10) !== volumeState.level) {
      refs.volumeSlider.value = String(volumeState.level);
    }
  }

  function _pollPlayerVolume() {
    if (!player || !player.ready() || typeof player.chosenVolume !== "function") return;
    let got = null;
    try { got = player.chosenVolume(); } catch (e) { return; }
    if (got) _adoptVolume(got.level, got.muted);
  }
  function _adoptVolume(level, muted) {
    volumeState.level = Math.round(level);
    volumeState.muted = !!muted;
    _syncVolumeUI();
    // A browser can start the player without sound. Only save it when the person has touched this page, or that
    // silence becomes
    // their choice.
    if (_personHasActed()) rememberVolumeState();
  }
  function _personHasActed() {
    try { return !!(typeof navigator !== "undefined" && navigator.userActivation && navigator.userActivation.hasBeenActive); }
    catch (e) { return false; }
  }
  function rememberVolumeState() {
    try { ChatPrefs.setPlayerVolume(volumeState.level); ChatPrefs.setPlayerMuted(volumeState.muted); } catch (e) {}
  }
  function _startPlayerVolumePoll() {
    if (_playerVol.pollTimer) return;
    _playerVol.pollTimer = setInterval(_pollPlayerVolume, PLAYER_VOLUME_POLL_MS);
  }

  // --- Block-513  Stop, and what others may use
  function getPlayerTime() { if (!player || !player.ready()) return null; try { return player.time(); } catch (e) { return null; } }
  function clearPlayer() {
    _wantSong = null;
    if (_loadTimer) { clearTimeout(_loadTimer); _loadTimer = null; }
    if (player && player.ready()) player.stop();
  }

  return {
    applyCover, togglePlayerHidden, toggleOverlayBlocked,
    _applyDisplayDims, _setDimVar, _bgUnpaint, _bgApplyToggle, _bgOnSetting, _bgEnterRoom,
    renderNowPlaying, _driveNowPlaying, _applyMetaToRows,
    onPlaybackStateChange, initSongPlayer, reloadCurrentSong, rebuildPlayer, applyVolumeState, rememberVolumeState,
    clearPlayer, clearProgress,
    releasePlayer,
    _fitMarquee, _fitAllMarquees,
    instance: () => player,
    isReady: () => !!(player && player.ready()),
    lastNp: () => _lastNp,
  };
})();
