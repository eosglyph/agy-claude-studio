import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import cdp from '../../../src/cdp.js';
import lifecycle from '../../../src/lifecycle.js';
import core from '../../../src/smart-rename-core.js';
import notify from '../../../src/notify-core.js';
import { callConversationService, callLanguageServer } from './host-services.mjs';

const JOB_MS = 25_000;
const WINDOW = 96;
const MANUAL_FULL_LIMIT = 600;
const CREATE_INTENT_TTL_MS = 60_000;
const CREATE_INTENT_RE = /^creating-[0-9a-f]{32}-([0-9a-f-]{36})-(claude-studio-smart-rename-tmp-[0-9a-f-]{36})$/i;
const fail = reason => { throw new Error(reason); };
const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 32);
const workDir = dir => path.join(dir, 'smart-rename');
const intentDir = dir => path.join(workDir(dir), 'creating');
const hostKey = env => hash(lifecycle.resolveLsOrigin(env.ANTIGRAVITY_LS_ADDRESS) || '');

export function getSmartRenameConfigApi() {
  try {
    const config = core.readConfig(core.resolveDataDir(), { strict: true });
    return { ok: true, config, presetPrompts: core.PRESET_PROMPTS };
  } catch {
    return { ok: false, reason: 'storage_unavailable' };
  }
}
export function saveSmartRenameConfigApi(data) {
  const res = core.saveConfig(core.resolveDataDir(), data);
  return res.ok ? { ...res, presetPrompts: core.PRESET_PROMPTS } : res;
}

// Publish a complete PID atomically. After a crash, contenders use the same next
// slot; nobody unlinks another process's lock (including during stale recovery).
function claim(dir, key) {
  fs.mkdirSync(dir, { recursive: true });
  const owner = path.join(dir, randomUUID());
  fs.writeFileSync(owner, String(process.pid), { flag: 'wx', mode: 0o600 });
  try {
    for (let slot = 0; ; slot++) {
      const lock = path.join(dir, key + '-' + slot);
      try {
        fs.linkSync(owner, lock);
        return () => fs.unlinkSync(lock);
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
      }
      try {
        const pid = Number(fs.readFileSync(lock, 'utf8'));
        process.kill(pid, 0);
        return null;
      } catch (err) {
        if (err.code === 'ENOENT' || err.code === 'EPERM') return null;
        if (err.code !== 'ESRCH') throw err;
      }
    }
  } finally {
    fs.unlinkSync(owner);
  }
}

function pendingCreates(dataDir, env) {
  const dir = intentDir(dataDir);
  let names;
  try { names = fs.readdirSync(dir); }
  catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  const prefix = env.ANTIGRAVITY_LS_ADDRESS ? 'creating-' + hostKey(env) + '-' : 'creating-';
  const oldest = Date.now() - CREATE_INTENT_TTL_MS;
  const pending = [];
  for (const name of names) {
    const match = CREATE_INTENT_RE.exec(name);
    if (!match) continue;
    const file = path.join(dir, name);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile()) continue;
    if (stat.mtimeMs < oldest) {
      fs.rmSync(file, { force: true });
    } else if (name.startsWith(prefix)) {
      pending.push({ file, sourceId: match[1], tag: match[2] });
    }
  }
  return pending;
}

export async function isInternalStop(event, {
  dataDir = core.resolveDataDir(), env = process.env, callConv = callConversationService, waitMs = 1800,
} = {}) {
  const tagged = core.hasTag(event);
  const cid = event?.conversationId ?? event?.conversation_id;
  if (!core.validId(cid)) return tagged;
  const known = () => core.isInternalConversation(dataDir, cid);
  if (known()) return true;
  // A Stop may beat CreateConversation's reply, even when the hook receives no
  // tags or LS credentials. Wait only for overlapping creates to publish identity.
  const pending = pendingCreates(dataDir, env);
  function rememberTagged(record) {
    if (!core.hasTag(record)) return false;
    for (const { file, tag } of pending) {
      if (core.hasTag(record, tag)) {
        fs.writeFileSync(core.internalIdentityFile(dataDir, cid), '', { mode: 0o600 });
        fs.rmSync(file, { force: true });
      }
    }
    return true;
  }
  if (tagged) return rememberTagged(event);
  if (!pending.length) return known();
  if (pending.some(entry => entry.sourceId === cid.toLowerCase())) return false;
  if (env.ANTIGRAVITY_LS_ADDRESS && env.ANTIGRAVITY_CSRF_TOKEN) {
    const got = await callConv('GetConversation', { conversationId: cid }, { env, timeoutMs: 1000 });
    const conv = got?.data?.conversation ?? got?.data;
    if (got?.ok && conv?.id === cid) return rememberTagged(conv) || known();
  }
  const end = Date.now() + waitMs;
  while (Date.now() < end && pending.some(({ file }) => fs.existsSync(file))) {
    if (known()) return true;
    await delay(40);
  }
  return known();
}

function successful(summary) {
  return summary?.status === 'CASCADE_RUN_STATUS_IDLE' && core.normalEnd(summary.latestExecutorTerminationReason);
}

