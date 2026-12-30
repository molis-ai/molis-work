import "./fixtures/host-provisions.js";
import { readErrorWord } from "@molis-ai/molis-work-host-base";
import { extractFencedMaterials } from './fixtures/fenced-materials.js';
import { allowedEditor } from './fixtures/agent-prompts.js';
import { PrologueInferenceError, ROLE_POINTER } from '@molis-ai/molis-work-service-agent-host';
import { fencedMaterialText, MATERIALS_NOTICE, promptCallData } from '@molis-ai/molis-work-contracts/platform/model-prompts';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { TEAM_ID_HEADER } from '@molis-ai/molis-work-contracts/platform/storage';
import { MODEL_FALLBACK_SETTING } from '@molis-ai/molis-work-contracts/services/models';
import { withMolisWorkProjectCatalog } from '@molis-ai/molis-work-app-desktop';
import { withConnectorConnections } from '@molis-ai/molis-work-service-connectors';
import { createPagesPlugin, runPagesAi } from '@molis-ai/molis-work-plugin-pages';
import { readRecords } from '@molis-ai/molis-work-service-observation';
import { ensureStorageSpace, releaseHeldHomeSqlite, resetSecretStoreCache } from '@molis-ai/molis-work-storage';
import { pluginHomeFor } from '../apps/local-host/dist/home-side.js';
import { createHostObservation } from '../apps/local-host/dist/observation-host.js';
import { homePrompts } from '../apps/local-host/dist/agent-definitions/instructions.js';
import { pluginPrompts, registerPluginAgentDefinitions } from '../apps/local-host/dist/plugin-instructions.js';
import { createPluginModelPort } from '../apps/local-host/dist/plugin-model-service.js';
import { bindManagedAccount, bindPrologueInference, saveManagedPreferences } from "@molis-ai/molis-work-service-models";
import { bindTeamAi, invokeManaged, readTeamAiAccess } from '../apps/local-host/dist/team-ai.js';
import { handleTeamAiHttp, runTeamAi } from '../apps/local-host/dist/team-ai.js';
import { castTeamApproval } from '../apps/local-host/dist/team-spaces.js';
import { handleTeamMemoryHttp } from '../apps/local-host/dist/team-memory-http.js';
import { accountReplicaHome, accountSpace, prepareAccountReplicaHome, readTeamStatus, TeamAccessRevoked } from '../apps/local-host/dist/team-spaces.js';
import { keepModelSetting } from './fixtures/model-settings.js';
import { observed } from './fixtures/observation-block.js';

function useCloud(t: TestContext) {
  const previous = process.env.MOLIS_WORK_SYNC_ORIGIN;
  process.env.MOLIS_WORK_SYNC_ORIGIN = 'https://sync.invalid';
  t.after(() => {
    if (previous === undefined) delete process.env.MOLIS_WORK_SYNC_ORIGIN;
    else process.env.MOLIS_WORK_SYNC_ORIGIN = previous;
  });
}

function authorityFixture() {
  const rejected: Array<string | undefined> = [];
  const page = new AbortController();
  const account = new AbortController();
  const lease = {
    userId:'alice', authOrigin:'https://auth.invalid', applicationId:'work', signal:account.signal,
    assertCurrent() { account.signal.throwIfAborted(); },
    async accessToken(token?: string) {
      account.signal.throwIfAborted();
      rejected.push(token);
      return token === 'initial' ? 'refreshed' : 'initial';
    },
  };
  const authority = {lease, teamId:'team', assertCurrent() { page.signal.throwIfAborted(); }};
  return {authority, account, page, rejected};
}

// A cloud answer is checked synchronously after decoding. End the page immediately after that check,
// before the awaiting endpoint can release the result. The lease is read by reference on every check.
function afterAccessCheck({lease}: ReturnType<typeof authorityFixture>['authority'], close: () => void) {
  const current = lease.assertCurrent;
  lease.assertCurrent = () => {
    lease.assertCurrent = current;
    current();
    queueMicrotask(close);
  };
}

