// Non-TUN standalone proxy module for Claude Studio (agy-claude-studio).
// Ensures loopback bypass (localhost,127.0.0.1,::1,[::1]) is ALWAYS preserved to prevent sidecar white screen / HTTP 500.
import net from 'node:net';

export const REQUIRED_LOOPBACK_BYPASS = Object.freeze(['localhost', '127.0.0.1', '::1', '[::1]']);
const ALLOWED_PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks5:', 'socks5h:']);
const UNSAFE_PROXY_CHARS_RE = /[\s\r\n\0"'`$|&;<>]/;

export function normalizeProxyUrl(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return '';
  if (s.length > 256 || UNSAFE_PROXY_CHARS_RE.test(s)) {
    throw new Error('Invalid proxy URL: contains whitespace or disallowed characters');
  }
  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    throw new Error('Invalid proxy URL format');
  }
  if (!ALLOWED_PROXY_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
    throw new Error(`Unsupported proxy protocol: ${parsed.protocol}`);
  }
  if (!parsed.hostname) {
    throw new Error('Proxy URL missing hostname');
  }
  return parsed.toString().replace(/\/$/, '');
}

export function normalizeBypassList(raw) {
  const input = typeof raw === 'string' ? raw : '';
  if (UNSAFE_PROXY_CHARS_RE.test(input.replace(/ /g, ''))) {
    return REQUIRED_LOOPBACK_BYPASS.join(',');
  }
  const seen = new Set();
  const out = [];
  for (const h of REQUIRED_LOOPBACK_BYPASS) {
    seen.add(h.toLowerCase());
    out.push(h);
  }
  for (const part of input.split(/[;,]+/)) {
    const clean = part.trim();
    if (!clean || clean.length > 128) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out.join(',');
}

export function maskProxyUrl(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.username || u.password) {
      return `${u.protocol}//***@${u.host}`;
    }
    return `${u.protocol}//${u.host}`;
  } catch {
    return s.replace(/\/\/[^/@\s]+@/, '//***@');
  }
}

export function buildProxyLaunchOptions(config = {}) {
  if (!config || config.proxyEnabled !== true || !config.proxyUrl) {
    return {
      enabled: false,
      args: [],
      env: {
        NO_PROXY: REQUIRED_LOOPBACK_BYPASS.join(','),
        no_proxy: REQUIRED_LOOPBACK_BYPASS.join(','),
      },
      maskedUrl: '',
    };
  }
  const normalizedUrl = normalizeProxyUrl(config.proxyUrl);
  const bypassList = normalizeBypassList(config.proxyBypass || '');
  // Chromium --proxy-bypass-list uses semicolons; NO_PROXY uses commas.
  const chromiumBypass = bypassList.split(',').join(';');
  const args = [
    `--proxy-server=${normalizedUrl}`,
    `--proxy-bypass-list=${chromiumBypass}`,
  ];
  const env = {
    HTTP_PROXY: normalizedUrl,
    HTTPS_PROXY: normalizedUrl,
    ALL_PROXY: normalizedUrl,
    http_proxy: normalizedUrl,
    https_proxy: normalizedUrl,
    all_proxy: normalizedUrl,
    NO_PROXY: bypassList,
    no_proxy: bypassList,
    NODE_USE_ENV_PROXY: '1',
  };
  if (config.proxyForceHttp1 !== false) {
    env.GODEBUG = 'http2client=0';
  }
  return {
    enabled: true,
    url: normalizedUrl,
    maskedUrl: maskProxyUrl(normalizedUrl),
    bypassList,
    args,
    env,
  };
}

export function testProxyConnectivity(proxyUrl, { timeoutMs = 4000 } = {}) {
  return new Promise((resolve) => {
    let parsed;
    try {
      const norm = normalizeProxyUrl(proxyUrl);
      if (!norm) {
        resolve({ ok: false, error: 'Proxy URL is empty', latencyMs: 0 });
        return;
      }
      parsed = new URL(norm);
    } catch (err) {
      resolve({ ok: false, error: err.message, latencyMs: 0 });
      return;
    }
    const host = parsed.hostname.replace(/^\[|\]$/g, '');
    const defaultPort = parsed.protocol === 'https:' ? 443 : parsed.protocol.startsWith('socks5') ? 1080 : 8080;
    const port = Number(parsed.port) || defaultPort;
    const started = Date.now();
    const socket = net.createConnection({ host, port });
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.destroy(); } catch {}
      resolve(result);
    };
    const timer = setTimeout(() => {
      finish({ ok: false, host, port, latencyMs: Date.now() - started, error: 'Connection timed out' });
    }, timeoutMs);
    socket.once('connect', () => {
      finish({ ok: true, host, port, latencyMs: Date.now() - started, maskedUrl: maskProxyUrl(proxyUrl) });
    });
    socket.once('error', (err) => {
      finish({ ok: false, host, port, latencyMs: Date.now() - started, error: err?.message || String(err) });
    });
  });
}

export function detectHostProxyRuntime({
  config = {},
  hostCommandLine = '',
  env = process.env,
} = {}) {
  const configuredEnabled = Boolean(config.proxyEnabled && config.proxyUrl);
  const configuredUrl = configuredEnabled ? (() => {
    try { return normalizeProxyUrl(config.proxyUrl); } catch { return ''; }
  })() : '';

  const cmd = String(hostCommandLine || '');
  const m = cmd.match(/--proxy-server=(?:"([^"]+)"|'([^']+)'|(\S+))/i);
  const activeProxyArg = (m && (m[1] || m[2] || m[3])) || '';
  const activeEnvProxy = String(env.HTTPS_PROXY || env.HTTP_PROXY || env.ALL_PROXY || '').trim();
  const activeProxy = activeProxyArg || activeEnvProxy;
  const hasLoopbackBypass = REQUIRED_LOOPBACK_BYPASS.slice(0, 3).every((h) =>
    String(env.NO_PROXY || env.no_proxy || '').toLowerCase().includes(h)
  );
  const coldStartMismatch = Boolean(
    configuredEnabled &&
    configuredUrl &&
    (!activeProxy || activeProxy.replace(/\/$/, '') !== configuredUrl.replace(/\/$/, ''))
  );
  return {
    configuredEnabled,
    configuredUrl: maskProxyUrl(configuredUrl),
    activeProxy: maskProxyUrl(activeProxy),
    coldStartMismatch,
    hasLoopbackBypass,
    forceHttp1: Boolean(config.proxyForceHttp1 !== false),
    godebugActive: String(env.GODEBUG || '').includes('http2client=0'),
  };
}

export default {
  REQUIRED_LOOPBACK_BYPASS,
  normalizeProxyUrl,
  normalizeBypassList,
  maskProxyUrl,
  buildProxyLaunchOptions,
  testProxyConnectivity,
  detectHostProxyRuntime,
};
