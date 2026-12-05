// Local loopback-only HTTP 206 Range wallpaper streaming server for Claude Studio.
// Strictly binds 127.0.0.1:0 with per-session 128-bit random token verified via crypto.timingSafeEqual.
const fs = require('fs');
const http = require('http');
const path = require('path');
const crypto = require('crypto');

const SAFE_WP_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const MIME_BY_EXT = Object.freeze({
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
});

function timingSafeTokenEqual(provided, expected) {
  const a = Buffer.from(String(provided || ''), 'utf8');
  const b = Buffer.from(String(expected || ''), 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

function createWallpaperServer({ wallpaperDir } = {}) {
  if (!wallpaperDir) throw new Error('wallpaperDir is required');
  const resolvedDir = path.resolve(wallpaperDir);
  const token = crypto.randomBytes(16).toString('hex'); // 128-bit random token
  let server = null;
  let port = 0;

  const handler = (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain' });
      res.end('Method Not Allowed');
      return;
    }
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const parts = urlObj.pathname.split('/').filter(Boolean);
    // Expected: /ag-cs-wp/<token>/<file>
    if (parts.length !== 3 || parts[0] !== 'ag-cs-wp') {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const [, reqToken, rawFile] = parts;
    if (!timingSafeTokenEqual(reqToken, token)) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('Forbidden');
      return;
    }
    let fileName = '';
    try { fileName = decodeURIComponent(rawFile); } catch {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }
    const ext = path.extname(fileName).toLowerCase();
    if (!SAFE_WP_NAME_RE.test(fileName) || fileName.includes('..') || !MIME_BY_EXT[ext]) {
      res.writeHead(400);
      res.end('Invalid Filename');
      return;
    }
    const absPath = path.resolve(resolvedDir, fileName);
    if (!absPath.startsWith(resolvedDir + path.sep)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    let stat;
    try {
      stat = fs.statSync(absPath);
      if (!stat.isFile()) throw new Error('Not a file');
    } catch {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }

    const mime = MIME_BY_EXT[ext];
    const total = stat.size;
    const commonHeaders = {
      'Content-Type': mime,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, max-age=3600',
      'Access-Control-Allow-Origin': '*',
    };

    const rangeHeader = req.headers.range;
    if (rangeHeader) {
      const m = String(rangeHeader).match(/^bytes=(\d*)-(\d*)$/);
      if (!m) {
        res.writeHead(416, { 'Content-Range': `bytes */${total}` });
        res.end();
        return;
      }
      const start = m[1] === '' ? Math.max(0, total - Number(m[2])) : Number(m[1]);
      const end = m[2] === '' ? total - 1 : Math.min(total - 1, Number(m[2]));
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
        res.writeHead(416, { 'Content-Range': `bytes */${total}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        ...commonHeaders,
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Content-Length': end - start + 1,
      });
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(absPath, { start, end }).pipe(res);
      return;
    }

    res.writeHead(200, { ...commonHeaders, 'Content-Length': total });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(absPath).pipe(res);
  };

  async function start() {
    if (server && port) return getMeta();
    server = http.createServer(handler);
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        port = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });
    return getMeta();
  }

  function getMeta() {
    return {
      host: '127.0.0.1',
      port,
      token,
      baseUrl: port ? `http://127.0.0.1:${port}/ag-cs-wp/${token}` : '',
      wallpaperDir: resolvedDir,
    };
  }

  function stop() {
    return new Promise((resolve) => {
      if (!server) { resolve(); return; }
      const s = server;
      server = null;
      port = 0;
      s.close(() => resolve());
    });
  }

  return { start, stop, getMeta, token };
}

module.exports = {
  createWallpaperServer,
  timingSafeTokenEqual,
  SAFE_WP_NAME_RE,
  MIME_BY_EXT,
};
