import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { goalsActions, goalsManifest } from "@molis-ai/molis-work-plugin-goals";
import { projectGuidanceActions } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { homeHostUrl, runtimeContextHostFromEnvironment } from "@molis-ai/molis-work-app-local-host";
import { RuntimeProjectConnection, writeHostEndpoint } from "@molis-ai/molis-work-app-local-host/testing";
import { createMcpContextPresenter, createMcpRuntimeContextHandlers } from "@molis-ai/molis-work-app-mcp";
import { createMolisWorkLocalHost, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError, bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MolisWorkRuntimeContextHost } from "@molis-ai/molis-work-contracts/platform/app-host";
import { type MolisWorkProjectCatalog } from "@molis-ai/molis-work-app-local-host";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { projectGuidancePrompt } from "@molis-ai/molis-work-service-prompts";

test("a native runtime uses its first nonempty session signal and ignores another tool's signal", () => {
  const env = { MOLIS_WORK_RUNTIME_ID: "claude-code", CLAUDE_CODE_SESSION_ID: "current", CLAUDE_SESSION_ID: "previous", CODEX_THREAD_ID: "unrelated" };
  const id = (values: NodeJS.ProcessEnv) => runtimeContextHostFromEnvironment(values, "/")?.nativeRuntimeSessionId;
  assert.equal(id(env), "current");
  assert.equal(id({ ...env, CLAUDE_CODE_SESSION_ID: " " }), "previous");
  assert.equal(id({ ...env, MOLIS_WORK_RUNTIME_ID: "unknown-tool" }), null);
});

