// Zero-dependency PKZIP safe hot-updater & multi-source hedged update checker for Claude Studio.
// Compliance guardrail: NEVER reads ~/.gemini/antigravity/daemon/*.json or imports ls-discovery.mjs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const cdp = require('./cdp.js');
const lifecycle = require('./lifecycle.js');

const REPO_OWNER = 'eosglyph';
const REPO_NAME = 'agy-claude-studio';
const LATEST_RELEASE_API = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`;
const RELEASES_LIST_API = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases?per_page=10`;
const LATEST_RELEASE_WEB = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/latest`;
const RELEASES_WEB = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases`;
const JSDELIVR_PKG_URL = `https://cdn.jsdelivr.net/gh/${REPO_OWNER}/${REPO_NAME}@main/package.json`;

const MAX_ZIP_COMPRESSED_BYTES = 64 * 1024 * 1024; // 64MB
const MAX_ZIP_UNCOMPRESSED_BYTES = 128 * 1024 * 1024; // 128MB
const MAX_ZIP_ENTRIES = 4096;
const RELEASE_TAG_RE = /^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function parseSemver(raw) {
  const clean = String(raw || '').trim().replace(/^v/i, '');
  const m = clean.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] || '',
    raw: clean,
  };
}

export function compareVersions(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return String(a || '').localeCompare(String(b || ''));
  for (const k of ['major', 'minor', 'patch']) {
    if (pa[k] !== pb[k]) return pa[k] > pb[k] ? 1 : -1;
  }
  if (!pa.prerelease && !pb.prerelease) return 0;
  if (!pa.prerelease) return 1;
  if (!pb.prerelease) return -1;
  return pa.prerelease.localeCompare(pb.prerelease, undefined, { numeric: true });
}

function isSafeZipEntryName(rawName) {
  if (!rawName || typeof rawName !== 'string') return false;
  if (/[\x00-\x1f\x7f]/.test(rawName)) return false;
  const norm = rawName.replace(/\\/g, '/');
  if (norm.startsWith('/') || /^[A-Za-z]:/.test(norm)) return false;
  const parts = norm.split('/');
  for (const part of parts) {
    if (part === '..') return false;
  }
  return true;
}

/**
 * Pure-Node PKZIP safe extractor.
 * Enforces: EOCD & Central Directory bounds, CRC32 verification, Zip-Slip / drive / control char /
 * symlink (external attr 0o120000) rejection, 64MB compressed / 128MB decompressed limits.
 */