test('T5 BYOK uses the initiating account’s configured key and records usage only for a current member', { timeout: 20_000 }, async t => {
  useCloud(t);
  const installation = await realpath(await mkdtemp(join(tmpdir(), 'team-ai-test-')));
  const backend = process.env.MOLIS_WORK_SECRET_BACKEND;
  const model = Promise.withResolvers<void>();
  const pagesModel = Promise.withResolvers<void>();
  let closeObservation: (() => void) | undefined;
  let unbind: (() => void) | undefined;
  let unbindTeam: (() => void) | undefined;
  t.after(async () => {
    model.resolve();
    pagesModel.resolve();
    unbind?.();
    unbindTeam?.();
    closeObservation?.();
    if (backend === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND;
    else process.env.MOLIS_WORK_SECRET_BACKEND = backend;
    resetSecretStoreCache();
    await rm(installation, { recursive: true, force: true });
  });
  process.env.MOLIS_WORK_SECRET_BACKEND = 'file';
  resetSecretStoreCache();

  const { authority } = authorityFixture();
  const replica = (lease: typeof authority.lease, teamId?: string) => {
    const space = accountSpace(lease, teamId);
    const home = accountReplicaHome(installation, lease, space);
    prepareAccountReplicaHome(installation, home);
    ensureStorageSpace(home, space);
    return home;
  };
  const actorHome = replica(authority.lease);
  const peerHome = replica({ ...authority.lease, userId: 'bob' });
  const teamHome = replica(authority.lease, authority.teamId);
  unbindTeam = bindTeamAi(teamHome, installation, authority);
  const configure = (home: string, name: string) => withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => {
    const origin = `https://${name}.model.invalid`;
    const ref = withConnectorConnections(home, store => {
      const connection = store.createToken({ serviceId: 'model-api', displayName: name, token: `${name}-test-key` });
      store.assertTarget(connection.connection_id, 'model-api', origin);
      assert.ok(connection.credential_ref);
      return connection.credential_ref;
    });
    catalog.models.upsert({ provider_id: name, display_name: name, credential_ref: ref, base_url: `${origin}/v1`,
      api_format: 'openai-chat-completions', models: [{ model_id: `${name}-model`, enabled: true }] });
    return ref;
  });
  const actorRef = await configure(actorHome, 'alice');
  const setActorModelEnabled = (enabled: boolean) => withMolisWorkProjectCatalog({ homeDirectory: actorHome }, catalog => {
    const provider = catalog.models.get('alice')!;
    catalog.models.upsert({ ...provider, enabled });
  });
  const peerRef = await configure(peerHome, 'bob');
  await configure(teamHome, 'team');
  const observation = createHostObservation(teamHome);
  closeObservation = () => observation.close();
  const teamAiUsage = (requestId: string) => {
    observation.layer.flush();
    return (observed(observation.layer, db => readRecords(db, { fact: 'agent.usage' }))?.value ?? [])
      .filter(row => row.work.call_id === requestId && row.detail.prompt_id === 'team-ai.reply');
  };
  const teamAiInference = (requestId: string) => {
    observation.layer.flush();
    return (observed(observation.layer, db => readRecords(db, { fact: 'agent.inference' }))?.value ?? [])
      .filter(row => row.work.run_id === requestId);
  };

  let access: 'ok' | 'denied' | 'wrong-user' = 'denied';
  let accessChecks = 0, releaseAt = -1;
  let afterReplyCheck: (() => void) | undefined;
  let onAccessCheck: ((count: number) => void | Promise<void>) | undefined;
  const pagesDeltas: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    assert.equal(url.href, 'https://sync.invalid/v1/team/ai/access');
    const headers = new Headers(init.headers);
    assert.equal(headers.get('authorization'), 'Bearer initial');
    assert.equal(headers.get(TEAM_ID_HEADER), 'team');
    assert.deepEqual(JSON.parse(String(init.body)), {});
    accessChecks++;
    if (accessChecks === releaseAt) afterAccessCheck(authority, afterReplyCheck!);
    await onAccessCheck?.(accessChecks);
    if (access === 'denied') return Response.json({ error: 'TEAM_AI_DENIED' }, { status: 403 });
    return Response.json({ userId: access === 'wrong-user' ? 'bob' : 'alice', teamId: 'team', displayName: 'Alice', accessRevision: 'v1' });
  });
  let overflow: { key: string; attempts: Array<{ uses: number; inline: boolean; data: boolean; pointer: boolean }>; loseSeat: boolean } | undefined;
  const original = "Keep these instructions on every retry. ".repeat(100).trim();
  let calls = 0;
  let providerFailure: 'retain' | 'revoke' | undefined;
  let onModelReturn: (() => void | Promise<void>) | undefined;
  /** The backup each call was given, by the address it would go to. */
  const backups: (string | undefined)[] = [];
  const waiting = Promise.withResolvers<AbortSignal>();
  const pagesWaiting = Promise.withResolvers<AbortSignal>();
  const unexpectedInference = async () => { throw new Error('unexpected inference path'); };
  unbind = bindPrologueInference(teamHome, {
    completeText: unexpectedInference, generateImages: unexpectedInference, transcribe: unexpectedInference, evaluateTypeSafe: unexpectedInference, probeModel: unexpectedInference,
    async completeTextResult(input) {
      await input.beforeDispatch?.();
      calls++;
      backups.push(input.fallback?.[0]?.endpoint);
      assert.equal(input.endpoint, 'https://alice.model.invalid/v1/chat/completions');
      assert.equal(input.model, 'alice-model');
      assert.equal(input.credential_ref, `primary:${actorRef}`);
      assert.equal(await input.resolveCredential(input.credential_ref), 'alice-test-key');
      assert.equal(await input.resolveCredential(peerRef), null);
      assert.equal(await input.resolveCredential(`primary:${peerRef}`), null);
      if (overflow) {
        const { key, attempts } = overflow;
        attempts.push({ uses: homePrompts(teamHome).uses(key).length, inline: Boolean(input.system?.includes(original)),
          data: input.prompt.includes('fixture question'), pointer: input.instruction_pages?.get(key) === original });
        if (attempts.length === 1) throw new PrologueInferenceError('MODEL_CONTEXT_OVERFLOW', 'the provider has a smaller window', 400);
        if (overflow.loseSeat) access = 'denied';
      } else {
        assert.match(input.prompt, /fixture question/);
        if (calls === 3 || calls === 4) {
          assert.deepEqual(extractFencedMaterials(input.prompt)?.data, { source: 'pages.writing-assistant', text: 'fixture question' });
          assert.ok(!input.system?.includes('fixture question'));
        }
      }
      if (calls === 2) {
        assert.ok(input.signal);
        waiting.resolve(input.signal);
        await model.promise;
      }
      if (calls === 3) {
        input.onProgress?.({ type: "text-delta", text: "fixture " });
        input.onProgress?.({ type: "text-delta", text: "answer" });
      }
      if (calls === 4) {
        input.onProgress?.({ type: "text-delta", text: "unconfirmed" });
        assert.ok(input.signal);
        pagesWaiting.resolve(input.signal);
        await pagesModel.promise;
        input.onProgress?.({ type: "text-delta", text: "after-seat-loss" });
      }
      const usage = {
        input: { source: 'reported', tokens: 4 }, output: { source: 'reported', tokens: 2 },
        cacheRead: { source: 'unknown', tokens: undefined }, cacheWrite: { source: 'unknown', tokens: undefined },
        cost: { source: 'unknown', amount: undefined, currency: undefined },
      } as const;
      const run_ref = { kind: 'run', id: `fake-provider-run-${calls}`, revision: 1 } as const;
      const receipt = { value: 'fixture answer', configuredModel: input.model, state: 'completed',
        run_ref, reportedModels: [], usage: [usage],
        attempts: [{ run_ref, callId: `fake-call-${calls}`, sequence: 1, kind: 'first', target: 'primary', protocol: input.protocol, model: input.model, outcome: 'completed', usage }] } as const;
      if (providerFailure) {
        const attempts = (['first','retry','retry'] as const).map((kind, i) => ({ ...receipt.attempts[0],
          callId: `failure-${calls}-${i}`, sequence: i+1, kind, outcome: 'failed' as const,
          failure: { code: 'MODEL_HTTP_ERROR' as const, status: 503, retryable: true, dispatched: true, unanswered: true } }));
        const failed = { ...receipt, state: 'failed' as const, attempts, usage: attempts.map(attempt => attempt.usage) };
        input.onProgress?.({ type: 'text-delta', text: 'unconfirmed' });
        input.onReceipt?.(failed);
        if (providerFailure === 'revoke') access = 'denied';
        await onModelReturn?.();
        throw new PrologueInferenceError('MODEL_HTTP_ERROR', 'Provider unavailable', 503, failed);
      }
      input.onReceipt?.(receipt);
      await onModelReturn?.();
      return receipt;
    },
  });
  const ask = (requestId: string, signal = new AbortController().signal) =>
    runTeamAi({ track: 'byok', requestId, prompt: 'fixture question' }, authority, installation, teamHome, signal);
  await assert.rejects(ask('denied'), { code: 'actions.forbidden' });
  access = 'wrong-user';
  await assert.rejects(ask('wrong-actor'), { code: 'actions.forbidden' });
  assert.equal(calls, 0);
  access = 'ok';
  const entryChecks = accessChecks;
  const result = await ask('completed');
  const grantedChecks = accessChecks - entryChecks;
  assert.deepEqual(result, { requestId: 'completed', text: 'fixture answer', actorUserId: 'alice', teamId: 'team', label: 'AI（Alice发起）' });
  assert.ok(accessChecks >= 5, 'permission checked at entry, dispatch and after the result');

  const abort = new AbortController();
  const pending = ask('cancelled', abort.signal);
  const refusal = assert.rejects(pending, { name: 'AbortError' });
  const modelSignal = await Promise.race([waiting.promise, pending.then(() => assert.fail('the model never started'))]);
  abort.abort();
  assert.equal(modelSignal.aborted, true);
  model.resolve(); // The provider returns a late result even though its signal was cancelled.
  await refusal;

  observation.layer.flush();
  const records = observed(observation.layer, db => readRecords(db, { fact: 'agent.inference' }))?.value;
  assert.equal(records?.length, 1);
  assert.equal(records[0]?.work.run_id, 'completed');
  assert.equal(records[0]?.actor.actor_id, 'alice');
  assert.deepEqual(records[0]?.detail, { initiator: 'alice', label: result.label, track: 'byok' });
  const completedUsage = teamAiUsage('completed');
  assert.equal(completedUsage.length, 1, 'successful BYOK team AI records usage exactly once');
  assert.equal(completedUsage[0]?.actor.actor_id, 'alice');
  assert.equal(completedUsage[0]?.outcome, 'succeeded');
  assert.equal(completedUsage[0]?.detail.call_id, 'fake-call-1');
  assert.deepEqual(teamAiUsage('cancelled'), [], 'cancelled BYOK team AI records no late usage');

  // Pages' declared prompt uses the same Host model port the Runtime supplies to enabled plugins.
  const pages = createPagesPlugin();
  // As the Host does when it starts the plugin: only a registered prompt can be sent.
  registerPluginAgentDefinitions(pluginHomeFor(teamHome), pages, 'pages-fixture-install');
  const port = createPluginModelPort(pluginHomeFor(teamHome), () => pluginPrompts(pages));
  let retained: Awaited<ReturnType<typeof port.complete>> | undefined;
  const pagesRequest = (signal = new AbortController().signal) => runPagesAi({ command: 'summarize', text: 'fixture question' },
    async prompt => {
      // This fixture calls the Host port directly. Project Pages' data and evidence exactly once, as the Runtime does.
      const data = promptCallData(prompt);
      const result = await port.complete(pages.manifest.plugin_uuid, { prompt_id: prompt.prompt_id, data: data.text }, {
        material_notice_offsets: data.material_notice_offsets,
        origin: { actor_id: 'workbench-local', audience: 'user', principal: { kind: 'human', entry: 'workbench' }, project_id: 'fixture-project', permissions: ['model:invoke'] },
        signal, beforeDispatch: async () => signal.throwIfAborted(), onText: delta => { pagesDeltas.push(delta); },
      });
      retained = result;
      return result;
    });
  assert.deepEqual(port.choices().map(model => model.model_id), ['alice-model']);
  assert.equal(port.availability().runtime_label, 'alice · alice-model');
  assert.deepEqual(await pagesRequest(), { text: 'fixture answer', command: 'summarize', style: undefined });

  assert.deepEqual(pagesDeltas, ["fixture ", "answer"], "a current recipient receives the provider's original sequence");
  pagesDeltas.length = 0;
  assert.ok(retained?.recheckRecipient);
  assert.ok(retained.execution);
  assert.deepEqual(retained.execution.attempts?.map(attempt => attempt.run_ref), [retained.execution.run_ref]);
  const retrySignal = new AbortController().signal;
  const beforeCheck = calls, beforeAccess = accessChecks;
  await retained.recheckRecipient(retrySignal);
  assert.equal(accessChecks, beforeAccess + 1);
  access = 'denied';
  await assert.rejects(retained.recheckRecipient(retrySignal), { code: 'actions.forbidden' });
  access = 'ok';
  unbindTeam();
  assert.throws(() => retained!.validateResult(), { code: 'actions.forbidden' }, "a detached team binding cannot commit a held answer");
  unbindTeam = bindTeamAi(teamHome, installation, authority);
  await assert.rejects(retained.recheckRecipient(retrySignal), { code: 'actions.forbidden' });
  assert.equal(calls, beforeCheck, "a receipt recheck cannot incur another generation");
  const running = pagesRequest();
  const accessRevoked = assert.rejects(running, { code: 'actions.forbidden' });
  await Promise.race([pagesWaiting.promise, running.then(() => assert.fail('the Pages model never started'))]);
  access = 'denied';
  pagesModel.resolve();
  await accessRevoked;
  assert.deepEqual(pagesDeltas, [], "a member who no longer has a seat receives neither buffered nor late text");
  assert.equal(calls, 4);
  await assert.rejects(pagesRequest(), { code: 'actions.forbidden' });
  assert.equal(calls, 4, 'a lost seat cannot start another Pages request');
  observation.layer.flush();
  const usage = observed(observation.layer, db => readRecords(db, { fact: 'agent.usage', project_id: 'fixture-project' }))?.value;
  assert.deepEqual(usage?.map(row => [row.actor.actor_id, row.work.run_id]), [['alice', 'fake-provider-run-3']]);
  const register = homePrompts(teamHome), pagesKey = `${pages.manifest.plugin_uuid}/pages.writing-assistant`;
  assert.equal(register.uses(pagesKey).length, 1);
  const pointer = `${ROLE_POINTER.owner_id}/${ROLE_POINTER.prompt_id}`;
  const notice = `${MATERIALS_NOTICE.owner_id}/${MATERIALS_NOTICE.prompt_id}`;
  assert.deepEqual(register.uses(notice).map(row => row.call_id), register.uses(pagesKey).map(row => row.call_id));
  const material = fencedMaterialText({ source: 'page', content: 'fixture question'.repeat(400) });
  for (const key of [pagesKey, 'system:team-ai/team-ai.reply']) {
    register.save(key, original, allowedEditor('alice'));
    for (const loseSeat of [true, false]) await t.test(`${key} overflow, lost seat=${loseSeat}`, async () => {
      access = 'ok';
      const keys = key === pagesKey ? [key, pointer, notice] : [key, pointer];
      const before = keys.map(name => register.uses(name).length);
      overflow = { key, attempts: [], loseSeat };
      const call = key === pagesKey
        ? port.complete(pages.manifest.plugin_uuid, { prompt_id: 'pages.writing-assistant', data: material.text }, {
          origin: { actor_id: 'workbench-local', audience: 'user', principal: { kind: 'human', entry: 'workbench' }, project_id: 'fixture-project', permissions: ['model:invoke'] },
          signal: new AbortController().signal, beforeDispatch: async () => {}, material_notice_offsets: material.material_notice_offsets,
        }) : ask(loseSeat ? 'retry-denied' : 'retry-success');
      if (loseSeat) await assert.rejects(call, { code: 'actions.forbidden' });
      else assert.equal((await call).text, 'fixture answer');
      assert.deepEqual(overflow.attempts, [
        { uses: before[0], inline: true, data: true, pointer: false },
        { uses: before[0], inline: false, data: key !== pagesKey, pointer: true },
      ], 'no use before the answer has a recipient, including the first inline send');
      assert.deepEqual(keys.map(name => register.uses(name).length), before.map(n => n + Number(!loseSeat)));
      if (!loseSeat) assert.equal(new Set(keys.map(name => register.uses(name)[0]!.call_id)).size, 1);
      if (key !== pagesKey) {
        const usageRows = teamAiUsage(loseSeat ? 'retry-denied' : 'retry-success');
        assert.equal(usageRows.length, loseSeat ? 0 : 1);
        if (!loseSeat) assert.equal(usageRows[0]?.outcome, 'succeeded');
      }
    });
  }
  overflow = undefined;
  for (const membership of ['retain','revoke'] as const) {
    access = 'ok';
    providerFailure = membership;
    const deltas: string[] = [...pagesDeltas];
    await assert.rejects(pagesRequest(), { code: membership === 'retain' ? 'plugin.model_failed' : 'actions.forbidden' });
    assert.deepEqual(pagesDeltas, deltas);
    observation.layer.flush();
    const rows = observed(observation.layer, db => readRecords(db, { fact: 'agent.usage', project_id: 'fixture-project' }))!.value;
    const failed = rows.filter(row => row.work.run_id === `fake-provider-run-${calls}`);
    assert.deepEqual(failed.map(row => row.detail.call_id).sort(), membership === 'retain' ? [0,1,2].map(i => `failure-${calls}-${i}`) : []);
    assert.ok(failed.every(row => row.outcome === 'failed'));
  }
  for (const membership of ['retain', 'revoke'] as const) await t.test(`BYOK provider failure records attempt usage only when membership=${membership}`, async () => {
    access = 'ok';
    providerFailure = membership;
    const requestId = `byok-failed-${membership}`;
    const beforeUses = register.uses('system:team-ai/team-ai.reply').length;
    try {
      if (membership === 'retain') {
        await assert.rejects(ask(requestId), error => error instanceof PrologueInferenceError && error.sdk_code === 'MODEL_HTTP_ERROR' && error.status === 503);
      } else {
        await assert.rejects(ask(requestId), { code: 'actions.forbidden' });
      }
      assert.equal(register.uses('system:team-ai/team-ai.reply').length, beforeUses);
      assert.deepEqual(teamAiInference(requestId), []);
      const failed = teamAiUsage(requestId);
      assert.deepEqual(failed.map(row => row.detail.call_id).sort(), membership === 'retain' ? [0, 1, 2].map(i => `failure-${calls}-${i}`) : []);
      assert.ok(failed.every(row => row.actor.actor_id === 'alice' && row.outcome === 'failed' && row.work.run_id === `fake-provider-run-${calls}`));
    } finally { providerFailure = undefined; }
  });
  await t.test('BYOK provider failure closing connection during membership recheck writes no team usage', async () => {
    access = 'ok';
    providerFailure = 'retain';
    const closing = new AbortController();
    const requestId = 'byok-failed-closed';
    const beforeUses = register.uses('system:team-ai/team-ai.reply').length;
    onModelReturn = () => {
      releaseAt = accessChecks + 1;
      afterReplyCheck = () => closing.abort();
    };
    try {
      await assert.rejects(ask(requestId, closing.signal), { name: 'AbortError' });
      assert.ok(closing.signal.aborted);
      assert.equal(register.uses('system:team-ai/team-ai.reply').length, beforeUses);
      assert.deepEqual(teamAiInference(requestId), []);
      assert.deepEqual(teamAiUsage(requestId), []);
    } finally { providerFailure = undefined; onModelReturn = undefined; releaseAt = -1; }
  });
  access = 'ok';
  providerFailure = undefined;
  register.reset('system:team-ai/team-ai.reply', allowedEditor('alice'));
  for (const source of ['page', 'connection'] as const) await t.test(`BYOK closes ${source} at final receipt`, async () => {
    const closing = new AbortController();
    const current = authority.assertCurrent;
    const requestId = `receipt-${source}`;
    const before = register.uses('system:team-ai/team-ai.reply').length;
    releaseAt = accessChecks + grantedChecks;
    afterReplyCheck = () => closing.abort();
    if (source === 'page') authority.assertCurrent = () => { current(); closing.signal.throwIfAborted(); };
    try {
      await assert.rejects(ask(requestId, source === 'connection' ? closing.signal : undefined), { name: 'AbortError' });
      assert.ok(closing.signal.aborted);
      assert.equal(register.uses('system:team-ai/team-ai.reply').length, before);
      observation.layer.flush();
      const results = observed(observation.layer, db => readRecords(db, { fact: 'agent.inference' }))?.value;
      assert.ok(!results?.some(row => row.work.run_id === requestId));
      assert.deepEqual(teamAiUsage(requestId), []);
    } finally { authority.assertCurrent = current; releaseAt = -1; }
  });
  await t.test('BYOK records usage when local model changes during generation or before validateResult', async () => {
    access = 'ok';
    try {
      const duringId = 'byok-config-during-model';
      const beforeDuring = register.uses('system:team-ai/team-ai.reply').length;
      onModelReturn = () => setActorModelEnabled(false);
      await assert.rejects(ask(duringId), { code: 'actions.configuration_changed' });
      onModelReturn = undefined;
      assert.equal(register.uses('system:team-ai/team-ai.reply').length, beforeDuring);
      assert.deepEqual(teamAiInference(duringId), []);
      const duringUsage = teamAiUsage(duringId);
      assert.equal(duringUsage.length, 1);
      assert.equal(duringUsage[0]?.actor.actor_id, 'alice');
      assert.equal(duringUsage[0]?.outcome, 'succeeded');
      assert.equal(duringUsage[0]?.detail.call_id, `fake-call-${calls}`);

      await setActorModelEnabled(true);
      const validateId = 'byok-config-before-validate';
      const beforeValidate = register.uses('system:team-ai/team-ai.reply').length;
      const targetCheck = accessChecks + grantedChecks;
      onAccessCheck = async count => { if (count === targetCheck) await setActorModelEnabled(false); };
      await assert.rejects(ask(validateId), { code: 'actions.configuration_changed' });
      onAccessCheck = undefined;
      assert.equal(register.uses('system:team-ai/team-ai.reply').length, beforeValidate);
      assert.deepEqual(teamAiInference(validateId), []);
      const validateUsage = teamAiUsage(validateId);
      assert.equal(validateUsage.length, 1);
      assert.equal(validateUsage[0]?.actor.actor_id, 'alice');
      assert.equal(validateUsage[0]?.outcome, 'succeeded');
      assert.equal(validateUsage[0]?.detail.call_id, `fake-call-${calls}`);
    } finally {
      onModelReturn = undefined;
      onAccessCheck = undefined;
      await setActorModelEnabled(true);
    }
  });
  await t.test('BYOK records usage when prompt accept throws without recording inference', async st => {
    access = 'ok';
    const requestId = 'byok-accept-failed';
    st.mock.method(register, 'recordUse', () => { throw new Error('prompt use failed'); });
    await assert.rejects(ask(requestId), { message: 'prompt use failed' });
    assert.deepEqual(teamAiInference(requestId), []);
    const usageRows = teamAiUsage(requestId);
    assert.equal(usageRows.length, 1);
    assert.equal(usageRows[0]?.actor.actor_id, 'alice');
    assert.equal(usageRows[0]?.outcome, 'succeeded');
    assert.equal(usageRows[0]?.detail.call_id, `fake-call-${calls}`);
  });
  await t.test("what takes the member's default may go on to the backup they confirmed, in team AI and for a plugin; what names a model keeps it", async () => {
    await setActorModelEnabled(true);
    onAccessCheck = undefined;
    access = 'ok';
    // Later in the member's own order than their default.
    await configure(actorHome, 'spare');
    keepModelSetting(actorHome, MODEL_FALLBACK_SETTING, { provider_id: 'spare', model_id: 'spare-model', confirmed_origin: 'https://spare.model.invalid' });
    const complete = (selection?: { provider_id: string; model_id: string }) => port.complete(pages.manifest.plugin_uuid, { prompt_id: 'pages.writing-assistant', data: material.text }, {
      origin: { actor_id: 'workbench-local', audience: 'user', principal: { kind: 'human', entry: 'workbench' }, project_id: 'fixture-project', permissions: ['model:invoke'] },
      signal: new AbortController().signal, beforeDispatch: async () => {}, material_notice_offsets: material.material_notice_offsets, ...(selection ? { selection } : {}),
    });
    backups.length = 0;
    await ask('with-backup');
    await complete();
    await complete({ provider_id: 'alice', model_id: 'alice-model' });
    assert.deepEqual(backups, ['https://spare.model.invalid/v1/chat/completions', 'https://spare.model.invalid/v1/chat/completions', undefined]);
    keepModelSetting(actorHome, MODEL_FALLBACK_SETTING, {});
  });
  await t.test("with the team's platform credits on, a member's own model is still theirs to name", async () => {
    await setActorModelEnabled(true);
    onAccessCheck = undefined;
    access = 'ok';
    const own = { provider_id: 'alice', model_id: 'alice-model' };
    saveManagedPreferences(teamHome, { active_track: 'managed' });
    const endCredits = bindManagedAccount(teamHome, { lease: authority.lease, assertCurrent: () => authority.lease.assertCurrent() });
    try {
      // The team's Home is where an Agent's round looks, so only the platform's are listed; what a call names is looked for in the member's own Home.
      assert.deepEqual([...new Set(port.choices().map(model => model.provider_id))], ['molis-managed']);
      assert.match(port.availability().runtime_label ?? '', /molis\/deepseek-flash$/);
      assert.equal(port.availability(own).runtime_label, 'alice · alice-model');
      const named = () => port.complete(pages.manifest.plugin_uuid, { prompt_id: 'pages.writing-assistant', data: material.text }, {
        origin: { actor_id: 'workbench-local', audience: 'user', principal: { kind: 'human', entry: 'workbench' }, project_id: 'fixture-project', permissions: ['model:invoke'] },
        signal: new AbortController().signal, beforeDispatch: async () => {}, material_notice_offsets: material.material_notice_offsets, selection: own,
      });
      const before = calls;
      assert.equal((await named()).text, 'fixture answer', "the fixture checks that alice's service and key are used");
      assert.equal(calls, before + 1);
      access = 'denied';
      await assert.rejects(named(), { code: 'actions.forbidden' });
      assert.equal(calls, before + 1, 'nothing is sent for someone who is no longer a member');
    } finally {
      access = 'ok';
      endCredits();
      saveManagedPreferences(teamHome, { active_track: 'byok' });
    }
  });
});

