// File-005  Save point format
// Job:      says what a save point is made of, and makes and checks its fingerprint. In the code a save point is a checkpoint
// Rules:    Rule-111  Check save points by computing them
//           Rule-109  All devices must choose the same save point
// Lessons:  -
// History:  -
// Protected: another form, and nobody can read the save points that are in the rooms

const CheckpointFormat = (() => {

  const TYPE = "ddjp.checkpoint";

  // Everything that others act on is in here, or it can be changed on the way: floorL says how much may be forgotten,
  // thin that the maker did not hold everything, covers the first and last event. A new field goes in here and in verify.
  function fingerprint(n, prev, seed, floorL, thin, covers) {
    return ConsensusHash.contentHash({
      n: n, prev: prev || null, seed: seed,
      floorL: (typeof floorL === "number") ? floorL : null,
      thin: thin === true,
      covers: (typeof covers === "string") ? covers : null,
    });
  }

  // Only says that nobody changed it. Not that it is true.
  function verify(cp) {
    if (!cp || !cp.seed || typeof cp.n !== "number" || typeof cp.h !== "string") return false;
    return ConsensusHash.verify({
      n: cp.n, prev: cp.prev || null, seed: cp.seed,
      floorL: (typeof cp.floorL === "number") ? cp.floorL : null,
      thin: cp.thin === true,
      covers: (typeof cp.covers === "string") ? cp.covers : null,
    }, cp.h);
  }

  // The last event that it covers. Use its position first: who has forgotten does not hold the event any more.
  function cutOf(cp) {
    if (!cp) return null;
    const id = (typeof cp.covers === "string") ? cp.covers.split("..")[1] : null;
    if (typeof cp.floorL === "number") return { l: cp.floorL, id: id };
    return id ? { l: null, id: id } : null;
  }

  function coversOf(firstId, lastId) { return String(firstId) + ".." + String(lastId); }

  // a and b: { l, id } of the event that brought the save point. By their place in the log, never by when I saw them.
  function laterInLog(a, b) {
    if (!a || typeof a.l !== "number") return false;
    if (!b || typeof b.l !== "number") return true;
    if (a.l !== b.l) return a.l > b.l;
    return String(a.id) > String(b.id);
  }

  return { TYPE, fingerprint, verify, cutOf, coversOf, laterInLog };
})();

if (typeof module !== "undefined" && module.exports) module.exports = { CheckpointFormat };
