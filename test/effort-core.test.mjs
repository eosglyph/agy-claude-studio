import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const effortCore = require('../src/effort-core.js');

test('resolveClaudeEffortSteps groups model variants in ascending strength and falls back cleanly', () => {
  const options = [
    { label: 'Gemini 4 Hydrogen XHigh' },
    { label: 'Gemini 4 Hydrogen Low' },
    { label: 'Gemini 4 Hydrogen High' },
    { label: 'Gemini 4 Hydrogen Medium' },
    { label: 'Gemini 4 Argon High' },
  ];
  const res = effortCore.resolveClaudeEffortSteps(options, 'Gemini 4 Hydrogen Medium', 'medium');
  assert.equal(res.baseName, 'Gemini 4 Hydrogen');
  assert.deepEqual(
    res.steps.map((s) => s.id),
    ['low', 'medium', 'high', 'xhigh']
  );
  assert.equal(res.selectedIdx, 1);

  const extraAlias = effortCore.resolveClaudeEffortSteps(
    [{ label: 'Gemini 4 Hydrogen Low' }, { label: 'Gemini 4 Hydrogen Medium' }, { label: 'Gemini 4 Hydrogen High' }, { label: 'Gemini 4 Hydrogen XHigh' }],
    'Gemini 4 Hydrogen Extra',
    'extra'
  );
  assert.equal(extraAlias.selectedIdx, 3);
  assert.equal(extraAlias.steps[3].id, 'xhigh');
  assert.equal(extraAlias.steps[3].display, 'Extra');

  const hostXHigh = effortCore.resolveClaudeEffortSteps(
    [{ label: 'Gemini 4 Hydrogen Low' }, { label: 'Gemini 4 Hydrogen Medium' }, { label: 'Gemini 4 Hydrogen High' }, { label: 'Gemini 4 Hydrogen XHigh' }],
    'Gemini 4 Hydrogen (XHigh)',
    'Extra'
  );
  assert.equal(hostXHigh.selectedIdx, 3);
  assert.equal(hostXHigh.steps[3].id, 'xhigh');
  assert.equal(hostXHigh.steps[3].display, 'Extra');

  const noExtraBadge = effortCore.resolveClaudeEffortSteps(
    [{ label: 'Gemini 4 Hydrogen Low' }, { label: 'Gemini 4 Hydrogen High' }, { label: 'Gemini 4 Hydrogen XHigh' }],
    'Gemini 4 Hydrogen (XHigh)',
    'xhigh'
  );
  assert.equal(noExtraBadge.steps[2].id, 'xhigh');
  assert.equal(noExtraBadge.steps[2].display, 'XHigh');

  const fallback = effortCore.resolveClaudeEffortSteps([], 'Custom Model Max', 'max');
  assert.deepEqual(
    fallback.steps.map((s) => s.id),
    ['low', 'medium', 'high', 'max']
  );
  assert.equal(fallback.selectedIdx, 3);

  const fallbackExtra = effortCore.resolveClaudeEffortSteps([], 'Gemini 4 Hydrogen Extra', 'Extra');
  assert.equal(fallbackExtra.steps[3].id, 'xhigh');
  assert.equal(fallbackExtra.steps[3].display, 'Extra');

  const labelOnlyExtra = effortCore.resolveClaudeEffortSteps(
    [{ label: 'Gemini 4 Hydrogen Low' }, { label: 'Gemini 4 Hydrogen High' }, { label: 'Gemini 4 Hydrogen XHigh' }],
    'Gemini 4 Hydrogen (Extra)',
    ''
  );
  assert.equal(labelOnlyExtra.selectedIdx, 2);
  assert.equal(labelOnlyExtra.steps[2].id, 'xhigh');
  assert.equal(labelOnlyExtra.steps[2].display, 'Extra');

  // Two-word "Extra High" (e.g. Antigravity Orchestrator planner display) must preserve "Extra High"
  // and report hasRealVariants accurately instead of degrading to broken "Extra".
  const extraHighReal = effortCore.resolveClaudeEffortSteps(
    [
      { label: 'Gemini 4 Neon (Low)', value: 1534 },
      { label: 'Gemini 4 Neon (Medium)', value: 1533 },
      { label: 'Gemini 4 Neon (High)', value: 1532 },
      { label: 'Gemini 4 Neon (XHigh)', value: 1535 },
    ],
    'Gemini 4 Neon (XHigh)',
    'extra high'
  );
  assert.equal(extraHighReal.hasRealVariants, true);
  assert.equal(extraHighReal.selectedIdx, 3);
  assert.equal(extraHighReal.steps[3].id, 'xhigh');
  assert.equal(extraHighReal.steps[3].display, 'Extra High');
  assert.equal(extraHighReal.steps[3].option.value, 1535);

  const orchNoVariants = effortCore.resolveClaudeEffortSteps(
    [{ label: 'Orchestrator (Neon)', value: 1537 }],
    'Orchestrator (Neon)',
    'extra high'
  );
  assert.equal(orchNoVariants.hasRealVariants, false);
  assert.equal(orchNoVariants.steps[3].id, 'xhigh');
  assert.equal(orchNoVariants.steps[3].display, 'Extra High');
});