test('managed team AI cannot deliver a reply when the recipient leaves as the cloud request returns', async t => {
  useCloud(t);
  const { authority, page } = authorityFixture();
  const root = await mkdtemp(join(tmpdir(), 'team-managed-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const requestId = 'closed-after-response';
  t.mock.method(globalThis, 'fetch', async () => {
    afterAccessCheck(authority, () => page.abort());
    return Response.json({ requestId, actorUserId: 'alice', teamId: 'team', text: 'secret', label: 'AI' });
  });
  await assert.rejects(runTeamAi({ track: 'managed', requestId, prompt: 'question' }, authority, root, root, page.signal),
    { name: 'AbortError' });
  assert.equal(page.signal.aborted, true);
});

test('team HTTP rechecks the page before releasing an accepted reply', async t => {
  useCloud(t);
  const { authority, page } = authorityFixture();
  const root = await mkdtemp(join(tmpdir(), 'team-ai-web-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const requestId = 'close-before-http';
  const server = createServer((req, res) => {
    void handleTeamAiHttp(req, res, authority, root, root, page.signal).catch(error => {
      res.writeHead(error === page.signal.reason ? 409 : 500);
      res.end();
    });
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const send = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    assert.equal(url.href, 'https://sync.invalid/v1/team/ai/invoke');
    afterAccessCheck(authority, () => afterAccessCheck(authority, () => page.abort()));
    return Response.json({ requestId, actorUserId: 'alice', teamId: 'team', text: 'private reply', label: 'AI' });
  });
  const response = await send('http://127.0.0.1:' + address.port + '/api/team-ai', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ track: 'managed', requestId, prompt: 'question' }),
  });
  assert.equal(page.signal.aborted, true);
  assert.equal(response.status, 409);
  assert.equal(await response.text(), '');
});

test('a managed team answer cut at the output limit is marked as cut for the page', async t => {
  useCloud(t);
  const {authority, page} = authorityFixture();
  t.mock.method(globalThis, 'fetch', async (_url: URL, init: RequestInit) => {
    const {requestId} = JSON.parse(String(init.body));
    return Response.json({requestId,actorUserId:'alice',teamId:'team',text:'half an ans',label:'AI',truncated:true});
  });
  assert.equal((await invokeManaged(authority,{requestId:'cut-1',prompt:'question'},page.signal)).truncated,true);
});

test('team AI refreshes once with the same request body and localizes non-JSON upstream errors', async t => {
  useCloud(t);
  const {authority, page, rejected} = authorityFixture();
  const input = {requestId:'work-1',prompt:'question'};
  let fail = false;
  t.mock.method(globalThis, 'fetch', async (_url: URL, init: RequestInit) => {
    const headers = new Headers(init.headers);
    assert.equal(headers.get(TEAM_ID_HEADER),'team');
    if (fail) return new Response('<html>internal message</html>',{status:401});
    assert.deepEqual(JSON.parse(String(init.body)),input);
    return headers.get('authorization') === 'Bearer initial'
      ? new Response('<html>token expired</html>',{status:401})
      : Response.json({requestId:'work-1',actorUserId:'alice',teamId:'team',text:'answer',label:'AI'});
  });
  const whole = await invokeManaged(authority,input,page.signal);
  assert.deepEqual([whole.text, whole.truncated],['answer',false]);
  assert.deepEqual(rejected,[undefined,'initial']);
  fail = true;
  await assert.rejects(readTeamAiAccess(authority,page.signal),{code:'actions.unavailable'});
  assert.deepEqual(rejected,[undefined,'initial',undefined,'initial']);
});

test('only an invocation sent under the same account can be cancelled after its page closes', async t => {
  useCloud(t);
  for (const stop of ['page','account'] as const) await t.test(stop, async t => {
    const fixture = authorityFixture();
    const sent = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    const calls: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
      const {pathname} = new URL(url);
      calls.push(pathname);
      const body = JSON.parse(String(init.body));
      assert.equal(new Headers(init.headers).get(TEAM_ID_HEADER),'team');
      if (pathname === '/v1/team/ai/cancel') {
        assert.deepEqual(body,{requestId:'work-1'});
        assert.equal(init.signal?.aborted,false);
        cancelled.resolve();
        return Response.json({actorUserId:'alice',teamId:'team',...body});
      }
      assert.equal(pathname,'/v1/team/ai/invoke');
      const closed = new Promise<never>((_resolve,reject) =>
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason),{once:true}));
      sent.resolve();
      return closed;
    });
    const pending = invokeManaged(fixture.authority,{requestId:'work-1',prompt:'question'},fixture.page.signal);
    await sent.promise;
    fixture[stop].abort();
    await assert.rejects(pending, {name: 'AbortError'});
    if (stop === 'page') {
      await cancelled.promise;
      assert.deepEqual(calls,['/v1/team/ai/invoke','/v1/team/ai/cancel']);
    } else {
      assert.deepEqual(calls,['/v1/team/ai/invoke']);
      assert.deepEqual(fixture.rejected,[undefined]);
    }
  });
  await t.test('before dispatch', async t => {
    const {authority, page} = authorityFixture();
    const tokenRequested = Promise.withResolvers<void>();
    const token = Promise.withResolvers<string>();
    t.mock.method(authority.lease, 'accessToken', () => {
      tokenRequested.resolve();
      return token.promise;
    });
    const send = t.mock.method(globalThis, 'fetch', async () => assert.fail('An unsent invocation cannot be cancelled'));
    const pending = invokeManaged(authority,{requestId:'work-1',prompt:'question'},page.signal);
    await tokenRequested.promise;
    page.abort();
    token.resolve('initial');
    await assert.rejects(pending, {name: 'AbortError'});
    assert.equal(send.mock.callCount(),0);
  });
});