export async function renameConversation({ conversationId: cid }, {
  env = process.env, dataDir = core.resolveDataDir(env), autoMode = null, stopTime = null,
  callConv = callConversationService, callLs = callLanguageServer, waitMs = JOB_MS, pollMs = 250,
  enabled = cdp.createWatcherEnabledReader(), menuEnabled = () => cdp.readConfig().smartRenameMenu !== false,
  confirm = async () => {},
} = {}) {
  if (!core.validId(cid)) return { ok: false, reason: 'invalid_conversation_id' };
  if (!env.ANTIGRAVITY_LS_ADDRESS || !env.ANTIGRAVITY_CSRF_TOKEN) return { ok: false, reason: 'no_ls_env' };
  const end = Date.now() + waitMs;
  const dir = workDir(dataDir);
  let release, ownedId, ownerTag, cleanupFailed = false, result;
  const remaining = () => Math.max(0, end - Date.now());
  function checkSettings() {
    if (!enabled() || (autoMode ? core.readConfig(dataDir).autoMode !== autoMode : !menuEnabled())) fail('disabled');
  }
  async function rpc(call, method, body, pendingCreate) {
    const timeoutMs = remaining();
    if (!timeoutMs) {
      if (pendingCreate) fs.rmSync(pendingCreate, { force: true });
      fail('timeout');
    }
    const r = await call(method, body, { env, timeoutMs, fresh: true });
    if (!r?.ok) {
      if (pendingCreate && /^(?:invalid_ls_address|no_ls_env|http_(?:400|401|403|404|405|422|429))$/.test(r?.reason)) {
        fs.rmSync(pendingCreate, { force: true });
      }
      fail(r?.reason === 'timeout' ? 'timeout' : 'host_unavailable');
    }
    return r.data;
  }
  async function conversation(id) {
    const data = await rpc(callConv, 'GetConversation', { conversationId: id });
    const conv = data?.conversation ?? data;
    if (conv?.id !== id) fail('host_unavailable');
    return conv;
  }
  async function summary(id) {
    const data = await rpc(callLs, 'GetAllCascadeTrajectories', {});
    return data?.trajectorySummaries?.[id];
  }
  async function tail(id, info, { includeHead = false } = {}) {
    const count = Number(info?.stepCount);
    if (!Number.isSafeInteger(count) || count < 1) fail('empty_content');
    const offset = includeHead && count <= MANUAL_FULL_LIMIT ? 0 : Math.max(0, count - WINDOW);
    const data = await rpc(callLs, 'GetCascadeTrajectorySteps', { cascadeId: id, stepOffset: offset });
    if (!Array.isArray(data?.steps) || data.steps.length !== count - offset) {
      if (id === ownedId) return []; // Idle status may precede publication of the final step.
      fail('trajectory_changed');
    }
    return data.steps;
  }
  function checkSource(conv, info) {
    if (core.isInternalConversation(dataDir, cid, conv, info)) fail('internal');
    if (autoMode) {
      if (notify.classifyNotificationSession(conv) !== 'main' || notify.classifyNotificationSession(info) !== 'main' ||
          conv.metadata?.subagentSpec || info?.trajectoryMetadata?.subagentSpec) fail('subagent');
      if (conv.annotations?.title?.trim()) fail('title_changed');
      if (conv.state?.runState !== 'RUN_STATE_IDLE' || !successful(info) || info.stepCount > WINDOW) fail('wrong_turn');
      if (stopTime && Date.parse(info.lastUserInputTime) > stopTime) fail('wrong_turn');
    }
  }
  async function execute() {
    checkSettings();
    const key = hostKey(env) + '-' + cid.toLowerCase();
    const done = path.join(dir, 'auto-' + key);
    release = claim(dir, key);
    if (!release) fail('busy');
    if (autoMode && fs.existsSync(done)) fail('already_renamed');
    const source = await conversation(cid);
    const originalTitle = source.annotations?.title ?? '';
    const info = await summary(cid);
    checkSource(source, info);
    const { digest, turns, completed } = core.summarize(await tail(cid, info, { includeHead: !autoMode }));
    if (!digest) fail('empty_content');
    if (autoMode && (!completed || 'turn' + turns !== autoMode)) fail('wrong_turn');
    await confirm(remaining());
    checkSettings();
    const tag = core.TEMP_TAG + '-' + randomUUID();
    fs.mkdirSync(intentDir(dataDir), { recursive: true, mode: 0o700 });
    pendingCreates(dataDir, env);
    const pending = path.join(intentDir(dataDir), 'creating-' + hostKey(env) + '-' + cid.toLowerCase() + '-' + tag);
    fs.writeFileSync(pending, '', { flag: 'wx', mode: 0o600 });
    // An ambiguous create (lost response) leaves the intent for tag-based Stop filtering.
    const created = await rpc(callConv, 'CreateConversation', {
      model: 'flash_lite', tags: [core.TEMP_TAG, tag], prompt: [{ text: core.promptFor(digest, core.readConfig(dataDir)) }],
    }, pending);
    const tmp = created?.conversation;
    if (!core.validId(tmp?.id) || tmp.id.toLowerCase() === cid.toLowerCase()) fail('unverified_temp');
    // Creation identifies the CID even if an older host omits tags in its reply.
    const identified = core.hasTag(tmp, tag) ? tmp : await conversation(tmp.id);
    if (!core.hasTag(identified, tag)) fail('unverified_temp');
    ownedId = tmp.id;
    ownerTag = tag;
    fs.writeFileSync(core.internalIdentityFile(dataDir, ownedId), '', { mode: 0o600 });
    fs.rmSync(pending, { force: true });
    let title;
    while (!title) {
      const conv = await conversation(ownedId);
      if (!core.hasTag(conv, tag)) { ownedId = null; fail('unverified_temp'); }
      if (/CANCEL/.test(conv.state?.runState)) fail('canceled');
      if (/ERROR|FAIL/.test(conv.state?.runState)) fail('generation_failed');
      if (conv.state?.runState === 'RUN_STATE_IDLE') {
        const terminal = await summary(ownedId);
        const status = [terminal?.status, terminal?.latestExecutorTerminationReason].join(' ');
        if (/CANCEL/.test(status)) fail('canceled');
        if (/ERROR|FAIL/.test(status)) fail('generation_failed');
        if (successful(terminal) && terminal.stepCount > 0) {
          if (terminal.stepCount > WINDOW) fail('generation_failed');
          const steps = await tail(ownedId, terminal);
          if (core.hasToolCalls(steps)) fail('generation_failed');
          title = core.cleanGeneratedTitle(core.finalText(steps));
        }
      }
      if (!title) await delay(Math.min(pollMs, remaining()));
    }
    await confirm(remaining());
    const now = autoMode ? await summary(cid) : null;
    const latest = await conversation(cid);
    if ((latest.annotations?.title ?? '') !== originalTitle) fail('title_changed');
    if (autoMode) {
      checkSource(latest, now);
      if (now.stepCount !== info.stepCount || now.lastUserInputTime !== info.lastUserInputTime ||
          now.trajectoryId !== info.trajectoryId) fail('wrong_turn');
    }
    checkSettings();
    await rpc(callLs, 'UpdateConversationAnnotations', { cascadeId: cid, annotations: { title }, mergeAnnotations: true });
    if (autoMode) {
      try { fs.writeFileSync(done, autoMode, { mode: 0o600 }); }
      catch { return { ok: true, title, dedupeFailed: true }; }
    }
    return { ok: true, title };
  }
  try { result = await execute(); }
  catch (err) { result = { ok: false, reason: err.code ? 'storage_unavailable' : err.message }; }
  finally {
    try {
      if (ownedId) {
        const body = { conversationId: ownedId };
        cleanupFailed = true;
        for (let attempt = 0; attempt < 2; attempt++) {
          const verified = await callConv('GetConversation', body, { env, timeoutMs: 500 });
          if (verified?.reason === 'http_404') { cleanupFailed = false; break; }
          const conv = verified?.data?.conversation ?? verified?.data;
          if (!verified?.ok || conv?.id !== ownedId || !core.hasTag(conv, ownerTag)) break;
          if ((await callConv('DeleteConversation', body, { env, timeoutMs: 700 }))?.ok) { cleanupFailed = false; break; }
        }
      }
    } catch { cleanupFailed = true; }
    finally { release?.(); }
  }
  return cleanupFailed ? { ...result, cleanupFailed: true } : result;
}

