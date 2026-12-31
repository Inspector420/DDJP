// File-082  Shell
// Job:      builds the room screen, and owns the open tabs, the layout and the locks against a wrong click
// Rules:    Rule-047  Never move, rebuild or display:none the player
// Lessons:  -
// History:  -

// --- Block-568  Open tabs, locks and other state
// Locks only stop a slip of the finger: the room knows nothing about them. Every lock starts closed.
const Shell = (() => {

  const { refs, _bg, _playerVol, volumeState } = UIBase;
  const H = UIBase.host;
  const { el, clear, copyButton } = H;
  const SKIP_NOTE_CLEAR_MS = H.SKIP_NOTE_CLEAR_MS();
  const RELOAD_TITLE = H.RELOAD_TITLE();

  let queueTab = "room";
  let rightTab = "chat";
  let gearTab = "logs";
  let _uqConfirmClear = false;
  let layoutMode = "wide";
  let phonePane = "player";   // "queues", "player" or "social"
  let compactSide = "social";   // "social" or "queues"
  // Skip, Leave and the room queue close by themselves after 5 seconds.
  let _skipLocked = true;
  let _leaveLocked = true;
  const _LOCK_UNLOCK_MS = 5000;
  const _lockTimers = { skip: 0, leave: 0, roomq: 0 };
  let _roomqLocked = true;
  let _roomqUnlockAt = 0;
  // These stay open until you close them or go to another tab.
  let _plLocked = true;
  let _uqLocked = true;
  let _dmLocked = true;   // not closed by the queue tabs
  let _settingsLocked = true;
  let _prefsLocked = true;
  const _headerFit = { fullId: "", level: 0, ro: null, mo: null };
  let _marqueeRo = null;
  let _roomTitleRo = null;
  let _marqueeRaf = 0;
  let _reflectCryptoBanner = null;
  let _showCryptoBannerNow = null;
  let _cryptoReportWired = false;
  // The Matrix bridge tells when secure chat stops and comes back. Look at its kind and state, never at the detail
  // text.
  function _onCryptoReport(r) {
    if (!r || r.kind !== "secure-chat-offline" || typeof SharedWords === "undefined" || !_showCryptoBannerNow) return;
    const st = SharedWords.stateOf(r);
    if (st === "trying") _showCryptoBannerNow(true);
    else if (st === "back") _showCryptoBannerNow(false);
  }
  function _wireCryptoReport() {
    if (_cryptoReportWired) return;
    try { MiddleLayer.on("report", _onCryptoReport); _cryptoReportWired = true; } catch (e) {}
  }
  const _ccbWord = (place) => (typeof SharedWords !== "undefined" && SharedWords.words("secure-chat-offline", place)) || "";
  let _reflectPlaybackHold = null;

  // --- Block-569  Clean up the screen when leaving a room
  // Room.leave stops the room, this stops what the screen kept going. Does something new on this screen keep running?
  // Stop it here. It stands in this file and not in player.js, because it clears the locks of this one.
  // Rules:    Rule-066  What starts in a room stops in leave
  function _bgLeaveRoom() {
    if (_bg.timer) { clearTimeout(_bg.timer); _bg.timer = null; }
    _bg.seq++;
    _bg.roomId = null;
    Player._bgUnpaint();
    try { if (Player.clearPlayer) Player.clearPlayer(); } catch (e) {}
    try { if (Player.releasePlayer) Player.releasePlayer(); } catch (e) {}
    try { if (Player.clearProgress) Player.clearProgress(); } catch (e) {}
    if (_playerVol.pollTimer) { clearInterval(_playerVol.pollTimer); _playerVol.pollTimer = null; }
    if (_marqueeRo) { try { _marqueeRo.disconnect(); } catch (e) {} _marqueeRo = null; }
    if (_marqueeRaf) { cancelAnimationFrame(_marqueeRaf); _marqueeRaf = 0; }
    PlaylistPanels._thumbReset();
    if (_lockTimers.skip)  { clearTimeout(_lockTimers.skip);  _lockTimers.skip = 0; }
    if (_lockTimers.leave) { clearTimeout(_lockTimers.leave); _lockTimers.leave = 0; }
    if (_lockTimers.roomq) { clearTimeout(_lockTimers.roomq); _lockTimers.roomq = 0; }
    _skipLocked = true; _leaveLocked = true;
    _roomqLocked = true; _roomqUnlockAt = 0; _plLocked = true; _uqLocked = true; _dmLocked = true;
  }

  // --- Block-570  Layouts: wide, compact, phone
  // Always the same three columns. A layout only shows or hides them. "phone" is what a person chose, never the width
  // of the window.
  const LAYOUTS = [
    { id: "wide",    label: "Wide",    cols: 3, hint: "Three columns" },
    { id: "compact", label: "Compact", cols: 2, hint: "Player + chat or queues" },
    { id: "phone",   label: "Phone",   cols: 1, hint: "One pane at a time" },
  ];

  function _applyLayout() {
    if (refs.columns) {
      refs.columns.setAttribute("data-layout", layoutMode);
      refs.columns.setAttribute("data-pane", phonePane);
      refs.columns.setAttribute("data-compact-side", compactSide);
    }
    _renderPaneNav();
    _placePaneNav();
    _labelQueueTabs();
    Roster.renderJoinBtn();
    if (typeof Player._fitAllMarquees === "function") Player._fitAllMarquees();
    if (PlaylistPanels.previewActive()) PlaylistPanels._positionPreview();
    if (PlaylistPanels.regionBlocksOpen()) PlaylistPanels._geoPlace();
  }

  function _labelQueueTabs() {
    const phone = layoutMode === "phone";
    for (const [t, full, short] of [[refs.tabRoom, "Room queue", "Room Q"], [refs.tabMine, "My queue", "My Q"]]) {
      if (!t) continue;
      t.textContent = phone ? short : full;
      if (phone) t.setAttribute("title", full); else t.removeAttribute("title");
    }
  }

  function _setLayout(mode) {
    if (!LAYOUTS.some(l => l.id === mode)) return;
    layoutMode = mode;
    try { ChatPrefs.setLayout(mode); } catch (e) {}
    _applyLayout();
  }
  // The button says Chat, so it opens Chat and not the last tab.
  function _setPhonePane(pane) { if (pane === "social") { rightTab = "chat"; QueuePanels.renderRightPanel(); } phonePane = pane; _applyLayout(); _relockAllPanels(); }
  function _setCompactSide(side) { if (side === "social") { rightTab = "chat"; QueuePanels.renderRightPanel(); } compactSide = side; _applyLayout(); _relockAllPanels(); }

  function _applyHeaderLevel(n) {
    const idEl = refs.myIdBadge, backBtn = refs.backBtn, title = refs.roomTitle;
    const full = _headerFit.fullId || "";
    if (idEl) idEl.textContent = (n >= 1 && full) ? "@" + H.shortName(full) : full;
    if (idEl) idEl.classList.toggle("fit-tight", n >= 2);
    if (title) title.classList.toggle("fit-tight", n >= 3);
    if (backBtn) backBtn.textContent = "\u2190";
  }

  // Too full? Make the name of the room shorter.
  function _fitHeader() {
    const header = refs.mainHeader;
    if (!header) return;
    const MAX = 4;
    let n = 0;
    _applyHeaderLevel(0);
    while (n < MAX && header.scrollWidth > header.clientWidth + 1) {
      n += 1;
      _applyHeaderLevel(n);
    }
    _headerFit.level = n;
    H.placeMenus();
    // The bar is watched for changes, and this function changes it. Forget those, or it calls itself for ever.
    if (_headerFit.mo) { try { _headerFit.mo.takeRecords(); } catch (e) {} }
  }

  function _buildPaneNav() {
    const bar = el("div", { class: "pane-nav" });
    refs.paneNav = bar;
    return bar;
  }

  function _renderPaneNav() {
    const bar = refs.paneNav;
    if (!bar) return;
    clear(bar);

    if (layoutMode === "wide") { bar.style.display = "none"; return; }
    bar.style.display = "flex";

    let items, active, onPick;
    if (layoutMode === "phone") {
      items = [["queues", "Queues"], ["player", "Player"], ["social", "Chat"]];
      active = phonePane;
      onPick = (id) => _setPhonePane(id);
    } else {
      items = [["social", "Chat"], ["queues", "Queues"]];
      active = compactSide;
      onPick = (id) => _setCompactSide(id);
    }
    for (const [id, label] of items) {
      const b = el("button", { class: "pane-nav-btn" + (id === active ? " active" : ""), text: label });
      b.dataset.pane = id;
      b.onclick = () => onPick(id);
      bar.appendChild(b);
    }
    try { ChatPanels._renderLevelDots(); } catch (e) {}
  }

  // The bar goes into the column that shows. In a hidden one, nobody could switch any more.
  function _placePaneNav() {
    const bar = refs.paneNav;
    if (!bar) return;
    let mount = null;
    if (layoutMode === "phone") {
      mount = (phonePane === "queues") ? refs.queueBarMount
            : (phonePane === "player") ? refs.playerBarMount
            : refs.rightBarMount;
    } else if (layoutMode === "compact") {
      mount = (compactSide === "queues") ? refs.queueBarMount : refs.rightBarMount;
    }
    if (mount && bar.parentNode !== mount) mount.appendChild(bar);
  }

  // --- Block-571  Build the room screen: top bar and player
  // refs holds every part that the other screen files fill.
  function buildMainDom(main, room) {
    const backBtn = el("button", { class: "back-btn copy-btn icon-only", text: "\u2190" });
    backBtn.onclick = () => { Room.leave("back to the lobby"); _bgLeaveRoom(); Screens.showScreen("screen-rooms"); Screens.renderRoomList(Room.scanDDJPRooms()); };
    refs.backBtn = backBtn;

    refs.roomTitleText = el("span", { class: "room-title-text", text: room.name || room.spaceId });
    refs.roomTitle = el("h2", { class: "room-title" }, [refs.roomTitleText]);
    const titleGroup = el("div", { class: "title-group" }, [refs.roomTitle]);

    refs.myIdBadge = el("span", { class: "my-id" });
    refs.myAvatarSlot = el("div", { style: "display:inline-flex;align-items:center;" });
    refs.avatarNote = el("span", { style: "font-size:11px;color:#888;white-space:nowrap;" });
    const myIdentity = el("div", { class: "my-identity" }, [refs.myAvatarSlot, refs.avatarNote]);

    const header = el("div", { class: "main-header" }, [
      backBtn,
      titleGroup,
      refs.upgradeSlot = el("div", { class: "upgrade-slot" }),
      myIdentity
    ]);
    refs.mainHeader = header;

    refs.songTitleText = el("span", { class: "song-title-text" });
    refs.songTitle = el("span", { class: "song-title" }, [refs.songTitleText]);
    refs.skipBtn = el("button", { class: "skip-btn", text: "⏭ Skip" });
    refs.skipBtn.onclick = async () => {
      if (_skipLocked) return;
      refs.skipBtn.disabled = true;
      if (refs.skipNote) refs.skipNote.textContent = "";
      try {
        const result = await Actions.perform("dj.skip");
        if (!result.ok && refs.skipNote) {
          refs.skipNote.textContent = result.reason || "Skip didn't go through";
          setTimeout(() => { if (refs.skipNote) refs.skipNote.textContent = ""; }, SKIP_NOTE_CLEAR_MS);
        }
      } catch (e) {
        Logger.warn(e.message);
        if (refs.skipNote) refs.skipNote.textContent = "Skip failed — try again";
      } finally {
        Player.renderNowPlaying();
      }
    };
    refs.skipLockBtn = el("button", { class: "skip-lock-btn", title: "Click to unlock Skip" });
    refs.skipLockIco = el("span", { class: "lock-ico" });
    refs.skipLockBar = el("div", { class: "lock-timer" });
    refs.skipLockBtn.appendChild(refs.skipLockIco);
    refs.skipLockBtn.appendChild(refs.skipLockBar);
    refs.skipLockBtn.onclick = () => _onLockClick("skip");
    _renderSkipLock();
    refs.player = el("div", { id: "player" });
    // One cover for three things: nothing plays, video hidden, or mouse blocked. ui/player.js decides.
    refs.playerShield = el("div", { class: "player-shield" });
    refs.playerFrame = el("div", { class: "player-frame" }, [refs.player, refs.playerShield]);
    // We wait on purpose here. Without words that looks like a crash. No button, because nobody can do anything.
    const _holdText = (r) => (r === "not-live")
      ? "\u23F3 Catching up with the room \u2014 playback resumes on its own."
      : "\u23F3 Waiting for missing history \u2014 playback resumes once it arrives.";
    refs.playbackHoldBanner = el("div", { class: "chat-crypto-banner", style: "display:none;" }, [
      el("span", { class: "ccb-text", text: "" })
    ]);
    _reflectPlaybackHold = (reason) => {
      if (!refs.playbackHoldBanner) return;
      refs.playbackHoldBanner.style.display = reason ? "flex" : "none";
      if (reason) {
        const t = refs.playbackHoldBanner.querySelector(".ccb-text");
        if (t) t.textContent = _holdText(reason);
      }
    };
    refs.progressFill = el("div", { class: "progress-fill" });
    refs.progressBar = el("div", { class: "progress-bar" }, [refs.progressFill]);
    refs.playerFrame.appendChild(refs.playbackHoldBanner);
    refs.npLabel = el("div", { class: "np-label muted" });
    refs.coverBlockBtn = el("button", { class: "reset-btn np-tool", text: "\uD83D\uDDB1" });
    refs.coverBlockBtn.onclick = () => { Player.toggleOverlayBlocked(); };
    refs.coverHideBtn = el("button", { class: "reset-btn np-tool", text: "\uD83D\uDC41" });
    refs.coverHideBtn.onclick = () => { Player.togglePlayerHidden(); };

    refs.joinBtn = el("button", { class: "join-btn" });
    refs.joinBtn.onclick = () => {
      // Only leaving has a lock.
      if (UserQueue.isActive()) {
        if (_leaveLocked) return;
        UserQueue.leaveRoomQueue();
      } else {
        UserQueue.joinRoomQueue();
      }
      Roster.renderJoinBtn();
    };
    refs.leaveLockBtn = el("button", { class: "leave-lock-btn", title: "Click to unlock Leave" });
    refs.leaveLockIco = el("span", { class: "lock-ico" });
    refs.leaveLockBar = el("div", { class: "lock-timer" });
    refs.leaveLockBtn.appendChild(refs.leaveLockIco);
    refs.leaveLockBtn.appendChild(refs.leaveLockBar);
    refs.leaveLockBtn.onclick = () => _onLockClick("leave");
    refs.joinGroup = el("div", { class: "join-group" }, [refs.joinBtn, refs.leaveLockBtn]);

    refs.resetBtn = el("button", { class: "reset-btn", text: "↻", title: RELOAD_TITLE, "aria-label": RELOAD_TITLE });
    // Tap: the song again, at the point where the room is. Hold: a new player. This and the volume are only for you,
    // and this device remembers the volume.
    H.holdButton(refs.resetBtn, () => Player.reloadCurrentSong(), () => Player.rebuildPlayer());

    try {
      const lvl = ChatPrefs.playerVolume(), muted = ChatPrefs.playerMuted();
      if (typeof lvl === "number" && isFinite(lvl)) volumeState.level = lvl;
      if (typeof muted === "boolean") volumeState.muted = muted;
    } catch (e) {}
    refs.volumeSlider = el("input", { class: "volume-slider", type: "range", min: "0", max: "100", value: String(volumeState.level) });
    refs.volumeSlider.oninput = () => {
      volumeState.level = parseInt(refs.volumeSlider.value, 10);
      if (volumeState.level > 0) volumeState.muted = false;
      Player.applyVolumeState();
      Player.rememberVolumeState();
    };
    refs.muteBtn = el("button", { class: "mute-btn", text: (volumeState.muted || volumeState.level === 0) ? "🔇" : "🔊" });
    refs.muteBtn.onclick = () => { volumeState.muted = !volumeState.muted; Player.applyVolumeState(); Player.rememberVolumeState(); };

    refs.grabIco = el("span", { class: "np-ico", text: "\u2606" });
    refs.grabCount = el("span", { class: "np-count", text: "0" });
    refs.grabBtn = el("button", { class: "mini ico grab np-react", title: "Save this song" },
      [refs.grabIco, refs.grabCount]);
    refs.grabBtn.onclick = ChatPanels._onStarPress;
    refs.upvoteCount = el("span", { class: "np-count", text: "0" });
    refs.upvoteBtn = el("button", { class: "mini ico upvote np-react", title: "Upvote this song" },
      [el("span", { class: "np-ico", text: "\u25B2" }), refs.upvoteCount]);
    refs.upvoteBtn.onclick = ChatPanels._onVotePress;
    const npActions = el("div", { class: "np-actions" }, [refs.grabBtn, refs.upvoteBtn]);

    const playbackControls = el("div", { class: "playback-controls" }, [
      refs.joinGroup,
      el("div", { class: "volume-group" }, [refs.muteBtn, refs.volumeSlider, refs.resetBtn, npActions])
    ]);

    refs.skipNote = el("div", { class: "skip-note" });
    if (typeof Player !== "undefined" && Player.applyCover) Player.applyCover();

    refs.playerBarMount = el("div", { class: "col-bar-mount" });
    const nowPlaying = el("div", { class: "now-playing" }, [
      refs.playerBarMount,
      el("div", { class: "skip-row" }, [refs.songTitle, el("div", { class: "skip-group" }, [refs.skipBtn, refs.skipLockBtn])]),
      refs.playerFrame,
      refs.progressBar,
      el("div", { class: "np-row" }, [refs.npLabel, el("div", { class: "np-tools" }, [refs.coverBlockBtn, refs.coverHideBtn])]),
      refs.skipNote,
      playbackControls
    ]);

    // --- Block-572  Build the room screen: queues, People and chat
    refs.tabRoom = el("button", { class: "tab", text: "Room queue" });
    refs.tabHistory = el("button", { class: "tab", text: "History" });
    refs.tabMine = el("button", { class: "tab", text: "My queue" });
    refs.tabPlaylists = el("button", { class: "tab", text: "Playlists" });
    refs.tabRoom.onclick = () => { queueTab = "room"; QueuePanels._resetStackScroll(); _resetQueueLocks(); QueuePanels.renderQueuePanel(); };
    refs.tabMine.onclick = () => { queueTab = "mine"; QueuePanels._resetStackScroll(); _resetQueueLocks(); QueuePanels.renderQueuePanel(); };
    refs.tabHistory.onclick = () => { queueTab = "history"; QueuePanels._resetStackScroll(); _resetQueueLocks(); QueuePanels.renderQueuePanel(); };
    refs.tabPlaylists.onclick = () => { queueTab = "playlists"; PlaylistPanels.setView("list"); QueuePanels._resetStackScroll(); _resetQueueLocks(); QueuePanels.renderQueuePanel(); };
    refs.queueBody = el("div", { class: "queue-body" });
    refs.queueBarMount = el("div", { class: "col-bar-mount" });
    const queuePanel = el("div", { class: "queue-panel" }, [
      refs.queueBarMount,
      el("div", { class: "tabs" }, [refs.tabRoom, refs.tabHistory, refs.tabMine, refs.tabPlaylists]),
      refs.queueBody
    ]);

    refs.rosterBox = el("div", { class: "roster-box" });
    const inviteInput = el("input", { class: "invite-input", placeholder: "@user:server to invite" });
    const inviteBtn = el("button", { class: "invite-btn", text: "Invite" });
    inviteBtn.onclick = async () => {
      const v = inviteInput.value.trim();
      if (!v) return;
      try { await Actions.perform("room.invite", { userId: v }); inviteInput.value = ""; Logger.info("Invited " + v); }
      catch (e) { Logger.warn("Invite failed: " + e.message); }
    };
    // Two lists on purpose: here who did something, below who joined the room.
    refs.activeBox = el("div", { class: "active-box" });
    refs.roster = el("div", { class: "roster" }, [
      refs.activeBox,
      el("div", { class: "invite-row" }, [inviteInput, inviteBtn]),
      refs.rosterBox
    ]);

    refs.chatBox = el("div", { id: "chat-messages", class: "chat-messages" });
    refs.chatInput = el("input", { class: "chat-input", placeholder: "Message…" });

    const _showCryptoBanner = (show) => { if (refs.chatCryptoBanner) refs.chatCryptoBanner.style.display = show ? "flex" : "none"; };
    _showCryptoBannerNow = _showCryptoBanner;
    _wireCryptoReport();
    _reflectCryptoBanner = () => _showCryptoBanner(!(typeof Chat !== "undefined" && Chat.cryptoReady && Chat.cryptoReady()));
    // First try again at once. Not good? Then leave the room, throw away the old files of the service worker and load
    // the page again. That opens the room again.
    const _reconnectSecureChat = async (btn) => {
      if (btn) { btn.disabled = true; btn.textContent = _ccbWord("pressing"); }
      let ok = false;
      try { ok = !!(Chat.retryCrypto && await Chat.retryCrypto()); } catch (e) {}
      if (ok) { _showCryptoBanner(false); if (btn) { btn.disabled = false; btn.textContent = _ccbWord("button"); } return; }
      try { Room.leave("reconnecting secure chat", { reloading: true }); } catch (e) {}
      try { if (typeof window.__ddjpKillSW === "function") window.__ddjpKillSW(); } catch (e) {}
      setTimeout(() => location.reload(), 150);
    };
    refs.chatCryptoBanner = el("div", { class: "chat-crypto-banner", style: "display:none;" }, [
      el("span", { class: "ccb-text", text: _ccbWord("banner") }),
      el("button", { class: "ccb-btn", text: _ccbWord("button"), onclick: (e) => _reconnectSecureChat(e.currentTarget) })
    ]);

    refs.chatCount = el("span", { class: "chat-count", text: "" });
    const _updateChatCount = () => {
      let n = 0, max = 512;
      try { n = Chat.charCount(refs.chatInput.value.trim()); max = Chat.MAX_CHARS; } catch (e) {}
      refs.chatCount.textContent = n > max - max / 8 ? n + "/" + max : "";
      refs.chatCount.classList.toggle("over", n > max);
    };
    refs.chatInput.oninput = () => {
      _updateChatCount();
      try { ChatPanels._noteTooLong(Chat.charCount(refs.chatInput.value.trim()), Chat.MAX_CHARS, false); } catch (e) {}
    };
    // The chat can have changed while you typed. Then nothing goes out until you choose a chat.
    const sendChat = async () => {
      if (ChatPanels.chatLocked && ChatPanels.chatLocked()) return;
      if (ChatPanels.chatGone && ChatPanels.chatGone()) return;
      const v = refs.chatInput.value.trim();
      if (!v) return;
      // Keep the text in the box, and say why.
      if (!(Chat.cryptoReady && Chat.cryptoReady())) { _showCryptoBanner(true); return; }
      refs.chatInput.value = ""; refs.chatInput._back = "";
      const chatNow = () => { try { return (Room.chatTiers() || {}).activeId || null; } catch (e) { return null; } }, at = chatNow();
      let res;
      try { res = await Chat.send(v); } catch (e) { res = { ok: false, reason: "send-failed" }; }
      if (res && res.ok === false) {
        H.bringBack(refs.chatInput, v);
        if (chatNow() !== at) ChatPanels.lockChat();
        if (res.reason === "no-crypto") _showCryptoBanner(true);
        if (res.reason === "too-long") ChatPanels._noteTooLong(res.count, res.max, true);
        if (res.reason === "no-room") ChatPanels._noteChatConnecting();
      } else {
        ChatPanels._noteChatSent();
      }
    };
    refs.chatInput.onkeydown = (e) => { if (e.key === "Enter") sendChat(); };
    // Beside Send, because it shows where your message goes. ui/chat.js draws it.
    refs.chatPick = el("div", { class: "chat-pick" });
    // Lies over the bottom of the chat, so that nothing moves.
    refs.chatNote = el("div", { class: "chat-note", role: "status", "aria-live": "polite" });
    refs.chat = el("div", { class: "chat" }, [
      refs.chatCryptoBanner,
      refs.chatBox,
      el("div", { class: "chat-note-bar" }, [refs.chatNote]),
      el("div", { class: "chat-input-row" }, [refs.chatInput, refs.chatCount, refs.chatPick,
        refs.chatSend = el("button", { text: "Send", onclick: sendChat })])
    ]);

    // --- Block-573  Build the room screen: right-hand tabs, settings, logs
    // Hidden panels go on filling, so no chat or log is lost. What happens in the room stands between the messages. The
    // full list is under the gear.
    refs.tabChat = el("button", { class: "tab", text: "Chat" });
    refs.tabDM = el("button", { class: "tab tab-dm", text: "DMs", title: "Direct messages" });
    refs.tabPeople = el("button", { class: "tab", text: "People" });
    refs.tabRoomset = el("button", { class: "tab", text: "Room" });
    refs.tabGear = el("button", { class: "tab tab-gear", text: "⚙", title: "Logs & settings" });
    refs.tabChat.onclick = () => { rightTab = "chat"; _relockAllPanels(); QueuePanels.renderRightPanel(); };
    refs.tabDM.onclick = () => {
      rightTab = "dm";
      // Always the list first, or new messages stay hidden behind one conversation.
      ChatPanels._dmResetToList();
      _relockAllPanels(); ChatPanels.renderDMPanel(); QueuePanels.renderRightPanel();
    };
    refs.tabPeople.onclick = () => { rightTab = "people"; _relockAllPanels(); QueuePanels.renderRightPanel(); };
    refs.tabRoomset.onclick = () => { rightTab = "roomset"; _relockAllPanels(); QueuePanels.renderRightPanel(); };
    refs.tabGear.onclick = () => { rightTab = "gear"; _relockAllPanels(); QueuePanels._renderGear(); QueuePanels.renderRightPanel(); };

    refs.dmBox = el("div", { class: "dm-box" });
    refs.dm = el("div", { class: "dm" }, [refs.dmBox]);

    refs.settingsBox = el("div", { class: "settings-box" });
    // Above the part that scrolls, or the rows go behind the buttons.
    refs.settingsBar = el("div", { class: "settings-bar-slot" });
    refs.settings = el("div", { class: "settings" }, [refs.settingsBar, el("div", { class: "settings-scroll" }, [refs.settingsBox])]);

    refs.logsBox = el("div", { class: "logs-box" });
    refs.logsCount = el("span", { class: "logs-count", text: "" });
    // The filters only hide lines. Copying always takes everything.
    const levelSel = el("select", { class: "logs-level", title: "Hide lines below this level (the view only — copying always takes everything)" });
    for (const lv of Panels.logLevels()) {
      const o = el("option", { value: lv, text: lv === "debug" ? "everything" : lv + " and above" });
      o.value = lv;
      levelSel.appendChild(o);
    }
    levelSel.value = Panels.logLevel();
    levelSel.onchange = () => { Panels.setLogLevel(levelSel.value); };
    refs.logsCat = el("select", { class: "logs-level", title: "Show only one module's lines (the view only — copying always takes everything)" });
    refs.logsCat.onchange = () => { Panels.setLogCat(refs.logsCat.value); };
    // For everyone: often the answer you need is that the bot does not run here.
    const botStatusBtn = el("button", { class: "copy-btn logs-copy",
      title: "Write this client's bot state into the log below" , text: "Bot status" });
    botStatusBtn.onclick = () => {
      try {
        if (typeof BotRuntime !== "undefined" && BotRuntime.report) BotRuntime.report();
        else Logger.info("BotRuntime: not loaded in this build");
      } catch (e) { Logger.warn("BotRuntime: status unavailable — " + (e && e.message)); }
    };
    const auditBtn = el("button", { class: "copy-btn logs-audit", text: "History audit", title: "Compare this device's song history with the room's, read from its start (read-only)" });
    auditBtn.onclick = () => { try { Promise.resolve(Room.historyAudit()).catch((e) => Logger.warn("History audit failed — " + (e && e.message))); } catch (e) { Logger.warn("History audit unavailable — " + (e && e.message)); } };
    refs.logsBar = el("div", { class: "logs-bar" }, [
      el("div", { class: "logs-bar-line" }, [levelSel, refs.logsCat, refs.logsCount]),
      el("div", { class: "logs-bar-line logs-tools" }, [
        botStatusBtn,
        auditBtn,
        copyButton("Copy log", () => Panels._logText(), "copy-btn logs-copy", "Copy the WHOLE log — every level, both sessions — to the clipboard"),
      ]),
    ]);
    refs.logs = el("div", { class: "logs" }, [refs.logsBar, refs.logsBox]);

    refs.chatSettingsBox = el("div", { class: "chat-settings-box" });
    refs.chatSettingsBar = el("div", { class: "settings-bar-slot" });
    refs.chatSettings = el("div", { class: "chat-settings" }, [refs.chatSettingsBar, el("div", { class: "settings-scroll" }, [refs.chatSettingsBox])]);

    refs.feedHead = el("div", { class: "set-hint feed-head" });
    refs.feedBox = el("div", { class: "chat-messages feed-box" });
    refs.feedPanel = el("div", { class: "feed-panel" }, [refs.feedHead, refs.feedBox]);

    refs.subtabLogs = el("button", { class: "tab subtab", text: "Logs" });
    refs.subtabFeed = el("button", { class: "tab subtab", text: "Feed" });
    refs.subtabSettings = el("button", { class: "tab subtab", text: "Settings" });
    refs.subtabLogs.onclick = () => { gearTab = "logs"; Panels.renderLogs(); QueuePanels._renderGear(); };
    refs.subtabSettings.onclick = () => { gearTab = "settings"; _prefsLocked = true; Settings.renderChatSettings(); QueuePanels._renderGear(); };
    refs.subtabFeed.onclick = () => { gearTab = "feed"; QueuePanels._renderGear(); };
    refs.gear = el("div", { class: "gear-panel" }, [
      el("div", { class: "tabs subtabs" }, [refs.subtabLogs, refs.subtabFeed, refs.subtabSettings]),
      refs.logs,
      refs.feedPanel,
      refs.chatSettings
    ]);

    refs.rightBarMount = el("div", { class: "col-bar-mount" });
    const rightPanel = el("div", { class: "right-panel" }, [
      refs.rightBarMount,
      el("div", { class: "tabs" }, [refs.tabChat, refs.tabDM, refs.tabPeople, refs.tabRoomset, refs.tabGear]),
      refs.roster,
      refs.chat,
      refs.dm,
      refs.settings,
      refs.gear
    ]);

    const rightColumn = el("div", { class: "column column-right", "data-pane": "social" }, [rightPanel]);

    const columns = el("div", { class: "columns" }, [
      el("div", { class: "column column-left", "data-pane": "queues" }, [queuePanel]),
      el("div", { class: "column column-mid", "data-pane": "player" }, [nowPlaying]),
      rightColumn
    ]);
    refs.columns = columns;

    _buildPaneNav();

    main.appendChild(header);
    main.appendChild(columns);
    _applyLayout();

    if (_headerFit.mo) { try { _headerFit.mo.disconnect(); } catch (e) {} _headerFit.mo = null; }
    if (typeof MutationObserver !== "undefined") {
      // Something in the bar can grow while its width stays the same, like the countdown of an upgrade.
      _headerFit.mo = new MutationObserver(() => _fitHeader());
      _headerFit.mo.observe(header, { childList: true, subtree: true, characterData: true });
    }
    if (_headerFit.ro) { try { _headerFit.ro.disconnect(); } catch (e) {} }
    if (_marqueeRo) { try { _marqueeRo.disconnect(); } catch (e) {} _marqueeRo = null; }
    if (typeof ResizeObserver !== "undefined") {
      _headerFit.ro = new ResizeObserver(() => _fitHeader());
      _headerFit.ro.observe(header);
      if (refs.songTitle) {
        _marqueeRo = new ResizeObserver(() => Player._fitMarquee());
        _marqueeRo.observe(refs.songTitle);
      }
      if (refs.roomTitle) {
        _roomTitleRo = new ResizeObserver(() => Player._fitMarquee(refs.roomTitle, refs.roomTitleText));
        _roomTitleRo.observe(refs.roomTitle);
      }
    } else {
      window.addEventListener("resize", _fitHeader);
      window.addEventListener("resize", Player._fitAllMarquees);
    }
    _fitHeader();
  }

  // --- Block-574  Locks against a wrong click
  // Rules:    Rule-069  One number, list or rule has one home
  function _lockBar(which)  { return which === "skip" ? refs.skipLockBar : refs.leaveLockBar; }
  function _renderLock(which) { if (which === "skip") _renderSkipLock(); else _renderLeaveLock(); }
  function _setLock(which, locked) { if (which === "skip") _skipLocked = locked; else _leaveLocked = locked; }
  function _isLock(which) { return which === "skip" ? _skipLocked : _leaveLocked; }

  function _clearLockTimer(which) {
    if (_lockTimers[which]) { clearTimeout(_lockTimers[which]); _lockTimers[which] = 0; }
  }
  function _relock(which) {
    _clearLockTimer(which);
    _setLock(which, true);
    const bar = _lockBar(which);
    if (bar) { bar.style.transition = "none"; bar.style.transform = "scaleX(0)"; }
    _renderLock(which);
  }
  function _unlockTimed(which) {
    _clearLockTimer(which);
    _setLock(which, false);
    _renderLock(which);
    const bar = _lockBar(which);
    if (bar) {
      bar.style.transition = "none";
      bar.style.transform = "scaleX(0)";
      void bar.offsetWidth;
      bar.style.transition = "transform " + (_LOCK_UNLOCK_MS / 1000) + "s linear";
      bar.style.transform = "scaleX(1)";
    }
    _lockTimers[which] = setTimeout(() => { _lockTimers[which] = 0; _relock(which); }, _LOCK_UNLOCK_MS);
  }
  function _onLockClick(which) { if (_isLock(which)) _unlockTimed(which); else _relock(which); }

  function _renderSkipLock() {
    if (!refs.skipLockBtn || !refs.skipLockIco) return;
    refs.skipLockIco.textContent = _skipLocked ? "🔒" : "🔓";
    refs.skipLockBtn.classList.toggle("locked", _skipLocked);
    refs.skipLockBtn.title = _skipLocked ? "Click to unlock Skip" : "Skip unlocked — click to lock now";
  }

  function _renderLeaveLock() {
    if (!refs.leaveLockBtn || !refs.leaveLockIco) return;
    refs.leaveLockIco.textContent = _leaveLocked ? "🔒" : "🔓";
    refs.leaveLockBtn.classList.toggle("locked", _leaveLocked);
    refs.leaveLockBtn.title = _leaveLocked ? "Click to unlock Leave" : "Leave unlocked — click to lock now";
  }

  // Does not draw. The tab that opens draws itself.
  function _resetQueueLocks() {
    _plLocked = true;
    _uqLocked = true;
    _roomqLocked = true;
    _roomqUnlockAt = 0;
    if (_lockTimers.roomq) { clearTimeout(_lockTimers.roomq); _lockTimers.roomq = 0; }
    PlaylistPanels.disarm();
    _uqConfirmClear = false;
  }

  // Draws only the panels where something was open. Drawing all of them makes the queue blink at every click.
  function _relockAllPanels() {
    const settingsOpen = !_settingsLocked;
    const prefsOpen = !_prefsLocked;
    const queueOpen = !_plLocked || !_uqLocked || !_roomqLocked
      || PlaylistPanels.armed() || _uqConfirmClear;
    const dmOpen = !_dmLocked;
    _settingsLocked = true;
    _prefsLocked = true;
    _dmLocked = true;
    _resetQueueLocks();
    if (settingsOpen) Settings.renderSettings();
    if (prefsOpen) Settings.renderChatSettings();
    if (queueOpen) QueuePanels.renderQueuePanel();
    if (dmOpen && rightTab === "dm") ChatPanels.renderDMPanel();
  }

  function _panelLockBtn(locked, title, onToggle) {
    const btn = el("button", {
      class: "panel-lock-btn" + (locked ? " locked" : ""),
      title: title || (locked ? "Locked — click to unlock" : "Unlocked — click to lock"),
    });
    btn.appendChild(el("span", { class: "lock-ico", text: locked ? "🔒" : "🔓" }));
    btn.onclick = onToggle;
    return btn;
  }

  function _uqLockBtnEl() {
    return _panelLockBtn(_uqLocked,
      _uqLocked ? "Locked — click to unlock Clear" : "Unlocked — click to lock",
      () => { _uqLocked = !_uqLocked; _uqConfirmClear = false; _reflectUqLock(); });
  }
  function _reflectUqLock() {
    if (refs.uqLockBtn && refs.uqLockBtn.parentNode) {
      const fresh = _uqLockBtnEl();
      refs.uqLockBtn.parentNode.replaceChild(fresh, refs.uqLockBtn);
      refs.uqLockBtn = fresh;
    }
    _renderUqClear();
  }
  // Only this small part, so the rows of songs stay.
  function _renderUqClear() {
    if (!refs.uqClear) return;
    clear(refs.uqClear);
    const n = UserQueue.count ? UserQueue.count() : 0;
    if (n <= 0) return;
    if (_uqConfirmClear) {
      const confirmBtn = el("button", { class: "mini ico dconfirm uq-confirm", text: "\u2714\uFE0E", title: "Confirm — clear my whole queue" });
      confirmBtn.onclick = () => { _uqConfirmClear = false; UserQueue.clearQueue(); Roster.renderJoinBtn(); };
      refs.uqClear.appendChild(confirmBtn);
      refs.uqClear.appendChild(el("span", { class: "q-sep", "aria-hidden": "true" }));
    }
    const clearBtn = el("button", { class: "mini uq-clear", text: "✕ Clear",
      title: _uqLocked ? "Locked — unlock (right) to clear"
           : (_uqConfirmClear ? "Cancel — keep my queue" : "Clear my whole queue"),
      onclick: () => { if (_uqLocked) return; _uqConfirmClear = !_uqConfirmClear; _renderUqClear(); } });
    clearBtn.disabled = _uqLocked;
    refs.uqClear.appendChild(clearBtn);
  }

  function _roomqReflectLock() {
    if (queueTab !== "room" || !refs.queueBody) return;
    refs.queueBody.classList.toggle("roomq-locked", _roomqLocked);
    if (refs.roomqLockBtn && refs.roomqLockBtn.parentNode) {
      const fresh = _roomqLockBtn();
      refs.roomqLockBtn.parentNode.replaceChild(fresh, refs.roomqLockBtn);
      refs.roomqLockBtn = fresh;
    }
  }
  function _roomqRelockAndRender() {
    _roomqLocked = true; _roomqUnlockAt = 0;
    if (_lockTimers.roomq) { clearTimeout(_lockTimers.roomq); _lockTimers.roomq = 0; }
    _roomqReflectLock();
  }
  function _roomqLockClick() {
    if (_roomqLocked) {
      _roomqLocked = false; _roomqUnlockAt = Date.now();
      if (_lockTimers.roomq) clearTimeout(_lockTimers.roomq);
      _lockTimers.roomq = setTimeout(_roomqRelockAndRender, _LOCK_UNLOCK_MS);
    } else {
      _roomqLocked = true; _roomqUnlockAt = 0;
      if (_lockTimers.roomq) { clearTimeout(_lockTimers.roomq); _lockTimers.roomq = 0; }
    }
    _roomqReflectLock();
  }
  function _roomqLockBtn() {
    const btn = el("button", {
      class: "panel-lock-btn" + (_roomqLocked ? " locked" : ""),
      title: _roomqLocked ? "Locked — click to unlock the queue controls for 5s" : "Unlocked — click to lock now",
    });
    btn.appendChild(el("span", { class: "lock-ico", text: _roomqLocked ? "🔒" : "🔓" }));
    if (!_roomqLocked) {
      const bar = el("div", { class: "roomq-lock-timer" });
      // The button can be drawn again meanwhile. Then the bar goes on where it was.
      const elapsed = _roomqUnlockAt ? (Date.now() - _roomqUnlockAt) : 0;
      if (elapsed > 0 && elapsed < _LOCK_UNLOCK_MS) bar.style.animationDelay = "-" + Math.round(elapsed) + "ms";
      btn.appendChild(bar);
    }
    btn.onclick = () => _roomqLockClick();
    return btn;
  }

  // How the other screen files ask for tabs and locks.
  UIBase.publish({
    _uqLockBtnEl, _renderUqClear, _roomqLockBtn, _panelLockBtn, _relockAllPanels,
    _fitHeader, _relock, _renderLeaveLock, _bgLeaveRoom, _setLayout, buildMainDom,
    headerFit: () => _headerFit,
    layouts: () => LAYOUTS.map((l) => Object.assign({}, l)), layoutMode: () => layoutMode,
    plLocked: () => _plLocked, setPlLocked: (v) => { _plLocked = v; },
    queueTab: () => queueTab, rightTab: () => rightTab, gearTab: () => gearTab,
    paneShown: (p) => layoutMode === "wide" ? true
      : layoutMode === "compact" ? (p === "player" || compactSide === p)
      : phonePane === p,
    setRightTab: (v) => { rightTab = v; },
    settingsLocked: () => _settingsLocked, setSettingsLocked: (v) => { _settingsLocked = v; },
    prefsLocked: () => _prefsLocked, setPrefsLocked: (v) => { _prefsLocked = v; },
    roomqLocked: () => _roomqLocked, uqLocked: () => _uqLocked,
    dmLocked: () => _dmLocked, setDmLocked: (v) => { _dmLocked = !!v; },
    reflectCryptoBanner: (...a) => { if (_reflectCryptoBanner) _reflectCryptoBanner(...a); },
    reflectPlaybackHold: (...a) => { if (_reflectPlaybackHold) _reflectPlaybackHold(...a); },
  });

  return { buildMainDom, _setLayout, _bgLeaveRoom };
})();