test('team Memory refreshes a write once and hides malformed gateway responses', async t => {
  useCloud(t);
  const {authority, rejected} = authorityFixture();
  const home = await realpath(await mkdtemp(join(tmpdir(),'team-memory-test-')));
  ensureStorageSpace(home, accountSpace(authority.lease,authority.teamId));
  t.after(async()=>{releaseHeldHomeSqlite(home);await rm(home,{recursive:true,force:true});});
  const server = createServer((req,res) => {
    void handleTeamMemoryHttp(req,res,new URL(req.url ?? '/','http://localhost'),{...authority,home});
  }).listen(0,'127.0.0.1');
  t.after(() => server.close());
  await once(server,'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const body = {teamId:'team',clientId:'memory-1',text:'Project decision',confirmed:true};
  const realFetch = globalThis.fetch;
  let fail = false;
  t.mock.method(globalThis, 'fetch', async (url: URL | string, init: RequestInit) => {
    if (new URL(url).origin !== 'https://sync.invalid') return realFetch(url,init);
    if (fail) return new Response('<html>private gateway error</html>',{status:502});
    assert.equal(new URL(url).pathname,'/v1/team-memory/publish');
    assert.deepEqual(JSON.parse(String(init.body)),body);
    return new Headers(init.headers).get('authorization') === 'Bearer initial'
      ? new Response(null,{status:401}) : Response.json({id:'a'.repeat(64)});
  });
  const post = () => fetch('http://127.0.0.1:' + address.port + '/api/team-memory/publish',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),
  });
  const published = await post();
  assert.equal(published.status,200);
  assert.deepEqual(await published.json(),{id:'a'.repeat(64)});
  assert.deepEqual(rejected,[undefined,'initial']);
  fail = true;
  const unavailable = await post();
  assert.equal(unavailable.status,503);
  assert.deepEqual(await unavailable.json(), { code: "team_memory.unavailable", text_key: "common.error.unavailable", error: readErrorWord("common.error.unavailable") });
  assert.deepEqual(rejected,[undefined,'initial',undefined]);
});

