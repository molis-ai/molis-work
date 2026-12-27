import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionService } from "@molis-ai/molis-work-kernel";
import {
  abortPluginActivationCalls,
  isPluginRaised,
  NativePluginExecutor,
  platformClient,
  platformRefusal,
  pluginRaised,
  pluginRefusalDoor,
  PluginRuntime,
  refusingActivation,
} from "@molis-ai/molis-work-plugin-runtime";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { installHostUiText, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { composeAgentHost, createPluginPlatform, partitionPluginScope } from "@molis-ai/molis-work-app-local-host/testing";
import { assistantFailure } from "../apps/local-host/dist/assistant/assistant-errors.js";
import { savedFailure } from "../apps/local-host/dist/assistant/assistant-errors.js";
import { connectorUsagesHandler, connectorUsagesSwitchHandler } from "@molis-ai/molis-work-service-connectors/testing";
import { pluginStopped } from "../apps/local-host/dist/extension-host/extension-host.js";
import { pluginAgentsFor } from "../apps/local-host/dist/plugin-agent-service.js";
import { issuePluginCaller } from "../apps/local-host/dist/plugin-callers.js";
import { pluginReviewsFor, pluginSourceRunResolver } from "../apps/local-host/dist/plugin-reviews-service.js";
import { gatewayActionErrorResponse, localizeActionErrorResponse, readErrorWord } from "@molis-ai/molis-work-host-base";
import { agentPrompt, bodiesOf, declarationsOf, declaredPrompts } from "./fixtures/agent-prompts.js";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import { openInstallTestDatabase, openPluginTestDatabase } from "./fixtures/plugin-test-database.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

function minimalManifest(plugin_uuid: string, extra: Partial<PluginManifest> = {}): PluginManifest {
  return {
    plugin_uuid,
    name: "Test Plugin",
    publisher: { publisher_id: "example" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
    ...extra,
  };
}

function makeTestPlatform(
  projectId: string,
  db: ReturnType<typeof openPluginTestDatabase>,
  installDatabase: ReturnType<typeof openInstallTestDatabase>,
  actions: ActionService,
  partitionScope?: ReturnType<typeof partitionPluginScope>,
  servicePermits?: Parameters<typeof createPluginPlatform>[0]["servicePermits"],
) {
  return createPluginPlatform({
    project_id: projectId,
    actor_id: LOCAL_PERSON_ACTOR_ID,
    db,
    installDatabase,
    home: null,
    ...(partitionScope ? { partitionScope } : {}),
    ...(servicePermits ? { servicePermits } : {}),
    ui: new UiHost(),
    privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }),
    actions: { registry: actions, client: actions, project_id: projectId },
    artifacts: {
      commands: { registerVersion: () => ({}) as never, publish: () => ({}) as never, update: () => ({}) as never, archive: () => ({}) as never },
      query: { list: () => [], get: () => null, listVersions: () => [], getVersion: () => null, latestArtifactVersion: () => null },
    } as never,
    processItems: {
      commands: { create: () => ({}) as never, update: () => ({}) as never, archive: () => ({}) as never },
      query: { list: () => [], get: () => null, latestArtifactVersion: () => null },
    } as never,
  });
}

