import { updatePersonalCrossSpaceSettings } from "../apps/local-host/dist/personal-access-http.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { actionPermission, createMolisWorkLocalHost, pluginReachesPersonalSpace } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionProvider } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, type PermissionRevokedEvent, type PermissionScope } from "@molis-ai/molis-work-contracts/platform/permissions";
import { canReachPersonalSpaceAsset } from "@molis-ai/molis-work-service-permissions";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";

type CrossSpaceResponse = {
  enabled: boolean;
  all_projects: boolean;
  project_ids: string[];
  projects: Array<{ project_id: string; display_name: string; enabled: boolean }>;
};

test("D-13 Personal Space cross-space HTTP settings: default blind, permanent toggle, all_projects, C-05 human-only, C-09 immediate onRevoked, persists across restart", { timeout: 30_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "personal-cross-space-"));
  const token = "personal-cross-space-test-control-token";
  let host = new MolisWorkLocalHost({ homeDirectory: home });
  let server: ReturnType<typeof createMolisWorkWebServer> | undefined;
  try {
    const access = host.ensureWebCatalog(home, openMolisWorkProjectCatalog);
    const catalog = await host.configurePersonalPlanning(home, access.withCatalog)({ homeDirectory: home }, current => current);
    const alpha = await catalog.createProject({ display_name: "项目甲", actor_id: "user" });
    const beta = await catalog.createProject({ display_name: "项目乙", actor_id: "user" });

    server = createMolisWorkWebServer({ homeDirectory: home, localHost: host, controlToken: token });
    await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    const endpoint = `${origin}/api/settings/personal/cross-space`;

    const headers = (extra: Record<string, string> = {}) => ({
      origin,
      "content-type": "application/json",
      "x-molis-work-control-token": token,
      "x-molis-work-idempotency-key": randomUUID(),
      ...extra,
    });
    const get = (extra: Record<string, string> = {}) => fetch(endpoint, { method: "GET", headers: { origin, "x-molis-work-control-token": token, ...extra } });
    const post = (body: unknown, extra: Record<string, string> = {}) => fetch(endpoint, { method: "POST", body: JSON.stringify(body), headers: headers(extra) });

    // C-05: unauthenticated & plugin-page requests are refused.
    const noToken = await fetch(endpoint, { method: "GET" });
    assert.equal(noToken.status, 403, "unauthenticated GET refused");
    const pluginGet = await get({ "x-molis-plugin-page": "1" });
    assert.equal(pluginGet.status, 403, "plugin page GET refused");
    const pluginPost = await post({ enabled: true }, { "x-molis-plugin-page": "1" });
    assert.equal(pluginPost.status, 403, "plugin page POST refused");

    // Default blind (C-11 / D-13).
    const initialRes = await get();
    assert.equal(initialRes.status, 200);
    const initial = await initialRes.json() as CrossSpaceResponse;
    assert.equal(initial.enabled, false);
    assert.equal(initial.all_projects, false);
    assert.deepEqual(initial.project_ids, []);
    assert.deepEqual(initial.projects.map(p => p.project_id).sort(), [alpha.project_id, beta.project_id].sort());
    assert.ok(initial.projects.every(p => p.project_id !== PERSONAL_SPACE_PROJECT_ID && !p.enabled));

    // Track immediate C-09 onRevoked events from UnifiedPermissionService.
    const revoked: PermissionRevokedEvent[] = [];
    const stopListen = host.permissions!.service.onRevoked(event => revoked.push(event));
    try {
      // Enable master switch + tick alpha.
      const enabledRes = await post({ enabled: true, project_ids: [alpha.project_id] });
      assert.equal(enabledRes.status, 200);
      const enabled = await enabledRes.json() as CrossSpaceResponse;
      assert.equal(enabled.enabled, true);
      assert.deepEqual(enabled.project_ids, [alpha.project_id]);
      assert.equal(enabled.projects.find(p => p.project_id === alpha.project_id)?.enabled, true);
      assert.equal(enabled.projects.find(p => p.project_id === beta.project_id)?.enabled, false);

      // Verify bidirectional permission check on UnifiedPermissionService:
      // Personal -> Alpha allowed, Personal -> Beta refused, Alpha -> Personal allowed, Alpha -> Beta refused.
      const checkCross = (from: string, target: string) => host.permissions!.service.check({
        scope: { kind: "partition", partitionId: target },
        subject: { kind: "assistant" },
        caller: { principal: { kind: "assistant" }, project_id: from },
        capability: capability.action("overview.read"),
        effect: "read",
      }).verdict;
      assert.equal(checkCross(PERSONAL_SPACE_PROJECT_ID, alpha.project_id), "allow", "D-13: personal -> ticked alpha allowed");
      assert.equal(checkCross(alpha.project_id, PERSONAL_SPACE_PROJECT_ID), "allow", "D-13: ticked alpha -> personal allowed (bidirectional)");
      assert.equal(checkCross(PERSONAL_SPACE_PROJECT_ID, beta.project_id), "deny", "C-11: personal -> unticked beta refused");
      assert.equal(checkCross(alpha.project_id, beta.project_id), "deny", "C-11: ordinary project -> ordinary project always refused");

      // Single-project toggle: add beta, then uncheck alpha -> C-09 onRevoked fires immediately.
      const addBeta = await post({ project_id: beta.project_id, project_enabled: true });
      assert.equal(addBeta.status, 200);
      assert.deepEqual(((await addBeta.json()) as CrossSpaceResponse).project_ids.sort(), [alpha.project_id, beta.project_id].sort());

      const uncheckAlpha = await post({ project_id: alpha.project_id, project_enabled: false });
      assert.equal(uncheckAlpha.status, 200);
      assert.ok(revoked.some(e => e.capability === capability.spaceUse(alpha.project_id)), "C-09: unchecking alpha fires onRevoked immediately");
      assert.equal(checkCross(PERSONAL_SPACE_PROJECT_ID, alpha.project_id), "deny");
      assert.equal(checkCross(PERSONAL_SPACE_PROJECT_ID, beta.project_id), "allow");

      // Toggle all_projects on -> covers alpha too.
      const allOn = await post({ all_projects: true });
      assert.equal(allOn.status, 200);
      assert.equal(((await allOn.json()) as CrossSpaceResponse).all_projects, true);
      assert.equal(checkCross(PERSONAL_SPACE_PROJECT_ID, alpha.project_id), "allow");
      assert.equal((await post({ project_id: alpha.project_id, project_enabled: true })).status, 200);
      const unselected = await post({ project_id: alpha.project_id, project_enabled: false });
      assert.equal(unselected.status, 200);
      assert.equal((await unselected.json() as CrossSpaceResponse).projects.find(p => p.project_id === alpha.project_id)?.enabled, false);
      assert.equal(checkCross(PERSONAL_SPACE_PROJECT_ID, alpha.project_id), "allow");
      assert.equal(checkCross(alpha.project_id, PERSONAL_SPACE_PROJECT_ID), "allow");

      // Turn off master switch space:cross -> fires onRevoked immediately and blocks both alpha and beta, while keeping ticked list intact.
      const masterOff = await post({ enabled: false });
      assert.equal(masterOff.status, 200);
      const afterOff = await masterOff.json() as CrossSpaceResponse;
      assert.equal(afterOff.enabled, false);
      assert.equal(afterOff.all_projects, true);
      assert.deepEqual(afterOff.project_ids, [beta.project_id]);
      assert.ok(revoked.some(e => e.capability === capability.spaceCross), "C-09: turning off space:cross fires onRevoked immediately");
      assert.equal(checkCross(PERSONAL_SPACE_PROJECT_ID, alpha.project_id), "deny");
      assert.equal(checkCross(PERSONAL_SPACE_PROJECT_ID, beta.project_id), "deny");

      // Re-enable master switch for restart persistence test (turn off all_projects so only beta is ticked).
      assert.equal((await post({ enabled: true, all_projects: false })).status, 200);
      // Validation: enabling unknown project id is refused with 404; enabling reserved "personal" is refused with 400.
      assert.equal((await post({ project_id: "nonexistent-project-id", project_enabled: true })).status, 404);
      assert.equal((await post({ project_id: PERSONAL_SPACE_PROJECT_ID, project_enabled: true })).status, 400);
    } finally {
      stopListen();
    }

    // Permanent across restart: close server + host, reopen same Home, verify grants persisted.
    await new Promise<void>(resolve => server!.close(() => resolve()));
    server = undefined;
    await host.close();

    host = new MolisWorkLocalHost({ homeDirectory: home });
    const reopenedAccess = host.ensureWebCatalog(home, openMolisWorkProjectCatalog);
    host.configurePersonalPlanning(home, reopenedAccess.withCatalog);
    server = createMolisWorkWebServer({ homeDirectory: home, localHost: host, controlToken: token });
    await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
    const address2 = server.address();
    assert.ok(address2 && typeof address2 === "object");
    const origin2 = `http://127.0.0.1:${address2.port}`;
    const persistedRes = await fetch(`${origin2}/api/settings/personal/cross-space`, {
      method: "GET",
      headers: { origin: origin2, "x-molis-work-control-token": token },
    });
    assert.equal(persistedRes.status, 200);
    const persisted = await persistedRes.json() as CrossSpaceResponse;
    assert.equal(persisted.enabled, true, "space:cross persists across restart");
    assert.equal(persisted.all_projects, false);
    assert.deepEqual(persisted.project_ids, [beta.project_id], "ticked space persists across restart");
  } finally {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});

