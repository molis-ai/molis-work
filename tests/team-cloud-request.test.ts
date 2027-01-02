import "./fixtures/host-provisions.js";
import { readErrorWord, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { extractFencedMaterials } from './fixtures/fenced-materials.js';
import { allowedEditor } from './fixtures/agent-prompts.js';
import { PrologueInferenceError, ROLE_POINTER } from '@molis-ai/molis-work-service-agent-host';
import { fencedMaterialText, MATERIALS_NOTICE, promptCallData } from '@molis-ai/molis-work-contracts/platform/model-prompts';
import assert from 'node:assert/strict';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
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
import { respondLocalWebRefusal } from '../apps/local-host/dist/web-http.js';
import { castTeamApproval } from '../apps/local-host/dist/team-spaces.js';
import { handleTeamMemoryHttp } from '../apps/local-host/dist/team-memory-http.js';
import { accountReplicaHome, accountSpace, prepareAccountReplicaHome, readTeamStatus, TeamAccessRevoked } from '../apps/local-host/dist/team-spaces.js';
import { keepModelSetting } from './fixtures/model-settings.js';
import { observed } from './fixtures/observation-block.js';
import { createPrologueNodeAdapter } from '@molis-ai/molis-work-service-agent-host';
import { sameProjectBoards } from './fixtures/board-permission.js';
import { testPermissionService } from './fixtures/test-permissions.js';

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

test('Team AI rejects member keys and releases managed plugin answers only to the original recipient', { timeout: 20_000 }, async t => {
  useCloud(t);
  const installation = await realpath(await mkdtemp(join(tmpdir(), 'team-ai-test-')));
  const backend = process.env.MOLIS_WORK_SECRET_BACKEND;

  const pagesModel = Promise.withResolvers<void>();
  let closeObservation: (() => void) | undefined;
  let unbind: (() => void) | undefined;
  let unbindTeam: (() => void) | undefined;
  t.after(async () => {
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
  const peerRef = await configure(peerHome, 'bob');
  await configure(teamHome, 'team');
  const observation = createHostObservation(teamHome);
  closeObservation = () => observation.close();
  let access: 'ok' | 'denied' | 'wrong-user' = 'denied';
  let accessChecks = 0;
  let revision = 'v1';
  const refusedInvocations: number[] = [];
  const pagesDeltas: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    if (url.pathname === '/v1/team/ai/invoke') {
      const { requestId, prompt } = JSON.parse(String(init.body));
      const headers = new Headers(init.headers);
      assert.equal(headers.get(TEAM_ID_HEADER), 'team');
      if (requestId === 'summary') {
        assert.equal(headers.get('x-molis-project-id'), 'p');
        assert.equal(headers.get('x-molis-project-source'), 'discussion');
        assert.equal(prompt, 'fixture question');
        return Response.json({ requestId, actorUserId: 'alice', teamId: 'team', text: 'brief', label: 'AI' });
      }
      const status = Number(requestId.split('-')[1]);
      refusedInvocations.push(status);
      return Response.json({ error: status === 402 ? 'TEAM_AI_CREDITS_INSUFFICIENT' : 'TEAM_AI_UNAVAILABLE' }, { status });
    }
    assert.equal(url.href, 'https://sync.invalid/v1/team/ai/access');
    const headers = new Headers(init.headers);
    assert.equal(headers.get('authorization'), 'Bearer initial');
    assert.equal(headers.get(TEAM_ID_HEADER), 'team');
    assert.deepEqual(JSON.parse(String(init.body)), {});
    accessChecks++;
    if (access === 'denied') return Response.json({ error: 'TEAM_AI_DENIED' }, { status: 403 });
    return Response.json({ userId: access === 'wrong-user' ? 'bob' : 'alice', teamId: 'team', displayName: 'Alice', accessRevision: revision });
  });
  let overflow: { key: string; instructions: string; attempts: Array<{ uses: number; inline: boolean; data: boolean; pointer: boolean }>; mode: 'unknown-fee' | 'lose-seat' | 'retain' } | undefined;
  const original = "Keep these instructions on every retry. ".repeat(100).trim();
  let calls = 0;
  let providerFailure: 'retain' | 'revoke' | 'credits' | undefined;
  /** The backup each call was given, by the address it would go to. */
  const backups: (string | undefined)[] = [];
  const pagesWaiting = Promise.withResolvers<AbortSignal>();
  const unexpectedInference = async () => { throw new Error('unexpected inference path'); };
  unbind = bindPrologueInference(teamHome, {
    completeText: unexpectedInference, generateImages: unexpectedInference, transcribe: unexpectedInference, evaluateTypeSafe: unexpectedInference, probeModel: unexpectedInference,
    async completeTextResult(input) {
      await input.beforeDispatch?.();
      calls++;
      backups.push(input.fallback?.[0]?.endpoint);
      assert.equal(input.endpoint, 'https://sync.invalid/v1/ai/team/team/chat/completions');
      assert.equal(input.model, 'molis/deepseek-flash');
      assert.equal(await input.resolveCredential('molis-account-session'), 'initial');
      for (const ref of [actorRef, peerRef]) {
        assert.equal(await input.resolveCredential(ref), null);
        assert.equal(await input.resolveCredential(`primary:${ref}`), null);
      }
      if (providerFailure === 'credits') throw new PrologueInferenceError('MODEL_HTTP_ERROR', 'Team credits insufficient', 402);
      if (overflow) {
        const { key, attempts, instructions, mode } = overflow;
        attempts.push({ uses: homePrompts(teamHome).uses(key).length, inline: Boolean(input.system?.includes(instructions)),
          data: input.prompt.includes('fixture question'), pointer: input.instruction_pages?.get(key) === instructions });
        if (mode === 'unknown-fee') throw new PrologueInferenceError('MODEL_CONTEXT_OVERFLOW', 'the provider has a smaller window', 400);
        const source = input.text_materials?.find(row => row.delivery === 'on-demand' && row.text === oversized.text);
        assert.ok(source && input.pageSelection);
        // The next send carries the selected instruction and the first page with its material notice.
        input.pageSelection.instruction(key);
        input.pageSelection.material(source.material_id, 0, 1024);
        await input.beforeDispatch?.();
        if (mode === 'lose-seat') access = 'denied';
      } else {
        assert.match(input.prompt, /fixture question/);
        if (calls <= 2) {
          assert.deepEqual(extractFencedMaterials(input.prompt)?.data, { source: 'pages.writing-assistant', text: 'fixture question' });
          assert.ok(!input.system?.includes('fixture question'));
        }
      }
      if (calls === 1) {
        input.onProgress?.({ type: "text-delta", text: "fixture " });
        input.onProgress?.({ type: "text-delta", text: "answer" });
      }
      if (calls === 2) {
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
        throw new PrologueInferenceError('MODEL_HTTP_ERROR', 'Provider unavailable', 503, failed);
      }
      input.onReceipt?.(receipt);
      return receipt;
    },
  });
  const releaseManaged = bindManagedAccount(teamHome, { lease: authority.lease, assertCurrent: () => authority.lease.assertCurrent() });
  t.after(releaseManaged);
  for (const actor of ['alice', 'bob']) {
    const { lease } = authority;
    const caller = { ...authority, lease: { ...lease, userId: actor } };
    await assert.rejects(runTeamAi({ track: 'byok', requestId: actor, prompt: 'fixture question' }, caller, installation,
      teamHome, new AbortController().signal), { code: 'actions.input_invalid' });
    for (const source of ['guidance', 'discussion']) {
      await assert.rejects(runTeamAi({ track: 'byok', requestId: 'project-' + actor, prompt: 'fixture question', source, projectId: 'p', teamId: 'team' },
        caller, installation, teamHome, new AbortController().signal), { code: 'actions.input_invalid' });
    }
  }
  access = 'ok';
  assert.equal(calls, 0);
  assert.equal(accessChecks, 0);
  assert.deepEqual(refusedInvocations, []);
  const assertCreditsRefusal = (error: unknown) => {
    respondLocalWebRefusal({ respond(status, body) {
      assert.equal(status, 400);
      assert.deepEqual(body.details, { status: 402 });
      assert.equal(body.code, 'model_provider.credits_insufficient');
      assert.equal(body.text_key, 'workbench.settings-models.managed-low-credits');
      assert.equal(body.error, readWorkbenchText(body.text_key));
    } }, error);
    return true;
  };
  for (const source of [undefined, 'discussion'] as const) {
    await t.test(`team credits refusal for ${source ?? 'chat'}`, async () => {
      const input = { track: 'managed', requestId: 'failed-402-' + (source ?? 'chat'), prompt: 'fixture question',
        ...(source && { source, projectId: 'p', teamId: 'team' }) };
      await assert.rejects(runTeamAi(input, authority, installation, teamHome, new AbortController().signal), assertCreditsRefusal);
      assert.equal(calls, 0);
    });
  }
  await assert.rejects(runTeamAi({ track: 'managed', requestId: 'failed-503', prompt: 'fixture question' },
    authority, installation, teamHome, new AbortController().signal), { code: 'actions.unavailable' });
  assert.equal(calls, 0);
  assert.deepEqual(refusedInvocations, [402, 402, 503]);
  const summary = await runTeamAi({ track: 'managed', requestId: 'summary', prompt: 'fixture question', source: 'discussion', projectId: 'p', teamId: 'team' },
    authority, installation, teamHome, new AbortController().signal);
  assert.equal(summary.text, 'brief');
  assert.equal(calls, 0);
  // Pages' declared prompt uses the same Host model port the Runtime supplies to enabled plugins.
  const pages = createPagesPlugin();
  // As the Host does when it starts the plugin: only a registered prompt can be sent.
  registerPluginAgentDefinitions(pluginHomeFor(teamHome), pages, 'pages-fixture-install');
  const port = createPluginModelPort(pluginHomeFor(teamHome), () => pluginPrompts(pages));
  let retained: Awaited<ReturnType<typeof port.complete>> | undefined;
  let projectAllowed = true;
  const pagesRequest = (signal = new AbortController().signal, afterDelta?: (index: number) => void) => runPagesAi({ command: 'summarize', text: 'fixture question' },
    async prompt => {
      // This fixture calls the Host port directly. Project Pages' data and evidence exactly once, as the Runtime does.
      const data = promptCallData(prompt);
      const result = await port.complete(pages.manifest.plugin_uuid, { prompt_id: prompt.prompt_id, data: data.text }, {
        material_notice_offsets: data.material_notice_offsets,
        origin: { actor_id: 'workbench-local', audience: 'user', principal: { kind: 'human', entry: 'workbench' }, project_id: 'fixture-project', permissions: ['model:invoke'] },
        signal, beforeDispatch: async () => {
          signal.throwIfAborted();
          if (!projectAllowed) throw new ActionError('actions.forbidden', 'Project access revoked', { text_key: 'common.error.forbidden' });
        }, onText: delta => {
          pagesDeltas.push(delta);
          afterDelta?.(pagesDeltas.length);
        },
      });
      retained = result;
      return result;
    });
  assert.deepEqual([...new Set(port.choices().map(model => model.provider_id))], ['molis-managed']);
  assert.match(port.availability().runtime_label ?? '', /molis\/deepseek-flash$/);
  access = 'denied';
  await assert.rejects(pagesRequest(), { code: 'actions.forbidden' });
  access = 'wrong-user';
  await assert.rejects(pagesRequest(), { code: 'actions.forbidden' });
  access = 'ok';
  assert.equal(calls, 0);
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
  revision = '';
  await assert.rejects(retained.recheckRecipient(retrySignal), { code: 'actions.forbidden' });
  revision = 'v2';
  await assert.rejects(retained.recheckRecipient(retrySignal), { code: 'actions.forbidden' });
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
  revision = 'v3';
  pagesModel.resolve();
  await accessRevoked;
  assert.deepEqual(pagesDeltas, [], "a member who no longer has a seat receives neither buffered nor late text");
  assert.equal(calls, 2);
  access = 'denied';
  await assert.rejects(pagesRequest(), { code: 'actions.forbidden' });
  assert.equal(calls, 2, 'a lost seat cannot start another Pages request');
  access = 'ok';
  revision = '';
  await assert.rejects(pagesRequest(), { code: 'actions.forbidden' });
  assert.equal(calls, 2);
  revision = 'v4';
  observation.layer.flush();
  const usage = observed(observation.layer, db => readRecords(db, { fact: 'agent.usage', project_id: 'fixture-project' }))?.value;
  assert.deepEqual(usage?.map(row => [row.actor.actor_id, row.work.run_id]), [['alice', 'fake-provider-run-1']]);
  const register = homePrompts(teamHome), pagesKey = `${pages.manifest.plugin_uuid}/pages.writing-assistant`;
  assert.equal(register.uses(pagesKey).length, 1);
  const pointer = `${ROLE_POINTER.owner_id}/${ROLE_POINTER.prompt_id}`;
  const notice = `${MATERIALS_NOTICE.owner_id}/${MATERIALS_NOTICE.prompt_id}`;
  assert.deepEqual(register.uses(notice).map(row => row.call_id), register.uses(pagesKey).map(row => row.call_id));
  const material = fencedMaterialText({ source: 'page', content: 'fixture question'.repeat(400) });
  const keys = [pagesKey, pointer, notice];
  const overflowDeltas: string[] = [];
  const completePage = (page: typeof material) => port.complete(pages.manifest.plugin_uuid, { prompt_id: 'pages.writing-assistant', data: page.text }, {
    origin: { actor_id: 'workbench-local', audience: 'user', principal: { kind: 'human', entry: 'workbench' }, project_id: 'fixture-project', permissions: ['model:invoke'] },
    signal: new AbortController().signal, beforeDispatch: async () => {}, material_notice_offsets: page.material_notice_offsets,
    onText: delta => { overflowDeltas.push(delta); },
  });
  register.save(pagesKey, original, allowedEditor('alice'));
  await t.test('Pages sends once when provider overflow leaves the charge unknown', async () => {
    access = 'ok';
    const before = keys.map(name => register.uses(name).length);
    const sent = calls;
    overflow = { key: pagesKey, instructions: original, attempts: [], mode: 'unknown-fee' };
    await assert.rejects(completePage(material), { code: 'plugin.model_failed', details: { reason: 'model_provider.context_overflow' } });
    assert.equal(calls, sent + 1);
    assert.deepEqual(overflow.attempts, [{ uses: before[0], inline: true, data: true, pointer: false }]);
    assert.deepEqual(keys.map(name => register.uses(name).length), before);
    assert.deepEqual(overflowDeltas, []);
    observation.layer.flush();
    assert.deepEqual(observed(observation.layer, db => readRecords(db, { fact: 'agent.usage', project_id: 'fixture-project' }))?.value, usage);
  });
  // Exceed the managed window and instruction budget before dispatch, without a paid inline attempt.
  const oversized = fencedMaterialText({ source: 'page', content: 'fixture question'.repeat(210_000) });
  const instructions = original.repeat(20);
  register.save(pagesKey, instructions, allowedEditor('alice'));
  for (const loseSeat of [true, false]) await t.test(`${pagesKey} preflight references, lost seat=${loseSeat}`, async () => {
    access = 'ok';
    const before = keys.map(name => register.uses(name).length);
    overflow = { key: pagesKey, instructions, attempts: [], mode: loseSeat ? 'lose-seat' : 'retain' };
    const call = completePage(oversized);
    if (loseSeat) {
      await assert.rejects(call, { code: 'actions.forbidden' });
      assert.deepEqual(overflowDeltas, []);
    } else assert.equal((await call).text, 'fixture answer');
    assert.deepEqual(overflow.attempts, [
      { uses: before[0], inline: false, data: false, pointer: true },
    ], 'no use before the answer has a recipient');
    assert.deepEqual(keys.map(name => register.uses(name).length), before.map(n => n + Number(!loseSeat)));
    if (!loseSeat) assert.equal(new Set(keys.map(name => register.uses(name)[0]!.call_id)).size, 1);
  });
  overflow = undefined;
  register.save(pagesKey, original, allowedEditor('alice'));
  for (const membership of ['retain', 'revoke'] as const) {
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
  access = 'ok';
  await t.test('Pages preserves the team credits refusal without personal inference', async () => {
    providerFailure = 'credits';
    const before = calls;
    const deltas = [...pagesDeltas];
    await assert.rejects(pagesRequest(), assertCreditsRefusal);
    assert.equal(calls, before + 1);
    assert.deepEqual(backups.slice(before), [undefined]);
    assert.deepEqual(pagesDeltas, deltas);
  });
  providerFailure = undefined;
  await t.test('team plugin cannot use a member default, backup or explicit provider', async t => {
    await configure(actorHome, 'spare');
    keepModelSetting(actorHome, MODEL_FALLBACK_SETTING, { provider_id: 'spare', model_id: 'spare-model', confirmed_origin: 'https://spare.model.invalid' });
    const complete = (selection?: { provider_id: string; model_id: string }) => port.complete(pages.manifest.plugin_uuid, { prompt_id: 'pages.writing-assistant', data: material.text }, {
      origin: { actor_id: 'workbench-local', audience: 'user', principal: { kind: 'human', entry: 'workbench' }, project_id: 'fixture-project', permissions: ['model:invoke'] },
      signal: new AbortController().signal, beforeDispatch: async () => {}, material_notice_offsets: material.material_notice_offsets, ...(selection ? { selection } : {}),
    });
    backups.length = 0;
    const before = calls;
    await complete();
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(pagesRequest(controller.signal), { name: 'AbortError' });
    assert.equal(calls, before + 1);
    for (const provider_id of ['alice', 'spare', 'bob', 'team']) {
      const selection = { provider_id, model_id: provider_id + '-model' };
      assert.equal(port.availability(selection).available, false);
      await assert.rejects(complete(selection), { code: 'actions.forbidden' });
    }
    assert.equal(calls, before + 1);
    assert.deepEqual(backups, [undefined]);
    assert.throws(() => saveManagedPreferences(teamHome, { active_track: 'byok' }), { code: 'actions.forbidden' });
    await t.test('Pages rechecks the original grant between buffered deliveries', async t => {
      unbind?.();
      const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,
        app: { appId: 'io.molis.pages.test', appVersion: '1.0.0' }, storageRoot: join(installation, 'sdk'),
        modelConfiguration: async () => { throw new Error('unexpected model selection'); } });
      t.after(() => adapter.close());
      let parts = ['fixture ', 'answer'];
      let requests = 0;
      const server = createServer(async (req, res) => {
        for await (const _ of req) { /* consume the complete request */ }
        requests++;
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const frame = (delta: object, finish_reason: string | null = null) =>
          'data: ' + JSON.stringify({ id: 'pages-' + requests, object: 'chat.completion.chunk', model: 'molis/deepseek-flash',
            choices: [{ index: 0, delta, finish_reason }], ...(finish_reason && { usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 } }) }) + '\n\n';
        res.end(parts.map((content, i) => frame({ ...(!i && { role: 'assistant' }), content })).join('') + frame({}, 'stop') + 'data: [DONE]\n\n');
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      t.after(() => { server.closeAllConnections(); server.close(); });
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      unbind = bindPrologueInference(teamHome, { ...adapter.inference, completeTextResult(input) {
        assert.equal(input.endpoint, 'https://sync.invalid/v1/ai/team/team/chat/completions');
        return adapter.inference.completeTextResult({ ...input, endpoint: 'http://127.0.0.1:' + address.port + '/chat/completions' });
      } });
      const usageCount = () => {
        observation.layer.flush();
        return observed(observation.layer, db => readRecords(db, { fact: 'agent.usage', project_id: 'fixture-project' }))!.value.length;
      };
      for (const change of ['seat', 'project', 'regrant', 'long-regrant', 'single-regrant', 'second-regrant'] as const) await t.test(change, async () => {
        parts = change === 'single-regrant' ? ['fixture '] : ['fixture ', 'answer'];
        if (change === 'long-regrant' || change === 'second-regrant') parts.push(...Array<string>(605).fill('文'.repeat(64)));
        projectAllowed = true;
        access = 'ok';
        revision = 'before-' + change;
        pagesDeltas.length = 0;
        const before = requests, uses = register.uses(pagesKey).length, recorded = usageCount(), previous = retained;
        const revokeAt = change === 'second-regrant' ? 2 : 1;
        await assert.rejects(pagesRequest(undefined, index => {
          if (index !== revokeAt) return;
          if (change === 'seat') access = 'denied';
          else if (change === 'project') projectAllowed = false;
          else revision = 'after-' + change;
        }), { code: 'actions.forbidden' });
        assert.equal(pagesDeltas.length, revokeAt);
        assert.equal(pagesDeltas[0], 'fixture ');
        if (revokeAt === 2) assert.ok(pagesDeltas.join('').length < parts.join('').length);
        assert.equal(retained, previous);
        assert.equal(register.uses(pagesKey).length, uses);
        assert.equal(usageCount(), recorded);
        assert.equal(requests, before + 1);
      });
      const callbackError = new Error('page callback stopped');
      pagesDeltas.length = 0;
      await assert.rejects(pagesRequest(undefined, () => { throw callbackError; }), error => error === callbackError);
      for (const count of [2, 605]) {
        parts = count === 2 ? ['fixture ', 'answer'] : Array<string>(count).fill('文'.repeat(64));
        pagesDeltas.length = 0;
        const checks = accessChecks, before = requests, recorded = usageCount(), uses = register.uses(pagesKey).length;
        const answer = await pagesRequest();
        assert.equal(answer.text, parts.join(''));
        assert.equal(pagesDeltas.join(''), answer.text);
        if (count === 2) assert.deepEqual(pagesDeltas, parts);
        else assert.ok(pagesDeltas.length > 2 && pagesDeltas.length < 20);
        assert.ok(accessChecks - checks < 20);
        assert.equal(requests, before + 1);
        assert.ok(retained?.execution);
        assert.equal(retained.execution.attempts?.length, 1);
        assert.equal(usageCount(), recorded + 1);
        assert.equal(register.uses(pagesKey).length, uses + 1);
        retained.validateResult();
        await retained.recheckRecipient!(new AbortController().signal);
      }
    });
    releaseManaged();
    await assert.rejects(complete(), { code: 'actions.model_required' });
    assert.equal(calls, before + 1, 'an unavailable platform cannot start another request');
    keepModelSetting(actorHome, MODEL_FALLBACK_SETTING, {});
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