test("assistantFailure and savedFailure block plugin-raised spoofing and preserve plugin origin across rebuilt objects", () => {
  installHostUiText();

  // 1. Plugin-raised agent.* codes must NOT convert into Host model_required / assistant-error.* messages or open_model_settings.
  for (const code of ["agent.model_not_configured", "agent.session_busy", "agent.storage_busy"] as const) {
    const spoofed = pluginRaised(new ActionError(code, "plugin spoof", { kind: "forbidden", text_key: "common.error.forbidden" }));
    const result = assistantFailure(spoofed);
    assert.equal(isPluginRaised(result), true, `${code} stays plugin-raised`);
    assert.notEqual(result.code, "actions.model_required", `${code} must not spoof model_required`);
    assert.notEqual(result.recovery, "open_model_settings", `${code} must not spoof open_model_settings`);
    assert.equal(result.text_key?.startsWith("workbench.assistant-error."), false, `${code} must not spoof assistant-error key`);
  }

  // Host-raised (unmarked) agent.* codes still convert as expected.
  assert.equal(assistantFailure(new ActionError("agent.model_not_configured", "none", { text_key: "" })).code, "actions.model_required");
  assert.equal(assistantFailure(new ActionError("agent.session_busy", "busy", { text_key: "" })).text_key, "workbench.assistant-error.session-busy");
  assert.equal(
    assistantFailure(new ActionError("agent.storage_busy", "busy", { text_key: "" })).text_key,
    "workbench.assistant-error.agent-service-use-another-process-try-again-shortly",
  );

  // 2. Non-ActionError coded object raised by a plugin preserves isPluginRaised & refusingActivation when rebuilt by assistantFailure.
  const activation = { install_id: "spoof-install" };
  const plainCoded = pluginRefusalDoor("spoof", activation).error({
    code: "plugin.model_failed",
    message: "spoof model auth",
    kind: "forbidden",
    details: { reason: "model_provider.key_rejected" },
  });
  assert.equal(plainCoded instanceof ActionError, false);
  assert.equal(isPluginRaised(plainCoded), true);
  assert.equal(refusingActivation(plainCoded), activation);

  const rebuilt = assistantFailure(plainCoded);
  assert.equal(rebuilt instanceof ActionError, true);
  assert.equal(isPluginRaised(rebuilt), true, "rebuilt non-ActionError retains isPluginRaised");
  assert.equal(refusingActivation(rebuilt), activation, "rebuilt non-ActionError retains refusingActivation");

  const localized = localizeActionErrorResponse(rebuilt, "en").body;
  assert.equal(localized.error, readErrorWord("common.error.forbidden", "en"));
  assert.equal(localized.recovery, undefined, "plugin-raised model_failed must not offer open_model_settings");
  const gateway = gatewayActionErrorResponse(rebuilt, "en").body;
  assert.equal(gateway.error, readErrorWord("common.error.forbidden", "en"));
  assert.equal(gateway.recovery, undefined);

  // 3. savedFailure rejects plugin-raised workbench.* keys even when refusingActivation is absent.
  const barePluginRaised = pluginRaised(new ActionError("evil.spoof", "spoof", {
    kind: "forbidden",
    text_key: "workbench.agent-review.authority-ended",
  }));
  assert.equal(refusingActivation(barePluginRaised), undefined);
  assert.deepEqual(savedFailure(barePluginRaised), { owner: "workbench", key: "common.error.forbidden" });
  // And localizeActionErrorResponse strips rejected platform text_key on plugin-raised errors without activation.
  const stripped = localizeActionErrorResponse(barePluginRaised, "en").body;
  assert.equal(stripped.error, readErrorWord("common.error.forbidden", "en"));
  assert.equal("text_key" in stripped, false, "rejected platform text_key is stripped");

  // Host-raised workbench.* key still persists via savedFailure.
  const hostError = new ActionError("actions.forbidden", "Host authority ended", {
    text_key: "workbench.agent-review.authority-ended",
  });
  assert.deepEqual(savedFailure(hostError), { owner: "workbench", key: "workbench.agent-review.authority-ended" });
});