test("P1-33 localhost-19 C-09: Personal Space cross-space POST halts remaining toggles on mid-request revocation and rejects invalid payloads before writing", { timeout: 30_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "personal-cross-space-c09-"));
  const token = randomUUID();
  const host = new MolisWorkLocalHost({ homeDirectory: home });
  let server: ReturnType<typeof createMolisWorkWebServer> | undefined;
  let sessionAlive = true;
  try {
    const access = host.ensureWebCatalog(home, openMolisWorkProjectCatalog);
    const catalog = await host.configurePersonalPlanning(home, access.withCatalog)({ homeDirectory: home }, current => current);
    const alpha = await catalog.createProject({ display_name: "项目甲", actor_id: "user" });
    const beta = await catalog.createProject({ display_name: "项目乙", actor_id: "user" });

    server = createMolisWorkWebServer({
      homeDirectory: home,
      localHost: host,
      controlToken: token,
      assertAccountCurrent: () => {
        if (!sessionAlive) throw new ActionError("actions.forbidden", "会话已撤销，不能继续修改跨空间设置", { text_key: "" });
      },
    });
    await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    const endpoint = `${origin}/api/settings/personal/cross-space`;

    const post = (body: unknown) => fetch(endpoint, {
      method: "POST",
      body: JSON.stringify(body),
      headers: {
        origin,
        "content-type": "application/json",
        "x-molis-work-control-token": token,
        "x-molis-work-idempotency-key": randomUUID(),
      },
    });
    const get = () => fetch(endpoint, {
      method: "GET",
      headers: { origin, "x-molis-work-control-token": token },
    });

    // Pre-validation: invalid later field refuses before writing earlier fields (`enabled` stays false).
    const invalidRes = await post({ enabled: true, project_id: "nonexistent-project-id", project_enabled: true });
    assert.equal(invalidRes.status, 404);
    const afterInvalid = await (await get()).json() as CrossSpaceResponse;
    assert.equal(afterInvalid.enabled, false, "invalid multi-field payload must not partially enable space:cross");

    // Seed enabled=true with alpha only.
    const seedRes = await post({ enabled: true, all_projects: false, project_ids: [alpha.project_id] });
    assert.equal(seedRes.status, 200);

    // Revoke the session right as the first toggle (`enabled: false`) fires `onRevoked` inside UPS:
    // the subsequent toggles (`all_projects: true`, `project_ids: [alpha, beta]`) must NOT write to UPS (C-09).
    const stopListen = host.permissions!.service.onRevoked(event => {
      if (event.capability === capability.spaceCross) sessionAlive = false;
    });
    try {
      const revokedRes = await post({ enabled: false, all_projects: true, project_ids: [alpha.project_id, beta.project_id] });
      assert.equal(revokedRes.status, 403, "mid-request session revocation refuses remaining toggles");
      const errorBody = await revokedRes.json() as { code?: string };
      assert.equal(errorBody.code, "actions.forbidden");
    } finally {
      stopListen();
    }

    // Re-open read authority to inspect persisted UPS state: remaining toggles were never written.
    sessionAlive = true;
    const afterRevoked = await (await get()).json() as CrossSpaceResponse;
    assert.equal(afterRevoked.enabled, false, "first toggle before revocation took effect");
    assert.equal(afterRevoked.all_projects, false, "C-09: all_projects toggle after revocation was skipped");
    assert.deepEqual(afterRevoked.project_ids, [alpha.project_id], "C-09: beta project toggle after revocation was skipped");
  } finally {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});

