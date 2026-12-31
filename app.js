// File-001  Start of the app
// Job:      signs in, asks for the recovery key, opens the lobby, and makes its buttons work
// Rules:    Rule-010  Reload the page when the account changes
// Lessons:  -
// History:  -

  // --- Block-001  Kind of room, and version

  // Asks for a kind only when there are two or more. The engines give the names, so none is named here.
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

  // Read from the script tags of the page; that is the only place where the number stands. It is the first line of the
  // log. Two people see something different? Compare this line first: an old tab looks just like a real fault.
  function _runningVersion() {
    try {
      const tags = document.querySelectorAll('script[src*="?v="], link[href*="?v="]');
      for (const t of tags) {
        const m = String(t.src || t.href).match(/[?&]v=(\d+)/);
        if (m) return "v" + m[1];
      }
    } catch (e) {}
    return "v?";
  }

  // --- Block-002  The recovery key
  // Without it, this device cannot read encrypted chat. There is no button to skip it.
  let _encryptionAsked = false;
  async function ensureEncryption() {
    let st;
    try { st = await MatrixAccount.encryptionStatus(); }
    catch (e) { Logger.warn("Encryption status check failed: " + (e && e.message)); return; }   // encryption is not there: go on without it
    if (st && st.ok) _encryptionAsked = true;
    if (!st || !st.ok || st.ready) return;

    await new Promise((resolve) => {
      const onLogout = async () => { try { Room.leave("logging out"); } catch (e) {} try { await MatrixAccount.logout(); } catch (e) {} location.reload(); };
      const enterFlow = () => Interface.showEnterRecoveryKey({
        onUnlock: async (key) => { await MatrixAccount.unlockEncryption(key); resolve(); },
        onForgot: () => warnFlow(),
        onLogout,
      });
      const warnFlow = () => Interface.showResetWarning({
        onConfirm: () => createFlow(),
        onBack: () => enterFlow(),
      });
      async function createFlow() {
        let key;
        try { key = await MatrixAccount.generateRecoveryKey(); }
        catch (e) {
          Logger.error("Generate recovery key failed: " + (e && e.message));
          if (st.hasRecoveryKey) throw e;   // the page with the warning shows it, and stays open
          Interface.setLobbyNote("This account has no recovery key yet, and making one failed. On another device you can't read your secure chat. Load the page again to try once more.");
          resolve(); return;
        }
        Interface.showSaveNewKey({
          recoveryKey: key,
          confirmMatch: (typed) => MatrixAccount.confirmRecoveryKeyMatches(typed),
          onConfirm: async () => { await MatrixAccount.commitNewRecoveryKey(); resolve(); },
          onBack: st.hasRecoveryKey ? () => enterFlow() : undefined,
          onLogout,
        });
      }
      if (st.hasRecoveryKey) enterFlow(); else createFlow();
    });
  }

  // Secure chat can also start late. Then the same question comes once, and afterwards the screen that was open.
  let _startupDone = false;
  let _lateCheck = null;
  const _shownAs = (id) => { const e = document.getElementById(id); return !!(e && e.style && e.style.display === "flex"); };
  function _roomOpening() {
    const main = document.getElementById("screen-main");
    return _shownAs("screen-main") && !!(main && main.querySelector && main.querySelector(".room-loading-screen"));
  }
  function _askLate() {
    if (_encryptionAsked || !_startupDone || _lateCheck) return;
    // Wait until a room is open: opening it would cover the question.
    if (_roomOpening()) { setTimeout(_askLate, 250); return; }
    const back = ["screen-rooms", "screen-main", "screen-accounts"].filter(_shownAs)[0] || null;
    Logger.info("Secure chat is back in this page — the encryption check runs now (it found secure chat off at start-up)");
    _lateCheck = ensureEncryption().then(() => {
      if (!_shownAs("screen-encryption")) return;
      if (back === "screen-rooms") { Interface.showScreen("screen-rooms"); Interface.renderRoomList(Room.scanDDJPRooms()); }
      else if (back) Interface.showScreen(back);
    }).catch((e) => { Logger.warn("The late encryption check failed: " + (e && e.message)); }).then(() => { _lateCheck = null; });
  }
  function _onSecureChatReport(r) {
    if (r && r.kind === "secure-chat-offline" && typeof SharedWords !== "undefined" && SharedWords.stateOf(r) === "back") _askLate();
  }
  try { if (typeof MiddleLayer !== "undefined" && MiddleLayer.on) MiddleLayer.on("report", _onSecureChatReport); } catch (e) {}

  // --- Block-003  Into the lobby, and closing the tab

  // For one line in the log: how long signing in took. Typing a key can take long, so that is counted apart.
  let _signIn = null;
  function _signInFrom() { _signIn = { at: Date.now(), synced: null, checked: null, said: false }; }
  function _signInAt(step) { if (_signIn) _signIn[step] = Date.now() - _signIn.at; }
  function _signInSay() {
    if (!_signIn || _signIn.said) return;
    _signIn.said = true;
    Logger.info("Speed: sign-in to the room list " + (Date.now() - _signIn.at) + " ms (first sync done at " + _signIn.synced +
      " ms, the encryption check at " + _signIn.checked + " ms)");
  }

  // All ways to sign in end here. Private messages belong to the account, so they start here and not in a room.
  function _enterLobby() {
    _startupDone = true;
    try { if (typeof Chat !== "undefined" && Chat.dmInit) Chat.dmInit(); } catch (e) { Logger.warn("DMs not bound — " + (e && e.message)); }
    Interface.showScreen("screen-rooms");
    Interface.renderRoomList(Room.scanDDJPRooms()); _fillRoomTypes();
    _signInSay();
    // A room that was being left when the page closed.
    try { if (Room.resumeLeaves) Room.resumeLeaves(); } catch (e) { Logger.warn("Resuming a leave failed: " + (e && e.message)); }
  }

  // Leaves the room without waiting for the network: the page can be gone at any moment. The tab remembers its room.
  try { window.addEventListener("pagehide", () => { try { Room.leave("the page is closing", { reloading: true }); } catch (e) {} }); } catch (e) {}
  // The browser brought an old page back. It shows a room that no longer runs, so load it again.
  try { window.addEventListener("pageshow", (ev) => { if (ev && ev.persisted) { try { location.reload(); } catch (e) {} } }); } catch (e) {}

  // --- Block-004  Start
  // Three ways: back from the login page of the server, a saved sign-in, or the login form.
  (async () => {
    Logger.info("DDJP " + _runningVersion() + " — " + location.origin);

    // Asks the browser not to throw our saved data away.
    try {
      const dur = await Store.durability.lockIn();
      Logger.info("Storage: " + dur.mode + (dur.quota ? " (" + Math.round(dur.usage / 1048576) + "/" + Math.round(dur.quota / 1048576) + " MB)" : ""));
      if (dur.warn) Logger.warn("Storage durability — " + dur.reason);
    } catch (e) { Logger.warn("Storage durability check failed: " + (e && e.message)); }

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
      try {
        await Store.account.setUser(MatrixBridge.getUserId());
        await MatrixBridge.start();
        await MatrixBridge.waitForSync(); _signInAt("synced");
      } catch (err) {
        // Only this error is told to the person: the server has ended the sign-in.
        if (!(err && typeof SharedWords !== "undefined" && SharedWords.stateOf(err.report) === "needsMe")) throw err;
        _signIn = null;
        Interface.showScreen("screen-login");
        const le = document.getElementById("login-error");
        if (le) { le.textContent = SharedWords.words(err.report.kind, "signIn"); le.style.display = "block"; }
        return;
      }
      await ensureEncryption(); _signInAt("checked");
      _enterLobby();
      // Only here: after a reload, the room of this tab opens again.
      try { if (Interface.reopenAfterReload) Interface.reopenAfterReload(); } catch (e) { Logger.warn("Reopen failed: " + (e && e.message)); }
    } else {
      _signIn = null;
      Interface.showScreen("screen-login");
    }
  })();

  // --- Block-005  The two login buttons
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
    btn.disabled = true; btn.textContent = "Logging in…";
    try {
      _signInFrom();
      // Only the login itself may time out. The first sync can take long.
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
      btn.disabled = false; btn.textContent = label;
    }
  });

  // The person logs in at their own server, so the password is never typed here.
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
      await MatrixAccount.startSsoLogin(homeserver);
    } catch (err) {
      Logger.error("SSO sign-in failed: " + (err && err.message));
      if (le) { le.textContent = "Couldn't reach that homeserver. Check the URL."; le.style.display = "block"; }
      ssoBtn.disabled = false; ssoBtn.textContent = prev;
    }
  });

  // --- Block-006  Log out, and change account
  document.getElementById("btn-logout").addEventListener("click", async () => {
    if (!confirm("Log out and clear saved session?")) return;
    try { Room.leave("logging out"); } catch (e) {}
    try { await MatrixAccount.logout(); } catch (e) { Logger.warn("Logout: " + (e && e.message)); }
    Interface.showScreen("screen-login");
    location.reload();
  });

  function _changeAccount(uid, why) {
    try { Room.leave(why); } catch (e) {}
    if (MatrixAccount.switchAccount(uid)) location.reload();   // null: add an account. Then the next load shows the login form
  }
  const manageBtn = document.getElementById("btn-manage-accounts");
  function openAccounts() {
    Interface.showAccounts({
      accounts: MatrixAccount.listAccounts(),
      activeUserId: MatrixAccount.getActiveUserId(),
      hasSession: (uid) => MatrixAccount.hasStoredSession(uid),
      onSwitch: (uid) => _changeAccount(uid, "switching account"),
      onForget: async (uid) => {
        // Two places: the sign-in with its keys, and what the app saved for this person.
        try { await MatrixAccount.forgetAccount(uid); } catch (e) { Logger.warn("Forget (auth) failed: " + (e && e.message)); }
        try { await Store.account.forgetUser(uid); } catch (e) { Logger.warn("Forget (storage) failed: " + (e && e.message)); }
        openAccounts();
      },
      onAdd: () => _changeAccount(null, "adding an account"),
      onBack: () => Interface.showScreen("screen-rooms"),
    });
  }
  if (manageBtn) manageBtn.addEventListener("click", openAccounts);

  // --- Block-007  Make a room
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
          Interface.slowCountdown("create-ratelimit", step, waitUntil);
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
      const typeSel = document.getElementById("input-room-type");
      const picked = (typeSel && typeSel.value) ? typeSel.value : null;
      const room = await Room.create(name, picked);   // no choice: the engine that runs now
      bar.style.width = "100%"; step.textContent = "Done";
      await new Promise(r => setTimeout(r, 500));
      progress.style.display = "none"; createErr.style.display = "none"; createRetryBtn.style.display = "none";
      Interface.enterMainScreen(room);
    } catch (err) {
      Logger.error("Create room failed: " + err.message);
      // What was made stays, and can be finished. It is found by its name, so the name must stay the same.
      const pending = Room.pendingCreate && Room.pendingCreate();
      createErr.textContent = err.message;
      createErr.style.display = "block";
      if (pending) {
        createRetryBtn.textContent = "Resume creating (" + pending.built + "/" + pending.total + " built)";
        createRetryBtn.style.display = "block"; createRetryBtn.disabled = false;
        step.textContent = "Interrupted — resume to finish";
      } else {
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
    const name = document.getElementById("input-room-name").value.trim();
    if (!name) return alert("Enter a room name");
    await attemptCreate(name);
  });

  if (Interface.setResumeHandler) {
    Interface.setResumeHandler((pending) => {
      const name = (pending && pending.name)
        ? pending.name
        : document.getElementById("input-room-name").value.trim();
      if (!name) return;
      if (Interface.setCreateRoomVisible) Interface.setCreateRoomVisible(true);
      document.getElementById("input-room-name").value = name;
      attemptCreate(name);
    });
  }