export function extractZipBufferSafe(zipBuf, destDir, {
  maxCompressedBytes = MAX_ZIP_COMPRESSED_BYTES,
  maxUncompressedBytes = MAX_ZIP_UNCOMPRESSED_BYTES,
  maxEntries = MAX_ZIP_ENTRIES,
} = {}) {
  const buf = Buffer.isBuffer(zipBuf) ? zipBuf : Buffer.from(zipBuf);
  if (buf.length < 22) throw new Error('ZIP archive is truncated (smaller than EOCD)');
  if (buf.length > maxCompressedBytes) {
    throw new Error(`ZIP archive exceeds ${Math.round(maxCompressedBytes / (1024 * 1024))}MB limit`);
  }

  // Locate EOCD signature (0x06054b50) within last 65557 bytes
  const minEocdOffset = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minEocdOffset; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) {
        eocdOffset = i;
        break;
      }
    }
  }
  if (eocdOffset < 0) throw new Error('Invalid ZIP: EOCD record not found');

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  if (totalEntries > maxEntries) throw new Error(`ZIP exceeds max entry count (${maxEntries})`);
  if (cdOffset + cdSize > eocdOffset) throw new Error('Invalid ZIP: Central Directory out of bounds');

  const resolvedDest = path.resolve(destDir);
  fs.mkdirSync(resolvedDest, { recursive: true });

  const extracted = [];
  let cursor = cdOffset;
  let totalUncompressed = 0;

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (cursor + 46 > cdOffset + cdSize) throw new Error('Invalid ZIP: truncated Central Directory entry');
    if (buf.readUInt32LE(cursor) !== 0x02014b50) throw new Error('Invalid ZIP: bad Central Directory signature');

    const method = buf.readUInt16LE(cursor + 10);
    const expectedCrc = buf.readUInt32LE(cursor + 16);
    const compSize = buf.readUInt32LE(cursor + 20);
    const uncompSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const extAttrs = buf.readUInt32LE(cursor + 38);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    if (cursor + 46 + nameLen + extraLen + commentLen > cdOffset + cdSize) {
      throw new Error('Invalid ZIP: Central Directory entry overflows bounds');
    }
    const rawName = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    // Reject POSIX symlinks (0o120000 in upper 16 bits of external attributes)
    const unixMode = (extAttrs >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new Error(`Unsafe ZIP entry (symlink rejected): ${rawName}`);
    }
    if (!isSafeZipEntryName(rawName)) {
      throw new Error(`Unsafe ZIP entry path (Zip-Slip rejected): ${rawName}`);
    }

    const cleanRel = rawName.replace(/\\/g, '/').replace(/^\/+/, '');
    const isDir = cleanRel.endsWith('/');
    const targetPath = path.resolve(resolvedDest, cleanRel);
    const relCheck = path.relative(resolvedDest, targetPath);
    if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
      throw new Error(`Zip-Slip traversal blocked: ${rawName}`);
    }

    if (isDir) {
      fs.mkdirSync(targetPath, { recursive: true });
      continue;
    }

    if (localHeaderOffset + 30 > cdOffset) {
      throw new Error(`Invalid ZIP: local header out of bounds for ${rawName}`);
    }
    if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Invalid ZIP: bad local header signature for ${rawName}`);
    }
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > cdOffset) {
      throw new Error(`Invalid ZIP: compressed payload out of bounds for ${rawName}`);
    }

    const compSlice = buf.subarray(dataStart, dataEnd);
    let fileBuf;
    if (method === 0) {
      fileBuf = Buffer.from(compSlice);
    } else if (method === 8) {
      fileBuf = zlib.inflateRawSync(compSlice, { maxOutputLength: maxUncompressedBytes - totalUncompressed });
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${rawName}`);
    }

    if (fileBuf.length !== uncompSize) {
      throw new Error(`ZIP size mismatch for ${rawName}: expected ${uncompSize}, got ${fileBuf.length}`);
    }
    totalUncompressed += fileBuf.length;
    if (totalUncompressed > maxUncompressedBytes) {
      throw new Error(`ZIP decompressed size exceeds ${Math.round(maxUncompressedBytes / (1024 * 1024))}MB limit`);
    }

    const actualCrc = crc32(fileBuf);
    if (actualCrc !== expectedCrc) {
      throw new Error(`ZIP CRC32 mismatch for ${rawName}: expected 0x${expectedCrc.toString(16)}, got 0x${actualCrc.toString(16)}`);
    }

    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, fileBuf);
    extracted.push(cleanRel);
  }

  return { destDir: resolvedDest, files: extracted, totalBytes: totalUncompressed };
}

export function findExtractedPluginRoot(extractDir) {
  const isValid = (dir) => {
    const manifest = path.join(dir, 'plugin.json');
    if (!fs.existsSync(manifest)) return false;
    try {
      const parsed = cdp.parseJsonText(fs.readFileSync(manifest, 'utf8'));
      return parsed && (parsed.name === 'agy-claude-studio' || parsed.name === 'agy-claude-style');
    } catch {
      return false;
    }
  };
  if (isValid(extractDir)) return extractDir;
  const entries = fs.readdirSync(extractDir, { withFileTypes: true });
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const sub = path.join(extractDir, e.name);
    if (isValid(sub)) return sub;
  }
  return null;
}

export function getUpdatePathGuard(pluginDir, pluginDataDir = '') {
  const installRoot = path.resolve(pluginDir);
  const resolvedDataDir = pluginDataDir ? path.resolve(pluginDataDir) : '';
  const protectedTop = new Set([
    'plugin_data',
    'config.json',
    'notify.json',
    'wallpapers',
    '.git',
    'node_modules',
  ]);
  const isProtected = (targetPath) => {
    const abs = path.resolve(targetPath);
    if (resolvedDataDir && (abs === resolvedDataDir || abs.startsWith(resolvedDataDir + path.sep))) {
      return true;
    }
    const rel = path.relative(installRoot, abs).replace(/\\/g, '/');
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return true;
    const parts = rel.split('/');
    if (protectedTop.has(parts[0])) return true;
    if (parts[0] === 'scripts' && parts[1] === 'ops') return true;
    return false;
  };
  return { installRoot, isProtected };
}

