import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { readStudioHtml } from '../sidecars/studio/server/html-bundle.mjs';
import { applyConfigUpdate, resetStudioConfig } from '../sidecars/studio/server/studio-status.mjs';

const require = createRequire(import.meta.url);
const cdp = require('../src/cdp.js');
const uiRuntime = require('../src/ui-runtime.js');

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const CONFIG_EXAMPLE = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'config.example.json'), 'utf8'));

const EMPTY_RUNTIME = Object.freeze({
  extraOptOut: [],
  periodicOverride: null,
  cloudPack: null,
});

const ALL_OFF_CONFIG = Object.freeze({
  ...cdp.DEFAULT_CONFIG,
  language: 'en',
  palette: 'host',
  homeLayout: 'off',
  stepTimelineStyle: 'off',
  mascot: 'off',
  workingDots: false,
  logoInk: 'host',
  pinRightPane: 'off',
  effortSliderStyle: 'off',
  glassEffect: false,
  composerRestyle: false,
  workedForSummary: false,
  usageStatsEnabled: false,
  smoothCaret: false,
  sidebarRestyle: false,
  sidebarCompact: false,
  sidebarPolish: false,
  sidebarEmptyCollapse: false,
  sidebarExtensionsSection: false,
  compactEnhance: false,
  periodicSelector: false,
  orchestratorSwitch: false,
  fileLinkContextMenu: false,
  imageContextMenu: false,
  pluginCardContextMenu: false,
  fileTreeContextMenu: false,
  smartRenameMenu: false,
  compactChatLayout: false,
  windowUnreadBadge: false,
  conversationFork: false,
  toolbarPluginPin: false,
  geminiLoader: false,
  quotaAutoRetry: false,
  thoughtTranslate: false,
  chatFontFamily: '',
  codeFontFamily: '',
  pinnedToolbarPlugins: [],
});

