#!/usr/bin/env node
// Zero-dependency cross-platform CLI for Claude Studio (agy-claude-studio).
// Commands: install | uninstall | status | check-update | update
// Compliance: NEVER reads ~/.gemini/antigravity/daemon/*.json or imports ls-discovery.mjs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import {
  extractZipBufferSafe,
  findExtractedPluginRoot,
  getUpdatePathGuard,
  getArchiveCopyPlan,
  applyArchiveCopyPlan,
  cleanupLegacyExternalArtifacts,
  checkForUpdates,
  runSubprocessReinject,
} from '../src/updater.mjs';

const require = createRequire(import.meta.url);
const cdp = require('../src/cdp.js');
const lifecycle = require('../src/lifecycle.js');

export function resolveSystemPaths(env = process.env, homeDir = os.homedir()) {
  const testRoot = String(env?.AGY_CS_TEST_SYSTEM_ROOT || '').trim();
  const baseHome = testRoot ? path.resolve(testRoot) : homeDir;
  const geminiRoot = path.join(baseHome, '.gemini');
  return {
    homeDir: baseHome,
    geminiConfigPath: path.join(geminiRoot, 'config', 'config.json'),
    pluginsDir: path.join(geminiRoot, 'config', 'plugins'),
    installDir: path.join(geminiRoot, 'config', 'plugins', 'agy-claude-studio'),
    pluginDataDir: path.join(geminiRoot, 'antigravity', 'plugin_data', 'agy-claude-studio'),
    legacyStyleDataDir: path.join(geminiRoot, 'antigravity', 'plugin_data', 'agy-claude-style'),
  };
}

