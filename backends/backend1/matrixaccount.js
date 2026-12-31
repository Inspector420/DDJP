// File-012  Account
// Job:      signs people in and out, keeps their saved sign-ins, and runs their private chats, invites, pictures and secure
//           chat keys
// Rules:    Rule-130  The chat keys: let go first, never delete in use
// Lessons:  -
// History:  -

// --- Block-049  The client and the request counter
// The bridge holds the one Matrix client. Ask for it each time with _c, and never keep it here: two parts that each
// think they have the real one go wrong without any error.
const B1MatrixAccount = (() => {
  const _c = () => B1MatrixBridge.getClient();
  const _setC = (c) => { const was = _c(); if (c && was && was !== c) _retire(was); return B1MatrixBridge._setClient(c); };

  // No timer: the first request after every five minutes writes the line in the log.
  const REQUESTS_EVERY_MS = 5 * 60000;
  const _req = { first: null, marks: 0, all: 0, kinds: Object.create(null), notOk: Object.create(null) };
  // Method and path. Everything that is not a word of the Matrix API becomes *, so no ID gets into the log.
  function _requestKind(resource, init) {
    let url = "", method = "";
    try {
      if (resource && typeof resource === "object" && typeof resource.url === "string") { url = resource.url; method = resource.method || ""; }
      else url = String(resource);
      if (init && typeof init.method === "string" && init.method) method = init.method;
    } catch (e) { url = ""; }
    let segs = [];
    try { segs = new URL(url, "http://x.invalid").pathname.split("/").slice(1); } catch (e) { segs = []; }
    if (segs[0] === "_matrix" && segs[1] === "client") segs = segs.slice(/^(v\d+|r\d+|unstable)$/.test(segs[2] || "") ? 3 : 2);
    const word = (s) => s.length <= 20 && (/^[a-z][a-z_]*$/.test(s) || /^[a-z]+(?:[A-Z][a-z]+)+$/.test(s));
    return (method || "GET").toUpperCase() + " " + segs.map((s) => (word(s) ? s : "*")).join("/");
  }
  function _noteNotOk(kind, why) { const k = kind + " " + why; _req.notOk[k] = (_req.notOk[k] || 0) + 1; }
  // Give back the same promise that fetch made. Counting may never change, delay or stop a request.
  function _countedFetch(resource, init) {
    const kind = _requestKind(resource, init), now = Date.now();
    if (_req.first === null) _req.first = now;
    _req.all++;
    _req.kinds[kind] = (_req.kinds[kind] || 0) + 1;
    const p = globalThis.fetch(resource, init);
    try {
      Promise.resolve(p).then((res) => { if (!res || !res.ok) _noteNotOk(kind, res ? String(res.status) : "?"); },
        (e) => _noteNotOk(kind, (e && e.name === "AbortError") ? "aborted" : "failed"));
    } catch (e) {}
    const mark = Math.floor((now - _req.first) / REQUESTS_EVERY_MS);
    if (mark > _req.marks) { _req.marks = mark; logRequests(); }
    return p;
  }
  function requestCounts() {
    const ms = _req.first === null ? 0 : Math.max(0, Date.now() - _req.first);
    const one = (x) => Math.round(x * 10) / 10;
    const kinds = {}, notOk = {};
    for (const k of Object.keys(_req.kinds).sort()) kinds[k] = { n: _req.kinds[k], perMin: ms > 0 ? one(_req.kinds[k] / (ms / 60000)) : null };
    for (const k of Object.keys(_req.notOk).sort()) notOk[k] = _req.notOk[k];
    return { min: one(ms / 60000), all: _req.all, kinds, notOk };
  }
  function logRequests() { try { Logger.info("Requests: " + JSON.stringify(requestCounts())); } catch (e) {} }

  let _loginInProgress = false;
  let _ssKey = null;   // the recovery key, while this page may use it
  let _loginPassword = null;   // kept in memory until logging out: Matrix asks for it again when new keys are made
  let _pendingNewKey = null;   // a new recovery key that is not confirmed yet

  // --- Block-050  Saved sign-ins on this device
  // All tabs of this browser share this: the accounts, which one is active, and one encrypted sign-in per account. The
  // device ID is kept, because without it every visit makes a new device, and matrix.org allows only so many.
  // Rules:    Rule-009  "I cannot tell" is a real answer
  const ACCOUNTS_KEY = "ddjp_accounts";
  const ACTIVE_KEY = "ddjp_active";
  function _sessionKeyFor(userId) { return "ddjp_session__" + userId; }

  function _registryUpsert(list, acct) {
    const rest = (list || []).filter((a) => a && a.userId !== acct.userId);
    return [{ userId: acct.userId, homeserver: acct.homeserver, deviceId: acct.deviceId }].concat(rest);
  }
  function _registryRemove(list, userId) {
    return (list || []).filter((a) => a && a.userId !== userId);
  }

  function _loadAccounts() { try { return JSON.parse(localStorage.getItem(ACCOUNTS_KEY) || "[]") || []; } catch (e) { return []; } }
  function _saveAccounts(list) { try { localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(list || [])); } catch (e) {} }
  function _getActive() { try { return localStorage.getItem(ACTIVE_KEY) || null; } catch (e) { return null; } }
  function _setActive(userId) { try { if (userId) localStorage.setItem(ACTIVE_KEY, userId); else localStorage.removeItem(ACTIVE_KEY); } catch (e) {} }

  const _SK_DB = "ddjp-keys", _SK_STORE = "keys", _SK_ID = "session-key";
  let _sessKeyPromise = null;

  // Without https there is no crypto. Then things are saved as readable text, so the app still works.
  function _cryptoOk() {
    try { return !!(window.isSecureContext && window.crypto && window.crypto.subtle); }
    catch (e) { return false; }
  }
  function _skDb() {
    return new Promise((resolve, reject) => {
      let req;
      try { req = indexedDB.open(_SK_DB, 1); } catch (e) { return reject(e); }
      req.onupgradeneeded = () => { const db = req.result; if (!db.objectStoreNames.contains(_SK_STORE)) db.createObjectStore(_SK_STORE); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  function _skReq(mode, fn) {
    return _skDb().then((db) => new Promise((res, rej) => {
      const r = fn(db.transaction(_SK_STORE, mode).objectStore(_SK_STORE));
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    }));
  }
  // A read that fails does not mean that there is no key. The mark "unread" says so to whoever asked.
  function _unread(e) { return Object.assign(new Error("the browser could not read a key, so it is kept as it is — " + ((e && e.message) || e)), { unread: true }); }
  async function _readKey(id) { try { return await _skReq("readonly", (os) => os.get(id)); } catch (e) { throw _unread(e); } }
  // Never write over a key, because what it locked would be lost. Two tabs can make one at the same moment: then the first
  // one counts. Only lost may be replaced: a key that can never be used again.
  function _keepFirst(id, made, lost) {
    return _skDb().then((db) => new Promise((res, rej) => {
      const os = db.transaction(_SK_STORE, "readwrite").objectStore(_SK_STORE), r = os.get(id);
      r.onerror = () => rej(_unread(r.error));
      r.onsuccess = () => {
        if (r.result && !(lost && r.result.ct === lost.ct)) return res(r.result);
        try {      // some browsers cannot keep such a key, and throw at once
          const w = os.put(made, id);
          w.onsuccess = () => res(made); w.onerror = () => rej(w.error);
        } catch (e) { rej(e); }
      };
    }));
  }
  // When this fails we save readable text, and the next one who asks tries again.
  function _sessionKey() {
    if (_sessKeyPromise) return _sessKeyPromise;
    const asked = _sessKeyPromise = (async () => {
      const k = await _readKey(_SK_ID);
      if (k) return k;
      // false: nobody can take this key out of the browser, not even this app.
      return _keepFirst(_SK_ID, await window.crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]));
    })();
    asked.catch(() => { if (_sessKeyPromise === asked) _sessKeyPromise = null; });
    return asked;
  }
  const _b64 = (u8) => { let s = ""; for (const b of u8) s += String.fromCharCode(b); return btoa(s); };
  const _ub64 = (s) => { const bin = atob(s); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return u8; };
  async function _encryptSession(obj) {
    const key = await _sessionKey();
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const ct = await window.crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(obj)));
    return JSON.stringify({ v: 1, iv: _b64(iv), ct: _b64(new Uint8Array(ct)) });
  }
  async function _decryptSession(blob) {
    const env = JSON.parse(blob);
    const key = await _sessionKey();
    const pt = await window.crypto.subtle.decrypt({ name: "AES-GCM", iv: _ub64(env.iv) }, key, _ub64(env.ct));
    return JSON.parse(new TextDecoder().decode(pt));
  }

  // Every account has its own store for chat keys.
  function _cryptoDbPrefix(userId) { return "matrix-js-sdk:" + userId; }
  // To the end, or up to "::": the name of one account can begin with the whole name of another.
  function _isStoreOf(userId, name) { const p = _cryptoDbPrefix(userId); return name === p || String(name || "").startsWith(p + "::"); }

  // The key that locks the store of chat keys. It must be the same at every start, or the store cannot be opened.
  // Can it not be read? Then this throws, and secure chat tries again later. Can it be read, but not opened? Then what
  // locked it is gone for good, and it is worth nothing. Only then a new one takes its place.
  async function _pickleKey(userId) {
    if (!_cryptoOk() || !userId) return undefined;
    const id = "pickle-" + userId;
    const open = async (rec) => new Uint8Array(await window.crypto.subtle.decrypt({ name: "AES-GCM", iv: _ub64(rec.iv) }, await _sessionKey(), _ub64(rec.ct)));
    const existing = await _readKey(id);
    if (existing) {
      try { return await open(existing); }
      catch (e) {
        if (e && e.unread) throw e;
        Logger.warn("MatrixBridge: the key of the encryption store does not open any more — a new one is made. A store that was locked with it opens again only after a new sign-in");
      }
    }
    const raw = window.crypto.getRandomValues(new Uint8Array(32));
    let mine, kept;
    try {
      const iv = window.crypto.getRandomValues(new Uint8Array(12));
      const ct = await window.crypto.subtle.encrypt({ name: "AES-GCM", iv }, await _sessionKey(), raw);
      mine = { iv: _b64(iv), ct: _b64(new Uint8Array(ct)) };
      kept = await _keepFirst(id, mine, existing);
    } catch (e) {
      if (e && e.unread) throw e;
      Logger.warn("MatrixBridge: pickle key persist failed — crypto store will be unencrypted: " + (e && e.message));
      return undefined;
    }
    return kept === mine ? raw : open(kept);
  }

  async function _writeSessionBlob(userId, obj) {
    if (_cryptoOk()) {
      try { localStorage.setItem(_sessionKeyFor(userId), await _encryptSession(obj)); return; }
      catch (e) { Logger.warn("MatrixBridge: session encryption failed, storing plaintext — " + e.message); }
    }
    try { localStorage.setItem(_sessionKeyFor(userId), JSON.stringify(obj)); }
    catch (e) { Logger.warn("MatrixBridge: failed to save session"); }
  }

  async function _saveSession(homeserver, userId, accessToken, deviceId, refreshToken, expiry) {
    const obj = { homeserver, userId, accessToken, deviceId, refreshToken, expiry };
    await _writeSessionBlob(userId, obj);
    _saveAccounts(_registryUpsert(_loadAccounts(), { userId, homeserver, deviceId }));
    _setActive(userId);
  }

  async function _readSessionBlob(storageKey) {
    let raw;
    try { raw = localStorage.getItem(storageKey); } catch (e) { return null; }
    if (!raw) return null;
    return _decodeSession(raw, storageKey);
  }
  // Without migrateKey nothing is written: whoever ends a session needs the text exactly as it was.
  async function _decodeSession(raw, migrateKey) {
    let parsed;
    try { parsed = JSON.parse(raw); } catch (e) { return null; }
    if (parsed && parsed.v === 1 && parsed.iv && parsed.ct) {
      try { return await _decryptSession(raw); }
      catch (e) { Logger.warn("MatrixBridge: session decrypt failed — " + e.message); return null; }
    }
    if (parsed && parsed.accessToken) {
      if (migrateKey && _cryptoOk()) {
        try { localStorage.setItem(migrateKey, await _encryptSession(parsed)); Logger.info("MatrixBridge: migrated session to encrypted storage"); }
        catch (e) {}
      }
      return parsed;
    }
    return null;
  }

  async function _loadSession() {
    const active = _getActive();
    if (!active) return null;
    const obj = await _readSessionBlob(_sessionKeyFor(active));
    if (obj && !obj.userId) obj.userId = active;
    return obj;
  }

  // Only the sign-in goes. The account stays in the list, with its data.
  function _clearSession(userId) {
    if (userId) { try { localStorage.removeItem(_sessionKeyFor(userId)); } catch (e) {} }
    if (_getActive() === userId) _setActive(null);
  }

  // --- Block-051  Renew the sign-in
  // The Matrix library calls this when a token is almost over or refused. Nothing else renews.
  // Lessons:  Lesson-001  Another tab may have renewed the sign-in first
  //           Lesson-040  The account in use belongs to all tabs, not to this one
  async function _tokenRefreshFunction(refreshToken) {
    const c = _c();
    if (!c) throw new Error("MatrixBridge: no active client to refresh token");
    // This session has ended, or a newer client took over: do not ask the server, and let the library stop trying.
    if (_ending || (c.getRefreshToken && c.getRefreshToken() !== refreshToken)) throw _refusedHere();
    let r;
    try {
      r = await _sdkRenew(c.getHomeserverUrl(), refreshToken);
    } catch (e) {
      const newer = await _newerSavedPair(c, refreshToken);
      if (newer) {
        Logger.info("MatrixBridge: another tab of this account renewed the sign-in first — this tab takes the saved one and carries on");
        return { accessToken: newer.accessToken, refreshToken: newer.refreshToken, expiry: newer.expiry ? new Date(newer.expiry) : undefined };
      }
      Logger.warn("MatrixBridge: the sign-in's renewal was refused — " + (e && (e.errcode || e.message)));
      throw e;
    }
    const expiryMs = r.expires_in_ms ? Date.now() + r.expires_in_ms : undefined;
    // For the account of this tab. If another tab signed in to it as a new device, that sign-in is the newer one.
    const own = await _readSessionBlob(_sessionKeyFor(c.getUserId()));
    if (own && own.deviceId === c.getDeviceId()) await _writeSessionBlob(c.getUserId(), Object.assign(own, { accessToken: r.access_token, refreshToken: r.refresh_token || refreshToken, expiry: expiryMs }));
    Logger.info("MatrixBridge: access token refreshed");
    return { accessToken: r.access_token, refreshToken: r.refresh_token || refreshToken, expiry: expiryMs ? new Date(expiryMs) : undefined };
  }
  // With this error of its own, the library stops trying.
  function _refusedHere() {
    const why = new Error("MatrixBridge: this session has ended — its renewal is not asked of the server");
    const E = (typeof matrixcs !== "undefined" && matrixcs && typeof matrixcs.TokenRefreshLogoutError === "function") ? matrixcs.TokenRefreshLogoutError : null;
    return E ? new E(why) : why;
  }
  async function _newerSavedPair(c, refusedRefresh) {
    let s = null;
    try { s = await _readSessionBlob(_sessionKeyFor(c.getUserId())); } catch (e) { s = null; }
    if (!s || !s.refreshToken || s.userId !== c.getUserId() || s.deviceId !== c.getDeviceId()) return null;
    return (s.refreshToken !== refusedRefresh) ? s : null;
  }

  // --- Block-052  Come back with a saved sign-in
  async function hasSession() {
    return (await _loadSession()) !== null;
  }

  async function restoreSession() {
    // "Add account" was chosen: show the sign-in screen once.
    if (_takeAdding()) { Logger.info("MatrixBridge: adding an account — no session restored; the login screen"); return false; }
    const session = await _loadSession();
    if (!session) return false;
    try {
      const _newClient = matrixcs.createClient({
        baseUrl: session.homeserver,
        accessToken: session.accessToken,
        refreshToken: session.refreshToken,
        tokenRefreshFunction: _tokenRefreshFunction,
        userId: session.userId,
        deviceId: session.deviceId,
        cryptoCallbacks: { getSecretStorageKey: _getSecretStorageKey },
        fetchFn: _countedFetch,
      });
      _setC(_newClient);
      _watchClient(_newClient);
      Logger.info("MatrixBridge: restored session as " + session.userId);
      return session;
    } catch (e) {
      Logger.warn("MatrixBridge: session restore failed — " + e.message);
      _clearSession(session.userId);
      return false;
    }
  }

  // --- Block-053  Sign in and out
  // With a password, or on the page of the homeserver (SSO). There we never see the password.
  // Lessons:  Lesson-040  The account in use belongs to all tabs, not to this one
  async function login(homeserver, username, password) {
    if (_loginInProgress) throw new Error("MatrixBridge: login already in progress");
    _loginInProgress = true;
    try {
      const temp = matrixcs.createClient({ baseUrl: homeserver });
      const response = await temp.login("m.login.password", { user: username, password, refresh_token: true });
      temp.stopClient();
      _loginPassword = password;
      const _newClient = matrixcs.createClient({
        baseUrl: homeserver,
        accessToken: response.access_token,
        refreshToken: response.refresh_token,
        tokenRefreshFunction: _tokenRefreshFunction,
        userId: response.user_id,
        deviceId: response.device_id,
        cryptoCallbacks: { getSecretStorageKey: _getSecretStorageKey },
        fetchFn: _countedFetch,
      });
      _setC(_newClient);
      _watchClient(_newClient);
      await _saveSession(homeserver, response.user_id, response.access_token, response.device_id,
                   response.refresh_token, response.expires_in_ms ? Date.now() + response.expires_in_ms : undefined);
      Logger.info("MatrixBridge: logged in as " + response.user_id);
      return response;
    } finally {
      _loginInProgress = false;
    }
  }

  const SSO_PENDING_KEY = "ddjp_sso_pending";

  function _appRedirectUrl() {
    return window.location.origin + window.location.pathname;
  }

  async function getLoginFlows(homeserver) {
    const temp = matrixcs.createClient({ baseUrl: homeserver });
    let flows = [];
    try {
      const r = await temp.loginFlows();
      flows = (r && r.flows) || [];
    } finally {
      if (temp.stopClient) temp.stopClient();
    }
    const sso = flows.find((f) => f && f.type === "m.login.sso");
    return {
      password: flows.some((f) => f && f.type === "m.login.password"),
      sso: !!sso,
      idps: (sso && sso.identity_providers) || [],
    };
  }

  async function startSsoLogin(homeserver, idpId) {
    const temp = matrixcs.createClient({ baseUrl: homeserver });
    const url = temp.getSsoLoginUrl(_appRedirectUrl(), "sso", idpId);
    if (temp.stopClient) temp.stopClient();
    try { localStorage.setItem(SSO_PENDING_KEY, JSON.stringify({ homeserver })); } catch (e) {}
    window.location.assign(url);
  }

  function _pendingSsoToken() {
    try { return new URLSearchParams(window.location.search).get("loginToken") || null; }
    catch (e) { return null; }
  }

  // A token in the address only counts when this browser started that sign-in. An old address can come back with a
  // used token, and that may not hide a good saved sign-in.
  function hasPendingSsoLogin() {
    if (_pendingSsoToken() === null) return false;
    if (_ssoPendingHomeserver()) return true;
    _cleanSsoUrl();
    Logger.info("MatrixBridge: a used sign-in token in the address, with no SSO started — dropped; the saved sign-in goes on");
    return false;
  }
  function _ssoPendingHomeserver() {
    let pending = null;
    try { pending = JSON.parse(localStorage.getItem(SSO_PENDING_KEY) || "null"); } catch (e) { pending = null; }
    return (pending && pending.homeserver) || null;
  }

  function _cleanSsoUrl() {
    try {
      const u = new URL(window.location.href);
      u.searchParams.delete("loginToken");
      window.history.replaceState({}, document.title, u.pathname + u.search + u.hash);
    } catch (e) {}
  }

  async function completeSsoLogin() {
    const token = _pendingSsoToken();
    if (!token) return false;
    _cleanSsoUrl();   // before we use it, so a reload cannot use it twice
    const homeserver = _ssoPendingHomeserver();
    if (!homeserver) {
      _cleanSsoUrl();
      throw new Error("Could not complete SSO login (no pending homeserver). Please log in again.");
    }
    if (_loginInProgress) throw new Error("MatrixBridge: login already in progress");
    _loginInProgress = true;
    try {
      const temp = matrixcs.createClient({ baseUrl: homeserver });
      const response = await temp.login("m.login.token", { token, refresh_token: true });
      if (temp.stopClient) temp.stopClient();
      const _newClient = matrixcs.createClient({
        baseUrl: homeserver,
        accessToken: response.access_token,
        refreshToken: response.refresh_token,
        tokenRefreshFunction: _tokenRefreshFunction,
        userId: response.user_id,
        deviceId: response.device_id,
        cryptoCallbacks: { getSecretStorageKey: _getSecretStorageKey },
        fetchFn: _countedFetch,
      });
      _setC(_newClient);
      _watchClient(_newClient);
      await _saveSession(homeserver, response.user_id, response.access_token, response.device_id,
                   response.refresh_token, response.expires_in_ms ? Date.now() + response.expires_in_ms : undefined);
      Logger.info("MatrixBridge: logged in via SSO as " + response.user_id);
      return response;
    } finally {
      _loginInProgress = false;
      try { localStorage.removeItem(SSO_PENDING_KEY); } catch (e) {}
      _cleanSsoUrl();
    }
  }

  async function logout() {
    const uid = _c() ? _c().getUserId() : _getActive();
    _stopCryptoRetry();
    try {
      if (_c()) await _c().logout();
    } catch (e) {}
    try { if (_c() && _c().stopClient) _c().stopClient(); } catch (e) {}
    _releaseStore();
    _clearSession(uid);
    try { localStorage.removeItem(SSO_PENDING_KEY); } catch (e) {}
    // A private chat belongs to a person, so it ends with the account, not with the room.
    clearDMScope();
    _setC(null);
    _ssKey = null;
    _loginPassword = null;
    _pendingNewKey = null;
    Logger.info("MatrixBridge: logged out");
  }

  // --- Block-054  Which rooms are private chats
  // This list stays apart from the channels of the open room. Those make the room what it is: a private chat in there
  // would be counted as part of the room. Changing rooms does not touch it.
  // Rules:    Rule-001  A conversation is a person, not a room
  let _dmScope = null;

  function setDMScope(ids) {
    const s = Object.create(null);
    let n = 0;
    if (ids) {
      for (const id of ids) {
        if (id && typeof id === "string" && !s[id]) { s[id] = 1; n++; }
      }
    }
    _dmScope = n ? s : null;   // replaces the list, never adds to it
    return n;
  }
  function addDMScope(roomId) {
    if (!roomId || typeof roomId !== "string") return false;
    if (!_dmScope) _dmScope = Object.create(null);
    if (_dmScope[roomId]) return false;
    _dmScope[roomId] = 1;
    return true;
  }
  function clearDMScope() { _dmScope = null; }
  function inDMScope(roomId) {
    return !!(_dmScope && roomId && _dmScope[roomId]);
  }

  // The list of private chats that Matrix itself keeps (m.direct). Element uses the same one.
  function _directMap() {
    try {
      const ev = _c() && _c().getAccountData && _c().getAccountData("m.direct");
      const c = ev && ev.getContent ? ev.getContent() : null;
      return (c && typeof c === "object") ? c : {};
    } catch (e) { return {}; }
  }

  function _memberIs(room, userId) {
    try { const m = B1MatrixBridge.memberIn(room, userId, "direct messages"); return m ? (m.membership || null) : null; }
    catch (e) { return null; }
  }
  function _lastActive(room) {
    try { return room.getLastActiveTimestamp ? (Number(room.getLastActiveTimestamp()) || 0) : 0; } catch (e) { return 0; }
  }
  // The mark is in the invite, and joining replaces that. So look in the content from before too.
  function _flaggedDirect(room, userId) {
    try {
      const ev = B1MatrixBridge.memberEventIn(room, userId, "direct messages");
      if (!ev) return false;
      const c = ev.getContent ? ev.getContent() : null;
      if (c && c.is_direct) return true;
      const prev = ev.getPrevContent ? ev.getPrevContent() : null;
      if (prev && prev.is_direct) return true;
      const un = ev.getUnsigned ? ev.getUnsigned() : null;
      return !!(un && un.prev_content && un.prev_content.is_direct);
    } catch (e) { return false; }
  }
  function _othersIn(room, me) {
    try {
      const all = B1MatrixBridge.membersOf(room, "all", "direct messages") || [];
      const out = [];
      for (const m of all) {
        if (m && m.userId && m.userId !== me && out.indexOf(m.userId) < 0) out.push(m.userId);
        if (out.length > 1) break;   // two others is enough to know
      }
      return out;
    } catch (e) { return []; }
  }
  function _dmCandidates() {
    const out = [];
    if (!_c()) return out;
    const me = B1MatrixBridge.getUserId();
    const map = _directMap(), listedFor = {};
    for (const u in map) for (const id of (Array.isArray(map[u]) ? map[u] : [])) if (id && !listedFor[id]) listedFor[id] = u;
    let rooms = [];
    try { rooms = _c().getRooms() || []; } catch (e) { rooms = []; }
    for (const room of rooms) {
      if (!room || !room.roomId) continue;
      let mine = "join";
      try { mine = room.getMyMembership ? room.getMyMembership() : "join"; } catch (e) { mine = null; }
      if (mine !== "join") continue;
      // First the number of people, that is quick. Walking through every member of every room froze the screen.
      let count = -1;
      try {
        if (room.getJoinedMemberCount) {
          count = (Number(room.getJoinedMemberCount()) || 0) + (room.getInvitedMemberCount ? (Number(room.getInvitedMemberCount()) || 0) : 0);
        }
      } catch (e) { count = -1; }
      if (count > 2) continue;
      // Asks for the members when they are not loaded. Then we look again when they are here.
      const held = B1MatrixBridge.membersReady(room);
      const others = held ? _othersIn(room, me) : [];
      let peer = listedFor[room.roomId] || null;
      if (others.length > 1) continue;
      if (!peer) {
        if (!held) continue;
        if (others.length !== 1) continue;
        if (!_flaggedDirect(room, me) && !_flaggedDirect(room, others[0])) continue;
        peer = others[0];
      }
      out.push({ roomId: room.roomId, ref: room.roomId, userId: peer, other: held ? _memberIs(room, peer) : null, lastTs: _lastActive(room), listed: !!listedFor[room.roomId] });
    }
    return out;
  }

  function dmRoomIds() {
    const map = _directMap();
    const out = [];
    for (const user in map) {
      const list = map[user];
      if (!Array.isArray(list)) continue;
      for (const id of list) if (id && out.indexOf(id) < 0) out.push(id);
    }
    for (const c of _dmCandidates()) if (out.indexOf(c.roomId) < 0) out.push(c.roomId);
    return out;
  }
  function dmRoomsWith(userId) { return userId ? _dmCandidates().filter((c) => c.userId === userId) : []; }
  function dmPeerOf(roomId) {
    const c = _dmCandidates().find((x) => x.roomId === roomId);
    if (c) return c.userId;
    const map = _directMap();
    for (const u in map) if (Array.isArray(map[u]) && map[u].indexOf(roomId) >= 0) return u;
    return null;
  }

  function oneToOnePeer(roomId) {
    if (!_c() || !roomId) return { peer: null, reason: "not-loaded" };
    let room = null;
    try { room = _c().getRoom(roomId); } catch (e) { room = null; }
    // After the first sync, a room that we do not know is a room that we left. "Not loaded yet" would never end.
    if (!room) {
      let synced = false;
      try { synced = !!(B1MatrixBridge.isSynced && B1MatrixBridge.isSynced()); } catch (e) { synced = false; }
      return { peer: null, reason: synced ? "gone" : "not-loaded" };
    }
    let mine = "join";
    try { mine = room.getMyMembership ? room.getMyMembership() : "join"; } catch (e) { mine = null; }
    if (mine !== "join") return { peer: null, reason: "left" };
    let count = -1;
    try { if (room.getJoinedMemberCount) count = (Number(room.getJoinedMemberCount()) || 0) + (room.getInvitedMemberCount ? (Number(room.getInvitedMemberCount()) || 0) : 0); } catch (e) { count = -1; }
    if (count > 2) return { peer: null, reason: "group" };
    if (!B1MatrixBridge.membersReady(room)) return { peer: null, reason: "not-loaded" };
    const others = _othersIn(room, B1MatrixBridge.getUserId());
    if (others.length > 1) return { peer: null, reason: "group" };
    if (others.length !== 1) return { peer: null, reason: "alone" };
    return { peer: others[0], reason: null };
  }
  function recordDirect(userId, roomId) { return (userId && roomId && _c()) ? _rememberDirect(userId, roomId) : Promise.resolve(); }

  // The newest room where the other person is, else one they are invited to, else one we cannot tell about. Never one
  // they left: nobody would read it.
  function pickDMRoom(rooms) {
    const rank = (r) => (r.other === "join" ? 3 : r.other === "invite" ? 2 : r.other == null ? 1 : 0);
    const usable = (rooms || []).filter((r) => r && r.roomId && rank(r) > 0);
    usable.sort((a, b) => (rank(b) - rank(a)) || ((b.lastTs || 0) - (a.lastTs || 0)) || (a.roomId < b.roomId ? -1 : 1));
    return usable.length ? usable[0].roomId : null;
  }

  async function repairDirect() {
    const missing = _dmCandidates().filter((c) => !c.listed && c.userId);
    if (!missing.length || !_c()) return 0;
    // Read again just before saving, on a copy, and only add. Two apps can write this list, and the last one wins.
    const map = JSON.parse(JSON.stringify(_directMap() || {}));
    let added = 0;
    for (const c of missing) {
      const list = Array.isArray(map[c.userId]) ? map[c.userId] : [];
      if (list.indexOf(c.roomId) < 0) { list.push(c.roomId); map[c.userId] = list; added++; }
    }
    if (!added) return 0;
    try { await B1MatrixBridge.sendThrough("actions", () => _c().setAccountData("m.direct", map)); }
    catch (e) { Logger.warn("MatrixBridge: could not repair m.direct — " + (e && e.message)); return 0; }
    return added;
  }

  // --- Block-055  What an invite is
  // The answer (verdict): "room" goes to the lobby, "channel" belongs to a DDJP room, "other" goes to the private
  // chats,
  // "unreadable" is never accepted.
  // Rules:    Rule-065  Only classifyInvite says what an invite is
  function _createOfId(roomId) {
    try {
      const ev = roomId ? B1MatrixBridge.roomStateEvent(roomId, "m.room.create", "") : null;
      if (!ev || typeof ev.getContent !== "function") return null;
      return { content: ev.getContent() || {}, sender: (typeof ev.getSender === "function") ? ev.getSender() : null };
    } catch (e) { return null; }
  }
  function _createOf(room) { return _createOfId(room && room.roomId); }
  function _modeOf(content) { const m = content && content.ddjp_mode; return (typeof m === "string" && m) ? m : null; }
  function _planHas(mode, kind) {
    try { const p = (typeof Backends !== "undefined" && Backends.planFor) ? Backends.planFor(mode) : null; return !!(p && p.some((c) => c && c.key === kind)); }
    catch (e) { return false; }
  }
  function _membershipOfId(roomId) { const m = B1MatrixBridge.myMembershipIn(roomId); return m === undefined ? null : m; }
  function _ddjpRooms() {
    const joined = Object.create(null), invited = Object.create(null);
    let rooms = [];
    try { rooms = B1MatrixBridge.roomIds() || []; } catch (e) { rooms = []; }
    for (const id of rooms) {
      if (!id) continue;
      const cr = _createOfId(id);
      if (!cr || cr.content.type !== "m.space" || !_modeOf(cr.content)) continue;
      const ms = _membershipOfId(id);
      if (ms === "join") {
        let ids = [];
        try { ids = B1MatrixBridge.spaceChildIds(id) || []; } catch (e) { ids = []; }
        joined[id] = { creator: cr.sender, mode: _modeOf(cr.content), lists: new Set(ids) };
      } else if (ms === "invite") invited[id] = { creator: cr.sender, mode: _modeOf(cr.content) };
    }
    return { joined: joined, invited: invited };
  }
  const _summaries = Object.create(null);
  function _server(id) { const i = (typeof id === "string") ? id.indexOf(":") : -1; return i > 0 ? id.slice(i + 1) : null; }
  function requestInviteSummary(roomId, inviter) {
    if (!roomId || _summaries[roomId]) return Promise.resolve(_summaries[roomId] || null);
    const c = _c();
    if (!c || typeof c.getRoomSummary !== "function") { _summaries[roomId] = { state: "unavailable", why: "no room summary in this library" }; return Promise.resolve(_summaries[roomId]); }
    _summaries[roomId] = { state: "pending" };
    const via = [_server(roomId), _server(inviter)].filter((x, i, a) => x && a.indexOf(x) === i);
    return Promise.resolve().then(() => c.getRoomSummary(roomId, via)).then((s) => {
      const n = s && (typeof s.num_joined_members === "number" ? s.num_joined_members : null);
      _summaries[roomId] = (typeof n === "number") ? { state: "ok", joined: n } : { state: "unavailable", why: "the summary carries no member count" };
      return _summaries[roomId];
    }, (e) => {
      _summaries[roomId] = { state: "unavailable", why: (e && (e.errcode || e.message)) || "refused" };
      return _summaries[roomId];
    });
  }
  function _classifyRoom(room, mine, me) {
    const out = { roomId: room.roomId, ref: room.roomId, name: room.name || null, from: null, ts: 0, direct: false,
      verdict: null, room: null, kind: null, mode: null, verified: false, waitsUnder: null, why: null, create: null,
      people: { joined: 0, invited: 0 }, summary: null, warn: null };
    try {
      const ev = B1MatrixBridge.memberEventIn(room, me, "an invite's preview");
      const c = ev && ev.getContent ? ev.getContent() : null;
      out.direct = !!(c && c.is_direct);
      out.from = (ev && ev.getSender) ? (ev.getSender() || null) : null;
      out.ts = (ev && ev.getTs) ? (Number(ev.getTs()) || 0) : 0;
    } catch (e) {}
    try { out.people.joined = Number(room.getJoinedMemberCount ? room.getJoinedMemberCount() : 0) || 0; } catch (e) { out.people.joined = 0; }
    try { out.people.invited = Number(room.getInvitedMemberCount ? room.getInvitedMemberCount() : 0) || 0; } catch (e) { out.people.invited = 0; }
    const cr = _createOf(room);
    if (!cr) { out.verdict = "unreadable"; out.why = "no creation record in the preview"; return out; }
    const cc = cr.content;
    out.create = { type: cc.type || null, ddjp_mode: _modeOf(cc), ddjp_room: (typeof cc.ddjp_room === "string") ? cc.ddjp_room : null,
      ddjp_kind: (typeof cc.ddjp_kind === "string") ? cc.ddjp_kind : null, sender: cr.sender };
    if (cc.type === "m.space" && _modeOf(cc)) { out.verdict = "room"; out.mode = _modeOf(cc); return out; }
    const marked = Object.prototype.hasOwnProperty.call(cc, "ddjp_room") || Object.prototype.hasOwnProperty.call(cc, "ddjp_kind");
    const listedBy = Object.keys(mine.joined).filter((sid) => mine.joined[sid].lists.has(room.roomId));
    if (!marked && !listedBy.length) {
      out.verdict = "other";
      const s = _summaries[room.roomId] || null;
      out.summary = s;
      // The number of people only gives the warning. It never decides what the invite is.
      const othersJoined = Math.max(0, out.people.joined - 1), othersInvited = Math.max(0, out.people.invited - 1);
      if (s && s.state === "ok" && s.joined > 1) out.warn = "group";
      else if (othersJoined > 0 || othersInvited > 0) out.warn = "group";
      else if (s && s.state === "ok") out.warn = "two";
      else out.warn = "unknown";
      return out;
    }
    out.verdict = "channel";
    if (!marked) { out.room = listedBy[0]; out.why = "carries no mark (made before marks)"; return out; }
    const sid = out.create.ddjp_room, kind = out.create.ddjp_kind;
    out.room = sid; out.kind = kind;
    if (!sid || !kind) { out.why = "its mark is incomplete"; return out; }
    // Anyone can make a room that says it belongs to yours. It is only real when you are in that room, the room lists it
    // with this kind, and the same person made both.
    const j = mine.joined[sid];
    if (j) {
      if (!_planHas(j.mode, kind)) { out.why = "its mark names a kind its room does not have"; return out; }
      if (!j.lists.has(room.roomId)) { out.why = "your room does not list it"; return out; }
      if (!cr.sender || cr.sender !== j.creator) { out.why = "made by someone other than the room's creator"; return out; }
      out.verified = true; return out;
    }
    const inv = mine.invited[sid];
    if (inv) {
      if (!cr.sender || cr.sender !== inv.creator) { out.why = "made by someone other than the room's creator"; return out; }
      if (!_planHas(inv.mode, kind)) { out.why = "its mark names a kind its room does not have"; return out; }
      out.waitsUnder = sid; out.why = "its room is an invitation you have not answered"; return out;
    }
    out.why = "names a room you are not in"; return out;
  }
  function invites() {
    const c = _c();
    if (!c) return [];
    const me = B1MatrixBridge.getUserId();
    let rooms = [];
    try { rooms = c.getRooms() || []; } catch (e) { return []; }
    const mine = _ddjpRooms(), out = [];
    for (const r of rooms) {
      if (!r || !r.roomId || _membershipOfId(r.roomId) !== "invite") continue;
      try { out.push(_classifyRoom(r, mine, me)); } catch (e) {}
    }
    return out;
  }
  function classifyInvite(roomId) {
    const c = _c();
    if (!c || !roomId) return null;
    let r = null;
    try { r = c.getRoom(roomId); } catch (e) { r = null; }
    if (!r || _membershipOfId(r.roomId) !== "invite") return null;
    return _classifyRoom(r, _ddjpRooms(), B1MatrixBridge.getUserId());
  }

  // --- Block-056  Accept, decline and start private chats
  // Rules:    Rule-065  Only classifyInvite says what an invite is
  //           Rule-001  A conversation is a person, not a room
  //           Rule-064  Join and leave one room at a time
  async function acceptDMInvite(roomId) {
    if (!_c() || !roomId) throw new Error("acceptDMInvite: no room");
    const v = classifyInvite(roomId);
    if (!v) throw new Error("acceptDMInvite: no pending invite to " + roomId);
    if (v.verdict !== "other") throw new Error("acceptDMInvite: not a DM-panel invite (" + v.verdict + (v.why ? ": " + v.why : "") + ")");
    // Read this before joining. After it, your own join is what you would read.
    const from = v.from, direct = v.direct;
    await B1MatrixBridge.inTurn("accepting a chat invite", { key: roomId }, (t) => B1MatrixBridge.sendMembership("join", roomId, t));
    const seen = await B1MatrixBridge.waitForJoinedCount(roomId);
    if (seen.state === "group") return { roomId: roomId, recorded: false, group: true, people: seen.count, userId: from };
    if (!from) {
      Logger.warn("MatrixBridge: joined " + roomId + " but could not identify the inviter — m.direct not updated");
      return { roomId: roomId, recorded: false };
    }
    if (seen.state === "one-to-one" || direct) { await _rememberDirect(from, roomId); return { roomId: roomId, recorded: true, userId: from, unsure: seen.state !== "one-to-one" }; }
    return { roomId: roomId, recorded: false, unknown: true, userId: from };
  }

  // Nothing to take out of the list of Matrix: only accepting puts a chat in it.
  async function declineDMInvite(roomId) {
    if (!_c() || !roomId) throw new Error("declineDMInvite: no room");
    await B1MatrixBridge.inTurn("refusing a chat invite", { key: roomId }, (t) => B1MatrixBridge.sendMembership("leave", roomId, t));
    return roomId;
  }

  function findDMRoom(userId) {
    if (!userId || !_c()) return null;
    return pickDMRoom(dmRoomsWith(userId));
  }

  async function _rememberDirect(userId, roomId) {
    const map = _directMap();
    const list = Array.isArray(map[userId]) ? map[userId].slice() : [];
    if (list.indexOf(roomId) < 0) list.push(roomId);
    map[userId] = list;
    try { await B1MatrixBridge.sendThrough("actions", () => _c().setAccountData("m.direct", map)); }
    catch (e) { Logger.warn("MatrixBridge: could not record m.direct — " + (e && e.message)); }
  }

  // Made here, and this tab does not know it yet: { my account and the other person: the chat }. Asked again meanwhile? Then it is this one, never a second.
  const _onItsWay = Object.create(null);
  async function createDM(userId) {
    if (!_c()) throw new Error("MatrixBridge: not logged in");
    if (!userId) throw new Error("MatrixBridge: createDM needs a user id");
    const key = B1MatrixBridge.getUserId() + " " + userId;
    // Known by now, and still a new one is asked for? Then that one is over, because the other person left it.
    if (_onItsWay[key] && B1MatrixBridge.myMembershipIn(_onItsWay[key]) !== null) delete _onItsWay[key];
    const roomId = _onItsWay[key] || (_onItsWay[key] = await _makeDM(userId));
    if (await B1MatrixBridge.readyForText(roomId)) delete _onItsWay[key];
    else Logger.warn("MatrixBridge: a new private chat was made, but this tab does not know it yet — nothing can be written in it until it does");
    return roomId;
  }
  async function _makeDM(userId) {
    // Encrypted from the first moment, so the room never exists half ready.
    const res = await B1MatrixBridge.sendThrough("build", () => _c().createRoom({
      preset: "trusted_private_chat",
      is_direct: true,
      invite: [userId],
      initial_state: [
        { type: "m.room.encryption", state_key: "", content: { algorithm: "m.megolm.v1.aes-sha2" } },
        { type: "m.room.guest_access", state_key: "", content: { guest_access: "forbidden" } },
        { type: "m.room.history_visibility", state_key: "", content: { history_visibility: "invited" } },
      ],
    }), { paced: true });
    const roomId = res && res.room_id;
    if (!roomId) throw new Error("MatrixBridge: createDM returned no room id");
    B1MatrixBridge.expectSecret(roomId);
    await _rememberDirect(userId, roomId);
    return roomId;
  }

  // --- Block-057  Profile pictures
  // A picture comes from the person's member record in a room you share. Only for someone in no such room we ask the
  // server for the profile.
  const AVATAR_SIZE = 96;
  const _avatarCache = {};
  const _avatarMxc = {};
  const _avatarFrom = {};   // "member" or "profile"
  const _avatarGen = {};   // number of the newest load: an older one that answers late is thrown away
  const _avatarListeners = [];
  function onAvatarChange(fn)  { if (fn && !_avatarListeners.includes(fn)) _avatarListeners.push(fn); }
  function offAvatarChange(fn) { const i = _avatarListeners.indexOf(fn); if (i >= 0) _avatarListeners.splice(i, 1); }
  function _fireAvatarChange(userId) {
    for (const fn of _avatarListeners) { try { fn(userId); } catch (e) {} }
  }

  function _parseMxc(mxc) {
    if (typeof mxc !== "string" || mxc.indexOf("mxc://") !== 0) return null;
    const rest = mxc.slice("mxc://".length);
    const slash = rest.indexOf("/");
    if (slash < 0) return null;
    return { server: rest.slice(0, slash), mediaId: rest.slice(slash + 1) };
  }

  function getAvatarUrl(userId) {
    if (!userId || !_c()) return null;
    if (userId in _avatarCache) return _avatarCache[userId];
    _avatarCache[userId] = null;   // so it is not loaded twice
    _loadAvatar(userId);
    return null;
  }

  function _memberPicture(userId) {
    const c = _c();
    if (!c || !userId || typeof c.getRooms !== "function") return null;
    let rooms = [];
    try { rooms = c.getRooms() || []; } catch (e) { rooms = []; }
    const me = B1MatrixBridge.getUserId ? B1MatrixBridge.getUserId() : null;
    const open = (r) => { try { return !!(r && B1MatrixBridge.inScope && B1MatrixBridge.inScope(r.roomId)); } catch (e) { return false; } };
    for (const room of rooms.filter(open).concat(rooms.filter((r) => !open(r)))) {
      let mine = null;
      try { mine = (room && room.getMyMembership) ? room.getMyMembership() : null; } catch (e) { mine = null; }
      if (mine !== "join") continue;
      // Never let a picture load the members of a room.
      if (userId !== me && !B1MatrixBridge.membersHeld(room)) continue;
      const ev = B1MatrixBridge.memberEventIn(room, userId, "a person's picture");
      let content = null;
      try { content = (ev && typeof ev.getContent === "function") ? (ev.getContent() || {}) : null; } catch (e) { content = null; }
      if (!content || content.membership !== "join") continue;
      return { mxc: (typeof content.avatar_url === "string" && content.avatar_url) ? content.avatar_url : null, roomId: room.roomId };
    }
    return null;
  }

  async function _loadAvatar(userId, mxcHint) {
    const gen = (_avatarGen[userId] = (_avatarGen[userId] || 0) + 1);
    let mxc = mxcHint || null, from = mxcHint ? "member" : null;
    if (!mxcHint) {
      const m = _memberPicture(userId);
      if (m) { mxc = m.mxc; from = "member"; }
      else {
        try {
          const profile = await _c().getProfileInfo(userId);
          mxc = (profile && profile.avatar_url) || null;
        } catch (e) {
          Logger.debug("Avatar: getProfileInfo failed for " + userId + ": " + e.message);
        }
        from = "profile";
        if (gen !== _avatarGen[userId]) return;
      }
    }
    _avatarMxc[userId] = mxc;
    _avatarFrom[userId] = from;
    if (!mxc) {
      if (_avatarCache[userId]) _setAvatar(userId, null);
      else _avatarCache[userId] = null;
      return;
    }

    const parts = _parseMxc(mxc);
    const base = _c().baseUrl || (_c().getHomeserverUrl ? _c().getHomeserverUrl() : null);
    const token = _c().getAccessToken ? _c().getAccessToken() : null;

    // An img tag cannot send the sign-in, so we fetch the picture and give a local address.
    if (parts && base && token) {
      const authUrl = base.replace(/\/$/, "") +
        "/_matrix/client/v1/media/thumbnail/" + encodeURIComponent(parts.server) +
        "/" + encodeURIComponent(parts.mediaId) +
        "?width=" + AVATAR_SIZE + "&height=" + AVATAR_SIZE + "&method=crop";
      try {
        const res = await _countedFetch(authUrl, { headers: { Authorization: "Bearer " + token } });
        if (res.ok) {
          const blob = await res.blob();
          if (gen !== _avatarGen[userId]) return;
          _setAvatar(userId, URL.createObjectURL(blob));
          return;
        }
        Logger.debug("Avatar: authed media " + res.status + " for " + userId);
      } catch (e) {
        Logger.debug("Avatar: authed media fetch failed for " + userId + ": " + e.message);
      }
    }

    // For older homeservers. If this fails too, the screen shows the first letters.
    try {
      const legacy = _c().mxcUrlToHttp(mxc, AVATAR_SIZE, AVATAR_SIZE, "crop");
      if (gen !== _avatarGen[userId]) return;
      if (legacy) { _setAvatar(userId, legacy); return; }
    } catch (e) {
      Logger.debug("Avatar: legacy mxcUrlToHttp failed for " + userId + ": " + e.message);
    }
  }

  function _setAvatar(userId, url) {
    const prev = _avatarCache[userId];
    if (prev && typeof prev === "string" && prev.indexOf("blob:") === 0 && prev !== url) {
      // Let go of the old local picture, or memory fills up.
      try { URL.revokeObjectURL(prev); } catch (e) {}
    }
    _avatarCache[userId] = url;
    _fireAvatarChange(userId);
  }

  function _refetchAvatar(userId, mxc) {
    if (!userId) return;
    if (mxc && _avatarMxc[userId] === mxc) return;
    _avatarMxc[userId] = mxc || null;
    delete _avatarCache[userId];
    _loadAvatar(userId, mxc || null);
  }

  const AVATAR_MAX_BYTES = 8 * 1024 * 1024;
  // This changes the picture of the whole Matrix account, in every room and app.
  async function uploadAvatar(file) {
    if (!_c()) return { ok: false, reason: "not connected" };
    if (!file) return { ok: false, reason: "no file selected" };
    if (!file.type || file.type.indexOf("image/") !== 0) {
      return { ok: false, reason: "please choose an image file" };
    }
    if (file.size > AVATAR_MAX_BYTES) {
      return { ok: false, reason: "image is too large (max " + (AVATAR_MAX_BYTES / 1024 / 1024) + "MB)" };
    }
    let mxc = null;
    try {
      const res = await _c().uploadContent(file, { type: file.type, name: file.name || "avatar" });
      mxc = (res && res.content_uri) ? res.content_uri : (typeof res === "string" ? res : null);
    } catch (e) {
      const rl = e && (e.errcode === "M_LIMIT_EXCEEDED" || e.httpStatus === 429);
      if (rl) return { ok: false, reason: "rate limited — wait a moment and try again" };
      const tooBig = e && (e.errcode === "M_TOO_LARGE" || e.httpStatus === 413);
      if (tooBig) return { ok: false, reason: "the server rejected the image as too large" };
      Logger.warn("MatrixBridge: avatar upload failed: " + (e && e.message));
      return { ok: false, reason: "upload failed — check your connection and try again" };
    }
    if (!mxc) return { ok: false, reason: "upload did not return a media URL" };
    try {
      await _c().setAvatarUrl(mxc);
    } catch (e) {
      Logger.warn("MatrixBridge: setAvatarUrl failed: " + (e && e.message));
      return { ok: false, reason: "the picture uploaded but updating your profile failed" };
    }
    const me = B1MatrixBridge.getUserId();
    if (me) { _refetchAvatar(me, mxc); }
    Logger.info("MatrixBridge: avatar updated");
    return { ok: true };
  }

  function _onMemberPicture(event, member) {
    const userId = member && member.userId;
    if (!userId || !event || typeof event.getContent !== "function") return;
    let content = {}, prev = {};
    try { content = event.getContent() || {}; } catch (e) { content = {}; }
    if (content.membership !== "join") return;
    if (!(userId in _avatarCache)) return;
    const mxc = (typeof content.avatar_url === "string" && content.avatar_url) ? content.avatar_url : null;
    // Someone can have another picture in another room. Only swap when this room really changed it, or it jumps back
    // and forth.
    if (_avatarFrom[userId] && _avatarMxc[userId] === mxc) return;
    try { prev = (typeof event.getPrevContent === "function" && event.getPrevContent()) || {}; } catch (e) { prev = {}; }
    const was = (typeof prev.avatar_url === "string" && prev.avatar_url) ? prev.avatar_url : null;
    if (_avatarFrom[userId] === "member" && was === mxc) return;
    if (mxc) { _refetchAvatar(userId, mxc); return; }
    _avatarGen[userId] = (_avatarGen[userId] || 0) + 1;
    _avatarMxc[userId] = null;
    _avatarFrom[userId] = "member";
    _setAvatar(userId, null);
  }

  function _watchAvatarChanges() {
    if (!_c()) return;
    _c().on("RoomMember.membership", (event, member) => {
      if (member && member.membership === "join") {
        const mxc = member.getMxcAvatarUrl ? member.getMxcAvatarUrl() : null;
        _refetchAvatar(member.userId, mxc);
      }
    });
    // Only this event tells that a picture changed. The library has names that look better, but they stay silent.
    _c().on("RoomState.members", (event, state, member) => { _onMemberPicture(event, member); });
  }

  // --- Block-058  Start secure chat and keep trying
  // The first try is made before the sync. When it fails, the app goes on without secure chat, and this tries again by
  // itself in every tab. The rest of the app only hears: trying, back, or needs me.
  async function _getSecretStorageKey({ keys }) {
    if (!_ssKey) return null;
    const keyId = Object.keys(keys)[0];
    return [keyId, _ssKey];
  }

  // The first keys of an account are often free. So first ask without the password: after a reload or SSO we do not have it.
  async function _authUploadDeviceSigningKeys(makeRequest) {
    let asks = null;
    try { await makeRequest(null); return; } catch (e) {
      if (!e || e.httpStatus !== 401 || !e.data || !e.data.flows) throw e;
      asks = e.data;
    }
    if (!_loginPassword) throw new Error(PASSWORD_FIRST);
    await makeRequest({
      type: "m.login.password",
      identifier: { type: "m.id.user", user: _c().getUserId() },
      password: _loginPassword,
      session: asks.session,
    });
  }

  let _cryptoLoop = null;
  let _ending = false;   // the session is ending: nothing may start again
  let _endOwed = false;   // the end came while the client was starting; the rest waits for that

  const TEST_SWITCH = "ddjp_test_secure_chat_fail";
  // For testing by hand: put a number in this tab, and secure chat fails that many times. Read it nowhere else.
  function _testSwitchFails() {
    const st = _tabStore();
    let n = 0;
    try { n = st ? parseInt(st.getItem(TEST_SWITCH), 10) : 0; } catch (e) { n = 0; }
    if (!(n > 0)) return false;
    try { st.setItem(TEST_SWITCH, String(n - 1)); } catch (e) {}
    return true;
  }

  function _report(kind, state, detail) {
    if (typeof SharedWords === "undefined") { Logger.error("MatrixBridge: the shared words (core/sharedwords.js) are not loaded — no report for " + kind); return; }
    try { B1MatrixBridge._tellReport(SharedWords.report(kind, state, detail)); } catch (e) { Logger.warn("MatrixBridge: a report failed — " + (e && e.message)); }
  }

  // reason is in our own words and may be shown. why has the words of the library, and only goes to our log.
  let _trying = null;      // the try that is busy now, so that the end of a session can wait for it
  function _cryptoTry() {
    const one = _cryptoTryNow().finally(() => { if (_trying === one) _trying = null; });
    _trying = one;
    return one;
  }
  async function _cryptoTryNow() {
    const c = _c();
    if (!c) return { ok: false, reason: "not signed in", why: "no client" };
    if (_testSwitchFails()) { const t = "the test switch is on (" + TEST_SWITCH + ")"; return { ok: false, reason: t, why: t }; }
    try {
      if (!(c.getCrypto && c.getCrypto())) {
        const uid = c.getUserId();
        const opts = { cryptoDatabasePrefix: _cryptoDbPrefix(uid) };
        const pk = await _pickleKey(uid);
        if (pk) opts.storageKey = pk;
        await matrixcs.loadCrypto();
        // Check whose store it is before opening it. Opening it first would block deleting it.
        const left = await _storeOfAnotherDevice(c, uid);
        if (left) return left;
        if (_ending || c !== _c()) return { ok: false, reason: "the session ended", why: "the session ended before the store was opened" };
        _holdStore(c);
        try { await c.initRustCrypto(opts); } catch (e) {
          if (_sdkStoreIsAnotherDevice(e)) { _noteStoreDevice(uid, STORE_OTHER); await _releaseStore(); }
          throw e;
        }
        // The session ended while we were starting. Close the store again, or nobody can delete it.
        if (_ending || c !== _c()) { try { c.stopClient(); } catch (e) {} return { ok: false, reason: "the session ended", why: "the session ended during the start" }; }
        _noteStoreDevice(uid, c.getDeviceId ? c.getDeviceId() : null);
        // Messages go to every device in the room, also the ones that nobody verified. Else one device could stop a send.
        Logger.info("MatrixBridge: crypto initialised (rust, per-user" + (opts.storageKey ? ", encrypted at rest" : "") + ")");
      }
      if (c !== _c()) return { ok: false, reason: "the account changed", why: "the account changed" };
      const h = await _sdkHandOver(c);
      if (h.handedOver) {
        Logger.info("MatrixBridge: secure chat handed to the running sync — receiving restored (" + h.replayed +
          " kept message(s) replayed, " + h.rooms + " encrypted room(s) configured)");
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: "the start failed", why: (e && e.message) || "init failed" };
    }
  }
  async function _cryptoTryLogged() {
    const r = await _cryptoTry();
    if (!r.ok && r.why && r.why !== r.reason) Logger.warn("MatrixBridge: secure chat's try failed — " + r.why);
    return r;
  }

  async function _initCrypto() {
    if (!_c()) return { ok: false, reason: "not signed in", why: "no client" };
    if (cryptoAvailable()) return { ok: true };
    const r = await _cryptoTry();
    if (r.ok) return r;
    Logger.warn("MatrixBridge: crypto init failed — E2E chat will not work until it starts: " + r.why);
    _startCryptoRetry(r.reason);
    return r;
  }
  function _startCryptoRetry(reason) {
    if (_cryptoLoop || _ending || cryptoAvailable()) return;
    if (typeof Retry === "undefined") { Logger.error("MatrixBridge: the spacing rule (core/retry.js) is not loaded — secure chat will not try again by itself"); return; }
    const loop = Retry.loop({
      name: "Secure chat",
      attempt: _cryptoTryLogged,
      onTrying: (t) => _report("secure-chat-offline", "trying", t.reason + "; next try in " + Math.max(1, Math.round(t.waitMs / 1000)) + " s"),
      onBack: () => { if (_cryptoLoop === loop) _cryptoLoop = null; _report("secure-chat-offline", "back", "receiving restored"); },
    });
    _cryptoLoop = loop;
    loop.start(reason);
  }
  function _stopCryptoRetry() { if (_cryptoLoop) { try { _cryptoLoop.stop(); } catch (e) {} } _cryptoLoop = null; }

  // Up means: the running sync has the keys, so messages can really be read. Loaded keys alone are not enough.
  function cryptoAvailable() { const c = _c(); return !!(c && c.getCrypto && c.getCrypto() && _sdkSyncHasCrypto(c, true)); }

  async function retryCrypto() {
    try {
      if (cryptoAvailable()) return true;
      if (!_cryptoLoop) {
        const r = await _cryptoTryLogged();
        if (r.ok) { _report("secure-chat-offline", "back", "receiving restored (asked)"); return true; }
        _startCryptoRetry(r.reason);
        return false;
      }
      return !!(await _cryptoLoop.tryNow());
    } catch (e) { Logger.warn("MatrixBridge: retryCrypto threw — " + (e && e.message)); return false; }
  }

  // --- Block-059  Who uses the store of chat keys
  // Every tab holds a lock of the browser on the store of its account, as long as its client runs. And we note which
  // device made the store, because it opens for no other device.
  const STORE_DELETE_WAIT_MS = 5000;
  const STORE_HOLD_WAIT_MS = 1000;
  const STORE_LOCK = "ddjp-store-held:";
  let _storeHold = null;
  function _webLocks() {
    try {
      const L = (typeof navigator !== "undefined" && navigator) ? navigator.locks : null;
      return (L && typeof L.request === "function" && typeof L.query === "function") ? L : null;
    } catch (e) { return null; }
  }
  function _storeLockName(uid) { return STORE_LOCK + _cryptoDbPrefix(uid); }
  function _holdStore(c) {
    if (_storeHold && _storeHold.client === c) return;
    _releaseStore();
    const L = _webLocks(), uid = c && c.getUserId ? c.getUserId() : null;
    if (!L || !uid) return;
    const h = { client: c, name: _storeLockName(uid), release: null, letGo: false, done: null };
    try {
      h.done = Promise.resolve(L.request(h.name, { mode: "shared" }, () => new Promise((res) => { if (h.letGo) res(); else h.release = res; })))
        .catch((e) => { Logger.warn("MatrixBridge: the encryption store's hold failed — " + (e && e.message)); });
      _storeHold = h;
    } catch (e) { Logger.warn("MatrixBridge: the encryption store's hold failed — " + (e && e.message)); }
  }
  // A lock that still seems to be there counts as another tab. That is the safe side.
  async function _releaseStore() {
    const h = _storeHold;
    _storeHold = null;
    if (!h) return;
    h.letGo = true;
    if (h.release) h.release();
    try { if (typeof Retry !== "undefined") await Retry.within(h.done, STORE_HOLD_WAIT_MS); else await h.done; } catch (e) {}
  }
  // true, false, or null when this browser cannot say.
  async function _storeHeldElsewhere(uid) {
    const L = _webLocks();
    if (!L || !uid) return null;
    try {
      const q = await L.query();
      const name = _storeLockName(uid);
      return [].concat((q && q.held) || [], (q && q.pending) || []).some((l) => l && l.name === name);
    } catch (e) { return null; }
  }
  function _retire(c) {
    try { if (c.stopClient) c.stopClient(); } catch (e) {}
    if (_storeHold && _storeHold.client === c) _releaseStore();
    Logger.info("MatrixBridge: a new sign-in replaces this tab's earlier client — it is stopped and its encryption store closed");
  }

  const STORE_DEVICE = "ddjp_store_device__";
  const STORE_OTHER = "(another device)";
  function _storeDevice(uid) { try { return localStorage.getItem(STORE_DEVICE + uid); } catch (e) { return null; } }
  function _noteStoreDevice(uid, dev) { try { if (uid && dev) localStorage.setItem(STORE_DEVICE + uid, dev); } catch (e) {} }
  // Another device left this store. If no tab uses it, delete it and start fresh. The recovery key is asked again.
  async function _storeOfAnotherDevice(c, uid) {
    const was = _storeDevice(uid), dev = (c && c.getDeviceId) ? c.getDeviceId() : null;
    if (!was || !dev || was === dev) return null;
    if (_storeHold) await _releaseStore();
    const held = await _storeHeldElsewhere(uid);
    const left = "this account's encryption store was left by another device" + (was === STORE_OTHER ? "" : " (" + was + ")");
    if (held !== false) {
      Logger.warn("MatrixBridge: " + left + " — " + (held ? "another tab of this account holds it" : "this browser cannot say which tabs hold it (no Web Locks)") + ": nothing deleted");
      return { ok: false, reason: "the encryption store is another device's", why: left + ", held or unknown" };
    }
    let gone = { done: false };
    try { gone = (typeof Retry !== "undefined") ? await Retry.within(_deleteCryptoDbs(uid), STORE_DELETE_WAIT_MS) : { done: true, value: await _deleteCryptoDbs(uid) }; }
    catch (e) { gone = { done: true, error: e }; }
    const v = gone.done ? gone.value : null;
    if (!(v && v.gone)) {
      Logger.warn("MatrixBridge: " + left + " and no tab holds it — its deletion is not done: " + _whyNotDeleted(gone));
      return { ok: false, reason: "the encryption store is another device's", why: left + ", not deleted yet" };
    }
    if (v.names.length) Logger.info("MatrixBridge: " + left + " and no tab held it — deleted; secure chat starts fresh (the key is asked for)");
    else Logger.info("MatrixBridge: no encryption store of this account is in this browser (its record still named another device" +
      (was === STORE_OTHER ? "" : ", " + was) + ") — nothing to delete; secure chat starts fresh (the key is asked for)");
    return null;
  }
  function _whyNotDeleted(gone) {
    if (!gone || !gone.done) return "still blocked after " + (STORE_DELETE_WAIT_MS / 1000) + " s (a connection to it is still open); the browser deletes it when that connection closes";
    if (gone.error) return "it threw — " + ((gone.error && gone.error.message) || "unknown");
    const v = gone.value;
    if (v && v.failed && v.failed.length) return "the browser refused it (" + v.failed.join(", ") + ")";
    return "unknown (no answer was recorded)";
  }

  // --- Block-060  The server ended the session
  // Only the bridge calls this. Stop, look if another tab still needs something, clean up, and only then tell the app.
  // Lessons:  Lesson-001  Another tab may have renewed the sign-in first
  async function _endDeadSession(how) {
    // The client is still starting. From now on nothing may try again; the bridge calls once more when it is done.
    if (how && how.owed) { if (!_ending) { _ending = true; _endOwed = true; _stopCryptoRetry(); } return; }
    if (_ending && !_endOwed) return;
    _endOwed = false;
    _ending = true;
    _stopCryptoRetry();
    const c = _c();
    const soft = !!(how && how.soft);
    const dead = { accessToken: (c && c.getAccessToken) ? c.getAccessToken() : null, refreshToken: (c && c.getRefreshToken) ? c.getRefreshToken() : null };
    const uid = c && c.getUserId ? c.getUserId() : _getActive();
    const key = uid ? _sessionKeyFor(uid) : null;
    Logger.warn("MatrixBridge: signed out — the server ended this session (soft: " + (soft ? "yes" : "no") + ")");
    Logger.info("MatrixBridge: the server's answer: M_UNKNOWN_TOKEN, soft_logout " + (soft ? "true" : "false"));
    try { if (c && c.stopClient) c.stopClient(); } catch (e) {}
    let raw0 = null, saved = null;
    try { raw0 = key ? localStorage.getItem(key) : null; } catch (e) { raw0 = null; }
    try { saved = raw0 ? await _decodeSession(raw0) : null; } catch (e) { saved = null; }
    const same = !!saved && (!saved.userId || saved.userId === uid) &&
      ((dead.refreshToken && saved.refreshToken === dead.refreshToken) || (!dead.refreshToken && saved.accessToken === dead.accessToken));
    // Is this tab still opening the store? Wait for it. Else its own lock looks like another tab, or it makes the store again.
    if (_trying && typeof Retry !== "undefined") { try { await Retry.within(_trying, STORE_DELETE_WAIT_MS); } catch (e) {} }
    await _releaseStore();
    if (saved && !same) {
      Logger.info("MatrixBridge: the saved sign-in is newer than the one that ended (another tab) — nothing cleared");
    } else {
      const elsewhere = await _storeHeldElsewhere(uid);
      // Another tab holds the store. The last tab that ends will clean up.
      if (elsewhere === true) {
        Logger.info("MatrixBridge: another tab of this account still holds its encryption store — nothing cleared here; the last tab of this session to end clears it");
      } else {
        let cleared = false;
        try {
          // Read and remove without waiting in between: another tab can save a new sign-in at any moment.
          if (key && localStorage.getItem(key) === raw0) {
            if (raw0 !== null) localStorage.removeItem(key);
            if (_getActive() === uid) _setActive(null);
            cleared = true;
          }
        } catch (e) { cleared = false; }
        if (!cleared) {
          Logger.info("MatrixBridge: a newer sign-in was saved while this session ended — nothing cleared");
        } else if (elsewhere === null) {
          Logger.warn("MatrixBridge: this browser cannot say which tabs hold the encryption store (no Web Locks) — the ended session's saved sign-in cleared, its encryption store kept");
        } else {
          let gone = { done: true };
          try {
            gone = (typeof Retry !== "undefined") ? await Retry.within(_deleteCryptoDbs(uid), STORE_DELETE_WAIT_MS) : (await _deleteCryptoDbs(uid), { done: true });
          } catch (e) { gone = { done: true, error: e }; }
          if (!gone.done) Logger.warn("MatrixBridge: the encryption store is still held open (another tab?) after " + (STORE_DELETE_WAIT_MS / 1000) + " s — the browser deletes it when it is let go");
          // Only say "cleared" when the browser says that it is gone.
          if (gone.done && gone.value && gone.value.gone) Logger.info("MatrixBridge: the ended session's saved sign-in and encryption store cleared");
          else Logger.warn("MatrixBridge: the ended session's saved sign-in cleared; its encryption store NOT deleted — " + _whyNotDeleted(gone));
        }
      }
    }
    // Someone signed in again meanwhile. "Signed out" would be told about the new session.
    if (c && c !== _c()) { Logger.info("MatrixBridge: a new sign-in started while this session ended — its \"signed out\" is not told"); return; }
    _report("signed-out", "needsMe", "the server ended this session" + (soft ? " (soft)" : ""));
  }

  // --- Block-061  Inside the Matrix library
  // The library takes the chat keys only when the sync starts. When they come later, we give them to the running sync
  // ourselves, with the key messages that came in before that.
  // Rules:    Rule-067  Only two files touch the Matrix library
  const KEPT_CAP = 1000;
  let _kept = [];
  function _sdkStoreIsAnotherDevice(e) { return /account in the store doesn't match the account in the constructor/.test(String((e && e.message) || "")); }
  // Ask with a new client that has no token. The old one would wait for its own renewal, for ever.
  async function _sdkRenew(baseUrl, refreshToken) {
    const temp = matrixcs.createClient({ baseUrl: baseUrl });
    try { return await temp.refreshToken(refreshToken); }
    finally { try { if (temp.stopClient) temp.stopClient(); } catch (e) {} }
  }
  function _sdkSyncHasCrypto(c, orNoSync) { return !!(c && (c.syncApi ? (c.syncApi.syncOpts && c.syncApi.syncOpts.cryptoCallbacks) : orNoSync)); }
  function _watchClient(c) {
    _kept = [];
    _ending = false;
    _endOwed = false;
    if (!c || typeof c.on !== "function") return;
    c.on("receivedToDeviceMessage", (p) => {
      // The library throws these away. A key that is lost here makes messages unreadable for good.
      if (_sdkSyncHasCrypto(c) || !p || p.encryptionInfo !== null || !p.message) return;
      _kept.push(p.message);
      if (_kept.length > KEPT_CAP) { _kept.shift(); Logger.warn("MatrixBridge: more than " + KEPT_CAP + " to-device messages kept while secure chat is off — the oldest dropped"); }
    });
  }
  async function _sdkHandOver(c) {
    const crypto = c.getCrypto();
    if (!c.syncApi) { _kept = []; return { handedOver: false, replayed: 0, rooms: 0 }; }
    if (_sdkSyncHasCrypto(c)) { _kept = []; return { handedOver: false, replayed: 0, rooms: 0 }; }
    const kept = _kept.splice(0);
    // This order: first the kept messages, then every encrypted room, and only then the running sync.
    if (kept.length) await crypto.preprocessToDeviceMessages(kept);
    let rooms = 0;
    for (const room of (c.getRooms() || [])) {
      const ev = room ? B1MatrixBridge.encryptionEventIn(room.roomId) : null;
      if (ev) { await crypto.onCryptoEvent(room, ev); rooms++; }
    }
    c.syncApi.syncOpts.cryptoCallbacks = crypto;
    return { handedOver: true, replayed: kept.length, rooms: rooms };
  }

  // --- Block-062  The recovery key
  // Here you unlock with the key of your account, get one when it has none, or replace it when it is lost.
  // Lessons:  Lesson-041  The library ignores a word it does not know
  // History:  History-013  Old chat is not brought back
  async function encryptionStatus() {
    const crypto = _c() && _c().getCrypto && _c().getCrypto();
    if (!crypto) return { ok: false, reason: "no-crypto" };
    try {
      await crypto.checkKeyBackupAndEnable().catch(() => {});
      const [crossSigningReady, hasServerKeys, backupVersion] = await Promise.all([
        crypto.isCrossSigningReady(),
        crypto.userHasCrossSigningKeys(undefined, true),   // true: ask the server, so "no" is never a guess
        crypto.getActiveSessionBackupVersion(),
      ]);
      const backupActive = !!backupVersion;
      return {
        ok: true,
        ready: crossSigningReady,   // this device is trusted; a backup of keys is not needed
        hasRecoveryKey: hasServerKeys,
        hasBackup: backupActive,
      };
    } catch (e) {
      return { ok: false, reason: e.message };
    }
  }

  async function unlockEncryption(recoveryKey) {
    const crypto = _c().getCrypto();
    let privateKey;
    try {
      privateKey = matrixcs.cryptoApi.decodeRecoveryKey(String(recoveryKey || "").replace(/\s+/g, " ").trim());
    } catch (e) {
      throw new Error("That doesn't look like a recovery key.");
    }
    // Check the key against the account before we trust it.
    const defKeyId = await _c().secretStorage.getDefaultKeyId();
    if (!defKeyId) throw new Error("This account has no recovery key set up yet.");
    const keyDesc = await _c().secretStorage.getKey(defKeyId);
    const keyInfo = keyDesc ? keyDesc[1] : null;
    const valid = keyInfo ? await _c().secretStorage.checkKey(privateKey, keyInfo) : false;
    if (!valid) throw new Error("That recovery key didn't match this account.");

    _ssKey = privateKey;
    try {
      await crypto.bootstrapCrossSigning({ authUploadDeviceSigningKeys: _authUploadDeviceSigningKeys });
      await crypto.checkKeyBackupAndEnable().catch(() => {});
      Logger.info("MatrixBridge: encryption unlocked with recovery key");
      return true;
    } catch (e) {
      _ssKey = null;
      Logger.warn("MatrixBridge: unlock failed — " + e.message);
      throw new Error("Couldn't finish unlocking: " + e.message);
    }
  }

  const PASSWORD_FIRST = "To make a new key, first log out and log in again with your password.";
  // Some servers, like matrix.org, let you replace the keys only on their own page. A server without such a page says "not found".
  async function _replacesOnlyOnItsPage() {
    try { await _c().getAuthMetadata(); return true; } catch (e) {
      if (e && (e.httpStatus === 404 || e.errcode === "M_UNRECOGNIZED")) return false;
      throw e;
    }
  }

  // Only makes the key, to show it. Nothing changes before commitNewRecoveryKey. Halfway the old key would be gone already,
  // so what would stop it there is asked here. Its errors are words for the person.
  async function generateRecoveryKey() {
    const crypto = _c().getCrypto();
    _pendingNewKey = null;
    let replaces, onItsPage = false, made;
    try {
      replaces = await crypto.userHasCrossSigningKeys(undefined, true);
      if (replaces && _loginPassword) onItsPage = await _replacesOnlyOnItsPage();
      made = await crypto.createRecoveryKeyFromPassphrase();   // without a passphrase: a key by chance
    } catch (e) {
      Logger.warn("MatrixBridge: no new recovery key — " + (e && e.message));
      throw new Error("Couldn't make a new recovery key. Nothing was changed. Try again later.");
    }
    if (replaces && !_loginPassword) throw new Error(PASSWORD_FIRST);
    if (onItsPage) throw new Error("Your server only lets you replace the key in Element. Make a new one there, then enter it here.");
    _pendingNewKey = { key: made, replaces, isBegun: false };
    return made.encodedPrivateKey;
  }

  function confirmRecoveryKeyMatches(typed) {
    if (!_pendingNewKey) return false;
    const norm = (s) => String(s || "").replace(/\s+/g, "").toLowerCase();
    return norm(typed) === norm(_pendingNewKey.key.encodedPrivateKey);
  }

  // This cannot be undone: old encrypted messages become unreadable. Rooms and ranks stay as they are.
  async function commitNewRecoveryKey() {
    const crypto = _c().getCrypto();
    if (!_pendingNewKey) throw new Error("No pending recovery key to commit.");
    const pending = _pendingNewKey, generated = pending.key;
    try {
      // Made in Element while this page was open? Never write over that one. After a first try, the keys there can be ours.
      if (!pending.replaces && !pending.isBegun && await crypto.userHasCrossSigningKeys(undefined, true)) {
        throw new Error("this account has a recovery key by now. Load the page again, and enter that one.");
      }
      pending.isBegun = true;
      _ssKey = generated.privateKey;
      await crypto.bootstrapSecretStorage({
        setupNewSecretStorage: true,
        createSecretStorageKey: async () => generated,
      });
      await crypto.bootstrapCrossSigning({
        setupNewCrossSigning: true,
        authUploadDeviceSigningKeys: _authUploadDeviceSigningKeys,
      });
      await crypto.resetKeyBackup();
      _pendingNewKey = null;
      Logger.info("MatrixBridge: new recovery key committed (encryption reset)");
      return true;
    } catch (e) {
      _ssKey = null;
      Logger.warn("MatrixBridge: encryption reset failed — " + e.message);
      throw new Error("Couldn't set up the new key: " + e.message);
    }
  }

  // --- Block-063  Switch, add and forget accounts
  // Switching only picks the account. The caller reloads the page, so there is always one clean client. null means:
  // add an account.
  function listAccounts() { return _loadAccounts(); }
  function getActiveUserId() { return _getActive(); }
  function hasStoredSession(userId) { try { return !!localStorage.getItem(_sessionKeyFor(userId)); } catch (e) { return false; } }

  // Only for this tab, and only once: a reload goes back to the first account.
  const ADDING_KEY = "ddjp_adding_account";
  function _tabStore() { try { return (typeof sessionStorage !== "undefined") ? sessionStorage : null; } catch (e) { return null; } }
  function _markAdding() { const st = _tabStore(); if (!st) return false; try { st.setItem(ADDING_KEY, "1"); return true; } catch (e) { return false; } }
  function _takeAdding() {
    const st = _tabStore();
    let set = false;
    try { set = !!(st && st.getItem(ADDING_KEY)); if (set) st.removeItem(ADDING_KEY); } catch (e) { set = false; }
    return set;
  }
  function switchAccount(userId) {
    const adding = userId === null;
    if (!adding && (!userId || userId === _getActive())) return false;
    _stopCryptoRetry();
    try { if (_c() && _c().stopClient) _c().stopClient(); } catch (e) {}
    _releaseStore();
    clearDMScope();
    if (!adding) _setActive(userId);
    else if (!_markAdding()) _setActive(null);
    return true;
  }

  // gone is only true when every store is really deleted. "blocked" means: the browser does it later, when the last
  // connection closes.
  async function _deleteCryptoDbs(userId) {
    const prefix = _cryptoDbPrefix(userId);
    const rec = _storeDevice(userId);
    const out = { gone: true, names: [], blocked: [], failed: [] };
    const done = () => {
      // The note about the device goes with the store, but not when a new start wrote it meanwhile.
      if (out.gone && rec !== null && _storeDevice(userId) === rec) { try { localStorage.removeItem(STORE_DEVICE + userId); } catch (e) {} }
      return out;
    };
    const drop = (name) => new Promise((res) => {
      out.names.push(name);
      const fail = () => { out.failed.push(name); out.gone = false; res(); };
      try {
        const r = indexedDB.deleteDatabase(name);
        r.onsuccess = () => res();
        r.onerror = fail;
        r.onblocked = () => {
          if (!out.blocked.length) Logger.warn("MatrixBridge: deleting the encryption store is blocked — a connection to it is still open; the browser deletes it when that connection closes");
          out.blocked.push(name);
        };
      } catch (e) { fail(); }
    });
    try {
      if (indexedDB.databases) {
        const dbs = await indexedDB.databases();
        const targets = dbs.filter((d) => d && _isStoreOf(userId, d.name)).map((d) => d.name);
        await Promise.all(targets.map(drop));
        return done();
      }
    } catch (e) {}
    // This browser cannot list its stores, so try the known names.
    await Promise.all([prefix, prefix + "::matrix-sdk-crypto", prefix + "::matrix-sdk-crypto-meta"].map(drop));
    return done();
  }

  async function forgetAccount(userId) {
    if (!userId) return;
    try { localStorage.removeItem(_sessionKeyFor(userId)); } catch (e) {}
    _saveAccounts(_registryRemove(_loadAccounts(), userId));
    if (_getActive() === userId) _setActive(null);
    const held = await _storeHeldElsewhere(userId);
    if (held === true) {
      // Another tab still uses it. Keep the store and its key: without the key it would be useless there.
      const mine = !!(_storeHold && _storeHold.name === _storeLockName(userId));
      Logger.warn("MatrixBridge: Forget account " + userId + ": " + (mine ? "this tab's own client" : "another tab signed in to it") +
        " holds its encryption store — the store, its key and its record kept; its saved sign-in removed");
      return;
    }
    try { await _skReq("readwrite", (os) => os.delete("pickle-" + userId)); } catch (e) {}
    let gone = { done: false };
    try { gone = (typeof Retry !== "undefined") ? await Retry.within(_deleteCryptoDbs(userId), STORE_DELETE_WAIT_MS) : { done: true, value: await _deleteCryptoDbs(userId) }; }
    catch (e) { gone = { done: true, error: e }; }
    const unknown = held === null ? " (this browser cannot say which tabs hold it: no Web Locks)" : "";
    if (gone.done && gone.value && gone.value.gone) Logger.info("MatrixBridge: Forget account " + userId + ": its saved sign-in and encryption store deleted" + unknown);
    else Logger.warn("MatrixBridge: Forget account " + userId + ": its saved sign-in removed; its encryption store NOT deleted — " + _whyNotDeleted(gone) + unknown);
  }

  // --- Block-064  Hand-offs to the bridge
  // The bridge never names this file. What it needs from here goes in these slots.
  B1MatrixBridge._setAccountHost({
    refetchAvatar: _refetchAvatar,
    initCrypto: _initCrypto,
    sessionEnded: _endDeadSession,
    watchAvatarChanges: _watchAvatarChanges,
    classifyInvite: classifyInvite,
  });

  return {
    login, logout, hasSession, restoreSession,
    getLoginFlows, startSsoLogin, completeSsoLogin, hasPendingSsoLogin,
    listAccounts, getActiveUserId, hasStoredSession, switchAccount, forgetAccount,
    setDMScope, addDMScope, inDMScope, dmRoomIds, findDMRoom, dmRoomsWith, dmPeerOf, pickDMRoom, repairDirect, oneToOnePeer, recordDirect, createDM,
    invites, classifyInvite, requestInviteSummary, acceptDMInvite, declineDMInvite,
    encryptionStatus, cryptoAvailable, retryCrypto, unlockEncryption,
    generateRecoveryKey, confirmRecoveryKeyMatches, commitNewRecoveryKey,
    getAvatarUrl, onAvatarChange, offAvatarChange, uploadAvatar,
    requestCounts, logRequests,
  };
})();

Backends.register("backend1", { MatrixAccount: B1MatrixAccount });
