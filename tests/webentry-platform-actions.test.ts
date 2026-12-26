import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import {
  ensureSystemAgentService,
  LocalMcpServer,
  MolisWorkLocalHost,
  molisWorkHostProjectReference,
} from "@molis-ai/molis-work-app-local-host";
import {
  SYNC_PROVIDER_ID,
  SYNC_READ_PERMISSION,
  syncReadActions,
} from "@molis-ai/molis-work-contracts/modules/sync-replication";
import {
  ActionError,
  LOCAL_PERSON_ACTOR_ID,
  type ActionCallContext,
  type ActionProviderRegistration,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginContextSettings } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { MEMORY_PERMISSIONS, MEMORY_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/memory";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { openByDefault } from "../apps/local-host/dist/mcp-action-client.js";
import { handleMemoryHttp, memoryConversationSetAction } from "../apps/local-host/dist/memory/memory-host.js";
import {
  PERSONAL_ACCESS_SETTINGS_PROVIDER_ID,
  personalAccessSettingsActions,
  personalAccessSettingsProvider,
} from "../apps/local-host/dist/personal-access-http.js";
import {
  PLUGIN_CONTEXT_SETTINGS_PROVIDER_ID,
  pluginContextSettingsActions,
  pluginContextSettingsProvider,
  switchedPlugins,
} from "../apps/local-host/dist/plugin-context-settings-http.js";
import {
  RUNTIME_OVERVIEW_PROVIDER_ID,
  runtimeOverviewActions,
  runtimeOverviewWebProvider,
} from "../apps/local-host/dist/runtime-overview-http.js";
import {
  bindHomeSyncReadSource,
  syncStatusActionsProvider,
  type SyncReadService,
  type SyncReadSource,
} from "../apps/local-host/dist/space-sync-http.js";
import {
  PROJECTS_PROVIDER_ID,
  projectSettingsActions,
  projectSettingsProvider,
} from "../apps/local-host/dist/web-project-settings.js";
import { createSingleHomeTestWebServer } from "./fixtures/local-web-core.js";

function ensureProvider(t: TestContext, host: MolisWorkLocalHost, registration: ActionProviderRegistration): void {
  const alreadyRegistered = host.status().capabilities.some(
    cap => cap.action_provider?.provider_id === registration.provider.provider_id,
  );
  if (!alreadyRegistered) {
    const dispose = host.actionRegistry().registerProvider(registration);
    t.after(dispose);
  }
}

async function openServedHome(
  t: TestContext,
  prefix: string,
  options: { readonly assertAccountCurrent?: () => void } = {},
) {
  const home = await mkdtemp(join(tmpdir(), prefix));
  const token = `${prefix}-control-token-0123456789`;
  const host = new MolisWorkLocalHost({ homeDirectory: home });
  const server = createSingleHomeTestWebServer({
    homeDirectory: home,
    localHost: host,
    controlToken: token,
    ...(options.assertAccountCurrent ? { assertAccountCurrent: options.assertAccountCurrent } : {}),
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await host.close();
    await rm(home, { recursive: true, force: true });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;
  const request = (
    method: "GET" | "POST" | "PUT",
    path: string,
    body?: unknown,
    extra: Record<string, string> = {},
  ) => fetch(`${origin}${path}`, {
    method,
    headers: {
      origin,
      "x-molis-work-control-token": token,
      ...(body !== undefined
        ? { "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID() }
        : {}),
      ...extra,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { home, token, host, origin, request };
}

const directUserContext = (permissions: readonly string[] = []): ActionCallContext => ({
  actor_id: LOCAL_PERSON_ACTOR_ID,
  audience: "user",
  principal: { kind: "human", entry: "workbench" },
  project_id: null,
  permissions,
});

const agentContext = (permissions: readonly string[] = []): ActionCallContext => ({
  actor_id: "agent:test",
  audience: "agent",
  principal: { kind: "assistant" },
  project_id: null,
  permissions,
});

const mcpContext = (permissions: readonly string[] = []): ActionCallContext => ({
  actor_id: "runtime:codex",
  audience: "mcp",
  principal: { kind: "mcp_client", client_id: "runtime:codex" },
  project_id: null,
  permissions,
});

test("plugin-context settings route writes UPS through ActionService, includes system.shelf, and refuses outside-door callers", { timeout: 60_000 }, async t => {
  const { home, host, request } = await openServedHome(t, "webentry-plugin-context-");
  ensureProvider(t, host, pluginContextSettingsProvider());

  const listed = switchedPlugins(home);
  const shelf = listed.find(row => row.plugin_uuid === "system.shelf");
  assert.ok(shelf, "switchedPlugins includes Home platform component system.shelf");
  assert.equal(shelf.in_use, true);
  assert.ok(shelf.title.trim().length > 0);

  const beforeRes = await request("GET", "/api/settings/plugin-context");
  assert.equal(beforeRes.status, 200);
  const before = await beforeRes.json() as PluginContextSettings;
  assert.ok(before.plugins.some(row => row.plugin_uuid === "system.shelf"), "GET /api/settings/plugin-context lists system.shelf");

  const toggleRes = await request("POST", "/api/settings/plugin-context", {
    plugin_uuid: "system.shelf",
    item: "selection",
    enabled: false,
  });
  assert.equal(toggleRes.status, 200);
  const after = await toggleRes.json() as PluginContextSettings;
  assert.deepEqual(
    after.plugins.find(row => row.plugin_uuid === "system.shelf")?.off,
    ["selection"],
  );

  const logged = host.callLog!.list(null).find(
    row => row.provider_id === PLUGIN_CONTEXT_SETTINGS_PROVIDER_ID
      && row.capability_id === pluginContextSettingsActions.set.definition.capability_id
      && row.ok,
  );
  assert.ok(logged, "POST /api/settings/plugin-context is recorded in ActionCallLog");

  const homeClient = host.homeActionClient();
  const target = {
    provider_id: PLUGIN_CONTEXT_SETTINGS_PROVIDER_ID,
    capability_id: pluginContextSettingsActions.set.definition.capability_id,
  };
  await assert.rejects(
    homeClient.invoke(directUserContext(), target, { enabled: false }),
    { code: "actions.forbidden" },
    "direct user call outside plugin-context webEntryDoor is refused",
  );
  await assert.rejects(
    homeClient.invoke(agentContext(), target, { enabled: false }),
    { code: "actions.forbidden" },
    "agent cannot call user-only plugin-context webEntryDoor",
  );
  await assert.rejects(
    homeClient.invoke(mcpContext(), target, { enabled: false }),
    { code: "actions.forbidden" },
    "mcp client cannot call user-only plugin-context webEntryDoor",
  );
});

test("personal cross-space settings route writes UPS through ActionService, honors C-09 mid-request revocation, and refuses outside-door callers", { timeout: 60_000 }, async t => {
  let accountOk = true;
  const { home, host, request } = await openServedHome(t, "webentry-cross-space-", {
    assertAccountCurrent: () => {
      if (!accountOk) throw new ActionError("actions.forbidden", "Session revoked mid-request", { text_key: "common.error.forbidden" });
    },
  });
  ensureProvider(t, host, personalAccessSettingsProvider());

  const access = host.ensureWebCatalog(home, openMolisWorkProjectCatalog);
  const alpha = await access.withCatalog({ homeDirectory: home }, catalog =>
    catalog.createProject({ display_name: "Alpha", actor_id: LOCAL_PERSON_ACTOR_ID }));

  const enableRes = await request("POST", "/api/settings/personal/cross-space", {
    enabled: true,
    project_ids: [alpha.project_id],
  });
  assert.equal(enableRes.status, 200);
  const enabled = await enableRes.json() as { enabled: boolean; project_ids: string[] };
  assert.equal(enabled.enabled, true);
  assert.deepEqual(enabled.project_ids, [alpha.project_id]);

  const logged = host.callLog!.list(null).find(
    row => row.provider_id === PERSONAL_ACCESS_SETTINGS_PROVIDER_ID
      && row.capability_id === personalAccessSettingsActions.setCrossSpace.definition.capability_id
      && row.ok,
  );
  assert.ok(logged, "POST /api/settings/personal/cross-space is recorded in ActionCallLog");

  const stop = host.permissions!.service.onRevoked(event => {
    if (event.capability === capability.spaceCross) accountOk = false;
  });
  try {
    const revokedRes = await request("POST", "/api/settings/personal/cross-space", {
      enabled: false,
      project_id: alpha.project_id,
      project_enabled: false,
    });
    assert.equal(revokedRes.status, 403, "mid-request revocation stops remaining toggles");
  } finally {
    stop();
    accountOk = true;
  }

  const afterRes = await request("GET", "/api/settings/personal/cross-space");
  assert.equal(afterRes.status, 200);
  const after = await afterRes.json() as { enabled: boolean; project_ids: string[] };
  assert.equal(after.enabled, false);
  assert.deepEqual(after.project_ids, [alpha.project_id], "second toggle did not run after C-09 revocation");

  const homeClient = host.homeActionClient();
  const target = {
    provider_id: PERSONAL_ACCESS_SETTINGS_PROVIDER_ID,
    capability_id: personalAccessSettingsActions.setCrossSpace.definition.capability_id,
  };
  await assert.rejects(homeClient.invoke(directUserContext(), target, { enabled: true }), { code: "actions.forbidden" });
  await assert.rejects(homeClient.invoke(agentContext(), target, { enabled: true }), { code: "actions.forbidden" });
  await assert.rejects(homeClient.invoke(mcpContext(), target, { enabled: true }), { code: "actions.forbidden" });
});

test("projects CRUD, navigation-pins, and MCP project_delete log through ActionService and enforce door/confirmation gates", { timeout: 60_000 }, async t => {
  const { home, host, request } = await openServedHome(t, "webentry-projects-");
  ensureProvider(t, host, projectSettingsProvider());

  const createdRes = await request("POST", "/api/settings/projects", { display_name: "Alpha Project" });
  assert.equal(createdRes.status, 201);
  const created = await createdRes.json() as { project: { project_id: string; display_name: string }; project_path: string };
  assert.equal(created.project.display_name, "Alpha Project");

  const listedRes = await request("GET", "/api/settings/projects");
  assert.equal(listedRes.status, 200);
  const listed = await listedRes.json() as { projects: Array<{ project_id: string; display_name: string }> };
  assert.ok(listed.projects.some(p => p.project_id === created.project.project_id));

  const renamedRes = await request("POST", `/api/settings/projects/${created.project.project_id}/rename`, {
    display_name: "Alpha Renamed",
  });
  assert.equal(renamedRes.status, 200);
  assert.equal(((await renamedRes.json()) as { project: { display_name: string } }).project.display_name, "Alpha Renamed");

  const scopeRes = await request("GET", `/api/settings/projects/${created.project.project_id}/delete-scope`);
  assert.equal(scopeRes.status, 200);
  assert.equal(((await scopeRes.json()) as { project_id: string }).project_id, created.project.project_id);

  // Recycle GET read is refused in local space (403); only POST recycle.set routes through ActionService.
  const recycleLocal = await request("GET", "/api/settings/projects/recycle");
  assert.equal(recycleLocal.status, 403);

  const pinPut = await request("PUT", "/api/settings/navigation-pins", { pinned: ["system.shelf"] });
  assert.equal(pinPut.status, 200);
  const pinGet = await request("GET", "/api/settings/navigation-pins");
  assert.equal(pinGet.status, 200);
  assert.deepEqual(((await pinGet.json()) as { pinned: string[] }).pinned, ["system.shelf"]);

  const delRes = await request("POST", `/api/settings/projects/${created.project.project_id}/delete`, {
    delete_confirmed: true,
    idempotency_key: "webentry-delete-alpha-01",
  });
  assert.equal(delRes.status, 200);

  const homeCalls = host.callLog!.list(null);
  for (const capability_id of ["projects.create", "projects.rename", "navigation.pins.write", "projects.delete"]) {
    assert.ok(
      homeCalls.some(row => row.provider_id === PROJECTS_PROVIDER_ID && row.capability_id === capability_id && row.ok),
      `expected ok ActionCallLog record for ${PROJECTS_PROVIDER_ID}/${capability_id}`,
    );
  }

  // Outside-door & non-user callers are refused on projects actions.
  const homeClient = host.homeActionClient();
  for (const def of [
    projectSettingsActions.create.definition,
    projectSettingsActions.delete.definition,
    projectSettingsActions.navigationPinsWrite.definition,
  ]) {
    const target = { provider_id: PROJECTS_PROVIDER_ID, capability_id: def.capability_id };
    const sampleInput = def.capability_id === "projects.create"
      ? { display_name: "Bypass" }
      : def.capability_id === "projects.delete"
        ? { project_id: "p1", delete_confirmed: true, idempotency_key: "bypass-key-01" }
        : { pinned: [] };
    await assert.rejects(homeClient.invoke(directUserContext(), target, sampleInput), { code: "actions.forbidden" });
    await assert.rejects(homeClient.invoke(agentContext(), target, sampleInput), { code: "actions.forbidden" });
    await assert.rejects(homeClient.invoke(mcpContext(), target, sampleInput), { code: "actions.forbidden" });
  }

  // MCP project_delete: keeps confirmation gate with zero log write on refusal, and writes ActionCallLog on success.
  const betaRes = await request("POST", "/api/settings/projects", { display_name: "Beta MCP Project" });
  assert.equal(betaRes.status, 201);
  const beta = (await betaRes.json() as { project: { project_id: string } }).project;

  const mcp = new LocalMcpServer(
    withMolisWorkProjectCatalog,
    "runtime",
    null,
    { homeDirectory: home, runtimeContext: { runtime_id: "codex", stable_work_context_id: "webentry-mcp-session", host_declares_stable: true } },
    host,
  );
  t.after(() => mcp.close());
  const callTool = async (args: Record<string, unknown>) =>
    (await mcp.handleMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "molis_work_v1_project_delete", arguments: args },
    }) as { result: { isError: boolean; content: Array<{ text: string }> } }).result;

  const mcpCountBefore = host.callLog!.list(null).filter(
    row => row.provider_id === PROJECTS_PROVIDER_ID && row.capability_id === "projects.delete" && row.audience === "mcp",
  ).length;
  const refusedMcp = await callTool({ project_id: beta.project_id, delete_confirmed: false, idempotency_key: "mcp-delete-refused-01" });
  assert.equal(refusedMcp.isError, true);
  assert.equal(
    host.callLog!.list(null).filter(
      row => row.provider_id === PROJECTS_PROVIDER_ID && row.capability_id === "projects.delete" && row.audience === "mcp",
    ).length,
    mcpCountBefore,
    "refused MCP project_delete must not write to ActionCallLog",
  );

  const okMcp = await callTool({ project_id: beta.project_id, delete_confirmed: true, idempotency_key: "mcp-delete-beta-01" });
  assert.equal(okMcp.isError, false, okMcp.content[0]?.text);
  const mcpLogged = host.callLog!.list(null).find(
    row => row.provider_id === PROJECTS_PROVIDER_ID
      && row.capability_id === "projects.delete"
      && row.audience === "mcp"
      && row.ok,
  );
  assert.ok(mcpLogged, "completed MCP project_delete is recorded in ActionCallLog");
});

test("memory.conversation.set runs through ActionService, logs in ActionCallLog, and refuses non-user or unbound callers", { timeout: 60_000 }, async t => {
  const { home, host, request } = await openServedHome(t, "webentry-memory-conv-");
  ensureProvider(t, host, projectSettingsProvider());
  const agent = ensureSystemAgentService(host, home);
  await agent.ready;

  const createdRes = await request("POST", "/api/settings/projects", { display_name: "Memory Conv Project" });
  assert.equal(createdRes.status, 201);
  const { project } = await createdRes.json() as { project: { project_id: string; database_path: string } };
  const projectRef = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });

  const session = await agent.agentHost.adapter("prologue").createSession({
    project_id: project.project_id,
    plugin_id: ASSISTANT_PLUGIN_ID,
    install_id: ASSISTANT_INSTALL_ID,
    actor_id: LOCAL_PERSON_ACTOR_ID,
    title: "Memory Conversation Session",
  });

  // Exercise the real `/api/memory/sessions/assistant/<work_id>/conversation` HTTP route through ActionService.
  const workId = "work-conv-test-1";
  const memoryServer = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const handled = await handleMemoryHttp(req, res, url, {
      localHost: host,
      projectRef,
      assistantBinding: id => {
        if (id !== workId) throw new ActionError("actions.missing", "Unknown assistant work", { text_key: "common.error.not-found" });
        return { session_id: session.session_id, project_ref: projectRef, archived: false };
      },
    });
    if (!handled) {
      res.writeHead(404);
      res.end();
    }
  });
  t.after(async () => {
    memoryServer.closeAllConnections();
    await new Promise<void>(resolve => memoryServer.close(() => resolve()));
  });
  await new Promise<void>(resolve => memoryServer.listen(0, "127.0.0.1", resolve));
  const memPort = (memoryServer.address() as AddressInfo).port;
  const convUrl = `http://127.0.0.1:${memPort}/api/memory/sessions/assistant/${encodeURIComponent(workId)}/conversation`;

  const badRes = await fetch(convUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ no_earlier: true }),
  });
  assert.equal(badRes.status, 400, "missing boolean incognito returns 400");

  const okRes = await fetch(convUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ incognito: true, no_earlier: true }),
  });
  assert.equal(okRes.status, 200);
  assert.deepEqual(await okRes.json(), { conversation: { incognito: true, no_earlier: true } });
  assert.ok(
    host.callLog!.recent().some(row => row.provider_id === MEMORY_PROVIDER_ID && row.capability_id === "memory.conversation.set" && row.ok),
    "POST /api/memory/sessions/.../conversation is logged in ActionCallLog",
  );

  // Non-user callers and unbound user callers are refused.
  const target = { provider_id: MEMORY_PROVIDER_ID, capability_id: memoryConversationSetAction.capability_id };
  const homeClient = host.homeActionClient();
  await assert.rejects(
    homeClient.invoke(directUserContext(MEMORY_PERMISSIONS), target, { incognito: false }),
    { code: "memory.forbidden" },
    "user without bound memory_session is refused",
  );
  await assert.rejects(
    homeClient.invoke(agentContext(MEMORY_PERMISSIONS), target, { incognito: false }),
    { code: "actions.forbidden" },
    "agent caller is refused by user-only audience",
  );
  await assert.rejects(
    homeClient.invoke(mcpContext(MEMORY_PERMISSIONS), target, { incognito: false }),
    { code: "actions.forbidden" },
    "mcp caller is refused by user-only audience",
  );
});