test('dampTravel (DETENT = 0.8) is strictly monotonic, pins endpoints, and slows mid-detents', () => {
  assert.equal(effortCore.DETENT, 0.8);
  const span = 210;
  const steps = 4;
  assert.equal(effortCore.dampTravel(0, span, steps), 0);
  assert.equal(effortCore.dampTravel(span, span, steps), span);

  let prev = -1;
  for (let x = 0; x <= span; x += 3) {
    const d = effortCore.dampTravel(x, span, steps);
    assert.ok(d >= prev, `dampTravel should be monotonic at x=${x}`);
    assert.ok(d >= 0 && d <= span);
    prev = d;
  }

  // Stops at exact detents remain unshifted
  const seg = span / (steps - 1);
  for (let i = 0; i < steps; i++) {
    assert.ok(Math.abs(effortCore.dampTravel(i * seg, span, steps) - i * seg) < 1e-9);
  }
});

test('nearestStepIndex and computeEffortTintPercent resolve edge boundaries accurately', () => {
  assert.equal(effortCore.nearestStepIndex(0, 200, 4), 0);
  assert.equal(effortCore.nearestStepIndex(200, 200, 4), 3);
  assert.equal(effortCore.nearestStepIndex(67, 200, 4), 1);
  assert.equal(effortCore.nearestStepIndex(133, 200, 4), 2);
  assert.equal(effortCore.computeEffortTintPercent(4, 0), 0);
  assert.equal(effortCore.computeEffortTintPercent(4, 3), 100);
  assert.equal(effortCore.computeEffortTintPercent(1, 0), null);
});

test('5-row matrix-field solver and plume fade envelope stay within expected bounds', () => {
  assert.equal(effortCore.cellFade(0.05), 0);
  assert.equal(effortCore.cellFade(0.75), 1);
  assert.ok(effortCore.cellFade(0.4) > 0 && effortCore.cellFade(0.4) < 1);

  const field = effortCore.solveField(432, 2);
  assert.equal(field.heightDev, effortCore.BAND_H * 2);
  assert.ok(field.blocks.length >= 50);

  const first = field.blocks[0];
  assert.equal(first.fade, 0);
  const last = field.blocks[field.blocks.length - 1];
  assert.equal(last.fade, 1);

  const out = effortCore.composeBlockColour([163, 89, 255], [242, 232, 255], 0.5, 0.25, 0.5);
  assert.equal(out.length, 3);
  for (const ch of out) {
    assert.ok(ch >= 89 && ch <= 255);
  }
});

test('normalizeEffortStyle and Codex effort math stay consistent with dsh-codex-effort-slider', () => {
  assert.equal(effortCore.normalizeEffortStyle('claude'), 'claude');
  assert.equal(effortCore.normalizeEffortStyle('chatgpt'), 'chatgpt');
  assert.equal(effortCore.normalizeEffortStyle('codex'), 'chatgpt');
  assert.equal(effortCore.normalizeEffortStyle('off'), 'off');
  assert.equal(effortCore.normalizeEffortStyle('OFF'), 'off');
  assert.equal(effortCore.normalizeEffortStyle('none'), 'off');
  assert.equal(effortCore.normalizeEffortStyle(false), 'off');
  assert.equal(effortCore.normalizeEffortStyle('liangwufeng'), 'claude');
  assert.equal(effortCore.normalizeEffortStyle('performance'), 'claude');
  assert.equal(effortCore.normalizeEffortStyle('unknown'), 'claude');

  assert.equal(effortCore.CODEX_PARTICLES.length, 22);
  assert.equal(effortCore.codexEnergyFor(0), 0);
  assert.equal(effortCore.codexEnergyFor(1 / 3), 0);
  assert.ok(Math.abs(effortCore.codexEnergyFor(2 / 3) - 0.5) < 1e-6);
  assert.equal(effortCore.codexEnergyFor(1), 1);

  assert.equal(effortCore.codexFillColorFor(0), 'rgb(77,147,248)');
  assert.equal(effortCore.codexFillColorFor(2 / 3), 'rgb(147,51,234)');
  assert.equal(effortCore.codexFillColorFor(1), 'rgb(76,29,149)');
  assert.equal(effortCore.codexValueColorFor(0, 'Off'), '');
  assert.equal(effortCore.codexValueColorFor(1, 'Extra'), 'rgb(139,92,246)');

  const m = { x: 0, v: 0, a: 0, target: 1 };
  for (let i = 0; i < 60; i += 1) {
    effortCore.codexMotionStep(m, 1 / 60);
  }
  assert.equal(effortCore.codexMotionSettled(m), true);
  assert.equal(m.x, 1);
  assert.equal(m.v, 0);
});

