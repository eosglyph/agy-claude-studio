import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { extname, join } from 'node:path';
import lifecycle from '../../../src/lifecycle.js';
import { cdp } from './shared.mjs';

const INDEX_TTL_MS = 3000;
const DETAIL_TTL_MS = 30_000;
const LIST_FAILURE_COOLDOWN_MS = 30_000;

function snapshotHostEnv(env) {
  return {
    ANTIGRAVITY_LS_ADDRESS: String(env?.ANTIGRAVITY_LS_ADDRESS || '').trim(),
    ANTIGRAVITY_CSRF_TOKEN: String(env?.ANTIGRAVITY_CSRF_TOKEN || '').trim(),
  };
}

// Each reader owns a bounded LRU per transport, including pending entries. Replacing
// an entry detaches the old promise: a late response cannot overwrite a new revision.
function createHostReadCache(limit) {
  const byFetch = new WeakMap();
  return function read({ env, fetchFn }, request, { version = '', ttlMs, usable, fresh = false }, load) {
    const addr = env?.ANTIGRAVITY_LS_ADDRESS;
    const csrf = env?.ANTIGRAVITY_CSRF_TOKEN;
    if (!addr || !csrf || typeof fetchFn !== 'function') return load();
    let cache = byFetch.get(fetchFn);
    if (!cache) {
      cache = new Map();
      byFetch.set(fetchFn, cache);
    }
    const key = JSON.stringify([addr, csrf, request]);
    const old = cache.get(key);
    if (!fresh && old?.version === version && (old.pending || Date.now() < old.expiresAt)) {
      cache.delete(key);
      cache.set(key, old);
      return old.pending || old.value;
    }

    const entry = { version };
    cache.delete(key);
    cache.set(key, entry);
    if (cache.size > limit) cache.delete(cache.keys().next().value);
    entry.pending = Promise.resolve().then(() => load(old?.value)).then((result) => {
      if (cache.get(key) === entry) {
        const resultTtlMs = typeof ttlMs === 'function' ? ttlMs(result) : ttlMs;
        if (resultTtlMs > 0 && usable(result)) {
          entry.value = result;
          entry.expiresAt = Date.now() + resultTtlMs;
          entry.pending = null;
        } else {
          cache.delete(key);
        }
      }
      return result;
    }).catch((err) => {
      if (cache.get(key) === entry) cache.delete(key);
      throw err;
    });
    return entry.pending;
  };
}

function summaryCachePolicy(summary) {
  const { stepCount, lastModifiedTime, status } = summary || {};
  const modified = lastModifiedTime?.seconds != null
    ? [lastModifiedTime.seconds, lastModifiedTime.nanos ?? 0] : lastModifiedTime;
  const fields = [stepCount, modified, status];
  const present = fields.filter((field) => field != null && field !== '').length;
  // Older hosts can omit revision fields. Probe more often for partial signatures,
  // and never retain a detail if there is no version information.
  return { version: JSON.stringify(fields), ttlMs: present === 0 ? 0 : present === 3 ? DETAIL_TTL_MS : INDEX_TTL_MS };
}

const readIndex = createHostReadCache(64);
const listFailuresByFetch = new WeakMap();
const LS = 'exa.language_server_pb.LanguageServerService';
const CONVERSATIONS = 'product.v1.ConversationService';

