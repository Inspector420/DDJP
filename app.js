// app.js — DDJP bootstrap (externalized from index.html for CSP, Topic 3).
// Wires the encryption gate, session restore, and the
// login/logout/create-room handlers. No logic change from the former inline block.

  // ── THE BOOTSTRAP ENGINE IS BOUND BEFORE THIS FILE RUNS (J23) ────────────────────────────────
  // The four interface names are shells until something binds (`core/backends.js`), and the whole
  // lobby runs before any room is entered: session restore, the encryption gate, login and room
  // discovery all reach `MatrixAccount` and `MatrixBridge` with no room in hand. §4 is what makes
  // the bootstrap bind honest rather than a hardwire — discovery and account are shared by every
  // near-term mode, so it binds the transport everyone shares, and `Room.join` rebinds to the room's own engine.
  //
  // No backend is NAMED here. The bootstrap engine is the one that registered itself as such, so
  // the rule that nothing outside the registry names a concrete backend holds in this file too.
  // The bootstrap bind is NOT here any more — it has to happen before `ui/` and `features/` load,
  // and this file is the last script on the page. It is `core/bind-bootstrap.js`, which sits
  // directly after the engines in `index.html`. Left as a note rather than a second call, because
  // two callers for one thing is how the first one stops being where people look.

  // ── OFFER THE ROOM TYPES, IF THERE IS A CHOICE ──────────────────────────────────────────────
  // Drawn from what the registry describes, so no engine is named here. The row stays hidden while
  // one engine is ready: a dropdown with a single option is a decision a person cannot make, and
  // this way the create screen is untouched until a second engine is actually finished.
  function _fillRoomTypes() {
    const row = document.getElementById("row-room-type");
    const sel = document.getElementById("input-room-type");
    const note = document.getElementById("room-type-blurb");
    if (!row || !sel) return;
    let types = [];
    try { types = (Room.availableTypes && Room.availableTypes()) || []; } catch (e) { types = []; }
    if (types.length < 2) { row.style.display = "none"; sel.innerHTML = ""; return; }
    sel.innerHTML = "";
    for (const t of types) {
      const o = document.createElement("option");
      o.value = t.id; o.textContent = t.label;
      sel.appendChild(o);
    }
    const show = () => {
      const hit = types.filter((t) => t.id === sel.value)[0];
      if (note) note.textContent = hit ? hit.blurb : "";
    };
    sel.onchange = show;
    show();
    row.style.display = "";
  }

  // The song services' scripts and their ready hooks are each service's player file's — the file its row in `core/songs.js`
  // names (J29, step 2) — so this file names none.

  // The version this page is actually running, taken from the `?v=` cache-bust tag that
  // bump-version.js stamps onto every script and stylesheet. Never a literal: one home for
  // the number, and the deploy tool already owns it.
  function _runningVersion() {
    try {
      const tags = document.querySelectorAll('script[src*="?v="], link[href*="?v="]');
      for (const t of tags) {
        const m = String(t.src || t.href).match(/[?&]v=(\d+)/);
        if (m) return "v" + m[1];
      }
    } catch (e) {}
    return "v?";   // unknown is stated, never guessed
  }

  // --- Encryption gate (Topic 2) ---
  // After login/restore + sync, ensure this device can read encrypted messages
  // before entering the app: the user either enters their existing recovery key
  // (set up in Element) or, as a last resort, creates and saves a new one.
  // Mandatory — no silent skip. Resolves once encryption is sorted; if the crypto
  // layer is unavailable it returns, so the app still loads.
  let _encryptionAsked = false;   // this page has run the check with secure chat up: asked, or nothing to ask (773-fix2, below)
  async function ensureEncryption() {
    let st;
    try { st = await MatrixAccount.encryptionStatus(); }
    catch (e) { Logger.warn("Encryption status check failed: " + (e && e.message)); return; }
    if (st && st.ok) _encryptionAsked = true;
    if (!st || !st.ok || st.ready) return;   // crypto unavailable or already verified

    await new Promise((resolve) => {
      const enterFlow = () => Interface.showEnterRecoveryKey({
        onUnlock: async (key) => { await MatrixAccount.unlockEncryption(key); resolve(); },
        onForgot: () => warnFlow(),
        onLogout: async () => { try { Room.leave("logging out"); } catch (e) {} try { await MatrixAccount.logout(); } catch (e) {} location.reload(); },
      });
      const warnFlow = () => Interface.showResetWarning({
        onConfirm: () => createFlow(),
        onBack: () => enterFlow(),
      });
      async function createFlow() {
        let key;
        try { key = await MatrixAccount.generateRecoveryKey(); }
        catch (e) { Logger.error("Generate recovery key failed: " + (e && e.message)); resolve(); return; }
        Interface.showSaveNewKey({
          recoveryKey: key,
          confirmMatch: (typed) => MatrixAccount.confirmRecoveryKeyMatches(typed),
          onConfirm: async () => { await MatrixAccount.commitNewRecoveryKey(); resolve(); },
          onBack: st.hasRecoveryKey ? () => enterFlow() : undefined,
        });
      }
      if (st.hasRecoveryKey) enterFlow(); else createFlow();
    });
  }

  // ── THE KEY QUESTION AFTER A LATE START (773-fix2; his staging test of 773-fix1, bug 4: "When secure chat comes up after
  // sign-in (by itself or by Reconnect), the key question never comes; only a reload asks") ──────────────────────────────────
  // Start-up runs the encryption check once, after the first sync; when secure chat was off then, it found no crypto and asked
  // nothing. Now, when the transport reports secure chat "back" (the shared word, heard through `MiddleLayer.on("report")`) in
  // a page past start-up whose check has not yet run with secure chat up, the same check and its screens run — once,
  // unchanged (`ensureEncryption`) — and the screen that was showing comes back after them. A room still opening (its loading
  // screen in the main screen, `ui/screens.js` `showRoomLoading`) is waited for first: its opening would replace the key screen.
  let _startupDone = false;   // start-up's own check has run and the room list was shown (`_enterLobby`)
  let _lateCheck = null;      // the late check, while it runs
  const _shownAs = (id) => { const e = document.getElementById(id); return !!(e && e.style && e.style.display === "flex"); };
  function _roomOpening() {
    const main = document.getElementById("screen-main");
    return _shownAs("screen-main") && !!(main && main.querySelector && main.querySelector(".room-loading-screen"));
  }
  function _askLate() {
    if (_encryptionAsked || !_startupDone || _lateCheck) return;
    if (_roomOpening()) { setTimeout(_askLate, 250); return; }
    const back = ["screen-rooms", "screen-main", "screen-accounts"].filter(_shownAs)[0] || null;
    Logger.info("Secure chat is back in this page — the encryption check runs now (it found secure chat off at start-up)");
    _lateCheck = ensureEncryption().then(() => {
      if (!_shownAs("screen-encryption")) return;   // nothing was asked: the device is verified already
      if (back === "screen-rooms") { Interface.showScreen("screen-rooms"); Interface.renderRoomList(Room.scanDDJPRooms()); }
      else if (back) Interface.showScreen(back);
    }).catch((e) => { Logger.warn("The late encryption check failed: " + (e && e.message)); }).then(() => { _lateCheck = null; });
  }
  function _onSecureChatReport(r) {
    if (r && r.kind === "secure-chat-offline" && typeof SharedWords !== "undefined" && SharedWords.stateOf(r) === "back") _askLate();
  }
  try { if (typeof MiddleLayer !== "undefined" && MiddleLayer.on) MiddleLayer.on("report", _onSecureChatReport); } catch (e) { /* an engine that cannot report */ }

  // ── HOW LONG SIGNING IN TAKES (J155, step 0b: "Speed is measured too") ─────────────────────────────────────────────────────
  // One line, once a page: from the start of the sign-in — restoring the saved session on a load, the Log in click, or the
  // return from SSO — to the room list drawn, with when the first sync was done and when the encryption check was, since that
  // check can be a person typing a key. The log's clock, clock minus clock. A sign-in that fails logs no timing (it says why).
  let _signIn = null;
  function _signInFrom() { _signIn = { at: Date.now(), synced: null, checked: null, said: false }; }
  function _signInAt(step) { if (_signIn) _signIn[step] = Date.now() - _signIn.at; }
  function _signInSay() {
    if (!_signIn || _signIn.said) return;
    _signIn.said = true;
    Logger.info("Speed: sign-in to the room list " + (Date.now() - _signIn.at) + " ms (first sync done at " + _signIn.synced +
      " ms, the encryption check at " + _signIn.checked + " ms)");
  }

  // ── THE ACCOUNT IS READY: WHAT THE LOBBY RUNS (J83, the owner's ruling 18 and E3) ─────────────────────────────────────
  // The lobby runs only what is the lobby's and the account's: the room list, invites and DMs. DMs are bound HERE, at login,
  // once — not at the first room entry, as before — so a DM arrives and is answered with no room open, and its raw listener
  // goes on through the lobby's binding. One function for the three ways in (SSO, a restored session, a typed login), so
  // the three cannot drift.
  function _enterLobby() {
    _startupDone = true;   // a late start's key question may come from now on (above)
    try { if (typeof Chat !== "undefined" && Chat.dmInit) Chat.dmInit(); } catch (e) { Logger.warn("DMs not bound — " + (e && e.message)); }
    Interface.showScreen("screen-rooms");
    Interface.renderRoomList(Room.scanDDJPRooms()); _fillRoomTypes();
    _signInSay();
    // A ROOM LEFT HALFWAY LAST TIME (J139, the owner's): its leave finishes now, by itself, and its row says so.
    try { if (Room.resumeLeaves) Room.resumeLeaves(); } catch (e) { Logger.warn("Resuming a leave failed: " + (e && e.message)); }
  }

  // ── THE PAGE CLOSING (J83, the owner's E6) ─────────────────────────────────────────────────────────────────────────────
  // A reload, a closed tab, a navigation: the room is left, the part that needs no network — its history saved, every timer
  // stopped — and the tab keeps its memory of the room, so a reload opens it again (E1). Any send the leave starts (the bot's
  // promised acts) is started, never awaited: the page may be gone first.
  try { window.addEventListener("pagehide", () => { try { Room.leave("the page is closing", { reloading: true }); } catch (e) {} }); } catch (e) {}
  // BACK FROM THE BROWSER'S PAGE CACHE: a page restored as it was hidden (`persisted`) left its room above and runs none, though
  // its screen still shows it — so it loads afresh, and the reopen (E1) brings the tab back into its room.
  try { window.addEventListener("pageshow", (ev) => { if (ev && ev.persisted) { try { location.reload(); } catch (e) {} } }); } catch (e) {}

  // Restore a saved session if one exists, else show login.
  (async () => {
    // ── WHICH CODE IS THIS? ──────────────────────────────────────────────────────────────
    // First line of every session, because a log that does not say which build produced it
    // cannot be read. A stale tab serving old JS against a current one is indistinguishable
    // from a consensus fault in a log — two clients genuinely disagreeing about state looks
    // identical either way, and the wrong diagnosis is expensive.
    //
    // READ, NOT WRITTEN. The number comes off this document's own `?v=` tags, which
    // tools/bump-version.js maintains. A literal here would be a second copy of the version
    // and would drift the first time someone bumped without editing it — the same shape as
    // every restated dial this project has had to delete.
    Logger.info("DDJP " + _runningVersion() + " — " + location.origin);

    // Lock in storage durability before anything relies on it: ask the browser
    // to keep our IndexedDB (otherwise it's best-effort and can be evicted), and
    // surface the resolved mode instead of silently running without persistence.
    try {
      const dur = await Store.durability.lockIn();
      Logger.info("Storage: " + dur.mode + (dur.quota ? " (" + Math.round(dur.usage / 1048576) + "/" + Math.round(dur.quota / 1048576) + " MB)" : ""));
      if (dur.warn) Logger.warn("Storage durability — " + dur.reason);
    } catch (e) { Logger.warn("Storage durability check failed: " + (e && e.message)); }

    // Returning from an SSO redirect (loginToken in the URL)? Complete it before
    // anything else — there's no saved session yet, so restoreSession would just
    // bounce to the login screen.
    if (MatrixAccount.hasPendingSsoLogin()) {
      try {
        _signInFrom();
        await MatrixAccount.completeSsoLogin();
        await Store.account.setUser(MatrixBridge.getUserId());
        await MatrixBridge.start();
        await MatrixBridge.waitForSync(); _signInAt("synced");
        await ensureEncryption(); _signInAt("checked");
        _enterLobby();
      } catch (err) {
        Logger.error("SSO login failed: " + (err && err.message));
        Interface.showScreen("screen-login");
        const le = document.getElementById("login-error");
        if (le) { le.textContent = "SSO login failed. Please try again."; le.style.display = "block"; }
      }
      return;
    }

    _signInFrom();
    const session = await MatrixAccount.restoreSession();
    if (session) {
      // A SAVED SIGN-IN THE SERVER HAS ENDED (773, his Q5): the transport has already ended its own session and says only the
      // shared word "needs me" (`SharedWords.stateOf`, on the report `waitForSync` answers with). This file shows the sign-in
      // screen with the table's line, and nothing more: it ends nothing itself. Any other start-up error goes on as before
      // (owed: `STATUS.md` §What is owed).
      try {
        await Store.account.setUser(MatrixBridge.getUserId());
        await MatrixBridge.start();
        await MatrixBridge.waitForSync(); _signInAt("synced");
      } catch (err) {
        if (!(err && typeof SharedWords !== "undefined" && SharedWords.stateOf(err.report) === "needsMe")) throw err;
        _signIn = null;
        Interface.showScreen("screen-login");
        const le = document.getElementById("login-error");
        if (le) { le.textContent = SharedWords.words(err.report.kind, "signIn"); le.style.display = "block"; }
        return;
      }
      await ensureEncryption(); _signInAt("checked");
      _enterLobby();
      // AFTER A RELOAD, THE ROOM THIS TAB WAS IN (J83, the owner's E1): reopened for everyone, the bot included, through the
      // loading card. A refused reopen shows the lobby with its reason. A tab that was in the lobby stays there.
      try { if (Interface.reopenAfterReload) Interface.reopenAfterReload(); } catch (e) { Logger.warn("Reopen failed: " + (e && e.message)); }
    } else {
      _signIn = null;   // no saved session: the sign-in starts at the Log in click
      Interface.showScreen("screen-login");
    }
  })();

  // Login
  // Wrap a promise so a hung network call (e.g. an unreachable/misspelled homeserver)
  // surfaces an error instead of leaving the button spinning forever.
  function _withTimeout(promise, ms, message) {
    let t;
    const timeout = new Promise((_, rej) => { t = setTimeout(() => { const e = new Error(message); e._timeout = true; rej(e); }, ms); });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(t));
  }
  document.getElementById("btn-login").addEventListener("click", async () => {
    const homeserver = document.getElementById("input-homeserver").value.trim();
    const username = document.getElementById("input-username").value.trim();
    const password = document.getElementById("input-password").value;
    const le = document.getElementById("login-error");
    le.style.display = "none";
    const btn = document.getElementById("btn-login");
    const label = btn.textContent;
    btn.disabled = true; btn.textContent = "Logging in…";   // feedback: the click registered
    try {
      _signInFrom();
      // Timeout only the auth network call; start()/waitForSync() can legitimately run long.
      await _withTimeout(MatrixAccount.login(homeserver, username, password), 20000, "Login timed out — check the homeserver address.");
      await Store.account.setUser(MatrixBridge.getUserId());
      await MatrixBridge.start();
      await MatrixBridge.waitForSync(); _signInAt("synced");
      await ensureEncryption(); _signInAt("checked");
      _enterLobby();
    } catch (err) {
      Logger.error("Login failed: " + err.message);
      le.textContent = err._timeout ? err.message : "Login failed. Check your credentials.";
      le.style.display = "block";
    } finally {
      btn.disabled = false; btn.textContent = label;   // always restore the button
    }
  });

  // SSO / redirect login: detect support for the entered homeserver, then hand off
  // to the homeserver's own login page. The password is never typed into DDJP.
  const ssoBtn = document.getElementById("btn-sso");
  if (ssoBtn) ssoBtn.addEventListener("click", async () => {
    const homeserver = document.getElementById("input-homeserver").value.trim();
    const le = document.getElementById("login-error");
    if (le) le.style.display = "none";
    if (!homeserver) {
      if (le) { le.textContent = "Enter your homeserver first."; le.style.display = "block"; }
      return;
    }
    const prev = ssoBtn.textContent;
    ssoBtn.disabled = true; ssoBtn.textContent = "Checking…";
    try {
      const flows = await MatrixAccount.getLoginFlows(homeserver);
      if (!flows.sso) {
        if (le) { le.textContent = "This homeserver doesn't offer SSO sign-in — use your username and password."; le.style.display = "block"; }
        ssoBtn.disabled = false; ssoBtn.textContent = prev;
        return;
      }
      await MatrixAccount.startSsoLogin(homeserver);   // navigates away
    } catch (err) {
      Logger.error("SSO sign-in failed: " + (err && err.message));
      if (le) { le.textContent = "Couldn't reach that homeserver. Check the URL."; le.style.display = "block"; }
      ssoBtn.disabled = false; ssoBtn.textContent = prev;
    }
  });

  // Logout
  // LEAVE, THEN LOG OUT, THEN A FRESH PAGE (J83, the owner's E9). Logging out stops the Matrix client now
  // (`MatrixAccount.logout`); before, it kept running, and a second login in the same page made a second client with the
  // room-list and session listeners still on the first. The reload is the encryption gate's own logout path: one shape.
  document.getElementById("btn-logout").addEventListener("click", async () => {
    if (!confirm("Log out and clear saved session?")) return;
    try { Room.leave("logging out"); } catch (e) {}
    try { await MatrixAccount.logout(); } catch (e) { Logger.warn("Logout: " + (e && e.message)); }
    Interface.showScreen("screen-login");
    location.reload();
  });

  // Manage accounts (multi-account picker). Forgetting drops both the auth/crypto (transport) and the app storage (Store)
  // for a user.
  // ── CHANGING ACCOUNT: ONE PATH, AND IT RELOADS (J99, the owner's decision) ─────────────────────────────────────────────
  // Switching to an account AND adding one: the room is left, the account is chosen — another one, or, for Add account,
  // `null`: the next load shows the login screen, the accounts kept as they are (`MatrixAccount.switchAccount`) — and the
  // page reloads, so the boot path brings up one clean client for one account. Add account used to show the login screen in
  // this page, and a sign-in there carried the first account's page into the second's: its session log, saved as the
  // second's (J99), and with it its Matrix client, still running, and everything else this page held of it.
  function _changeAccount(uid, why) {
    try { Room.leave(why); } catch (e) {}
    if (MatrixAccount.switchAccount(uid)) location.reload();
  }
  const manageBtn = document.getElementById("btn-manage-accounts");
  function openAccounts() {
    Interface.showAccounts({
      accounts: MatrixAccount.listAccounts(),
      activeUserId: MatrixAccount.getActiveUserId(),
      hasSession: (uid) => MatrixAccount.hasStoredSession(uid),
      onSwitch: (uid) => _changeAccount(uid, "switching account"),
      onForget: async (uid) => {
        try { await MatrixAccount.forgetAccount(uid); } catch (e) { Logger.warn("Forget (auth) failed: " + (e && e.message)); }
        try { await Store.account.forgetUser(uid); } catch (e) { Logger.warn("Forget (storage) failed: " + (e && e.message)); }
        openAccounts();   // re-render the now-shorter list
      },
      onAdd: () => _changeAccount(null, "adding an account"),
      onBack: () => Interface.showScreen("screen-rooms"),
    });
  }
  if (manageBtn) manageBtn.addEventListener("click", openAccounts);

  // Create room
  const createBtn = document.getElementById("btn-create-room");
  const createRetryBtn = document.getElementById("btn-create-retry");
  const createErr = document.getElementById("create-error");

  async function attemptCreate(name) {
    const progress = document.getElementById("create-progress");
    const bar = document.getElementById("create-progress-bar-fill");
    const step = document.getElementById("create-progress-step");
    createBtn.disabled = true; createBtn.textContent = "Creating...";
    createRetryBtn.disabled = true; createRetryBtn.style.display = "none";
    createErr.style.display = "none"; createErr.textContent = "";
    progress.style.display = "flex"; bar.style.width = "0%";
    if (Interface.setRoomListBusy) Interface.setRoomListBusy(true);
    MatrixBridge.onProgress((completed, total, label, waitUntil) => {
      if (completed == null) {
        if (waitUntil && Interface.slowCountdown) {
          Interface.slowCountdown("create-ratelimit", step, waitUntil);   // Matrix asked us to wait: said in place, orange (`ddjp_697`)
        } else {
          if (Interface.clearCountdown) Interface.clearCountdown("create-ratelimit");
          step.classList.remove("slow-wait");
          step.textContent = label;
        }
        return;
      }
      if (Interface.clearCountdown) Interface.clearCountdown("create-ratelimit");
      step.classList.remove("slow-wait");
      bar.style.width = Math.round((completed / total) * 100) + "%";
      step.textContent = label + " (" + completed + " / " + total + ")";
    });
    try {
      // The type the person picked, or nothing when the row was never drawn — `Room.create`
      // then uses the engine this client is running, which is what every caller got before.
      const typeSel = document.getElementById("input-room-type");
      const picked = (typeSel && typeSel.value) ? typeSel.value : null;
      const room = await Room.create(name, picked);
      bar.style.width = "100%"; step.textContent = "Done";
      await new Promise(r => setTimeout(r, 500));
      progress.style.display = "none"; createErr.style.display = "none"; createRetryBtn.style.display = "none";
      Interface.enterMainScreen(room);
    } catch (err) {
      Logger.error("Create room failed: " + err.message);
      // No teardown happened — the partial room is kept and can be resumed.
      // Offer Resume instead of a dead end. The progress bar already reflects
      // how many channels exist (createDDJPSpace re-reports the resumed count).
      const pending = Room.pendingCreate && Room.pendingCreate();
      createErr.textContent = err.message;
      createErr.style.display = "block";
      if (pending) {
        createRetryBtn.textContent = "Resume creating (" + pending.built + "/" + pending.total + " built)";
        createRetryBtn.style.display = "block"; createRetryBtn.disabled = false;
        step.textContent = "Interrupted — resume to finish";
      } else {
        // Failed before anything was built (e.g. the space itself) — a plain retry.
        createRetryBtn.textContent = "Retry"; createRetryBtn.style.display = "block"; createRetryBtn.disabled = false;
        bar.style.width = "0%"; step.textContent = "";
      }
    } finally {
      createBtn.disabled = false; createBtn.textContent = "Create Room";
      if (Interface.clearCountdown) Interface.clearCountdown("create-ratelimit");
      step.classList.remove("slow-wait");
      if (Interface.setRoomListBusy) Interface.setRoomListBusy(false);
      MatrixBridge.onProgress(null);
    }
  }

  createBtn.addEventListener("click", async () => {
    const name = document.getElementById("input-room-name").value.trim();
    if (!name) return alert("Enter a room name");
    await attemptCreate(name);
  });

  createRetryBtn.addEventListener("click", async () => {
    // Resume uses the SAME name so Room.create picks up the stashed partial.
    const name = document.getElementById("input-room-name").value.trim();
    if (!name) return alert("Enter a room name");
    await attemptCreate(name);
  });

  // Room-list "Finish creating" → resume an interrupted (possibly cross-reload)
  // creation through the same progress UI as a fresh create.
  if (Interface.setResumeHandler) {
    Interface.setResumeHandler((pending) => {
      const name = (pending && pending.name)
        ? pending.name
        : document.getElementById("input-room-name").value.trim();
      if (!name) return;
      // Make the create section visible even if the user owns other complete
      // rooms (which would otherwise hide it), so the progress bar shows.
      if (Interface.setCreateRoomVisible) Interface.setCreateRoomVisible(true);
      document.getElementById("input-room-name").value = name;
      attemptCreate(name);
    });
  }

  // Join Room (by a room's ID) is the room list's own (`ui/screens.js` `_wireJoinBox`, `ddjp_690`): it joins the room only, shown
  // under "Joining" in the list, as an accepted invite is — no window, and the room is not opened by itself.
