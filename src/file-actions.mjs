// Safe file-link context menu backend actions for Claude Studio.
// Blocks UNC paths (\\server\share, //server/share, non-loopback file://host/),
// Windows .cmd metacharacters ([\r\n"&|<>^%!]), and non-whitelisted executable opens.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const cdp = require('./cdp.js');

export const CMD_METACHARS_RE = /[\r\n"&|<>^%!]/;
export const MAC_BUNDLE_EXEC_EXTS = new Set(['.app', '.pkg', '.dmg', '.command', '.workflow', '.action']);

export function isUnsafeUncOrRemotePath(raw) {
  const s = String(raw || '').trim();
  if (!s) return true;
  if (/^\\\\/.test(s) || /^\/\//.test(s)) return true;
  if (/^file:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      const host = String(u.hostname || '').toLowerCase();
      if (host && host !== 'localhost' && host !== '127.0.0.1') return true;
    } catch {
      return true;
    }
  }
  return false;
}

export function hasCmdMetaChars(str) {
  return CMD_METACHARS_RE.test(String(str || ''));
}

export function parseFileLinkTarget(rawHref) {
  const raw = String(rawHref || '').trim();
  if (!raw || isUnsafeUncOrRemotePath(raw)) {
    return { ok: false, error: 'Blocked unsafe or UNC path' };
  }
  let filePart = raw;
  let line = null;
  let col = null;
  let endLine = null;

  const hashIdx = filePart.indexOf('#');
  if (hashIdx >= 0) {
    const hash = filePart.slice(hashIdx + 1);
    filePart = filePart.slice(0, hashIdx);
    const m = hash.match(/^L(\d+)(?:-L(\d+)|:C(\d+))?$/i);
    if (m) {
      line = Number(m[1]);
      if (m[2]) endLine = Number(m[2]);
      if (m[3]) col = Number(m[3]);
    }
  }
  const colonMatch = filePart.match(/^(.*?):(\d+)(?::(\d+))?$/);
  if (colonMatch && !/^[A-Za-z]$/.test(colonMatch[1])) {
    filePart = colonMatch[1];
    line = line || Number(colonMatch[2]);
    col = col || (colonMatch[3] ? Number(colonMatch[3]) : null);
  }

  let fsPath = filePart;
  if (/^file:\/\//i.test(filePart)) {
    const resolved = cdp.resolveLocalFileUri(filePart);
    if (!resolved) return { ok: false, error: 'Invalid file:// URI' };
    fsPath = resolved;
  }
  if (isUnsafeUncOrRemotePath(fsPath) || fsPath.includes('\0')) {
    return { ok: false, error: 'Blocked unsafe file path' };
  }
  return { ok: true, path: path.resolve(fsPath), line, endLine, col };
}

const EDITOR_CANDIDATES = [
  { id: 'vscode', name: 'VS Code', cmds: ['code', 'code.cmd'], gotoFlag: '-g' },
  { id: 'cursor', name: 'Cursor', cmds: ['cursor', 'cursor.cmd'], gotoFlag: '-g' },
  { id: 'windsurf', name: 'Windsurf', cmds: ['windsurf', 'windsurf.cmd'], gotoFlag: '-g' },
  { id: 'zed', name: 'Zed', cmds: ['zed'], gotoFlag: '' },
  { id: 'antigravity', name: 'Antigravity', cmds: ['antigravity', 'antigravity.cmd'], gotoFlag: '-g' },
  { id: 'sublime', name: 'Sublime Text', cmds: ['subl'], gotoFlag: '' },
  { id: 'notepadpp', name: 'Notepad++', cmds: ['notepad++'], gotoFlag: '' },
  { id: 'idea', name: 'JetBrains IDE', cmds: ['idea', 'webstorm', 'pycharm', 'goland'], gotoFlag: '--line' },
];

const TERMINAL_CANDIDATES = [
  { id: 'wt', name: 'Windows Terminal', cmds: ['wt.exe', 'wt'], platform: 'win32' },
  { id: 'gitbash', name: 'Git Bash', cmds: ['bash.exe'], platform: 'win32' },
  { id: 'wsl', name: 'WSL', cmds: ['wsl.exe'], platform: 'win32' },
  { id: 'iterm', name: 'iTerm', cmds: ['open'], platform: 'darwin' },
  { id: 'ghostty', name: 'Ghostty', cmds: ['ghostty'], platform: 'all' },
];

function whichSync(cmd, platform = process.platform) {
  try {
    const tool = platform === 'win32' ? 'where.exe' : 'which';
    const out = execFileSync(tool, [cmd], { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const first = String(out || '').split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    return first || '';
  } catch {
    return '';
  }
}

export function detectInstalledApps({ platform = process.platform, whichFn = whichSync } = {}) {
  const editors = [];
  for (const ed of EDITOR_CANDIDATES) {
    for (const cmd of ed.cmds) {
      const bin = whichFn(cmd, platform);
      if (bin) {
        editors.push({ id: ed.id, name: ed.name, bin, gotoFlag: ed.gotoFlag });
        break;
      }
    }
  }
  const terminals = [];
  for (const term of TERMINAL_CANDIDATES) {
    if (term.platform !== 'all' && term.platform !== platform) continue;
    for (const cmd of term.cmds) {
      const bin = whichFn(cmd, platform);
      if (bin) {
        terminals.push({ id: term.id, name: term.name, bin });
        break;
      }
    }
  }
  return { editors, terminals };
}

export function buildEditorLaunchArgs(editor, target) {
  const { path: fsPath, line, col } = target;
  if (editor.id === 'idea' && line) {
    return ['--line', String(line), fsPath];
  }
  if (editor.id === 'notepadpp' && line) {
    return [`-n${line}`, ...(col ? [`-c${col}`] : []), fsPath];
  }
  const loc = line ? `${fsPath}:${line}${col ? `:${col}` : ''}` : fsPath;
  return editor.gotoFlag ? [editor.gotoFlag, loc] : [loc];
}

export async function executeFileAction(payload = {}, {
  platform = process.platform,
  spawnFn = spawn,
  whichFn = whichSync,
  openLocalFileActionFn = cdp.openLocalFileActionAsync,
} = {}) {
  const action = String(payload.action || '').trim();
  if (action === 'listApps') {
    return { ok: true, ...detectInstalledApps({ platform, whichFn }) };
  }

  const parsed = parseFileLinkTarget(payload.target || payload.href || '');
  if (!parsed.ok) return { ok: false, error: parsed.error };

  const targetPath = parsed.path;
  if (action === 'reveal') {
    return openLocalFileActionFn({ mode: 'reveal', target: targetPath });
  }
  if (action === 'open') {
    const ext = path.extname(targetPath).toLowerCase();
    if (platform === 'darwin' && MAC_BUNDLE_EXEC_EXTS.has(ext)) {
      return { ok: false, error: `Blocked macOS bundle/package open: ${ext}` };
    }
    if (cdp.SAFE_OPEN_FILE_EXTS && !cdp.SAFE_OPEN_FILE_EXTS.has(ext)) {
      return { ok: false, error: `Extension not in SAFE_OPEN_FILE_EXTS whitelist: ${ext}` };
    }
    return openLocalFileActionFn({ mode: 'open', target: targetPath });
  }
  if (action === 'openInEditor') {
    const editorId = String(payload.editorId || '').trim();
    const { editors } = detectInstalledApps({ platform, whichFn });
    const ed = editors.find((e) => e.id === editorId);
    if (!ed) return { ok: false, error: `Editor not found: ${editorId}` };
    const args = buildEditorLaunchArgs(ed, parsed);
    if (platform === 'win32' && /\.cmd$/i.test(ed.bin)) {
      if (args.some(hasCmdMetaChars)) {
        return { ok: false, error: 'Blocked Windows .cmd metacharacters in file path' };
      }
    }
    const child = spawnFn(ed.bin, args, { detached: true, stdio: 'ignore', windowsHide: true });
    if (child && typeof child.unref === 'function') child.unref();
    return { ok: true, action, editorId, target: targetPath, line: parsed.line, col: parsed.col };
  }
  if (action === 'openInTerminal') {
    const terminalId = String(payload.terminalId || '').trim();
    const dir = fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory()
      ? targetPath
      : path.dirname(targetPath);
    if (platform === 'win32' && hasCmdMetaChars(dir)) {
      return { ok: false, error: 'Blocked Windows .cmd metacharacters in directory path' };
    }
    const { terminals } = detectInstalledApps({ platform, whichFn });
    const term = terminals.find((t) => t.id === terminalId);
    if (!term) return { ok: false, error: `Terminal not found: ${terminalId}` };
    const args = term.id === 'wt' ? ['-d', dir] : term.id === 'iterm' ? ['-a', 'iTerm', dir] : ['--working-directory', dir];
    const child = spawnFn(term.bin, args, { detached: true, stdio: 'ignore', windowsHide: true });
    if (child && typeof child.unref === 'function') child.unref();
    return { ok: true, action, terminalId, dir };
  }
  return { ok: false, error: `Unsupported file action: ${action}` };
}

export default {
  CMD_METACHARS_RE,
  MAC_BUNDLE_EXEC_EXTS,
  isUnsafeUncOrRemotePath,
  hasCmdMetaChars,
  parseFileLinkTarget,
  detectInstalledApps,
  buildEditorLaunchArgs,
  executeFileAction,
};