async function callHost(service, method, body, {
  env = process.env, fetchFn = globalThis.fetch, timeoutMs = 4000, fresh = false, respectFailureCooldown = false,
} = {}) {
  env = snapshotHostEnv(env);
  const { ANTIGRAVITY_LS_ADDRESS: addr, ANTIGRAVITY_CSRF_TOKEN: csrf } = env;
  if (!addr || !csrf || typeof fetchFn !== 'function') return { ok: false, reason: 'no_ls_env' };
  // Capture the wire body before scheduling a shared read. A caller reusing a
  // mutable request object must not change what is fetched under the cache key.
  let payload;
  try {
    payload = JSON.stringify(body || {});
  } catch (err) {
    return { ok: false, reason: err?.message || 'invalid_body' };
  }
  const request = async () => {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const origin = lifecycle.resolveLsOrigin(addr);
      if (!origin) return { ok: false, reason: 'invalid_ls_address' };
      // Never forward this host's CSRF token to a redirected endpoint. Use normal
      // TLS verification for authenticated RPCs, including HTTPS on localhost.
      const res = await fetchFn(`${origin}/${service}/${method}`, {
        redirect: 'error',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': csrf,
        },
        body: payload,
        signal: ctrl?.signal,
      });
      if (!res.ok) {
        res.body?.cancel?.().catch(() => {});
        return { ok: false, reason: `http_${res.status}` };
      }
      return { ok: true, data: await res.json() };
    } catch (err) {
      return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : err?.message || 'fetch_failed' };
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  const summaries = service === LS && method === 'GetAllCascadeTrajectories';
  const list = service === CONVERSATIONS && method === 'ListConversations';
  const load = list ? async () => {
    let failures = listFailuresByFetch.get(fetchFn);
    if (!failures) {
      failures = new Map();
      listFailuresByFetch.set(fetchFn, failures);
    }
    const key = JSON.stringify([addr, csrf, payload]);
    const failure = failures.get(key);
    if ((!fresh || respectFailureCooldown) && failure && Date.now() < failure.retryAt) {
      return { ok: false, reason: failure.reason };
    }

    const result = await request();
    if (result.ok) {
      // A concurrent failure can be newer than this successful request.
      if (failures.get(key) === failure) failures.delete(key);
    } else {
      failures.delete(key);
      failures.set(key, { reason: result.reason, retryAt: Date.now() + LIST_FAILURE_COOLDOWN_MS });
      if (failures.size > 64) failures.delete(failures.keys().next().value);
    }
    return result;
  } : request;
  if (!summaries && !list) return load();
  return readIndex({ env, fetchFn }, [service, method, payload], {
    ttlMs: INDEX_TTL_MS,
    fresh,
    usable: ({ ok, data }) => {
      if (list) return ok && Array.isArray(data?.conversations) && data.conversations.length > 0;
      const index = data?.trajectorySummaries;
      return ok && index && typeof index === 'object' && !Array.isArray(index) && Object.keys(index).length > 0;
    },
  }, load);
}

function callLanguageServer(method, body, options) {
  return callHost(LS, method, body, options);
}

function callConversationService(method, body, options) {
  return callHost(CONVERSATIONS, method, body, options);
}

const SYSTEM_FONTS_TIMEOUT_MS = 4000;
const SYSTEM_FONTS_WIN_TIMEOUT_MS = 8000;
const SYSTEM_FONTS_FAILURE_COOLDOWN_MS = 30_000;
const SYSTEM_FONTS_MAX_BUFFER = 2 * 1024 * 1024;
const SYSTEM_FONTS_MAX_COUNT = 2000;
const FONT_FILE_EXTS = new Set(['.ttf', '.otf', '.ttc', '.dfont', '.woff2']);
const SIDECAR_SECRET_ENV_KEYS = ['ANTIGRAVITY_SIDECAR_UI_TOKEN', 'ANTIGRAVITY_CSRF_TOKEN'];

const WIN_DOTNET_FONTS_PS =
  '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ' +
  'Add-Type -AssemblyName System.Drawing; ' +
  '$fc=New-Object System.Drawing.Text.InstalledFontCollection; ' +
  'foreach($f in $fc.Families){ $f.Name; $en=$f.GetName(1033); if($en -and $en -ne $f.Name){ $en } }';

const WIN_REGISTRY_FONTS_PS =
  '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ' +
  "foreach($p in 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts','HKCU:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts'){ " +
  "if(Test-Path $p){ (Get-ItemProperty $p).PSObject.Properties | Where-Object { $_.Name -notlike 'PS*' } | ForEach-Object { $_.Name } } }";

function buildSanitizedFontChildEnv(baseEnv = process.env) {
  const env = { ...(baseEnv || {}) };
  for (const key of SIDECAR_SECRET_ENV_KEYS) delete env[key];
  return env;
}