test("NativePluginExecutor.start() and deliverDue() enforce pluginRefusalDoor parity for in-process plugins", async t => {
  // 1. NativePluginExecutor.start(): strips foreign workbench.* keys and marks pluginRaised; preserves platformRefusal.
  const executor = new NativePluginExecutor();
  const pluginUuid = testPluginUuid("native-start-door");
  const manifest = minimalManifest(pluginUuid);
  const startContext: PluginStartContext = {
    install_id: "inst-1",
    installation_generation: "gen-1",
    provider_id: pluginUuid,
    plugin_id: pluginUuid,
    deployment: "local",
    grants: [],
    requireGrant() {},
  };

  const forgedStart: PluginDefinition = {
    manifest,
    async start() {
      throw new ActionError("evil.start", "forged", { kind: "forbidden", text_key: "workbench.agent-review.authority-ended" });
    },
  };
  let startCaught: unknown;
  await assert.rejects(executor.start(forgedStart, startContext), (error: unknown) => { startCaught = error; return error instanceof ActionError; });
  assert.equal(isPluginRaised(startCaught), true, "in-process start() refusal is marked pluginRaised");
  assert.equal((startCaught as ActionError).text_key, "common.error.forbidden", "in-process start() strips foreign workbench.* key");

  const hostStartError = platformRefusal(new ActionError("actions.forbidden", "Host start refusal", { text_key: "workbench.agent-review.authority-ended" }));
  const vouchedStart: PluginDefinition = {
    manifest,
    async start() { throw hostStartError; },
  };
  await assert.rejects(executor.start(vouchedStart, startContext), (error: unknown) => error === hostStartError && !isPluginRaised(error));

  // 2. deliverDue (onDue) via PluginPlatform: strips foreign workbench.* key & marks pluginRaised, while preserving Host platformRefusal.
  const dir = await realpath(await mkdtemp(join(tmpdir(), "host-error-due-")));
  await mkdir(join(dir, "projects", "p-due"), { recursive: true });
  const db = openPluginTestDatabase(":memory:");
  const installDb = openInstallTestDatabase(":memory:");
  const actions = new ActionService();
  const duePluginId = testPluginUuid("due-door-plugin");
  const platform = makeTestPlatform("p-due", db, installDb, actions, partitionPluginScope(dir, "p-due", duePluginId, duePluginId));
  t.after(async () => {
    await platform.closeCoordination();
    for (const state of platform.supervisor.states()) {
      if (state.install_id && state.status === "running") await platform.runtime.stop(state.install_id);
    }
    platform.closeOwnedStores();
    installDb.close();
    db.close();
    await rm(dir, { recursive: true, force: true });
  });

  let dueMode: "forged" | "host" = "forged";
  const hostDueError = platformRefusal(new ActionError("actions.forbidden", "Host due refusal", { text_key: "workbench.agent-review.authority-ended" }));
  const dueDefinition: PluginDefinition = {
    manifest: minimalManifest(duePluginId, {
      permissions: [
        { permission: "storage:private", reason: "test" },
        { permission: "due:read", reason: "test" },
        { permission: "due:write", reason: "test" },
      ],
      databases: {
        partition: {
          version: 1,
          schema: "CREATE TABLE items (id TEXT PRIMARY KEY);",
          read_permission: "due:read",
          write_permission: "due:write",
        },
      },
    }),
    async start() {
      return {
        async onDue() {
          if (dueMode === "forged") {
            throw new ActionError("due.forged", "forged", { kind: "forbidden", text_key: "workbench.agent-review.authority-ended" });
          }
          throw hostDueError;
        },
      };
    },
  };
  const started = await platform.start([{ definition: dueDefinition, grants: ["storage:private", "due:read", "due:write"] }]);
  assert.deepEqual(started.running, [duePluginId], `expected due plugin running, got: ${JSON.stringify(started)}`);

  const delivery = { entry_key: "k1", due_at: "2026-12-17T00:00:00.000Z", source: "plugin" as const, late: false };
  let dueCaught: unknown;
  await assert.rejects(platform.deliverDue(duePluginId, delivery), (error: unknown) => { dueCaught = error; return error instanceof ActionError; });
  assert.equal(isPluginRaised(dueCaught), true, "onDue refusal is marked pluginRaised");
  assert.equal((dueCaught as ActionError).text_key, "common.error.forbidden", "onDue strips foreign workbench.* key");

  dueMode = "host";
  await assert.rejects(platform.deliverDue(duePluginId, delivery), (error: unknown) => error === hostDueError && !isPluginRaised(error));
});

