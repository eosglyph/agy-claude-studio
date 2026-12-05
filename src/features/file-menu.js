// Enhanced file-link, sidebar tree & inline-image context menu with @mention Lexical insertion & Open With.
// Blocks UNC paths (\\server\share, //server/share, non-loopback file://host/) on the frontend too.
(() => {
  'use strict';
  const MENU_ID = 'ag-cs-file-ctx-menu';
  let activeCfg = null;
  let boundContextHandler = null;
  let cachedApps = null;

  function isUnsafeFrontendTarget(raw) {
    const s = String(raw || '').trim();
    if (!s) return true;
    if (/^\\\\/.test(s) || /^\/\//.test(s)) return true;
    if (/^file:\/\//i.test(s)) {
      try {
        const u = new URL(s);
        const h = String(u.hostname || '').toLowerCase();
        if (h && h !== 'localhost' && h !== '127.0.0.1') return true;
      } catch {
        return true;
      }
    }
    return false;
  }

  function insertMentionIntoLexical(filePath) {
    if (typeof document === 'undefined') return false;
    const editor =
      document.querySelector('[data-testid="agent-input-box"] [contenteditable="true"]') ||
      document.querySelector('[contenteditable="true"][role="textbox"]');
    if (!editor) return false;
    const mention = `@${filePath} `;
    try {
      editor.focus();
      if (typeof document.execCommand === 'function') {
        document.execCommand('insertText', false, mention);
        return true;
      }
    } catch {}
    return false;
  }

  function closeMenu() {
    if (typeof document === 'undefined') return;
    const old = document.getElementById(MENU_ID);
    if (old) old.remove();
  }

  function invokeBackendFileAction(payload) {
    if (typeof window !== 'undefined' && typeof window.__fileAction === 'function') {
      try {
        window.__fileAction(JSON.stringify(payload));
        return true;
      } catch {}
    }
    return false;
  }

  function extractTargetFromEvent(ev) {
    const el = ev.target;
    if (!el || !el.closest) return null;
    const link = el.closest('a[href^="file://"], [data-file-path], [data-path]');
    if (link) {
      const href = link.getAttribute('href') || link.getAttribute('data-file-path') || link.getAttribute('data-path') || '';
      if (href && !isUnsafeFrontendTarget(href)) return { kind: 'file', target: href };
    }
    const img = el.closest('img[src^="file://"], img[src^="vscode-file://"]');
    if (img) {
      const src = img.getAttribute('src') || '';
      if (src && !isUnsafeFrontendTarget(src)) return { kind: 'image', target: src };
    }
    return null;
  }

  function showMenu(x, y, info) {
    if (typeof document === 'undefined') return;
    closeMenu();
    const menu = document.createElement('div');
    menu.id = MENU_ID;
    menu.className = 'ag-cs-file-menu';
    menu.style.left = `${Math.max(8, Math.min(x, (window.innerWidth || 1200) - 220))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, (window.innerHeight || 800) - 240))}px`;

    const addBtn = (label, onClick) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ag-cs-file-menu-item';
      btn.textContent = label;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeMenu();
        onClick();
      });
      menu.appendChild(btn);
    };

    const cleanDisplay = info.target.replace(/^file:\/\/\/?/i, '');
    addBtn('@ 引用到输入框', () => insertMentionIntoLexical(cleanDisplay));
    addBtn('默认方式打开', () => invokeBackendFileAction({ action: 'open', target: info.target }));
    addBtn('打开所在文件夹', () => invokeBackendFileAction({ action: 'reveal', target: info.target }));
    if (cachedApps?.editors?.length) {
      for (const ed of cachedApps.editors.slice(0, 4)) {
        addBtn(`用 ${ed.name} 打开`, () => invokeBackendFileAction({ action: 'openInEditor', editorId: ed.id, target: info.target }));
      }
    }
    addBtn('复制本地路径', () => {
      try { navigator.clipboard?.writeText?.(cleanDisplay); } catch {}
    });

    (document.body || document.documentElement).appendChild(menu);
  }

  function handleContextMenu(ev) {
    if (!activeCfg || !activeCfg.fileLinkContextMenu) return;
    const info = extractTargetFromEvent(ev);
    if (!info) return;
    ev.preventDefault();
    ev.stopPropagation();
    showMenu(ev.clientX || 0, ev.clientY || 0, info);
  }

  function destroy() {
    activeCfg = null;
    closeMenu();
    if (boundContextHandler && typeof document !== 'undefined') {
      document.removeEventListener('contextmenu', boundContextHandler, true);
      boundContextHandler = null;
    }
  }

  function sync(cfg) {
    activeCfg = cfg;
    if (!cfg || !cfg.fileLinkContextMenu) {
      destroy();
      return;
    }
    if (!boundContextHandler && typeof document !== 'undefined') {
      boundContextHandler = handleContextMenu;
      document.addEventListener('contextmenu', boundContextHandler, true);
    }
  }

  globalThis.__agCsFileMenu = {
    sync,
    onClick: () => closeMenu(),
    onEscape: () => closeMenu(),
    destroy,
    isUnsafeFrontendTarget,
    insertMentionIntoLexical,
    setDetectedApps: (apps) => { cachedApps = apps; },
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = globalThis.__agCsFileMenu;
  }
})();
