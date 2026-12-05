import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  validateWallpaperMagicBytes,
  uploadWallpaperChunk,
  listWallpapers,
  deleteWallpaper,
} from '../src/wallpaper-store.mjs';

const require = createRequire(import.meta.url);
const themeEngine = require('../src/features/theme-engine.js');
const { createWallpaperServer, timingSafeTokenEqual } = require('../src/wallpaper-server.js');
const cdp = require('../src/cdp.js');

test('theme-engine: 16 explicit presets resolve dark/light deterministically & block CSS injection', () => {
  assert.equal(themeEngine.resolveEffectiveDark({ palette: 'nord' }, true), false);
  assert.equal(themeEngine.resolveEffectiveDark({ palette: 'nord-dark' }, false), true);
  assert.equal(themeEngine.resolveEffectiveDark({ palette: 'catppuccin' }, true), false);
  assert.equal(themeEngine.resolveEffectiveDark({ palette: 'tokyo-dark' }, false), true);
  assert.equal(themeEngine.resolveEffectiveDark({ palette: 'dracula-dark' }, false), true);
  assert.equal(themeEngine.resolveEffectiveDark({ palette: 'emerald' }, true), false);
  assert.equal(themeEngine.resolveEffectiveDark({ palette: 'host' }, true), true);
  assert.equal(themeEngine.resolveEffectiveDark({ palette: 'host' }, false), false);

  // Custom theme auto luminance threshold < 0.42
  assert.equal(themeEngine.resolveEffectiveDark({ palette: 'custom', customTheme: { mode: 'auto', canvas: '#111111' } }, false), true);
  assert.equal(themeEngine.resolveEffectiveDark({ palette: 'custom', customTheme: { mode: 'auto', canvas: '#f5f5f5' } }, true), false);

  // Strict #RRGGBB validation blocks CSS injection payloads
  assert.equal(cdp.validateCustomTheme({ accent: '#d97757', canvas: '#1b1918' }), true);
  assert.equal(cdp.validateCustomTheme({ accent: '#d97757; } body { background: url(evil) }' }), false);
  const sanitized = cdp.sanitizeCustomTheme({
    accent: '#aabbcc',
    canvas: 'red; behavior:url(x)',
  });
  assert.equal(sanitized.accent, '#aabbcc');
  assert.equal('canvas' in sanitized, false);
});

test('wallpaper-store: Magic Bytes validation, 512KB chunk upload, and deletion', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-cs-wp-'));
  try {
    const validPng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ]);
    assert.equal(validateWallpaperMagicBytes('.png', validPng), true);
    assert.equal(validateWallpaperMagicBytes('.mp4', validPng), false);

    // Reject forged PNG (HTML text disguised as .png)
    assert.throws(
      () => uploadWallpaperChunk({
        dir: tmpDir,
        fileName: 'evil.png',
        offset: 0,
        totalSize: 32,
        chunkBase64: Buffer.from('<script>alert(1)</script>').toString('base64'),
        done: true,
      }),
      /Magic Bytes/
    );

    // Valid chunked PNG upload
    const up = uploadWallpaperChunk({
      dir: tmpDir,
      fileName: 'hero.png',
      offset: 0,
      totalSize: validPng.length,
      chunkBase64: validPng.toString('base64'),
      done: true,
    });
    assert.equal(up.ok, true);
    assert.equal(up.done, true);
    assert.equal(listWallpapers(tmpDir).length, 1);

    deleteWallpaper('hero.png', tmpDir);
    assert.equal(listWallpapers(tmpDir).length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('wallpaper-server: 127.0.0.1:0 loopback bind, 128-bit token auth, HTTP 206 Partial Content', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-cs-wp-srv-'));
  const sample = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]),
    Buffer.alloc(2048, 0x41),
  ]);
  fs.writeFileSync(path.join(tmpDir, 'loop.mp4'), sample);
  const srv = createWallpaperServer({ wallpaperDir: tmpDir });
  try {
    const meta = await srv.start();
    assert.equal(meta.host, '127.0.0.1');
    assert.equal(meta.token.length, 32); // 128-bit hex
    assert.equal(timingSafeTokenEqual(meta.token, meta.token), true);
    assert.equal(timingSafeTokenEqual('deadbeef', meta.token), false);

    // Wrong token -> 403
    const badRes = await fetch(`http://127.0.0.1:${meta.port}/ag-cs-wp/00000000000000000000000000000000/loop.mp4`);
    assert.equal(badRes.status, 403);

    // Valid token with Range -> 206 Partial Content
    const rangeRes = await fetch(`${meta.baseUrl}/loop.mp4`, {
      headers: { Range: 'bytes=0-15' },
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get('content-range'), `bytes 0-15/${sample.length}`);
    const body = Buffer.from(await rangeRes.arrayBuffer());
    assert.equal(body.length, 16);
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