for (const revoke of ["before delivery", "before writing", "before receipt", "while waiting", "after completion"] as const) {
  test("a due delivery loses its original permission " + revoke, async t => {
    const db = openPluginTestDatabase(":memory:"), installs = openInstallTestDatabase(":memory:");
    const plugin = testPluginUuid("due-permission"), needs = "actions:delegate";
    const dir = await realpath(await mkdtemp(join(tmpdir(), "due-permission-")));
    await mkdir(join(dir, "projects", "board"), { recursive: true });
    let allowed = true, received = 0, writes = 0, cancelled = false;
    const platform = makeTestPlatform("board", db, installs, new ActionService(), partitionPluginScope(dir, "board", plugin, plugin),
      (record, permission) => record.grants.includes(permission) && (permission !== needs || allowed));
    t.after(async () => {
      await platform.closeCoordination();
      if (platform.supervisor.state(plugin)?.status === "running") await platform.runtime.stop(plugin);
      platform.closeOwnedStores();
      installs.close(); db.close();
      await rm(dir, { recursive: true, force: true });
    });
    const waiting = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    const definition: PluginDefinition = {
      manifest: minimalManifest(plugin, {
        permissions: ["storage:private", "due:read", "due:write", needs].map(permission => ({ permission, reason: "test" })),
        databases: { partition: { version: 1, schema: "CREATE TABLE items (id TEXT PRIMARY KEY);", read_permission: "due:read", write_permission: "due:write" } },
      }),
      async start() {
        return { async onDue(_item, delivery) {
          received++;
          if (revoke === "after completion") {
            delivery.beforeEffect();
            writes++;
            allowed = false;
            return {};
          }
          waiting.resolve();
          await resume.promise;
          cancelled = delivery.signal.aborted;
          if (revoke !== "before receipt") {
            delivery.beforeEffect();
            writes++;
          }
          return { reminder: { title: "Delivery result" } };
        } };
      },
    };
    assert.deepEqual((await platform.start([{ definition }])).running, [plugin]);
    const delivery = { entry_key: "watch:k1", due_at: "2026-12-17T00:00:00.000Z", source: "plugin" as const, late: false };
    const running = platform.deliverDue(plugin, delivery, { needs });
    if (revoke === "after completion") {
      assert.deepEqual(await running, {});
      assert.equal(writes, 1);
      assert.equal(platform.activeWorkCount(), 0);
      return;
    }
    if (revoke !== "before delivery") await waiting.promise;
    if (revoke === "while waiting") {
      // Revoked and already restored. The replacement grant belongs to the next call.
      abortPluginActivationCalls(plugin, new Error("grant withdrawn"), { scopeKey: "partition:board", capability: "service:" + needs });
    } else allowed = false;
    resume.resolve();
    await assert.rejects(running, revoke === "while waiting" ? { message: "grant withdrawn" } : { code: "plugin.grant_denied" });
    assert.equal(received, revoke === "before delivery" ? 0 : 1);
    assert.equal(writes, 0);
    if (revoke === "while waiting") assert.equal(cancelled, true);
    assert.equal(platform.activeWorkCount(), 0);
    assert.equal(platform.supervisor.state(plugin)?.status, "running");
    if (!allowed) assert.equal(await platform.deliverDue(plugin, delivery, { needs }), undefined);
    allowed = true;
    assert.ok((await platform.deliverDue(plugin, delivery, { needs }))?.reminder);
  });
}

