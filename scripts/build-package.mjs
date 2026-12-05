#!/usr/bin/env node
// Pure-source plugin archive builder for Claude Studio (agy-claude-studio).
// Generates dist/Claude-Studio-v<version>-plugin.zip and dist/SHA256SUMS.txt with zero npm dependencies.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import {
  ROOT_DIR,
  cdp,
  normalizeVersion,
  getArtifactNames,
  collectPluginPayloadFiles,
  buildZip,
} from './build-common.mjs';

function syncVersionFiles(rootDir, version) {
  const clean = normalizeVersion(version);
  for (const rel of ['plugin.json', 'package.json']) {
    const abs = path.join(rootDir, rel);
    if (!fs.existsSync(abs)) continue;
    const raw = fs.readFileSync(abs, 'utf8');
    const json = JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (json.version !== clean) {
      json.version = clean;
      fs.writeFileSync(abs, JSON.stringify(json, null, 2) + '\n', 'utf8');
    }
  }
  const cdpPath = path.join(rootDir, 'src', 'cdp.js');
  if (fs.existsSync(cdpPath)) {
    const raw = fs.readFileSync(cdpPath, 'utf8');
    const next = raw.replace(/const PLUGIN_VERSION = '[^']+';/, `const PLUGIN_VERSION = '${clean}';`);
    if (next !== raw) fs.writeFileSync(cdpPath, next, 'utf8');
  }
}

export function buildPluginPackage({
  rootDir = ROOT_DIR,
  version = cdp.PLUGIN_VERSION,
  outDir = path.join(rootDir, 'dist'),
  outFile = '',
  syncVersion = false,
} = {}) {
  const cleanVer = normalizeVersion(version);
  if (syncVersion) syncVersionFiles(rootDir, cleanVer);
  const { pluginZip } = getArtifactNames(cleanVer);
  const targetDir = path.resolve(outDir);
  fs.mkdirSync(targetDir, { recursive: true });
  const zipPath = outFile ? path.resolve(outFile) : path.join(targetDir, pluginZip);
  fs.mkdirSync(path.dirname(zipPath), { recursive: true });

  const payload = collectPluginPayloadFiles(rootDir);
  const prefixed = payload.map((entry) => ({
    name: `agy-claude-studio/${entry.name}`,
    data: entry.data,
  }));
  const zipBuf = buildZip(prefixed);
  fs.writeFileSync(zipPath, zipBuf);

  const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex');
  const sumsPath = path.join(path.dirname(zipPath), 'SHA256SUMS.txt');
  fs.writeFileSync(sumsPath, `${sha256}  ${path.basename(zipPath)}\n`, 'utf8');

  return {
    version: cleanVer,
    zipPath,
    zipName: path.basename(zipPath),
    sumsPath,
    sha256,
    size: zipBuf.length,
    fileCount: prefixed.length,
  };
}

function parseArgs(argv) {
  const opts = { version: cdp.PLUGIN_VERSION, outDir: path.join(ROOT_DIR, 'dist'), outFile: '', syncVersion: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--version' && argv[i + 1]) opts.version = argv[++i];
    else if (a === '--out' && argv[i + 1]) opts.outFile = argv[++i];
    else if (a === '--out-dir' && argv[i + 1]) opts.outDir = argv[++i];
    else if (a === '--sync-version') opts.syncVersion = true;
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const res = buildPluginPackage(parseArgs(process.argv.slice(2)));
  console.log(`[build:package] ${res.zipName} (${res.fileCount} files, ${(res.size / 1024).toFixed(1)} KB)`);
  console.log(`[build:package] SHA256: ${res.sha256}`);
}