test("overview.expired.seen runs through ActionService, preserves 409 stale response, logs calls, and refuses outside-door callers", { timeout: 60_000 }, async t => {
  const { home, host, request } = await openServedHome(t, "webentry-runtime-overview-");
  ensureProvider(t, host, runtimeOverviewWebProvider());

  const staleRes = await request("POST", "/api/runtime/expired/seen", { through: "2026-11-11T09:00:00.000Z" });
  assert.equal(staleRes.status, 409);
  const staleBody = await staleRes.json() as { applied?: unknown; code?: string; text_key?: string };
  assert.equal(staleBody.applied, false);
  assert.equal(staleBody.code, "runtime.expired_summary_stale");
  assert.equal(staleBody.text_key, "workbench.runtime-overview.error.summary-stale");
  assert.equal(existsSync(join(home, "run", "expired-seen.json")), false);

  const logged = host.callLog!.list(null).find(
    row => row.provider_id === RUNTIME_OVERVIEW_PROVIDER_ID
      && row.capability_id === runtimeOverviewActions.expiredSeen.definition.capability_id
      && row.ok === false
      && row.code === "runtime.expired_summary_stale",
  );
  assert.ok(logged, "POST /api/runtime/expired/seen failure is recorded in ActionCallLog");

  const homeClient = host.homeActionClient();
  const target = {
    provider_id: RUNTIME_OVERVIEW_PROVIDER_ID,
    capability_id: runtimeOverviewActions.expiredSeen.definition.capability_id,
  };
  await assert.rejects(homeClient.invoke(directUserContext(), target, { through: "2026-11-11T09:00:00.000Z" }), { code: "actions.forbidden" });
  await assert.rejects(homeClient.invoke(agentContext(), target, { through: "2026-11-11T09:00:00.000Z" }), { code: "actions.forbidden" });
  await assert.rejects(homeClient.invoke(mcpContext(), target, { through: "2026-11-11T09:00:00.000Z" }), { code: "actions.forbidden" });
});