export function getArchiveCopyPlan(sourceRoot, installRoot, isProtected) {
  const files = [];
  const visit = (srcDir, dstDir) => {
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      const src = path.join(srcDir, entry.name);
      const dst = path.join(dstDir, entry.name);
      if (isProtected(dst)) continue;
      if (!(entry.isFile() || entry.isDirectory())) continue;
      const targetStat = fs.lstatSync(dst, { throwIfNoEntry: false });
      if (entry.isDirectory()) {
        visit(src, dst);
      } else {
        files.push({ src, dst, exists: Boolean(targetStat) });
      }
    }
  };
  visit(sourceRoot, installRoot);
  return files;
}

export function applyArchiveCopyPlan(files, backupDir) {
  fs.mkdirSync(backupDir, { recursive: true });
  for (let i = 0; i < files.length; i += 1) {
    if (files[i].exists) fs.copyFileSync(files[i].dst, path.join(backupDir, String(i)));
  }
  let lastAttempt = -1;
  try {
    for (let i = 0; i < files.length; i += 1) {
      fs.mkdirSync(path.dirname(files[i].dst), { recursive: true });
      lastAttempt = i;
      fs.copyFileSync(files[i].src, files[i].dst);
    }
  } catch (err) {
    let rollbackFailed = false;
    for (let i = lastAttempt; i >= 0; i -= 1) {
      try {
        if (files[i].exists) fs.copyFileSync(path.join(backupDir, String(i)), files[i].dst);
        else if (fs.existsSync(files[i].dst)) fs.unlinkSync(files[i].dst);
      } catch {
        rollbackFailed = true;
      }
    }
    if (rollbackFailed) throw new Error('Update failed and rollback was incomplete', { cause: err });
    throw err;
  }
}

/**
 * Clean up legacy binary installer/uninstaller/watcher/registry/LaunchAgent artifacts.
 * Safe in sandbox via systemRoot override.
 */
export function cleanupLegacyExternalArtifacts({
  platform = process.platform,
  homeDir = os.homedir(),
  env = process.env,
  execFn = execFileSync,
  dryRun = false,
} = {}) {
  const removed = [];
  const errors = [];
  const testRoot = String(env?.AGY_CS_TEST_SYSTEM_ROOT || '').trim();

  const tryUnlink = (p) => {
    try {
      if (!fs.existsSync(p)) return;
      if (!dryRun) fs.rmSync(p, { recursive: true, force: true });
      removed.push(p);
    } catch (e) {
      errors.push({ path: p, message: e?.message || String(e) });
    }
  };

  if (platform === 'win32') {
    const localApp = testRoot
      ? path.join(testRoot, 'AppData', 'Local')
      : env?.LOCALAPPDATA || path.join(homeDir, 'AppData', 'Local');
    const desktop = testRoot ? path.join(testRoot, 'Desktop') : path.join(homeDir, 'Desktop');
    for (const dir of [
      path.join(localApp, 'AgyClaudeStudio'),
      path.join(localApp, 'AgyClaudeStyle'),
      path.join(localApp, 'ClaudeStudio'),
    ]) {
      if (!fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir)) {
        if (/-(?:installer|uninstaller|watcher)\.exe$/i.test(name)) {
          tryUnlink(path.join(dir, name));
        }
      }
    }
    for (const lnk of ['Claude Studio.lnk', 'Antigravity (Claude Studio).lnk', 'AGY Claude Style.lnk']) {
      tryUnlink(path.join(desktop, lnk));
    }
    if (!testRoot && !dryRun) {
      for (const regKey of [
        'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\AgyClaudeStudio',
        'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\AgyClaudeStyle',
      ]) {
        try {
          execFn('reg', ['delete', regKey, '/f'], { stdio: 'ignore', windowsHide: true, timeout: 4000 });
          removed.push(regKey);
        } catch {}
      }
      for (const valName of ['AgyClaudeStudio', 'AgyClaudeStyle', 'AgyClaudeStudioWatcher']) {
        try {
          execFn(
            'reg',
            ['delete', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', valName, '/f'],
            { stdio: 'ignore', windowsHide: true, timeout: 4000 }
          );
          removed.push(`HKCU\\...\\Run\\${valName}`);
        } catch {}
      }
    }
  } else if (platform === 'darwin') {
    const agentsDir = testRoot
      ? path.join(testRoot, 'Library', 'LaunchAgents')
      : path.join(homeDir, 'Library', 'LaunchAgents');
    if (fs.existsSync(agentsDir)) {
      for (const name of fs.readdirSync(agentsDir)) {
        if (/agy-claude-(?:studio|style).*\.plist$/i.test(name)) {
          tryUnlink(path.join(agentsDir, name));
        }
      }
    }
  }

  return { ok: errors.length === 0, removed, errors };
}