test("Decision 88 D4 perm-04 single UPS personal-space asset policy exempts AI (assistant, workflow, MCP) and gates only plugins while preserving partition crossFloor", async t => {
  const home = await mkdtemp(join(tmpdir(), "personal-space-d4-"));
  const host = createMolisWorkLocalHost({ homeDirectory: home });
  t.after(async () => {
    await host.close();
    await rm(home, { recursive: true, force: true });
  });
  const service = host.permissions!.service;
  const permits = actionPermission(() => service);
  const projectPluginUuid = "11111111-2222-4333-8444-555555555555";
  const personalPluginUuid = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const provider: ActionProvider = { provider_id: "system.functions", title: "Functions", kind: "system" };
  const releaseP1 = host.runsPluginsBeside("p1", { enabledPluginIds: () => [projectPluginUuid], manifest: () => undefined, grantsOf: () => undefined });
  const releasePersonal = host.runsPluginsBeside(PERSONAL_SPACE_PROJECT_ID, { enabledPluginIds: () => [personalPluginUuid], manifest: () => undefined, grantsOf: () => undefined });
  t.after(() => { releaseP1(); releasePersonal(); });

  const humanCaller: ActionCallContext = { actor_id: "local-person", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "p1", permissions: [] };
  const assistantCaller: ActionCallContext = { actor_id: "local-person", audience: "agent", principal: { kind: "assistant" }, project_id: "p1", permissions: [] };
  const workflowCaller: ActionCallContext = { actor_id: "local-person", audience: "workflow", principal: { kind: "workflow", workflow_id: "wf-1" }, project_id: "p1", permissions: [] };
  const mcpCaller: ActionCallContext = { actor_id: "runtime:codex", audience: "mcp", principal: { kind: "mcp_client", client_id: "runtime:codex" }, project_id: "p1", permissions: [] };
  const projectPluginCaller: ActionCallContext = { actor_id: "local-person", audience: "plugin", principal: { kind: "plugin", plugin_uuid: projectPluginUuid }, project_id: "p1", permissions: [] };
  const personalPluginCaller: ActionCallContext = { actor_id: "local-person", audience: "plugin", principal: { kind: "plugin", plugin_uuid: personalPluginUuid }, project_id: PERSONAL_SPACE_PROJECT_ID, permissions: [] };
  const personalAction = { capability_id: "functions.describe", action: { effect: "read" as const, scope: "home" as const, space: "personal" as const, permissions: [] } };

  // Personal space switch is OFF (p1 unticked): person + AI callers (assistant, workflow, MCP) remain exempt for personal-space assets (D4).
  for (const [label, exemptCaller] of [["human", humanCaller], ["assistant", assistantCaller], ["workflow", workflowCaller], ["mcp", mcpCaller]] as const) {
    assert.equal(canReachPersonalSpaceAsset(service, exemptCaller, "functions.describe", "own_space_only"), true, `${label}: own_space_only exempt under D4`);
    assert.equal(canReachPersonalSpaceAsset(service, exemptCaller, "skills.catalog.list", "tick_shared"), true, `${label}: tick_shared exempt under D4`);
    assert.equal(pluginReachesPersonalSpace(service, exemptCaller, "skills.catalog.list"), true, `${label}: pluginReachesPersonalSpace exempt under D4`);
  }

  // Only plugin callers in unticked p1 are blocked across BOTH personal-space asset modes and actionPermission.
  assert.equal(canReachPersonalSpaceAsset(service, projectPluginCaller, "functions.describe", "own_space_only"), false, "unticked p1 plugin refused own_space_only");
  assert.equal(canReachPersonalSpaceAsset(service, projectPluginCaller, "skills.catalog.list", "tick_shared"), false, "unticked p1 plugin refused tick_shared");
  assert.equal(pluginReachesPersonalSpace(service, projectPluginCaller, "skills.catalog.list"), false, "unticked p1 plugin refused via pluginReachesPersonalSpace");
  assert.equal(permits(projectPluginCaller, personalAction, provider), false, "unticked p1 plugin refused space: personal via actionPermission");

  // Personal space's own enabled plugin reaches both modes and actionPermission.
  assert.equal(canReachPersonalSpaceAsset(service, personalPluginCaller, "functions.describe", "own_space_only"), true, "personal plugin allowed own_space_only");
  assert.equal(canReachPersonalSpaceAsset(service, personalPluginCaller, "skills.catalog.list", "tick_shared"), true, "personal plugin allowed tick_shared");
  assert.equal(permits(personalPluginCaller, personalAction, provider), true, "personal plugin allowed space: personal via actionPermission");

  // Partition-to-partition crossFloor stays unchanged: assistant in unticked p1 still cannot cross into partition:personal directly.
  assert.equal(service.check({
    scope: { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID },
    subject: { kind: "assistant" },
    caller: { principal: { kind: "assistant" }, project_id: "p1" },
    capability: capability.action("overview.read"),
    effect: "read",
  }).verdict, "deny", "partition-to-partition crossFloor remains gated until ticked");

  // Ticking p1 opens tick_shared (Skills/connected services) for p1's plugin and opens crossFloor, while own_space_only stays personal-only.
  const personalScope: PermissionScope = { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID };
  const human = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: PERSONAL_SPACE_PROJECT_ID };
  await service.patchToggle(human, { scope: personalScope, subjectKey: "space:personal", capability: capability.spaceCross, enabled: true });
  await service.patchToggle(human, { scope: personalScope, subjectKey: "space:personal", capability: capability.spaceUse("p1"), enabled: true });

  assert.equal(pluginReachesPersonalSpace(service, projectPluginCaller, "skills.catalog.list"), true, "ticked p1 plugin reaches tick_shared");
  assert.equal(canReachPersonalSpaceAsset(service, projectPluginCaller, "functions.describe", "own_space_only"), false, "ticked p1 plugin still refused own_space_only");
  assert.equal(permits(projectPluginCaller, personalAction, provider), false, "ticked p1 plugin still refused space: personal via actionPermission");
  assert.equal(service.check({
    scope: { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID },
    subject: { kind: "assistant" },
    caller: { principal: { kind: "assistant" }, project_id: "p1" },
    capability: capability.action("overview.read"),
    effect: "read",
  }).verdict, "allow", "partition-to-partition crossFloor allows once ticked");
});

