// File-070  Start of the service worker
// Job:      registers sw.js, and can remove it
// Rules:    Rule-117  The service worker only fetches the page
// Lessons:  -
// History:  -

(function () {
  if (!('serviceWorker' in navigator)) return;

  window.addEventListener('load', function () {
    // "none": the browser always looks for a newer sw.js. The path has no / in front, because the app stands in a
    // subfolder.
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
      .then(function (reg) {
        try { reg.update(); } catch (e) {}
      })
      .catch(function (err) {
        // Ask for the name. window.Logger does not exist: a const at the top of a script is not on window.
        if (typeof Logger !== 'undefined' && Logger && Logger.warn) {
          Logger.warn('SW: register failed: ' + (err && err.message));
        }
      });
  });

  // Only until the next load, which registers it again. For good? Then the line of this file in index.html goes too.
  // Keep the name: people type it in the console, and Reconnect in ui/shell.js calls it.
  window.__ddjpKillSW = function () {
    try {
      if (navigator.serviceWorker.controller) {
        navigator.serviceWorker.controller.postMessage({ type: 'DDJP_SW_KILL' });
      }
    } catch (e) {}
    navigator.serviceWorker.getRegistrations().then(function (regs) {
      regs.forEach(function (r) { r.unregister(); });
      if (typeof Logger !== 'undefined' && Logger && Logger.info) Logger.info('SW: unregistered. Hard-refresh to fully detach.');
    });
  };
})();
