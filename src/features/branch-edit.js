// Native conversation branching (branchSession) & inline user message edit-and-resend (messageEdit).
(() => {
  'use strict';
  const BRANCH_BTN_ATTR = 'data-ag-cs-branch-btn';
  const EDIT_BTN_ATTR = 'data-ag-cs-edit-btn';
  const INLINE_EDIT_CLASS = 'ag-cs-inline-edit-box';

  let activeCfg = null;

  function showToast(msg) {
    if (typeof document === 'undefined') return;
    let el = document.getElementById('ag-cs-branch-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'ag-cs-branch-toast';
      el.className = 'ag-cs-toast';
      (document.body || document.documentElement).appendChild(el);
    }
    el.textContent = String(msg || '');
    setTimeout(() => { try { el.remove(); } catch {} }, 3500);
  }

  async function invokeForkConversation(stepIndex) {
    const fn =
      (typeof window !== 'undefined' && (window.__agCsForkConversation || window.forkConversation)) || null;
    if (typeof fn !== 'function') {
      showToast('当前会话暂不支持分叉（包含子代理或宿主未暴露 forkConversation）');
      return { ok: false, reason: 'unsupported' };
    }
    try {
      const res = await fn({ stepIndex });
      if (res && res.ok === false) {
        showToast(res.error || '包含子代理的会话暂不支持分叉');
        return res;
      }
      return { ok: true, stepIndex, ...(res && typeof res === 'object' ? res : {}) };
    } catch (err) {
      showToast(err?.message || '包含子代理的会话暂不支持分叉');
      return { ok: false, error: err?.message || String(err) };
    }
  }

  function openInlineEdit(msgEl, stepIndex) {
    if (typeof document === 'undefined' || !msgEl) return false;
    if (msgEl.querySelector(`.${INLINE_EDIT_CLASS}`)) return true;
    const origText = String(msgEl.getAttribute('data-orig-text') || msgEl.textContent || '').trim();
    const wrap = document.createElement('div');
    wrap.className = INLINE_EDIT_CLASS;

    const ta = document.createElement('textarea');
    ta.className = 'ag-cs-inline-edit-ta';
    ta.value = origText;

    const submit = () => {
      const nextText = ta.value.trim();
      wrap.remove();
      if (!nextText) return;
      if (globalThis.__agCsRewind?.refillLexicalPrompt) {
        globalThis.__agCsRewind.refillLexicalPrompt(nextText);
      }
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        try {
          window.dispatchEvent(new CustomEvent('ag-cs-message-edit-submit', { detail: { stepIndex, text: nextText } }));
        } catch {}
      }
    };

    ta.addEventListener('keydown', (ev) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
        ev.preventDefault();
        submit();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        wrap.remove();
      }
    });

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.textContent = '保存重发';
    saveBtn.addEventListener('click', submit);

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.textContent = '取消';
    cancelBtn.addEventListener('click', () => wrap.remove());

    wrap.appendChild(ta);
    wrap.appendChild(saveBtn);
    wrap.appendChild(cancelBtn);
    msgEl.appendChild(wrap);
    ta.focus?.();
    return true;
  }

  function mountButtons() {
    if (typeof document === 'undefined' || !activeCfg) return;
    if (activeCfg.branchSession) {
      const bars = document.querySelectorAll('[data-testid="agent-response"] [data-testid="message-actions"], [data-testid="agent-response-actions"]');
      let idx = 0;
      for (const bar of bars) {
        const stepIndex = Number(bar.getAttribute('data-step-index') ?? idx++);
        if (bar.querySelector(`[${BRANCH_BTN_ATTR}]`)) continue;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute(BRANCH_BTN_ATTR, String(stepIndex));
        btn.className = 'ag-cs-action-btn';
        btn.title = '从此处分支会话';
        btn.textContent = '分支';
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          invokeForkConversation(stepIndex);
        });
        bar.appendChild(btn);
      }
    } else {
      document.querySelectorAll(`[${BRANCH_BTN_ATTR}]`).forEach((n) => n.remove());
    }

    if (activeCfg.messageEdit) {
      const userMsgs = document.querySelectorAll('[data-testid="user-message"], [data-message-author="user"]');
      let idx = 0;
      for (const msg of userMsgs) {
        const stepIndex = Number(msg.getAttribute('data-step-index') ?? idx++);
        const bar = msg.querySelector('[data-testid="message-actions"]') || msg;
        if (bar.querySelector(`[${EDIT_BTN_ATTR}]`)) continue;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute(EDIT_BTN_ATTR, String(stepIndex));
        btn.className = 'ag-cs-action-btn';
        btn.title = '原地编辑并重发';
        btn.textContent = '编辑';
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          openInlineEdit(msg, stepIndex);
        });
        bar.appendChild(btn);
      }
    } else {
      document.querySelectorAll(`[${EDIT_BTN_ATTR}], .${INLINE_EDIT_CLASS}`).forEach((n) => n.remove());
    }
  }

  function destroy() {
    activeCfg = null;
    if (typeof document === 'undefined') return;
    document.querySelectorAll(`[${BRANCH_BTN_ATTR}], [${EDIT_BTN_ATTR}], .${INLINE_EDIT_CLASS}, #ag-cs-branch-toast`).forEach((n) => n.remove());
  }

  function sync(cfg) {
    activeCfg = cfg;
    if (!cfg || (!cfg.branchSession && !cfg.messageEdit)) {
      destroy();
      return;
    }
    mountButtons();
  }

  globalThis.__agCsBranchEdit = {
    sync,
    destroy,
    invokeForkConversation,
    openInlineEdit,
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = globalThis.__agCsBranchEdit;
  }
})();
