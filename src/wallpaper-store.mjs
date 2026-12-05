// Local dynamic wallpaper store with extension + 64-byte Magic Bytes double validation.
// Fixed directory: ~/.gemini/antigravity/plugin_data/agy-claude-studio/wallpapers/ (preserved across updates/uninstalls).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MAX_WALLPAPER_BYTES = 128 * 1024 * 1024; // 128MB
export const WALLPAPER_CHUNK_BYTES = 512 * 1024; // 512KB
export const STALE_PART_MAX_AGE_MS = 30 * 60 * 1000; // 30 minutes
export const SAFE_WP_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;

export const ALLOWED_WP_EXT_MIMES = Object.freeze({
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
});

export function getDefaultWallpaperDir(pluginDataDir = '') {
  const base = pluginDataDir || path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-claude-studio');
  return path.join(path.resolve(base), 'wallpapers');
}

export function isSafeWallpaperName(name) {
  const s = String(name || '').trim();
  if (!SAFE_WP_FILENAME_RE.test(s) || s.includes('..')) return false;
  const ext = path.extname(s).toLowerCase();
  return Object.prototype.hasOwnProperty.call(ALLOWED_WP_EXT_MIMES, ext);
}

/**
 * Validate 64-byte file header Magic Bytes against claimed extension.
 */
export function validateWallpaperMagicBytes(ext, headerBuf) {
  const e = String(ext || '').toLowerCase();
  const buf = Buffer.isBuffer(headerBuf) ? headerBuf : Buffer.from(headerBuf || []);
  if (buf.length < 12) return false;
  if (e === '.png') {
    const pngSig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    return pngSig.every((b, i) => buf[i] === b);
  }
  if (e === '.jpg' || e === '.jpeg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (e === '.gif') {
    const sig = buf.subarray(0, 6).toString('ascii');
    return sig === 'GIF87a' || sig === 'GIF89a';
  }
  if (e === '.webp') {
    return buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
  }
  if (e === '.webm') {
    return buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
  }
  if (e === '.mp4') {
    // ISO Base Media File Format: bytes 4..7 == 'ftyp'
    return buf.subarray(4, 8).toString('ascii') === 'ftyp';
  }
  return false;
}

export function cleanupStalePartFiles(dir, nowMs = Date.now()) {
  if (!fs.existsSync(dir)) return 0;
  let removed = 0;
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.part')) continue;
    const abs = path.join(dir, name);
    try {
      const st = fs.statSync(abs);
      if (nowMs - st.mtimeMs > STALE_PART_MAX_AGE_MS) {
        fs.unlinkSync(abs);
        removed += 1;
      }
    } catch {}
  }
  return removed;
}

