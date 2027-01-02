import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import cdp from '../src/cdp.js';

function createEffortHarness({
  domLabel = 'Gemini Neon',
  domBadge = ' 中',
  domMode = 'separate', // 'separate' | 'combined' | 'single-span'
  modelOptions = null,
  selectedModelIndex = 1,
  orchestratorSelected = false,
  orchestratorPlanners = null,
  selectedPlannerIndex = 2,
  modelBtnLocked = false,
} = {}) {
  const timers = new Set();
  const docCaptureListeners = new Map();

  const matchesAtom = (el, atom) => {
    if (!el || el.nodeType !== 1) return false;
    let rest = atom.trim();
    if (!rest) return false;
    for (const m of rest.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)) {
      const attrVal = el.getAttribute(m[1]);
      if (m[2] !== undefined) {
        if (attrVal !== m[2]) return false;
      } else if (attrVal === null) {
        return false;
      }
    }
    rest = rest.replace(/\[[^\]]+\]/g, '');
    const idMatch = rest.match(/#([A-Za-z0-9_-]+)/);
    if (idMatch && el.id !== idMatch[1] && el.getAttribute('id') !== idMatch[1]) return false;
    rest = rest.replace(/#[A-Za-z0-9_-]+/g, '');
    for (const m of rest.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
      if (!el.classList.contains(m[1])) return false;
    }
    rest = rest.replace(/\.[A-Za-z0-9_-]+/g, '');
    if (rest && rest !== '*' && el.tagName.toLowerCase() !== rest.toLowerCase()) return false;
    return true;
  };

  const matchesSimple = (el, sel) => {
    if (!el || el.nodeType !== 1) return false;
    const tokens = sel.trim().replace(/\s*>\s*/g, ' > ').split(/\s+/).filter(Boolean);
    if (!tokens.length) return false;
    let idx = tokens.length - 1;
    let cur = el;
    if (!matchesAtom(cur, tokens[idx])) return false;
    idx -= 1;
    while (idx >= 0) {
      if (tokens[idx] === '>') {
        idx -= 1;
        cur = cur.parentElement;
        if (!cur || !matchesAtom(cur, tokens[idx])) return false;
      } else {
        cur = cur.parentElement;
        while (cur && !matchesAtom(cur, tokens[idx])) cur = cur.parentElement;
        if (!cur) return false;
      }
      idx -= 1;
    }
    return true;
  };

  const makeEl = (tag, opts = {}) => {
    const attrs = new Map(Object.entries(opts.attrs || {}));
    const classes = new Set((opts.className || '').split(/\s+/).filter(Boolean));
    const listeners = new Map();
    const children = [];
    const styleProps = new Map();
    const style = {
      setProperty(k, v) { styleProps.set(k, String(v)); },
      getPropertyValue(k) { return styleProps.get(k) || ''; },
      removeProperty(k) { styleProps.delete(k); },
      get left() { return styleProps.get('left') || ''; },
      set left(v) { styleProps.set('left', String(v)); },
      get top() { return styleProps.get('top') || ''; },
      set top(v) { styleProps.set('top', String(v)); },
      get width() { return styleProps.get('width') || ''; },
      set width(v) { styleProps.set('width', String(v)); },
      get background() { return styleProps.get('background') || ''; },
      set background(v) { styleProps.set('background', String(v)); },
      get color() { return styleProps.get('color') || ''; },
      set color(v) { styleProps.set('color', String(v)); },
      get opacity() { return styleProps.get('opacity') || ''; },
      set opacity(v) { styleProps.set('opacity', String(v)); },
      get transform() { return styleProps.get('transform') || ''; },
      set transform(v) { styleProps.set('transform', String(v)); },
      get transition() { return styleProps.get('transition') || ''; },
      set transition(v) { styleProps.set('transition', String(v)); },
    };
    const el = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      id: opts.id || '',
      children,
      parentElement: null,
      style,
      clientWidth: opts.clientWidth ?? 230,
      offsetWidth: opts.clientWidth ?? 230,
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        contains: (c) => classes.has(c),
        toggle: (c, force) => {
          const on = force === undefined ? !classes.has(c) : Boolean(force);
          if (on) classes.add(c);
          else classes.delete(c);
          return on;
        },
      },
      get className() { return [...classes].join(' '); },
      set className(v) {
        classes.clear();
        String(v || '').split(/\s+/).filter(Boolean).forEach((x) => classes.add(x));
      },
      get isConnected() {
        let p = this;
        while (p) {
          if (p === html) return true;
          p = p.parentElement;
        }
        return false;
      },
      get childElementCount() { return children.length; },
      get childNodes() {
        const list = [];
        if (el._text) list.push({ nodeType: 3, textContent: el._text });
        list.push(...children);
        return list;
      },
      get nextSibling() {
        if (!this.parentElement) return null;
        const idx = this.parentElement.children.indexOf(this);
        return idx >= 0 && idx + 1 < this.parentElement.children.length ? this.parentElement.children[idx + 1] : null;
      },
      get textContent() {
        return (el._text || '') + children.map((c) => c.textContent).join('');
      },
      set textContent(v) {
        children.length = 0;
        el._text = String(v ?? '');
      },
      _text: opts.text || '',
      set innerHTML(v) {
        children.length = 0;
        el._text = '';
        el._html = String(v || '');
        if (el._html.includes('ag-cs-effort-switch-val')) {
          el.appendChild(makeEl('span', { className: 'ag-cs-effort-switch-val' }));
        } else if (el._html.includes('ag-cs-codex-track')) {
          const val = (el._html.match(/class="ag-cs-codex-value">([^<]*)</) || [])[1] || '';
          el.appendChild(makeEl('span', { className: 'ag-cs-codex-value', text: val }));
          const track = makeEl('div', { className: 'ag-cs-codex-track', clientWidth: 230 });
          track.appendChild(makeEl('div', { className: 'ag-cs-codex-fill' }));
          track.appendChild(makeEl('div', { className: 'ag-cs-codex-energy' }));
          track.appendChild(makeEl('div', { className: 'ag-cs-codex-stars' }));
          for (const m of el._html.matchAll(/data-tick-idx="(\d+)"/g)) {
            track.appendChild(makeEl('span', { className: 'ag-cs-codex-tick', attrs: { 'data-tick-idx': m[1] } }));
          }
          track.appendChild(makeEl('div', { className: 'ag-cs-codex-knob' }));
          el.appendChild(track);
        } else if (el._html.includes('ag-cs-effort-track')) {
          const val = (el._html.match(/class="ag-cs-effort-value">([^<]*)</) || [])[1] || '';
          el.appendChild(makeEl('span', { className: 'ag-cs-effort-value', text: val }));
          const track = makeEl('div', { className: 'ag-cs-effort-track', clientWidth: 230 });
          for (const m of el._html.matchAll(/data-tick-idx="(\d+)" data-effort-id="([^"]+)"/g)) {
            track.appendChild(
              makeEl('span', {
                className: 'ag-cs-effort-tick',
                attrs: { 'data-tick-idx': m[1], 'data-effort-id': m[2] },
              })
            );
          }
          track.appendChild(makeEl('div', { className: 'ag-cs-effort-knob' }));
          el.appendChild(track);
        }
      },
      get innerHTML() { return el._html || ''; },
      appendChild(c) {
        if (c.parentElement) c.parentElement.removeChild(c);
        children.push(c);
        c.parentElement = el;
        return c;
      },
      insertBefore(c, ref) {
        if (c.parentElement) c.parentElement.removeChild(c);
        const idx = ref ? children.indexOf(ref) : -1;
        if (idx >= 0) children.splice(idx, 0, c);
        else children.push(c);
        c.parentElement = el;
        return c;
      },
      removeChild(c) {
        const i = children.indexOf(c);
        if (i >= 0) children.splice(i, 1);
        c.parentElement = null;
        return c;
      },
      remove() {
        if (el.parentElement) el.parentElement.removeChild(el);
      },
      contains(other) {
        let c = other;
        while (c) {
          if (c === el) return true;
          c = c.parentElement;
        }
        return false;
      },
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      setAttribute: (k, v) => attrs.set(k, String(v)),
      removeAttribute: (k) => attrs.delete(k),
      hasAttribute: (k) => attrs.has(k),
      closest(s) {
        const list = s.split(',').map((x) => x.trim());
        let c = el;
        while (c) {
          if (list.some((x) => matchesSimple(c, x))) return c;
          c = c.parentElement;
        }
        return null;
      },
      querySelectorAll(s) {
        const list = s.split(',').map((x) => x.trim());
        const out = [];
        const walk = (n) => {
          for (const c of n.children) {
            if (list.some((x) => matchesSimple(c, x))) out.push(c);
            walk(c);
          }
        };
        walk(el);
        return out;
      },
      querySelector(s) { return el.querySelectorAll(s)[0] || null; },
      getBoundingClientRect: () =>
        opts.rect || { left: 40, top: 200, width: 140, height: 26, right: 180, bottom: 226 },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const arr = listeners.get(type) || [];
        const i = arr.indexOf(fn);
        if (i >= 0) arr.splice(i, 1);
      },
      dispatchEvent(ev) {
        const eventObj = {
          button: 0,
          target: el,
          preventDefault() { this.defaultPrevented = true; },
          stopPropagation() { this._stopped = true; },
          stopImmediatePropagation() { this._stopped = true; this._immStopped = true; },
          ...ev,
        };
        for (const fn of [...(docCaptureListeners.get(eventObj.type) || [])]) {
          fn(eventObj);
          if (eventObj._immStopped) break;
        }
        if (eventObj._stopped) return !eventObj.defaultPrevented;
        let cur = el;
        while (cur && !eventObj._stopped) {
          for (const fn of [...(cur._listeners?.get(eventObj.type) || [])]) {
            fn(eventObj);
            if (eventObj._immStopped) break;
          }
          cur = cur.parentElement;
        }
        return !eventObj.defaultPrevented;
      },
      _listeners: listeners,
    };
    return el;
  };

  const html = makeEl('html');
  const head = makeEl('head');
  const body = makeEl('body');
  html.appendChild(head);
  html.appendChild(body);

  const inputBox = makeEl('div', { attrs: { 'data-testid': 'agent-input-box' } });
  const card = makeEl('div', { className: 'surface-composer-card' });
  const footer = makeEl('div', { className: 'agy-composer-footer' });
  const modelBtn = makeEl('button', {
    attrs: {
      'data-testid': 'model-selector-trigger',
      ...(modelBtnLocked ? { 'aria-disabled': 'true' } : {}),
    },
    rect: { left: 40, top: 200, width: 140, height: 26, right: 180, bottom: 226 },
  });
  if (modelBtnLocked) modelBtn.disabled = true;

  const labelOuter = makeEl('span', {
    attrs: { 'data-testid': 'model-selector-trigger-label' },
    rect: { left: 44, top: 204, width: 100, height: 18, right: 144, bottom: 222 },
  });
  let badgeSpan = null;
  if (domMode === 'separate') {
    labelOuter._text = domLabel;
    if (domBadge !== null) {
      badgeSpan = makeEl('span', {
        className: 'opacity-70',
        text: domBadge,
        rect: { left: 146, top: 204, width: 28, height: 18, right: 174, bottom: 222 },
      });
      labelOuter.appendChild(badgeSpan);
    }
  } else if (domMode === 'combined') {
    labelOuter._text = domLabel;
    badgeSpan = makeEl('span', {
      className: 'opacity-70',
      text: domBadge,
      rect: { left: 110, top: 204, width: 64, height: 18, right: 174, bottom: 222 },
    });
    labelOuter.appendChild(badgeSpan);
  } else if (domMode === 'single-span') {
    labelOuter._text = domLabel;
  }
  modelBtn.appendChild(labelOuter);

  const defaultOptions = [
    { label: 'Gemini Neon 低', value: 1534, disabled: false, modelId: 'gemini-4-neon-low' },
    { label: 'Gemini Neon 中', value: 1533, disabled: false, modelId: 'gemini-4-neon-medium' },
    { label: 'Gemini Neon 高', value: 1532, disabled: false, modelId: 'gemini-4-neon-high' },
    { label: 'Orchestrator', value: 1537, disabled: false, modelId: 'gemini-pro-orchestrator-neon' },
  ];
  const defaultPlanners = [
    { label: 'Gemini Neon 低', value: 2534, disabled: false, modelId: 'gemini-4-neon-low' },
    { label: 'Gemini Neon 中', value: 2533, disabled: false, modelId: 'gemini-4-neon-medium' },
    { label: 'Gemini Neon 高', value: 2532, disabled: false, modelId: 'gemini-4-neon-high' },
  ];

  const options = modelOptions ? modelOptions.slice() : defaultOptions;
  const planners = orchestratorPlanners ? orchestratorPlanners.slice() : defaultPlanners;
  let selectedModel = orchestratorSelected
    ? options.find((o) => /orchestrator/i.test(String(o.label || o.modelId || ''))) || options[options.length - 1]
    : options[Math.min(selectedModelIndex, options.length - 1)];
  let selectedPlannerVal = planners[Math.min(selectedPlannerIndex, planners.length - 1)]?.value ?? 0;

  const setModelCalls = [];
  const selectPlannerCalls = [];
  const fiberProps = {
    get modelOptions() { return options; },
    get selectedModel() { return selectedModel; },
    setSelectedModel(opt) {
      selectedModel = opt;
      setModelCalls.push(opt);
      if (badgeSpan && domMode === 'separate' && opt?.label) {
        const isZhDom = /[低中高极極]/.test(String(domBadge || ''));
        const lbl = String(opt.label);
        if (/\bxhigh\b|(?:极高|極高)$/i.test(lbl)) badgeSpan.textContent = isZhDom ? ' 极高' : ' XHigh';
        else if (/\bhigh\b|高$/i.test(lbl)) badgeSpan.textContent = isZhDom ? ' 高' : ' High';
        else if (/\bmedium\b|中$/i.test(lbl)) badgeSpan.textContent = isZhDom ? ' 中' : ' Medium';
        else if (/\blow\b|低$/i.test(lbl)) badgeSpan.textContent = isZhDom ? ' 低' : ' Low';
      }
    },
    get orchestratorPlanners() { return planners; },
    get orchestratorDefaultPlanner() { return planners[planners.length - 1] || null; },
    orchestratorPick: {
      get model() { return selectedPlannerVal; },
      select(v) {
        selectedPlannerVal = v;
        selectPlannerCalls.push(v);
      },
    },
  };
  modelBtn.__reactFiber$test = { memoizedProps: fiberProps, return: null };

  let nativeMenuOpens = 0;
  for (const type of ['pointerdown', 'mousedown', 'click']) {
    modelBtn.addEventListener(type, () => { nativeMenuOpens += 1; });
  }

  footer.appendChild(modelBtn);
  card.appendChild(footer);
  inputBox.appendChild(card);
  body.appendChild(inputBox);

  const doc = {
    readyState: 'complete',
    hidden: false,
    documentElement: html,
    head,
    body,
    createElement: (tag) => makeEl(tag),
    getElementById: (id) => html.querySelector(`#${id}`),
    querySelector: (sel) => html.querySelector(sel),
    querySelectorAll: (sel) => html.querySelectorAll(sel),
    addEventListener(type, fn, capture) {
      if (!capture) return;
      if (!docCaptureListeners.has(type)) docCaptureListeners.set(type, []);
      docCaptureListeners.get(type).push(fn);
    },
    removeEventListener(type, fn, capture) {
      if (!capture) return;
      const arr = docCaptureListeners.get(type) || [];
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
  };

  const sandbox = {
    window: null,
    globalThis: null,
    self: null,
    document: doc,
    navigator: { language: 'zh-CN' },
    location: { protocol: 'http:', hostname: '127.0.0.1', pathname: '/', href: 'http://127.0.0.1/' },
    localStorage: {
      _m: new Map(),
      getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
      setItem(k, v) { this._m.set(k, String(v)); },
      removeItem(k) { this._m.delete(k); },
    },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    IntersectionObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (fn) => {
      const id = setTimeout(() => { timers.delete(id); fn(Date.now()); }, 5);
      timers.add(id);
      return id;
    },
    cancelAnimationFrame: (id) => { timers.delete(id); clearTimeout(id); },
    setTimeout: (fn, ms) => {
      const id = setTimeout(() => { timers.delete(id); fn(); }, ms);
      timers.add(id);
      return id;
    },
    clearTimeout: (id) => { timers.delete(id); clearTimeout(id); },
    setInterval: () => 1,
    clearInterval: () => {},
    performance: { now: () => Date.now() },
    addEventListener() {},
    removeEventListener() {},
    Math, Date, JSON, Map, Set, WeakMap, Array, Object, String, Number, Boolean, Promise, Uint8Array, Float32Array, Intl, URL, console,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  const clickSeq = (target) => {
    for (const type of ['pointerdown', 'mousedown', 'click']) {
      target.dispatchEvent({ type, button: 0 });
    }
  };

  const selectEffortStepInPopover = (styleMode, stepIdx) => {
    const pop = body.querySelector('.ag-cs-effort-popover');
    assert.ok(pop, 'expected open effort popover');
    if (styleMode === 'claude') {
      const tick = pop.querySelector(`.ag-cs-effort-tick[data-tick-idx="${stepIdx}"]`);
      assert.ok(tick, `expected claude tick ${stepIdx}`);
      tick.dispatchEvent({ type: 'click', detail: 1 });
    } else {
      const track = pop.querySelector('.ag-cs-codex-track');
      assert.ok(track, 'expected codex track');
      const key = stepIdx === 0 ? 'Home' : 'End';
      track.dispatchEvent({ type: 'keydown', key });
    }
  };

  return {
    sandbox,
    html,
    body,
    footer,
    modelBtn,
    labelOuter,
    badgeSpan,
    setModelCalls,
    selectPlannerCalls,
    get nativeMenuOpens() { return nativeMenuOpens; },
    resetNativeOpens() { nativeMenuOpens = 0; },
    clickSeq,
    selectEffortStepInPopover,
    cleanup() {
      try { vm.runInNewContext(cdp.REMOVE_EXPRESSION, sandbox); } catch {}
      for (const id of timers) clearTimeout(id);
      timers.clear();
    },
  };
}

test('Issue #64 matrix: normal model inline badge mode (effortDockPill=false) works across all 4 DOM/Fiber language combinations and both slider skins', () => {
  const enOptions = [
    { label: 'Gemini Neon (Low)', value: 1534, disabled: false, modelId: 'gemini-4-neon-low' },
    { label: 'Gemini Neon (Medium)', value: 1533, disabled: false, modelId: 'gemini-4-neon-medium' },
    { label: 'Gemini Neon (High)', value: 1532, disabled: false, modelId: 'gemini-4-neon-high' },
  ];
  const zhOptions = [
    { label: 'Gemini Neon 低', value: 1534, disabled: false, modelId: 'gemini-4-neon-low' },
    { label: 'Gemini Neon 中', value: 1533, disabled: false, modelId: 'gemini-4-neon-medium' },
    { label: 'Gemini Neon 高', value: 1532, disabled: false, modelId: 'gemini-4-neon-high' },
  ];

  const matrix = [
    { name: 'en-DOM / en-Fiber', domBadge: ' Medium', options: enOptions },
    { name: 'zh-DOM / en-Fiber', domBadge: ' 中', options: enOptions },
    { name: 'en-DOM / zh-Fiber', domBadge: ' Medium', options: zhOptions },
    { name: 'zh-DOM / zh-Fiber', domBadge: ' 中', options: zhOptions },
  ];

  for (const styleMode of ['chatgpt', 'claude']) {
    for (const row of matrix) {
      const h = createEffortHarness({
        domLabel: 'Gemini Neon',
        domBadge: row.domBadge,
        modelOptions: row.options,
        selectedModelIndex: 1,
      });
      try {
        const res = vm.runInNewContext(
          cdp.buildInjectExpression({
            ...cdp.DEFAULT_CONFIG,
            language: 'zh-CN',
            composerRestyle: true,
            effortSliderStyle: styleMode,
            effortDockPill: false,
            periodicSelector: false,
          }),
          h.sandbox
        );
        assert.equal(res.status, 'ok', `${styleMode} ${row.name}`);

        // Inline badge must be tagged with canonical level 'medium'
        assert.equal(h.badgeSpan.classList.contains('ag-cs-effort-badge'), true, `${styleMode} ${row.name}: badge class`);
        assert.equal(h.badgeSpan.getAttribute('data-ag-cs-effort'), 'medium', `${styleMode} ${row.name}: canonical attr`);
        assert.equal(h.modelBtn.getAttribute('data-ag-cs-has-effort'), '1');
        assert.ok(h.modelBtn.style.getPropertyValue('--ag-cs-effort-cut'));

        // Clicking badge intercepts native menu and opens effort popover initialized on Medium
        h.clickSeq(h.badgeSpan);
        assert.equal(h.nativeMenuOpens, 0, `${styleMode} ${row.name}: badge click must not leak to native menu`);
        const pop = h.body.querySelector('.ag-cs-effort-popover');
        assert.ok(pop, `${styleMode} ${row.name}: effort popover opens`);
        const valText =
          pop.querySelector('.ag-cs-codex-value')?.textContent ||
          pop.querySelector('.ag-cs-effort-value')?.textContent;
        assert.equal(valText, 'Medium', `${styleMode} ${row.name}: initial step is Medium`);

        // Selecting High commits exact live high option once
        h.selectEffortStepInPopover(styleMode, 2);
        assert.equal(h.setModelCalls.length, 1, `${styleMode} ${row.name}: commits once`);
        assert.equal(h.setModelCalls[0], row.options[2], `${styleMode} ${row.name}: exact high option object`);
        assert.equal(h.badgeSpan.getAttribute('data-ag-cs-effort'), 'high');

        // Clicking model label wrapper (outside badge) reaches native menu when periodicSelector=false
        h.resetNativeOpens();
        h.clickSeq(h.labelOuter);
        assert.ok(h.nativeMenuOpens > 0, `${styleMode} ${row.name}: clicking model name opens native menu`);

        // Turning effortSliderStyle off tears down badge markers cleanly
        h.sandbox.window.__agClaudeStudio.refreshConfig({ effortSliderStyle: 'off' });
        assert.equal(h.badgeSpan.classList.contains('ag-cs-effort-badge'), false);
        assert.equal(h.badgeSpan.hasAttribute('data-ag-cs-effort'), false);
        assert.equal(h.modelBtn.hasAttribute('data-ag-cs-has-effort'), false);
        assert.equal(h.modelBtn.style.getPropertyValue('--ag-cs-effort-cut'), '');
        assert.equal(h.body.querySelector('.ag-cs-effort-popover'), null);

        // Clicking badge after disable falls through to native menu
        h.resetNativeOpens();
        h.clickSeq(h.badgeSpan);
        assert.ok(h.nativeMenuOpens > 0, `${styleMode} ${row.name}: disabled slider restores native click`);
      } finally {
        h.cleanup();
      }
    }
  }
});

test('Issue #64 matrix: normal model dock pill mode (effortDockPill=true) gates, hides native Chinese suffix span, switches tier, and cleans up', () => {
  const enOptions = [
    { label: 'Gemini Neon (Low)', value: 1534, disabled: false, modelId: 'gemini-4-neon-low' },
    { label: 'Gemini Neon (Medium)', value: 1533, disabled: false, modelId: 'gemini-4-neon-medium' },
    { label: 'Gemini Neon (High)', value: 1532, disabled: false, modelId: 'gemini-4-neon-high' },
  ];
  const zhOptions = [
    { label: 'Gemini Neon 低', value: 1534, disabled: false, modelId: 'gemini-4-neon-low' },
    { label: 'Gemini Neon 中', value: 1533, disabled: false, modelId: 'gemini-4-neon-medium' },
    { label: 'Gemini Neon 高', value: 1532, disabled: false, modelId: 'gemini-4-neon-high' },
  ];

  const matrix = [
    { name: 'en-DOM / en-Fiber', domBadge: ' Medium', options: enOptions },
    { name: 'zh-DOM / en-Fiber', domBadge: ' 中', options: enOptions },
    { name: 'en-DOM / zh-Fiber', domBadge: ' Medium', options: zhOptions },
    { name: 'zh-DOM / zh-Fiber', domBadge: ' 中', options: zhOptions },
  ];

  for (const row of matrix) {
    const h = createEffortHarness({
      domLabel: 'Gemini Neon',
      domBadge: row.domBadge,
      modelOptions: row.options,
      selectedModelIndex: 1,
    });
    try {
      vm.runInNewContext(
        cdp.buildInjectExpression({
          ...cdp.DEFAULT_CONFIG,
          language: 'zh-CN',
          composerRestyle: true,
          effortSliderStyle: 'chatgpt',
          effortDockPill: true,
        }),
        h.sandbox
      );
      const pill = h.footer.querySelector('.ag-cs-effort-switch');
      assert.ok(pill, `${row.name}: docked pill mounts`);
      assert.equal(pill.getAttribute('data-ag-cs-effort-tier'), 'medium');
      assert.equal(pill.querySelector('.ag-cs-effort-switch-val')?.textContent, '中');
      assert.equal(h.modelBtn.getAttribute('data-ag-cs-effort-docked'), '1');
      assert.equal(h.badgeSpan.getAttribute('data-ag-cs-effort-dock-hidden'), '1', `${row.name}: hides trailing native tier span`);
      assert.equal(h.badgeSpan.classList.contains('ag-cs-effort-badge'), false, `${row.name}: strips inline badge`);

      pill.dispatchEvent({ type: 'click', button: 0 });
      h.selectEffortStepInPopover('chatgpt', 2);
      assert.equal(h.setModelCalls.length, 1, `${row.name}: commits once from dock pill`);
      assert.equal(h.setModelCalls[0], row.options[2]);

      // Toggling effortDockPill=false restores inline badge and reveals native Chinese suffix
      h.sandbox.window.__agClaudeStudio.refreshConfig({ effortDockPill: false });
      assert.equal(h.footer.querySelector('.ag-cs-effort-switch'), null);
      assert.equal(h.badgeSpan.getAttribute('data-ag-cs-effort-dock-hidden'), null);
      assert.equal(h.badgeSpan.classList.contains('ag-cs-effort-badge'), true);

      // Re-enable dock pill and verify REMOVE_EXPRESSION sweeps everything
      h.sandbox.window.__agClaudeStudio.refreshConfig({ effortDockPill: true });
      assert.equal(h.badgeSpan.getAttribute('data-ag-cs-effort-dock-hidden'), '1');
      vm.runInNewContext(cdp.REMOVE_EXPRESSION, h.sandbox);
      assert.equal(h.footer.querySelector('.ag-cs-effort-switch'), null);
      assert.equal(h.badgeSpan.getAttribute('data-ag-cs-effort-dock-hidden'), null);
      assert.equal(h.modelBtn.getAttribute('data-ag-cs-effort-docked'), null);
    } finally {
      h.cleanup();
    }
  }
});

test('Issue #64 matrix: Orchestrator planner works across all 4 DOM/Fiber language combinations in both inline and dock pill modes', () => {
  const enPlanners = [
    { label: 'Gemini Neon (Low)', value: 2534, disabled: false, modelId: 'gemini-4-neon-low' },
    { label: 'Gemini Neon (Medium)', value: 2533, disabled: false, modelId: 'gemini-4-neon-medium' },
    { label: 'Gemini Neon (High)', value: 2532, disabled: false, modelId: 'gemini-4-neon-high' },
  ];
  const zhPlanners = [
    { label: 'Orchestrator Gemini Neon 低', value: 2534, disabled: false, modelId: 'gemini-4-neon-low' },
    { label: 'Orchestrator Gemini Neon 中', value: 2533, disabled: false, modelId: 'gemini-4-neon-medium' },
    { label: 'Orchestrator Gemini Neon 高', value: 2532, disabled: false, modelId: 'gemini-4-neon-high' },
  ];

  const matrix = [
    { name: 'orch en-DOM / en-Fiber', domBadge: ' High', planners: enPlanners },
    { name: 'orch zh-DOM / en-Fiber', domBadge: ' 高', planners: enPlanners },
    { name: 'orch en-DOM / zh-Fiber', domBadge: ' High', planners: zhPlanners },
    { name: 'orch zh-DOM / zh-Fiber', domBadge: ' 高', planners: zhPlanners },
  ];

  for (const row of matrix) {
    // 1. Inline badge mode
    const hInline = createEffortHarness({
      domLabel: 'Orchestrator Gemini Neon',
      domBadge: row.domBadge,
      orchestratorSelected: true,
      orchestratorPlanners: row.planners,
      selectedPlannerIndex: 2,
    });
    try {
      vm.runInNewContext(
        cdp.buildInjectExpression({
          ...cdp.DEFAULT_CONFIG,
          language: 'zh-CN',
          composerRestyle: true,
          effortSliderStyle: 'claude',
          effortDockPill: false,
        }),
        hInline.sandbox
      );
      assert.equal(hInline.badgeSpan.getAttribute('data-ag-cs-effort'), 'high', `${row.name} inline attr`);
      hInline.clickSeq(hInline.badgeSpan);
      assert.equal(hInline.nativeMenuOpens, 0);
      hInline.selectEffortStepInPopover('claude', 0);
      assert.deepEqual(hInline.selectPlannerCalls, [2534], `${row.name} inline calls orchestratorPick.select`);
      assert.equal(hInline.setModelCalls.length, 0, `${row.name} inline must not call setSelectedModel`);
    } finally {
      hInline.cleanup();
    }

    // 2. Dock pill mode
    const hDock = createEffortHarness({
      domLabel: 'Orchestrator Gemini Neon',
      domBadge: row.domBadge,
      orchestratorSelected: true,
      orchestratorPlanners: row.planners,
      selectedPlannerIndex: 2,
    });
    try {
      vm.runInNewContext(
        cdp.buildInjectExpression({
          ...cdp.DEFAULT_CONFIG,
          language: 'zh-CN',
          composerRestyle: true,
          effortSliderStyle: 'chatgpt',
          effortDockPill: true,
        }),
        hDock.sandbox
      );
      const pill = hDock.footer.querySelector('.ag-cs-effort-switch');
      assert.ok(pill, `${row.name} dock mounts`);
      assert.equal(pill.getAttribute('data-ag-cs-effort-tier'), 'high');
      assert.equal(hDock.badgeSpan.getAttribute('data-ag-cs-effort-dock-hidden'), '1', `${row.name} dock hides trailing tier span`);
      pill.dispatchEvent({ type: 'click', button: 0 });
      hDock.selectEffortStepInPopover('chatgpt', 0);
      assert.deepEqual(hDock.selectPlannerCalls, [2534], `${row.name} dock calls orchestratorPick.select`);
      assert.equal(hDock.setModelCalls.length, 0);
    } finally {
      hDock.cleanup();
    }
  }
});

test('Issue #64 guards: false-positive Chinese spans, combined planner spans, locked buttons, and single-variant models stay safe', () => {
  // 1. False-positive Chinese text spans must NEVER be tagged as effort badges or hidden
  for (const fakeText of ['处理中', '高级版', '中文', '中文模型', '低延迟', '无', '超高', 'Gemini Neon 中']) {
    const h = createEffortHarness({
      domLabel: 'Custom Model',
      domBadge: ` ${fakeText}`,
      modelOptions: [
        { label: `Custom Model ${fakeText}`, value: 901, disabled: false, modelId: 'custom-1' },
        { label: 'Gemini Neon 低', value: 1534, disabled: false, modelId: 'gemini-4-neon-low' },
      ],
      selectedModelIndex: 0,
    });
    try {
      vm.runInNewContext(
        cdp.buildInjectExpression({
          ...cdp.DEFAULT_CONFIG,
          language: 'zh-CN',
          composerRestyle: true,
          effortSliderStyle: 'chatgpt',
          effortDockPill: false,
          periodicSelector: false,
        }),
        h.sandbox
      );
      assert.equal(h.badgeSpan.classList.contains('ag-cs-effort-badge'), false, `"${fakeText}" must not get badge class`);
      assert.equal(h.badgeSpan.hasAttribute('data-ag-cs-effort'), false, `"${fakeText}" must not get effort attr`);
      h.clickSeq(h.badgeSpan);
      assert.equal(h.body.querySelector('.ag-cs-effort-popover'), null, `"${fakeText}" click must not open slider`);
      assert.ok(h.nativeMenuOpens > 0, `"${fakeText}" click must pass through to native menu`);
    } finally {
      h.cleanup();
    }
  }

  // 2. Combined Orchestrator planner span (" Gemini Neon 高") must NOT be tagged as inline badge or dock-hidden
  const hCombined = createEffortHarness({
    domLabel: 'Orchestrator',
    domBadge: ' Gemini Neon 高',
    domMode: 'combined',
    orchestratorSelected: true,
    orchestratorPlanners: [
      { label: 'Gemini Neon 低', value: 2534, disabled: false, modelId: 'gemini-4-neon-low' },
      { label: 'Gemini Neon 中', value: 2533, disabled: false, modelId: 'gemini-4-neon-medium' },
      { label: 'Gemini Neon 高', value: 2532, disabled: false, modelId: 'gemini-4-neon-high' },
    ],
    selectedPlannerIndex: 2,
  });
  try {
    vm.runInNewContext(
      cdp.buildInjectExpression({
        ...cdp.DEFAULT_CONFIG,
        language: 'zh-CN',
        composerRestyle: true,
        effortSliderStyle: 'chatgpt',
        effortDockPill: false,
      }),
      hCombined.sandbox
    );
    assert.equal(hCombined.badgeSpan.hasAttribute('data-ag-cs-effort'), false, 'combined planner span must not become inline slider trigger');

    hCombined.sandbox.window.__agClaudeStudio.refreshConfig({ effortDockPill: true });
    assert.ok(hCombined.footer.querySelector('.ag-cs-effort-switch'), 'dock pill still mounts for multi-variant Chinese planners');
    assert.equal(hCombined.badgeSpan.getAttribute('data-ag-cs-effort-dock-hidden'), null, 'combined planner span must not be hidden');
  } finally {
    hCombined.cleanup();
  }

  // 3. Single-variant / plan-locked Chinese model or Orchestrator planner must NOT mount dock pill or dead-click inline badge
  const hSingleLocked = createEffortHarness({
    domLabel: 'Orchestrator Gemini Neon',
    domBadge: ' 高',
    orchestratorSelected: true,
    orchestratorPlanners: [
      { label: 'Gemini Neon 高', value: 2532, disabled: false, modelId: 'gemini-4-neon-high' },
      { label: 'Gemini Neon 低', value: 2534, disabled: true, isPlanLocked: true, modelId: 'gemini-4-neon-low' },
    ],
    selectedPlannerIndex: 0,
  });
  try {
    vm.runInNewContext(
      cdp.buildInjectExpression({
        ...cdp.DEFAULT_CONFIG,
        language: 'zh-CN',
        composerRestyle: true,
        effortSliderStyle: 'chatgpt',
        effortDockPill: false,
        periodicSelector: false,
      }),
      hSingleLocked.sandbox
    );
    assert.equal(hSingleLocked.badgeSpan.hasAttribute('data-ag-cs-effort'), false, 'single selectable Orchestrator planner must not tag inline badge');
    hSingleLocked.clickSeq(hSingleLocked.badgeSpan);
    assert.equal(hSingleLocked.body.querySelector('.ag-cs-effort-popover'), null);
    assert.ok(hSingleLocked.nativeMenuOpens > 0, 'single-planner click passes through instead of dead-clicking');

    hSingleLocked.sandbox.window.__agClaudeStudio.refreshConfig({ effortDockPill: true });
    assert.equal(hSingleLocked.footer.querySelector('.ag-cs-effort-switch'), null, 'single selectable planner must not mount dock pill');
  } finally {
    hSingleLocked.cleanup();
  }

  // 4. Locked model button ignores inline Chinese badge click
  const hLockedBtn = createEffortHarness({
    domLabel: 'Gemini Neon',
    domBadge: ' 中',
    modelBtnLocked: true,
  });
  try {
    vm.runInNewContext(
      cdp.buildInjectExpression({
        ...cdp.DEFAULT_CONFIG,
        language: 'zh-CN',
        composerRestyle: true,
        effortSliderStyle: 'chatgpt',
        effortDockPill: false,
      }),
      hLockedBtn.sandbox
    );
    hLockedBtn.clickSeq(hLockedBtn.badgeSpan);
    assert.equal(hLockedBtn.body.querySelector('.ag-cs-effort-popover'), null, 'locked button must not open popover');
  } finally {
    hLockedBtn.cleanup();
  }
});

test('Issue #64 routing: when periodicSelector=true, clicking Chinese badge opens slider while clicking model name opens periodic table', () => {
  const h = createEffortHarness({
    domLabel: 'Claude Opus 5.5',
    domBadge: ' 中',
    modelOptions: [
      { label: 'Claude Opus 5.5 低', value: 1400, disabled: false, modelId: 'claude-opus-5-5-low' },
      { label: 'Claude Opus 5.5 中', value: 1401, disabled: false, modelId: 'claude-opus-5-5-medium' },
      { label: 'Claude Opus 5.5 高', value: 1402, disabled: false, modelId: 'claude-opus-5-5-high' },
    ],
    selectedModelIndex: 1,
  });
  try {
    vm.runInNewContext(
      cdp.buildInjectExpression({
        ...cdp.DEFAULT_CONFIG,
        language: 'zh-CN',
        composerRestyle: true,
        effortSliderStyle: 'claude',
        effortDockPill: false,
        periodicSelector: true,
      }),
      h.sandbox
    );
    // Click badge -> opens slider, NOT periodic selector, NOT native menu
    h.clickSeq(h.badgeSpan);
    assert.ok(h.body.querySelector('.ag-cs-effort-popover'));
    assert.equal(h.body.querySelector('.ag-cs-ps-backdrop'), null);
    assert.equal(h.nativeMenuOpens, 0);

    // Click model name -> closes slider and opens periodic selector (native menu suppressed)
    h.clickSeq(h.labelOuter);
    assert.equal(h.body.querySelector('.ag-cs-effort-popover'), null);
    assert.ok(h.body.querySelector('.ag-cs-ps-backdrop'), 'clicking model name opens periodic selector');
    assert.equal(h.nativeMenuOpens, 0);
  } finally {
    h.cleanup();
  }
});

test('Issue #64 parity: preserves English Extra vs Extra High distinction and parenthesized/context-window Chinese badges', () => {
  const extraOpts = [
    { label: 'Gemini 4 Hydrogen (Low)', value: 1527, disabled: false, modelId: 'gemini-4-hydrogen-low' },
    { label: 'Gemini 4 Hydrogen (Medium)', value: 1526, disabled: false, modelId: 'gemini-4-hydrogen-medium' },
    { label: 'Gemini 4 Hydrogen (High)', value: 1525, disabled: false, modelId: 'gemini-4-hydrogen-high' },
    { label: 'Gemini 4 Hydrogen (XHigh)', value: 1528, disabled: false, modelId: 'gemini-4-hydrogen-xhigh' },
  ];

  // 1. English "Extra" preserves data-ag-cs-effort="extra" and display "Extra"
  const hExtra = createEffortHarness({
    domLabel: 'Gemini 4 Hydrogen',
    domBadge: ' Extra',
    modelOptions: extraOpts,
    selectedModelIndex: 3,
  });
  try {
    vm.runInNewContext(
      cdp.buildInjectExpression({
        ...cdp.DEFAULT_CONFIG,
        composerRestyle: true,
        effortSliderStyle: 'claude',
        effortDockPill: false,
      }),
      hExtra.sandbox
    );
    assert.equal(hExtra.badgeSpan.getAttribute('data-ag-cs-effort'), 'extra');
    hExtra.clickSeq(hExtra.badgeSpan);
    assert.equal(hExtra.body.querySelector('.ag-cs-effort-value')?.textContent, 'Extra');
  } finally {
    hExtra.cleanup();
  }

  // 2. English "Extra High" preserves data-ag-cs-effort="xhigh" and display "Extra High"
  const hExtraHigh = createEffortHarness({
    domLabel: 'Gemini 4 Hydrogen',
    domBadge: ' Extra High',
    modelOptions: extraOpts,
    selectedModelIndex: 3,
  });
  try {
    vm.runInNewContext(
      cdp.buildInjectExpression({
        ...cdp.DEFAULT_CONFIG,
        composerRestyle: true,
        effortSliderStyle: 'claude',
        effortDockPill: false,
      }),
      hExtraHigh.sandbox
    );
    assert.equal(hExtraHigh.badgeSpan.getAttribute('data-ag-cs-effort'), 'xhigh');
    hExtraHigh.clickSeq(hExtraHigh.badgeSpan);
    assert.equal(hExtraHigh.body.querySelector('.ag-cs-effort-value')?.textContent, 'Extra High');
  } finally {
    hExtraHigh.cleanup();
  }

  // 3. Parenthesized & context-window suffixed Chinese badge "(中) · 1M" / "（高）"
  const hParenZh = createEffortHarness({
    domLabel: 'Gemini Neon',
    domBadge: ' （中） · 1M',
    modelOptions: [
      { label: 'Gemini Neon (低) · 1M', value: 1534, disabled: false, modelId: 'gemini-4-neon-low' },
      { label: 'Gemini Neon (中) · 1M', value: 1533, disabled: false, modelId: 'gemini-4-neon-medium' },
      { label: 'Gemini Neon (高) · 1M', value: 1532, disabled: false, modelId: 'gemini-4-neon-high' },
    ],
    selectedModelIndex: 1,
  });
  try {
    vm.runInNewContext(
      cdp.buildInjectExpression({
        ...cdp.DEFAULT_CONFIG,
        composerRestyle: true,
        effortSliderStyle: 'chatgpt',
        effortDockPill: false,
      }),
      hParenZh.sandbox
    );
    assert.equal(hParenZh.badgeSpan.getAttribute('data-ag-cs-effort'), 'medium');
    hParenZh.clickSeq(hParenZh.badgeSpan);
    assert.equal(hParenZh.body.querySelector('.ag-cs-codex-value')?.textContent, 'Medium');
  } finally {
    hParenZh.cleanup();
  }

  // 4. Issue #65: Native Chinese 极高 (XHigh) keeps inline badge and docked pill active instead of merging back into model selector
  const zhXHighOpts = [
    { label: 'Gemini Neon 低', value: 1534, disabled: false, modelId: 'gemini-4-neon-low' },
    { label: 'Gemini Neon 中', value: 1533, disabled: false, modelId: 'gemini-4-neon-medium' },
    { label: 'Gemini Neon 高', value: 1532, disabled: false, modelId: 'gemini-4-neon-high' },
    { label: 'Gemini Neon 极高', value: 1535, disabled: false, modelId: 'gemini-4-neon-xhigh' },
  ];
  const hZhXHigh = createEffortHarness({
    domLabel: 'Gemini Neon',
    domBadge: ' 极高',
    modelOptions: zhXHighOpts,
    selectedModelIndex: 3,
  });
  try {
    vm.runInNewContext(
      cdp.buildInjectExpression({
        ...cdp.DEFAULT_CONFIG,
        language: 'zh-CN',
        composerRestyle: true,
        effortSliderStyle: 'chatgpt',
        effortDockPill: false,
        periodicSelector: false,
      }),
      hZhXHigh.sandbox
    );
    assert.equal(hZhXHigh.badgeSpan.classList.contains('ag-cs-effort-badge'), true);
    assert.equal(hZhXHigh.badgeSpan.getAttribute('data-ag-cs-effort'), 'xhigh');
    assert.equal(hZhXHigh.modelBtn.getAttribute('data-ag-cs-has-effort'), '1');
    hZhXHigh.clickSeq(hZhXHigh.badgeSpan);
    assert.equal(hZhXHigh.nativeMenuOpens, 0);
    assert.equal(hZhXHigh.body.querySelector('.ag-cs-codex-value')?.textContent, 'XHigh');

    // Switching to dock pill mode mounts the xhigh pill and hides the native ' 极高' suffix
    hZhXHigh.sandbox.window.__agClaudeStudio.refreshConfig({ effortDockPill: true });
    const pill = hZhXHigh.footer.querySelector('.ag-cs-effort-switch');
    assert.ok(pill, 'docked pill mounts for native Chinese 极高');
    assert.equal(pill.getAttribute('data-ag-cs-effort-tier'), 'xhigh');
    assert.equal(hZhXHigh.modelBtn.getAttribute('data-ag-cs-effort-docked'), '1');
    assert.equal(hZhXHigh.badgeSpan.getAttribute('data-ag-cs-effort-dock-hidden'), '1');
  } finally {
    hZhXHigh.cleanup();
  }
});

test('P2-2 perf: Orchestrator inline badge sync reuses Fiber props without redundant modelBtn Fiber walks', () => {
  const h = createEffortHarness({
    domLabel: 'Orchestrator Gemini Neon',
    domBadge: ' 高',
    orchestratorSelected: true,
    orchestratorPlanners: [
      { label: 'Gemini Neon 低', value: 2534, disabled: false, modelId: 'gemini-4-neon-low' },
      { label: 'Gemini Neon 中', value: 2533, disabled: false, modelId: 'gemini-4-neon-medium' },
      { label: 'Gemini Neon 高', value: 2532, disabled: false, modelId: 'gemini-4-neon-high' },
    ],
    selectedPlannerIndex: 2,
  });
  try {
    vm.runInNewContext(
      cdp.buildInjectExpression({
        ...cdp.DEFAULT_CONFIG,
        language: 'zh-CN',
        composerRestyle: true,
        effortSliderStyle: 'claude',
        effortDockPill: false,
      }),
      h.sandbox
    );
    assert.equal(h.badgeSpan.getAttribute('data-ag-cs-effort'), 'high');

    const realFiber = h.modelBtn.__reactFiber$test;
    let fiberReads = 0;
    Object.defineProperty(h.modelBtn, '__reactFiber$test', {
      configurable: true,
      enumerable: true,
      get() {
        fiberReads += 1;
        return realFiber;
      },
    });
    // Trigger one sync cycle via refreshConfig
    h.sandbox.window.__agClaudeStudio.refreshConfig({ effortSliderStyle: 'claude' });
    assert.ok(
      fiberReads <= 2,
      `expected <= 2 modelBtn Fiber walks per sync in orch+inline mode, got ${fiberReads}`
    );
  } finally {
    h.cleanup();
  }
});