test('team Memory preserves prefix/path/JSON/whitespace text and strips ordinary unknown fields while blocking sensitive refs', async t => {
  useCloud(t);
  const {authority} = authorityFixture();
  const home = await realpath(await mkdtemp(join(tmpdir(),'team-memory-tolerant-')));
  ensureStorageSpace(home, accountSpace(authority.lease,authority.teamId));
  t.after(async()=>{releaseHeldHomeSqlite(home);await rm(home,{recursive:true,force:true});});
  const server = createServer((req,res) => {
    void handleTeamMemoryHttp(req,res,new URL(req.url ?? '/','http://localhost'),{...authority,home});
  }).listen(0,'127.0.0.1');
  t.after(() => server.close());
  await once(server,'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const forwarded: Record<string, unknown>[] = [];
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url: URL | string, init: RequestInit) => {
    if (new URL(url).origin !== 'https://sync.invalid') return realFetch(url,init);
    forwarded.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return Response.json({id:'b'.repeat(64)});
  });
  const post = (body: Record<string, unknown>) => fetch('http://127.0.0.1:' + address.port + '/api/team-memory/publish',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({teamId:'team',confirmed:true,...body}),
  });
  for (const [id, text, extra] of [
    ['prefix','system.personalMemory:private',{}],
    ['path','/Users/alice/notes.md',{}],
    ['json',JSON.stringify({appearance:{value:'private'}}),{}],
    ['space','  Keep spaces  ',{futureFlag:'v2'}],
  ] as const) {
    const res = await post({clientId:'ok-' + id,text,...extra});
    assert.equal(res.status,200);
    assert.deepEqual(forwarded.at(-1),{teamId:'team',clientId:'ok-' + id,confirmed:true,text});
  }
  const before = forwarded.length;
  let deepNested: Record<string, unknown> = { leaf: 1 };
  for (let i = 0; i < 101; i++) deepNested = { future: deepNested };
  for (const bad of [
    {clientId:'unconfirmed',text:'ok',confirmed:false},
    {clientId:'blank',text:'   '},
    {clientId:'ref',text:'ok',personal_memory:'mem-1'},
    {clientId:'secret',text:'ok',nested:{client_secret:'s'}},
    {clientId:'spoof',text:'ok',userId:'victim'},
    {clientId:'secrets',text:'ok',secrets:['s']},
    {clientId:'tokens',text:'ok',tokens:['t']},
    {clientId:'cookies',text:'ok',cookies:['c']},
    {clientId:'authTokens',text:'ok',authTokens:['t']},
    {clientId:'userSecrets',text:'ok',userSecrets:['s']},
    {clientId:'passcodes',text:'ok',passcodes:['123456']},
    {clientId:'proofs',text:'ok',proofs:['p']},
    {clientId:'jwt',text:'ok',jwt:'eyJ'},
    {clientId:'sshKey',text:'ok',sshKey:'ssh-ed25519'},
    {clientId:'signingKey',text:'ok',signingKey:'k'},
    {clientId:'deep',text:'ok',extra:deepNested},
  ]) {
    const res = await post(bad);
    assert.equal(res.status,400);
    assert.equal((await res.json()).text_key,'common.error.invalid');
  }
  // Past what one memory may hold it is refused too, and says how much that is; to the byte it goes through whole.
  const huge = await post({clientId:'huge',text:'x'.repeat(16_001)});
  assert.equal(huge.status,413);
  const said = await huge.json();
  assert.equal(said.text_key,'common.error.request-too-large');
  assert.match(said.error,/16,?000/);
  assert.equal(forwarded.length,before);
});