export function listWallpapers(dir = getDefaultWallpaperDir()) {
  if (!fs.existsSync(dir)) return [];
  cleanupStalePartFiles(dir);
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    if (!isSafeWallpaperName(name)) continue;
    const abs = path.join(dir, name);
    try {
      const st = fs.statSync(abs);
      if (!st.isFile() || st.size <= 0 || st.size > MAX_WALLPAPER_BYTES) continue;
      const ext = path.extname(name).toLowerCase();
      out.push({
        name,
        mime: ALLOWED_WP_EXT_MIMES[ext],
        kind: ALLOWED_WP_EXT_MIMES[ext].startsWith('video/') ? 'video' : 'image',
        size: st.size,
        mtimeMs: st.mtimeMs,
      });
    } catch {}
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

export function uploadWallpaperChunk({
  dir = getDefaultWallpaperDir(),
  fileName,
  offset = 0,
  totalSize = 0,
  chunkBase64 = '',
  done = false,
} = {}) {
  const safeName = String(fileName || '').trim();
  if (!isSafeWallpaperName(safeName)) {
    throw new Error('Invalid wallpaper filename or disallowed extension');
  }
  if (!Number.isInteger(offset) || offset < 0) throw new Error('Invalid chunk offset');
  if (totalSize > MAX_WALLPAPER_BYTES) {
    throw new Error(`Wallpaper exceeds ${Math.round(MAX_WALLPAPER_BYTES / (1024 * 1024))}MB limit`);
  }
  fs.mkdirSync(dir, { recursive: true });
  cleanupStalePartFiles(dir);

  const partPath = path.join(dir, `${safeName}.part`);
  const finalPath = path.join(dir, safeName);
  const chunk = Buffer.from(String(chunkBase64 || ''), 'base64');
  if (chunk.length > WALLPAPER_CHUNK_BYTES * 2) {
    throw new Error('Chunk exceeds maximum chunk size');
  }
  if (offset + chunk.length > MAX_WALLPAPER_BYTES) {
    throw new Error('Wallpaper exceeds 128MB limit');
  }

  if (offset === 0) {
    const ext = path.extname(safeName).toLowerCase();
    if (!validateWallpaperMagicBytes(ext, chunk.subarray(0, 64))) {
      try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch {}
      throw new Error(`Wallpaper Magic Bytes mismatch for extension ${ext}`);
    }
    fs.writeFileSync(partPath, chunk);
  } else {
    if (!fs.existsSync(partPath)) throw new Error('Missing upload .part file for continuation');
    const st = fs.statSync(partPath);
    if (st.size !== offset) throw new Error(`Chunk offset mismatch: expected ${st.size}, got ${offset}`);
    fs.appendFileSync(partPath, chunk);
  }

  if (done) {
    const st = fs.statSync(partPath);
    if (st.size > MAX_WALLPAPER_BYTES) {
      fs.unlinkSync(partPath);
      throw new Error('Wallpaper exceeds 128MB limit');
    }
    const fd = fs.openSync(partPath, 'r');
    const hdr = Buffer.alloc(64);
    try { fs.readSync(fd, hdr, 0, 64, 0); } finally { fs.closeSync(fd); }
    const ext = path.extname(safeName).toLowerCase();
    if (!validateWallpaperMagicBytes(ext, hdr)) {
      fs.unlinkSync(partPath);
      throw new Error('Wallpaper final Magic Bytes validation failed');
    }
    fs.renameSync(partPath, finalPath);
    return { ok: true, done: true, name: safeName, size: st.size, mime: ALLOWED_WP_EXT_MIMES[ext] };
  }
  return { ok: true, done: false, name: safeName, received: offset + chunk.length };
}

export function importWallpaperFromPath({
  dir = getDefaultWallpaperDir(),
  sourcePath,
  targetName = '',
} = {}) {
  const raw = String(sourcePath || '').trim();
  if (!raw || !path.isAbsolute(raw) || /^\\\\/.test(raw) || /^\/\//.test(raw)) {
    throw new Error('Source must be a local absolute path (UNC paths blocked)');
  }
  const st = fs.statSync(raw);
  if (!st.isFile() || st.size <= 0) throw new Error('Source path is not a valid file');
  if (st.size > MAX_WALLPAPER_BYTES) throw new Error('Wallpaper exceeds 128MB limit');

  const rawBase = targetName || path.basename(raw);
  const ext = path.extname(rawBase).toLowerCase();
  const safeBase = rawBase.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[^A-Za-z0-9]+/, 'wp_').slice(0, 120);
  if (!isSafeWallpaperName(safeBase)) throw new Error(`Disallowed wallpaper extension: ${ext}`);

  const fd = fs.openSync(raw, 'r');
  const hdr = Buffer.alloc(64);
  try { fs.readSync(fd, hdr, 0, 64, 0); } finally { fs.closeSync(fd); }
  if (!validateWallpaperMagicBytes(ext, hdr)) {
    throw new Error(`Wallpaper Magic Bytes mismatch for extension ${ext}`);
  }

  fs.mkdirSync(dir, { recursive: true });
  const dst = path.join(dir, safeBase);
  fs.copyFileSync(raw, dst);
  return { ok: true, name: safeBase, size: st.size, mime: ALLOWED_WP_EXT_MIMES[ext] };
}

export function deleteWallpaper(fileName, dir = getDefaultWallpaperDir()) {
  const safeName = String(fileName || '').trim();
  if (!isSafeWallpaperName(safeName)) throw new Error('Invalid wallpaper filename');
  const abs = path.join(dir, safeName);
  if (fs.existsSync(abs)) fs.unlinkSync(abs);
  return { ok: true, deleted: safeName };
}

export function readWallpaperChunk(fileName, offset = 0, length = WALLPAPER_CHUNK_BYTES, dir = getDefaultWallpaperDir()) {
  const safeName = String(fileName || '').trim();
  if (!isSafeWallpaperName(safeName)) throw new Error('Invalid wallpaper filename');
  const abs = path.join(dir, safeName);
  const st = fs.statSync(abs);
  const start = Math.max(0, Math.min(st.size, Number(offset) || 0));
  const len = Math.max(0, Math.min(WALLPAPER_CHUNK_BYTES, Number(length) || WALLPAPER_CHUNK_BYTES, st.size - start));
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(abs, 'r');
  try {
    if (len > 0) fs.readSync(fd, buf, 0, len, start);
  } finally {
    fs.closeSync(fd);
  }
  const ext = path.extname(safeName).toLowerCase();
  return {
    ok: true,
    name: safeName,
    mime: ALLOWED_WP_EXT_MIMES[ext],
    offset: start,
    totalSize: st.size,
    eof: start + len >= st.size,
    dataBase64: buf.toString('base64'),
  };
}

export default {
  MAX_WALLPAPER_BYTES,
  WALLPAPER_CHUNK_BYTES,
  STALE_PART_MAX_AGE_MS,
  SAFE_WP_FILENAME_RE,
  ALLOWED_WP_EXT_MIMES,
  getDefaultWallpaperDir,
  isSafeWallpaperName,
  validateWallpaperMagicBytes,
  cleanupStalePartFiles,
  listWallpapers,
  uploadWallpaperChunk,
  importWallpaperFromPath,
  deleteWallpaper,
  readWallpaperChunk,
};
