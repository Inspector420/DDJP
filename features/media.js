// File-050  Media
// Job:      decides which picture links may be loaded, and passes profile pictures on
// Rules:    Rule-087  Load pictures only from trusted sites
// Lessons:  -
// History:  -

const Media = (() => {

  // The pictures of postimages.org come from postimg.cc.
  const BG_HOSTS  = ["imgur.com", "postimages.org", "postimg.cc"];
  const GIF_HOSTS = ["imgur.com", "postimages.org", "postimg.cc", "tenor.com", "giphy.com"];
  const BG_EXTS  = [".png", ".jpg", ".jpeg"];
  const GIF_EXTS = [".gif"];

  // The site itself or a part of it, never something that only looks like it, such as imgur.com.evil.com.
  function _hostAllowed(host, suffixes) {
    host = (host || "").toLowerCase();
    return suffixes.some(s => host === s || host.endsWith("." + s));
  }
  function _pathHasExt(pathname, exts) {
    const p = (pathname || "").toLowerCase();
    return exts.some(e => p.endsWith(e));
  }

  // Gives the safe link back, or null. hosts: our list, or a function for the sites this person chose. Only the site
  // can be
  // chosen, all other checks always count.
  function _check(url, hosts, exts) {
    if (typeof url !== "string" || !url) return null;
    let u;
    try { u = new URL(url); } catch (e) { return null; }
    if (u.protocol !== "https:") return null;
    if (u.username || u.password) return null;
    const hostOk = (typeof hosts === "function")
      ? !!hosts(u.hostname)
      : _hostAllowed(u.hostname, hosts);
    if (!hostOk) return null;
    if (!_pathHasExt(u.pathname, exts)) return null;
    return u.href;
  }

  function isAllowedBgUrl(url)      { return _check(url, BG_HOSTS,  BG_EXTS)  !== null; }
  function isAllowedChatGifUrl(url) { return _check(url, GIF_HOSTS, GIF_EXTS) !== null; }
  function safeBgUrl(url, hostAllowed) {
    return _check(url, (typeof hostAllowed === "function") ? hostAllowed : BG_HOSTS, BG_EXTS);
  }
  function safeChatGifUrl(url) { return _check(url, GIF_HOSTS, GIF_EXTS); }

  // The one exception to "no pictures over Matrix": your profile picture is kept by your account.
  function getAvatarUrl(userId) { return MiddleLayer.picture(userId); }
  // An engine without pictures cannot tell this. Then there is nothing to hear.
  function onAvatarChange(fn)   { try { MiddleLayer.on("picture", fn); } catch (e) {} }
  function offAvatarChange(fn)  { try { MiddleLayer.off("picture", fn); } catch (e) {} }
  function uploadAvatar(file) {
    return MiddleLayer.act("picture.upload", file) || Promise.resolve({ ok: false, reason: "avatars unavailable" });
  }

  return {
    isAllowedBgUrl, isAllowedChatGifUrl, safeBgUrl, safeChatGifUrl,
    getAvatarUrl, onAvatarChange, offAvatarChange, uploadAvatar
  };
})();
