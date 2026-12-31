// File-030  Choices of this device
// Job:      remembers what one person chose on this device, and what they read: chat, sites, sounds, layout, song lookups.
//           In the code, dm is a private conversation, tier is one of the chats of a room, feed is room news, and geo is about where a
//           song is blocked
// Rules:    Rule-022  A device choice never becomes a room setting
// Lessons:  Lesson-032  A new default does not reach old devices
// History:  History-015  What the owner chose for one device

// --- Block-208  Fixed lists and limits
const ChatPrefs = (() => {
  const DEFAULT_IMAGE_HOSTS = ["giphy.com", "tenor.com", "imgur.com", "postimg.cc"];
  // Not here on purpose: t.co, discordapp.com and g2a.com.
  const LINK_HOST_GROUPS = [
    { kind: "video",     label: "Video",     hosts: ["youtube.com", "youtu.be"] },
    { kind: "social",    label: "Social",    hosts: ["tiktok.com", "instagram.com", "x.com", "twitter.com", "rumble.com", "discord.com",
                                                     "discord.gg", "streamable.com", "reddit.com", "redd.it"] },
    { kind: "music",     label: "Music",     hosts: ["soundcloud.com", "spotify.com", "spotify.link", "bandcamp.com"] },
    { kind: "streaming", label: "Streaming", hosts: ["twitch.tv"] },
    { kind: "games",     label: "Games",     hosts: ["skribbl.io", "lichess.org", "chess.com", "tetr.io"] },
    { kind: "stores",    label: "Stores",    hosts: ["steampowered.com", "s.team", "humblebundle.com", "gog.com", "ea.com", "ubisoft.com",
                                                     "epicgames.com"] },
  ];
  const DEFAULT_LINK_HOSTS  = [].concat(...LINK_HOST_GROUPS.map((g) => g.hosts));

  const SOUND_RANGE = { min: 0, max: 100, dflt: 33 };
  const ALARM_MODES = ["asleep", "always", "off"];
  const ALARM_RANGE = { min: 10, max: 100, dflt: 33 };
  const PLAYER_VOLUME_RANGE = { min: 0, max: 100, dflt: 100 };
  const GEO_RECHECK_DAYS = [30, 60, 90, 365];
  const GEO_RECHECK_DFLT = 90;
  const GEO_COUNT_HOURS = 25;   // a whole day, plus the hour we are in
  const GEO_COUNT_CAP = 300;
  const DIM_RANGES = {
    bgDim:    { min: 0,  max: 100, dflt: 0  },
    panelDim: { min: 65, max: 100, dflt: 75 },
  };

  function _clampToRange(v, range) {
    const r = range || { min: 0, max: 100, dflt: 0 };
    v = Math.round(Number(v));
    if (!isFinite(v)) return r.dflt;
    return v < r.min ? r.min : (v > r.max ? r.max : v);
  }

  let _state = null;
  // The account these choices belong to. Is it another one now? Then they are loaded again. If not, one person sees
  // with
  // whom the other one talked.
  let _stateNs = null;
  const _nsNow = () => { try { return (typeof StorageIO !== "undefined" && StorageIO.currentNamespace) ? StorageIO.currentNamespace() : ""; } catch (e) { return ""; } };
  const _listeners = [];

  // --- Block-209  What a new person starts with
  // null means: not chosen yet.
  function _defaults() {
    return {
      imagesEnabled: true,
      linksEnabled: true,
      bgEnabled: true,
      bgDim: DIM_RANGES.bgDim.dflt,
      panelDim: DIM_RANGES.panelDim.dflt,
      imageOff: {},
      linkOff: {},
      imageCustom: [],
      linkCustom: [],
      layout: "wide",
      playerHidden: false,   // covers the video, the sound goes on
      overlayBlocked: false,   // keeps the mouse off the video
      playerVolume: PLAYER_VOLUME_RANGE.dflt,
      playerMuted: false,
      previewVolume: null,   // then it starts at half
      previewMuted: false,
      previewBlockChoice: null,
      advancedShown: false,
      goToPresent: true,
      // Does this device play the songs while it is the bot of the room? No: that costs data all day, and nobody watches.
      botView: false,
      mentionSound: true,
      mentionVolume: SOUND_RANGE.dflt,
      dmSound: true,
      dmVolume: SOUND_RANGE.dflt,
      botAlarm: ALARM_MODES[0],
      botAlarmVolume: ALARM_RANGE.dflt,
      geoLookup: true,
      geoRecheckDays: GEO_RECHECK_DFLT,
      apiKeys: {},
      geoCounts: [],
      geoFavourites: {},
      geoFallback: true,

      dms: [],
      chatTier: null,   // then we follow the main chat of the room
      tiers: [],
      feedShow: {},
    };
  }

  // --- Block-210  Lists that stay short
  // Newest first, and the oldest fall off. Never add something here that a person wrote.
  const FEED_SHOW_CAP = 16;

  const DM_CAP = 50;

  function dmFold(list, row, cap) {
    const max = (typeof cap === "number" && cap > 0) ? cap : DM_CAP;
    const out = [];
    for (const r of (Array.isArray(list) ? list : [])) {
      if (!r || typeof r !== "object" || !r.roomId) continue;
      if (r.roomId === row.roomId) continue;
      out.push({ roomId: String(r.roomId), userId: String(r.userId || ""),
                 lastTs: Number(r.lastTs) || 0, readTs: Number(r.readTs) || 0 });
    }
    out.push({ roomId: String(row.roomId), userId: String(row.userId || ""),
               lastTs: Number(row.lastTs) || 0, readTs: Number(row.readTs) || 0 });
    out.sort((a, b) => (b.lastTs - a.lastTs) || (a.roomId < b.roomId ? -1 : 1));
    return out.slice(0, max);
  }

  const TIER_CAP = 8;

  function tierFold(list, row, cap) {
    const max = (typeof cap === "number" && cap > 0) ? cap : TIER_CAP;
    const out = [];
    for (const r of (Array.isArray(list) ? list : [])) {
      if (!r || typeof r !== "object" || !r.tier) continue;
      if (r.tier === row.tier) continue;
      out.push({ tier: String(r.tier), lastTs: Number(r.lastTs) || 0, readTs: Number(r.readTs) || 0, mentionTs: Number(r.mentionTs) || 0 });
    }
    out.push({ tier: String(row.tier), lastTs: Number(row.lastTs) || 0, readTs: Number(row.readTs) || 0, mentionTs: Number(row.mentionTs) || 0 });
    out.sort((a, b) => (b.lastTs - a.lastTs) || (a.tier < b.tier ? -1 : 1));
    return out.slice(0, max);
  }

  // --- Block-211  Load, check and save
  // Lessons:  Lesson-028  A redraw must not start itself again

  // Turns what someone typed or pasted into only the name of the site.
  function _normHost(h) {
    h = (h == null ? "" : String(h)).trim().toLowerCase();
    if (!h) return "";
    try { if (/^[a-z][a-z0-9+.-]*:\/\//.test(h)) h = new URL(h).hostname; } catch (e) {}
    h = h.replace(/^www\./, "");
    h = h.replace(/\/.*$/, "").replace(/[:?#].*$/, "");
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(h)) return "";
    return h;
  }

  function effectiveHosts(defaults, off, custom) {
    const set = {};
    for (const h of (defaults || [])) if (!(off && off[h])) set[h] = true;
    for (const h of (custom || [])) if (h) set[h] = true;
    return Object.keys(set);
  }

  function _save() { try { Store.prefs.save(_state); } catch (e) { Logger && Logger.warn && Logger.warn("ChatPrefs: save failed"); } }

  // What was saved can be old, or changed by someone. So every list is made again from the fields we know, and cut to
  // its limit.
  function load() {
    _stateNs = _nsNow();
    _savedMarkers = null;
    let s = null;
    try { s = Store.prefs.load(); } catch (e) {}
    _state = Object.assign(_defaults(), (s && typeof s === "object") ? s : {});
    _state.imageOff = (_state.imageOff && typeof _state.imageOff === "object") ? _state.imageOff : {};
    _state.linkOff  = (_state.linkOff && typeof _state.linkOff === "object") ? _state.linkOff : {};
    _state.imageCustom = Array.isArray(_state.imageCustom) ? _state.imageCustom : [];
    // Someone added this site, and now it is built in? Then we keep only the built-in one.
    _state.linkCustom  = (Array.isArray(_state.linkCustom) ? _state.linkCustom : []).filter((h) => DEFAULT_LINK_HOSTS.indexOf(h) < 0);
    _state.bgDim    = _clampToRange(_state.bgDim,    DIM_RANGES.bgDim);
    _state.panelDim = _clampToRange(_state.panelDim, DIM_RANGES.panelDim);
    _state.mentionVolume = _clampToRange(_state.mentionVolume, SOUND_RANGE);
    _state.mentionSound = (typeof _state.mentionSound === "boolean") ? _state.mentionSound : true;
    _state.playerHidden = (_state.playerHidden === true);
    _state.overlayBlocked = (_state.overlayBlocked === true);
    _state.playerVolume = _clampToRange(_state.playerVolume, PLAYER_VOLUME_RANGE);
    _state.playerMuted = (_state.playerMuted === true);
    _state.previewVolume = (_state.previewVolume === null || _state.previewVolume === undefined) ? null : _clampToRange(_state.previewVolume, PLAYER_VOLUME_RANGE);
    _state.previewMuted = (_state.previewMuted === true);
    // This choice had another name before. There, "no" was also saved when nobody had chosen.
    if (_state.previewBlockChoice !== true && _state.previewBlockChoice !== false) {
      _state.previewBlockChoice = (_state.previewBlocked === true) ? true : null;
    }
    delete _state.previewBlocked;
    _state.advancedShown = (_state.advancedShown === true);
    _state.goToPresent = (_state.goToPresent !== false);
    _state.dmVolume = _clampToRange(_state.dmVolume, SOUND_RANGE);
    _state.dmSound = (typeof _state.dmSound === "boolean") ? _state.dmSound : true;
    _state.botAlarm = (ALARM_MODES.indexOf(_state.botAlarm) >= 0) ? _state.botAlarm : ALARM_MODES[0];
    _state.botAlarmVolume = _clampToRange(_state.botAlarmVolume, ALARM_RANGE);
    _state.geoLookup = (_state.geoLookup !== false);
    _state.geoRecheckDays = (GEO_RECHECK_DAYS.indexOf(_state.geoRecheckDays) >= 0) ? _state.geoRecheckDays : GEO_RECHECK_DFLT;
    _state.apiKeys = _cleanApiKeys(_state.apiKeys);
    _state.geoFavourites = _cleanFavourites(_state.geoFavourites);
    _state.geoFallback = (_state.geoFallback !== false);
    _state.geoCounts = (Array.isArray(_state.geoCounts) ? _state.geoCounts : [])
      .filter((r) => r && typeof r === "object" && typeof r.s === "string" && typeof r.l === "string" && Number.isSafeInteger(r.h))
      .map((r) => ({ s: r.s.slice(0, 32), l: r.l.slice(0, 16), h: r.h, c: Math.max(0, Number(r.c) | 0), i: Math.max(0, Number(r.i) | 0) }))
      .slice(-GEO_COUNT_CAP);
    _state.dms = (Array.isArray(_state.dms) ? _state.dms : [])
      .filter((r) => r && typeof r === "object" && r.roomId)
      .map((r) => ({ roomId: String(r.roomId), userId: String(r.userId || ""),
                     lastTs: Number(r.lastTs) || 0, readTs: Number(r.readTs) || 0 }))
      .sort((a, b) => (b.lastTs - a.lastTs) || (a.roomId < b.roomId ? -1 : 1))
      .slice(0, DM_CAP);
    _state.tiers = (Array.isArray(_state.tiers) ? _state.tiers : [])
      .filter((r) => r && typeof r === "object" && r.tier)
      .map((r) => ({ tier: String(r.tier), lastTs: Number(r.lastTs) || 0, readTs: Number(r.readTs) || 0, mentionTs: Number(r.mentionTs) || 0 }))
      .sort((a, b) => (b.lastTs - a.lastTs) || (a.tier < b.tier ? -1 : 1))
      .slice(0, TIER_CAP);
    _state.chatTier = (typeof _state.chatTier === "string" && _state.chatTier) ? _state.chatTier : null;
    const fs = (_state.feedShow && typeof _state.feedShow === "object" && !Array.isArray(_state.feedShow)) ? _state.feedShow : {};
    _state.feedShow = {};
    for (const k of Object.keys(fs).slice(0, FEED_SHOW_CAP)) {
      if (k && typeof fs[k] === "boolean") _state.feedShow[String(k)] = fs[k];
    }
    delete _state.feedOff;   // an old form, not used any more
    return _state;
  }
  function _st() { return (_state && _stateNs === _nsNow()) ? _state : load(); }

  // This draws the whole chat again. So call _emit only for what changes how chat looks, and for the view and the
  // alarm of
  // the bot. Never for what someone read.
  function onChange(fn) { if (typeof fn === "function") _listeners.push(fn); }
  function _emit() { for (const fn of _listeners) { try { fn(); } catch (e) {} } }

  // --- Block-212  What chat and backgrounds may show
  function imagesEnabled() { return !!_st().imagesEnabled; }
  function linksEnabled()  { return !!_st().linksEnabled; }
  function bgEnabled()     { return !!_st().bgEnabled; }
  function botView()       { return !!_st().botView; }
  function bgDim()    { return _clampToRange(_st().bgDim,    DIM_RANGES.bgDim); }
  function panelDim() { return _clampToRange(_st().panelDim, DIM_RANGES.panelDim); }
  function imageHosts() { return effectiveHosts(DEFAULT_IMAGE_HOSTS, _st().imageOff, _st().imageCustom); }
  function linkHosts()  { return effectiveHosts(DEFAULT_LINK_HOSTS,  _st().linkOff,  _st().linkCustom); }

  function _allowed(hosts, host) {
    host = (host == null ? "" : String(host)).toLowerCase().replace(/^www\./, "");
    for (const base of hosts) {
      if (host === base || host.endsWith("." + base)) return true;
    }
    return false;
  }

  function classifyOpts() {
    const imgs = imageHosts(), lnks = linkHosts();
    return {
      imagesOn: imagesEnabled(),
      linksOn: linksEnabled(),
      imageHostAllowed: (h) => _allowed(imgs, h),
      linkHostAllowed:  (h) => _allowed(lnks, h),
    };
  }

  function bgOpts() {
    const imgs = imageHosts();
    return {
      bgOn: bgEnabled(),
      hostAllowed: (h) => _allowed(imgs, h),
    };
  }

  // --- Block-213  Switches, layout and player
  // The ones without _emit are for something else than chat. Who changes them shows it right away.
  function setImagesEnabled(v) { _st().imagesEnabled = !!v; _save(); _emit(); }
  function setLinksEnabled(v)  { _st().linksEnabled = !!v; _save(); _emit(); }
  function setBgEnabled(v)     { _st().bgEnabled = !!v; _save(); _emit(); }
  function setBotView(v)       { _st().botView = !!v; _save(); _emit(); }
  function setBgDim(v)    { _st().bgDim    = _clampToRange(v, DIM_RANGES.bgDim);    _save(); _emit(); }
  function setPanelDim(v) { _st().panelDim = _clampToRange(v, DIM_RANGES.panelDim); _save(); _emit(); }
  function layout() { const v = _st().layout; return (v === "compact" || v === "phone") ? v : "wide"; }
  function setLayout(v) { _st().layout = (v === "compact" || v === "phone") ? v : "wide"; _save(); }
  function playerHidden()    { return _st().playerHidden === true; }
  function setPlayerHidden(v)    { _st().playerHidden = !!v; _save(); }
  function overlayBlocked() { return _st().overlayBlocked === true; }
  function setOverlayBlocked(v) { _st().overlayBlocked = !!v; _save(); }
  function advancedShown()    { return _st().advancedShown === true; }
  function setAdvancedShown(v)  { _st().advancedShown = !!v; _save(); }
  function goToPresent()      { return _st().goToPresent !== false; }
  function setGoToPresent(v)  { _st().goToPresent = !!v; _save(); }

  // --- Block-214  Looking up where a song is blocked
  // apiKey is the person's own key for a song service. It goes to that service and nowhere else: not in the log, not
  // in a room message, not in a file. On the device it is saved as plain text.
  function geoLookup()        { return _st().geoLookup !== false; }
  function setGeoLookup(v)    { _st().geoLookup = !!v; _save(); }
  function geoRecheckDays()   { const d = _st().geoRecheckDays; return (GEO_RECHECK_DAYS.indexOf(d) >= 0) ? d : GEO_RECHECK_DFLT; }
  function setGeoRecheckDays(d) { if (GEO_RECHECK_DAYS.indexOf(d) < 0) return false; _st().geoRecheckDays = d; _save(); return true; }
  function _isApiKey(short, k) { try { return typeof Songs !== "undefined" && Songs.isApiKey(short, k) === true; } catch (e) { return false; } }
  function _cleanApiKeys(m) {
    const out = {};
    if (m && typeof m === "object" && !Array.isArray(m)) for (const sh of Object.keys(m)) if (_isApiKey(sh, m[sh])) out[sh] = m[sh];
    return out;
  }
  function apiKey(short)      { const k = _st().apiKeys[short]; return (Object.prototype.hasOwnProperty.call(_st().apiKeys, short) && _isApiKey(short, k)) ? k : ""; }
  function setApiKey(short, k) {
    if (typeof short !== "string" || typeof k !== "string") return false;
    const t = k.trim();
    if (t === "") { delete _st().apiKeys[short]; _save(); return true; }
    if (!_isApiKey(short, t)) return false;
    _st().apiKeys[short] = t; _save(); return true;
  }
  function _isSourceOf(short, id) {
    try { return typeof Songs !== "undefined" && Songs.regionSources().some((x) => x.short === short && x.id === id); } catch (e) { return false; }
  }
  function _cleanFavourites(m) {
    const out = {};
    if (m && typeof m === "object" && !Array.isArray(m)) for (const sh of Object.keys(m)) if (_isSourceOf(sh, m[sh])) out[sh] = m[sh];
    return out;
  }
  function geoFavourite(short) { const f = _st().geoFavourites; return (Object.prototype.hasOwnProperty.call(f, short) && _isSourceOf(short, f[short])) ? f[short] : ""; }
  function setGeoFavourite(short, id) {
    if (typeof short !== "string" || typeof id !== "string") return false;
    if (id === "") { delete _st().geoFavourites[short]; _save(); return true; }
    if (!_isSourceOf(short, id)) return false;
    _st().geoFavourites[short] = id; _save(); return true;
  }
  function geoFallback()      { return _st().geoFallback !== false; }
  function setGeoFallback(v)  { _st().geoFallback = !!v; _save(); }
  function geoChoices(short)  { return { favourite: geoFavourite(short), fallback: geoFallback(), keyHeld: !!apiKey(short) }; }
  // hour: whole hours, from the clock of the caller.
  function geoCountAdd(source, list, ids, hour) {
    if (typeof source !== "string" || !source || typeof list !== "string" || !list || !Number.isSafeInteger(hour)) return;
    const st = _st();
    st.geoCounts = st.geoCounts.filter((r) => r.h > hour - GEO_COUNT_HOURS);
    let row = null;
    for (const r of st.geoCounts) if (r.s === source && r.l === list && r.h === hour) { row = r; break; }
    if (!row) { row = { s: source.slice(0, 32), l: list.slice(0, 16), h: hour, c: 0, i: 0 }; st.geoCounts.push(row); }
    row.c += 1; row.i += Math.max(0, Number(ids) | 0);
    if (st.geoCounts.length > GEO_COUNT_CAP) st.geoCounts = st.geoCounts.slice(-GEO_COUNT_CAP);
    _save();
  }
  function geoCountRows() { return _st().geoCounts.map((r) => ({ source: r.s, list: r.l, hour: r.h, calls: r.c, ids: r.i })); }

  // --- Block-215  Add and remove sites
  function _setOff(offMap, host, on) { if (on) delete offMap[host]; else offMap[host] = true; }
  function setDefaultImageHost(host, on) { _setOff(_st().imageOff, host, on); _save(); _emit(); }
  function setDefaultLinkHost(host, on)  { _setOff(_st().linkOff,  host, on); _save(); _emit(); }
  function _addCustom(arr, defaults, raw) {
    const h = _normHost(raw);
    if (!h) return false;
    if (defaults.indexOf(h) >= 0) return false;
    if (arr.indexOf(h) < 0) arr.push(h);
    return true;
  }
  function addImageHost(host) { const ok = _addCustom(_st().imageCustom, DEFAULT_IMAGE_HOSTS, host); if (ok) { _save(); _emit(); } return ok; }
  function addLinkHost(host)  { const ok = _addCustom(_st().linkCustom,  DEFAULT_LINK_HOSTS,  host); if (ok) { _save(); _emit(); } return ok; }
  function _rm(arr, h) { const i = arr.indexOf(h); if (i >= 0) { arr.splice(i, 1); return true; } return false; }
  function removeImageHost(host) { if (_rm(_st().imageCustom, host)) { _save(); _emit(); } }
  function removeLinkHost(host)  { if (_rm(_st().linkCustom,  host)) { _save(); _emit(); } }

  function imageDefaults() { return DEFAULT_IMAGE_HOSTS.map((h) => ({ host: h, on: !_st().imageOff[h] })); }
  function linkDefaults()  {
    const out = [];
    for (const g of LINK_HOST_GROUPS) for (const h of g.hosts) out.push({ host: h, on: !_st().linkOff[h], group: g.kind, groupLabel: g.label });
    return out;
  }
  function imageCustomHosts() { return _st().imageCustom.slice(); }
  function linkCustomHosts()  { return _st().linkCustom.slice(); }

  // --- Block-216  Private conversations
  function dmList() { return _st().dms.map((r) => ({ roomId: r.roomId, userId: r.userId, lastTs: r.lastTs, readTs: r.readTs })); }
  function dmTouch(roomId, userId, lastTs) {
    if (!roomId) return dmList();
    const s = _st();
    const prev = s.dms.find((r) => r.roomId === roomId);
    const ts = Number(lastTs) || 0;
    s.dms = dmFold(s.dms, {
      roomId: roomId,
      userId: userId || (prev && prev.userId) || "",
      lastTs: Math.max(ts, (prev && prev.lastTs) || 0),
      readTs: (prev && prev.readTs) || 0,
    });
    _saveIfMoved();
    return dmList();
  }
  function dmMarkRead(roomId, ts) {
    const s = _st();
    const row = s.dms.find((r) => r.roomId === roomId);
    if (!row) return dmList();
    // Only forward. An old message can become readable later, and would light the dot again.
    row.readTs = Math.max(row.readTs, Number(ts) || 0, row.lastTs);
    _saveIfMoved();
    return dmList();
  }
  function dmUnread(roomId) {
    const row = _st().dms.find((r) => r.roomId === roomId);
    return !!(row && row.lastTs > row.readTs);
  }
  function dmUnreadCount() { return _st().dms.filter((r) => r.lastTs > r.readTs).length; }
  function dmClear() { _st().dms = []; _saveIfMoved(); }
  function dmForget(roomIds) {
    const drop = new Set((roomIds || []).map(String));
    if (!drop.size) return dmList();
    const s = _st();
    s.dms = s.dms.filter((r) => !drop.has(String(r.roomId)));
    _saveIfMoved();
    return dmList();
  }

  // --- Block-217  What you read in each room chat
  // History:  History-010  Why others never see that you read it
  let _savedMarkers = null;
  function _saveIfMoved() {
    const st = _st();
    // Saves only when one of these changed. Does a new choice use _saveIfMoved? Add it here too, or it is gone after a
    // reload.
    const now = JSON.stringify({ t: st.tiers, d: st.dms, ms: st.mentionSound, mv: st.mentionVolume, ds: st.dmSound,
      dv: st.dmVolume, ct: st.chatTier, av: st.botAlarmVolume,
      pv: st.playerVolume, pm: st.playerMuted, qv: st.previewVolume, qm: st.previewMuted, qb: st.previewBlockChoice });
    if (now === _savedMarkers) return;
    _savedMarkers = now;
    _save();
  }
  // A mention is new until you read that chat, or saw the message on the screen.
  const _menOpen = (r) => (r.mentionTs || 0) > Math.max(r.readTs, r.mentionSeenTs || 0);
  function tierList() { return _st().tiers.map((r) => ({ tier: r.tier, lastTs: r.lastTs, readTs: r.readTs, mentionTs: _menOpen(r) ? r.mentionTs : 0 })); }
  function tierTouch(tier, lastTs) {
    if (!tier) return tierList();
    const s = _st();
    const prev = s.tiers.find((r) => r.tier === tier);
    const ts = Number(lastTs) || 0;
    s.tiers = tierFold(s.tiers, {
      tier: tier,
      lastTs: Math.max(ts, (prev && prev.lastTs) || 0),
      readTs: (prev && prev.readTs) || 0,
      mentionTs: (prev && prev.mentionTs) || 0,
    });
    _saveIfMoved();
    return tierList();
  }
  function tierMarkRead(tier, ts) {
    const s = _st();
    const row = s.tiers.find((r) => r.tier === tier);
    if (!row) return tierList();
    // Only forward, like the private conversations.
    row.readTs = Math.max(row.readTs, Number(ts) || 0, row.lastTs);
    _saveIfMoved();
    return tierList();
  }
  // Was the newest message deleted? Then the dot stays until you scroll down in that chat. We accept that: to do
  // better, we would have to save something about messages.
  function tierUnread(tier) {
    const row = _st().tiers.find((r) => r.tier === tier);
    return !!(row && row.lastTs > row.readTs);
  }
  function tierMention(tier, ts) {
    if (!tier) return tierList();
    const s = _st();
    let row = s.tiers.find((r) => r.tier === tier);
    if (!row) { tierTouch(tier, ts); row = s.tiers.find((r) => r.tier === tier); if (!row) return tierList(); }
    row.mentionTs = Math.max(Number(row.mentionTs) || 0, Number(ts) || 0);
    _saveIfMoved();
    return tierList();
  }
  function tierMentioned(tier) {
    const row = _st().tiers.find((r) => r.tier === tier);
    return !!(row && _menOpen(row));
  }
  function tierMentionSeen(tier, ts) {
    const row = _st().tiers.find((r) => r.tier === tier);
    if (!row) return tierList();
    row.mentionSeenTs = Math.max(Number(row.mentionSeenTs) || 0, Number(ts) || 0);
    _saveIfMoved();
    return tierList();
  }
  function tierUnreadCount() { return _st().tiers.filter((r) => r.lastTs > r.readTs).length; }
  function tierClear() { _st().tiers = []; _saveIfMoved(); }

  // --- Block-218  Which chat you see, and sounds
  function chatTier() { const v = _st().chatTier; return (typeof v === "string" && v) ? v : null; }
  function mentionSound()  { return _st().mentionSound !== false; }
  function mentionVolume() { return _clampToRange(_st().mentionVolume, SOUND_RANGE); }
  function setMentionSound(v)  { _st().mentionSound = !!v; _saveIfMoved(); }
  function setMentionVolume(v) { _st().mentionVolume = _clampToRange(v, SOUND_RANGE); _saveIfMoved(); }
  function dmSound()  { return _st().dmSound !== false; }
  function dmVolume() { return _clampToRange(_st().dmVolume, SOUND_RANGE); }
  function setDMSound(v)  { _st().dmSound = !!v; _saveIfMoved(); }
  function setDMVolume(v) { _st().dmVolume = _clampToRange(v, SOUND_RANGE); _saveIfMoved(); }
  function botAlarm() { const m = _st().botAlarm; return (ALARM_MODES.indexOf(m) >= 0) ? m : ALARM_MODES[0]; }
  function setBotAlarm(m) { if (ALARM_MODES.indexOf(m) < 0) return; _st().botAlarm = m; _save(); _emit(); }
  function botAlarmVolume() { return _clampToRange(_st().botAlarmVolume, ALARM_RANGE); }
  function setBotAlarmVolume(v) { _st().botAlarmVolume = _clampToRange(v, ALARM_RANGE); _saveIfMoved(); }
  function playerVolume()  { return _clampToRange(_st().playerVolume, PLAYER_VOLUME_RANGE); }
  function playerMuted()   { return _st().playerMuted === true; }
  function setPlayerVolume(v) { _st().playerVolume = _clampToRange(v, PLAYER_VOLUME_RANGE); _saveIfMoved(); }
  function setPlayerMuted(v)  { _st().playerMuted = !!v; _saveIfMoved(); }
  function previewVolume() { const v = _st().previewVolume; return (v === null || v === undefined) ? null : _clampToRange(v, PLAYER_VOLUME_RANGE); }
  function previewMuted()  { return _st().previewMuted === true; }
  function previewBlocked() { return _st().previewBlockChoice !== false; }   // not chosen yet counts as yes
  function setPreviewVolume(v) { _st().previewVolume = _clampToRange(v, PLAYER_VOLUME_RANGE); _saveIfMoved(); }
  function setPreviewMuted(v)  { _st().previewMuted = !!v; _saveIfMoved(); }
  function setPreviewBlocked(v) { _st().previewBlockChoice = !!v; _saveIfMoved(); }
  function setChatTier(t) { _st().chatTier = (typeof t === "string" && t) ? t : null; _saveIfMoved(); }

  // --- Block-219  Room news between the messages
  // dflt is the normal value of this kind of news, and comes from Room. We save only a choice that is different, so a
  // new
  // normal value reaches everyone who never chose.
  function feedShown(kind, dflt) {
    const v = _st().feedShow[String(kind)];
    return (typeof v === "boolean") ? v : (dflt !== false);
  }
  function setFeedShown(kind, on, dflt) {
    if (typeof kind !== "string" || !kind) return;
    const m = _st().feedShow;
    const want = !!on;
    if (want === (dflt !== false)) delete m[kind];
    else if (kind in m || Object.keys(m).length < FEED_SHOW_CAP) m[kind] = want;
    _save(); _emit();
  }

  return {
    load, onChange, classifyOpts, bgOpts,
    dmList, dmTouch, dmMarkRead, dmUnread, dmUnreadCount, dmClear, dmForget, DM_CAP,
    tierList, tierTouch, tierMarkRead, tierUnread, tierUnreadCount, tierClear, tierFold, TIER_CAP,
    tierMention, tierMentioned, tierMentionSeen, mentionSound, mentionVolume, setMentionSound, setMentionVolume,
    dmSound, dmVolume, setDMSound, setDMVolume,
    botAlarm, setBotAlarm, botAlarmVolume, setBotAlarmVolume, ALARM_MODES, ALARM_RANGE,
    chatTier, setChatTier,
    feedShown, setFeedShown,
    imagesEnabled, linksEnabled, bgEnabled, imageHosts, linkHosts,
    botView, setBotView,
    bgDim, panelDim, setBgDim, setPanelDim,
    layout, setLayout, playerHidden, setPlayerHidden, overlayBlocked, setOverlayBlocked,
    playerVolume, playerMuted, setPlayerVolume, setPlayerMuted, PLAYER_VOLUME_RANGE,
    previewVolume, previewMuted, previewBlocked, setPreviewVolume, setPreviewMuted, setPreviewBlocked,
    advancedShown, setAdvancedShown,
    goToPresent, setGoToPresent,
    geoLookup, setGeoLookup, geoRecheckDays, setGeoRecheckDays, GEO_RECHECK_DAYS, apiKey, setApiKey,
    geoCountAdd, geoCountRows, GEO_COUNT_HOURS,
    geoFavourite, setGeoFavourite, geoFallback, setGeoFallback, geoChoices,
    setImagesEnabled, setLinksEnabled, setBgEnabled, setDefaultImageHost, setDefaultLinkHost,
    addImageHost, addLinkHost, removeImageHost, removeLinkHost,
    imageDefaults, linkDefaults, imageCustomHosts, linkCustomHosts,
    effectiveHosts, _normHost,
    DEFAULT_IMAGE_HOSTS, DEFAULT_LINK_HOSTS,
    DIM_RANGES,
  };
})();