function readJsonSafe(filePath) {
  try {
    return cdp.parseJsonText(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath, obj) {
  cdp.atomicWriteFileSync(filePath, JSON.stringify(obj, null, 2) + '\n');
}

export function updateHostPluginRegistry(geminiConfigPath, enabled) {
  const current = readJsonSafe(geminiConfigPath) || {};
  if (!current.plugins || typeof current.plugins !== 'object') current.plugins = {};
  current.plugins['agy-claude-studio'] = {
    ...(current.plugins['agy-claude-studio'] || {}),
    enabled: Boolean(enabled),
  };
  if (enabled && current.plugins['agy-claude-style']) {
    current.plugins['agy-claude-style'] = {
      ...current.plugins['agy-claude-style'],
      enabled: false,
    };
  }
  writeJsonAtomic(geminiConfigPath, current);
  return current;
}

export function migrateLegacyUserConfig({ pluginDataDir, legacyStyleDataDir, installDir }) {
  const targetConfig = path.join(pluginDataDir, 'config.json');
  if (fs.existsSync(targetConfig)) {
    const raw = readJsonSafe(targetConfig);
    if (raw) {
      const { config, migrated } = cdp.upgradePersistedConfig(raw);
      if (migrated) writeJsonAtomic(targetConfig, config);
      return { migrated, source: targetConfig };
    }
    return { migrated: false, source: targetConfig };
  }
  const candidates = [
    path.join(legacyStyleDataDir, 'config.json'),
    path.join(installDir, 'config.json'),
  ];
  for (const cand of candidates) {
    if (!fs.existsSync(cand)) continue;
    const raw = readJsonSafe(cand);
    if (!raw) continue;
    const { config } = cdp.upgradePersistedConfig(raw);
    writeJsonAtomic(targetConfig, config);
    return { migrated: true, source: cand };
  }
  return { migrated: false, source: '' };
}

export function getStatus({ env = process.env, installDirOverride = '' } = {}) {
  const paths = resolveSystemPaths(env);
  const installDir = installDirOverride ? path.resolve(installDirOverride) : paths.installDir;
  const manifest = readJsonSafe(path.join(installDir, 'plugin.json'));
  const hostCfg = readJsonSafe(paths.geminiConfigPath);
  const pluginEntry = hostCfg?.plugins?.['agy-claude-studio'] || null;
  const configExists = fs.existsSync(path.join(paths.pluginDataDir, 'config.json'));
  return {
    installed: Boolean(manifest),
    version: manifest?.version || null,
    enabled: pluginEntry ? pluginEntry.enabled !== false : false,
    installDir,
    pluginDataDir: paths.pluginDataDir,
    configExists,
    conflictStyleEnabled: hostCfg?.plugins?.['agy-claude-style']?.enabled === true,
  };
}

export async function runInstall({
  env = process.env,
  sourceDir = '',
  zipPath = '',
  installDirOverride = '',
  version = '',
  fetchFn = typeof fetch === 'function' ? fetch : null,
  reinject = false,
} = {}) {
  const paths = resolveSystemPaths(env);
  const installDir = installDirOverride ? path.resolve(installDirOverride) : paths.installDir;
  fs.mkdirSync(installDir, { recursive: true });
  fs.mkdirSync(paths.pluginDataDir, { recursive: true });

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-cs-cli-'));
  try {
    let payloadRoot = '';
    if (sourceDir) {
      payloadRoot = path.resolve(sourceDir);
    } else if (zipPath) {
      const buf = fs.readFileSync(path.resolve(zipPath));
      const extractDir = path.join(tmpRoot, 'extracted');
      extractZipBufferSafe(buf, extractDir);
      payloadRoot = findExtractedPluginRoot(extractDir);
      if (!payloadRoot) throw new Error('ZIP archive missing valid plugin.json');
    } else {
      const chk = await checkForUpdates({
        currentVersion: '0.0.0',
        receivePrerelease: Boolean(version && version.includes('-')),
        fetchFn,
      });
      const url = version
        ? `https://github.com/eosglyph/agy-claude-studio/releases/download/${version.startsWith('v') ? version : `v${version}`}/Claude-Studio-v${version.replace(/^v/i, '')}-plugin.zip`
        : chk.downloadUrl;
      if (!url || !fetchFn) throw new Error('Unable to resolve download URL');
      const res = await fetchFn(url, { redirect: 'follow' });
      if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const extractDir = path.join(tmpRoot, 'extracted');
      extractZipBufferSafe(buf, extractDir);
      payloadRoot = findExtractedPluginRoot(extractDir);
      if (!payloadRoot) throw new Error('Downloaded ZIP missing valid plugin.json');
    }

    const { installRoot, isProtected } = getUpdatePathGuard(installDir, paths.pluginDataDir);
    const plan = getArchiveCopyPlan(payloadRoot, installRoot, isProtected);
    applyArchiveCopyPlan(plan, path.join(tmpRoot, 'backup'));
    try { lifecycle.cleanupLegacyFlatRootFiles(installRoot); } catch {}
    const legacyCleanup = cleanupLegacyExternalArtifacts({ env });
    const migration = migrateLegacyUserConfig({
      pluginDataDir: paths.pluginDataDir,
      legacyStyleDataDir: paths.legacyStyleDataDir,
      installDir: installRoot,
    });
    updateHostPluginRegistry(paths.geminiConfigPath, true);

    if (reinject) {
      await runSubprocessReinject(installRoot).catch(() => null);
    }
    const manifest = readJsonSafe(path.join(installRoot, 'plugin.json'));
    return {
      ok: true,
      action: 'install',
      version: manifest?.version || cdp.PLUGIN_VERSION,
      installDir: installRoot,
      filesCopied: plan.length,
      migratedConfig: migration.migrated,
      legacyCleaned: legacyCleanup.removed.length,
    };
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  }
}

export function runUninstall({ env = process.env, installDirOverride = '' } = {}) {
  const paths = resolveSystemPaths(env);
  const installDir = installDirOverride ? path.resolve(installDirOverride) : paths.installDir;
  if (fs.existsSync(installDir)) {
    fs.rmSync(installDir, { recursive: true, force: true });
  }
  updateHostPluginRegistry(paths.geminiConfigPath, false);
  const legacyCleanup = cleanupLegacyExternalArtifacts({ env });
  return {
    ok: true,
    action: 'uninstall',
    installDir,
    preservedPluginData: paths.pluginDataDir,
    legacyCleaned: legacyCleanup.removed.length,
  };
}

export function parseCliArgs(argv) {
  const args = [...argv];
  const cmd = args[0] && !args[0].startsWith('-') ? args.shift() : 'status';
  const opts = {
    cmd,
    version: '',
    zip: '',
    sourceDir: '',
    dir: '',
    out: '',
    json: false,
    silent: false,
  };
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if ((a === '--version' || a === '-v') && args[i + 1]) opts.version = args[++i];
    else if ((a === '--zip' || a === '-ArchivePath') && args[i + 1]) opts.zip = args[++i];
    else if ((a === '--source-dir' || a === '-SourceDir') && args[i + 1]) opts.sourceDir = args[++i];
    else if ((a === '--dir' || a === '-InstallDir') && args[i + 1]) opts.dir = args[++i];
    else if (a === '--out' && args[i + 1]) opts.out = args[++i];
    else if (a === '--json') opts.json = true;
    else if (a === '--silent' || a === '-q') opts.silent = true;
  }
  return opts;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  let result;
  if (opts.cmd === 'status') {
    result = getStatus({ installDirOverride: opts.dir });
  } else if (opts.cmd === 'install') {
    result = await runInstall({
      sourceDir: opts.sourceDir,
      zipPath: opts.zip,
      installDirOverride: opts.dir,
      version: opts.version,
      reinject: !process.env.AGY_CS_TEST_SYSTEM_ROOT,
    });
  } else if (opts.cmd === 'uninstall') {
    result = runUninstall({ installDirOverride: opts.dir });
  } else if (opts.cmd === 'check-update') {
    const st = getStatus({ installDirOverride: opts.dir });
    const cfg = cdp.readConfig();
    result = await checkForUpdates({
      currentVersion: st.version || cdp.PLUGIN_VERSION,
      receivePrerelease: Boolean(cfg.receivePrerelease),
    });
  } else if (opts.cmd === 'update') {
    result = await runInstall({
      sourceDir: opts.sourceDir,
      zipPath: opts.zip,
      installDirOverride: opts.dir,
      version: opts.version,
      reinject: !process.env.AGY_CS_TEST_SYSTEM_ROOT,
    });
    result.action = 'update';
  } else {
    throw new Error(`Unknown command: ${opts.cmd}`);
  }

  if (opts.out) {
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    fs.writeFileSync(path.resolve(opts.out), JSON.stringify(result, null, 2) + '\n', 'utf8');
  }
  if (!opts.silent) {
    console.log(opts.json ? JSON.stringify(result, null, 2) : `[agy-claude-studio] ${opts.cmd}: ${JSON.stringify(result)}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(`[agy-claude-studio] Error: ${err?.message || err}`);
    process.exit(1);
  });
}