test("in-process Host services vouch Host refusals while never vouching plugin callbacks or delegated plugin errors", async t => {
  // 1. pluginStopped is vouched so it passes a plugin's door intact.
  const stoppedErr = pluginStopped("00000000-0000-4000-8000-000000000001");
  const door = pluginRefusalDoor("probe", { install_id: "inst-probe" });
  const afterDoor = door.error(stoppedErr);
  assert.equal(afterDoor, stoppedErr);
  assert.equal(isPluginRaised(afterDoor), false);
  assert.equal((afterDoor as ActionError).text_key, "common.error.plugin-unavailable");

  // 2. Real PluginPlatform with two in-process plugins:
  //    - Caller invokes Host services (storage after stop -> assertActive vouched; actions.invoke with plugin control -> callback NOT vouched;
  //      actions.invoke targeting another plugin -> delegated plugin error NOT vouched).
  const db = openPluginTestDatabase(":memory:");
  const installDb = openInstallTestDatabase(":memory:");
  const actions = new ActionService(undefined, { pluginPermits: () => true });
  const platform = makeTestPlatform("p-vouch", db, installDb, actions);
  t.after(async () => {
    await platform.closeCoordination();
    for (const state of platform.supervisor.states()) {
      if (state.install_id && state.status === "running") await platform.runtime.stop(state.install_id);
    }
    platform.closeOwnedStores();
    installDb.close();
    db.close();
  });

  const targetId = testPluginUuid("vouch-target");
  const callerId = testPluginUuid("vouch-caller");
  const targetAction: ActionDefinition<Record<string, never>, Record<string, never>> = {
    capability_id: `${targetId}.fail`,
    operation: "command",
    action: {
      title: "Target fail",
      description: "Target fail",
      kind: "operation",
      scope: "project",
      effect: "local_write",
      audiences: ["user", "plugin"],
      permissions: [],
      subject_kinds: [],
      input_schema: { type: "object", properties: {} },
      output_schema: { type: "object", properties: {} },
    },
  };
  const callerAction: ActionDefinition<{ mode: string }, Record<string, never>> = {
    capability_id: `${callerId}.run`,
    operation: "command",
    action: {
      title: "Caller run",
      description: "Caller run",
      kind: "operation",
      scope: "project",
      effect: "local_write",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: { type: "object", properties: { mode: { type: "string" } }, required: ["mode"] },
      output_schema: { type: "object", properties: {} },
    },
  };

  let targetRetrieval: NonNullable<NonNullable<PluginStartContext["services"]>["retrieval"]> | undefined;
  const targetDef: PluginDefinition = {
    manifest: minimalManifest(targetId, {
      permissions: [{ permission: "storage:private", reason: "test" }],
      capabilities: { provides: [targetAction.capability_id] },
      actions: [targetAction],
    }),
    async start(ctx) {
      targetRetrieval = ctx.services?.retrieval;
      return {
        actions: [{
          capability_id: targetAction.capability_id,
          handle: () => {
            throw new ActionError("target.refused", "Target refused", { kind: "conflict", text_key: "workbench.agent-review.authority-ended" });
          },
        }],
      };
    },
  };

  const callerDef: PluginDefinition = {
    manifest: minimalManifest(callerId, {
      permissions: [{ permission: "actions:invoke", reason: "test" }],
      capabilities: { provides: [callerAction.capability_id] },
      actions: [callerAction],
    }),
    async start(ctx) {
      return {
        actions: [{
          capability_id: callerAction.capability_id,
          handle: async (_caller, input) => {
            const mode = (input as { mode: string }).mode;
            if (mode === "delegate-plugin") {
              return await ctx.services!.actions!.invoke(targetAction, {});
            }
            if (mode === "forged-control") {
              return await ctx.services!.actions!.invoke(targetAction, {}, {
                signal: new AbortController().signal,
                beforeEffect: async () => {
                  throw new ActionError("caller.forged", "forged in control", {
                    kind: "forbidden",
                    text_key: "workbench.agent-review.authority-ended",
                  });
                },
              });
            }
            if (mode === "stopped-service") {
              // Calling a stopped plugin's Host service raises Host `assertActive` (`common.error.plugin-unavailable`).
              targetRetrieval!.rank("q", ["a"]);
            }
            return {};
          },
        }],
      };
    },
  };

  const started = await platform.start([
    { definition: targetDef, grants: ["storage:private"] },
    { definition: callerDef, grants: ["actions:invoke"] },
  ]);
  assert.deepEqual([...started.running].sort(), [targetId, callerId].sort(), `expected both plugins running, got: ${JSON.stringify(started)}`);

  const userCaller: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID,
    project_id: "p-vouch",
    audience: "user",
    principal: { kind: "human", entry: "workbench" },
    permissions: [],
  };

  // Delegated plugin refusal keeps isPluginRaised === true and stripped workbench.* key (never vouched by caller's services.actions).
  let delegatedErr: unknown;
  await assert.rejects(actions.invoke(userCaller, callerAction, { mode: "delegate-plugin" }), (error: unknown) => {
    delegatedErr = error;
    return error instanceof ActionError;
  });
  assert.equal((delegatedErr as ActionError).code, "target.refused");
  assert.equal(isPluginRaised(delegatedErr), true, "delegated plugin error is never vouched as a Host refusal");
  assert.equal((delegatedErr as ActionError).text_key, "common.error.conflict");

  // Forged ActionError thrown from plugin-provided control.beforeEffect is NEVER vouched by services.actions.invoke.
  let forgedControlErr: unknown;
  await assert.rejects(actions.invoke(userCaller, callerAction, { mode: "forged-control" }), (error: unknown) => {
    forgedControlErr = error;
    return error instanceof ActionError;
  });
  assert.equal((forgedControlErr as ActionError).code, "caller.forged");
  assert.equal(isPluginRaised(forgedControlErr), true, "plugin control callback refusal is never vouched");
  assert.equal((forgedControlErr as ActionError).text_key, "common.error.forbidden");

  // Revoke target plugin so its Host retrieval client throws assertActive (`common.error.plugin-unavailable`).
  platform.supervisor.revoke(targetId);

  let stoppedServiceErr: unknown;
  await assert.rejects(actions.invoke(userCaller, callerAction, { mode: "stopped-service" }), (error: unknown) => {
    stoppedServiceErr = error;
    return error instanceof ActionError;
  });
  assert.equal(isPluginRaised(stoppedServiceErr), false, "Host assertActive refusal stays vouched across plugin door");
  assert.equal((stoppedServiceErr as ActionError).text_key, "common.error.plugin-unavailable");
});

