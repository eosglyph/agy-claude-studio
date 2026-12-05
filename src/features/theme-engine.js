// Explicit cross-light/dark theme engine & 8-token custom color workshop for Claude Studio.
// Strict #RRGGBB hex validation blocks all CSS injection payloads.
(() => {
  'use strict';
  const THEME_STYLE_ID = 'ag-claude-studio-theme-vars';
  const HEX_RE = /^#[0-9a-fA-F]{6}$/;

  const PRESETS = Object.freeze({
    obsidian: {
      dark: false,
      accent: '#7c5cff', canvas: '#f7f7f9', sidebar: '#efeff3', composer: '#ffffff',
      bubble: '#ececf2', fg: '#1e1e24', mutedFg: '#646473', border: '#dcdce4',
    },
    'obsidian-dark': {
      dark: true,
      accent: '#9d7cff', canvas: '#141418', sidebar: '#101014', composer: '#1c1c22',
      bubble: '#23232b', fg: '#ececf0', mutedFg: '#9898a6', border: '#2e2e38',
    },
    claude: {
      dark: false,
      accent: '#d97757', canvas: '#f9f6f1', sidebar: '#f2ece2', composer: '#ffffff',
      bubble: '#efe7dc', fg: '#2b2520', mutedFg: '#766b61', border: '#e2d7c8',
    },
    'claude-dark': {
      dark: true,
      accent: '#e08666', canvas: '#1b1918', sidebar: '#141312', composer: '#23201e',
      bubble: '#2b2724', fg: '#f0ebe4', mutedFg: '#a89f96', border: '#38332e',
    },
    nord: {
      dark: false,
      accent: '#5e81ac', canvas: '#eceff4', sidebar: '#e5e9f0', composer: '#f8fafc',
      bubble: '#e0e6f0', fg: '#2e3440', mutedFg: '#5e6b82', border: '#d8dee9',
    },
    'nord-dark': {
      dark: true,
      accent: '#88c0d0', canvas: '#2e3440', sidebar: '#262b36', composer: '#3b4252',
      bubble: '#434c5e', fg: '#eceff4', mutedFg: '#aeb7c6', border: '#4c566a',
    },
    catppuccin: {
      dark: false,
      accent: '#8839ef', canvas: '#eff1f5', sidebar: '#e6e9ef', composer: '#f8f9fc',
      bubble: '#dce0e8', fg: '#4c4f69', mutedFg: '#6c6f85', border: '#ccd0da',
    },
    'catppuccin-dark': {
      dark: true,
      accent: '#cba6f7', canvas: '#1e1e2e', sidebar: '#181825', composer: '#26263a',
      bubble: '#313244', fg: '#cdd6f4', mutedFg: '#a6adc8', border: '#45475a',
    },
    rosepine: {
      dark: false,
      accent: '#b4637a', canvas: '#faf4ed', sidebar: '#f2e9e1', composer: '#fffaf3',
      bubble: '#efe5dc', fg: '#575279', mutedFg: '#797593', border: '#dfdad9',
    },
    'rosepine-dark': {
      dark: true,
      accent: '#ebbcba', canvas: '#191724', sidebar: '#14121d', composer: '#1f1d2e',
      bubble: '#26233a', fg: '#e0def4', mutedFg: '#908caa', border: '#403d52',
    },
    tokyo: {
      dark: false,
      accent: '#2e7de9', canvas: '#e1e2e7', sidebar: '#d5d6db', composer: '#eff0f5',
      bubble: '#d0d2dc', fg: '#3760bf', mutedFg: '#6172b0', border: '#c4c8da',
    },
    'tokyo-dark': {
      dark: true,
      accent: '#7aa2f7', canvas: '#1a1b26', sidebar: '#16161e', composer: '#24283b',
      bubble: '#292e42', fg: '#c0caf5', mutedFg: '#9aa5ce', border: '#3b4261',
    },
    dracula: {
      dark: false,
      accent: '#7c4dff', canvas: '#f8f8f2', sidebar: '#eeeee6', composer: '#ffffff',
      bubble: '#e8e6f2', fg: '#282a36', mutedFg: '#6272a4', border: '#d6d4e4',
    },
    'dracula-dark': {
      dark: true,
      accent: '#bd93f9', canvas: '#282a36', sidebar: '#21222c', composer: '#313444',
      bubble: '#383a59', fg: '#f8f8f2', mutedFg: '#a4b0d6', border: '#44475a',
    },
    emerald: {
      dark: false,
      accent: '#059669', canvas: '#f3f8f6', sidebar: '#e7f1ed', composer: '#ffffff',
      bubble: '#e0eee8', fg: '#15332a', mutedFg: '#4c7366', border: '#cde2d9',
    },
    'emerald-dark': {
      dark: true,
      accent: '#34d399', canvas: '#0f1c18', sidebar: '#0b1512', composer: '#162721',
      bubble: '#1d332c', fg: '#e6f5ef', mutedFg: '#8fb8a8', border: '#26443a',
    },
  });

  function hexToRgb(hex) {
    const clean = String(hex || '').replace('#', '');
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }

  function relativeLuminance(hex) {
    if (!HEX_RE.test(String(hex || ''))) return 0.5;
    const [r, g, b] = hexToRgb(hex).map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function mixHex(hexA, hexB, weightB) {
    const a = hexToRgb(hexA);
    const b = hexToRgb(hexB);
    const w = Math.max(0, Math.min(1, weightB));
    const mix = a.map((v, i) => Math.round(v * (1 - w) + b[i] * w));
    return `#${mix.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  }

  function rgbaStr(hex, alpha) {
    const [r, g, b] = hexToRgb(hex);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function resolveEffectiveDark(cfg, hostIsDark = false) {
    const palette = String(cfg?.palette || 'host');
    if (palette === 'host') return Boolean(hostIsDark);
    if (palette.endsWith('-dark')) return true;
    if (Object.prototype.hasOwnProperty.call(PRESETS, palette)) return false;
    if (palette === 'custom') {
      const ct = cfg?.customTheme || {};
      if (ct.mode === 'dark') return true;
      if (ct.mode === 'light') return false;
      if (HEX_RE.test(String(ct.canvas || ''))) {
        return relativeLuminance(ct.canvas) < 0.42;
      }
      return Boolean(hostIsDark);
    }
    return Boolean(hostIsDark);
  }

  function resolveTokens(cfg, effectiveDark) {
    const palette = String(cfg?.palette || 'host');
    if (palette === 'host') return null;
    if (Object.prototype.hasOwnProperty.call(PRESETS, palette)) {
      return { ...PRESETS[palette] };
    }
    if (palette === 'custom') {
      const ct = cfg?.customTheme || {};
      const baseKey =
        (typeof ct.base === 'string' && Object.prototype.hasOwnProperty.call(PRESETS, ct.base))
          ? ct.base
          : effectiveDark ? 'claude-dark' : 'claude';
      const base = { ...PRESETS[baseKey] };
      for (const k of ['accent', 'canvas', 'sidebar', 'composer', 'bubble', 'fg', 'mutedFg', 'border']) {
        if (typeof ct[k] === 'string' && HEX_RE.test(ct[k].trim())) {
          base[k] = ct[k].trim().toLowerCase();
        }
      }
      base.dark = effectiveDark;
      return base;
    }
    return null;
  }

  function deriveVariablesCss(paletteId, tokens) {
    const isDark = Boolean(tokens.dark);
    const { accent, canvas, sidebar, composer, bubble, fg, mutedFg, border } = tokens;
    const accentHover = mixHex(accent, isDark ? '#ffffff' : '#000000', 0.14);
    const accentSoft = rgbaStr(accent, isDark ? 0.18 : 0.12);
    const accentGlow = rgbaStr(accent, isDark ? 0.34 : 0.24);
    const elevated = mixHex(composer, fg, isDark ? 0.04 : 0.02);
    const subtleBg = mixHex(canvas, fg, isDark ? 0.05 : 0.03);
    const codeBg = mixHex(canvas, isDark ? '#000000' : '#111111', isDark ? 0.25 : 0.05);
    const borderStrong = mixHex(border, fg, 0.18);
    const glassBg = rgbaStr(composer, isDark ? 0.72 : 0.78);
    const glassBorder = rgbaStr(fg, isDark ? 0.12 : 0.08);
    const shadow = isDark ? 'rgba(0, 0, 0, 0.45)' : 'rgba(15, 23, 42, 0.10)';

    const synKeyword = accent;
    const synString = isDark ? '#a6e3a1' : '#2e7d32';
    const synNumber = isDark ? '#fab387' : '#c65d1e';
    const synFunc = isDark ? '#89b4fa' : '#1d5bbf';
    const synComment = mutedFg;
    const synType = isDark ? '#f9e2af' : '#9a6700';
    const synAttr = isDark ? '#94e2d5' : '#0f766e';

    const decls = [
      `--ag-cs-accent: ${accent};`,
      `--ag-cs-accent-hover: ${accentHover};`,
      `--ag-cs-accent-soft: ${accentSoft};`,
      `--ag-cs-accent-glow: ${accentGlow};`,
      `--ag-cs-canvas: ${canvas};`,
      `--ag-cs-bg: ${canvas};`,
      `--ag-cs-sidebar: ${sidebar};`,
      `--ag-cs-composer: ${composer};`,
      `--ag-cs-surface: ${composer};`,
      `--ag-cs-elevated: ${elevated};`,
      `--ag-cs-bubble: ${bubble};`,
      `--ag-cs-subtle-bg: ${subtleBg};`,
      `--ag-cs-code-bg: ${codeBg};`,
      `--ag-cs-fg: ${fg};`,
      `--ag-cs-text: ${fg};`,
      `--ag-cs-muted-fg: ${mutedFg};`,
      `--ag-cs-text-muted: ${mutedFg};`,
      `--ag-cs-border: ${border};`,
      `--ag-cs-border-strong: ${borderStrong};`,
      `--ag-cs-glass-bg: ${glassBg};`,
      `--ag-cs-glass-border: ${glassBorder};`,
      `--ag-cs-shadow: ${shadow};`,
      `--ag-cs-input-bg: ${composer};`,
      `--ag-cs-input-border: ${border};`,
      `--ag-cs-card-bg: ${composer};`,
      `--ag-cs-card-border: ${border};`,
      `--ag-cs-hover-bg: ${subtleBg};`,
      `--ag-cs-active-bg: ${accentSoft};`,
      `--ag-cs-ring-track: ${border};`,
      `--ag-cs-ring-fill: ${accent};`,
      `--ag-cs-badge-bg: ${accentSoft};`,
      `--ag-cs-badge-fg: ${accent};`,
      `--ag-cs-scrollbar-thumb: ${rgbaStr(mutedFg, 0.35)};`,
      `--ag-cs-scrollbar-hover: ${rgbaStr(mutedFg, 0.55)};`,
      `--ag-cs-tooltip-bg: ${elevated};`,
      `--ag-cs-tooltip-fg: ${fg};`,
      `--ag-cs-popover-bg: ${elevated};`,
      `--ag-cs-popover-border: ${borderStrong};`,
      `--syntax-keyword: ${synKeyword};`,
      `--syntax-string: ${synString};`,
      `--syntax-number: ${synNumber};`,
      `--syntax-function: ${synFunc};`,
      `--syntax-comment: ${synComment};`,
      `--syntax-type: ${synType};`,
      `--syntax-attr: ${synAttr};`,
      `color-scheme: ${isDark ? 'dark' : 'light'};`,
    ].join('\n  ');

    const safeId = String(paletteId).replace(/[^a-z0-9-]/g, '');
    return [
      `html[data-ag-cs-style][data-ag-cs-palette="${safeId}"],`,
      `html[data-ag-cs-style][data-ag-cs-palette="${safeId}"] > body.theme-dark,`,
      `html[data-ag-cs-style][data-ag-cs-palette="${safeId}"] > body.theme-light {`,
      `  ${decls}`,
      `}`,
    ].join('\n');
  }

  function destroy() {
    if (typeof document === 'undefined') return;
    const style = document.getElementById(THEME_STYLE_ID);
    if (style) style.remove();
    const root = document.documentElement;
    if (root) root.removeAttribute('data-ag-cs-effective-theme');
  }

  function sync(cfg, { hostIsDark } = {}) {
    if (typeof document === 'undefined') return null;
    const root = document.documentElement;
    if (!cfg || !cfg.palette || cfg.palette === 'host') {
      destroy();
      return { effectiveDark: Boolean(hostIsDark), palette: 'host' };
    }
    const inferredHostDark =
      hostIsDark !== undefined
        ? Boolean(hostIsDark)
        : Boolean(document.body?.classList?.contains('theme-dark'));
    const effectiveDark = resolveEffectiveDark(cfg, inferredHostDark);
    const tokens = resolveTokens(cfg, effectiveDark);
    if (!tokens) {
      destroy();
      return { effectiveDark: inferredHostDark, palette: 'host' };
    }
    if (root) {
      root.setAttribute('data-ag-cs-effective-theme', effectiveDark ? 'dark' : 'light');
    }
    const css = deriveVariablesCss(cfg.palette, tokens);
    let style = document.getElementById(THEME_STYLE_ID);
    if (!style) {
      style = document.createElement('style');
      style.id = THEME_STYLE_ID;
      (document.head || root).appendChild(style);
    }
    if (style.textContent !== css) style.textContent = css;
    return { effectiveDark, palette: cfg.palette, tokens };
  }

  globalThis.__agCsThemeEngine = {
    THEME_STYLE_ID,
    PRESETS,
    resolveEffectiveDark,
    resolveTokens,
    deriveVariablesCss,
    sync,
    destroy,
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = globalThis.__agCsThemeEngine;
  }
})();