test('parseEffortBadge & parseEffortBadgeDetail support native Chinese 低/中/高/极高/極高 alongside English while rejecting substrings and unverified labels', () => {
  // Observed native Chinese badges (standalone + parenthesized + context window suffix)
  assert.equal(effortCore.parseEffortBadge('低'), 'low');
  assert.equal(effortCore.parseEffortBadge(' 中 '), 'medium');
  assert.equal(effortCore.parseEffortBadge('高'), 'high');
  assert.equal(effortCore.parseEffortBadge('极高'), 'xhigh');
  assert.equal(effortCore.parseEffortBadge(' 极高 '), 'xhigh');
  assert.equal(effortCore.parseEffortBadge('極高'), 'xhigh');
  assert.equal(effortCore.parseEffortBadge('(中)'), 'medium');
  assert.equal(effortCore.parseEffortBadge('（高）'), 'high');
  assert.equal(effortCore.parseEffortBadge('(极高)'), 'xhigh');
  assert.equal(effortCore.parseEffortBadge('（极高）'), 'xhigh');
  assert.equal(effortCore.parseEffortBadge('( 极高 )'), 'xhigh');
  assert.equal(effortCore.parseEffortBadge('（ 极高 ）'), 'xhigh');
  assert.equal(effortCore.parseEffortBadge('（極高）'), 'xhigh');
  assert.equal(effortCore.parseEffortBadge('( 中 )'), 'medium');
  assert.equal(effortCore.parseEffortBadge('（ 高 ）'), 'high');
  assert.equal(effortCore.parseEffortBadge(' (低) · 1M '), 'low');
  assert.equal(effortCore.parseEffortBadge('(High · 1M)'), 'high');
  assert.equal(effortCore.parseEffortBadge('(中 · 1M)'), 'medium');
  assert.equal(effortCore.parseEffortBadge('（高 • 200k ctx）'), 'high');
  assert.equal(effortCore.parseEffortBadge('(极高) · 1M'), 'xhigh');
  assert.equal(effortCore.parseEffortBadge('（极高 • 200k ctx）'), 'xhigh');
  assert.deepEqual(effortCore.parseEffortBadgeDetail(' 中 '), { id: 'medium', raw: '中', badgeLevel: 'medium' });
  assert.deepEqual(effortCore.parseEffortBadgeDetail('高'), { id: 'high', raw: '高', badgeLevel: 'high' });
  assert.deepEqual(effortCore.parseEffortBadgeDetail('极高'), { id: 'xhigh', raw: '极高', badgeLevel: 'xhigh' });
  assert.deepEqual(effortCore.parseEffortBadgeDetail(' 極高 '), { id: 'xhigh', raw: '極高', badgeLevel: 'xhigh' });

  // English preservation (including Extra vs Extra High badgeLevel/raw distinction & Thinking suffix)
  assert.deepEqual(effortCore.parseEffortBadgeDetail('Extra'), { id: 'xhigh', raw: 'extra', badgeLevel: 'extra' });
  assert.deepEqual(effortCore.parseEffortBadgeDetail('Extra High'), { id: 'xhigh', raw: 'extra high', badgeLevel: 'xhigh' });
  assert.deepEqual(effortCore.parseEffortBadgeDetail('Med'), { id: 'medium', raw: 'medium', badgeLevel: 'medium' });
  assert.deepEqual(effortCore.parseEffortBadgeDetail('(High Thinking) · 1M'), { id: 'high', raw: 'high', badgeLevel: 'high' });
  assert.deepEqual(effortCore.parseEffortBadgeDetail('Minimal'), { id: 'minimal', raw: 'minimal', badgeLevel: '' });

  // Strict negative controls: must NEVER substring-match or accept full model labels / unverified Chinese labels / mismatched parens
  for (const neg of [
    '',
    '处理中',
    '高级版',
    '极高性能',
    '中文',
    '中文模型',
    '低延迟',
    'Gemini Neon 中',
    'Gemini Neon 极高',
    'Orchestrator Gemini Neon 高',
    'Gemini 4 Neon High',
    '(中）',
    '（高)',
    '(极高）',
    '（极高)',
    '( · 1M )',
    '(处理中 · 1M)',
    '(极高版 · 1M)',
    '无',
    '关',
    '超高',
    '极简',
    '极限',
  ]) {
    assert.equal(effortCore.parseEffortBadge(neg), '', `parseEffortBadge must reject "${neg}"`);
    assert.equal(effortCore.parseEffortBadgeDetail(neg), null, `parseEffortBadgeDetail must reject "${neg}"`);
  }
});