function createRuntimeDomSandbox() {
  let observerCount = 0;
  const elementsById = new Map();
  const storage = new Map();

  function makeEl(tag, { id = '', className = '', attrs = {}, text = '' } = {}) {
    const attrMap = new Map(Object.entries(attrs));
    const classes = new Set(String(className || '').split(/\s+/).filter(Boolean));
    const styles = new Map();
    const el = {
      nodeType: 1,
      tagName: String(tag || 'DIV').toUpperCase(),
      _id: id,
      get id() { return this._id; },
      set id(v) {
        if (this._id && elementsById.get(this._id) === this) elementsById.delete(this._id);
        this._id = String(v || '');
        if (this._id) {
          attrMap.set('id', this._id);
          if (this.isConnected) elementsById.set(this._id, this);
        } else {
          attrMap.delete('id');
        }
      },
      children: [],
      childNodes: [],
      parentElement: null,
      parentNode: null,
      isConnected: false,
      _text: text,
      get textContent() { return this._text; },
      set textContent(v) { this._text = String(v ?? ''); },
      style: {
        setProperty(k, v) { styles.set(k, String(v)); },
        getPropertyValue(k) { return styles.get(k) || ''; },
        removeProperty(k) { styles.delete(k); },
        get cssText() {
          return Array.from(styles.entries()).map(([k, v]) => `${k}: ${v}`).join('; ');
        },
      },
      classList: {
        add: (...xs) => xs.forEach((x) => x && classes.add(x)),
        remove: (...xs) => xs.forEach((x) => classes.delete(x)),
        contains: (x) => classes.has(x),
        toggle(x, f) {
          const on = f === undefined ? !classes.has(x) : Boolean(f);
          if (on) classes.add(x); else classes.delete(x);
          return on;
        },
      },
      get className() { return Array.from(classes).join(' '); },
      set className(v) {
        classes.clear();
        String(v || '').split(/\s+/).filter(Boolean).forEach((x) => classes.add(x));
      },
      getAttribute(k) {
        if (k === 'style') return this.style.cssText || null;
        return attrMap.has(k) ? attrMap.get(k) : null;
      },
      setAttribute(k, v) {
        attrMap.set(k, String(v));
        if (k === 'id') this.id = v;
      },
      hasAttribute(k) {
        if (k === 'style') return Boolean(this.style.cssText);
        return attrMap.has(k);
      },
      removeAttribute(k) {
        attrMap.delete(k);
        if (k === 'id') this.id = '';
      },
      getAttributeNames() { return Array.from(attrMap.keys()); },
      get firstElementChild() { return this.children[0] || null; },
      get lastElementChild() { return this.children[this.children.length - 1] || null; },
      appendChild(child) {
        child.parentElement = this;
        child.parentNode = this;
        this.children.push(child);
        this.childNodes.push(child);
        const markConn = (n, val) => {
          n.isConnected = val;
          if (val && n._id) elementsById.set(n._id, n);
          for (const ch of n.children || []) markConn(ch, val);
        };
        markConn(child, this.isConnected);
        return child;
      },
      append(...nodes) { nodes.forEach((n) => this.appendChild(n)); },
      remove() {
        if (this.parentElement) {
          this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
          this.parentElement.childNodes = this.parentElement.childNodes.filter((c) => c !== this);
          this.parentElement = null;
          this.parentNode = null;
        }
        this.isConnected = false;
        if (this._id && elementsById.get(this._id) === this) elementsById.delete(this._id);
      },
      matches(sel) {
        return sel.split(',').some((raw) => {
          const s = raw.trim();
          if (!s) return false;
          if (s.startsWith('style#')) return this.tagName === 'STYLE' && this._id === s.slice(6);
          if (s.startsWith('#')) return this._id === s.slice(1);
          if (s.startsWith('.')) return classes.has(s.slice(1));
          const m = s.match(/^\[([^=\]*~^$|]+)(?:(\*?=)"([^"]*)")?\]$/);
          if (m) {
            const val = this.getAttribute(m[1]);
            if (val === null) return false;
            if (!m[2]) return true;
            return m[2] === '*=' ? val.includes(m[3]) : val === m[3];
          }
          return this.tagName === s.toUpperCase();
        });
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (cur.matches?.(sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (node) => {
          for (const ch of node.children || []) {
            if (ch.matches?.(sel)) out.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      addEventListener() {},
      removeEventListener() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1200, height: 800, right: 1200, bottom: 800 }),
    };
    return el;
  }

  const html = makeEl('html');
  html.isConnected = true;
  const head = makeEl('head');
  const body = makeEl('body');
  html.append(head, body);

  const document = {
    nodeType: 9,
    documentElement: html,
    head,
    body,
    readyState: 'complete',
    hidden: false,
    title: 'Jetski Web',
    createElement: (tag) => makeEl(tag),
    getElementById: (id) => elementsById.get(id) || html.querySelector(`#${id}`) || null,
    querySelector: (sel) => html.querySelector(sel),
    querySelectorAll: (sel) => html.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
    createTreeWalker: () => ({ nextNode: () => null }),
  };

  const sandbox = {
    window: null,
    globalThis: null,
    document,
    location: { protocol: 'https:', href: 'https://127.0.0.1:2342/c/11111111-1111-1111-1111-111111111111', pathname: '/c/11111111-1111-1111-1111-111111111111' },
    navigator: { language: 'zh-CN', userAgent: 'Mozilla/5.0' },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    MutationObserver: class {
      constructor() { observerCount += 1; }
      observe() {}
      disconnect() {}
    },
    ResizeObserver: class { observe() {} disconnect() {} },
    NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
    CSS: { supports: () => true },
    getComputedStyle: () => ({ backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(20, 20, 19)', getPropertyValue: () => '' }),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    performance: { now: () => Date.now() },
    console,
    URL, Math, Date, JSON, Set, Map, WeakMap, WeakSet, Array, Object, Number, String, Boolean, RegExp, Error, Promise, Symbol,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  return {
    sandbox,
    document,
    html,
    head,
    body,
    observerConstructions: () => observerCount,
  };
}

function createStudioDomSandbox() {
  const listenersByEl = new WeakMap();
  const storage = new Map();
  const elementsById = new Map();

  function makeEl(tag, id = '') {
    const attrs = new Map();
    const classes = new Set();
    const styles = new Map();
    const el = {
      tagName: String(tag || 'DIV').toUpperCase(),
      nodeType: 1,
      _id: id,
      get id() { return this._id; },
      set id(v) {
        this._id = String(v || '');
        if (this._id) elementsById.set(this._id, this);
      },
      children: [],
      parentElement: null,
      hidden: false,
      disabled: false,
      value: '',
      maxLength: -1,
      placeholder: '',
      title: '',
      type: '',
      _text: '',
      _innerHTML: '',
      get textContent() {
        return this.children.length ? this._text + this.children.map((c) => c.textContent).join('') : this._text;
      },
      set textContent(v) {
        this._text = String(v ?? '');
        this.children = [];
      },
      get innerHTML() { return this._innerHTML; },
      set innerHTML(v) {
        this._innerHTML = String(v ?? '');
        this.children = [];
        this._text = '';
      },
      get childElementCount() { return this.children.length; },
      classList: {
        add: (...xs) => xs.forEach((x) => x && classes.add(x)),
        remove: (...xs) => xs.forEach((x) => classes.delete(x)),
        contains: (x) => classes.has(x),
        toggle(x, f) {
          const on = f === undefined ? !classes.has(x) : Boolean(f);
          if (on) classes.add(x); else classes.delete(x);
          return on;
        },
      },
      get className() { return Array.from(classes).join(' '); },
      set className(v) {
        classes.clear();
        String(v || '').split(/\s+/).filter(Boolean).forEach((x) => classes.add(x));
      },
      style: {
        setProperty(k, v) { styles.set(k, String(v)); },
        getPropertyValue(k) { return styles.get(k) || ''; },
        removeProperty(k) { styles.delete(k); },
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'id') this.id = v;
      },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      hasAttribute(k) { return attrs.has(k); },
      removeAttribute(k) { attrs.delete(k); },
      toggleAttribute(k, force) {
        const on = force === undefined ? !attrs.has(k) : Boolean(force);
        if (on) attrs.set(k, ''); else attrs.delete(k);
        return on;
      },
      appendChild(child) {
        if (!child) return child;
        child.parentElement = this;
        this.children.push(child);
        return child;
      },
      append(...nodes) { nodes.forEach((n) => this.appendChild(n)); },
      addEventListener(ev, fn) {
        let map = listenersByEl.get(this);
        if (!map) { map = new Map(); listenersByEl.set(this, map); }
        if (!map.has(ev)) map.set(ev, []);
        map.get(ev).push(fn);
      },
      dispatch(ev, payload = {}) {
        const list = listenersByEl.get(this)?.get(ev) || [];
        let prevented = false;
        const eventObj = {
          type: ev,
          target: this,
          currentTarget: this,
          preventDefault() { prevented = true; },
          ...payload,
        };
        for (const fn of list) fn(eventObj);
        return { prevented };
      },
      focus() { doc.activeElement = this; },
      matches(sel) {
        return sel.split(',').some((raw) => {
          const s = raw.trim();
          if (!s) return false;
          let rest = s;
          const tagM = rest.match(/^([a-zA-Z0-9_-]+)/);
          if (tagM) {
            if (this.tagName !== tagM[1].toUpperCase()) return false;
            rest = rest.slice(tagM[1].length);
          }
          const tokRe = /(\.[a-zA-Z0-9_-]+|#[a-zA-Z0-9_-]+|\[[^\]]+\])/g;
          let m;
          let matched = Boolean(tagM);
          while ((m = tokRe.exec(rest)) !== null) {
            matched = true;
            const tok = m[1];
            if (tok.startsWith('.')) {
              if (!classes.has(tok.slice(1))) return false;
            } else if (tok.startsWith('#')) {
              if (this._id !== tok.slice(1)) return false;
            } else {
              const am = tok.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
              if (!am) return false;
              const v = attrs.get(am[1]);
              if (v === undefined) return false;
              if (am[2] !== undefined && v !== am[2]) return false;
            }
          }
          return matched;
        });
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (cur.matches(sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (node) => {
          for (const ch of node.children) {
            if (ch.matches(sel)) out.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentElement;
        }
        return false;
      },
    };
    if (id) elementsById.set(id, el);
    return el;
  }

  const docEl = makeEl('html');
  const body = makeEl('body');
  const sections = makeEl('div', 'sections');
  const toast = makeEl('div', 'toast');
  body.append(sections, toast);
  docEl.append(body);

  const doc = {
    documentElement: docEl,
    body,
    activeElement: null,
    createElement: (tag) => makeEl(tag),
    createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt), children: [], matches: () => false }),
    getElementById: (id) => elementsById.get(id) || null,
    querySelector: (sel) => docEl.querySelector(sel),
    querySelectorAll: (sel) => docEl.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
  };

  const sandbox = {
    window: null,
    globalThis: null,
    document: doc,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    sessionStorage: {
      getItem: () => null,
      setItem() {},
      removeItem() {},
    },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    addEventListener() {},
    removeEventListener() {},
    setTimeout: () => 1,
    clearTimeout() {},
    requestAnimationFrame: (fn) => { fn(); return 1; },
    console,
    Math, Date, JSON, Set, Map, Array, Object, Number, String, Boolean, RegExp, Error, Promise, URL,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  return { sandbox, doc, sections };
}

test('custom font validation & sanitization accept real local fonts and reject CSS injection payloads', () => {
  assert.equal(cdp.DEFAULT_CONFIG.chatFontFamily, '');
  assert.equal(cdp.DEFAULT_CONFIG.codeFontFamily, '');
  assert.equal(CONFIG_EXAMPLE.chatFontFamily, '');
  assert.equal(CONFIG_EXAMPLE.codeFontFamily, '');
  assert.equal(cdp.FONT_FAMILY_MAX_LENGTH, 120);

  for (const key of ['chatFontFamily', 'codeFontFamily']) {
    assert.equal(cdp.validateConfigSetting(key, ''), true, `${key} allows empty string`);
    assert.equal(cdp.validateConfigSetting(key, 'Maple Mono NF CN'), true);
    assert.equal(cdp.validateConfigSetting(key, 'JetBrains Mono, PingFang SC'), true);
    assert.equal(cdp.validateConfigSetting(key, 'LXGW WenKai, serif'), true);
    assert.equal(cdp.validateConfigSetting(key, 'M+ 1m'), true);
    assert.equal(cdp.validateConfigSetting(key, '思源黑体 CN'), true);
    assert.equal(cdp.validateConfigSetting(key, 'ヒラギノ角ゴ ProN'), true);
    assert.equal(cdp.validateConfigSetting(key, "'Fira Code', monospace"), true, 'matched outer single quotes accepted');
    assert.equal(cdp.validateConfigSetting(key, '"Maple Mono NF CN", \'PingFang SC\''), true, 'matched outer quotes accepted');
    assert.equal(cdp.validateConfigSetting(key, 'A'.repeat(120)), true, 'exact 120-char length allowed');
    assert.equal(cdp.validateConfigSetting(key, '  ' + 'A'.repeat(120) + '  '), true, 'trim-before-length parity with sanitizer');

    // Invalid / CSS injection payloads must be rejected
    const badInputs = [
      null,
      123,
      true,
      [],
      '   ',
      '""',
      "''",
      "'   '",
      "'Fira Code\"",
      '"\'Fira Code\'"',
      '"inherit"',
      "'initial'",
      '"Maple\\" ; color: red"',
      '"Maple"; color: red',
      '"Maple, Mono"',
      'A'.repeat(121),
      '  ' + 'A'.repeat(121) + '  ',
      'Maple Mono; color: red',
      'Maple Mono} body { display: none',
      'Maple Mono{font-size:99px}',
      'url(https://evil.example/font.woff2)',
      '@import url(https://evil.example/x.css)',
      'expression(alert(1))',
      'Maple" ; --x: 1',
      "Maple' ; --x: 1",
      'Maple\\22 ;',
      'Maple\nMono',
      'Maple\rMono',
      'Maple\0Mono',
      '<script>alert(1)</script>',
      'inherit',
      'initial',
      'unset',
      'revert',
      'default',
      '---',
      ',Maple Mono',
      'Maple Mono,',
      'Maple, , Mono',
      'F1, F2, F3, F4, F5, F6',
    ];
    for (const bad of badInputs) {
      assert.equal(cdp.validateConfigSetting(key, bad), false, `${key} must reject ${JSON.stringify(bad)}`);
    }
  }

  // Formatting preserves safe quoting and unquoted CSS generic keywords
  assert.equal(cdp.formatFontFamilyCss('Maple Mono NF CN'), '"Maple Mono NF CN"');
  assert.equal(cdp.formatFontFamilyCss('  Maple   Mono  NF  CN  '), '"Maple Mono NF CN"');
  assert.equal(cdp.formatFontFamilyCss('Maple Mono NF CN, PingFang SC'), '"Maple Mono NF CN", "PingFang SC"');
  assert.equal(cdp.formatFontFamilyCss('LXGW WenKai, Serif'), '"LXGW WenKai", serif');
  assert.equal(cdp.formatFontFamilyCss('Maple Mono NF CN, monospace'), '"Maple Mono NF CN", monospace');
  assert.equal(cdp.formatFontFamilyCss("'Fira Code', monospace"), '"Fira Code", monospace');
  assert.equal(cdp.formatFontFamilyCss('"Maple Mono NF CN", \'PingFang SC\''), '"Maple Mono NF CN", "PingFang SC"');
  assert.equal(cdp.formatFontFamilyCss('  ' + 'A'.repeat(120) + '  '), '"' + 'A'.repeat(120) + '"');
  assert.equal(cdp.formatFontFamilyCss(''), '');
  assert.equal(cdp.formatFontFamilyCss('Maple; color: red'), '');
  assert.equal(cdp.formatFontFamilyCss('"Maple"; color: red'), '');
  assert.equal(cdp.formatFontFamilyCss('url(https://evil.example/x.woff2)'), '');

  // sanitizeConfig normalizes whitespace, unwraps matched outer quotes, and drops invalid persisted values
  const sanitized = cdp.sanitizeConfig({
    chatFontFamily: '  "LXGW   WenKai" , \'PingFang SC\'  ',
    codeFontFamily: 'Maple; color: red',
  });
  assert.equal(sanitized.chatFontFamily, 'LXGW WenKai, PingFang SC');
  assert.equal(sanitized.codeFontFamily, '');
});

test('custom fonts respect RendererConfigDeltaV1 3072-byte UTF-8 budget and omit empty defaults', () => {
  const hash = cdp.computeHash(cdp.readRuntimeBundle());

  // 1. Default empty fonts add 0 keys to delta
  const defaultDelta = cdp.buildRendererConfigDelta(cdp.DEFAULT_CONFIG, hash, EMPTY_RUNTIME);
  assert.equal(Object.hasOwn(defaultDelta, 'chatFontFamily'), false, 'empty chatFontFamily omitted from delta');
  assert.equal(Object.hasOwn(defaultDelta, 'codeFontFamily'), false, 'empty codeFontFamily omitted from delta');
  const defaultScript = cdp.buildConfigScriptExpression(cdp.DEFAULT_CONFIG, hash, EMPTY_RUNTIME);
  assert.ok(defaultScript.length > 0 && Buffer.byteLength(defaultScript, 'utf8') < cdp.CONFIG_SCRIPT_BUDGET_BYTES);

  // 2. Realistic custom fonts fit comfortably within 3072B budget
  const customCfg = {
    ...cdp.DEFAULT_CONFIG,
    chatFontFamily: 'LXGW WenKai',
    codeFontFamily: 'Maple Mono NF CN',
  };
  const customDelta = cdp.buildRendererConfigDelta(customCfg, hash, EMPTY_RUNTIME);
  assert.equal(customDelta.chatFontFamily, 'LXGW WenKai');
  assert.equal(customDelta.codeFontFamily, 'Maple Mono NF CN');
  const customScript = cdp.buildConfigScriptExpression(customCfg, hash, EMPTY_RUNTIME);
  assert.ok(
    customScript.length > 0 && Buffer.byteLength(customScript, 'utf8') < cdp.CONFIG_SCRIPT_BUDGET_BYTES,
    `custom font script must fit under ${cdp.CONFIG_SCRIPT_BUDGET_BYTES}B (got ${Buffer.byteLength(customScript, 'utf8')}B)`,
  );

  // 3. Max-length (120 chars x 2) fonts still fit under 3072B budget
  const maxCfg = {
    ...cdp.DEFAULT_CONFIG,
    chatFontFamily: 'A'.repeat(120),
    codeFontFamily: 'B'.repeat(120),
  };
  const maxScript = cdp.buildConfigScriptExpression(maxCfg, hash, EMPTY_RUNTIME);
  assert.ok(
    maxScript.length > 0 && Buffer.byteLength(maxScript, 'utf8') < cdp.CONFIG_SCRIPT_BUDGET_BYTES,
    `max-length custom font script must fit under ${cdp.CONFIG_SCRIPT_BUDGET_BYTES}B (got ${Buffer.byteLength(maxScript, 'utf8')}B)`,
  );
});

test('custom fonts respect dormancy guard, apply independently, and tear down cleanly', () => {
  // 1. All-off with empty OR invalid non-empty fonts stays dormant (0 observers, no font attrs/vars)
  for (const [label, extra] of [
    ['empty fonts', {}],
    ['CSS injection string', { chatFontFamily: 'Evil; color: red' }],
    ['disallowed CSS keyword', { codeFontFamily: 'inherit' }],
    ['url() payload', { chatFontFamily: 'url(https://evil.example/x.woff2)' }],
    ['too many segments', { codeFontFamily: 'F1, F2, F3, F4, F5, F6' }],
  ]) {
    const cfg = { ...ALL_OFF_CONFIG, ...extra };
    assert.equal(cdp.isAllFeaturesDisabled(cfg), true, `cdp dormancy for ${label}`);
    const dormantDom = createRuntimeDomSandbox();
    try {
      vm.runInNewContext(cdp.buildInjectExpression(cfg), dormantDom.sandbox);
      assert.equal(dormantDom.observerConstructions(), 0, `${label} must not wake dormant runtime`);
      assert.equal(dormantDom.html.getAttribute('data-ag-cs-chat-font'), null);
      assert.equal(dormantDom.html.getAttribute('data-ag-cs-code-font'), null);
      assert.equal(dormantDom.html.style.getPropertyValue('--ag-cs-chat-font'), '');
      assert.equal(dormantDom.html.style.getPropertyValue('--ag-cs-code-font'), '');
    } finally {
      dormantDom.sandbox.__agClaudeStudio?.destroy?.();
    }
  }

  // 2. Setting chatFontFamily alone wakes runtime and applies ONLY chat font
  const chatOnlyCfg = { ...ALL_OFF_CONFIG, chatFontFamily: 'LXGW WenKai' };
  assert.equal(cdp.isAllFeaturesDisabled(chatOnlyCfg), false);
  const dom = createRuntimeDomSandbox();
  try {
    vm.runInNewContext(cdp.buildInjectExpression(chatOnlyCfg), dom.sandbox);
    assert.ok(dom.observerConstructions() >= 1, 'non-empty chatFontFamily must wake runtime');
    assert.equal(dom.html.getAttribute('data-ag-cs-chat-font'), 'on');
    assert.equal(dom.html.style.getPropertyValue('--ag-cs-chat-font'), '"LXGW WenKai"');
    assert.equal(dom.html.getAttribute('data-ag-cs-code-font'), null);
    assert.equal(dom.html.style.getPropertyValue('--ag-cs-code-font'), '');

    // 3. Delta refresh adds codeFontFamily independently
    const hash = dom.sandbox.__agClaudeStudio.codeHash;
    const bothCfg = { ...ALL_OFF_CONFIG, chatFontFamily: 'LXGW WenKai', codeFontFamily: 'Maple Mono NF CN' };
    vm.runInNewContext(cdp.buildConfigScriptExpression(bothCfg, hash, EMPTY_RUNTIME), dom.sandbox);
    assert.equal(dom.html.getAttribute('data-ag-cs-chat-font'), 'on');
    assert.equal(dom.html.style.getPropertyValue('--ag-cs-chat-font'), '"LXGW WenKai"');
    assert.equal(dom.html.getAttribute('data-ag-cs-code-font'), 'on');
    assert.equal(dom.html.style.getPropertyValue('--ag-cs-code-font'), '"Maple Mono NF CN"');

    // 4. Clearing chatFontFamily leaves codeFontFamily intact
    const codeOnlyCfg = { ...ALL_OFF_CONFIG, chatFontFamily: '', codeFontFamily: 'Maple Mono NF CN' };
    vm.runInNewContext(cdp.buildConfigScriptExpression(codeOnlyCfg, hash, EMPTY_RUNTIME), dom.sandbox);
    assert.equal(dom.html.getAttribute('data-ag-cs-chat-font'), null);
    assert.equal(dom.html.style.getPropertyValue('--ag-cs-chat-font'), '');
    assert.equal(dom.html.getAttribute('data-ag-cs-code-font'), 'on');
    assert.equal(dom.html.style.getPropertyValue('--ag-cs-code-font'), '"Maple Mono NF CN"');

    // 5. Malicious value pushed directly via refreshConfig is ignored cleanly
    dom.sandbox.__agClaudeStudio.refreshConfig({
      ...ALL_OFF_CONFIG,
      chatFontFamily: 'Evil; color: red',
      codeFontFamily: 'url(https://evil.example/x.woff2)',
    });
    assert.equal(dom.html.getAttribute('data-ag-cs-chat-font'), null);
    assert.equal(dom.html.getAttribute('data-ag-cs-code-font'), null);
    assert.equal(dom.html.style.getPropertyValue('--ag-cs-chat-font'), '');
    assert.equal(dom.html.style.getPropertyValue('--ag-cs-code-font'), '');

    // 6. Re-apply both, then verify full teardown via REMOVE_EXPRESSION
    vm.runInNewContext(cdp.buildConfigScriptExpression(bothCfg, hash, EMPTY_RUNTIME), dom.sandbox);
    assert.equal(dom.html.getAttribute('data-ag-cs-chat-font'), 'on');
    assert.equal(dom.html.getAttribute('data-ag-cs-code-font'), 'on');
    vm.runInNewContext(cdp.REMOVE_EXPRESSION, dom.sandbox);
    assert.equal(dom.html.getAttribute('data-ag-cs-chat-font'), null);
    assert.equal(dom.html.getAttribute('data-ag-cs-code-font'), null);
    assert.equal(dom.html.style.getPropertyValue('--ag-cs-chat-font'), '');
    assert.equal(dom.html.style.getPropertyValue('--ag-cs-code-font'), '');
    assert.equal(dom.document.getElementById(cdp.STYLE_ID), null);
  } finally {
    dom.sandbox.__agClaudeStudio?.destroy?.();
  }

  // 7. Standalone clearRuntimeDom() (when live controller is lost) cleans font attrs & vars
  const orphanDom = createRuntimeDomSandbox();
  orphanDom.html.setAttribute('data-ag-cs-chat-font', 'on');
  orphanDom.html.setAttribute('data-ag-cs-code-font', 'on');
  orphanDom.html.style.setProperty('--ag-cs-chat-font', '"LXGW WenKai"');
  orphanDom.html.style.setProperty('--ag-cs-code-font', '"Maple Mono NF CN"');
  vm.runInNewContext(`(${uiRuntime.clearRuntimeDom})()`, orphanDom.sandbox);
  assert.equal(orphanDom.html.getAttribute('data-ag-cs-chat-font'), null);
  assert.equal(orphanDom.html.getAttribute('data-ag-cs-code-font'), null);
  assert.equal(orphanDom.html.style.getPropertyValue('--ag-cs-chat-font'), '');
  assert.equal(orphanDom.html.style.getPropertyValue('--ag-cs-code-font'), '');
});

test('scoped conversation font CSS preserves host fallbacks and avoids broad selectors or non-chat targets', () => {
  const css = fs.readFileSync(path.join(ROOT_DIR, 'src', 'styles', 'mascot-and-conversation.css'), 'utf8');
  const fontBlockStart = css.indexOf('/* Custom conversation prose font');
  assert.ok(fontBlockStart >= 0, 'custom font CSS section must exist');
  const fontCss = css.slice(fontBlockStart);

  // Zero :has() and zero wildcard * selectors
  assert.doesNotMatch(fontCss, /:has\(/i, 'font CSS must not use :has()');
  assert.doesNotMatch(fontCss.replace(/\/\*[\s\S]*?\*\//g, ''), /\*/, 'font CSS must not use wildcard *');

  // Must preserve host fallback stacks via var(--font-sans, ...) and var(--font-mono, ...) without overriding them
  assert.match(fontCss, /font-family:\s*var\(--ag-cs-chat-font\),\s*var\(--font-sans,/);
  assert.match(fontCss, /font-family:\s*var\(--ag-cs-code-font\),\s*var\(--font-mono,/);
  assert.doesNotMatch(fontCss, /--font-sans\s*:/, 'must never overwrite host --font-sans');
  assert.doesNotMatch(fontCss, /--font-mono\s*:/, 'must never overwrite host --font-mono');

  // Targets user bubbles, assistant Markdown prose, descendant .font-sans, plain <pre>, inline code, .font-mono, and .md-code-surface .code-block / .line-content
  assert.match(fontCss, /\[data-ag-cs-chat-font="on"\]\s+\[data-testid="user-message-bubble"\]/);
  assert.match(fontCss, /\[data-ag-cs-chat-font="on"\]\s+\[data-testid="planner-response-text"\]\s+\.font-sans/);
  assert.match(fontCss, /\[data-ag-cs-chat-font="on"\]:not\(\[data-ag-cs-code-font="on"\]\)\s+\[data-testid="planner-response-text"\]\s+pre/);
  assert.match(fontCss, /\[data-ag-cs-chat-font="on"\]:not\(\[data-ag-cs-code-font="on"\]\)\s+\[data-testid="user-message-bubble"\]\s+pre/);
  assert.match(fontCss, /\[data-ag-cs-code-font="on"\]\s+\[data-testid="planner-response-text"\]\s+pre/);
  assert.match(fontCss, /\[data-ag-cs-code-font="on"\]\s+\[data-testid="planner-response-text"\]\s+code/);
  assert.match(fontCss, /\[data-ag-cs-code-font="on"\]\s+\[data-testid="planner-response-text"\]\s+\.font-mono/);
  assert.match(fontCss, /\[data-ag-cs-code-font="on"\]\s+\[data-testid="planner-response-text"\]\s+\.md-code-surface\s+\.code-block\s+\.line-content/);

  // Symmetric UI-control protection guards appear AFTER prose and pre/code rules in the cascade
  const codeBlockRuleIdx = fontCss.indexOf('/* Custom conversation code font');
  const guardRuleIdx = fontCss.indexOf('/* Keep buttons, toolbars, code-block headers');
  assert.ok(codeBlockRuleIdx >= 0 && guardRuleIdx > codeBlockRuleIdx, 'UI protection rules must appear after prose & pre/code rules');
  const guardCss = fontCss.slice(guardRuleIdx);
  for (const container of ['[data-testid="planner-response-text"]', '.planner-response-text', '[data-testid="agent-response"] .select-text']) {
    assert.ok(guardCss.includes(`${container} [role="toolbar"]`), `chat-font toolbar guard for ${container}`);
    assert.ok(guardCss.includes(`${container} .ag-cs-compact-plan-card`), `compact-plan-card guard for ${container}`);
    assert.ok(guardCss.includes(`${container} .md-code-surface > :first-child:not(.code-block)`), `header guard for ${container}`);
    assert.ok(guardCss.includes(`${container} .md-code-surface > :first-child:not(.code-block) .font-sans`), `header .font-sans guard for ${container}`);
    assert.ok(guardCss.includes(`${container} .md-code-surface [role="toolbar"]`), `code-font toolbar guard for ${container}`);
    assert.ok(guardCss.includes(`${container} pre button`), `code-font pre button guard for ${container}`);
  }
  assert.doesNotMatch(fontCss, /agent-input-box|monaco-editor|xterm|ag-cs-ripple/);
});

test('Studio UI renders custom font controls in all 5 locales and supports Apply, Enter, Escape, Clear, and backend validation', async () => {
  const html = readStudioHtml('claude');
  const scriptMatches = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.ok(scriptMatches.length > 0, 'Studio HTML must include inline script');
  const studioJs = scriptMatches[scriptMatches.length - 1][1];

  const { sandbox, doc, sections } = createStudioDomSandbox();
  let mockSaveHandler = async (url, { body }) => {
    const parsed = JSON.parse(body || '{}');
    savedCalls.push([parsed.key, parsed.value]);
    return {
      json: async () => ({
        ok: true,
        config: { ...api.getCurrentConfig(), [parsed.key]: parsed.value },
      }),
    };
  };
  const savedCalls = [];

  // Include real actions.js saveOne/applySaveConfigResult up to refreshStatus
  const cutIdx = studioJs.indexOf('    async function refreshStatus() {');
  assert.ok(cutIdx > 0, 'expected refreshStatus marker in bundled Studio script');
  const evalCode = `
    ${studioJs.slice(0, cutIdx)}
    window.sidecar = { fetch: (url, opts) => globalThis.__mockFetch(url, opts) };
    function isSettingsGroupCollapsed(id) { return id !== 'appearance'; }
    function renderNotifySection() {}
    function renderSettingsRail() {}
    function renderStaticChrome() {}
    function syncHostThemeAttr() {}
    function requestHostThemeFromParent() {}
    function setActiveTab() {}
    function syncSettingsAccordionDom() {}
    globalThis.__studioApi = {
      TEXTS,
      GROUP_DEFS,
      renderForm,
      saveOne,
      resetStudioUiPreferences,
      getCurrentConfig: () => currentConfig,
      setCurrentConfig: (c) => { currentConfig = c; },
      getFontDrafts: () => fontDrafts,
      flushSaveQueue: () => configSaveQueue,
    };
  `;
  sandbox.__mockFetch = (url, opts) => mockSaveHandler(url, opts);
  vm.runInNewContext(evalCode, sandbox);
  const api = sandbox.__studioApi;

  // Verify all 5 locales have complete font labels & UI strings
  for (const lang of ['zh-CN', 'zh-TW', 'yue', 'en', 'ja']) {
    const loc = api.TEXTS[lang];
    assert.ok(loc.subChatTypography, `${lang}: subChatTypography`);
    assert.equal(loc.fontInput?.placeholder, 'Maple Mono NF CN', `${lang}: placeholder`);
    assert.ok(loc.fontInput?.apply, `${lang}: apply label`);
    assert.ok(loc.fontInput?.clear, `${lang}: clear label`);
    assert.ok(Array.isArray(loc.items.chatFontFamily) && loc.items.chatFontFamily[0] && loc.items.chatFontFamily[1], `${lang}: chatFontFamily copy`);
    assert.ok(Array.isArray(loc.items.codeFontFamily) && loc.items.codeFontFamily[0] && loc.items.codeFontFamily[1], `${lang}: codeFontFamily copy`);
  }

  // Render appearance group in zh-CN with default empty fonts
  api.setCurrentConfig({ ...cdp.DEFAULT_CONFIG, language: 'zh-CN', chatFontFamily: '', codeFontFamily: '' });
  api.renderForm(api.getCurrentConfig(), { force: true });

  const chatRow = sections.querySelector('[data-row-key="chatFontFamily"]');
  const codeRow = sections.querySelector('[data-row-key="codeFontFamily"]');
  assert.ok(chatRow, 'chatFontFamily row must render');
  assert.ok(codeRow, 'codeFontFamily row must render');

  const chatInput = chatRow.querySelector('input.font-family-input');
  const chatApply = chatRow.querySelector('button.font-apply-btn');
  const chatClear = chatRow.querySelector('button.font-clear-btn');
  assert.equal(chatInput.placeholder, 'Maple Mono NF CN');
  assert.equal(chatInput.maxLength, 120);
  assert.equal(chatApply.disabled, true, 'Apply disabled when unchanged');
  assert.equal(chatClear.hidden, true, 'Clear hidden when empty');

  // Typing enables Apply and Clear, and protects draft from background non-forced renderForm
  chatInput.value = '  LXGW WenKai  ';
  chatInput.dispatch('input');
  assert.equal(chatApply.disabled, false);
  assert.equal(chatClear.hidden, false);
  api.renderForm({ ...cdp.DEFAULT_CONFIG, language: 'zh-CN', chatFontFamily: '', codeFontFamily: 'Other' });
  const chatInputAfterPoll = sections.querySelector('[data-row-key="chatFontFamily"]')?.querySelector('input.font-family-input');
  assert.equal(chatInputAfterPoll?.value, '  LXGW WenKai  ');

  // Escape reverts unsaved draft
  chatInput.dispatch('keydown', { key: 'Escape' });
  assert.equal(chatInput.value, '');
  assert.equal(chatApply.disabled, true);

  // P1-2 Bug A: Applying codeFontFamily preserves sibling unsaved chatFontFamily draft & restores focus to code input
  chatInput.value = 'LXGW WenKai';
  chatInput.dispatch('input');
  const codeInput = codeRow.querySelector('input.font-family-input');
  const codeApply = codeRow.querySelector('button.font-apply-btn');
  codeInput.value = '  Maple Mono NF CN  ';
  codeInput.dispatch('input');
  codeApply.focus();
  codeApply.dispatch('click');
  await api.flushSaveQueue();
  assert.deepEqual(Array.from(savedCalls.pop()), ['codeFontFamily', 'Maple Mono NF CN']);
  const chatAfterSiblingSave = sections.querySelector('[data-row-key="chatFontFamily"]')?.querySelector('input.font-family-input');
  assert.equal(chatAfterSiblingSave?.value, 'LXGW WenKai', 'sibling unsaved chatFontFamily draft must survive codeFontFamily save');
  assert.equal(doc.activeElement?.getAttribute?.('data-font-key'), 'codeFontFamily', 'focus restores to codeFontFamily input');

  // P1-2 Bug B & C: Rejected save retains user input so they can fix it, and never focuses hidden Clear button
  mockSaveHandler = async (url, { body }) => {
    const parsed = JSON.parse(body || '{}');
    savedCalls.push([parsed.key, parsed.value]);
    return {
      json: async () => ({
        ok: false,
        rejected: [parsed.key],
        config: { ...api.getCurrentConfig() },
      }),
    };
  };
  const chatRow2 = sections.querySelector('[data-row-key="chatFontFamily"]');
  const chatInput2 = chatRow2.querySelector('input.font-family-input');
  const chatApply2 = chatRow2.querySelector('button.font-apply-btn');
  chatInput2.value = 'Evil; color: red';
  chatInput2.dispatch('input');
  chatApply2.focus();
  chatApply2.dispatch('click');
  await api.flushSaveQueue();
  const chatAfterReject = sections.querySelector('[data-row-key="chatFontFamily"]')?.querySelector('input.font-family-input');
  assert.equal(chatAfterReject?.value, 'Evil; color: red', 'rejected font input must stay editable');
  assert.equal(doc.activeElement?.getAttribute?.('data-font-key'), 'chatFontFamily', 'focus must land on visible input, never hidden clear button');
  assert.equal(doc.activeElement?.hidden, false);

  // Restore ok mock handler for Clear & Enter tests
  mockSaveHandler = async (url, { body }) => {
    const parsed = JSON.parse(body || '{}');
    savedCalls.push([parsed.key, parsed.value]);
    return {
      json: async () => ({
        ok: true,
        config: { ...api.getCurrentConfig(), [parsed.key]: parsed.value },
      }),
    };
  };

  // Nit-2: deleting all text inside a saved font hides Clear while keeping Apply enabled
  const codeRow2 = sections.querySelector('[data-row-key="codeFontFamily"]');
  const codeInput2 = codeRow2.querySelector('input.font-family-input');
  const codeClear2 = codeRow2.querySelector('button.font-clear-btn');
  const codeApply2 = codeRow2.querySelector('button.font-apply-btn');
  assert.equal(codeClear2.hidden, false, 'Clear visible when input has text');
  codeInput2.value = '';
  codeInput2.dispatch('input');
  assert.equal(codeClear2.hidden, true, 'Clear hides when input is emptied');
  assert.equal(codeApply2.disabled, false, 'Apply stays enabled to save empty clear');

  // Nit-1: resetStudioUiPreferences clears fontDrafts
  api.resetStudioUiPreferences();
  assert.deepEqual(Object.keys(api.getFontDrafts()), [], 'resetStudioUiPreferences clears fontDrafts');

  // Render with saved codeFontFamily, then Clear sends '' and restores focus to input
  api.setCurrentConfig({ ...cdp.DEFAULT_CONFIG, language: 'en', chatFontFamily: 'LXGW WenKai', codeFontFamily: 'Maple Mono NF CN' });
  api.renderForm(api.getCurrentConfig(), { force: true });
  const codeClear = sections.querySelector('[data-row-key="codeFontFamily"]')?.querySelector('button.font-clear-btn');
  assert.equal(codeClear.hidden, false, 'Clear visible when saved font is non-empty');
  codeClear.focus();
  codeClear.dispatch('click');
  await api.flushSaveQueue();
  assert.deepEqual(Array.from(savedCalls.pop()), ['codeFontFamily', '']);
  assert.equal(doc.activeElement?.getAttribute?.('data-font-key'), 'codeFontFamily', 'focus restores to input after Clear');

  // Backend applyConfigUpdate & resetStudioConfig round-trip on temp config file
  const tmpDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-cs-fonts-')));
  const cfgPath = path.join(tmpDir, 'config.json');
  try {
    const okRes = await applyConfigUpdate(
      { updates: { chatFontFamily: '  LXGW   WenKai  ', codeFontFamily: 'Maple Mono NF CN' } },
      { configPath: cfgPath, canCommit: () => true },
    );
    assert.equal(okRes.ok, true);
    assert.deepEqual(okRes.applied, ['chatFontFamily', 'codeFontFamily']);
    assert.equal(okRes.config.chatFontFamily, 'LXGW WenKai');
    assert.equal(okRes.config.codeFontFamily, 'Maple Mono NF CN');

    const badRes = await applyConfigUpdate(
      { key: 'codeFontFamily', value: 'Maple; } body { display: none' },
      { configPath: cfgPath, canCommit: () => true },
    );
    assert.equal(badRes.ok, false);
    assert.deepEqual(badRes.rejected, ['codeFontFamily']);
    assert.equal(badRes.config.codeFontFamily, 'Maple Mono NF CN', 'rejected update must preserve previous valid font');

    const clearRes = await applyConfigUpdate(
      { key: 'chatFontFamily', value: '' },
      { configPath: cfgPath, canCommit: () => true },
    );
    assert.equal(clearRes.ok, true);
    assert.equal(clearRes.config.chatFontFamily, '');
    assert.equal(clearRes.config.codeFontFamily, 'Maple Mono NF CN');

    const resetRes = await resetStudioConfig({ configPath: cfgPath, canCommit: () => true });
    assert.equal(resetRes.ok, true);
    assert.equal(resetRes.config.chatFontFamily, '');
    assert.equal(resetRes.config.codeFontFamily, '');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