test('team status handles non-JSON refusals and preserves explicit revocation', async t => {
  useCloud(t);
  const {authority} = authorityFixture();
  let revoke = false;
  t.mock.method(globalThis, 'fetch', async () => revoke
    ? Response.json({error:'TEAM_SEAT_REVOKED'},{status:403})
    : new Response('<html>gateway error</html>',{status:502}));
  await assert.rejects(readTeamStatus(authority.lease,authority.teamId), {message:'SYNC_TEAM_UNAVAILABLE'});
  revoke = true;
  await assert.rejects(readTeamStatus(authority.lease,authority.teamId), TeamAccessRevoked);
});

test('human votes retry the exact ballot once on 401, never on refusal or after switching accounts', async t=>{
  useCloud(t);
  const {authority:{lease,teamId,assertCurrent},rejected,account}=authorityFixture();
  const ballot={projectId:'p',reviewId:'r',version:'v1',choice:'yes'};
  const vote=()=>castTeamApproval(lease,teamId,ballot,assertCurrent);
  let status=401;
  const send=t.mock.method(globalThis,'fetch',async (url:URL,init:RequestInit)=>{
    assert.equal(url.pathname,'/v1/team/approvals/vote');
    assert.equal(new Headers(init.headers).get(TEAM_ID_HEADER),teamId);
    assert.deepEqual(JSON.parse(String(init.body)),ballot);
    if(status===401 && new Headers(init.headers).get('Authorization')==='Bearer refreshed')
      return Response.json({userId:'alice',votes:2});
    if(status===502) return new Response('<html>private</html>',{status});
    if(status===200) return Response.json({userId:'someone-else',votes:3});
    return Response.json({}, {status});
  });
  assert.equal(await vote(),2);
  assert.deepEqual(rejected,[undefined,'initial']);
  for(const [code,reason] of [[403,'actions.forbidden'],[409,'actions.conflict'],[502,'actions.unavailable'],[200,'actions.unavailable']] as const){
    status=code;
    const before=send.mock.callCount();
    await assert.rejects(vote(),{code:reason});
    assert.equal(send.mock.callCount(),before+1);
  }
  send.mock.mockImplementationOnce(async()=>{account.abort();return new Response(null,{status:401});});
  const before=send.mock.callCount();
  await assert.rejects(vote(),{name:'AbortError'});
  assert.equal(send.mock.callCount(),before+1);
});