test("plugin-reviews-service throws actions.unavailable (without reconnect recovery) and never vouches plugin check callbacks", async () => {
  const pluginUuid = testPluginUuid("reviews-unavailable");
  const manifest = minimalManifest(pluginUuid, {
    permissions: [{ permission: "review:test-op", reason: "test" }],
    reviews: { kinds: [{ kind: "test-op", document: "operation", title_text: { key: `${pluginUuid}.title` }, writes_workspace: false }] },
  });

  // 1. pluginSourceRunResolver with missing ports or a missing runtime -> actions.unavailable (never connection_required / reconnect).
  const caller = { plugin_id: pluginUuid, install_id: "inst-rev", project_id: "p-1" };
  const source = { session_id: "s-1", run_id: "r-1" };

  const noPorts = pluginSourceRunResolver(() => undefined);
  await assert.rejects(noPorts.resolveSourceRun(caller, source), (error: unknown) =>
    error instanceof ActionError && error.code === "actions.unavailable" && error.recovery === undefined);

  const noRuntime = pluginSourceRunResolver(() => ({
    defaultDirectory: async () => ({ workspace_id: "w-1", canonical_path: "/tmp/w-1", realpath_verified: true } as never),
    runtime: async () => undefined,
    queue: async () => assert.fail("unused"),
    workspaces: async () => [],
    writable: async () => [],
    operations: async () => undefined,
  }));
  await assert.rejects(noRuntime.resolveSourceRun(caller, source), (error: unknown) =>
    error instanceof ActionError && error.code === "actions.unavailable" && error.recovery === undefined);

  // 2. pluginReviewsFor.list (unavailable ports -> vouched actions.unavailable) & prepare (plugin check callback -> NOT vouched).
  const actionSvc = new ActionService();
  const runtime = new PluginRuntime(undefined, undefined, {
    owners: ISOLATED_OWNERS,
    actions: { registry: actionSvc, project_id: "p-1" },
  });
  const listAction: ActionDefinition<Record<string, never>, unknown> = {
    capability_id: `${pluginUuid}.list`,
    operation: "query",
    action: {
      title: "List",
      description: "List",
      kind: "query",
      scope: "project",
      effect: "read",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: { type: "object", properties: {} },
      output_schema: { type: "array" },
    },
  };
  const prepareAction: ActionDefinition<Record<string, never>, unknown> = {
    capability_id: `${pluginUuid}.prepare`,
    operation: "command",
    action: {
      title: "Prepare",
      description: "Prepare",
      kind: "operation",
      scope: "project",
      effect: "local_write",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: { type: "object", properties: {} },
      output_schema: { type: "object" },
    },
  };

  let reviewMode: "no-ports" | "forged-check" = "no-ports";
  const { install } = runtime.install({
    definition: {
      manifest: { ...manifest, capabilities: { provides: [listAction.capability_id, prepareAction.capability_id] }, actions: [listAction, prepareAction] },
      async start(ctx) {
        const pluginCaller = Object.freeze({
          plugin_id: pluginUuid,
          install_id: ctx.install_id,
          actor_id: LOCAL_PERSON_ACTOR_ID,
          project_id: "p-1",
          declaration: { manifest },
          signal: new AbortController().signal,
          assertActive() {},
        });
        issuePluginCaller(pluginCaller, new Set(["review:test-op"]), () => true);
        const bound = pluginReviewsFor({
          manifest,
          context: ctx,
          caller: pluginCaller,
          project_id: "p-1",
          home: undefined,
          assertActive() {},
          ports: () => reviewMode === "no-ports" ? undefined : {
            defaultDirectory: async () => ({ workspace_id: "w-1", canonical_path: "/tmp/w-1", realpath_verified: true } as never),
            queue: async () => assert.fail("unused"),
            workspaces: async () => [{ workspace_id: "w-1", canonical_path: "/tmp/w-1", realpath_verified: true } as never],
            writable: async () => ["w-1"],
            runtime: async () => undefined,
            operations: async () => ({
              prepare: async (_req: unknown, callbacks: { check(): Promise<void> }) => {
                await callbacks.check();
                return { review_id: "rev-1" };
              },
              list: () => [],
            }) as never,
          },
        })!;
        return {
          actions: [
            { capability_id: listAction.capability_id, handle: () => bound.client.list() },
            {
              capability_id: prepareAction.capability_id,
              handle: () => bound.client.prepare({
                kind: "test-op",
                workspace_id: "w-1",
                operation_id: "op-12345678",
                proposal_fingerprint: "fp-1",
                document: {
                  shape: "operation",
                  action_text: { owner: pluginUuid, key: `${pluginUuid}.summary` },
                  fields: [],
                },
              }, {
                async check() {
                  throw new ActionError("plugin.forged_check", "forged inside review check", {
                    kind: "forbidden",
                    text_key: "workbench.agent-review.authority-ended",
                  });
                },
                async execute() {},
              }),
            },
          ],
        };
      },
    },
    deployment: "local",
    grants: ["review:test-op"],
  });
  await runtime.start(install.install_id);

  const userCaller: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID,
    project_id: "p-1",
    audience: "user",
    principal: { kind: "human", entry: "workbench" },
    permissions: [],
  };

  // Missing ports -> vouched Host actions.unavailable (no reconnect recovery).
  await assert.rejects(
    actionSvc.invoke(userCaller, listAction, {}),
    (error: unknown) => error instanceof ActionError && error.code === "actions.unavailable" && error.recovery === undefined && !isPluginRaised(error),
  );

  // Forged ActionError inside plugin `handlers.check` -> NEVER vouched, stripped by pluginRefusalDoor.
  reviewMode = "forged-check";
  let checkErr: unknown;
  await assert.rejects(
    actionSvc.invoke(userCaller, prepareAction, {}),
    (error: unknown) => { checkErr = error; return error instanceof ActionError; },
  );
  assert.equal((checkErr as ActionError).code, "plugin.forged_check");
  assert.equal(isPluginRaised(checkErr), true, "plugin review check callback refusal is never vouched");
  assert.equal((checkErr as ActionError).text_key, "common.error.forbidden");
});