test("system.sync read-only actions enforce sync:read permission, personal lease, non-openByDefault, user-only content gates, and secret/hostname redaction", async t => {
  const secretToken = "sk-proj-1234567890abcdef1234567890abcdef";
  let leaseCurrent = true;
  let available = true;
  let expired = false;

  const fakeSync: SyncReadService = {
    pluginWords: () => null,
    indicatorStatus: () => ({
      running: false,
      error: null,
      lastSuccess: null,
      progress: { selected: 1, pending: 0, conflicts: 0, waiting: 0, failures: 0, unavailable: 0, complete: true },
      transfer: null,
    }),
    settingsStatus: async () => ({
      policy: { spaceId: "personal:u1", revision: 3, selections: [] },
      device: { automatic: true },
      quota: { limitBytes: 1024, usedBytes: 128 },
      running: false,
      error: null,
      lastSuccess: null,
      collections: [],
      progress: { selected: 1, pending: 0, conflicts: 1, waiting: 0, failures: 0, unavailable: 0, complete: false },
      transfer: null,
      unavailable: [],
    }),
    listConflicts: () => ({
      conflicts: [{ key: "item-1", reason: "sync.conflict", waiting: false }],
      waitingCount: 0,
      restarted: false,
      decisionCount: 1,
      nextConflict: null,
    }),
    inspectConflict: (_ns: string, key: string) => ({
      key,
      reason: "sync.conflict",
      local: { note: "private personal note" },
      remote: { note: "clean" },
      revision: 2,
      state: "a".repeat(64),
      location: null,
    }),
    quotaBreakdown: async () => ({
      limitBytes: 1024,
      usedBytes: 128,
      collections: [{ namespace: `ns-${secretToken}`, usedBytes: 128 }],
    }),
    history: {
      keys: async () => ({ items: [{ key: "item-1", currentRevision: 2, versions: 2, retainedAt: 1 }], more: false, next: null }),
      versions: async () => ({ currentRevision: 2, items: [{ revision: 2, createdAt: 1, action: "write", retained: true, current: true }], more: false, next: null }),
      inspect: async (_ns: string, key: string, revision: number) => ({
        key,
        revision,
        createdAt: 1,
        currentRevision: 2,
        retained: true,
        value: { text: "private personal revision" },
      }),
      restore: async () => ({ accepted: true, revision: 3 }),
      purge: async () => {},
    },
  };

  const home = await mkdtemp(join(tmpdir(), "webentry-sync-read-"));
  t.after(() => rm(home, { recursive: true, force: true }));

  const source: SyncReadSource = {
    local: false,
    team: false,
    expired: () => expired,
    assertCurrent: () => {
      if (!leaseCurrent) throw new ActionError("space.changed", "Personal lease revoked", { kind: "conflict", text_key: "common.error.account-changed" });
    },
    service: async () => (available ? fakeSync : null),
  };
  const release = bindHomeSyncReadSource(home, source);
  t.after(release);

  const service = new ActionService();
  t.after(service.registerProvider(syncStatusActionsProvider(home)));

  const userViews = await service.discover(directUserContext([SYNC_READ_PERMISSION]));
  assert.equal(userViews.length, 4);
  for (const view of userViews) {
    assert.equal(view.provider.provider_id, SYNC_PROVIDER_ID);
    assert.equal(view.operation, "query");
    assert.equal(view.action.effect, "read");
    assert.equal(view.action.scope, "home");
    assert.equal(view.action.plugin, false);
    assert.deepEqual(view.action.permissions, [SYNC_READ_PERMISSION]);
    assert.equal(openByDefault(view), false, `${view.capability_id} must not be openByDefault`);
    if (view.capability_id === "sync.status.read" || view.capability_id === "sync.quota.read") {
      assert.deepEqual(view.action.audiences, ["user", "agent", "mcp"]);
    } else {
      assert.deepEqual(view.action.audiences, ["user"], `${view.capability_id} must be user-only to prevent cross-space content leaks`);
    }
  }

  // Agent and MCP discover only summary/quota actions (never conflicts/history).
  assert.deepEqual(
    (await service.discover(agentContext([SYNC_READ_PERMISSION]))).map(v => v.capability_id).sort(),
    ["sync.quota.read", "sync.status.read"],
  );
  assert.deepEqual(
    (await service.discover(mcpContext([SYNC_READ_PERMISSION]))).map(v => v.capability_id).sort(),
    ["sync.quota.read", "sync.status.read"],
  );

  // Unauthorized callers (missing sync:read or wrong audience) are refused.
  const statusRef = { provider_id: SYNC_PROVIDER_ID, capability_id: syncReadActions.status.capability_id };
  const conflictsRef = { provider_id: SYNC_PROVIDER_ID, capability_id: syncReadActions.conflicts.capability_id };
  const quotaRef = { provider_id: SYNC_PROVIDER_ID, capability_id: syncReadActions.quota.capability_id };
  const historyRef = { provider_id: SYNC_PROVIDER_ID, capability_id: syncReadActions.history.capability_id };

  await assert.rejects(service.invoke(mcpContext([]), statusRef, {}), { code: "actions.forbidden" });
  await assert.rejects(service.invoke(agentContext([]), statusRef, {}), { code: "actions.forbidden" });
  await assert.rejects(
    service.invoke({
      actor_id: "person",
      audience: "plugin",
      principal: { kind: "plugin", plugin_uuid: "9a1f6c52-70de-4d0b-8f0a-31c2b7e4d501" },
      project_id: null,
      permissions: [SYNC_READ_PERMISSION],
    }, statusRef, {}),
    { code: "actions.forbidden" },
  );

  // C-11 / S-mcp-personal-binding: agent and MCP are refused on conflicts/history even when holding sync:read.
  for (const caller of [agentContext([SYNC_READ_PERMISSION]), mcpContext([SYNC_READ_PERMISSION])]) {
    await assert.rejects(service.invoke(caller, conflictsRef, { namespace: "ns", key: "item-1" }), { code: "actions.forbidden" });
    await assert.rejects(service.invoke(caller, historyRef, { namespace: "ns", key: "item-1", revision: 2 }), { code: "actions.forbidden" });
  }

  // Non-direct-person caller masquerading with audience: "user" is refused by handler isDirectPerson hard gate.
  const nonDirectUser: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID,
    audience: "user",
    principal: { kind: "assistant" },
    project_id: null,
    permissions: [SYNC_READ_PERMISSION],
  };
  await assert.rejects(service.invoke(nonDirectUser, conflictsRef, { namespace: "ns" }), { code: "actions.forbidden" });
  await assert.rejects(service.invoke(nonDirectUser, historyRef, { namespace: "ns" }), { code: "actions.forbidden" });

  // Direct person can inspect conflicts and history; status includes device_label for user.
  const userStatus = await service.invoke(directUserContext([SYNC_READ_PERMISSION]), statusRef, {}) as Record<string, unknown>;
  assert.equal(userStatus.available, true);
  assert.equal(typeof userStatus.device_label, "string");

  const userConflict = await service.invoke(directUserContext([SYNC_READ_PERMISSION]), conflictsRef, { namespace: "ns", key: "item-1" }) as { available: boolean; conflict: { key: string } | null };
  assert.equal(userConflict.available, true);
  assert.equal(userConflict.conflict?.key, "item-1");

  const userHistory = await service.invoke(directUserContext([SYNC_READ_PERMISSION]), historyRef, { namespace: "ns", key: "item-1", revision: 2 }) as { available: boolean; revision: number };
  assert.equal(userHistory.available, true);
  assert.equal(userHistory.revision, 2);

  // Non-user callers omit device_label on status and get secret redaction on quota/status.
  const agentStatus = await service.invoke(agentContext([SYNC_READ_PERMISSION]), statusRef, {}) as Record<string, unknown>;
  assert.equal(agentStatus.available, true);
  assert.equal("device_label" in agentStatus, false, "non-user status omits machine hostname");

  const mcpQuota = await service.invoke(mcpContext([SYNC_READ_PERMISSION]), quotaRef, {}) as { available: boolean; usedBytes: number };
  assert.equal(mcpQuota.available, true);
  assert.equal(mcpQuota.usedBytes, 128);
  assert.equal(JSON.stringify(mcpQuota).includes(secretToken), false, "secrets redacted from sync.quota.read for mcp");

  // Unavailable / expired sync reports structured availability without crashing.
  available = false;
  expired = true;
  const expiredStatus = await service.invoke(agentContext([SYNC_READ_PERMISSION]), statusRef, {}) as { available: boolean; expired?: boolean };
  assert.equal(expiredStatus.available, false);
  assert.equal(expiredStatus.expired, true);

  // Revoked personal lease immediately refuses all sync reads (C-09).
  available = true;
  expired = false;
  leaseCurrent = false;
  await assert.rejects(service.invoke(agentContext([SYNC_READ_PERMISSION]), statusRef, {}), { code: "space.changed" });
  await assert.rejects(service.invoke(agentContext([SYNC_READ_PERMISSION]), quotaRef, {}), { code: "space.changed" });
  await assert.rejects(service.invoke(directUserContext([SYNC_READ_PERMISSION]), conflictsRef, { namespace: "ns" }), { code: "space.changed" });
  await assert.rejects(service.invoke(directUserContext([SYNC_READ_PERMISSION]), historyRef, { namespace: "ns" }), { code: "space.changed" });
});