test('only the original account can resume an uncertain team publication after Host restart', async t=>{
  useCloud(t);
  const {authority}=authorityFixture();
  const home=await realpath(await mkdtemp(join(tmpdir(),'team-memory-reopen-')));
  ensureStorageSpace(home,accountSpace(authority.lease,authority.teamId));
  let userId='alice';
  const listen=async()=>{
    const server=createServer((req,res)=>{
      void handleTeamMemoryHttp(req,res,new URL(req.url ?? '/','http://localhost'),{
        ...authority,home,lease:{...authority.lease,userId},
      });
    }).listen(0,'127.0.0.1');
    await once(server,'listening');
    const address=server.address();assert.ok(address&&typeof address!=='string');
    return {base:'http://127.0.0.1:'+address.port+'/api/team-memory',async close(){
      await new Promise<void>(resolve=>server.close(()=>resolve()));
      releaseHeldHomeSqlite(home);
    }};
  };
  let host=await listen();
  t.after(async()=>{await host.close();await rm(home,{recursive:true,force:true});});
  const request=(action:string,body?:object)=>fetch(host.base+action,body ? {
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({teamId:'team',...body}),
  }:{});
  const pending=async()=>(await (await request('?teamId=team')).json()).pending;
  const realFetch=globalThis.fetch;
  const remote=new Map<string,string|null>();
  let failure:'before'|'after'|'denied'|'invalid'|undefined='after', sends=0;
  t.mock.method(globalThis,'fetch',async (url:URL|string,init:RequestInit)=>{
    if(new URL(url).origin!=='https://sync.invalid')return realFetch(url,init);
    if(!init.body)return Response.json({teamId:'team',viewerUserId:userId,entries:[],removed:[],cursor:0,hasMore:false});
    assert.equal(new URL(url).pathname,'/v1/team-memory/publish');
    const {clientId,text,confirmed}=JSON.parse(String(init.body));
    assert.equal(confirmed,true); sends++;
    if(failure==='denied')return Response.json({error:'TEAM_POLICY_DENIED'},{status:403});
    if(failure==='invalid')return Response.json({id:'wrong'});
    if(failure==='before')throw new Error('request lost');
    if(!remote.has(clientId))remote.set(clientId,text);
    if(failure==='after')throw new Error('reply lost');
    if(remote.get(clientId)!==text)return Response.json({error:'TEAM_PUBLICATION_CHANGED'},{status:409});
    return Response.json({id:'a'.repeat(64)});
  });
  const publication={clientId:'first',confirmed:true,text:'确认过的内容'};
  assert.equal((await request('/publish',publication)).status,503);
  await host.close(); host=await listen();
  assert.deepEqual(await pending(),[{clientId:'first',text:publication.text}]);
  failure=undefined;
  userId='bob';
  assert.deepEqual(await pending(),[]);
  assert.equal((await request('/retry',{clientId:'first'})).status,409);
  assert.equal(sends,1);
  userId='alice';
  for(const reason of ['denied','invalid'] as const){
    failure=reason;
    assert.equal((await request('/retry',{clientId:'first'})).status,reason==='denied'?403:503);
    assert.deepEqual(await pending(),[{clientId:'first',text:publication.text}]);
  }
  failure=undefined;
  assert.equal((await request('/publish',{...publication,text:'changed locally'})).status,409);
  assert.equal((await request('/retry',{clientId:'first'})).status,200);
  assert.deepEqual(await pending(),[]);
  assert.equal(remote.size,1);
  for(const changed of ['admin edit',null]){
    failure='after';
    const clientId=changed ? 'edited' : 'withdrawn';
    assert.equal((await request('/publish',{...publication,clientId})).status,503);
    failure=undefined;
    remote.set(clientId,changed);
    assert.equal((await request('/retry',{clientId})).status,409);
    assert.equal(remote.get(clientId),changed);
    assert.deepEqual(await pending(),[]);
  }
  failure='before';
  assert.equal((await request('/publish',{...publication,clientId:'again'})).status,503);
  assert.equal(remote.has('again'),false);
  failure=undefined;
  assert.equal((await request('/retry',{clientId:'again'})).status,200);
  assert.equal(remote.get('again'),publication.text);
  assert.equal(remote.size,4);
});
