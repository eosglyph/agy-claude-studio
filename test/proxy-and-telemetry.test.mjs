import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  normalizeProxyUrl,
  normalizeBypassList,
  maskProxyUrl,
  buildProxyLaunchOptions,
  detectHostProxyRuntime,
} from '../src/proxy.mjs';
import { collectLocalTranscriptStats, parseTranscriptJsonlText } from '../src/telemetry-db.mjs';
import { validateSshHost } from '../src/ssh-remote.mjs';

test('proxy.mjs: strict URL validation, loopback NO_PROXY protection, GODEBUG=http2client=0 & coldStartMismatch', () => {
  assert.equal(normalizeProxyUrl('http://127.0.0.1:7890/'), 'http://127.0.0.1:7890');
  assert.throws(() => normalizeProxyUrl('ftp://127.0.0.1:21'), /Unsupported proxy protocol/);
  assert.throws(() => normalizeProxyUrl('http://127.0.0.1:7890 && calc'), /disallowed characters/);

  const bypass = normalizeBypassList('corp.internal');
  assert.ok(bypass.startsWith('localhost,127.0.0.1,::1,[::1]'));
  assert.ok(bypass.includes('corp.internal'));

  assert.equal(maskProxyUrl('http://user:pass@127.0.0.1:7890'), 'http://***@127.0.0.1:7890');

  const opts = buildProxyLaunchOptions({
    proxyEnabled: true,
    proxyUrl: 'http://127.0.0.1:7890',
    proxyBypass: 'example.local',
    proxyForceHttp1: true,
  });
  assert.equal(opts.enabled, true);
  assert.ok(opts.args.includes('--proxy-server=http://127.0.0.1:7890'));
  assert.equal(opts.env.GODEBUG, 'http2client=0');
  assert.equal(opts.env.NODE_USE_ENV_PROXY, '1');
  assert.ok(opts.env.NO_PROXY.includes('127.0.0.1'));
  assert.ok(opts.env.NO_PROXY.includes('localhost'));
  assert.ok(opts.env.NO_PROXY.includes('::1'));

  const rt = detectHostProxyRuntime({
    config: { proxyEnabled: true, proxyUrl: 'http://127.0.0.1:7890', proxyForceHttp1: true },
    hostCommandLine: 'Antigravity.exe --remote-debugging-port=0',
    env: { NO_PROXY: 'localhost,127.0.0.1,::1' },
  });
  assert.equal(rt.coldStartMismatch, true);
  assert.equal(rt.hasLoopbackBypass, true);
});

test('telemetry-db.mjs: read-only local transcript.jsonl parsing & literary ruler', () => {
  const tmpBrain = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-cs-brain-'));
  try {
    const logDir = path.join(tmpBrain, 'session-1', '.system_generated', 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(
      path.join(logDir, 'transcript.jsonl'),
      [
        JSON.stringify({ timestamp: '2026-12-01T10:00:00Z', usage: { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 3000 } }),
        JSON.stringify({ timestamp: '2026-12-01T10:05:00Z', usage: { inputTokens: 2000, outputTokens: 1000, cacheReadTokens: 1000 } }),
      ].join('\n'),
      'utf8'
    );
    const stats = collectLocalTranscriptStats({ brainDir: tmpBrain });
    assert.equal(stats.ok, true);
    assert.equal(stats.sessions, 1);
    assert.equal(stats.turns, 2);
    assert.equal(stats.inputTokens, 3000);
    assert.equal(stats.outputTokens, 1500);
    assert.equal(stats.cacheReadTokens, 4000);
    assert.ok(stats.cacheHitRate > 50);
    assert.ok(stats.ruler.name);
  } finally {
    fs.rmSync(tmpBrain, { recursive: true, force: true });
  }

  const parsed = parseTranscriptJsonlText('not json\n{"usage":{"prompt_tokens":10,"completion_tokens":5}}');
  assert.equal(parsed.inputTokens, 10);
  assert.equal(parsed.outputTokens, 5);
});

test('ssh-remote.mjs: validateSshHost blocks flag injection & shell metacharacters', () => {
  assert.equal(validateSshHost('dev-box.internal').ok, true);
  assert.equal(validateSshHost('ubuntu@10.0.0.5').ok, true);
  assert.equal(validateSshHost('-oProxyCommand=calc').ok, false);
  assert.equal(validateSshHost('host;rm -rf /').ok, false);
  assert.equal(validateSshHost('host$(whoami)').ok, false);
  assert.equal(validateSshHost('').ok, false);
});
