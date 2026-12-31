// File-072  Shared screen parts
// Job:      what all screen files share: the parts of the page (refs), names and colours of ranks, pictures, small helpers, and
//           Interface, the list of screens that app.js opens
// Rules:    Rule-053  Clean outside text, and show it as text
// Lessons:  -
// History:  -

// --- Block-449  Shared state
const UIBase = (() => {

  // Only for this device. ui/player.js sets it again and again, because each new video comes with its own volume.
  const volumeState = { level: 100, muted: false };
  const _playerVol = { pollTimer: null };
  // Filled by ui/shell.js, read by all.
  const refs = {};

  // The background picture; ui/player.js does the work. The room holds a link. Each device downloads the picture
  // itself, and
  // waits 5 seconds first, so that quick changes give one download.
  const _bg = {
    roomId: null,
    paintedUrl: null,
    objectUrl: null,   // let go of the old one at a change, or every picture stays in memory
    timer: null,
    seq: 0,   // goes up at each change: an answer with an older number comes too late
  };

  // --- Block-450  Ranks
  // The engine gives the ranks and their names; only the colours stand here. A list of our own once kept an old
  // number, and
  // the choice to make someone the bot was gone.
  // Rules:    Rule-051  Ask the engine when you need it, not at load
  const _OWNER_COLOR   = "#E8890C";
  const _BOT_COLOR     = "#EC4899";
  const _NO_RANK_COLOR = "#9CA3AF";
  const _RANK_FACE = {
    // The highest rank in the list is called owner, but it is the place of the bot. The person who owns the room is
    // above it.
    "owner":         { color: _BOT_COLOR },
    "high-staff":    { color: "#7C3AED" },
    "staff":         { color: "#3B82F6" },
    "vip":           { color: "#60A5FA" },
    "player":        { color: "#4ADE80" },
    "guest":         { color: "#A7C4A0" },
    "uncategorized": { color: _NO_RANK_COLOR },
  };
  // Read while the page loads. That is only right here, because all engines share one list of ranks.
  const RANKS = MiddleLayer.rankList().map((r) => ({
    rank:  r.name,
    name:  r.label || r.name,
    color: (_RANK_FACE[r.name] || {}).color || _NO_RANK_COLOR,
  }));

  // Only for the look. Nothing in the room depends on these times.
  const COUNTDOWN_TICK_MS       = 1000;
  const COPY_LABEL_REVERT_MS    = 1400;
  const SKIP_NOTE_CLEAR_MS      = 4000;
  const UPGRADE_DONE_PAUSE_MS   = 600;
  const UPGRADE_NOTE_PAUSE_MS   = 6000;

  // --- Block-451  Name and colour of a rank
  // Lessons:  Lesson-016  A person not found looks like the lowest rank
  const _TOP_RANK = RANKS.length ? RANKS[0].rank : null, _LOW_RANK = RANKS.length ? RANKS[RANKS.length - 1].rank : null;
  // The only place that tells the owner from the bot. "above" is the owner. A word that is not in the list is shown
  // as it is.
  function _rankFace(rank) {
    const w = (rank === undefined || rank === null) ? _LOW_RANK : rank;
    if (w === "above") return { name: "Owner", color: _OWNER_COLOR };
    if (w !== null && w === _TOP_RANK) return { name: "Bot", color: _BOT_COLOR };
    const r = RANKS.find((x) => x.rank === w);
    return r ? { name: r.name, color: r.color } : { name: (w === null ? "" : String(w)), color: _NO_RANK_COLOR };
  }
  function rankName(rank) { return _rankFace(rank).name; }
  function rankColor(rank) { return _rankFace(rank).color; }
  // Gives a word, not a number, although the name says level. Not found counts as the lowest rank.
  function _rosterLevel(userId) {
    let m = null;
    try { m = (typeof MiddleLayer !== "undefined" && MiddleLayer.members) ? MiddleLayer.members() : null; } catch (e) { m = null; }
    const p = (m && Array.isArray(m.people)) ? m.people.find((x) => x && x.ref === userId) : null;
    return p ? p.rank : _LOW_RANK;
  }

  // --- Block-452  Pictures of people
  const AVATAR_CSS_SIZE = 28;
  const AVATAR_RADIUS = "6px";
  // Make every picture of a person with this. It marks whose it is (avatarFor), and a new picture is put in by that
  // mark.
  function avatarEl(userId, size) {
    const sz = size || AVATAR_CSS_SIZE;
    const url = Media.getAvatarUrl ? Media.getAvatarUrl(userId) : null;
    const base = "border-radius:" + AVATAR_RADIUS + ";width:" + sz + "px;height:" + sz + "px;object-fit:cover;flex-shrink:0;";
    if (url) {
      const img = document.createElement("img");
      img.src = url;
      img.alt = shortName(userId);
      img.style.cssText = base;
      img.dataset.avatarFor = userId;
      img.onerror = () => { img.replaceWith(_initialsEl(userId, sz)); };
      return img;
    }
    return _initialsEl(userId, sz);
  }
  function _initialsEl(userId, sz) {
    const d = document.createElement("div");
    d.dataset.avatarFor = userId;
    const initials = shortName(userId).slice(0, 2).toUpperCase();
    const color = rankColor(_rosterLevel(userId));
    d.textContent = initials;
    d.style.cssText = "border-radius:" + AVATAR_RADIUS + ";width:" + sz + "px;height:" + sz + "px;" +
      "display:inline-flex;align-items:center;justify-content:center;" +
      "font-size:" + Math.round(sz * 0.38) + "px;font-weight:bold;flex-shrink:0;" +
      "background:#2a2a2a;color:" + color + ";";
    return d;
  }

  // Put it on what is around the picture, not on the picture: that is replaced when a new one loads.
  // Room.rankStanding decides.
  function rankRing(node, userId) {
    if (!node || !node.classList) return node;
    let off = false;
    try { const st = (userId && Room.rankStanding) ? Room.rankStanding(userId) : null; off = !!(st && st.ring); } catch (e) { off = false; }
    if (off) node.classList.add("rank-off"); else node.classList.remove("rank-off");
    return node;
  }

  // --- Block-453  Waiting for Matrix
  // The orange line "Waiting 12 s", at the place that waits.
  const SLOW_WAIT_KINDS = ["ranks", "membership", "build"];
  function _waitSecs(kind) {
    try { return (typeof MatrixStatus !== "undefined" && MatrixStatus.waitingSecs) ? MatrixStatus.waitingSecs(kind) : 0; } catch (e) { return 0; }
  }
  function slowWaitText(kind) {
    const n = _waitSecs(kind);
    return n > 0 ? "Waiting " + n + " s \u2014 Matrix asked us to slow down." : "";
  }
  function slowWait(kind) {
    const t = slowWaitText(kind);
    return t ? el("div", { class: "slow-wait", text: t }) : null;
  }
  function slowWaitSig() { return SLOW_WAIT_KINDS.map(_waitSecs).join(","); }

  // --- Block-454  A menu that stays under its button
  // For menus in the top bar. The button can move without a change of the window, so it looks at every frame.
  const MENU_EDGE = 8;
  const MENU_GAP = 6;
  const _sticks = new Set();
  function stickToButton(menu, button) {
    let live = true, frame = null, seen = "";
    const open = () => !(menu.style && menu.style.display === "none") && menu.isConnected !== false && button.isConnected !== false;
    const where = () => { const b = button.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom, window.innerWidth].join(","); };
    const stick = { place: place, stop: stop };
    function place() {
      if (!live) return;
      if (!open()) { stop(); return; }
      const b = button.getBoundingClientRect();
      const vw = window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 0;
      const w = menu.getBoundingClientRect().width || menu.offsetWidth || 0;
      const from = b.right - w;
      const left = Math.max(MENU_EDGE, Math.min(from, vw - MENU_EDGE - w));
      menu.style.left = Math.round(left) + "px";
      menu.style.right = "auto";
      menu.style.top = Math.round(b.bottom + MENU_GAP) + "px";
      seen = where();
    }
    function watch() {
      frame = null;
      if (!live) return;
      if (!open()) { stop(); return; }
      if (where() !== seen) place();
      if (live && typeof requestAnimationFrame === "function") frame = requestAnimationFrame(watch);
    }
    function stop() {
      if (!live) return;
      live = false;
      _sticks.delete(stick);
      if (window.removeEventListener) window.removeEventListener("resize", place);
      if (frame !== null && typeof cancelAnimationFrame === "function") { try { cancelAnimationFrame(frame); } catch (e) {} }
      frame = null;
    }
    _sticks.add(stick);
    window.addEventListener("resize", place);
    place();
    if (live && typeof requestAnimationFrame === "function") frame = requestAnimationFrame(watch);
    return stick;
  }
  function placeMenus() { for (const s of Array.from(_sticks)) s.place(); }

  // --- Block-455  Parts of the page, countdowns, copying

  // Everything on the screen is made with this. It only puts in text, so a name or a message can never become code.
  function el(tag, props, children) {
    const n = document.createElement(tag);
    if (props) {
      for (const k in props) {
        if (k === "class") n.className = props[k];
        else if (k === "text") n.textContent = props[k];
        else if (k === "onclick") n.onclick = props[k];
        else if (k === "value") n.value = props[k];
        else if (k === "placeholder") n.placeholder = props[k];
        else if (k === "disabled") n.disabled = props[k];
        else n.setAttribute(k, props[k]);
      }
    }
    if (children) for (const c of children) {
      if (c == null) continue;
      n.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    }
    return n;
  }
  function clear(node) { if (node) node.replaceChildren(); }

  const _countdowns = {};
  function fmtCountdown(ms) {
    let s = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(s / 3600); s -= h * 3600;
    const m = Math.floor(s / 60); s -= m * 60;
    if (h > 0) return h + ":" + String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
    if (m > 0) return m + ":" + String(s).padStart(2, "0");
    return s + "s";
  }
  // The same key again replaces the old countdown, so there are never two.
  function startCountdown(key, node, targetMs, prefix, suffix, onDone) {
    clearCountdown(key);
    const tick = () => {
      const remaining = targetMs - Date.now();
      if (!node || !node.isConnected) { clearCountdown(key); return; }
      if (remaining <= 0) {
        node.textContent = (prefix || "") + "now" + (suffix || "");
        clearCountdown(key);
        if (onDone) { try { onDone(); } catch (e) {} }
        return;
      }
      node.textContent = (prefix || "") + fmtCountdown(remaining) + (suffix || "");
    };
    tick();
    _countdowns[key] = setInterval(tick, COUNTDOWN_TICK_MS);
  }
  function clearCountdown(key) {
    if (_countdowns[key]) { clearInterval(_countdowns[key]); delete _countdowns[key]; }
  }
  // For a wait that knows its own end. Whoever uses it takes the class slow-wait away when the work goes on.
  function slowCountdown(key, node, untilMs) {
    clearCountdown(key);
    if (node && node.classList) node.classList.add("slow-wait");
    const tick = () => {
      if (!node || !node.isConnected) { clearCountdown(key); return; }
      const n = Math.max(0, Math.ceil((untilMs - Date.now()) / 1000));
      node.textContent = n > 0 ? "Waiting " + n + " s \u2014 Matrix asked us to slow down." : "Trying again\u2026";
      if (n <= 0) clearCountdown(key);
    };
    tick();
    if (_countdowns[key] === undefined && node && node.isConnected && untilMs > Date.now()) _countdowns[key] = setInterval(tick, COUNTDOWN_TICK_MS);
  }

  function copyButton(label, getText, className, title) {
    const btn = el("button", { class: className || "copy-btn", text: label, title: title || "Copy to clipboard" });
    btn.onclick = () => {
      const text = (getText() || "").toString();
      if (!text) return;
      // Only the browser knows if it was copied. Somebody may count on it, like with a recovery key.
      const say = (isCopied) => {
        const iconOnly = btn.classList.contains("icon-only");
        btn.textContent = isCopied ? (iconOnly ? "✓" : "Copied!") : (iconOnly ? "✗" : "Not copied");
        if (isCopied) btn.classList.add("copied"); else Logger.warn("copy failed");
        setTimeout(() => { btn.textContent = label; btn.classList.remove("copied"); }, COPY_LABEL_REVERT_MS);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(() => say(true), () => say(false));
      } else {
        try {
          const ta = document.createElement("textarea");
          ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
          document.body.appendChild(ta); ta.select();
          const isCopied = document.execCommand("copy");
          document.body.removeChild(ta);
          say(isCopied === true);
        } catch (e) { say(false); }
      }
    };
    return btn;
  }

  // --- Block-456  Tap or hold
  // For ↻. A tap loads the song again. Held for one second, until the ring is full, it builds a new player at once.
  // Then it
  // waits until you let go. The owner chose this.
  const HOLD_MS = 1000;
  const RELOAD_TITLE = "Tap: reload the song \u00b7 Hold: rebuild the player";
  function holdButton(btn, onTap, onHold) {
    let press = null;
    const show = (p) => { try { btn.style.setProperty("--hold", String(p)); } catch (e) {} };
    const run = (f) => { try { if (typeof f === "function") f(); } catch (e) { try { Logger.warn("↻: " + ((e && e.message) || e)); } catch (x) {} } };
    btn.classList.add("hold-btn");
    show(0);
    function end() {
      const p = press;
      press = null;
      if (!p) return;
      if (p.timer) clearTimeout(p.timer);
      if (p.raf && typeof cancelAnimationFrame === "function") { try { cancelAnimationFrame(p.raf); } catch (e) {} }
      show(0);
      btn.classList.remove("hold-done");
    }
    function draw() {
      const p = press;
      if (!p || p.fired) return;
      show(Math.min(1, (Date.now() - p.at) / HOLD_MS));
      p.raf = (typeof requestAnimationFrame === "function") ? requestAnimationFrame(draw) : null;
    }
    btn.addEventListener("pointerdown", (e) => {
      if (press || (e && typeof e.button === "number" && e.button !== 0)) return;
      if (e && e.preventDefault) e.preventDefault();
      try { if (btn.setPointerCapture && e && e.pointerId !== undefined) btn.setPointerCapture(e.pointerId); } catch (x) {}
      const p = { id: e ? e.pointerId : undefined, at: Date.now(), fired: false, timer: null, raf: null };
      press = p;
      p.timer = setTimeout(() => {
        if (press !== p) return;
        p.timer = null;
        p.fired = true;
        show(1);
        btn.classList.add("hold-done");
        run(onHold);
      }, HOLD_MS);
      draw();
    });
    btn.addEventListener("pointerup", (e) => {
      if (!press || (e && e.pointerId !== press.id)) return;
      const tap = !press.fired;
      end();
      if (tap) run(onTap);
    });
    const cancelled = (e) => { if (press && (!e || e.pointerId === undefined || e.pointerId === press.id)) end(); };
    btn.addEventListener("pointercancel", cancelled);
    btn.addEventListener("lostpointercapture", cancelled);   // the browser took the press, for example to scroll
    btn.addEventListener("contextmenu", (e) => { if (e && e.preventDefault) e.preventDefault(); });
    btn.addEventListener("click", (e) => { if (!press && !(e && e.detail > 0)) run(onTap); });   // Enter or space
  }

  function fmt(sec) {
    if (sec == null || isNaN(sec)) return "0:00";
    sec = Math.max(0, Math.floor(sec));
    const m = Math.floor(sec / 60), s = sec % 60;
    return m + ":" + (s < 10 ? "0" + s : s);
  }
  // The middle layer says it, no screen takes an ID apart.
  function shortName(userId) { return MiddleLayer.members(userId || "").short; }

  // --- Block-3417  A text that was not sent
  // It goes back into its box, before what stands there by now. More of them come back in the order in which they were written.
  function bringBack(input, text) {
    const now = input.value || "", back = input._back && now.startsWith(input._back) ? input._back : "";
    input._back = back ? back + " " + text : text;
    input.value = input._back + (back ? now.slice(back.length) : (now ? " " + now : ""));
  }

  // --- Block-457  Names of what counts as active
  // Name only what really counts. The order of My queue does not: the app sends that by itself too.
  // Rules:    Rule-076  Active means: a person did something
  const ACTIVITY_GROUP_NAMES = {
    rotation:   { short: "queue",            long: "Joining or leaving the queue" },
    moderation: { short: "moderation",       long: "Moving, removing or striking someone" },
    skip:       { short: "skips",            long: "Skipping a song" },
    vote:       { short: "votes",            long: "Upvoting a song" },
    save:       { short: "saves",            long: "Saving a song" },
    settings:   { short: "settings changes", long: "Changing room settings" },
  };
  function activityGroupName(g, form) {
    const e = ACTIVITY_GROUP_NAMES[g];
    return e ? (form === "long" ? e.long : e.short) : String(g);   // no name here: show the inner name, so that no row is missing
  }

  // --- Block-458  Helpers for the other screen files
  // They take these from UIBase.host. A new helper that others need must stand in this list. If it does not, it fails
  // only
  // when someone clicks. But keep the list short: when it only grows, something was cut in the wrong place.
  const host = {};
  function publish(fns) { Object.assign(host, fns); }

  publish({
    el, clear, fmt, shortName, bringBack, avatarEl, rankColor, _rosterLevel, rankName, activityGroupName,
    _initialsEl, copyButton, startCountdown, clearCountdown, rankRing,
    slowWait, slowWaitText, slowWaitSig, slowCountdown,
    stickToButton, placeMenus,
    holdButton, HOLD_MS: () => HOLD_MS, RELOAD_TITLE: () => RELOAD_TITLE,
    RANKS: () => RANKS, BOT_RANK: () => _TOP_RANK,
    UPGRADE_DONE_PAUSE_MS: () => UPGRADE_DONE_PAUSE_MS, UPGRADE_NOTE_PAUSE_MS: () => UPGRADE_NOTE_PAUSE_MS, AVATAR_CSS_SIZE: () => AVATAR_CSS_SIZE,
    SKIP_NOTE_CLEAR_MS: () => SKIP_NOTE_CLEAR_MS,
  });

  return { refs, volumeState, _playerVol, _bg, host, publish };
})();