// The SDK exposes POST callbacks without a document lifetime signal. Each write
// checkpoint therefore needs a fresh acknowledgement from the initiating window.
export function createManualRunHandler(rename = renameConversation) {
  const continuations = new Map();
  const active = new Set();
  return async function run(data) {
    const { conversationId, requestId } = data || {};
    const token = typeof requestId === 'string' ? requestId.replace(/^confirm-/, '') : '';
    if (!core.validId(conversationId) || !core.validId(token) || Object.keys(data).length !== 2) {
      return { ok: false, reason: 'invalid_request' };
    }
    const next = continuations.get(requestId);
    if (next) {
      if (next.cid !== conversationId) return { ok: false, reason: 'invalid_request' };
      continuations.delete(requestId);
      return new Promise(resolve => next.resume(resolve));
    }
    if (requestId.startsWith('confirm-')) return { ok: false, reason: 'expired' };
    if (active.has(requestId) || active.size >= 16) return { ok: false, reason: 'busy' };
    active.add(requestId);
    return new Promise(resolve => {
      let respond = resolve;
      const confirm = ms => new Promise((proceed, reject) => {
        const challenge = 'confirm-' + randomUUID();
        const timer = setTimeout(() => {
          continuations.delete(challenge);
          reject(new Error('timeout'));
        }, Math.min(ms, 3500));
        continuations.set(challenge, { cid: conversationId, resume(reply) {
          clearTimeout(timer);
          respond = reply;
          proceed();
        } });
        respond({ confirm: challenge });
      });
      rename({ conversationId }, { confirm }).then(result => respond(result), () => respond({ ok: false, reason: 'host_unavailable' }))
        .finally(() => active.delete(requestId));
    });
  };
}