function execFileText(file, args, { execFileFn = execFile, timeoutMs = SYSTEM_FONTS_TIMEOUT_MS, env = process.env } = {}) {
  return new Promise((resolve, reject) => {
    try {
      execFileFn(
        file,
        args,
        {
          encoding: 'utf8',
          timeout: timeoutMs,
          maxBuffer: SYSTEM_FONTS_MAX_BUFFER,
          windowsHide: true,
          env: buildSanitizedFontChildEnv(env),
        },
        (err, stdout) => {
          if (err) reject(err);
          else resolve(String(stdout || ''));
        }
      );
    } catch (err) {
      reject(err);
    }
  });
}

function parseFcListFamilies(stdout) {
  const out = [];
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    for (const part of line.split(/(?<!\\),/)) {
      const cleaned = part.replace(/\\,/g, ',').trim();
      if (cleaned) out.push(cleaned);
    }
  }
  return out;
}

function parseWindowsRegistryFontNames(stdout) {
  const out = [];
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    line = line.replace(/\s*\((?:TrueType|OpenType|All res|VGA res|8514a res|Type 1)\)\s*$/i, '').trim();
    if (!line) continue;
    for (const part of line.split(/\s+&\s+/)) {
      const cleaned = part
        .replace(/\s+(?:Regular|Bold|Italic|Bold Italic|Light|Medium|SemiBold|Semibold|ExtraLight|ExtraBold|Black|Thin|Heavy|Oblique)$/i, '')
        .trim();
      if (cleaned) out.push(cleaned);
    }
  }
  return out;
}

function extractFontNamesFromFilenames(fileNames) {
  const out = [];
  if (!Array.isArray(fileNames)) return out;
  for (const rawName of fileNames) {
    const name = String(rawName || '').trim();
    if (!name) continue;
    const ext = extname(name).toLowerCase();
    if (!FONT_FILE_EXTS.has(ext)) continue;
    let stem = name.slice(0, name.length - ext.length).trim();
    stem = stem
      .replace(/[-_](?:Regular|BoldItalic|BoldOblique|SemiBoldItalic|ExtraBoldItalic|ExtraLightItalic|LightItalic|MediumItalic|ThinItalic|BlackItalic|HeavyItalic|Bold|Italic|Oblique|Medium|Light|SemiBold|Semibold|ExtraLight|ExtraBold|Thin|Black|Heavy|Book|Roman|Display|Text|UI)$/i, '')
      .replace(/[_]+/g, ' ')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/\s{2,}/g, ' ')
      .trim();
    if (stem) out.push(stem);
  }
  return out;
}

function normalizeSystemFontList(rawCandidates) {
  const seen = new Set();
  const out = [];
  if (!Array.isArray(rawCandidates)) return out;
  for (const item of rawCandidates) {
    const raw = typeof item === 'string' ? item.trim() : '';
    if (!raw) continue;
    for (const piece of raw.split(',')) {
      const clean = cdp.sanitizeFontFamily(piece);
      if (!clean || clean.includes(',')) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
      if (out.length >= SYSTEM_FONTS_MAX_COUNT) break;
    }
    if (out.length >= SYSTEM_FONTS_MAX_COUNT) break;
  }
  out.sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
  return out;
}

