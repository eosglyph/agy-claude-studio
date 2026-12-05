// Hide window on close instead of quitting (hideOnClose, mutually exclusive with exitOnHostClose).
// Intercepts only window-level close, allows Cmd+Q/Ctrl+Q/Alt+F4/F5/Cmd+R, never hijacks Cmd+W/Ctrl+W.
// Strictly hibernates when disabled: restores original electronNative.close and removes all listeners.
(() => {
  'use strict';
  let active = false;
  let origClose = null;
  let origCloseHost = null;
  let beforeUnloadHandler = null;
  let keydownHandler = null;
  let allowNextUnload = false;

  function triggerHide() {
    if (typeof window !== 'undefined' && typeof window.__windowAction === 'function') {
      try {
        window.__windowAction(JSON.stringify({ action: 'hide' }));
        return true;
      } catch {}
    }
    if (typeof window !== 'undefined' && typeof window.electronNative?.minimize === 'function') {
      try {
        window.electronNative.minimize();
        return true;
      } catch {}
    }
    return false;
  }

  function destroy() {
    active = false;
    allowNextUnload = false;
    if (origCloseHost && origClose) {
      try { origCloseHost.close = origClose; } catch {}
    }
    origClose = null;
    origCloseHost = null;
    if (typeof window !== 'undefined' && beforeUnloadHandler) {
      window.removeEventListener('beforeunload', beforeUnloadHandler);
      beforeUnloadHandler = null;
    }
    if (typeof window !== 'undefined' && keydownHandler) {
      window.removeEventListener('keydown', keydownHandler, true);
      keydownHandler = null;
    }
  }

  function sync(cfg) {
    if (!cfg || cfg.hideOnClose !== true || cfg.exitOnHostClose === true) {
      destroy();
      return;
    }
    if (active) return;
    active = true;

    if (typeof window !== 'undefined') {
      if (window.electronNative && typeof window.electronNative.close === 'function') {
        origCloseHost = window.electronNative;
        origClose = window.electronNative.close;
        window.electronNative.close = function wrappedHideOnClose(...args) {
          if (allowNextUnload) return origClose.apply(this, args);
          triggerHide();
          return undefined;
        };
      }

      keydownHandler = (ev) => {
        const key = String(ev.key || '').toLowerCase();
        // Allow explicit quit/reload shortcuts: Cmd+Q, Ctrl+Q, Alt+F4, F5, Cmd+R, Ctrl+R
        if (
          ((ev.metaKey || ev.ctrlKey) && (key === 'q' || key === 'r')) ||
          (ev.altKey && key === 'f4') ||
          key === 'f5'
        ) {
          allowNextUnload = true;
          setTimeout(() => { allowNextUnload = false; }, 1500);
        }
        // Never hijack Cmd+W / Ctrl+W tab close
      };
      window.addEventListener('keydown', keydownHandler, true);

      beforeUnloadHandler = (ev) => {
        if (allowNextUnload) return;
        triggerHide();
        ev.preventDefault();
        ev.returnValue = '';
      };
      window.addEventListener('beforeunload', beforeUnloadHandler);
    }
  }

  globalThis.__agCsHideOnClose = {
    sync,
    destroy,
    isActive: () => active,
    hasListeners: () => Boolean(beforeUnloadHandler || keydownHandler),
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = globalThis.__agCsHideOnClose;
  }
})();
