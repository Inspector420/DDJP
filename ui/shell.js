// ui/shell.js
// THE MAIN SCREEN · LAYOUT · MISCLICK LOCKS · MODULE STATE · `_bgLeaveRoom` — the last of the ten
// files `MODULES.md` §The app layers records, extracted at ddjp_397. `ui/interface.js` no longer exists.
//
// ── CUT LAST, AND THE REASON HELD ────────────────────────────────────────────────────────────
// This file holds `buildMainDom` and 202 of the `refs` assignments: it is the WRITER every other
// ui/ file reads. Extracting it while nine readers were still inside one file would have made
// every one of those a seam to negotiate. Cut once the readers were already out, the seam is a
// destructure and a publish.
//
// ── `_bgLeaveRoom` CAME FROM INSIDE `MODULE STATE` ──────────────────────────────────────────
// A function sitting among the declarations, left there at ddjp_386 when the player cluster went.
// It is room TEARDOWN and it owns the locks below, so it is this file's — the partition finding
// one last time: **the banner is a reading aid; the cluster is an ownership unit.**
//
// ── THE PRIMITIVES ARE DESTRUCTURED, NOT REWRITTEN ──────────────────────────────────────────
// `el`, `clear`, `RANKS` and the rest live in ui/base.js now. They are bound to local names below
// so that every call in the moved code reads exactly as it did — a rewrite of hundreds of call
// sites would have been hundreds of chances to get a call SHAPE wrong, which is the fragile kind.
//
// Depends on: UIBase, and every other ui/ file at call time.