test("D-13 a master switch interrupted while narrowing the selection never opens a saved wider scope", async t => {
  const home = await mkdtemp(join(tmpdir(), "cross-space-narrow-"));
  const host = createMolisWorkLocalHost({ homeDirectory: home });
  t.after(async () => { try { await host.close(); } finally { await rm(home, { recursive: true, force: true }); } });
  const service = host.permissions!.service;
  const spaces = ["keep", "private"].map(project_id => ({ project_id, display_name: project_id }));
  const save = (data: Record<string, unknown>, check?: () => void) => updatePersonalCrossSpaceSettings(service, spaces, data, check);
  await save({ enabled: false, all_projects: true, project_ids: ["keep", "private"] });
  const stopped = new Error("session closed");
  let count = 0;
  await assert.rejects(save({ enabled: true, all_projects: false, project_ids: ["keep"] }, () => { if (++count === 2) throw stopped; }), stopped);
  const allowed = service.check({ scope: { kind: "partition", partitionId: "private" }, subject: { kind: "assistant" },
    caller: { principal: { kind: "assistant" }, project_id: PERSONAL_SPACE_PROJECT_ID }, capability: capability.action("overview.read"), effect: "read" });
  assert.equal(allowed.verdict, "deny");
  await assert.rejects(save({ project_ids: ["keep"], project_enabled: "yes" }), { code: "actions.input_invalid" });
  await assert.rejects(save({ project_id: "private", project_ids: ["keep"], project_enabled: true }), { code: "actions.input_invalid" });
  const after = await save({ enabled: true, all_projects: false, project_ids: ["keep"] });
  assert.deepEqual([after.enabled, after.all_projects, after.project_ids], [true, false, ["keep"]]);
  await assert.rejects(save({ join: "private", project_ids: ["keep"], project_enabled: false }), { code: "actions.input_invalid" });
  assert.deepEqual((await save({ project_ids: ["private"], project_enabled: true })).project_ids, ["keep", "private"]);
  await save({ enabled: false });
  const joined = await save({ join: "private" });
  assert.deepEqual([joined.enabled, joined.all_projects, joined.project_ids], [true, false, ["private"]]);
});
