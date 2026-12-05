import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  isUnsafeUncOrRemotePath,
  hasCmdMetaChars,
  parseFileLinkTarget,
  buildEditorLaunchArgs,
  executeFileAction,
} from '../src/file-actions.mjs';

const require = createRequire(import.meta.url);
const unreadTitle = require('../src/features/unread-title.js');
const hideOnClose = require('../src/features/hide-on-close.js');
const stageCollapse = require('../src/features/stage-collapse.js');
const taskProgress = require('../src/features/task-progress.js');
const rewind = require('../src/ui-rewind.js');
const effortCore = require('../src/effort-core.js');

test('file-actions: blocks UNC paths, .cmd metacharacters, and parses :line:col / #L12:C5', async () => {
  assert.equal(isUnsafeUncOrRemotePath('\\\\evil-server\\share\\a.txt'), true);
  assert.equal(isUnsafeUncOrRemotePath('//evil-server/share/a.txt'), true);
  assert.equal(isUnsafeUncOrRemotePath('file://evil-host/share/a.txt'), true);
  assert.equal(isUnsafeUncOrRemotePath('file:///C:/repo/app.js#L12:C5'), false);

  assert.equal(hasCmdMetaChars('C:\\proj\\a&calc.txt'), true);
  assert.equal(hasCmdMetaChars('C:\\proj\\a|b.txt'), true);
  assert.equal(hasCmdMetaChars('C:\\proj\\normal-file.ts'), false);

  const parsed = parseFileLinkTarget('file:///C:/repo/app.js#L12:C5');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.line, 12);
  assert.equal(parsed.col, 5);

  const args = buildEditorLaunchArgs({ id: 'vscode', gotoFlag: '-g' }, { path: '/repo/app.js', line: 42, col: 7 });
  assert.deepEqual(args, ['-g', '/repo/app.js:42:7']);

  const blocked = await executeFileAction({ action: 'open', target: '\\\\evil\\share\\run.exe' });
  assert.equal(blocked.ok, false);
});

test('unread-title, hide-on-close, task-progress hibernate cleanly with zero leftover timers', () => {
  unreadTitle.sync({ windowUnreadTitle: true });
  assert.equal(unreadTitle.isActive(), true);
  assert.equal(unreadTitle.hasTimer(), true);
  unreadTitle.sync({ windowUnreadTitle: false });
  assert.equal(unreadTitle.isActive(), false);
  assert.equal(unreadTitle.hasTimer(), false);

  hideOnClose.sync({ hideOnClose: true, exitOnHostClose: false });
  assert.equal(hideOnClose.isActive(), true);
  hideOnClose.sync({ hideOnClose: false, exitOnHostClose: false });
  assert.equal(hideOnClose.isActive(), false);
  assert.equal(hideOnClose.hasListeners(), false);

  taskProgress.sync({ taskProgressCard: false });
  assert.equal(taskProgress.isActive(), false);
});

test('stage-collapse decouples stagePromptInjection (default false) and restores cleanly', () => {
  const fakeHost = {
    buildCascadeConfig: (base) => ({ ...base }),
  };
  globalThis.window = { __agCsCascadeConfigHost: fakeHost };
  try {
    stageCollapse.sync({ stageCollapse: true, stagePromptInjection: false });
    assert.equal(stageCollapse.isPromptInjected(), false);
    assert.deepEqual(fakeHost.buildCascadeConfig({ foo: 1 }), { foo: 1 });

    stageCollapse.sync({ stageCollapse: true, stagePromptInjection: true });
    assert.equal(stageCollapse.isPromptInjected(), true);
    const out = fakeHost.buildCascadeConfig({ foo: 1 });
    assert.ok(out.systemPromptAppend.includes('stages'));

    stageCollapse.sync({ stageCollapse: true, stagePromptInjection: false });
    assert.equal(stageCollapse.isPromptInjected(), false);
    assert.deepEqual(fakeHost.buildCascadeConfig({ foo: 1 }), { foo: 1 });
  } finally {
    stageCollapse.destroy();
    delete globalThis.window;
  }
});

test('ui-rewind respects CJK IME composition & effort-core supports liangwufeng lightweight spectrum', () => {
  rewind.sync({ rewindPanel: true, undoConfirmMode: 'picker' });
  rewind.setImeComposing(true);
  // Double Esc during IME composing must not throw or trigger panel
  rewind.onKeyDown({ key: 'Escape', isComposing: true });
  rewind.onKeyDown({ key: 'Escape', isComposing: true });
  rewind.destroy();

  assert.equal(effortCore.normalizeEffortStyle('liangwufeng'), 'liangwufeng');
  const presets = effortCore.resolvePerformancePresets(['low', 'medium', 'high']);
  assert.equal(presets.length, 3);
  assert.ok(presets[2].color.startsWith('#'));
});
