// File-041  Long lists
// Job:      works out which rows of a long list must be drawn, so that a list of thousands stays fast
// Rules:    -
// Lessons:  -
// History:  -

// --- Block-252  Loading a list in pieces (not used)
// Only a test uses this. The app uses visibleRange, below.
const WindowedList = (() => {

  function planFetch(state) {
    const count = state.count || 0;
    const above = state.viewTop;
    const below = count - 1 - state.viewBottom;
    const buffer = state.buffer || 0;
    if (state.hasMoreUp && above <= buffer) return "up";
    if (state.hasMoreDown && below <= buffer) return "down";
    return null;
  }

  function mergeUp(items, page, maxWindow) {
    let next = (page || []).concat(items);
    let released = 0;
    if (maxWindow > 0 && next.length > maxWindow) { released = next.length - maxWindow; next = next.slice(0, maxWindow); }
    return { items: next, released: released, releasedFrom: "bottom" };
  }

  function mergeDown(items, page, maxWindow) {
    let next = items.concat(page || []);
    let released = 0;
    if (maxWindow > 0 && next.length > maxWindow) { released = next.length - maxWindow; next = next.slice(released); }
    return { items: next, released: released, releasedFrom: "top" };
  }

  function create(opts) {
    opts = opts || {};
    const source = opts.source;
    const key = opts.key || ((x) => x && x.id);
    const pageSize = opts.pageSize || 50;
    const maxWindow = opts.maxWindow || 300;
    const buffer = opts.buffer || 20;

    let items = [];
    let hasMoreUp = opts.hasMoreUp !== undefined ? opts.hasMoreUp : true;
    let hasMoreDown = opts.hasMoreDown !== undefined ? opts.hasMoreDown : false;
    let loading = false;
    const listeners = [];

    function snapshot() { return { items: items.slice(), hasMoreUp: hasMoreUp, hasMoreDown: hasMoreDown, loading: loading }; }
    function onChange(fn) { if (fn && !listeners.includes(fn)) listeners.push(fn); }
    function _emit() { const s = snapshot(); for (const fn of listeners) { try { fn(s); } catch (e) {} } }

    async function _fetch(dir) {
      if (loading) return;
      if (dir === "up" && !hasMoreUp) return;
      if (dir === "down" && !hasMoreDown) return;
      loading = true; _emit();
      try {
        const before = (dir === "up" && items.length) ? key(items[0]) : undefined;
        const after = (dir === "down" && items.length) ? key(items[items.length - 1]) : undefined;
        const page = (await source.fetch({ before: before, after: after, limit: pageSize })) || [];
        if (dir === "up") {
          if (page.length < pageSize) hasMoreUp = false;
          const r = mergeUp(items, page, maxWindow); items = r.items;
          if (r.released) hasMoreDown = true;
        } else {
          if (page.length < pageSize) hasMoreDown = false;
          const r = mergeDown(items, page, maxWindow); items = r.items;
          if (r.released) hasMoreUp = true;
        }
      } catch (e) {}
      loading = false; _emit();
    }

    async function init() { items = []; await _fetch(hasMoreUp ? "up" : "down"); }
    function onScroll(viewTop, viewBottom) {
      const dir = planFetch({ count: items.length, viewTop: viewTop, viewBottom: viewBottom, buffer: buffer, hasMoreUp: hasMoreUp, hasMoreDown: hasMoreDown });
      if (dir) return _fetch(dir);
    }

    return { init: init, onScroll: onScroll, snapshot: snapshot, onChange: onChange };
  }

  function arraySource(getArray) {
    return {
      fetch: function (q) {
        const arr = getArray() || [];
        const limit = q.limit || 50;
        let lo, hi;
        if (q.before !== undefined) { hi = q.before; lo = Math.max(0, hi - limit); }
        else if (q.after !== undefined) { lo = q.after + 1; hi = Math.min(arr.length, lo + limit); }
        else { lo = 0; hi = Math.min(arr.length, limit); }
        const out = [];
        for (let i = lo; i < hi; i++) out.push({ _i: i, item: arr[i] });
        return Promise.resolve(out);
      },
    };
  }

  // --- Block-253  Which rows to draw
  // Gives the first and the last row, and how much empty space goes above and below them, so the scroll bar stays
  // right. buffer: extra rows on both sides. All rows must have the same height.
  function visibleRange(scrollTop, viewportH, rowH, total, buffer) {
    rowH = rowH > 0 ? rowH : 1;
    buffer = buffer > 0 ? buffer : 0;
    total = Math.max(0, total | 0);
    const firstVisible = Math.floor(Math.max(0, scrollTop || 0) / rowH);
    const visibleCount = Math.ceil(Math.max(0, viewportH || 0) / rowH);
    let start = firstVisible - buffer;
    let end = firstVisible + visibleCount + buffer;
    if (start < 0) start = 0;
    if (end > total) end = total;
    if (start > end) start = end;
    return { start: start, end: end, topPad: start * rowH, botPad: Math.max(0, total - end) * rowH };
  }

  return { create: create, planFetch: planFetch, mergeUp: mergeUp, mergeDown: mergeDown, arraySource: arraySource, visibleRange: visibleRange };
})();
