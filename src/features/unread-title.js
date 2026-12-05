// Unread window title badge (windowUnreadTitle).
// Strictly hibernates when disabled: clears interval and unbinds focus/visibilitychange with zero leftover timers.
(() => {
  'use strict';
  let timer = null;
  let baseTitle = '';
  let unreadCount = 0;
  let needsApproval = false;
  let active = false;
  let onFocusBound = null;
  let onVisBound = null;

  const PREFIX_RE = /^(?:•\s*)?\(\d+\)\s+/;

  function cleanTitle(t) {
    return String(t || '').replace(PREFIX_RE, '');
  }

  function applyTitle() {
    if (typeof document === 'undefined') return;
    const curClean = cleanTitle(document.title);
    if (curClean) baseTitle = curClean;
    if (!active || unreadCount <= 0) {
      if (baseTitle && document.title !== baseTitle) document.title = baseTitle;
      return;
    }
    const prefix = needsApproval ? `• (${unreadCount}) ` : `(${unreadCount}) `;
    const next = `${prefix}${baseTitle}`;
    if (document.title !== next) document.title = next;
  }

  function clearUnread() {
    unreadCount = 0;
    needsApproval = false;
    applyTitle();
  }

  function pollStatus() {
    if (!active || typeof document === 'undefined') return;
    if (!document.hidden && typeof document.hasFocus === 'function' && document.hasFocus()) {
      if (unreadCount > 0) clearUnread();
      return;
    }
    const hasApprovalBtn = Boolean(
      document.querySelector?.('[data-testid*="approve"], [data-testid*="confirm-action"], button[aria-label*="Approve"]')
    );
    if (hasApprovalBtn && !needsApproval) {
      needsApproval = true;
      unreadCount = Math.max(1, unreadCount);
      applyTitle();
    }
  }

  function notifyBackgroundDone({ approval = false } = {}) {
    if (!active) return;
    if (typeof document !== 'undefined' && !document.hidden && document.hasFocus?.()) return;
    unreadCount += 1;
    if (approval) needsApproval = true;
    applyTitle();
  }

  function destroy() {
    active = false;
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    if (typeof window !== 'undefined' && onFocusBound) {
      window.removeEventListener('focus', onFocusBound);
      onFocusBound = null;
    }
    if (typeof document !== 'undefined' && onVisBound) {
      document.removeEventListener('visibilitychange', onVisBound);
      onVisBound = null;
    }
    clearUnread();
  }

  function sync(cfg) {
    if (!cfg || cfg.windowUnreadTitle !== true) {
      destroy();
      return;
    }
    if (active) return;
    active = true;
    if (typeof document !== 'undefined') {
      baseTitle = cleanTitle(document.title);
      onVisBound = () => {
        if (!document.hidden) clearUnread();
      };
      document.addEventListener('visibilitychange', onVisBound);
    }
    if (typeof window !== 'undefined') {
      onFocusBound = () => clearUnread();
      window.addEventListener('focus', onFocusBound);
    }
    timer = setInterval(pollStatus, 1800);
  }

  globalThis.__agCsUnreadTitle = {
    sync,
    destroy,
    notifyBackgroundDone,
    clearUnread,
    isActive: () => active,
    hasTimer: () => timer !== null,
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = globalThis.__agCsUnreadTitle;
  }
})();