async function enumerateSystemFontsRaw({
  platform = process.platform,
  execFileFn = execFile,
  readdirFn = readdir,
  homeDir = homedir(),
  timeoutMs = undefined,
} = {}) {
  const effectiveTimeoutMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? timeoutMs
      : platform === 'win32'
      ? SYSTEM_FONTS_WIN_TIMEOUT_MS
      : SYSTEM_FONTS_TIMEOUT_MS;
  if (platform === 'win32') {
    try {
      const stdout = await execFileText(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', WIN_DOTNET_FONTS_PS],
        { execFileFn, timeoutMs: effectiveTimeoutMs }
      );
      const fonts = normalizeSystemFontList(String(stdout || '').split(/\r?\n/));
      if (fonts.length > 0) return { fonts, unavailable: false };
    } catch {}
    try {
      const stdout = await execFileText(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', WIN_REGISTRY_FONTS_PS],
        { execFileFn, timeoutMs: effectiveTimeoutMs }
      );
      const fonts = normalizeSystemFontList(parseWindowsRegistryFontNames(stdout));
      if (fonts.length > 0) return { fonts, unavailable: false };
    } catch {}
    return { fonts: [], unavailable: true };
  }

  if (platform === 'darwin') {
    try {
      const stdout = await execFileText('fc-list', [':', 'family'], { execFileFn, timeoutMs: effectiveTimeoutMs });
      const fonts = normalizeSystemFontList(parseFcListFamilies(stdout));
      if (fonts.length > 0) return { fonts, unavailable: false };
    } catch {}
    const dirs = ['/System/Library/Fonts', '/Library/Fonts'];
    if (homeDir) dirs.push(join(homeDir, 'Library', 'Fonts'));
    const collected = [];
    let anyReadable = false;
    for (const dir of dirs) {
      try {
        const entries = await readdirFn(dir);
        anyReadable = true;
        collected.push(...extractFontNamesFromFilenames(entries));
      } catch {}
    }
    const fonts = normalizeSystemFontList(collected);
    return { fonts, unavailable: !anyReadable && fonts.length === 0 };
  }

  try {
    const stdout = await execFileText('fc-list', [':', 'family'], { execFileFn, timeoutMs: effectiveTimeoutMs });
    const fonts = normalizeSystemFontList(parseFcListFamilies(stdout));
    return { fonts, unavailable: fonts.length === 0 };
  } catch {
    return { fonts: [], unavailable: true };
  }
}

const defaultSystemFontsCache = {
  fonts: null,
  unavailable: false,
  retryAt: 0,
  pending: null,
};

function clearSystemFontsCache() {
  defaultSystemFontsCache.fonts = null;
  defaultSystemFontsCache.unavailable = false;
  defaultSystemFontsCache.retryAt = 0;
  defaultSystemFontsCache.pending = null;
}

async function listSystemFontsApi({
  refresh = false,
  platform = process.platform,
  execFileFn = execFile,
  readdirFn = readdir,
  homeDir = homedir(),
  timeoutMs = undefined,
  cache = null,
  nowFn = Date.now,
  failureCooldownMs = SYSTEM_FONTS_FAILURE_COOLDOWN_MS,
} = {}) {
  const isDefaultRuntime =
    !cache &&
    platform === process.platform &&
    execFileFn === execFile &&
    readdirFn === readdir;
  const store = cache || (isDefaultRuntime ? defaultSystemFontsCache : null);

  if (store && !refresh && Array.isArray(store.fonts)) {
    const canReuse = !store.unavailable || nowFn() < (store.retryAt || 0);
    if (canReuse) {
      return { ok: true, fonts: store.fonts, cached: true, unavailable: store.unavailable };
    }
  }
  if (store && store.pending) {
    return store.pending;
  }

  const run = (async () => {
    try {
      const res = await enumerateSystemFontsRaw({ platform, execFileFn, readdirFn, homeDir, timeoutMs });
      const result = {
        ok: true,
        fonts: Array.isArray(res?.fonts) ? res.fonts : [],
        cached: false,
        unavailable: Boolean(res?.unavailable),
      };
      if (store) {
        store.fonts = result.fonts;
        store.unavailable = result.unavailable;
        store.retryAt = result.unavailable ? nowFn() + failureCooldownMs : 0;
      }
      return result;
    } catch {
      const fallback = { ok: true, fonts: [], cached: false, unavailable: true };
      if (store) {
        store.fonts = [];
        store.unavailable = true;
        store.retryAt = nowFn() + failureCooldownMs;
      }
      return fallback;
    } finally {
      if (store && store.pending === run) {
        store.pending = null;
      }
    }
  })();

  if (store) store.pending = run;
  return run;
}

export {
  callConversationService,
  callLanguageServer,
  clearSystemFontsCache,
  createHostReadCache,
  extractFontNamesFromFilenames,
  listSystemFontsApi,
  normalizeSystemFontList,
  parseFcListFamilies,
  parseWindowsRegistryFontNames,
  snapshotHostEnv,
  summaryCachePolicy,
};