const Shell = (() => {

  // `refs` and these three objects are read and written by more than one ui/ file, so they live
  // in ui/base.js and each file binds the SAME object. Not a copy: a second `refs` would be two
  // tables describing one screen.
  const { refs, _bg, _playerVol, volumeState } = UIBase;
  const H = UIBase.host;
  // MEASURED, not guessed: these are the only names from ui/base.js the moved code actually uses.
  // The first version of this line destructured everything the old published seam carried and
  // `no-unused-vars` refused thirteen of them — a destructure is a DECLARATION, so importing what
  // you might need is the same defect as declaring what you do not use.
  const { el, clear, copyButton } = H;
  const SKIP_NOTE_CLEAR_MS = H.SKIP_NOTE_CLEAR_MS();   // `_LOCK_UNLOCK_MS` is declared below, here
  const RELOAD_TITLE = H.RELOAD_TITLE();             // the ↻'s hover words (`ddjp_712`)

  // ══ MODULE STATE
  //
  // Every mutable value in this file, gathered. A render reads these live, so a render is never
  // purely a function of backend state.
  // ────────────────────────────────────────────────────────────────────────────────────────

  // --- module-level refs (built in enterMainScreen) ---
  let queueTab = "room";   // "room" | "mine" | "history" | "playlists"
  let rightTab = "chat"; // "chat" | "dm" | "people" | "roomset" | "gear"
  let gearTab = "logs";  // sub-tab within the gear panel: "logs" | "feed" | "settings"
  let _uqConfirmClear = false;  // My-Queue "Clear" armed for its two-step inline confirm
  // The now-playing ★ (save to a playlist) and ▲ (upvote) affordances are backed by the
  // Reactions feature module, keyed by PLAY-INSTANCE (not songKey): pressing emits a
  // spine event (ddjp.dj.save / ddjp.dj.vote) and latches the button "on" for the current
  // song; it goes live again when the song changes. The star opens the same add-to-
  // playlist picker as History's ＋, and only latches if a track was actually added. Both
  // affordances appear in two places (the player bar + the room-queue now-playing row) and
  // read the same Reactions state, so pressing one reflects in the other. No UI-local
  // pressed-state is kept here — the module is the single source of truth.
  let layoutMode = "wide";   // "wide" | "compact" | "phone" — picked from the tiles in your picture's menu (`ddjp_699`)
  let phonePane = "player";  // which single pane shows in phone mode: "queues" | "player" | "social"
  let compactSide = "social"; // compact mode's switchable panel: "social" (chat/people) | "queues"
  // Skip / Leave locks (local-only, view-only). Both DEFAULT to LOCKED and
  // auto-relock: a click unlocks the action for _LOCK_UNLOCK_MS while a small timer
  // bar fills left→right under the button, then it re-locks itself. Clicking again
  // while unlocked re-locks immediately. Never a protocol event.
  let _skipLocked = true;    // local-only: when true, the Skip button is inert (clicking does nothing)
  let _leaveLocked = true;   // local-only: when true, the Leave-the-DJ-queue button is inert
  const _LOCK_UNLOCK_MS = 5000;
  const _lockTimers = { skip: 0, leave: 0, roomq: 0 };   // pending auto-relock setTimeout handles
  // Room-queue master lock (like Skip: a click unlocks for _LOCK_UNLOCK_MS with a timer
  // bar, then auto-relocks; also relocks on any tab change). While locked the per-row
  // controls and "Reset rotation" are HIDDEN (the owner, ddjp_635). View-only, no protocol.
  let _roomqLocked = true;
  let _roomqUnlockAt = 0;   // Date.now() at unlock — lets the timer bar resume across re-renders
  // Playlists-tab and My-Queue-tab master locks (NON-timed, like the settings lock):
  // locked by default, re-lock on any tab change (queue tabs + right-panel tabs).
  // While locked, the playlist rename/delete and the My-Queue "Clear" can't even be armed.
  let _plLocked = true;
  let _uqLocked = true;
  // The DM list's lock (the owner, ddjp_635): Clear list and each conversation's ✕. NON-timed like these two, and
  // re-locked by `_relockAllPanels` — a right-panel tab or pane change — never by the queue tabs.
  let _dmLocked = true;
  // Room-settings master lock (owner-only, local-only, view-only). Like skip/leave it
  // DEFAULTS to LOCKED and re-locks whenever the owner (re-)enters the Room settings tab,
  // so a stray click can't change room config. UNLIKE skip/leave there is NO timed
  // auto-relock: once the owner unlocks, settings stay editable until they lock again or
  // leave the tab. When locked, every settings control is inert.
  let _settingsLocked = true;
  // Same master-lock idea for the ⚙ gear -> Settings sub-tab (per-user display
  // prefs). Locked by default, re-locked on every entry to the Settings sub-tab,
  // NO timed auto-relock — exactly like the Room-tab lock above, just guarding
  // accidental changes rather than owner-only config. When locked, every pref
  // control is inert.
  let _prefsLocked = true;
  // Header responsive shrinker state. The header shrinks in PRIORITY order when it
  // overflows: server part of @user:server dies first, then username, then rank,
  // then room title (always >=1 char), then the back button collapses to an arrow.
  // The room's copy button and your picture never shrink. `mo` re-fits when what is IN the header changes (`ddjp_699`).
  const _headerFit = { fullId: "", level: 0, ro: null, mo: null };
  let _marqueeRo = null;
  let _roomTitleRo = null;   // ResizeObserver on the title box — re-fits the marquee on width changes (window resize, layout switch)
  let _marqueeRaf = 0;     // pending rAF handle, so rapid resize/RO bursts coalesce to one fit
  let _reflectCryptoBanner = null;   // set in buildMainDom; shows/hides the "secure chat offline" banner from Chat.cryptoReady()
  let _showCryptoBannerNow = null;   // set in buildMainDom: show (true) or hide (false) the banner drawn now
  // SECURE CHAT'S REPORT (773): the transport's own trying, heard once per page (`MiddleLayer.on("report")`). "trying" shows the
  // banner and "back" hides it — the one path; the 5 s poll that re-read `Chat.cryptoReady()` went. Branches on the kind and
  // the shared word (`SharedWords.stateOf`), never on `detail`. With no room's screen drawn there is no banner: nothing shown.
  let _cryptoReportWired = false;
  function _onCryptoReport(r) {
    if (!r || r.kind !== "secure-chat-offline" || typeof SharedWords === "undefined" || !_showCryptoBannerNow) return;
    const st = SharedWords.stateOf(r);
    if (st === "trying") _showCryptoBannerNow(true);
    else if (st === "back") _showCryptoBannerNow(false);
  }
  function _wireCryptoReport() {
    if (_cryptoReportWired) return;
    try { MiddleLayer.on("report", _onCryptoReport); _cryptoReportWired = true; } catch (e) { /* an engine that cannot report */ }
  }
  // The banner's words, from the one table (`core/sharedwords.js`): today's, unchanged.
  const _ccbWord = (place) => (typeof SharedWords !== "undefined" && SharedWords.words("secure-chat-offline", place)) || "";
  let _reflectPlaybackHold = null;   // set in buildMainDom; shows/hides the "catching up / waiting for history" banner from Playback.onHoldChange



  // ROOM TEARDOWN, and it stays HERE rather than going to ui/player.js with its banner.
  // Owner ruling at ddjp_386: the banner is a reading aid, the cluster is an ownership
  // unit. This function owns teardown of the misclick locks below and the thumbnail
  // observer, so it belongs with them; it reaches into ui/player.js for `_bgUnpaint` and,
  // since J83, `clearPlayer` / `clearProgress`.
  function _bgLeaveRoom() {
    if (_bg.timer) { clearTimeout(_bg.timer); _bg.timer = null; }
    _bg.seq++;
    _bg.roomId = null;
    Player._bgUnpaint();
    // THE PLAYER STOPS WITH THE ROOM (J83): it was only hidden, and the music went on in the lobby. The video and the
    // progress frame stop here; the next room's entry builds the player afresh.
    try { if (Player.clearPlayer) Player.clearPlayer(); } catch (e) {}
    // AND LETS GO OF WHAT IT KEEPS (`ddjp_714`): the check stops, and SoundCloud's one frame goes out of the page.
    try { if (Player.releasePlayer) Player.releasePlayer(); } catch (e) {}
    try { if (Player.clearProgress) Player.clearProgress(); } catch (e) {}
    // Stop the two-way volume poll — the player is going away; it restarts on the
    // next player-ready. (Was previously left running after leaving a room.)
    if (_playerVol.pollTimer) { clearInterval(_playerVol.pollTimer); _playerVol.pollTimer = null; }
    if (_marqueeRo) { try { _marqueeRo.disconnect(); } catch (e) {} _marqueeRo = null; }
    if (_marqueeRaf) { cancelAnimationFrame(_marqueeRaf); _marqueeRaf = 0; }
    PlaylistPanels._thumbReset();                                  // disconnect the thumbnail viewport observer + clear pending fetches
    if (_lockTimers.skip)  { clearTimeout(_lockTimers.skip);  _lockTimers.skip = 0; }
    if (_lockTimers.leave) { clearTimeout(_lockTimers.leave); _lockTimers.leave = 0; }
    if (_lockTimers.roomq) { clearTimeout(_lockTimers.roomq); _lockTimers.roomq = 0; }
    _skipLocked = true; _leaveLocked = true;   // next room entry starts locked
    _roomqLocked = true; _roomqUnlockAt = 0; _plLocked = true; _uqLocked = true; _dmLocked = true;
  }

  // ────────────────────────────────────────────────────────────────────────────────────────
  // ══ LAYOUT
  //
  // Wide, compact and phone. The header text-ladder and the pane-nav placement.
  // ────────────────────────────────────────────────────────────────────────────────────────

  // --- Layout selector -------------------------------------------------------
  // Three layouts, all driven by a data-layout attribute on .columns plus a
  // data-pane attribute for phone mode — PURE CSS visibility/sizing. The player
  // box (#player) is NEVER unmounted or moved between modes; switching only
  // toggles what's shown, so playback continues even when the player pane is
  // hidden (phone mode). This is the hard constraint: re-rendering or relocating
  // the player node would tear down the YouTube iframe and stop the music.
  //   • wide    — three columns side by side (the default).
  //   • compact — queues + player share the left/main area; chat/people stays.
  //   • phone   — one pane at a time (queues | player | social), 3 buttons up top.
  // The active mode is a per-device view preference, not a room/protocol setting.
  // PICKED IN YOUR PICTURE'S MENU SINCE `ddjp_699` (the owner's: "we can also remove the layout button and also put it there in
  // where we have 3 squares per layout or rectagle offering the layout but it must look good asa whole"): ⊞ left the top bar, and
  // the menu draws one tile per row of this table (`ui/roster.js`), `cols` columns in its little drawing, the word under it.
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
    _renderPaneNav();   // rebuild the bar's buttons for the mode + active pane
    _placePaneNav();    // move the (stateless) bar to the right slot for the mode
    _labelQueueTabs();  // "Room Q" / "My Q" on a phone
    Roster.renderJoinBtn();    // re-place Join/Leave for the mode: the ladder in wide and compact; on a phone, in full, beside or under (`ddjp_702`)
    if (typeof Player._fitAllMarquees === "function") Player._fitAllMarquees();   // title box widths change per mode
    if (PlaylistPanels.previewActive()) PlaylistPanels._positionPreview();   // keep an open preview pinned to its column across a layout switch
    if (PlaylistPanels.regionBlocksOpen()) PlaylistPanels._geoPlace();     // and Region Blocks, which opens as the preview does (`ddjp_729`)
  }

  // THE QUEUE TABS SHORTEN ON A PHONE (the owner, ddjp_635), so the four stay on one line. "Phone" is the layout
  // selector's mode — the one way this tree tells a phone apart — never the window's width. The full name stays as
  // the tooltip.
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
    try { ChatPrefs.setLayout(mode); } catch (e) {}   // remember it for next login (device-local)
    _applyLayout();
  }
  // Entering the social pane via the top pane switcher ("Chat") always lands on the CHAT
  // sub-tab — not whatever sub-tab (People / Room / ⚙) was last open — so the labelled
  // "Chat" button does what it says. Reset + repaint the right panel before switching pane.
  function _setPhonePane(pane) { if (pane === "social") { rightTab = "chat"; QueuePanels.renderRightPanel(); } phonePane = pane; _applyLayout(); _relockAllPanels(); }
  function _setCompactSide(side) { if (side === "social") { rightTab = "chat"; QueuePanels.renderRightPanel(); } compactSide = side; _applyLayout(); _relockAllPanels(); }

  // Apply one shrink level to the header (idempotent for a given level).
  function _applyHeaderLevel(n) {
    const idEl = refs.myIdBadge, backBtn = refs.backBtn, title = refs.roomTitle;
    const full = _headerFit.fullId || "";
    const at = full.indexOf(":");
    const userPart = at > 0 ? full.slice(0, at) : full;   // @user (no :server)
    // L1+: drop the :server from the id.
    if (idEl) idEl.textContent = (n >= 1 && userPart) ? userPart : full;
    // L2+: let the username ellipsis-truncate (tighten its max-width via a class).
    if (idEl) idEl.classList.toggle("fit-tight", n >= 2);
    // L3+: truncate the room title harder (still >=1 char via CSS min-width). (The rank's rung went with the rank's pill, which
    // left the top bar for your picture's menu at `ddjp_702`: a rung that shortens nothing reads as one that works.)
    if (title) title.classList.toggle("fit-tight", n >= 3);
    // L4+: nothing left to collapse. The button is `copy-btn icon-only`, which is a fixed 26px
    // square from L0 — it is already at its minimum before the ladder reaches this rung, so the
    // old `collapsed` toggle would have been a class that changed nothing. Removed rather than
    // left in place, because a ladder step that does nothing reads as a step that works.
    if (backBtn) backBtn.textContent = "\u2190";
  }

  // Progressively shrink the header until it stops overflowing (or we run out of
  // levels). Measures scrollWidth vs clientWidth on the header row.
  function _fitHeader() {
    const header = refs.mainHeader;
    if (!header) return;
    const MAX = 4;
    // Start from nothing-shrunk and step up only as needed.
    let n = 0;
    _applyHeaderLevel(0);
    // overflow check: add levels while the content is wider than the box.
    while (n < MAX && header.scrollWidth > header.clientWidth + 1) {
      n += 1;
      _applyHeaderLevel(n);
    }
    _headerFit.level = n;
    H.placeMenus();   // the fit can move a button (a name shrunk or grown back): every open top-bar menu follows it (J134; `ddjp_698`)
    // The fit's OWN writes (the shortened id, the tight classes, the arrow) are not a change of what is in the header: taken here,
    // so they never call the fit back (the fifty-seventh signature: a write fires only a change that moved).
    if (_headerFit.mo) { try { _headerFit.mo.takeRecords(); } catch (e) {} }
  }

  // The higher-level pane nav — built ONCE as a buttons-only bar that lives in
  // the top slot (above the columns) for both compact and phone; hidden in wide.
  // It behaves like the settings sub-bar, but as a tier ABOVE the natural bars.
  // Compact and phone are just "wide, filtered": the buttons toggle which of the
  // three existing columns are visible — nothing renders, moves, or rebuilds. So
  // chat (RAM-only) and the player iframe are never touched, and switching
  // layouts or panes never drops chat or stops playback.
  //   • wide    — not shown (the natural tabs suffice; all three columns show).
  //   • compact — Chat | Queues: player column always shown + the selected one of
  //               (chat column, queue column).
  //   • phone   — Queues | Player | Chat: exactly one column shown at a time
  //               (like wide, one section at a time).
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
      // Phone = wide, but one of the three sections at a time. The bar simply
      // picks which single column shows; each section keeps its own inner bars.
      items = [["queues", "Queues"], ["player", "Player"], ["social", "Chat"]];
      active = phonePane;
      onPick = (id) => _setPhonePane(id);
    } else { // compact
      items = [["social", "Chat"], ["queues", "Queues"]];
      active = compactSide;
      onPick = (id) => _setCompactSide(id);
    }
    for (const [id, label] of items) {
      const b = el("button", { class: "pane-nav-btn" + (id === active ? " active" : ""), text: label });
      b.dataset.pane = id;          // the notification dots find their switch by pane (ddjp_441)
      b.onclick = () => onPick(id);
      bar.appendChild(b);
    }
    try { ChatPanels._renderLevelDots(); } catch (e) {}
  }

  // Put the (stateless) bar inside the mount of the square it controls, so it
  // rides INSIDE the active/visible square — never floating above, never inside a
  // hidden one. Phone: the active column's mount. Compact: the combined
  // chat/queues square's mount (whichever of the two is currently shown). Wide:
  // not mounted anywhere visible (the bar is hidden via CSS).
  function _placePaneNav() {
    const bar = refs.paneNav;
    if (!bar) return;
    let mount = null;
    if (layoutMode === "phone") {
      mount = (phonePane === "queues") ? refs.queueBarMount
            : (phonePane === "player") ? refs.playerBarMount
            : refs.rightBarMount;
    } else if (layoutMode === "compact") {
      // The bar belongs to the combined chat/queues square — mount it in whichever
      // of the two is visible right now.
      mount = (compactSide === "queues") ? refs.queueBarMount : refs.rightBarMount;
    }
    if (mount && bar.parentNode !== mount) mount.appendChild(bar);
    // Wide: leave the bar wherever; it's hidden via CSS (_renderPaneNav).
  }

  // ────────────────────────────────────────────────────────────────────────────────────────
  // ══ THE MAIN SCREEN
  //
  // buildMainDom builds the whole main screen in one function. By some way the largest thing in
  // this file.
  // ────────────────────────────────────────────────────────────────────────────────────────

  function buildMainDom(main, room) {
    // Header: back, room title, upgrade slot, my identity (your picture) on the right.
    // ── SQUARE, BY BORROWING THE COPY BUTTON'S SHAPE (browser run) ─────────────────────────
    // `.back-btn.collapsed` set `width: 32px; padding: 6px 0` with NO height, so the box was sized
    // by the arrow's line-height and came out oblong and borderless beside the copy buttons it
    // sits next to. `.copy-btn.icon-only` already solves exactly this — both dimensions explicit,
    // flex-centred, bordered — so this borrows it rather than adding a FOURTH button style.
    // The box is 26px and the arrow is sized to fit it, not the other way round.
    //
    // ORDER MATTERS AND IS WHY NO NEW RULE IS NEEDED: `.copy-btn` and `.copy-btn.icon-only` are
    // declared AFTER `.back-btn` in `index.html`, so their background, border and box win on
    // source order at equal specificity. `.back-btn` still supplies `flex-shrink` and the cursor.
    //
    // THE OTHER CALLER IS UNTOUCHED: `← Rooms` on the loading screen keeps the wide pill, because
    // it has a WORD in it and a 26px square would clip it. Two callers, one changed.
    const backBtn = el("button", { class: "back-btn copy-btn icon-only", text: "\u2190" });
    // BACK TO THE LOBBY LEAVES THE ROOM (J83, the owner's ruling 18): the ONE leave step stops everything of it — the music,
    // the queue, chat, history, presence, its timers and its bot — and the lobby runs only the lobby's and the account's.
    backBtn.onclick = () => { Room.leave("back to the lobby"); _bgLeaveRoom(); Screens.showScreen("screen-rooms"); Screens.renderRoomList(Room.scanDDJPRooms()); };
    refs.backBtn = backBtn;

    // THE ROOM'S ⧉ LEFT THE TOP BAR (`ddjp_702`, the owner's: "maybe put the room Id in its own segment betwhen the user and matrix
    // statuses", then "remove room at the top"): your picture's menu holds the room's name, its ID and their ⧉ (`ui/roster.js`).
    // A BOX AND AN INNER TEXT NODE, the same shape `songTitle`/`songTitleText` has — the marquee
    // translates the TEXT inside a clipping BOX, so a bare `<h2>` has nothing to move.
    refs.roomTitleText = el("span", { class: "room-title-text", text: room.name || room.spaceId });
    refs.roomTitle = el("h2", { class: "room-title" }, [refs.roomTitleText]);
    const titleGroup = el("div", { class: "title-group" }, [refs.roomTitle]);

    // The viewer's own Matrix id is intentionally NOT shown as text anymore. refs.myIdBadge stays defined (renderMyRank / the
    // header shrinker reference it, both null-guarded) but is not placed in the header.
    refs.myIdBadge = el("span", { class: "my-id" });
    // COPY-MY-ID AND THE VIEW BUTTON ⊞ LEFT THE TOP BAR (`ddjp_699`, the owner's: "we can move the top bar button to copy user
    // name in the status under profile ... and we can also remove the layout button and also put it there"): both are in your
    // picture's menu now (`ui/roster.js`) — its top row's ⧉ and its layout tiles; and since `ddjp_702` the rank's pill and the
    // room's ⧉ too (its room segment). Own avatar — top-right; clicking it opens that menu; updated live via onAvatarChange.
    // avatarNote shows upload status.
    refs.myAvatarSlot = el("div", { style: "display:inline-flex;align-items:center;" });
    refs.avatarNote = el("span", { style: "font-size:11px;color:#888;white-space:nowrap;" });
    const myIdentity = el("div", { class: "my-identity" }, [refs.myAvatarSlot, refs.avatarNote]);

    const header = el("div", { class: "main-header" }, [
      backBtn,
      titleGroup,
      refs.upgradeSlot = el("div", { class: "upgrade-slot" }),   // upgrade (when shown) to the right of the room name
      myIdentity
    ]);
    refs.mainHeader = header;

    // Now-playing: video title (left) + Skip (right) above the embed; a
    // controls row below it with join/leave (left) and mute, volume, reload
    // and ★/▲ (right).
    refs.songTitleText = el("span", { class: "song-title-text" });
    refs.songTitle = el("span", { class: "song-title" }, [refs.songTitleText]);
    refs.skipBtn = el("button", { class: "skip-btn", text: "⏭ Skip" });
    refs.skipBtn.onclick = async () => {
      if (_skipLocked) return;   // lock engaged — Skip is inert (local-only); the button itself doesn't change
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
        Player.renderNowPlaying();   // re-evaluate disabled state from real stream state
      }
    };
    // Skip lock (local-only): a square button the same height as Skip. Starts
    // LOCKED; a click unlocks Skip for 5s (timer bar fills left→right under the
    // button) then it auto-relocks. While locked, clicking Skip does nothing.
    refs.skipLockBtn = el("button", { class: "skip-lock-btn", title: "Click to unlock Skip" });
    refs.skipLockIco = el("span", { class: "lock-ico" });
    refs.skipLockBar = el("div", { class: "lock-timer" });
    refs.skipLockBtn.appendChild(refs.skipLockIco);
    refs.skipLockBtn.appendChild(refs.skipLockBar);
    refs.skipLockBtn.onclick = () => _onLockClick("skip");
    _renderSkipLock();
    refs.player = el("div", { id: "player" });   // the room's player box: the plug makes the service's player in it (J29)
    // The click-shield over the player — ONE cover with three reasons, decided in ui/player.js
    // (`_coverFor`, ddjp_450): nothing playing (it blocks YouTube's replay/poster so a finished song
    // can't be restarted locally out of step with the room), this device HIDING the video (dark, the
    // sound plays on), or this device BLOCKING YouTube's overlay (transparent). Otherwise hidden, so
    // YouTube's native controls work.
    refs.playerShield = el("div", { class: "player-shield" });
    refs.playerFrame = el("div", { class: "player-frame" }, [refs.player, refs.playerShield]);
    // PLAYBACK HOLD BANNER — mounted under the player, because that is what the user is looking
    // at when the music stops. A deliberate hold is indistinguishable from a hang unless it says
    // so. No button: there is nothing for the user to do, and offering an action would imply
    // otherwise. It clears itself when this client catches up or the gap fills.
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
    // Playback progress bar — thin button-blue fill that glides left→right with
    // the song. Display only (not a scrubber). Driven by a rAF loop that reads the
    // live player each frame (ui/player.js `_progTick`).
    refs.progressFill = el("div", { class: "progress-fill" });
    refs.progressBar = el("div", { class: "progress-bar" }, [refs.progressFill]);
    refs.playerFrame.appendChild(refs.playbackHoldBanner);
    refs.npLabel = el("div", { class: "np-label muted" });
    // The player's view controls (owner rulings, ddjp_450), at the Now-playing line's right end, under
    // the video they act on: 🖱 keeps the mouse off it, 👁 hides it while the sound plays on. They
    // borrow the reload button's look; `Player` owns what they mean and lights them.
    refs.coverBlockBtn = el("button", { class: "reset-btn np-tool", text: "\uD83D\uDDB1" });
    refs.coverBlockBtn.onclick = () => { Player.toggleOverlayBlocked(); };
    refs.coverHideBtn = el("button", { class: "reset-btn np-tool", text: "\uD83D\uDC41" });
    refs.coverHideBtn.onclick = () => { Player.togglePlayerHidden(); };

    // Join/Leave the DJ rotation — moved here from the personal-queue tab.
    refs.joinBtn = el("button", { class: "join-btn" });
    refs.joinBtn.onclick = () => {
      // The leave-lock only gates LEAVING (when active); Join is never behind a lock. The room's
      // join rule can still refuse it — `Roster.renderJoinBtn` greys the button and says why.
      if (UserQueue.isActive()) {
        if (_leaveLocked) return;   // locked — Leave is inert; the button doesn't change
        UserQueue.leaveRoomQueue();
      } else {
        UserQueue.joinRoomQueue();
      }
      Roster.renderJoinBtn();
    };
    // Leave lock (local-only): a square button the same height as the join/leave
    // button, shown ONLY while in the queue (Leave mode). Starts LOCKED each time it
    // appears; a click unlocks Leave for 5s (timer bar fills left→right) then it
    // auto-relocks. While locked, clicking Leave does nothing.
    refs.leaveLockBtn = el("button", { class: "leave-lock-btn", title: "Click to unlock Leave" });
    refs.leaveLockIco = el("span", { class: "lock-ico" });
    refs.leaveLockBar = el("div", { class: "lock-timer" });
    refs.leaveLockBtn.appendChild(refs.leaveLockIco);
    refs.leaveLockBtn.appendChild(refs.leaveLockBar);
    refs.leaveLockBtn.onclick = () => _onLockClick("leave");
    refs.joinGroup = el("div", { class: "join-group" }, [refs.joinBtn, refs.leaveLockBtn]);

    // ↻ (`ddjp_712`, the owner's design): a tap reloads the song at the room's point, a hold (`H.holdButton`, its blue ring)
    // rebuilds the whole player — both in THIS browser only, never a protocol event; nothing reaches the room.
    refs.resetBtn = el("button", { class: "reset-btn", text: "↻", title: RELOAD_TITLE, "aria-label": RELOAD_TITLE });
    H.holdButton(refs.resetBtn, () => Player.reloadCurrentSong(), () => Player.rebuildPlayer());

    // Volume + mute — entirely local playback control, applied straight to
    // the room's player (through the plug). Never a protocol event; nothing here is sent
    // to the room or other clients. REMEMBERED ON THIS DEVICE (J134, the owner's): seeded here from what was saved — after
    // sign-in, so it is this account's — full and unmuted until anything is; each change saved as it is made.
    try {
      const lvl = ChatPrefs.playerVolume(), muted = ChatPrefs.playerMuted();
      if (typeof lvl === "number" && isFinite(lvl)) volumeState.level = lvl;
      if (typeof muted === "boolean") volumeState.muted = muted;
    } catch (e) { /* as before: full, unmuted */ }
    refs.volumeSlider = el("input", { class: "volume-slider", type: "range", min: "0", max: "100", value: String(volumeState.level) });
    refs.volumeSlider.oninput = () => {
      volumeState.level = parseInt(refs.volumeSlider.value, 10);
      if (volumeState.level > 0) volumeState.muted = false;
      Player.applyVolumeState();
      Player.rememberVolumeState();
    };
    refs.muteBtn = el("button", { class: "mute-btn", text: (volumeState.muted || volumeState.level === 0) ? "🔇" : "🔊" });
    refs.muteBtn.onclick = () => { volumeState.muted = !volumeState.muted; Player.applyVolumeState(); Player.rememberVolumeState(); };

    // ★ save-to-playlist + ▲ upvote for the now-playing song, backed by Reactions
    // (see the note by the top-of-file state comment). They act on the current song and
    // reflect its latched add/vote state; disabled when nothing is playing. Same handlers
    // drive the room-queue now-playing row, so the two locations stay in step.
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
    // Light the toggles from what this device remembers, before the first song draws the cover.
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

    // One queue panel toggling Room rotation vs History vs My personal queue vs Playlists — IN THAT ORDER, every layout (`ddjp_702`,
    // the owner's: "also in the queues my queue and history shoudl switch palces"), the phone's short labels too.
    refs.tabRoom = el("button", { class: "tab", text: "Room queue" });
    refs.tabHistory = el("button", { class: "tab", text: "History" });
    refs.tabMine = el("button", { class: "tab", text: "My queue" });
    refs.tabPlaylists = el("button", { class: "tab", text: "Playlists" });
    // Switching queue tabs resets the windowed-stack scroll so re-entering a tab (My
    // Queue / a playlist) shows the top, not wherever you last were. The offset is still
    // preserved across the WITHIN-tab re-renders that add/remove/reorder trigger — those
    // don't go through here. (_stackScrollTop is shared by both windowed surfaces, so the
    // reset also stops one surface's depth leaking into the other.)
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

    // Roster + rank controls + invite
    refs.rosterBox = el("div", { class: "roster-box" });
    const inviteInput = el("input", { class: "invite-input", placeholder: "@user:server to invite" });
    const inviteBtn = el("button", { class: "invite-btn", text: "Invite" });
    inviteBtn.onclick = async () => {
      const v = inviteInput.value.trim();
      if (!v) return;
      try { await Actions.perform("room.invite", { userId: v }); inviteInput.value = ""; Logger.info("Invited " + v); }
      catch (e) { Logger.warn("Invite failed: " + e.message); }
    };
    // WHO HAS DONE SOMETHING RECENTLY (J16) — its own box ABOVE the roster, never merged into it.
    // The two lists answer different questions and merging them would produce a third that is
    // neither: the roster is Matrix MEMBERSHIP (who has joined the Space, which is also where rank
    // assignment belongs) while this one is ACTIVITY folded out of the log. Somebody can be in one
    // and not the other in both directions, and that is information rather than a discrepancy.
    refs.activeBox = el("div", { class: "active-box" });
    // THE INVITE ABOVE THE PEOPLE, LIKE DMs (`ddjp_698`, the owner's: "id like the invite in people tab to go above users so it
    // looks like dms"): under the tab's heading line ("People · N active", the active box) and above the people list — the shape
    // of the DM tab, its heading then its search box then its list — in that search row's look (full width, its height and
    // spacing; the sheet's `.invite-row`). The supervisor's pick of the two readings of the statement. Nothing else moved.
    refs.roster = el("div", { class: "roster" }, [
      refs.activeBox,
      el("div", { class: "invite-row" }, [inviteInput, inviteBtn]),
      refs.rosterBox
    ]);

    // Chat
    refs.chatBox = el("div", { id: "chat-messages", class: "chat-messages" });
    refs.chatInput = el("input", { class: "chat-input", placeholder: "Message…" });

    // Secure-chat health banner. When E2E crypto didn't come up, chat can't encrypt and
    // sends are refused — this makes that VISIBLE (instead of a silent console throw) and
    // one-click recoverable. Read when drawn (`Chat.cryptoReady()`: receiving works) and on send; since 773 it goes by itself
    // when the transport reports "back" (`_onCryptoReport`, above), and its words are the shared table's.
    const _showCryptoBanner = (show) => { if (refs.chatCryptoBanner) refs.chatCryptoBanner.style.display = show ? "flex" : "none"; };
    _showCryptoBannerNow = _showCryptoBanner;
    _wireCryptoReport();
    _reflectCryptoBanner = () => _showCryptoBanner(!(typeof Chat !== "undefined" && Chat.cryptoReady && Chat.cryptoReady()));
    // RECONNECT IS "TRY NOW" (773, his Q3): one try at once (`Chat.retryCrypto`, the transport's own retry asked now). If that
    // try fails, today's second tier, the leave-and-reload, below.
    const _reconnectSecureChat = async (btn) => {
      if (btn) { btn.disabled = true; btn.textContent = _ccbWord("pressing"); }
      let ok = false;
      try { ok = !!(Chat.retryCrypto && await Chat.retryCrypto()); } catch (e) {}   // Tier 1: try now, in place, no reload
      if (ok) { _showCryptoBanner(false); if (btn) { btn.disabled = false; btn.textContent = _ccbWord("button"); } return; }
      // Tier 2: in-place retry couldn't fix it (dead session / stale cached WASM) → drop the
      // service worker so the crypto bundle/WASM re-fetch, then hard reload. This lands on the
      // login / recovery-key flow if the session is truly gone. (Mirrors the manual fix.)
      // LEAVE FIRST (J83): the room is left for the reload — its history saved, the bot's promised acts sent — and the tab
      // keeps its memory of the room, so the reload opens it again (E1).
      try { Room.leave("reconnecting secure chat", { reloading: true }); } catch (e) {}
      try { if (typeof window.__ddjpKillSW === "function") window.__ddjpKillSW(); } catch (e) {}
      setTimeout(() => location.reload(), 150);   // give unregister a tick to settle
    };
    refs.chatCryptoBanner = el("div", { class: "chat-crypto-banner", style: "display:none;" }, [
      el("span", { class: "ccb-text", text: _ccbWord("banner") }),
      el("button", { class: "ccb-btn", text: _ccbWord("button"), onclick: (e) => _reconnectSecureChat(e.currentTarget) })
    ]);

    // THE LIMIT, SHOWN BEFORE IT BITES (ddjp_430). A counter appears in the last eighth of the limit and
    // turns red over it; a send over it is refused by `Chat` with the text KEPT in the box. The count
    // is `Chat.charCount`, the same one the limit uses, so the number shown is the number that decides.
    refs.chatCount = el("span", { class: "chat-count", text: "" });
    const _updateChatCount = () => {
      let n = 0, max = 512;
      try { n = Chat.charCount(refs.chatInput.value.trim()); max = Chat.MAX_CHARS; } catch (e) {}
      refs.chatCount.textContent = n > max - max / 8 ? n + "/" + max : "";
      refs.chatCount.classList.toggle("over", n > max);
    };
    refs.chatInput.oninput = () => {
      _updateChatCount();
      // "Too long" stays while it is true and goes when the text fits (J128): the strip follows the box's own count.
      try { ChatPanels._noteTooLong(Chat.charCount(refs.chatInput.value.trim()), Chat.MAX_CHARS, false); } catch (e) {}
    };
    const sendChat = async () => {
      // THE TYPING LOCK (J128, the owner's): while the chat changed under unsent text and no chat has been picked since,
      // nothing sends — Enter included, even after clicking back into the box. Asked first, of the panel that holds it.
      if (ChatPanels.chatLocked && ChatPanels.chatLocked()) return;
      // NO CHAT TO SEND TO (`ddjp_670`): the last readable chat went, so the box is not typeable and Send is greyed — asked
      // again here, at the send, and nothing is sent or said.
      if (ChatPanels.chatGone && ChatPanels.chatGone()) return;
      const v = refs.chatInput.value.trim();
      if (!v) return;
      if (!(Chat.cryptoReady && Chat.cryptoReady())) { _showCryptoBanner(true); return; }  // keep the text; don't send into the void
      refs.chatInput.value = "";
      let res;
      try { res = await Chat.send(v); } catch (e) { res = { ok: false, reason: "send-failed" }; }
      if (res && res.ok === false) {
        if (!refs.chatInput.value) refs.chatInput.value = v;   // restore the message so it isn't lost
        if (res.reason === "no-crypto") _showCryptoBanner(true);
        if (res.reason === "too-long") ChatPanels._noteTooLong(res.count, res.max, true);
        // NO CHAT YET (ddjp_621): a new member's first open of a fresh room can have no chat until its channel has joined. Said on
        // screen — it did nothing — and the message stays in the box.
        if (res.reason === "no-room") ChatPanels._noteChatConnecting();
      } else {
        ChatPanels._noteChatSent();
      }
    };
    refs.chatInput.onkeydown = (e) => { if (e.key === "Enter") sendChat(); };
    // ── THE CHAT BUTTON (J128, the owner's) ──────────────────────────────────────────────────
    // ONE BUTTON between the text box and Send — the chat's letter (A, G, S, P), always shown, even with one chat, with a
    // dot when another chat has something unseen (purple over orange) — opens a small menu upwards: every chat this person
    // can read by its full name, the main chat's ✓, the current one marked, a dot per chat, "Go to Present when it opens".
    // `ui/chat.js` `_renderChatPicker` draws both into this holder. "The tier you read is the tier you send to" stays true:
    // the button sits beside Send because it names where Send goes.
    // THE OWNER'S RULINGS THIS RESTATES (J128): the tier strip in the QUEUE'S SUB-TAB SHAPE above the box (the owner's at J12's
    // browser run) is gone — the button replaces it; NO EXPLANATORY LINE (ddjp_453) holds for the menu too; the main chat's
    // small ✓ (ruling 39, J89) is on its menu item; DOTS AT EVERY LEVEL (ddjp_441) — the button is a level now, between the
    // Chat tab and the chats; and a room chat's LAST TWENTY MESSAGES (ddjp_492) are twenty READABLE ones, Present opening
    // with none.
    refs.chatPick = el("div", { class: "chat-pick" });
    // ── THE NOTE STRIP (J128, the owner's) ───────────────────────────────────────────────────
    // THE NOTE LINE "BELOW THE BOX" (J11: where a deletion says what it did and did not do) went, by the owner's ruling. Its
    // notes — still connecting, too long, a deletion's result — float over the bottom of the chat in a see-through strip,
    // only while there is something to say, just above "Back to live": a zero-height holder right after the box, as the
    // live bar's is, so nothing moves.
    refs.chatNote = el("div", { class: "chat-note", role: "status", "aria-live": "polite" });
    refs.chat = el("div", { class: "chat" }, [
      refs.chatCryptoBanner,
      refs.chatBox,
      el("div", { class: "chat-note-bar" }, [refs.chatNote]),
      // Send is kept as `refs.chatSend` (J128): the typing lock greys it. Built inside its row, whose rule styles it.
      el("div", { class: "chat-input-row" }, [refs.chatInput, refs.chatCount, refs.chatPick,
        refs.chatSend = el("button", { text: "Send", onclick: sendChat })])
    ]);

    // Tabs: chat · DMs · people · room-set · logs — one panel visible at a time. Each
    // panel keeps rendering into its (hidden) DOM even when not active, so chat
    // history and the live log aren't lost while another tab is showing.
    refs.tabChat = el("button", { class: "tab", text: "Chat" });
    // The DM tab (J15). It carries its own unread badge, which is the "notification in
    // the panel itself" the job asks for — a conversation you are not looking at is the
    // only case a badge is for, so the count comes from the index rather than from the
    // rendered view.
    refs.tabDM = el("button", { class: "tab tab-dm", text: "DMs", title: "Direct messages" });
    refs.tabPeople = el("button", { class: "tab", text: "People" });
    // THERE IS NO FEED TAB (owner ruling, ddjp_425). The event feed's rows sit between chat
    // messages in every tier now (`ui/chat.js` §CHAT); the fold behind them, `Room.recentEvents`,
    // is unchanged. See `main/04-features.md` §The event feed.
    refs.tabRoomset = el("button", { class: "tab", text: "Room" });
    refs.tabGear = el("button", { class: "tab tab-gear", text: "⚙", title: "Logs & settings" });
    // Switching ANY right-panel (upper) tab re-locks every panel lock and repaints
    // the panels so the locks visibly engage (see _relockAllPanels).
    refs.tabChat.onclick = () => { rightTab = "chat"; _relockAllPanels(); QueuePanels.renderRightPanel(); };
    refs.tabDM.onclick = () => {
      rightTab = "dm";
      // OPENING THE INBOX SHOWS THE INBOX. A tab that resumes the last conversation is right for
      // a room and wrong here: the reason to open DMs is almost always to see what has arrived,
      // and landing inside one conversation hides every other one behind a back button.
      ChatPanels._dmResetToList();
      _relockAllPanels(); ChatPanels.renderDMPanel(); QueuePanels.renderRightPanel();
    };
    refs.tabPeople.onclick = () => { rightTab = "people"; _relockAllPanels(); QueuePanels.renderRightPanel(); };
    refs.tabRoomset.onclick = () => { rightTab = "roomset"; _relockAllPanels(); QueuePanels.renderRightPanel(); };
    refs.tabGear.onclick = () => { rightTab = "gear"; _relockAllPanels(); QueuePanels._renderGear(); QueuePanels.renderRightPanel(); };

    // The DM panel (J15) — its own scrollable box, rendered by renderDMPanel.
    refs.dmBox = el("div", { class: "dm-box" });
    refs.dm = el("div", { class: "dm" }, [refs.dmBox]);

    // Room settings panel (form of toggles; owner-editable, everyone can see).
    refs.settingsBox = el("div", { class: "settings-box" });
    // THE BAR SITS ABOVE THE SCROLLER, NOT IN IT (owner report, ddjp_459). It was sticky inside the
    // scrolling area, so rows slid behind the buttons; now the pane is the bar's slot THEN a scrolling
    // area, and content is clipped at that area's top edge, a small gap below the buttons.
    refs.settingsBar = el("div", { class: "settings-bar-slot" });
    refs.settings = el("div", { class: "settings" }, [refs.settingsBar, el("div", { class: "settings-scroll" }, [refs.settingsBox])]);

    // Logs sub-panel (the relocated debug log).
    refs.logsBox = el("div", { class: "logs-box" });
    // ── THE TOOLS THAT MAKE A LOG USABLE AS EVIDENCE ────────────────────────────────────────
    // Copying was a mouse-drag through a scrolling box that appends while you drag, which is how
    // a report ends up truncated at exactly the interesting part. The filter is view-only: the
    // full log is always held and the copy is always complete, so turning the noise down can
    // never quietly discard the line somebody needed.
    refs.logsCount = el("span", { class: "logs-count", text: "" });
    const levelSel = el("select", { class: "logs-level", title: "Hide lines below this level (the view only — copying always takes everything)" });
    for (const lv of Panels.logLevels()) {
      const o = el("option", { value: lv, text: lv === "debug" ? "everything" : lv + " and above" });
      o.value = lv;
      levelSel.appendChild(o);
    }
    levelSel.value = Panels.logLevel();
    // The state this drives is declared in ui/panels.js, so the write goes through its
    // setter rather than being rebound from here. The setter runs the same body.
    levelSel.onchange = () => { Panels.setLogLevel(levelSel.value); };
    // ── THE MODULE PICKER, WHICH BORROWS `logs-level` RATHER THAN DECLARING A RULE ───────────
    // Same control doing the same job one axis over, so it takes the same class. A `.logs-cat`
    // rule copying those declarations would render identically today and drift the next time
    // either is touched — the `.dm-sender` / `.sender` failure `check-visual-reuse` exists for.
    // Its options are filled by `_syncLogCatOptions` on every render; empty until then, which is
    // why the picker is built here and populated there rather than seeded with a guess.
    refs.logsCat = el("select", { class: "logs-level", title: "Show only one module's lines (the view only — copying always takes everything)" });
    refs.logsCat.onchange = () => { Panels.setLogCat(refs.logsCat.value); };
    // ── THE BOT'S OWN STATE, ON DEMAND, INTO THE LOG ─────────────────────────────────────────
    // `BotRuntime.status()` returns an object and nothing rendered it, so "is this client the
    // bot, and has it seen anything" needed devtools. This writes it where the rest of the
    // evidence is, so a copied log carries the answer alongside the lines it explains.
    //
    // SHOWN TO EVERYONE, not only to the bot. `NOT running on this client` is the answer to the
    // most common version of the question — a person watching the wrong tab wondering why nothing
    // moderates — and a button that appeared only for the bot could never give it. Borrows the
    // copy button's classes rather than declaring a rule, like the picker above.
    const botStatusBtn = el("button", { class: "copy-btn logs-copy",
      title: "Write this client's bot state into the log below" , text: "Bot status" });
    botStatusBtn.onclick = () => {
      try {
        if (typeof BotRuntime !== "undefined" && BotRuntime.report) BotRuntime.report();
        else Logger.info("BotRuntime: not loaded in this build");
      } catch (e) { Logger.warn("BotRuntime: status unavailable — " + (e && e.message)); }
    };
    // THE HISTORY AUDIT (ddjp_559): read-only — pages the room from its start and logs where this device's song history differs.
    const auditBtn = el("button", { class: "copy-btn logs-audit", text: "History audit", title: "Compare this device's song history with the room's, read from its start (read-only)" });
    auditBtn.onclick = () => { try { Promise.resolve(Room.historyAudit()).catch((e) => Logger.warn("History audit failed — " + (e && e.message))); } catch (e) { Logger.warn("History audit unavailable — " + (e && e.message)); } };
    // TWO LINES, ALWAYS (the owner, ddjp_635; always rather than only on a phone is a choice made for the owner): the
    // filters and the count, then Bot status, History audit and Copy log on their own line under them.
    refs.logsBar = el("div", { class: "logs-bar" }, [
      el("div", { class: "logs-bar-line" }, [levelSel, refs.logsCat, refs.logsCount]),
      el("div", { class: "logs-bar-line logs-tools" }, [
        botStatusBtn,
        auditBtn,
        copyButton("Copy log", () => Panels._logText(), "copy-btn logs-copy", "Copy the WHOLE log — every level, both sessions — to the clipboard"),
      ]),
    ]);
    refs.logs = el("div", { class: "logs" }, [refs.logsBar, refs.logsBox]);

    // Settings sub-panel (chat image/link display prefs).
    refs.chatSettingsBox = el("div", { class: "chat-settings-box" });
    // The same shape as the room pane (ddjp_459): the lock's slot above, the scrolling list below.
    refs.chatSettingsBar = el("div", { class: "settings-bar-slot" });
    refs.chatSettings = el("div", { class: "chat-settings" }, [refs.chatSettingsBar, el("div", { class: "settings-scroll" }, [refs.chatSettingsBox])]);

    // The Feed sub-panel (owner rulings, ddjp_447): every kind, go-forward from chat's line, newest at
    // the bottom. It borrows chat's message box (`chat-messages`) so it reads like the chat it sits beside.
    refs.feedHead = el("div", { class: "set-hint feed-head" });
    refs.feedBox = el("div", { class: "chat-messages feed-box" });
    refs.feedPanel = el("div", { class: "feed-panel" }, [refs.feedHead, refs.feedBox]);

    // The gear panel nests a Logs / Feed / Settings sub-tab bar over the three sub-panels. THEY ARE THE MAIN TABS' OWN (`ddjp_702`,
    // the owner's: "id like logs feed settings to be the same size as chat dms people for the tab", then "the logs sub buttons can
    // stay small but logs settings and feed can be big"): the bar and its buttons wear `.tabs` / `.tab` — borrowed, so one rule
    // draws both rows — and `subtabs` / `subtab` stay only as names. The log tools under Logs keep their small size.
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

    // Three columns: queues left, player middle, people/chat toggle right.
    // data-pane on each column lets phone mode show exactly one at a time.
    const columns = el("div", { class: "columns" }, [
      el("div", { class: "column column-left", "data-pane": "queues" }, [queuePanel]),
      el("div", { class: "column column-mid", "data-pane": "player" }, [nowPlaying]),
      rightColumn
    ]);
    refs.columns = columns;

    // The pane nav is built once and then mounted INSIDE the active square by
    // _placePaneNav (phone) / the combined chat-queues square (compact).
    _buildPaneNav();

    main.appendChild(header);
    main.appendChild(columns);
    _applyLayout();

    // Re-fit the header whenever its width changes (window resize, layout switch).
    // One observer for the life of this DOM; disconnected on the next build.
    // AND WHENEVER WHAT IS IN IT CHANGES (`ddjp_699`; `STATUS.md` §What is owed at `ddjp_698`: at 390 px an upgrade's countdown
    // appearing left the header 15 px too wide, 405 of 390, until the window next changed — its width had not moved, so the
    // resize observer never fired). ONE MECHANISM: a mutation observer on the header's tree — a part added or taken away, a
    // text changed (the countdown, the rank's words, the upload note) — runs the same fit. The fit takes its own writes back
    // (`takeRecords`, in `_fitHeader`), so it never calls itself. Disconnected on the next build, like the resize observer.
    if (_headerFit.mo) { try { _headerFit.mo.disconnect(); } catch (e) {} _headerFit.mo = null; }
    if (typeof MutationObserver !== "undefined") {
      _headerFit.mo = new MutationObserver(() => _fitHeader());
      _headerFit.mo.observe(header, { childList: true, subtree: true, characterData: true });
    }
    if (_headerFit.ro) { try { _headerFit.ro.disconnect(); } catch (e) {} }
    if (_marqueeRo) { try { _marqueeRo.disconnect(); } catch (e) {} _marqueeRo = null; }
    if (typeof ResizeObserver !== "undefined") {
      _headerFit.ro = new ResizeObserver(() => _fitHeader());
      _headerFit.ro.observe(header);
      // Re-fit the title marquee whenever its box width changes — window resize,
      // layout switch, or the header shrinker reflowing the row. (Bug fix: the
      // marquee only re-measured on title/layout change before, so resizing the
      // window left it stale.)
      if (refs.songTitle) {
        _marqueeRo = new ResizeObserver(() => Player._fitMarquee());
        _marqueeRo.observe(refs.songTitle);
      }
      // The room title is in the HEADER, which reflows for its own reasons (the fit ladder, the
      // rank badge appearing) that never touch the video title's box — so it needs its own
      // observer rather than sharing one.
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

  // ────────────────────────────────────────────────────────────────────────────────────────
  // ══ MISCLICK LOCKS
  //
  // Seven independent locks; Skip, Leave and the room queue re-lock themselves after five seconds.
  // Presentation only: the backend enforces nothing of the sort.
  // ────────────────────────────────────────────────────────────────────────────────────────

  // --- Skip / Leave auto-relock controller (local, view-only) ----------------
  // Both lock buttons start LOCKED. A click unlocks the action for _LOCK_UNLOCK_MS
  // while a timer bar fills left→right under the button; at the end it re-locks
  // itself. Clicking again while unlocked re-locks immediately. No protocol event.
  function _lockBar(which)  { return which === "skip" ? refs.skipLockBar : refs.leaveLockBar; }
  function _renderLock(which) { if (which === "skip") _renderSkipLock(); else _renderLeaveLock(); }
  function _setLock(which, locked) { if (which === "skip") _skipLocked = locked; else _leaveLocked = locked; }
  function _isLock(which) { return which === "skip" ? _skipLocked : _leaveLocked; }

  function _clearLockTimer(which) {
    if (_lockTimers[which]) { clearTimeout(_lockTimers[which]); _lockTimers[which] = 0; }
  }
  // Re-lock now: cancel the window, snap the bar back to empty, lock, re-render.
  function _relock(which) {
    _clearLockTimer(which);
    _setLock(which, true);
    const bar = _lockBar(which);
    if (bar) { bar.style.transition = "none"; bar.style.transform = "scaleX(0)"; }
    _renderLock(which);
  }
  // Unlock for the window: drive the bar 0→full over _LOCK_UNLOCK_MS, re-lock at end.
  function _unlockTimed(which) {
    _clearLockTimer(which);
    _setLock(which, false);
    _renderLock(which);
    const bar = _lockBar(which);
    if (bar) {
      bar.style.transition = "none";
      bar.style.transform = "scaleX(0)";
      void bar.offsetWidth;                       // commit the empty state before animating
      bar.style.transition = "transform " + (_LOCK_UNLOCK_MS / 1000) + "s linear";
      bar.style.transform = "scaleX(1)";
    }
    _lockTimers[which] = setTimeout(() => { _lockTimers[which] = 0; _relock(which); }, _LOCK_UNLOCK_MS);
  }
  function _onLockClick(which) { if (_isLock(which)) _unlockTimed(which); else _relock(which); }

  // Reflect the skip-lock button's icon/state (🔓/🔒).
  function _renderSkipLock() {
    if (!refs.skipLockBtn || !refs.skipLockIco) return;
    refs.skipLockIco.textContent = _skipLocked ? "🔒" : "🔓";
    refs.skipLockBtn.classList.toggle("locked", _skipLocked);
    refs.skipLockBtn.title = _skipLocked ? "Click to unlock Skip" : "Skip unlocked — click to lock now";
  }

  // Reflect the leave-lock button's icon/state (🔓/🔒).
  function _renderLeaveLock() {
    if (!refs.leaveLockBtn || !refs.leaveLockIco) return;
    refs.leaveLockIco.textContent = _leaveLocked ? "🔒" : "🔓";
    refs.leaveLockBtn.classList.toggle("locked", _leaveLocked);
    refs.leaveLockBtn.title = _leaveLocked ? "Click to unlock Leave" : "Leave unlocked — click to lock now";
  }

  // --- Queue-panel locks (room queue / playlists / My-Queue Clear) ------------
  // Reset just the queue-panel locks (+ timer + any armed confirm). No render — the
  // queue-tab handlers call this and then render the (changed) tab themselves.
  function _resetQueueLocks() {
    _plLocked = true;
    _uqLocked = true;
    _roomqLocked = true;
    _roomqUnlockAt = 0;
    if (_lockTimers.roomq) { clearTimeout(_lockTimers.roomq); _lockTimers.roomq = 0; }
    PlaylistPanels.disarm();   // the delete confirm and "+All"'s ✔ alike (ddjp_639)
    _uqConfirmClear = false;
  }

  // Re-lock EVERY panel lock, but repaint ONLY the panels that actually had something
  // open (an unlocked lock or an armed confirm). This is what higher-level navigation
  // uses — a right-panel tab or the phone/compact pane nav — so a stray tab click never
  // rebuilds the queue rows (that was the flicker) unless a queue lock really needed to
  // re-engage. Setting a flag alone never updates the DOM, hence the targeted repaints.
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

  // A compact lock button (red when locked). Shared by the non-timed panel locks
  // (playlists, My-Queue Clear). `onToggle` flips the caller's flag + re-renders.
  function _panelLockBtn(locked, title, onToggle) {
    const btn = el("button", {
      class: "panel-lock-btn" + (locked ? " locked" : ""),
      title: title || (locked ? "Locked — click to unlock" : "Unlocked — click to lock"),
    });
    btn.appendChild(el("span", { class: "lock-ico", text: locked ? "🔒" : "🔓" }));
    btn.onclick = onToggle;
    return btn;
  }

  // My-Queue lock button and "✕ Clear", both repaintable in place. Toggling the lock, or arming/cancelling Clear,
  // repaints ONLY Clear's slot on the add line (no thumbnails), so the song rows below never flash. "✕ Clear" sits on
  // the add line, LEFT of Add, the height of Add and the lock (the owner, ddjp_637); it is trigger + cancel, and its ✔
  // appears beside it once it is clicked. There is no list head under the line any more, and no count.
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
  function _renderUqClear() {
    if (!refs.uqClear) return;
    clear(refs.uqClear);
    const n = UserQueue.count ? UserQueue.count() : 0;
    if (n <= 0) return;   // Clear shows only while the queue has songs; an empty slot takes no room (`.uq-clear-slot:empty`)
    if (_uqConfirmClear) {
      // A SQUARE THE HEIGHT OF ITS LINE, in the app's own inline-confirm style (`dconfirm`), not `.danger`, the
      // standalone button, whose margin and padding make it oblong.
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

  // Room-queue lock: TIMED like Skip (unlock → 5s window with a resuming timer bar →
  // auto-relock). Rendered fresh on every renderRoomQueue, so the bar resumes via a
  // negative animation-delay computed from _roomqUnlockAt rather than restarting.
  // Reflect the room-queue lock WITHOUT rebuilding the rows: flip the `.roomq-locked`
  // class on the queue body (CSS hides the per-row controls + Reset) and swap
  // the lock button in place. No thumbnail rebuild → no flash.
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
      const elapsed = _roomqUnlockAt ? (Date.now() - _roomqUnlockAt) : 0;
      if (elapsed > 0 && elapsed < _LOCK_UNLOCK_MS) bar.style.animationDelay = "-" + Math.round(elapsed) + "ms";
      btn.appendChild(bar);
    }
    btn.onclick = () => _roomqLockClick();
    return btn;
  }


  // ────────────────────────────────────────────────────────────────────────────────────────

  // ────────────────────────────────────────────────────────────────────────────────────────
  // ══ EXPORTS
  //
  // Published into the shared host rather than returned, because every consumer already reaches
  // these through `H.` — the names do not change, only the file that owns them.
  // ────────────────────────────────────────────────────────────────────────────────────────

  UIBase.publish({
    _uqLockBtnEl, _renderUqClear, _roomqLockBtn, _panelLockBtn, _relockAllPanels,
    _fitHeader, _relock, _renderLeaveLock, _bgLeaveRoom, _setLayout, buildMainDom,
    headerFit: () => _headerFit,
    // The view, for your picture's menu (`ddjp_699`): the one table of layouts and the one in use; `_setLayout` switches it.
    layouts: () => LAYOUTS.map((l) => Object.assign({}, l)), layoutMode: () => layoutMode,
    plLocked: () => _plLocked, setPlLocked: (v) => { _plLocked = v; },
    queueTab: () => queueTab, rightTab: () => rightTab, gearTab: () => gearTab,
    // Is this pane ON SCREEN right now (ddjp_441)? Wide shows all three; Compact shows the player and one of
    // social/queues; Phone shows one. The notification dots ask this, so a dot means "not in front of you".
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
