import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  ACCEPTANCE_DECIDE_PERMISSION, ACCEPTANCE_PROVIDER_ID, ACCEPTANCE_READ_PERMISSION, ACCEPTANCE_REPORT_PERMISSION,
  acceptanceActions, acceptanceRequestId, type AcceptanceReadResult, type AcceptanceSubject, type AcceptanceView,
} from "@molis-ai/molis-work-contracts/modules/acceptance";
import {
  PROJECT_WORKSPACE_PROVIDER_ID, partitionPluginActions, projectPluginActions,
  type VersionedPartitionPluginMembership, type VersionedProjectPluginMembership,
} from "@molis-ai/molis-work-contracts/modules/projects";
import {
  LOCAL_PERSON_ACTOR_ID, bindActionClient, bindActionHandler, type ActionCallContext, type ActionDefinition,
} from "@molis-ai/molis-work-contracts/platform/actions";
import {
  capability, subjectKeyOf, unattendedWorkId,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import {
  PLUGIN_CONTEXT_PROVIDER_ID, pluginContextActions, type PluginContextReader,
} from "@molis-ai/molis-work-contracts/platform/plugin-context";
import type { PluginDefinition, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  SKILLS_MANAGE_PERMISSION, SKILLS_PERMISSIONS, SKILLS_PROVIDER_ID, SKILLS_READ_PERMISSION,
  skillCatalogActions, type SkillBodyReadAnswer, type SkillCatalogEntry, type SkillResourceContent,
} from "@molis-ai/molis-work-contracts/services/skills";
import { WEB_SEARCH_BUILTIN_SOURCE, type WebSearchSettingsView } from "@molis-ai/molis-work-contracts/services/web-search";
import { ActionService, newCallId } from "@molis-ai/molis-work-kernel";
import {
  bindPluginActionRoute, defineSettingsActions, readPluginContext, validateSettingsDeclaration,
} from "@molis-ai/molis-work-plugin-sdk";
import {
  MolisWorkLocalHost, homeAgentDefinitions, type CatalogSkill,
} from "@molis-ai/molis-work-app-local-host";
import { assistantSettingActions, assistantSettingsProvider } from "../apps/local-host/dist/assistant/assistant-setting-records.js";
import { resolveTurnContextStarter } from "../apps/local-host/dist/agent-host-composition.js";
import {
  isPluginPageUrl, pageContextReader, pluginHostActions, pluginPageActions,
} from "../apps/local-host/dist/plugin-actions-client.js";
import {
  projectWorkspaceContext, workspaceContextFromDirectories, workspaceContextReader,
} from "../apps/local-host/dist/mcp-authority.js";
import { pluginContextProvider } from "../apps/local-host/dist/plugin-context-provider.js";
import { switchPluginContext } from "../apps/local-host/dist/plugin-context-settings-http.js";
import { pluginUnattendedFor, unattendedSubject } from "../apps/local-host/dist/plugin-unattended.js";
import { handleShelfHttp } from "../apps/local-host/dist/shelf-part-http.js";
import { skillCatalogProvider } from "../apps/local-host/dist/agent-definitions/skill-catalog-host.js";
import { WEB_SEARCH_QUERY } from "../apps/local-host/dist/web-search-actions.js";
import { BACKGROUND_PLUGIN_ID, backgroundPlugin, backgroundRig } from "./fixtures/home-background-plugin.js";
import { person as hostPerson, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const ALL_ACCEPTANCE = [ACCEPTANCE_READ_PERMISSION, ACCEPTANCE_REPORT_PERMISSION, ACCEPTANCE_DECIDE_PERMISSION];

function fakeRequest(url: string, headers: Record<string, string> = {}, method = "GET"): IncomingMessage {
  const req = new IncomingMessage(new Socket());
  req.method = method;
  req.url = url;
  req.headers = { host: "127.0.0.1:4173", ...headers };
  return req;
}

function testManifest(plugin_uuid: string, name: string, actions: readonly ActionDefinition[]): PluginManifest {
  return {
    plugin_uuid,
    name,
    publisher: { publisher_id: "test" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    permissions: [],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
    actions,
  };
}

function testStartContext(plugin_id: string, project_id?: string): PluginStartContext {
  return {
    install_id: "inst-1",
    installation_generation: "gen-1",
    provider_id: plugin_id,
    plugin_id,
    deployment: "local",
    grants: [],
    ...(project_id ? { project_id } : {}),
    requireGrant() {},
  };
}

// ── #3: Missing "mcp" / "workflow" audiences ────────────────────────────────

test("#3 acceptance: MCP reads, delivers and reports through or_readers, ignores acting_for, and cannot attach/withdraw/review/decide", { timeout: 90_000 }, async t => {
  const built = await backgroundRig(t, backgroundPlugin(() => ({ source: { surface: BACKGROUND_PLUGIN_ID, title: "示例", icon: "list" }, tasks: [] }), { reader: true }), ["A"]);
  const a = built.project("A"), client = built.host.actionClient(a);
  const person: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" },
    project_id: a.project_id, permissions: [...ALL_ACCEPTANCE, "homebg:read"],
  };
  const provider = (await client.discover(person)).find(view => view.provider.plugin_id === BACKGROUND_PLUGIN_ID)!.provider.provider_id;
  const subject: AcceptanceSubject = { provider_id: provider, subject: { kind: "homebg_task", id: "j1" } };
  const call = <T = AcceptanceView>(caller: ActionCallContext, action: { capability_id: string }, input: unknown) =>
    client.invoke(caller, { capability_id: action.capability_id, provider_id: ACCEPTANCE_PROVIDER_ID }, input) as Promise<T>;

  await call(person, acceptanceActions.set, {
    subject,
    requirements: [{ id: "r1", statement: "外部 MCP 可验收闭环", requires_person: false }],
  });

  const mcpBase: ActionCallContext = {
    actor_id: "runtime:codex", audience: "mcp", principal: { kind: "mcp_client", client_id: "runtime:codex" },
    project_id: a.project_id, permissions: [...ALL_ACCEPTANCE, "homebg:read"], runtime_session_id: "external-sess-1",
  };
  // Without subject reader permission, MCP is refused even with a forged acting_for (`S-acceptance-subject-owner`).
  const blindMcp: ActionCallContext = {
    ...mcpBase,
    permissions: ALL_ACCEPTANCE,
    acting_for: { provider_id: subject.provider_id, kind: subject.subject.kind, id: subject.subject.id },
  };
  await assert.rejects(call(blindMcp, acceptanceActions.read, { subjects: [subject] }), { code: "acceptance.subject_unknown" });
  await assert.rejects(call(blindMcp, acceptanceActions.deliver, { subject, version: "v1" }), { code: "acceptance.subject_unknown" });
  await assert.rejects(call(blindMcp, acceptanceActions.report, {
    subject, reports: [{ requirement_id: "r1", verdict: "supports", checked: { version: "v1" }, method: "cli", observed: "ok" }],
  }), { code: "acceptance.subject_unknown" });

  // With subject reader permission, MCP reads, records a delivery, and submits a verification report.
  const initial = await call<AcceptanceReadResult>(mcpBase, acceptanceActions.read, { subjects: [subject] });
  assert.equal(initial.views[0]!.requirements.length, 1);
  const delivered = await call(mcpBase, acceptanceActions.deliver, { subject, version: "v1", made_in: { run_id: "forged-run" } });
  assert.equal(delivered.version, "v1");
  const reported = await call(mcpBase, acceptanceActions.report, {
    subject,
    reports: [{ requirement_id: "r1", verdict: "supports", checked: { version: "v1" }, method: "unit test", observed: "all passed" }],
  });
  assert.equal(reported.requirements[0]!.verified, true);
  assert.equal(reported.requirements[0]!.check?.reported_by, "runtime:codex");

  // Person-only and owner-only actions remain refused for MCP (`S-acceptance-person-decides`, `S-acceptance-subject-owner`).
  for (const [def, input] of [
    [acceptanceActions.set, { subject, requirements: [{ id: "r1", statement: "篡改", requires_person: false }] }],
    [acceptanceActions.attach, { subject, requirement: { id: "r1", version: 1 }, evidence_id: "00000000-0000-4000-8000-000000000001", object: { kind: "artifact", id: "x" } }],
    [acceptanceActions.withdraw, { subject, evidence_id: "00000000-0000-4000-8000-000000000001" }],
    [acceptanceActions.review, { request_id: acceptanceRequestId(subject) }],
    [acceptanceActions.decide, { subject, version: "v1", accepts: [{ id: "r1", version: 1 }], returns: [] }],
  ] as const) {
    await assert.rejects(call(mcpBase, def, input), { code: "actions.forbidden" }, def.capability_id);
  }
});

test("#3 skills: MCP reads auto skills and declared resources with skills:read, fails closed on manual/off, and cannot mutate settings", async t => {
  const home = await mkdtemp(join(tmpdir(), "skills-mcp-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const definitions = homeAgentDefinitions(home);
  const resourceBytes = Buffer.from("# Checklist\n", "utf8");
  const resourcePath = "skills/auto-skill/references/checklist.md";
  const pluginId = "242f7cad-0dfb-433e-9cec-78141a7051e4";
  const makeSkill = (skill_id: string, default_state: "auto" | "manual", withResource = false): CatalogSkill => ({
    ref: { source: { kind: "plugin", plugin_id: pluginId }, install_id: "inst-1", skill_id },
    declaration: {
      skill_id, name: skill_id, summary: skill_id, description: `Use ${skill_id}`, applies_to: "both", tools: [],
      ...(withResource ? { resources: [{ path: resourcePath, role: "reference" as const, media_type: "text/markdown", bytes: resourceBytes.length, sha256: createHash("sha256").update(resourceBytes).digest("hex") }] } : {}),
    },
    body: `Body of ${skill_id}`,
    pack: { plugin_id: pluginId, title: "Pack", publisher_label: "Example", scope: "project" },
    availability: { available: true },
    default_state,
    assertCurrent: () => {},
  });
  const autoSkill = makeSkill("auto-skill", "auto", true);
  const manualSkill = makeSkill("manual-skill", "manual");
  const offSkill = makeSkill("off-skill", "auto");
  definitions.skills.set("project-a", "inst-1", "off-skill", "off", "person");

  const service = new ActionService();
  t.after(service.registerProvider(skillCatalogProvider({
    definitions,
    withSkills: async (_caller, use) => use([autoSkill, manualSkill, offSkill]),
    resource: () => resourceBytes,
  })));
  const mcp = (permissions: string[]): ActionCallContext => ({
    actor_id: "runtime:codex", project_id: "project-a", audience: "mcp",
    principal: { kind: "mcp_client", client_id: "runtime:codex" }, permissions,
  });

  // Missing skills:read is refused (non-empty permission prevents openByDefault).
  await assert.rejects(service.invoke(mcp([]), { capability_id: skillCatalogActions.list.capability_id, provider_id: SKILLS_PROVIDER_ID }, {}), { code: "actions.forbidden" });

  // With skills:read, MCP lists auto + manual (hides off), reads auto body + resource, gets not_named on manual, and records no uses.
  const listed = await service.invoke(mcp([SKILLS_READ_PERMISSION]), { capability_id: skillCatalogActions.list.capability_id, provider_id: SKILLS_PROVIDER_ID }, {}) as { skills: SkillCatalogEntry[] };
  assert.deepEqual(listed.skills.map(s => s.ref.skill_id).sort(), ["auto-skill", "manual-skill"]);
  const bodies = await service.invoke(mcp([SKILLS_READ_PERMISSION]), { capability_id: skillCatalogActions.readBodies.capability_id, provider_id: SKILLS_PROVIDER_ID }, {
    refs: [autoSkill.ref, manualSkill.ref, offSkill.ref],
  }) as SkillBodyReadAnswer;
  assert.equal(bodies.results[0]!.ok, true);
  assert.deepEqual(bodies.results[1], { ref: manualSkill.ref, ok: false, reason: "not_named" });
  assert.deepEqual(bodies.results[2], { ref: offSkill.ref, ok: false, reason: "off" });
  const resource = await service.invoke(mcp([SKILLS_READ_PERMISSION]), { capability_id: skillCatalogActions.readResource.capability_id, provider_id: SKILLS_PROVIDER_ID }, {
    ref: autoSkill.ref, path: resourcePath,
  }) as SkillResourceContent;
  assert.equal(resource.content, "# Checklist\n");
  assert.deepEqual(definitions.skills.uses("inst-1", "auto-skill"), [], "MCP read without a round records no round use");

  // Settings mutation stays user-only even with skills:manage.
  await assert.rejects(service.invoke(mcp([...SKILLS_PERMISSIONS, SKILLS_MANAGE_PERMISSION]), { capability_id: skillCatalogActions.setState.capability_id, provider_id: SKILLS_PROVIDER_ID }, {
    scope: "project", install_id: "inst-1", skill_id: "auto-skill", state: "off",
  }), { code: "actions.forbidden" });
});

test("#3 projects.plugins.get & partitions.plugins.get allow mcp and workflow while .set stays user-only", async t => {
  const service = new ActionService();
  const pluginUuid = "94020ba8-1177-4976-a21a-f2ee58b702e2";
  t.after(service.registerProvider({
    provider: { provider_id: PROJECT_WORKSPACE_PROVIDER_ID, title: "Workspaces", kind: "system" },
    definitions: [projectPluginActions.get, projectPluginActions.set, partitionPluginActions.get, partitionPluginActions.set],
    handlers: [
      bindActionHandler(projectPluginActions.get, () => ({ plugins: [pluginUuid], revision: "rev-1" })),
      bindActionHandler(projectPluginActions.set, () => ({ plugins: [pluginUuid], revision: "rev-2" })),
      bindActionHandler(partitionPluginActions.get, (_input, caller) => ({ partition_id: caller.project_id!, plugins: [pluginUuid], revision: "rev-1" })),
      bindActionHandler(partitionPluginActions.set, (_input, caller) => ({ partition_id: caller.project_id!, plugins: [pluginUuid], revision: "rev-2" })),
    ],
  }));

  for (const [audience, principal] of [
    ["mcp", { kind: "mcp_client", client_id: "runtime:codex" }],
    ["workflow", { kind: "workflow", workflow_id: "wf-1" }],
  ] as const) {
    const caller: ActionCallContext = { actor_id: `${audience}:caller`, project_id: "p1", audience, principal, permissions: ["projects:settings"] };
    assert.deepEqual(await service.invoke(caller, projectPluginActions.get, {}) as VersionedProjectPluginMembership, { plugins: [pluginUuid], revision: "rev-1" });
    assert.deepEqual(await service.invoke(caller, partitionPluginActions.get, {}) as VersionedPartitionPluginMembership, { partition_id: "p1", plugins: [pluginUuid], revision: "rev-1" });
    await assert.rejects(service.invoke(caller, projectPluginActions.set, { plugin_id: pluginUuid, enabled: false }), { code: "actions.forbidden" });
    await assert.rejects(service.invoke(caller, partitionPluginActions.set, { changes: [{ plugin_id: pluginUuid, enabled: false }] }), { code: "actions.forbidden" });
  }
});

test("#3 connectors.web_search.sources allows mcp with WEB_SEARCH_QUERY, leaks no secrets, and refuses default.set", async t => {
  const home = await mkdtemp(join(tmpdir(), "web-search-mcp-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  t.after(async () => { await host.close(); await rm(home, { recursive: true, force: true }); });
  const client = host.homeActionClient();
  const mcp = (permissions: string[]): ActionCallContext => ({
    actor_id: "runtime:codex", project_id: null, audience: "mcp",
    principal: { kind: "mcp_client", client_id: "runtime:codex" }, permissions,
  });

  await assert.rejects(client.invoke(mcp([]), { capability_id: "connectors.web_search.sources" }, {}), { code: "actions.forbidden" });
  const view = await client.invoke(mcp([WEB_SEARCH_QUERY]), { capability_id: "connectors.web_search.sources" }, {}) as WebSearchSettingsView;
  assert.equal(view.default_source, WEB_SEARCH_BUILTIN_SOURCE);
  assert.equal(Array.isArray(view.sources), true);
  assert.equal(JSON.stringify(view).includes("api_key"), false);
  await assert.rejects(client.invoke(mcp([WEB_SEARCH_QUERY, "web_search:manage"]), { capability_id: "connectors.web_search.default.set" }, { source_id: WEB_SEARCH_BUILTIN_SOURCE }), { code: "actions.forbidden" });
});

// ── #4: system.context cross-entry context_reader injection ─────────────────

test("#4 pageContextReader supports titleOf, workspace, fallbackPage, cross-origin rejection and plugin URL matching", async () => {
  const pluginId = "9a1f6c52-70de-4d0b-8f0a-31c2b7e4d501";
  assert.equal(isPluginPageUrl(new URL(`http://127.0.0.1:4173/projects/p1/plugins/${pluginId}`), pluginId), true);
  assert.equal(isPluginPageUrl(new URL(`http://127.0.0.1:4173/projects/p1/side/${pluginId}/main`), pluginId), true);
  assert.equal(isPluginPageUrl(new URL(`http://127.0.0.1:4173/projects/p1/?openSurface=${pluginId}`), pluginId), true);
  assert.equal(isPluginPageUrl(new URL("http://127.0.0.1:4173/projects/p1/"), pluginId), false);

  const ws = { name: "molis", path: "/work/molis" };
  const sameOrigin = pageContextReader(
    fakeRequest("/projects/p1/api/plugins/x/call", { referer: `http://127.0.0.1:4173/projects/p1/plugins/${pluginId}` }),
    new URL("http://127.0.0.1:4173/projects/p1/api/plugins/x/call"),
    { titleOf: page => isPluginPageUrl(page, pluginId) ? "My Plugin" : null, workspace: () => ws },
  );
  assert.deepEqual(await sameOrigin?.page?.({}, "p"), { url: `/projects/p1/plugins/${pluginId}`, title: "My Plugin", provenance: "client_reported" });
  assert.deepEqual(await sameOrigin?.workspace?.({}, "p"), ws);

  // Cross-origin Referer drops page (never trusts foreign origin) while still preserving live project workspace.
  const crossOrigin = pageContextReader(
    fakeRequest("/projects/p1/api/plugins/x/call", { referer: "https://evil.example/steal" }),
    new URL("http://127.0.0.1:4173/projects/p1/api/plugins/x/call"),
    { workspace: () => ws },
  );
  assert.equal(crossOrigin?.page, undefined);
  assert.deepEqual(await crossOrigin?.workspace?.({}, "p"), ws);

  // Missing Referer with host fallbackPage returns host_snapshot + workspace.
  const withFallback = pageContextReader(
    fakeRequest("/projects/p1/api/host/plugin-page-actions"),
    new URL("http://127.0.0.1:4173/projects/p1/api/host/plugin-page-actions"),
    { fallbackPage: () => ({ url: `/projects/p1/plugins/${pluginId}`, title: "My Plugin", provenance: "host_snapshot" }), workspace: () => ws },
  );
  assert.deepEqual(await withFallback?.page?.({}, "p"), { url: `/projects/p1/plugins/${pluginId}`, title: "My Plugin", provenance: "host_snapshot" });
  assert.deepEqual(await withFallback?.workspace?.({}, "p"), ws);

  // Workspace directory picker prefers non-missing default, then first non-missing, else null.
  assert.deepEqual(workspaceContextFromDirectories([
    { canonical_path: "/work/secondary", display_name: "secondary", default: false, state: "ok" },
    { canonical_path: "/work/main", display_name: "main-repo", default: true, state: "ok" },
  ]), { name: "main-repo", path: "/work/main" });
  assert.deepEqual(workspaceContextFromDirectories([
    { canonical_path: "/work/gone", display_name: "gone", default: true, state: "missing" },
    { canonical_path: "/work/live", display_name: "", default: false, state: "ok" },
  ]), { name: "live", path: "/work/live" });
  assert.equal(workspaceContextFromDirectories([{ canonical_path: "/work/gone", default: true, state: "missing" }]), null);
});

test("#4 pluginPageActions and project-plugin-http inject page + workspace context_reader while keeping UPS gating and background jobs empty", { timeout: 90_000 }, async t => {
  const PLUGIN_ID = "9a1f6c52-70de-4d0b-8f0a-31c2b7e4d599";
  const readCtxAction: ActionDefinition<Record<string, never>, { page: unknown; workspace: unknown }> = {
    capability_id: "ctxprobe.read",
    operation: "query",
    action: {
      title: "Read context probe", description: "Probe page and workspace context.", kind: "query", effect: "read",
      scope: "project", audiences: ["user", "plugin"], permissions: [], subject_kinds: [],
      input_schema: { type: "object", properties: {} }, output_schema: { type: "object" },
    },
  };
  const contributionId = `${PLUGIN_ID}.main`;
  const viewDescriptor = {
    contribution_id: contributionId, kind: "primary-page" as const, label: "Context Probe", slots: [] as const,
    surfaces: [{ surface_id: "main", target_slot_id: "workbench.main" as const, format: "declarative-html" as const }],
  };
  const definition: PluginDefinition = {
    manifest: {
      plugin_uuid: PLUGIN_ID, name: "Context Probe",
      publisher: { publisher_id: "test" }, entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
      permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] },
      ui: { contributions: [contributionId], views: [{ view_id: "main", slot: "stage", title: "Context Probe" }] },
      actions: [readCtxAction],
      routes: [{ route_id: "ctxprobe.route", method: "POST", path: "/probe" }],
    },
    async start(ctx: PluginStartContext) {
      const actions = ctx.services!.actions!;
      const readBoth = async () => ({
        page: await readPluginContext(actions, "page"),
        workspace: await readPluginContext(actions, "workspace"),
      });
      return {
        views: [{ descriptor: viewDescriptor, render: () => "<div/>" }],
        actions: [{ ...readCtxAction, handle: readBoth }],
        routes: [bindPluginActionRoute(ctx, readCtxAction, () => ({}), "ctxprobe.route")],
      };
    },
  };

  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [definition] } });
  const project = await f.project("Context Project");

  // 1. Open a real plugin page and call the plugin's own action through /api/host/plugin-page-actions (non-delegating plugin!).
  const openRes = await f.request(`/projects/${project.project_id}/api/host/plugin-pages`, {
    method: "POST", body: { plugin_id: PLUGIN_ID },
  });
  assert.equal(openRes.status, 200, await openRes.clone().text());
  const { page_id } = await openRes.json() as { page_id: string };
  const referer = `${f.origin}/projects/${project.project_id}/plugins/${PLUGIN_ID}`;

  const pageActionRes = await f.request(`/projects/${project.project_id}/api/host/plugin-page-actions`, {
    method: "POST",
    headers: { "x-molis-plugin-page": page_id, referer },
    body: { reference: { capability_id: readCtxAction.capability_id }, input: {} },
  });
  assert.equal(pageActionRes.status, 200, await pageActionRes.clone().text());
  const fromPageAction = await pageActionRes.json() as { page: { url: string; title: string; provenance: string } | null; workspace: { name: string; path: string } | null };
  assert.deepEqual(fromPageAction.page, { url: `/projects/${project.project_id}/plugins/${PLUGIN_ID}`, title: "Context Probe", provenance: "client_reported" });
  assert.ok(fromPageAction.workspace && fromPageAction.workspace.path.length > 0 && fromPageAction.workspace.name.length > 0, "pluginPageActions injects project workspace");

  // 2. Without Referer, /api/host/plugin-page-actions still supplies host_snapshot page + project workspace.
  const noRefererRes = await f.request(`/projects/${project.project_id}/api/host/plugin-page-actions`, {
    method: "POST",
    headers: { "x-molis-plugin-page": page_id },
    body: { reference: { capability_id: readCtxAction.capability_id }, input: {} },
  });
  assert.equal(noRefererRes.status, 200, await noRefererRes.clone().text());
  const fromFallback = await noRefererRes.json() as { page: { url: string; title: string; provenance: string } | null; workspace: { name: string; path: string } | null };
  assert.deepEqual(fromFallback.page, { url: `/projects/${project.project_id}/plugins/${PLUGIN_ID}`, title: "Context Probe", provenance: "host_snapshot" });
  assert.deepEqual(fromFallback.workspace, fromPageAction.workspace);

  // 3. Project plugin HTTP route (/api/plugins/<id>/probe) injects titleOf + project workspace.
  const routeRes = await f.request(`/projects/${project.project_id}/api/plugins/${PLUGIN_ID}/probe`, {
    method: "POST",
    headers: { referer },
    body: {},
  });
  assert.equal(routeRes.status, 200, await routeRes.clone().text());
  const fromRoute = await routeRes.json() as { page: { url: string; title: string; provenance: string } | null; workspace: { name: string; path: string } | null };
  assert.deepEqual(fromRoute.page, { url: `/projects/${project.project_id}/plugins/${PLUGIN_ID}`, title: "Context Probe", provenance: "client_reported" });
  assert.deepEqual(fromRoute.workspace, fromPageAction.workspace);

  // 4. Turning off page context via UPS immediately blocks page while keeping workspace readable (`S-plugin-context`).
  await switchPluginContext(f.host.permissions!.service, [{ plugin_uuid: PLUGIN_ID }], { plugin_uuid: PLUGIN_ID, item: "page", enabled: false });
  const afterOffRes = await f.request(`/projects/${project.project_id}/api/host/plugin-page-actions`, {
    method: "POST",
    headers: { "x-molis-plugin-page": page_id, referer },
    body: { reference: { capability_id: readCtxAction.capability_id }, input: {} },
  });
  assert.equal(afterOffRes.status, 200);
  const afterOff = await afterOffRes.json() as { page?: unknown; workspace: { name: string; path: string } | null };
  assert.equal(afterOff.page, undefined, "readPluginContext returns undefined when page switch is off");
  assert.deepEqual(afterOff.workspace, fromPageAction.workspace);
});

test("#4 pluginPageActions fallback workspace option injects workspace when request.context_reader omits it", async () => {
  const PLUGIN_ID = "9a1f6c52-70de-4d0b-8f0a-31c2b7e4d577";
  const def: ActionDefinition<Record<string, never>, unknown> = {
    capability_id: "ws.probe", operation: "query",
    action: {
      title: "Probe", description: "Probe", kind: "query", effect: "read",
      scope: "project", audiences: ["user", "plugin"], permissions: [], subject_kinds: [],
      input_schema: { type: "object", properties: {} }, output_schema: { type: "object" },
    },
  };
  const seen: (PluginContextReader | undefined)[] = [];
  const service = new ActionService(undefined, { pluginPermits: () => true });
  service.registerProvider({
    provider: { provider_id: PLUGIN_ID, title: "Probe", kind: "plugin", plugin_id: PLUGIN_ID, project_id: "p1" },
    definitions: [def],
    handlers: [bindActionHandler(def, (_input, caller) => { seen.push(caller.context_reader); return { ok: true }; })],
  });
  const manifest = testManifest(PLUGIN_ID, "Probe", [def]);
  const startCtx = testStartContext(PLUGIN_ID, "p1");
  const pluginCaller = { plugin_id: PLUGIN_ID, install_id: "inst-1", actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "p1", declaration: { manifest }, assertActive: () => {} } as never;
  const actions = pluginHostActions(startCtx, manifest, { client: service, actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "p1", assertActive: () => {}, pluginCaller });
  const invoke = pluginPageActions(manifest, startCtx, {
    client: service, actions, caller: pluginCaller, provider: PLUGIN_ID,
    workspace: projectId => ({ name: `ws-${projectId}`, path: `/work/${projectId}` }),
  });
  await invoke({
    reference: { capability_id: def.capability_id }, input: {}, project_id: "p1",
    signal: new AbortController().signal, assertCurrent: () => {}, beforeEffect: async () => {}, beforeBackgroundEffect: async () => {},
  });
  assert.deepEqual(await seen[0]?.workspace?.({}, "p"), { name: "ws-p1", path: "/work/p1" });
});

test("#4 pluginUnattendedFor and workspaceContextReader inject workspace context_reader with UPS gating", async t => {
  const home = await mkdtemp(join(tmpdir(), "unattended-ctx-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const permissions = testPermissionService();
  const WORKFLOW_PLUGIN_ID = "9a1f6c52-70de-4d0b-8f0a-31c2b7e4d588";
  const own: ActionDefinition<Record<string, never>, boolean> = {
    capability_id: "wf.run", operation: "command",
    action: {
      title: "Run workflow", description: "Run.", kind: "operation", effect: "local_write",
      scope: "project", audiences: ["workflow"], permissions: [], subject_kinds: [],
      trusted_grant: { id: "daily", title: "Daily", version: "v1", uses: "Run daily" },
      input_schema: { type: "object", properties: {} }, output_schema: { type: "boolean" },
    },
  };
  await permissions.recordActionGrant(
    { principal: { kind: "human", entry: "workbench" }, project_id: "p1" },
    {
      scope: { kind: "partition", partitionId: "p1" },
      subjectKey: subjectKeyOf(unattendedSubject(unattendedWorkId(WORKFLOW_PLUGIN_ID, "daily"))),
      capability: capability.runsByItself,
      source: "approval_card",
      subjectLabel: { literal: "Daily" },
      coverage: { plugin_uuid: WORKFLOW_PLUGIN_ID, version: "v1", uses: [], asks: [] },
    },
    () => {},
  );

  const seen: (PluginContextReader | undefined)[] = [];
  const fakeClient = {
    discover: async () => [],
    discoverOne: async () => undefined,
    invoke: async (caller: ActionCallContext) => { seen.push(caller.context_reader); return true; },
  };
  const port = pluginUnattendedFor(
    testManifest(WORKFLOW_PLUGIN_ID, "Workflow", [own]),
    testStartContext(WORKFLOW_PLUGIN_ID, "p1"),
    {
      home, client: fakeClient as never, project_id: "p1", permissions: () => permissions, assertActive: () => {},
      workspace: () => ({ name: "repo", path: "/work/repo" }),
    },
  )!;
  await port.run("daily", "v1", own, {});
  assert.equal(seen.length, 1);
  assert.deepEqual(await seen[0]?.workspace?.({}, "p"), { name: "repo", path: "/work/repo" });

  // workspaceContextReader + projectWorkspaceContext work through ActionService + pluginContextProvider + UPS.
  const service = new ActionService(undefined, { pluginPermits: (_caller, action) => {
    const cap = action.action.permissions[0];
    if (!cap) return true;
    return permissions.check({ scope: { kind: "home" }, subject: { kind: "plugin", pluginUuid: WORKFLOW_PLUGIN_ID },
      caller: { principal: { kind: "plugin", plugin_uuid: WORKFLOW_PLUGIN_ID }, project_id: "p1" }, capability: `service:${cap}`, effect: "read" }).verdict === "allow";
  } });
  t.after(service.registerProvider(pluginContextProvider()));
  const reader = workspaceContextReader(() => projectWorkspaceContext(
    async (_opts, op) => op({ projectDirectories: () => ({ directories: [{ canonical_path: "/work/bound", display_name: "bound-project", default: true, state: "ok" }] }) }),
    home,
    "p1",
  ));
  const asPlugin = bindActionClient(service, () => ({
    actor_id: "person", audience: "plugin", principal: { kind: "plugin", plugin_uuid: WORKFLOW_PLUGIN_ID },
    project_id: "p1", permissions: [], call_id: newCallId(), context_reader: reader,
  }));
  assert.deepEqual(await readPluginContext(asPlugin, "workspace"), { name: "bound-project", path: "/work/bound" });
  await switchPluginContext(permissions, [{ plugin_uuid: WORKFLOW_PLUGIN_ID }], { plugin_uuid: WORKFLOW_PLUGIN_ID, item: "workspace", enabled: false });
  assert.equal(await readPluginContext(asPlugin, "workspace"), undefined, "UPS switch off blocks workspace read");
  // MCP and workflow callers still cannot invoke system.context directly (`S-plugin-context` PCX-04).
  for (const [audience, principal] of [
    ["mcp", { kind: "mcp_client", client_id: "runtime:codex" }],
    ["workflow", { kind: "workflow", workflow_id: "wf:1" }],
  ] as const) {
    await assert.rejects(service.invoke({ actor_id: "x", audience, principal, project_id: "p1", permissions: ["context:workspace"], context_reader: reader },
      { ...pluginContextActions.workspace, provider_id: PLUGIN_CONTEXT_PROVIDER_ID }, {}), { code: "actions.forbidden" });
  }
});

test("#4 resolveTurnContextStarter inherits outer action context_reader and lets explicit turn_context override", async () => {
  assert.equal(resolveTurnContextStarter(undefined, undefined), undefined);

  const outer: PluginContextReader = {
    page: () => ({ url: "/projects/p1/plugins/alpha", title: "Alpha", provenance: "client_reported" }),
    selection: () => ({ text: "outer selection", truncated: false, unsaved: false }),
    object: () => ({ kind: "doc", id: "d1", title: "Outer Doc", unsaved: false, cursor: null }),
    work: () => ({ title: "Outer Work", subject: { provider_id: "p", kind: "task", id: "t1" } }),
  };
  const inherited = resolveTurnContextStarter(outer, undefined);
  assert.ok(inherited);
  assert.deepEqual(await inherited.page?.({}, "r"), { url: "/projects/p1/plugins/alpha", title: "Alpha", provenance: "client_reported" });
  assert.deepEqual(await inherited.selection?.({}, "r"), { text: "outer selection", truncated: false, unsaved: false });
  assert.deepEqual(await inherited.object?.({}, "r"), { kind: "doc", id: "d1", title: "Outer Doc", unsaved: false, cursor: null });
  assert.equal(typeof inherited.work_subject, "function");
  assert.deepEqual(await (inherited.work_subject as (r: string) => Promise<unknown>)("r"), { provider_id: "p", kind: "task", id: "t1" });

  const overridden = resolveTurnContextStarter(outer, {
    page: () => ({ url: "/projects/p1/plugins/beta", title: "Beta", provenance: "host_snapshot" }),
    work_subject: { provider_id: "p", kind: "goal", id: "g2" },
  });
  assert.ok(overridden);
  assert.deepEqual(await overridden.page?.({}, "r"), { url: "/projects/p1/plugins/beta", title: "Beta", provenance: "host_snapshot" });
  assert.deepEqual(await overridden.selection?.({}, "r"), { text: "outer selection", truncated: false, unsaved: false });
  assert.deepEqual(overridden.work_subject, { provider_id: "p", kind: "goal", id: "g2" });
});

test("#4 handleShelfHttp injects titleOf and project workspace into Shelf project-prefixed routes", async t => {
  const home = await mkdtemp(join(tmpdir(), "shelf-ctx-"));
  const realHost = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  t.after(async () => { await realHost.close(); await rm(home, { recursive: true, force: true }); });
  const projectDb = join(home, "p1.sqlite");
  await realHost.withProject({ project_id: "p1", storage_key: projectDb }, () => {});

  const shelfAction: ActionDefinition<Record<string, never>, { page: unknown; workspace: unknown }> = {
    capability_id: "shelf.probe", operation: "query",
    action: {
      title: "Shelf probe", description: "Probe", kind: "query", effect: "read",
      scope: "project", audiences: ["user", "plugin"], permissions: [], subject_kinds: [],
      input_schema: { type: "object", properties: {} }, output_schema: { type: "object" },
    },
  };
  const manifest = testManifest("system.shelf", "Shelf", [shelfAction]);
  const startCtx = testStartContext("system.shelf", "p1");
  const seen: (PluginContextReader | undefined)[] = [];
  const service = new ActionService(undefined, { pluginPermits: () => true });
  service.registerProvider({
    provider: { provider_id: "system.shelf", title: "Shelf", kind: "system", project_id: "p1" },
    definitions: [shelfAction],
    handlers: [bindActionHandler(shelfAction, (_input, caller) => { seen.push(caller.context_reader); return { page: null, workspace: null }; })],
  });
  const pluginCaller = { plugin_id: "system.shelf", install_id: "inst-1", actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "p1", declaration: { manifest }, assertActive: () => {} } as never;
  const actions = pluginHostActions(startCtx, manifest, { client: service, actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "p1", assertActive: () => {}, pluginCaller });
  const router = {
    match: () => ({ route_id: "shelf.probe" }),
    async dispatch(input: { execution?: Parameters<typeof actions.invoke>[2] }) {
      await actions.invoke(shelfAction, {}, input.execution);
      return { status: 200, body: { ok: true } };
    },
  };
  const host = {
    lifecycle: () => realHost.lifecycle(),
    actionClient: () => service,
    homeActionClient: () => service,
    inspectPreparedActionMetadata: async (caller: ActionCallContext) => service.discover(caller),
    withProject: realHost.withProject.bind(realHost),
    permissions: realHost.permissions,
    shelf: {
      manifest,
      record: { install_id: "inst-1", plugin_uuid: "system.shelf" },
      records: () => [],
      ready: async () => {},
      contribution: () => ({ views: [] }),
      installation: (id: string) => id === "inst-1" ? { install_id: "inst-1" } : undefined,
      router: () => router,
      lifecycle: { installation: () => ({ holds: () => true }), activeInstance: () => undefined },
    },
  } as never;

  const runRoute = async (referer: string): Promise<PluginContextReader | undefined> => {
    seen.length = 0;
    const req = fakeRequest("/projects/p1/api/plugins/system.shelf/probe", { referer }, "GET");
    let status = 0;
    const res = new ServerResponse(req);
    res.writeHead = ((code: number) => { status = code; return res; }) as never;
    res.end = (() => res) as never;
    const handled = await handleShelfHttp(
      req,
      res,
      new URL("http://127.0.0.1:4173/projects/p1/api/plugins/system.shelf/probe"),
      host,
      "tok",
      "default-src 'self'",
      async projectId => projectId === "p1" ? {
        database_path: projectDb,
        display_name: "Alpha Project",
        workspace: () => ({ name: "alpha-repo", path: "/work/alpha" }),
        reaches: () => true,
      } : null,
    );
    assert.equal(handled, true);
    assert.equal(status, 200);
    return seen[0];
  };

  const fromShelfPage = await runRoute("http://127.0.0.1:4173/projects/p1/plugins/system.shelf");
  assert.deepEqual(await fromShelfPage?.page?.({}, "r"), { url: "/projects/p1/plugins/system.shelf", title: "Shelf", provenance: "client_reported" });
  assert.deepEqual(await fromShelfPage?.workspace?.({}, "r"), { name: "alpha-repo", path: "/work/alpha" });

  const fromProjectHome = await runRoute("http://127.0.0.1:4173/projects/p1/");
  assert.deepEqual(await fromProjectHome?.page?.({}, "r"), { url: "/projects/p1/", title: "Alpha Project", provenance: "client_reported" });
  assert.deepEqual(await fromProjectHome?.workspace?.({}, "r"), { name: "alpha-repo", path: "/work/alpha" });
});

// ── #10: defineSettingsActions readAudiences + assistantSettingActions ──────

test("#10 defineSettingsActions supports readAudiences narrowing and assistantSettingActions declares user-only read", async t => {
  assert.deepEqual(assistantSettingActions.read.action.audiences, ["user"]);
  assert.deepEqual(assistantSettingActions.write.action.audiences, ["user"]);

  const custom = defineSettingsActions({
    scope: "home",
    readAudiences: ["user"],
    read: { capability_id: "narrow.settings.read", title: "Read", description: "Read", permissions: [] },
    write: { capability_id: "narrow.settings.write", title: "Write", description: "Write", permissions: [], effect: "local_write" },
  });
  assert.deepEqual(custom.read.action.audiences, ["user"]);
  assert.deepEqual(validateSettingsDeclaration({
    plugin_uuid: "98ad8919-eae1-4129-8894-3bfc9dcdb860",
    ui: { locales: { text_prefix: "narrow" } },
    actions: [custom.read, custom.write],
    settings_entries: {
      entries: [{ key: "flag", title: { key: "narrow.flag" }, layers: ["personal"], schema: { type: "boolean" } }],
      read: { capability_id: custom.read.capability_id },
      write: { capability_id: custom.write.capability_id },
    },
  }), []);

  // Assistant settings provider registers cleanly and hides read from agent/plugin audiences in metadata + dispatch.
  const service = new ActionService();
  t.after(service.registerProvider(assistantSettingsProvider(() => ({
    preferences: {
      read: () => [{ key: "assistant.lookback", revision: "0", state: "ok", layers: { provider_default: { count: 48, unit: "hours" } } }],
      transaction: () => { throw new Error("not used"); },
    },
  }) as never)));
  const person = hostPerson([], null);
  assert.equal(service.discover(person).some(view => view.capability_id === "assistant.preferences.read"), true);
  for (const [audience, principal] of [
    ["agent", { kind: "assistant" }],
    ["plugin", { kind: "plugin", plugin_uuid: "98ad8919-eae1-4129-8894-3bfc9dcdb860" }],
  ] as const) {
    const caller: ActionCallContext = { actor_id: `${audience}:x`, project_id: null, audience, principal, permissions: [] };
    assert.equal(service.discover(caller).some(view => view.capability_id === "assistant.preferences.read"), false, audience);
    await assert.rejects(service.invoke(caller, { capability_id: "assistant.preferences.read", provider_id: "system.assistant-settings" }, { keys: ["assistant.lookback"] }), { code: "actions.forbidden" });
  }
});
