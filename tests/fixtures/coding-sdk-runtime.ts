import { codingPrompts } from "./shipped-prompts.js";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { installHostUiText, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { homePrompts, LocalHost, LocalProjectDatabase, createPluginPlatform, openHomePluginStore, partitionPluginScope, pluginPackageText, seedDemoBoard, DEMO_PROJECT_ID } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { projectDirectories, withoutRoles } from "./plugin-actions.js";
import { parseArtifactSubjectId, type ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionClient } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { KNOWLEDGE_PROVIDER_ID, knowledgeActions, type KnowledgeReadRequest, type KnowledgeReadResponse } from "@molis-ai/molis-work-contracts/services/knowledge";
import { SqlitePluginPrivateStorage, installIdentity } from "@molis-ai/molis-work-plugin-runtime";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, registerAgentHostCapabilities } from "@molis-ai/molis-work-service-agent-host";
import { createCodingPlugin, codingAgentManifest, codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { codingSessions, noEffect } from "./coding-sessions.js";
import { seedConfiguredModels } from "./configured-models.js";
import { sameProjectBoards } from "./board-permission.js";
import { loopbackModel, type LoopbackModelAnswer } from "@molis-ai/molis-work-test-kit";
import { hostPluginPermits } from "./plugin-permits.js";
import { testPluginPlatformHome } from "./plugin-home.js";
import { testPermissionService } from "./test-permissions.js";
import { preinstalledEntry } from "./preinstalled-fixture.js";
import { withBody } from "./artifacts.js";

/** A space with no actions on: every Coding round opens its gateway, so its caller always has an action service (115-2A). */
export const nothingOn = async (): Promise<AgentActionClient> => ({ discover: async () => [],
  invoke: async () => { throw new ActionError("actions.missing", "No action is on in this fixture", { kind: "not_found", text_key: "common.error.not-found" }); } });

/** The existing Coding effect fixture's real Plugin Runtime, Host and SDK composition, shared by recovery tests. */
export async function codingSdkRuntime(t: TestContext, options: { modelEndpoint?: string; extraPlugins?: ReadonlyArray<{ definition: PluginDefinition; grants: string[] }>; wrapCoding?: (definition: PluginDefinition) => PluginDefinition;
  /** Stands between Coding and the Host's capability client, to count or refuse a call. */
  wrapCapabilities?: <Client extends object>(client: Client) => Client;
  /** The test registers its own Characters provider for the role reads, so the fixture adds no stand-in for them. */
  ownRoles?: true } = {}) {
  installHostUiText();
  const home = await realpath(await mkdtemp(join(tmpdir(), "coding-sdk-regression-"))), file = join(home, "project.db");
  // One Host holds the Home, as in the product: the provider catalog is written under its storage owner, and reading a saved report
  // back asks its permission service (S-asset-bytes).
  const resident = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin" });
  const withCatalog: NonNullable<Parameters<typeof seedConfiguredModels>[3]> = (catalogOptions, operation) =>
    resident.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog(catalogOptions, operation);
  // The model Coding lists comes from the Home's provider catalog through `services.model` (PG-047), as it does in the Host.
  await seedConfiguredModels(home, [{ provider_id: "fixture", model_id: "fixture" }], undefined, withCatalog);
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file), sessions = codingSessions(home, DEMO_PROJECT_ID), reviews = new AgentReviewQueue({ permissions: testPermissionService({ cautious: [DEMO_PROJECT_ID] }) });
  // Coding keeps its sessions in its own library in the project's partition (`databases.partition`), so it starts as the per-partition
  // assembly starts it: with the Home's install table and the scope of its one partition.
  const installs = openHomePluginStore(home), partitionScope = partitionPluginScope(home, DEMO_PROJECT_ID, codingManifest.plugin_uuid, installIdentity(codingManifest));
  // The model answers what the test sets with `answerModel`; until then a model request is a test failure.
  let modelAnswer: LoopbackModelAnswer = () => { throw new Error("this test expects no model request"); };
  const ownModel = options.modelEndpoint ? undefined : await loopbackModel(t, (url, init) => modelAnswer(url, init));
  const makeAdapter = () => createPrologueNodeAdapter({ permissions: reviews.permissions, boardPermission: sameProjectBoards, app: { appId: "b3f0ad52-9285-4941-8d46-aefac5365824", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: reviews,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: options.modelEndpoint ?? ownModel!, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  const prompts = homePrompts(home);
  let adapter = await makeAdapter(), agentHost = new AgentHost({ prompts, reviews }); agentHost.register(adapter);
  const permits = hostPluginPermits("4195638c-0ef3-4d89-9f95-e97baad5e8c8");
  const local = new LocalHost<null>({ runtimeFactory: { open: () => null, close: () => {} }, pluginPermits: permits.pluginPermits }), reference = { project_id: DEMO_PROJECT_ID, storage_key: file };
  const service = { ...local.actionRegistry(reference), ...local.actionClient(reference), ...local.syncActionClient(reference) };
  // Coding's picks are read by the Host with the readers it gives Coding (62-4B-1a): here the project's knowledge stand-in below.
  const materialReaders = { knowledge: async (asked: KnowledgeReadRequest) => readKnowledge(asked),
    materials: async (): Promise<never> => { throw new ActionError("actions.missing", "No project folder file is picked here", { kind: "not_found", text_key: "common.error.not-found" }); } };
  registerAgentHostCapabilities({ register: (definition, handler) => local.registerAction(definition, handler) }, {
    agentHost: () => agentHost, projectId: () => DEMO_PROJECT_ID, authority: () => ({ manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [home], mcp_owner: { project_id: DEMO_PROJECT_ID, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" }, materialReaders, actions: nothingOn }),
  });
  local.registerAction(projectDirectoryActions.get, () => projectDirectories(DEMO_PROJECT_ID, [{ workspace_id: "work", canonical_path: home, display_name: "Fixture" }]));
  const privateStorage = new SqlitePluginPrivateStorage(store.db), artifacts = new ArtifactsModule({ db: store.db, homeOwner: "web-user", appendEvent: event => store.appendEvent(event), eventCursor: id => store.eventCursor(id) });
  const processItems = new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: id => store.eventCursor(id) });
  // Coding reads what the person brought through project knowledge (specs/project-knowledge PMAT-18); here its stand-in answers
  // a fixed version from the project's stores. The knowledge service's own reads are tested in tests/knowledge-*.test.ts.
  function readKnowledge(asked: KnowledgeReadRequest): KnowledgeReadResponse {
    const subject = typeof asked.subject === "string" ? null : asked.subject;
    const reference = subject?.kind === "artifact" ? parseArtifactSubjectId(subject.id) : null;
    const record = reference && (artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, reference) ?? processItems.query.getArtifactVersion(DEMO_PROJECT_ID, reference));
    if (!subject || !record) throw new ActionError("knowledge.unreadable", "这份资料现在读不到", { text_key: "" });
    // A 成果's record holds no body (batch 111-3b): one the 成果库 keeps is read from this Home's store, as the knowledge service reads it.
    const text = JSON.stringify(withBody(home, record as ArtifactVersionRecord).payload).slice(0, asked.max_chars ?? 6_000);
    return { subject, ref: null, revision: String(record.version), title: record.artifact_id, layer: "original", text, start: 0, end: text.length, start_line: 1, end_line: 1, total_lines: 1,
      remaining: 0, owner_truncated: false, round_chars_left: null } satisfies KnowledgeReadResponse;
  }
  service.registerProvider({ provider: { provider_id: KNOWLEDGE_PROVIDER_ID, title: "项目资料", kind: "system" }, definitions: [knowledgeActions.read],
    handlers: [{ ...knowledgeActions.read, handle: (_caller, input) => readKnowledge(input as KnowledgeReadRequest) }] });
  if (!options.ownRoles) withoutRoles({ registry: service });
  const platform = createPluginPlatform({ project_id: DEMO_PROJECT_ID, actor_id: "web-user", db: store.db, artifacts, processItems, ui: new UiHost(), home: testPluginPlatformHome(home, () => undefined),
    actions: { registry: service, client: service, project_id: DEMO_PROJECT_ID },
    privateStorageFor: (context, manifest) => privateStorage.forPlugin(context, manifest),
    installDatabase: installs.db, partitionScope });
  await platform.start([{ ...preinstalledEntry(platform, (options.wrapCoding ?? (definition => definition))(createCodingPlugin())), localePacks: () => pluginPackageText(codingManifest) }, ...(options.extraPlugins ?? [])]);
  t.after(async () => { await platform.closeCoordination(); for (const id of platform.supervisor.enabledPluginIds()) { const active = platform.supervisor.state(id); platform.supervisor.revoke(id); if (active?.install_id) await platform.runtime.stop(active.install_id); }
    await local.close(); permits.close(); await adapter.close(); await resident.close(); store.close(); installs.db.close(); releaseHeldHomeSqlite(home); await rm(home, { recursive: true, force: true }); });
  const router = platform.router(), prefix = "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8";
  const call = (path: string, body?: unknown, method = body === undefined ? "GET" : "POST") => runWithLocale("zh", () => {
    const [pathname, search] = path.split("?");
    return router.dispatch({ method, pathname: prefix + pathname, actor_id: "web-user", ...(search ? { query: Object.fromEntries(new URLSearchParams(search)) } : {}), ...(body === undefined ? {} : { body }) });
  });
  const create = (id: string) => sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: id, title: id, runtime_id: "prologue", at: new Date().toISOString() });
  const reopenSdk = async () => { await adapter.close(); adapter = await makeAdapter(); agentHost = new AgentHost({ prompts, reviews }); agentHost.register(adapter); };
  return { home, withCatalog, store, artifacts, sessions, service, reviews, platform, prompts, call, create, reopenSdk, answerModel: (answer: LoopbackModelAnswer) => { modelAnswer = answer; }, get adapter() { return adapter; } };
}

export function codingToolResponse(name: string, input: unknown): Response {
  const events: string[] = [], emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "fixture", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 30, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: { type: "tool_use", id: "call-" + crypto.randomUUID(), name, input } });
  emit("content_block_stop", { index: 0 }); emit("message_delta", { delta: { stop_reason: "tool_use" }, usage: { output_tokens: 3 } }); emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}