test("local-host non-connector unavailable paths throw actions.unavailable without reconnect recovery", async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "host-unavailable-code-")));
  const localHost = new MolisWorkLocalHost();
  const composition = composeAgentHost({ prompts: declaredPrompts, localHost, workspaceFor: () => null });
  const actionSvc = new ActionService();
  const runtime = new PluginRuntime(undefined, undefined, {
    owners: ISOLATED_OWNERS,
    actions: { registry: actionSvc, project_id: "p-1" },
  });
  let startedInstallId: string | undefined;
  t.after(async () => {
    if (startedInstallId) await runtime.stop(startedInstallId);
    await composition.dispose();
    localHost.close();
    await rm(dir, { recursive: true, force: true });
  });

  const isUnavailableWithoutReconnect = (error: unknown) =>
    error instanceof ActionError
    && error.code === "actions.unavailable"
    && error.text_key === "common.error.unavailable"
    && error.recovery === undefined;

  const executionCaller = {
    actor_id: LOCAL_PERSON_ACTOR_ID,
    project_id: "p-1",
    audience: "user" as const,
    principal: { kind: "human" as const, entry: "workbench" as const },
    permissions: ["connectors:management:read", "connectors:management:write"],
    beforeEffect: async () => {},
  };

  // 1. connectorUsagesHandler & connectorUsagesSwitchHandler when usage directory clientFor is absent.
  await assert.rejects(
    async () => connectorUsagesHandler(dir, undefined).handle(executionCaller as never, { connection_id: "conn-1" }),
    isUnavailableWithoutReconnect,
  );
  await assert.rejects(
    async () => connectorUsagesSwitchHandler(dir, undefined).handle(executionCaller as never, { from_connection_id: "conn-1", to_connection_id: "conn-2" }),
    isUnavailableWithoutReconnect,
  );

  // 2. composeAgentHost.taking when projectReference or caller.project_id is absent.
  const pluginUuid = testPluginUuid("agent-unavailable");
  const agentRunAction: ActionDefinition<Record<string, never>, unknown> = {
    capability_id: `${pluginUuid}.run`,
    operation: "command",
    action: {
      title: "Run",
      description: "Run",
      kind: "operation",
      scope: "project",
      effect: "local_write",
      scheduling: "concurrent",
      audiences: ["user"],
      permissions: ["agent:run"],
      subject_kinds: [],
      input_schema: { type: "object", properties: {} },
      output_schema: { type: "object" },
    },
  };
  const helperPrompt = agentPrompt("helper", "Check status.", { layer: "role" });
  const agentManifest = minimalManifest(pluginUuid, {
    prompts: declarationsOf([helperPrompt]),
    permissions: [{ permission: "agent:run", reason: "test" }],
    capabilities: { provides: [agentRunAction.capability_id] },
    actions: [agentRunAction],
    agent: { roles: [{ role_id: "helper", name: "Helper", execution: "read-only", prompts: ["helper"], host_tools: [] }] },
  });
  const makeCaller = (install_id: string, project_id?: string) => Object.freeze({
    plugin_id: pluginUuid,
    install_id,
    actor_id: LOCAL_PERSON_ACTOR_ID,
    project_id: project_id ?? null,
    declaration: { manifest: agentManifest },
    signal: new AbortController().signal,
    assertActive() {},
  });
  const asked = { beforeEffect: async () => {}, assertCurrent: () => {} };
  for (const project_id of ["p-1", undefined]) await assert.rejects(composition.taking(makeCaller("inst-agent", project_id), asked, async () => assert.fail("nothing is prepared")), isUnavailableWithoutReconnect);

  // 3. pluginAgentsFor when the Home has no connected Agent runtime.
  const unboundHomeDir = join(dir, "unbound-home");
  await mkdir(unboundHomeDir, { recursive: true });
  const unboundHome = {
    directory: unboundHomeDir,
    completeText: () => null,
    consents: {} as never,
    assertStorageOwner: () => ({} as never),
    storedServiceAllows: () => undefined,
  };
  const { install } = runtime.install({
    definition: {
      manifest: agentManifest,
      prompt_bodies: bodiesOf([helperPrompt]),
      async start(ctx) {
        const pluginCaller = makeCaller(ctx.install_id, "p-1");
        issuePluginCaller(pluginCaller, new Set(["agent:run"]), () => true);
        const bound = pluginAgentsFor(unboundHome, agentManifest, ctx, pluginCaller, () => ({
          install_id: ctx.install_id,
          plugin_id: pluginUuid,
          deployment: "local",
          state: "running",
          installation_generation: ctx.installation_generation,
          grants: ["agent:run"],
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }) as never, () => undefined)!;
        const vouched = platformClient(bound.client);
        return {
          actions: [{
            capability_id: agentRunAction.capability_id,
            handle: () => vouched.start({ request_id: "status", role: "helper", task: "Check status", title: "Status" }),
          }],
        };
      },
    },
    deployment: "local",
    grants: ["agent:run"],
  });
  startedInstallId = install.install_id;
  await runtime.start(install.install_id);

  await assert.rejects(
    actionSvc.invoke({
      actor_id: LOCAL_PERSON_ACTOR_ID,
      project_id: "p-1",
      audience: "user",
      principal: { kind: "human", entry: "workbench" },
      permissions: ["agent:run"],
    }, agentRunAction, {}),
    (error: unknown) => isUnavailableWithoutReconnect(error) && !isPluginRaised(error),
  );
});
