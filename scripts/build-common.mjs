// Shared build helpers for Claude Studio (agy-claude-studio) cross-platform source plugin ZIP.
// Zero external npm dependencies: uses built-in Node zlib only.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const cdp = require(path.join(ROOT_DIR, 'src', 'cdp.js'));

// Single source of truth imported from cdp.js so build manifests & inject.js stay aligned.
const VALIDATORS = cdp.CONFIG_VALIDATORS;

function normalizeVersion(version = cdp.PLUGIN_VERSION) {
  const raw = String(version || cdp.PLUGIN_VERSION).trim().replace(/^v/i, '');
  return raw || cdp.PLUGIN_VERSION;
}

function getArtifactNames(version = cdp.PLUGIN_VERSION) {
  const cleanVersion = normalizeVersion(version);
  return {
    version: cleanVersion,
    pluginZip: `Claude-Studio-v${cleanVersion}-plugin.zip`,
  };
}

function createManifest(version = cdp.PLUGIN_VERSION) {
  return {
    version: normalizeVersion(version),
    styleId: cdp.STYLE_ID,
    settingBinding: cdp.SETTING_BINDING,
    parts: cdp.RUNTIME_PARTS,
    defaultConfig: cdp.DEFAULT_CONFIG,
    validators: VALIDATORS,
    removeExpression: cdp.REMOVE_EXPRESSION,
  };
}

function resolveActiveConfigFile(configPath) {
  if (configPath) return configPath;
  const localCfg = path.join(ROOT_DIR, 'config.json');
  return fs.existsSync(localCfg) ? localCfg : path.join(ROOT_DIR, 'config.example.json');
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

const PAYLOAD_EXACT_FILES = [
  'plugin.json',
  'package.json',
  'mcp_config.json',
  'hooks.json',
  'config.example.json',
  'i18n-compat.json',
  'install.ps1',
  'install.sh',
  'LICENSE',
  'README.md',
  'README.zh-CN.md',
  'CHANGELOG.md',
];

const PAYLOAD_SCRIPT_FILES = new Set([
  'cli.mjs',
  'build-common.mjs',
  'build-package.mjs',
  'build-locale-packs.mjs',
  'fetch-agy-changelog.mjs',
  'notify-stop.mjs',
  'WindowsFileAction.cs',
]);

const PAYLOAD_ASSET_FILES = new Set([
  'logo.svg',
  'clawd-banner.svg',
  'clawd-moods.svg',
  'git-branch.svg',
]);

const PAYLOAD_LOCALE_FILES = new Set([
  'manifest.json',
  'zh-CN.json',
]);

const SKIP_DIRS = new Set(['.git', 'dist', 'test', 'installer', 'node_modules']);

function collectDirRecursive(rootDir, relDir, entries, filterFn = null) {
  const absDir = path.join(rootDir, relDir);
  if (!fs.existsSync(absDir)) return;
  const items = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const item of items) {
    if (SKIP_DIRS.has(item.name)) continue;
    const relPath = `${relDir}/${item.name}`.replace(/\\/g, '/');
    const absPath = path.join(absDir, item.name);
    if (item.isDirectory()) {
      collectDirRecursive(rootDir, relPath, entries, filterFn);
    } else if (item.isFile()) {
      if (item.name === 'config.json' || item.name === 'notify.json') continue;
      if (filterFn && !filterFn(relPath, item.name)) continue;
      entries.push({ name: relPath, data: fs.readFileSync(absPath) });
    }
  }
}

function collectPluginPayloadFiles(rootDir = ROOT_DIR) {
  const entries = [];
  for (const rel of PAYLOAD_EXACT_FILES) {
    const abs = path.join(rootDir, rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      entries.push({ name: rel, data: fs.readFileSync(abs) });
    }
  }
  collectDirRecursive(rootDir, 'src', entries);
  collectDirRecursive(rootDir, 'sidecars/studio', entries);
  collectDirRecursive(rootDir, 'plugin', entries);
  collectDirRecursive(rootDir, 'skills', entries);
  collectDirRecursive(rootDir, 'scripts', entries, (relPath, fileName) => {
    if (relPath.startsWith('scripts/ops/')) return true;
    return relPath === `scripts/${fileName}` && PAYLOAD_SCRIPT_FILES.has(fileName);
  });
  collectDirRecursive(rootDir, 'assets', entries, (relPath, fileName) => {
    return relPath === `assets/${fileName}` && PAYLOAD_ASSET_FILES.has(fileName);
  });
  collectDirRecursive(rootDir, 'locales', entries, (relPath, fileName) => {
    return relPath === `locales/${fileName}` && PAYLOAD_LOCALE_FILES.has(fileName);
  });
  return entries;
}

// --- Pure Node ZIP builder (PKZIP Deflate, UTF-8 names) ---
function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const compBuf = zlib.deflateRawSync(rawBuf, { level: 9 });
    const crc = crc32(rawBuf);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(0, 10); // mod time
    local.writeUInt16LE(0x596f, 12); // mod date
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compBuf.length, 18);
    local.writeUInt32LE(rawBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    localParts.push(local, nameBuf, compBuf);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x596f, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compBuf.length, 20);
    central.writeUInt32LE(rawBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);

    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + compBuf.length;
  }

  const centralSize = centralParts.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

export {
  ROOT_DIR,
  cdp,
  VALIDATORS,
  normalizeVersion,
  getArtifactNames,
  createManifest,
  resolveActiveConfigFile,
  crc32,
  collectPluginPayloadFiles,
  buildZip,
};