async function fetchWithTimeout(fetchFn, url, opts = {}, timeoutMs = 4500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetchFn(url, {
      ...opts,
      headers: { 'User-Agent': `agy-claude-studio/${cdp.PLUGIN_VERSION}`, ...(opts.headers || {}) },
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 4.5s Hedged multi-source update check:
 * - Stable: GitHub Releases Latest API (1.4s head start) raced with GitHub Web Redirect & jsDelivr mirror.
 * - Prerelease: Releases List API with Releases HTML tag fallback.
 */
export async function checkForUpdates({
  currentVersion = cdp.PLUGIN_VERSION,
  receivePrerelease = false,
  fetchFn = typeof fetch === 'function' ? fetch : null,
  timeoutMs = 4500,
  headStartMs = 1400,
} = {}) {
  if (!fetchFn) {
    return { ok: false, currentVersion, error: 'fetch_unavailable' };
  }

  const normalizeResult = (tag, source, assets = []) => {
    const cleanTag = String(tag || '').trim();
    const version = cleanTag.replace(/^v/i, '');
    if (!parseSemver(version)) throw new Error(`Invalid version from ${source}: ${cleanTag}`);
    const zipAsset = (Array.isArray(assets) ? assets : []).find(
      (a) => typeof a?.name === 'string' && /^(?:Claude-Studio|agy-claude-studio)-v.*(?:-plugin)?\.zip$/i.test(a.name)
    );
    return {
      ok: true,
      source,
      currentVersion,
      latestTag: cleanTag.startsWith('v') ? cleanTag : `v${version}`,
      latestVersion: version,
      hasUpdate: compareVersions(version, currentVersion) > 0,
      downloadUrl: zipAsset?.browser_download_url || `https://github.com/${REPO_OWNER}/${REPO_NAME}/archive/refs/tags/v${version}.zip`,
      releaseUrl: `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/tag/v${version}`,
    };
  };

  if (receivePrerelease) {
    try {
      const res = await fetchWithTimeout(fetchFn, RELEASES_LIST_API, { headers: { Accept: 'application/vnd.github+json' } }, timeoutMs);
      if (res.ok) {
        const list = await res.json();
        if (Array.isArray(list) && list.length > 0) {
          const valid = list.filter((r) => !r.draft && RELEASE_TAG_RE.test(String(r.tag_name || '')));
          if (valid.length > 0) {
            return normalizeResult(valid[0].tag_name, 'github-releases-api', valid[0].assets);
          }
        }
      }
    } catch {}
    try {
      const res = await fetchWithTimeout(fetchFn, RELEASES_WEB, { redirect: 'follow' }, timeoutMs);
      if (res.ok) {
        const html = await res.text();
        const m = html.match(/\/releases\/tag\/(v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/);
        if (m) return normalizeResult(m[1], 'github-releases-html');
      }
    } catch {}
    return { ok: false, currentVersion, error: 'prerelease_check_failed' };
  }

  const tryApi = async () => {
    const res = await fetchWithTimeout(fetchFn, LATEST_RELEASE_API, { headers: { Accept: 'application/vnd.github+json' } }, timeoutMs);
    if (!res.ok) throw new Error(`API HTTP ${res.status}`);
    const data = await res.json();
    return normalizeResult(data.tag_name, 'github-api', data.assets);
  };

  const tryRedirect = async () => {
    const res = await fetchWithTimeout(fetchFn, LATEST_RELEASE_WEB, { redirect: 'manual' }, Math.max(1000, timeoutMs - headStartMs));
    const loc = res.headers?.get?.('location') || res.url || '';
    const m = String(loc).match(/\/tag\/(v\d+\.\d+\.\d+)/);
    if (!m) throw new Error('Redirect missing tag');
    return normalizeResult(m[1], 'github-redirect');
  };

  const tryJsDelivr = async () => {
    const res = await fetchWithTimeout(fetchFn, JSDELIVR_PKG_URL, {}, Math.max(1000, timeoutMs - headStartMs));
    if (!res.ok) throw new Error(`jsDelivr HTTP ${res.status}`);
    const pkg = await res.json();
    return normalizeResult(`v${pkg.version}`, 'jsdelivr');
  };

  const delayed = (fn) => new Promise((resolve, reject) => {
    const t = setTimeout(() => fn().then(resolve, reject), headStartMs);
    if (typeof t.unref === 'function') t.unref();
  });

  try {
    return await Promise.any([tryApi(), delayed(tryRedirect), delayed(tryJsDelivr)]);
  } catch (err) {
    return { ok: false, currentVersion, error: err?.message || 'All update sources failed' };
  }
}

/**
 * Notify host Language Server to reload plugin ONLY when host officially injected
 * ANTIGRAVITY_LS_ADDRESS and ANTIGRAVITY_LS_CSRF_TOKEN into process.env.
 * Never scans daemon/*.json or process args.
 */
export async function triggerHostPluginReload({
  env = process.env,
  fetchFn = typeof fetch === 'function' ? fetch : null,
} = {}) {
  const lsAddr = String(env?.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const csrf = String(env?.ANTIGRAVITY_LS_CSRF_TOKEN || '').trim();
  if (!lsAddr || !csrf || lsAddr === 'test.invalid' || !fetchFn) {
    return { ok: false, skipped: true, reason: 'no_injected_ls_env' };
  }
  const base = /^https?:\/\//i.test(lsAddr) ? lsAddr : `http://${lsAddr}`;
  try {
    const res = await fetchWithTimeout(
      fetchFn,
      `${base.replace(/\/+$/, '')}/exa.language_server_pb.LanguageServerService/JetboxWriteState`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-codeium-csrf-token': csrf,
        },
        body: JSON.stringify({ key: 'plugin_reload_trigger', value: String(Date.now()) }),
      },
      3000
    );
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

export function runSubprocessReinject(pluginDir, { timeoutMs = 20000, nodeExecPath = process.execPath } = {}) {
  const rootDir = path.resolve(pluginDir);
  const injectScript = path.join(rootDir, 'src', 'inject.js');
  if (!fs.existsSync(injectScript)) {
    return Promise.reject(new Error(`Missing inject script: ${injectScript}`));
  }
  const safeEnv = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^ANTIGRAVITY_SIDECAR_/i.test(k))
  );
  cdp.ensureLoopbackNoProxy(safeEnv);
  return new Promise((resolve, reject) => {
    execFile(
      nodeExecPath,
      [injectScript],
      { cwd: rootDir, env: safeEnv, timeout: timeoutMs, windowsHide: true, encoding: 'utf8', maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const e = new Error([err.message, String(stderr || '').trim()].filter(Boolean).join(' | '));
          e.code = err.code;
          reject(e);
          return;
        }
        resolve({ ok: true, stdout: String(stdout || ''), stderr: String(stderr || '') });
      }
    );
  });
}

export async function applyZipUpdate({
  zipBuffer,
  pluginDir,
  pluginDataDir = '',
  env = process.env,
  reinjectFn = null,
  fetchFn = typeof fetch === 'function' ? fetch : null,
} = {}) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-cs-zip-upd-'));
  try {
    const extractDir = path.join(tmpRoot, 'extracted');
    extractZipBufferSafe(zipBuffer, extractDir);
    const sourceRoot = findExtractedPluginRoot(extractDir);
    if (!sourceRoot) {
      throw new Error('ZIP archive missing valid plugin.json');
    }
    const { installRoot, isProtected } = getUpdatePathGuard(pluginDir, pluginDataDir);
    const plan = getArchiveCopyPlan(sourceRoot, installRoot, isProtected);
    applyArchiveCopyPlan(plan, path.join(tmpRoot, 'backup'));
    try { lifecycle.cleanupLegacyFlatRootFiles(installRoot); } catch {}
    try { cleanupLegacyExternalArtifacts({ env }); } catch {}

    let nextVersion = cdp.PLUGIN_VERSION;
    try {
      const pkg = cdp.parseJsonText(fs.readFileSync(path.join(installRoot, 'package.json'), 'utf8'));
      if (pkg?.version) nextVersion = String(pkg.version);
    } catch {}

    await triggerHostPluginReload({ env, fetchFn }).catch(() => null);
    let reinjectOk = null;
    if (typeof reinjectFn === 'function') {
      try {
        await reinjectFn();
        reinjectOk = true;
      } catch {
        reinjectOk = false;
      }
    }
    return {
      ok: true,
      version: nextVersion,
      filesCopied: plan.length,
      reinjectOk,
    };
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  }
}

export default {
  crc32,
  parseSemver,
  compareVersions,
  extractZipBufferSafe,
  findExtractedPluginRoot,
  getUpdatePathGuard,
  getArchiveCopyPlan,
  applyArchiveCopyPlan,
  cleanupLegacyExternalArtifacts,
  checkForUpdates,
  triggerHostPluginReload,
  runSubprocessReinject,
  applyZipUpdate,
};
