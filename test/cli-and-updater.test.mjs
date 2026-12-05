import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { buildZip, collectPluginPayloadFiles, getArtifactNames } from '../scripts/build-common.mjs';
import { buildPluginPackage } from '../scripts/build-package.mjs';
import {
  extractZipBufferSafe,
  checkForUpdates,
  cleanupLegacyExternalArtifacts,
  compareVersions,
} from '../src/updater.mjs';
import { runInstall, runUninstall, getStatus } from '../scripts/cli.mjs';

const require = createRequire(import.meta.url);
const cdp = require('../src/cdp.js');

test('configSchemaVersion v3: UTF-8 BOM, legacy migrations, hideOnClose/exitOnHostClose mutual exclusion, <2KB ceiling', () => {
  assert.equal(cdp.CURRENT_CONFIG_SCHEMA_VERSION, 3);
  assert.equal(cdp.PLUGIN_VERSION, '3.0.0');

  const bomParsed = cdp.parseJsonText('\uFEFF{"fileContextMenu":false,"ringMode":"both"}');
  const { config: migrated, migrated: didMigrate } = cdp.upgradePersistedConfig(bomParsed);
  assert.equal(didMigrate, true);
  assert.equal(migrated.configSchemaVersion, 3);
  assert.equal(migrated.fileLinkContextMenu, false);
  assert.equal(migrated.ringMode, 'quota');

  const bothTrue = cdp.sanitizeConfig({ hideOnClose: true, exitOnHostClose: true });
  assert.equal(bothTrue.hideOnClose, false);
  assert.equal(bothTrue.exitOnHostClose, true);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-cs-cfg-'));
  try {
    const cfgPath = path.join(tmpDir, 'config.json');
    assert.equal(cdp.updateConfigSetting('hideOnClose', true, cfgPath), true);
    assert.equal(cdp.readConfig(cfgPath).hideOnClose, true);
    assert.equal(cdp.readConfig(cfgPath).exitOnHostClose, false);

    assert.equal(cdp.updateConfigSetting('exitOnHostClose', true, cfgPath), true);
    assert.equal(cdp.readConfig(cfgPath).exitOnHostClose, true);
    assert.equal(cdp.readConfig(cfgPath).hideOnClose, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const serializedBytes = Buffer.byteLength(JSON.stringify(cdp.DEFAULT_CONFIG), 'utf8');
  assert.ok(serializedBytes < 2048, `Expected default config < 2048 bytes, got ${serializedBytes}`);

  const masked = cdp.sanitizeConfigForPage({
    ...cdp.DEFAULT_CONFIG,
    proxyUrl: 'http://alice:secret@127.0.0.1:7890',
  });
  assert.equal(masked.proxyUrl, 'http://***@127.0.0.1:7890');
});

test('PKZIP extractZipBufferSafe verifies CRC32 and blocks Zip-Slip traversal', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-cs-zip-'));
  try {
    const validZip = buildZip([{ name: 'agy-claude-studio/hello.txt', data: 'hello world' }]);
    const outDir = path.join(tmpDir, 'ok');
    const res = extractZipBufferSafe(validZip, outDir);
    assert.equal(res.files.length, 1);
    assert.equal(fs.readFileSync(path.join(outDir, 'agy-claude-studio', 'hello.txt'), 'utf8'), 'hello world');

    // Tamper CRC32 byte in Central Directory
    const tampered = Buffer.from(validZip);
    const cdIdx = tampered.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    tampered[cdIdx + 16] ^= 0xff;
    assert.throws(() => extractZipBufferSafe(tampered, path.join(tmpDir, 'bad-crc')), /CRC32 mismatch/);

    // Zip-Slip path traversal
    const slipZip = buildZip([{ name: '../../evil.txt', data: 'pwn' }]);
    assert.throws(() => extractZipBufferSafe(slipZip, path.join(tmpDir, 'slip')), /Zip-Slip/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('build-package & CLI sandbox install/status/uninstall with legacy cleanup', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-cs-cli-box-'));
  try {
    const names = getArtifactNames('3.0.0');
    assert.equal(names.pluginZip, 'Claude-Studio-v3.0.0-plugin.zip');
    assert.equal('windowsInstaller' in names, false);

    const payload = collectPluginPayloadFiles();
    assert.ok(payload.some((e) => e.name === 'plugin.json'));
    assert.ok(payload.some((e) => e.name === 'src/updater.mjs'));
    assert.ok(!payload.some((e) => e.name.startsWith('installer/')));

    const pkgOut = buildPluginPackage({ outDir: path.join(tmpRoot, 'dist') });
    assert.ok(fs.existsSync(pkgOut.zipPath));
    assert.ok(fs.existsSync(pkgOut.sumsPath));

    // Seed fake legacy exe & conflicting agy-claude-style plugin
    const fakeLegacyDir = path.join(tmpRoot, 'AppData', 'Local', 'AgyClaudeStudio');
    fs.mkdirSync(fakeLegacyDir, { recursive: true });
    fs.writeFileSync(path.join(fakeLegacyDir, 'Claude-Studio-uninstaller.exe'), 'fake');

    const env = { ...process.env, AGY_CS_TEST_SYSTEM_ROOT: tmpRoot };
    const installRes = await runInstall({ env, zipPath: pkgOut.zipPath, reinject: false });
    assert.equal(installRes.ok, true);
    assert.equal(installRes.version, '3.0.0');

    const st = getStatus({ env });
    assert.equal(st.installed, true);
    assert.equal(st.enabled, true);

    const cleanupRes = cleanupLegacyExternalArtifacts({ platform: 'win32', env });
    assert.equal(cleanupRes.ok, true);
    assert.equal(fs.existsSync(path.join(fakeLegacyDir, 'Claude-Studio-uninstaller.exe')), false);

    const unRes = runUninstall({ env });
    assert.equal(unRes.ok, true);
    assert.equal(getStatus({ env }).installed, false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('updater hedged check & semver comparison', async () => {
  assert.equal(compareVersions('3.1.0', '3.0.0'), 1);
  assert.equal(compareVersions('3.0.0-beta.1', '3.0.0'), -1);

  const mockFetch = async () => ({
    ok: true,
    json: async () => ({
      tag_name: 'v3.1.0',
      assets: [{ name: 'Claude-Studio-v3.1.0-plugin.zip', browser_download_url: 'https://example.invalid/zip' }],
    }),
  });
  const chk = await checkForUpdates({ currentVersion: '3.0.0', fetchFn: mockFetch, timeoutMs: 2000, headStartMs: 50 });
  assert.equal(chk.ok, true);
  assert.equal(chk.hasUpdate, true);
  assert.equal(chk.latestVersion, '3.1.0');
});
