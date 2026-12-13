// backends/backend1/matrixaccount.js
// App plumbing. Everything that serves NEITHER pillar: login and SSO, session
// persistence and at-rest encryption, account switching, DM scope, avatars and
// recovery keys. PILLARS.md §7 row 4 is the axis and it is not a reading of what
// gets edited — that property moves, and a boundary drawn on a moving property drifts.
//
// Split out of matrixbridge.js at J59. Depends DOWNWARD on MatrixBridge through named
// accessors and never sits beside it as a peer:
//
//   * `client` IS OWNED BY matrixbridge.js. This file creates it in three flows and
//     hands it over with `_setC`; every read goes through `_c()`. It holds no copy.
//     Two halves that can each believe they hold the live client is a disagreement
//     with NO SYMPTOM until a room does the wrong thing, and it is the exact defect
//     this split exists to avoid — so there is no `let client` in this file, on purpose.
//   * The places the transport needs something from here are NOT calls up. They
//     are slots on `B1MatrixBridge._setAccountHost`, filled at the bottom of this IIFE.
//     Nothing in matrixbridge.js names this module.
//
// `check-wiring.js` asserts the host is filled and every slot present, because a
// correct module reached by nothing is this tree's characteristic defect and a unit
// suite cannot see it.

const B1MatrixAccount = (() => {
  // The two named accessors, and the whole of this file's upward surface.
  const _c = () => B1MatrixBridge.getClient();
  // A NEW SESSION'S CLIENT REPLACES AN EARLIER ONE OF THIS TAB (773-fix2): the earlier one is stopped first (`_retire`), which
  // closes its encryption store, and this tab's hold on that store goes with it. Before, a sign-in that failed after its
  // client started (the stale signed-out mark, his staging test of 773-fix1) left that client running, syncing and holding its
  // device's store open, and the next sign-in's new device could not open the store.
  const _setC = (c) => { const was = _c(); if (c && was && was !== c) _retire(was); return B1MatrixBridge._setClient(c); };

  // ── THE REQUEST COUNTER (J155, step 0b; the owner's plan: "one wrapper where the Matrix client is made counts requests by
  // kind", for risk 6's comparison of later steps against the baseline, per kind and per minute) ─────────────────────────────
  // ONE WRAPPER, `_countedFetch`: the signed-in client gets it as the SDK's own `fetchFn` (the SDK calls
  // `fetchFn(resource, options)` for every request it makes but uploads, which go by XMLHttpRequest), and this file's one direct
  // homeserver request, a picture's thumbnail, calls it too. It adds one to the request's kind, calls the real `fetch` with the
  // very same two arguments, and returns THAT promise — so it adds no request, delays none and changes none; the count of
  // answers that are not OK rides a side branch of the same promise. The short-lived clients a sign-in makes (the password
  // check, the login flows, SSO) are not counted. `check-request-counter` drives all of it, with the real SDK too.
  // THE KIND: the method, then the path below `/_matrix/client/` and its version (`v3`, `r0`, `unstable`; any other path whole),
  // each segment kept only if it is a word of the API — letters, lower-case first, snake_case or camelCase (`account_data`,
  // `sendToDevice`), at most 20 long — so every id, event type, txn id, server name, state key and media id (24 letters on
  // Synapse) reads `*`; no query.
  // THE LINE, `Requests: {…}`: since the first counted request, its minutes, the total, each kind's count and per minute, and
  // the answers that were not OK by kind and status. Written at the first counted request after each mark (no timer: a request
  // is what wakes it, so this module stays one that never wakes on its own) and, by Copy log, through `logRequests`.
  const REQUESTS_EVERY_MS = 5 * 60000;
  const _req = { first: null, marks: 0, all: 0, kinds: Object.create(null), notOk: Object.create(null) };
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
  function _countedFetch(resource, init) {
    const kind = _requestKind(resource, init), now = Date.now();
    if (_req.first === null) _req.first = now;
    _req.all++;
    _req.kinds[kind] = (_req.kinds[kind] || 0) + 1;
    const p = globalThis.fetch(resource, init);
    try {
      Promise.resolve(p).then((res) => { if (!res || !res.ok) _noteNotOk(kind, res ? String(res.status) : "?"); },
        (e) => _noteNotOk(kind, (e && e.name === "AbortError") ? "aborted" : "failed"));
    } catch (e) { /* a count is never worth a request */ }
    const mark = Math.floor((now - _req.first) / REQUESTS_EVERY_MS);
    if (mark > _req.marks) { _req.marks = mark; logRequests(); }
    return p;
  }
  // The counts as they stand: a copy, sorted by kind. `min` and each `perMin` to one decimal; `perMin` null before a minute's
  // fraction can be measured.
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
  // --- Encryption setup state (Topic 2) ---
  let _ssKey = null;          // decoded secret-storage private key currently in use
  let _loginPassword = null;  // held briefly to satisfy UIA on cross-signing key upload
  let _pendingNewKey = null;  // a generated recovery key awaiting save-confirmation
  // --- Session persistence (multi-account) ---
  // Each Matrix user's session (access/refresh token, device id) is stored under
  // its OWN key so logging in as a second user never clobbers the first, and a
  // re-login always re-links to the same namespaced storage. An account REGISTRY
  // (the known users + which is active) sits alongside. Without persistence every
  // login would create a new device and hit matrix.org's device limit, so the
  // device id is part of what we keep.
  const ACCOUNTS_KEY = "ddjp_accounts";             // [{ userId, homeserver, deviceId }] — known accounts
  const ACTIVE_KEY = "ddjp_active";                 // userId of the active account
  function _sessionKeyFor(userId) { return "ddjp_session__" + userId; }

  // Pure registry transforms (guarded headlessly). Most-recently-active first.
  function _registryUpsert(list, acct) {
    const rest = (list || []).filter((a) => a && a.userId !== acct.userId);
    return [{ userId: acct.userId, homeserver: acct.homeserver, deviceId: acct.deviceId }].concat(rest);
  }
  function _registryRemove(list, userId) {
    return (list || []).filter((a) => a && a.userId !== userId);
  }

  // Registry + active-pointer I/O (raw localStorage; auth lives in transport).
  function _loadAccounts() { try { return JSON.parse(localStorage.getItem(ACCOUNTS_KEY) || "[]") || []; } catch (e) { return []; } }
  function _saveAccounts(list) { try { localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(list || [])); } catch (e) {} }
  function _getActive() { try { return localStorage.getItem(ACTIVE_KEY) || null; } catch (e) { return null; } }
  function _setActive(userId) { try { if (userId) localStorage.setItem(ACTIVE_KEY, userId); else localStorage.removeItem(ACTIVE_KEY); } catch (e) {} }

  // --- At-rest session encryption (Topic 5a, part 2) ---
  // The session blob (access + refresh token) is encrypted with a NON-EXTRACTABLE
  // AES-GCM key kept in IndexedDB, so an info-stealer that scrapes localStorage gets
  // only ciphertext plus a key it cannot export — it can't decrypt the token off the
  // user's machine (the pattern Element uses). Requires a secure context
  // (crypto.subtle); on plain-HTTP localhost it transparently falls back to the old
  // plaintext storage so local dev still works. Production (HTTPS) gets the protection.
  const _SK_DB = "ddjp-keys", _SK_STORE = "keys", _SK_ID = "session-key";
  let _sessKeyPromise = null;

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
  // The non-extractable key: fetched once, generated + persisted if absent. If it
  // can't be persisted we throw, so the caller falls back to plaintext rather than
  // writing ciphertext we could never decrypt again.
  function _sessionKey() {
    if (_sessKeyPromise) return _sessKeyPromise;
    _sessKeyPromise = (async () => {
      let k = null;
      try { k = await _skReq("readonly", (os) => os.get(_SK_ID)); } catch (e) {}
      if (k) return k;
      k = await window.crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      await _skReq("readwrite", (os) => os.put(k, _SK_ID));   // throws → plaintext fallback
      return k;
    })();
    return _sessKeyPromise;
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

  // --- At-rest crypto-store protection (Phase 2) --------------------------
  // Per-user crypto database name, so each account's Rust-crypto store is its own
  // IndexedDB (isolation + the not-thread-safe constraint + clean forget).
  function _cryptoDbPrefix(userId) { return "matrix-js-sdk:" + userId; }

  // The 32-byte PICKLE KEY that encrypts a user's crypto store at rest (the SDK's
  // initRustCrypto `storageKey`). Element's pattern: a random key, itself wrapped
  // by the device-local NON-EXTRACTABLE AES key, stored as ciphertext in the
  // `ddjp-keys` IndexedDB. Generated once per user and reused (the SDK requires
  // the SAME key on every init for a device). Returns undefined on an insecure
  // context (then the store is unencrypted — same graceful fallback as the
  // session blob), so the app still runs on plain-HTTP localhost.
  async function _pickleKey(userId) {
    if (!_cryptoOk() || !userId) return undefined;
    const id = "pickle-" + userId;
    try {
      const existing = await _skReq("readonly", (os) => os.get(id));
      if (existing && existing.iv && existing.ct) {
        const key = await _sessionKey();
        const pt = await window.crypto.subtle.decrypt({ name: "AES-GCM", iv: _ub64(existing.iv) }, key, _ub64(existing.ct));
        return new Uint8Array(pt);
      }
    } catch (e) { Logger.warn("MatrixBridge: pickle key read failed — " + (e && e.message)); }
    // None stored yet: mint 32 random bytes, wrap them, persist the ciphertext.
    const raw = window.crypto.getRandomValues(new Uint8Array(32));
    try {
      const key = await _sessionKey();
      const iv = window.crypto.getRandomValues(new Uint8Array(12));
      const ct = await window.crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, raw);
      await _skReq("readwrite", (os) => os.put({ iv: _b64(iv), ct: _b64(new Uint8Array(ct)) }, id));
    } catch (e) {
      Logger.warn("MatrixBridge: pickle key persist failed — crypto store will be unencrypted: " + (e && e.message));
      return undefined;
    }
    return raw;
  }

  // Write one account's session under its own key (encrypted at rest when the
  // platform allows, plaintext fallback on insecure localhost), then register it
  // and mark it active. The write helper is shared by save + per-account reads.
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

  // Decrypt one stored blob (handles the encrypted envelope + the plaintext
  // fallback, migrating plaintext up to encrypted in place when we now can).
  async function _readSessionBlob(storageKey) {
    let raw;
    try { raw = localStorage.getItem(storageKey); } catch (e) { return null; }
    if (!raw) return null;
    return _decodeSession(raw, storageKey);
  }
  // One stored raw value -> its session, or null. With `migrateKey`, a plaintext blob is migrated up to encrypted in place
  // (as above); without it nothing is written: the compare-and-delete (`_endDeadSession`) must know the exact raw value a
  // pair was read from.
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

  // Sign out the ACTIVE account: invalidate + drop its (now-useless) session blob
  // and clear the active pointer, but KEEP its registry entry and its namespaced
  // local data so re-login re-links. (Wholesale removal is forgetAccount.)
  function _clearSession() {
    const active = _getActive();
    if (active) { try { localStorage.removeItem(_sessionKeyFor(active)); } catch (e) {} }
    _setActive(null);
  }

  // ── THE ONE RENEWAL (773) ────────────────────────────────────────────────────────────────────────────────────────────
  // Called by the SDK's own refresher when the access token is refused or near its end: exchanges the refresh token for a
  // fresh pair (Synapse/MAS rotate and invalidate the old refresh token), saves it, and returns it in the SDK's shape
  // `{ accessToken, refreshToken, expiry }` (expiry a Date: the SDK calls `.getTime()` on it). The only renewal: the
  // proactive one before crypto (`_ensureFreshToken`) went with 773 — in this SDK the crypto start makes no request that
  // needs the sign-in, and the SDK's refresher already renews a token near its end before a request.
  // ASKED WITHOUT THE DEAD TOKEN (`_sdkRenew`, the library-reach block): asked through the signed-in client, a refused
  // renewal waited on itself and every request after it waited forever — a blank page at load, a silent "Online" later.
  // REFUSED: THE TWO-TAB GUARD (the supervisor's safety condition of his Q1 (a)). The saved sign-in is per account in this
  // browser, shared by every tab of it (`_sessionKeyFor`), and the server replaces the refresh token at each renewal: when
  // another tab renewed first, this tab's renewal with the old token is refused. So before the refusal counts, the saved
  // sign-in is read again: if it holds a newer pair of this same device, this tab takes it and carries on, nothing cleared.
  // Only the same dead pair goes on to the SDK as a refusal, which ends the session (`_endDeadSession`, below).
  async function _tokenRefreshFunction(refreshToken) {
    const c = _c();
    if (!c) throw new Error("MatrixBridge: no active client to refresh token");
    // AN ENDED SESSION ASKS THE SERVER NOTHING MORE (773-fix2; his staging test of 773-fix1: the dead client asked for renewal
    // twice more after the end). Once this tab has ended its session (`_ending`), or when the refresh token asked with is not
    // the running client's (a client a new sign-in replaced, finishing a request), the renewal is refused HERE with the
    // library's own "log out" refusal (`TokenRefreshLogoutError`: the SDK gives up and tries no more); the server is not asked.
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
      throw e;   // the SDK's refusal: a MatrixError ends the session (Session.logged_out); anything else it tries again
    }
    const expiryMs = r.expires_in_ms ? Date.now() + r.expires_in_ms : undefined;
    const s = await _loadSession();
    if (s) await _saveSession(s.homeserver, s.userId, r.access_token, s.deviceId, r.refresh_token || refreshToken, expiryMs);
    Logger.info("MatrixBridge: access token refreshed");
    return { accessToken: r.access_token, refreshToken: r.refresh_token || refreshToken, expiry: expiryMs ? new Date(expiryMs) : undefined };
  }
  // The refusal an ended session's renewal gets without asking the server: the library's "log out" one where the bundle has it
  // (`matrixcs.TokenRefreshLogoutError`, a public export), else a plain error (the SDK then counts the request failed).
  function _refusedHere() {
    const why = new Error("MatrixBridge: this session has ended — its renewal is not asked of the server");
    const E = (typeof matrixcs !== "undefined" && matrixcs && typeof matrixcs.TokenRefreshLogoutError === "function") ? matrixcs.TokenRefreshLogoutError : null;
    return E ? new E(why) : why;
  }
  // The saved pair, if it is NEWER than the one `c` was refused with and of the same account and device; else null.
  async function _newerSavedPair(c, refusedRefresh) {
    let s = null;
    try { s = await _readSessionBlob(_sessionKeyFor(c.getUserId())); } catch (e) { s = null; }
    if (!s || !s.refreshToken || s.userId !== c.getUserId() || s.deviceId !== c.getDeviceId()) return null;
    return (s.refreshToken !== refusedRefresh) ? s : null;
  }

  async function hasSession() {
    return (await _loadSession()) !== null;
  }

  async function restoreSession() {
    // ADDING AN ACCOUNT (J99): this load is the login screen for it — once — and no session is restored.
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
        fetchFn: _countedFetch,   // the request counter (above)
      });
      _setC(_newClient);
      _watchClient(_newClient);   // 773: the kept to-device messages, while secure chat is off
      Logger.info("MatrixBridge: restored session as " + session.userId);
      return session;
    } catch (e) {
      Logger.warn("MatrixBridge: session restore failed — " + e.message);
      _clearSession();
      return false;
    }
  }

  // --- Login ---
  async function login(homeserver, username, password) {
    if (_loginInProgress) throw new Error("MatrixBridge: login already in progress");
    _loginInProgress = true;
    try {
      const temp = matrixcs.createClient({ baseUrl: homeserver });
      const response = await temp.login("m.login.password", { user: username, password, refresh_token: true });
      temp.stopClient();
      _loginPassword = password;   // held to satisfy UIA on cross-signing key upload; cleared on logout
      const _newClient = matrixcs.createClient({
        baseUrl: homeserver,
        accessToken: response.access_token,
        refreshToken: response.refresh_token,
        tokenRefreshFunction: _tokenRefreshFunction,
        userId: response.user_id,
        deviceId: response.device_id,
        cryptoCallbacks: { getSecretStorageKey: _getSecretStorageKey },
        fetchFn: _countedFetch,   // the request counter (above)
      });
      _setC(_newClient);
      _watchClient(_newClient);   // 773: the kept to-device messages, while secure chat is off
      await _saveSession(homeserver, response.user_id, response.access_token, response.device_id,
                   response.refresh_token, response.expires_in_ms ? Date.now() + response.expires_in_ms : undefined);
      Logger.info("MatrixBridge: logged in as " + response.user_id);
      return response;
    } finally {
      _loginInProgress = false;
    }
  }

  // --- SSO / redirect login (Topic 5b) ---
  // Anti-phishing: rather than typing a password into DDJP, the user is redirected
  // to the homeserver's own login page (which may itself federate to an external
  // identity provider), authenticates THERE, and is redirected back to DDJP with a
  // one-time login token we exchange for a session — DDJP never sees the password.
  // Works on homeservers that advertise the `m.login.sso` flow; full OIDC dynamic
  // client registration is still deferred (see the project SECURITY policy doc).
  const SSO_PENDING_KEY = "ddjp_sso_pending";

  // The app's own URL, no query/hash — where the homeserver sends the user back.
  function _appRedirectUrl() {
    return window.location.origin + window.location.pathname;
  }

  // Ask the homeserver which login flows it supports, so the UI can show the right
  // controls (password, an SSO button, or both). Returns an SDK-free summary.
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

  // Begin SSO: remember the homeserver, then navigate the whole tab to the HS's SSO
  // endpoint. Control leaves the app here; completion happens on the redirect back.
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

  // True when this page load is the redirect back from the HS: a loginToken in the address AND an SSO this browser started
  // (`SSO_PENDING_KEY`). app.js checks this before restoreSession() during bootstrap.
  // A STALE TOKEN NEVER HIDES A SAVED SIGN-IN (773-fix2; his staging test of 773-fix1, bug 3: Reconnect's fallback reload came
  // back to the login screen, "no pending homeserver", with a good saved sign-in). The token is one-time, and the started SSO's
  // record goes when it completes, so a token with no SSO started is a used one: the page came back to an address that still
  // carries it — the service worker's clean-up navigates each tab to its FIRST address (`sw.js`, `Client.url`, which the
  // address bar's clean-up below does not change), as can the browser's history. Such a token is dropped from the address
  // here, said, and the answer is false: the saved sign-in goes on.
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

  // Strip ?loginToken=… from the address bar without reloading, so it isn't left in
  // history or replayed. Any other query params are preserved.
  function _cleanSsoUrl() {
    try {
      const u = new URL(window.location.href);
      u.searchParams.delete("loginToken");
      window.history.replaceState({}, document.title, u.pathname + u.search + u.hash);
    } catch (e) {}
  }

  // Exchange the one-time login token for a real session. Requests refresh tokens so
  // SSO logins get the same short-lived-token hardening as password logins (Topic
  // 5a). No password is available, so _loginPassword stays null — the recovery-key
  // unlock path needs none; only a destructive reset would (surfaced clearly by
  // _authUploadDeviceSigningKeys).
  async function completeSsoLogin() {
    const token = _pendingSsoToken();
    if (!token) return false;
    _cleanSsoUrl();   // used now: out of the address at once (773-fix2), so a reload during the exchange cannot reuse it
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
        fetchFn: _countedFetch,   // the request counter (above)
      });
      _setC(_newClient);
      _watchClient(_newClient);   // 773: the kept to-device messages, while secure chat is off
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
    _stopCryptoRetry();   // the account changes: secure chat's retry stops (`core/retry.js`)
    try {
      if (_c()) await _c().logout();
    } catch (e) {}
    // AND THE CLIENT STOPS (J83, the owner's E9): before, it went on syncing with a dead token, and a second login in the
    // same page started a second client beside it.
    try { if (_c() && _c().stopClient) _c().stopClient(); } catch (e) {}
    _releaseStore();   // this tab's hold on the account's encryption store goes with its client
    _clearSession();
    try { localStorage.removeItem(SSO_PENDING_KEY); } catch (e) {}
    // The DM scope survives a ROOM change (a conversation is with a person, not inside a room)
    // and must not survive an ACCOUNT change, which is where the person stops being us.
    clearDMScope();
    _setC(null);
    _ssKey = null;
    _loginPassword = null;
    _pendingNewKey = null;
    Logger.info("MatrixBridge: logged out");
  }
  // ── THE DM SCOPE (J15) — A SECOND SCOPE, DELIBERATELY NOT A SECOND ENTRY IN THE FIRST ──────
  // A DM is a separate Matrix room and it is Skin: it must reach the raw listeners and NOTHING
  // else. Adding DM room ids to `_activeScope` would have been one line and exactly wrong — that
  // scope is what the ingest door, `_heldHere` and the vouch bundler all read, so a DM would have
  // become a candidate original, an eviction subject and a fold input in one move. Two scopes
  // because they answer two questions: `inScope` asks *is this the room I am in*, `inDMScope`
  // asks *is this a conversation I am holding open*. Nothing reads both.
  //
  // INDEPENDENT OF THE ROOM, AND THAT IS THE POINT. A DM is with a PERSON, not inside a room, so
  // walking between rooms neither binds nor unbinds one — `clearRoomScope` leaves this alone. It
  // is cleared on logout and on an account switch, where the person changes, and `setDMScope`
  // REPLACES for the same reason its sibling does.
  let _dmScope = null;

  function setDMScope(ids) {
    const s = Object.create(null);
    let n = 0;
    if (ids) {
      for (const id of ids) {
        if (id && typeof id === "string" && !s[id]) { s[id] = 1; n++; }
      }
    }
    _dmScope = n ? s : null;   // REPLACES, never merges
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

  // ── DM TRANSPORT ──────────────────────────────────────────────────────────────────────────
  // Find-or-create the one-to-one room for a user, and remember it in `m.direct` so the same
  // conversation is found next time and by any other Matrix client. `m.direct` is Matrix's own
  // account data, which means the mapping is the HOMESERVER's rather than a second copy DDJP
  // maintains — one rule, one place, and the same list Element reads.
  //
  // The room is created encrypted, invite-only and one-to-one. Chat is E2E unconditionally
  // (`07-security.md`), and a DM is the case where that matters most, so the encryption state is
  // set at creation via `initial_state` for the same reason every other channel's config is:
  // a room can never exist half-configured.
  function _directMap() {
    try {
      const ev = _c() && _c().getAccountData && _c().getAccountData("m.direct");
      const c = ev && ev.getContent ? ev.getContent() : null;
      return (c && typeof c === "object") ? c : {};
    } catch (e) { return {}; }
  }

  // ── A CONVERSATION IS A PERSON (owner ruling, ddjp_432) ───────────────────────────────────────
  // Every JOINED one-to-one room this account has, with the other person, their membership and the
  // room's last activity. Two sources, because `m.direct` alone was the defect: it is written by
  // whoever STARTS a conversation from a client that writes it, so a room Element made — or one
  // accepted without the map being written — was invisible here, and the Message button made another.
  // Matrix marks a DM on the member events (`is_direct`), so a room with exactly ONE other member and
  // that flag on either member event is a DM too. A group room never is: one other person, or it is not
  // a conversation with them. `check-dm-person` drives this against a client double.
  // EVERY READ OF A MEMBER GOES THROUGH THE TRANSPORT'S THREE (`ddjp_699`, members on request: `memberIn`, `memberEventIn`,
  // `membersOf`), which say "cannot tell" for a room whose members are not loaded; the scan below asks `membersReady` first.
  function _memberIs(room, userId) {
    try { const m = B1MatrixBridge.memberIn(room, userId, "direct messages"); return m ? (m.membership || null) : null; }
    catch (e) { return null; }
  }
  function _lastActive(room) {
    try { return room.getLastActiveTimestamp ? (Number(room.getLastActiveTimestamp()) || 0) : 0; } catch (e) { return 0; }
  }
  // THE INVITE'S MARK SURVIVES THE JOIN (ddjp_440). A DM invite carries `is_direct`; joining REPLACES the member
  // event, and the flag survives only in the join's previous content — which the SDK keeps, and which Element
  // reads to decide a room you joined is a DM (`RoomMember.getDMInviter`). Reading only the current content
  // missed every DM accepted anywhere but Element, so it was never recorded and that person's Element listed it
  // as a room while the other side's listed a person. Current content, then the previous content, then unsigned.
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
      // Stops at the SECOND other person: two is already "not a DM", and walking on was quadratic (ddjp_437).
      for (const m of all) {
        if (m && m.userId && m.userId !== me && out.indexOf(m.userId) < 0) out.push(m.userId);
        if (out.length > 1) break;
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
      // CHEAP FIRST (ddjp_437). A room of more than two people is never a DM, and the room summary says how
      // many there are without listing them. The tree before this walked EVERY member of EVERY room, several
      // times per click — measured ~100 ms a scan over ten 3000-member rooms — and the panel froze.
      let count = -1;
      try {
        if (room.getJoinedMemberCount) {
          count = (Number(room.getJoinedMemberCount()) || 0) + (room.getInvitedMemberCount ? (Number(room.getInvitedMemberCount()) || 0) : 0);
        }
      } catch (e) { count = -1; }
      if (count > 2) continue;
      // ITS MEMBERS LOADED FIRST (`ddjp_699`): `membersReady` asks for a room's members when they are not loaded, and the scan
      // runs again when they land (the transport tells the room-list listeners). Until then a room `m.direct` lists is still its
      // person's conversation — its count says one other at most; who is in it answers null, "not loaded", which `pickDMRoom`
      // already ranks below joined and invited — and a room it does not list, known only by its members, is passed by.
      const held = B1MatrixBridge.membersReady(room);
      const others = held ? _othersIn(room, me) : [];
      let peer = listedFor[room.roomId] || null;
      if (others.length > 1) continue;                               // a group room is never a DM
      if (!peer) {
        if (!held) continue;
        if (others.length !== 1) continue;
        if (!_flaggedDirect(room, me) && !_flaggedDirect(room, others[0])) continue;
        peer = others[0];
      }
      out.push({ roomId: room.roomId, userId: peer, other: held ? _memberIs(room, peer) : null, lastTs: _lastActive(room), listed: !!listedFor[room.roomId] });
    }
    return out;
  }

  // Every DM room id this account knows about: Matrix's own mapping, and the rooms Matrix marks direct
  // that the mapping does not list (ddjp_432) — so a conversation Element made is RECEIVED, since scope
  // is the only thing the DM receive filter tests.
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
  // Every joined one-to-one room with this person, and who the person is in a given DM room.
  function dmRoomsWith(userId) { return userId ? _dmCandidates().filter((c) => c.userId === userId) : []; }
  function dmPeerOf(roomId) {
    const c = _dmCandidates().find((x) => x.roomId === roomId);
    if (c) return c.userId;
    const map = _directMap();
    for (const u in map) if (Array.isArray(map[u]) && map[u].indexOf(roomId) >= 0) return u;
    return null;
  }

  // ── WHO A ONE-TO-ONE ROOM IS WITH, OR WHY IT IS NOT ONE (ddjp_438) ─────────────────────────────────
  // For a room THE CALLER already holds as a conversation (its own DM index): nothing else labels a DM
  // reliably — `is_direct` rides on the INVITE and joining replaces it, and `m.direct` is only as good as
  // whichever client wrote it. So this answers from the room itself: joined, and exactly one other person
  // (the summary count, then the members), or the reason it is not — so a refusal can be NAMED.
  function oneToOnePeer(roomId) {
    if (!_c() || !roomId) return { peer: null, reason: "not-loaded" };
    let room = null;
    try { room = _c().getRoom(roomId); } catch (e) { room = null; }
    // Unknown to the client: still on its way before the first sync, GONE after it (ddjp_439) — a room we
    // left is not reloaded by the SDK, so "not loaded yet, try again" would never have become true.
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
    if (!B1MatrixBridge.membersReady(room)) return { peer: null, reason: "not-loaded" };   // its members asked for (`ddjp_699`)
    const others = _othersIn(room, B1MatrixBridge.getUserId());
    if (others.length > 1) return { peer: null, reason: "group" };
    if (others.length !== 1) return { peer: null, reason: "alone" };
    return { peer: others[0], reason: null };
  }
  // Append one room to `m.direct` for a person (the same append-only `_rememberDirect` every path uses).
  function recordDirect(userId, roomId) { return (userId && roomId && _c()) ? _rememberDirect(userId, roomId) : Promise.resolve(); }

  // THE REPLY TARGET — one rule (owner ruling): the MOST RECENTLY ACTIVE room where the other person is
  // joined; failing that, one they are invited to (a conversation you started that they have not
  // accepted); failing that, one whose membership the client has not loaded; NEVER one they left or were
  // banned from, however recent — a message there is read by nobody. Pure over the candidates.
  function pickDMRoom(rooms) {
    const rank = (r) => (r.other === "join" ? 3 : r.other === "invite" ? 2 : r.other == null ? 1 : 0);
    const usable = (rooms || []).filter((r) => r && r.roomId && rank(r) > 0);
    usable.sort((a, b) => (rank(b) - rank(a)) || ((b.lastTs || 0) - (a.lastTs || 0)) || (a.roomId < b.roomId ? -1 : 1));
    return usable.length ? usable[0].roomId : null;
  }

  // Record in `m.direct` the DM rooms Matrix marks direct that it does not list, so Element and this app
  // see the same set. APPEND-ONLY on a copy re-read just before the write, and written only when
  // something is missing: account data has no compare-and-swap, so the less often it is written the
  // smaller the window in which another client's write can be lost.
  async function repairDirect() {
    const missing = _dmCandidates().filter((c) => !c.listed && c.userId);
    if (!missing.length || !_c()) return 0;
    const map = JSON.parse(JSON.stringify(_directMap() || {}));
    let added = 0;
    for (const c of missing) {
      const list = Array.isArray(map[c.userId]) ? map[c.userId] : [];
      if (list.indexOf(c.roomId) < 0) { list.push(c.roomId); map[c.userId] = list; added++; }
    }
    if (!added) return 0;
    try { await B1MatrixBridge.sendThrough("actions", () => _c().setAccountData("m.direct", map)); }   // kind: actions — DM bookkeeping, not paced (`ddjp_697`)
    catch (e) { Logger.warn("MatrixBridge: could not repair m.direct — " + (e && e.message)); return 0; }
    return added;
  }

  // ── EVERY PENDING INVITE, ONE VERDICT EACH (J81; the owner's rulings 8, 14, 16 and 17) ────────────────────────────────
  // THE ONE CLASSIFIER. The lobby, the DM panel and the join step all read it; none classifies on its own, so the three can
  // never disagree about where an invite belongs. Read from the invite's preview (the stripped state the SDK holds for an
  // invited room: its creation record, name, our member event) and from this account's own DDJP rooms (each joined space's
  // channel list and its creator). In order:
  //   ROOM        — the creation record says `type: "m.space"` with `ddjp_mode`: the lobby's room invitations.
  //   CHANNEL     — the record carries `ddjp_room` or `ddjp_kind`, OR a DDJP room this account has joined lists it. VERIFIED
  //                 only when all four hold: the mark is complete (a room, and a kind that room's engine plan has); this
  //                 account has joined that room; the room lists this channel; the channel's creator is the room's creator.
  //                 The mark alone proves nothing — anyone can create a room naming yours — the room's own list proves it,
  //                 and only its creator can write that list. Verified: the join step takes it while its room runs on this
  //                 tab, otherwise it waits. Not verified: never a DM, never accepted automatically; it waits under its
  //                 room's invitation when that room is a pending invite from the same creator (`waitsUnder`), and is
  //                 otherwise "not confirmed", with its reason, Decline only.
  //   OTHER       — everything else, a person's DM, a group room, another app's space: the DM panel, and ONLY these (17).
  //   UNREADABLE  — no creation record in the preview at all: fails closed, never accepted, never a DM (design §7).
  // No member count decides anything here (ruling 8e); for OTHER it only sets the warning. `tests/check-invite-kinds.js`.
  // A ROOM'S CREATION RECORD AND MEMBERSHIP, BY ITS ID, THROUGH THE TRANSPORT'S ROOM-FACT READS (`ddjp_701`: the table's
  // `create` and `me`; the room object the SDK holds for that id is the one these read).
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
  // This account's DDJP rooms, joined and invited, each with its creator (and, joined, the channels it lists).
  function _ddjpRooms() {
    const joined = Object.create(null), invited = Object.create(null);
    let rooms = [];
    try { rooms = B1MatrixBridge.roomIds() || []; } catch (e) { rooms = []; }   // by id (`ddjp_701`)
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
  // Invite-preview room summaries, fetched once per invite (the warning, D5). `state`: "pending" | "ok" | "unavailable".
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
    const out = { roomId: room.roomId, name: room.name || null, from: null, ts: 0, direct: false,
      verdict: null, room: null, kind: null, mode: null, verified: false, waitsUnder: null, why: null, create: null,
      people: { joined: 0, invited: 0 }, summary: null, warn: null };
    try {
      const ev = B1MatrixBridge.memberEventIn(room, me, "an invite's preview");   // this account's own: always held (`ddjp_699`)
      const c = ev && ev.getContent ? ev.getContent() : null;
      out.direct = !!(c && c.is_direct);
      out.from = (ev && ev.getSender) ? (ev.getSender() || null) : null;
      out.ts = (ev && ev.getTs) ? (Number(ev.getTs()) || 0) : 0;
    } catch (e) { /* read what can be read */ }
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
      try { out.push(_classifyRoom(r, mine, me)); } catch (e) { /* one unreadable invite never hides the rest */ }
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

  // ── ACCEPTING A DM-PANEL INVITE: ONE ROOM, READ BEFORE JOINING, RECORDED ONLY IF ONE-TO-ONE (J81, D6, ruling 17) ───────
  // The inviter and the invite's "direct" mark are read from OUR invite BEFORE joining: read afterwards (as before J81) the
  // join's own member event could answer, and the conversation was filed under this account's own id. Only an invite the
  // classifier calls OTHER is accepted here — a DDJP invite never joins through the DM panel (ruling 17). After the join,
  // the room is read: one-to-one with the inviter → recorded in `m.direct` (a conversation); a group → joined, NOT
  // recorded, said so (D6); unreadable within the wait → recorded only if the inviter's app marked it direct.
  async function acceptDMInvite(roomId) {
    if (!_c() || !roomId) throw new Error("acceptDMInvite: no room");
    const v = classifyInvite(roomId);
    if (!v) throw new Error("acceptDMInvite: no pending invite to " + roomId);
    if (v.verdict !== "other") throw new Error("acceptDMInvite: not a DM-panel invite (" + v.verdict + (v.why ? ": " + v.why : "") + ")");
    const from = v.from, direct = v.direct;
    // ONE AT A TIME (the owner's rule, `ddjp_689`): a chat invite's join waits its turn at the transport's door like every other.
    await B1MatrixBridge.inTurn("accepting a chat invite", { key: roomId }, (t) => B1MatrixBridge.sendMembership("join", roomId, t));
    const seen = await B1MatrixBridge.waitForJoinedCount(roomId);   // the transport's bounded wait (it owns the timers)
    if (seen.state === "group") return { roomId: roomId, recorded: false, group: true, people: seen.count, userId: from };
    if (!from) {
      Logger.warn("MatrixBridge: joined " + roomId + " but could not identify the inviter — m.direct not updated");
      return { roomId: roomId, recorded: false };
    }
    if (seen.state === "one-to-one" || direct) { await _rememberDirect(from, roomId); return { roomId: roomId, recorded: true, userId: from, unsure: seen.state !== "one-to-one" }; }
    return { roomId: roomId, recorded: false, unknown: true, userId: from };
  }

  // ── DECLINING LEAVES, AND LEAVES THE MAP ALONE — DELIBERATELY ─────────────────────────────
  // The sibling was written with the same one-line shape and only one half was ever driven. Asked
  // directly: should a stale map entry go too?
  //
  // **There is nothing to remove.** An invite this account never accepted was never in `m.direct`
  // — that map is written by whoever STARTS a conversation, which is the whole reason accepting
  // had to write it. So declining has no entry to clean up, and adding a removal here would be
  // code that never runs.
  //
  // What a removal WOULD affect is a room this account started and later left, whose entry
  // `m.direct` keeps. `findDMRoom` already handles that: it skips rooms we are not joined to, so a
  // stale entry offers nothing and sends nowhere. Harmless, and left alone rather than pruned —
  // rewriting account data to tidy a list nobody reads is a write with the user's name on it for
  // no gain.
  async function declineDMInvite(roomId) {
    if (!_c() || !roomId) throw new Error("declineDMInvite: no room");
    await B1MatrixBridge.inTurn("refusing a chat invite", { key: roomId }, (t) => B1MatrixBridge.sendMembership("leave", roomId, t));   // one at a time
    return roomId;
  }

  // The room id for a conversation with `userId`, or null. Only a room we are still joined to
  // counts: `m.direct` keeps entries for rooms the account has left, and offering one of those
  // as the live conversation sends into a room nobody reads.
  // (ddjp_432) The candidates are every joined one-to-one room with them, not only `m.direct`'s, and the
  // choice among several is `pickDMRoom` — so an invisible Element room no longer makes the Message
  // button create another, and a room they left is never the answer.
  function findDMRoom(userId) {
    if (!userId || !_c()) return null;
    return pickDMRoom(dmRoomsWith(userId));
  }

  async function _rememberDirect(userId, roomId) {
    const map = _directMap();
    const list = Array.isArray(map[userId]) ? map[userId].slice() : [];
    if (list.indexOf(roomId) < 0) list.push(roomId);
    map[userId] = list;
    try { await B1MatrixBridge.sendThrough("actions", () => _c().setAccountData("m.direct", map)); }   // kind: actions — not paced
    catch (e) { Logger.warn("MatrixBridge: could not record m.direct — " + (e && e.message)); }
  }

  async function createDM(userId) {
    if (!_c()) throw new Error("MatrixBridge: not logged in");
    if (!userId) throw new Error("MatrixBridge: createDM needs a user id");
    const res = await B1MatrixBridge.sendThrough("build", () => _c().createRoom({   // kind: build — a room made (a DM's), paced (`ddjp_697`)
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
    await _rememberDirect(userId, roomId);
    return roomId;
  }


  // --- Avatar cache ---
  // Fetches each user's avatar exactly once, converts mxc:// to an HTTPS
  // thumbnail URL, and caches the result (null = no avatar / failed). Fires
  // _avatarListeners when a profile updates so the UI can re-render.
  // Thumbnail size 96px — small enough to be cheap, big enough for 2x screens.
  const AVATAR_SIZE = 96;
  const _avatarCache = {};   // userId -> blob/HTTP URL string | null
  const _avatarMxc = {};     // userId -> last mxc loaded (dedups repeat change events)
  const _avatarFrom = {};    // userId -> where the picture shown came from: "member" (a member event) or "profile" (`ddjp_700`)
  const _avatarGen = {};     // userId -> its newest load's number: an older load answering later is dropped (`ddjp_700`)
  const _avatarListeners = [];
  function onAvatarChange(fn)  { if (fn && !_avatarListeners.includes(fn)) _avatarListeners.push(fn); }
  function offAvatarChange(fn) { const i = _avatarListeners.indexOf(fn); if (i >= 0) _avatarListeners.splice(i, 1); }
  function _fireAvatarChange(userId) {
    for (const fn of _avatarListeners) { try { fn(userId); } catch (e) {} }
  }

  // Parse "mxc://server/mediaId" -> { server, mediaId } or null.
  function _parseMxc(mxc) {
    if (typeof mxc !== "string" || mxc.indexOf("mxc://") !== 0) return null;
    const rest = mxc.slice("mxc://".length);
    const slash = rest.indexOf("/");
    if (slash < 0) return null;
    return { server: rest.slice(0, slash), mediaId: rest.slice(slash + 1) };
  }

  // Returns the cached avatar URL (a blob: object URL) for userId, or null.
  // On a cache miss it kicks off an async authenticated fetch and fires
  // _fireAvatarChange when the blob URL is ready — so the UI updates then.
  // Subsequent calls return the cached value synchronously.
  function getAvatarUrl(userId) {
    if (!userId || !_c()) return null;
    if (userId in _avatarCache) return _avatarCache[userId];
    _avatarCache[userId] = null;   // mark in-flight so we don't double-fetch
    _loadAvatar(userId);
    return null;
  }

  // Async loader. Resolves the user's mxc (local store or profile fetch),
  // then downloads the thumbnail WITH the access token and caches a blob URL.
  // Plain <img src> can't send an auth header, and matrix.org now requires
  // authenticated media — so we fetch the bytes ourselves and hand the UI a
  // local blob: URL it can render. Falls back to the legacy unauthenticated
  // endpoint for older homeservers that don't enforce auth.
  // ── WHERE A PICTURE COMES FROM (`ddjp_700`, the owner's plan, part 4: presence no longer asked for; `main/05-matrix.md`
  // §Asking Matrix less) ───────────────────────────────────────────────────────────────────────────────────────────────────
  // A person's picture is their MEMBER EVENT's, in a room this account shares with them whose members are held: Matrix updates
  // that event in every room they are in when they change it, the SDK says so ("RoomState.members", `_watchAvatarChanges`), and
  // it is how other clients show pictures. The open room's own rooms are asked first, then any other. A room whose members are
  // not loaded yet is passed by — this read asks no load and is no early read (`membersHeld`; `check-ask-less` A). A person in
  // no such room — a DM search's suggestion, a sender in a room not loaded — keeps the profile lookup (`getProfileInfo`), as
  // before. Answers { mxc, roomId } (mxc null: no picture set there), or null when no such room holds them.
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
      if (userId !== me && !B1MatrixBridge.membersHeld(room)) continue;   // this account's own is always held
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
    // 1. Which picture. A fresh hint — a member event's, or this account's own upload — is authoritative. Without one, the
    //    member event (`_memberPicture`, above), and only for a person in no room whose members are held the profile, asked
    //    of the server. (The store's `getUser(id).avatarUrl`, the last fallback before `ddjp_700`, went: it is filled by the
    //    presence the sync no longer brings, and a member event it copied is read above, directly. Before `ddjp_700` a
    //    picture was the profile's first, because the store "lags a user's actual profile" (#10) — the member events
    //    themselves do not: a change updates them, and their listener below swaps the picture.)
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
        if (gen !== _avatarGen[userId]) return;   // a member's picture took over while the profile was asked
      }
    }
    _avatarMxc[userId] = mxc;
    _avatarFrom[userId] = from;
    if (!mxc) {
      // No avatar (never had one, or it was just removed). Clear to null and
      // notify so the UI can fall back to initials if it was showing a picture.
      if (_avatarCache[userId]) _setAvatar(userId, null);
      else _avatarCache[userId] = null;
      return;
    }

    const parts = _parseMxc(mxc);
    const base = _c().baseUrl || (_c().getHomeserverUrl ? _c().getHomeserverUrl() : null);
    const token = _c().getAccessToken ? _c().getAccessToken() : null;

    // 2. Preferred path: authenticated media endpoint (Matrix 1.11+, MSC3916),
    //    fetched with the bearer token and turned into a local blob: URL.
    if (parts && base && token) {
      const authUrl = base.replace(/\/$/, "") +
        "/_matrix/client/v1/media/thumbnail/" + encodeURIComponent(parts.server) +
        "/" + encodeURIComponent(parts.mediaId) +
        "?width=" + AVATAR_SIZE + "&height=" + AVATAR_SIZE + "&method=crop";
      try {
        const res = await _countedFetch(authUrl, { headers: { Authorization: "Bearer " + token } });   // counted (above)
        if (res.ok) {
          const blob = await res.blob();
          if (gen !== _avatarGen[userId]) return;   // a newer picture is on its way: this one is not shown
          _setAvatar(userId, URL.createObjectURL(blob));
          return;
        }
        Logger.debug("Avatar: authed media " + res.status + " for " + userId);
      } catch (e) {
        Logger.debug("Avatar: authed media fetch failed for " + userId + ": " + e.message);
      }
    }

    // 3. Fallback: legacy unauthenticated URL (older homeservers). If this also
    //    fails to load, the UI's onerror handler shows initials.
    try {
      const legacy = _c().mxcUrlToHttp(mxc, AVATAR_SIZE, AVATAR_SIZE, "crop");
      if (gen !== _avatarGen[userId]) return;
      if (legacy) { _setAvatar(userId, legacy); return; }
    } catch (e) {
      Logger.debug("Avatar: legacy mxcUrlToHttp failed for " + userId + ": " + e.message);
    }
  }

  // Cache a resolved avatar URL and notify listeners. Revokes a prior blob URL
  // for this user so we don't leak object URLs across profile changes.
  function _setAvatar(userId, url) {
    const prev = _avatarCache[userId];
    if (prev && typeof prev === "string" && prev.indexOf("blob:") === 0 && prev !== url) {
      try { URL.revokeObjectURL(prev); } catch (e) {}
    }
    _avatarCache[userId] = url;
    _fireAvatarChange(userId);
  }

  // Re-fetch a user's avatar in response to a live change event, using the FRESH
  // mxc the event carried (authoritative). De-dups: if the new mxc resolves to a
  // value we already have, _loadAvatar still produces a new blob and _setAvatar
  // fires once — cheap for a one-off profile change. Pass mxc=null when unknown
  // and it falls back to a server profile fetch.
  function _refetchAvatar(userId, mxc) {
    if (!userId) return;
    // Track the last mxc we loaded per user so a burst of identical membership
    // events (common on sync) doesn't re-download the same picture repeatedly.
    if (mxc && _avatarMxc[userId] === mxc) return;   // already loaded this exact avatar
    _avatarMxc[userId] = mxc || null;
    delete _avatarCache[userId];
    _loadAvatar(userId, mxc || null);
  }

  // Upload a new profile picture for the current user from a File/Blob.
  // Validates type + size, uploads to the (authenticated) media repo via the
  // SDK, sets it as the account's global avatar, then busts our own cache so
  // the new picture shows immediately. Returns { ok: true } or
  // { ok: false, reason } — never throws, so the UI can show a clean message.
  // Note: this sets the GLOBAL Matrix avatar (every room/client), matching how
  // standard clients behave — it is not scoped to this DDJP room.
  const AVATAR_MAX_BYTES = 8 * 1024 * 1024;   // 8MB — generous for a profile pic
  async function uploadAvatar(file) {
    if (!_c()) return { ok: false, reason: "not connected" };
    if (!file) return { ok: false, reason: "no file selected" };
    if (!file.type || file.type.indexOf("image/") !== 0) {
      return { ok: false, reason: "please choose an image file" };
    }
    if (file.size > AVATAR_MAX_BYTES) {
      return { ok: false, reason: "image is too large (max " + (AVATAR_MAX_BYTES / 1024 / 1024) + "MB)" };
    }
    // 1. Upload the bytes — SDK handles the auth + endpoint. Returns an mxc URL.
    let mxc = null;
    try {
      const res = await _c().uploadContent(file, { type: file.type, name: file.name || "avatar" });   // kind: none — the picture's upload has no line (the owner's, `ddjp_697`); its note says how it went // no-media-ok: account avatar — account-level exception, never touches the Spine (docs/main/02-architecture.md)
      // uploadContent returns either { content_uri } or the uri string depending on SDK version.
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
    // 2. Set it as the account avatar.
    try {
      await _c().setAvatarUrl(mxc);   // kind: none — the picture (the owner's: no line); not paced
    } catch (e) {
      Logger.warn("MatrixBridge: setAvatarUrl failed: " + (e && e.message));
      return { ok: false, reason: "the picture uploaded but updating your profile failed" };
    }
    // 3. Bust our own cache and re-fetch so the new picture appears at once.
    const me = B1MatrixBridge.getUserId();
    if (me) { _refetchAvatar(me, mxc); }
    Logger.info("MatrixBridge: avatar updated");
    return { ok: true };
  }

  // A MEMBER EVENT'S PICTURE, SHOWN (`ddjp_700`): from "RoomState.members", the SDK's word for every member event in a room this
  // account is in — live from the sync, and each member a room's load brings. Only a picture already shown somewhere is
  // touched (its first showing reads the members itself). It is swapped when this room's event CHANGED the picture (its
  // previous event said otherwise), or when the one shown is not a member's yet (the profile's, or still loading) — so the
  // members an opening loads replace what was shown before they landed, and a person with a different picture in another
  // room, unchanged there, does not flip it back.
  function _onMemberPicture(event, member) {
    const userId = member && member.userId;
    if (!userId || !event || typeof event.getContent !== "function") return;
    let content = {}, prev = {};
    try { content = event.getContent() || {}; } catch (e) { content = {}; }
    if (content.membership !== "join") return;   // a leave or an invite says nothing about the picture shown
    if (!(userId in _avatarCache)) return;
    const mxc = (typeof content.avatar_url === "string" && content.avatar_url) ? content.avatar_url : null;
    if (_avatarFrom[userId] && _avatarMxc[userId] === mxc) return;   // the picture shown already
    try { prev = (typeof event.getPrevContent === "function" && event.getPrevContent()) || {}; } catch (e) { prev = {}; }
    const was = (typeof prev.avatar_url === "string" && prev.avatar_url) ? prev.avatar_url : null;
    if (_avatarFrom[userId] === "member" && was === mxc) return;
    if (mxc) { _refetchAvatar(userId, mxc); return; }
    // The picture removed: initials, at once.
    _avatarGen[userId] = (_avatarGen[userId] || 0) + 1;
    _avatarMxc[userId] = null;
    _avatarFrom[userId] = "member";
    _setAvatar(userId, null);
  }

  // Bust the cache and re-notify when a user's profile picture changes live. Called inside start() after the client is ready.
  // WHAT matrix-js-sdk 41.8.0 EMITS FOR A PICTURE CHANGE (`ddjp_700`, run against the SDK itself: `check-picture-path` S): a
  // member event whose `avatar_url` changed, membership and name the same, raises "RoomState.members" and "RoomState.events"
  // only. "RoomMember.membership" fires when the MEMBERSHIP changes; "RoomMember.avatarUrl" is no event of this SDK
  // (`RoomMemberEvent` is membership, name, powerLevel, typing); "User.avatarUrl" fires on a PRESENCE event (`User.
  // setPresenceEvent`) and on the SDK's own synthesis after this account sets its picture — never on a member event (the store
  // copies a member's picture onto its User silently). So the change is heard on "RoomState.members"; the two that never heard
  // it went, and presence with them.
  function _watchAvatarChanges() {
    if (!_c()) return;
    _c().on("RoomMember.membership", (event, member) => {
      // New member joined — pre-warm their avatar (mxc from the membership).
      if (member && member.membership === "join") {
        const mxc = member.getMxcAvatarUrl ? member.getMxcAvatarUrl() : null;
        _refetchAvatar(member.userId, mxc);
      }
    });
    _c().on("RoomState.members", (event, state, member) => { _onMemberPicture(event, member); });
  }

  // ===== Encryption setup — cross-signing, secret storage, key backup (Topic 2) =====
  // All SDK crypto lives here. ui/screens.js renders the recovery-key screens but never
  // touches the SDK; app.js (ensureEncryption) orchestrates between them.
  // Accounts and the original recovery key are created in Element — DDJP only unlocks
  // an existing identity, or (as a last resort) resets to a new one. See the project SECURITY policy doc.

  // The SDK calls this whenever it needs the secret-storage key (to read/write
  // cross-signing keys or the backup key). We return the key the user entered or the
  // one we just generated; null makes the SDK surface a recoverable error, not hang.
  async function _getSecretStorageKey({ keys }) {
    if (!_ssKey) return null;
    const keyId = Object.keys(keys)[0];
    return [keyId, _ssKey];
  }

  // UIA callback for uploading cross-signing keys (a protected endpoint, so the
  // server re-checks auth). We reuse the login password. On a restored session no
  // password is held, so this asks the user to log in again before changing setup.
  async function _authUploadDeviceSigningKeys(makeRequest) {
    if (!_loginPassword) {
      throw new Error("Please log out and log in again before changing encryption setup.");
    }
    await makeRequest({
      type: "m.login.password",
      identifier: { type: "m.id.user", user: _c().getUserId() },
      password: _loginPassword,
    });
  }

  // ══ SECURE CHAT: ITS START, ITS OWN TRYING, AND ITS ONE DOOR (773) ══════════════════════════════════════════════════
  // The owner's (his thirtieth): "Each transport does its own trying (reconnect, quiet re-sign-in, restarting secure chat)
  // inside its own module, and tells the rest of the app only in shared words". So:
  //   · START-UP makes one try (`_initCrypto`, called by the transport's `start` before the sync). It no longer renews the
  //     sign-in first or between tries: the crypto start asks nothing that needs it, and a forced renewal on every try would
  //     replace the refresh token under another tab of this account.
  //   · ON FAILURE THE RETRY STARTS BY ITSELF, in every tab — the lobby and the bot's included, since this module is the
  //     account's and both engines share it — spaced by the one rule (`core/retry.js`, `Retry.loop`), and stops when a try
  //     works, the account changes or the session ends.
  //   · A TRY WORKS ONLY WHEN RECEIVING WORKS: the crypto is up AND handed to the running sync (`_sdkHandOver`, the
  //     library-reach block below). Before 773 a late start left the sync without it: the banner went while nothing could
  //     be read or sent. `cryptoAvailable()` answers that, and nothing less.
  //   · IT SAYS SO IN SHARED WORDS (`core/sharedwords.js`), through the transport's report list (`B1MatrixBridge._tellReport`,
  //     heard above the transport as `MiddleLayer.on("report")`): "trying" at each wait, "back" when receiving works.
  //   · `retryCrypto()` IS "TRY NOW" (Reconnect): one try at once; on failure the spacing starts again from its first wait.
  let _cryptoLoop = null;       // `Retry.loop` while secure chat is off
  let _ending = false;          // the session is being ended (`_endDeadSession`): nothing restarts
  let _endOwed = false;         // its end was heard while the client started; the rest of the ending waits (773-fix2)

  // THE TEST SWITCH (the owner's staging check, `LIVE-CHECKS.md` §16; his Q8: kept, guarded, until step 8's test transport can
  // do the same, then removed). Set only by a person, in the tab's own storage: `sessionStorage.setItem(TEST_SWITCH, "3")`.
  // While it is above 0, each secure-chat try fails before the library is asked and counts it down by one. READ HERE AND
  // NOWHERE ELSE, never from the address, the hash or anything Matrix carries; its only write is this countdown
  // (`check-test-switch`).
  const TEST_SWITCH = "ddjp_test_secure_chat_fail";
  function _testSwitchFails() {
    const st = _tabStore();
    let n = 0;
    try { n = st ? parseInt(st.getItem(TEST_SWITCH), 10) : 0; } catch (e) { n = 0; }
    if (!(n > 0)) return false;
    try { st.setItem(TEST_SWITCH, String(n - 1)); } catch (e) { /* the switch counts down where it can */ }
    return true;
  }

  // A REPORT, in shared words, to the transport's list. A missing table is said, never thrown: a report is never worth a start.
  function _report(kind, state, detail) {
    if (typeof SharedWords === "undefined") { Logger.error("MatrixBridge: the shared words (core/sharedwords.js) are not loaded — no report for " + kind); return; }
    try { B1MatrixBridge._tellReport(SharedWords.report(kind, state, detail)); } catch (e) { Logger.warn("MatrixBridge: a report failed — " + (e && e.message)); }
  }

  // ONE TRY: the crypto up (if it is not), then the hand-over. `{ ok }`, or `{ ok: false, reason, why }`: `reason` in plain
  // shared words (it reaches the spacing rule's log and the "trying" report's `detail`); `why` the transport's own words,
  // the library's text included, for this file's own log lines only (his thirty-ninth, item 4).
  async function _cryptoTry() {
    const c = _c();
    if (!c) return { ok: false, reason: "not signed in", why: "no client" };
    if (_testSwitchFails()) { const t = "the test switch is on (" + TEST_SWITCH + ")"; return { ok: false, reason: t, why: t }; }
    try {
      if (!(c.getCrypto && c.getCrypto())) {
        const uid = c.getUserId();
        const opts = { cryptoDatabasePrefix: _cryptoDbPrefix(uid) };
        try { const pk = await _pickleKey(uid); if (pk) opts.storageKey = pk; } catch (e) {}
        await matrixcs.loadCrypto();
        const left = await _storeOfAnotherDevice(c, uid);   // the backstop (773-fix2, below): a store another device left
        if (left) return left;
        _holdStore(c);   // the client opens the account's encryption store here: this tab holds it until the client stops
        try { await c.initRustCrypto(opts); } catch (e) {
          if (_sdkStoreIsAnotherDevice(e)) { _noteStoreDevice(uid, STORE_OTHER); await _releaseStore(); }   // the next try deletes it
          throw e;
        }
        // A START THAT FINISHED AFTER ITS SESSION ENDED, OR AFTER A NEW SIGN-IN REPLACED ITS CLIENT (773-fix2): the stop came
        // before the crypto existed, so the store it opened is closed again here — no connection of this tab is left open on it.
        if (_ending || c !== _c()) { try { c.stopClient(); } catch (e) { /* stopped */ } return { ok: false, reason: "the session ended", why: "the session ended during the start" }; }
        _noteStoreDevice(uid, c.getDeviceId ? c.getDeviceId() : null);   // whose store it is (the backstop, below)
        // Default Rust-crypto policy: messages are encrypted to every device in the room,
        // including unverified ones, so a send is never blocked on an unverified device.
        // Cross-signing + recovery-key verification is handled by the Topic 2 flow.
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
  // A LATER TRY (the retry's, or "try now"): the library's own words, when a try failed with them, go to this file's log
  // here, never into a report or the spacing rule's log.
  async function _cryptoTryLogged() {
    const r = await _cryptoTry();
    if (!r.ok && r.why && r.why !== r.reason) Logger.warn("MatrixBridge: secure chat's try failed — " + r.why);
    return r;
  }

  // START-UP'S ONE TRY (the transport's `start`, before the sync). On failure the retry starts by itself; `{ ok }` is
  // returned as before, and start-up goes on either way (the app loads without secure chat; the banner says so).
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

  // Is secure chat up — RECEIVING, not only the crypto started (above)? Read from the client, never kept: the crypto is up,
  // and either no sync runs yet (`startClient` takes it at its start) or the running sync holds it (`_sdkSyncHasCrypto`).
  // Read by the banner when it is drawn and before a send (`Chat.cryptoReady`).
  function cryptoAvailable() { const c = _c(); return !!(c && c.getCrypto && c.getCrypto() && _sdkSyncHasCrypto(c, true)); }

  // TRY NOW (Reconnect): one try at once. Resolves true if receiving works afterwards; the banner's Reconnect then falls
  // back to today's leave-and-reload when it is false (his Q3).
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

  // ══ A SIGN-IN THAT DIED: THE MATRIX SIDE ENDS ITS OWN SESSION (773; his Q1 (a), Q21) ═══════════════════════════════
  // Heard by the transport (`Session.logged_out`, or the sync's `M_UNKNOWN_TOKEN` error) at start-up or later, and told here
  // through the account host's `sessionEnded`: ONE PATH for both. Nothing above the transport calls this or anything like
  // it (`check-dead-signin-start`); `app.js` only reacts to the shared word.
  //   1. THE TWO-TAB GUARD, again: the saved sign-in is read once more. If it no longer holds the pair this client was refused
  //      with — another tab of this account renewed or signed in — this tab clears NOTHING: it stops its own dead client and
  //      says "needs me" (a reload takes the saved sign-in).
  //   2. Else the client stops (which closes its encryption store) and this tab lets go of its hold on the store (below), and
  //      the browser is asked who else holds it. ANOTHER TAB HOLDS IT: nothing is cleared — not the store, and not the saved
  //      sign-in either, which that tab may be about to renew in place (it saves a renewal over the saved sign-in it reads);
  //      logged, and "needs me" still comes. The last tab of a dead session to end clears it.
  //   3. NO OTHER HOLDER: the saved sign-in (its blob and the active pointer; the account list entry and the account's app
  //      data stay) is removed by COMPARE-AND-DELETE — re-read and removed in one synchronous step, only while it is still
  //      the raw value the dead pair was read from, so a newer pair saved meanwhile (a sign-in in another tab, before its
  //      crypto start holds the store) is never removed. Then the account's encryption store is deleted (his Q21: the next
  //      sign-in is a new device, which cannot open another device's store), TIME-BOXED (`Retry.within`): a holder that took
  //      no hold never makes this wait forever; it is logged, and the browser deletes the store when it is let go. "Cleared"
  //      is logged only when every deletion answered success (773-fix2): one the browser calls "blocked" (a connection still
  //      open) is waited for within the box and, still blocked, logged as not done with why. This tab's own connection is
  //      closed first: its client stops above, and a crypto start that finishes after the end closes again (`_cryptoTry`).
  //   4. A BROWSER WITH NO WEB LOCKS (old, or a page that is not a secure context): who holds the store cannot be asked, so
  //      the saved sign-in is still removed by compare-and-delete and the store is deleted by nothing; logged. Its cost: the
  //      next sign-in on that browser, a new device, may not start secure chat (the store is the old device's; Q11's kind).
  //   5. Only then "needs me: sign in again" (`signed-out`), its `detail` in plain words (soft or not); the server's own code
  //      goes to this file's log line, never into the report (his thirty-ninth, item 4).
  // THE STORE'S HOLD (the rule: never delete an encryption store a live tab may hold). Every tab whose client opens the
  // account's encryption store holds the browser's Web Lock named for that store (`navigator.locks`, mode "shared") for as
  // long as its client runs: taken where the crypto starts (`_cryptoTry`), let go wherever the client stops (`logout`,
  // `switchAccount`, step 2 here) and by the browser when the page closes. No messages between tabs: the browser only
  // answers who holds the lock (`check-two-tab-signin` PART D).
  const STORE_DELETE_WAIT_MS = 5000;
  const STORE_HOLD_WAIT_MS = 1000;
  const STORE_LOCK = "ddjp-store-held:";
  let _storeHold = null;   // { client, name, release, letGo, done }: this tab's hold, while its client runs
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
  // Lets go of this tab's hold; resolves once the browser has let go of it (time-boxed: a hold still shown counts as another
  // tab's, which keeps the store — the safe side).
  async function _releaseStore() {
    const h = _storeHold;
    _storeHold = null;
    if (!h) return;
    h.letGo = true;
    if (h.release) h.release();
    try { if (typeof Retry !== "undefined") await Retry.within(h.done, STORE_HOLD_WAIT_MS); else await h.done; } catch (e) { /* let go either way */ }
  }
  // Does another tab hold the account's store? true, false, or null when the browser cannot say (no Web Locks).
  async function _storeHeldElsewhere(uid) {
    const L = _webLocks();
    if (!L || !uid) return null;
    try {
      const q = await L.query();
      const name = _storeLockName(uid);
      return [].concat((q && q.held) || [], (q && q.pending) || []).some((l) => l && l.name === name);
    } catch (e) { return null; }
  }
  // An earlier client of this tab, replaced by a new sign-in (`_setC`): stopped (its store closes) and its hold let go.
  function _retire(c) {
    try { if (c.stopClient) c.stopClient(); } catch (e) { /* stopped already */ }
    if (_storeHold && _storeHold.client === c) _releaseStore();
    Logger.info("MatrixBridge: a new sign-in replaces this tab's earlier client — it is stopped and its encryption store closed");
  }

  // ── THE BACKSTOP: A STORE ANOTHER DEVICE OF THIS ACCOUNT LEFT (773-fix2; his staging test of 773-fix1, bug 1, his words: "a
  // sign-in that finds a store left by another device of mine, which no tab holds, deletes it, starts fresh and asks for my
  // key") ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  // The account's encryption store is one per account in this browser (`_cryptoDbPrefix`), and a device opens only its own:
  // the library refuses another device's (`_sdkStoreIsAnotherDevice`). WHOSE STORE IT IS is recorded when a crypto start works
  // (`STORE_DEVICE`, in the browser's storage, shared by its tabs as the saved sign-in is) and read BEFORE the store is opened:
  // opening it first would leave this tab's own connection to it open (the library does not close a store it failed to start
  // from until the browser frees it), and that connection would block the deletion. A store recorded for another device is:
  //   · held by a tab (the Web Lock query, `_storeHeldElsewhere`): kept, and logged; this try fails and the retry asks again;
  //   · held by no tab: deleted — only when the browser says it is gone — and this start goes on, fresh; the start-up's
  //     encryption check then asks for the key (`app.js` `ensureEncryption`), as for any new device;
  //   · in a browser that cannot say (no Web Locks): kept, and logged.
  // A store with no record (made before this rule) is found by the library's refusal itself: the record then says "another
  // device", and the next try takes the steps above.
  const STORE_DEVICE = "ddjp_store_device__";
  const STORE_OTHER = "(another device)";
  function _storeDevice(uid) { try { return localStorage.getItem(STORE_DEVICE + uid); } catch (e) { return null; } }
  function _noteStoreDevice(uid, dev) { try { if (uid && dev) localStorage.setItem(STORE_DEVICE + uid, dev); } catch (e) { /* unrecorded */ } }
  async function _storeOfAnotherDevice(c, uid) {
    const was = _storeDevice(uid), dev = (c && c.getDeviceId) ? c.getDeviceId() : null;
    if (!was || !dev || was === dev) return null;
    if (_storeHold) await _releaseStore();   // this tab's own hold says nothing about another tab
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
    try { localStorage.removeItem(STORE_DEVICE + uid); } catch (e) { /* the next start records it */ }
    Logger.info("MatrixBridge: " + left + " and no tab held it — " + (v.names.length ? "deleted" : "none was there") + "; secure chat starts fresh (the key is asked for)");
    return null;
  }
  // Why a deletion is not done, in this file's own words, from what `_deleteCryptoDbs` answered (or its time box).
  function _whyNotDeleted(gone) {
    if (!gone || !gone.done) return "still blocked after " + (STORE_DELETE_WAIT_MS / 1000) + " s (a connection to it is still open); the browser deletes it when that connection closes";
    if (gone.error) return "it threw — " + ((gone.error && gone.error.message) || "unknown");
    const v = gone.value;
    if (v && v.failed && v.failed.length) return "the browser refused it (" + v.failed.join(", ") + ")";
    return "unknown (no answer was recorded)";
  }
  async function _endDeadSession(how) {
    // HEARD WHILE THE CLIENT STARTS (773-fix2; the transport's `start` says so with `owed`): from now on nothing restarts and
    // no renewal is asked of the server (`_tokenRefreshFunction`); the rest of the ending waits for the transport's second
    // call, when the start has returned and the client's stop holds.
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
    // THE CLIENT STOPS AT ONCE (773-fix2), before anything here waits: a stopped client asks the server nothing more, and its
    // encryption store closes. Both branches below stop it, so the order changes nothing else.
    try { if (c && c.stopClient) c.stopClient(); } catch (e) {}
    let raw0 = null, saved = null;   // the raw stored value the dead pair is read from: the compare-and-delete's reference
    try { raw0 = key ? localStorage.getItem(key) : null; } catch (e) { raw0 = null; }
    try { saved = raw0 ? await _decodeSession(raw0) : null; } catch (e) { saved = null; }
    const same = !!saved && (!saved.userId || saved.userId === uid) &&
      ((dead.refreshToken && saved.refreshToken === dead.refreshToken) || (!dead.refreshToken && saved.accessToken === dead.accessToken));
    await _releaseStore();
    if (saved && !same) {
      Logger.info("MatrixBridge: the saved sign-in is newer than the one that ended (another tab) — nothing cleared");
    } else {
      const elsewhere = await _storeHeldElsewhere(uid);
      if (elsewhere === true) {
        Logger.info("MatrixBridge: another tab of this account still holds its encryption store — nothing cleared here; the last tab of this session to end clears it");
      } else {
        // COMPARE-AND-DELETE, ONE SYNCHRONOUS STEP: nothing awaited between the re-read and the removal.
        let cleared = false;
        try {
          if (key && localStorage.getItem(key) === raw0) {
            if (raw0 !== null) localStorage.removeItem(key);   // this account's saved sign-in; its list entry stays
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
          // "CLEARED" ONLY WHEN THE STORE IS GONE (773-fix2; his staging test of 773-fix1, bug 1): every deletion asked answered
          // success. A blocked one is not done (`_deleteCryptoDbs` logs why when the browser says it), nor a refused one.
          if (gone.done && gone.value && gone.value.gone) Logger.info("MatrixBridge: the ended session's saved sign-in and encryption store cleared");
          else Logger.warn("MatrixBridge: the ended session's saved sign-in cleared; its encryption store NOT deleted — " + _whyNotDeleted(gone));
        }
      }
    }
    // A NEW SESSION STARTED MEANWHILE (773-fix2): an in-page sign-in during the steps above replaced this client. "Signed out" is
    // this session's word only, so it is not told: the new session would wear it (`B1MatrixBridge._tellReport` keeps it).
    if (c && c !== _c()) { Logger.info("MatrixBridge: a new sign-in started while this session ended — its \"signed out\" is not told"); return; }
    _report("signed-out", "needsMe", "the server ended this session" + (soft ? " (soft)" : ""));
  }

  // ══ LIBRARY REACH: BEGIN — every reach into the library's insides, in this one block (773; his "Library internals: yes.
  // Keep every reach into the library in one place on the Matrix side, with the check that pins it") ═══════════════════
  // What is reached and why. None of it changes a library file or rebuilds the vendor bundle; `check-secure-chat-receive`
  // drives all of it against the real SDK, so an SDK upgrade that moves any of it turns that guard red, and
  // `check-library-reach` fails if any other file names these insides.
  //   · `_sdkRenew`: the renewal asked through a short-lived client holding no token (as `login` makes one), so a refused
  //     renewal is the SDK's ordinary refusal and not a wait on itself.
  //   · THE KEPT TO-DEVICE MESSAGES (`_watchClient`): while the running sync has no crypto, the SDK hands each to-device
  //     message over raw (`receivedToDeviceMessage`, `encryptionInfo: null`) and then drops it; a room key sent to this device
  //     in that time would be lost for good, and that sender's later messages unreadable. Kept in memory only (ciphertext
  //     addressed to this device), capped at `KEPT_CAP`, oldest dropped with a log line.
  //   · THE HAND-OVER (`_sdkHandOver`): the kept messages to the crypto (`preprocessToDeviceMessages`, the sync's own hook),
  //     every known encrypted room configured (`onCryptoEvent`, the sync's own hook for a room it first sees), then the
  //     running sync's `syncApi.syncOpts.cryptoCallbacks` set — the sync takes its crypto hooks once, at `startClient`.
  //     Which rooms are encrypted is not read here: each room's encryption event comes through the transport's one door for
  //     room facts (`B1MatrixBridge.encryptionEventIn`, the table's `encryption` row; `check-room-facts` T).
  //   · THE STORE'S REFUSAL OF ANOTHER DEVICE (`_sdkStoreIsAnotherDevice`, 773-fix2): the Rust crypto's own words when a device
  //     opens a store another device of the account made ("the account in the store doesn't match the account in the
  //     constructor: expected <user>:<device>, got …", its `MismatchedAccount`), read so the backstop (above) can act on it.
  const KEPT_CAP = 1000;
  let _kept = [];
  function _sdkStoreIsAnotherDevice(e) { return /account in the store doesn't match the account in the constructor/.test(String((e && e.message) || "")); }
  async function _sdkRenew(baseUrl, refreshToken) {
    const temp = matrixcs.createClient({ baseUrl: baseUrl });
    try { return await temp.refreshToken(refreshToken); }
    finally { try { if (temp.stopClient) temp.stopClient(); } catch (e) {} }
  }
  // Does the running sync hold the crypto hooks? `orNoSync`: also yes when no sync runs yet (it will take them at its start).
  function _sdkSyncHasCrypto(c, orNoSync) { return !!(c && (c.syncApi ? (c.syncApi.syncOpts && c.syncApi.syncOpts.cryptoCallbacks) : orNoSync)); }
  function _watchClient(c) {
    _kept = [];
    _ending = false;
    _endOwed = false;
    if (!c || typeof c.on !== "function") return;
    c.on("receivedToDeviceMessage", (p) => {
      if (_sdkSyncHasCrypto(c) || !p || p.encryptionInfo !== null || !p.message) return;
      _kept.push(p.message);
      if (_kept.length > KEPT_CAP) { _kept.shift(); Logger.warn("MatrixBridge: more than " + KEPT_CAP + " to-device messages kept while secure chat is off — the oldest dropped"); }
    });
    // A dead session, heard by the transport, is ended here (above); the transport tells through the host's `sessionEnded`.
  }
  async function _sdkHandOver(c) {
    const crypto = c.getCrypto();
    if (!c.syncApi) { _kept = []; return { handedOver: false, replayed: 0, rooms: 0 }; }   // not started: `startClient` takes it
    if (_sdkSyncHasCrypto(c)) { _kept = []; return { handedOver: false, replayed: 0, rooms: 0 }; }
    const kept = _kept.splice(0);
    if (kept.length) await crypto.preprocessToDeviceMessages(kept);
    let rooms = 0;
    for (const room of (c.getRooms() || [])) {
      const ev = room ? B1MatrixBridge.encryptionEventIn(room.roomId) : null;   // the state read: the transport's door, not here
      if (ev) { await crypto.onCryptoEvent(room, ev); rooms++; }
    }
    c.syncApi.syncOpts.cryptoCallbacks = crypto;
    return { handedOver: true, replayed: kept.length, rooms: rooms };
  }
  // ══ LIBRARY REACH: END ════════════════════════════════════════════════════════════════════════════════════════════════

  // Report encryption state so app.js can choose a screen: nothing (already
  // verified), "enter your recovery key", or "create one".
  async function encryptionStatus() {
    const crypto = _c() && _c().getCrypto && _c().getCrypto();
    if (!crypto) return { ok: false, reason: "no-crypto" };
    try {
      // Nudge backup on first — a no-op when the secret-storage key isn't loaded
      // this session, but it enables backup if we already unlocked earlier.
      await crypto.checkKeyBackupAndEnable().catch(() => {});
      const [crossSigningReady, hasServerKeys, backupVersion] = await Promise.all([
        crypto.isCrossSigningReady(),
        crypto.userHasCrossSigningKeys(),
        crypto.getActiveSessionBackupVersion(),
      ]);
      const backupActive = !!backupVersion;
      return {
        ok: true,
        // "ready" means the device is cross-signed (verified identity). We do NOT
        // require active key backup: DDJP encryption exists only to stop passive
        // eavesdropping on LIVE chat, and recovering old chat is a non-goal (Element
        // is the archive). Gating on backup would force a recovery-key prompt whenever
        // backup wasn't live this session — friction for no benefit. (Reverted the
        // ?v=10 `&& backupActive` gate.)
        ready: crossSigningReady,
        hasRecoveryKey: hasServerKeys, // account already has a recovery key (e.g. from Element)
        hasBackup: backupActive,
      };
    } catch (e) {
      return { ok: false, reason: e.message };
    }
  }

  // Unlock with an existing recovery key (Element's "Security Key"). Validates it,
  // then cross-signs THIS device (old message keys are not restored: below). Throws on a
  // bad key so the UI can show an error.
  async function unlockEncryption(recoveryKey) {
    const crypto = _c().getCrypto();
    let privateKey;
    try {
      privateKey = matrixcs.cryptoApi.decodeRecoveryKey(String(recoveryKey || "").replace(/\s+/g, " ").trim());
    } catch (e) {
      throw new Error("That doesn't look like a recovery key.");
    }
    // Validate against the account's default secret-storage key before trusting it.
    const defKeyId = await _c().secretStorage.getDefaultKeyId();
    if (!defKeyId) throw new Error("This account has no recovery key set up yet.");
    const keyDesc = await _c().secretStorage.getKey(defKeyId);
    const keyInfo = keyDesc ? keyDesc[1] : null;
    const valid = keyInfo ? await _c().secretStorage.checkKey(privateKey, keyInfo) : false;
    if (!valid) throw new Error("That recovery key didn't match this account.");

    _ssKey = privateKey;
    try {
      await crypto.bootstrapCrossSigning({ authUploadDeviceSigningKeys: _authUploadDeviceSigningKeys });
      // NO RESTORE OF OLD MESSAGE KEYS (773-fix2; his staging test of 773-fix1: "don't keep a step that always fails: fix it or
      // drop it"). It always failed ("No decryption key found in crypto store": the backup's key was never loaded from secret
      // storage), and old chat is not a goal (his words). Dropped rather than made to work: working, it would download the
      // whole backup while the unlock waits, and make old messages readable — neither asked for.
      // Trust + enable the existing server backup now that the secret is loaded.
      // Non-destructive and best-effort: if a usable backup exists it's enabled; if
      // not, we simply don't back up old message keys — fine, since old-chat recovery
      // is a non-goal. (Reverted the ?v=10 auto-`resetKeyBackup()` fallback, which
      // rolled a fresh server-side backup version whenever the existing one couldn't
      // be enabled — risky and unnecessary for DDJP's scope. Deliberate new-key
      // creation still resets backup, in commitNewRecoveryKey.)
      await crypto.checkKeyBackupAndEnable().catch(() => {});
      Logger.info("MatrixBridge: encryption unlocked with recovery key");
      return true;
    } catch (e) {
      _ssKey = null;
      Logger.warn("MatrixBridge: unlock failed — " + e.message);
      throw new Error("Couldn't finish unlocking: " + e.message);
    }
  }

  // Generate a new recovery key for display only. Commits nothing — app.js shows
  // the key, gates on the save-confirmation, then calls commitNewRecoveryKey().
  async function generateRecoveryKey() {
    const crypto = _c().getCrypto();
    _pendingNewKey = await crypto.createRecoveryKey();
    return _pendingNewKey.encodedPrivateKey;   // the human-readable key to show & save
  }

  // Confirm the user typed the generated key back correctly, before committing.
  function confirmRecoveryKeyMatches(typed) {
    if (!_pendingNewKey) return false;
    const norm = (s) => String(s || "").replace(/\s+/g, "").toLowerCase();
    return norm(typed) === norm(_pendingNewKey.encodedPrivateKey);
  }

  // Commit the generated key. DESTRUCTIVE: replaces any existing secret storage,
  // cross-signing identity, and key backup with new ones under the new key. Old
  // encrypted *message* history under the previous key becomes unreadable. Room
  // membership, ownership, and power levels are room state, not crypto — untouched.
  // Called only after the save + re-entry confirmation.
  async function commitNewRecoveryKey() {
    const crypto = _c().getCrypto();
    if (!_pendingNewKey) throw new Error("No pending recovery key to commit.");
    const generated = _pendingNewKey;
    _ssKey = generated.privateKey;
    try {
      await crypto.bootstrapSecretStorage({
        setupNewSecretStorage: true,
        createSecretStorageKey: async () => generated,
      });
      await crypto.bootstrapCrossSigning({
        setupNewCrossSigningKeys: true,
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

  // --- Multi-account surface (data layer for the picker) -----------------
  // Known accounts (most-recently-active first) for the account switcher.
  function listAccounts() { return _loadAccounts(); }
  function getActiveUserId() { return _getActive(); }
  // True if this account still has a stored (restorable) session — i.e. switching
  // to it boots straight in, vs. a signed-out account that lands on login.
  function hasStoredSession(userId) { try { return !!localStorage.getItem(_sessionKeyFor(userId)); } catch (e) { return false; } }

  // Switch the active account: point at the chosen user and let the caller reload.
  // A reload re-runs the boot path (restoreSession reads the active account), which
  // gives a guaranteed-clean single client — sidestepping the SDK's not-thread-safe
  // constraint and the in-memory module teardown a live swap would require.
  // ADD ACCOUNT IS THE SAME SWITCH (J99, the owner's decision): `null` — no account yet. The next load of this tab shows the
  // login screen, once (`ADDING_KEY`, in the tab's own storage), and the active account stays where it is: every account
  // stays in Manage accounts as it was, a reload before the new one signs in comes back to the first, and the new one's
  // sign-in makes it the active one. A tab with no storage of its own clears the active account instead.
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
    _stopCryptoRetry();   // the account changes: secure chat's retry stops
    try { if (_c() && _c().stopClient) _c().stopClient(); } catch (e) {}
    _releaseStore();   // this tab's hold on the account's encryption store goes with its client
    clearDMScope();   // the person changed — see the DM scope block
    if (!adding) _setActive(userId);
    else if (!_markAdding()) _setActive(null);
    return true;
  }

  // Delete a user's crypto store(s). The Rust crypto store DBs are named from the
  // per-user prefix; we enumerate and drop every DB under it (with a fallback to
  // the known SDK suffixes when indexedDB.databases() isn't available). Review-only.
  // IT RESOLVES ONLY WHEN EVERY DELETION ASKED HAS ANSWERED (773-fix2; his staging test of 773-fix1, bug 1): `{ gone, names,
  // blocked, failed }`, `gone` true only when each answered success (or none was there to delete). "Blocked" is NOT an answer:
  // the browser says it while a connection to the store is still open, keeps the deletion pending and deletes the store when
  // the last connection closes. So a blocked deletion is waited for (the caller's time box says how long) and logged here when
  // the browser says it — before, "blocked" counted as done and "cleared" was logged for a store still there.
  async function _deleteCryptoDbs(userId) {
    const prefix = _cryptoDbPrefix(userId);
    const out = { gone: true, names: [], blocked: [], failed: [] };
    const drop = (name) => new Promise((res) => {
      out.names.push(name);
      const fail = () => { out.failed.push(name); out.gone = false; res(); };
      try {
        const r = indexedDB.deleteDatabase(name);
        r.onsuccess = () => res();
        r.onerror = fail;
        r.onblocked = () => {   // not done: waits on
          if (!out.blocked.length) Logger.warn("MatrixBridge: deleting the encryption store is blocked — a connection to it is still open; the browser deletes it when that connection closes");
          out.blocked.push(name);
        };
      } catch (e) { fail(); }
    });
    try {
      if (indexedDB.databases) {
        const dbs = await indexedDB.databases();
        const targets = dbs.filter((d) => d && d.name && d.name.indexOf(prefix) === 0).map((d) => d.name);
        await Promise.all(targets.map(drop));
        return out;
      }
    } catch (e) {}
    await Promise.all([prefix, prefix + "::matrix-sdk-crypto", prefix + "::matrix-sdk-crypto-meta"].map(drop));
    return out;
  }

  // Forget an account on THIS browser entirely: its session blob, registry entry,
  // pickle key, and crypto store(s). (App-side storage is dropped by the caller via
  // Store.account.forgetUser.) Does NOT call client.logout() — this is a local
  // forget, not a global sign-out. Intended for NON-active accounts (the active
  // account holds an open crypto-store connection that would block deletion; the
  // UI only offers forget once an account is signed out / not active).
  async function forgetAccount(userId) {
    if (!userId) return;
    try { localStorage.removeItem(_sessionKeyFor(userId)); } catch (e) {}
    _saveAccounts(_registryRemove(_loadAccounts(), userId));
    if (_getActive() === userId) _setActive(null);
    try { await _skReq("readwrite", (os) => os.delete("pickle-" + userId)); } catch (e) {}
    try { await _deleteCryptoDbs(userId); } catch (e) {}
    try { localStorage.removeItem(STORE_DEVICE + userId); } catch (e) {}   // whose store it was (773-fix2's backstop)
  }

  // ── THE ACCOUNT HOST — how the transport reaches this file without naming it ──────────────
  // matrixbridge.js calls the avatar pair and `initCrypto` from its sync loop, `sessionEnded` when it hears the server end
  // this session (773), and `classifyInvite` from its join step. Filled here rather than imported
  // there, so the dependency runs plumbing -> transport in both directions of control flow.
  B1MatrixBridge._setAccountHost({
    refetchAvatar: _refetchAvatar,
    initCrypto: _initCrypto,
    sessionEnded: _endDeadSession,   // 773: the transport heard the server end this session; this file ends it (one path)
    watchAvatarChanges: _watchAvatarChanges,
    classifyInvite: classifyInvite,   // the join step's verification (J81): the one classifier, never a copy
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
    requestCounts, logRequests,   // the request counter (J155): the counts, and one `Requests:` line now (Copy log asks)
  };
})();

// ── REGISTER THIS SLOT WITH THE SEAM (J23) ─────────────────────────────────────────────────
// `MatrixAccount` joined the interface at J59 and every doc in the tree said the seam had three
// globals until `ddjp_399`. It is a slot like the other three; a seam built to the old list is
// one the account half cannot pass through.
Backends.register("backend1", { MatrixAccount: B1MatrixAccount });
