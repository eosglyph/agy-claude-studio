// Sidebar hierarchy polish & empty-project folding (Zero Forced Reflow).
// Compatible with Antigravity v2.37–v2.38 grouped & flat sibling nodes without altering virtual scroll heights.
(() => {
  'use strict';
  const EMPTY_TEXT_RE = /^(?:还没有对话|還沒有對話|No conversations yet|会話はまだありません)$/i;
  const REL_TIME_RE = /^\d+\s*(?:s|m|h|d|w|mo|y|秒|分|小时|小時|天|周|週|月|年)(?:\s*ago|前)?$/i;

  const peekExpanded = new WeakSet();
  let activeCfg = null;

  function markSidebarNodes(root) {
    if (!root || !activeCfg) return;
    const enabled = Boolean(activeCfg.sidebarRestyle);
    const foldEmpty = Boolean(enabled && activeCfg.sidebarFoldEmpty);
    const sidebar = root.querySelector?.('[data-testid="sidebar-split"], nav, aside');
    if (!sidebar) return;

    const items = sidebar.querySelectorAll?.('a, button, [role="treeitem"], [role="listitem"]') || [];
    for (const el of items) {
      const text = (el.textContent || '').trim();
      if (EMPTY_TEXT_RE.test(text)) {
        const container = el.closest?.('[role="group"], section, li, div') || el;
        if (foldEmpty && !peekExpanded.has(container)) {
          container.setAttribute('data-ag-cs-empty-folded', '1');
        } else {
          container.removeAttribute('data-ag-cs-empty-folded');
        }
        continue;
      }
      // Monospace relative timestamp badge alignment (no layout reads)
      const spans = el.querySelectorAll?.('span, time') || [];
      for (const sp of spans) {
        const t = (sp.textContent || '').trim();
        if (t && t.length <= 16 && REL_TIME_RE.test(t)) {
          sp.setAttribute('data-ag-cs-rel-time', '1');
        }
      }
      // Active conversation capsule + parent folder highlight
      const isActive =
        el.getAttribute?.('aria-current') === 'page' ||
        el.getAttribute?.('aria-selected') === 'true' ||
        el.getAttribute?.('data-active') === 'true';
      if (isActive && enabled) {
        el.setAttribute('data-ag-cs-active-conv', '1');
        const group = el.closest?.('[role="group"], section');
        if (group) {
          group.setAttribute('data-ag-cs-active-group', '1');
          group.removeAttribute('data-ag-cs-empty-folded');
        }
      } else {
        el.removeAttribute('data-ag-cs-active-conv');
      }
    }
  }

  function onClick(ev) {
    if (!activeCfg || !activeCfg.sidebarRestyle || !activeCfg.sidebarFoldEmpty) return;
    const target = ev.target?.closest?.('[data-ag-cs-empty-folded], [role="group"] > button, [role="treeitem"]');
    if (!target) return;
    const folded = target.hasAttribute('data-ag-cs-empty-folded')
      ? target
      : target.parentElement?.querySelector?.('[data-ag-cs-empty-folded]');
    if (!folded) return;
    if (peekExpanded.has(folded)) {
      peekExpanded.delete(folded);
      folded.setAttribute('data-ag-cs-empty-folded', '1');
    } else {
      peekExpanded.add(folded);
      folded.removeAttribute('data-ag-cs-empty-folded');
    }
  }

  function destroy() {
    activeCfg = null;
    if (typeof document === 'undefined') return;
    for (const attr of ['data-ag-cs-empty-folded', 'data-ag-cs-rel-time', 'data-ag-cs-active-conv', 'data-ag-cs-active-group']) {
      document.querySelectorAll?.(`[${attr}]`).forEach((n) => n.removeAttribute(attr));
    }
  }

  function sync(cfg) {
    activeCfg = cfg;
    if (!cfg || !cfg.sidebarRestyle) {
      destroy();
      return;
    }
    if (typeof document !== 'undefined') markSidebarNodes(document);
  }

  globalThis.__agCsSidebarPolish = { sync, onClick, destroy, markSidebarNodes };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = globalThis.__agCsSidebarPolish;
  }
})();
