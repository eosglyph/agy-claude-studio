import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import core from '../src/smart-rename-core.js';
import { getLiveTasksApi } from '../sidecars/studio/server/live-tasks.mjs';
import { createManualRunHandler, isInternalStop, renameConversation } from '../sidecars/studio/server/smart-rename.mjs';
import { dispatchStop } from '../scripts/notify-stop.mjs';

const user = text => ({ status: 'CORTEX_STEP_STATUS_DONE', metadata: { source: 'CORTEX_STEP_SOURCE_USER_EXPLICIT' },
  type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { items: [{ text }] } });
const assistant = response => ({ status: 'CORTEX_STEP_STATUS_DONE',
  type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', plannerResponse: { response, stopReason: 'STOP_REASON_STOP_PATTERN' } });
const good = data => ({ ok: true, data });
function fixture(t) {
  const dataDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-title-')));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const cid = randomUUID(), tmp = randomUUID();
  const conv = { id: cid, state: { runState: 'RUN_STATE_IDLE' }, metadata: {}, annotations: { pinned: true } };
  const temp = { id: tmp, state: { runState: 'RUN_STATE_IDLE' }, metadata: {} };
  const steps = [user('你好'), assistant('你好'), user('修复登录问题'), assistant('已经修复')];
  const generated = [user('generate'), assistant('「修复登录」')];
  const stop = { conversationId: cid, fullyIdle: true, terminationReason: 'NO_TOOL_CALL' };
  const calls = [];
  const env = { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:5555', ANTIGRAVITY_CSRF_TOKEN: 'fixture' };
  const opts = { env, dataDir, pollMs: 1, enabled: () => true, menuEnabled: () => true,
    async callConv(method, body, options) {
      assert.ok(options.timeoutMs > 0);
      calls.push([method, body]);
      if (method === 'GetConversation') return good(body.conversationId === cid ? conv : temp);
      if (method === 'CreateConversation') {
        assert.equal(body.model, 'flash_lite');
        temp.metadata.tags = body.tags;
        return good({ conversation: temp });
      }
      assert.equal(method, 'DeleteConversation');
      assert.equal(body.conversationId, tmp);
      return good({});
    },
    async callLs(method, body) {
      if (method === 'UpdateConversationAnnotations') {
        calls.push([method, body]);
        assert.equal(body.cascadeId, cid);
        assert.equal(body.mergeAnnotations, true);
        assert.deepEqual(Object.keys(body.annotations), ['title']);
        Object.assign(conv.annotations, body.annotations);
        return good({});
      }
      if (method === 'GetAllCascadeTrajectories') {
        const info = length => ({ stepCount: length, status: 'CASCADE_RUN_STATUS_IDLE',
          latestExecutorTerminationReason: 'EXECUTOR_TERMINATION_REASON_NO_TOOL_CALL' });
        return good({ trajectorySummaries: { [cid]: info(steps.length), [tmp]: info(generated.length) } });
      }
      assert.equal(method, 'GetCascadeTrajectorySteps');
      return good({ steps: (body.cascadeId === cid ? steps : generated).slice(body.stepOffset) });
    },
  };
  return { cid, tmp, conv, temp, steps, generated, calls, stop, opts,
    run: overrides => renameConversation({ conversationId: cid }, { ...opts, ...overrides }) };
}

test('only explicit turns, completed answers and the bounded recent topic enter the title prompt', () => {
  const input = user('更新登录页');
  assert.deepEqual(core.summarize([user('你好'), assistant('好'), input, assistant('已更新')]).turns, 1);
  assert.equal(core.summarize([input]).completed, false);
  assert.equal(core.summarize([{ ...input, metadata: { source: 'SYSTEM' } }]).turns, 0);
  const digest = core.summarize(Array.from({ length: 85 }, () => [input, assistant('甲'.repeat(300))]).flat()).digest;
  assert.ok(digest.length <= 750);
  assert.equal(core.cleanGeneratedTitle('「修复登录」'), '修复登录');
  assert.equal(core.cleanGeneratedTitle('【功能】「修复登录」！'), '修复登录');
  assert.equal(core.cleanGeneratedTitle('探索 SandboxiePlus'), '探索 SandboxiePlus');
  assert.equal(core.cleanGeneratedTitle('甲'.repeat(60)).length, 48);
});

test('shared Stop eligibility excludes idle=false, errors, children and internal metadata', () => {
  const stop = { conversation_id: randomUUID(), terminationReason: 'NO_TOOL_CALL' };
  assert.equal(core.isNormalStop({ ...stop, lastUserInput: core.TEMP_TAG }), true);
  for (const patch of [{ fullyIdle: false }, { error: 'error' }, { terminationReason: 'USER_CANCELED' },
    { trajectoryMetadata: { subagentSpec: { typeName: 'worker' } } }, { metadata: { tags: [core.TEMP_TAG] } }]) {
    assert.equal(core.isNormalStop({ ...stop, ...patch }), false);
  }
});

test('a partial settings save creates missing settings and preserves unreadable existing bytes', t => {
  const { opts } = fixture(t);
  const settings = path.join(opts.dataDir, 'smart-rename.json');
  assert.deepEqual(core.readConfig(opts.dataDir, { strict: true }), { autoMode: 'off', promptPreset: 'verb', customPrompt: '' });
  assert.equal(core.saveConfig(opts.dataDir, { promptPreset: 'custom', customPrompt: 'Local title style' }).ok, true);
  assert.deepEqual(core.saveConfig(opts.dataDir, { autoMode: 'turn2' }).config,
    { autoMode: 'turn2', promptPreset: 'custom', customPrompt: 'Local title style' });
  fs.writeFileSync(settings, '{"autoMode":');
  assert.throws(() => core.readConfig(opts.dataDir, { strict: true }), /Could not read rename settings/);
  assert.deepEqual(core.saveConfig(opts.dataDir, { autoMode: 'off' }), { ok: false, reason: 'storage_unavailable' });
  assert.equal(fs.readFileSync(settings, 'utf8'), '{"autoMode":');
});

test('early internal Stop without payload tags and late Stop after deletion never reach either branch', async t => {
  const f = fixture(t);
  let pushes = 0, jobs = 0;
  const send = event => dispatchStop(event, f.opts.dataDir, {
    internal: e => isInternalStop(e, { ...f.opts, callConv: async () => good(f.temp) }),
    notification: () => pushes++, autoRename: () => jobs++,
  });
  const result = await f.run({ callConv: async (...args) => {
    const res = await f.opts.callConv(...args);
    if (args[0] === 'CreateConversation') await send({ ...f.stop, conversationId: f.tmp });
    return res;
  } });
  assert.deepEqual(result, { ok: true, title: '修复登录' });
  await send({ ...f.stop, conversationId: f.tmp });
  assert.equal(f.conv.annotations.pinned, true);
  assert.deepEqual([pushes, jobs], [0, 0]);
  await send(f.stop);
  assert.deepEqual([pushes, jobs], [1, 1]);
  for (const broken of ['notification', 'autoRename']) {
    let other = 0;
    await dispatchStop(f.stop, f.opts.dataDir, { notification: () => other++, autoRename: () => other++,
      [broken]: () => { throw Error('unavailable'); } });
    assert.equal(other, 1);
  }
  await dispatchStop(f.stop, f.opts.dataDir, { internal: () => { throw Error('probe failed'); },
    notification: () => pushes++, autoRename: () => jobs++ });
  assert.deepEqual([pushes, jobs], [2, 2]);
});

test('auto matches exactly the selected completed turn and deduplicates later Stops', async t => {
  const f = fixture(t);
  core.saveConfig(f.opts.dataDir, 'turn2');
  assert.equal((await f.run({ autoMode: 'turn2' })).reason, 'wrong_turn');
  f.steps.push(user('更新构建'), assistant('更新完成'));
  core.saveConfig(f.opts.dataDir, 'turn1');
  assert.equal((await f.run({ autoMode: 'turn1' })).reason, 'wrong_turn');
  core.saveConfig(f.opts.dataDir, 'turn2');
  assert.ok((await f.run({ autoMode: 'turn2' })).ok);
  delete f.conv.annotations.title;
  assert.equal((await f.run({ autoMode: 'turn2' })).reason, 'already_renamed');
});

test('auto skips unprovable history, unfinished turns and child conversations', async t => {
  const f = fixture(t);
  core.saveConfig(f.opts.dataDir, 'turn1');
  f.conv.metadata.subagentSpec = { typeName: 'worker' };
  assert.equal((await f.run({ autoMode: 'turn1' })).reason, 'subagent');
  delete f.conv.metadata.subagentSpec;
  f.steps.push(user('继续修复'));
  assert.equal((await f.run({ autoMode: 'turn1' })).reason, 'wrong_turn');
  f.steps.push(...Array(96).fill(assistant('旧内容')));
  assert.equal((await f.run({ autoMode: 'turn1' })).reason, 'wrong_turn');
  assert.ok(!f.calls.some(([m]) => m === 'CreateConversation'));
});

for (const change of ['title_changed', 'disabled', 'wrong_turn']) {
  test('rechecks automatic commit for ' + change, async t => {
    const f = fixture(t);
    core.saveConfig(f.opts.dataDir, 'turn1');
    let n = 0;
    const r = await f.run({ autoMode: 'turn1', confirm: async () => {
      if (++n !== 2) return;
      if (change === 'title_changed') f.conv.annotations.title = '手动标题';
      else if (change === 'disabled') core.saveConfig(f.opts.dataDir, 'off');
      else f.steps.push(user('新一轮'));
    } });
    assert.equal(r.reason, change);
    assert.ok(!f.calls.some(([m]) => m === 'UpdateConversationAnnotations'));
    assert.equal(f.calls.at(-1)[0], 'DeleteConversation');
  });
}

test('a separate process cannot claim the same host and CID while the manual request holds it', async t => {
  const f = fixture(t);
  const r = await f.run({ confirm: async () => {
    const script = "import {renameConversation as run} from './sidecars/studio/server/smart-rename.mjs';" +
      "console.log((await run({conversationId:process.argv[1]}, {dataDir:process.argv[2],enabled:()=>true,menuEnabled:()=>true})).reason)";
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, f.cid, f.opts.dataDir],
      { env: { ...process.env, ...f.opts.env, AGY_CLAUDE_STUDIO_PLUGIN_DATA: f.opts.dataDir,
        AGY_CLAUDE_STUDIO_ANTIGRAVITY_CONFIG: path.join(f.opts.dataDir, 'host.json') }, encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout.trim(), 'busy');
  } });
  assert.equal(r.ok, true);
});

test('only a completed final response may be committed, cleanup failure is reported independently', async t => {
  const f = fixture(t);
  f.generated.at(-1).status = 'CORTEX_STEP_STATUS_RUNNING';
  assert.equal((await f.run({ waitMs: 40 })).reason, 'timeout');
  assert.ok(!f.calls.some(([m]) => m === 'UpdateConversationAnnotations'));
  f.generated.at(-1).status = 'CORTEX_STEP_STATUS_DONE';
  const result = await f.run({ callConv: (...args) => args[0] === 'DeleteConversation' ?
    { ok: false } : f.opts.callConv(...args) });
  assert.deepEqual(result, { ok: true, title: '修复登录', cleanupFailed: true });
});

test('unverified creates and a source CID returned as the temporary ID are never deleted', async t => {
  const f = fixture(t);
  for (const id of [f.tmp, f.cid]) {
    const result = await f.run({ callConv: (m, body, opts) => m === 'CreateConversation' ?
      good({ conversation: { id, metadata: { tags: id === f.cid ? body.tags : [] } } }) : f.opts.callConv(m, body, opts) });
    assert.equal(result.reason, 'unverified_temp');
    assert.ok(!f.calls.some(([m]) => m === 'DeleteConversation'));
  }
});

test('authenticated route accepts only request ID and CID and requires both live window confirmations', async t => {
  const f = fixture(t);
  const run = createManualRunHandler((data, options) => renameConversation(data, { ...f.opts, ...options }));
  const body = { requestId: randomUUID(), conversationId: f.cid };
  assert.equal((await run({ ...body, transcriptPath: 'other' })).reason, 'invalid_request');
  const pre = await run(body);
  assert.ok(pre.confirm);
  assert.ok(!f.calls.some(([m]) => m === 'CreateConversation'));
  assert.equal((await run({ conversationId: f.tmp, requestId: pre.confirm })).reason, 'invalid_request');
  const commit = await run({ ...body, requestId: pre.confirm });
  assert.ok(commit.confirm);
  assert.ok(!f.calls.some(([m]) => m === 'UpdateConversationAnnotations'));
  assert.equal((await run({ ...body, requestId: pre.confirm })).reason, 'expired');
  assert.equal((await run({ ...body, requestId: commit.confirm })).ok, true);
});

test('untagged Stops without LS credentials wait for a pending create to identify its CID', async t => {
  const f = fixture(t);
  let early, ordinary;
  const check = conversationId => isInternalStop({ conversationId }, { dataDir: f.opts.dataDir, env: {} });
  const r = await f.run({ callConv: async (...args) => {
    const result = await f.opts.callConv(...args);
    if (args[0] === 'CreateConversation') {
      early = check(f.tmp);
      ordinary = check(randomUUID());
    }
    return result;
  } });
  assert.equal(r.ok, true);
  assert.equal(await early, true);
  assert.equal(await ordinary, false);
});

test('a rejected create leaves ordinary notifications available without host credentials', async t => {
  const f = fixture(t);
  const result = await f.run({ callConv: (...args) => args[0] === 'CreateConversation' ?
    { ok: false, reason: 'http_403' } : f.opts.callConv(...args) });
  assert.equal(result.reason, 'host_unavailable');
  assert.equal(await isInternalStop({ conversationId: randomUUID() }, { env: {}, dataDir: f.opts.dataDir }), false);
});

test('an unresolved creation does not suppress a normal Stop and the marker expires', async t => {
  const f = fixture(t);
  await f.run({ callConv: (m, body, opts) => m === 'CreateConversation' ?
    { ok: false, reason: 'timeout' } : f.opts.callConv(m, body, opts) });
  const dir = path.join(f.opts.dataDir, 'smart-rename', 'creating');
  const [name] = fs.readdirSync(dir);
  const file = path.join(dir, name);
  const event = { conversationId: randomUUID() };
  const options = { env: {}, dataDir: f.opts.dataDir, waitMs: 0 };
  assert.equal(await isInternalStop(event, options), false);
  assert.equal(fs.existsSync(file), true);
  const stale = new Date(Date.now() - 70_000);
  fs.utimesSync(file, stale, stale);
  assert.equal(await isInternalStop(event, options), false);
  assert.equal(fs.existsSync(file), false);
});

test('the Stop process acknowledges before a detached worker resolves a pending create', async t => {
  const f = fixture(t);
  core.saveConfig(f.opts.dataDir, 'turn1');
  await f.run({ callConv: (m, body, opts) => m === 'CreateConversation' ?
    { ok: false, reason: 'timeout' } : f.opts.callConv(m, body, opts) });
  const dir = path.join(f.opts.dataDir, 'smart-rename', 'creating');
  const [name] = fs.readdirSync(dir);
  const diagnostic = path.join(f.opts.dataDir, 'smart-rename-last-error.json');
  const foreground = spawnSync(process.execPath, ['scripts/notify-stop.mjs'], {
    input: JSON.stringify({ ...f.stop, conversationId: randomUUID() }), encoding: 'utf8',
    env: { ...process.env, AGY_CLAUDE_STUDIO_NOTIFY_DATA_DIR: f.opts.dataDir,
      ANTIGRAVITY_LS_ADDRESS: '', ANTIGRAVITY_CSRF_TOKEN: '' },
    timeout: 5000,
  });
  assert.equal(foreground.status, 0, foreground.stderr);
  assert.deepEqual(JSON.parse(foreground.stdout), {});
  assert.equal(fs.existsSync(diagnostic), false);
  fs.unlinkSync(path.join(dir, name));
  const deadline = Date.now() + 5000;
  while (!fs.existsSync(diagnostic) && Date.now() < deadline) await delay(25);
  assert.equal(JSON.parse(fs.readFileSync(diagnostic, 'utf8')).reason, 'no_ls_env');
});

test('live tasks exclude proven temporary IDs across the list and summary sources', async t => {
  const f = fixture(t);
  const summaryTagged = randomUUID(), markerOnly = randomUUID();
  const identity = core.internalIdentityFile(f.opts.dataDir, markerOnly);
  fs.mkdirSync(path.dirname(identity));
  fs.writeFileSync(identity, '');
  const active = { status: 'CASCADE_RUN_STATUS_RUNNING' };
  const records = {
    GetAllCascadeTrajectories: { trajectorySummaries: {
      [f.cid]: active, [f.tmp]: active,
      [summaryTagged]: { ...active, trajectoryMetadata: { tags: [core.TEMP_TAG] } },
      [markerOnly]: active,
    } },
    ListConversations: { conversations: [
      f.conv, { ...f.temp, metadata: { tags: [core.TEMP_TAG] } }, { id: summaryTagged }, { id: markerOnly },
    ] },
  };
  const data = await getLiveTasksApi({
    ...f.opts, allowCdpFallback: false,
    fetchFn: async (url, req) => Response.json(JSON.parse(req.body).parentConversationId ? {} : records[url.split('/').at(-1)]),
  });
  assert.deepEqual(data.running.map(x => x.id), [f.cid]);
  assert.deepEqual(data.recent, []);
  assert.equal(data.totalCount, 1);
});

test('a generated answer after a tool call is discarded and the owned conversation is cleaned', async t => {
  const f = fixture(t);
  f.generated.splice(1, 0, { plannerResponse: { toolCalls: [{ name: 'sample' }] } });
  assert.deepEqual(await f.run(), { ok: false, reason: 'generation_failed' });
  assert.ok(!f.calls.some(([m]) => m === 'UpdateConversationAnnotations'));
  assert.equal(f.calls.at(-1)[0], 'DeleteConversation');
});

test('terminal status can arrive before the final trajectory step becomes visible', async t => {
  const f = fixture(t);
  let polls = 0;
  const result = await f.run({ callLs: async (method, body) => {
    if (body.cascadeId === f.tmp && !polls++) return good({ steps: [] });
    return f.opts.callLs(method, body);
  } });
  assert.ok(polls >= 2);
  assert.deepEqual(result, { ok: true, title: '修复登录' });
});