test("context handlers preserve a denied binding and hold the catalog open through async response failure", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-context-entry-"));
  const homeDirectory = join(directory, "home");
  const localHost = createMolisWorkLocalHost({ homeDirectory });
  const access = localHost.ensureWebCatalog(homeDirectory, openMolisWorkProjectCatalog);
  const fixture = await access.withCatalog({ homeDirectory }, catalog => catalog);
  const withCatalog = localHost.configurePersonalPlanning(homeDirectory, withMolisWorkProjectCatalog);
  try {
    const project = await fixture.createProject({ display_name: "Scoped connection", actor_id: "user" });
    fixture.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" });
    const host: MolisWorkRuntimeContextHost = { homeDirectory,
      runtimeContext: { runtime_id: "codex", stable_work_context_id: "host-session", host_declares_stable: true } };
    fixture.bindRuntimeContext({ context: host.runtimeContext, project_id: project.project_id, actor_id: "user" });
    const before = fixture.listRuntimeContextBindings();
    const connection = new RuntimeProjectConnection({ projectId: project.project_id, databasePath: project.database_path, webBaseUrl: "http://127.0.0.1:4173" });
    const originalConnection = connection.connection;
    const currentConnection = () => connection.connection;
    let scoped: MolisWorkProjectCatalog | undefined;
    let opened!: () => void;
    const didOpen = new Promise<void>(resolve => { opened = resolve; });
    let continueResponse!: () => void;
    const responseGate = new Promise<void>(resolve => { continueResponse = resolve; });
    let failResponse = true;
    const handlers = createMcpRuntimeContextHandlers({
      connection,
      createError: (code, message) => new ActionError(code, message, { text_key: "" }),
      requireHost: () => host,
      actorFor: () => "runtime:codex:host-session",
      authorizeBinding: () => {},
      deleteProject: async () => { throw new Error("this test does not delete"); },
      catalogs: { withCatalog: (home, operation) => withCatalog({ homeDirectory: home }, catalog => {
        scoped = catalog;
        return operation(catalog);
      }) },
      presentResolution: async (resolution, selectedHost) => {
        opened();
        await responseGate;
        assert.equal(scoped!.listProjects()[0]!.project_id, project.project_id, "scope must remain open until the async presentation finishes");
        assert.equal(selectedHost.runtimeContext.stable_work_context_id, "host-session");
        if (failResponse) throw new Error("presentation failed after await");
        connection.accept(originalConnection, selectedHost.runtimeContext);
        return JSON.stringify(resolution);
      },
    });
    const context = { runtimeSessionId: null, runtimeSessionIdSource: null };
    await assert.rejects(handlers.molis_work_v1_context_bind({ project_id: project.project_id, binding_scope: "workspace_default" }, context),
      // R4A2-01: a binding the catalog refuses (workspace_default without a workspace) leaves the cached connection and the ledger as they were.
      (error: unknown) => error instanceof ActionError && error.code === "work.context.workspace_required");
    assert.equal(connection.connection, originalConnection);
    assert.deepEqual(fixture.listRuntimeContextBindings(), before);
    assert.throws(() => scoped!.listProjects(), /closed|not open/);
    const resolving = handlers.molis_work_v1_context_resolve({ runtime_context: { stable_work_context_id: "model-forged-session" } }, context);
    assert.equal(connection.connection, null, "read-only resolve must drop its old cached answer immediately");
    const rejected = assert.rejects(resolving, /presentation failed after await/);
    await didOpen;
    continueResponse();
    await rejected;
    assert.equal(connection.connection, null);
    assert.throws(() => scoped!.listProjects(), /closed|not open/);
    assert.deepEqual(fixture.listRuntimeContextBindings(), before);
    failResponse = false;
    const restored = JSON.parse(await handlers.molis_work_v1_context_resolve({}, context));
    assert.equal(restored.status, "bound");
    assert.equal(restored.project.project_id, project.project_id);
    assert.equal(currentConnection()?.projectId, project.project_id);
    assert.deepEqual(fixture.listRuntimeContextBindings(), before, "recovering the response does not create a second binding");
    assert.throws(() => scoped!.listProjects(), /closed|not open/);
    const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
    // The resume reader the MCP server composes: the Goals directory through the connected client's own actions.
    const actions = bindActionClient(localHost.actionClient(reference), () => ({ actor_id: "runtime:context-entry", audience: "mcp" as const, principal: { kind: "mcp_client" as const, client_id: "runtime:context-entry" },
      project_id: project.project_id, permissions: ["goals:read", "projects:guidance-read"] }));
    let failGuidance = true;
    const calls: string[] = [];
    const recordedPort = 47123;
    writeHostEndpoint(homeDirectory, recordedPort);
    const presentResolution = createMcpContextPresenter({
      homeHostUrl,
      connection,
      createError: (code, message, details) => new ActionError(code, message, { text_key: "", details }),
      readGuidance: async () => {
        calls.push("guidance");
        const guidance = await actions.invoke(projectGuidanceActions.read, {}) as { entries: Parameters<typeof projectGuidancePrompt>[0] };
        if (failGuidance) throw new Error("guidance unavailable");
        // As the Host gives it: the guidance as read, and the text rendered by the one renderer every round's project layer uses.
        return { guidance, runtime_prompt_prefix: projectGuidancePrompt(guidance.entries) } as never;
      },
      // Each plugin's own resume summary (batch 44 C7); Goals is the one in this project that declares one.
      readResumeSections: async () => {
        calls.push("resume");
        assert.equal(connection.connection?.projectId, project.project_id, "the resolved connection is accepted before its optional content reads");
        return [{ plugin_id: goalsManifest.plugin_uuid, plugin: goalsManifest.name, summary: await actions.invoke(goalsActions.resumeSummary, {}) }];
      },
    });
    const actual = createMcpRuntimeContextHandlers({
      connection, requireHost: () => host, presentResolution,
      createError: (code, message, details) => new ActionError(code, message, { text_key: "", details }),
      actorFor: () => "runtime:context-entry",
      authorizeBinding: () => {},
      deleteProject: async () => { throw new Error("unused"); },
      catalogs: { withCatalog: (home, operation) => withCatalog({ homeDirectory: home }, operation) },
    });
    await assert.rejects(actual.molis_work_v1_context_resolve({}, context), /guidance unavailable/);
    assert.deepEqual(calls, ["guidance"]);
    assert.equal(currentConnection()?.projectId, project.project_id, "an ancillary read failure does not erase the resolved project connection");
    failGuidance = false;
    calls.length = 0;
    const presented = JSON.parse(await actual.molis_work_v1_context_resolve({}, context));
    assert.deepEqual(calls, ["guidance", "resume"]);
    assert.equal(presented.connection.project_id, project.project_id);
    assert.equal(presented.connection.project_url, `http://127.0.0.1:${recordedPort}/projects/${project.project_id}`);
    // PEQ-04: the connection names no plugin's address; each resume item carries its own.
    assert.equal(Object.hasOwn(presented.connection, "goal_url_template"), false);
    // Sessions are retired (BL-177): the connection summary no longer reads or reports one.
    assert.equal(Object.hasOwn(presented, "session_registry"), false);
    assert.deepEqual(presented.resume, { sections: [{ plugin_id: goalsManifest.plugin_uuid, plugin: goalsManifest.name, title: "Goals", focus: null, next: [] }] });
    assert.equal(presented.runtime_prompt_prefix, projectGuidancePrompt(presented.project_guidance.entries), "the Runtime is told the text every round's project layer carries");
    assert.deepEqual(fixture.listRuntimeContextBindings(), before);
  } finally {
    await localHost.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a named session does not share the connection of an entry without a session", () => {
  const state = new RuntimeProjectConnection();
  const without = { runtime_id: "fixture", host_declares_stable: false, stable_work_context_id: null };
  const named = { runtime_id: "fixture", host_declares_stable: true, stable_work_context_id: "no-session" };
  const project = { projectId: "folder", databasePath: "/folder.db", webBaseUrl: "http://127.0.0.1:4173" };
  state.accept(project, without);
  const first = state.signal;
  assert.equal(state.holds({ ...without }), true);
  assert.equal(state.holds(named), false);
  assert.equal(state.observe(named), "refresh_required");
  assert.equal(first.aborted, true);
  assert.equal(state.connection, null);
  state.accept(project, named);
  assert.equal(state.observe(without), "refresh_required");
  assert.equal(state.connection, null);
});