// --- Block-459  Interface
// Keep every line a function that calls the other. These files load later: a direct link would stay empty for ever.
const Interface = (() => {
  return {
    showScreen: (...a) => Screens.showScreen(...a),
    renderRoomList: (...a) => Screens.renderRoomList(...a),
    setCreateRoomVisible: (...a) => Screens.setCreateRoomVisible(...a),
    enterMainScreen: (...a) => Screens.enterMainScreen(...a),
    showEnterRecoveryKey: (...a) => Screens.showEnterRecoveryKey(...a),
    showResetWarning: (...a) => Screens.showResetWarning(...a),
    showSaveNewKey: (...a) => Screens.showSaveNewKey(...a),
    showAccounts: (...a) => Screens.showAccounts(...a),
    setRoomListBusy: (...a) => Screens.setRoomListBusy(...a),
    setResumeHandler: (...a) => Screens.setResumeHandler(...a),
    reopenAfterReload: (...a) => Screens.reopenAfterReload(...a),
    setLobbyNote: (...a) => Screens.setLobbyNote(...a),
    addChatMessage: (...a) => ChatPanels.addChatMessage(...a),
    startCountdown: (...a) => UIBase.host.startCountdown(...a),
    clearCountdown: (...a) => UIBase.host.clearCountdown(...a),
    slowCountdown: (...a) => UIBase.host.slowCountdown(...a),
  };
})();
