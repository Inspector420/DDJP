// File-074  Chat buffer
// Job:      holds the messages of one chat in memory, and works out which rows to show and what is a link or a picture
// Rules:    Rule-050  Never store what someone wrote in chat
//           Rule-013  Place chat rows by the time of the server
// Lessons:  -
// History:  History-005  Why the chat is worked out again each time

// --- Block-488  Picture, link or text
// A picture: the whole message is one https address of a picture on an allowed site. A link: a word that begins with
// https:// and goes to an allowed site. All the rest is plain text. opts: what this person allows.
const ChatBuffer = (() => {
  const CAP = 5000;

  const IMG_EXT = /\.(gif|png|jpe?g)$/i;
  const LINK_TRAIL = /[.,)!?]+$/;
  // The browser reads the address. A pattern of our own can be fooled by a name that looks alike.
  function _httpsUrl(s) {
    let u;
    try { u = new URL(s); } catch (e) { return null; }
    return u.protocol === "https:" ? u : null;
  }
  function classify(body, opts) {
    opts = opts || {};
    const raw = (body == null ? "" : String(body));
    const s = raw.trim();
    if (s && !/\s/.test(s) && opts.imagesOn && typeof opts.imageHostAllowed === "function") {
      const u = _httpsUrl(s);
      if (u && opts.imageHostAllowed((u.hostname || "").toLowerCase()) && IMG_EXT.test(u.pathname)) {
        return { kind: "image", src: u.href };
      }
    }
    return { kind: "text", parts: linkParts(raw, opts) };
  }
  function linkParts(body, opts) {
    opts = opts || {};
    const text = (body == null ? "" : String(body));
    const linkOk = !!opts.linksOn && typeof opts.linkHostAllowed === "function";
    const parts = [];
    let plain = "";
    const re = /\S+/g;
    let m, at = 0;
    while ((m = re.exec(text)) !== null) {
      const word = m[0];
      const trail = (word.match(LINK_TRAIL) || [""])[0];
      const cand = word.slice(0, word.length - trail.length);
      const u = (linkOk && /^https:\/\//i.test(cand)) ? _httpsUrl(cand) : null;
      if (u && opts.linkHostAllowed((u.hostname || "").toLowerCase())) {
        plain += text.slice(at, m.index);
        if (plain) parts.push({ text: plain });
        parts.push({ text: cand, href: u.href });
        plain = trail;
      } else {
        plain += text.slice(at, m.index) + word;
      }
      at = m.index + word.length;
    }
    plain += text.slice(at);
    if (plain || !parts.length) parts.push({ text: plain });
    return parts;
  }

  // --- Block-489  The store of one chat
  function create() {
    const order = [];
    const msgs = new Map();

    // failed: this device cannot read it, maybe only now. The row is hidden. redacted: taken back, the row says so.
    // tooLong: too many characters. The last two never keep a text here, whatever the caller hands over.
    function _record(id, sender, body, failed, ts, redacted, tooLong) {
      const red = !!redacted, long = !!tooLong;
      return {
        id: id,
        sender: sender,
        body: (red || long) ? "" : (body == null ? "" : String(body)),
        failed: !!failed,
        redacted: red,
        tooLong: long,
        ts: Number(ts) || 0
      };
    }

    // By server time, then ID. Old messages arrive newest first, and a key can be late.
    function _sortsAfter(existingId, ts, id) {
      const a = msgs.get(existingId);
      if (!a) return false;
      if (a.ts !== ts) return a.ts > ts;
      return a.id > id;
    }
    function _place(id, ts) {
      let i = order.length;
      while (i > 0 && _sortsAfter(order[i - 1], ts, id)) i--;
      order.splice(i, 0, id);
    }

    // A message that we have already is changed in its place, so it never stands there twice.
    function upsert(id, sender, body, failed, ts, redacted, tooLong) {
      if (!id) return { type: "noop", record: null, evicted: [] };

      if (msgs.has(id)) {
        const prev = msgs.get(id);
        // Deleted stays deleted. The real text can still arrive after the deletion.
        if (prev && prev.redacted && !redacted) {
          return { type: "noop", record: prev, evicted: [] };
        }
        if (prev && prev.failed === false && failed && !redacted) {   // a late failure never replaces text
          return { type: "noop", record: prev, evicted: [] };
        }
        // The row keeps its first time. Taking it out and adding it again would move it.
        const keepTs = (prev && prev.ts) ? prev.ts : (Number(ts) || 0);
        const red = !!redacted || !!(prev && prev.redacted);
        // A hidden row stays hidden, or deleting it would make it appear.
        const nextFailed = red && prev ? !!prev.failed : !!failed;
        const long = !!tooLong || !!(prev && prev.tooLong);
        const rec = _record(id, sender, body, nextFailed, keepTs, red, long);
        msgs.set(id, rec);
        return { type: "update", record: rec, evicted: [] };
      }

      const rec = _record(id, sender, body, failed, ts, redacted, tooLong);
      msgs.set(id, rec);
      _place(id, rec.ts);
      const evicted = [];
      while (order.length > CAP) {
        const old = order.shift();
        msgs.delete(old);
        evicted.push(old);
      }
      return { type: "insert", record: rec, evicted: evicted };
    }

    function prependOlder(items) {
      const inserted = [];
      for (const m of (items || [])) {
        if (!m || !m.id || msgs.has(m.id)) continue;
        const rec = _record(m.id, m.sender, m.body, m.failed, m.ts, false, m.tooLong);
        msgs.set(m.id, rec);
        _place(m.id, rec.ts);
        inserted.push(rec);
      }
      const evicted = [];
      while (order.length > CAP) {
        const old = order.shift();
        msgs.delete(old);
        evicted.push(old);
      }
      return { inserted: inserted, evicted: evicted };
    }

    function redact(id) {
      if (!id || !msgs.has(id)) return false;
      const prev = msgs.get(id);
      upsert(id, prev.sender, "", prev.failed, prev.ts, true, prev.tooLong);
      return true;
    }

    // Not used by the app. To delete a message, use redact.
    function remove(id) {
      if (!msgs.has(id)) return false;
      msgs.delete(id);
      const i = order.indexOf(id);
      if (i >= 0) order.splice(i, 1);
      return true;
    }

    function get(id) { return msgs.get(id) || null; }
    function has(id) { return msgs.has(id); }
    function ids() { return order.slice(); }
    function tail(n) { return order.slice(Math.max(0, order.length - n)); }
    function size() { return order.length; }
    function clear() { order.length = 0; msgs.clear(); }

    return { upsert, redact, prependOlder, remove, get, has, ids, tail, size, clear };
  }

  // --- Block-490  The rows to show
  // Decides nothing about the room. Which chat, which kinds of news and from when is handed in. anchor is the oldest
  // row to show. Without it: the last few messages (tail).
  function view(buf, feedRows, opts) {
    const o = opts || {};
    const tail = (typeof o.tail === "number" && o.tail > 0) ? Math.floor(o.tail) : 10;
    const anchor = (o.anchor && typeof o.anchor.ts === "number") ? o.anchor : null;
    const aKey = anchor && typeof anchor.key === "string" ? anchor.key : "";
    const showFeed = (typeof o.showFeed === "function") ? o.showFeed : function () { return true; };
    const fromTs = (typeof o.feedFromTs === "number" && !isNaN(o.feedFromTs)) ? o.feedFromTs : null;
    const inWindow = function (ts, key) {
      return !anchor || ts > anchor.ts || (ts === anchor.ts && key >= aKey);
    };

    let msgs = [];
    const ids = (buf && typeof buf.ids === "function") ? buf.ids() : [];
    for (const id of ids) {
      const r = buf.get(id);
      if (!r || r.failed) continue;
      // Also when it was deleted: a deletion may not show that there was a hidden message.
      if (r.tooLong && o.showLong !== true) continue;
      msgs.push({ key: id, kind: (r.tooLong && !r.redacted) ? "long" : "msg", ts: r.ts, rec: r });
    }
    msgs = anchor ? msgs.filter((m) => inWindow(m.ts, m.key)) : msgs.slice(Math.max(0, msgs.length - tail));

    const feed = [];
    if (fromTs !== null) {   // no moment yet: no news of the room
      for (const row of (Array.isArray(feedRows) ? feedRows : [])) {
        if (!row || !row.eventId) continue;
        const ts = Number(row.ts) || 0;
        if (!(ts > fromTs)) continue;
        let shown = true;
        try { shown = showFeed(row.type) !== false; } catch (e) { shown = true; }
        if (!shown) continue;
        const key = "feed:" + row.eventId;   // its own name, so it never meets a message
        if (!inWindow(ts, key)) continue;
        feed.push({ key: key, kind: "feed", ts: ts, row: row });
      }
    }

    const items = msgs.concat(feed).sort((a, b) =>
      (a.ts - b.ts) || (a.key < b.key ? -1 : (a.key > b.key ? 1 : 0)));
    return { items: items, messages: msgs.length, feed: feed.length };
  }

  return { create, classify, view, CAP };
})();
