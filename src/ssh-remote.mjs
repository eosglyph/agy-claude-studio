// Read-only zero-remote-footprint SSH transcript stats (sshRemoteStats, default: false).
// Strictly validates sshHost against leading '-' flag injection and shell metacharacters.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { parseTranscriptJsonlText, pickLiteraryRuler } from './telemetry-db.mjs';

const SAFE_SSH_HOST_RE = /^[A-Za-z0-9._@:-]{1,120}$/;
const SHELL_META_RE = /[\s\r\n\0"'`$|&;<>()\\{}[\]*?!~]/;

export function validateSshHost(rawHost) {
  const host = String(rawHost || '').trim();
  if (!host) return { ok: false, error: 'SSH host is empty' };
  if (host.startsWith('-')) return { ok: false, error: 'SSH host cannot start with "-"' };
  if (SHELL_META_RE.test(host) || !SAFE_SSH_HOST_RE.test(host)) {
    return { ok: false, error: 'SSH host contains disallowed characters' };
  }
  return { ok: true, host };
}

export function listConfiguredSshHosts({
  sshConfigPath = path.join(os.homedir(), '.ssh', 'config'),
} = {}) {
  if (!fs.existsSync(sshConfigPath)) return [];
  const hosts = [];
  const seen = new Set();
  try {
    const raw = fs.readFileSync(sshConfigPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^\s*Host\s+(.+)$/i);
      if (!m) continue;
      for (const token of m[1].trim().split(/\s+/)) {
        if (!token || token.includes('*') || token.includes('?')) continue;
        const v = validateSshHost(token);
        if (v.ok && !seen.has(v.host)) {
          seen.add(v.host);
          hosts.push(v.host);
        }
      }
    }
  } catch {}
  return hosts;
}

export function fetchRemoteSshTranscriptStats(rawHost, {
  timeoutMs = 12000,
  execFileFn = execFile,
} = {}) {
  const valid = validateSshHost(rawHost);
  if (!valid.ok) {
    return Promise.resolve({ ok: false, error: valid.error });
  }
  // Read-only command: prints up to 256KB tail of local transcript.jsonl files on remote host without writing anything.
  const remoteCmd =
    'find "$HOME/.gemini/antigravity/brain" -maxdepth 4 -name transcript.jsonl -type f 2>/dev/null | head -n 40 | xargs -r tail -n 200 2>/dev/null';
  return new Promise((resolve) => {
    execFileFn(
      'ssh',
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6', '--', valid.host, remoteCmd],
      { timeout: timeoutMs, windowsHide: true, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          resolve({ ok: false, host: valid.host, error: String(stderr || err.message || err).trim() });
          return;
        }
        const parsed = parseTranscriptJsonlText(stdout);
        const totalInput = parsed.inputTokens + parsed.cacheReadTokens;
        resolve({
          ok: true,
          host: valid.host,
          turns: parsed.turns,
          inputTokens: parsed.inputTokens,
          outputTokens: parsed.outputTokens,
          cacheReadTokens: parsed.cacheReadTokens,
          cacheHitRate: totalInput > 0 ? Number(((parsed.cacheReadTokens / totalInput) * 100).toFixed(1)) : 0,
          ruler: pickLiteraryRuler(parsed.inputTokens + parsed.outputTokens),
        });
      }
    );
  });
}

export default {
  validateSshHost,
  listConfiguredSshHosts,
  fetchRemoteSshTranscriptStats,
};
