// Frontend dynamic video/image wallpaper renderer with 3-tier fallback & hole-punching protection.
// Protects built-in browser viewport (wcvbrowser / [data-testid*="browser"]), media lightboxes, and frameless drag areas.
(() => {
  'use strict';
  const LAYER_ID = 'ag-cs-wallpaper-layer';
  const VIDEO_EXT_RE = /\.(?:mp4|webm)$/i;

  let activeCfg = null;
  let activeMeta = null;
  let activeBlobUrl = '';
  let onVisHandler = null;
  let onBlurHandler = null;
  let onFocusHandler = null;

  function revokeBlob() {
    if (activeBlobUrl) {
      try { URL.revokeObjectURL(activeBlobUrl); } catch {}
      activeBlobUrl = '';
    }
  }

  function buildMediaSources(fileName, meta) {
    const sources = [];
    if (meta?.wallpaperDir) {
      const norm = String(meta.wallpaperDir).replace(/\\/g, '/').replace(/^\/?/, '/');
      sources.push(`vscode-file://vscode-app${norm}/${encodeURIComponent(fileName)}`);
    }
    if (meta?.baseUrl) {
      sources.push(`${meta.baseUrl}/${encodeURIComponent(fileName)}`);
    }
    return sources;
  }

  async function loadViaCdpFallback(fileName) {
    if (typeof window === 'undefined' || typeof window.__wallpaperRead !== 'function') return '';
    try {
      const chunks = [];
      let offset = 0;
      let mime = 'application/octet-stream';
      for (let i = 0; i < 260; i += 1) {
        const res = await window.__wallpaperRead(JSON.stringify({ fileName, offset }));
        if (!res || !res.ok) return '';
        if (res.mime) mime = res.mime;
        if (res.dataBase64) {
          const bin = atob(res.dataBase64);
          const bytes = new Uint8Array(bin.length);
          for (let j = 0; j < bin.length; j += 1) bytes[j] = bin.charCodeAt(j);
          chunks.push(bytes);
          offset += bytes.length;
        }
        if (res.eof) break;
      }
      const blob = new Blob(chunks, { type: mime });
      revokeBlob();
      activeBlobUrl = URL.createObjectURL(blob);
      return activeBlobUrl;
    } catch {
      return '';
    }
  }

  function updateVideoPlayback() {
    if (typeof document === 'undefined') return;
    const vid = document.querySelector(`#${LAYER_ID} video`);
    if (!vid) return;
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    const shouldPause = Boolean(
      reduced ||
      (activeCfg?.wpPauseBlur !== false && (document.hidden || (typeof document.hasFocus === 'function' && !document.hasFocus())))
    );
    try {
      if (shouldPause) vid.pause?.();
      else vid.play?.().catch?.(() => {});
    } catch {}
  }

  function applyCssVars(cfg) {
    if (typeof document === 'undefined' || !document.documentElement) return;
    const root = document.documentElement;
    const mode = cfg?.wpMode || 'off';
    const hasFile = Boolean(cfg?.wpFile);
    if (mode === 'off' || !hasFile) {
      root.removeAttribute('data-ag-cs-wp-mode');
      root.style?.removeProperty?.('--ag-cs-wp-surface-alpha');
      root.style?.removeProperty?.('--ag-cs-wp-opacity');
      root.style?.removeProperty?.('--ag-cs-wp-blur');
      root.style?.removeProperty?.('--ag-cs-wp-dim');
      return;
    }
    root.setAttribute('data-ag-cs-wp-mode', mode);
    const surfaceAlpha = Math.max(15, Math.min(100, Number(cfg.wpSurfaceAlpha ?? 76))) / 100;
    const opacity = Math.max(5, Math.min(100, Number(cfg.wpOpacity ?? 35))) / 100;
    const blur = Math.max(0, Math.min(48, Number(cfg.wpBlur ?? 0)));
    const dim = Math.max(-50, Math.min(85, Number(cfg.wpDim ?? 25)));
    root.style?.setProperty?.('--ag-cs-wp-surface-alpha', String(surfaceAlpha));
    root.style?.setProperty?.('--ag-cs-wp-opacity', String(opacity));
    root.style?.setProperty?.('--ag-cs-wp-blur', `${blur}px`);
    root.style?.setProperty?.('--ag-cs-wp-dim', String(dim));
  }

  function mountMedia(cfg, meta) {
    if (typeof document === 'undefined') return;
    let layer = document.getElementById(LAYER_ID);
    if (!layer) {
      layer = document.createElement('div');
      layer.id = LAYER_ID;
      layer.setAttribute('aria-hidden', 'true');
      (document.body || document.documentElement).prepend(layer);
    }
    const fileName = cfg.wpFile;
    if (layer.getAttribute('data-wp-file') === fileName) {
      const vid = layer.querySelector('video');
      if (vid) {
        vid.playbackRate = Math.max(0.25, Math.min(2.0, (Number(cfg.wpRate ?? 100) || 100) / 100));
        updateVideoPlayback();
      }
      return;
    }
    layer.setAttribute('data-wp-file', fileName);
    layer.textContent = '';

    const isVideo = VIDEO_EXT_RE.test(fileName);
    const media = document.createElement(isVideo ? 'video' : 'img');
    media.className = 'ag-cs-wp-media';
    if (isVideo) {
      media.muted = true;
      media.loop = true;
      media.playsInline = true;
      media.autoplay = true;
      media.playbackRate = Math.max(0.25, Math.min(2.0, (Number(cfg.wpRate ?? 100) || 100) / 100));
    }

    const candidates = buildMediaSources(fileName, meta);
    let idx = 0;
    const tryNext = async () => {
      if (idx < candidates.length) {
        media.src = candidates[idx++];
      } else {
        const blobUrl = await loadViaCdpFallback(fileName);
        if (blobUrl) media.src = blobUrl;
      }
    };
    media.addEventListener('error', () => { tryNext(); });
    layer.appendChild(media);
    tryNext();
    if (isVideo) updateVideoPlayback();
  }

  function destroy() {
    activeCfg = null;
    revokeBlob();
    if (typeof document !== 'undefined') {
      const layer = document.getElementById(LAYER_ID);
      if (layer) layer.remove();
      applyCssVars({ wpMode: 'off', wpFile: '' });
      if (onVisHandler) {
        document.removeEventListener('visibilitychange', onVisHandler);
        onVisHandler = null;
      }
    }
    if (typeof window !== 'undefined') {
      if (onBlurHandler) { window.removeEventListener('blur', onBlurHandler); onBlurHandler = null; }
      if (onFocusHandler) { window.removeEventListener('focus', onFocusHandler); onFocusHandler = null; }
    }
  }

  function sync(cfg, meta) {
    activeCfg = cfg;
    if (meta) activeMeta = meta;
    else if (typeof globalThis !== 'undefined' && globalThis.__agCsWallpaperMeta) {
      activeMeta = globalThis.__agCsWallpaperMeta;
    }
    if (!cfg || cfg.wpMode === 'off' || !cfg.wpFile) {
      destroy();
      return;
    }
    applyCssVars(cfg);
    mountMedia(cfg, activeMeta);
    if (!onVisHandler && typeof document !== 'undefined') {
      onVisHandler = updateVideoPlayback;
      document.addEventListener('visibilitychange', onVisHandler);
    }
    if (!onBlurHandler && typeof window !== 'undefined') {
      onBlurHandler = updateVideoPlayback;
      onFocusHandler = updateVideoPlayback;
      window.addEventListener('blur', onBlurHandler);
      window.addEventListener('focus', onFocusHandler);
    }
  }

  function onWallpaperMeta(meta) {
    activeMeta = meta;
    if (activeCfg && activeCfg.wpMode !== 'off' && activeCfg.wpFile) {
      mountMedia(activeCfg, activeMeta);
    }
  }

  globalThis.__agCsWallpaper = {
    LAYER_ID,
    buildMediaSources,
    sync,
    onWallpaperMeta,
    destroy,
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = globalThis.__agCsWallpaper;
  }
})();