test('parseModelLabelEffort & resolveClaudeEffortSteps handle bounded Chinese suffixes and reject false positives', () => {
  assert.deepEqual(effortCore.parseModelLabelEffort('Gemini Neon 低'), { base: 'Gemini Neon', effort: 'low' });
  assert.deepEqual(effortCore.parseModelLabelEffort('Gemini Neon 中'), { base: 'Gemini Neon', effort: 'medium' });
  assert.deepEqual(effortCore.parseModelLabelEffort('Gemini Neon 高'), { base: 'Gemini Neon', effort: 'high' });
  assert.deepEqual(effortCore.parseModelLabelEffort('Gemini Neon 极高'), { base: 'Gemini Neon', effort: 'xhigh' });
  assert.deepEqual(effortCore.parseModelLabelEffort('Gemini Neon (极高)'), { base: 'Gemini Neon', effort: 'xhigh' });
  assert.deepEqual(effortCore.parseModelLabelEffort('Gemini Neon（极高）'), { base: 'Gemini Neon', effort: 'xhigh' });
  assert.deepEqual(effortCore.parseModelLabelEffort('Gemini Neon ( 极高 )'), { base: 'Gemini Neon', effort: 'xhigh' });
  assert.deepEqual(effortCore.parseModelLabelEffort('Gemini Neon（ 极高 ）'), { base: 'Gemini Neon', effort: 'xhigh' });
  assert.deepEqual(effortCore.parseModelLabelEffort('Gemini Neon 極高'), { base: 'Gemini Neon', effort: 'xhigh' });
  assert.deepEqual(effortCore.parseModelLabelEffort('Gemini Neon（極高）'), { base: 'Gemini Neon', effort: 'xhigh' });
  assert.deepEqual(effortCore.parseModelLabelEffortDetail('Gemini Neon 极高'), {
    base: 'Gemini Neon',
    effort: 'xhigh',
    rawEffort: '极高',
    contextSuffix: '',
  });
  assert.deepEqual(effortCore.parseModelLabelEffort('Orchestrator Gemini Neon 高'), {
    base: 'Orchestrator Gemini Neon',
    effort: 'high',
  });
  assert.deepEqual(effortCore.parseModelLabelEffort('Orchestrator Gemini Neon 极高'), {
    base: 'Orchestrator Gemini Neon',
    effort: 'xhigh',
  });
  assert.deepEqual(effortCore.parseModelLabelEffort('Claude Opus 5.5 中'), { base: 'Claude Opus 5.5', effort: 'medium' });
  assert.deepEqual(effortCore.parseModelLabelEffort('Gemini Neon (中) · 1M'), { base: 'Gemini Neon', effort: 'medium' });
  assert.deepEqual(effortCore.parseModelLabelEffort('Gemini Neon (极高) · 1M'), { base: 'Gemini Neon', effort: 'xhigh' });
  assert.deepEqual(effortCore.parseModelLabelEffort('Gemini Neon 极高 · 1M'), { base: 'Gemini Neon', effort: 'xhigh' });
  assert.deepEqual(effortCore.parseModelLabelEffort('Gemini Neon ( 中 )'), { base: 'Gemini Neon', effort: 'medium' });
  assert.deepEqual(effortCore.parseModelLabelEffort('Gemini Neon（ 中 ）'), { base: 'Gemini Neon', effort: 'medium' });
  assert.deepEqual(effortCore.parseModelLabelEffort('Gemini 4 Neon ( High )'), { base: 'Gemini 4 Neon', effort: 'high' });
  assert.deepEqual(effortCore.parseModelLabelEffort('Gemini Neon（高） • 200k ctx'), { base: 'Gemini Neon', effort: 'high' });
  assert.deepEqual(effortCore.parseModelLabelEffort('Gemini Neon（极高） • 200k ctx'), { base: 'Gemini Neon', effort: 'xhigh' });
  assert.deepEqual(effortCore.parseModelLabelEffort('Gemini Neon 中 · extended'), { base: 'Gemini Neon', effort: 'medium' });

  // Negative controls: no trailing boundary, dangling separator, or unverified label -> untouched base, empty effort
  for (const neg of [
    '处理中',
    '高级版',
    '极高性能',
    '中文模型',
    'Gemini 处理中',
    'Gemini 高级版',
    'Gemini 极高版',
    'Gemini 低延迟版',
    'Model - 中',
    'Gemini Pro - 高',
    'Gemini Pro - 极高',
    'Gemini Pro · 中',
    'Gemini Pro · 极高',
    'Gemini Pro / 中',
    'Gemini Pro: 高',
    'Gemini Neon (中文)',
    'Gemini Neon（高级）',
    'Gemini Neon (中）',
    'Gemini Neon （高)',
    'Gemini Neon (极高）',
    'Gemini Neon （极高)',
    'Gemini Neon 无',
    'Gemini Neon 超高',
    '中',
    '极高',
    '(中)',
    '(极高)',
    '（高）',
    '（极高）',
  ]) {
    assert.deepEqual(
      effortCore.parseModelLabelEffort(neg),
      { base: neg, effort: '' },
      `parseModelLabelEffort must not misparse "${neg}"`
    );
  }

  // resolveClaudeEffortSteps groups localized Chinese model options (including 极高) and honors Chinese badgeEffort
  const zhOptions = [
    { label: 'Gemini Neon 高', value: 1532 },
    { label: 'Gemini Neon 低', value: 1534 },
    { label: 'Gemini Neon 极高', value: 1535 },
    { label: 'Gemini Neon 中', value: 1533 },
    { label: 'Claude Opus 5.5 中', value: 1401 },
  ];
  const zhRes = effortCore.resolveClaudeEffortSteps(zhOptions, 'Gemini Neon 中', '中');
  assert.equal(zhRes.baseName, 'Gemini Neon');
  assert.equal(zhRes.hasRealVariants, true);
  assert.deepEqual(zhRes.steps.map((s) => s.id), ['low', 'medium', 'high', 'xhigh']);
  assert.deepEqual(zhRes.steps.map((s) => s.option.value), [1534, 1533, 1532, 1535]);
  assert.equal(zhRes.selectedIdx, 1);

  const zhXHighRes = effortCore.resolveClaudeEffortSteps(zhOptions, 'Gemini Neon 极高', '极高');
  assert.equal(zhXHighRes.baseName, 'Gemini Neon');
  assert.equal(zhXHighRes.hasRealVariants, true);
  assert.deepEqual(zhXHighRes.steps.map((s) => s.id), ['low', 'medium', 'high', 'xhigh']);
  assert.deepEqual(zhXHighRes.steps.map((s) => s.option.value), [1534, 1533, 1532, 1535]);
  assert.equal(zhXHighRes.selectedIdx, 3);
  assert.equal(zhXHighRes.steps[3].display, 'XHigh');

  // Mixed language: English options + Chinese badgeEffort
  const enOptions = [
    { label: 'Gemini Neon (Low)', value: 1534 },
    { label: 'Gemini Neon (Medium)', value: 1533 },
    { label: 'Gemini Neon (High)', value: 1532 },
    { label: 'Gemini Neon (XHigh)', value: 1535 },
  ];
  const mixedRes = effortCore.resolveClaudeEffortSteps(enOptions, 'Gemini Neon (Medium)', '中');
  assert.equal(mixedRes.hasRealVariants, true);
  assert.equal(mixedRes.selectedIdx, 1);

  const mixedXHighRes = effortCore.resolveClaudeEffortSteps(enOptions, 'Gemini Neon (XHigh)', '极高');
  assert.equal(mixedXHighRes.hasRealVariants, true);
  assert.equal(mixedXHighRes.selectedIdx, 3);
  assert.equal(mixedXHighRes.steps[3].id, 'xhigh');

  // Locked / single-variant Chinese options do not claim hasRealVariants
  const singleZh = effortCore.resolveClaudeEffortSteps(
    [
      { label: 'Gemini Neon 高', value: 1532 },
      { label: 'Gemini Neon 低', value: 1534, disabled: true },
    ],
    'Gemini Neon 高',
    '高'
  );
  assert.equal(singleZh.hasRealVariants, false);
});
