// File-020  Trust rules
// Job:      decides from the ranks who has to vouch for what, and whose save point is enough. The numbers are settings of
//           the room
// Rules:    Rule-023  A lower rank never decides for a higher one
//           Rule-030  Forget events only under a proven save point
// Lessons:  -
// History:  -
// Protected: which save points a device believes, and when it may forget

// --- Block-173  The tables, and counting people
const TrustPolicy = (() => {

  const tierOf = Ranks.tierOf;

  const DEFAULT_VOUCH_TABLE = Ranks.defaultVouchTable();

  const DEFAULT_CHECKPOINT_TABLE = Ranks.defaultCheckpointTable();

  // Not the right number of rows? Then the default table.
  function _rows(settings, key, def) {
    const t = settings && settings[key];
    return (Array.isArray(t) && t.length === def.length) ? t : def;
  }
  function _enough(row) {
    const n = row && row.enough;
    return (typeof n === "number" && isFinite(n) && n >= 1) ? Math.floor(n) : null;
  }

  // entries: [{ u: user, r: rank }], or only a rank, which counts as one person. Counts different people of this rank
  // or
  // higher, without excludeUser.
  function _countDistinct(entries, maxTier, excludeUser) {
    const seen = Object.create(null);
    let n = 0, anon = 0;
    for (const e of (Array.isArray(entries) ? entries : [])) {
      if (e === null || e === undefined) continue;
      const isObj = (typeof e === "object");
      const rank = isObj ? e.r : e;
      const user = isObj ? e.u : null;
      // A lower number is a higher rank.
      if (tierOf(rank) > maxTier) continue;
      if (excludeUser && user && user === excludeUser) continue;
      const key = user || ("\u0000anon" + (anon++));
      if (seen[key]) continue;
      seen[key] = 1; n++;
    }
    return n;
  }

  // --- Block-174  Is an event protected, and do I have to vouch
  // Vouching for yourself never counts: a vouch is there so that someone else can put your event back.

  // Gives the highest rank that has enough, or null. Hand over sender as { u, r }: without the rank, the event of an
  // owner looks unprotected.
  function satisfiedTier(vouchers, sender, settings) {
    const rows = _rows(settings, "vouchTable", DEFAULT_VOUCH_TABLE);
    const senderId = (sender && typeof sender === "object") ? sender.u : sender;
    const senderRank = (sender && typeof sender === "object") ? sender.r : null;
    // Nobody can delete an event of the owner, so it needs no vouch. Only for the owner: a lower rank could call its own
    // events safe.
    if (senderRank !== null && senderRank !== undefined && tierOf(senderRank) === 0) return 0;
    for (let t = 0; t < rows.length; t++) {
      const need = _enough(rows[t]);
      if (need === null) continue;
      if (_countDistinct(vouchers, t, senderId) >= need) return t;
    }
    return null;
  }

  // Rank unknown: act like the owner, who accepts the least.
  function _observerTier(myRank) {
    return (typeof myRank === "number" && isFinite(myRank)) ? tierOf(myRank) : 0;
  }
  function protectedFor(vouchers, sender, settings, myRank) {
    const sat = satisfiedTier(vouchers, sender, settings);
    return sat !== null && sat <= _observerTier(myRank);
  }

  function owesVouch(myRank, myUserId, sender, vouchers, settings) {
    const senderId = (sender && typeof sender === "object") ? sender.u : sender;
    if (myUserId && senderId && myUserId === senderId) return false;
    const myTier = tierOf(myRank);
    if (protectedFor(vouchers, sender, settings, myRank)) return false;
    const rows = _rows(settings, "vouchTable", DEFAULT_VOUCH_TABLE);
    const row = rows[myTier] || {};
    if (_enough(row) !== null) return true;
    // Never enough for others, and still told to vouch.
    return row.always === true;
  }

  // --- Block-175  The save points of others
  // History:  History-019  The save points of others are enough to forget

  // Only counts people. Do the save points also follow from each other? The caller must check that.
  function substituteTrusted(checkpoints, settings, myRank) {
    const rows = _rows(settings, "checkpointTable", DEFAULT_CHECKPOINT_TABLE);
    const myTier = _observerTier(myRank);
    for (let t = 0; t < rows.length; t++) {
      if (t > myTier) break;   // a rank below mine does not decide for me
      const need = _enough(rows[t]);
      if (need === null) continue;
      if (_countDistinct(checkpoints, t, null) >= need) return t;
    }
    return null;
  }

  // real: computed here. verified: from the owner. quorum: from enough others. none: do not use it.
  function gradeForTier(tier, computedSelf) {
    if (computedSelf) return "real";
    if (tier === null || tier === undefined) return "none";
    return (tier === 0) ? "verified" : "quorum";
  }
  // There is one more grade, stale: a quorum that does not fit any more. Floor gives that one, and nothing may be
  // forgotten under it.
  function earnsForget(grade) {
    return grade === "real" || grade === "verified" || grade === "quorum";
  }

  return {
    DEFAULT_VOUCH_TABLE,
    tierOf, observerTier: _observerTier, satisfiedTier, protectedFor, owesVouch, substituteTrusted, gradeForTier, earnsForget,
  };
})();

if (typeof module !== "undefined" && module.exports) module.exports = { TrustPolicy };
