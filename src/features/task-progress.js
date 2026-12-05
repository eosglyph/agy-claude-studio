// Optional draggable Task Progress Card (taskProgressCard, default: false).
// Strictly zero DOM, zero ResizeObserver, zero timers when disabled.
(() => {
  'use strict';
  const CARD_ID = 'ag-cs-task-progress-card';
  let active = false;

  function renderCard(state = {}) {
    if (typeof document === 'undefined' || !active) return null;
    let card = document.getElementById(CARD_ID);
    if (!card) {
      card = document.createElement('div');
      card.id = CARD_ID;
      card.className = 'ag-cs-task-progress-card';
      (document.body || document.documentElement).appendChild(card);
    }
    const pct = Math.max(0, Math.min(100, Number(state.percent || 0)));
    const label = String(state.label || '任务进度');
    card.setAttribute('data-progress-pct', String(pct));
    card.textContent = `${label} · ${pct}%`;
    return card;
  }

  function destroy() {
    active = false;
    if (typeof document === 'undefined') return;
    const card = document.getElementById(CARD_ID);
    if (card) card.remove();
  }

  function sync(cfg) {
    if (!cfg || cfg.taskProgressCard !== true) {
      destroy();
      return;
    }
    active = true;
    renderCard();
  }

  globalThis.__agCsTaskProgress = {
    CARD_ID,
    sync,
    renderCard,
    destroy,
    isActive: () => active,
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = globalThis.__agCsTaskProgress;
  }
})();
