// Claude Code style double-Esc Rewind Panel & native Undo confirmation interceptor.
// Protects CJK IME composition (!ev.isComposing && !imeComposing), open overlays, and Lexical editor (/compact, /btw).
(() => {
  'use strict';
  const PANEL_ID = 'ag-cs-rewind-panel';
  let activeCfg = null;
  let lastEscAt = 0;
  let imeComposing = false;
  let compStartHandler = null;
  let compEndHandler = null;
  let selectedIdx = 0;
  let currentTurns = [];

  function isOverlayOpen() {
    if (typeof document === 'undefined') return false;
    return Boolean(
      document.querySelector(
        '#ag-cs-file-ctx-menu, [data-ps-theme][data-open="1"], [data-effort-theme][data-open="1"], .ag-cs-periodic-open, [role="dialog"][aria-modal="true"]'
      )
    );
  }

  function getMainEditor() {
    if (typeof document === 'undefined') return null;
    return (
      document.querySelector('[data-testid="agent-input-box"] [contenteditable="true"]') ||
      document.querySelector('[contenteditable="true"][role="textbox"]')
    );
  }

  function isMainInputEmpty() {
    const editor = getMainEditor();
    if (!editor) return true;
    return String(editor.textContent || '').replace(/\u200B/g, '').trim().length === 0;
  }

  function refillLexicalPrompt(text) {
    const editor = getMainEditor();
    if (!editor || !text) return false;
    try {
      editor.focus();
      if (typeof document.execCommand === 'function') {
        document.execCommand('selectAll', false);
        document.execCommand('insertText', false, String(text));
        return true;
      }
    } catch {}
    return false;
  }

  function collectTurnSnapshots() {
    if (typeof document === 'undefined') return [];
    const nodes = document.querySelectorAll('[data-testid="user-message"], [data-message-author="user"]');
    const turns = [];
    let idx = 0;
    for (const node of nodes) {
      const text = String(node.textContent || '').trim();
      const diffFiles = [];
      const diffEls = node.parentElement?.querySelectorAll?.('[data-file-diff], [data-diff-file]') || [];
      for (const d of diffEls) {
        diffFiles.push({
          file: d.getAttribute('data-diff-file') || d.getAttribute('data-file-diff') || 'file',
          added: Number(d.getAttribute('data-added') || 0),
          removed: Number(d.getAttribute('data-removed') || 0),
        });
      }
      turns.push({ index: idx++, text, diffFiles });
    }
    return turns;
  }

  function closePanel() {
    if (typeof document === 'undefined') return;
    const panel = document.getElementById(PANEL_ID);
    if (panel) panel.remove();
  }

  function executeRewindAction(mode, turn) {
    closePanel();
    if (mode === 'cancel' || !turn) return { ok: false, mode: 'cancel' };
    if (mode === 'both' || mode === 'chat') {
      refillLexicalPrompt(turn.text);
    }
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      try {
        window.dispatchEvent(new CustomEvent('ag-cs-rewind-execute', { detail: { mode, turn } }));
      } catch {}
    }
    return { ok: true, mode, turnIndex: turn.index };
  }

  function openPanel(turnsOverride = null) {
    if (typeof document === 'undefined') return false;
    closePanel();
    currentTurns = Array.isArray(turnsOverride) ? turnsOverride : collectTurnSnapshots();
    selectedIdx = Math.max(0, currentTurns.length - 1);

    const panel = document.createElement('div');
    panel.id = PANEL_ID;
    panel.className = 'ag-cs-rewind-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Rewind conversation');

    const title = document.createElement('div');
    title.className = 'ag-cs-rewind-title';
    title.textContent = '回退到历史轮次 (Rewind)';
    panel.appendChild(title);

    const list = document.createElement('div');
    list.className = 'ag-cs-rewind-list';
    for (let i = 0; i < currentTurns.length; i += 1) {
      const t = currentTurns[i];
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'ag-cs-rewind-item' + (i === selectedIdx ? ' is-selected' : '');
      const diffSummary = t.diffFiles.length
        ? ` (${t.diffFiles.map((f) => `${f.file} +${f.added}/-${f.removed}`).join(', ')})`
        : '';
      item.textContent = `#${i + 1} ${t.text.slice(0, 80)}${diffSummary}`;
      item.addEventListener('click', () => { selectedIdx = i; });
      list.appendChild(item);
    }
    panel.appendChild(list);

    const actions = document.createElement('div');
    actions.className = 'ag-cs-rewind-actions';
    const buttons = [
      ['both', '回退代码和对话'],
      ['chat', '仅回退对话'],
      ['code', '仅回退代码'],
      ['cancel', '取消'],
    ];
    for (const [mode, label] of buttons) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-rewind-mode', mode);
      btn.textContent = label;
      btn.addEventListener('click', () => executeRewindAction(mode, currentTurns[selectedIdx]));
      actions.appendChild(btn);
    }
    panel.appendChild(actions);
    (document.body || document.documentElement).appendChild(panel);
    return true;
  }

  function handleUndoTrigger(turn) {
    const mode = activeCfg?.undoConfirmMode || 'picker';
    if (mode === 'auto_both') return executeRewindAction('both', turn);
    if (mode === 'auto_chat') return executeRewindAction('chat', turn);
    openPanel(turn ? [turn] : null);
    return { ok: true, mode };
  }

  function onKeyDown(ev) {
    if (!activeCfg || !activeCfg.rewindPanel) return;
    if (ev.key !== 'Escape') return;
    if (ev.isComposing || imeComposing) return;
    if (typeof document !== 'undefined' && document.getElementById(PANEL_ID)) {
      closePanel();
      return;
    }
    if (!isMainInputEmpty() || isOverlayOpen()) return;
    const now = Date.now();
    if (now - lastEscAt <= 450) {
      lastEscAt = 0;
      ev.preventDefault?.();
      openPanel();
    } else {
      lastEscAt = now;
    }
  }

  function destroy() {
    activeCfg = null;
    lastEscAt = 0;
    imeComposing = false;
    closePanel();
    if (typeof document !== 'undefined') {
      if (compStartHandler) { document.removeEventListener('compositionstart', compStartHandler, true); compStartHandler = null; }
      if (compEndHandler) { document.removeEventListener('compositionend', compEndHandler, true); compEndHandler = null; }
    }
  }

  function sync(cfg) {
    activeCfg = cfg;
    if (!cfg || !cfg.rewindPanel) {
      destroy();
      return;
    }
    if (!compStartHandler && typeof document !== 'undefined') {
      compStartHandler = () => { imeComposing = true; };
      compEndHandler = () => { imeComposing = false; };
      document.addEventListener('compositionstart', compStartHandler, true);
      document.addEventListener('compositionend', compEndHandler, true);
    }
  }

  globalThis.__agCsRewind = {
    PANEL_ID,
    sync,
    onKeyDown,
    onEscape: () => closePanel(),
    destroy,
    openPanel,
    closePanel,
    refillLexicalPrompt,
    handleUndoTrigger,
    setImeComposing: (v) => { imeComposing = Boolean(v); },
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = globalThis.__agCsRewind;
  }
})();
