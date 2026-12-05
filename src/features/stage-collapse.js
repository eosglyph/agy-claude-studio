// Stage auto-collapse (stageCollapse) & strictly decoupled optional stagePromptInjection (default: false).
// Respects approval/confirmation popups (never auto-collapses when an approval button is present).
(() => {
  'use strict';
  const STAGE_PROMPT_SNIPPET =
    'Structure multi-step tool execution into concise named stages so progress can be summarized clearly.';
  let activeCfg = null;
  let origBuildCascadeConfig = null;
  let hookedTarget = null;

  function hasPendingApproval(container) {
    if (!container || !container.querySelector) return false;
    return Boolean(
      container.querySelector('[data-testid*="approve"], [data-testid*="confirm"], button[aria-label*="Approve"], button[aria-label*="Allow"]')
    );
  }

  function collapseCompletedStages() {
    if (typeof document === 'undefined' || !activeCfg?.stageCollapse) return;
    const responses = document.querySelectorAll('[data-testid="agent-response"]');
    for (const resp of responses) {
      if (resp.getAttribute('data-streaming') === 'true') continue;
      if (hasPendingApproval(resp)) continue;
      const groups = resp.querySelectorAll('[data-testid="tool-call-group"], details[data-stage-group]');
      for (const g of groups) {
        if (g.getAttribute('data-ag-cs-user-toggled') === '1') continue;
        g.setAttribute('data-ag-cs-stage-collapsed', '1');
        if (g.tagName === 'DETAILS') g.open = false;
      }
    }
  }

  function unhookPromptInjection() {
    if (hookedTarget && origBuildCascadeConfig) {
      try { hookedTarget.buildCascadeConfig = origBuildCascadeConfig; } catch {}
    }
    hookedTarget = null;
    origBuildCascadeConfig = null;
  }

  function syncPromptInjection(cfg) {
    const shouldInject = Boolean(cfg && cfg.stageCollapse === true && cfg.stagePromptInjection === true);
    if (!shouldInject) {
      unhookPromptInjection();
      return;
    }
    if (typeof window === 'undefined') return;
    const hostObj = window.__agCsCascadeConfigHost;
    if (!hostObj || typeof hostObj.buildCascadeConfig !== 'function') return;
    if (hookedTarget === hostObj) return;
    unhookPromptInjection();
    hookedTarget = hostObj;
    origBuildCascadeConfig = hostObj.buildCascadeConfig;
    hostObj.buildCascadeConfig = function wrappedBuildCascadeConfig(...args) {
      const base = origBuildCascadeConfig.apply(this, args);
      if (!activeCfg || !activeCfg.stageCollapse || !activeCfg.stagePromptInjection) return base;
      if (base && typeof base === 'object') {
        const prev = typeof base.systemPromptAppend === 'string' ? base.systemPromptAppend : '';
        return {
          ...base,
          systemPromptAppend: prev ? `${prev}\n${STAGE_PROMPT_SNIPPET}` : STAGE_PROMPT_SNIPPET,
        };
      }
      return base;
    };
  }

  function onClick(ev) {
    const summary = ev.target?.closest?.('[data-ag-cs-stage-collapsed]');
    if (!summary) return;
    summary.setAttribute('data-ag-cs-user-toggled', '1');
    summary.removeAttribute('data-ag-cs-stage-collapsed');
  }

  function destroy() {
    activeCfg = null;
    unhookPromptInjection();
    if (typeof document === 'undefined') return;
    document.querySelectorAll('[data-ag-cs-stage-collapsed], [data-ag-cs-user-toggled]').forEach((n) => {
      n.removeAttribute('data-ag-cs-stage-collapsed');
      n.removeAttribute('data-ag-cs-user-toggled');
    });
  }

  function sync(cfg) {
    activeCfg = cfg;
    if (!cfg || !cfg.stageCollapse) {
      destroy();
      return;
    }
    syncPromptInjection(cfg);
    collapseCompletedStages();
  }

  globalThis.__agCsStageCollapse = {
    STAGE_PROMPT_SNIPPET,
    sync,
    onClick,
    destroy,
    collapseCompletedStages,
    isPromptInjected: () => Boolean(hookedTarget && origBuildCascadeConfig),
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = globalThis.__agCsStageCollapse;
  }
})();
